// Пиксель-арт аниматор тяжёлого бура в нативном разрешении спрайта drill.png (320x149):
// - Гусеничная лента с 36 траками-грунтозацепами, бегущими по овалу за крыльями
// - Синхронное вращение 2 больших колёс, 4 опорных катков и верхнего ролика
// - 3D-реймарчинг вращающегося конического шнека и перфорированной муфты в палитре drill.png

const SRC_W = 320;
const SRC_H = 149;

// Геометрия гусеничного шасси в координатах исходного спрайта (320x149)
const TRACK_X_L = 56;
const TRACK_X_R = 174;
const TRACK_Y_C = 125;
const TRACK_R = 20.5;
const TRACK_STRAIGHT = TRACK_X_R - TRACK_X_L; // 118
const TRACK_ARC = Math.PI * TRACK_R;          // ~64.40
const TRACK_PERIM = 2 * TRACK_STRAIGHT + 2 * TRACK_ARC; // ~364.80
const TRACK_PADS = 36;
const PAD_PITCH = TRACK_PERIM / TRACK_PADS;   // ~10.133 px на один трак

const TRACK_BOX_X = 32;
const TRACK_BOX_Y = 99;
const TRACK_BOX_W = 166;
const TRACK_BOX_H = 50;

const BIG_WHEEL_R = 16;
const BIG_WHEEL_CIRC_STEP = (2 * Math.PI * BIG_WHEEL_R) / 8; // 1/8 оборота (~12.57 px)
const SMALL_ROLLER_R = 6;
const SMALL_ROLLER_CIRC_STEP = (2 * Math.PI * SMALL_ROLLER_R) / 4; // 1/4 оборота (~9.42 px)
const TOP_ROLLER_R = 5;

const SMALL_ROLLERS = [
  { x: 83, y: 136 },
  { x: 104, y: 136 },
  { x: 125, y: 136 },
  { x: 146, y: 136 },
];
const TOP_ROLLER = { x: 114, y: 112 };

// Геометрия муфты и конического шнека в координатах drill.png
const AUGER_BOX_X = 206;
const AUGER_BOX_Y = 51;
const AUGER_BOX_W = 114;
const AUGER_BOX_H = 84;
const AUGER_CY = 93 - AUGER_BOX_Y; // 42 в локальных координатах бокса

const TRACK_FRAMES = 12;
const BIG_WHEEL_FRAMES = 12;
const SMALL_ROLLER_FRAMES = 8;
const AUGER_FRAMES = 16;

const BAYER2 = [
  [0, 2],
  [3, 1],
];

// Точная палитра титановой стали из drill.png (от глубокой тени до зеркального блика)
const STEEL_PALETTE = [
  [18, 18, 21],
  [34, 35, 37],
  [52, 53, 53],
  [76, 76, 74],
  [108, 107, 103],
  [145, 141, 136],
  [186, 182, 176],
  [222, 219, 214],
  [244, 242, 238],
];

// Точная палитра маслянистого железа и траков из drill.png
const TRACK_PALETTE = [
  [18, 15, 14],
  [33, 27, 23],
  [53, 44, 39],
  [77, 70, 63],
  [105, 98, 89],
  [136, 128, 117],
];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function pickPalette(palette, lum, px, py) {
  const dither = (BAYER2[py & 1][px & 1] - 1.5) * 0.055;
  const idx = clamp(Math.round((lum + dither) * (palette.length - 1)), 0, palette.length - 1);
  return palette[idx];
}

