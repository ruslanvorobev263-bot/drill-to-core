import {
  TILE_SIZE,
  CELL_SIZE,
  CHUNK_CELLS,
  WORLD_COLS,
  LAYERS,
  ORES,
  ELEVATOR_DEPTHS,
  LAYER_BLEND_HALF_METERS,
  getLayerWaveAtX,
  evalLayerBlendAt,
} from './config.js';
import { getSprite } from './sprites.js';
import { drillAnimator } from './drillAnimator.js';

const PX = 2;
const CHUNK_PX = CHUNK_CELLS * CELL_SIZE; // 384x384 px на чанк

function pxRect(ctx, x, y, gx, gy, gw, gh, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x + gx * PX, y + gy * PX, gw * PX, gh * PX);
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ============================================================================
// КЭШ ПРЕДРЕНДЕРЕННЫХ РАДИАЛЬНЫХ СВЕЧЕНИЙ (убирает 100+ createRadialGradient за кадр!)
// ============================================================================
const glowSpriteCache = new Map();
const GLOW_SPRITE_SIZE = 96;
const GLOW_HALF = GLOW_SPRITE_SIZE / 2;

export function getRadialGlowSprite(key, rgb0, a0, rgbMid = rgb0, aMid = a0 * 0.4, midStop = 0.48, innerRatio = 0.05) {
  let spr = glowSpriteCache.get(key);
  if (spr) return spr;
  spr = document.createElement('canvas');
  spr.width = GLOW_SPRITE_SIZE;
  spr.height = GLOW_SPRITE_SIZE;
  const gctx = spr.getContext('2d');
  const g = gctx.createRadialGradient(GLOW_HALF, GLOW_HALF, GLOW_HALF * innerRatio, GLOW_HALF, GLOW_HALF, GLOW_HALF);
  g.addColorStop(0, `rgba(${rgb0}, ${a0})`);
  if (midStop > 0 && midStop < 1) {
    g.addColorStop(midStop, `rgba(${rgbMid}, ${aMid})`);
  }
  g.addColorStop(1, `rgba(${rgbMid}, 0)`);
  gctx.fillStyle = g;
  gctx.fillRect(0, 0, GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
  glowSpriteCache.set(key, spr);
  return spr;
}

export function drawRadialGlow(ctx, sprite, cx, cy, radius, alpha = 1) {
  if (alpha <= 0.0025 || radius <= 0.5) return;
  ctx.globalAlpha = alpha > 1 ? 1 : alpha;
  ctx.drawImage(sprite, cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.globalAlpha = 1;
}

// Мягкий рассеянный объёмный луч света на кэшированном спрайте без аллокаций CanvasGradient
function drawSoftVolumetricBeam(ctx, x0, y0, x1, y1, rStart, rEnd, rgbStr, intensity, steps = 11) {
  const spr = getRadialGlowSprite(`vbeam_${rgbStr}`, rgbStr, 1, rgbStr, 0.42, 0.45, 0.08);
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const px = x0 + (x1 - x0) * t;
    const py = y0 + (y1 - y0) * t;
    const rad = rStart + (rEnd - rStart) * Math.pow(t, 0.92);
    const falloff = Math.pow(1 - t * 0.82, 1.35);
    const alpha = intensity * falloff;
    drawRadialGlow(ctx, spr, px, py, rad, alpha);
  }
}

// ============================================================================
// 1. БЕСШОВНАЯ ВОРОНОГО-ТЕКСТУРА ЦЕЛЬНОЙ СКАЛЬНОЙ ПОРОДЫ + 3D-КАРТЫ НОРМАЛЕЙ (384x384 px на слой)
// ============================================================================
const layerRockCache = new Map();
const layerNormalCache = new Map();
const layerPixelCache = new Map();
let cavernBackNormal = null;
let cavernBackHot = null;
let cavernNormalMapNormal = null;
let cavernNormalMapHot = null;

function createVoronoiRockData(layer, isCavernBg = false, isHotBg = false) {
  const S = CHUNK_PX / PX; // 192x192 пикселя (PX = 2 -> 384x384 px, бесшовно по X и Y)
  const off = document.createElement('canvas');
  off.width = CHUNK_PX;
  off.height = CHUNK_PX;
  const octx = off.getContext('2d');
  // 3D-карта нормалей [nx, ny, nz, ao] на каждый тексель 192x192 для динамического 3D-освещения
  const normalData = new Float32Array(S * S * 4);

  const numPts = isCavernBg ? 26 : 44;
  let seed = isCavernBg
    ? isHotBg ? 7717 : 3137
    : 1337 + layer.id.charCodeAt(0) * 997 + layer.id.charCodeAt(1) * 313;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const pts = [];
  for (let i = 0; i < numPts; i++) {
    pts.push({
      x: rand() * S,
      y: rand() * S,
      tone: (rand() - 0.5) * 0.35,
      tiltX: 0.55 + rand() * 0.4,
      tiltY: 0.45 + rand() * 0.5,
      // 3D-наклон грани камня в пространстве (для живых бликов при вращении фары)
      facetX: (rand() - 0.5) * 0.95,
      facetY: (rand() - 0.5) * 0.95,
    });
  }

  let cBase, cAcc, cSpec, cVein, cFleck, cCrack;
  if (isCavernBg) {
    // Отчётливый глубинный сланцевый задник выкопанной пещеры (сразу отличается от плотной нетронутой породы!)
    cBase = isHotBg ? [32, 13, 15] : [18, 25, 39];
    cAcc = isHotBg ? [20, 8, 10] : [12, 17, 27];
    cSpec = isHotBg ? [44, 18, 21] : [25, 34, 52];
    cVein = isHotBg ? [62, 24, 18] : [29, 40, 60];
    cFleck = cSpec;
    cCrack = isHotBg ? [13, 5, 7] : [9, 13, 21];
  } else {
    cBase = hexToRgb(layer.color);
    cAcc = hexToRgb(layer.accent);
    cSpec = hexToRgb(layer.speckle);
    cVein = hexToRgb(layer.vein);
    cFleck = hexToRgb(layer.fleck);
    cCrack = [2, 3, 5];
  }

  const isMagma = !isCavernBg && (layer.id === 'magma' || layer.id === 'core');
  const imgData = octx.createImageData(CHUNK_PX, CHUNK_PX);
  const data = imgData.data;
  const bayer = [0, 2, 3, 1];
  const crackThreshold = isCavernBg ? 1.4 : 1.75;

  for (let py = 0; py < S; py++) {
    for (let px = 0; px < S; px++) {
      let d1 = 1e9;
      let d2 = 1e9;
      let bestP = null;
      let bestDx = 0;
      let bestDy = 0;

      for (let i = 0; i < numPts; i++) {
        const p = pts[i];
        let dx = px - p.x;
        let dy = py - p.y;
        if (dx > S * 0.5) dx -= S;
        else if (dx < -S * 0.5) dx += S;
        if (dy > S * 0.5) dy -= S;
        else if (dy < -S * 0.5) dy += S;

        const dist = Math.sqrt(dx * dx * 0.72 + dy * dy * 1.28);
        if (dist < d1) {
          d2 = d1;
          d1 = dist;
          bestP = p;
          bestDx = dx;
          bestDy = dy;
        } else if (dist < d2) {
          d2 = dist;
        }
      }

      const edge = d2 - d1;
      const dither = (bayer[((py & 1) << 1) | (px & 1)] - 1.5) * 0.12;
      const invD = 1 / Math.max(3, d1);
      const light = (-bestDx * bestP.tiltX - bestDy * bestP.tiltY) * invD + bestP.tone + dither;

      // Расчёт 3D-нормали (nx, ny, nz) и чёткой пиксельной фактуры породы (ao) в 1:1 сетке PX = 2
      const nOff = (py * S + px) * 4;
      const dirX = bestDx * invD;
      const dirY = bestDy * invD;
      const hTex = ((px * 374761393 + py * 668265263) ^ (px * 127)) & 255;
      const microGrain = (((hTex & 15) / 15) - 0.5) * 0.24;
      const bayerStep = (bayer[((py & 1) << 1) | (px & 1)] - 1.5) * 0.08;

      let nx, ny, nz, ao;
      if (edge < crackThreshold) {
        // Глубокая резкая трещина между каменными блоками — чёткое тёмное AO
        nx = dirX * 0.72;
        ny = dirY * 0.72;
        nz = 0.42;
        ao = isMagma ? 0.58 : 0.14;
      } else if (edge < 4.0) {
        // Чёткая 3D-фаска края камня (ловит резкие пиксельные блики от фары!)
        const bevel = 1 - (edge - crackThreshold) / (4.0 - crackThreshold);
        nx = dirX * (0.48 + bevel * 0.8) + bestP.facetX * 0.36;
        ny = dirY * (0.48 + bevel * 0.8) + bestP.facetY * 0.36;
        nz = 0.76 - bevel * 0.22;
        ao = 0.9 + bevel * 0.28 + microGrain * 0.7 + bayerStep;
      } else {
        // Выпуклая 3D-грань породы с сохранённой пиксельной зернистостью и вкраплениями минералов
        nx = dirX * 0.3 + bestP.facetX * 0.56 + microGrain * 0.45;
        ny = dirY * 0.3 + bestP.facetY * 0.56 - microGrain * 0.35;
        nz = 0.86;
        let texTone = light > 0.36 ? 1.12 : light < -0.22 ? 0.76 : 0.94;
        if (!isCavernBg) {
          if (hTex === 7) texTone = 1.38; // Искорка минерала — яркий пиксельный блик!
          else if (hTex === 19 || hTex === 20) texTone = 1.18; // Прожилка породы
          else if (hTex === 41 || hTex === 42) texTone = 0.68; // Тёмная пора камня
        }
        ao = texTone + microGrain + bayerStep;
      }
      const nLen = Math.hypot(nx, ny, nz) || 1;
      normalData[nOff] = nx / nLen;
      normalData[nOff + 1] = ny / nLen;
      normalData[nOff + 2] = nz / nLen;
      normalData[nOff + 3] = Math.max(0.12, Math.min(1.42, ao));

      let rgb;
      if (edge < crackThreshold) {
        if (isMagma && (px + py * 3) % 5 !== 0) {
          rgb = edge < 0.9 ? cFleck : cVein;
        } else {
          rgb = cCrack;
        }
      } else if (!isCavernBg && edge < 3.5 && light > 0.18) {
        rgb = light > 0.58 ? cFleck : cSpec;
      } else if (light > 0.36) {
        rgb = cSpec;
      } else if (light < -0.22) {
        rgb = cAcc;
      } else {
        rgb = cBase;
      }

      if (!isCavernBg && edge > 3.4) {
        const h = ((px * 374761393 + py * 668265263) ^ (px * 127)) & 255;
        if (h === 7) rgb = cFleck;
        else if (h === 19 || h === 20) rgb = cVein;
      }

      const bx = px * PX;
      const by = py * PX;
      for (let oy = 0; oy < PX; oy++) {
        const rowOff = ((by + oy) * CHUNK_PX + bx) * 4;
        for (let ox = 0; ox < PX; ox++) {
          const o = rowOff + ox * 4;
          data[o] = rgb[0];
          data[o + 1] = rgb[1];
          data[o + 2] = rgb[2];
          data[o + 3] = 255;
        }
      }
    }
  }

  octx.putImageData(imgData, 0, 0);
  return { canvas: off, normals: { size: S, data: normalData }, pixels: data };
}

// Бесшовная Hi-Bit пиксель-арт текстура тёмно-коричневой земли (комки почвы, слоистость, мелкие камешки + 3D-карта нормалей)
function createDirtSoilData(layer) {
  const S = CHUNK_PX / PX; // 192x192 текселей (PX = 2 -> 384x384 px, строго бесшовно)
  const off = document.createElement('canvas');
  off.width = CHUNK_PX;
  off.height = CHUNK_PX;
  const octx = off.getContext('2d');
  const normalData = new Float32Array(S * S * 4);

  const cBase = hexToRgb(layer.color);
  const cAcc = hexToRgb(layer.accent);
  const cSpec = hexToRgb(layer.speckle);
  const cVein = hexToRgb(layer.vein);
  const cFleck = hexToRgb(layer.fleck);
  const cDeep = [12, 7, 4];
  const cPebbleHi = [96, 68, 48];
  const cPebbleMid = [66, 45, 30];

  // Периодический 2D value-noise (частоты 8, 16, 32, 64 строго делят 192 -> идеальная бесшовность)
  const hashGrid = (gx, gy, freq, seed) => {
    const wx = ((gx % freq) + freq) % freq;
    const wy = ((gy % freq) + freq) % freq;
    let h = Math.imul(wx + 37, 374761393) ^ Math.imul(wy + 91, 668265263) ^ Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };

  const samplePeriodic = (px, py, freqX, freqY, seed) => {
    const fx = (px / S) * freqX;
    const fy = (py / S) * freqY;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    let tx = fx - x0;
    let ty = fy - y0;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const v00 = hashGrid(x0, y0, freqX, seed);
    const v10 = hashGrid(x0 + 1, y0, freqX, seed);
    const v01 = hashGrid(x0, y0 + 1, freqX, seed);
    const v11 = hashGrid(x0 + 1, y0 + 1, freqX, seed);
    const a = v00 + (v10 - v00) * tx;
    const b = v01 + (v11 - v01) * tx;
    return a + (b - a) * ty;
  };

  // Генерируем небольшие встроенные камешки и плотные комки почвы
  let pSeed = 42071;
  const rand = () => {
    pSeed = (pSeed * 16807) % 2147483647;
    return (pSeed - 1) / 2147483646;
  };
  const pebbles = [];
  for (let i = 0; i < 68; i++) {
    pebbles.push({
      x: rand() * S,
      y: rand() * S,
      rx: 1.7 + rand() * 1.9,
      ry: 1.3 + rand() * 1.5,
      bright: rand() > 0.45,
    });
  }

  // 1. Строим карту высот H и карту камешков по всей 192x192 сетке
  const heightMap = new Float32Array(S * S);
  const pebbleMap = new Uint8Array(S * S); // 0 = земля, 1 = тёмный камешек, 2 = светлый камешек
  const strataMap = new Float32Array(S * S);

  for (let py = 0; py < S; py++) {
    for (let px = 0; px < S; px++) {
      const idx = py * S + px;
      // Крупные и средние органические комки земли (слегка вытянутые по горизонтали)
      const n1 = samplePeriodic(px, py, 8, 12, 11);
      const n2 = samplePeriodic(px, py, 16, 24, 29);
      const n3 = samplePeriodic(px, py, 32, 32, 53);
      const n4 = samplePeriodic(px, py, 64, 64, 89);

      // Мягкая волнистая горизонтальная слоистость почвы
      const wave = Math.sin((py / S) * Math.PI * 2 * 6 + n1 * 4.2 + n2 * 1.6);
      const strata = wave * 0.14;
      strataMap[idx] = strata;

      // Собираем комковатый рельеф с естественными тёмными порами/бороздками
      let h = n1 * 0.44 + n2 * 0.28 + n3 * 0.18 + n4 * 0.1 + strata;
      // Углубляем переходы между крупными земляными комками
      if (n2 < 0.24) h -= (0.24 - n2) * 0.95;
      heightMap[idx] = h;
    }
  }

  // Впечатываем мелкие земляные камешки с выпуклой 3D-высотой
  for (let i = 0; i < pebbles.length; i++) {
    const p = pebbles[i];
    const rMax = Math.ceil(Math.max(p.rx, p.ry)) + 1;
    const cx = Math.floor(p.x);
    const cy = Math.floor(p.y);
    for (let dy = -rMax; dy <= rMax; dy++) {
      const py = (((cy + dy) % S) + S) % S;
      for (let dx = -rMax; dx <= rMax; dx++) {
        const px = (((cx + dx) % S) + S) % S;
        const nx = (dx + (cx - p.x)) / p.rx;
        const ny = (dy + (cy - p.y)) / p.ry;
        const d2 = nx * nx + ny * ny;
        if (d2 < 1.0) {
          const idx = py * S + px;
          const dome = Math.sqrt(1 - d2);
          heightMap[idx] += 0.34 * dome;
          pebbleMap[idx] = p.bright ? 2 : 1;
        } else if (d2 < 1.48) {
          // Тонкая выемка вокруг камешка в земле
          const idx = py * S + px;
          heightMap[idx] -= 0.08 * (1 - (d2 - 1.0) / 0.48);
        }
      }
    }
  }

  // 2. Вычисляем бесшовную 3D-карту нормалей и рендерим пиксель-арт текстуру земли
  const imgData = octx.createImageData(CHUNK_PX, CHUNK_PX);
  const data = imgData.data;
  const bayer = [0, 2, 3, 1];

  for (let py = 0; py < S; py++) {
    const pyUp = (py - 1 + S) % S;
    const pyDn = (py + 1) % S;
    for (let px = 0; px < S; px++) {
      const pxL = (px - 1 + S) % S;
      const pxR = (px + 1) % S;
      const idx = py * S + px;

      const hC = heightMap[idx];
      const dHdx = (heightMap[py * S + pxR] - heightMap[py * S + pxL]) * 4.4;
      const dHdy = (heightMap[pyDn * S + px] - heightMap[pyUp * S + px]) * 4.4;

      const hTex = ((px * 374761393 + py * 668265263) ^ (px * 127)) & 255;
      const micro = (((hTex & 15) / 15) - 0.5) * 0.22;
      const peb = pebbleMap[idx];

      let nx = -dHdx + micro * 0.32;
      let ny = -dHdy - micro * 0.28;
      let nz = peb ? 0.62 : 0.78;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      const bayerD = (bayer[((py & 1) << 1) | (px & 1)] - 1.5) * 0.075;
      let ao = 0.52 + hC * 0.76 + micro * 0.65 + bayerD;
      if (peb === 2) ao += 0.22;
      else if (peb === 1) ao += 0.1;

      const nOff = idx * 4;
      normalData[nOff] = nx;
      normalData[nOff + 1] = ny;
      normalData[nOff + 2] = nz;
      normalData[nOff + 3] = Math.max(0.2, Math.min(1.38, ao));

      // Подбор тёмно-коричневого пиксель-арт тона с дитерингом и лёгким верхне-левым светом
      const shade = hC - dHdx * 0.18 - dHdy * 0.24 + bayerD * 1.15;
      let rgb;
      if (peb === 2) {
        rgb = shade > 0.62 ? cPebbleHi : cFleck;
      } else if (peb === 1) {
        rgb = shade > 0.54 ? cPebbleMid : cSpec;
      } else if (shade < 0.27) {
        rgb = cDeep;
      } else if (shade < 0.4) {
        rgb = cAcc;
      } else if (shade < 0.51) {
        rgb = cVein;
      } else if (shade < 0.65) {
        rgb = cBase;
      } else if (shade < 0.78) {
        rgb = cSpec;
      } else {
        rgb = cFleck;
      }

      // Мелкие органические крупинки и тёмные поры почвы
      if (!peb) {
        if (hTex === 9 || hTex === 10) rgb = cFleck;
        else if (hTex === 33 || hTex === 34) rgb = cDeep;
      }

      const bx = px * PX;
      const by = py * PX;
      for (let oy = 0; oy < PX; oy++) {
        const rowOff = ((by + oy) * CHUNK_PX + bx) * 4;
        for (let ox = 0; ox < PX; ox++) {
          const o = rowOff + ox * 4;
          data[o] = rgb[0];
          data[o + 1] = rgb[1];
          data[o + 2] = rgb[2];
          data[o + 3] = 255;
        }
      }
    }
  }

  octx.putImageData(imgData, 0, 0);
  return { canvas: off, normals: { size: S, data: normalData }, pixels: data };
}

function getLayerRockCanvas(lIdx) {
  if (layerRockCache.has(lIdx)) return layerRockCache.get(lIdx);
  const layer = LAYERS[lIdx] || LAYERS[0];
  const { canvas, normals, pixels } =
    layer.id === 'dirt'
      ? createDirtSoilData(layer)
      : createVoronoiRockData(layer, false, false);
  layerRockCache.set(lIdx, canvas);
  layerNormalCache.set(lIdx, normals);
  layerPixelCache.set(lIdx, pixels);
  return canvas;
}

function getLayerRockPixels(lIdx) {
  if (layerPixelCache.has(lIdx)) return layerPixelCache.get(lIdx);
  getLayerRockCanvas(lIdx);
  return layerPixelCache.get(lIdx);
}

export function getLayerNormalMap(lIdx) {
  if (layerNormalCache.has(lIdx)) return layerNormalCache.get(lIdx);
  getLayerRockCanvas(lIdx);
  return layerNormalCache.get(lIdx);
}

function getCavernBackCanvas(isHot) {
  if (isHot) {
    if (!cavernBackHot) {
      const hotLayer = LAYERS.find((l) => l.id === 'magma') || LAYERS[LAYERS.length - 1];
      const { canvas, normals } = createVoronoiRockData(hotLayer, true, true);
      cavernBackHot = canvas;
      cavernNormalMapHot = normals;
    }
    return cavernBackHot;
  }
  if (!cavernBackNormal) {
    const baseLayer = LAYERS.find((l) => l.id === 'soil') || LAYERS[0];
    const { canvas, normals } = createVoronoiRockData(baseLayer, true, false);
    cavernBackNormal = canvas;
    cavernNormalMapNormal = normals;
  }
  return cavernBackNormal;
}

export function getCavernNormalMap(isHot) {
  getCavernBackCanvas(isHot);
  return isHot ? cavernNormalMapHot : cavernNormalMapNormal;
}

// ============================================================================
// 2. ЗВЁЗДНОЕ ПОЛЕ (PRNG Mulberry32 — 100% органичный разброс без линеечек)
// ============================================================================
function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let starFieldCache = null;
function getStarField() {
  if (starFieldCache) return starFieldCache;
  const rng = createRng(88421);
  const stars = [];
  for (let i = 0; i < 320; i++) {
    stars.push({
      u: rng(),
      // Покрываем небо высоко над горизонтом вплоть до самого верха экрана (включая Full HD / 2K)
      aboveHorizon: 90 + rng() * 1040,
      big: rng() < 0.16,
      med: rng() < 0.34,
      warm: rng() < 0.28,
      baseAlpha: 0.48 + rng() * 0.5,
      phase: rng() * Math.PI * 2,
      speed: 0.7 + rng() * 1.3,
    });
  }
  starFieldCache = stars;
  return stars;
}

// ============================================================================
// 3. ЧИСТОЕ ЗВЁЗДНОЕ НЕБО, ВЫРАЗИТЕЛЬНАЯ ЛУНА И ОБЪЁМНЫЕ ОБЛАКА
// ============================================================================
export function renderSky(ctx, w, h, camCenterX, camTop, zoom) {
  const horizonY = (0 - camTop) * zoom;
  ctx.fillStyle = '#050810';
  ctx.fillRect(0, 0, w, h);

  if (horizonY <= -160) return;

  const skyBottom = Math.min(h, Math.max(0, horizonY + 45));

  // 1. Глубокий чистый градиент звёздного ночного неба
  const grad = ctx.createLinearGradient(0, Math.min(0, horizonY - 760 * zoom), 0, horizonY);
  grad.addColorStop(0, '#03060e');
  grad.addColorStop(0.45, '#081020');
  grad.addColorStop(0.8, '#111f36');
  grad.addColorStop(1, '#1a2c46');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, skyBottom);

  // 2. Выразительные звёзды, привязанные к тому же небесному плану, что и Луна (не «уплывают» при езде!)
  const t = performance.now() * 0.0018;
  const worldCenter = (WORLD_COLS * TILE_SIZE) / 2;
  const skyShiftX = (camCenterX - worldCenter) * 0.012;
  const fieldW = Math.max(2200, w + 240);
  const stars = getStarField();

  for (let i = 0; i < stars.length; i++) {
    const s = stars[i];
    const rawX = s.u * fieldW - skyShiftX;
    const sx = Math.floor((((rawX % fieldW) + fieldW) % fieldW) / PX) * PX;
    const sy = Math.floor((horizonY - s.aboveHorizon * Math.max(0.82, zoom)) / PX) * PX;
    if (sx < w && sy > 4 && sy < horizonY - 30) {
      const tw = 0.65 + 0.35 * Math.sin(t * s.speed + s.phase);
      const a = Math.min(1, s.baseAlpha * tw);
      if (s.big) {
        // Яркая четырёхлучевая пиксельная звезда
        ctx.fillStyle = `rgba(248, 252, 255, ${a.toFixed(2)})`;
        ctx.fillRect(sx, sy, PX, PX);
        ctx.fillStyle = `rgba(186, 224, 255, ${(a * 0.55).toFixed(2)})`;
        ctx.fillRect(sx - PX, sy, PX * 3, PX);
        ctx.fillRect(sx, sy - PX, PX, PX * 3);
        ctx.fillStyle = `rgba(148, 198, 255, ${(a * 0.22).toFixed(2)})`;
        ctx.fillRect(sx - PX * 2, sy, PX * 5, PX);
        ctx.fillRect(sx, sy - PX * 2, PX, PX * 5);
      } else if (s.med) {
        ctx.fillStyle = s.warm
          ? `rgba(255, 244, 220, ${(a * 0.92).toFixed(2)})`
          : `rgba(218, 236, 255, ${(a * 0.92).toFixed(2)})`;
        ctx.fillRect(sx, sy, PX, PX);
        ctx.fillStyle = `rgba(175, 210, 255, ${(a * 0.26).toFixed(2)})`;
        ctx.fillRect(sx - PX, sy, PX * 3, PX);
      } else {
        ctx.fillStyle = s.warm
          ? `rgba(255, 238, 208, ${(a * 0.85).toFixed(2)})`
          : `rgba(196, 222, 255, ${(a * 0.85).toFixed(2)})`;
        ctx.fillRect(sx, sy, PX, PX);
      }
    }
  }

  // 3. Реалистичная пиксель-арт Луна с настоящими лунными морями и кратерами Тихо/Коперника
  const moon = getSprite('moon_3d');
  if (moon) {
    const mSize = Math.round(Math.min(w * 0.17, 265) * Math.max(0.84, zoom));
    const mx = Math.round(w * 0.54 - skyShiftX);
    const my = Math.round(horizonY - mSize * 2.82);

    if (my < horizonY + 40) {
      ctx.save();
      // Мягкое холодное лунное гало в ночном небе
      const glow = ctx.createRadialGradient(
        mx + mSize * 0.5,
        my + mSize * 0.5,
        mSize * 0.36,
        mx + mSize * 0.5,
        my + mSize * 0.5,
        mSize * 1.15
      );
      glow.addColorStop(0, 'rgba(220, 236, 255, 0.28)');
      glow.addColorStop(0.45, 'rgba(148, 186, 232, 0.11)');
      glow.addColorStop(1, 'rgba(148, 186, 232, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(mx + mSize * 0.5, my + mSize * 0.5, mSize * 1.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(moon, mx, my, mSize, mSize);
      ctx.restore();
    }
  }

  // 4. Богатый слой задних объёмных облаков по всему звёздному небу (края + центр + у Луны)
  const c1 = getSprite('cloud_bank_1');
  const c2 = getSprite('cloud_bank_2');
  const cm1 = getSprite('cloud_mid_1');
  const cm2 = getSprite('cloud_mid_2');
  const cm3 = getSprite('cloud_mid_3');
  if (c1 && c2) {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    const cShift = (camCenterX - worldCenter) * 0.024;
    const wind = (performance.now() * 0.005) % (w + 600);
    const sc = Math.max(0.8, zoom);

    const drawSkyCloud = (img, x, bottomY, drawW, alpha = 0.85, cropBottom = 0, flipX = false) => {
      if (!img) return;
      const srcH = Math.max(10, img.height - cropBottom);
      const drawH = Math.round((srcH / img.width) * drawW);
      const y = Math.round(bottomY - drawH);
      if (y > horizonY + 20) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(Math.round(x), y);
      if (flipX) {
        ctx.scale(-1, 1);
        ctx.drawImage(img, 0, 0, img.width, srcH, -drawW, 0, drawW, drawH);
      } else {
        ctx.drawImage(img, 0, 0, img.width, srcH, 0, 0, drawW, drawH);
      }
      ctx.restore();
    };

    const wrapX = (baseX, speed) => {
      const span = w + 520;
      return ((((baseX + wind * speed - cShift) % span) + span) % span) - 260;
    };

    // Мощные боковые гряды у краёв неба
    drawSkyCloud(c1, -20 - cShift * 0.7, horizonY - 385 * sc, Math.round(520 * sc), 0.84, 16);
    drawSkyCloud(c2, w - Math.round(330 * sc) + 20 - cShift * 0.6, horizonY - 405 * sc, Math.round(340 * sc), 0.78, 16);

    // Цельные объёмные облака, неспешно плывущие по всему открытому небу
    drawSkyCloud(cm1, wrapX(w * 0.14, 0.55), horizonY - 560 * sc, Math.round(360 * sc), 0.72);
    drawSkyCloud(cm3, wrapX(w * 0.34, 0.42), horizonY - 465 * sc, Math.round(255 * sc), 0.64, 0, true);
    drawSkyCloud(cm2, wrapX(w * 0.48, 0.65), horizonY - 620 * sc, Math.round(330 * sc), 0.68);
    drawSkyCloud(cm1, wrapX(w * 0.70, 0.48), horizonY - 545 * sc, Math.round(390 * sc), 0.76, 0, true);
    drawSkyCloud(cm3, wrapX(w * 0.84, 0.58), horizonY - 640 * sc, Math.round(240 * sc), 0.60);

    ctx.restore();
  }
}

// Кэш спрайта копра без статичных тросов в проёмах (чтобы живые анимированные тросы проходили ЗА жёлто-чёрной балкой!)
let cleanHeadframeCache = null;
let cleanHeadframeSource = null;

function getCleanHeadframe(img) {
  if (!img) return null;
  if (cleanHeadframeCache && cleanHeadframeSource === img) return cleanHeadframeCache;
  const off = document.createElement('canvas');
  off.width = img.naturalWidth || img.width;
  off.height = img.naturalHeight || img.height;
  const octx = off.getContext('2d');
  octx.imageSmoothingEnabled = false;
  octx.drawImage(img, 0, 0);
  // Аккуратно стираем статичные обрывки тросов в верхнем и нижнем окнах копра, не трогая балки!
  octx.clearRect(131, 61, 20, 73);
  octx.clearRect(131, 155, 20, 46);
  cleanHeadframeCache = off;
  cleanHeadframeSource = img;
  return off;
}

// Рисует пару витых стальных тросов с непрерывной прокруткой по cableOffset
function drawAnimatedElevatorCables(ctx, spawnX, yTop, yBottom, cableOffset = 0) {
  const startY = Math.floor(yTop / 2) * 2;
  const endY = Math.ceil(yBottom / 2) * 2;
  if (endY <= startY) return;

  const scroll = Math.round(cableOffset);
  for (let cy = startY; cy < endY; cy += 4) {
    const h = Math.min(4, endY - cy);
    const strand = (((cy - scroll) % 8) + 8) % 8;
    const alt = strand < 4;

    ctx.fillStyle = '#090a0d';
    ctx.fillRect(spawnX - 9, cy, 5, h);
    ctx.fillRect(spawnX + 4, cy, 5, h);

    ctx.fillStyle = alt ? '#78808f' : '#3d4350';
    ctx.fillRect(spawnX - 8, cy, 3, Math.min(2, h));
    ctx.fillRect(spawnX + 5, cy, 3, Math.min(2, h));
    if (h > 2) {
      ctx.fillStyle = alt ? '#3d4350' : '#a3acb8';
      ctx.fillRect(spawnX - 8, cy + 2, 3, h - 2);
      ctx.fillRect(spawnX + 5, cy + 2, 3, h - 2);
    }
  }
}

// Вращающийся барабан лебёдки в верхней балке копра
function drawHeadframeWinchDrum(ctx, spawnX, drumY, winchAngle = 0) {
  const gx = Math.round(spawnX / PX) * PX;
  const gy = Math.round(drumY / PX) * PX;
  pxRect(ctx, gx, gy, -11, -5, 22, 10, '#0b0c10');
  pxRect(ctx, gx, gy, -10, -4, 20, 8, '#2c2d33');
  pxRect(ctx, gx, gy, -9, -3, 18, 2, '#5a5c66');
  pxRect(ctx, gx, gy, -10, -5, 3, 10, '#484a52');
  pxRect(ctx, gx, gy, 7, -5, 3, 10, '#484a52');

  const phase = (((winchAngle * 4) % 4) + 4) % 4;
  for (let row = -3; row <= 2; row += 2) {
    const ry = Math.round(row + (phase % 2) - 0.5);
    if (ry < -3 || ry > 3) continue;
    const bright = (Math.floor(row + phase) & 1) === 0;
    pxRect(ctx, gx, gy, -6, ry, 12, 1, bright ? '#858b99' : '#191b20');
  }
}

// ============================================================================
// 4. ПОВЕРХНОСТЬ: КРУПНЫЕ ГОРЫ, КОМПЛЕКСЫ И МЯГКИЙ РАССЕЯННЫЙ СВЕТ
// ============================================================================
export function renderSurface(ctx, spawnX, camCenterX, elevator = null) {
  const worldWidth = WORLD_COLS * TILE_SIZE;
  const now = performance.now();

  ctx.imageSmoothingEnabled = false;

  // 1. Единая цельная панорама гор и плотного хвойного леса (один спрайт без склеек и тайлинга на весь Full HD + скролл и телефоны!)
  const bgMt = getSprite('bg_mountains_forest');
  if (bgMt) {
    const drawW = 2520;
    const drawH = 960;
    const parallaxOffset = Math.floor((camCenterX - spawnX) * 0.93);
    const tx = Math.round(spawnX - drawW * 0.5) + parallaxOffset;
    ctx.drawImage(bgMt, 0, 0, bgMt.width, bgMt.height, tx, -drawH + 2, drawW, drawH);
  }

  // 2. Объёмные облака переднего плана — плавно плывут ПЕРЕД горами, хребтами и долиной (мощная глубина!)
  const fgCloud1 = getSprite('cloud_bank_1');
  const fgCloud2 = getSprite('cloud_bank_2');
  const fgMid1 = getSprite('cloud_mid_1');
  const fgMid2 = getSprite('cloud_mid_2');
  const fgMid3 = getSprite('cloud_mid_3');
  if (fgCloud1 && fgCloud2) {
    const cloudParallax = Math.floor((camCenterX - spawnX) * 0.78);
    const drift = (now * 0.006) % 2800;
    const drawFgCloud = (img, worldX, bottomY, drawW, alpha, cropBottom = 0, flipX = false) => {
      if (!img) return;
      const srcH = Math.max(10, img.height - cropBottom);
      const drawH = Math.round((srcH / img.width) * drawW);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = false;
      ctx.translate(Math.round(worldX), Math.round(bottomY - drawH));
      if (flipX) {
        ctx.scale(-1, 1);
        ctx.drawImage(img, 0, 0, img.width, srcH, -drawW, 0, drawW, drawH);
      } else {
        ctx.drawImage(img, 0, 0, img.width, srcH, 0, 0, drawW, drawH);
      }
      ctx.restore();
    };

    const wrapWorld = (offset, speed) => {
      const span = 2800;
      return spawnX - 1400 + ((((offset + drift * speed) % span) + span) % span) + cloudParallax;
    };

    // Боковые гряды, мягко обтекающие крайние пики
    drawFgCloud(fgCloud1, spawnX - 1220 + cloudParallax, -340, 620, 0.44, 20);
    drawFgCloud(fgCloud2, spawnX + 680 + cloudParallax, -350, 520, 0.44, 20);

    // Передние полупрозрачные облака, плывущие прямо ПЕРЕД горными склонами и центральной седловиной
    drawFgCloud(fgMid1, wrapWorld(320, 0.8), -370, 440, 0.56);
    drawFgCloud(fgMid2, wrapWorld(1180, 0.65), -440, 390, 0.52, 0, true);
    drawFgCloud(fgMid3, wrapWorld(1960, 0.9), -395, 340, 0.54);
    drawFgCloud(fgMid1, wrapWorld(2420, 0.72), -485, 380, 0.46, 0, true);
  }

  // 3. Сплошной железный пол до самых краёв карты (кроме проёма ствола шахты)
  const leftGap = spawnX - TILE_SIZE;
  const rightGap = spawnX + TILE_SIZE;
  drawConcretePad(ctx, 0, 0, leftGap);
  drawConcretePad(ctx, rightGap, 0, worldWidth - rightGap);

  const domeW = 480;
  const domeH = 253;
  const domeX = Math.round(spawnX - 690);
  const fuelW = 410;
  const fuelH = 203;
  const fuelX = Math.round(spawnX + 205);
  const gantryW = 312;
  const gantryH = 264;
  const gantryX = Math.round(spawnX - gantryW / 2);

  // Прожекторные вышки вокруг Купола
  drawFloodlightPole(ctx, domeX - 44, -8);
  drawFloodlightPole(ctx, domeX + domeW + 30, -8);

  // --- КУПОЛ БАЗЫ ---
  const domeImg = getSprite('dome_base');
  if (domeImg) {
    ctx.drawImage(domeImg, domeX, -domeH - 4, domeW, domeH);
  }

  // --- ЗАПРАВКА + РЕАЛЬНЫЕ ПРОМЫШЛЕННЫЕ СВЕТИЛЬНИКИ ПОД КРЫШЕЙ ---
  const fuelImg = getSprite('fuel_station');
  if (fuelImg) {
    ctx.drawImage(fuelImg, fuelX, -fuelH - 4, fuelW, fuelH);
    // 2 подвесных светильника-плафона под балкой навеса заправки
    drawCanopyLampFixture(ctx, fuelX + 148, -fuelH + 28);
    drawCanopyLampFixture(ctx, fuelX + 274, -fuelH + 28);
  }

  // --- КОПЁР ШАХТЫ ---
  const leftEdge = spawnX - TILE_SIZE;
  const rightEdge = spawnX + TILE_SIZE;

  // Усиленный стальной оголовок ствола с жёлто-чёрной разметкой
  ctx.fillStyle = '#252427';
  ctx.fillRect(leftEdge - 34, -14, 34, 18);
  ctx.fillRect(rightEdge, -14, 34, 18);
  ctx.fillStyle = '#534f4e';
  ctx.fillRect(leftEdge - 34, -14, 34, 3);
  ctx.fillRect(rightEdge, -14, 34, 3);
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#eab308' : '#111114';
    ctx.fillRect(leftEdge - 28 + i * 7, -10, 7, 4);
    ctx.fillRect(rightEdge + i * 7, -10, 7, 4);
  }

  const headImg = getSprite('headframe');
  if (headImg) {
    const cleanHead = getCleanHeadframe(headImg);
    const cableOffset = elevator ? elevator.cableOffset : 0;
    const winchAngle = elevator ? elevator.winchAngle : 0;
    const deckY = elevator ? elevator.getDeckY() : -5;
    const pulleyY = Math.round(deckY - 102);

    // 1. Вращающийся барабан лебёдки + бегущие витые тросы ЗА балкой копра (от шкива до устья ствола или крюка платформы)
    drawHeadframeWinchDrum(ctx, spawnX, -gantryH + 48, winchAngle);
    drawAnimatedElevatorCables(ctx, spawnX, -gantryH + 54, Math.min(-2, pulleyY + 8), cableOffset);

    // 2. Каркас копра поверх проходящих за ним тросов
    ctx.drawImage(cleanHead || headImg, gantryX, -gantryH - 4, gantryW, gantryH);

    // 2 реальных промышленных плафона-прожектора под верхней балкой копра
    drawCanopyLampFixture(ctx, spawnX - 54, -gantryH + 62);
    drawCanopyLampFixture(ctx, spawnX + 54, -gantryH + 62);
  }

  // --- МЯГКИЙ, РЕАЛЬНО РАССЕЯННЫЙ ПАСС ОСВЕЩЕНИЯ ---
  renderSurfaceLighting(
    ctx,
    spawnX,
    domeX,
    domeW,
    domeH,
    gantryX,
    gantryW,
    gantryH,
    fuelX,
    fuelW,
    fuelH,
    now,
    elevator
  );
}

