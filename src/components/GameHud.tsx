import { Check, Copy, Pause, Play, RotateCcw, Smartphone, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GamePhase, HudSnapshot, RoomInfo, ScoreboardRow, WeaponId } from '../game/types';
import { WEAPON_LIST, WEAPONS } from '../game/weapons';
import { MobileControls } from './MobileControls';

interface GameHudProps {
  hud: HudSnapshot;
  phase: GamePhase;
  room: RoomInfo | null;
  isHost: boolean;
  muted: boolean;
  matchWinner: { name: string; kills: number; scoreboard: ScoreboardRow[] } | null;
  onResume: () => void;
  onPause: () => void;
  onSelectWeapon: (id: WeaponId) => void;
  onSensitivityChange: (value: number) => void;
  onRestart: () => void;
  onLeave: () => void;
  onToggleMute: () => void;
  onTouchMove: (x: number, z: number) => void;
  onTouchLook: (dx: number, dy: number) => void;
  onTouchFire: (active: boolean) => void;
  onTouchToggleAds: () => void;
  onTouchReload: () => void;
  onTouchSlide: () => void;
  onTouchJump: () => void;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(pointer: coarse)').matches ||
    navigator.maxTouchPoints > 0 ||
    window.innerWidth < 768
  );
}

export function GameHud({
  hud,
  phase,
  room,
  isHost,
  muted,
  matchWinner,
  onResume,
  onPause,
  onSelectWeapon,
  onSensitivityChange,
  onRestart,
  onLeave,
  onToggleMute,
  onTouchMove,
  onTouchLook,
  onTouchFire,
  onTouchToggleAds,
  onTouchReload,
  onTouchSlide,
  onTouchJump,
}: GameHudProps) {
  const [showTabBoard, setShowTabBoard] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showTouchControls, setShowTouchControls] = useState<boolean>(() => detectTouchDevice());

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Tab' && phase === 'playing') {
        e.preventDefault();
        setShowTabBoard(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Tab') setShowTabBoard(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [phase]);

  const activeSpec = WEAPONS[hud.weaponId];
  const hpPct = Math.max(0, Math.min(100, (hud.hp / hud.maxHp) * 100));
  const scopedAwp = phase === 'playing' && !hud.isDead && hud.isAds && activeSpec.hasScope;

  const transportLabel =
    hud.transportMode === 'offline'
      ? '봇 연습'
      : hud.transportMode === 'p2p'
      ? `P2P ${hud.pingMs}ms`
      : hud.transportMode === 'hybrid'
      ? `하이브리드 ${hud.pingMs}ms`
      : `폴백 ${hud.pingMs}ms`;

  const copyCode = () => {
    if (!room) return;
    void navigator.clipboard.writeText(room.roomCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-10 overflow-hidden">
      {/* Hurt vignette flash */}
      {hud.damageFlash > 0.02 && (
        <div
          className="fixed inset-0 border-[14px] border-red-500/70 transition-opacity duration-75"
          style={{ opacity: hud.damageFlash * 0.65 }}
        />
      )}

      {/* AWP Sniper Scope Overlay */}
      {scopedAwp && (
        <div className="fixed inset-0 flex items-center justify-center">
          <div className="relative h-[74vmin] w-[74vmin] rounded-full border-2 border-white/60 shadow-[0_0_0_9999px_rgba(0,0,0,0.96)] bg-transparent">
            <div className="absolute left-0 right-0 top-1/2 h-px bg-white/75" />
            <div className="absolute bottom-0 top-0 left-1/2 w-px bg-white/75" />
            <div className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500" />
          </div>
        </div>
      )}

      {/* Dynamic Crosshair & Hitmarker */}
      {phase === 'playing' && !hud.isDead && !scopedAwp && (
        <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
          <div className="relative h-1 w-1 rounded-full bg-white shadow-[0_0_2px_rgba(0,0,0,0.9)]">
            <div
              className="absolute left-1/2 h-2.5 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_2px_rgba(0,0,0,0.9)]"
              style={{ bottom: `${hud.crosshairSpread + 5}px` }}
            />
            <div
              className="absolute left-1/2 h-2.5 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_2px_rgba(0,0,0,0.9)]"
              style={{ top: `${hud.crosshairSpread + 5}px` }}
            />
            <div
              className="absolute top-1/2 h-[2px] w-2.5 -translate-y-1/2 bg-white shadow-[0_0_2px_rgba(0,0,0,0.9)]"
              style={{ right: `${hud.crosshairSpread + 5}px` }}
            />
            <div
              className="absolute top-1/2 h-[2px] w-2.5 -translate-y-1/2 bg-white shadow-[0_0_2px_rgba(0,0,0,0.9)]"
              style={{ left: `${hud.crosshairSpread + 5}px` }}
            />

            {hud.hitMarkerType !== 'none' && (
              <div
                className={`absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 ${
                  hud.hitMarkerType === 'kill'
                    ? 'text-red-500'
                    : hud.hitMarkerType === 'headshot'
                    ? 'text-cyan-400'
                    : 'text-white'
                }`}
              >
                <span className="absolute left-1/2 top-0 h-2.5 w-0.5 -translate-x-1/2 rotate-45 bg-current" />
                <span className="absolute left-1/2 bottom-0 h-2.5 w-0.5 -translate-x-1/2 rotate-45 bg-current" />
                <span className="absolute left-0 top-1/2 h-0.5 w-2.5 -translate-y-1/2 rotate-45 bg-current" />
                <span className="absolute right-0 top-1/2 h-0.5 w-2.5 -translate-y-1/2 rotate-45 bg-current" />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Top-Left: Network Ping, Broken Voxels & Mobile Pause Button */}
      <div className="fixed left-3 top-3 flex items-center gap-2">
        <div className="flex items-center gap-2.5 border border-white/15 bg-[#0f1720]/82 px-2.5 py-1.5 font-mono text-[11px] text-slate-200 tabular-nums">
          <span className={hud.transportMode === 'p2p' ? 'text-cyan-300' : 'text-amber-300'}>
            {transportLabel}
          </span>
          <span aria-hidden="true" className="text-slate-500">·</span>
          <span className="text-slate-300">파괴 {hud.voxelsBroken}</span>
        </div>
        {phase === 'playing' && showTouchControls && (
          <button
            type="button"
            data-touch-control="true"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onPause();
            }}
            aria-label="일시정지"
            className="pointer-events-auto flex h-7 w-7 items-center justify-center border border-white/20 bg-[#0f1720]/85 text-white"
          >
            <Pause className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Top-Center: Match Score & Timer */}
      <div className="fixed left-1/2 top-3 flex -translate-x-1/2 items-center gap-3 border border-white/15 bg-[#0f1720]/84 px-3 py-1.5 font-display text-xs sm:text-sm text-white tabular-nums">
        <span className="text-amber-400 font-bold whitespace-nowrap">
          {hud.kills} / {hud.targetKills}
        </span>
        <span aria-hidden="true" className="text-white/25">|</span>
        <span className="font-mono text-xs sm:text-sm font-semibold text-white whitespace-nowrap">
          {formatTimer(hud.timeRemaining)}
        </span>
        <span aria-hidden="true" className="hidden sm:inline text-white/25">|</span>
        <span className="hidden sm:inline max-w-[140px] truncate text-xs text-slate-300">
          선두 {hud.leaderName} ({hud.leaderKills})
        </span>
      </div>

      {phase === 'playing' && !hud.isPointerLocked && !hud.isDead && !showTouchControls && (
        <div className="fixed left-1/2 top-14 -translate-x-1/2 border border-amber-400/35 bg-[#0f1720]/82 px-3 py-1 text-[11px] text-amber-200 whitespace-nowrap">
          마우스 회전 · 좌클릭 연사 · 우클릭 조준 · [ / ] 감도 {hud.mouseSensitivity.toFixed(2)}×
        </div>
      )}

      {/* Top-Right: Kill Feed */}
      <div className={`fixed right-3 flex flex-col items-end gap-1 ${showTouchControls ? 'top-28' : 'top-4'}`}>
        {hud.killFeed.slice(0, showTouchControls ? 2 : 5).map((entry) => (
          <div
            key={entry.id}
            className="flex items-center gap-2 border border-white/10 bg-[#0f1720]/80 px-3 py-1 text-xs text-slate-100"
          >
            <span className="font-semibold text-white">{entry.killerName}</span>
            <span className={`font-mono text-[11px] uppercase ${entry.headshot ? 'text-cyan-300' : 'text-amber-400'}`}>
              {entry.weaponId}{entry.headshot ? ' HS' : ''}
            </span>
            <span className="text-slate-300">{entry.victimName}</span>
          </div>
        ))}
      </div>

      {/* Bottom-Left: 150 HP & Q Slide Bar (shifted cleanly on mobile so joystick stays clear) */}
      <div
        className={`fixed border border-white/15 bg-[#0f1720]/84 ${
          showTouchControls ? 'left-3 top-12 w-40 p-2' : 'bottom-5 left-5 w-60 p-3'
        }`}
      >
        <div className="flex items-baseline justify-between">
          <span className="text-[10px] sm:text-[11px] font-medium text-slate-400">체력</span>
          <span className={`font-display ${showTouchControls ? 'text-lg' : 'text-2xl'} font-bold leading-none tabular-nums ${
            hud.hp <= 40 ? 'text-red-400' : hud.hp <= 80 ? 'text-amber-300' : 'text-white'
          }`}>
            {hud.hp}
            <span className="ml-1 text-[10px] sm:text-xs font-normal text-slate-400">/ {hud.maxHp}</span>
          </span>
        </div>
        <div className="mt-1.5 h-2 w-full bg-white/12">
          <div
            className={`h-full transition-[width] duration-75 ${
              hud.hp <= 40 ? 'bg-red-500' : hud.hp <= 80 ? 'bg-amber-400' : 'bg-emerald-400'
            }`}
            style={{ width: `${hpPct}%` }}
          />
        </div>

        <div className="mt-1.5 flex items-center justify-between text-[10px]">
          <span className={hud.canSlideCancel ? 'font-bold text-amber-300' : 'text-slate-300'}>
            {hud.canSlideCancel ? '점프 캔슬!' : showTouchControls ? '슬라이드' : 'Q 슬라이딩'}
          </span>
          <span className="font-mono text-slate-400">
            {hud.slideCooldownRatio >= 0.99 ? '준비' : '쿨타임'}
          </span>
        </div>
        <div className="mt-1 h-1 w-full bg-white/12">
          <div
            className="h-full bg-amber-400 transition-[width] duration-75"
            style={{ width: `${hud.slideCooldownRatio * 100}%` }}
          />
        </div>
      </div>

      {/* Bottom-Right: Weapon & Ammo (shifted cleanly on mobile so action buttons stay clear) */}
      <div
        className={`fixed border border-white/15 bg-[#0f1720]/84 text-right ${
          showTouchControls ? 'right-3 top-12 w-36 p-2' : 'bottom-5 right-5 w-64 p-3'
        }`}
      >
        <div className="flex items-baseline justify-between">
          <span className="font-display text-xs sm:text-sm font-bold text-amber-400">
            {activeSpec.name}
          </span>
          <span className={`font-display ${showTouchControls ? 'text-xl' : 'text-3xl'} font-bold leading-none text-white tabular-nums`}>
            {hud.isReloading ? '...' : hud.ammo}
            <span className="ml-1 text-[10px] sm:text-xs font-normal text-slate-400">/ {hud.magSize}</span>
          </span>
        </div>

        {hud.isReloading && (
          <div className="mt-1.5 h-1 w-full bg-white/12">
            <div
              className="h-full bg-cyan-400"
              style={{ width: `${Math.min(100, hud.reloadProgress * 100)}%` }}
            />
          </div>
        )}

        {!showTouchControls && (
          <div className="mt-2.5 grid grid-cols-5 gap-1">
            {WEAPON_LIST.map((w) => (
              <div
                key={w.id}
                className={`px-1 py-0.5 text-center font-mono text-[10px] ${
                  w.id === hud.weaponId
                    ? 'bg-amber-500 font-bold text-slate-950'
                    : 'bg-white/8 text-slate-400'
                }`}
              >
                {w.slot}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Multi-touch Mobile Controls */}
      {phase === 'playing' && !hud.isDead && showTouchControls && (
        <MobileControls
          weaponId={hud.weaponId}
          isAds={hud.isAds}
          isReloading={hud.isReloading}
          canSlideCancel={hud.canSlideCancel}
          slideReady={hud.slideCooldownRatio >= 0.99}
          onMove={onTouchMove}
          onLook={onTouchLook}
          onFire={onTouchFire}
          onToggleAds={onTouchToggleAds}
          onReload={onTouchReload}
          onSlide={onTouchSlide}
          onJump={onTouchJump}
          onSelectWeapon={onSelectWeapon}
        />
      )}

      {/* Respawn Overlay */}
      {phase === 'playing' && hud.isDead && (
        <div className="fixed inset-0 flex items-center justify-center bg-[#180a0c]/55">
          <div className="border border-red-400/40 bg-[#0f1720]/90 px-8 py-6 text-center">
            <div className="text-xs text-red-300">처치됨</div>
            <div className="mt-1 font-display text-2xl font-bold text-white">
              {hud.killerName}
            </div>
            {hud.killerWeapon && (
              <div className="mt-0.5 font-mono text-xs uppercase text-amber-300">
                {hud.killerWeapon}
              </div>
            )}
            <div className="mt-4 font-mono text-sm text-slate-300 tabular-nums">
              {hud.respawnTimer.toFixed(1)}초 후 부활
            </div>
          </div>
        </div>
      )}

      {/* Tab Scoreboard */}
      {showTabBoard && phase === 'playing' && (
        <div className="fixed inset-0 flex items-center justify-center bg-black/45">
          <ScoreboardTable rows={hud.scoreboard} title="실시간 순위" />
        </div>
      )}

      {/* Pause Menu (ESC) */}
      {phase === 'paused' && (
        <div className="pointer-events-auto fixed inset-0 flex items-center justify-center bg-[#090f16]/72 p-4">
          <div className="w-full max-w-lg border border-white/15 bg-[#0f1720]/94 p-6">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h2 className="font-display text-2xl font-bold text-white">일시정지</h2>
              <div className="flex items-center gap-2">
                {room && (
                  <button
                    onClick={copyCode}
                    className="flex items-center gap-1.5 border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 font-mono text-xs text-amber-300"
                  >
                    {room.roomCode}
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                )}
                <button
                  onClick={onToggleMute}
                  className="flex h-8 w-8 items-center justify-center border border-white/15 bg-white/5 text-slate-200 hover:bg-white/12"
                >
                  {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="mt-4">
              <div className="text-xs text-slate-400 mb-2">무기 변경</div>
              <div className="grid grid-cols-5 gap-1.5">
                {WEAPON_LIST.map((w) => (
                  <button
                    key={w.id}
                    onClick={() => onSelectWeapon(w.id)}
                    className={`py-2 text-xs font-display font-bold transition-colors ${
                      hud.weaponId === w.id
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-white/8 text-slate-200 hover:bg-white/15'
                    }`}
                  >
                    {w.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4">
              <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                <span>마우스/터치 감도 (플레이 중 [ / ] 키)</span>
                <span className="font-mono text-amber-300 tabular-nums">{hud.mouseSensitivity.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={3.0}
                step={0.05}
                value={hud.mouseSensitivity}
                onChange={(e) => onSensitivityChange(Number(e.target.value))}
                className="w-full accent-amber-500"
              />
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-3">
              <span className="flex items-center gap-1.5 text-xs text-slate-300">
                <Smartphone className="h-3.5 w-3.5 text-amber-300" />
                모바일 터치 조작 버튼
              </span>
              <button
                type="button"
                onClick={() => setShowTouchControls((v) => !v)}
                className={`px-3 py-1 text-xs font-semibold ${
                  showTouchControls ? 'bg-amber-500 text-slate-950' : 'bg-white/10 text-slate-200'
                }`}
              >
                {showTouchControls ? '켜짐' : '꺼짐'}
              </button>
            </div>

            <div className="mt-5 flex flex-wrap gap-2.5">
              <button
                onClick={onResume}
                className="flex flex-1 items-center justify-center gap-2 bg-amber-500 px-5 py-2.5 font-display text-sm font-bold text-slate-950 hover:bg-amber-400"
              >
                <Play className="h-4 w-4" />
                계속 플레이
              </button>
              <button
                onClick={onLeave}
                className="border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/12"
              >
                로비로 나가기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Match Ended Summary */}
      {phase === 'ended' && matchWinner && (
        <div className="pointer-events-auto fixed inset-0 flex items-center justify-center bg-[#090f16]/82 p-4">
          <div className="w-full max-w-xl border border-amber-400/40 bg-[#0f1720]/96 p-6">
            <div className="text-xs text-amber-400">매치 종료</div>
            <h2 className="mt-1 font-display text-3xl font-bold text-white">
              우승: {matchWinner.name} ({matchWinner.kills}킬)
            </h2>
            <div className="mt-4">
              <ScoreboardTable rows={matchWinner.scoreboard} title="최종 결과" compact />
            </div>
            <div className="mt-5 flex gap-3">
              {(hud.transportMode === 'offline' || isHost) && (
                <button
                  onClick={onRestart}
                  className="flex flex-1 items-center justify-center gap-2 bg-amber-500 px-5 py-2.5 font-display text-sm font-bold text-slate-950 hover:bg-amber-400"
                >
                  <RotateCcw className="h-4 w-4" />
                  새 라운드 (맵 초기화)
                </button>
              )}
              <button
                onClick={onLeave}
                className="border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/12"
              >
                로비로 돌아가기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ScoreboardTable({
  rows,
  title,
  compact = false,
}: {
  rows: ScoreboardRow[];
  title: string;
  compact?: boolean;
}) {
  return (
    <div className={`w-full ${compact ? '' : 'max-w-xl'} border border-white/15 bg-[#0f1720]/92 p-4`}>
      <div className="mb-2 text-xs font-semibold text-slate-300">{title}</div>
      <div className="grid grid-cols-12 border-b border-white/10 pb-1.5 text-[11px] text-slate-400">
        <span className="col-span-3">플레이어</span>
        <span className="col-span-2 text-center">무기</span>
        <span className="col-span-1 text-right">킬</span>
        <span className="col-span-1 text-right">데스</span>
        <span className="col-span-1 text-right">어시</span>
        <span className="col-span-2 text-right">입힘</span>
        <span className="col-span-2 text-right">받음</span>
      </div>
      <div className="divide-y divide-white/8 text-xs tabular-nums">
        {rows.map((r) => (
          <div
            key={r.uid}
            className={`grid grid-cols-12 py-2 ${r.isLocal ? 'text-amber-300 font-semibold' : 'text-slate-100'}`}
          >
            <span className="col-span-3 truncate pr-2">
              {r.displayName} {r.isBot ? '(봇)' : ''}
            </span>
            <span className="col-span-2 text-center font-mono uppercase text-slate-300">
              {r.weaponId}
            </span>
            <span className="col-span-1 text-right font-mono">{r.kills}</span>
            <span className="col-span-1 text-right font-mono text-slate-400">{r.deaths}</span>
            <span className="col-span-1 text-right font-mono text-slate-300">{r.assists}</span>
            <span className="col-span-2 text-right font-mono text-emerald-400">{r.damageDealt}</span>
            <span className="col-span-2 text-right font-mono text-red-400">{r.damageTaken}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
