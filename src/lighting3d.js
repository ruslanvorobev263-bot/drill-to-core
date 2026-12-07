import {
  CELL_SIZE,
  CHUNK_CELLS,
  TILE_SIZE,
  LAYERS,
  ORES,
  getLayerWaveAtX,
  evalLayerBlendAt,
} from './config.js';
import {
  getLayerNormalMap,
  getCavernNormalMap,
  getRadialGlowSprite,
  drawRadialGlow,
} from './renderer.js';

const NUM_RAYS = 180;
const TWO_PI = Math.PI * 2;
const CHUNK_PX = CHUNK_CELLS * CELL_SIZE;

// Проверка порядка байт для прямой 32-битной записи пикселей в ImageData (ABGR на little-endian)
const IS_LITTLE_ENDIAN = (() => {
  const b = new ArrayBuffer(4);
  new Uint32Array(b)[0] = 0x0a0b0c0d;
  return new Uint8Array(b)[0] === 0x0d;
})();

// Быстрый расчёт угла в [0, 2*PI) без Math.atan2 (~0.0015 рад точности при шаге лучей 0.0349 рад)
function fastAtan2Positive(y, x) {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const mn = ax < ay ? ax : ay;
  const mx = ax > ay ? ax : ay;
  if (mx === 0) return 0;
  const a = mn / mx;
  const s = a * a;
  let r = ((-0.0464964749 * s + 0.15931422) * s - 0.327622764) * s * a + a;
  if (ay > ax) r = 1.5707963267948966 - r;
  if (x < 0) r = 3.141592653589793 - r;
  if (y < 0) r = 6.283185307179586 - r;
  return r;
}

// Буфер 3D-рельефного освещения по карте нормалей 1:1 с пиксель-арт сеткой PX = 2 (280x280 * 2px = 560x560 мировых px)
const RELIEF_SIZE = 280;
const RELIEF_STEP = 2;
const RELIEF_WORLD_SPAN = RELIEF_SIZE * RELIEF_STEP;
const MAX_BEAM_DIST = 480;

// Насыщенная 3D-палитра пород, проявляющаяся при попадании объёмного света бура
const LAYER_LIT_ALBEDO = [
  [132, 82, 48],   // 0: dirt — тёмно-коричневая земля
  [124, 134, 156], // 1: soil — каменистый реголит
  [168, 114, 94],  // 2: clay — железистый сланец
  [118, 148, 182], // 3: limestone — тёмный известняк
  [134, 134, 178], // 4: granite — глубинный гранит
  [112, 126, 172], // 5: basalt — чёрный базальт
  [218, 114, 72],  // 6: magma — раскалённая мантия
  [248, 184, 88],  // 7: core — ядро планеты
];

const LAYER_SPEC_STRENGTH = [0.36, 0.65, 0.72, 0.85, 0.95, 1.25, 1.05, 1.35];

// Утилита перевода локальной точки корпуса бура в мировые координаты
export function getDrillLampPose(drill) {
  const facingLeft = Math.cos(drill.angle) < -0.05;
  const flip = facingLeft ? -1 : 1;
  const cosA = Math.cos(drill.angle);
  const sinA = Math.sin(drill.angle);

  const toWorld = (lx, ly) => ({
    x: drill.x + lx * cosA - ly * flip * sinA,
    y: drill.y + lx * sinA + ly * flip * cosA,
  });

  // Основная верхняя 3D-фара на козырьке кабины над шнеком
  const lamp = toWorld(20, -21);
  // Вспомогательная нижняя фара на бампере корпуса
  const subLamp = toWorld(22, -2);
  // Вращающийся маячок на крыше кабины
  const beacon = toWorld(-1, -40);
  // Остриё бурового шнека
  const tip = toWorld(88, 14);

  return {
    facingLeft,
    flip,
    cosA,
    sinA,
    lampX: lamp.x,
    lampY: lamp.y,
    subLampX: subLamp.x,
    subLampY: subLamp.y,
    beaconX: beacon.x,
    beaconY: beacon.y,
    tipX: tip.x,
    tipY: tip.y,
  };
}

export class DrillLighting3D {
  constructor() {
    this.isOn = false;
    this.lightPower = 0; // 0..1 плавная мощность 3D-фары (включается под землёй!)
    this.ignitionTime = 0;
    this.undergroundBlend = 0; // 0..1 глубина затемнения подземного мира
    this.beaconAngle = 0;
    this.time = 0;

    // 360-градусный рейкаст-буфер теней
    this.rayDist = new Float32Array(NUM_RAYS);
    this.rayHit = new Uint8Array(NUM_RAYS);
    this.rayHitX = new Float32Array(NUM_RAYS);
    this.rayHitY = new Float32Array(NUM_RAYS);
    this.rayOriginX = 0;
    this.rayOriginY = 0;

    // Предвычисленные sin/cos для 180 лучей
    this.rayCos = new Float32Array(NUM_RAYS);
    this.raySin = new Float32Array(NUM_RAYS);
    for (let i = 0; i < NUM_RAYS; i++) {
      const a = (i / NUM_RAYS) * TWO_PI;
      this.rayCos[i] = Math.cos(a);
      this.raySin[i] = Math.sin(a);
    }

    // Оффскрин-канвас 3D normal-mapped рельефного освещения
    this.reliefCanvas = document.createElement('canvas');
    this.reliefCanvas.width = RELIEF_SIZE;
    this.reliefCanvas.height = RELIEF_SIZE;
    this.reliefCtx = this.reliefCanvas.getContext('2d');
    this.reliefImageData = this.reliefCtx.createImageData(RELIEF_SIZE, RELIEF_SIZE);
    this.reliefOut32 = new Uint32Array(this.reliefImageData.data.buffer);
    this.reliefOriginX = 0;
    this.reliefOriginY = 0;
    this._waveXCache = new Float32Array(RELIEF_SIZE);
    this._blendOut = { a: 0, b: 0, t: 0 };
    this._layerNorms = new Array(LAYERS.length);

    // Оффскрин-канвас для подземной карты темноты и теней (1/4 разрешения экрана)
    this.darkCanvas = document.createElement('canvas');
    this.darkCanvas.width = 320;
    this.darkCanvas.height = 180;
    this.darkCtx = this.darkCanvas.getContext('2d');

    // Плавающие пылинки в объёмном луче под землёй
    this.dustMotes = [];
    for (let i = 0; i < 44; i++) {
      this.dustMotes.push({
        x: (Math.random() - 0.5) * 620,
        y: (Math.random() - 0.5) * 620,
        vx: (Math.random() - 0.5) * 14,
        vy: -4 - Math.random() * 12,
        size: 1.4 + Math.random() * 2.1,
        phase: Math.random() * TWO_PI,
      });
    }
    this._dustInitialized = false;

    this.onToggle = null; // колбэк (isOn: boolean) для звука щелчка реле фары
  }

  getPower() {
    return this.lightPower;
  }

