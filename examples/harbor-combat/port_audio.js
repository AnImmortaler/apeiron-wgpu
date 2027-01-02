// Step 4B-2 零外部音频文件的 Web Audio 港口程序化声场（雨声、北海海风、远方雾笛与材质脚步声）

export class PortSoundscape {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.rainGain = null;
    this.rainFilter = null;
    this.windGain = null;
    this.enabled = false;
    this._initialized = false;
    this._rainAmount = 0.72;
    this._foghornTimer = 0;
  }

  _createNoiseBuffer(ctx, seconds = 4.0, pink = true) {
    const sampleRate = ctx.sampleRate;
    const len = Math.floor(sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);

    if (!pink) {
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return buf;
    }

    // Paul Kellet 粉红噪声滤波器（雨声和海风比纯白噪自然得多）
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.085;
      b6 = white * 0.115926;
    }
    return buf;
  }

  init() {
    if (this._initialized) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    this.pinkBuf = this._createNoiseBuffer(ctx, 4.0, true);
    this.whiteBuf = this._createNoiseBuffer(ctx, 2.0, false);

    this.master = ctx.createGain();
    this.master.gain.value = 0.0;
    this.master.connect(ctx.destination);

    // 1. 持续降雨层（带通 + 高频沙沙雨滴声）
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = this.pinkBuf;
    rainSrc.loop = true;

    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = "bandpass";
    this.rainFilter.frequency.value = 1450;
    this.rainFilter.Q.value = 0.45;

    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0.25;

    rainSrc.connect(this.rainFilter);
    this.rainFilter.connect(this.rainGain);
    this.rainGain.connect(this.master);
    rainSrc.start();

    // 2. 北海低频海风与涌浪声（LFO 缓慢呼吸调制）
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.pinkBuf;
    windSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "lowpass";
    windFilter.frequency.value = 260;
    windFilter.Q.value = 1.4;

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.11;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 95;
    lfo.connect(lfoGain);
    lfoGain.connect(windFilter.frequency);
    lfo.start();

    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.32;

    windSrc.connect(windFilter);
    windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    windSrc.start();

    this._initialized = true;
    this.setRainAmount(this._rainAmount);
  }

  setEnabled(flag) {
    this.enabled = flag;
    if (flag && !this._initialized) {
      this.init();
    }
    if (!this.ctx) return;
    if (flag && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(flag ? 0.65 : 0.0, now, 0.15);
  }

  setRainAmount(rain) {
    this._rainAmount = Math.max(0, Math.min(1, rain));
    if (!this._initialized) return;
    const now = this.ctx.currentTime;
    this.rainGain.gain.setTargetAtTime(this._rainAmount * 0.48, now, 0.12);
    this.rainFilter.frequency.setTargetAtTime(900 + this._rainAmount * 1100, now, 0.15);
    this.windGain.gain.setTargetAtTime(0.24 + this._rainAmount * 0.18, now, 0.2);
  }

  update(dt) {
    if (!this.enabled || !this._initialized) return;
    this._foghornTimer += dt;
    // 每隔约 24 秒在远海吹响一次极低沉克制的雾笛（工业海港灵魂氛围）
    if (this._foghornTimer > 24.0) {
      this._foghornTimer = -Math.random() * 8.0;
      this.playDistantFoghorn();
    }
  }

  playDistantFoghorn() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = "sawtooth";
    osc2.type = "triangle";
    osc1.frequency.setValueAtTime(69.3, now);       // C#2 低沉船笛
    osc2.frequency.setValueAtTime(103.8, now);      // 五度泛音

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 185;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.055, now + 0.9);
    g.gain.setValueAtTime(0.050, now + 2.6);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 4.4);

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(g);
    g.connect(this.master);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 4.5);
    osc2.stop(now + 4.5);
  }

  playFootstep(surface = "asphalt", volume = 0.8) {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 1. 鞋底低频着地闷响
    const thud = ctx.createOscillator();
    thud.type = "sine";
    const baseF = surface === "steel" ? 135 : 88;
    thud.frequency.setValueAtTime(baseF + Math.random() * 18, now);
    thud.frequency.exponentialRampToValueAtTime(34, now + 0.085);

    const thudG = ctx.createGain();
    thudG.gain.setValueAtTime(0.18 * volume, now);
    thudG.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    thud.connect(thudG);
    thudG.connect(this.master);
    thud.start(now);
    thud.stop(now + 0.1);

    // 2. 表面材质高频质感（花纹钢板金属脆响 vs 雨天水洼溅水声）
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = this.whiteBuf;
    const filt = ctx.createBiquadFilter();
    const g = ctx.createGain();

    if (surface === "steel") {
      filt.type = "bandpass";
      filt.frequency.value = 1900 + Math.random() * 450;
      filt.Q.value = 5.5;
      g.gain.setValueAtTime(0.14 * volume, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    } else if (this._rainAmount > 0.18) {
      filt.type = "bandpass";
      filt.frequency.value = 2200 + Math.random() * 900;
      filt.Q.value = 1.1;
      g.gain.setValueAtTime(0.16 * volume * Math.min(1, this._rainAmount + 0.3), now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    } else {
      filt.type = "bandpass";
      filt.frequency.value = 950 + Math.random() * 260;
      filt.Q.value = 1.6;
      g.gain.setValueAtTime(0.08 * volume, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    }

    nSrc.connect(filt);
    filt.connect(g);
    g.connect(this.master);
    nSrc.start(now, Math.random() * 1.2, 0.16);
  }

  playGunshot() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 低频枪机后坐重击
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(175 + Math.random() * 25, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.085);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.32, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(og); og.connect(this.master);
    osc.start(now); osc.stop(now + 0.1);

    // 高频脉冲爆裂噪声
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = this.whiteBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(1850 + Math.random() * 350, now);
    bp.Q.value = 0.85;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.34, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    nSrc.connect(bp); bp.connect(ng); ng.connect(this.master);
    nSrc.start(now, Math.random() * 0.8, 0.11);
  }

  playReload() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const clicks = [[0.0, 520], [0.42, 340], [0.85, 760]];
    for (const [off, freq] of clicks) {
      const osc = ctx.createOscillator();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, now + off);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.55, now + off + 0.045);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.08, now + off);
      g.gain.exponentialRampToValueAtTime(0.001, now + off + 0.055);
      osc.connect(g); g.connect(this.master);
      osc.start(now + off); osc.stop(now + off + 0.06);
    }
  }

  playHitMarker(killed = false) {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(killed ? 1480 : 1120, now);
    osc.frequency.exponentialRampToValueAtTime(killed ? 680 : 880, now + (killed ? 0.09 : 0.045));
    const g = ctx.createGain();
    g.gain.setValueAtTime(killed ? 0.22 : 0.15, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (killed ? 0.10 : 0.05));
    osc.connect(g); g.connect(this.master);
    osc.start(now); osc.stop(now + 0.11);
  }

  playExplosion() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = this.pinkBuf;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(620, now);
    lp.frequency.exponentialRampToValueAtTime(90, now + 0.45);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.50, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    nSrc.connect(lp); lp.connect(g); g.connect(this.master);
    nSrc.start(now, Math.random(), 0.50);
  }

  playEnemyShot() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.13);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(g); g.connect(this.master);
    osc.start(now); osc.stop(now + 0.15);
  }

  playPlayerHit() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.30, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g); g.connect(this.master);
    osc.start(now); osc.stop(now + 0.20);
  }

  playMechStomp(dist = 10.0) {
    if (!this.enabled || !this._initialized) return;
    const atten = Math.max(0.0, Math.min(1.0, 1.0 - dist / 28.0));
    if (atten < 0.04) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(76, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.19);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.28 * atten * atten, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    osc.connect(g); g.connect(this.master);
    osc.start(now); osc.stop(now + 0.22);
  }

  playBoltRack() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    [0.0, 0.085].forEach((dtOff, k) => {
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(k === 0 ? 1150 : 1480, now + dtOff);
      osc.frequency.exponentialRampToValueAtTime(k === 0 ? 520 : 680, now + dtOff + 0.055);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.11, now + dtOff);
      g.gain.exponentialRampToValueAtTime(0.001, now + dtOff + 0.06);
      osc.connect(g); g.connect(this.master);
      osc.start(now + dtOff); osc.stop(now + dtOff + 0.065);
    });
  }

  playMagClick() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "square";
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.045);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.10, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(g); g.connect(this.master);
    osc.start(now); osc.stop(now + 0.055);
  }

  playFlashlightClick() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1950, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.022);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.07, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
    osc.connect(g); g.connect(this.master);
    osc.start(now); osc.stop(now + 0.03);
  }

  playVictory() {
    if (!this.enabled || !this._initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((f, idx) => {
      const t0 = now + idx * 0.11;
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(f, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.14, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.connect(g); g.connect(this.master);
      osc.start(t0); osc.stop(t0 + 0.58);
    });
  }
}