// ============================================================================
// 1. ПРЕДРЕНДЕР 12 КАДРОВ ГУСЕНИЧНОЙ ЛЕНТЫ (1:1 НАТИВНЫЕ ПИКСЕЛИ)
// ============================================================================
function buildTrackBeltFrames() {
  const frames = [];

  for (let f = 0; f < TRACK_FRAMES; f++) {
    const phase = f / TRACK_FRAMES;
    const off = document.createElement('canvas');
    off.width = TRACK_BOX_W;
    off.height = TRACK_BOX_H;
    const octx = off.getContext('2d');
    const img = octx.createImageData(TRACK_BOX_W, TRACK_BOX_H);
    const data = img.data;

    // Сначала рисуем форму ленты с выступающими траками-зубцами
    const mask = new Uint8Array(TRACK_BOX_W * TRACK_BOX_H);

    for (let ly = 0; ly < TRACK_BOX_H; ly++) {
      const sy = TRACK_BOX_Y + ly;
      const dy = sy - TRACK_Y_C;
      for (let lx = 0; lx < TRACK_BOX_W; lx++) {
        const sx = TRACK_BOX_X + lx;

        // Расстояние и дуговая координата s вдоль овальной оси гусеницы
        let dist, s, nx, ny;
        if (sx < TRACK_X_L) {
          const dx = sx - TRACK_X_L;
          dist = Math.hypot(dx, dy);
          if (dist < 15.8 || dist > 23.6) continue;
          // Левая полуокружность: от низа (pi/2) через левый край (pi) к верху (3pi/2)
          let ang = Math.atan2(dy, dx);
          if (ang < 0) ang += Math.PI * 2;
          s = 2 * TRACK_STRAIGHT + TRACK_ARC + (ang - Math.PI * 0.5) * TRACK_R;
          nx = dx / dist;
          ny = dy / dist;
        } else if (sx > TRACK_X_R) {
          const dx = sx - TRACK_X_R;
          dist = Math.hypot(dx, dy);
          if (dist < 15.8 || dist > 23.6) continue;
          // Правая полуокружность: от верха (-pi/2) через правый край (0) к низу (pi/2)
          const ang = Math.atan2(dy, dx);
          s = TRACK_STRAIGHT + (ang + Math.PI * 0.5) * TRACK_R;
          nx = dx / dist;
          ny = dy / dist;
        } else {
          dist = Math.abs(dy);
          if (dist < 15.8 || dist > 23.6) continue;
          if (dy < 0) {
            // Верхняя ветвь (движется вперёд -> вправо)
            s = sx - TRACK_X_L;
            nx = 0;
            ny = -1;
          } else {
            // Нижняя ветвь (движется назад -> влево)
            s = TRACK_STRAIGHT + TRACK_ARC + (TRACK_X_R - sx);
            nx = 0;
            ny = 1;
          }
        }

        // Фаза внутри одного трака (0..1)
        let u = ((s - phase * PAD_PITCH) / PAD_PITCH) % 1;
        if (u < 0) u += 1;

        // Рельефный грунтозацеп: трак выступает наружу на u in [0.16..0.82], между траками — выемка
        const isGap = u < 0.16 || u > 0.84;
        const outerR = isGap ? 20.8 : 22.8;
        const innerR = 16.6;
        if (dist < innerR || dist > outerR) continue;

        const idx = ly * TRACK_BOX_W + lx;
        mask[idx] = 1;

        // Освещение сверху + объём каждого отдельного трака
        const topLight = clamp(0.54 - ny * 0.34 - nx * 0.1, 0.12, 0.92);
        let lum;
        if (isGap) {
          // Тёмный шарнирный стык между звеньями
          lum = dist > 19.3 ? 0.08 : 0.18;
        } else if (dist > 20.0) {
          // Внешний массивный башмак трака с фаской спереди и тенью сзади
          const edgeBevel = u < 0.30 ? 0.24 : u > 0.72 ? -0.22 : 0.05;
          lum = clamp(topLight + edgeBevel, 0.12, 0.98);
        } else {
          // Внутренняя направляющая цепь
          const linkSeg = u > 0.38 && u < 0.62 ? 0.1 : -0.08;
          lum = clamp(topLight * 0.68 + linkSeg, 0.08, 0.65);
        }

        const rgb = pickPalette(TRACK_PALETTE, lum, sx, sy);
        const o = idx * 4;
        // Лёгкий тёплый налёт грунта на части звеньев
        const dirt = ((Math.floor((s - phase * PAD_PITCH) / PAD_PITCH + 100) * 17) & 7) === 0;
        data[o] = dirt ? Math.min(255, rgb[0] + 10) : rgb[0];
        data[o + 1] = rgb[1];
        data[o + 2] = dirt ? Math.max(0, rgb[2] - 6) : rgb[2];
        data[o + 3] = 255;
      }
    }

    // Чёткий 1px тёмный пиксель-арт контур вокруг ленты и зубцов
    for (let ly = 0; ly < TRACK_BOX_H; ly++) {
      for (let lx = 0; lx < TRACK_BOX_W; lx++) {
        const idx = ly * TRACK_BOX_W + lx;
        if (mask[idx]) continue;
        const n =
          (lx > 0 && mask[idx - 1]) ||
          (lx < TRACK_BOX_W - 1 && mask[idx + 1]) ||
          (ly > 0 && mask[idx - TRACK_BOX_W]) ||
          (ly < TRACK_BOX_H - 1 && mask[idx + TRACK_BOX_W]);
        if (n) {
          const o = idx * 4;
          data[o] = 10;
          data[o + 1] = 10;
          data[o + 2] = 12;
          data[o + 3] = 255;
        }
      }
    }

    octx.putImageData(img, 0, 0);
    frames.push(off);
  }

  return frames;
}

