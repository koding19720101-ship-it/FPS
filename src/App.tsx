import { onAuthStateChanged, type User } from 'firebase/auth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GameHud } from './components/GameHud';
import { LobbyOverlay } from './components/LobbyOverlay';
import { auth, signInWithGoogle, signOutUser } from './firebase';
import { soundEngine } from './game/audio';
import { FpsGameEngine } from './game/engine';
import {
  generateRandomNickname,
  loadMouseSensitivity,
  loadOrCreateGuestIdentity,
  saveNickname,
} from './game/guestIdentity';
import { NetworkManager, SHARED_SERVER_ROOM_ID } from './game/network';
import {
  MATCH_DURATION_SEC,
  MAX_HEALTH,
  TARGET_KILLS_DEFAULT,
  type GamePhase,
  type HudSnapshot,
  type RoomInfo,
  type RoomPlayerInfo,
  type ScoreboardRow,
  type WeaponId,
} from './game/types';

const INITIAL_HUD: HudSnapshot = {
  hp: MAX_HEALTH,
  maxHp: MAX_HEALTH,
  weaponId: 'ak47',
  ammo: 30,
  magSize: 30,
  isReloading: false,
  reloadProgress: 0,
  isAds: false,
  isSliding: false,
  slideCooldownRatio: 1,
  canSlideCancel: false,
  crosshairSpread: 12,
  hitMarkerType: 'none',
  damageFlash: 0,
  damageDirAngle: null,
  isDead: false,
  respawnTimer: 0,
  killerName: '',
  killerWeapon: null,
  timeRemaining: MATCH_DURATION_SEC,
  targetKills: TARGET_KILLS_DEFAULT,
  kills: 0,
  deaths: 0,
  leaderName: '-',
  leaderKills: 0,
  pingMs: 0,
  transportMode: 'offline',
  peerCount: 0,
  killFeed: [],
  scoreboard: [],
  isPointerLocked: false,
  mouseSensitivity: 1.0,
  voxelsBroken: 0,
  roundNumber: 1,
};

