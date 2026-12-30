import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SHARED_SERVER_ROOM_ID } from './guestIdentity';
import {
  DISPLAY_NAME_MAX_LEN,
  MAX_HEALTH,
  ROOM_NAME_MAX_LEN,
  TARGET_KILLS_DEFAULT,
  type PosPacket,
  type ReliablePacket,
  type RoomInfo,
  type RoomPlayerInfo,
  type TransportMode,
  type WeaponId,
} from './types';

export { SHARED_SERVER_ROOM_ID };

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapYaw(yaw: number): number {
  let y = yaw % (Math.PI * 2);
  if (y > Math.PI) y -= Math.PI * 2;
  if (y < -Math.PI) y += Math.PI * 2;
  return y;
}

export interface NetworkCallbacks {
  onRoomUpdated: (room: RoomInfo | null) => void;
  onPlayersUpdated: (players: RoomPlayerInfo[]) => void;
  onRemotePos: (pkt: PosPacket) => void;
  onReliable: (pkt: ReliablePacket, fromUid: string) => void;
  onTransportChanged: (mode: TransportMode, peerCount: number) => void;
  onPingUpdated: (pingMs: number, peerPings: Record<string, number>) => void;
  onVoxelDeltasLoaded: (deltas: Record<string, number>, roundNumber: number) => void;
}

interface PeerLink {
  uid: string;
  pc: RTCPeerConnection;
  posChannel: RTCDataChannel | null;
  evtChannel: RTCDataChannel | null;
  connected: boolean;
  iceQueue: RTCIceCandidateInit[];
  remoteDescSet: boolean;
  pingMs: number;
  pendingPings: Map<number, number>;
}

export class NetworkManager {
  public uid = '';
  public displayName = 'Player';
  public roomId: string | null = null;
  public room: RoomInfo | null = null;
  public isHost = false;
  public transportMode: TransportMode = 'offline';
  public pingMs = 0;

  private callbacks: NetworkCallbacks;
  private unsubs: Unsubscribe[] = [];
  private peers = new Map<string, PeerLink>();
  private processedSignals = new Set<string>();
  private pingSeq = 0;
  private pingTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private fallbackWriteTimer: number | null = null;
  private lastFallbackSent = 0;
  private voxelSyncTimer: number | null = null;
  private pendingDeltas: Record<string, number> = {};
  private latestLocalPos: PosPacket | null = null;
  private knownPlayers: RoomPlayerInfo[] = [];
  private playerUpdatedAtMs = new Map<string, number>();
  private webRtcFallbackTimeout: number | null = null;
  private activeRoundNumber = 1;
  private getWelcomeData?: () => { deltas: Record<string, number>; status: 'lobby' | 'playing' | 'ended'; timeRemaining: number; roundNumber: number };