// ============================================================================
// 2. ПРЕДРЕНДЕР ВРАЩАЮЩИХСЯ БОЛЬШИХ КОЛЁС И МАЛЫХ КАТКОВ
// ============================================================================
function buildBigWheelFrames() {
  const size = BIG_WHEEL_R * 2 + 3; // 35x35
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const frames = [];

  for (let f = 0; f < BIG_WHEEL_FRAMES; f++) {
    const rot = (f / BIG_WHEEL_FRAMES) * (Math.PI * 2 / 8); // 1/8 оборота на цикл (8 спиц)
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    const img = octx.createImageData(size, size);
    const data = img.data;

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const dx = px - cx;
        const dy = py - cy;
        const r = Math.hypot(dx, dy);
        if (r > BIG_WHEEL_R + 0.4) continue;

        const o = (py * size + px) * 4;
        // Внешний тёмный контур обода
        if (r > BIG_WHEEL_R - 0.8) {
          data[o] = 11;
          data[o + 1] = 10;
          data[o + 2] = 12;
          data[o + 3] = 255;
          continue;
        }

        const ang = Math.atan2(dy, dx) - rot;
        const topLit = clamp(0.55 - (dy / BIG_WHEEL_R) * 0.34 - (dx / BIG_WHEEL_R) * 0.12, 0.15, 0.95);
        let lum;

        if (r > 12.6) {
          // Внешний стальной обод колеса с лёгкими рисками-болтами (видимо вращаются!)
          const boltWave = Math.cos(ang * 8);
          lum = topLit * 0.85 + (boltWave > 0.72 ? 0.2 : boltWave < -0.7 ? -0.14 : 0);
        } else if (r > 11.4) {
          // Тёмный паз между ободом и спицами
          lum = 0.1;
        } else if (r > 6.6) {
          // 8 рельефных спиц и тёмных отверстий-окон (отлично читается вращение!)
          const spokeVal = Math.cos(ang * 8);
          if (spokeVal > 0.18) {
            // Металлическая спица с гранью и заклёпкой на r ~ 9.2
            const rivet = Math.abs(r - 9.2) < 1.3 && spokeVal > 0.86;
            const bevel = Math.sin(ang * 8) * 0.18;
            lum = rivet ? clamp(topLit + 0.34, 0.4, 0.98) : clamp(topLit * 0.74 + bevel, 0.2, 0.85);
          } else {
            // Тёмное прорезное окно диска
            lum = 0.08 + (r < 7.5 ? 0.08 : 0);
          }
        } else if (r > 4.2) {
          // Внутреннее кольцо ступицы с 4 болтами
          const hubBolt = Math.cos(ang * 4) > 0.82 && r > 4.8 && r < 6.0;
          lum = hubBolt ? clamp(topLit + 0.28, 0.4, 0.96) : clamp(topLit * 0.82, 0.22, 0.86);
        } else if (r > 2.8) {
          lum = 0.16;
        } else {
          // Центральная крышка оси с гранью вращения
          const capFlat = Math.cos(ang * 2) * 0.12;
          lum = clamp(topLit * 0.76 + capFlat, 0.2, 0.88);
        }

        const rgb = pickPalette(TRACK_PALETTE, lum, px, py);
        // Лёгкий тёплый ржавый оттенок в глубине обода, как у drill.png
        const rusty = r > 7 && r < 12 && ((px * 13 + py * 7) & 7) === 0;
        data[o] = rusty ? Math.min(255, rgb[0] + 18) : rgb[0];
        data[o + 1] = rusty ? Math.min(255, rgb[1] + 5) : rgb[1];
        data[o + 2] = rusty ? Math.max(0, rgb[2] - 8) : rgb[2];
        data[o + 3] = 255;
      }
    }

    octx.putImageData(img, 0, 0);
    frames.push(off);
  }
  return frames;
}

