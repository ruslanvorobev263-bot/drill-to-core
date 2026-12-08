// Система пиксель-арт частиц:
// - Объёмный многослойный выхлопной дым (с клубами, тенью, бликом, распадом на хлопья и угольками)
// - Пылевые облака при бурении породы и пыль из-под гусениц
// - Раскалённые искры, осколки породы, тряска камеры и всплывающий текст

const PX = 2;

function snap(v) {
  return Math.round(v / PX) * PX;
}

// Рисует скруглённый пиксель-арт клуб (крест/восьмиугольник без острых углов квадрата)
function fillPixelBlob(ctx, cx, cy, r) {
  const rad = Math.max(PX, Math.round(r / PX) * PX);
  const d = rad * 2;
  if (rad <= PX) {
    ctx.fillRect(cx - PX, cy - PX, PX * 2, PX * 2);
    return;
  }
  const cut = rad >= 6 ? PX * 2 : PX;
  ctx.fillRect(cx - rad + cut, cy - rad, d - cut * 2, d);
  ctx.fillRect(cx - rad, cy - rad + cut, d, d - cut * 2);
}

// Линейная интерполяция RGB-цвета (для плавного осветления/остывания дыма по возрасту)
function lerpColor(c0, c1, t) {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * k);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * k);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * k);
  return `rgb(${r},${g},${b})`;
}

// Палитры дыма для разных режимов двигателя (предвычисленные RGB-строки без аллокаций в кадре)
const SMOKE_COLOR_STEPS = 16;
const SMOKE_THEMES = {
  idle: {
    shadow0: [38, 46, 58],
    shadow1: [76, 88, 106],
    mid0: [92, 104, 122],
    mid1: [148, 160, 178],
    hi0: [142, 156, 176],
    hi1: [198, 208, 224],
  },
  move: {
    shadow0: [24, 29, 38],
    shadow1: [62, 72, 88],
    mid0: [64, 73, 88],
    mid1: [128, 139, 156],
    hi0: [110, 122, 140],
    hi1: [176, 186, 202],
  },
  drill: {
    shadow0: [14, 16, 22],
    shadow1: [48, 55, 68],
    mid0: [38, 43, 54],
    mid1: [104, 114, 130],
    hi0: [78, 86, 102],
    hi1: [152, 162, 178],
  },
};

for (const theme of Object.values(SMOKE_THEMES)) {
  theme.shadowLut = [];
  theme.midLut = [];
  theme.hiLut = [];
  for (let s = 0; s <= SMOKE_COLOR_STEPS; s++) {
    const t = s / SMOKE_COLOR_STEPS;
    theme.shadowLut.push(lerpColor(theme.shadow0, theme.shadow1, t));
    theme.midLut.push(lerpColor(theme.mid0, theme.mid1, t));
    theme.hiLut.push(lerpColor(theme.hi0, theme.hi1, t));
  }
}

const MAX_PARTICLES = 260;

export class Effects {
  constructor() {
    this.particles = [];
    this.texts = [];
    this.trauma = 0;
    this.shakeDecay = 2.6;
    this.shakeTime = 0;
    this.shakeScale = 1;
  }

  addShake(intensity = 4, duration = 0.12) {
    const added = Math.min(1, Math.max(0.08, intensity / 10));
    this.trauma = Math.min(1, Math.max(this.trauma, added) + added * 0.18);
    const desiredDecay = 1 / Math.max(0.1, duration * 1.4);
    this.shakeDecay = this.trauma > 0.65 ? Math.min(this.shakeDecay, desiredDecay) : desiredDecay;
  }

  _pushParticle(p) {
    if (this.particles.length >= MAX_PARTICLES) {
      // При пиковой нагрузке (взрыв C4 + турбо-бурение) удаляем самую старую частицу
      this.particles.shift();
    }
    this.particles.push(p);
  }

