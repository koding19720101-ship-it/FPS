import type { User } from 'firebase/auth';
import {
  Check,
  Copy,
  Crosshair,
  Dices,
  LogIn,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useState } from 'react';
import type { RoomInfo, RoomPlayerInfo, WeaponId } from '../game/types';
import { WEAPON_LIST } from '../game/weapons';

interface LobbyOverlayProps {
  user: User | null;
  authReady: boolean;
  activeUid: string;
  nickname: string;
  sensitivity: number;
  isRoomLobby: boolean;
  room: RoomInfo | null;
  roomPlayers: RoomPlayerInfo[];
  publicRooms: RoomInfo[];
  loadingRooms: boolean;
  selectedWeapon: WeaponId;
  errorText: string;
  busy: boolean;
  muted: boolean;
  onNicknameChange: (name: string) => void;
  onRerollNickname: () => void;
  onSensitivityChange: (value: number) => void;
  onSelectWeapon: (id: WeaponId) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onJoinSharedServer: (botCount: number) => void;
  onStartBotPractice: (botCount: number) => void;
  onCreateRoom: (name: string, isPublic: boolean, botCount: number) => void;
  onJoinRoomByCode: (code: string) => void;
  onRefreshRooms: () => void;
  onStartRoomMatch: () => void;
  onLeaveRoom: () => void;
  onToggleMute: () => void;
}