function buildSmallRollerFrames(radius) {
  const size = radius * 2 + 3;
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const frames = [];

  for (let f = 0; f < SMALL_ROLLER_FRAMES; f++) {
    const rot = (f / SMALL_ROLLER_FRAMES) * (Math.PI * 0.5); // 4-секторный повтор (90°)
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    const img = octx.createImageData(size, size);
    const data = img.data;

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const dx = px - cx;
        const dy = py - cy;
        const r = Math.hypot(dx, dy);
        if (r > radius + 0.35) continue;

        const o = (py * size + px) * 4;
        if (r > radius - 0.85) {
          data[o] = 11;
          data[o + 1] = 10;
          data[o + 2] = 12;
          data[o + 3] = 255;
          continue;
        }

        const ang = Math.atan2(dy, dx) - rot;
        const topLit = clamp(0.56 - (dy / radius) * 0.34, 0.18, 0.92);
        let lum;
        if (r > radius - 2.1) {
          lum = topLit * 0.92;
        } else if (r > 1.8) {
          const lug = Math.cos(ang * 4);
          lum = lug > 0.25 ? topLit * 0.82 + 0.12 : 0.14;
        } else {
          lum = topLit * 0.9;
        }

        const rgb = pickPalette(TRACK_PALETTE, lum, px, py);
        data[o] = rgb[0];
        data[o + 1] = rgb[1];
        data[o + 2] = rgb[2];
        data[o + 3] = 255;
      }
    }

    octx.putImageData(img, 0, 0);
    frames.push(off);
  }
  return frames;
}

// ============================================================================
// 3. ПРЕДРЕНДЕР 16 КАДРОВ 3D-ШНЕКА И ПЕРФОРИРОВАННОЙ МУФТЫ (114x84 PX)
// ============================================================================
function evaluateHelixRadius(u, phi, phase) {
  // Профиль конуса, совпадающий с силуэтом drill.png
  const oneMinusU = Math.max(0, 1 - u);
  const rCore = 31.8 * Math.pow(oneMinusU, 0.88) + 1.2 * oneMinusU;

  // Высота выступающего винтового ребра (плавно сходит на нет к острому наконечнику)
  const tipFade = smoothstep(0.95, 0.78, u);
  const baseFade = smoothstep(0.0, 0.05, u);
  const finH = 8.4 * (1 - u * 0.52) * tipFade * baseFade;

  if (finH <= 0.05) {
    return { r: rCore, finFactor: 0, finFrac: 0.5 };
  }

  // 4.35 витка с лёгким сжатием шага к кончику (как в drill.png!)
  const turns = 4.35 * Math.pow(u, 0.94);
  let f = (turns + phi / (Math.PI * 2) - phase) % 1;
  if (f < 0) f += 1;

  // Асимметричный режущий профиль витка: резкая острая передняя кромка, крутой спад
  // Пик витка вокруг f = 0.50
  const d = Math.abs(f - 0.5);
  let profile = 0;
  if (d < 0.24) {
    const t = 1 - d / 0.24;
    profile = Math.pow(t, 1.35);
  }

  return {
    r: rCore + finH * profile,
    finFactor: profile,
    finFrac: f,
  };
}

