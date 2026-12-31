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
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

const HEARTBEAT_INTERVAL_MS = 10_000;
const STALE_INITIAL_MS = 90_000;
const STALE_LOCAL_MS = 60_000;
const FALLBACK_POS_INTERVAL_MS = 250;
const PEER_RETRY_COOLDOWN_MS = 5_000;
const PING_INTERVAL_MS = 1_200;
const WEBRTC_RX_STALE_MS = 3_500;
const WEBRTC_ACK_TIMEOUT_MS = 240;

const RELAYABLE_KINDS = new Set<ReliablePacket['t']>([
  'hit',
  'kill',
  'respawn',
  'vdmg',
  'roundStart',
  'roundEnd',
  'score',
]);

// Always deliver critical combat packets over BOTH WebRTC and Firestore relay (deduplicated via pid)
// so a one-way or half-open P2P link can never silently drop a hit, kill, or respawn.
const DUAL_SEND_KINDS = new Set<ReliablePacket['t']>([
  'hit',
  'kill',
  'respawn',
]);

let localPktSeq = 0;
function makePacketId(uid: string): string {
  localPktSeq = (localPktSeq + 1) % 1_000_000;
  return `${uid.slice(-6)}_${Date.now().toString(36)}_${localPktSeq.toString(36)}`;
}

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

