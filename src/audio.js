class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.lastDrillTime = 0;
  }

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
  }

  playTone({ freq = 440, endFreq = null, duration = 0.1, type = 'sine', volume = 0.12 }) {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(now);
    osc.stop(now + duration);
  }

  playDrillTick(hardness = 1) {
    if (this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastDrillTime < 85) return;
    this.lastDrillTime = nowMs;

    const baseFreq = 95 + Math.min(80, hardness * 8) + Math.random() * 25;
    this.playTone({
      freq: baseFreq,
      endFreq: baseFreq * 0.65,
      duration: 0.065,
      type: 'sawtooth',
      volume: 0.07,
    });
  }

  playBreakBlock() {
    this.playTone({
      freq: 140,
      endFreq: 55,
      duration: 0.09,
      type: 'triangle',
      volume: 0.12,
    });
  }

  playCollectOre(value = 10) {
    const pitch = Math.min(980, 460 + value * 1.2);
    this.playTone({
      freq: pitch,
      endFreq: pitch * 1.4,
      duration: 0.14,
      type: 'sine',
      volume: 0.14,
    });
  }

  playSell() {
    this.playTone({ freq: 523, endFreq: 659, duration: 0.1, type: 'triangle', volume: 0.14 });
    setTimeout(() => {
      this.playTone({ freq: 659, endFreq: 784, duration: 0.14, type: 'triangle', volume: 0.14 });
    }, 80);
  }

  playUpgrade() {
    this.playTone({ freq: 380, endFreq: 760, duration: 0.16, type: 'sine', volume: 0.15 });
  }

  playReturnBase() {
    this.playTone({ freq: 300, endFreq: 600, duration: 0.2, type: 'sine', volume: 0.12 });
  }

  playEmptyFuel() {
    this.playTone({ freq: 240, endFreq: 110, duration: 0.28, type: 'sawtooth', volume: 0.14 });
  }

  playLightToggle(turningOn) {
    if (this.muted || !this.ctx) return;
    if (turningOn) {
      // Щелчок реле + короткий мягкий импульс розжига 3D-прожектора
      this.playTone({ freq: 920, endFreq: 340, duration: 0.035, type: 'square', volume: 0.045 });
      setTimeout(() => {
        this.playTone({ freq: 185, endFreq: 265, duration: 0.11, type: 'sine', volume: 0.05 });
      }, 36);
    } else {
      this.playTone({ freq: 480, endFreq: 210, duration: 0.032, type: 'triangle', volume: 0.04 });
    }
  }
}

export const audio = new SoundEngine();