function GameShell() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<FpsGameEngine | null>(null);
  const netRef = useRef<NetworkManager | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [guestIdentity] = useState(() => loadOrCreateGuestIdentity());
  const [nickname, setNickname] = useState(() => guestIdentity.displayName);
  const [sensitivity, setSensitivity] = useState(() => loadMouseSensitivity());
  const [phase, setPhase] = useState<GamePhase>('lobby');
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [roomPlayers, setRoomPlayers] = useState<RoomPlayerInfo[]>([]);
  const [publicRooms, setPublicRooms] = useState<RoomInfo[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [selectedWeapon, setSelectedWeapon] = useState<WeaponId>('ak47');
  const [hud, setHud] = useState<HudSnapshot>({ ...INITIAL_HUD, mouseSensitivity: loadMouseSensitivity() });
  const [errorText, setErrorText] = useState('');
  const [busy, setBusy] = useState(false);
  const [muted, setMuted] = useState(false);
  const [matchWinner, setMatchWinner] = useState<{
    name: string;
    kills: number;
    scoreboard: ScoreboardRow[];
  } | null>(null);

  const activeUid = user ? user.uid : guestIdentity.uid;
  const activeName = nickname.trim() || guestIdentity.displayName;
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;

  const refreshRooms = useCallback(async () => {
    const net = netRef.current;
    if (!net) return;
    setLoadingRooms(true);
    try {
      const list = await net.listPublicRooms();
      setPublicRooms(list);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '방 목록을 불러오지 못했습니다.');
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  // Initialize Three.js engine & Firebase/WebRTC NetworkManager once
  useEffect(() => {
    if (!mountRef.current) return;

    const engine = new FpsGameEngine(mountRef.current, {
      onHudUpdate: (snap) => setHud(snap),
      onPhaseChange: (nextPhase) => setPhase(nextPhase),
      onMatchEnded: (name, kills, scoreboard) => {
        setMatchWinner({ name, kills, scoreboard });
      },
    });
    engineRef.current = engine;

    const net = new NetworkManager({
      onRoomUpdated: (updated) => {
        setRoom(updated);
        if (updated) {
          engine.setTargetKills(updated.targetKills);
        }
      },
      onPlayersUpdated: (players) => {
        setRoomPlayers(players);
        engine.syncRosterPlayers(players.map((p) => p.uid));
      },
      onRemotePos: (pkt) => engine.handleRemotePos(pkt),
      onReliable: (pkt) => engine.handleReliablePacket(pkt),
      onTransportChanged: (mode, peerCount) => engine.setTransportStatus(mode, peerCount),
      onPingUpdated: (pingMs, peerPings) => engine.setPingStats(pingMs, peerPings),
      onVoxelDeltasLoaded: (deltas, roundNumber) => engine.applyVoxelDeltas(deltas, roundNumber),
      onNetworkError: (msg) => {
        setErrorText(msg);
        window.setTimeout(() => {
          setErrorText((prev) => (prev === msg ? '' : prev));
        }, 7000);
      },
    });
    net.setIdentity(guestIdentity.uid, guestIdentity.displayName);
    engine.setLocalIdentity(guestIdentity.uid, guestIdentity.displayName);
    netRef.current = net;
    engine.attachNetwork(net);

    void refreshRooms();

    const onPageHide = () => {
      void net.leaveRoom();
    };
    window.addEventListener('pagehide', onPageHide);

    return () => {
      window.removeEventListener('pagehide', onPageHide);
      void net.leaveRoom();
      net.dispose();
      engine.dispose();
      engineRef.current = null;
      netRef.current = null;
    };
  }, [guestIdentity.displayName, guestIdentity.uid, refreshRooms]);

  // Keep lobby slider synced with [ / ] hotkeys inside the engine
  useEffect(() => {
    setSensitivity(hud.mouseSensitivity);
  }, [hud.mouseSensitivity]);

  // Auth readiness gate (optional Google account upgrade)
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (netRef.current && engineRef.current) {
        if (currentUser) {
          const displayName =
            currentUser.displayName?.slice(0, 20) ||
            currentUser.email?.split('@')[0]?.slice(0, 20) ||
            guestIdentity.displayName;
          setNickname(displayName);
          netRef.current.setIdentity(currentUser.uid, displayName);
          engineRef.current.setLocalIdentity(currentUser.uid, displayName);
        } else {
          const name = nicknameRef.current || guestIdentity.displayName;
          netRef.current.setIdentity(guestIdentity.uid, name);
          engineRef.current.setLocalIdentity(guestIdentity.uid, name);
        }
        void refreshRooms();
      }
    });
    return unsub;
  }, [guestIdentity.displayName, guestIdentity.uid, refreshRooms]);

  const handleSignIn = async () => {
    setErrorText('');
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '로그인에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setErrorText('');
    await netRef.current?.leaveRoom();
    await signOutUser();
    setRoom(null);
    netRef.current?.setIdentity(guestIdentity.uid, guestIdentity.displayName);
    engineRef.current?.setLocalIdentity(guestIdentity.uid, guestIdentity.displayName);
    setNickname(guestIdentity.displayName);
    engineRef.current?.returnToLobby();
    void refreshRooms();
  };

  const handleNicknameChange = (next: string) => {
    const cleaned = next.slice(0, 20);
    setNickname(cleaned);
    const saved = saveNickname(cleaned || guestIdentity.displayName);
    netRef.current?.setIdentity(activeUid, saved);
    engineRef.current?.setLocalIdentity(activeUid, saved);
  };

  const handleRerollNickname = () => {
    const next = generateRandomNickname();
    setNickname(next);
    saveNickname(next);
    netRef.current?.setIdentity(activeUid, next);
    engineRef.current?.setLocalIdentity(activeUid, next);
  };

  const handleSensitivityChange = (val: number) => {
    const next = engineRef.current?.setMouseSensitivity(val) ?? val;
    setSensitivity(next);
  };

  const handleJoinSharedServer = async (botCount = 3) => {
    if (!netRef.current || !engineRef.current) return;
    setErrorText('');
    setMatchWinner(null);
    soundEngine.unlock();
    const finalName = saveNickname(activeName);
    setNickname(finalName);
    netRef.current.setIdentity(activeUid, finalName);
    engineRef.current.setLocalIdentity(activeUid, finalName);
    setBusy(true);
    try {
      const joined = await netRef.current.joinSharedServer(selectedWeapon, botCount);
      setRoom(joined);
      engineRef.current.startMultiplayerMatch(
        selectedWeapon,
        joined.botCount,
        joined.hostId === activeUid,
        joined.roundNumber,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '통합 서버 입장에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartBotPractice = (botCount: number) => {
    setErrorText('');
    setMatchWinner(null);
    soundEngine.unlock();
    engineRef.current?.startBotPractice(selectedWeapon, botCount);
  };

  const handleCreateRoom = async (name: string, isPublic: boolean, botCount: number) => {
    setErrorText('');
    if (!isPublic && !user) {
      setErrorText('비공개 방은 Google 로그인 후 만들 수 있습니다. 공개 방은 로그인 없이 바로 생성됩니다.');
      return;
    }
    const finalName = saveNickname(activeName);
    netRef.current?.setIdentity(activeUid, finalName);
    engineRef.current?.setLocalIdentity(activeUid, finalName);
    setBusy(true);
    try {
      const created = await netRef.current!.createRoom({
        name,
        isPublic: user ? isPublic : true,
        botCount,
        weaponId: selectedWeapon,
      });
      setRoom(created);
      engineRef.current?.setPhase('room_lobby');
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '방 생성에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRoomByCode = async (code: string) => {
    setErrorText('');
    const finalName = saveNickname(activeName);
    netRef.current?.setIdentity(activeUid, finalName);
    engineRef.current?.setLocalIdentity(activeUid, finalName);
    setBusy(true);
    try {
      const joined =
        code.trim().toUpperCase() === SHARED_SERVER_ROOM_ID
          ? await netRef.current!.joinSharedServer(selectedWeapon, 3)
          : await netRef.current!.joinRoom(code, selectedWeapon);
      setRoom(joined);
      if (joined.status === 'playing' || joined.id === SHARED_SERVER_ROOM_ID) {
        setMatchWinner(null);
        engineRef.current?.startMultiplayerMatch(
          selectedWeapon,
          joined.botCount,
          joined.hostId === activeUid,
          joined.roundNumber,
        );
      } else {
        engineRef.current?.setPhase('room_lobby');
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '방 입장에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartRoomMatch = async () => {
    if (!room || !netRef.current || !engineRef.current) return;
    setErrorText('');
    setMatchWinner(null);
    const isHost = room.hostId === activeUid;
    if (isHost) {
      try {
        await netRef.current.startMatch(room.botCount);
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : '매치를 시작하지 못했습니다.');
        return;
      }
    }
    engineRef.current.startMultiplayerMatch(selectedWeapon, room.botCount, isHost, room.roundNumber);
  };

  const handleLeaveRoom = async () => {
    setErrorText('');
    setMatchWinner(null);
    await netRef.current?.leaveRoom();
    engineRef.current?.returnToLobby();
    void refreshRooms();
  };

  const handleRestartMatch = async () => {
    setMatchWinner(null);
    if (hud.transportMode === 'offline') {
      engineRef.current?.startBotPractice(selectedWeapon, 5);
      return;
    }
    if (netRef.current?.isHost && room) {
      await netRef.current.restartRound();
      engineRef.current?.startMultiplayerMatch(selectedWeapon, room.botCount, true, room.roundNumber + 1);
    }
  };

  const handleSelectWeapon = (id: WeaponId) => {
    setSelectedWeapon(id);
    engineRef.current?.equipWeapon(id, phase === 'playing' || phase === 'paused');
    if (room && netRef.current) {
      void netRef.current.updateLocalScoreAndLoadout(hud.kills, hud.deaths, id, hud.hp);
    }
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    soundEngine.setMuted(next);
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#0f1720]">
      {/* Dedicated WebGL canvas container isolated from React HUD state updates */}
      <div ref={mountRef} className="fixed inset-0 h-full w-full" />

      {(phase === 'lobby' || phase === 'room_lobby') && (
        <LobbyOverlay
          user={user}
          authReady={authReady}
          nickname={nickname}
          sensitivity={sensitivity}
          isRoomLobby={phase === 'room_lobby'}
          room={room}
          roomPlayers={roomPlayers}
          publicRooms={publicRooms}
          loadingRooms={loadingRooms}
          selectedWeapon={selectedWeapon}
          errorText={errorText}
          busy={busy}
          muted={muted}
          onNicknameChange={handleNicknameChange}
          onRerollNickname={handleRerollNickname}
          onSensitivityChange={handleSensitivityChange}
          onSelectWeapon={handleSelectWeapon}
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
          onJoinSharedServer={handleJoinSharedServer}
          onStartBotPractice={handleStartBotPractice}
          onCreateRoom={handleCreateRoom}
          onJoinRoomByCode={handleJoinRoomByCode}
          onRefreshRooms={refreshRooms}
          onStartRoomMatch={handleStartRoomMatch}
          onLeaveRoom={handleLeaveRoom}
          onToggleMute={handleToggleMute}
          activeUid={activeUid}
        />
      )}

      {(phase === 'playing' || phase === 'paused' || phase === 'ended') && (
        <GameHud
          hud={hud}
          phase={phase}
          room={room}
          isHost={Boolean(room && room.hostId === activeUid)}
          muted={muted}
          matchWinner={matchWinner}
          onResume={() => engineRef.current?.resumeGame()}
          onPause={() => engineRef.current?.setPhase('paused')}
          onSelectWeapon={handleSelectWeapon}
          onSensitivityChange={handleSensitivityChange}
          onRestart={handleRestartMatch}
          onLeave={handleLeaveRoom}
          onToggleMute={handleToggleMute}
          onTouchMove={(x, z) => engineRef.current?.setTouchMove(x, z)}
          onTouchLook={(dx, dy) => engineRef.current?.applyTouchLook(dx, dy)}
          onTouchFire={(active) => engineRef.current?.setTouchFire(active)}
          onTouchToggleAds={() => engineRef.current?.toggleTouchAds()}
          onTouchReload={() => engineRef.current?.triggerReload()}
          onTouchSlide={() => engineRef.current?.triggerSlide()}
          onTouchJump={() => engineRef.current?.triggerJumpOrSlideCancel()}
        />
      )}

      {errorText && (phase === 'playing' || phase === 'paused' || phase === 'ended') && (
        <div className="pointer-events-none fixed left-1/2 top-24 z-30 max-w-md -translate-x-1/2 border border-red-400/50 bg-[#2b1416]/92 px-4 py-2 text-center text-xs font-medium text-red-100">
          {errorText}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <GameShell />
    </ErrorBoundary>
  );
}