function sanitizePacketForFirestore(pkt: ReliablePacket): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(pkt)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export interface NetworkCallbacks {
  onRoomUpdated: (room: RoomInfo | null) => void;
  onPlayersUpdated: (players: RoomPlayerInfo[]) => void;
  onRemotePos: (pkt: PosPacket) => void;
  onReliable: (pkt: ReliablePacket, fromUid: string) => void;
  onTransportChanged: (mode: TransportMode, peerCount: number) => void;
  onPingUpdated: (pingMs: number, peerPings: Record<string, number>) => void;
  onVoxelDeltasLoaded: (deltas: Record<string, number>, roundNumber: number) => void;
  onNetworkError?: (message: string) => void;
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
  createdAtMs: number;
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
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private peerRetryAfter = new Map<string, number>();
  private processedSignals = new Set<string>();
  private processedRelayIds = new Set<string>();
  private processedReliablePids = new Set<string>();
  private pendingAckTimers = new Map<string, number>();
  private lastWebRtcRxAt = new Map<string, number>();
  private lastFallbackPosSig = '';
  private lastErrorToastAt = 0;
  private pingSeq = 0;
  private pingTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private lastFallbackSent = 0;
  private voxelSyncTimer: number | null = null;
  private pendingDeltas: Record<string, number> = {};
  private knownPlayers: RoomPlayerInfo[] = [];
  private peerSeenTracker = new Map<string, { serverMs: number; localMs: number }>();
  private lastSyncedPlayerCount = -1;
  private lastPlayerCountSyncMs = 0;
  private webRtcFallbackTimeout: number | null = null;
  private activeRoundNumber = 1;
  private relayInitialSnapshotDone = false;
  private serverClockOffsetMs = 0;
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

    // Verify real active player count instead of blindly trusting a stale cached counter
    if (roomInfo.playerCount >= roomInfo.maxPlayers) {
      try {
        const playersSnap = await getDocs(
          query(collection(db, 'rooms', roomInfo.id, 'players'), where('roomId', '==', roomInfo.id), limit(16)),
        );
        const nowMs = Date.now();
        let activeCount = 0;
        playersSnap.forEach((docSnap) => {
          const d = docSnap.data();
          const pid = String(d.uid ?? docSnap.id);
          if (pid === this.uid) {
            activeCount++;
            return;
          }
          const updatedAtObj = d.updatedAt as { toMillis?: () => number } | undefined;
          const updatedMs = updatedAtObj && typeof updatedAtObj.toMillis === 'function' ? updatedAtObj.toMillis() : nowMs;
          if (nowMs - updatedMs > STALE_INITIAL_MS) {
            deleteDoc(doc(db, 'rooms', roomInfo.id, 'players', pid)).catch(() => {});
          } else {
            activeCount++;
          }
        });
        roomInfo.playerCount = activeCount;
        if (activeCount >= roomInfo.maxPlayers) {
          throw new Error('방 인원이 가득 찼습니다 (최대 8명).');
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('가득 찼습니다')) throw err;
      }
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
        const nextCount = clamp(roomInfo.playerCount + 1, 1, roomInfo.maxPlayers);
        await updateDoc(doc(db, 'rooms', roomInfo.id), {
          playerCount: nextCount,
          updatedAt: serverTimestamp(),
        });
        roomInfo.playerCount = nextCount;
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
    this.lastSyncedPlayerCount = roomInfo.playerCount;
    this.relayInitialSnapshotDone = false;
    this.serverClockOffsetMs = 0;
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
          const prevHostId = this.room?.hostId;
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
          this.lastSyncedPlayerCount = updated.playerCount;
          this.callbacks.onRoomUpdated(updated);

          if (prevHostId !== updated.hostId) {
            void this.reconcilePeers(this.knownPlayers);
          }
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
          const presentUids = new Set<string>();

          // Calibrate local-vs-server clock offset from our own player doc when available
          snap.forEach((docSnap) => {
            const d = docSnap.data();
            if (String(d.uid) === this.uid) {
              const obj = d.updatedAt as { toMillis?: () => number } | undefined;
              if (obj && typeof obj.toMillis === 'function') {
                this.serverClockOffsetMs = obj.toMillis() - nowMs;
              }
            }
          });
          const estimatedServerNow = nowMs + this.serverClockOffsetMs;

          snap.forEach((docSnap) => {
            const d = docSnap.data();
            const uid = String(d.uid);
            presentUids.add(uid);

            const updatedAtObj = d.updatedAt as { toMillis?: () => number } | undefined;
            const serverMs = updatedAtObj && typeof updatedAtObj.toMillis === 'function' ? updatedAtObj.toMillis() : estimatedServerNow;
            const existingLink = this.peers.get(uid);
            const peerConnected = Boolean(existingLink?.connected);

            const prevSeen = this.peerSeenTracker.get(uid);
            if (!prevSeen) {
              // First time seeing this peer: compare against server-calibrated clock to prevent skew kicks
              if (uid !== this.uid && !peerConnected && estimatedServerNow - serverMs > STALE_INITIAL_MS) {
                deleteDoc(doc(db, 'rooms', roomInfo.id, 'players', uid)).catch(() => {});
                return;
              }
              this.peerSeenTracker.set(uid, { serverMs, localMs: nowMs });
            } else {
              if (serverMs !== prevSeen.serverMs) {
                prevSeen.serverMs = serverMs;
                prevSeen.localMs = nowMs;
              } else if (uid !== this.uid && !peerConnected && nowMs - prevSeen.localMs > STALE_LOCAL_MS) {
                // Zero Firestore updates observed for 60 full seconds on our local clock (clock-skew safe)
                this.peerSeenTracker.delete(uid);
                deleteDoc(doc(db, 'rooms', roomInfo.id, 'players', uid)).catch(() => {});
                return;
              }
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

          for (const trackedUid of Array.from(this.peerSeenTracker.keys())) {
            if (!presentUids.has(trackedUid)) {
              this.peerSeenTracker.delete(trackedUid);
            }
          }

          this.knownPlayers = list;
          this.callbacks.onPlayersUpdated(list);

          // Only update room playerCount when it actually changes (rate-limited to avoid Firestore write loops)
          if (
            this.isHost &&
            this.roomId &&
            list.length !== this.lastSyncedPlayerCount &&
            nowMs - this.lastPlayerCountSyncMs > 3_000
          ) {
            this.lastSyncedPlayerCount = list.length;
            this.lastPlayerCountSyncMs = nowMs;
            updateDoc(doc(db, 'rooms', this.roomId), {
              playerCount: list.length,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }

          // Feed Firestore fallback position updates for any peer without an open WebRTC pos channel
          for (const p of list) {
            if (p.uid === this.uid) continue;
            if (!this.isPosChannelOpen(p.uid)) {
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
                ts: nowMs,
              });
            }
          }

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

    // 4) Subscribe to Firestore reliable-packet fallback relay addressed to this user
    const relayQ = query(
      collection(db, 'rooms', roomInfo.id, 'relay'),
      where('roomId', '==', roomInfo.id),
      where('toUid', '==', this.uid),
      limit(40),
    );
    this.unsubs.push(
      onSnapshot(
        relayQ,
        (snap) => {
          const isInitial = !this.relayInitialSnapshotDone;
          this.relayInitialSnapshotDone = true;
          snap.docChanges().forEach((change) => {
            if (change.type !== 'added') return;
            const pktId = change.doc.id;
            if (this.processedRelayIds.has(pktId)) return;
            this.processedRelayIds.add(pktId);
            if (this.processedRelayIds.size > 300) {
              const oldest = this.processedRelayIds.values().next().value;
              if (oldest) this.processedRelayIds.delete(oldest);
            }

            const docData = change.doc.data();
            const fromUid = String(docData.fromUid ?? '');
            const payload = docData.data as ReliablePacket | undefined;

            // Delete consumed relay doc immediately to keep Firestore clean & low-cost
            deleteDoc(doc(db, 'rooms', roomInfo.id, 'relay', pktId)).catch(() => {});

            // Discard pre-existing leftover packets on room join without comparing skewed local vs server clocks
            if (isInitial) return;
            if (!payload || !payload.t || fromUid === this.uid) return;

            this.dispatchIncomingReliable(payload, fromUid);
          });
        },
        (error) => handleFirestoreError(error, OperationType.LIST, `rooms/${roomInfo.id}/relay`),
      ),
    );

    // 5) Load existing voxel deltas once for late joiners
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

    // 6) Periodic RTT ping probe over WebRTC DataChannel
    this.pingTimer = window.setInterval(() => this.sendPingProbes(), PING_INTERVAL_MS);

    // 7) Lightweight presence heartbeat (every 10s) to keep active slots fresh
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.roomId || !this.uid) return;
      updateDoc(doc(db, 'rooms', this.roomId, 'players', this.uid), {
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);

    // 8) Periodic WebRTC reconnect check for failed/disconnected peers
    this.reconnectTimer = window.setInterval(() => {
      void this.reconcilePeers(this.knownPlayers);
    }, 4_000);

    // 9) Fallback status check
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
    const now = Date.now();
    const activeIds = new Set(players.map((p) => p.uid));

    // Close links for departed peers
    for (const [peerUid, link] of this.peers.entries()) {
      if (!activeIds.has(peerUid)) {
        this.closePeer(peerUid, link);
        this.pendingIce.delete(peerUid);
        this.peerRetryAfter.delete(peerUid);
      }
    }

    // Deterministic full-mesh P2P (max 8 players = max 7 peers):
    // Lexicographically smaller UID initiates the offer, eliminating host single-point-of-failure!
    for (const p of players) {
      if (p.uid === this.uid) continue;
      if (this.uid >= p.uid) continue;

      const existing = this.peers.get(p.uid);
      if (existing) {
        const state = existing.pc.connectionState;
        const iceState = existing.pc.iceConnectionState;
        const staleConnecting =
          !existing.connected &&
          (state === 'new' || state === 'connecting' || iceState === 'new' || iceState === 'checking') &&
          now - existing.createdAtMs > 12_000;
        const failed =
          state === 'failed' ||
          state === 'closed' ||
          iceState === 'failed' ||
          iceState === 'closed' ||
          ((state === 'disconnected' || iceState === 'disconnected') && !existing.connected);
        if (!failed && !staleConnecting) continue;

        const retryAt = this.peerRetryAfter.get(p.uid) ?? 0;
        if (now < retryAt) continue;

        this.closePeer(p.uid, existing);
        this.peerRetryAfter.set(p.uid, now + PEER_RETRY_COOLDOWN_MS);
      } else {
        const retryAt = this.peerRetryAfter.get(p.uid) ?? 0;
        if (now < retryAt) continue;
      }

      await this.createPeerLink(p.uid, true);
    }

    this.refreshTransportStatus();
  }

  private reportFirestoreError(context: string, err: unknown): void {
    const raw = err instanceof Error ? err.message : String(err);
    console.warn(`[Network:${context}]`, raw);
    const now = Date.now();
    if (now - this.lastErrorToastAt < 8_000) return;

    if (/quota exceeded|resource-exhausted/i.test(raw)) {
      this.lastErrorToastAt = now;
      this.callbacks.onNetworkError?.('서버 일일 무료 할당량(Firestore)을 초과했습니다. 자정(태평양 표준시) 이후 초기화됩니다.');
    } else if (/permission-denied|insufficient permissions/i.test(raw)) {
      this.lastErrorToastAt = now;
      this.callbacks.onNetworkError?.('멀티플레이 권한 오류(permission-denied)가 발생했습니다. 방에 다시 입장해주세요.');
    }
  }

  private isChannelHealthy(peerUid: string, dc: RTCDataChannel | null): boolean {
    const link = this.peers.get(peerUid);
    if (!link || !dc || dc.readyState !== 'open') return false;
    const s = link.pc.connectionState;
    const ice = link.pc.iceConnectionState;
    if (s === 'failed' || s === 'closed' || s === 'disconnected') return false;
    if (ice === 'failed' || ice === 'closed' || ice === 'disconnected') return false;
    const now = Date.now();
    const lastRx = this.lastWebRtcRxAt.get(peerUid) ?? 0;
    if (now - link.createdAtMs > WEBRTC_RX_STALE_MS && now - lastRx > WEBRTC_RX_STALE_MS) {
      return false;
    }
    return true;
  }

  private isPosChannelOpen(peerUid: string): boolean {
    return this.isChannelHealthy(peerUid, this.peers.get(peerUid)?.posChannel ?? null);
  }

  private isEvtChannelOpen(peerUid: string): boolean {
    return this.isChannelHealthy(peerUid, this.peers.get(peerUid)?.evtChannel ?? null);
  }

  private rememberReliablePid(pid: string): boolean {
    if (this.processedReliablePids.has(pid)) return false;
    this.processedReliablePids.add(pid);
    if (this.processedReliablePids.size > 400) {
      const oldest = this.processedReliablePids.values().next().value;
      if (oldest) this.processedReliablePids.delete(oldest);
    }
    return true;
  }

  private dispatchIncomingReliable(pkt: ReliablePacket, fromUid: string): void {
    const maybePid = (pkt as { pid?: string }).pid;
    if (maybePid && !this.rememberReliablePid(maybePid)) return;
    this.callbacks.onReliable(pkt, fromUid);
  }

  private async createPeerLink(peerUid: string, isOfferer: boolean): Promise<PeerLink> {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const link: PeerLink = {
      uid: peerUid,
      pc,
      posChannel: null,
      evtChannel: null,
      connected: false,
      iceQueue: this.pendingIce.get(peerUid) ?? [],
      remoteDescSet: false,
      pingMs: 0,
      pendingPings: new Map(),
      createdAtMs: Date.now(),
    };
    this.pendingIce.delete(peerUid);
    this.peers.set(peerUid, link);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void this.sendSignal(peerUid, 'ice', JSON.stringify(ev.candidate.toJSON()));
      }
    };

    pc.oniceconnectionstatechange = () => {
      const ice = pc.iceConnectionState;
      if (ice === 'connected' || ice === 'completed') {
        if (this.isPosChannelOpen(peerUid) || this.isEvtChannelOpen(peerUid)) {
          link.connected = true;
          this.peerRetryAfter.delete(peerUid);
          this.refreshTransportStatus();
        }
      } else if (ice === 'failed' || ice === 'closed' || ice === 'disconnected') {
        link.connected = false;
        this.peerRetryAfter.set(peerUid, Date.now() + PEER_RETRY_COOLDOWN_MS);
        this.refreshTransportStatus();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        link.connected = true;
        this.peerRetryAfter.delete(peerUid);
        this.refreshTransportStatus();
      } else if (
        pc.connectionState === 'disconnected' ||
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed'
      ) {
        link.connected = false;
        this.peerRetryAfter.set(peerUid, Date.now() + PEER_RETRY_COOLDOWN_MS);
        this.refreshTransportStatus();
      }
    };

    const wirePosChannel = (dc: RTCDataChannel) => {
      link.posChannel = dc;
      dc.onopen = () => {
        link.connected = true;
        this.peerRetryAfter.delete(peerUid);
        this.refreshTransportStatus();
      };
      dc.onclose = () => {
        link.connected = this.isEvtChannelOpen(peerUid);
        this.refreshTransportStatus();
      };
      dc.onmessage = (ev) => {
        try {
          this.lastWebRtcRxAt.set(peerUid, Date.now());
          const pkt = JSON.parse(String(ev.data)) as PosPacket;
          if (pkt && pkt.t === 'pos' && pkt.u !== this.uid) {
            this.callbacks.onRemotePos(pkt);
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
        this.lastWebRtcRxAt.set(peerUid, Date.now());
        this.peerRetryAfter.delete(peerUid);
        this.refreshTransportStatus();
        // Probe immediately so bidirectional health is verified in <50ms for both offerer & answerer
        this.pingSeq++;
        link.pendingPings.set(this.pingSeq, performance.now());
        this.sendReliableToPeer(link, { t: 'ping', id: this.pingSeq, ts: Date.now() });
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
      dc.onclose = () => {
        link.connected = this.isPosChannelOpen(peerUid);
        this.refreshTransportStatus();
      };
      dc.onmessage = (ev) => {
        try {
          this.lastWebRtcRxAt.set(peerUid, Date.now());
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
          if (pkt.t === 'ack') {
            const ackKey = `${pkt.pid}:${peerUid}`;
            const timer = this.pendingAckTimers.get(ackKey);
            if (timer !== undefined) {
              clearTimeout(timer);
              this.pendingAckTimers.delete(ackKey);
            }
            return;
          }

          // Acknowledge critical combat packets immediately so sender skips Firestore relay when healthy
          const maybePid = (pkt as { pid?: string }).pid;
          if (maybePid && DUAL_SEND_KINDS.has(pkt.t)) {
            this.sendReliableToPeer(link, { t: 'ack', pid: maybePid });
          }

          this.dispatchIncomingReliable(pkt, peerUid);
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
        if (!link || link.pc.signalingState !== 'have-local-offer') return;
        await link.pc.setRemoteDescription(new RTCSessionDescription(parsed));
        link.remoteDescSet = true;
        for (const c of link.iceQueue) {
          await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        link.iceQueue = [];
      } else if (kind === 'ice') {
        if (!link) {
          const buf = this.pendingIce.get(fromUid) ?? [];
          if (buf.length < 32) {
            buf.push(parsed);
            this.pendingIce.set(fromUid, buf);
          }
          return;
        }
        if (link.remoteDescSet) {
          await link.pc.addIceCandidate(new RTCIceCandidate(parsed)).catch(() => {});
        } else if (link.iceQueue.length < 32) {
          link.iceQueue.push(parsed);
        }
      }
    } catch {
      // Malformed/stale signal safely ignored
    } finally {
      deleteDoc(doc(db, 'rooms', this.roomId, 'signals', sigId)).catch(() => {});
    }
  }

  private async sendSignal(toUid: string, kind: 'offer' | 'answer' | 'ice', payload: string): Promise<void> {
    if (!this.roomId || !this.uid || payload.length > 7900) return;
    try {
      await addDoc(collection(db, 'rooms', this.roomId, 'signals'), {
        roomId: this.roomId,
        fromUid: this.uid,
        toUid,
        kind,
        payload,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      this.reportFirestoreError('sendSignal', err);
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
    this.pingMs = count > 0 ? Math.round(sum / count) : this.transportMode === 'fallback' ? 110 : 0;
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
    const raw = JSON.stringify(pkt);
    this.broadcastPosRaw(raw);

    // Fallback: write throttled (~5Hz) to Firestore whenever any remote peer lacks an open WebRTC pos channel
    const hasDisconnectedRemote = this.knownPlayers.some((p) => {
      if (p.uid === this.uid) return false;
      return !this.isPosChannelOpen(p.uid);
    });
    if (hasDisconnectedRemote && !pkt.bot) {
      const now = performance.now();
      if (now - this.lastFallbackSent > FALLBACK_POS_INTERVAL_MS) {
        this.lastFallbackSent = now;
        this.flushFallbackPos(pkt);
      }
    }
  }

  private flushFallbackPos(pkt: PosPacket): void {
    if (!this.roomId || !this.uid) return;
    const hp = Math.round(clamp(pkt.h, 0, MAX_HEALTH));
    const posX = clamp(Number(pkt.x.toFixed(2)), -95, 95);
    const posY = clamp(Number(pkt.y.toFixed(2)), -5, 45);
    const posZ = clamp(Number(pkt.z.toFixed(2)), -95, 95);
    const yaw = wrapYaw(Number(pkt.yaw.toFixed(3)));
    const pitch = clamp(Number(pkt.p.toFixed(3)), -3.5, 3.5);
    const sig = `${pkt.w}|${hp}|${posX}|${posY}|${posZ}|${yaw.toFixed(2)}|${pitch.toFixed(2)}|${pkt.s}`;
    // Skip no-op Firestore writes when standing completely still to conserve free-tier write quota
    if (sig === this.lastFallbackPosSig) return;
    this.lastFallbackPosSig = sig;

    updateDoc(doc(db, 'rooms', this.roomId, 'players', this.uid), {
      weaponId: pkt.w,
      hp,
      posX,
      posY,
      posZ,
      yaw,
      pitch,
      moveState: pkt.s,
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      this.lastFallbackPosSig = '';
      this.reportFirestoreError('fallbackPos', err);
    });
  }

  private writeRelayDoc(roomId: string, toUid: string, pkt: ReliablePacket): void {
    const cleanPayload = sanitizePacketForFirestore(pkt);
    addDoc(collection(db, 'rooms', roomId, 'relay'), {
      roomId,
      fromUid: this.uid,
      toUid,
      kind: pkt.t,
      data: cleanPayload,
      createdAt: serverTimestamp(),
    }).catch((err) => {
      this.reportFirestoreError(`relay:${pkt.t}`, err);
    });
  }

  public sendReliable(pkt: ReliablePacket): void {
    if (!this.roomId || !this.uid) return;

    const isCritical = DUAL_SEND_KINDS.has(pkt.t);
    const enriched: ReliablePacket =
      isCritical && !(pkt as { pid?: string }).pid
        ? ({ ...pkt, pid: makePacketId(this.uid) } as ReliablePacket)
        : pkt;

    // 1) Always try low-latency WebRTC DataChannel first
    this.broadcastReliableRaw(JSON.stringify(enriched));

    // 2) Firestore relay guarantee:
    // - If peer's WebRTC channel is unhealthy, relay immediately.
    // - For critical hit/kill/respawn over an apparently open WebRTC channel, wait for WebRTC ACK
    //   and automatically relay to Firestore if unacknowledged (fixes one-way P2P & saves write quota!).
    if (!RELAYABLE_KINDS.has(enriched.t)) return;

    const roomId = this.roomId;
    const targets: string[] = [];
    if (enriched.t === 'hit') {
      const targetUid = enriched.target.startsWith('bot-') ? this.room?.hostId : enriched.target;
      if (targetUid && targetUid !== this.uid) {
        targets.push(targetUid);
      }
    } else {
      for (const p of this.knownPlayers) {
        if (p.uid === this.uid) continue;
        targets.push(p.uid);
      }
    }

    if (targets.length === 0) return;

    const pid = (enriched as { pid?: string }).pid;
    for (const toUid of targets) {
      if (!this.isEvtChannelOpen(toUid)) {
        this.writeRelayDoc(roomId, toUid, enriched);
      } else if (isCritical && pid) {
        const ackKey = `${pid}:${toUid}`;
        if (this.pendingAckTimers.has(ackKey)) continue;
        const timer = window.setTimeout(() => {
          this.pendingAckTimers.delete(ackKey);
          if (this.roomId === roomId) {
            this.writeRelayDoc(roomId, toUid, enriched);
          }
        }, WEBRTC_ACK_TIMEOUT_MS);
        this.pendingAckTimers.set(ackKey, timer);
      }
    }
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
    if (keys.length > 2200) return;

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
    const suffix = `:${uid}`;
    for (const [k, timer] of this.pendingAckTimers.entries()) {
      if (k.endsWith(suffix)) {
        clearTimeout(timer);
        this.pendingAckTimers.delete(k);
      }
    }
    try { link.posChannel?.close(); } catch { /* noop */ }
    try { link.evtChannel?.close(); } catch { /* noop */ }
    try { link.pc.close(); } catch { /* noop */ }
    this.peers.delete(uid);
  }

  private cleanupListenersAndPeers(): void {
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
    this.processedSignals.clear();
    this.processedRelayIds.clear();
    this.processedReliablePids.clear();
    for (const t of this.pendingAckTimers.values()) clearTimeout(t);
    this.pendingAckTimers.clear();
    this.lastWebRtcRxAt.clear();
    this.lastFallbackPosSig = '';
    this.pendingIce.clear();
    this.peerRetryAfter.clear();
    this.peerSeenTracker.clear();
    this.knownPlayers = [];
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
    if (this.reconnectTimer !== null) {
      clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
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
    this.lastSyncedPlayerCount = -1;
  }

  public dispose(): void {
    this.cleanupListenersAndPeers();
  }
}
