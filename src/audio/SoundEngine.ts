/**
 * CoasterForge — procedural Web Audio synthesizer (Lane 3, T8.3).
 *
 * Zero-dependency sound engine for the M8 audio event vocabulary
 * (`AudioEvent` in src/core/types.ts): every effect is synthesized live
 * from oscillators and ONE shared procedural white-noise buffer routed
 * through BiquadFilters. No external assets, no fetched samples, no
 * named tunes or copied melodies — the recipes below are original,
 * abstract UI/mechanical effects (thuds, chimes, ratchets, swells,
 * buzzes and a short abstract victory arpeggio).
 *
 * Lifecycle rules (autoplay-policy safe):
 *   • The AudioContext is created ONLY inside `unlock()`, which the app
 *     calls from a real user gesture (first pointerdown / keydown). No
 *     context, node or buffer exists before that — nothing autoplays.
 *   • Every later gesture calls `unlock()` again; a suspended context
 *     (browser tab suspension) is resumed there.
 *   • `isSupported` degrades gracefully: when the browser exposes no
 *     AudioContext the engine is inert (no throws, no console noise) and
 *     the HUD hides the mute/volume controls.
 *
 * Graph discipline (bounded + clean):
 *   • Persistent graph: ONE master GainNode → destination, plus ONE
 *     looping wind voice (noise → bandpass → gain → master) whose gain
 *     and filter frequency track the lead-car speed. Everything else is
 *     a short-lived one-shot voice.
 *   • One-shot voices are hard-capped (`MAX_SIMULTANEOUS_VOICES`); every
 *     source is explicitly `stop()`-ed at its scheduled end and every
 *     node it created is `disconnect()`-ed in `onended`, so no node
 *     leaks across a long session.
 *   • `handleEvents()` consumes the drained `AudioEvent[]` from
 *     `SimulationEngine.drainAudioEvents()` (once per rendered frame),
 *     ignores empty arrays, and caps playback per frame so a backlog
 *     (e.g. after a tab switch) can never storm the graph. Muted audio
 *     still drains upstream — unmuting never replays stale sounds.
 *
 * Master volume / mute: `setVolume(0..1)` and `setMuted(bool)` ramp the
 * master gain with `setTargetAtTime` (no clicks). The wind voice always
 * flows through the master gain, so mute/silence covers it too.
 */

import type { AudioEvent } from '../core/types';

/** Output headroom below full scale (keeps stacked voices click-free). */
const MASTER_HEADROOM = 0.85;
/** Hard cap on simultaneously sounding one-shot sources (bounded graph). */
const MAX_SIMULTANEOUS_VOICES = 24;
/** Per-frame playback budget: a backlog beyond this is dropped, not queued. */
const MAX_EVENTS_PER_FRAME = 8;
/** Wind gain ceiling at full intensity (kept under the one-shot voices). */
const WIND_MAX_GAIN = 0.22;
/** Lead-car speed (m/s) mapped to full wind intensity. */
export const WIND_FULL_SPEED = 18;

type AudioContextConstructor = new () => AudioContext;

/** Feature probe: the (possibly webkit-prefixed) AudioContext constructor. */
function audioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Minimal structural shape of the persistent wind voice. */
interface WindVoice {
  readonly source: AudioBufferSourceNode;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private wind: WindVoice | null = null;
  private windTarget = 0;
  private windApplied = -1;
  private muted = false;
  private volume = 0.7;
  private voices = 0;
  private supported: boolean | null = null;

  /** True when this browser can run the engine (lazy, cached probe). */
  get isSupported(): boolean {
    if (this.supported === null) {
      this.supported = audioContextConstructor() !== null;
    }
    return this.supported;
  }

  /** True while the master output is muted (state survives init). */
  get isMuted(): boolean {
    return this.muted;
  }

  /** Current master volume in [0, 1] (state survives init). */
  get masterVolume(): number {
    return this.volume;
  }

