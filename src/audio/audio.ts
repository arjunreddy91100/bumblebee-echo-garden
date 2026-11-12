/**
 * All sound is synthesised live with the Web Audio API — no samples, no files.
 * Continuous layers (wing buzz, wind, drift sizzle) follow the flight state;
 * one-shots are tiny oscillator/noise recipes; music is a small generative
 * loop of pads and plucks that picks up a pulse during races.
 */
type Shot =
  | 'nectar' | 'boost' | 'turbo' | 'tier' | 'checkpoint' | 'lap' | 'finish' | 'beep' | 'go' | 'web' | 'wind'
  | 'brush' | 'scrape' | 'click' | 'hover' | 'back' | 'gate' | 'bloom' | 'record';

const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98];
const CHORDS = [
  [130.81, 196.0, 246.94, 329.63], // Cmaj7
  [110.0, 164.81, 196.0, 261.63], // Am7
  [87.31, 130.81, 164.81, 220.0], // Fmaj7
  [98.0, 146.83, 196.0, 293.66], // Gsus/6
];

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private music!: GainNode;
  private noiseBuf!: AudioBuffer;
  private buzzA!: OscillatorNode;
  private buzzB!: OscillatorNode;
  private buzzFilter!: BiquadFilterNode;
  private buzzGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private windGain!: GainNode;
  private driftGain!: GainNode;
  private delay!: DelayNode;
  private vol = { master: 0.8, music: 0.5, sfx: 0.9 };
  private nectarStep = 0;
  private nectarAt = 0;
  private nextBeat = 0;
  private beat = 0;
  private timer: number | null = null;
  /** 0 = menu ambience, 1 = racing. */
  intensity = 0;

  get ready(): boolean { return !!this.ctx; }

  /** Browsers only allow audio after a user gesture; call this from one. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    this.master.connect(limiter).connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.music = ctx.createGain();
    this.sfx.connect(this.master);
    this.music.connect(this.master);
    this.setVolumes(this.vol.master, this.vol.music, this.vol.sfx);

    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // --- wing buzz: two detuned saws, amplitude-fluttered at wing-beat rate
    this.buzzA = ctx.createOscillator();
    this.buzzB = ctx.createOscillator();
    this.buzzA.type = 'sawtooth';
    this.buzzB.type = 'sawtooth';
    this.buzzFilter = ctx.createBiquadFilter();
    this.buzzFilter.type = 'lowpass';
    this.buzzFilter.Q.value = 2;
    const flutter = ctx.createGain();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 27;
    lfoGain.gain.value = 0.45;
    flutter.gain.value = 0.55;
    lfo.connect(lfoGain).connect(flutter.gain);
    this.buzzGain = ctx.createGain();
    this.buzzGain.gain.value = 0;
    this.buzzA.connect(this.buzzFilter);
    this.buzzB.connect(this.buzzFilter);
    this.buzzFilter.connect(flutter).connect(this.buzzGain).connect(this.sfx);
    this.buzzA.start(); this.buzzB.start(); lfo.start();

    // --- rushing air
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuf;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.sfx);
    wind.start();

    // --- drift sizzle
    const siz = ctx.createBufferSource();
    siz.buffer = this.noiseBuf;
    siz.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 3200;
    this.driftGain = ctx.createGain();
    this.driftGain.gain.value = 0;
    siz.connect(hp).connect(this.driftGain).connect(this.sfx);
    siz.start();

    // --- music bus with a soft echo
    this.delay = ctx.createDelay(1);
    this.delay.delayTime.value = 0.36;
    const fb = ctx.createGain();
    fb.gain.value = 0.34;
    const wet = ctx.createGain();
    wet.gain.value = 0.4;
    this.delay.connect(fb).connect(this.delay);
    this.delay.connect(wet).connect(this.music);

    this.nextBeat = ctx.currentTime + 0.2;
    this.timer = window.setInterval(() => this.schedule(), 60);
  }

  setVolumes(master: number, music: number, sfx: number): void {
    this.vol = { master, music, sfx };
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(master, t, 0.05);
    this.music.gain.setTargetAtTime(music * 0.55, t, 0.05);
    this.sfx.gain.setTargetAtTime(sfx, t, 0.05);
  }

  /** Drive the continuous layers. All arguments 0..1 except tier (0..3). */
  flight(active: boolean, speed: number, boost: number, drifting: boolean, tier: number): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = 138 + speed * 78 + boost * 42;
    this.buzzA.frequency.setTargetAtTime(f, t, 0.06);
    this.buzzB.frequency.setTargetAtTime(f * 1.011, t, 0.06);
    this.buzzFilter.frequency.setTargetAtTime(520 + speed * 1100 + boost * 700, t, 0.08);
    this.buzzGain.gain.setTargetAtTime(active ? 0.022 + speed * 0.03 : 0, t, 0.12);
    this.windFilter.frequency.setTargetAtTime(420 + speed * 1300 + boost * 800, t, 0.1);
    this.windGain.gain.setTargetAtTime(active ? speed * speed * 0.085 + boost * 0.07 : 0, t, 0.15);
    this.driftGain.gain.setTargetAtTime(active && drifting ? 0.018 + tier * 0.014 : 0, t, 0.04);
  }

  private tone(
    freq: number, dur: number, type: OscillatorType, gain: number, when = 0, glide = 0, bus: AudioNode | null = null,
    attack = 0.005,
  ): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (glide) o.frequency.exponentialRampToValueAtTime(Math.max(20, glide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus ?? this.sfx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private noise(dur: number, type: BiquadFilterType, f0: number, f1: number, gain: number, when = 0, q = 1): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + when;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + Math.min(0.04, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  play(name: Shot, arg = 0): void {
    if (!this.ctx) return;
    switch (name) {
      case 'nectar': {
        // consecutive pickups climb a pentatonic scale
        const now = this.ctx.currentTime;
        this.nectarStep = now - this.nectarAt < 2.2 ? Math.min(PENTA.length - 1, this.nectarStep + 1) : 0;
        this.nectarAt = now;
        const f = PENTA[this.nectarStep] * (arg > 1.2 ? 1 : 1);
        this.tone(f, 0.42, 'sine', 0.2);
        this.tone(f * 2.01, 0.25, 'sine', 0.07);
        if (arg > 1.2) this.tone(f * 1.5, 0.5, 'triangle', 0.08, 0.06);
        break;
      }
      case 'boost':
        this.noise(0.55, 'bandpass', 380, 2600, 0.3, 0, 1.4);
        this.tone(110, 0.5, 'sawtooth', 0.09, 0, 360);
        this.tone(220, 0.35, 'triangle', 0.1, 0, 660);
        break;
      case 'turbo':
        for (let i = 0; i < 3; i++) this.tone(660 * Math.pow(1.26, i) * (1 + arg * 0.12), 0.16, 'triangle', 0.13, i * 0.045);
        this.noise(0.4, 'bandpass', 900, 3600, 0.16, 0, 2);
        break;
      case 'tier':
        this.tone([660, 880, 1174][Math.max(0, Math.min(2, arg - 1))], 0.12, 'square', 0.05);
        break;
      case 'checkpoint':
        this.tone(783.99, 0.18, 'sine', 0.16);
        this.tone(1046.5, 0.3, 'sine', 0.16, 0.09);
        break;
      case 'lap':
        [783.99, 987.77, 1318.51].forEach((f, i) => this.tone(f, 0.3, 'triangle', 0.15, i * 0.09));
        break;
      case 'finish':
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, 0.28, 'triangle', 0.17, i * 0.1));
        [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f) => this.tone(f, 1.6, 'sine', 0.09, 0.45, 0, null, 0.03));
        this.noise(1.2, 'highpass', 5000, 9000, 0.05, 0.45);
        break;
      case 'record':
        [1046.5, 1318.51, 1567.98, 2093].forEach((f, i) => this.tone(f, 0.5, 'sine', 0.11, 0.9 + i * 0.08));
        break;
      case 'beep':
        this.tone(440, 0.16, 'square', 0.08);
        this.tone(440, 0.2, 'sine', 0.16);
        break;
      case 'go':
        this.tone(880, 0.5, 'square', 0.07);
        this.tone(880, 0.6, 'sine', 0.18);
        this.tone(1318.51, 0.6, 'sine', 0.1);
        break;
      case 'web':
        this.tone(130, 0.25, 'sine', 0.35, 0, 48);
        this.tone(700, 0.4, 'sawtooth', 0.06, 0.02, 180);
        this.noise(0.25, 'bandpass', 1800, 500, 0.14, 0, 3);
        break;
      case 'wind':
        this.noise(0.9, 'bandpass', 500, 2200, 0.2, 0, 0.9);
        this.tone(330, 0.7, 'sine', 0.04, 0, 660);
        break;
      case 'brush':
        this.tone(880, 0.5, 'sine', 0.14, 0, 1760);
        [1174.66, 1567.98, 1975.53].forEach((f, i) => this.tone(f, 0.45, 'sine', 0.09, 0.08 + i * 0.07));
        this.noise(0.5, 'highpass', 6000, 9000, 0.05);
        break;
      case 'scrape':
        this.noise(0.14, 'bandpass', 2400, 1200, 0.1, 0, 0.8);
        break;
      case 'click':
        this.tone(740, 0.07, 'triangle', 0.14);
        this.tone(1110, 0.1, 'sine', 0.07, 0.02);
        break;
      case 'hover':
        this.tone(990, 0.04, 'sine', 0.035);
        break;
      case 'back':
        this.tone(520, 0.09, 'triangle', 0.12, 0, 390);
        break;
      case 'gate':
        [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98].forEach((f, i) => this.tone(f, 0.9, 'sine', 0.1, i * 0.11, 0, null, 0.02));
        this.noise(1.4, 'highpass', 4000, 9000, 0.05);
        break;
      case 'bloom':
        [261.63, 329.63, 392.0, 493.88].forEach((f, i) => this.tone(f, 2.6, 'sine', 0.06, i * 0.18, 0, null, 0.5));
        break;
    }
  }

  /** Look-ahead scheduler for the generative score. */
  private schedule(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const step = 0.3; // eighth notes at 100 bpm
    while (this.nextBeat < ctx.currentTime + 0.25) {
      const t = this.nextBeat - ctx.currentTime;
      const b = this.beat;
      const chord = CHORDS[Math.floor(b / 16) % CHORDS.length];
      if (b % 16 === 0) {
        // pad: slow swell on each chord change
        for (const f of chord) {
          this.pad(f * 2, t, 5.2, 0.028);
          this.pad(f * 2.005, t, 5.2, 0.02);
        }
      }
      // kalimba-like plucks through the echo
      const r = Math.sin(b * 12.9898) * 43758.5453;
      const rnd = r - Math.floor(r);
      if (rnd < 0.3 + this.intensity * 0.18 || b % 8 === 0) {
        const n = chord[Math.floor(rnd * 97) % chord.length] * (rnd > 0.6 ? 4 : 2);
        this.pluck(n, t, 0.07);
      }
      if (this.intensity > 0.1) {
        if (b % 4 === 0) this.tone(chord[0] / 2, 0.28, 'triangle', 0.16 * this.intensity, t, 0, this.music);
        if (b % 2 === 0) this.tone(96, 0.12, 'sine', 0.2 * this.intensity, t, 42, this.music);
        if (b % 2 === 1) this.hat(t, 0.025 * this.intensity);
      }
      this.beat++;
      this.nextBeat += step;
    }
  }

  private pad(freq: number, when: number, dur: number, gain: number): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const f = ctx.createBiquadFilter();
    o.type = 'triangle';
    o.frequency.value = freq;
    f.type = 'lowpass';
    f.frequency.value = 1100;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 1.6);
    g.gain.linearRampToValueAtTime(gain * 0.7, t + dur - 1.2);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    o.connect(f).connect(g).connect(this.music);
    o.start(t);
    o.stop(t + dur + 0.1);
  }

  private pluck(freq: number, when: number, gain: number): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    o.connect(g);
    g.connect(this.music);
    g.connect(this.delay);
    o.start(t);
    o.stop(t + 0.8);
  }

  private hat(when: number, gain: number): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + when;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 7000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    src.connect(f).connect(g).connect(this.music);
    src.start(t, Math.random());
    src.stop(t + 0.08);
  }

  dispose(): void {
    if (this.timer !== null) clearInterval(this.timer);
    void this.ctx?.close();
  }
}
