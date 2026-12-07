import {
  TILE_SIZE,
  CELL_SIZE,
  CELLS_PER_METER,
  CHUNK_CELLS,
  WORLD_COLS,
  MAX_ROWS,
  LAYERS,
  ORES,
  ELEVATOR_DEPTHS,
  getOreWeightAtRow,
  getLayerWaveAtX,
} from './config.js';

export class World {
  constructor(elevatorDepthMeters = 3) {
    this.meterCols = WORLD_COLS;
    this.meterRows = MAX_ROWS;
    this.cols = WORLD_COLS * CELLS_PER_METER; // 136 микро-клеток
    this.rows = MAX_ROWS * CELLS_PER_METER; // 800 микро-клеток
    this.chunkCols = Math.ceil(this.cols / CHUNK_CELLS);
    this.chunkRows = Math.ceil(this.rows / CHUNK_CELLS);
    this.shaftBottomRow = this._calcShaftBottomRow(elevatorDepthMeters);

    this.solid = new Uint8Array(this.cols * this.rows); // 0=пусто, 1=порода, 2=бронеграница, 3=фундамент/ствол, 4=валун, 5=броня кармана
    this.layerIdx = new Uint8Array(this.cols * this.rows);
    this.hp = new Float32Array(this.cols * this.rows);
    this.maxHp = new Float32Array(this.cols * this.rows);
    this.chunkDirty = new Uint8Array(this.chunkCols * this.chunkRows);

    this.ores = [];
    this.chunkOres = new Map();
    this.damagedCells = new Set(); // Индексы частично повреждённых микро-клеток (для быстрой отрисовки трещин без пересборки чанка)
    this.terrainRevision = 1; // Счётчик изменений геометрии породы для кэширования открытости руд

    // Переиспользуемые буферы BFS для cleanupThinFragments без аллокаций в GC
    this._visitStamp = new Uint32Array(this.cols * this.rows);
    this._curStamp = 0;
    this._bfsQueue = new Int32Array(256);
    this._compBuf = new Int32Array(256);

    this.generate(elevatorDepthMeters);
  }

  _calcShaftBottomRow(depthMeters = 3) {
    return Math.min(
      this.rows - CELLS_PER_METER - 2,
      Math.max(13, Math.round(depthMeters * CELLS_PER_METER) + 1)
    );
  }

  _isStationExitRow(r) {
    for (const depthM of ELEVATOR_DEPTHS) {
      const stRow = this._calcShaftBottomRow(depthM);
      if (stRow > this.shaftBottomRow) break;
      if (r >= stRow - 5 && r <= stRow - 2) return true;
    }
    return false;
  }

  getStationBottomY(depthMeters) {
    return this._calcShaftBottomRow(depthMeters) * CELL_SIZE - 34;
  }

  getElevatorBottomY() {
    return this.shaftBottomRow * CELL_SIZE - 34;
  }

  extendElevatorShaft(depthMeters) {
    const newBottom = this._calcShaftBottomRow(depthMeters);
    if (newBottom <= this.shaftBottomRow) return false;
    const prevBottom = this.shaftBottomRow;
    this.shaftBottomRow = newBottom;

    const centerCell = Math.floor(this.cols / 2);
    const minC = centerCell - 4;
    const maxC = centerCell + 3;

    // Вырубаем стальной ствол шахты до новой станции лифта + ставим железную стену везде кроме выходов со станций
    for (let r = Math.max(0, prevBottom - 5); r <= newBottom; r++) {
      for (let c = minC; c <= maxC; c++) {
        const isRoundedFloor = r === newBottom && (c === minC || c === maxC);
        if (isRoundedFloor) continue;
        const idx = this._idx(c, r);
        if (this.solid[idx] === 1 || this.solid[idx] === 3 || this.solid[idx] === 4 || this.solid[idx] === 5) {
          this.solid[idx] = 0;
          this.hp[idx] = 0;
          this.maxHp[idx] = 0;
          this.damagedCells.delete(idx);
        }
      }

      // Боковые железные стены ствола (кроме проёмов на станциях)
      if (!this._isStationExitRow(r)) {
        for (const wc of [centerCell - 5, centerCell + 4]) {
          const wIdx = this._idx(wc, r);
          if (this.solid[wIdx] !== 2) {
            this.solid[wIdx] = 3;
            this.hp[wIdx] = Infinity;
            this.maxHp[wIdx] = Infinity;
            this.damagedCells.delete(wIdx);
          }
        }
      }

      this.markAreaDirty(centerCell, r, 5);
    }

    // Убираем рудные жилы, оказавшиеся прямо внутри нового пустого ствола
    const shaftLeftX = minC * CELL_SIZE - 10;
    const shaftRightX = (maxC + 1) * CELL_SIZE + 10;
    const shaftMaxY = (newBottom + 1) * CELL_SIZE + 10;
    for (const dep of this.ores) {
      if (!dep.collected && dep.y <= shaftMaxY && dep.x >= shaftLeftX && dep.x <= shaftRightX) {
        dep.collected = true;
      }
    }

    return true;
  }