function buildAugerFrames() {
  const frames = [];

  // Направление света: сверху-слева-спереди (как на корпусе drill.png)
  const lx = -0.26;
  const ly = -0.78;
  const lz = 0.57;
  const lLen = Math.hypot(lx, ly, lz);
  const Lx = lx / lLen;
  const Ly = ly / lLen;
  const Lz = lz / lLen;

  const collarX0 = 1;  // x = 207 в drill.png
  const collarX1 = 12; // x = 218 в drill.png
  const coneX0 = 13;   // x = 219 в drill.png
  const coneLen = 99;  // до x = 318

  for (let f = 0; f < AUGER_FRAMES; f++) {
    const phase = f / AUGER_FRAMES;
    const off = document.createElement('canvas');
    off.width = AUGER_BOX_W;
    off.height = AUGER_BOX_H;
    const octx = off.getContext('2d');
    const img = octx.createImageData(AUGER_BOX_W, AUGER_BOX_H);
    const data = img.data;
    const mask = new Uint8Array(AUGER_BOX_W * AUGER_BOX_H);

    // --- A. Вращающаяся цилиндрическая муфта с 10 овальными пазами ---
    const R_COLLAR = 37.2;
    const NUM_SLOTS = 10;
    // За 1 цикл phase (0->1) пазы плавно сдвигаются ровно на 2 слота (идеально бесшовно!)
    const slotShift = phase * 2;

    for (let py = 0; py < AUGER_BOX_H; py++) {
      const dy = py - AUGER_CY;
      if (Math.abs(dy) > R_COLLAR) continue;
      const sinPhi = dy / R_COLLAR;
      const cosPhi = Math.sqrt(Math.max(0, 1 - sinPhi * sinPhi));
      const phi = Math.asin(sinPhi);

      // Цилиндрическое металлическое освещение + выраженный верхний блик
      const ndotl = clamp(Ly * sinPhi + Lz * cosPhi, 0, 1);
      const spec = Math.pow(clamp(-0.62 * sinPhi + 0.78 * cosPhi, 0, 1), 10) * 0.45;
      const rimBounce = sinPhi > 0.75 ? (sinPhi - 0.75) * 0.65 : 0;
      const baseCollarLum = clamp(0.14 + ndotl * 0.66 + spec + rimBounce, 0.08, 0.96);

      // Положение ближайшего паза по окружности муфты
      const slotCoord = (phi / (Math.PI * 2)) * NUM_SLOTS - slotShift;
      const slotFrac = slotCoord - Math.round(slotCoord); // [-0.5..0.5]
      const slotDist = Math.abs(slotFrac);

      for (let px = collarX0; px <= collarX1; px++) {
        const idx = py * AUGER_BOX_W + px;
        mask[idx] = 1;

        let lum = baseCollarLum;
        // Левый и правый рельефные бортики муфты
        if (px === collarX0 || px === collarX1) {
          lum = clamp(baseCollarLum * 0.55, 0.08, 0.6);
        } else if (px === collarX0 + 1 || px === collarX1 - 1) {
          lum = clamp(baseCollarLum + 0.14, 0.16, 0.98);
        } else if (px >= collarX0 + 3 && px <= collarX1 - 3) {
          // Утопленный металлический паз на муфте
          if (slotDist < 0.17) {
            if (slotDist > 0.115) {
              // Тёмная верхняя / светлая нижняя фаска паза
              lum = slotFrac < 0 ? 0.06 : clamp(baseCollarLum + 0.16, 0.25, 0.9);
            } else {
              // Глубокая тень внутри паза
              lum = clamp(baseCollarLum * 0.34, 0.06, 0.42);
            }
          }
        }

        const rgb = pickPalette(STEEL_PALETTE, lum, px + AUGER_BOX_X, py + AUGER_BOX_Y);
        const o = idx * 4;
        data[o] = rgb[0];
        data[o + 1] = rgb[1];
        data[o + 2] = rgb[2];
        data[o + 3] = 255;
      }
    }

    // --- B. 3D-реймарчинг конического спирального шнека ---
    for (let px = coneX0; px < AUGER_BOX_W - 1; px++) {
      const u = (px - coneX0) / coneLen;
      if (u < 0 || u > 1.01) continue;

      const oneMinusU = Math.max(0, 1 - u);
      const rCore = 31.8 * Math.pow(oneMinusU, 0.88) + 1.2 * oneMinusU;
      const tipFade = smoothstep(0.95, 0.78, u);
      const baseFade = smoothstep(0.0, 0.05, u);
      const maxFinH = 8.4 * (1 - u * 0.52) * tipFade * baseFade;
      const rMax = rCore + maxFinH;

      const minY = Math.max(1, Math.floor(AUGER_CY - rMax - 1));
      const maxY = Math.min(AUGER_BOX_H - 2, Math.ceil(AUGER_CY + rMax + 1));

      for (let py = minY; py <= maxY; py++) {
        const dy = py - AUGER_CY;
        if (Math.abs(dy) > rMax) continue;

        const zMax = Math.sqrt(Math.max(0, rMax * rMax - dy * dy));
        // Пошаговый поиск первого пересечения луча z: zMax -> 0 с поверхностью шнека
        const steps = 16;
        let hitZ = -1;
        let prevZ = zMax;
        let hitInfo = null;

        for (let s = 0; s <= steps; s++) {
          const z = zMax * (1 - s / steps);
          const rad = Math.hypot(dy, z);
          const phi = Math.atan2(dy, z);
          const info = evaluateHelixRadius(u, phi, phase);
          if (rad <= info.r) {
            // 4 шага бинарного уточнения поверхности для чистейших граней
            let lo = z;
            let hi = prevZ;
            for (let b = 0; b < 4; b++) {
              const mid = 0.5 * (lo + hi);
              const mRad = Math.hypot(dy, mid);
              const mPhi = Math.atan2(dy, mid);
              const mInfo = evaluateHelixRadius(u, mPhi, phase);
              if (mRad <= mInfo.r) {
                lo = mid;
                hitInfo = mInfo;
              } else {
                hi = mid;
              }
            }
            hitZ = lo;
            if (!hitInfo) hitInfo = info;
            break;
          }
          prevZ = z;
        }

        if (hitZ < 0) continue;

        const idx = py * AUGER_BOX_W + px;
        mask[idx] = 1;

        // 3D-нормаль через конечные разности функции поверхности F(u, phi) = rSurface(u, phi)
        const phi = Math.atan2(dy, hitZ);
        const du = 0.008;
        const dphi = 0.05;
        const r0 = hitInfo.r;
        const rU = evaluateHelixRadius(clamp(u + du, 0, 1), phi, phase).r;
        const rP = evaluateHelixRadius(u, phi + dphi, phase).r;

        // Вектор нормали в цилиндрических координатах -> (nx, ny, nz)
        const drdx = (rU - r0) / (du * coneLen);
        const drdphi = (rP - r0) / (dphi * Math.max(2, r0));

        const sinP = Math.sin(phi);
        const cosP = Math.cos(phi);
        let nx = -drdx;
        let ny = sinP - drdphi * cosP;
        let nz = cosP + drdphi * sinP;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;

        // Освещение + анизотропный металлический блик
        const ndotl = clamp(nx * Lx + ny * Ly + nz * Lz, 0, 1);
        const hx = Lx;
        const hy = Ly;
        const hz = Lz + 1;
        const hLen = Math.hypot(hx, hy, hz);
        const spec = Math.pow(clamp((nx * hx + ny * hy + nz * hz) / hLen, 0, 1), 12);

        // Глубокая теневая борозда сразу за каждым витком + яркая стальная режущая кромка на гребне!
        const finF = hitInfo.finFactor;
        const ff = hitInfo.finFrac;
        let grooveAO = 1.0;
        if (finF < 0.15) {
          // Тёмная канавка у основания витка
          grooveAO = ff > 0.65 && ff < 0.92 ? 0.56 : 0.84;
        }

        // Острая блестящая режущая кромка на левом скате каждого гребня (как в drill.png!)
        const cuttingEdgeBoost = finF > 0.68 && ff < 0.54 ? 0.28 * (0.45 + 0.55 * ndotl) : 0;
        // Резкая тёмная складка на тыльной стороне витка для идеальной читаемости в пиксель-арте
        const backCrease = finF > 0.08 && finF < 0.58 && ff > 0.56 ? -0.26 : 0;

        // Остриё наконечника слегка полировано
        const tipPolish = u > 0.84 ? 0.12 * ndotl : 0;

        // Лёгкий холодный рефлекс снизу чтобы силуэт не сливался с чёрным контуром
        const bottomRim = sinP > 0.72 && finF > 0.3 ? 0.1 : 0;

        let lum = (0.12 + ndotl * 0.64 + spec * 0.42 + tipPolish + bottomRim) * grooveAO + cuttingEdgeBoost + backCrease;
        // Тень от стыка с муфтой слева
        if (px < coneX0 + 3) {
          lum *= 0.62 + (px - coneX0) * 0.12;
        }
        lum = clamp(lum, 0.05, 0.99);

        const rgb = pickPalette(STEEL_PALETTE, lum, px + AUGER_BOX_X, py + AUGER_BOX_Y);
        const o = idx * 4;
        data[o] = rgb[0];
        data[o + 1] = rgb[1];
        data[o + 2] = rgb[2];
        data[o + 3] = 255;
      }
    }

    // --- C. Чёткий 1px тёмный пиксель-арт контур по всему силуэту муфты и шнека ---
    for (let py = 0; py < AUGER_BOX_H; py++) {
      for (let px = 0; px < AUGER_BOX_W; px++) {
        const idx = py * AUGER_BOX_W + px;
        if (mask[idx]) continue;
        const touch =
          (px > 0 && mask[idx - 1]) ||
          (px < AUGER_BOX_W - 1 && mask[idx + 1]) ||
          (py > 0 && mask[idx - AUGER_BOX_W]) ||
          (py < AUGER_BOX_H - 1 && mask[idx + AUGER_BOX_W]);
        if (touch) {
          const o = idx * 4;
          data[o] = 10;
          data[o + 1] = 10;
          data[o + 2] = 13;
          data[o + 3] = 255;
        }
      }
    }

    octx.putImageData(img, 0, 0);
    frames.push(off);
  }

  return frames;
}