export function LobbyOverlay({
  user,
  authReady,
  activeUid,
  nickname,
  sensitivity,
  isRoomLobby,
  room,
  roomPlayers,
  publicRooms,
  loadingRooms,
  selectedWeapon,
  errorText,
  busy,
  muted,
  onNicknameChange,
  onRerollNickname,
  onSensitivityChange,
  onSelectWeapon,
  onSignIn,
  onSignOut,
  onJoinSharedServer,
  onStartBotPractice,
  onCreateRoom,
  onJoinRoomByCode,
  onRefreshRooms,
  onStartRoomMatch,
  onLeaveRoom,
  onToggleMute,
}: LobbyOverlayProps) {
  const [roomName, setRoomName] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [botCount, setBotCount] = useState(3);
  const [isPublic, setIsPublic] = useState(true);
  const [copied, setCopied] = useState(false);

  const isHost = Boolean(room && room.hostId === activeUid);

  const handleCopyCode = () => {
    if (!room) return;
    void navigator.clipboard.writeText(room.roomCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-5 md:p-7">
      {/* Top Bar (3-zone contract) */}
      <header className="pointer-events-auto flex items-center justify-between gap-8 border-b border-white/15 bg-[#0f1720]/82 px-5 py-3">
        <span className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          Voxel Breach
        </span>

        <div className="hidden md:flex items-center gap-4 text-xs text-slate-300 whitespace-nowrap shrink-0">
          <span>자유전 (최대 8명)</span>
          <span aria-hidden="true">·</span>
          <span>체력 150</span>
          <span aria-hidden="true">·</span>
          <span>Q 슬라이딩 / Space 점프 캔슬</span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={onToggleMute}
            aria-label={muted ? '소리 켜기' : '소리 끄기'}
            className="flex h-9 w-9 items-center justify-center border border-white/15 bg-white/5 text-slate-200 transition-colors hover:bg-white/12 whitespace-nowrap shrink-0"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>

          {!authReady ? (
            <span className="text-xs text-slate-400 whitespace-nowrap shrink-0">확인 중</span>
          ) : user ? (
            <button
              onClick={onSignOut}
              className="flex items-center gap-2 border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-100 transition-colors hover:bg-white/12 whitespace-nowrap shrink-0"
            >
              <span className="max-w-[120px] truncate">{user.displayName || user.email}</span>
              <LogOut className="h-3.5 w-3.5 text-slate-300" />
            </button>
          ) : (
            <button
              onClick={onSignIn}
              disabled={busy}
              className="flex items-center gap-2 bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <LogIn className="h-3.5 w-3.5" />
              Google 로그인
            </button>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <main className="pointer-events-auto my-auto flex w-full max-w-6xl mx-auto flex-col gap-5 py-4">
        {errorText && (
          <div className="border border-red-400/50 bg-[#2b1416]/90 px-4 py-2.5 text-xs font-medium text-red-200">
            {errorText}
          </div>
        )}

        {isRoomLobby && room ? (
          /* Active Room Waiting Screen */
          <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
            <section className="md:col-span-7 border border-white/15 bg-[#0f1720]/86 p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-white">
                    {room.name}
                  </h1>
                  <p className="mt-1 text-xs text-slate-300">
                    도심 시가지 복셀 아레나 · 목표 {room.targetKills}킬 · 봇 {room.botCount}명 · 라운드 {room.roundNumber}
                  </p>
                </div>

                <button
                  onClick={handleCopyCode}
                  className="flex items-center gap-2 border border-amber-400/50 bg-amber-500/15 px-3.5 py-2 font-mono text-sm font-semibold text-amber-300 transition-colors hover:bg-amber-500/25 whitespace-nowrap shrink-0"
                >
                  <span>{room.roomCode}</span>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </button>
              </div>

              <div className="mt-4">
                <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                  <span>참가자 ({roomPlayers.length}/{room.maxPlayers})</span>
                </div>
                <div className="divide-y divide-white/10 border border-white/10 bg-[#0b1118]/75">
                  {roomPlayers.map((p) => (
                    <div key={p.uid} className="flex items-center justify-between px-4 py-2.5 text-sm">
                      <div className="flex items-center gap-3 min-w-0">
                        <Users className="h-4 w-4 text-slate-400 shrink-0" />
                        <span className="truncate font-medium text-white">{p.displayName}</span>
                        {p.uid === room.hostId && (
                          <span className="text-xs font-medium text-amber-400 whitespace-nowrap shrink-0">방장</span>
                        )}
                      </div>
                      <span className="font-mono text-xs text-slate-300 uppercase shrink-0">
                        {p.weaponId}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                {isHost ? (
                  <button
                    onClick={onStartRoomMatch}
                    disabled={busy}
                    className="flex items-center gap-2 bg-amber-500 px-6 py-3 font-display text-sm font-bold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <Play className="h-4 w-4" />
                    매치 시작
                  </button>
                ) : (
                  <button
                    onClick={onStartRoomMatch}
                    disabled={busy || room.status !== 'playing'}
                    className="flex items-center gap-2 bg-amber-500 px-6 py-3 font-display text-sm font-bold text-slate-950 transition-colors hover:bg-amber-400 disabled:bg-white/10 disabled:text-slate-400 whitespace-nowrap shrink-0"
                  >
                    <Play className="h-4 w-4" />
                    {room.status === 'playing' ? '진행 중인 매치 합류' : '방장의 시작 대기 중'}
                  </button>
                )}

                <button
                  onClick={onLeaveRoom}
                  className="border border-white/15 bg-white/5 px-5 py-3 text-sm font-medium text-slate-200 transition-colors hover:bg-white/12 whitespace-nowrap shrink-0"
                >
                  방 나가기
                </button>
              </div>
            </section>

            <section className="md:col-span-5 border border-white/15 bg-[#0f1720]/86 p-6 flex flex-col justify-between">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">
                  전투 조작 안내
                </h2>
                <div className="mt-3 space-y-2 text-xs text-slate-300 tabular-nums">
                  <div className="flex justify-between border-b border-white/10 pb-1.5">
                    <span>이동 / 달리기</span>
                    <span className="font-mono text-white">WASD / Shift</span>
                  </div>
                  <div className="flex justify-between border-b border-white/10 pb-1.5">
                    <span>슬라이딩</span>
                    <span className="font-mono text-amber-300">Q</span>
                  </div>
                  <div className="flex justify-between border-b border-white/10 pb-1.5">
                    <span>슬라이드 캔슬 점프</span>
                    <span className="font-mono text-amber-300">Q → Space</span>
                  </div>
                  <div className="flex justify-between border-b border-white/10 pb-1.5">
                    <span>사격 / 정밀 조준(스코프)</span>
                    <span className="font-mono text-white">좌클릭 / 우클릭</span>
                  </div>
                  <div className="flex justify-between border-b border-white/10 pb-1.5">
                    <span>재장전 / 무기 교체</span>
                    <span className="font-mono text-white">R / 1–5 · 휠</span>
                  </div>
                  <div className="flex justify-between">
                    <span>점수판 / 일시정지</span>
                    <span className="font-mono text-white">Tab / ESC</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        ) : (
          /* Main Lobby: Quick Play + Create Room + Join Room */
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Primary Action: Quick Play & Room Create */}
            <section className="lg:col-span-5 border border-white/15 bg-[#0f1720]/86 p-6 flex flex-col justify-between gap-5">
              <div>
                <h1 className="font-display text-3xl font-bold leading-tight text-white [text-wrap:balance]">
                  Voxel Breach
                </h1>
              </div>

              <div className="space-y-2.5 border-t border-white/10 pt-4">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
                  <span>닉네임 (로그인 불필요)</span>
                  <button
                    onClick={onRerollNickname}
                    className="flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200 whitespace-nowrap shrink-0"
                  >
                    <Dices className="h-3.5 w-3.5" />
                    랜덤 변경
                  </button>
                </div>
                <input
                  type="text"
                  value={nickname}
                  maxLength={20}
                  onChange={(e) => onNicknameChange(e.target.value)}
                  placeholder="랜덤 닉네임"
                  className="w-full border border-white/15 bg-[#0a1017] px-3 py-2 text-xs font-medium text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />

                <div className="flex items-center justify-between text-xs text-slate-300 pt-1">
                  <span>마우스 감도</span>
                  <span className="font-mono text-amber-300 tabular-nums">{sensitivity.toFixed(2)}×</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={3.0}
                  step={0.05}
                  value={sensitivity}
                  onChange={(e) => onSensitivityChange(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />

                <div className="flex items-center justify-between text-xs text-slate-300 pt-1">
                  <span>봇 인원</span>
                  <div className="flex items-center gap-1">
                    {[0, 3, 5].map((cnt) => (
                      <button
                        key={cnt}
                        onClick={() => setBotCount(cnt)}
                        className={`px-2.5 py-1 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                          botCount === cnt
                            ? 'bg-amber-500 font-semibold text-slate-950'
                            : 'bg-white/5 text-slate-300 hover:bg-white/12'
                        }`}
                      >
                        {cnt}명
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  onClick={() => onJoinSharedServer(botCount)}
                  disabled={busy}
                  className="flex w-full items-center justify-center gap-2 bg-amber-500 px-5 py-3 font-display text-sm font-bold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Users className="h-4 w-4" />
                  통합 서버 바로 입장 (로그인 불필요)
                </button>

                <button
                  onClick={() => onStartBotPractice(Math.max(1, botCount))}
                  className="flex w-full items-center justify-center gap-2 border border-white/15 bg-white/5 px-5 py-2 text-xs font-semibold text-slate-200 transition-colors hover:bg-white/12 whitespace-nowrap shrink-0"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  혼자 봇 연습
                </button>
              </div>

              {/* Create Multiplayer Room */}
              <div className="space-y-2.5 border-t border-white/10 pt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">멀티플레이 방 만들기</span>
                  <button
                    onClick={() => setIsPublic((v) => !v)}
                    className="text-slate-300 hover:text-amber-300 whitespace-nowrap shrink-0"
                  >
                    {isPublic ? '공개 방' : '비공개 (코드)'}
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={roomName}
                    maxLength={36}
                    onChange={(e) => setRoomName(e.target.value)}
                    placeholder="방 이름 (예: 강남 골목 난투)"
                    className="min-w-0 flex-1 border border-white/15 bg-[#0a1017] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    onClick={() => onCreateRoom(roomName, isPublic, botCount)}
                    disabled={busy}
                    className="flex items-center gap-1.5 border border-amber-400/50 bg-amber-500/20 px-4 py-2 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/30 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    생성
                  </button>
                </div>
              </div>
            </section>

            {/* Join by Code & Public Room Browser */}
            <section className="lg:col-span-7 border border-white/15 bg-[#0f1720]/86 p-6 flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-lg font-semibold text-white">
                  방 코드 입장 및 공개 방
                </h2>
                <button
                  onClick={onRefreshRooms}
                  disabled={loadingRooms}
                  className="flex items-center gap-1.5 border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-slate-200 transition-colors hover:bg-white/12 disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingRooms ? 'animate-spin' : ''}`} />
                  새로고침
                </button>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={joinCode}
                  maxLength={6}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                  placeholder="6자리 방 코드 (통합 서버: MAIN01)"
                  className="min-w-0 flex-1 border border-white/15 bg-[#0a1017] px-3 py-2.5 font-mono text-xs uppercase tracking-widest text-white placeholder:tracking-normal placeholder:font-sans placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />
                <button
                  onClick={() => onJoinRoomByCode(joinCode)}
                  disabled={busy || joinCode.length !== 6}
                  className="bg-slate-100 px-5 py-2.5 text-xs font-bold text-slate-950 transition-colors hover:bg-white disabled:bg-white/10 disabled:text-slate-500 whitespace-nowrap shrink-0"
                >
                  코드 입장
                </button>
              </div>

              <div className="voxel-scroll min-h-[156px] max-h-[190px] overflow-y-auto border border-white/10 bg-[#0b1118]/75">
                {publicRooms.length === 0 ? (
                  <div className="flex h-[156px] flex-col items-center justify-center gap-2 px-4 text-center text-xs text-slate-400">
                    <span>{loadingRooms ? '불러오는 중...' : '열린 공개 방이 없습니다.'}</span>
                  </div>
                ) : (
                  <div className="divide-y divide-white/10">
                    {publicRooms.map((r) => (
                      <div key={r.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-white">{r.name}</div>
                          <div className="mt-0.5 flex items-center gap-2 text-slate-400 tabular-nums">
                            <span className="font-mono text-amber-300">{r.roomCode}</span>
                            <span aria-hidden="true">·</span>
                            <span>{r.playerCount}/{r.maxPlayers}명</span>
                            <span aria-hidden="true">·</span>
                            <span>{r.status === 'playing' ? '진행 중' : '대기 중'}</span>
                          </div>
                        </div>
                        <button
                          onClick={() => onJoinRoomByCode(r.roomCode)}
                          disabled={busy || r.playerCount >= r.maxPlayers}
                          className="border border-white/20 bg-white/10 px-3.5 py-1.5 font-semibold text-white transition-colors hover:bg-amber-500 hover:border-amber-500 hover:text-slate-950 disabled:opacity-40 whitespace-nowrap shrink-0"
                        >
                          입장
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Bottom Weapon Loadout Dock */}
      <footer className="pointer-events-auto mx-auto w-full max-w-6xl border border-white/15 bg-[#0f1720]/86 p-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {WEAPON_LIST.map((w) => {
            const active = selectedWeapon === w.id;
            return (
              <button
                key={w.id}
                onClick={() => onSelectWeapon(w.id)}
                className={`flex flex-col items-start px-3 py-2 text-left transition-colors ${
                  active
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-white/5 text-slate-200 hover:bg-white/12'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="font-display text-sm font-bold whitespace-nowrap">{w.name}</span>
                  <span className={`font-mono text-[11px] tabular-nums ${active ? 'text-slate-900' : 'text-slate-400'}`}>
                    {w.slot}
                  </span>
                </div>
                <span className={`mt-0.5 text-[11px] truncate w-full ${active ? 'text-slate-900/85' : 'text-slate-400'}`}>
                  몸 {w.shotsToKillBody} · 헤드 {w.shotsToKillHead} · 벽 {w.voxelDamage * w.pellets}
                </span>
              </button>
            );
          })}
        </div>
      </footer>
    </div>
  );
}
