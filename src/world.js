import {
  TILE_SIZE,
  CELL_SIZE,
  CELLS_PER_METER,
  CHUNK_CELLS,
  WORLD_COLS,
  MAX_ROWS,
  LAYERS,
  ORES,
} from './config.js';

export class World {
  constructor() {
    this.meterCols = WORLD_COLS;
    this.meterRows = MAX_ROWS;
    this.cols = WORLD_COLS * CELLS_PER_METER; // 256 микро-клеток
    this.rows = MAX_ROWS * CELLS_PER_METER; // 800 микро-клеток
    this.chunkCols = Math.ceil(this.cols / CHUNK_CELLS);
    this.chunkRows = Math.ceil(this.rows / CHUNK_CELLS);

    this.solid = new Uint8Array(this.cols * this.rows); // 0=пусто, 1=порода, 2=бронеграница
    this.layerIdx = new Uint8Array(this.cols * this.rows);
    this.hp = new Float32Array(this.cols * this.rows);
    this.maxHp = new Float32Array(this.cols * this.rows);
    this.chunkDirty = new Uint8Array(this.chunkCols * this.chunkRows);

    this.ores = [];
    this.chunkOres = new Map();

    this.generate();
  }

  _idx(c, r) {
    return r * this.cols + c;
  }

  _layerIndexFor(c, r) {
    // Органичная волнистая граница между геологическими слоями
    const wave =
      Math.sin(c * 0.085) * 1.65 +
      Math.sin(c * 0.21 + 1.3) * 0.85 +
      Math.cos(c * 0.041 - 0.7) * 1.1;
    const meterRow = r / CELLS_PER_METER + wave;
    for (let i = 0; i < LAYERS.length; i++) {
      if (meterRow <= LAYERS[i].maxRow) return i;
    }
    return LAYERS.length - 1;
  }

  generate() {
    this.ores = [];
    this.chunkOres.clear();
    this.chunkDirty.fill(1);

    const centerCell = Math.floor(this.cols / 2);
    const borderCells = CELLS_PER_METER; // 1 метр бронестенки по бокам и снизу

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

        // Стартовый бетонный ствол шахты под копром (ширина 8 клеток = 192px, глубина 8 клеток = 192px)
        const inShaftX = c >= centerCell - 4 && c < centerCell + 4;
        const inShaftY = r < 8;
        // Лёгкое органичное закругление дна ствола
        const shaftFloorRound =
          r === 8 && c >= centerCell - 3 && c < centerCell + 3;

        if ((inShaftX && inShaftY) || shaftFloorRound) {
          this.solid[idx] = 0;
          this.hp[idx] = 0;
          this.maxHp[idx] = 0;
          continue;
        }

        // Непробиваемый железобетонный фундамент под Куполом базы, Копром и Заправкой (чтобы не висели в воздухе!)
        const underSurfaceComplex =
          !inShaftX &&
          c >= centerCell - 31 &&
          c <= centerCell + 28 &&
          (r <= 1 ||
            // Опорные бетонные сваи, уходящие глубже под углами комплекса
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

    // Генерация разнообразных рудных жил, кристаллов и жеод
    const oreList = Object.values(ORES);
    const placedCenters = [];

    for (let mr = 1; mr < this.meterRows - 2; mr++) {
      for (let mc = 1; mc < this.meterCols - 1; mc++) {
        // Не спавним прямо в пустом стартовом стволе
        if (mr < 3 && Math.abs(mc - Math.floor(this.meterCols / 2)) <= 1) continue;

        let chosenOre = null;
        for (const candidate of oreList) {
          if (mr >= candidate.minRow && mr <= candidate.maxRow) {
            if (Math.random() < candidate.chance * 1.15) {
              chosenOre = candidate;
              break;
            }
          }
        }
        if (!chosenOre) continue;

        const wx = (mc + 0.25 + Math.random() * 0.5) * TILE_SIZE;
        const wy = (mr + 0.25 + Math.random() * 0.5) * TILE_SIZE;

        // Проверка минимального расстояния, чтобы жилы не слипались в кашу
        let tooClose = false;
        for (let k = placedCenters.length - 1; k >= Math.max(0, placedCenters.length - 28); k--) {
          const p = placedCenters[k];
          if (Math.hypot(p.x - wx, p.y - wy) < 58) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;
        placedCenters.push({ x: wx, y: wy });

        this._addOreDeposit(chosenOre.id, wx, wy);
      }
    }

    // Несколько гарантированных красивых стартовых жил по бокам шахты для сочного первого кадра
    const spawnX = (this.cols / 2) * CELL_SIZE;
    this._addOreDeposit('coal', spawnX - 148, 128, 1);
    this._addOreDeposit('iron', spawnX + 148, 140, 0);
    this._addOreDeposit('gold', spawnX - 245, 224, 1);
    this._addOreDeposit('ruby', spawnX + 245, 255, 2);
    this._addOreDeposit('gold', spawnX + 160, 295, 0);
  }

  _addOreDeposit(oreId, wx, wy, forcedVariant = null) {
    const seed = Math.random();
    // 3 разных визуальных типа руды: 0 = кластер-спрайт, 1 = ломаная жила в трещине, 2 = жеода / двойной кластер
    const variant =
      forcedVariant !== null ? forcedVariant : Math.floor(Math.random() * 3);
    const deposit = {
      id: this.ores.length,
      oreId,
      x: wx,
      y: wy,
      variant,
      angle: (Math.random() - 0.5) * 0.65,
      scale: 0.84 + Math.random() * 0.34,
      flipX: Math.random() < 0.5 ? -1 : 1,
      seed,
      collected: false,
      radius: 26,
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
  damageCell(c, r, amount) {
    if (r < 0 || c < 0 || c >= this.cols || r >= this.rows) return null;
    const idx = this._idx(c, r);
    if (this.solid[idx] !== 1) return null;

    this.hp[idx] -= amount;
    const layer = LAYERS[this.layerIdx[idx]];

    if (this.hp[idx] <= 0) {
      this.solid[idx] = 0;
      this.hp[idx] = 0;
      this.markAreaDirty(c, r, 3);
      return { broken: true, layer };
    } else {
      this.markAreaDirty(c, r, 0);
      return { broken: false, layer };
    }
  }

  markAreaDirty(c, r, pad = 2) {
    const minCx = Math.max(0, Math.floor((c - pad) / CHUNK_CELLS));
    const maxCx = Math.min(this.chunkCols - 1, Math.floor((c + pad) / CHUNK_CELLS));
    const minCy = Math.max(0, Math.floor((r - pad) / CHUNK_CELLS));
    const maxCy = Math.min(this.chunkRows - 1, Math.floor((r + pad) / CHUNK_CELLS));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        this.chunkDirty[cy * this.chunkCols + cx] = 1;
      }
    }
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
