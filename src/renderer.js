import {
  TILE_SIZE,
  CELL_SIZE,
  CHUNK_CELLS,
  WORLD_COLS,
  LAYERS,
  ORES,
} from './config.js';
import { getSprite } from './sprites.js';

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

// Мягкий рассеянный объёмный луч света (цепочка плавных радиальных градиентов без резких треугольных границ!)
function drawSoftVolumetricBeam(ctx, x0, y0, x1, y1, rStart, rEnd, rgbStr, intensity, steps = 11) {
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const px = x0 + (x1 - x0) * t;
    const py = y0 + (y1 - y0) * t;
    const rad = rStart + (rEnd - rStart) * Math.pow(t, 0.92);
    // Плавное затухание интенсивности от источника к краю
    const falloff = Math.pow(1 - t * 0.82, 1.35);
    const alpha = intensity * falloff;

    const g = ctx.createRadialGradient(px, py, rad * 0.08, px, py, rad);
    g.addColorStop(0, `rgba(${rgbStr}, ${alpha.toFixed(4)})`);
    g.addColorStop(0.45, `rgba(${rgbStr}, ${(alpha * 0.42).toFixed(4)})`);
    g.addColorStop(1, `rgba(${rgbStr}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ============================================================================
// 1. БЕСШОВНАЯ ВОРОНОГО-ТЕКСТУРА ЦЕЛЬНОЙ СКАЛЬНОЙ ПОРОДЫ + 3D-КАРТЫ НОРМАЛЕЙ (384x384 px на слой)
// ============================================================================
const layerRockCache = new Map();
const layerNormalCache = new Map();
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
    cBase = isHotBg ? [10, 4, 6] : [4, 5, 9];
    cAcc = isHotBg ? [5, 2, 3] : [2, 3, 5];
    cSpec = isHotBg ? [16, 6, 9] : [7, 9, 14];
    cVein = isHotBg ? [26, 9, 10] : [9, 12, 18];
    cFleck = cSpec;
    cCrack = isHotBg ? [3, 1, 2] : [1, 2, 4];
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
  return { canvas: off, normals: { size: S, data: normalData } };
}

function getLayerRockCanvas(lIdx) {
  if (layerRockCache.has(lIdx)) return layerRockCache.get(lIdx);
  const { canvas, normals } = createVoronoiRockData(LAYERS[lIdx], false, false);
  layerRockCache.set(lIdx, canvas);
  layerNormalCache.set(lIdx, normals);
  return canvas;
}

export function getLayerNormalMap(lIdx) {
  if (layerNormalCache.has(lIdx)) return layerNormalCache.get(lIdx);
  getLayerRockCanvas(lIdx);
  return layerNormalCache.get(lIdx);
}

function getCavernBackCanvas(isHot) {
  if (isHot) {
    if (!cavernBackHot) {
      const { canvas, normals } = createVoronoiRockData(LAYERS[5], true, true);
      cavernBackHot = canvas;
      cavernNormalMapHot = normals;
    }
    return cavernBackHot;
  }
  if (!cavernBackNormal) {
    const { canvas, normals } = createVoronoiRockData(LAYERS[0], true, false);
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

// ============================================================================
// 4. ПОВЕРХНОСТЬ: КРУПНЫЕ ГОРЫ, КОМПЛЕКСЫ И МЯГКИЙ РАССЕЯННЫЙ СВЕТ
// ============================================================================
export function renderSurface(ctx, spawnX, camCenterX) {
  const worldWidth = WORLD_COLS * TILE_SIZE;
  const now = performance.now();

  ctx.imageSmoothingEnabled = false;

  // 1. Бесшовная широкая панорама гор и хвойного леса (ещё чуть выше, чтобы ближние ели и пики были максимально выразительными!)
  const bgMt = getSprite('bg_mountains_forest');
  if (bgMt) {
    const srcH = Math.round(bgMt.height * 0.99);
    const drawH = 680;
    const drawW = Math.round((bgMt.width / srcH) * drawH); // ~2395 px на цикл — полностью бесшовно!
    const parallaxOffset = Math.floor((camCenterX - spawnX) * 0.88);
    const centerAnchor = Math.round(spawnX - drawW * 0.5) + parallaxOffset;

    const minTile = Math.floor((camCenterX - 2800 - centerAnchor) / drawW);
    const maxTile = Math.ceil((camCenterX + 2800 - centerAnchor) / drawW);
    for (let k = minTile; k <= maxTile; k++) {
      const tx = centerAnchor + k * drawW;
      ctx.drawImage(bgMt, 0, 0, bgMt.width, srcH, tx, -drawH - 4, drawW, drawH);
    }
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

  // 3. Каменистая поверхность астероида (кроме проёма ствола шахты)
  const leftGap = spawnX - TILE_SIZE;
  const rightGap = spawnX + TILE_SIZE;
  ctx.fillStyle = '#12161f';
  ctx.fillRect(0, -14, leftGap, 16);
  ctx.fillRect(rightGap, -14, worldWidth - rightGap, 16);
  ctx.fillStyle = '#2b3445';
  ctx.fillRect(0, -14, leftGap, 4);
  ctx.fillRect(rightGap, -14, worldWidth - rightGap, 4);
  ctx.fillStyle = '#4c5b75';
  ctx.fillRect(0, -14, leftGap, 2);
  ctx.fillRect(rightGap, -14, worldWidth - rightGap, 2);

  for (let x = 20; x < worldWidth; x += 38) {
    if (Math.abs(x - spawnX) < TILE_SIZE * 1.25) continue;
    const gx = Math.floor(x / PX) * PX;
    const hRock = 2 + (x % 3);
    pxRect(ctx, gx, -14, 0, -hRock, 5 + (x % 6), hRock, '#1c222e');
    pxRect(ctx, gx, -14, 1, -hRock, 3 + (x % 4), 1, '#586882');
  }

  const domeW = 480;
  const domeH = 253;
  const domeX = Math.round(spawnX - 690);
  const fuelW = 410;
  const fuelH = 203;
  const fuelX = Math.round(spawnX + 205);
  const gantryW = 312;
  const gantryH = 264;
  const gantryX = Math.round(spawnX - gantryW / 2);

  // Верхние бетонные плиты, бесшовно переходящие в подземный фундамент
  drawConcretePad(ctx, domeX - 24, 0, domeW + 48);
  drawConcretePad(ctx, fuelX - 18, 0, fuelW + 36);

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
    ctx.drawImage(headImg, gantryX, -gantryH - 4, gantryW, gantryH);

    // 2 реальных промышленных плафона-прожектора под верхней балкой копра
    drawCanopyLampFixture(ctx, spawnX - 54, -gantryH + 62);
    drawCanopyLampFixture(ctx, spawnX + 54, -gantryH + 62);

    // Витые пиксельные стальные тросы лифта (в едином стиле со спрайтом копра!)
    for (let cy = -44; cy < 168; cy += 4) {
      const alt = (cy / 4) % 2 === 0;
      ctx.fillStyle = '#090a0d';
      ctx.fillRect(spawnX - 9, cy, 5, 4);
      ctx.fillRect(spawnX + 4, cy, 5, 4);
      ctx.fillStyle = alt ? '#6b7280' : '#3f4552';
      ctx.fillRect(spawnX - 8, cy, 3, 2);
      ctx.fillRect(spawnX + 5, cy, 3, 2);
      ctx.fillStyle = alt ? '#3f4552' : '#9ca3af';
      ctx.fillRect(spawnX - 8, cy + 2, 3, 2);
      ctx.fillRect(spawnX + 5, cy + 2, 3, 2);
    }
  }

  // Таблички на фундаменте под зданиями
  drawIndustrialSign(ctx, domeX + domeW * 0.52, 22, 'БАЗА • АПГРЕЙДЫ', '#fbbf24');
  drawIndustrialSign(ctx, fuelX + fuelW * 0.52, 22, 'ЗАПРАВКА', '#f87171');

  // --- МЯГКИЙ, РЕАЛЬНО РАССЕЯННЫЙ ПАСС ОСВЕЩЕНИЯ ---
  renderSurfaceLighting(ctx, spawnX, domeX, domeW, domeH, gantryX, gantryW, gantryH, fuelX, fuelW, fuelH, now);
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

function renderSurfaceLighting(ctx, spawnX, domeX, domeW, domeH, gantryX, gantryW, gantryH, fuelX, fuelW, fuelH, now) {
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

  // Тёплые маячки сверху копра
  const gPulse = 0.65 + 0.35 * Math.sin(now * 0.008);
  const beacons = [
    [gantryX + gantryW * 0.095, -gantryH + 6],
    [gantryX + gantryW * 0.905, -gantryH + 6],
  ];
  for (const [bx, by] of beacons) {
    const bg = ctx.createRadialGradient(bx, by, 2, bx, by, 38);
    bg.addColorStop(0, `rgba(255, 245, 200, ${(0.88 * gPulse).toFixed(3)})`);
    bg.addColorStop(0.35, `rgba(251, 146, 60, ${(0.38 * gPulse).toFixed(3)})`);
    bg.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(bx, by, 38, 0, Math.PI * 2);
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
  ctx.fillStyle = '#11141c';
  ctx.fillRect(x, groundY - 8, width, 10);
  ctx.fillStyle = '#3c3e45';
  ctx.fillRect(x + 2, groundY - 8, width - 4, 3);
  ctx.fillStyle = '#57575e';
  ctx.fillRect(x + 2, groundY - 8, width - 4, 1);
  ctx.fillStyle = '#1b1d24';
  for (let px = x + 28; px < x + width - 16; px += 48) {
    ctx.fillRect(px, groundY - 8, 2, 8);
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
  const isHotChunk = baseR > 145 * 4;

  // 1. Бесшовная тёмная задняя стенка выкопанной пещеры
  octx.drawImage(getCavernBackCanvas(isHotChunk), 0, 0);

  // 2. Промышленный ствол лифта под копром (в 100% едином стиле с верхним копром!)
  const centerCell = Math.floor(world.cols / 2);
  if (baseR < 10) {
    for (let lr = 0; lr < CHUNK_CELLS; lr++) {
      const r = baseR + lr;
      if (r >= 9) break;
      for (let lc = 0; lc < CHUNK_CELLS; lc++) {
        const c = baseC + lc;
        if (c >= centerCell - 4 && c < centerCell + 4 && !world.isSolid(c, r)) {
          drawShaftCell(octx, lc * CELL_SIZE, lr * CELL_SIZE, c, r, centerCell);
        }
      }
    }
  }

  // 3. Цельная скальная порода и фундамент по микро-клеткам 24x24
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

      const lIdx = world.layerIdx[r * world.cols + c];
      const layer = LAYERS[lIdx];
      const rockTex = getLayerRockCanvas(lIdx);

      const openT = r > 0 && !world.isSolid(c, r - 1);
      const openL = !world.isSolid(c - 1, r);
      const openR = !world.isSolid(c + 1, r);
      const isEdge = openT || openB || openL || openR || r === 0;

      // Бесшовный кусок 24x24 из 384x384 текстуры Вороного
      octx.drawImage(rockTex, lx, ly, CELL_SIZE, CELL_SIZE, lx, ly, CELL_SIZE, CELL_SIZE);

      // Скошенные углы пещер (органичный силуэт без квадратных ступенек)
      const bgTex = getCavernBackCanvas(isHotChunk);
      const cutSize = 8;
      if ((openT || r === 0) && openL) {
        octx.drawImage(bgTex, lx, ly, cutSize, 4, lx, ly, cutSize, 4);
        octx.drawImage(bgTex, lx, ly + 4, 4, 4, lx, ly + 4, 4, 4);
        octx.fillStyle = '#06080d';
        octx.fillRect(lx + 4, ly + 2, 4, 2);
        octx.fillRect(lx + 2, ly + 4, 4, 2);
      }
      if ((openT || r === 0) && openR) {
        octx.drawImage(bgTex, lx + CELL_SIZE - cutSize, ly, cutSize, 4, lx + CELL_SIZE - cutSize, ly, cutSize, 4);
        octx.drawImage(bgTex, lx + CELL_SIZE - 4, ly + 4, 4, 4, lx + CELL_SIZE - 4, ly + 4, 4, 4);
        octx.fillStyle = '#06080d';
        octx.fillRect(lx + CELL_SIZE - 8, ly + 2, 4, 2);
        octx.fillRect(lx + CELL_SIZE - 6, ly + 4, 4, 2);
      }
      if (openB && openL) {
        octx.drawImage(bgTex, lx, ly + CELL_SIZE - 4, cutSize, 4, lx, ly + CELL_SIZE - 4, cutSize, 4);
        octx.drawImage(bgTex, lx, ly + CELL_SIZE - 8, 4, 4, lx, ly + CELL_SIZE - 8, 4, 4);
        octx.fillStyle = '#06080d';
        octx.fillRect(lx + 4, ly + CELL_SIZE - 4, 4, 2);
        octx.fillRect(lx + 2, ly + CELL_SIZE - 6, 4, 2);
      }
      if (openB && openR) {
        octx.drawImage(bgTex, lx + CELL_SIZE - cutSize, ly + CELL_SIZE - 4, cutSize, 4, lx + CELL_SIZE - cutSize, ly + CELL_SIZE - 4, cutSize, 4);
        octx.drawImage(bgTex, lx + CELL_SIZE - 4, ly + CELL_SIZE - 8, 4, 4, lx + CELL_SIZE - 4, ly + CELL_SIZE - 8, 4, 4);
        octx.fillStyle = '#06080d';
        octx.fillRect(lx + CELL_SIZE - 8, ly + CELL_SIZE - 4, 4, 2);
        octx.fillRect(lx + CELL_SIZE - 6, ly + CELL_SIZE - 6, 4, 2);
      }

      // Неровный скальный рельеф на открытых гранях пещеры
      const jag = (c * 17 + r * 31) & 3;
      if (openT || r === 0) {
        octx.fillStyle = '#06080d';
        octx.fillRect(lx + (openL ? 6 : 0), ly, CELL_SIZE - (openL ? 6 : 0) - (openR ? 6 : 0), 2);
        octx.fillStyle = layer.speckle;
        octx.fillRect(lx + (openL ? 6 : 0), ly + 2, CELL_SIZE - (openL ? 6 : 0) - (openR ? 6 : 0), 2 + (jag === 0 ? 2 : 0));
        octx.fillStyle = layer.fleck;
        octx.fillRect(lx + 4 + jag * 2, ly + 2, 10, 2);
      }
      if (openB) {
        octx.fillStyle = '#05070b';
        octx.fillRect(lx + (openL ? 6 : 0), ly + CELL_SIZE - 2, CELL_SIZE - (openL ? 6 : 0) - (openR ? 6 : 0), 2);
        octx.fillStyle = layer.accent;
        octx.fillRect(lx + (openL ? 6 : 0), ly + CELL_SIZE - 4 - (jag === 1 ? 2 : 0), CELL_SIZE - (openL ? 6 : 0) - (openR ? 6 : 0), 2 + (jag === 1 ? 2 : 0));
      }
      if (openL) {
        octx.fillStyle = '#06080d';
        octx.fillRect(lx, ly + (openT || r === 0 ? 6 : 0), 2, CELL_SIZE - (openT || r === 0 ? 6 : 0) - (openB ? 6 : 0));
        octx.fillStyle = layer.accent;
        octx.fillRect(lx + 2, ly + (openT || r === 0 ? 6 : 0), 2, CELL_SIZE - (openT || r === 0 ? 6 : 0) - (openB ? 6 : 0));
      }
      if (openR) {
        octx.fillStyle = '#06080d';
        octx.fillRect(lx + CELL_SIZE - 2, ly + (openT || r === 0 ? 6 : 0), 2, CELL_SIZE - (openT || r === 0 ? 6 : 0) - (openB ? 6 : 0));
        octx.fillStyle = layer.accent;
        octx.fillRect(lx + CELL_SIZE - 4, ly + (openT || r === 0 ? 6 : 0), 2, CELL_SIZE - (openT || r === 0 ? 6 : 0) - (openB ? 6 : 0));
      }

      // Плавное затемнение вглубь массива (без эффекта полусломанного тайла!)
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
          ? 'rgba(2, 3, 6, 0.36)'
          : near3
          ? 'rgba(2, 3, 6, 0.56)'
          : 'rgba(2, 3, 6, 0.72)';
        octx.fillRect(lx, ly, CELL_SIZE, CELL_SIZE);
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

  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      const list = world.getOresInChunk(cx, cy);
      for (const dep of list) {
        if (dep.collected) continue;
        if (dep.x < camLeft - 70 || dep.x > camRight + 70 || dep.y < camTop - 70 || dep.y > camBottom + 70) {
          continue;
        }

        const exposed = world.isNearAir(dep.x, dep.y, 2);
        drawOreDeposit(ctx, dep, exposed, now);

        if (exposed && (dep.oreId === 'diamond' || dep.oreId === 'ruby' || dep.oreId === 'gold')) {
          glowingQueue.push(dep);
        }
      }
    }
  }

  // Мягкое рассеянное цветное свечение самоцветов и золота на скале
  if (glowingQueue.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const dep of glowingQueue) {
      const pulse = 0.8 + 0.2 * Math.sin(now * 0.005 + dep.seed * 25);
      const radius = dep.oreId === 'diamond' ? 76 : dep.oreId === 'ruby' ? 68 : 52;
      const rgba0 =
        dep.oreId === 'diamond'
          ? `rgba(56, 189, 248, ${(0.3 * pulse).toFixed(3)})`
          : dep.oreId === 'ruby'
          ? `rgba(244, 63, 94, ${(0.3 * pulse).toFixed(3)})`
          : `rgba(250, 204, 21, ${(0.2 * pulse).toFixed(3)})`;
      const rgbaMid =
        dep.oreId === 'diamond'
          ? `rgba(14, 165, 233, ${(0.1 * pulse).toFixed(3)})`
          : dep.oreId === 'ruby'
          ? `rgba(190, 18, 60, ${(0.1 * pulse).toFixed(3)})`
          : `rgba(217, 119, 6, ${(0.07 * pulse).toFixed(3)})`;

      const g = ctx.createRadialGradient(dep.x, dep.y, 4, dep.x, dep.y, radius);
      g.addColorStop(0, rgba0);
      g.addColorStop(0.5, rgbaMid);
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(dep.x, dep.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawOreDeposit(ctx, dep, exposed, now) {
  const ore = ORES[dep.oreId];
  const img = getSprite(`ore_${dep.oreId}`);
  if (!img) {
    ctx.fillStyle = ore.color;
    ctx.fillRect(dep.x - 14, dep.y - 14, 28, 28);
    return;
  }

  ctx.save();
  ctx.translate(dep.x, dep.y);
  ctx.imageSmoothingEnabled = false;

  // Мягкая каменная лунка-врезка (убирает эффект «наклеенного стикера», вписывает руду в камень!)
  const sockR = (dep.variant === 1 ? 36 : 30) * dep.scale;
  const sock = ctx.createRadialGradient(0, 2, sockR * 0.25, 0, 2, sockR);
  sock.addColorStop(0, 'rgba(4, 6, 11, 0.72)');
  sock.addColorStop(0.65, 'rgba(6, 9, 15, 0.36)');
  sock.addColorStop(1, 'rgba(6, 9, 15, 0)');
  ctx.fillStyle = sock;
  ctx.beginPath();
  ctx.ellipse(0, 2, sockR, sockR * 0.78, dep.angle * 0.5, 0, Math.PI * 2);
  ctx.fill();

  // Затемнённые руды органично сидят в тёмной породе, оставаясь различимыми до попадания луча 3D-фары
  ctx.globalAlpha = exposed ? 0.92 : 0.74;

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

  const vibX = drill.isDrilling ? Math.round(Math.sin(drill.bitSpin * 2.2) * 2) : 0;
  const vibY = drill.isDrilling ? Math.round(Math.cos(drill.bitSpin * 3.1) * 1.5) : 0;

  const img = getSprite('drill');
  const drawW = 196;
  const drawH = 91;
  const ox = -104 + vibX;
  const oy = -48 + vibY;

  if (img) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, ox, oy, drawW, drawH);

    // Анимированный блик вращения витков шнека (усиливается тёплым 3D-отблеском от включённой фары!)
    if (drill.isDrilling || Math.abs(drill.bitSpin) > 0 || lightPower > 0.05) {
      const phase = ((drill.bitSpin * 3) % 14 + 14) % 14;
      const glintAlpha = 0.34 + lightPower * 0.28;
      ctx.fillStyle = lightPower > 0.1
        ? `rgba(255, 245, 214, ${glintAlpha.toFixed(3)})`
        : 'rgba(226, 232, 240, 0.42)';
      for (let i = 0; i < 4; i++) {
        const bx = ox + 124 + i * 15 + phase * 0.4;
        const halfH = Math.max(3, 17 - i * 4);
        if (bx < ox + drawW - 6) {
          ctx.fillRect(Math.round(bx), Math.round(oy + 63 - halfH), 3, halfH * 2);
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
  const cabGrad = ctx.createRadialGradient(ox + 106, oy + 26, 2, ox + 106, oy + 26, 36);
  cabGrad.addColorStop(0, 'rgba(255, 190, 90, 0.38)');
  cabGrad.addColorStop(0.5, 'rgba(249, 115, 22, 0.14)');
  cabGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
  ctx.fillStyle = cabGrad;
  ctx.beginPath();
  ctx.arc(ox + 106, oy + 26, 36, 0, Math.PI * 2);
  ctx.fill();

  // Мигающий оранжевый маячок на крыше кабины
  const beaconPulse = 0.55 + 0.45 * Math.sin(now * 0.011);
  const bx = ox + 103;
  const by = oy + 8;
  const bg = ctx.createRadialGradient(bx, by, 1, bx, by, 28);
  bg.addColorStop(0, `rgba(255, 250, 200, ${(0.88 * beaconPulse).toFixed(3)})`);
  bg.addColorStop(0.4, `rgba(251, 146, 60, ${(0.38 * beaconPulse).toFixed(3)})`);
  bg.addColorStop(1, 'rgba(245, 158, 11, 0)');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(bx, by, 28, 0, Math.PI * 2);
  ctx.fill();

  // Раскалённая вспышка трения у острия шнека при бурении
  if (drill.isDrilling) {
    const tipX = ox + drawW - 2;
    const tipY = oy + 63;
    const hotFlash = 0.8 + Math.random() * 0.25;
    const hotGrad = ctx.createRadialGradient(tipX, tipY, 2, tipX, tipY, 64);
    hotGrad.addColorStop(0, `rgba(255, 255, 230, ${(0.92 * hotFlash).toFixed(3)})`);
    hotGrad.addColorStop(0.28, `rgba(251, 146, 60, ${(0.58 * hotFlash).toFixed(3)})`);
    hotGrad.addColorStop(0.65, `rgba(234, 88, 12, ${(0.2 * hotFlash).toFixed(3)})`);
    hotGrad.addColorStop(1, 'rgba(234, 88, 12, 0)');
    ctx.fillStyle = hotGrad;
    ctx.beginPath();
    ctx.arc(tipX, tipY, 64, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

export function renderUndergroundAtmosphere(ctx, w, h, drillY) {
  if (drillY <= 40) return;
  const depthFade = Math.min(1, (drillY - 40) / 260);
  const vGrad = ctx.createRadialGradient(
    w * 0.5,
    h * 0.5,
    Math.min(w, h) * 0.3,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.74
  );
  vGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vGrad.addColorStop(1, `rgba(3, 5, 11, ${(0.38 * depthFade).toFixed(3)})`);
  ctx.fillStyle = vGrad;
  ctx.fillRect(0, 0, w, h);
}