// Спрайты станций лифта на каждом открытом уровне прокачки (1..unlockedLevel)
export function renderElevatorStations(ctx, world, spawnX, unlockedLevel, selectedLevel, camTop, camBottom) {
  const maxLvl = Math.max(1, Math.min(ELEVATOR_DEPTHS.length, unlockedLevel));

  for (let lvl = 1; lvl <= maxLvl; lvl++) {
    const depthMeters = ELEVATOR_DEPTHS[lvl - 1];
    const deckY = Math.round(world.getStationBottomY(depthMeters));
    if (deckY < camTop - 120 || deckY > camBottom + 120) continue;

    const isSelected = lvl === selectedLevel;
    const leftX = Math.round(spawnX - 96);
    const rightX = Math.round(spawnX + 96);

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // 1. Боковые стальные отбойники / упоры станции на колоннах ствола
    for (const bx of [leftX, rightX - 24]) {
      ctx.fillStyle = '#09090c';
      ctx.fillRect(bx, deckY - 14, 24, 20);
      ctx.fillStyle = '#2d2c32';
      ctx.fillRect(bx + 2, deckY - 12, 20, 16);
      ctx.fillStyle = '#535056';
      ctx.fillRect(bx + 2, deckY - 12, 20, 2);
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = i % 2 === 0 ? '#eab308' : '#141418';
        ctx.fillRect(bx + 4 + i * 4, deckY - 6, 4, 4);
      }
    }

    // 2. Задняя панель станции и распределительный щиток
    const boxW = 112;
    const boxH = 34;
    const boxX = Math.round(spawnX - boxW / 2);
    const boxY = deckY - 56;

    ctx.fillStyle = '#0a0b0f';
    ctx.fillRect(boxX - 2, boxY - 2, boxW + 4, boxH + 4);
    ctx.fillStyle = '#1e222b';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.fillStyle = '#383f4d';
    ctx.fillRect(boxX, boxY, boxW, 2);
    ctx.fillRect(boxX, boxY + boxH - 2, boxW, 2);

    ctx.fillStyle = '#64748b';
    ctx.fillRect(boxX + 4, boxY + 4, 2, 2);
    ctx.fillRect(boxX + boxW - 6, boxY + 4, 2, 2);
    ctx.fillRect(boxX + 4, boxY + boxH - 6, 2, 2);
    ctx.fillRect(boxX + boxW - 6, boxY + boxH - 6, 2, 2);

    // 3. Светодиодный маячок выбранной станции
    ctx.fillStyle = '#090a0d';
    ctx.fillRect(boxX + 8, boxY + 12, 10, 10);
    ctx.fillStyle = isSelected ? '#4ade80' : '#f59e0b';
    ctx.fillRect(boxX + 10, boxY + 14, 6, 6);

    // 4. Табло с номером станции и глубиной
    ctx.fillStyle = '#0d111a';
    ctx.fillRect(boxX + 24, boxY + 7, boxW - 32, 20);
    ctx.fillStyle = isSelected ? '#fde047' : '#cbd5e1';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`СТ.${lvl} • ${depthMeters}М`, boxX + 24 + (boxW - 32) / 2, boxY + 17);
    ctx.textBaseline = 'alphabetic';

    // 5. Мягкий отсвет от лампы станции
    const stSpr = isSelected
      ? getRadialGlowSprite('st_green', '74, 222, 128', 0.16, '74, 222, 128', 0.06, 0.5, 0.08)
      : getRadialGlowSprite('st_amber', '251, 191, 36', 0.12, '251, 191, 36', 0.045, 0.5, 0.08);
    drawRadialGlow(ctx, stSpr, spawnX, boxY + 17, 74, 1);

    ctx.restore();
  }
}

