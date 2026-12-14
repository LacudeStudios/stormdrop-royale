/**
 * Game audio, all synthesised with the Web Audio API: no sound files to download, and
 * every sound is original. Positional sounds are panned and quietened by distance from
 * the camera. Volumes (master / music / effects) are saved in localStorage.
 *
 * Browsers only allow audio after a user gesture, so nothing plays until unlock() has
 * been called from a click or key press (App does that on the first one).
 */
import type { WeaponId } from '@stormdrop/shared';

type Vec = { x: number; y: number; z: number } | readonly number[];
export type Volumes = { master: number; music: number; sfx: number };
const VOL_KEY = 'stormdrop.volume';

interface GunVoice { body: number; decay: number; thump: number; crack: number; tone: number; gain: number }
const GUNS: Record<WeaponId, GunVoice> = {
  pistol: { body: 2600, decay: 0.12, thump: 0.5, crack: 0.25, tone: 160, gain: 0.7 },
  smg: { body: 3200, decay: 0.07, thump: 0.35, crack: 0.2, tone: 190, gain: 0.55 },
  ar: { body: 2200, decay: 0.16, thump: 0.7, crack: 0.35, tone: 120, gain: 0.8 },
  tactical: { body: 1500, decay: 0.24, thump: 0.85, crack: 0.15, tone: 90, gain: 0.9 },
  lmg: { body: 2000, decay: 0.14, thump: 0.75, crack: 0.3, tone: 110, gain: 0.8 },
  handcannon: { body: 1600, decay: 0.3, thump: 1.0, crack: 0.6, tone: 75, gain: 1.0 },
  dmr: { body: 1900, decay: 0.35, thump: 0.9, crack: 0.7, tone: 85, gain: 0.95 },
  shotgun: { body: 1300, decay: 0.32, thump: 1.0, crack: 0.15, tone: 80, gain: 1.0 },
  sniper: { body: 1800, decay: 0.5, thump: 1.0, crack: 0.9, tone: 70, gain: 1.0 },
};

const MAT_PITCH = { wood: 220, stone: 520, metal: 900, player: 140 } as const;

