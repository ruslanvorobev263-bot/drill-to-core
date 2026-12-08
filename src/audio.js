class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterNode = null;
    this.noiseBuffer = null;
    this.muted = false;
    this.suspended = false;
    this.lastDrillTime = 0;
    this.lastOreTickTime = 0;
  }

  init() {
    if (this.suspended) return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        // Мастер-компрессор + лимитер защищают от клиппинга при наложении взрывов и бурения
        const compressor = this.ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-14, this.ctx.currentTime);
        compressor.knee.setValueAtTime(12, this.ctx.currentTime);
        compressor.ratio.setValueAtTime(6, this.ctx.currentTime);
        compressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
        compressor.release.setValueAtTime(0.15, this.ctx.currentTime);

        const masterGain = this.ctx.createGain();
        masterGain.gain.setValueAtTime(0.92, this.ctx.currentTime);
        compressor.connect(masterGain);
        masterGain.connect(this.ctx.destination);
        this.masterNode = compressor;

        // Общий буфер белого шума (0.5 сек) для хруста породы и взрывов
        const len = Math.floor(this.ctx.sampleRate * 0.5);
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) {
          data[i] = Math.random() * 2 - 1;
        }
        this.noiseBuffer = buf;
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
  }

  // Системная пауза звука при рекламе, сворачивании вкладки или game_api_pause (не сбивает настройку игрока!)
  setSuspended(suspended) {
    this.suspended = Boolean(suspended);
    if (!this.ctx) return;
    if (this.suspended) {
      if (this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    } else if (!this.muted && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  playTone({ freq = 440, endFreq = null, duration = 0.1, type = 'sine', volume = 0.12, delay = 0 }) {
    if (this.muted || this.suspended) return;
    this.init();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const start = now + Math.max(0, delay);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), start + duration);
    }

    if (delay > 0) {
      gain.gain.setValueAtTime(0.0001, now);
    }
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

    osc.connect(gain);
    gain.connect(this.masterNode || this.ctx.destination);

    // Освобождаем узлы графа Web Audio сразу после проигрывания (защита от утечек в мобильных WebView)
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };

    osc.start(start);
    osc.stop(start + duration);
  }

  playNoise({ duration = 0.08, filterFreq = 800, endFilterFreq = 200, filterType = 'lowpass', volume = 0.08, delay = 0 } = {}) {
    if (this.muted || this.suspended) return;
    this.init();
    if (!this.ctx || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    const start = now + Math.max(0, delay);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(filterFreq, start);
    if (endFilterFreq !== null) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFilterFreq), start + duration);
    }

    const gain = this.ctx.createGain();
    if (delay > 0) {
      gain.gain.setValueAtTime(0.0001, now);
    }
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterNode || this.ctx.destination);

    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };

    src.start(start);
    src.stop(start + duration);
  }

  playDrillTick(hardness = 1) {
    if (this.muted || this.suspended) return;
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
    this.playNoise({
      duration: 0.055,
      filterFreq: 950,
      endFilterFreq: 320,
      filterType: 'bandpass',
      volume: 0.055,
    });
  }

  playOreDrillTick(value = 14) {
    if (this.muted || this.suspended) return;
    const nowMs = performance.now();
    if (nowMs - this.lastOreTickTime < 90) return;
    this.lastOreTickTime = nowMs;

    const baseFreq = Math.min(820, 320 + value * 0.9) + Math.random() * 55;
    this.playTone({
      freq: baseFreq,
      endFreq: baseFreq * 1.18,
      duration: 0.055,
      type: 'triangle',
      volume: 0.085,
    });
  }

  playTeleport() {
    if (this.muted || this.suspended) return;
    this.playTone({ freq: 260, endFreq: 780, duration: 0.16, type: 'sine', volume: 0.13 });
    this.playTone({ freq: 520, endFreq: 1120, duration: 0.2, type: 'triangle', volume: 0.11, delay: 0.09 });
  }

  playDynamiteBeep(urgent = false) {
    if (this.muted || this.suspended) return;
    this.playTone({
      freq: urgent ? 1120 : 840,
      endFreq: urgent ? 960 : 780,
      duration: 0.05,
      type: 'square',
      volume: 0.06,
    });
  }

  playExplosion() {
    if (this.muted || this.suspended) return;
    this.playTone({ freq: 135, endFreq: 28, duration: 0.36, type: 'sawtooth', volume: 0.2 });
    this.playTone({ freq: 90, endFreq: 24, duration: 0.42, type: 'triangle', volume: 0.22 });
    this.playTone({ freq: 72, endFreq: 22, duration: 0.25, type: 'sawtooth', volume: 0.13, delay: 0.08 });
    this.playNoise({ duration: 0.36, filterFreq: 850, endFilterFreq: 95, filterType: 'lowpass', volume: 0.18 });
  }

  playDroneLaunch() {
    if (this.muted || this.suspended) return;
    this.playTone({ freq: 340, endFreq: 680, duration: 0.16, type: 'triangle', volume: 0.11 });
    this.playTone({ freq: 620, endFreq: 980, duration: 0.18, type: 'sine', volume: 0.1, delay: 0.1 });
  }

  playBoulderClang() {
    if (this.muted || this.suspended) return;
    const nowMs = performance.now();
    if (nowMs - this.lastDrillTime < 150) return;
    this.lastDrillTime = nowMs;
    this.playTone({ freq: 420, endFreq: 180, duration: 0.08, type: 'square', volume: 0.09 });
  }

  playTurboActivate() {
    if (this.muted || this.suspended) return;
    this.playTone({ freq: 240, endFreq: 520, duration: 0.14, type: 'sawtooth', volume: 0.11 });
    this.playTone({ freq: 520, endFreq: 1040, duration: 0.22, type: 'triangle', volume: 0.13, delay: 0.1 });
  }

  playVictoryFanfare() {
    if (this.muted || this.suspended) return;
    // Праздничная фанфара достижения Ядра планеты (C5 -> E5 -> G5 -> C6 аккорд)
    const notes = [
      { delay: 0, freq: 523.25, dur: 0.15, vol: 0.15 },
      { delay: 0.12, freq: 659.25, dur: 0.15, vol: 0.15 },
      { delay: 0.24, freq: 783.99, dur: 0.17, vol: 0.16 },
      { delay: 0.38, freq: 1046.5, dur: 0.48, vol: 0.18 },
      { delay: 0.38, freq: 783.99, dur: 0.45, vol: 0.1 },
      { delay: 0.38, freq: 523.25, dur: 0.45, vol: 0.09 },
    ];
    for (const n of notes) {
      this.playTone({
        freq: n.freq,
        endFreq: n.freq * 1.01,
        duration: n.dur,
        type: 'triangle',
        volume: n.vol,
        delay: n.delay,
      });
    }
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
    this.playTone({ freq: 659, endFreq: 784, duration: 0.14, type: 'triangle', volume: 0.14, delay: 0.08 });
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
    if (this.muted || this.suspended || !this.ctx) return;
    if (turningOn) {
      // Щелчок реле + короткий мягкий импульс розжига 3D-прожектора
      this.playTone({ freq: 920, endFreq: 340, duration: 0.035, type: 'square', volume: 0.045 });
      this.playTone({ freq: 185, endFreq: 265, duration: 0.11, type: 'sine', volume: 0.05, delay: 0.036 });
    } else {
      this.playTone({ freq: 480, endFreq: 210, duration: 0.032, type: 'triangle', volume: 0.04 });
    }
  }

  playElevatorStart(direction = 'down') {
    if (this.muted || this.suspended) return;
    const isUp = direction === 'up';
    // Щелчок тормозного реле + запуск электродвигателя лебёдки
    this.playTone({ freq: 420, endFreq: 190, duration: 0.045, type: 'square', volume: 0.045 });
    this.playTone({
      freq: isUp ? 115 : 145,
      endFreq: isUp ? 175 : 108,
      duration: 0.16,
      type: 'sawtooth',
      volume: 0.045,
      delay: 0.035,
    });
  }

  playElevatorTick(direction = 'down', speedNorm = 1) {
    if (this.muted || this.suspended) return;
    const base = (direction === 'up' ? 128 : 106) + speedNorm * 24;
    this.playTone({
      freq: base,
      endFreq: base * 0.94,
      duration: 0.095,
      type: 'triangle',
      volume: 0.032 * Math.max(0.35, speedNorm),
    });
  }

  playElevatorDock() {
    if (this.muted || this.suspended) return;
    // Тяжёлая металлическая фиксация на остановке + мягкий сброс гидравлики
    this.playTone({ freq: 135, endFreq: 48, duration: 0.13, type: 'triangle', volume: 0.11 });
    this.playTone({ freq: 520, endFreq: 280, duration: 0.055, type: 'sine', volume: 0.04, delay: 0.055 });
  }
}

export const audio = new SoundEngine();
