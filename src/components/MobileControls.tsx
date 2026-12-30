import { ArrowUp, Crosshair, Flame, RotateCw, Wind } from 'lucide-react';
import { useRef, useState } from 'react';
import type { WeaponId } from '../game/types';
import { WEAPON_LIST } from '../game/weapons';

interface MobileControlsProps {
  weaponId: WeaponId;
  isAds: boolean;
  isReloading: boolean;
  canSlideCancel: boolean;
  slideReady: boolean;
  onMove: (x: number, z: number) => void;
  onLook: (dx: number, dy: number) => void;
  onFire: (active: boolean) => void;
  onToggleAds: () => void;
  onReload: () => void;
  onSlide: () => void;
  onJump: () => void;
  onSelectWeapon: (id: WeaponId) => void;
}

const STICK_RADIUS = 44;

export function MobileControls({
  weaponId,
  isAds,
  isReloading,
  canSlideCancel,
  slideReady,
  onMove,
  onLook,
  onFire,
  onToggleAds,
  onReload,
  onSlide,
  onJump,
  onSelectWeapon,
}: MobileControlsProps) {
  const movePointerId = useRef<number | null>(null);
  const moveOrigin = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [knob, setKnob] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const lookPointerId = useRef<number | null>(null);
  const lookLast = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const firePointerId = useRef<number | null>(null);
  const fireLast = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [firingUi, setFiringUi] = useState(false);

  // Left virtual movement joystick
  const onStickDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (movePointerId.current !== null) return;
    movePointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    moveOrigin.current = { x: cx, y: cy };
    updateStick(e.clientX, e.clientY);
  };

  const updateStick = (clientX: number, clientY: number) => {
    let dx = clientX - moveOrigin.current.x;
    let dy = clientY - moveOrigin.current.y;
    const dist = Math.hypot(dx, dy);
    if (dist > STICK_RADIUS) {
      dx = (dx / dist) * STICK_RADIUS;
      dy = (dy / dist) * STICK_RADIUS;
    }
    setKnob({ x: dx, y: dy });
    onMove(dx / STICK_RADIUS, dy / STICK_RADIUS);
  };

  const onStickMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== movePointerId.current) return;
    e.preventDefault();
    updateStick(e.clientX, e.clientY);
  };

  const onStickUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== movePointerId.current) return;
    e.preventDefault();
    movePointerId.current = null;
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };

  // Full right-side & center transparent look pad
  const onLookDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (lookPointerId.current !== null) return;
    lookPointerId.current = e.pointerId;
    lookLast.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onLookMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== lookPointerId.current) return;
    e.preventDefault();
    const dx = e.clientX - lookLast.current.x;
    const dy = e.clientY - lookLast.current.y;
    lookLast.current = { x: e.clientX, y: e.clientY };
    onLook(dx, dy);
  };

  const onLookUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== lookPointerId.current) return;
    lookPointerId.current = null;
  };

  // Fire button (press to spray + drag thumb slightly to track enemies!)
  const onFireDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (firePointerId.current !== null) return;
    firePointerId.current = e.pointerId;
    fireLast.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
    setFiringUi(true);
    onFire(true);
  };

  const onFireMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== firePointerId.current) return;
    e.preventDefault();
    const dx = e.clientX - fireLast.current.x;
    const dy = e.clientY - fireLast.current.y;
    fireLast.current = { x: e.clientX, y: e.clientY };
    if (dx !== 0 || dy !== 0) {
      onLook(dx, dy);
    }
  };

  const onFireUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== firePointerId.current) return;
    e.preventDefault();
    firePointerId.current = null;
    setFiringUi(false);
    onFire(false);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 select-none touch-none">
      {/* Right-side invisible touch drag zone for camera aiming */}
      <div
        data-touch-control="true"
        onPointerDown={onLookDown}
        onPointerMove={onLookMove}
        onPointerUp={onLookUp}
        onPointerCancel={onLookUp}
        className="pointer-events-auto fixed bottom-0 right-0 top-14 w-[62%]"
      />

      {/* Left Virtual Movement Joystick */}
      <div
        data-touch-control="true"
        onPointerDown={onStickDown}
        onPointerMove={onStickMove}
        onPointerUp={onStickUp}
        onPointerCancel={onStickUp}
        className="pointer-events-auto fixed bottom-20 left-5 flex h-28 w-28 items-center justify-center rounded-full border-2 border-white/25 bg-[#0f1720]/55"
      >
        <div
          className="h-12 w-12 rounded-full border border-amber-300/60 bg-amber-400/75 shadow-sm"
          style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }}
        />
      </div>

      {/* Compact Weapon Switch Strip (Bottom Center) */}
      <div
        data-touch-control="true"
        className="pointer-events-auto fixed bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 border border-white/15 bg-[#0f1720]/78 p-1"
      >
        {WEAPON_LIST.map((w) => (
          <button
            key={w.id}
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelectWeapon(w.id);
            }}
            className={`px-2 py-1 font-mono text-[10px] font-bold ${
              w.id === weaponId ? 'bg-amber-500 text-slate-950' : 'bg-white/8 text-slate-200'
            }`}
          >
            {w.name}
          </button>
        ))}
      </div>

      {/* Right Thumb Action Cluster */}
      <div
        data-touch-control="true"
        className="pointer-events-auto fixed bottom-16 right-4 grid grid-cols-3 items-end gap-2.5"
      >
        {/* Column 1: Reload & Slide */}
        <div className="flex flex-col items-center gap-2.5">
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onReload();
            }}
            aria-label="재장전"
            className={`flex h-12 w-12 flex-col items-center justify-center rounded-full border text-[9px] font-semibold ${
              isReloading
                ? 'border-cyan-300 bg-cyan-500/35 text-cyan-100'
                : 'border-white/25 bg-[#0f1720]/72 text-white'
            }`}
          >
            <RotateCw className={`h-4 w-4 ${isReloading ? 'animate-spin' : ''}`} />
            <span>장전</span>
          </button>

          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSlide();
            }}
            aria-label="슬라이딩"
            className={`flex h-13 w-13 flex-col items-center justify-center rounded-full border text-[9px] font-bold ${
              slideReady
                ? 'border-amber-300/70 bg-[#0f1720]/78 text-amber-200'
                : 'border-white/15 bg-[#0f1720]/45 text-slate-400'
            }`}
          >
            <Wind className="h-4 w-4" />
            <span>슬라이드</span>
          </button>
        </div>

        {/* Column 2: ADS & Jump / Slide-Cancel */}
        <div className="flex flex-col items-center gap-2.5">
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleAds();
            }}
            aria-label="정밀 조준"
            className={`flex h-13 w-13 flex-col items-center justify-center rounded-full border text-[9px] font-bold ${
              isAds
                ? 'border-cyan-300 bg-cyan-500/55 text-white'
                : 'border-white/25 bg-[#0f1720]/72 text-white'
            }`}
          >
            <Crosshair className="h-4 w-4" />
            <span>조준</span>
          </button>

          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onJump();
            }}
            aria-label="점프"
            className={`flex h-14 w-14 flex-col items-center justify-center rounded-full border text-[9px] font-bold ${
              canSlideCancel
                ? 'border-amber-300 bg-amber-500 text-slate-950'
                : 'border-white/25 bg-[#0f1720]/76 text-white'
            }`}
          >
            <ArrowUp className="h-5 w-5" />
            <span>{canSlideCancel ? '캔슬!' : '점프'}</span>
          </button>
        </div>

        {/* Column 3: Primary Fire Button (also supports drag-to-aim!) */}
        <button
          type="button"
          onPointerDown={onFireDown}
          onPointerMove={onFireMove}
          onPointerUp={onFireUp}
          onPointerCancel={onFireUp}
          aria-label="발사"
          className={`flex h-[74px] w-[74px] flex-col items-center justify-center rounded-full border-2 text-[11px] font-bold ${
            firingUi
              ? 'border-amber-200 bg-amber-400 text-slate-950'
              : 'border-amber-300/80 bg-amber-500/85 text-slate-950'
          }`}
        >
          <Flame className="h-6 w-6" />
          <span>발사</span>
        </button>
      </div>
    </div>
  );
}