  _idx(c, r) {
    return r * this.cols + c;
  }

  _layerIndexFor(c, r) {
    // Органичная волнистая граница между геологическими слоями (синхронна с визуальным блендингом)
    const wave = getLayerWaveAtX((c + 0.5) * CELL_SIZE);
    const meterRow = (r + 0.5) / CELLS_PER_METER + wave;
    for (let i = 0; i < LAYERS.length; i++) {
      if (meterRow <= LAYERS[i].maxRow + 0.5) return i;
    }
    return LAYERS.length - 1;
  }

  generate(elevatorDepthMeters = null) {
    if (elevatorDepthMeters !== null) {
      this.shaftBottomRow = this._calcShaftBottomRow(elevatorDepthMeters);
    }
    this.ores = [];
    this.chunkOres.clear();
    this.damagedCells.clear();
    this.chunkDirty.fill(1);
    this.terrainRevision++;

    const centerCell = Math.floor(this.cols / 2);
    const borderCells = CELLS_PER_METER; // 1 метр бронестенки по бокам и снизу
    const shaftBottom = this.shaftBottomRow;

    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const idx = this._idx(c, r);
        const isBorder =
          c < borderCells ||
          c >= this.cols - borderCells ||
          r >= this.rows - borderCells;

        const lIdx = this._layerIndexFor(c, r);
        const layer = LAYERS[lIdx];
        this.layerIdx[idx] = lIdx;

        // Стальной ствол шахты под копром (ширина 8 клеток = 192px, глубина зависит от уровня лифта)
        const inShaftX = c >= centerCell - 4 && c < centerCell + 4;
        const inShaftY = r < shaftBottom;
        // Лёгкое органичное закругление дна ствола
        const shaftFloorRound =
          r === shaftBottom && c >= centerCell - 3 && c < centerCell + 3;

        if ((inShaftX && inShaftY) || shaftFloorRound) {
          this.solid[idx] = 0;
          this.hp[idx] = 0;
          this.maxHp[idx] = 0;
          continue;
        }

        // Непробиваемый железобетонный фундамент от края до края карты + стальная стена вдоль всего ствола (кроме выходов со станций)
        const isShaftCasingWall =
          (c === centerCell - 5 || c === centerCell + 4) &&
          r <= shaftBottom &&
          !this._isStationExitRow(r);
        const underSurfaceComplex =
          !inShaftX &&
          (r <= 1 ||
            isShaftCasingWall ||
            // Опорные бетонные сваи под комплексом
            (r === 2 &&
              (c === centerCell - 30 ||
                c === centerCell - 19 ||
                c === centerCell - 9 ||
                c === centerCell - 5 ||
                c === centerCell + 4 ||
                c === centerCell + 9 ||
                c === centerCell + 18 ||
                c === centerCell + 26)));

        if (isBorder) {
          this.solid[idx] = 2;
          this.hp[idx] = Infinity;
          this.maxHp[idx] = Infinity;
        } else if (underSurfaceComplex) {
          this.solid[idx] = 3; // железобетонный фундамент
          this.hp[idx] = Infinity;
          this.maxHp[idx] = Infinity;
        } else {
          this.solid[idx] = 1;
          const cellHp = layer.hardness * 0.42;
          this.hp[idx] = cellHp;
          this.maxHp[idx] = cellHp;
        }
      }
    }

    // === 2. ПРИРОДНЫЕ ПЕЩЕРЫ, РУДНЫЕ КАРМАНЫ (RISK VS REWARD) И ТВЁРДЫЕ ВАЛУНЫ ===
    const oreList = Object.values(ORES);
    const centerMeterCol = Math.floor(this.meterCols / 2);
    const shaftMeterBottom = Math.ceil((shaftBottom + 2) / CELLS_PER_METER);
    const featureZones = []; // { x, y, r } в мировых пикселях, чтобы фичи не наслаивались

    const pickOreForRow = (mr, boostTier = false) => {
      let totalWeight = 0;
      const weights = [];
      const evalMr = boostTier ? Math.min(this.meterRows - 3, mr + 16) : mr;
      for (const candidate of oreList) {
        const w = getOreWeightAtRow(candidate, evalMr);
        weights.push(w);
        totalWeight += w;
      }
      if (totalWeight <= 0) return mr > 140 ? oreList[oreList.length - 1] : null;
      let roll = Math.random() * totalWeight;
      for (let i = 0; i < oreList.length; i++) {
        roll -= weights[i];
        if (roll <= 0) return oreList[i];
      }
      return oreList[0];
    };

    const isZoneFree = (wx, wy, minDist) => {
      const mc = wx / TILE_SIZE;
      if (Math.abs(mc - centerMeterCol) < 4.2) return false; // Держим коридор ствола лифта чистым
      if (mc < 3.2 || mc > this.meterCols - 3.2) return false;
      for (const z of featureZones) {
        if (Math.hypot(z.x - wx, z.y - wy) < z.r + minDist) return false;
      }
      return true;
    };

    // 2А. Природные пещеры (2–3 на каждый подземный слой начиная со слоя 1: 19..194 м)
    const caves = [];
    for (let lIdx = 1; lIdx < LAYERS.length; lIdx++) {
      const layer = LAYERS[lIdx];
      const minMr = Math.max(19, layer.minRow + 2);
      const maxMr = Math.min(this.meterRows - 6, layer.maxRow - 2);
      if (maxMr <= minMr) continue;

      const caveCount = 2 + (Math.random() < 0.5 ? 1 : 0);
      for (let n = 0; n < caveCount; n++) {
        for (let attempt = 0; attempt < 18; attempt++) {
          const mr = minMr + Math.random() * (maxMr - minMr);
          const mc = 4 + Math.random() * (this.meterCols - 8);
          const wx = mc * TILE_SIZE;
          const wy = mr * TILE_SIZE;
          const radCells = 3.8 + Math.random() * 1.6; // ~90..130 px радиус
          const radPx = radCells * CELL_SIZE;

          if (!isZoneFree(wx, wy, radPx + 140)) continue;

          // Вырезаем органичную неправильную полость пещеры
          const cc = Math.floor(wx / CELL_SIZE);
          const cr = Math.floor(wy / CELL_SIZE);
          const span = Math.ceil(radCells + 2);
          const phase1 = Math.random() * Math.PI * 2;
          const phase2 = Math.random() * Math.PI * 2;

          for (let dr = -span; dr <= span; dr++) {
            for (let dc = -span; dc <= span; dc++) {
              const r = cr + dr;
              const c = cc + dc;
              if (r < 4 || r >= this.rows - borderCells || c < borderCells || c >= this.cols - borderCells) continue;
              const idx = this._idx(c, r);
              if (this.solid[idx] !== 1) continue;
              const ang = Math.atan2(dr, dc);
              const wobble = 1 + 0.18 * Math.sin(ang * 3 + phase1) + 0.12 * Math.cos(ang * 5 + phase2);
              const ellipDist = Math.hypot(dc / (radCells * 1.18 * wobble), dr / (radCells * 0.86 * wobble));
              if (ellipDist <= 1.0) {
                this.solid[idx] = 0;
                this.hp[idx] = 0;
                this.maxHp[idx] = 0;
              }
            }
          }

          featureZones.push({ x: wx, y: wy, r: radPx + 40, type: 'cave' });
          caves.push({ x: wx, y: wy, radPx, mr, lIdx, layer });
          break;
        }
      }
    }

    // 2Б. Кластеры богатых жил (Risk vs Reward: 3–4 ценные жилы внутри кольца особо твёрдой породы)
    for (let lIdx = 1; lIdx < LAYERS.length; lIdx++) {
      const layer = LAYERS[lIdx];
      const minMr = Math.max(22, layer.minRow + 2);
      const maxMr = Math.min(this.meterRows - 6, layer.maxRow - 2);
      if (maxMr <= minMr) continue;

      const pocketCount = 2 + (Math.random() < 0.45 ? 1 : 0);
      for (let n = 0; n < pocketCount; n++) {
        for (let attempt = 0; attempt < 20; attempt++) {
          const mr = minMr + Math.random() * (maxMr - minMr);
          const mc = 4 + Math.random() * (this.meterCols - 8);
          const wx = mc * TILE_SIZE;
          const wy = mr * TILE_SIZE;
          const outerCells = 4.3;
          const innerCells = 2.4;
          const outerPx = outerCells * CELL_SIZE;

          if (!isZoneFree(wx, wy, outerPx + 120)) continue;

          const cc = Math.floor(wx / CELL_SIZE);
          const cr = Math.floor(wy / CELL_SIZE);
          const span = Math.ceil(outerCells + 1);
          const shellHp = layer.hardness * 0.42 * 2.35;

          for (let dr = -span; dr <= span; dr++) {
            for (let dc = -span; dc <= span; dc++) {
              const r = cr + dr;
              const c = cc + dc;
              if (r < 4 || r >= this.rows - borderCells || c < borderCells || c >= this.cols - borderCells) continue;
              const idx = this._idx(c, r);
              if (this.solid[idx] !== 1) continue;
              const dist = Math.hypot(dc, dr);
              if (dist >= innerCells && dist <= outerCells) {
                this.solid[idx] = 5; // Усиленная порода-оболочка кармана
                this.hp[idx] = shellHp;
                this.maxHp[idx] = shellHp;
              }
            }
          }

          // 3–4 ценные руды прямо в сердце кармана!
          const richOre = pickOreForRow(mr, true);
          const count = 3 + (Math.random() < 0.5 ? 1 : 0);
          for (let k = 0; k < count; k++) {
            const a = (k / count) * Math.PI * 2 + Math.random() * 0.4;
            const d = 18 + Math.random() * 24;
            this._addOreDeposit(richOre.id, wx + Math.cos(a) * d, wy + Math.sin(a) * d, null, {
              inPocket: true,
              scale: 0.96 + Math.random() * 0.24,
            });
          }

          featureZones.push({ x: wx, y: wy, r: outerPx + 24, type: 'pocket' });
          break;
        }
      }
    }

    // 2В. Твёрдые валуны (гранитные глыбы глубже 45 м — огибать, взрывать Динамитом или бить мощным буром)
    const boulderTarget = 42;
    for (let n = 0; n < boulderTarget; n++) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const mr = 45 + Math.random() * (this.meterRows - 52);
        const mc = 3.5 + Math.random() * (this.meterCols - 7);
        const wx = mc * TILE_SIZE;
        const wy = mr * TILE_SIZE;
        const radCells = 2.0 + Math.random() * 1.15;
        const radPx = radCells * CELL_SIZE;

        if (!isZoneFree(wx, wy, radPx + 72)) continue;

        const cc = Math.floor(wx / CELL_SIZE);
        const cr = Math.floor(wy / CELL_SIZE);
        const span = Math.ceil(radCells + 1);
        const phase = Math.random() * Math.PI * 2;
        const bLayer = LAYERS[this._layerIndexFor(cc, cr)];
        const boulderHp = bLayer.hardness * 2.15;

        for (let dr = -span; dr <= span; dr++) {
          for (let dc = -span; dc <= span; dc++) {
            const r = cr + dr;
            const c = cc + dc;
            if (r < 4 || r >= this.rows - borderCells || c < borderCells || c >= this.cols - borderCells) continue;
            const idx = this._idx(c, r);
            if (this.solid[idx] !== 1) continue;
            const ang = Math.atan2(dr, dc);
            const wobble = 1 + 0.14 * Math.sin(ang * 4 + phase);
            if (Math.hypot(dc, dr) <= radCells * wobble) {
              this.solid[idx] = 4; // Твёрдый валун
              this.hp[idx] = boulderHp;
              this.maxHp[idx] = boulderHp;
            }
          }
        }

        featureZones.push({ x: wx, y: wy, r: radPx + 20, type: 'boulder' });
        break;
      }
    }

    // 2Г. Наполняем природные пещеры сокровищами: Гигантская жеода / богатая россыпь / Древняя капсула
    for (const cave of caves) {
      const roll = Math.random();
      if (roll < 0.46) {
        // Гигантский кристалл-жеода (высверливается ~2–3 сек, даёт сразу 3–4 руды!)
        const geodeOre = pickOreForRow(cave.mr, true);
        const yieldCount = 3 + (Math.random() < 0.45 ? 1 : 0);
        this._addOreDeposit(geodeOre.id, cave.x, cave.y + cave.radPx * 0.18, 2, {
          isGeode: true,
          yieldCount,
          scale: 1.56,
          radius: 36,
          mineHp: geodeOre.mineHp * 3.1,
        });
      } else if (roll < 0.80) {
        // Скопление из 3–4 повышенных руд внутри пещеры
        const count = 3 + (Math.random() < 0.5 ? 1 : 0);
        for (let k = 0; k < count; k++) {
          const a = (k / count) * Math.PI * 2 + Math.random() * 0.45;
          const d = cave.radPx * (0.35 + Math.random() * 0.38);
          const caveOre = pickOreForRow(cave.mr, true);
          this._addOreDeposit(caveOre.id, cave.x + Math.cos(a) * d, cave.y + Math.sin(a) * d, null, {
            scale: 0.95 + Math.random() * 0.28,
          });
        }
      } else {
        // Древняя капсула (даёт крупный денежный бонус + полезный расходник!)
        const rewardMoney = Math.round(140 * Math.pow(1.62, cave.lIdx));
        const tpForCave =
          cave.mr > 150
            ? 'teleport_200'
            : cave.mr > 100
            ? 'teleport_150'
            : cave.mr > 50
            ? 'teleport_100'
            : 'teleport_50';
        const pool = cave.mr >= 75 ? [tpForCave, 'dynamite', 'drone', 'canister'] : [tpForCave, 'dynamite', 'canister'];
        const rewardItem = pool[Math.floor(Math.random() * pool.length)];
        this._addOreDeposit('capsule', cave.x, cave.y + cave.radPx * 0.12, 0, {
          isCapsule: true,
          scale: 1.1,
          radius: 30,
          mineHp: Math.max(2.4, cave.layer.hardness * 1.35),
          hardness: cave.layer.hardness * 1.1,
          rewardMoney,
          rewardItem,
        });
      }
    }

    // === 3. ОБЫЧНАЯ ГЕНЕРАЦИЯ РУДНЫХ ЖИЛ (пониженная плотность + колоколообразные веса) ===
    const placedCenters = this.ores.map((o) => ({ x: o.x, y: o.y }));

    for (let mr = 2; mr < this.meterRows - 2; mr++) {
      // Общая плотность руды: ~7.2% сверху до ~9.4% в глубоких слоях
      const depthFrac = mr / this.meterRows;
      const tileDensity = 0.072 + depthFrac * 0.022;

      for (let mc = 1; mc < this.meterCols - 1; mc++) {
        // Не спавним прямо в пустом стволе лифта
        if (mr <= shaftMeterBottom && Math.abs(mc - centerMeterCol) <= 1) continue;

        if (Math.random() >= tileDensity) continue;

        const chosenOre = pickOreForRow(mr, false);
        if (!chosenOre) continue;

        const wx = (mc + 0.22 + Math.random() * 0.56) * TILE_SIZE;
        const wy = (mr + 0.22 + Math.random() * 0.56) * TILE_SIZE;

        // Не спавним обычные руды внутри валунов, пещер и карманов
        const cc = Math.floor(wx / CELL_SIZE);
        const cr = Math.floor(wy / CELL_SIZE);
        if (this.solid[this._idx(cc, cr)] !== 1) continue;

        // Проверка увеличенного минимального расстояния, чтобы жилы не слипались
        let tooClose = false;
        for (let k = placedCenters.length - 1; k >= Math.max(0, placedCenters.length - 56); k--) {
          const p = placedCenters[k];
          if (Math.hypot(p.x - wx, p.y - wy) < 94) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;
        placedCenters.push({ x: wx, y: wy });

        this._addOreDeposit(chosenOre.id, wx, wy);
      }
    }

    // Несколько скромных стартовых угольных жил рядом со входом для ориентира в первом спуске
    const spawnX = (this.cols / 2) * CELL_SIZE;
    this._addOreDeposit('coal', spawnX - 168, 195, 1);
    this._addOreDeposit('coal', spawnX + 174, 276, 0);
    this._addOreDeposit('coal', spawnX - 142, 392, 2);
  }

  _addOreDeposit(oreId, wx, wy, forcedVariant = null, opts = {}) {
    const ore = ORES[oreId];
    const seed = Math.random();
    // 3 разных визуальных типа руды: 0 = кластер-спрайт, 1 = ломаная жила в трещине, 2 = жеода / двойной кластер
    const variant =
      forcedVariant !== null ? forcedVariant : Math.floor(Math.random() * 3);
    const maxHp = opts.mineHp !== undefined ? opts.mineHp : ore ? ore.mineHp : 1.0;
    const deposit = {
      id: this.ores.length,
      oreId,
      x: wx,
      y: wy,
      variant,
      angle: opts.isCapsule ? 0 : (Math.random() - 0.5) * 0.65,
      scale: opts.scale !== undefined ? opts.scale : 0.84 + Math.random() * 0.34,
      flipX: Math.random() < 0.5 ? -1 : 1,
      seed,
      collected: false,
      radius: opts.radius !== undefined ? opts.radius : 26,
      hp: maxHp,
      maxHp,
      hitFlash: 0,
      lastHitTime: 0,
      isGeode: Boolean(opts.isGeode),
      yieldCount: opts.yieldCount || 1,
      inPocket: Boolean(opts.inPocket),
      isCapsule: Boolean(opts.isCapsule),
      hardness: opts.hardness !== undefined ? opts.hardness : ore ? ore.hardness : 1.0,
      rewardMoney: opts.rewardMoney || 0,
      rewardItem: opts.rewardItem || null,
    };

    this.ores.push(deposit);
    const cx = Math.floor(wx / (CHUNK_CELLS * CELL_SIZE));
    const cy = Math.floor(wy / (CHUNK_CELLS * CELL_SIZE));
    const key = `${cx}_${cy}`;
    if (!this.chunkOres.has(key)) this.chunkOres.set(key, []);
    this.chunkOres.get(key).push(deposit);
  }

  isSolid(c, r) {
    if (r < 0) return false;
    if (c < 0 || c >= this.cols || r >= this.rows) return true;
    return this.solid[this._idx(c, r)] !== 0;
  }

  isBorder(c, r) {
    if (r < 0) return false;
    if (c < 0 || c >= this.cols || r >= this.rows) return true;
    const s = this.solid[this._idx(c, r)];
    return s === 2 || s === 3;
  }

  isFoundation(c, r) {
    if (r < 0 || c < 0 || c >= this.cols || r >= this.rows) return false;
    return this.solid[this._idx(c, r)] === 3;
  }

  isBoulder(c, r) {
    if (r < 0 || c < 0 || c >= this.cols || r >= this.rows) return false;
    return this.solid[this._idx(c, r)] === 4;
  }

  isPocketShell(c, r) {
    if (r < 0 || c < 0 || c >= this.cols || r >= this.rows) return false;
    return this.solid[this._idx(c, r)] === 5;
  }

  // Взрыв Динамита C4: разрушает обычную породу, броню карманов и твёрдые валуны, оставляя руду целой!
  blastRadius(wx, wy, radiusPx) {
    const minC = Math.max(0, Math.floor((wx - radiusPx) / CELL_SIZE));
    const maxC = Math.min(this.cols - 1, Math.floor((wx + radiusPx) / CELL_SIZE));
    const minR = Math.max(0, Math.floor((wy - radiusPx) / CELL_SIZE));
    const maxR = Math.min(this.rows - 1, Math.floor((wy + radiusPx) / CELL_SIZE));
    const broken = [];

    let dirtyMinC = this.cols;
    let dirtyMaxC = -1;
    let dirtyMinR = this.rows;
    let dirtyMaxR = -1;
    const radiusSq = radiusPx * radiusPx;

    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const cx = (c + 0.5) * CELL_SIZE;
        const cy = (r + 0.5) * CELL_SIZE;
        const dx = cx - wx;
        const dy = cy - wy;
        if (dx * dx + dy * dy > radiusSq) continue;
        const idx = this._idx(c, r);
        const s = this.solid[idx];
        if (s === 1 || s === 4 || s === 5) {
          this.solid[idx] = 0;
          this.hp[idx] = 0;
          this.damagedCells.delete(idx);
          if (c < dirtyMinC) dirtyMinC = c;
          if (c > dirtyMaxC) dirtyMaxC = c;
          if (r < dirtyMinR) dirtyMinR = r;
          if (r > dirtyMaxR) dirtyMaxR = r;
          broken.push({
            col: c,
            row: r,
            cx,
            cy,
            wasBoulder: s === 4,
            layer: LAYERS[this.layerIdx[idx]],
          });
        }
      }
    }
    if (dirtyMaxC >= dirtyMinC) {
      this.markRectDirty(dirtyMinC, dirtyMinR, dirtyMaxC, dirtyMaxR, 3);
    }
    return broken;
  }

  getCellLayer(c, r) {
    if (r < 0) return LAYERS[0];
    const cc = Math.max(0, Math.min(this.cols - 1, c));
    const rr = Math.max(0, Math.min(this.rows - 1, r));
    return LAYERS[this.layerIdx[this._idx(cc, rr)]];
  }

  getCellHpRatio(c, r) {
    if (r < 0 || c < 0 || c >= this.cols || r >= this.rows) return 1;
    const idx = this._idx(c, r);
    const m = this.maxHp[idx];
    if (!m || !isFinite(m)) return 1;
    return Math.max(0, this.hp[idx] / m);
  }

  // Наносит урон микро-клетке и помечает нужные чанки как dirty
  damageCell(c, r, amount, drillPower = Infinity) {
    if (r < 0 || c < 0 || c >= this.cols || r >= this.rows) return null;
    const idx = this._idx(c, r);
    const s = this.solid[idx];
    if (s !== 1 && s !== 4 && s !== 5) return null;

    const layer = LAYERS[this.layerIdx[idx]];

    // Твёрдый валун (solid = 4): требует либо Динамит C4, либо высокий уровень бура!
    if (s === 4) {
      const requiredPower = layer.hardness * 1.75;
      if (drillPower < requiredPower) {
        return {
          broken: false,
          blockedBoulder: true,
          layer,
          effectiveHardness: layer.hardness * 2.2,
        };
      }
    }

    const effectiveHardness = s === 4 ? layer.hardness * 2.0 : s === 5 ? layer.hardness * 1.55 : layer.hardness;
    this.hp[idx] -= amount;

    if (this.hp[idx] <= 0) {
      this.solid[idx] = 0;
      this.hp[idx] = 0;
      this.damagedCells.delete(idx);
      this.markAreaDirty(c, r, 3);
      return { broken: true, blockedBoulder: false, layer, effectiveHardness };
    } else {
      // Клетка ещё цела — не пересобираем весь чанк 384x384, а рисуем лёгкие трещины поверх неё!
      this.damagedCells.add(idx);
      return { broken: false, blockedBoulder: false, layer, effectiveHardness };
    }
  }

  // Автоматически удаляет связные оторванные куски породы, у которых итоговая длина ИЛИ ширина <= 2 микро-клеток
  cleanupThinFragments(brokenCells) {
    if (!brokenCells || brokenCells.length === 0) return [];

    this._curStamp = (this._curStamp + 1) >>> 0;
    if (this._curStamp === 0) {
      this._visitStamp.fill(0);
      this._curStamp = 1;
    }
    const stamp = this._curStamp;
    const visitStamp = this._visitStamp;
    const queue = this._bfsQueue;
    const comp = this._compBuf;
    const cols = this.cols;
    const rows = this.rows;
    const solid = this.solid;

    const removed = [];
    const MAX_COMP_CELLS = 200;
    let dirtyMinC = cols;
    let dirtyMaxC = -1;
    let dirtyMinR = rows;
    let dirtyMaxR = -1;

    const dirX = [1, -1, 0, 0];
    const dirY = [0, 0, 1, -1];

    // Проверяем всех твёрдых соседей разрушенных клеток
    for (let b = 0; b < brokenCells.length; b++) {
      const origin = brokenCells[b];
      for (let d = 0; d < 4; d++) {
        const sc = origin.col + dirX[d];
        const sr = origin.row + dirY[d];
        if (sc < 0 || sc >= cols || sr < 0 || sr >= rows) continue;
        const sIdx = sr * cols + sc;
        if (solid[sIdx] !== 1 || visitStamp[sIdx] === stamp) continue;

        // Flood-fill связного куска породы на типизированных буферах
        visitStamp[sIdx] = stamp;
        queue[0] = sIdx;
        let head = 0;
        let tail = 1;
        let compLen = 0;
        let tooBigOrAnchored = false;

        while (head < tail) {
          const curIdx = queue[head++];
          comp[compLen++] = curIdx;
          if (compLen > MAX_COMP_CELLS) {
            tooBigOrAnchored = true;
            break;
          }

          const curR = (curIdx / cols) | 0;
          const curC = curIdx - curR * cols;

          for (let nd = 0; nd < 4; nd++) {
            const nc = curC + dirX[nd];
            const nr = curR + dirY[nd];
            if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) {
              tooBigOrAnchored = true;
              break;
            }
            const nIdx = nr * cols + nc;
            const val = solid[nIdx];
            if (val === 2 || val === 3) {
              tooBigOrAnchored = true;
              break;
            }
            if (val === 1 && visitStamp[nIdx] !== stamp) {
              visitStamp[nIdx] = stamp;
              if (tail < queue.length) {
                queue[tail++] = nIdx;
              } else {
                tooBigOrAnchored = true;
                break;
              }
            }
          }
          if (tooBigOrAnchored) break;
        }

        if (tooBigOrAnchored) continue;

        // Проверяем, есть ли внутри куска хотя бы одно плотное ядро 3×3
        let has3x3Core = false;
        for (let k = 0; k < compLen; k++) {
          const itemIdx = comp[k];
          const ir = (itemIdx / cols) | 0;
          const ic = itemIdx - ir * cols;
          let full3x3 = true;
          for (let oy = -1; oy <= 1 && full3x3; oy++) {
            for (let ox = -1; ox <= 1; ox++) {
              if (!this.isSolid(ic + ox, ir + oy)) {
                full3x3 = false;
                break;
              }
            }
          }
          if (full3x3) {
            has3x3Core = true;
            break;
          }
        }

        if (!has3x3Core) {
          for (let k = 0; k < compLen; k++) {
            const itemIdx = comp[k];
            const ir = (itemIdx / cols) | 0;
            const ic = itemIdx - ir * cols;
            solid[itemIdx] = 0;
            this.hp[itemIdx] = 0;
            this.damagedCells.delete(itemIdx);
            if (ic < dirtyMinC) dirtyMinC = ic;
            if (ic > dirtyMaxC) dirtyMaxC = ic;
            if (ir < dirtyMinR) dirtyMinR = ir;
            if (ir > dirtyMaxR) dirtyMaxR = ir;
            removed.push({
              col: ic,
              row: ir,
              layer: LAYERS[this.layerIdx[itemIdx]],
              cx: (ic + 0.5) * CELL_SIZE,
              cy: (ir + 0.5) * CELL_SIZE,
            });
          }
        }
      }
    }

    if (dirtyMaxC >= dirtyMinC) {
      this.markRectDirty(dirtyMinC, dirtyMinR, dirtyMaxC, dirtyMaxR, 3);
    }

    return removed;
  }

  markRectDirty(minC, minR, maxC, maxR, pad = 2) {
    this.terrainRevision++;
    const minCx = Math.max(0, Math.floor((minC - pad) / CHUNK_CELLS));
    const maxCx = Math.min(this.chunkCols - 1, Math.floor((maxC + pad) / CHUNK_CELLS));
    const minCy = Math.max(0, Math.floor((minR - pad) / CHUNK_CELLS));
    const maxCy = Math.min(this.chunkRows - 1, Math.floor((maxR + pad) / CHUNK_CELLS));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        this.chunkDirty[cy * this.chunkCols + cx] = 1;
      }
    }
  }

  markAreaDirty(c, r, pad = 2) {
    this.markRectDirty(c, r, c, r, pad);
  }

  // Проверяет, открыта ли точка (рядом с выкопанным воздухом) для освещения руд
  isNearAir(wx, wy, cellRadius = 2) {
    const cc = Math.floor(wx / CELL_SIZE);
    const rr = Math.floor(wy / CELL_SIZE);
    if (rr <= 1) return true;
    for (let dy = -cellRadius; dy <= cellRadius; dy++) {
      for (let dx = -cellRadius; dx <= cellRadius; dx++) {
        if (!this.isSolid(cc + dx, rr + dy)) return true;
      }
    }
    return false;
  }

  // Возвращает несобранные руды в видимых чанках
  getOresInChunk(cx, cy) {
    return this.chunkOres.get(`${cx}_${cy}`) || [];
  }
}