// Анимированная промышленная платформа-лифт (спрайт elevator_platform + бегущие тросы + вращающийся шкив + маячки)
export function renderElevatorPlatform(ctx, spawnX, elevator) {
  const deckY = elevator ? elevator.getDeckY() : -5;
  const cableOffset = elevator ? elevator.cableOffset : 0;
  const winchAngle = elevator ? elevator.winchAngle : 0;
  const isMoving = elevator ? elevator.isMoving() : false;
  const state = elevator ? elevator.state : 'IDLE_TOP';
  const beaconPhase = elevator ? elevator.beaconPhase : 0;

  const elevImg = getSprite('elevator_platform');
  const elevW = 176;
  const elevH = elevImg ? Math.round((elevImg.height / elevImg.width) * elevW) : 142;
  // Уровень палубы внутри спрайта — 74% от верхнего края
  const topY = Math.round(deckY - elevH * 0.74);
  const leftX = Math.round(spawnX - elevW / 2);
  const pulleyAttachY = topY + 10;

  ctx.save();
  ctx.imageSmoothingEnabled = false;

  // 1. Подземное продолжение бегущих витых стальных тросов (от устья ствола y = -2 вниз до шкива платформы)
  if (pulleyAttachY > -2) {
    drawAnimatedElevatorCables(ctx, spawnX, -2, pulleyAttachY, cableOffset);
  }

  // 2. Оригинальный Hi-Bit спрайт промышленной платформы-лифта
  if (elevImg) {
    ctx.drawImage(elevImg, leftX, topY, elevW, elevH);
  }

  // 3. Анимированное вращение верхнего шкива-ролика на траверсе платформы (src 120, 8 -> spawnX, topY + 6)
  const shX = Math.round(spawnX);
  const shY = topY + 6;
  const spokeA = winchAngle * 1.4;
  const sx1 = Math.round(Math.cos(spokeA) * 3);
  const sy1 = Math.round(Math.sin(spokeA) * 3);
  ctx.fillStyle = '#9ca3af';
  ctx.fillRect(shX + sx1 - 1, shY + sy1 - 1, 2, 2);
  ctx.fillRect(shX - sx1 - 1, shY - sy1 - 1, 2, 2);

  // 4. Индикатор направления хода на передней балке настила (▼ спуск / ▲ подъём)
  const indY = Math.round(deckY) + 8;
  const pulse = 0.55 + 0.45 * Math.sin(beaconPhase);
  if (isMoving) {
    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(spawnX - 11, indY - 2, 22, 11);
    ctx.fillStyle = '#181c26';
    ctx.fillRect(spawnX - 9, indY - 1, 18, 9);
    if (state === 'DESCENDING') {
      ctx.fillStyle = pulse > 0.48 ? '#fbbf24' : '#b45309';
      ctx.fillRect(spawnX - 5, indY, 10, 2);
      ctx.fillRect(spawnX - 3, indY + 2, 6, 2);
      ctx.fillRect(spawnX - 1, indY + 4, 2, 2);
    } else {
      ctx.fillStyle = pulse > 0.48 ? '#4ade80' : '#15803d';
      ctx.fillRect(spawnX - 1, indY, 2, 2);
      ctx.fillRect(spawnX - 3, indY + 2, 6, 2);
      ctx.fillRect(spawnX - 5, indY + 4, 10, 2);
    }
  }

  // 5. Мягкое аддитивное свечение подпалубных оранжевых габаритов спрайта и индикатора
  ctx.globalCompositeOperation = 'lighter';
  const lampPulse = isMoving ? 0.5 + 0.5 * Math.abs(Math.sin(beaconPhase)) : 0.45;
  const lampRad = isMoving ? 28 : 16;
  const underY = topY + Math.round(elevH * 0.91);
  const elevLampSpr = getRadialGlowSprite('elev_lamp', '255, 220, 120', 0.8, '249, 115, 22', 0.38, 0.4, 0.05);
  drawRadialGlow(ctx, elevLampSpr, leftX + 10, underY, lampRad, lampPulse);
  drawRadialGlow(ctx, elevLampSpr, leftX + elevW - 10, underY, lampRad, lampPulse);

  // Тёплый рабочий свет внутри клети при спуске/подъёме под землёй
  if (deckY > 8 || isMoving) {
    const glowAlpha = isMoving ? 0.24 : Math.min(0.18, (deckY / 200) * 0.18);
    const cageSpr = getRadialGlowSprite('elev_cage', '255, 240, 195', 1, '251, 191, 36', 0.38, 0.55, 0.06);
    drawRadialGlow(ctx, cageSpr, spawnX, topY + 54, 76, glowAlpha);
  }

  if (isMoving) {
    const indSpr =
      state === 'DESCENDING'
        ? getRadialGlowSprite('elev_ind_dn', '251, 191, 36', 0.42, '251, 191, 36', 0.16, 0.5, 0.08)
        : getRadialGlowSprite('elev_ind_up', '74, 222, 128', 0.42, '74, 222, 128', 0.16, 0.5, 0.08);
    drawRadialGlow(ctx, indSpr, spawnX, indY + 3, 26, pulse);
  }

  ctx.restore();
}