// ============================================================================
// 4. КОМПОЗИТОР НАТИВНОГО КАДРА БУРА (320x149)
// ============================================================================
class DrillAnimator {
  constructor() {
    this.ready = false;
    this.sourceImg = null;
    this.chassisCanvas = null;
    this.fendersCanvas = null;
    this.compositeCanvas = null;
    this.compositeCtx = null;

    this.trackFrames = null;
    this.bigWheelFrames = null;
    this.smallRollerFrames = null;
    this.topRollerFrames = null;
    this.augerFrames = null;
    this._lastStateKey = -1;
  }

  _init(img) {
    this.sourceImg = img;

    // 1. Базовый корпус без шнека и муфты (муфта+шнек будут подставляться из 16 вращающихся кадров)
    this.chassisCanvas = document.createElement('canvas');
    this.chassisCanvas.width = SRC_W;
    this.chassisCanvas.height = SRC_H;
    const cctx = this.chassisCanvas.getContext('2d');
    cctx.imageSmoothingEnabled = false;
    cctx.drawImage(img, 0, 0, SRC_W, SRC_H);
    // Стираем статичный шнек + муфту (x >= 206, y >= 51)
    cctx.clearRect(AUGER_BOX_X, AUGER_BOX_Y, AUGER_BOX_W, AUGER_BOX_H);
    // Стираем всю зону старой гусеницы и колёс (x = 32..196, y = 100..149), оставляя корпус и адаптер шнека (x >= 196)
    cctx.clearRect(TRACK_BOX_X, 100, 165, SRC_H - 100);

    // 2. Оригинальные защитные крылья и центральная балка с вырезом под верхний ролик (ложатся ПОВЕРХ гусеницы!)
    this.fendersCanvas = document.createElement('canvas');
    this.fendersCanvas.width = SRC_W;
    this.fendersCanvas.height = SRC_H;
    const fctx = this.fendersCanvas.getContext('2d');
    fctx.imageSmoothingEnabled = false;
    // Заднее стальное крыло (левый верхний угол над гусеницей)
    fctx.save();
    fctx.beginPath();
    fctx.moveTo(28, 92);
    fctx.lineTo(54, 92);
    fctx.lineTo(49, 101);
    fctx.lineTo(36, 112);
    fctx.lineTo(28, 112);
    fctx.closePath();
    fctx.clip();
    fctx.drawImage(img, 0, 0, SRC_W, SRC_H);
    fctx.restore();

    // Переднее ржаво-коричневое крыло (правый верхний угол над гусеницей)
    fctx.save();
    fctx.beginPath();
    fctx.moveTo(175, 92);
    fctx.lineTo(205, 92);
    fctx.lineTo(205, 114);
    fctx.lineTo(192, 114);
    fctx.lineTo(178, 101);
    fctx.closePath();
    fctx.clip();
    fctx.drawImage(img, 0, 0, SRC_W, SRC_H);
    fctx.restore();

    // Центральная стальная рама тележки с точным вырезом под верхний опорный ролик (114, 112)
    fctx.save();
    fctx.beginPath();
    fctx.moveTo(75, 113);
    fctx.lineTo(107, 113);
    fctx.lineTo(107, 119);
    fctx.lineTo(122, 119);
    fctx.lineTo(122, 113);
    fctx.lineTo(154, 113);
    fctx.lineTo(154, 129);
    fctx.lineTo(75, 129);
    fctx.closePath();
    fctx.clip();
    fctx.drawImage(img, 0, 0, SRC_W, SRC_H);
    fctx.restore();

    // 3. Предрендерим все пиксель-арт кадры анимаций
    this.trackFrames = buildTrackBeltFrames();
    this.bigWheelFrames = buildBigWheelFrames();
    this.smallRollerFrames = buildSmallRollerFrames(SMALL_ROLLER_R);
    this.topRollerFrames = buildSmallRollerFrames(TOP_ROLLER_R);
    this.augerFrames = buildAugerFrames();

    // 4. Буфер сборки одного кадра 320x149
    this.compositeCanvas = document.createElement('canvas');
    this.compositeCanvas.width = SRC_W;
    this.compositeCanvas.height = SRC_H;
    this.compositeCtx = this.compositeCanvas.getContext('2d');
    this.compositeCtx.imageSmoothingEnabled = false;
    this._lastStateKey = -1;

    this.ready = true;
  }