  // Крупные угловатые осколки породы с тёмной пиксельной обводкой и многоцветным рельефом
  spawnChips(x, y, color, count = 6, options = {}) {
    const accent = options.accent || color;
    const highlight = options.highlight || options.speckle || color;
    const speedMult = options.speedMult || 1;
    const sizeBonus = options.sizeBonus || 0;

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = (55 + Math.random() * 175) * speedMult;
      const size = 4 + sizeBonus + Math.floor(Math.random() * 6);
      const maxLife = 0.38 + Math.random() * 0.34;
      const useAccent = Math.random() < 0.38;
      this._pushParticle({
        type: 'chip',
        shape: i % 3, // 0: скол, 1: плоский сланец, 2: глыба
        x: x + (Math.random() - 0.5) * 10,
        y: y + (Math.random() - 0.5) * 10,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 60,
        size,
        color: useAccent ? accent : color,
        highlight,
        life: maxLife,
        maxLife,
        gravity: 430,
      });
    }
  }

  // Комплексный выброс частиц разрушения слоя (осколки + многослойная пыль + угольки для магмы)
  spawnLayerCrumble(x, y, layer, intensity = 1) {
    const chipCount = Math.max(2, Math.round(3 * intensity));
    this.spawnChips(x, y, layer.color || layer.speckle, chipCount, {
      accent: layer.accent,
      highlight: layer.fleck || layer.speckle,
      speedMult: 0.78 + intensity * 0.25,
      sizeBonus: intensity > 1 ? 2 : 0,
    });

    const dustCount = Math.max(1, Math.round(2 * intensity));
    for (let i = 0; i < dustCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 18 + Math.random() * 44;
      const maxLife = 0.44 + Math.random() * 0.34;
      this._pushParticle({
        type: 'dust',
        x: x + (Math.random() - 0.5) * 12,
        y: y + (Math.random() - 0.5) * 12,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 14,
        size: 3.5 + Math.random() * 3.5,
        growRate: 10.5,
        color: layer.speckle || layer.color,
        shadowColor: layer.accent || '#181c26',
        life: maxLife,
        maxLife,
      });
    }

    if (layer.id === 'magma' || layer.id === 'core') {
      const emberCol = layer.fleck || '#fb923c';
      for (let i = 0; i < 2; i++) {
        this._pushParticle({
          type: 'ember',
          x: x + (Math.random() - 0.5) * 10,
          y: y + (Math.random() - 0.5) * 10,
          vx: (Math.random() - 0.5) * 70,
          vy: -30 - Math.random() * 55,
          swirlPhase: Math.random() * Math.PI * 2,
          color: emberCol,
          life: 0.35 + Math.random() * 0.35,
          maxLife: 0.7,
        });
      }
    }
  }

  // Раскалённые оранжево-жёлтые искры от титанового бура
  spawnSparks(x, y, backAngle, count = 5) {
    const sparkPalette = ['#ffffff', '#fef08a', '#fbbf24', '#f97316', '#ea580c'];
    for (let i = 0; i < count; i++) {
      const spread = (Math.random() - 0.5) * 1.9;
      const angle = backAngle + spread;
      const speed = 130 + Math.random() * 260;
      const maxLife = 0.16 + Math.random() * 0.22;
      this._pushParticle({
        type: 'spark',
        x: x + (Math.random() - 0.5) * 8,
        y: y + (Math.random() - 0.5) * 8,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 25,
        size: 3 + Math.floor(Math.random() * 3),
        color: sparkPalette[Math.floor(Math.random() * sparkPalette.length)],
        life: maxLife,
        maxLife,
        gravity: 260,
      });
    }
  }

  // Детализированный объёмный выхлопной дым из двойных труб бура
  spawnExhaustSmoke(x, y, options = {}) {
    const mode = options.mode || 'move';
    const count = options.count || 1;
    const dirX = options.dirX ?? -0.45;
    const dirY = options.dirY ?? -0.89;

    const isDrill = mode === 'drill';
    const isIdle = mode === 'idle';

    for (let i = 0; i < count; i++) {
      const jetSpeed = isDrill
        ? 58 + Math.random() * 44
        : isIdle
        ? 22 + Math.random() * 16
        : 40 + Math.random() * 28;
      const spreadAngle = (Math.random() - 0.5) * (isDrill ? 0.55 : 0.42);
      const ca = Math.cos(spreadAngle);
      const sa = Math.sin(spreadAngle);
      const vx = (dirX * ca - dirY * sa) * jetSpeed;
      const vy = (dirX * sa + dirY * ca) * jetSpeed;

      const maxLife = isDrill
        ? 0.95 + Math.random() * 0.52
        : isIdle
        ? 0.72 + Math.random() * 0.38
        : 0.82 + Math.random() * 0.45;

      const baseRadius = isDrill
        ? 4.6 + Math.random() * 2.4
        : isIdle
        ? 2.8 + Math.random() * 1.4
        : 3.6 + Math.random() * 1.8;

      // 3-4 асимметричных суб-клуба для живого многослойного силуэта дыма
      const lobeCount = isIdle ? 3 : 4;
      const lobes = [];
      for (let l = 0; l < lobeCount; l++) {
        const a = (l / lobeCount) * Math.PI * 2 + Math.random() * 0.9;
        const dist = l === 0 ? 0.15 : 0.45 + Math.random() * 0.35;
        lobes.push({
          ox: Math.cos(a) * dist,
          oy: Math.sin(a) * dist,
          rScale: l === 0 ? 1.0 : 0.62 + Math.random() * 0.28,
        });
      }

      // Микро-хлопья, отрывающиеся от клуба при рассеивании
      const wisps = [
        { a: Math.random() * Math.PI * 2, d: 1.15 + Math.random() * 0.45 },
        { a: Math.random() * Math.PI * 2, d: 1.25 + Math.random() * 0.55 },
      ];

      this._pushParticle({
        type: 'smoke',
        mode,
        x: x + (Math.random() - 0.5) * 4,
        y: y + (Math.random() - 0.5) * 3,
        vx,
        vy,
        size: baseRadius,
        growRate: isDrill ? 10.5 : isIdle ? 5.6 : 8.0,
        riseSpeed: isDrill ? -42 - Math.random() * 22 : isIdle ? -26 - Math.random() * 14 : -34 - Math.random() * 18,
        maxAlpha: isDrill ? 0.84 : isIdle ? 0.48 : 0.68,
        hotGlow: isDrill ? 0.85 + Math.random() * 0.3 : 0,
        swirlPhase: Math.random() * Math.PI * 2,
        swirlFreq: 3.2 + Math.random() * 3.0,
        curlAmp: 10 + Math.random() * 14,
        rot: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 1.4,
        lobes,
        wisps,
        life: maxLife,
        maxLife,
      });

      // Под высокой нагрузкой бурения из труб иногда вылетают раскалённые сажные угольки!
      if (isDrill && Math.random() < 0.38) {
        const eLife = 0.38 + Math.random() * 0.32;
        this._pushParticle({
          type: 'ember',
          x: x + (Math.random() - 0.5) * 4,
          y: y + (Math.random() - 0.5) * 3,
          vx: vx * (1.2 + Math.random() * 0.5) + (Math.random() - 0.5) * 26,
          vy: vy * (1.15 + Math.random() * 0.4) - 18,
          swirlPhase: Math.random() * Math.PI * 2,
          color: Math.random() < 0.45 ? '#fde047' : '#fb923c',
          life: eLife,
          maxLife: eLife,
        });
      }
    }
  }

  // Обратная совместимость
  spawnSmoke(x, y, count = 1) {
    this.spawnExhaustSmoke(x, y, { mode: 'move', count });
  }

  // Пылевые клубы от дробления породы вокруг вращающегося шнека
  spawnRockDust(x, y, color, backAngle, count = 2, shadowColor = '#181c26') {
    for (let i = 0; i < count; i++) {
      const spread = (Math.random() - 0.5) * 1.65;
      const a = backAngle + spread;
      const spd = 28 + Math.random() * 58;
      const maxLife = 0.42 + Math.random() * 0.34;
      this._pushParticle({
        type: 'dust',
        x: x + (Math.random() - 0.5) * 14,
        y: y + (Math.random() - 0.5) * 14,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 10,
        size: 3.5 + Math.random() * 3.0,
        growRate: 9.5,
        color,
        shadowColor,
        life: maxLife,
        maxLife,
      });
    }
  }

  // Мелкая пыль и крошка, летящая из-под движущихся гусениц
  spawnTrackDust(x, y, backX, backY, color = '#788496') {
    const maxLife = 0.34 + Math.random() * 0.24;
    this._pushParticle({
      type: 'dust',
      x: x + (Math.random() - 0.5) * 6,
      y: y + (Math.random() - 0.5) * 4,
      vx: backX * (28 + Math.random() * 36) + (Math.random() - 0.5) * 18,
      vy: backY * (18 + Math.random() * 24) - 14 - Math.random() * 14,
      size: 2.4 + Math.random() * 1.8,
      growRate: 6.2,
      color,
      life: maxLife,
      maxLife,
    });
  }

  spawnFloatingText(x, y, text, color = '#ffd166') {
    this.texts.push({
      x,
      y,
      vy: -48,
      text,
      color,
      life: 1.05,
      maxLife: 1.05,
    });
  }

  update(dt) {
    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - this.shakeDecay * dt);
      this.shakeTime += dt * 32;
      if (this.trauma === 0) {
        this.shakeDecay = 2.6;
      }
    }

    const dragSmoke = Math.pow(0.16, dt);
    const dragEmber = Math.pow(0.28, dt);
    const dragDust = Math.pow(0.18, dt);
    const dragSpark = Math.pow(0.024, dt);

    // Компактификация массива частиц за один проход O(N) без splice-сдвигов памяти (с сохранением порядка слоёв!)
    let writeIdx = 0;
    const list = this.particles;
    for (let i = 0, len = list.length; i < len; i++) {
      const p = list[i];
      p.life -= dt;
      if (p.life <= 0) continue;

      if (p.type === 'smoke') {
        const age = 1 - p.life / p.maxLife;
        p.vx *= dragSmoke;
        p.vy += (p.riseSpeed - p.vy) * Math.min(1, dt * 3.4);

        const swirl = Math.sin(age * p.swirlFreq * 2.5 + p.swirlPhase) * p.curlAmp;
        p.x += (p.vx + swirl) * dt;
        p.y += p.vy * dt;
        p.size += p.growRate * (1 - age * 0.58) * dt;
        p.rot += p.rotSpeed * dt;
      } else if (p.type === 'ember') {
        const age = 1 - p.life / p.maxLife;
        p.vx *= dragEmber;
        p.vy += (-36 - p.vy) * Math.min(1, dt * 2.8);
        p.x += (p.vx + Math.sin(age * 14 + p.swirlPhase) * 20) * dt;
        p.y += p.vy * dt;
      } else if (p.type === 'dust') {
        p.vx *= dragDust;
        p.vy *= dragDust;
        p.vy -= 12 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.size += p.growRate * dt;
      } else {
        p.vy += p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.type === 'spark') {
          p.vx *= dragSpark;
        }
      }

      list[writeIdx++] = p;
    }
    list.length = writeIdx;

    let tWrite = 0;
    for (let i = 0, len = this.texts.length; i < len; i++) {
      const t = this.texts[i];
      t.life -= dt;
      if (t.life <= 0) continue;
      t.y += t.vy * dt;
      this.texts[tWrite++] = t;
    }
    this.texts.length = tWrite;
  }

  getShakeOffset() {
    if (this.trauma <= 0.001 || this.shakeScale <= 0) return { x: 0, y: 0 };
    const shake = this.trauma * this.trauma * 11 * this.shakeScale;
    const t = this.shakeTime;
    return {
      x: (Math.sin(t * 1.7) * 0.65 + Math.sin(t * 2.9) * 0.35) * shake,
      y: (Math.sin(t * 2.3) * 0.65 + Math.cos(t * 3.1) * 0.35) * shake,
    };
  }

  render(ctx, camLeft = -Infinity, camTop = -Infinity, camRight = Infinity, camBottom = Infinity) {
    const cullMinX = camLeft - 64;
    const cullMaxX = camRight + 64;
    const cullMinY = camTop - 64;
    const cullMaxY = camBottom + 64;

    for (let i = 0, len = this.particles.length; i < len; i++) {
      const p = this.particles[i];
      if (p.x < cullMinX || p.x > cullMaxX || p.y < cullMinY || p.y > cullMaxY) continue;
      const ratio = Math.max(0, p.life / p.maxLife);
      const age = 1 - ratio;
      const px = snap(p.x);
      const py = snap(p.y);

      if (p.type === 'smoke') {
        const theme = SMOKE_THEMES[p.mode] || SMOKE_THEMES.move;
        // Плавное появление в первые 8% жизни (у среза трубы) и мягкое растворение
        const fadeIn = Math.min(1, age / 0.08);
        const fadeOut = Math.pow(ratio, 1.15);
        const alpha = p.maxAlpha * fadeIn * fadeOut;
        if (alpha <= 0.02) continue;

        const r = p.size;
        const spread = r * (0.55 + age * 0.72);
        const cosR = Math.cos(p.rot);
        const sinR = Math.sin(p.rot);

        const cStep = Math.min(SMOKE_COLOR_STEPS, Math.max(0, (age * SMOKE_COLOR_STEPS + 0.5) | 0));
        const shadowCol = theme.shadowLut[cStep];
        const midCol = theme.midLut[cStep];
        const hiCol = theme.hiLut[cStep];

        // 1. Внешняя теневая подложка всех клубов (снизу-слева)
        ctx.globalAlpha = alpha * 0.85;
        ctx.fillStyle = shadowCol;
        for (let l = 0; l < p.lobes.length; l++) {
          const lb = p.lobes[l];
          const lx = snap(px + (lb.ox * cosR - lb.oy * sinR) * spread);
          const ly = snap(py + (lb.ox * sinR + lb.oy * cosR) * spread);
          fillPixelBlob(ctx, lx - PX, ly + PX, r * lb.rScale + PX);
        }

        // 2. Основной плотный объём дыма
        ctx.globalAlpha = alpha;
        ctx.fillStyle = midCol;
        for (let l = 0; l < p.lobes.length; l++) {
          const lb = p.lobes[l];
          const lx = snap(px + (lb.ox * cosR - lb.oy * sinR) * spread);
          const ly = snap(py + (lb.ox * sinR + lb.oy * cosR) * spread);
          fillPixelBlob(ctx, lx, ly, r * lb.rScale);
        }

        // 3. Освещённые верхне-правые гребни клубов (3D-объём пиксель-арт облачка!)
        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = hiCol;
        for (let l = 0; l < p.lobes.length; l++) {
          const lb = p.lobes[l];
          const subR = r * lb.rScale * 0.62;
          if (subR < PX) continue;
          const lx = snap(px + (lb.ox * cosR - lb.oy * sinR) * spread + r * 0.18);
          const ly = snap(py + (lb.ox * sinR + lb.oy * cosR) * spread - r * 0.22);
          fillPixelBlob(ctx, lx, ly, subR);
        }

        // 4. Жаркий отблеск выхлопа в ядре свежего клуба при бурении
        if (p.hotGlow > 0 && age < 0.28) {
          const hA = (1 - age / 0.28) * p.hotGlow * 0.62;
          ctx.globalAlpha = hA;
          ctx.fillStyle = age < 0.1 ? '#fb923c' : '#c2410c';
          fillPixelBlob(ctx, px, py + PX, Math.max(PX, r * 0.55));
        }

        // 5. Отрывающиеся микро-хлопья дыма во второй половине жизни
        if (age > 0.35 && p.wisps) {
          const wispAlpha = alpha * Math.min(1, (age - 0.35) * 2.2) * 0.72;
          ctx.globalAlpha = wispAlpha;
          ctx.fillStyle = hiCol;
          for (let w = 0; w < p.wisps.length; w++) {
            const wp = p.wisps[w];
            const wd = r * wp.d * (0.9 + age * 0.55);
            const wx = snap(px + Math.cos(wp.a + p.rot) * wd);
            const wy = snap(py + Math.sin(wp.a + p.rot) * wd);
            ctx.fillRect(wx, wy, PX, PX);
          }
        }
      } else if (p.type === 'ember') {
        const flicker = 0.65 + 0.35 * Math.sin(age * 42 + p.swirlPhase);
        ctx.globalAlpha = Math.min(1, ratio * 1.4) * flicker;
        ctx.fillStyle = '#ea580c';
        ctx.fillRect(px - PX, py - PX, PX * 2, PX * 2);
        ctx.fillStyle = p.color;
        ctx.fillRect(px, py, PX, PX);
      } else if (p.type === 'dust') {
        ctx.globalAlpha = ratio * 0.52;
        ctx.fillStyle = p.shadowColor || '#181c26';
        fillPixelBlob(ctx, px - PX * 0.5, py + PX, p.size + PX * 0.5);
        ctx.globalAlpha = ratio * 0.48;
        ctx.fillStyle = p.color;
        fillPixelBlob(ctx, px + PX * 0.5, py - PX * 0.5, p.size * 0.85);
      } else if (p.type === 'spark') {
        const sz = Math.max(2, snap(p.size));
        ctx.globalAlpha = Math.min(1, ratio * 1.4);
        ctx.fillStyle = p.color;
        ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
        // Хвост искры
        ctx.globalAlpha = ratio * 0.65;
        ctx.fillStyle = '#f97316';
        ctx.fillRect(px - p.vx * 0.018 - 1, py - p.vy * 0.018 - 1, 2, 2);
      } else {
        const sz = Math.max(4, snap(p.size));
        const w = p.shape === 1 ? sz + PX : sz;
        const h = p.shape === 1 ? Math.max(PX * 2, sz - PX) : sz;
        ctx.globalAlpha = Math.min(1, ratio * 1.25);
        ctx.fillStyle = '#090b10';
        ctx.fillRect(px - w / 2 - PX, py - h / 2 - PX, w + PX * 2, h + PX * 2);
        ctx.fillStyle = p.color;
        ctx.fillRect(px - w / 2, py - h / 2, w, h);
        // Верхний блик грани осколка
        if (p.highlight) {
          ctx.fillStyle = p.highlight;
          ctx.fillRect(px - w / 2, py - h / 2, Math.max(PX, w - PX), PX);
        }
      }
    }

    ctx.font = 'bold 17px monospace';
    ctx.textAlign = 'center';
    for (const t of this.texts) {
      ctx.globalAlpha = Math.max(0, t.life / t.maxLife);
      ctx.fillStyle = '#05070c';
      ctx.fillText(t.text, t.x + 2, t.y + 2);
      ctx.fillText(t.text, t.x - 1, t.y - 1);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;
  }
}