  update(dt, drill) {
    this.time += dt;
    this.beaconAngle = (this.beaconAngle + dt * 3.9) % TWO_PI;

    // Свет бура автоматически включается под землёй (drill.y > 0) и выключается на поверхности
    const wantsLight = drill.y > 0;
    if (wantsLight !== this.isOn) {
      const hadLight = this.lightPower > 0.15;
      this.isOn = wantsLight;
      if (wantsLight) {
        this.ignitionTime = 0;
        if (this.onToggle) this.onToggle(true);
      } else if (hadLight) {
        if (this.onToggle) this.onToggle(false);
      }
    }

    if (this.isOn) {
      this.ignitionTime += dt;
      // Реалистичный розжиг мощного промышленного 3D-прожектора (вспышка -> короткий провал балласта -> выход на 100%)
      let targetPower;
      if (this.ignitionTime < 0.065) {
        targetPower = (this.ignitionTime / 0.065) * 0.82;
      } else if (this.ignitionTime < 0.13) {
        const t = (this.ignitionTime - 0.065) / 0.065;
        targetPower = 0.82 - t * 0.34;
      } else if (this.ignitionTime < 0.42) {
        const t = (this.ignitionTime - 0.13) / 0.29;
        targetPower = 0.48 + (1 - Math.pow(1 - t, 2.2)) * 0.52;
      } else {
        targetPower = 1.0;
      }

      // Лёгкая живая микро-вибрация света при активном бурении
      const drillJitter = drill.isDrilling
        ? 0.94 + Math.sin(this.time * 58) * 0.035 + Math.cos(this.time * 93) * 0.025
        : 0.992 + Math.sin(this.time * 9.5) * 0.008;
      this.lightPower = Math.max(0, Math.min(1, targetPower * drillJitter));
    } else {
      this.lightPower = Math.max(0, this.lightPower - dt * 4.2);
    }

    // Плавное сгущение подземного сумрака при спуске ниже ствола шахты
    const targetDark = drill.y <= 0 ? 0 : Math.max(0, Math.min(1, (drill.y - 4) / 235));
    this.undergroundBlend += (targetDark - this.undergroundBlend) * Math.min(1, dt * 6.5);

    // Обновление подземных пылинок вокруг бура
    if (!this._dustInitialized) {
      for (const m of this.dustMotes) {
        m.x += drill.x;
        m.y += Math.max(80, drill.y);
      }
      this._dustInitialized = true;
    }
    for (const m of this.dustMotes) {
      m.x += (m.vx + Math.sin(this.time * 1.4 + m.phase) * 7) * dt;
      m.y += (m.vy + Math.cos(this.time * 1.1 + m.phase) * 5) * dt;
      const dx = m.x - drill.x;
      const dy = m.y - drill.y;
      if (dx > 340) m.x -= 680;
      else if (dx < -340) m.x += 680;
      if (dy > 340) m.y -= 680;
      else if (dy < -340) m.y += 680;
    }
  }

  // Вызывается 1 раз в начале рендера кадра, чтобы все 3 пасса делили один точный рейкаст
  prepareFrame(world, drill) {
    const pose = getDrillLampPose(drill);
    this._pose = pose;

    if (this.lightPower <= 0.005 && this.undergroundBlend <= 0.005) {
      return;
    }

    // Рейкастим от основной 3D-фары (со сдвигом на 14px от корпуса, чтобы бур сам себя не затенял)
    this._castShadowRays(world, pose.lampX, pose.lampY, MAX_BEAM_DIST);

    if (this.lightPower > 0.01) {
      this._compute3DReliefBuffer(world, drill, pose);
    }
  }

  _castShadowRays(world, ox, oy, maxDist) {
    this.rayOriginX = ox;
    this.rayOriginY = oy;
    const cols = world.cols;
    const rows = world.rows;
    const solidArr = world.solid;

    for (let i = 0; i < NUM_RAYS; i++) {
      const rdx = this.rayCos[i];
      const rdy = this.raySin[i];

      let hitDist = maxDist;
      let hit = 0;

      // Стартуем с 18px, чтобы при вплотную прижатом к породе буре луч не обрывался в нуле
      for (let d = 18; d <= maxDist; d += 8) {
        const wx = ox + rdx * d;
        const wy = oy + rdy * d;
        if (wy < 0) continue;
        const c = (wx / CELL_SIZE) | 0;
        const r = (wy / CELL_SIZE) | 0;
        if (c < 0 || c >= cols || r >= rows || solidArr[r * cols + c] !== 0) {
          // Уточняем точку столкновения со стеной (2 шага бинарного поиска ~2px точности)
          let lo = d - 8;
          let hi = d;
          for (let step = 0; step < 2; step++) {
            const mid = (lo + hi) * 0.5;
            const mc = ((ox + rdx * mid) / CELL_SIZE) | 0;
            const mr = ((oy + rdy * mid) / CELL_SIZE) | 0;
            if (mr >= 0 && (mc < 0 || mc >= cols || mr >= rows || solidArr[mr * cols + mc] !== 0)) {
              hi = mid;
            } else {
              lo = mid;
            }
          }
          hitDist = hi;
          hit = 1;
          break;
        }
      }

      this.rayDist[i] = hitDist;
      this.rayHit[i] = hit;
      this.rayHitX[i] = ox + rdx * hitDist;
      this.rayHitY[i] = oy + rdy * hitDist;
    }
  }

  _sampleRayDist(angle) {
    let a = angle;
    if (a < 0) a += TWO_PI;
    else if (a >= TWO_PI) a -= TWO_PI;
    const fIdx = (a / TWO_PI) * NUM_RAYS;
    const i0 = (fIdx | 0) % NUM_RAYS;
    const i1 = (i0 + 1) % NUM_RAYS;
    const frac = fIdx - (fIdx | 0);
    return this.rayDist[i0] + (this.rayDist[i1] - this.rayDist[i0]) * frac;
  }

  _sampleRayDistPositive(anglePos) {
    const fIdx = anglePos * (NUM_RAYS / TWO_PI);
    const base = fIdx | 0;
    const i0 = base < NUM_RAYS ? base : 0;
    const i1 = i0 + 1 < NUM_RAYS ? i0 + 1 : 0;
    const frac = fIdx - base;
    return this.rayDist[i0] + (this.rayDist[i1] - this.rayDist[i0]) * frac;
  }