  getAnimatedFrame(img, drill) {
    if (!img) return null;
    if (!this.ready || this.sourceImg !== img) {
      this._init(img);
    }

    const trackDist = drill.trackDist || 0;
    const speedNorm = drill.moveSpeedNorm || 0;
    const suspensionBob = speedNorm > 0.05 ? Math.round(Math.sin(trackDist * 0.55) * 0.7) : 0;

    let beltPhase = (trackDist / PAD_PITCH) % 1;
    if (beltPhase < 0) beltPhase += 1;
    const beltIdx = Math.floor(beltPhase * TRACK_FRAMES) % TRACK_FRAMES;

    let bigPhase = (trackDist / BIG_WHEEL_CIRC_STEP) % 1;
    if (bigPhase < 0) bigPhase += 1;
    const bigIdx = Math.floor(bigPhase * BIG_WHEEL_FRAMES) % BIG_WHEEL_FRAMES;

    let rollPhase = (trackDist / SMALL_ROLLER_CIRC_STEP) % 1;
    if (rollPhase < 0) rollPhase += 1;
    const rollIdx = Math.floor(rollPhase * SMALL_ROLLER_FRAMES) % SMALL_ROLLER_FRAMES;

    let augerPhase = (drill.bitSpin || 0) % 1;
    if (augerPhase < 0) augerPhase += 1;
    const augerIdx = Math.floor(augerPhase * AUGER_FRAMES) % AUGER_FRAMES;
    const drillThrust = drill.isDrilling ? Math.round(Math.sin(augerPhase * Math.PI * 4) * 1.1) : 0;

    // Не пересобираем 10 слоёв 320x149 канваса, если дискретные кадры пиксель-арта не изменились
    const stateKey =
      ((suspensionBob + 2) << 20) |
      ((drillThrust + 2) << 17) |
      (augerIdx << 12) |
      (rollIdx << 8) |
      (bigIdx << 4) |
      beltIdx;
    if (stateKey === this._lastStateKey) {
      return this.compositeCanvas;
    }
    this._lastStateKey = stateKey;

    const c = this.compositeCtx;
    c.clearRect(0, 0, SRC_W, SRC_H);

    // 1. Корпус, кабина и задняя часть адаптера шнека (под крыльями и гусеницами)
    c.drawImage(this.chassisCanvas, 0, suspensionBob);

    // Тёмный внутренний фон ниши гусеничной тележки (чтобы между катками и лентой была глубина)
    c.fillStyle = '#120f0e';
    c.fillRect(54, 105, 122, 38);

    // 2. Анимированная гусеничная лента (36 траков)
    c.drawImage(this.trackFrames[beltIdx], TRACK_BOX_X, TRACK_BOX_Y);

    // 3. Вращающиеся большие колёса (заднее и переднее) в кинематической синхронизации с лентой
    const bwImg = this.bigWheelFrames[bigIdx];
    const bwHalf = Math.floor(bwImg.width / 2);
    c.drawImage(bwImg, TRACK_X_L - bwHalf, TRACK_Y_C - bwHalf);
    c.drawImage(bwImg, TRACK_X_R - bwHalf, TRACK_Y_C - bwHalf);

    // 4. 4 нижних опорных катка + 1 верхний поддерживающий ролик
    const srImg = this.smallRollerFrames[rollIdx];
    const srHalf = Math.floor(srImg.width / 2);
    for (let i = 0; i < SMALL_ROLLERS.length; i++) {
      const r = SMALL_ROLLERS[i];
      c.drawImage(srImg, r.x - srHalf, r.y - srHalf);
    }

    const trImg = this.topRollerFrames[rollIdx];
    const trHalf = Math.floor(trImg.width / 2);
    c.drawImage(trImg, TOP_ROLLER.x - trHalf, TOP_ROLLER.y - trHalf);

    // 5. Оригинальные крылья и центральная балка тележки поверх гусеницы
    c.drawImage(this.fendersCanvas, 0, suspensionBob);

    // 6. Вращающийся 3D-шнек и муфта
    c.drawImage(this.augerFrames[augerIdx], AUGER_BOX_X + drillThrust, AUGER_BOX_Y + suspensionBob);

    return this.compositeCanvas;
  }
}

export const drillAnimator = new DrillAnimator();