/** A minor-key loop: Am – F – C – G, four bars each chord-pair, 112 BPM. */
const BPM = 112;
/** Emote dance track: faster, funkier, in D minor. */
const DANCE_BPM = 124;
const DANCE_CHORDS = [[62, 65, 69], [58, 62, 65], [60, 64, 67], [57, 61, 64]];
const DANCE_LEAD = [74, -1, 72, 74, -1, 77, -1, 76, 74, -1, 72, -1, 69, -1, 72, -1];
const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private musicBus!: GainNode;
  private noise!: AudioBuffer;
  private vol: Volumes = { master: 0.8, music: 0.5, sfx: 0.8 };
  private listener = { x: 0, y: 0, z: 0, yaw: 0 };
  private stormNode: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private musicMode: 'off' | 'lobby' | 'dance' = 'off';
  private musicTimer: number | null = null;
  private nextBeat = 0;
  private beat = 0;
  private lastPlay = new Map<string, number>();

  constructor() {
    try {
      const v = JSON.parse(localStorage.getItem(VOL_KEY) ?? 'null') as Partial<Volumes> | null;
      if (v) this.vol = { ...this.vol, ...v };
    } catch { /* defaults */ }
  }

  /** Call from a user gesture: creates (or resumes) the audio context. */
  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.ratio.value = 4;
      this.master.connect(comp).connect(this.ctx.destination);
      this.sfx = this.ctx.createGain();
      this.musicBus = this.ctx.createGain();
      this.sfx.connect(this.master);
      this.musicBus.connect(this.master);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.applyVolumes();
      if (this.musicMode !== 'off') this.startMusic();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  get volumes(): Volumes {
    return { ...this.vol };
  }

  setVolumes(v: Partial<Volumes>): void {
    this.vol = { ...this.vol, ...v };
    try { localStorage.setItem(VOL_KEY, JSON.stringify(this.vol)); } catch { /* private mode */ }
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    this.master.gain.value = this.vol.master;
    this.sfx.gain.value = this.vol.sfx;
    this.musicBus.gain.value = this.vol.music * 0.45;
  }

  /** Camera position and yaw, once per frame. */
  setListener(x: number, y: number, z: number, yaw: number): void {
    this.listener.x = x; this.listener.y = y; this.listener.z = z; this.listener.yaw = yaw;
  }

  // ---------------------------------------------------------------- building blocks

  /** Output for one sound: distance gain + stereo pan (null when too far to hear). */
  private out(at?: Vec, range = 90, gain = 1): { node: AudioNode; dist: number } | null {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return null;
    const g = ctx.createGain();
    let dist = 0;
    let pan = 0;
    if (at) {
      const [x, y, z] = Array.isArray(at) ? at : [(at as { x: number }).x, (at as { y: number }).y, (at as { z: number }).z];
      const dx = x - this.listener.x;
      const dz = z - this.listener.z;
      dist = Math.hypot(dx, y - this.listener.y, dz);
      if (dist > range) return null;
      // Right of the camera = (cos yaw, -sin yaw) (see shared physics/character.ts).
      const h = Math.hypot(dx, dz) || 1;
      pan = Math.max(-1, Math.min(1, (dx * Math.cos(this.listener.yaw) - dz * Math.sin(this.listener.yaw)) / h)) * Math.min(1, dist / 4);
      gain *= 1 / Math.pow(1 + dist / 10, 1.25);
    }
    g.gain.value = gain;
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan * 0.8;
      g.connect(p).connect(this.sfx);
    } else g.connect(this.sfx);
    return { node: g, dist };
  }

  private noiseBurst(dest: AudioNode, t: number, dur: number, type: BiquadFilterType, freq: number, q: number, gain: number, sweepTo?: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.02);
  }

  private tone(dest: AudioNode, t: number, dur: number, type: OscillatorType, f0: number, f1: number, gain: number, attack = 0.004): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** Skip a sound that already played in the last `gap` seconds (rapid-fire spam). */
  private throttle(key: string, gap: number): boolean {
    const now = this.ctx?.currentTime ?? 0;
    if (now - (this.lastPlay.get(key) ?? -1) < gap) return true;
    this.lastPlay.set(key, now);
    return false;
  }

  // ---------------------------------------------------------------- game sounds

  /** A gunshot; `at` = muzzle (omit for our own gun). Far shots are duller. */
  shot(w: WeaponId, at?: Vec): void {
    const v = GUNS[w] ?? GUNS.ar;
    const o = this.out(at, w === 'sniper' ? 260 : 160, v.gain);
    if (!o) return;
    const t = this.ctx!.currentTime;
    const dull = Math.max(0.15, 1 - o.dist / 140);
    this.noiseBurst(o.node, t, v.decay, 'lowpass', v.body * dull + 300, 0.7, 1.0);
    this.tone(o.node, t, v.decay * 1.3, 'sine', v.tone, v.tone * 0.35, v.thump);
    if (v.crack > 0 && o.dist < 60) this.noiseBurst(o.node, t, 0.035, 'highpass', 4000, 0.5, v.crack);
    if (w === 'sniper' || w === 'shotgun') this.noiseBurst(o.node, t + 0.05, 0.6, 'lowpass', 900 * dull, 0.4, 0.25);
  }

  reload(): void {
    const o = this.out();
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(o.node, t, 0.05, 'bandpass', 2500, 3, 0.4);
    this.tone(o.node, t, 0.05, 'square', 900, 700, 0.05);
    this.noiseBurst(o.node, t + 0.35, 0.06, 'bandpass', 1800, 3, 0.45);
    this.tone(o.node, t + 0.36, 0.06, 'square', 600, 500, 0.06);
  }

  /** Empty magazine click. */
  dryFire(): void {
    if (this.throttle('dry', 0.2)) return;
    const o = this.out();
    if (o) this.noiseBurst(o.node, this.ctx!.currentTime, 0.03, 'highpass', 3000, 1, 0.3);
  }

  swing(): void {
    const o = this.out(undefined, 0, 0.35);
    if (o) this.noiseBurst(o.node, this.ctx!.currentTime, 0.18, 'bandpass', 600, 1.2, 0.5, 1800);
  }

  /** Pickaxe or bullet hitting something: wood knock, stone clack, metal clang, body thud. */
  hit(material: keyof typeof MAT_PITCH, at?: Vec): void {
    const o = this.out(at, 40, 0.7);
    if (!o) return;
    const t = this.ctx!.currentTime;
    const p = MAT_PITCH[material] ?? 300;
    this.noiseBurst(o.node, t, material === 'metal' ? 0.25 : 0.1, 'bandpass', p * 3, 4, 0.7);
    this.tone(o.node, t, material === 'metal' ? 0.4 : 0.12, material === 'metal' ? 'triangle' : 'sine', p, p * 0.7, 0.4);
  }

  /** A building piece going up. */
  build(at?: Vec): void {
    const o = this.out(at, 50, 0.6);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.tone(o.node, t, 0.16, 'sine', 180, 90, 0.7);
    this.noiseBurst(o.node, t, 0.09, 'lowpass', 1200, 0.7, 0.5);
  }

  /** A piece (or a tree, rock, crate) breaking. */
  breakPiece(at?: Vec): void {
    const o = this.out(at, 70, 0.8);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(o.node, t, 0.45, 'lowpass', 2400, 0.5, 0.9, 300);
    for (let i = 0; i < 4; i++) this.noiseBurst(o.node, t + 0.04 + i * 0.05, 0.08, 'bandpass', 800 + i * 400, 3, 0.4);
  }

  pickup(): void {
    if (this.throttle('pickup', 0.08)) return;
    const o = this.out(undefined, 0, 0.35);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.tone(o.node, t, 0.09, 'triangle', 660, 660, 0.5);
    this.tone(o.node, t + 0.07, 0.14, 'triangle', 990, 990, 0.5);
  }

  /** Chest opening: a bright rising arpeggio. */
  chest(at?: Vec): void {
    const o = this.out(at, 45, 0.6);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(o.node, t, 0.15, 'lowpass', 900, 0.7, 0.4);
    [72, 76, 79, 84, 88].forEach((n, i) => this.tone(o.node, t + 0.08 + i * 0.06, 0.35, 'triangle', mtof(n), mtof(n), 0.25));
  }

  /** Our bullet landed (headshots ding higher). */
  /** Supply drop announced: a rising three-note horn. */
  supply(): void {
    const o = this.out(undefined, 0, 0.6);
    if (!o) return;
    const t = this.ctx!.currentTime + 0.02;
    [523, 659, 784].forEach((f, i) => this.tone(o.node, t + i * 0.13, 0.28, 'sawtooth', f, f, 0.18, 0.01));
  }

  hitmarker(head: boolean): void {
    if (this.throttle('hm', 0.04)) return;
    const o = this.out(undefined, 0, 0.45);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.tone(o.node, t, 0.06, 'square', head ? 2200 : 1500, head ? 2200 : 1400, 0.18);
    if (head) this.tone(o.node, t + 0.03, 0.18, 'sine', 3300, 3300, 0.25);
  }

  /** We took damage. */
  hurt(): void {
    if (this.throttle('hurt', 0.1)) return;
    const o = this.out(undefined, 0, 0.7);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.tone(o.node, t, 0.2, 'sine', 120, 60, 0.8);
    this.noiseBurst(o.node, t, 0.12, 'lowpass', 700, 0.7, 0.5);
  }

  /** We eliminated (or knocked) someone. */
  elim(): void {
    const o = this.out(undefined, 0, 0.5);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.tone(o.node, t, 0.16, 'square', mtof(79), mtof(79), 0.18);
    this.tone(o.node, t + 0.12, 0.3, 'square', mtof(86), mtof(86), 0.18);
  }

  /** We got knocked. */
  knocked(): void {
    const o = this.out(undefined, 0, 0.6);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.tone(o.node, t, 0.7, 'sawtooth', 220, 70, 0.25);
  }

  revived(): void {
    const o = this.out(undefined, 0, 0.5);
    if (!o) return;
    const t = this.ctx!.currentTime;
    [60, 64, 67, 72].forEach((n, i) => this.tone(o.node, t + i * 0.07, 0.3, 'triangle', mtof(n), mtof(n), 0.3));
  }

  /** Using a bandage, medkit or shield. */
  heal(): void {
    const o = this.out(undefined, 0, 0.35);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.tone(o.node, t, 0.5, 'sine', 520, 880, 0.3, 0.05);
  }

  footstep(sprint: boolean): void {
    const o = this.out(undefined, 0, sprint ? 0.32 : 0.22);
    if (!o) return;
    this.noiseBurst(o.node, this.ctx!.currentTime, 0.07, 'lowpass', 500 + Math.random() * 300, 0.8, 0.8);
  }

  /** Landing from a jump or fall. */
  land(): void {
    const o = this.out(undefined, 0, 0.4);
    if (!o) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(o.node, t, 0.12, 'lowpass', 400, 0.7, 0.9);
    this.tone(o.node, t, 0.1, 'sine', 90, 50, 0.4);
  }

  /** Low rumble while inside the storm. */
  storm(on: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (on && !this.stormNode) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 220;
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      gain.gain.exponentialRampToValueAtTime(0.5, ctx.currentTime + 0.6);
      src.connect(f).connect(gain).connect(this.sfx);
      src.start();
      this.stormNode = { src, gain };
    } else if (!on && this.stormNode) {
      const n = this.stormNode;
      this.stormNode = null;
      n.gain.gain.cancelScheduledValues(ctx.currentTime);
      n.gain.gain.setValueAtTime(n.gain.gain.value, ctx.currentTime);
      n.gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.5);
      n.src.stop(ctx.currentTime + 0.55);
    }
  }

  /** "Storm is closing" / "match starting" alert. */
  alert(): void {
    const o = this.out(undefined, 0, 0.4);
    if (!o) return;
    const t = this.ctx!.currentTime;
    for (let i = 0; i < 2; i++) this.tone(o.node, t + i * 0.22, 0.18, 'square', mtof(76), mtof(76), 0.12);
  }

  victory(): void {
    const o = this.out(undefined, 0, 0.6);
    if (!o) return;
    const t = this.ctx!.currentTime;
    [[60, 0], [64, 0.15], [67, 0.3], [72, 0.45], [67, 0.7], [72, 0.85]].forEach(([n, d]) => {
      this.tone(o.node, t + d, 0.5, 'square', mtof(n), mtof(n), 0.12);
      this.tone(o.node, t + d, 0.5, 'triangle', mtof(n - 12), mtof(n - 12), 0.2);
    });
  }

  defeat(): void {
    const o = this.out(undefined, 0, 0.5);
    if (!o) return;
    const t = this.ctx!.currentTime;
    [[67, 0], [63, 0.25], [60, 0.5]].forEach(([n, d]) => this.tone(o.node, t + d, 0.6, 'triangle', mtof(n), mtof(n), 0.25));
  }

  // ---------------------------------------------------------------- music

  /** Lobby music, the emote dance track, or silence (matches have no music otherwise). */
  music(mode: 'off' | 'lobby' | 'dance'): void {
    if (mode === this.musicMode) return;
    const was = this.musicMode;
    this.musicMode = mode;
    if (mode === 'off') this.stopMusic();
    else if (was !== 'off' && this.musicTimer !== null) { this.beat = 0; this.nextBeat = this.ctx ? this.ctx.currentTime + 0.05 : 0; }
    else this.startMusic();
  }

  get musicPlaying(): 'off' | 'lobby' | 'dance' {
    return this.musicMode;
  }

  private startMusic(): void {
    const ctx = this.ctx;
    if (!ctx || this.musicTimer !== null) return;
    this.musicBus.gain.cancelScheduledValues(ctx.currentTime);
    this.musicBus.gain.setValueAtTime(0.0001, ctx.currentTime);
    this.musicBus.gain.exponentialRampToValueAtTime(Math.max(0.0002, this.vol.music * 0.45), ctx.currentTime + 1.5);
    this.nextBeat = ctx.currentTime + 0.1;
    this.beat = 0;
    this.musicTimer = window.setInterval(() => this.schedule(), 50);
  }

  private stopMusic(): void {
    if (this.musicTimer !== null) window.clearInterval(this.musicTimer);
    this.musicTimer = null;
    const ctx = this.ctx;
    if (!ctx) return;
    this.musicBus.gain.cancelScheduledValues(ctx.currentTime);
    this.musicBus.gain.setValueAtTime(this.musicBus.gain.value, ctx.currentTime);
    this.musicBus.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.8);
    window.setTimeout(() => { if (this.musicMode === 'off') this.applyVolumes(); }, 900);
  }

  /** Schedules sixteenth notes a little ahead of time (steady even if the page stutters). */
  private schedule(): void {
    const ctx = this.ctx!;
    const step = 60 / (this.musicMode === 'dance' ? DANCE_BPM : BPM) / 4;
    while (this.nextBeat < ctx.currentTime + 0.15) {
      this.playStep(this.beat, this.nextBeat, step);
      this.nextBeat += step;
      this.beat = (this.beat + 1) % (16 * 8);
    }
  }

  private playStep(i: number, t: number, step: number): void {
    if (this.musicMode === 'dance') return this.danceStep(i, t, step);
    const bus = this.musicBus;
    const bar = Math.floor(i / 16);
    const s = i % 16;
    const chord = CHORDS[Math.floor(bar / 2) % CHORDS.length];
    // Drums.
    if (s % 4 === 0) this.tone(bus, t, 0.22, 'sine', 140, 45, 0.9);
    if (s === 4 || s === 12) this.noiseBurst(bus, t, 0.14, 'bandpass', 1800, 0.8, 0.45);
    if (s % 2 === 1) this.noiseBurst(bus, t, 0.03, 'highpass', 8000, 0.7, s % 4 === 3 ? 0.18 : 0.1);
    // Bass: root on the eighths, an octave hop on the offbeat.
    if (s % 2 === 0) this.tone(bus, t, step * 1.8, 'triangle', mtof(chord[0] - 24 + (s % 8 === 6 ? 12 : 0)), mtof(chord[0] - 24 + (s % 8 === 6 ? 12 : 0)), 0.45, 0.01);
    // Pad: the chord at the start of each two-bar block.
    if (s === 0 && bar % 2 === 0) {
      for (const n of chord) {
        for (const det of [-6, 6]) {
          const ctx = this.ctx!;
          const o = ctx.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = mtof(n);
          o.detune.value = det;
          const f = ctx.createBiquadFilter();
          f.type = 'lowpass';
          f.frequency.value = 1100;
          const g = ctx.createGain();
          const len = step * 32;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.045, t + 0.4);
          g.gain.setValueAtTime(0.045, t + len - 0.5);
          g.gain.exponentialRampToValueAtTime(0.0001, t + len);
          o.connect(f).connect(g).connect(bus);
          o.start(t);
          o.stop(t + len + 0.05);
        }
      }
    }
    // Arpeggio from the third bar of the loop on.
    if (bar >= 2) {
      const n = chord[[0, 1, 2, 1][s % 4]] + (s >= 8 ? 12 : 0);
      this.tone(bus, t, step * 0.9, 'square', mtof(n + 12), mtof(n + 12), 0.035, 0.005);
    }
  }

  /** One sixteenth of the dance groove: four-on-the-floor, claps, slap bass, lead hook. */
  private danceStep(i: number, t: number, step: number): void {
    const bus = this.musicBus;
    const bar = Math.floor(i / 16);
    const s = i % 16;
    const chord = DANCE_CHORDS[bar % DANCE_CHORDS.length];
    if (s % 4 === 0) this.tone(bus, t, 0.25, 'sine', 160, 42, 1.0);
    if (s === 4 || s === 12) {
      this.noiseBurst(bus, t, 0.12, 'bandpass', 1500, 1.2, 0.5);
      this.noiseBurst(bus, t + 0.012, 0.1, 'bandpass', 1700, 1.2, 0.35);
    }
    if (s % 4 === 2) this.noiseBurst(bus, t, 0.05, 'highpass', 7000, 0.7, 0.22);
    // Syncopated slap bass.
    const bassPat = [0, -1, 0, 12, -1, 0, -1, 10, 0, -1, 12, -1, 7, -1, 10, 12];
    const b = bassPat[s];
    if (b >= 0) this.tone(bus, t, step * 0.9, 'square', mtof(chord[0] - 24 + b), mtof(chord[0] - 24 + b), 0.22, 0.004);
    // Off-beat chord stabs.
    if (s % 4 === 2) for (const n of chord) this.tone(bus, t, step * 1.2, 'sawtooth', mtof(n), mtof(n), 0.03, 0.004);
    // Lead hook every other bar.
    const lead = DANCE_LEAD[s];
    if (bar % 2 === 1 && lead > 0) this.tone(bus, t, step * 1.6, 'triangle', mtof(lead + (bar % 4 === 3 ? 2 : 0)), mtof(lead + (bar % 4 === 3 ? 2 : 0)), 0.12, 0.01);
  }

}

export const sound = new SoundEngine();