  // ============================================================================
  // РЕАЛЬНОЕ 3D-ОСВЕЩЕНИЕ ПО КАРТАМ НОРМАЛЕЙ (Lambert + Blinn-Phong + 3D-фаски стен)
  // ============================================================================
  _compute3DReliefBuffer(world, drill, pose) {
    const power = this.lightPower;
    const dirX = pose.cosA;
    const dirY = pose.sinA;
    const lampX = pose.lampX;
    const lampY = pose.lampY;
    const beaconX = pose.beaconX;
    const beaconY = pose.beaconY;
    const bDirX = Math.cos(this.beaconAngle);
    const bDirY = Math.sin(this.beaconAngle);
    const tipX = pose.tipX;
    const tipY = pose.tipY;
    const isDrilling = drill.isDrilling;
    const drillFlicker = isDrilling ? 0.84 + Math.sin(this.time * 74) * 0.16 : 0;

    // Центрируем окно 3D-освещения чуть вперёд по направлению луча и привязываем СТРОГО к сетке PX = 2
    const centerX = drill.x + dirX * 110;
    const centerY = drill.y + dirY * 110;
    const originX = Math.floor((centerX - RELIEF_WORLD_SPAN * 0.5) / RELIEF_STEP) * RELIEF_STEP;
    const originY = Math.floor((centerY - RELIEF_WORLD_SPAN * 0.5) / RELIEF_STEP) * RELIEF_STEP;
    this.reliefOriginX = originX;
    this.reliefOriginY = originY;

    const cols = world.cols;
    const rows = world.rows;
    const centerCell = cols >> 1;
    const shaftLimitRow = (world.shaftBottomRow || 13) + 1;
    const solidArr = world.solid;
    const out = this.reliefImageData.data;
    const out32 = this.reliefOut32;

    // Очищаем буфер одним быстрым memset и считаем точный AABB активных источников света
    out32.fill(0);

    // Точный расчёт охватывающего прямоугольника (корпус бура + сектор фары + маячок + вспышка шнека)
    let wMinX = drill.x - 226;
    let wMaxX = drill.x + 226;
    let wMinY = drill.y - 226;
    let wMaxY = drill.y + 226;

    // Сектор основной фары (cos >= 0.36 => sin <= 0.93295)
    const beamSin = 0.9329523;
    const beamCos = 0.36;
    const e1x = lampX + (dirX * beamCos - dirY * beamSin) * MAX_BEAM_DIST;
    const e1y = lampY + (dirY * beamCos + dirX * beamSin) * MAX_BEAM_DIST;
    const e2x = lampX + (dirX * beamCos + dirY * beamSin) * MAX_BEAM_DIST;
    const e2y = lampY + (dirY * beamCos - dirX * beamSin) * MAX_BEAM_DIST;
    const eMidX = lampX + dirX * MAX_BEAM_DIST;
    const eMidY = lampY + dirY * MAX_BEAM_DIST;
    const bMinX = -dirX >= beamCos ? lampX - MAX_BEAM_DIST : Math.min(lampX, e1x, e2x, eMidX);
    const bMaxX = dirX >= beamCos ? lampX + MAX_BEAM_DIST : Math.max(lampX, e1x, e2x, eMidX);
    const bMinY = -dirY >= beamCos ? lampY - MAX_BEAM_DIST : Math.min(lampY, e1y, e2y, eMidY);
    const bMaxY = dirY >= beamCos ? lampY + MAX_BEAM_DIST : Math.max(lampY, e1y, e2y, eMidY);
    if (bMinX < wMinX) wMinX = bMinX;
    if (bMaxX > wMaxX) wMaxX = bMaxX;
    if (bMinY < wMinY) wMinY = bMinY;
    if (bMaxY > wMaxY) wMaxY = bMaxY;

    // Маячок (радиус 210) и шнек (радиус 150 при бурении)
    if (beaconX - 210 < wMinX) wMinX = beaconX - 210;
    if (beaconX + 210 > wMaxX) wMaxX = beaconX + 210;
    if (beaconY - 210 < wMinY) wMinY = beaconY - 210;
    if (beaconY + 210 > wMaxY) wMaxY = beaconY + 210;
    if (isDrilling) {
      if (tipX - 150 < wMinX) wMinX = tipX - 150;
      if (tipX + 150 > wMaxX) wMaxX = tipX + 150;
      if (tipY - 150 < wMinY) wMinY = tipY - 150;
      if (tipY + 150 > wMaxY) wMaxY = tipY + 150;
    }

    const minBx = Math.max(0, Math.floor((wMinX - originX) / RELIEF_STEP));
    const maxBx = Math.min(RELIEF_SIZE - 1, Math.ceil((wMaxX - originX) / RELIEF_STEP));
    const minBy = Math.max(0, Math.floor((Math.max(0, wMinY) - originY) / RELIEF_STEP));
    const maxBy = Math.min(RELIEF_SIZE - 1, Math.ceil((wMaxY - originY) / RELIEF_STEP));

    if (minBx > maxBx || minBy > maxBy) {
      this.reliefCtx.putImageData(this.reliefImageData, 0, 0);
      return;
    }

    // Кэшируем 3D-карты нормалей для быстрого доступа в цикле без аллокаций массива
    const cavNormCold = getCavernNormalMap(false).data;
    const cavNormHot = getCavernNormalMap(true).data;
    const layerNorms = this._layerNorms;
    for (let i = 0; i < LAYERS.length; i++) {
      layerNorms[i] = getLayerNormalMap(i).data;
    }

    const invCell = 1 / CELL_SIZE;
    const maxDistSq = MAX_BEAM_DIST * MAX_BEAM_DIST;
    const lampZ = 76;

    // Предрасчёт горизонтальной волны слоёв только для активного диапазона X
    const waveXCache = this._waveXCache;
    for (let bx = minBx; bx <= maxBx; bx++) {
      waveXCache[bx] = getLayerWaveAtX(originX + bx * RELIEF_STEP);
    }
    const blendOut = this._blendOut;

    for (let by = minBy; by <= maxBy; by++) {
      const wy = originY + by * RELIEF_STEP;
      if (wy < 0) continue;
      const rowIdx32 = by * RELIEF_SIZE;

      const r = (wy * invCell) | 0;
      const inWorldY = r >= 0 && r < rows;
      const ty = (((wy >> 1) % 192) + 192) % 192;
      const tyRow = ty * 192;

      const dyLamp = wy + 1 - lampY;
      const dyLampSq = dyLamp * dyLamp;
      const dyDrill = wy + 1 - drill.y;
      const dyDrillSq = dyDrill * dyDrill;
      const dyBeacon = wy + 1 - beaconY;
      const dyBeaconSq = dyBeacon * dyBeacon;
      const dyTip = wy + 1 - tipY;
      const dyTipSq = dyTip * dyTip;

      for (let bx = minBx; bx <= maxBx; bx++) {
        const wx = originX + bx * RELIEF_STEP;

        const dxLamp = wx + 1 - lampX;
        const distLampSq = dxLamp * dxLamp + dyLampSq;
        const dxDrill = wx + 1 - drill.x;
        const distDrillSq = dxDrill * dxDrill + dyDrillSq;
        const dxB = wx + 1 - beaconX;
        const distBSq = dxB * dxB + dyBeaconSq;
        const dxT = wx + 1 - tipX;
        const distTSq = dxT * dxT + dyTipSq;

        // Быстрая отсечка до чтения текстур/нормалей (включая конус маячка без sqrt!)
        const inBody = distDrillSq < 225 * 225;
        const inTip = isDrilling && distTSq < 150 * 150;
        let inBeacon = false;
        if (distBSq < 210 * 210) {
          const dotB = dxB * bDirX + dyBeacon * bDirY;
          if (dotB > 0 && dotB * dotB > 0.4096 * distBSq) {
            inBeacon = true;
          }
        }
        let inBeam = false;
        if (distLampSq < maxDistSq) {
          const dotBeam = dxLamp * dirX + dyLamp * dirY;
          if (dotBeam > 0 && dotBeam * dotBeam > 0.1296 * distLampSq) {
            inBeam = true;
          }
        }

        if (!inBeam && !inBody && !inBeacon && !inTip) {
          continue;
        }

        const c = (wx * invCell) | 0;
        const inWorld = inWorldY && c >= 0 && c < cols;
        const idx = inWorld ? r * cols + c : -1;
        const solidVal = inWorld ? solidArr[idx] : 2;
        const isSolid = solidVal !== 0;

        const tx = (((wx >> 1) % 192) + 192) % 192;
        const nOff = (tyRow + tx) * 4;

        let nx, ny, nz, ao, surfZ;
        let albR, albG, albB, specMult;
        const isIndustrialSolid = solidVal === 2 || solidVal === 3;
        const isShaftCell = !isSolid && r < shaftLimitRow && c >= centerCell - 4 && c < centerCell + 4;

        if (isIndustrialSolid) {
          // Железобетонный фундамент под базой и бронестенки — ровные индустриальные 3D-нормали плит (БЕЗ каменных трещин Вороного!)
          surfZ = 0;
          const cellX = ((wx % CELL_SIZE) + CELL_SIZE) % CELL_SIZE;
          const cellY = ((wy % CELL_SIZE) + CELL_SIZE) % CELL_SIZE;
          const isSeam = cellY < 2 || cellY >= CELL_SIZE - 2 || (c % 2 === 0 && cellX < 2);
          nx = 0;
          ny = cellY < 4 ? -0.22 : cellY >= CELL_SIZE - 4 ? 0.22 : 0;
          nz = 0.97;
          ao = isSeam ? 0.32 : 0.78;
          albR = 112;
          albG = 120;
          albB = 136;
          specMult = isSeam ? 0.2 : 0.55;

          if (inWorld) {
            let edgeX = 0;
            let edgeY = 0;
            if (c > 0 && solidArr[idx - 1] === 0) edgeX -= 1;
            if (c + 1 < cols && solidArr[idx + 1] === 0) edgeX += 1;
            if (r > 0 && solidArr[idx - cols] === 0) edgeY -= 1;
            if (r + 1 < rows && solidArr[idx + cols] === 0) edgeY += 1;
            if (edgeX !== 0 || edgeY !== 0) {
              nx += edgeX * 0.65;
              ny += edgeY * 0.65;
              const invN = 1 / Math.hypot(nx, ny, nz);
              nx *= invN;
              ny *= invN;
              nz *= invN;
              specMult = 0.95;
            }
          }
        } else if (isSolid) {
          surfZ = 0; // Передняя плоскость цельной скальной породы
          evalLayerBlendAt(wx, wy, blendOut, waveXCache[bx]);
          const aIdx = blendOut.a;
          const bIdx = blendOut.b;
          const blendT = blendOut.t;

          if (blendT <= 0.001 || aIdx === bIdx) {
            const nMap = layerNorms[aIdx];
            nx = nMap[nOff];
            ny = nMap[nOff + 1];
            nz = nMap[nOff + 2];
            ao = nMap[nOff + 3];

            const alb = LAYER_LIT_ALBEDO[aIdx] || LAYER_LIT_ALBEDO[0];
            albR = alb[0];
            albG = alb[1];
            albB = alb[2];
            specMult = LAYER_SPEC_STRENGTH[aIdx] || 0.8;
          } else {
            const nMapA = layerNorms[aIdx];
            const nMapB = layerNorms[bIdx];
            const aoA = nMapA[nOff + 3];
            const aoB = nMapB[nOff + 3];

            let tb = blendT + (aoB - aoA) * 0.28 * (1 - Math.abs(blendT * 2 - 1));
            if (tb < 0) tb = 0;
            else if (tb > 1) tb = 1;
            tb = tb * tb * (3 - 2 * tb);
            const invTb = 1 - tb;

            nx = nMapA[nOff] * invTb + nMapB[nOff] * tb;
            ny = nMapA[nOff + 1] * invTb + nMapB[nOff + 1] * tb;
            nz = nMapA[nOff + 2] * invTb + nMapB[nOff + 2] * tb;
            const invBN = 1 / (Math.hypot(nx, ny, nz) || 1);
            nx *= invBN;
            ny *= invBN;
            nz *= invBN;
            ao = aoA * invTb + aoB * tb;

            const palA = LAYER_LIT_ALBEDO[aIdx] || LAYER_LIT_ALBEDO[0];
            const palB = LAYER_LIT_ALBEDO[bIdx] || palA;
            albR = palA[0] * invTb + palB[0] * tb;
            albG = palA[1] * invTb + palB[1] * tb;
            albB = palA[2] * invTb + palB[2] * tb;
            specMult =
              (LAYER_SPEC_STRENGTH[aIdx] || 0.8) * invTb +
              (LAYER_SPEC_STRENGTH[bIdx] || 0.8) * tb;
          }

          // Макро 3D-скос (bevel) на границе выкопанной стены туннеля:
          // грани стен наклоняются навстречу воздуху и ловят ярчайшие 3D-блики!
          if (inWorld) {
            let edgeX = 0;
            let edgeY = 0;
            if (c > 0 && solidArr[idx - 1] === 0) edgeX -= 1;
            if (c + 1 < cols && solidArr[idx + 1] === 0) edgeX += 1;
            if (r > 0 && solidArr[idx - cols] === 0) edgeY -= 1;
            if (r + 1 < rows && solidArr[idx + cols] === 0) edgeY += 1;

            if (edgeX !== 0 || edgeY !== 0) {
              nx += edgeX * 0.82;
              ny += edgeY * 0.82;
              nz *= 0.84;
              const invN = 1 / Math.hypot(nx, ny, nz);
              nx *= invN;
              ny *= invN;
              nz *= invN;
              specMult *= 1.55;
            }
          }
        } else if (isShaftCell) {
          // Стартовый стальной ствол шахты — ровные индустриальные 3D-нормали балок и обшивки (БЕЗ каменных трещин!)
          surfZ = -48;
          const cellY = ((wy % CELL_SIZE) + CELL_SIZE) % CELL_SIZE;
          const isBeam = r % 2 === 0 && cellY >= 8 && cellY < 16;
          const isSideCol = c === centerCell - 4 || c === centerCell + 3;
          nx = isSideCol ? (c === centerCell - 4 ? 0.35 : -0.35) : 0;
          ny = isBeam ? (cellY < 11 ? -0.35 : 0.25) : 0;
          nz = 0.92;
          ao = isBeam ? 0.82 : isSideCol ? 0.72 : 0.56;
          albR = 114;
          albG = 110;
          albB = 112;
          specMult = isBeam || isSideCol ? 0.72 : 0.32;
        } else {
          // Углублённая задняя стенка выкопанной пещеры (реальная 3D-глубина Z = -58, прохладный контраст к породе!)
          surfZ = -58;
          const isHot = r > 600;
          const nMap = isHot ? cavNormHot : cavNormCold;
          nx = nMap[nOff];
          ny = nMap[nOff + 1];
          nz = nMap[nOff + 2];
          ao = nMap[nOff + 3] * 0.72;
          albR = isHot ? 148 : 74;
          albG = isHot ? 68 : 96;
          albB = isHot ? 60 : 138;
          specMult = 0.35;
        }

        let accR = 0;
        let accG = 0;
        let accB = 0;

        // --- 1. ОСНОВНОЙ 3D-ПРОЖЕКТОР БУРА (конус + 3D-нормали + Blinn-Phong + тени) ---
        if (inBeam) {
          const d2d = Math.sqrt(distLampSq);
          const inv2d = d2d > 0.5 ? 1 / d2d : 1;
          const cosCone = (dxLamp * dirX + dyLamp * dirY) * inv2d;

          if (cosCone > 0.36) {
            // Двухзонная оптика фары: узкое сфокусированное ядро + широкий рассеянный ореол
            let outerCone = (cosCone - 0.36) / 0.54;
            if (outerCone > 1) outerCone = 1;
            outerCone = outerCone * outerCone * (3 - 2 * outerCone);

            let coreCone = (cosCone - 0.76) / 0.22;
            if (coreCone < 0) coreCone = 0;
            else if (coreCone > 1) coreCone = 1;
            coreCone = coreCone * coreCone;

            // Рейкастовая проверка теней в O(1):
            // - В открытой пещере луч бьёт на полную дальность и отбрасывает чёткие тени за углами;
            // - В цельной породе перед буром свет глубоко прорисовывает 3D-рельеф камня (до ~260px),
            //   чтобы при бурении вглубь породы всегда был виден мощный направленный 3D-конус!
            const angPos = fastAtan2Positive(dyLamp, dxLamp);
            const hitDist = this._sampleRayDistPositive(angPos);
            let vis = 1;
            let wallBoost = 1;
            if (d2d > hitDist) {
              const pen = d2d - hitDist;
              if (isIndustrialSolid) {
                // Непробиваемый железобетон фундамента и бронестенки не просвечиваются насквозь — светится только их передняя грань!
                vis = pen <= 20 ? 1 : Math.max(0, 1 - (pen - 20) / 26);
              } else if (isSolid) {
                if (pen <= 30) {
                  // Передняя кромка стены, открытая в пещеру, ловит усиленный 3D-отблеск
                  wallBoost = 1.24 - (pen / 30) * 0.24;
                  vis = 1;
                } else {
                  const t = Math.min(1, (pen - 30) / 255);
                  vis = (1 - t) * (1 - t) * 0.88 + 0.06;
                }
              } else {
                // Воздух ЗА каменной стеной падает в реальную контрастную тень!
                vis = Math.max(0.05, 1 - pen / 30);
              }
            }

            if (vis > 0.02) {
              const lx = -dxLamp;
              const ly = -dyLamp;
              const lz = lampZ - surfZ;
              const inv3d = 1 / Math.sqrt(lx * lx + ly * ly + lz * lz);
              const Lx = lx * inv3d;
              const Ly = ly * inv3d;
              const Lz = lz * inv3d;

              // 3D-затухание с мягкой дальней границей (без пересвета вплотную к линзе)
              const edgeFade = 1 - Math.max(0, (d2d - 360) / (MAX_BEAM_DIST - 360));
              const distRatio = d2d * (1 / 285);
              const nearSoft = Math.min(1, 0.55 + d2d / 75);
              const att = (1 / (1 + distRatio * distRatio * 1.1)) * edgeFade * edgeFade * nearSoft;

              // 3D-диффуз (Lambert N·L)
              let ndotl = nx * Lx + ny * Ly + nz * Lz;
              if (ndotl < 0) ndotl = 0;

              // 3D-блик (Blinn-Phong (N·H)^16 без Math.pow)
              const hx = Lx;
              const hy = Ly;
              const hz = Lz + 1; // Вектор камеры V = (0, 0, 1)
              let ndoth = (nx * hx + ny * hy + nz * hz) / Math.sqrt(hx * hx + hy * hy + hz * hz);
              if (ndoth < 0) ndoth = 0;
              const s2 = ndoth * ndoth;
              const s4 = s2 * s2;
              const s8 = s4 * s4;
              const spec = s8 * s8 * specMult;

              const beamStrength = (outerCone * 0.62 + coreCone * 0.68) * att * vis * wallBoost * power * ao;
              const diff = (0.14 + ndotl * 1.18) * beamStrength;
              const specVal = spec * beamStrength * 1.25;

              // Тёплый ксеноново-галогеновый свет (ядро чище и белее, края тёпло-золотистые)
              const warmMix = coreCone;
              const lR = 1.04;
              const lG = 0.90 + warmMix * 0.08;
              const lB = 0.68 + warmMix * 0.24;

              accR += albR * diff * lR + 245 * specVal;
              accG += albG * diff * lG + 234 * specVal;
              accB += albB * diff * lB + 202 * specVal;
            }
          }
        }

        // --- 2. ЛОКАЛЬНОЕ 3D-ОСВЕЩЕНИЕ ВОКРУГ КОРПУСА И КАБИНЫ БУРА (объёмный туннель вокруг машины) ---
        if (inBody) {
          const dC = Math.sqrt(distDrillSq);
          const lx = -dxDrill;
          const ly = -dyDrill;
          const lz = 54 - surfZ;
          const inv3d = 1 / Math.sqrt(lx * lx + ly * ly + lz * lz);
          let ndotl = (nx * lx + ny * ly + nz * lz) * inv3d;
          if (ndotl < 0) ndotl = 0;

          const f = 1 - dC / 225;
          const fill = f * f * (0.2 + ndotl * 0.8) * (isSolid ? 0.42 : 0.6) * power * ao;
          accR += albR * fill * 1.0;
          accG += albG * fill * 0.88;
          accB += albB * fill * 0.74;
        }

        // --- 3. ВРАЩАЮЩИЙСЯ 3D-МАЯЧОК НА КРЫШЕ (оранжевый круговой луч по стенам пещеры) ---
        if (inBeacon) {
          const dB = Math.sqrt(distBSq);
          const invB = dB > 0.5 ? 1 / dB : 1;
          const cosB = (dxB * bDirX + dyBeacon * bDirY) * invB;
          if (cosB > 0.64) {
            const bCone = (cosB - 0.64) / 0.36;
            const bFall = 1 - dB / 210;
            const lx = -dxB;
            const ly = -dyBeacon;
            const lz = 40 - surfZ;
            const inv3d = 1 / Math.sqrt(lx * lx + ly * ly + lz * lz);
            let ndotl = (nx * lx + ny * ly + nz * lz) * inv3d;
            if (ndotl < 0) ndotl = 0;
            const bInt = bCone * bCone * bFall * bFall * (0.25 + ndotl * 1.1) * 0.5 * power * ao;
            accR += (albR * 0.5 + 140) * bInt;
            accG += (albG * 0.35 + 58) * bInt;
            accB += albB * 0.14 * bInt;
          }
        }

        // --- 4. РАСКАЛЁННЫЙ 3D-СВЕТ ТРЕНИЯ У ОСТРИЯ ШНЕКА ПРИ БУРЕНИИ ---
        if (inTip) {
          const dT = Math.sqrt(distTSq);
          const lx = -dxT;
          const ly = -dyTip;
          const lz = 28 - surfZ;
          const inv3d = 1 / Math.sqrt(lx * lx + ly * ly + lz * lz);
          let ndotl = (nx * lx + ny * ly + nz * lz) * inv3d;
          if (ndotl < 0) ndotl = 0;
          const tFall = 1 - dT / 150;
          const tInt = tFall * tFall * (0.25 + ndotl * 1.25) * 0.92 * drillFlicker * ao;
          accR += (albR * 0.6 + 165) * tInt;
          accG += (albG * 0.42 + 82) * tInt;
          accB += (albB * 0.18 + 20) * tInt;
        }

        // Плавное затухание у самой поверхности y = 0..24
        if (wy < 24) {
          const surfFade = wy / 24;
          accR *= surfFade;
          accG *= surfFade;
          accB *= surfFade;
        }

        if (accR >= 1 || accG >= 1 || accB >= 1) {
          const r8 = accR > 255 ? 255 : accR | 0;
          const g8 = accG > 255 ? 255 : accG | 0;
          const b8 = accB > 255 ? 255 : accB | 0;
          if (IS_LITTLE_ENDIAN) {
            out32[rowIdx32 + bx] = 0xff000000 | (b8 << 16) | (g8 << 8) | r8;
          } else {
            const pOff = (rowIdx32 + bx) * 4;
            out[pOff] = r8;
            out[pOff + 1] = g8;
            out[pOff + 2] = b8;
            out[pOff + 3] = 255;
          }
        }
      }
    }

    this.reliefCtx.putImageData(this.reliefImageData, 0, 0);
  }

