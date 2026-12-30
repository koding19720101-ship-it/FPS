import type { VoxelType, WeaponId } from './types';

class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private lastHitMarkerMs = 0;
  private lastVoxelBreakMs = 0;

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.createNoiseBuffer();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private createNoiseBuffer(): void {
    if (!this.ctx) return;
    const len = this.ctx.sampleRate * 1.2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
  }

  private ready(): AudioContext | null {
    if (this.muted || !this.ctx || !this.noiseBuffer || this.ctx.state !== 'running') {
      return null;
    }
    return this.ctx;
  }

  public playGunshot(weaponId: WeaponId, volume = 0.28): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuffer) return;
    const t = ctx.currentTime;

    // Noise burst (muzzle crack)
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    // Low body punch oscillator
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();

    switch (weaponId) {
      case 'ak47':
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1150, t);
        filter.frequency.exponentialRampToValueAtTime(260, t + 0.14);
        filter.Q.value = 0.8;
        gain.gain.setValueAtTime(volume * 1.15, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(165, t);
        osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);
        oscGain.gain.setValueAtTime(volume * 0.9, t);
        oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
        break;
      case 'm4a1':
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1650, t);
        filter.frequency.exponentialRampToValueAtTime(380, t + 0.11);
        filter.Q.value = 1.0;
        gain.gain.setValueAtTime(volume * 0.92, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(220, t);
        osc.frequency.exponentialRampToValueAtTime(55, t + 0.08);
        oscGain.gain.setValueAtTime(volume * 0.7, t);
        oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
        break;
      case 'mp5':
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(2200, t);
        filter.frequency.exponentialRampToValueAtTime(550, t + 0.08);
        filter.Q.value = 1.3;
        gain.gain.setValueAtTime(volume * 0.75, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(260, t);
        osc.frequency.exponentialRampToValueAtTime(75, t + 0.06);
        oscGain.gain.setValueAtTime(volume * 0.45, t);
        oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
        break;
      case 'm870':
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(1500, t);
        filter.frequency.exponentialRampToValueAtTime(160, t + 0.28);
        gain.gain.setValueAtTime(volume * 1.45, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(115, t);
        osc.frequency.exponentialRampToValueAtTime(28, t + 0.22);
        oscGain.gain.setValueAtTime(volume * 1.0, t);
        oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
        break;
      case 'awp':
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(2800, t);
        filter.frequency.exponentialRampToValueAtTime(180, t + 0.44);
        gain.gain.setValueAtTime(volume * 1.55, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.46);
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(140, t);
        osc.frequency.exponentialRampToValueAtTime(26, t + 0.34);
        oscGain.gain.setValueAtTime(volume * 1.1, t);
        oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
        break;
    }

    src.connect(filter).connect(gain).connect(ctx.destination);
    osc.connect(oscGain).connect(ctx.destination);

    src.start(t);
    src.stop(t + 0.5);
    osc.start(t);
    osc.stop(t + 0.38);

    // Subtle mechanical pump/bolt follow-up
    if (weaponId === 'm870') {
      this.scheduleClick(t + 0.32, 920, 0.08);
      this.scheduleClick(t + 0.44, 620, 0.09);
    } else if (weaponId === 'awp') {
      this.scheduleClick(t + 0.48, 1280, 0.07);
      this.scheduleClick(t + 0.65, 840, 0.08);
    }
  }

  private scheduleClick(time: number, freq: number, vol: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, time);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.5, time + 0.04);
    g.gain.setValueAtTime(vol, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.045);
    osc.connect(g).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.05);
  }

  public playReload(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.scheduleClick(t, 760, 0.07);
    this.scheduleClick(t + 0.16, 1180, 0.07);
  }

  public playHitMarker(headshot: boolean, killed: boolean): void {
    const now = performance.now();
    if (!killed && now - this.lastHitMarkerMs < 40) return;
    this.lastHitMarkerMs = now;
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = headshot ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(headshot ? 1680 : 1040, t);
    osc.frequency.exponentialRampToValueAtTime(headshot ? 2180 : 620, t + 0.06);
    gain.gain.setValueAtTime(headshot ? 0.16 : 0.11, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.08);

    if (killed) {
      const kOsc = ctx.createOscillator();
      const kGain = ctx.createGain();
      kOsc.type = 'triangle';
      kOsc.frequency.setValueAtTime(520, t + 0.05);
      kOsc.frequency.exponentialRampToValueAtTime(880, t + 0.18);
      kGain.gain.setValueAtTime(0.14, t + 0.05);
      kGain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      kOsc.connect(kGain).connect(ctx.destination);
      kOsc.start(t + 0.05);
      kOsc.stop(t + 0.25);
    }
  }

  public playHurt(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.12);
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.14);
  }

  public playSlide(): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuffer) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(680, t);
    filter.frequency.exponentialRampToValueAtTime(240, t + 0.42);
    filter.Q.value = 1.6;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.14, t + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t);
    src.stop(t + 0.46);
  }

  public playSlideCancelJump(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(460, t + 0.14);
    gain.gain.setValueAtTime(0.11, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.16);
  }

  public playVoxelBreak(type: VoxelType): void {
    const now = performance.now();
    if (now - this.lastVoxelBreakMs < 45) return;
    this.lastVoxelBreakMs = now;
    const ctx = this.ready();
    if (!ctx || !this.noiseBuffer) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    if (type === 'glass') {
      filter.type = 'highpass';
      filter.frequency.setValueAtTime(2800, t);
      gain.gain.setValueAtTime(0.18, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      this.scheduleClick(t + 0.02, 3400, 0.06);
      this.scheduleClick(t + 0.06, 4200, 0.05);
    } else if (type === 'wood') {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(520, t);
      filter.Q.value = 1.4;
      gain.gain.setValueAtTime(0.22, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    } else {
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(640, t);
      filter.frequency.exponentialRampToValueAtTime(110, t + 0.26);
      gain.gain.setValueAtTime(0.26, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    }

    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t);
    src.stop(t + 0.3);
  }

  public playFootstep(): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuffer) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(340, t);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.045, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t);
    src.stop(t + 0.065);
  }
}

export const soundEngine = new SoundEngine();