  /**
   * Lazy initialization + gesture resume. MUST only be called from a user
   * gesture handler (the app registers pointerdown/keydown listeners).
   * Creates the context, master gain, shared noise buffer and the wind
   * voice on first call; resumes a suspended context on later calls.
   * Never throws — an unsupported or failing browser stays inert.
   */
  unlock(): void {
    const Ctor = audioContextConstructor();
    if (Ctor === null) return;
    if (this.ctx === null) {
      try {
        const ctx = new Ctor();
        const master = ctx.createGain();
        master.gain.value = this.effectiveMasterGain();
        master.connect(ctx.destination);
        this.ctx = ctx;
        this.master = master;
        this.noiseBuffer = this.createNoiseBuffer(ctx);
        this.startWind(ctx, master);
      } catch {
        // Construction failed (restricted embed / resource limit): stay inert.
        this.ctx = null;
        this.master = null;
        this.noiseBuffer = null;
        this.wind = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {
        // Resume refused outside a gesture: the next gesture retries.
      });
    }
  }

  /** Mute/unmute (ramped; state is remembered even before init). */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
  }

  /** Master volume in [0, 1] (ramped; remembered even before init). */
  setVolume(volume: number): void {
    this.volume = clamp01(volume);
    this.applyMasterGain();
  }

  /**
   * Speed-modulated wind rush: `intensity` in [0, 1] derived from the lead
   * car speed (main.ts maps `train.speed / WIND_FULL_SPEED`, gated on a
   * running train). Ramped toward the target so the wind swells/fades
   * smoothly; a no-op until the context exists (the target is remembered
   * and applied on unlock).
   */
  setWindIntensity(intensity: number): void {
    this.windTarget = clamp01(intensity);
    this.applyWind();
  }

  /**
   * Consume one frame's drained events (oldest first). Empty arrays and
   * missing/suspended contexts are ignored; excess events beyond the
   * per-frame budget are dropped (transient effects — never queued).
   */
  handleEvents(events: readonly AudioEvent[]): void {
    if (events.length === 0) return;
    const ctx = this.ctx;
    if (ctx === null || this.master === null || ctx.state !== 'running') return;
    const count = Math.min(events.length, MAX_EVENTS_PER_FRAME);
    for (let i = 0; i < count; i += 1) {
      switch (events[i]) {
        case 'build_place':
          this.playThud();
          break;
        case 'cash_earn':
          this.playChime();
          break;
        case 'coaster_click':
          this.playRatchet();
          break;
        case 'ride_open':
          this.playOpen();
          break;
        case 'breakdown':
          this.playBreakdown();
          break;
        case 'scenario_win':
          this.playFanfare();
          break;
      }
    }
  }

  /** Stop the wind voice, close the context and drop every reference. */
  dispose(): void {
    const ctx = this.ctx;
    this.wind = null;
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.voices = 0;
    if (ctx !== null) {
      ctx.close().catch(() => {
        // Already closed / never started: nothing to clean.
      });
    }
  }

  // --- Internals -------------------------------------------------------------

  private effectiveMasterGain(): number {
    return this.muted ? 0 : this.volume * MASTER_HEADROOM;
  }

  private applyMasterGain(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (ctx === null || master === null) return;
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(this.effectiveMasterGain(), now, 0.015);
  }

  /** 1.5 s of procedural white noise — the single source for every voice. */
  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 1.5);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /** Persistent wind voice: looping noise → bandpass → gain → master. */
  private startWind(ctx: AudioContext, master: GainNode): void {
    const noise = this.noiseBuffer;
    if (noise === null) return;
    try {
      const source = ctx.createBufferSource();
      source.buffer = noise;
      source.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 320;
      filter.Q.value = 0.7;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      source.start();
      this.wind = { source, filter, gain };
      this.windApplied = -1; // force the first ramp to apply the target
      this.applyWind();
    } catch {
      this.wind = null;
    }
  }

  private applyWind(): void {
    const ctx = this.ctx;
    const wind = this.wind;
    if (ctx === null || wind === null) return;
    // Shape the response so slow speeds stay silent-ish and fast speeds roar.
    const shaped = Math.pow(this.windTarget, 1.4);
    if (Math.abs(shaped - this.windApplied) < 0.004) return;
    this.windApplied = shaped;
    const now = ctx.currentTime;
    wind.gain.gain.setTargetAtTime(shaped * WIND_MAX_GAIN, now, 0.12);
    wind.filter.frequency.setTargetAtTime(300 + shaped * 850, now, 0.18);
  }

  /**
   * Register a one-shot source: count it against the voice cap, schedule
   * its stop and disconnect every node it owns when it ends (clean graph).
   */
  private trackSource(
    source: AudioScheduledSourceNode,
    stopTime: number,
    owned: readonly AudioNode[],
  ): void {
    this.voices += 1;
    source.onended = () => {
      for (const node of owned) node.disconnect();
      this.voices -= 1;
    };
    try {
      source.stop(stopTime);
    } catch {
      // Already stopped: cleanup still happens via onended.
    }
  }

  /** Attack/decay envelope on a gain param (exponential, click-free). */
  private envelope(
    gain: GainNode,
    t0: number,
    peak: number,
    attack: number,
    decay: number,
  ): void {
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  }

  private noiseSource(): AudioBufferSourceNode | null {
    const ctx = this.ctx;
    const noise = this.noiseBuffer;
    if (ctx === null || noise === null) return null;
    const source = ctx.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    return source;
  }

  /**
   * `build_place` — soft mechanical thud: a pitch-dropping low sine "body"
   * plus a brief low-passed noise "impact".
   */
  private playThud(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (ctx === null || master === null || this.voices >= MAX_SIMULTANEOUS_VOICES) {
      return;
    }
    const t0 = ctx.currentTime;
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(120, t0);
    body.frequency.exponentialRampToValueAtTime(46, t0 + 0.14);
    const bodyGain = ctx.createGain();
    this.envelope(bodyGain, t0, 0.5, 0.006, 0.2);
    body.connect(bodyGain);
    bodyGain.connect(master);
    body.start(t0);
    this.trackSource(body, t0 + 0.24, [body, bodyGain]);

    const noise = this.noiseSource();
    if (noise !== null && this.voices < MAX_SIMULTANEOUS_VOICES) {
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 320;
      const noiseGain = ctx.createGain();
      this.envelope(noiseGain, t0, 0.22, 0.004, 0.07);
      noise.connect(lowpass);
      lowpass.connect(noiseGain);
      noiseGain.connect(master);
      noise.start(t0);
      this.trackSource(noise, t0 + 0.1, [noise, lowpass, noiseGain]);
    }
  }

  /**
   * `cash_earn` — bright abstract chime: two detuned sine partials a clean
   * fifth apart with a fast exponential decay and a tiny noise "ting".
   */
  private playChime(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (ctx === null || master === null || this.voices >= MAX_SIMULTANEOUS_VOICES) {
      return;
    }
    const t0 = ctx.currentTime;
    const partials: ReadonlyArray<{ freq: number; peak: number; decay: number }> = [
      { freq: 1046.5, peak: 0.2, decay: 0.28 },
      { freq: 1568.0, peak: 0.12, decay: 0.34 },
    ];
    for (const partial of partials) {
      if (this.voices >= MAX_SIMULTANEOUS_VOICES) break;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(partial.freq, t0);
      const gain = ctx.createGain();
      this.envelope(gain, t0, partial.peak, 0.005, partial.decay);
      osc.connect(gain);
      gain.connect(master);
      osc.start(t0);
      this.trackSource(osc, t0 + partial.decay + 0.05, [osc, gain]);
    }
    const noise = this.noiseSource();
    if (noise !== null && this.voices < MAX_SIMULTANEOUS_VOICES) {
      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 5200;
      bandpass.Q.value = 6;
      const noiseGain = ctx.createGain();
      this.envelope(noiseGain, t0, 0.06, 0.003, 0.05);
      noise.connect(bandpass);
      bandpass.connect(noiseGain);
      noiseGain.connect(master);
      noise.start(t0);
      this.trackSource(noise, t0 + 0.08, [noise, bandpass, noiseGain]);
    }
  }

  /**
   * `coaster_click` — chain-lift ratchet tick: a hair-short band-passed
   * noise snap with a faint high square blip (tiny per-tick jitter keeps
   * long lifts from sounding robotic; audio-only, never simulation).
   */
  private playRatchet(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (ctx === null || master === null || this.voices >= MAX_SIMULTANEOUS_VOICES) {
      return;
    }
    const t0 = ctx.currentTime;
    const jitter = 0.9 + Math.random() * 0.2;
    const noise = this.noiseSource();
    if (noise !== null) {
      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 1750 * jitter;
      bandpass.Q.value = 9;
      const noiseGain = ctx.createGain();
      this.envelope(noiseGain, t0, 0.16, 0.002, 0.03);
      noise.connect(bandpass);
      bandpass.connect(noiseGain);
      noiseGain.connect(master);
      noise.start(t0);
      this.trackSource(noise, t0 + 0.05, [noise, bandpass, noiseGain]);
    }
    if (this.voices >= MAX_SIMULTANEOUS_VOICES) return;
    const blip = ctx.createOscillator();
    blip.type = 'square';
    blip.frequency.value = 2300 * jitter;
    const blipGain = ctx.createGain();
    this.envelope(blipGain, t0, 0.035, 0.002, 0.014);
    blip.connect(blipGain);
    blipGain.connect(master);
    blip.start(t0);
    this.trackSource(blip, t0 + 0.03, [blip, blipGain]);
  }

  /**
   * `ride_open` — welcoming open swell: a rising filtered-noise sweep
   * under a gentle rising sine glide (abstract "here we go" effect).
   */
  private playOpen(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (ctx === null || master === null || this.voices >= MAX_SIMULTANEOUS_VOICES) {
      return;
    }
    const t0 = ctx.currentTime;
    const noise = this.noiseSource();
    if (noise !== null) {
      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.Q.value = 1.2;
      bandpass.frequency.setValueAtTime(320, t0);
      bandpass.frequency.exponentialRampToValueAtTime(950, t0 + 0.45);
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.0001, t0);
      noiseGain.gain.exponentialRampToValueAtTime(0.16, t0 + 0.18);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
      noise.connect(bandpass);
      bandpass.connect(noiseGain);
      noiseGain.connect(master);
      noise.start(t0);
      this.trackSource(noise, t0 + 0.6, [noise, bandpass, noiseGain]);
    }
    if (this.voices >= MAX_SIMULTANEOUS_VOICES) return;
    const glide = ctx.createOscillator();
    glide.type = 'sine';
    glide.frequency.setValueAtTime(220, t0);
    glide.frequency.exponentialRampToValueAtTime(440, t0 + 0.4);
    const glideGain = ctx.createGain();
    this.envelope(glideGain, t0, 0.12, 0.05, 0.4);
    glide.connect(glideGain);
    glideGain.connect(master);
    glide.start(t0);
    this.trackSource(glide, t0 + 0.55, [glide, glideGain]);
  }

  /**
   * `breakdown` — harsh mechanical fault: two detuned falling saws through
   * a low-pass plus a band-passed noise crunch (abstract failure growl).
   */
  private playBreakdown(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (ctx === null || master === null || this.voices >= MAX_SIMULTANEOUS_VOICES) {
      return;
    }
    const t0 = ctx.currentTime;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(600, t0);
    lowpass.frequency.exponentialRampToValueAtTime(180, t0 + 0.5);
    const sawGain = ctx.createGain();
    this.envelope(sawGain, t0, 0.16, 0.01, 0.5);
    lowpass.connect(sawGain);
    sawGain.connect(master);
    const saws: OscillatorNode[] = [];
    for (const freq of [150, 156]) {
      if (this.voices >= MAX_SIMULTANEOUS_VOICES) break;
      const saw = ctx.createOscillator();
      saw.type = 'sawtooth';
      saw.frequency.setValueAtTime(freq, t0);
      saw.frequency.exponentialRampToValueAtTime(freq * 0.45, t0 + 0.5);
      saw.connect(lowpass);
      saw.start(t0);
      saws.push(saw);
      this.trackSource(saw, t0 + 0.6, [saw]);
    }
    if (saws.length > 0) {
      // Disconnect the shared filter/gain when the last saw ends.
      const last = saws[saws.length - 1];
      const prevOnended = last.onended;
      last.onended = (ev: Event) => {
        prevOnended?.call(last, ev);
        lowpass.disconnect();
        sawGain.disconnect();
      };
    } else {
      lowpass.disconnect();
      sawGain.disconnect();
    }
    const noise = this.noiseSource();
    if (noise !== null && this.voices < MAX_SIMULTANEOUS_VOICES) {
      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 260;
      bandpass.Q.value = 1.4;
      const noiseGain = ctx.createGain();
      this.envelope(noiseGain, t0, 0.18, 0.008, 0.28);
      noise.connect(bandpass);
      bandpass.connect(noiseGain);
      noiseGain.connect(master);
      noise.start(t0);
      this.trackSource(noise, t0 + 0.32, [noise, bandpass, noiseGain]);
    }
  }

  /**
   * `scenario_win` — short ORIGINAL victory fanfare: a three-note rising
   * synth arpeggio (square through a low-pass, triangle doubling) ending
   * on a held note with a noise sparkle. Generic ascending shape, fully
   * synthesized — not a named tune or copied melody.
   */
  private playFanfare(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (ctx === null || master === null || this.voices >= MAX_SIMULTANEOUS_VOICES) {
      return;
    }
    const t0 = ctx.currentTime;
    const notes: ReadonlyArray<{ at: number; freq: number; hold: number }> = [
      { at: 0.0, freq: 392.0, hold: 0.16 },
      { at: 0.14, freq: 523.25, hold: 0.16 },
      { at: 0.28, freq: 659.25, hold: 0.5 },
    ];
    for (const note of notes) {
      if (this.voices >= MAX_SIMULTANEOUS_VOICES) break;
      const start = t0 + note.at;
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 2400;
      const noteGain = ctx.createGain();
      this.envelope(noteGain, start, 0.14, 0.012, note.hold);
      lowpass.connect(noteGain);
      noteGain.connect(master);
      const square = ctx.createOscillator();
      square.type = 'square';
      square.frequency.value = note.freq;
      square.connect(lowpass);
      square.start(start);
      const owned: AudioNode[] = [square, lowpass, noteGain];
      this.trackSource(square, start + note.hold + 0.06, owned);
      if (this.voices < MAX_SIMULTANEOUS_VOICES) {
        const triangle = ctx.createOscillator();
        triangle.type = 'triangle';
        triangle.frequency.value = note.freq * 2.003; // slight shimmer detune
        const triGain = ctx.createGain();
        this.envelope(triGain, start, 0.05, 0.012, note.hold * 0.8);
        triangle.connect(triGain);
        triGain.connect(master);
        triangle.start(start);
        this.trackSource(triangle, start + note.hold + 0.06, [triangle, triGain]);
      }
    }
    const noise = this.noiseSource();
    if (noise !== null && this.voices < MAX_SIMULTANEOUS_VOICES) {
      const start = t0 + 0.28;
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 6000;
      const noiseGain = ctx.createGain();
      this.envelope(noiseGain, start, 0.06, 0.01, 0.35);
      noise.connect(highpass);
      highpass.connect(noiseGain);
      noiseGain.connect(master);
      noise.start(start);
      this.trackSource(noise, start + 0.45, [noise, highpass, noiseGain]);
    }
  }
}