// Пиксель-арт плафон светильника (под навесом заправки и под балкой копра)
function drawCanopyLampFixture(ctx, cx, topY) {
  const gx = Math.round(cx / PX) * PX;
  const gy = Math.round(topY / PX) * PX;
  // Кронштейн крепления к балке
  pxRect(ctx, gx, gy, -2, 0, 4, 3, '#111216');
  pxRect(ctx, gx, gy, -1, 0, 2, 3, '#4b4c52');
  // Металлический купол-отражатель (ржавая сталь)
  pxRect(ctx, gx, gy, -7, 3, 14, 2, '#0c0d10');
  pxRect(ctx, gx, gy, -6, 3, 12, 2, '#3d3c40');
  pxRect(ctx, gx, gy, -9, 5, 18, 3, '#0c0d10');
  pxRect(ctx, gx, gy, -8, 5, 16, 2, '#5a5552');
  pxRect(ctx, gx, gy, -5, 5, 6, 1, '#7a736e');
  // Горящая тёплая лампа снизу плафона
  pxRect(ctx, gx, gy, -5, 7, 10, 2, '#fde68a');
  pxRect(ctx, gx, gy, -3, 7, 6, 2, '#fffbeb');
}

function renderSurfaceLighting(
  ctx,
  spawnX,
  domeX,
  domeW,
  domeH,
  gantryX,
  gantryW,
  gantryH,
  fuelX,
  fuelW,
  fuelH,
  now,
  elevator = null
) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const pulse = 0.84 + Math.sin(now * 0.005) * 0.16;

  // 1. Свечение реактора Купола + мягкий рефлекс на стальной арке и бетонной плите
  const coreX = domeX + domeW * 0.525;
  const coreY = -58;
  const wideCore = ctx.createRadialGradient(coreX, coreY, 6, coreX, coreY + 10, 145);
  wideCore.addColorStop(0, `rgba(255, 195, 85, ${(0.36 * pulse).toFixed(3)})`);
  wideCore.addColorStop(0.38, `rgba(245, 115, 28, ${(0.16 * pulse).toFixed(3)})`);
  wideCore.addColorStop(1, 'rgba(245, 115, 28, 0)');
  ctx.fillStyle = wideCore;
  ctx.beginPath();
  ctx.arc(coreX, coreY + 8, 145, 0, Math.PI * 2);
  ctx.fill();

  const hotCore = ctx.createRadialGradient(coreX, coreY, 2, coreX, coreY, 42);
  hotCore.addColorStop(0, `rgba(255, 250, 215, ${(0.48 * pulse).toFixed(3)})`);
  hotCore.addColorStop(0.5, `rgba(255, 155, 45, ${(0.2 * pulse).toFixed(3)})`);
  hotCore.addColorStop(1, 'rgba(255, 155, 45, 0)');
  ctx.fillStyle = hotCore;
  ctx.beginPath();
  ctx.arc(coreX, coreY, 42, 0, Math.PI * 2);
  ctx.fill();

  // 2. Мигающий красный маяк радиовышки
  const beaconOn = Math.sin(now * 0.0055) > -0.2;
  const rbx = domeX + domeW * 0.245;
  const rby = -domeH + 2;
  if (beaconOn) {
    const rb = ctx.createRadialGradient(rbx, rby, 1, rbx, rby, 44);
    rb.addColorStop(0, 'rgba(255, 190, 190, 0.92)');
    rb.addColorStop(0.28, 'rgba(239, 68, 68, 0.45)');
    rb.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = rb;
    ctx.beginPath();
    ctx.arc(rbx, rby, 44, 0, Math.PI * 2);
    ctx.fill();

    const flare = ctx.createLinearGradient(rbx - 38, rby, rbx + 38, rby);
    flare.addColorStop(0, 'rgba(239, 68, 68, 0)');
    flare.addColorStop(0.5, 'rgba(255, 155, 155, 0.72)');
    flare.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = flare;
    ctx.fillRect(rbx - 38, rby - 1, 76, 3);
  }

  // 3. Прожекторы вокруг Купола — МЯГКИЙ РАССЕЯННЫЙ СВЕТ, плавно ложащийся на купол и землю!
  drawSoftFloodlight(ctx, domeX - 44, -8, domeX + 115, -6, now);
  drawSoftFloodlight(ctx, domeX + domeW + 30, -8, domeX + domeW - 110, -6, now);

  // 4. Копёр: мягкие рассеянные лучи от реальных плафонов вниз в ствол
  const spots = [spawnX - 54, spawnX + 54];
  for (const sx of spots) {
    const lampY = -gantryH + 78;
    // Ореол у самой лампы
    const lamp = ctx.createRadialGradient(sx, lampY, 2, sx, lampY, 28);
    lamp.addColorStop(0, 'rgba(255, 252, 232, 0.85)');
    lamp.addColorStop(0.45, 'rgba(254, 240, 175, 0.25)');
    lamp.addColorStop(1, 'rgba(254, 240, 175, 0)');
    ctx.fillStyle = lamp;
    ctx.beginPath();
    ctx.arc(sx, lampY, 28, 0, Math.PI * 2);
    ctx.fill();

    // Плавный рассеянный столб света вниз без жёстких границ
    drawSoftVolumetricBeam(ctx, sx, lampY + 4, sx, 110, 16, 62, '254, 242, 195', 0.125, 12);
  }

  // Тёплые маячки сверху копра (учащённо мигают во время движения лифта!)
  const liftMoving = elevator ? elevator.isMoving() : false;
  const gPulse = liftMoving
    ? 0.45 + 0.55 * Math.abs(Math.sin(elevator.beaconPhase))
    : 0.65 + 0.35 * Math.sin(now * 0.008);
  const beaconRad = liftMoving ? 52 : 38;
  const beacons = [
    [gantryX + gantryW * 0.095, -gantryH + 6],
    [gantryX + gantryW * 0.905, -gantryH + 6],
  ];
  for (const [bx, by] of beacons) {
    const bg = ctx.createRadialGradient(bx, by, 2, bx, by, beaconRad);
    bg.addColorStop(0, `rgba(255, 245, 200, ${(0.92 * gPulse).toFixed(3)})`);
    bg.addColorStop(0.35, `rgba(251, 146, 60, ${(0.46 * gPulse).toFixed(3)})`);
    bg.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(bx, by, beaconRad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 5. Заправка: свет СТРОГО ПОД КРЫШЕЙ от 2 видимых плафонов вниз на цистерну и землю!
  ctx.save();
  ctx.beginPath();
  // Строгая отсечка по нижней кромке крыши навеса заправки (ни один пиксель света выше крыши!)
  ctx.rect(fuelX - 20, -fuelH + 34, fuelW + 40, fuelH + 10);
  ctx.clip();

  const fuelLamps = [fuelX + 148, fuelX + 274];
  const fLampY = -fuelH + 44;
  for (const lx of fuelLamps) {
    const bulb = ctx.createRadialGradient(lx, fLampY, 2, lx, fLampY, 26);
    bulb.addColorStop(0, 'rgba(255, 250, 220, 0.85)');
    bulb.addColorStop(0.5, 'rgba(253, 224, 135, 0.24)');
    bulb.addColorStop(1, 'rgba(253, 224, 135, 0)');
    ctx.fillStyle = bulb;
    ctx.beginPath();
    ctx.arc(lx, fLampY, 26, 0, Math.PI * 2);
    ctx.fill();

    // Мягкий рассеянный свет вниз на цистерну и бетон
    drawSoftVolumetricBeam(ctx, lx, fLampY + 4, lx, -6, 22, 86, '255, 228, 160', 0.11, 9);
  }
  ctx.restore();

  ctx.restore();
}

function drawSoftFloodlight(ctx, poleX, groundY, targetX, targetY, now) {
  const gx = Math.floor(poleX / PX) * PX;
  const lampY = Math.floor(groundY / PX) * PX - 74 * PX;
  const flicker = 0.95 + Math.sin(now * 0.011 + poleX) * 0.05;

  // Ореол вокруг прожектора
  const halo = ctx.createRadialGradient(gx, lampY, 4, gx, lampY, 52);
  halo.addColorStop(0, `rgba(255, 252, 238, ${(0.72 * flicker).toFixed(3)})`);
  halo.addColorStop(0.4, `rgba(254, 240, 195, ${(0.22 * flicker).toFixed(3)})`);
  halo.addColorStop(1, 'rgba(254, 240, 195, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(gx, lampY, 52, 0, Math.PI * 2);
  ctx.fill();

  // Отсекаем свет строго по уровню земли, чтобы не просвечивал сквозь почву, и делаем плавно рассеянный луч!
  ctx.save();
  ctx.beginPath();
  ctx.rect(Math.min(gx, targetX) - 160, lampY - 80, Math.abs(targetX - gx) + 320, groundY - lampY + 92);
  ctx.clip();

  drawSoftVolumetricBeam(ctx, gx, lampY + 4, targetX, targetY, 16, 108, '255, 246, 214', 0.095 * flicker, 13);

  // Мягкое рассеянное световое пятно на самой земле в точке падения
  const pool = ctx.createRadialGradient(targetX, groundY, 6, targetX, groundY, 115);
  pool.addColorStop(0, `rgba(255, 244, 205, ${(0.22 * flicker).toFixed(3)})`);
  pool.addColorStop(0.5, `rgba(255, 240, 195, ${(0.08 * flicker).toFixed(3)})`);
  pool.addColorStop(1, 'rgba(255, 240, 195, 0)');
  ctx.fillStyle = pool;
  ctx.beginPath();
  ctx.ellipse(targetX, groundY, 115, 32, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawConcretePad(ctx, x, groundY, width) {
  if (width <= 0) return;
  ctx.fillStyle = '#11141c';
  ctx.fillRect(x, groundY - 10, width, 12);
  ctx.fillStyle = '#2d3340';
  ctx.fillRect(x, groundY - 10, width, 6);
  ctx.fillStyle = '#474f61';
  ctx.fillRect(x, groundY - 10, width, 3);
  ctx.fillStyle = '#6b768f';
  ctx.fillRect(x, groundY - 10, width, 1);

  for (let px = x + 24; px < x + width - 8; px += 48) {
    ctx.fillStyle = '#161922';
    ctx.fillRect(px, groundY - 10, 2, 10);
    ctx.fillStyle = '#78849e';
    ctx.fillRect(px + 4, groundY - 7, 2, 2);
    if (px + 42 < x + width) {
      ctx.fillRect(px + 40, groundY - 7, 2, 2);
    }
  }
}

function drawFloodlightPole(ctx, x, groundY) {
  const gx = Math.floor(x / PX) * PX;
  const gy = Math.floor(groundY / PX) * PX;
  pxRect(ctx, gx, gy, -2, -68, 4, 68, '#23262e');
  pxRect(ctx, gx, gy, -1, -68, 1, 68, '#5a5f6b');
  pxRect(ctx, gx, gy, -4, -4, 8, 4, '#16181f');
  pxRect(ctx, gx, gy, -8, -79, 16, 11, '#12141a');
  pxRect(ctx, gx, gy, -7, -78, 14, 9, '#3a3f4a');
  for (let ly = -77; ly <= -73; ly += 3) {
    for (let lx = -6; lx <= 4; lx += 4) {
      pxRect(ctx, gx, gy, lx, ly, 3, 2, '#fffbeb');
    }
  }
}

function drawIndustrialSign(ctx, cx, y, label, accentColor) {
  ctx.save();
  ctx.font = 'bold 13px monospace';
  const tw = Math.ceil(ctx.measureText(label).width) + 22;
  const x = Math.round(cx - tw / 2);
  ctx.fillStyle = '#07090f';
  ctx.fillRect(x - 2, y - 13, tw + 4, 22);
  ctx.fillStyle = '#181d26';
  ctx.fillRect(x, y - 11, tw, 18);
  ctx.fillStyle = accentColor;
  ctx.fillRect(x, y - 11, 3, 18);
  ctx.fillRect(x + tw - 3, y - 11, 3, 18);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, y - 1);
  ctx.restore();
}

// ============================================================================
// 5. ЧАНК-РЕНДЕР ЦЕЛЬНОЙ ПОРОДЫ, ПРОМЫШЛЕННОГО СТВОЛА ЛИФТА И ФУНДАМЕНТА
// ============================================================================
const chunkCanvases = new Map();

export function clearChunkCache() {
  chunkCanvases.clear();
}

// Детализированная ячейка подземного лифта/ствола — 100% в стиле ржавой стали копра!
function drawShaftCell(octx, lx, ly, c, r, centerCell) {
  const hash = (c * 31 + r * 73) & 15;

  // Глубокая ребристая тёмно-стальная задняя панель ствола
  octx.fillStyle = '#141418';
  octx.fillRect(lx, ly, CELL_SIZE, CELL_SIZE);

  // Вертикальная гофра / ребристые бетонно-стальные плиты
  octx.fillStyle = '#1d1d22';
  octx.fillRect(lx + 2, ly + 2, CELL_SIZE - 4, CELL_SIZE - 4);
  octx.fillStyle = '#101014';
  octx.fillRect(lx, ly, CELL_SIZE, 2);
  octx.fillRect(lx, ly + CELL_SIZE - 2, CELL_SIZE, 2);

  // Горизонтальная стальная балка-швеллер каждые 2 клетки (48px)
  if (r % 2 === 0) {
    octx.fillStyle = '#29282c';
    octx.fillRect(lx, ly + 8, CELL_SIZE, 8);
    octx.fillStyle = '#403e42';
    octx.fillRect(lx, ly + 8, CELL_SIZE, 2);
    octx.fillStyle = '#0d0d10';
    octx.fillRect(lx, ly + 16, CELL_SIZE, 2);
    // Заклёпки на балке
    octx.fillStyle = '#5c5957';
    octx.fillRect(lx + 4, ly + 11, 2, 2);
    octx.fillRect(lx + 16, ly + 11, 2, 2);
    // Лёгкие следы ржавчины в тон копра
    if (hash < 5) {
      octx.fillStyle = '#4f3324';
      octx.fillRect(lx + 8, ly + 10, 6, 4);
    }
  } else {
    // Вертикальные стыки бетонных плит + ржавые потёки
    octx.fillStyle = '#0d0e12';
    octx.fillRect(lx + 10, ly, 2, CELL_SIZE);
    if (hash > 11) {
      octx.fillStyle = '#422a1e';
      octx.fillRect(lx + 12, ly + 4, 4, 12);
    }
  }

  // Вертикальные направляющие рельсы лифта по центру ствола
  if (c === centerCell - 2) {
    octx.fillStyle = '#0b0c0f';
    octx.fillRect(lx + 16, ly, 6, CELL_SIZE);
    octx.fillStyle = '#38383d';
    octx.fillRect(lx + 18, ly, 2, CELL_SIZE);
  } else if (c === centerCell + 1) {
    octx.fillStyle = '#0b0c0f';
    octx.fillRect(lx + 2, ly, 6, CELL_SIZE);
    octx.fillStyle = '#38383d';
    octx.fillRect(lx + 4, ly, 2, CELL_SIZE);
  }

  // Массивные боковые стальные колонны с заклёпками и ржавчиной (прямое продолжение стоек копра!)
  if (c === centerCell - 4) {
    octx.fillStyle = '#09090c';
    octx.fillRect(lx, ly, 12, CELL_SIZE);
    octx.fillStyle = '#2d2c30';
    octx.fillRect(lx + 2, ly, 8, CELL_SIZE);
    octx.fillStyle = '#4e4b4c';
    octx.fillRect(lx + 2, ly, 2, CELL_SIZE);
    // Ржавчина и заклёпки на стойке
    octx.fillStyle = '#5c3c2a';
    if (r % 3 === 1) octx.fillRect(lx + 4, ly + 6, 4, 8);
    octx.fillStyle = '#736d6a';
    octx.fillRect(lx + 5, ly + 4, 2, 2);
    octx.fillRect(lx + 5, ly + 16, 2, 2);
    // Тень, отбрасываемая левой стеной вглубь ствола
    octx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    octx.fillRect(lx + 12, ly, 8, CELL_SIZE);
  } else if (c === centerCell + 3) {
    octx.fillStyle = '#09090c';
    octx.fillRect(lx + CELL_SIZE - 12, ly, 12, CELL_SIZE);
    octx.fillStyle = '#2d2c30';
    octx.fillRect(lx + CELL_SIZE - 10, ly, 8, CELL_SIZE);
    octx.fillStyle = '#4e4b4c';
    octx.fillRect(lx + CELL_SIZE - 10, ly, 2, CELL_SIZE);
    octx.fillStyle = '#5c3c2a';
    if (r % 3 === 2) octx.fillRect(lx + CELL_SIZE - 8, ly + 8, 4, 8);
    octx.fillStyle = '#736d6a';
    octx.fillRect(lx + CELL_SIZE - 7, ly + 4, 2, 2);
    octx.fillRect(lx + CELL_SIZE - 7, ly + 16, 2, 2);
    octx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    octx.fillRect(lx + CELL_SIZE - 20, ly, 8, CELL_SIZE);
  }
}

// Промышленный неразрушимый железобетонный фундамент под Базой, Копром и Заправкой
function drawFoundationCell(octx, lx, ly, c, r, openB) {
  // Основной тёмный армированный бетон
  octx.fillStyle = '#262830';
  octx.fillRect(lx, ly, CELL_SIZE, CELL_SIZE);

  // Стальная балка и стыки блоков
  octx.fillStyle = '#383b45';
  octx.fillRect(lx + 2, ly + 2, CELL_SIZE - 4, CELL_SIZE - 4);
  octx.fillStyle = '#16181f';
  octx.fillRect(lx, ly, CELL_SIZE, 2);
  octx.fillRect(lx, ly + CELL_SIZE - 2, CELL_SIZE, 2);
  if (c % 2 === 0) {
    octx.fillRect(lx, ly, 2, CELL_SIZE);
  }

  // Текстура бетона, заклёпки и пятна ржавчины
  const h = (c * 19 + r * 43) & 7;
  octx.fillStyle = '#4d515e';
  octx.fillRect(lx + 4, ly + 4, 2, 2);
  octx.fillRect(lx + CELL_SIZE - 6, ly + 4, 2, 2);
  if (h < 2) {
    octx.fillStyle = '#4a3225';
    octx.fillRect(lx + 8, ly + 10, 6, 4);
  }

  // Нижняя броневая балка фундамента (видна, если игрок подкопал снизу!)
  if (openB || r === 2) {
    octx.fillStyle = '#090a0f';
    octx.fillRect(lx, ly + CELL_SIZE - 4, CELL_SIZE, 4);
    octx.fillStyle = '#525663';
    octx.fillRect(lx + 2, ly + CELL_SIZE - 6, CELL_SIZE - 4, 2);
  }
}

// Палитра чётких 3D-кромок на границе выкопанного туннеля и цельной породы (верх / бок / низ / блик)
const LAYER_RIM_PALETTE = [
  { top: '#6b452c', side: '#4c301e', bot: '#331f13', hi: '#8f5e3e' }, // 0: dirt (земля)
  { top: '#586882', side: '#3d4a60', bot: '#2c3648', hi: '#7b8eab' }, // 1: soil
  { top: '#7d5648', side: '#5a3d33', bot: '#3f2a23', hi: '#a37463' }, // 2: clay
  { top: '#506f8f', side: '#39516b', bot: '#293b4f', hi: '#7397bd' }, // 3: limestone
  { top: '#60648f', side: '#44486b', bot: '#30334d', hi: '#8489ba' }, // 4: granite
  { top: '#515c82', side: '#3a4361', bot: '#282e45', hi: '#7482b3' }, // 5: basalt
  { top: '#bd5a30', side: '#873b1d', bot: '#5c2512', hi: '#eb8349' }, // 6: magma
  { top: '#dfa03c', side: '#a16c20', bot: '#6e4712', hi: '#fcd36a' }, // 7: core
];

// Кэш квантованных переходных палитр кромок (17 шагов на каждую границу слоёв -> 0 аллокаций при бурении!)
const RIM_BLEND_STEPS = 16;
const rimBlendCache = new Map();

function lerpHexColor(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r},${g},${bl})`;
}

function getBlendedRimPalette(aIdx, bIdx, t) {
  const rimA = LAYER_RIM_PALETTE[aIdx] || LAYER_RIM_PALETTE[0];
  if (aIdx === bIdx || t <= 0.03) return rimA;
  const rimB = LAYER_RIM_PALETTE[bIdx] || rimA;
  if (t >= 0.97) return rimB;
  const step = Math.max(1, Math.min(RIM_BLEND_STEPS - 1, Math.round(t * RIM_BLEND_STEPS)));
  const key = (aIdx << 12) | (bIdx << 6) | step;
  let cached = rimBlendCache.get(key);
  if (!cached) {
    const kt = step / RIM_BLEND_STEPS;
    cached = {
      top: lerpHexColor(rimA.top, rimB.top, kt),
      side: lerpHexColor(rimA.side, rimB.side, kt),
      bot: lerpHexColor(rimA.bot, rimB.bot, kt),
      hi: lerpHexColor(rimA.hi, rimB.hi, kt),
    };
    rimBlendCache.set(key, cached);
  }
  return cached;
}

// Быстрая проверка, может ли ряд чанков cy в принципе пересекать зону смешивания слоёв
function chunkRowOverlapsTransition(cy) {
  const minMeterY = (cy * CHUNK_PX) / TILE_SIZE - 3.7;
  const maxMeterY = ((cy + 1) * CHUNK_PX) / TILE_SIZE + 3.7;
  const margin = LAYER_BLEND_HALF_METERS + 1.45;
  for (let i = 0; i < LAYERS.length - 1; i++) {
    const bound = LAYERS[i].maxRow + 0.5;
    if (bound + margin >= minMeterY && bound - margin <= maxMeterY) return true;
  }
  return false;
}

function isCellNearLayerTransition(wxMid, wyMid) {
  const baseMeterY = wyMid / TILE_SIZE + getLayerWaveAtX(wxMid);
  const margin = LAYER_BLEND_HALF_METERS + 1.45;
  for (let i = 0; i < LAYERS.length - 1; i++) {
    const bound = LAYERS[i].maxRow + 0.5;
    if (Math.abs(baseMeterY - bound) <= margin) return true;
  }
  return false;
}

// Предзапечённые статические 384x384 листы смешанной породы для переходных чанков (1 putImageData один раз вместо 256 за кадр!)
const blendedChunkRockCache = new Map();
let sharedChunkImgData = null;
const _chunkCellBlend = { a: 0, b: 0, t: 0 };
const _chunkPixBlend = { a: 0, b: 0, t: 0 };
const _chunkWaveX = new Float32Array(CHUNK_PX / PX);

function getChunkBlendedRockCanvas(cx, cy) {
  const key = `${cx}_${cy}`;
  let cached = blendedChunkRockCache.get(key);
  if (cached) return cached;

  const off = document.createElement('canvas');
  off.width = CHUNK_PX;
  off.height = CHUNK_PX;
  const bctx = off.getContext('2d');
  if (!sharedChunkImgData) {
    sharedChunkImgData = bctx.createImageData(CHUNK_PX, CHUNK_PX);
  }
  const out = sharedChunkImgData.data;
  const S = CHUNK_PX / PX; // 192 текселя 2x2 на чанк 384x384
  const chunkWx0 = cx * CHUNK_PX;
  const chunkWy0 = cy * CHUNK_PX;

  for (let tx = 0; tx < S; tx++) {
    _chunkWaveX[tx] = getLayerWaveAtX(chunkWx0 + tx * PX);
  }

  for (let ty = 0; ty < S; ty++) {
    const wy = chunkWy0 + ty * PX;
    const py = ty * PX;
    const nRow = ty * S;

    for (let tx = 0; tx < S; tx++) {
      const wx = chunkWx0 + tx * PX;
      evalLayerBlendAt(wx, wy, _chunkPixBlend, _chunkWaveX[tx]);

      const px = tx * PX;
      const pOff = (py * CHUNK_PX + px) * 4;
      const aIdx = _chunkPixBlend.a;
      const bIdx = _chunkPixBlend.b;
      const t = _chunkPixBlend.t;

      let r, g, b;
      if (t <= 0.001 || aIdx === bIdx) {
        const pixA = getLayerRockPixels(aIdx);
        r = pixA[pOff];
        g = pixA[pOff + 1];
        b = pixA[pOff + 2];
      } else if (t >= 0.999) {
        const pixB = getLayerRockPixels(bIdx);
        r = pixB[pOff];
        g = pixB[pOff + 1];
        b = pixB[pOff + 2];
      } else {
        const pixA = getLayerRockPixels(aIdx);
        const pixB = getLayerRockPixels(bIdx);
        const normA = getLayerNormalMap(aIdx).data;
        const normB = getLayerNormalMap(bIdx).data;
        const nOff = (nRow + tx) * 4;
        const aoA = normA[nOff + 3];
        const aoB = normB[nOff + 3];

        let tb = t + (aoB - aoA) * 0.28 * (1 - Math.abs(t * 2 - 1));
        if (tb < 0) tb = 0;
        else if (tb > 1) tb = 1;
        tb = tb * tb * (3 - 2 * tb);
        const invTb = 1 - tb;

        r = (pixA[pOff] * invTb + pixB[pOff] * tb) | 0;
        g = (pixA[pOff + 1] * invTb + pixB[pOff + 1] * tb) | 0;
        b = (pixA[pOff + 2] * invTb + pixB[pOff + 2] * tb) | 0;
      }

      const row0 = (py * CHUNK_PX + px) * 4;
      const row1 = row0 + CHUNK_PX * 4;
      out[row0] = r;
      out[row0 + 1] = g;
      out[row0 + 2] = b;
      out[row0 + 3] = 255;
      out[row0 + 4] = r;
      out[row0 + 5] = g;
      out[row0 + 6] = b;
      out[row0 + 7] = 255;

      out[row1] = r;
      out[row1 + 1] = g;
      out[row1 + 2] = b;
      out[row1 + 3] = 255;
      out[row1 + 4] = r;
      out[row1 + 5] = g;
      out[row1 + 6] = b;
      out[row1 + 7] = 255;
    }
  }

  bctx.putImageData(sharedChunkImgData, 0, 0);
  blendedChunkRockCache.set(key, off);
  return off;
}

function rebuildChunk(world, cx, cy) {
  const key = `${cx}_${cy}`;
  let off = chunkCanvases.get(key);
  if (!off) {
    off = document.createElement('canvas');
    off.width = CHUNK_PX;
    off.height = CHUNK_PX;
    chunkCanvases.set(key, off);
  }

  const octx = off.getContext('2d');
  octx.imageSmoothingEnabled = false;

  const baseC = cx * CHUNK_CELLS;
  const baseR = cy * CHUNK_CELLS;
  const isHotChunk = baseR > 150 * 4;

  // 1. Бесшовная тёмная задняя стенка выкопанной пещеры
  octx.drawImage(getCavernBackCanvas(isHotChunk), 0, 0);

  // 2. Промышленный ствол лифта под копром (динамическая глубина world.shaftBottomRow!)
  const centerCell = Math.floor(world.cols / 2);
  const shaftLimitRow = (world.shaftBottomRow || 13) + 1;
  if (baseR < shaftLimitRow) {
    for (let lr = 0; lr < CHUNK_CELLS; lr++) {
      const r = baseR + lr;
      if (r >= shaftLimitRow) break;
      for (let lc = 0; lc < CHUNK_CELLS; lc++) {
        const c = baseC + lc;
        if (c >= centerCell - 4 && c < centerCell + 4 && !world.isSolid(c, r)) {
          drawShaftCell(octx, lc * CELL_SIZE, lr * CELL_SIZE, c, r, centerCell);
        }
      }
    }
  }

  // 3. Внутренняя 3D-тень (Inner Drop Shadow) вдоль стен выкопанных пещер — чётко выделяет вырезанную глубину туннеля!
  for (let lr = 0; lr < CHUNK_CELLS; lr++) {
    const r = baseR + lr;
    if (r >= world.rows) break;
    const ly = lr * CELL_SIZE;
    for (let lc = 0; lc < CHUNK_CELLS; lc++) {
      const c = baseC + lc;
      if (c >= world.cols) break;
      if (world.isSolid(c, r)) continue;
      // В стволе лифта свои тени
      if (r < shaftLimitRow && c >= centerCell - 4 && c < centerCell + 4) continue;

      const lx = lc * CELL_SIZE;
      const wallT = r > 0 && world.isSolid(c, r - 1);
      const wallB = world.isSolid(c, r + 1);
      const wallL = world.isSolid(c - 1, r);
      const wallR = world.isSolid(c + 1, r);

      if (wallT) {
        octx.fillStyle = 'rgba(3, 5, 10, 0.68)';
        octx.fillRect(lx, ly, CELL_SIZE, 6);
        octx.fillStyle = 'rgba(3, 5, 10, 0.32)';
        octx.fillRect(lx, ly + 6, CELL_SIZE, 4);
      }
      if (wallB) {
        octx.fillStyle = 'rgba(3, 5, 10, 0.45)';
        octx.fillRect(lx, ly + CELL_SIZE - 4, CELL_SIZE, 4);
      }
      if (wallL) {
        octx.fillStyle = 'rgba(3, 5, 10, 0.56)';
        octx.fillRect(lx, ly, 4, CELL_SIZE);
        octx.fillStyle = 'rgba(3, 5, 10, 0.24)';
        octx.fillRect(lx + 4, ly, 4, CELL_SIZE);
      }
      if (wallR) {
        octx.fillStyle = 'rgba(3, 5, 10, 0.56)';
        octx.fillRect(lx + CELL_SIZE - 4, ly, 4, CELL_SIZE);
        octx.fillStyle = 'rgba(3, 5, 10, 0.24)';
        octx.fillRect(lx + CELL_SIZE - 8, ly, 4, CELL_SIZE);
      }
    }
  }

  // 4. Цельная скальная порода и фундамент по микро-клеткам 24x24
  const chunkHasTransition = chunkRowOverlapsTransition(cy);
  const blendedRockTex = chunkHasTransition ? getChunkBlendedRockCanvas(cx, cy) : null;

  for (let lr = 0; lr < CHUNK_CELLS; lr++) {
    const r = baseR + lr;
    if (r >= world.rows) break;
    const ly = lr * CELL_SIZE;

    for (let lc = 0; lc < CHUNK_CELLS; lc++) {
      const c = baseC + lc;
      if (c >= world.cols) break;
      if (!world.isSolid(c, r)) continue;

      const lx = lc * CELL_SIZE;
      const openB = !world.isSolid(c, r + 1);

      // Неразрушимый железобетонный фундамент под зданиями на поверхности
      if (world.isFoundation(c, r)) {
        drawFoundationCell(octx, lx, ly, c, r, openB);
        continue;
      }

      // Непробиваемые бронестенки границ шахты
      if (world.isBorder(c, r)) {
        octx.fillStyle = '#10141e';
        octx.fillRect(lx, ly, CELL_SIZE, CELL_SIZE);
        octx.fillStyle = '#252e40';
        octx.fillRect(lx + 2, ly + 2, CELL_SIZE - 4, 2);
        octx.fillStyle = '#06080c';
        octx.fillRect(lx, ly + CELL_SIZE - 2, CELL_SIZE, 2);
        if ((c + r) % 2 === 0) {
          octx.fillStyle = '#475569';
          octx.fillRect(lx + 4, ly + 4, 2, 2);
          octx.fillRect(lx + CELL_SIZE - 6, ly + CELL_SIZE - 6, 2, 2);
        }
        continue;
      }

      // Твёрдый гранитный валун (solid = 4): монолитный светло-графитовый камень с резкими гранями
      if (world.isBoulder(c, r)) {
        const openT = r > 0 && !world.isBoulder(c, r - 1);
        const openB2 = !world.isBoulder(c, r + 1);
        const openL = !world.isBoulder(c - 1, r);
        const openR = !world.isBoulder(c + 1, r);
        const h = (c * 37 + r * 71) & 15;

        octx.fillStyle = '#333a47';
        octx.fillRect(lx, ly, CELL_SIZE, CELL_SIZE);
        octx.fillStyle = '#465063';
        octx.fillRect(lx + 2, ly + 2, CELL_SIZE - 4, CELL_SIZE - 6);
        // Диагональная каменная фактура и кварцевые вкрапления
        octx.fillStyle = '#242934';
        octx.fillRect(lx + ((h * 3) % 14), ly + 10, 10, 4);
        octx.fillStyle = '#6f7d96';
        octx.fillRect(lx + 4 + (h % 6), ly + 4, 6, 2);
        if (h % 3 === 0) {
          octx.fillStyle = '#94a3b8';
          octx.fillRect(lx + 14, ly + 6, 2, 2);
        }
        // Чёткая тёмная грань валуна по периметру
        if (openT) {
          octx.fillStyle = '#090b10';
          octx.fillRect(lx, ly, CELL_SIZE, 2);
          octx.fillStyle = '#7c8aa3';
          octx.fillRect(lx + 2, ly + 2, CELL_SIZE - 4, 3);
        }
        if (openB2) {
          octx.fillStyle = '#090b10';
          octx.fillRect(lx, ly + CELL_SIZE - 3, CELL_SIZE, 3);
        }
        if (openL) {
          octx.fillStyle = '#090b10';
          octx.fillRect(lx, ly, 2, CELL_SIZE);
          octx.fillStyle = '#5c677d';
          octx.fillRect(lx + 2, ly + 2, 2, CELL_SIZE - 4);
        }
        if (openR) {
          octx.fillStyle = '#090b10';
          octx.fillRect(lx + CELL_SIZE - 2, ly, 2, CELL_SIZE);
        }
        continue;
      }

      const wx0 = c * CELL_SIZE;
      const wy0 = r * CELL_SIZE;
      const nearTransition = chunkHasTransition && isCellNearLayerTransition(wx0 + 12, wy0 + 12);

      let rim;
      if (nearTransition) {
        evalLayerBlendAt(wx0 + 12, wy0 + 12, _chunkCellBlend);
        rim = getBlendedRimPalette(_chunkCellBlend.a, _chunkCellBlend.b, _chunkCellBlend.t);
        octx.drawImage(blendedRockTex, lx, ly, CELL_SIZE, CELL_SIZE, lx, ly, CELL_SIZE, CELL_SIZE);
      } else {
        const lIdx = world.layerIdx[r * world.cols + c];
        rim = LAYER_RIM_PALETTE[lIdx] || LAYER_RIM_PALETTE[0];
        const rockTex = getLayerRockCanvas(lIdx);
        // Бесшовный кусок 24x24 из 384x384 текстуры слоя
        octx.drawImage(rockTex, lx, ly, CELL_SIZE, CELL_SIZE, lx, ly, CELL_SIZE, CELL_SIZE);
      }

      const openT = r > 0 && !world.isSolid(c, r - 1);
      const openL = !world.isSolid(c - 1, r);
      const openR = !world.isSolid(c + 1, r);
      const isEdge = openT || openB || openL || openR || r === 0;

      // Скошенные углы пещер (органичный силуэт + выразительная каменная фаска угла!)
      const bgTex = getCavernBackCanvas(isHotChunk);
      const cutSize = 8;
      if ((openT || r === 0) && openL) {
        octx.drawImage(bgTex, lx, ly, cutSize, 4, lx, ly, cutSize, 4);
        octx.drawImage(bgTex, lx, ly + 4, 4, 4, lx, ly + 4, 4, 4);
        octx.fillStyle = '#04060a';
        octx.fillRect(lx + 4, ly + 2, 4, 2);
        octx.fillRect(lx + 2, ly + 4, 4, 2);
        octx.fillStyle = rim.top;
        octx.fillRect(lx + 6, ly + 4, 4, 2);
        octx.fillRect(lx + 4, ly + 6, 4, 2);
      }
      if ((openT || r === 0) && openR) {
        octx.drawImage(bgTex, lx + CELL_SIZE - cutSize, ly, cutSize, 4, lx + CELL_SIZE - cutSize, ly, cutSize, 4);
        octx.drawImage(bgTex, lx + CELL_SIZE - 4, ly + 4, 4, 4, lx + CELL_SIZE - 4, ly + 4, 4, 4);
        octx.fillStyle = '#04060a';
        octx.fillRect(lx + CELL_SIZE - 8, ly + 2, 4, 2);
        octx.fillRect(lx + CELL_SIZE - 6, ly + 4, 4, 2);
        octx.fillStyle = rim.top;
        octx.fillRect(lx + CELL_SIZE - 10, ly + 4, 4, 2);
        octx.fillRect(lx + CELL_SIZE - 8, ly + 6, 4, 2);
      }
      if (openB && openL) {
        octx.drawImage(bgTex, lx, ly + CELL_SIZE - 4, cutSize, 4, lx, ly + CELL_SIZE - 4, cutSize, 4);
        octx.drawImage(bgTex, lx, ly + CELL_SIZE - 8, 4, 4, lx, ly + CELL_SIZE - 8, 4, 4);
        octx.fillStyle = '#04060a';
        octx.fillRect(lx + 4, ly + CELL_SIZE - 4, 4, 2);
        octx.fillRect(lx + 2, ly + CELL_SIZE - 6, 4, 2);
        octx.fillStyle = rim.side;
        octx.fillRect(lx + 6, ly + CELL_SIZE - 6, 4, 2);
        octx.fillRect(lx + 4, ly + CELL_SIZE - 8, 4, 2);
      }
      if (openB && openR) {
        octx.drawImage(bgTex, lx + CELL_SIZE - cutSize, ly + CELL_SIZE - 4, cutSize, 4, lx + CELL_SIZE - cutSize, ly + CELL_SIZE - 4, cutSize, 4);
        octx.drawImage(bgTex, lx + CELL_SIZE - 4, ly + CELL_SIZE - 8, 4, 4, lx + CELL_SIZE - 4, ly + CELL_SIZE - 8, 4, 4);
        octx.fillStyle = '#04060a';
        octx.fillRect(lx + CELL_SIZE - 8, ly + CELL_SIZE - 4, 4, 2);
        octx.fillRect(lx + CELL_SIZE - 6, ly + CELL_SIZE - 6, 4, 2);
        octx.fillStyle = rim.side;
        octx.fillRect(lx + CELL_SIZE - 10, ly + CELL_SIZE - 6, 4, 2);
        octx.fillRect(lx + CELL_SIZE - 8, ly + CELL_SIZE - 8, 4, 2);
      }

      // Чёткая 3D-фаска и контур на открытых гранях пещеры (мгновенно отделяет цельную породу от выкопанного хода!)
      const jag = (c * 17 + r * 31) & 3;
      const trimL = openL ? 6 : 0;
      const trimR = openR ? 6 : 0;
      const trimT = openT || r === 0 ? 6 : 0;
      const trimB = openB ? 6 : 0;

      if (openT || r === 0) {
        const wSpan = CELL_SIZE - trimL - trimR;
        octx.fillStyle = '#04060a';
        octx.fillRect(lx + trimL, ly, wSpan, 2);
        octx.fillStyle = rim.top;
        octx.fillRect(lx + trimL, ly + 2, wSpan, 4 + (jag === 0 ? 2 : 0));
        octx.fillStyle = rim.hi;
        octx.fillRect(lx + trimL + jag * 2, ly + 2, Math.max(4, wSpan - 6), 2);
      }
      if (openB) {
        const wSpan = CELL_SIZE - trimL - trimR;
        octx.fillStyle = '#04060a';
        octx.fillRect(lx + trimL, ly + CELL_SIZE - 2, wSpan, 2);
        octx.fillStyle = rim.bot;
        octx.fillRect(lx + trimL, ly + CELL_SIZE - 6 - (jag === 1 ? 2 : 0), wSpan, 4 + (jag === 1 ? 2 : 0));
        octx.fillStyle = rim.side;
        octx.fillRect(lx + trimL + (jag & 1) * 2, ly + CELL_SIZE - 4, Math.max(4, wSpan - 4), 2);
      }
      if (openL) {
        const hSpan = CELL_SIZE - trimT - trimB;
        octx.fillStyle = '#04060a';
        octx.fillRect(lx, ly + trimT, 2, hSpan);
        octx.fillStyle = rim.side;
        octx.fillRect(lx + 2, ly + trimT, 4 + (jag === 2 ? 2 : 0), hSpan);
        octx.fillStyle = rim.top;
        octx.fillRect(lx + 2, ly + trimT + (jag & 1) * 2, 2, Math.max(4, hSpan - 4));
      }
      if (openR) {
        const hSpan = CELL_SIZE - trimT - trimB;
        octx.fillStyle = '#04060a';
        octx.fillRect(lx + CELL_SIZE - 2, ly + trimT, 2, hSpan);
        octx.fillStyle = rim.side;
        octx.fillRect(lx + CELL_SIZE - 6 - (jag === 3 ? 2 : 0), ly + trimT, 4 + (jag === 3 ? 2 : 0), hSpan);
        octx.fillStyle = rim.top;
        octx.fillRect(lx + CELL_SIZE - 4, ly + trimT + (jag & 1) * 2, 2, Math.max(4, hSpan - 4));
      }

      // Плавное затемнение вглубь нетронутого массива породы (отделяет толщу скалы от открытых кромок стен!)
      if (!isEdge) {
        const near2 =
          !world.isSolid(c - 2, r) ||
          !world.isSolid(c + 2, r) ||
          !world.isSolid(c, r - 2) ||
          !world.isSolid(c, r + 2) ||
          !world.isSolid(c - 1, r - 1) ||
          !world.isSolid(c + 1, r - 1) ||
          !world.isSolid(c - 1, r + 1) ||
          !world.isSolid(c + 1, r + 1);
        const near3 =
          !near2 &&
          (!world.isSolid(c - 3, r) ||
            !world.isSolid(c + 3, r) ||
            !world.isSolid(c, r - 3) ||
            !world.isSolid(c, r + 3));

        octx.fillStyle = near2
          ? 'rgba(2, 3, 6, 0.34)'
          : near3
          ? 'rgba(2, 3, 6, 0.56)'
          : 'rgba(2, 3, 6, 0.72)';
        octx.fillRect(lx, ly, CELL_SIZE, CELL_SIZE);
      }

      // Усиленная оболочка рудного кармана (solid = 5): плотный тёмно-минеральный панцирь с золотистыми трещинами
      if (world.isPocketShell(c, r)) {
        octx.fillStyle = 'rgba(28, 18, 42, 0.48)';
        octx.fillRect(lx, ly, CELL_SIZE, CELL_SIZE);
        const ph = (c * 29 + r * 53) & 7;
        octx.fillStyle = ph < 3 ? 'rgba(250, 204, 21, 0.35)' : 'rgba(148, 163, 184, 0.25)';
        octx.fillRect(lx + 4 + ph, ly + 6, 8, 2);
        octx.fillRect(lx + 10, ly + 14, 6, 2);
      }
    }
  }

  world.chunkDirty[cy * world.chunkCols + cx] = 0;
  return off;
}

export function renderWorldChunks(ctx, world, camLeft, camTop, camRight, camBottom) {
  const minCx = Math.max(0, Math.floor(camLeft / CHUNK_PX));
  const maxCx = Math.min(world.chunkCols - 1, Math.floor(camRight / CHUNK_PX));
  const minCy = Math.max(0, Math.floor(camTop / CHUNK_PX));
  const maxCy = Math.min(world.chunkRows - 1, Math.floor(camBottom / CHUNK_PX));

  ctx.imageSmoothingEnabled = false;

  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      const idx = cy * world.chunkCols + cx;
      const key = `${cx}_${cy}`;
      let chunkCanvas = chunkCanvases.get(key);
      if (!chunkCanvas || world.chunkDirty[idx]) {
        chunkCanvas = rebuildChunk(world, cx, cy);
      }
      ctx.drawImage(chunkCanvas, cx * CHUNK_PX, cy * CHUNK_PX);
    }
  }

  // Лёгкая отрисовка пиксельных трещин поверх частично надбуренных клеток (без пересборки чанков!)
  if (world.damagedCells && world.damagedCells.size > 0) {
    renderDamagedCellCracks(ctx, world, camLeft, camTop, camRight, camBottom);
  }
}

function renderDamagedCellCracks(ctx, world, camLeft, camTop, camRight, camBottom) {
  const cols = world.cols;
  const hpArr = world.hp;
  const maxHpArr = world.maxHp;

  for (const idx of world.damagedCells) {
    const r = (idx / cols) | 0;
    const c = idx - r * cols;
    const wx = c * CELL_SIZE;
    const wy = r * CELL_SIZE;
    if (wx + CELL_SIZE < camLeft || wx > camRight || wy + CELL_SIZE < camTop || wy > camBottom) {
      continue;
    }
    const mHp = maxHpArr[idx];
    if (!mHp || !isFinite(mHp)) continue;
    const dmg = 1 - hpArr[idx] / mHp;
    if (dmg < 0.08) continue;

    const variant = (c * 17 + r * 31) & 3;
    ctx.fillStyle = '#030508';
    // Стадия 1: центральный разлом
    if (variant & 1) {
      ctx.fillRect(wx + 6, wy + 10, 6, 2);
      ctx.fillRect(wx + 10, wy + 12, 6, 2);
    } else {
      ctx.fillRect(wx + 10, wy + 6, 2, 6);
      ctx.fillRect(wx + 12, wy + 10, 2, 6);
    }
    // Стадия 2: ветвящаяся трещина
    if (dmg > 0.38) {
      ctx.fillRect(wx + 4, wy + 6, 4, 2);
      ctx.fillRect(wx + 14, wy + 16, 6, 2);
      ctx.fillStyle = 'rgba(255, 232, 185, 0.18)';
      ctx.fillRect(wx + 10, wy + 8, 4, 2);
    }
    // Стадия 3: порода на грани раскола
    if (dmg > 0.68) {
      ctx.fillStyle = '#030508';
      ctx.fillRect(wx + 16, wy + 4, 4, 2);
      ctx.fillRect(wx + 14, wy + 6, 2, 4);
      ctx.fillRect(wx + 6, wy + 16, 4, 2);
      ctx.fillStyle = 'rgba(255, 210, 140, 0.25)';
      ctx.fillRect(wx + 6, wy + 14, 4, 2);
    }
  }
}

// ============================================================================
// 6. РУДЫ В ЕДИНОМ HI-BIT СТИЛЕ, ЛАКОНИЧНО ВПИСАННЫЕ В ПОРОДУ
// ============================================================================
export function renderOres(ctx, world, camLeft, camTop, camRight, camBottom) {
  const minCx = Math.max(0, Math.floor((camLeft - 80) / CHUNK_PX));
  const maxCx = Math.min(world.chunkCols - 1, Math.floor((camRight + 80) / CHUNK_PX));
  const minCy = Math.max(0, Math.floor((camTop - 80) / CHUNK_PX));
  const maxCy = Math.min(world.chunkRows - 1, Math.floor((camBottom + 80) / CHUNK_PX));

  const now = performance.now();
  const glowingQueue = [];
  const rev = world.terrainRevision;

  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      const list = world.getOresInChunk(cx, cy);
      for (const dep of list) {
        if (dep.collected) continue;
        if (dep.x < camLeft - 70 || dep.x > camRight + 70 || dep.y < camTop - 70 || dep.y > camBottom + 70) {
          continue;
        }

        if (dep._exposedRev !== rev) {
          dep._exposed = world.isNearAir(dep.x, dep.y, 2);
          dep._exposedRev = rev;
        }
        const exposed = dep._exposed;
        drawOreDeposit(ctx, dep, exposed, now);

        const shouldGlow =
          dep.isCapsule ||
          dep.isGeode ||
          dep.inPocket ||
          (exposed &&
            (dep.oreId === 'corenite' ||
              dep.oreId === 'diamond' ||
              dep.oreId === 'ruby' ||
              dep.oreId === 'gold'));
        if (shouldGlow) {
          glowingQueue.push(dep);
        }
      }
    }
  }

  // Мягкое рассеянное цветное свечение самоцветов, жеод, ядронита и капсул на скале (на кэшированных спрайтах)
  if (glowingQueue.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const dep of glowingQueue) {
      const pulse = 0.8 + 0.2 * Math.sin(now * 0.0055 + dep.seed * 25);
      let radius = dep.isCapsule
        ? 78
        : dep.oreId === 'corenite'
        ? 88
        : dep.oreId === 'diamond'
        ? 76
        : dep.oreId === 'ruby'
        ? 68
        : 52;
      if (dep.isGeode) radius = Math.round(radius * 1.35);

      let glowKey = 'ore_glow_gold';
      let rgb0 = '250, 204, 21';
      let rgbMid = '217, 119, 6';
      let baseA = 0.22;
      if (dep.isCapsule) {
        glowKey = 'ore_glow_capsule';
        rgb0 = '56, 232, 248';
        rgbMid = '14, 165, 233';
        baseA = 0.34;
      } else if (dep.oreId === 'corenite') {
        glowKey = 'ore_glow_corenite';
        rgb0 = '255, 160, 45';
        rgbMid = '234, 88, 12';
        baseA = 0.38;
      } else if (dep.oreId === 'diamond') {
        glowKey = 'ore_glow_diamond';
        rgb0 = '56, 189, 248';
        rgbMid = '14, 165, 233';
        baseA = 0.3;
      } else if (dep.oreId === 'ruby') {
        glowKey = 'ore_glow_ruby';
        rgb0 = '244, 63, 94';
        rgbMid = '190, 18, 60';
        baseA = 0.3;
      }
      const spr = getRadialGlowSprite(glowKey, rgb0, 1, rgbMid, 0.35, 0.5, 0.05);
      const alpha = (baseA + (dep.isGeode ? 0.1 : 0)) * pulse;
      drawRadialGlow(ctx, spr, dep.x, dep.y, radius, alpha);
    }
    ctx.restore();
  }
}

function drawAncientCapsule(ctx, dep, now) {
  const activeDrill = dep.lastHitTime && now - dep.lastHitTime < 140;
  const jx = activeDrill ? Math.sin(now * 0.09 + dep.id) * 2.2 : 0;
  const jy = activeDrill ? Math.cos(now * 0.11 + dep.id) * 1.8 : 0;
  const pulse = 0.55 + 0.45 * Math.sin(now * 0.007 + dep.seed * 10);

  ctx.save();
  ctx.translate(Math.round(dep.x + jx), Math.round(dep.y + jy));
  ctx.imageSmoothingEnabled = false;

  // Тень под капсулой
  ctx.fillStyle = 'rgba(4, 6, 12, 0.72)';
  ctx.beginPath();
  ctx.ellipse(0, 22, 26, 8, 0, 0, Math.PI * 2);
  ctx.fill();

  // Металлический корпус древней капсулы (Hi-Bit пиксель-арт)
  ctx.fillStyle = '#07090e';
  ctx.fillRect(-18, -22, 36, 42);
  ctx.fillStyle = '#334155';
  ctx.fillRect(-16, -20, 32, 38);
  ctx.fillStyle = '#475569';
  ctx.fillRect(-14, -18, 12, 34);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(6, -18, 10, 34);

  // Золотые ободы и заклёпки
  ctx.fillStyle = '#d97706';
  ctx.fillRect(-16, -14, 32, 4);
  ctx.fillRect(-16, 8, 32, 4);
  ctx.fillStyle = '#fde68a';
  ctx.fillRect(-14, -14, 10, 2);
  ctx.fillRect(-14, 8, 10, 2);

  // Пульсирующий энергетический иллюминатор в центре
  ctx.fillStyle = '#0c4a6e';
  ctx.fillRect(-8, -7, 16, 12);
  ctx.fillStyle = pulse > 0.65 ? '#67e8f9' : '#0ea5e9';
  ctx.fillRect(-6, -5, 12, 8);
  ctx.fillStyle = '#ecfeff';
  ctx.fillRect(-4, -3, 4, 4);

  ctx.restore();

  // Прогресс-бар вскрытия капсулы
  if (dep.maxHp > 0 && dep.hp < dep.maxHp) {
    const frac = Math.max(0, Math.min(1, 1 - dep.hp / dep.maxHp));
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    const barW = 46;
    const barH = 7;
    const bx = Math.round(dep.x - barW / 2);
    const by = Math.round(dep.y + 28);
    ctx.fillStyle = '#07090f';
    ctx.fillRect(bx - 2, by - 2, barW + 4, barH + 4);
    ctx.fillStyle = '#1b2232';
    ctx.fillRect(bx, by, barW, barH);
    const fillW = Math.max(2, Math.round(barW * frac));
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(bx, by, fillW, barH);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(bx, by, fillW, 2);
    ctx.restore();
  }
}

function drawOreDeposit(ctx, dep, exposed, now) {
  if (dep.isCapsule) {
    drawAncientCapsule(ctx, dep, now);
    return;
  }

  const ore = ORES[dep.oreId];
  const img = getSprite(`ore_${dep.oreId}`);
  if (!img) {
    ctx.fillStyle = ore ? ore.color : '#fde047';
    ctx.fillRect(dep.x - 14, dep.y - 14, 28, 28);
    return;
  }

  const activeDrill = dep.lastHitTime && now - dep.lastHitTime < 140;
  const jitterX = activeDrill ? (Math.sin(now * 0.085 + dep.id) * 2.2) : 0;
  const jitterY = activeDrill ? (Math.cos(now * 0.11 + dep.id) * 1.8) : 0;

  ctx.save();
  ctx.translate(dep.x + jitterX, dep.y + jitterY);
  ctx.imageSmoothingEnabled = false;

  // Мягкая каменная лунка-врезка (кэшированный радиальный спрайт вместо createRadialGradient на каждой руде)
  const sockR = (dep.variant === 1 ? 36 : 30) * dep.scale;
  const sockSpr = getRadialGlowSprite('ore_socket_dark', '4, 6, 11', 0.72, '6, 9, 15', 0.36, 0.65, 0.25);
  ctx.save();
  ctx.translate(0, 2);
  ctx.rotate(dep.angle * 0.5);
  ctx.drawImage(sockSpr, -sockR, -sockR * 0.78, sockR * 2, sockR * 1.56);
  ctx.restore();

  // Рисуем руды полностью непрозрачными (globalAlpha = 1), чтобы порода и 3D-свет под ними не просвечивали!
  // Естественное затемнение вне луча фары обеспечивает пасс подземного сумрака.
  ctx.globalAlpha = 1;

  // Все 3 варианта каждой руды собраны из ОДНОГО Hi-Bit спрайта — 100% единый стиль, разные живые силуэты!
  if (dep.variant === 1) {
    // Вариант 1: Вытянутая диагональная россыпь-жила из 2–3 разномасштабных фрагментов того же спрайта
    ctx.rotate(dep.angle * 1.15);
    const pieces = [
      { ox: -15, oy: 4, w: 30, rot: -0.25, flip: dep.flipX },
      { ox: 0, oy: 0, w: 38, rot: 0.08, flip: -dep.flipX },
      { ox: 15, oy: -4, w: 26, rot: 0.3, flip: dep.flipX },
    ];
    for (const p of pieces) {
      const dw = Math.round(p.w * dep.scale);
      const dh = Math.round((img.height / img.width) * dw);
      ctx.save();
      ctx.translate(p.ox * dep.scale, p.oy * dep.scale);
      ctx.rotate(p.rot);
      ctx.scale(p.flip, 1);
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
  } else if (dep.variant === 2) {
    // Вариант 2: Сдвоенная асимметричная друза / скопление
    const w1 = Math.round(42 * dep.scale);
    const h1 = Math.round((img.height / img.width) * w1);
    ctx.save();
    ctx.translate(-8 * dep.flipX * dep.scale, 2);
    ctx.rotate(-0.18 * dep.flipX);
    ctx.scale(dep.flipX, 1);
    ctx.drawImage(img, -w1 / 2, -h1 / 2, w1, h1);
    ctx.restore();

    const w2 = Math.round(31 * dep.scale);
    const h2 = Math.round((img.height / img.width) * w2);
    ctx.save();
    ctx.translate(11 * dep.flipX * dep.scale, -3);
    ctx.rotate(0.24 * dep.flipX);
    ctx.scale(-dep.flipX, 1);
    ctx.drawImage(img, -w2 / 2, -h2 / 2, w2, h2);
    ctx.restore();
  } else {
    // Вариант 0: Компактный цельный кластер под естественным углом
    ctx.rotate(dep.angle * 0.85);
    ctx.scale(dep.flipX, 1);
    const drawW = Math.round(48 * dep.scale);
    const drawH = Math.round((img.height / img.width) * drawW);
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  }

  // Золотой ободок-бейдж для гигантской жеоды (даёт сразу 3–4 руды!)
  if (dep.isGeode) {
    ctx.save();
    const gPulse = 0.72 + 0.28 * Math.sin(now * 0.008 + dep.seed * 15);
    ctx.strokeStyle = `rgba(253, 224, 71, ${(0.58 * gPulse).toFixed(2)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 34, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Тонкий пиксельный блик на открытых рудах (и лёгкий графитовый отблеск на угле для читаемости!)
  if (exposed) {
    const blink = Math.sin(now * 0.007 + dep.seed * 41);
    if (blink > (dep.oreId === 'coal' ? 0.78 : 0.65)) {
      const sx = Math.round((dep.seed - 0.5) * 20);
      const sy = Math.round(-6 + ((dep.seed * 13) % 1) * 12);
      ctx.fillStyle = dep.oreId === 'coal' ? 'rgba(203, 213, 225, 0.75)' : '#ffffff';
      ctx.fillRect(sx - 1, sy - 4, 2, 8);
      ctx.fillRect(sx - 4, sy - 1, 8, 2);
    }
  }

  // Индикатор прогресса высверливания жилы (появляется, как только бур начал её пилить)
  if (dep.maxHp > 0 && dep.hp < dep.maxHp) {
    const frac = Math.max(0, Math.min(1, 1 - dep.hp / dep.maxHp));
    ctx.restore();
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    const barW = 42;
    const barH = 7;
    const bx = Math.round(dep.x - barW / 2);
    const by = Math.round(dep.y + 24);
    ctx.fillStyle = '#07090f';
    ctx.fillRect(bx - 2, by - 2, barW + 4, barH + 4);
    ctx.fillStyle = '#1b2232';
    ctx.fillRect(bx, by, barW, barH);
    const fillW = Math.max(2, Math.round(barW * frac));
    ctx.fillStyle = ore.glow || '#fde047';
    ctx.fillRect(bx, by, fillW, barH);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(bx, by, fillW, 2);
    ctx.restore();
    return;
  }

  ctx.restore();
}

// ============================================================================
// 7. ТЯЖЁЛЫЙ БУР С ПРОМЫШЛЕННЫМИ 3D-ФАРАМИ И ПОДСВЕТКОЙ ШНЕКА
// ============================================================================
export function renderDrill(ctx, drill, lightPower = 0) {
  const now = performance.now();
  const facingLeft = Math.cos(drill.angle) < -0.05;

  ctx.save();
  ctx.translate(drill.x, drill.y);
  ctx.rotate(drill.angle);
  if (facingLeft) {
    ctx.scale(1, -1);
  }

  const spinIntensity = Math.min(1, (drill.bitSpinVel || 0) / 5.5);
  const vibX = drill.isDrilling ? Math.round(Math.sin(now * 0.085) * 2) : 0;
  const vibY = drill.isDrilling ? Math.round(Math.cos(now * 0.115) * 1.5) : 0;

  const img = getSprite('drill');
  const drawW = 196;
  const drawH = 91;
  const ox = -104 + vibX;
  const oy = -48 + vibY;

  if (img) {
    ctx.imageSmoothingEnabled = false;
    const animFrame = drillAnimator.getAnimatedFrame(img, drill);
    ctx.drawImage(animFrame || img, ox, oy, drawW, drawH);

    // Мягкий динамический отблеск от фары и скоростные полосы вращения на витках шнека (только когда бур реально крутится!)
    if (spinIntensity > 0.06) {
      const phase = ((drill.bitSpin || 0) % 1 + 1) % 1;
      const glintAlpha = (0.18 + lightPower * 0.24) * spinIntensity;
      ctx.fillStyle = lightPower > 0.1
        ? `rgba(255, 244, 210, ${glintAlpha.toFixed(3)})`
        : `rgba(232, 236, 242, ${(0.26 * spinIntensity).toFixed(3)})`;
      for (let i = 0; i < 4; i++) {
        const u = (i + phase) / 4;
        const bx = ox + 132 + u * 54;
        const halfH = Math.max(2, (1 - u * 0.78) * 16);
        if (bx < ox + drawW - 6) {
          ctx.fillRect(Math.round(bx), Math.round(oy + 57 - halfH * 0.85), 2, Math.max(3, Math.round(halfH * 0.9)));
        }
      }
    }
  } else {
    ctx.fillStyle = '#bd6a24';
    ctx.fillRect(-48, -28, 72, 56);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(24, -18, 44, 36);
  }

  // --- ФИЗИЧЕСКИЙ КОРПУС ПРОМЫШЛЕННЫХ ФАР НА БУРЕ (ВЫКЛ НА ПОВЕРХНОСТИ / ВКЛ ПОД ЗЕМЛЁЙ) ---
  // 1. Основная 3D-фара на переднем козырьке кабины (16..24, -26..-16)
  const hx = 14 + vibX;
  const hy = -25 + vibY;
  ctx.fillStyle = '#090b10';
  ctx.fillRect(hx - 2, hy - 1, 10, 10);
  ctx.fillStyle = '#3f444f';
  ctx.fillRect(hx - 1, hy, 8, 8);
  ctx.fillStyle = '#6b7280';
  ctx.fillRect(hx, hy, 6, 2);
  // Стекло линзы основной фары
  if (lightPower > 0.05) {
    ctx.fillStyle = '#fde047';
    ctx.fillRect(hx + 5, hy + 1, 3, 6);
    ctx.fillStyle = '#fffbeb';
    ctx.fillRect(hx + 6, hy + 2, 2, 4);
  } else {
    ctx.fillStyle = '#273142';
    ctx.fillRect(hx + 5, hy + 1, 3, 6);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(hx + 6, hy + 2, 1, 2);
  }

  // 2. Вспомогательная рабочая фара на переднем бампере (18..24, -6..2)
  const sx = 17 + vibX;
  const sy = -5 + vibY;
  ctx.fillStyle = '#090b10';
  ctx.fillRect(sx - 1, sy - 1, 8, 7);
  ctx.fillStyle = '#474c57';
  ctx.fillRect(sx, sy, 6, 5);
  if (lightPower > 0.05) {
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(sx + 4, sy + 1, 2, 3);
  } else {
    ctx.fillStyle = '#273142';
    ctx.fillRect(sx + 4, sy + 1, 2, 3);
  }

  // --- ЛОКАЛЬНЫЕ ОГНИ НА КОРПУСЕ БУРА ---
  ctx.globalCompositeOperation = 'lighter';

  // Тёплый 3D-рефлекс от включённой фары вдоль верхней кромки вращающегося титанового шнека
  if (lightPower > 0.05) {
    const augerRim = ctx.createLinearGradient(ox + 122, oy + 42, ox + drawW, oy + 62);
    augerRim.addColorStop(0, `rgba(255, 245, 200, ${(0.34 * lightPower).toFixed(3)})`);
    augerRim.addColorStop(0.55, `rgba(255, 224, 150, ${(0.18 * lightPower).toFixed(3)})`);
    augerRim.addColorStop(1, 'rgba(255, 210, 120, 0)');
    ctx.fillStyle = augerRim;
    ctx.beginPath();
    ctx.moveTo(ox + 122, oy + 40);
    ctx.lineTo(ox + drawW - 2, oy + 59);
    ctx.lineTo(ox + drawW - 6, oy + 66);
    ctx.lineTo(ox + 122, oy + 54);
    ctx.closePath();
    ctx.fill();
  }

  // Тёплое свечение из кабины пилота
  const cabSpr = getRadialGlowSprite('drill_cab', '255, 190, 90', 0.38, '249, 115, 22', 0.14, 0.5, 0.05);
  drawRadialGlow(ctx, cabSpr, ox + 106, oy + 26, 36, 1);

  // Мигающий оранжевый маячок на крыше кабины
  const beaconPulse = 0.55 + 0.45 * Math.sin(now * 0.011);
  const beaconSpr = getRadialGlowSprite('drill_beacon', '255, 250, 200', 0.88, '251, 146, 60', 0.38, 0.4, 0.04);
  drawRadialGlow(ctx, beaconSpr, ox + 103, oy + 8, 28, beaconPulse);

  // Раскалённая вспышка трения у острия шнека и жар выхлопа при бурении
  if (drill.exhaustHeat > 0.05) {
    const heat = drill.exhaustHeat;
    const exhSpr = getRadialGlowSprite('drill_exhaust', '255, 185, 85', 0.52, '234, 88, 12', 0.22, 0.5, 0.06);
    drawRadialGlow(ctx, exhSpr, ox + 43, oy + 2, 15, heat);
    drawRadialGlow(ctx, exhSpr, ox + 56, oy + 2, 15, heat);
  }

  if (drill.isDrilling) {
    const tipX = ox + drawW - 2;
    const tipY = oy + 57;
    const hotFlash = 0.8 + Math.random() * 0.2;
    const tipSpr = getRadialGlowSprite('drill_tip', '255, 255, 230', 0.92, '251, 146, 60', 0.48, 0.34, 0.04);
    drawRadialGlow(ctx, tipSpr, tipX, tipY, 64, hotFlash);
  }

  if (drill.turboActive) {
    const tPulse = 0.75 + 0.25 * Math.sin(now * 0.018);
    const turboSpr = getRadialGlowSprite('drill_turbo', '254, 240, 138', 0.36, '245, 158, 11', 0.22, 0.45, 0.12);
    drawRadialGlow(ctx, turboSpr, 0, 0, 96, tPulse);
  }

  ctx.restore();
}

// Рендер активных предметов в мире: тикающие заряды Динамита C4 и летящие Дроны-доставщики
export function renderWorldEntities(ctx, dynamites, drones, now = performance.now()) {
  if ((!dynamites || dynamites.length === 0) && (!drones || drones.length === 0)) return;

  ctx.save();
  ctx.imageSmoothingEnabled = false;

  // 1. Заряды Динамита C4 (поддержка полёта по дуге в выбранную область + таймер взрыва)
  for (const bomb of dynamites || []) {
    const isFlying = bomb.flyTime > 0 && bomb.flyElapsed < bomb.flyTime;
    const progress = isFlying ? 0 : 1 - Math.max(0, bomb.timer / bomb.fuse);
    const blinkFreq = 6 + progress * 24;
    const ledOn = Math.sin(now * 0.001 * blinkFreq * Math.PI * 2) > 0;
    const tx = bomb.targetX ?? bomb.x;
    const ty = bomb.targetY ?? bomb.y;

    ctx.save();
    // Контур радиуса взрыва вокруг целевой точки
    ctx.strokeStyle = ledOn ? 'rgba(239, 68, 68, 0.78)' : 'rgba(251, 146, 60, 0.36)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.arc(tx, ty, bomb.radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Тёплое предупреждающее свечение
    const bg = ctx.createRadialGradient(tx, ty, 4, tx, ty, bomb.radius * 0.7);
    bg.addColorStop(0, ledOn ? 'rgba(239, 68, 68, 0.34)' : 'rgba(251, 146, 60, 0.14)');
    bg.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(tx, ty, bomb.radius * 0.7, 0, Math.PI * 2);
    ctx.fill();

    // Пиксельный блок Динамита C4 (с параболической дугой и вращением при броске)
    const bx = Math.round(bomb.x);
    const by = Math.round(bomb.y + (bomb.arcY || 0));
    ctx.translate(bx, by);
    if (isFlying) {
      const flyT = bomb.flyElapsed / bomb.flyTime;
      ctx.rotate(flyT * Math.PI * 2.5);
    }
    ctx.fillStyle = '#07090e';
    ctx.fillRect(-12, -10, 24, 20);
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(-10, -8, 20, 16);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-8, -6, 4, 12);
    ctx.fillRect(-2, -6, 4, 12);
    ctx.fillRect(4, -6, 4, 12);
    // Стальной хомут и таймер-диод
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(-10, -2, 20, 5);
    ctx.fillStyle = ledOn ? '#fef08a' : '#7f1d1d';
    ctx.fillRect(-3, -1, 6, 3);
    ctx.restore();
  }

  // 2. Летящие Дроны-доставщики руды
  for (const d of drones || []) {
    const dx = Math.round(d.x);
    const dy = Math.round(d.y);
    const propShift = ((now >> 5) & 1) ? 4 : -4;

    ctx.save();
    // Реактивные струи снизу
    ctx.globalCompositeOperation = 'lighter';
    const jet = ctx.createRadialGradient(dx, dy + 14, 2, dx, dy + 22, 28);
    jet.addColorStop(0, 'rgba(103, 232, 249, 0.85)');
    jet.addColorStop(0.5, 'rgba(14, 165, 233, 0.35)');
    jet.addColorStop(1, 'rgba(14, 165, 233, 0)');
    ctx.fillStyle = jet;
    ctx.beginPath();
    ctx.arc(dx, dy + 18, 28, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Корпус промышленного дрона + контейнер с рудой снизу
    ctx.fillStyle = '#07090e';
    ctx.fillRect(dx - 18, dy - 10, 36, 14);
    ctx.fillStyle = '#334155';
    ctx.fillRect(dx - 16, dy - 8, 32, 10);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(dx - 12, dy - 6, 24, 4);
    // Мигающий синий глаз-сенсор
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(dx - 4, dy - 4, 8, 4);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(dx - 2, dy - 4, 4, 2);
    // Вращающиеся винты по бокам
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(dx - 22 + propShift, dy - 12, 12, 2);
    ctx.fillRect(dx + 10 - propShift, dy - 12, 12, 2);
    // Подвесной ящик с рудой
    ctx.fillStyle = '#07090e';
    ctx.fillRect(dx - 10, dy + 4, 20, 12);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(dx - 8, dy + 6, 16, 8);
    ctx.fillStyle = '#fde68a';
    ctx.fillRect(dx - 6, dy + 7, 12, 2);
  }

  ctx.restore();
}

// Рендер прицела броска Динамита C4 по области
export function renderDynamiteAim(ctx, drill, aimX, aimY, maxRange, blastRadius, now = performance.now()) {
  const pulse = 0.55 + Math.sin(now * 0.008) * 0.2;

  ctx.save();
  // 1. Максимальная дальность броска вокруг бура
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.22)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 8]);
  ctx.beginPath();
  ctx.arc(drill.x, drill.y, maxRange, 0, Math.PI * 2);
  ctx.stroke();

  // 2. Дуга траектории броска
  const midX = (drill.x + aimX) * 0.5;
  const midY = (drill.y + aimY) * 0.5 - 32;
  ctx.strokeStyle = 'rgba(251, 146, 60, 0.85)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(drill.x, drill.y);
  ctx.quadraticCurveTo(midX, midY, aimX, aimY);
  ctx.stroke();
  ctx.setLineDash([]);

  // 3. Зона поражения в целевой точке
  const grad = ctx.createRadialGradient(aimX, aimY, 8, aimX, aimY, blastRadius);
  grad.addColorStop(0, `rgba(239, 68, 68, ${(0.28 * pulse).toFixed(3)})`);
  grad.addColorStop(0.75, `rgba(249, 115, 22, ${(0.18 * pulse).toFixed(3)})`);
  grad.addColorStop(1, 'rgba(239, 68, 68, 0.04)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(aimX, aimY, blastRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = `rgba(248, 113, 113, ${(0.65 + pulse * 0.35).toFixed(3)})`;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([10, 6]);
  ctx.beginPath();
  ctx.arc(aimX, aimY, blastRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // 4. Пиксельный перекрестие в центре цели
  const ax = Math.round(aimX);
  const ay = Math.round(aimY);
  ctx.fillStyle = '#07090e';
  ctx.fillRect(ax - 13, ay - 2, 26, 4);
  ctx.fillRect(ax - 2, ay - 13, 4, 26);
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(ax - 11, ay - 1, 22, 2);
  ctx.fillRect(ax - 1, ay - 11, 2, 22);
  ctx.restore();
}

let cachedVignetteGrad = null;
let cachedVignetteW = 0;
let cachedVignetteH = 0;

export function renderUndergroundAtmosphere(ctx, w, h, drillY) {
  if (drillY <= 40) return;
  const depthFade = Math.min(1, (drillY - 40) / 260);
  if (!cachedVignetteGrad || cachedVignetteW !== w || cachedVignetteH !== h) {
    cachedVignetteW = w;
    cachedVignetteH = h;
    cachedVignetteGrad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.3,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.74
    );
    cachedVignetteGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    cachedVignetteGrad.addColorStop(1, 'rgba(3, 5, 11, 0.38)');
  }
  ctx.save();
  ctx.globalAlpha = depthFade;
  ctx.fillStyle = cachedVignetteGrad;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
