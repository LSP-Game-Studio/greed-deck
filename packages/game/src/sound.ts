// 声音：WebAudio 现合成，没有音频文件。第一次按下（指针或键盘）之后才出声（浏览器的规矩）。
// 翻牌的那一声跟着这回合的噪音走：越接近上限音越高、越紧。
export interface Sound {
  unlock(): void;
  click(): void;
  flip(): void;
  /** 牌落地：noise = 这张牌加的噪音，fill = 这回合噪音占上限的比例 */
  land(noise: number, fill: number, loot: boolean): void;
  bank(gain: number): void;
  bust(): void;
  heat(up: boolean): void;
  cleared(): void;
  take(heavy: boolean): void;
  cash(): void;
  shuffle(): void;
  gadget(): void;
  drop(): void;
  extracted(): void;
  caught(): void;
  deny(): void;
  /** 开 / 关声音；返回现在是不是静音 */
  toggleMute(): boolean;
  /** 调试：一共出过几声 */
  readonly played: number;
}

/** 不出声的替身（测试、?mute=1） */
export class NullSound implements Sound {
  played = 0;
  private n(): void {
    this.played++;
  }
  unlock(): void {}
  toggleMute(): boolean {
    return true;
  }
  click(): void { this.n(); }
  flip(): void { this.n(); }
  land(): void { this.n(); }
  bank(): void { this.n(); }
  bust(): void { this.n(); }
  heat(): void { this.n(); }
  cleared(): void { this.n(); }
  take(): void { this.n(); }
  cash(): void { this.n(); }
  shuffle(): void { this.n(); }
  gadget(): void { this.n(); }
  drop(): void { this.n(); }
  extracted(): void { this.n(); }
  caught(): void { this.n(); }
  deny(): void { this.n(); }
}

export class SynthSound implements Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private muted = false;
  played = 0;

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.master !== null) this.master.gain.value = this.muted ? 0 : 0.5;
    return this.muted;
  }

  unlock(): void {
    if (this.ctx !== null) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      const ctx = new AudioContext();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.5;
      master.connect(ctx.destination);
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.ctx = ctx;
      this.master = master;
      this.noiseBuf = buf;
    } catch {
      this.ctx = null;
    }
  }

  private tone(freq: number, dur: number, type: OscillatorType, vol: number, slideTo = freq, delay = 0): void {
    const ctx = this.ctx;
    if (ctx === null || this.master === null) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo !== freq) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private hiss(dur: number, vol: number, freq: number, q = 1, delay = 0, type: BiquadFilterType = 'bandpass'): void {
    const ctx = this.ctx;
    if (ctx === null || this.master === null || this.noiseBuf === null) return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5, dur + 0.02);
  }

  private mark(): void {
    this.played++;
  }

  click(): void {
    this.mark();
    this.tone(660, 0.05, 'triangle', 0.12, 520);
  }

  flip(): void {
    this.mark();
    this.hiss(0.16, 0.22, 2400, 0.8);
  }

  land(noise: number, fill: number, loot: boolean): void {
    this.mark();
    this.hiss(0.07, 0.3, 900, 1.2, 0, 'lowpass');
    if (loot) {
      // 赃物：沉的一声
      this.tone(110, 0.28, 'sine', 0.5, 62);
      this.tone(196, 0.12, 'square', 0.08, 120);
    } else if (noise <= 0) {
      this.tone(880, 0.09, 'sine', 0.12, 1180);
    } else {
      const f = 300 + fill * 520;
      this.tone(f, 0.12 + noise * 0.03, 'triangle', 0.14 + noise * 0.05, f * 0.8);
    }
    // 快满了：加一声紧的
    if (fill >= 0.8) this.tone(1320, 0.07, 'square', 0.06, 1320, 0.05);
  }

  bank(gain: number): void {
    this.mark();
    const n = Math.max(2, Math.min(6, Math.round(gain / 4)));
    for (let i = 0; i < n; i++) this.tone(660 * Math.pow(1.122, i * 2), 0.14, 'triangle', 0.16, undefined, i * 0.055);
  }

  bust(): void {
    this.mark();
    this.tone(180, 0.5, 'sawtooth', 0.4, 60);
    this.hiss(0.5, 0.5, 300, 0.7, 0, 'lowpass');
    for (let i = 0; i < 4; i++) this.tone(980, 0.11, 'square', 0.18, 760, 0.12 + i * 0.16);
  }

  heat(up: boolean): void {
    this.mark();
    if (up) {
      this.tone(520, 0.3, 'sawtooth', 0.2, 900);
      this.tone(900, 0.3, 'sawtooth', 0.2, 520, 0.3);
    } else {
      this.tone(520, 0.3, 'sine', 0.2, 300);
    }
  }

  cleared(): void {
    this.mark();
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.25, 'triangle', 0.2, undefined, i * 0.08));
  }

  take(heavy: boolean): void {
    this.mark();
    this.tone(heavy ? 96 : 150, 0.25, 'sine', 0.5, heavy ? 55 : 90);
    this.tone(1200, 0.08, 'triangle', 0.1, 1500, 0.02);
  }

  cash(): void {
    this.mark();
    this.tone(1568, 0.08, 'square', 0.1);
    this.tone(2093, 0.2, 'square', 0.1, undefined, 0.07);
  }

  shuffle(): void {
    this.mark();
    for (let i = 0; i < 5; i++) this.hiss(0.06, 0.16, 2600 + i * 200, 1, i * 0.05);
  }

  gadget(): void {
    this.mark();
    this.tone(440, 0.12, 'sine', 0.18, 880);
    this.tone(880, 0.1, 'sine', 0.12, 1320, 0.08);
  }

  drop(): void {
    this.mark();
    this.hiss(0.2, 0.3, 700, 0.8);
    this.tone(220, 0.25, 'triangle', 0.2, 90, 0.05);
  }

  extracted(): void {
    this.mark();
    [392, 523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.4, 'triangle', 0.2, undefined, i * 0.09));
  }

  caught(): void {
    this.mark();
    this.tone(330, 0.6, 'sawtooth', 0.3, 110);
    this.tone(220, 0.9, 'sawtooth', 0.3, 55, 0.35);
  }

  deny(): void {
    this.mark();
    this.tone(180, 0.1, 'square', 0.12, 140);
  }
}