  // ============================================================================
  // ПАСС 1: ПОДЗЕМНЫЙ СУМРАК + РЕАЛЬНЫЕ РЕЙКАСТОВЫЕ ТЕНИ (строго ниже y = 0)
  // ============================================================================
  renderUndergroundDarkness(ctx, world, drill, spawnX, camLeft, camTop, camRight, camBottom) {
    if (this.undergroundBlend <= 0.005 || camBottom <= 0) return;

    const worldW = camRight - camLeft;
    const worldH = camBottom - camTop;
    const targetDw = Math.max(160, Math.min(420, Math.round(worldW * 0.25)));
    const targetDh = Math.max(100, Math.min(280, Math.round(worldH * 0.25)));
    // Защита от пересоздания GPU-текстуры darkCanvas из-за ±1px погрешности float при тряске камеры
    if (
      Math.abs(this.darkCanvas.width - targetDw) > 1 ||
      Math.abs(this.darkCanvas.height - targetDh) > 1
    ) {
      this.darkCanvas.width = targetDw;
      this.darkCanvas.height = targetDh;
    }
    const dw = this.darkCanvas.width;
    const dh = this.darkCanvas.height;

    const dctx = this.darkCtx;
    const scaleX = dw / worldW;
    const scaleY = dh / worldH;
    const toDx = (wx) => (wx - camLeft) * scaleX;
    const toDy = (wy) => (wy - camTop) * scaleY;

    dctx.save();
    dctx.globalCompositeOperation = 'source-over';

    // Глубинный цвет фонового сумрака (нетронутая порода тёмная, но выкопанные ходы и их 3D-кромки хорошо читаются!)
    const depthMeters = Math.max(0, drill.y / TILE_SIZE);
    const hotMix = Math.max(0, Math.min(1, (depthMeters - 135) / 28));
    const darkR = Math.round(92 + hotMix * 40);
    const darkG = Math.round(104 - hotMix * 18);
    const darkB = Math.round(134 - hotMix * 56);

    const b = this.undergroundBlend;
    const ambR = Math.round(255 - (255 - darkR) * b);
    const ambG = Math.round(255 - (255 - darkG) * b);
    const ambB = Math.round(255 - (255 - darkB) * b);

    dctx.fillStyle = `rgb(${ambR}, ${ambG}, ${ambB})`;
    dctx.fillRect(0, 0, dw, dh);

    // Плавный переход света только у самой верхней плиты фундамента (y = 0..56, чтобы таблички оставались чёткими, а нижняя часть шахты не засвечивалась)
    const surfTopY = toDy(0);
    const surfBotY = toDy(56);
    if (surfBotY > 0 && surfTopY < dh) {
      const topGrad = dctx.createLinearGradient(0, surfTopY, 0, surfBotY);
      topGrad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      topGrad.addColorStop(0.55, 'rgba(255, 255, 255, 0.32)');
      topGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      dctx.fillStyle = topGrad;
      dctx.fillRect(0, Math.max(0, surfTopY), dw, Math.max(0, surfBotY - Math.max(0, surfTopY)));
    }

    dctx.globalCompositeOperation = 'lighter';

    // Свет прожекторов копра, мягко падающий только в верхнюю часть ствола шахты
    const shaftY0 = toDy(-10);
    const shaftY1 = toDy(155);
    if (shaftY1 > 0 && shaftY0 < dh) {
      const sx = toDx(spawnX);
      const rShaft = 112 * scaleX;
      const sg = dctx.createRadialGradient(sx, toDy(32), rShaft * 0.1, sx, toDy(62), rShaft);
      sg.addColorStop(0, 'rgba(255, 245, 210, 0.65)');
      sg.addColorStop(0.55, 'rgba(255, 232, 185, 0.24)');
      sg.addColorStop(1, 'rgba(255, 232, 185, 0)');
      dctx.fillStyle = sg;
      dctx.beginPath();
      dctx.arc(sx, toDy(62), rShaft, 0, TWO_PI);
      dctx.fill();
    }

    // Лёгкое собственное подсвечивание открытых самоцветов и золота в темноте
    const minCx = Math.max(0, Math.floor((camLeft - 80) / CHUNK_PX));
    const maxCx = Math.min(world.chunkCols - 1, Math.floor((camRight + 80) / CHUNK_PX));
    const minCy = Math.max(0, Math.floor((camTop - 80) / CHUNK_PX));
    const maxCy = Math.min(world.chunkRows - 1, Math.floor((camBottom + 80) / CHUNK_PX));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = world.getOresInChunk(cx, cy);
        for (const dep of list) {
          if (dep.collected) continue;
          const glows =
            dep.isCapsule ||
            dep.isGeode ||
            dep.inPocket ||
            dep.oreId === 'corenite' ||
            dep.oreId === 'diamond' ||
            dep.oreId === 'ruby' ||
            dep.oreId === 'gold';
          if (!glows) continue;
          if (dep.x < camLeft - 90 || dep.x > camRight + 90 || dep.y < camTop - 90 || dep.y > camBottom + 90) {
            continue;
          }
          const ox = toDx(dep.x);
          const oy = toDy(dep.y);
          const baseRad = dep.isCapsule
            ? 84
            : dep.oreId === 'corenite'
            ? 92
            : dep.oreId === 'diamond'
            ? 78
            : dep.oreId === 'ruby'
            ? 70
            : 54;
          const rad = (dep.isGeode ? baseRad * 1.32 : baseRad) * scaleX;
          let darkGlowKey = 'dark_ore_gold';
          let col = '255, 215, 90';
          if (dep.isCapsule) {
            darkGlowKey = 'dark_ore_capsule';
            col = '56, 232, 248';
          } else if (dep.oreId === 'corenite') {
            darkGlowKey = 'dark_ore_corenite';
            col = '255, 165, 52';
          } else if (dep.oreId === 'diamond') {
            darkGlowKey = 'dark_ore_diamond';
            col = '90, 210, 255';
          } else if (dep.oreId === 'ruby') {
            darkGlowKey = 'dark_ore_ruby';
            col = '255, 95, 130';
          }
          const spr = getRadialGlowSprite(darkGlowKey, col, 1, col, 0.34, 0.55, 0.03);
          const alpha = dep.isGeode || dep.oreId === 'corenite' ? 0.76 : 0.62;
          drawRadialGlow(dctx, spr, ox, oy, rad, alpha);
        }
      }
    }

    // --- СВЕТ БУРА ПРОРЕЗАЕТ ПОДЗЕМНУЮ ТЕМНОТУ (с реальными тенями от стен!) ---
    const pose = this._pose || getDrillLampPose(drill);
    const power = this.lightPower;

    if (power > 0.01) {
      const lx = toDx(pose.lampX);
      const ly = toDy(pose.lampY);

      // 1. Рейкастовый полигон видимости (раскрывает темноту вдоль конуса фары, но не пробивает стальной фундамент насквозь)
      dctx.save();
      dctx.beginPath();
      for (let i = 0; i < NUM_RAYS; i++) {
        let ext = MAX_BEAM_DIST;
        if (this.rayHit[i]) {
          const hc = Math.floor((this.rayOriginX + this.rayCos[i] * (this.rayDist[i] + 4)) / CELL_SIZE);
          const hr = Math.floor((this.rayOriginY + this.raySin[i] * (this.rayDist[i] + 4)) / CELL_SIZE);
          const pad = world.isBorder(hc, hr) ? 20 : 220;
          ext = Math.min(MAX_BEAM_DIST, this.rayDist[i] + pad);
        }
        const px = toDx(this.rayOriginX + this.rayCos[i] * ext);
        const py = toDy(this.rayOriginY + this.raySin[i] * ext);
        if (i === 0) dctx.moveTo(px, py);
        else dctx.lineTo(px, py);
      }
      dctx.closePath();
      dctx.clip();

      // Основной 3D-конус фары в карте освещённости
      dctx.save();
      dctx.translate(lx, ly);
      dctx.rotate(drill.angle);

      const beamLen = MAX_BEAM_DIST * scaleX;
      const beamG = dctx.createRadialGradient(0, 0, 4 * scaleX, 0, 0, beamLen);
      beamG.addColorStop(0, `rgba(255, 252, 238, ${(1.0 * power).toFixed(3)})`);
      beamG.addColorStop(0.45, `rgba(255, 244, 212, ${(0.88 * power).toFixed(3)})`);
      beamG.addColorStop(0.78, `rgba(255, 230, 178, ${(0.42 * power).toFixed(3)})`);
      beamG.addColorStop(1, 'rgba(255, 220, 160, 0)');
      dctx.fillStyle = beamG;

      // Широкий мягкий конус
      dctx.beginPath();
      dctx.moveTo(-12 * scaleX, 0);
      dctx.arc(0, 0, beamLen, -0.78, 0.78);
      dctx.closePath();
      dctx.fill();

      // Интенсивное центральное ядро луча
      const coreG = dctx.createRadialGradient(0, 0, 2 * scaleX, 0, 0, beamLen * 0.92);
      coreG.addColorStop(0, `rgba(255, 255, 250, ${(0.95 * power).toFixed(3)})`);
      coreG.addColorStop(0.6, `rgba(255, 248, 224, ${(0.65 * power).toFixed(3)})`);
      coreG.addColorStop(1, 'rgba(255, 240, 200, 0)');
      dctx.fillStyle = coreG;
      dctx.beginPath();
      dctx.moveTo(0, 0);
      dctx.arc(0, 0, beamLen * 0.92, -0.4, 0.4);
      dctx.closePath();
      dctx.fill();

      dctx.restore();
      dctx.restore();

      // 2. Мягкий круговой свет вокруг самого корпуса бура (видимость 360° рядом с машиной)
      const dxC = toDx(drill.x);
      const dyC = toDy(drill.y);
      const bodyR = 205 * scaleX;
      const bodyG = dctx.createRadialGradient(dxC, dyC, 8 * scaleX, dxC, dyC, bodyR);
      bodyG.addColorStop(0, `rgba(255, 244, 215, ${(0.92 * power).toFixed(3)})`);
      bodyG.addColorStop(0.5, `rgba(255, 226, 175, ${(0.48 * power).toFixed(3)})`);
      bodyG.addColorStop(1, 'rgba(255, 210, 150, 0)');
      dctx.fillStyle = bodyG;
      dctx.beginPath();
      dctx.arc(dxC, dyC, bodyR, 0, TWO_PI);
      dctx.fill();

      // 3. Вращающийся луч оранжевого маячка на крыше
      const bx = toDx(pose.beaconX);
      const by = toDy(pose.beaconY);
      const bRad = 185 * scaleX;
      dctx.save();
      dctx.translate(bx, by);
      dctx.rotate(this.beaconAngle);
      const bg = dctx.createRadialGradient(0, 0, 2, 0, 0, bRad);
      bg.addColorStop(0, `rgba(255, 175, 85, ${(0.55 * power).toFixed(3)})`);
      bg.addColorStop(1, 'rgba(255, 130, 40, 0)');
      dctx.fillStyle = bg;
      dctx.beginPath();
      dctx.moveTo(0, 0);
      dctx.arc(0, 0, bRad, -0.45, 0.45);
      dctx.closePath();
      dctx.fill();
      dctx.restore();
    }

    // 4. Яркая огненная вспышка у шнека при бурении
    if (drill.isDrilling) {
      const tx = toDx(pose.tipX);
      const ty = toDy(pose.tipY);
      const tr = 140 * scaleX;
      const tg = dctx.createRadialGradient(tx, ty, 3, tx, ty, tr);
      tg.addColorStop(0, 'rgba(255, 220, 150, 0.95)');
      tg.addColorStop(0.5, 'rgba(255, 145, 60, 0.45)');
      tg.addColorStop(1, 'rgba(255, 120, 30, 0)');
      dctx.fillStyle = tg;
      dctx.beginPath();
      dctx.arc(tx, ty, tr, 0, TWO_PI);
      dctx.fill();
    }

    dctx.restore();

    // Накладываем карту подземной темноты и теней СТРОГО ниже линии поверхности y = 0
    ctx.save();
    ctx.beginPath();
    ctx.rect(camLeft - 20, 0, worldW + 40, Math.max(0, camBottom + 20));
    ctx.clip();
    ctx.globalCompositeOperation = 'multiply';
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.darkCanvas, camLeft, camTop, worldW, worldH);
    ctx.restore();
  }

  // ============================================================================
  // ПАСС 2: НАЛОЖЕНИЕ 3D-КАРТЫ РЕЛЬЕФНОГО ОСВЕЩЕНИЯ И БЛИКОВ НА ПОРОДУ
  // ============================================================================
  render3DReliefLighting(ctx, camLeft, camTop, camRight, camBottom) {
    if (this.lightPower <= 0.01 || camBottom <= 0) return;

    ctx.save();
    ctx.beginPath();
    ctx.rect(camLeft - 20, 0, camRight - camLeft + 40, Math.max(0, camBottom + 20));
    ctx.clip();

    ctx.globalCompositeOperation = 'lighter';
    // Строгий pixel-art nearest-neighbor в 1:1 сетке PX = 2 — ноль размытия и мыла на текстурах породы!
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.reliefCanvas,
      this.reliefOriginX,
      this.reliefOriginY,
      RELIEF_WORLD_SPAN,
      RELIEF_WORLD_SPAN
    );
    ctx.restore();
  }

  // ============================================================================
  // ПАСС 3: МЯГКИЙ ОБЪЁМНЫЙ 3D-КОНУС СВЕТА (БЕЗ РЕЗКИХ ГРАНИЦ), ПЫЛИНКИ И 3D-БЛИКИ РУД
  // ============================================================================
  renderVolumetricAndGlints(ctx, world, drill, camLeft, camTop, camRight, camBottom) {
    const power = this.lightPower;
    if (power <= 0.01) return;

    const pose = this._pose || getDrillLampPose(drill);
    const lx = pose.lampX;
    const ly = pose.lampY;
    const angle = drill.angle;

    // Определяем реальную открытую дальность тоннеля по центру луча (по 5 рейкаст-лучам)
    let clearSum = 0;
    let hitsFoundation = false;
    const probeOffsets = [-0.24, -0.12, 0, 0.12, 0.24];
    for (let i = 0; i < probeOffsets.length; i++) {
      const a = angle + probeOffsets[i];
      const d = this._sampleRayDist(a);
      clearSum += d;
      const hx = lx + Math.cos(a) * (d + 4);
      const hy = ly + Math.sin(a) * (d + 4);
      if (hy < 0 || world.isBorder(Math.floor(hx / CELL_SIZE), Math.floor(hy / CELL_SIZE))) {
        hitsFoundation = true;
      }
    }
    const avgClear = clearSum / probeOffsets.length;
    // Перед непробиваемым фундаментом луч останавливается у плиты (не просвечивает железо под базой!),
    // в открытой пещере тянется далеко (до 395px), а перед обычной породой мягко сжимается (~165px)
    const beamReach = hitsFoundation
      ? Math.max(28, Math.min(395, avgClear + 18))
      : Math.max(165, Math.min(395, avgClear + 75));

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // Отсекаем объёмный луч строго ниже линии земли y >= 0, чтобы при взгляде вверх он не засвечивал поверхность
    ctx.save();
    ctx.beginPath();
    ctx.rect(camLeft - 40, 0, camRight - camLeft + 80, Math.max(0, camBottom + 40));
    ctx.clip();

    // --- 1. МЯГКИЙ 3D-ОБЪЁМНЫЙ ЛУЧ ПРОЖЕКТОРА (кэшированные радиальные текстуры — ноль createRadialGradient за кадр!) ---
    const outerBeamSpr = getRadialGlowSprite('headlight_vol_outer', '255, 248, 220', 1, '255, 232, 178', 0.4, 0.45, 0.06);
    const steps = 12;
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      const dist = 18 + beamReach * Math.pow(t, 1.04);
      const px = lx + pose.cosA * dist;
      const py = ly + pose.sinA * dist;
      const rad = 12 + t * (54 + beamReach * 0.2);

      const startRamp = Math.min(1, 0.4 + t * 3.0);
      const endFade = Math.pow(1 - t, 1.5);
      const alpha = 0.052 * startRamp * endFade * power;
      drawRadialGlow(ctx, outerBeamSpr, px, py, rad, alpha);
    }

    // Более узкое тёпло-белое центральное ядро луча
    const coreBeamSpr = getRadialGlowSprite('headlight_vol_core', '255, 254, 242', 1, '255, 246, 212', 0.34, 0.5, 0.04);
    const coreSteps = 9;
    const coreReach = beamReach * 0.78;
    for (let i = 0; i < coreSteps; i++) {
      const t = i / (coreSteps - 1);
      const dist = 14 + coreReach * t;
      const px = lx + pose.cosA * dist;
      const py = ly + pose.sinA * dist;
      const rad = 8 + t * (24 + coreReach * 0.1);
      const alpha = 0.048 * Math.pow(1 - t, 1.55) * power;
      drawRadialGlow(ctx, coreBeamSpr, px, py, rad, alpha);
    }

    // --- 2. 3D-ВСПЛЕСКИ ОТРАЖЁННОГО СВЕТА (BOUNCE LIGHT) В ТОЧКАХ УДАРА ЛУЧА О СТЕНЫ ---
    const bounceSpr = getRadialGlowSprite('headlight_bounce', '255, 246, 215', 1, '255, 224, 162', 0.35, 0.5, 0.06);
    const sampleOffsets = [-0.3, -0.15, 0, 0.15, 0.3];
    for (let i = 0; i < sampleOffsets.length; i++) {
      const off = sampleOffsets[i];
      let a = angle + off;
      if (a < 0) a += TWO_PI;
      const rIdx = (Math.round((a / TWO_PI) * NUM_RAYS) % NUM_RAYS + NUM_RAYS) % NUM_RAYS;
      if (!this.rayHit[rIdx]) continue;
      const dist = this.rayDist[rIdx];
      if (dist < 64 || dist > 420) continue;

      const hx = this.rayHitX[rIdx];
      const hy = this.rayHitY[rIdx];
      if (hy < 0) continue;

      const nearFade = Math.min(1, (dist - 64) / 60);
      const centerWeight = 1 - Math.abs(off) / 0.4;
      const distWeight = Math.max(0, 1 - dist / 440);
      const intensity = (0.075 + centerWeight * 0.11) * distWeight * nearFade * power;
      const rad = 32 + dist * 0.12;
      drawRadialGlow(ctx, bounceSpr, hx, hy, rad, intensity);
    }

    // --- 3. ПЛАВАЮЩИЕ ПЫЛИНКИ, ПОДСВЕЧЕННЫЕ ТОЛЬКО ВНУТРИ 3D-КОНУСА ---
    for (const m of this.dustMotes) {
      if (m.y < 8) continue;
      const dx = m.x - lx;
      const dy = m.y - ly;
      const dist = Math.hypot(dx, dy);
      if (dist < 24 || dist > beamReach) continue;

      const cosM = (dx * pose.cosA + dy * pose.sinA) / dist;
      if (cosM < 0.72) continue;

      const hitD = this._sampleRayDist(Math.atan2(dy, dx));
      if (dist > hitD) continue;

      const coneFade = (cosM - 0.72) / 0.28;
      const distFade = 1 - dist / beamReach;
      const twinkle = 0.6 + 0.4 * Math.sin(this.time * 3.8 + m.phase);
      const alpha = coneFade * distFade * twinkle * 0.72 * power;
      if (alpha < 0.04) continue;

      ctx.fillStyle = `rgba(255, 248, 216, ${alpha.toFixed(3)})`;
      const s = m.size;
      ctx.fillRect(Math.round(m.x), Math.round(m.y), s, s);
    }

    ctx.restore(); // Конец отсечки луча по линии поверхности y >= 0

    // --- 4. ОПТИКА И АНАМОРФНЫЙ БЛИК НА САМОЙ ЛИНЗЕ ФАРЫ БУРА ---
    const lensSpr = getRadialGlowSprite('headlight_lens', '255, 255, 245', 0.76, '255, 240, 182', 0.26, 0.42, 0.05);
    drawRadialGlow(ctx, lensSpr, lx, ly, 20, power);

    // Тонкий кинематографичный перпендикулярный блик линзы
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(angle);
    const flareW = 30 * power;
    ctx.fillStyle = `rgba(255, 252, 232, ${(0.22 * power).toFixed(3)})`;
    ctx.fillRect(-1, -flareW * 0.55, 2, flareW * 1.1);
    ctx.fillStyle = `rgba(255, 248, 216, ${(0.14 * power).toFixed(3)})`;
    ctx.fillRect(-1, -flareW, 2, flareW * 2);
    ctx.restore();

    // Деликатный ореол вспомогательной нижней фары
    const subLensSpr = getRadialGlowSprite('headlight_sublens', '255, 248, 220', 0.45, '255, 225, 160', 0.16, 0.5, 0.1);
    drawRadialGlow(ctx, subLensSpr, pose.subLampX, pose.subLampY, 10, power);

    // --- 5. ДИНАМИЧЕСКИЕ 3D-СПЕКУЛЯРНЫЕ БЛИКИ НА РУДАХ В ЛУЧЕ ФАРЫ ---
    this._renderLitOreGlints(ctx, world, pose, power, camLeft, camTop, camRight, camBottom);

    ctx.restore();
  }

  _renderLitOreGlints(ctx, world, pose, power, camLeft, camTop, camRight, camBottom) {
    const lx = pose.lampX;
    const ly = pose.lampY;
    const minCx = Math.max(0, Math.floor((Math.max(camLeft, lx - 480) - 40) / CHUNK_PX));
    const maxCx = Math.min(world.chunkCols - 1, Math.floor((Math.min(camRight, lx + 480) + 40) / CHUNK_PX));
    const minCy = Math.max(0, Math.floor((Math.max(camTop, ly - 480) - 40) / CHUNK_PX));
    const maxCy = Math.min(world.chunkRows - 1, Math.floor((Math.min(camBottom, ly + 480) + 40) / CHUNK_PX));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = world.getOresInChunk(cx, cy);
        for (const dep of list) {
          if (dep.collected) continue;
          const dx = dep.x - lx;
          const dy = dep.y - ly;
          const dist = Math.hypot(dx, dy);
          if (dist > 470 || dist < 10) continue;

          const cosO = (dx * pose.cosA + dy * pose.sinA) / dist;
          if (cosO < 0.56) continue;

          const hitD = this._sampleRayDist(Math.atan2(dy, dx));
          if (dist > hitD + 220) continue;

          const penFade = dist <= hitD ? 1 : Math.max(0, 1 - (dist - hitD) / 220);
          const coneFade = Math.min(1, (cosO - 0.56) / 0.34);
          const distFade = Math.max(0, 1 - dist / 470);
          const strength = coneFade * distFade * penFade * power;
          if (strength < 0.08) continue;

          const ore = ORES[dep.oreId];
          const glowRgb =
            dep.oreId === 'diamond'
              ? '145, 232, 255'
              : dep.oreId === 'ruby'
              ? '255, 110, 145'
              : dep.oreId === 'gold'
              ? '255, 224, 98'
              : dep.oreId === 'iron'
              ? '226, 236, 248'
              : '160, 178, 204';

          // Деликатный направленный 3D-рефлекс на грани кристалла (кэшированный спрайт)
          const rimX = dep.x - (dx / dist) * 6;
          const rimY = dep.y - (dy / dist) * 6;
          const rad = (dep.oreId === 'coal' ? 22 : 34) * dep.scale;
          const glintSpr = getRadialGlowSprite(`glint_${dep.oreId}`, '255, 255, 250', 0.28, glowRgb, 0.24, 0.35, 0.04);
          drawRadialGlow(ctx, glintSpr, dep.x, dep.y, rad, strength);

          // Острая 4-лучевая звёздочка 3D-блика на гранях руды, реагирующая на угол падения света
          const glintPulse = 0.55 + 0.45 * Math.sin(this.time * 6.2 + dep.seed * 37 + cosO * 6);
          if (glintPulse * strength > 0.24 && ore) {
            const gs = Math.round((7 + glintPulse * 8) * strength);
            const ga = Math.min(0.95, glintPulse * strength * 1.15);
            ctx.fillStyle = `rgba(255, 255, 255, ${ga.toFixed(3)})`;
            ctx.fillRect(Math.round(rimX) - 1, Math.round(rimY) - gs, 2, gs * 2);
            ctx.fillRect(Math.round(rimX) - gs, Math.round(rimY) - 1, gs * 2, 2);
          }
        }
      }
    }
  }
}