  constructor(callbacks: NetworkCallbacks) {
    this.callbacks = callbacks;
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => {
        if (this.roomId && this.uid) {
          deleteDoc(doc(db, 'rooms', this.roomId, 'players', this.uid)).catch(() => {});
        }
      });
    }
  }

  public setWelcomeProvider(
    fn: () => { deltas: Record<string, number>; status: 'lobby' | 'playing' | 'ended'; timeRemaining: number; roundNumber: number },
  ): void {
    this.getWelcomeData = fn;
  }

  public setIdentity(uid: string, displayName: string): void {
    this.uid = uid;
    this.displayName = displayName.trim().slice(0, DISPLAY_NAME_MAX_LEN) || 'Operator';
  }

  public async listPublicRooms(): Promise<RoomInfo[]> {
    const path = 'rooms';
    try {
      const q = query(
        collection(db, path),
        where('isPublic', '==', true),
        limit(12),
      );
      const snap = await getDocs(q);
      const out: RoomInfo[] = [];
      snap.forEach((d) => {
        const data = d.data();
        out.push({
          id: d.id,
          roomCode: String(data.roomCode ?? ''),
          name: String(data.name ?? 'Urban Room'),
          hostId: String(data.hostId ?? ''),
          status: (data.status ?? 'lobby') as RoomInfo['status'],
          isPublic: Boolean(data.isPublic),
          maxPlayers: Number(data.maxPlayers ?? 8),
          targetKills: Number(data.targetKills ?? TARGET_KILLS_DEFAULT),
          playerCount: Number(data.playerCount ?? 0),
          botCount: Number(data.botCount ?? 0),
          roundNumber: Number(data.roundNumber ?? 1),
        });
      });
      return out.sort((a, b) => b.playerCount - a.playerCount);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  public async findRoomByCode(code: string): Promise<RoomInfo | null> {
    const upper = code.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(upper)) return null;
    const path = 'rooms';
    try {
      // Direct doc lookup using roomCode as doc ID for fast O(1) lookup (and works for private rooms too!)
      const docRef = doc(db, path, upper);
      const snap = await getDoc(docRef);
      if (!snap.exists()) return null;
      const data = snap.data();
      return {
        id: snap.id,
        roomCode: String(data.roomCode ?? upper),
        name: String(data.name ?? 'Urban Room'),
        hostId: String(data.hostId ?? ''),
        status: (data.status ?? 'lobby') as RoomInfo['status'],
        isPublic: Boolean(data.isPublic),
        maxPlayers: Number(data.maxPlayers ?? 8),
        targetKills: Number(data.targetKills ?? TARGET_KILLS_DEFAULT),
        playerCount: Number(data.playerCount ?? 0),
        botCount: Number(data.botCount ?? 0),
        roundNumber: Number(data.roundNumber ?? 1),
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${path}/${upper}`);
    }
  }

  public async joinSharedServer(weaponId: WeaponId, botCount = 3): Promise<RoomInfo> {
    if (!this.uid) throw new Error('플레이어 ID가 준비되지 않았습니다.');
    const roomId = SHARED_SERVER_ROOM_ID;
    let roomInfo = await this.findRoomByCode(roomId);

    if (!roomInfo) {
      try {
        await setDoc(doc(db, 'rooms', roomId), {
          roomCode: roomId,
          name: '통합 공용 시가지 서버',
          hostId: this.uid,
          status: 'playing',
          isPublic: true,
          maxPlayers: 8,
          targetKills: 25,
          playerCount: 1,
          botCount: clamp(Math.round(botCount), 0, 6),
          roundNumber: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        roomInfo = {
          id: roomId,
          roomCode: roomId,
          name: '통합 공용 시가지 서버',
          hostId: this.uid,
          status: 'playing',
          isPublic: true,
          maxPlayers: 8,
          targetKills: 25,
          playerCount: 1,
          botCount: clamp(Math.round(botCount), 0, 6),
          roundNumber: 1,
        };
      } catch {
        // Race condition: another player created MAIN01 moments earlier
        roomInfo = await this.findRoomByCode(roomId);
      }
    }

    if (!roomInfo) {
      throw new Error('통합 서버에 연결하지 못했습니다. 잠시 후 다시 시도해주세요.');
    }

    const playerRef = doc(db, 'rooms', roomId, 'players', this.uid);
    let wasInRoom = false;
    try {
      const existingPlayer = await getDoc(playerRef);
      wasInRoom = existingPlayer.exists();
    } catch {
      wasInRoom = false;
    }

    const playerPath = `rooms/${roomId}/players/${this.uid}`;
    try {
      if (wasInRoom) {
        await updateDoc(playerRef, {
          displayName: this.displayName,
          weaponId,
          hp: MAX_HEALTH,
          kills: 0,
          deaths: 0,
          moveState: 'idle',
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(playerRef, {
          uid: this.uid,
          roomId,
          displayName: this.displayName,
          weaponId,
          kills: 0,
          deaths: 0,
          hp: MAX_HEALTH,
          posX: 0,
          posY: 1,
          posZ: 0,
          yaw: 0,
          pitch: 0,
          moveState: 'idle',
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, playerPath);
    }

    if (!wasInRoom) {
      try {
        const nextCount = clamp(roomInfo.playerCount + 1, 1, roomInfo.maxPlayers);
        await updateDoc(doc(db, 'rooms', roomId), {
          playerCount: nextCount,
          status: 'playing',
          updatedAt: serverTimestamp(),
        });
        roomInfo.playerCount = nextCount;
        roomInfo.status = 'playing';
      } catch {
        // Non-fatal concurrent join race
      }
    }

    await this.attachRoom(roomInfo, roomInfo.hostId === this.uid);
    return roomInfo;
  }

  public async createRoom(options: {
    name: string;
    isPublic: boolean;
    botCount: number;
    weaponId: WeaponId;
  }): Promise<RoomInfo> {
    if (!this.uid) throw new Error('플레이어 ID가 준비되지 않았습니다.');
    const roomCode = generateRoomCode();
    const roomId = roomCode;
    const safeName = (options.name.trim() || `${this.displayName}의 방`).slice(0, ROOM_NAME_MAX_LEN);
    const botCount = clamp(Math.round(options.botCount), 0, 6);

    const roomPath = `rooms/${roomId}`;
    try {
      await setDoc(doc(db, 'rooms', roomId), {
        roomCode,
        name: safeName,
        hostId: this.uid,
        status: 'lobby',
        isPublic: options.isPublic,
        maxPlayers: 8,
        targetKills: TARGET_KILLS_DEFAULT,
        playerCount: 1,
        botCount,
        roundNumber: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, roomPath);
    }

    const playerPath = `rooms/${roomId}/players/${this.uid}`;
    try {
      await setDoc(doc(db, 'rooms', roomId, 'players', this.uid), {
        uid: this.uid,
        roomId,
        displayName: this.displayName,
        weaponId: options.weaponId,
        kills: 0,
        deaths: 0,
        hp: MAX_HEALTH,
        posX: 0,
        posY: 1,
        posZ: 0,
        yaw: 0,
        pitch: 0,
        moveState: 'idle',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, playerPath);
    }

    const roomInfo: RoomInfo = {
      id: roomId,
      roomCode,
      name: safeName,
      hostId: this.uid,
      status: 'lobby',
      isPublic: options.isPublic,
      maxPlayers: 8,
      targetKills: TARGET_KILLS_DEFAULT,
      playerCount: 1,
      botCount,
      roundNumber: 1,
    };

    await this.attachRoom(roomInfo, true);
    return roomInfo;
  }

  public async joinRoom(roomId: string, weaponId: WeaponId): Promise<RoomInfo> {
    if (!this.uid) throw new Error('플레이어 ID가 준비되지 않았습니다.');
    const cleanId = roomId.trim().toUpperCase();
    const roomInfo = await this.findRoomByCode(cleanId);
    if (!roomInfo) {
      throw new Error('해당 방 코드를 찾을 수 없습니다.');
    }
    if (roomInfo.playerCount >= roomInfo.maxPlayers) {
      throw new Error('방 인원이 가득 찼습니다 (최대 8명).');
    }

    const playerRef = doc(db, 'rooms', roomInfo.id, 'players', this.uid);
    const existingPlayer = await getDoc(playerRef);
    const wasInRoom = existingPlayer.exists();

    const playerPath = `rooms/${roomInfo.id}/players/${this.uid}`;
    try {
      if (wasInRoom) {
        await updateDoc(playerRef, {
          displayName: this.displayName,
          weaponId,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(playerRef, {
          uid: this.uid,
          roomId: roomInfo.id,
          displayName: this.displayName,
          weaponId,
          kills: 0,
          deaths: 0,
          hp: MAX_HEALTH,
          posX: 0,
          posY: 1,
          posZ: 0,
          yaw: 0,
          pitch: 0,
          moveState: 'idle',
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, playerPath);
    }

    if (!wasInRoom) {
      try {
        await updateDoc(doc(db, 'rooms', roomInfo.id), {
          playerCount: Math.min(roomInfo.maxPlayers, roomInfo.playerCount + 1),
          updatedAt: serverTimestamp(),
        });
        roomInfo.playerCount = Math.min(roomInfo.maxPlayers, roomInfo.playerCount + 1);
      } catch {
        // Non-fatal race when two users join simultaneously
      }
    }

    await this.attachRoom(roomInfo, roomInfo.hostId === this.uid);
    return roomInfo;
  }

  private async attachRoom(roomInfo: RoomInfo, asHost: boolean): Promise<void> {
    this.cleanupListenersAndPeers();
    this.roomId = roomInfo.id;
    this.room = roomInfo;
    this.isHost = asHost;
    this.activeRoundNumber = roomInfo.roundNumber;
    this.transportMode = 'hybrid';
    this.callbacks.onRoomUpdated(roomInfo);
    this.callbacks.onTransportChanged(this.transportMode, 0);

    // 1) Subscribe to room doc
    const roomRef = doc(db, 'rooms', roomInfo.id);
    this.unsubs.push(
      onSnapshot(
        roomRef,
        (snap) => {
          if (!snap.exists()) {
            this.room = null;
            this.callbacks.onRoomUpdated(null);
            return;
          }
          const d = snap.data();
          const updated: RoomInfo = {
            id: snap.id,
            roomCode: String(d.roomCode ?? ''),
            name: String(d.name ?? ''),
            hostId: String(d.hostId ?? ''),
            status: (d.status ?? 'lobby') as RoomInfo['status'],
            isPublic: Boolean(d.isPublic),
            maxPlayers: Number(d.maxPlayers ?? 8),
            targetKills: Number(d.targetKills ?? TARGET_KILLS_DEFAULT),
            playerCount: Number(d.playerCount ?? 0),
            botCount: Number(d.botCount ?? 0),
            roundNumber: Number(d.roundNumber ?? 1),
          };
          this.room = updated;
          this.isHost = updated.hostId === this.uid;
          this.activeRoundNumber = updated.roundNumber;
          this.callbacks.onRoomUpdated(updated);
        },
        (error) => handleFirestoreError(error, OperationType.GET, `rooms/${roomInfo.id}`),
      ),
    );

    // 2) Subscribe to players subcollection
    const playersQ = query(
      collection(db, 'rooms', roomInfo.id, 'players'),
      where('roomId', '==', roomInfo.id),
      limit(12),
    );
    this.unsubs.push(
      onSnapshot(
        playersQ,
        (snap) => {
          const list: RoomPlayerInfo[] = [];
          const nowMs = Date.now();
          this.playerUpdatedAtMs.clear();
          snap.forEach((docSnap) => {
            const d = docSnap.data();
            const uid = String(d.uid);
            const updatedAtObj = d.updatedAt as { toMillis?: () => number } | undefined;
            const updatedMs = updatedAtObj && typeof updatedAtObj.toMillis === 'function' ? updatedAtObj.toMillis() : nowMs;
            this.playerUpdatedAtMs.set(uid, updatedMs);

            // Clean up abandoned ghost entries (> 25s inactive) by any connected client
            if (uid !== this.uid && nowMs - updatedMs > 25_000) {
              deleteDoc(doc(db, 'rooms', roomInfo.id, 'players', uid)).catch(() => {});
              return;
            }

            list.push({
              uid,
              roomId: String(d.roomId),
              displayName: String(d.displayName ?? 'Player'),
              weaponId: (d.weaponId ?? 'ak47') as WeaponId,
              kills: Number(d.kills ?? 0),
              deaths: Number(d.deaths ?? 0),
              hp: Number(d.hp ?? MAX_HEALTH),
              posX: Number(d.posX ?? 0),
              posY: Number(d.posY ?? 1),
              posZ: Number(d.posZ ?? 0),
              yaw: Number(d.yaw ?? 0),
              pitch: Number(d.pitch ?? 0),
              moveState: (d.moveState ?? 'idle') as RoomPlayerInfo['moveState'],
            });
          });
          this.knownPlayers = list;
          this.callbacks.onPlayersUpdated(list);

          // Keep room playerCount in sync
          if (this.isHost && roomInfo.id) {
            updateDoc(doc(db, 'rooms', roomInfo.id), {
              playerCount: list.length,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }

          // If in fallback mode (or peer not connected via WebRTC), feed Firestore pos updates
          for (const p of list) {
            if (p.uid === this.uid) continue;
            const link = this.peers.get(p.uid);
            if (!link || !link.connected) {
              this.callbacks.onRemotePos({
                t: 'pos',
                u: p.uid,
                n: p.displayName,
                x: p.posX,
                y: p.posY,
                z: p.posZ,
                yaw: p.yaw,
                p: p.pitch,
                s: p.moveState,
                w: p.weaponId,
                h: p.hp,
                ts: Date.now(),
              });
            }
          }

          // Reconcile WebRTC peer connections (Star topology anchored on host)
          void this.reconcilePeers(list);
          void this.checkHostMigration(list);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, `rooms/${roomInfo.id}/players`),
      ),
    );

    // 3) Subscribe to incoming WebRTC signals strictly addressed to this user
    const sigQ = query(
      collection(db, 'rooms', roomInfo.id, 'signals'),
      where('roomId', '==', roomInfo.id),
      where('toUid', '==', this.uid),
      limit(30),
    );
    this.unsubs.push(
      onSnapshot(
        sigQ,
        (snap) => {
          snap.docChanges().forEach((change) => {
            if (change.type !== 'added') return;
            const sigId = change.doc.id;
            if (this.processedSignals.has(sigId)) return;
            this.processedSignals.add(sigId);
            const data = change.doc.data();
            void this.handleIncomingSignal(
              sigId,
              String(data.fromUid),
              String(data.kind) as 'offer' | 'answer' | 'ice',
              String(data.payload),
            );
          });
        },
        (error) => handleFirestoreError(error, OperationType.LIST, `rooms/${roomInfo.id}/signals`),
      ),
    );

    // 4) Load existing voxel deltas once for late joiners
    if (!asHost) {
      try {
        const deltaSnap = await getDoc(doc(db, 'rooms', roomInfo.id, 'voxelState', 'deltas'));
        if (deltaSnap.exists()) {
          const data = deltaSnap.data();
          if (data.deltas && typeof data.deltas === 'object') {
            this.callbacks.onVoxelDeltasLoaded(data.deltas as Record<string, number>, Number(data.roundNumber ?? 1));
          }
        }
      } catch {
        // Empty delta doc is fine for fresh rooms
      }
    }

    // 5) Periodic RTT ping probe over WebRTC DataChannel
    this.pingTimer = window.setInterval(() => this.sendPingProbes(), 1500);

    // 6) Lightweight presence heartbeat (every 15s) to prevent stale ghost slots
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.roomId || !this.uid) return;
      updateDoc(doc(db, 'rooms', this.roomId, 'players', this.uid), {
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }, 15_000);

    // 7) Fallback check: if remote peers exist and WebRTC hasn't connected within 4.5s, enable throttled Firestore sync
    this.webRtcFallbackTimeout = window.setTimeout(() => {
      this.refreshTransportStatus();
    }, 4500);
  }

  private async checkHostMigration(list: RoomPlayerInfo[]): Promise<void> {
    if (!this.roomId || !this.room) return;
    const hostStillHere = list.some((p) => p.uid === this.room!.hostId);
    if (hostStillHere) return;
    const sorted = [...list].sort((a, b) => a.uid.localeCompare(b.uid));
    if (sorted.length > 0 && sorted[0].uid === this.uid) {
      try {
        await updateDoc(doc(db, 'rooms', this.roomId), {
          hostId: this.uid,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Another peer may have claimed host first
      }
    }
  }

  private async reconcilePeers(players: RoomPlayerInfo[]): Promise<void> {
    if (!this.roomId || !this.room) return;
    const activeIds = new Set(players.map((p) => p.uid));

    // Close links for departed peers
    for (const [peerUid, link] of this.peers.entries()) {
      if (!activeIds.has(peerUid)) {
        this.closePeer(peerUid, link);
      }
    }

    // Star topology: host initiates offers to every non-host peer
    if (this.isHost) {
      for (const p of players) {
        if (p.uid === this.uid) continue;
        if (!this.peers.has(p.uid)) {
          await this.createPeerLink(p.uid, true);
        }
      }
    }
    this.refreshTransportStatus();
  }

  private async createPeerLink(peerUid: string, isOfferer: boolean): Promise<PeerLink> {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const link: PeerLink = {
      uid: peerUid,
      pc,
      posChannel: null,
      evtChannel: null,
      connected: false,
      iceQueue: [],
      remoteDescSet: false,
      pingMs: 0,
      pendingPings: new Map(),
    };
    this.peers.set(peerUid, link);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void this.sendSignal(peerUid, 'ice', JSON.stringify(ev.candidate.toJSON()));
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        link.connected = true;
        this.refreshTransportStatus();
      } else if (
        pc.connectionState === 'disconnected' ||
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed'
      ) {
        link.connected = false;
        this.refreshTransportStatus();
      }
    };

    const wirePosChannel = (dc: RTCDataChannel) => {
      link.posChannel = dc;
      dc.onopen = () => {
        link.connected = true;
        this.refreshTransportStatus();
      };
      dc.onclose = () => {
        link.connected = false;
        this.refreshTransportStatus();
      };
      dc.onmessage = (ev) => {
        try {
          const pkt = JSON.parse(String(ev.data)) as PosPacket;
          if (pkt && pkt.t === 'pos') {
            this.callbacks.onRemotePos(pkt);
            // Host relays position packets to all other peers in star topology
            if (this.isHost && pkt.u !== this.uid) {
              this.broadcastPosRaw(String(ev.data), peerUid);
            }
          }
        } catch {
          // Ignore malformed packet
        }
      };
    };

    const wireEvtChannel = (dc: RTCDataChannel) => {
      link.evtChannel = dc;
      dc.onopen = () => {
        link.connected = true;
        this.refreshTransportStatus();
        // Host sends welcome snapshot with current voxel deltas
        if (this.isHost && this.getWelcomeData) {
          const info = this.getWelcomeData();
          this.sendReliableToPeer(link, {
            t: 'welcome',
            roundNumber: info.roundNumber,
            deltas: info.deltas,
            status: info.status,
            timeRemaining: info.timeRemaining,
          });
        }
      };
      dc.onmessage = (ev) => {
        try {
          const pkt = JSON.parse(String(ev.data)) as ReliablePacket;
          if (!pkt || !pkt.t) return;

          if (pkt.t === 'ping') {
            this.sendReliableToPeer(link, { t: 'pong', id: pkt.id, ts: pkt.ts });
            return;
          }
          if (pkt.t === 'pong') {
            const sentAt = link.pendingPings.get(pkt.id);
            if (sentAt !== undefined) {
              link.pendingPings.delete(pkt.id);
              link.pingMs = Math.max(1, Math.round(performance.now() - sentAt));
              this.emitPingStats();
            }
            return;
          }

          this.callbacks.onReliable(pkt, peerUid);

          // Host relays reliable gameplay events to other peers
          if (this.isHost && pkt.t !== 'welcome') {
            this.broadcastReliableRaw(String(ev.data), peerUid);
          }
        } catch {
          // Ignore malformed packet
        }
      };
    };

    if (isOfferer) {
      wirePosChannel(pc.createDataChannel('pos', { ordered: false, maxRetransmits: 0 }));
      wireEvtChannel(pc.createDataChannel('evt', { ordered: true }));
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await this.sendSignal(peerUid, 'offer', JSON.stringify(offer));
      } catch (err) {
        console.warn('WebRTC offer failed, using Firestore fallback', err);
      }
    } else {
      pc.ondatachannel = (ev) => {
        if (ev.channel.label === 'pos') wirePosChannel(ev.channel);
        else if (ev.channel.label === 'evt') wireEvtChannel(ev.channel);
      };
    }

    return link;
  }

  private async handleIncomingSignal(
    sigId: string,
    fromUid: string,
    kind: 'offer' | 'answer' | 'ice',
    payload: string,
  ): Promise<void> {
    if (!this.roomId) return;
    try {
      const parsed = JSON.parse(payload);
      let link = this.peers.get(fromUid);

      if (kind === 'offer') {
        if (link) this.closePeer(fromUid, link);
        link = await this.createPeerLink(fromUid, false);
        await link.pc.setRemoteDescription(new RTCSessionDescription(parsed));
        link.remoteDescSet = true;
        for (const c of link.iceQueue) {
          await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        link.iceQueue = [];
        const answer = await link.pc.createAnswer();
        await link.pc.setLocalDescription(answer);
        await this.sendSignal(fromUid, 'answer', JSON.stringify(answer));
      } else if (kind === 'answer') {
        if (!link) return;
        await link.pc.setRemoteDescription(new RTCSessionDescription(parsed));
        link.remoteDescSet = true;
        for (const c of link.iceQueue) {
          await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        link.iceQueue = [];
      } else if (kind === 'ice') {
        if (!link) return;
        if (link.remoteDescSet) {
          await link.pc.addIceCandidate(new RTCIceCandidate(parsed)).catch(() => {});
        } else {
          link.iceQueue.push(parsed);
        }
      }
    } catch {
      // Malformed/stale signal safely ignored
    } finally {
      // Clean up consumed signaling document to stay tidy inside free tier
      deleteDoc(doc(db, 'rooms', this.roomId, 'signals', sigId)).catch(() => {});
    }
  }

  private async sendSignal(toUid: string, kind: 'offer' | 'answer' | 'ice', payload: string): Promise<void> {
    if (!this.roomId || !this.uid || payload.length > 7900) return;
    const path = `rooms/${this.roomId}/signals`;
    try {
      await addDoc(collection(db, 'rooms', this.roomId, 'signals'), {
        roomId: this.roomId,
        fromUid: this.uid,
        toUid,
        kind,
        payload,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  private refreshTransportStatus(): void {
    const connectedPeers = Array.from(this.peers.values()).filter((p) => p.connected).length;
    const remoteCount = this.knownPlayers.filter((p) => p.uid !== this.uid).length;

    let next: TransportMode = 'offline';
    if (!this.roomId) next = 'offline';
    else if (connectedPeers > 0 && connectedPeers >= remoteCount) next = 'p2p';
    else if (connectedPeers > 0) next = 'hybrid';
    else if (remoteCount > 0) next = 'fallback';
    else next = 'p2p';

    this.transportMode = next;
    this.callbacks.onTransportChanged(next, connectedPeers);
    this.emitPingStats();
  }

  private sendPingProbes(): void {
    const now = performance.now();
    this.pingSeq++;
    for (const link of this.peers.values()) {
      if (link.evtChannel && link.evtChannel.readyState === 'open') {
        link.pendingPings.set(this.pingSeq, now);
        // Keep map bounded
        if (link.pendingPings.size > 8) {
          const oldest = link.pendingPings.keys().next().value;
          if (oldest !== undefined) link.pendingPings.delete(oldest);
        }
        this.sendReliableToPeer(link, { t: 'ping', id: this.pingSeq, ts: Date.now() });
      }
    }
  }

  private emitPingStats(): void {
    const peerPings: Record<string, number> = {};
    let sum = 0;
    let count = 0;
    for (const [uid, link] of this.peers.entries()) {
      if (link.connected && link.pingMs > 0) {
        peerPings[uid] = link.pingMs;
        sum += link.pingMs;
        count++;
      }
    }
    this.pingMs = count > 0 ? Math.round(sum / count) : this.transportMode === 'fallback' ? 120 : 0;
    this.callbacks.onPingUpdated(this.pingMs, peerPings);
  }

  private sendReliableToPeer(link: PeerLink, pkt: ReliablePacket): void {
    if (link.evtChannel && link.evtChannel.readyState === 'open') {
      try {
        link.evtChannel.send(JSON.stringify(pkt));
      } catch {
        // Ignore transient send error
      }
    }
  }

  private broadcastPosRaw(raw: string, excludeUid?: string): void {
    for (const [uid, link] of this.peers.entries()) {
      if (uid === excludeUid) continue;
      if (link.posChannel && link.posChannel.readyState === 'open') {
        try {
          link.posChannel.send(raw);
        } catch {
          // Ignore dropped unreliable packet
        }
      }
    }
  }

  private broadcastReliableRaw(raw: string, excludeUid?: string): void {
    for (const [uid, link] of this.peers.entries()) {
      if (uid === excludeUid) continue;
      if (link.evtChannel && link.evtChannel.readyState === 'open') {
        try {
          link.evtChannel.send(raw);
        } catch {
          // Ignore transient send error
        }
      }
    }
  }

  public sendLocalPos(pkt: PosPacket): void {
    if (!this.roomId) return;
    this.latestLocalPos = pkt;
    const raw = JSON.stringify(pkt);
    this.broadcastPosRaw(raw);

    // Fallback: only write throttled (~4Hz) to Firestore if at least one remote peer lacks WebRTC
    const hasDisconnectedRemote = this.knownPlayers.some((p) => {
      if (p.uid === this.uid) return false;
      const link = this.peers.get(p.uid);
      return !link || !link.connected;
    });
    if (hasDisconnectedRemote) {
      const now = performance.now();
      if (now - this.lastFallbackSent > 350) {
        this.lastFallbackSent = now;
        this.flushFallbackPos(pkt);
      }
    }
  }

  private flushFallbackPos(pkt: PosPacket): void {
    if (!this.roomId || !this.uid) return;
    updateDoc(doc(db, 'rooms', this.roomId, 'players', this.uid), {
      weaponId: pkt.w,
      hp: Math.round(clamp(pkt.h, 0, MAX_HEALTH)),
      posX: clamp(Number(pkt.x.toFixed(2)), -95, 95),
      posY: clamp(Number(pkt.y.toFixed(2)), -5, 45),
      posZ: clamp(Number(pkt.z.toFixed(2)), -95, 95),
      yaw: wrapYaw(Number(pkt.yaw.toFixed(3))),
      pitch: clamp(Number(pkt.p.toFixed(3)), -3.5, 3.5),
      moveState: pkt.s,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }

  public sendReliable(pkt: ReliablePacket): void {
    if (!this.roomId) return;
    this.broadcastReliableRaw(JSON.stringify(pkt));
  }

  public queueVoxelDeltaSave(key: string, hp: number): void {
    if (!this.roomId || !this.isHost) return;
    this.pendingDeltas[key] = hp;
    if (this.voxelSyncTimer !== null) return;
    this.voxelSyncTimer = window.setTimeout(() => {
      this.voxelSyncTimer = null;
      void this.flushVoxelDeltas();
    }, 2000);
  }

  public async flushVoxelDeltas(fullReset = false): Promise<void> {
    if (!this.roomId || !this.isHost) return;
    const roomId = this.roomId;
    const docRef = doc(db, 'rooms', roomId, 'voxelState', 'deltas');
    if (fullReset) {
      this.pendingDeltas = {};
      try {
        await setDoc(docRef, {
          roomId,
          roundNumber: this.activeRoundNumber,
          deltas: {},
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-fatal quota/transient issue
      }
      return;
    }

    const keys = Object.keys(this.pendingDeltas);
    if (keys.length === 0) return;
    const snapshot = { ...this.pendingDeltas };
    if (keys.length > 2200) return; // Guard rule size limit

    try {
      await setDoc(docRef, {
        roomId,
        roundNumber: this.activeRoundNumber,
        deltas: snapshot,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }
  }

  public async updateLocalScoreAndLoadout(kills: number, deaths: number, weaponId: WeaponId, hp: number): Promise<void> {
    if (!this.roomId || !this.uid) return;
    try {
      await updateDoc(doc(db, 'rooms', this.roomId, 'players', this.uid), {
        kills: clamp(Math.round(kills), 0, 500),
        deaths: clamp(Math.round(deaths), 0, 500),
        weaponId,
        hp: Math.round(clamp(hp, 0, MAX_HEALTH)),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }
  }

  public async recordKillEvent(killerName: string, victimName: string, weaponId: WeaponId, headshot: boolean): Promise<void> {
    if (!this.roomId || !this.uid) return;
    const summary = `${killerName} → ${victimName} (${weaponId.toUpperCase()}${headshot ? ' HS' : ''})`.slice(0, 120);
    try {
      await addDoc(collection(db, 'rooms', this.roomId, 'events'), {
        roomId: this.roomId,
        actorUid: this.uid,
        kind: 'kill',
        summary,
        weaponId,
        headshot,
        createdAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }
  }

  public async startMatch(botCount?: number): Promise<void> {
    if (!this.roomId || !this.isHost) return;
    const payload: Record<string, unknown> = {
      status: 'playing',
      updatedAt: serverTimestamp(),
    };
    if (typeof botCount === 'number') {
      payload.botCount = clamp(Math.round(botCount), 0, 6);
    }
    try {
      await updateDoc(doc(db, 'rooms', this.roomId), payload);
      this.sendReliable({
        t: 'roundStart',
        roundNumber: this.activeRoundNumber,
        startAt: Date.now(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `rooms/${this.roomId}`);
    }
  }

  public async restartRound(): Promise<void> {
    if (!this.roomId || !this.isHost) return;
    const nextRound = this.activeRoundNumber + 1;
    this.activeRoundNumber = nextRound;
    try {
      await updateDoc(doc(db, 'rooms', this.roomId), {
        status: 'playing',
        roundNumber: nextRound,
        updatedAt: serverTimestamp(),
      });
      // Reset player scores
      for (const p of this.knownPlayers) {
        updateDoc(doc(db, 'rooms', this.roomId, 'players', p.uid), {
          kills: 0,
          deaths: 0,
          hp: MAX_HEALTH,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      await this.flushVoxelDeltas(true);
      this.sendReliable({ t: 'roundStart', roundNumber: nextRound, startAt: Date.now() });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `rooms/${this.roomId}`);
    }
  }

  public async leaveRoom(): Promise<void> {
    const roomId = this.roomId;
    const room = this.room;
    const uid = this.uid;
    this.cleanupListenersAndPeers();
    this.roomId = null;
    this.room = null;
    this.isHost = false;
    this.transportMode = 'offline';
    this.callbacks.onRoomUpdated(null);
    this.callbacks.onPlayersUpdated([]);
    this.callbacks.onTransportChanged('offline', 0);

    if (!roomId || !uid) return;
    try {
      await deleteDoc(doc(db, 'rooms', roomId, 'players', uid));
      if (room && room.id !== SHARED_SERVER_ROOM_ID && room.playerCount <= 1 && room.hostId === uid) {
        await deleteDoc(doc(db, 'rooms', roomId));
      } else if (room) {
        await updateDoc(doc(db, 'rooms', roomId), {
          playerCount: Math.max(0, room.playerCount - 1),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Ignore cleanup failures
    }
  }

  private closePeer(uid: string, link: PeerLink): void {
    try { link.posChannel?.close(); } catch { /* noop */ }
    try { link.evtChannel?.close(); } catch { /* noop */ }
    try { link.pc.close(); } catch { /* noop */ }
    this.peers.delete(uid);
  }

  private cleanupListenersAndPeers(): void {
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
    this.processedSignals.clear();
    for (const [uid, link] of this.peers.entries()) {
      this.closePeer(uid, link);
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.fallbackWriteTimer !== null) {
      clearInterval(this.fallbackWriteTimer);
      this.fallbackWriteTimer = null;
    }
    if (this.voxelSyncTimer !== null) {
      clearTimeout(this.voxelSyncTimer);
      this.voxelSyncTimer = null;
    }
    if (this.webRtcFallbackTimeout !== null) {
      clearTimeout(this.webRtcFallbackTimeout);
      this.webRtcFallbackTimeout = null;
    }
    this.pendingDeltas = {};
    this.latestLocalPos = null;
  }

  public dispose(): void {
    this.cleanupListenersAndPeers();
  }
}
