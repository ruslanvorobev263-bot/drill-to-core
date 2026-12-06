import {
  TILE_SIZE,
  CELL_SIZE,
  CHUNK_CELLS,
  WORLD_COLS,
  MAX_ROWS,
  ORES,
  UPGRADE_DEFS,
  getUpgradeCost,
  getPlayerStats,
  getLayerAtRow,
} from './config.js';
import { loadProgress, saveProgress } from './storage.js';
import { audio } from './audio.js';
import { sdk } from './sdk.js';
import { World } from './world.js';
import { Effects } from './particles.js';
import { InputController } from './input.js';
import {
  renderSky,
  renderSurface,
  renderWorldChunks,
  renderOres,
  renderDrill,
  renderUndergroundAtmosphere,
} from './renderer.js';
import { DrillLighting3D } from './lighting3d.js';
import { loadSprites } from './sprites.js';

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');

    loadSprites();
    this.save = loadProgress();
    audio.setMuted(this.save.muted);

    this.world = new World();
    this.effects = new Effects();
    this.lighting = new DrillLighting3D();
    this.lighting.onToggle = (isOn) => audio.playLightToggle(isOn);
    this.input = new InputController(canvas);

    this.input.onAnyGesture = () => audio.init();
    this.input.onBaseShortcut = () => {
      if (this.state === 'PLAYING' && this.isUnderground()) {
        this.returnToBase();
      } else if (this.state === 'PLAYING' && !this.isUnderground()) {
        this.openBaseModal();
      }
    };

    const centerCol = Math.floor(WORLD_COLS / 2);
    this.spawnX = centerCol * TILE_SIZE;
    this.spawnY = -TILE_SIZE * 0.5;

    this.drill = {
      x: this.spawnX,
      y: this.spawnY,
      angle: 0, // стоит горизонтально на поверхности под копром
      bitSpin: 0,
      radius: 34,
      isDrilling: false,
    };

    this.smokeTimer = 0;
    this.breakSoundCooldown = 0;

    this.camera = {
      x: this.spawnX,
      y: this.spawnY - 165, // На старте (на поверхности) камера поднята выше к небу и горам
    };

    const stats = this.getStats();
    this.fuel = stats.maxFuel;
    this.cargo = []; // массив oreId
    this.state = 'PLAYING'; // 'PLAYING' | 'BASE_MODAL' | 'OUT_OF_FUEL'

    this.fullCargoWarnCooldown = 0;
    this.hardRockWarnCooldown = 0;

    this._bindUI();
    this._resize();
    // Сразу выставляем стартовую камеру высоко на поверхности (после расчёта viewH!)
    this.camera.y = this._getTargetCameraY();
    window.addEventListener('resize', () => this._resize());

    this._syncUI();
  }

  _getZoom() {
    return this.viewW < 640 ? 0.66 : 0.86;
  }

  getStats() {
    return getPlayerStats(this.save.levels);
  }

  isUnderground() {
    return this.drill.y > 0;
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.viewW = w;
    this.viewH = h;
  }

  _bindUI() {
    this.ui = {
      money: document.getElementById('ui-money'),
      depth: document.getElementById('ui-depth'),
      maxDepth: document.getElementById('ui-max-depth'),
      fuelText: document.getElementById('ui-fuel-text'),
      fuelFill: document.getElementById('ui-fuel-fill'),
      cargoText: document.getElementById('ui-cargo-text'),
      cargoFill: document.getElementById('ui-cargo-fill'),
      layerBadge: document.getElementById('layer-badge'),
      btnMute: document.getElementById('btn-mute'),
      btnRefuelAd: document.getElementById('btn-refuel-ad'),
      btnReturnBase: document.getElementById('btn-return-base'),
      btnOpenUpgrades: document.getElementById('btn-open-upgrades'),

      modalBase: document.getElementById('modal-base'),
      btnCloseBase: document.getElementById('btn-close-base'),
      btnStartDig: document.getElementById('btn-start-dig'),
      cargoSellBox: document.getElementById('cargo-sell-box'),
      sellBreakdown: document.getElementById('sell-breakdown'),
      sellValue: document.getElementById('sell-value'),
      sellValueX2: document.getElementById('sell-value-x2'),
      btnSellNormal: document.getElementById('btn-sell-normal'),
      btnSellX2: document.getElementById('btn-sell-x2'),
      upgradesGrid: document.getElementById('upgrades-grid'),

      modalOof: document.getElementById('modal-out-of-fuel'),
      oofDepth: document.getElementById('oof-depth'),
      btnOofRefuel: document.getElementById('btn-oof-refuel'),
      btnOofBase: document.getElementById('btn-oof-base'),
    };

    this.ui.btnMute.textContent = this.save.muted ? '🔇' : '🔊';
    this.ui.btnMute.addEventListener('click', () => {
      audio.init();
      this.save.muted = !this.save.muted;
      audio.setMuted(this.save.muted);
      this.ui.btnMute.textContent = this.save.muted ? '🔇' : '🔊';
      saveProgress(this.save);
    });

    this.ui.btnReturnBase.addEventListener('click', () => {
      audio.init();
      this.returnToBase();
    });

    this.ui.btnOpenUpgrades.addEventListener('click', () => {
      audio.init();
      this.openBaseModal();
    });

    this.ui.btnCloseBase.addEventListener('click', () => this.closeBaseModal());
    this.ui.btnStartDig.addEventListener('click', () => this.closeBaseModal());

    this.ui.btnSellNormal.addEventListener('click', () => this._sellCargo(1));
    this.ui.btnSellX2.addEventListener('click', () => {
      sdk.showRewardedAd('double_sell', () => this._sellCargo(2));
    });

    this.ui.btnRefuelAd.addEventListener('click', () => {
      sdk.showRewardedAd('refuel', () => this._refuelInMine(0.75));
    });

    this.ui.btnOofRefuel.addEventListener('click', () => {
      sdk.showRewardedAd('refuel', () => {
        this.ui.modalOof.classList.add('hidden');
        this.state = 'PLAYING';
        this._refuelInMine(0.7);
      });
    });

    this.ui.btnOofBase.addEventListener('click', () => {
      this.ui.modalOof.classList.add('hidden');
      this.returnToBase();
    });
  }

  _refuelInMine(fraction) {
    const stats = this.getStats();
    this.fuel = Math.min(stats.maxFuel, this.fuel + stats.maxFuel * fraction);
    audio.playUpgrade();
    this.effects.spawnFloatingText(this.drill.x, this.drill.y - 24, '⛽ Топливо пополнено!', '#4ade80');
    this._syncUI();
  }

  returnToBase() {
    audio.playReturnBase();
    this.drill.x = this.spawnX;
    this.drill.y = this.spawnY;
    this.drill.angle = 0;
    this.fuel = this.getStats().maxFuel;
    this.openBaseModal();
    this._syncUI();
  }

  openBaseModal() {
    this.state = 'BASE_MODAL';
    this.fuel = this.getStats().maxFuel;
    this._renderBaseModal();
    this.ui.modalBase.classList.remove('hidden');
  }

  closeBaseModal() {
    this.ui.modalBase.classList.add('hidden');
    this.state = 'PLAYING';
    this._syncUI();
  }

  _calculateCargoValue() {
    const mult = this.getStats().priceMultiplier;
    let total = 0;
    const counts = {};
    for (const oreId of this.cargo) {
      counts[oreId] = (counts[oreId] || 0) + 1;
      total += ORES[oreId].value * mult;
    }
    return { total: Math.round(total), counts };
  }

  _sellCargo(multiplier = 1) {
    if (this.cargo.length === 0) return;
    const { total } = this._calculateCargoValue();
    const earned = total * multiplier;
    this.save.money += earned;
    this.cargo = [];
    saveProgress(this.save);
    audio.playSell();
    this.effects.spawnFloatingText(this.drill.x, this.drill.y - 26, `+${earned} 🪙`, '#ffd166');
    this._renderBaseModal();
    this._syncUI();
  }

  _buyUpgrade(upgradeId) {
    const def = UPGRADE_DEFS.find((u) => u.id === upgradeId);
    if (!def) return;
    const lvl = this.save.levels[upgradeId] || 1;
    if (lvl >= def.maxLevel) return;
    const cost = getUpgradeCost(def, lvl);
    if (this.save.money < cost) return;

    this.save.money -= cost;
    this.save.levels[upgradeId] = lvl + 1;
    this.fuel = this.getStats().maxFuel;
    saveProgress(this.save);
    audio.playUpgrade();
    this._renderBaseModal();
    this._syncUI();
  }

  _renderBaseModal() {
    const hasCargo = this.cargo.length > 0;

    // Блокируем выход в шахту, пока не продана руда
    this.ui.btnCloseBase.classList.toggle('hidden', hasCargo);
    this.ui.btnStartDig.disabled = hasCargo;
    this.ui.btnStartDig.textContent = hasCargo ? 'Сначала продайте руду' : 'В шахту!';

    // Блок продажи груза
    if (hasCargo) {
      const { total, counts } = this._calculateCargoValue();
      this.ui.cargoSellBox.classList.remove('hidden');
      this.ui.sellValue.textContent = total;
      this.ui.sellValueX2.textContent = total * 2;
      this.ui.sellBreakdown.innerHTML = Object.entries(counts)
        .map(([oreId, count]) => {
          const ore = ORES[oreId];
          return `<span class="ore-chip">${ore.icon} ${ore.name} ×${count}</span>`;
        })
        .join('');
    } else {
      this.ui.cargoSellBox.classList.add('hidden');
    }

    // Карточки улучшений
    this.ui.upgradesGrid.innerHTML = UPGRADE_DEFS.map((def) => {
      const lvl = this.save.levels[def.id] || 1;
      const isMax = lvl >= def.maxLevel;
      const cost = getUpgradeCost(def, lvl);
      const canBuy = !isMax && this.save.money >= cost;

      return `
        <div class="upgrade-card">
          <div>
            <div class="upgrade-top">
              <span class="upgrade-name">${def.icon} ${def.name}</span>
              <span class="upgrade-lvl">Ур. ${lvl}${isMax ? ' MAX' : ''}</span>
            </div>
            <p class="upgrade-desc">${def.describe(lvl)}</p>
          </div>
          <button
            class="upgrade-buy-btn"
            data-upgrade="${def.id}"
            ${canBuy ? '' : 'disabled'}
          >
            ${isMax ? 'Максимум' : `Улучшить • ${cost} 🪙`}
          </button>
        </div>
      `;
    }).join('');

    this.ui.upgradesGrid.querySelectorAll('.upgrade-buy-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._buyUpgrade(btn.dataset.upgrade));
    });
  }

  _syncUI() {
    const stats = this.getStats();
    const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));
    if (depthMeters > this.save.maxDepth) {
      this.save.maxDepth = depthMeters;
      saveProgress(this.save);
    }

    this.ui.money.textContent = this.save.money;
    this.ui.depth.textContent = `${depthMeters} м`;
    this.ui.maxDepth.textContent = `(рек: ${this.save.maxDepth} м)`;

    const fuelPct = Math.max(0, Math.min(100, (this.fuel / stats.maxFuel) * 100));
    this.ui.fuelText.textContent = `${Math.ceil(this.fuel)} / ${stats.maxFuel}`;
    this.ui.fuelFill.style.width = `${fuelPct}%`;

    const cargoPct = Math.max(0, Math.min(100, (this.cargo.length / stats.maxCargo) * 100));
    this.ui.cargoText.textContent = `${this.cargo.length} / ${stats.maxCargo}`;
    this.ui.cargoFill.style.width = `${cargoPct}%`;

    const row = Math.floor(this.drill.y / TILE_SIZE);
    const layer = getLayerAtRow(row);
    this.ui.layerBadge.textContent = layer.name;

    const underground = this.isUnderground();
    this.ui.btnReturnBase.classList.toggle('hidden', !underground);
    this.ui.btnOpenUpgrades.classList.toggle('hidden', underground);
    this.ui.btnRefuelAd.classList.toggle('hidden', !underground || fuelPct > 55);
  }

  _getTargetCameraY() {
    // На поверхности поднимаем камеру ВЫШЕ центра по вертикали (поверхность уходит к ~78% высоты экрана,
    // открывая всё небо, Луну, облака и горы); при спуске вниз плавно возвращаем камеру точно в центр бура!
    const surfaceBlend = 1 - Math.max(0, Math.min(1, (this.drill.y - 5) / 340));
    const zoom = this._getZoom();
    const lift = (this.viewH / zoom) * 0.285;
    return this.drill.y - lift * surfaceBlend;
  }

  update(dt) {
    this.effects.update(dt);
    if (this.fullCargoWarnCooldown > 0) this.fullCargoWarnCooldown -= dt;
    if (this.hardRockWarnCooldown > 0) this.hardRockWarnCooldown -= dt;
    if (this.breakSoundCooldown > 0) this.breakSoundCooldown -= dt;

    if (this.state !== 'PLAYING') {
      // Плавная камера и 3D-свет даже на паузе/при возврате на базу
      this.lighting.update(dt, this.drill);
      this.camera.x += (this.drill.x - this.camera.x) * Math.min(1, dt * 8);
      this.camera.y += (this._getTargetCameraY() - this.camera.y) * Math.min(1, dt * 6);
      return;
    }

    const stats = this.getStats();
    const dir = this.input.getDirection();
    const moving = Math.hypot(dir.x, dir.y) > 0.05;

    this.drill.isDrilling = false;

    if (moving) {
      this.drill.angle = Math.atan2(dir.y, dir.x);
      this.drill.bitSpin += dt * 22;

      const moveSpeed = stats.drillSpeed;
      const dx = dir.x * moveSpeed * dt;
      const dy = dir.y * moveSpeed * dt;

      // Пошаговое органичное движение с бурением микро-клеток по кругу
      const drilledX = this._moveAxis(dx, 0, dt, stats);
      const drilledY = this._moveAxis(0, dy, dt, stats);
      this.drill.isDrilling = drilledX || drilledY;

      // Сбор открытых рудных жил и кристаллов, до которых дотянулся бур
      this._collectNearbyOres(stats);

      // Выхлопной дым из двойных труб бура
      this.smokeTimer -= dt;
      if (this.smokeTimer <= 0) {
        this.smokeTimer = this.drill.isDrilling ? 0.08 : 0.16;
        const flip = Math.cos(this.drill.angle) < -0.05 ? -1 : 1;
        const cosA = Math.cos(this.drill.angle);
        const sinA = Math.sin(this.drill.angle);
        // Локальная точка труб: (-46, -44 * flip)
        const sx = this.drill.x + (-46 * cosA - -44 * flip * sinA);
        const sy = this.drill.y + (-46 * sinA + -44 * flip * cosA);
        this.effects.spawnSmoke(sx, sy, 1);
      }

      // Расход топлива только под землёй
      if (this.isUnderground()) {
        const drainRate = this.drill.isDrilling ? 4.6 : 2.1;
        this.fuel = Math.max(0, this.fuel - drainRate * dt);
        if (this.fuel <= 0) {
          this._triggerOutOfFuel();
        }
      } else {
        // На поверхности топливо мгновенно пополняется
        this.fuel = stats.maxFuel;
        // Если выехали на поверхность с рудой — сразу открываем продажу
        if (this.cargo.length > 0 && this.drill.y < -TILE_SIZE * 0.45) {
          this.openBaseModal();
        }
      }
    } else {
      // Если стоим на поверхности — бак полный
      if (!this.isUnderground()) {
        this.fuel = stats.maxFuel;
      }
    }

    // Ограничение по небу и границам мира
    this.drill.y = Math.max(-TILE_SIZE * 0.56, this.drill.y);
    this.drill.x = Math.max(TILE_SIZE + this.drill.radius, Math.min((WORLD_COLS - 1) * TILE_SIZE - this.drill.radius, this.drill.x));

    // Проверка достижения ядра
    const currentRow = Math.floor(this.drill.y / TILE_SIZE);
    if (!this.save.coreReached && currentRow >= MAX_ROWS - 3) {
      this.save.coreReached = true;
      this.save.money += 2000;
      saveProgress(this.save);
      audio.playSell();
      this.effects.spawnFloatingText(this.drill.x, this.drill.y - 30, '🌋 ЯДРО ДОСТИГНУТО! +2000 🪙', '#fde047');
    }

    // Обновляем 3D-освещение бура (автоматическое включение под землёй и выключение на поверхности)
    this.lighting.update(dt, this.drill);

    // Камера (на поверхности выше, при спуске в шахту плавно следует за буром)
    this.camera.x += (this.drill.x - this.camera.x) * Math.min(1, dt * 8);
    this.camera.y += (this._getTargetCameraY() - this.camera.y) * Math.min(1, dt * 6);

    this._syncUI();
  }

  _moveAxis(dx, dy, dt, stats) {
    const nextX = this.drill.x + dx;
    const nextY = this.drill.y + dy;
    const r = this.drill.radius;

    const minCol = Math.floor((nextX - r) / CELL_SIZE);
    const maxCol = Math.floor((nextX + r) / CELL_SIZE);
    const minRow = Math.floor((nextY - r) / CELL_SIZE);
    const maxRow = Math.floor((nextY + r) / CELL_SIZE);

    const touchedCells = [];
    let hitBorder = false;

    for (let row = minRow; row <= maxRow; row++) {
      if (row < 0) continue;
      for (let col = minCol; col <= maxCol; col++) {
        if (!this.world.isSolid(col, row)) continue;
        // Проверяем попадание микро-клетки в круг бура для плавных органичных туннелей
        const cx = (col + 0.5) * CELL_SIZE;
        const cy = (row + 0.5) * CELL_SIZE;
        if (Math.hypot(cx - nextX, cy - nextY) <= r + CELL_SIZE * 0.42) {
          if (this.world.isBorder(col, row)) {
            hitBorder = true;
            break;
          }
          touchedCells.push({ col, row, cx, cy });
        }
      }
      if (hitBorder) break;
    }

    if (hitBorder) {
      return false;
    }

    if (touchedCells.length === 0) {
      this.drill.x = nextX;
      this.drill.y = nextY;
      return false;
    }

    // Бурим все задетые микро-клетки породы одновременно
    let maxHardness = 1;
    let brokenCount = 0;
    const baseDamage = Math.max(stats.drillPower * 0.45, stats.drillPower) * dt * 3.1;

    for (const cell of touchedCells) {
      const res = this.world.damageCell(cell.col, cell.row, baseDamage);
      if (!res) continue;
      if (res.layer.hardness > maxHardness) maxHardness = res.layer.hardness;
      if (res.broken) {
        brokenCount++;
        if (Math.random() < 0.7) {
          this.effects.spawnChips(cell.cx, cell.cy, res.layer.speckle, 2);
        }
      }
    }

    const powerRatio = stats.drillPower / maxHardness;
    audio.playDrillTick(maxHardness);
    this.effects.addShake(Math.min(5.0, 1.6 + maxHardness * 0.32), 0.09);

    if (brokenCount > 0 && this.breakSoundCooldown <= 0) {
      this.breakSoundCooldown = 0.08;
      audio.playBreakBlock();
    }

    // Горячие оранжевые искры прямо от острия титанового шнека
    const tipX = this.drill.x + Math.cos(this.drill.angle) * 84;
    const tipY = this.drill.y + Math.sin(this.drill.angle) * 84;
    if (Math.random() < 0.8) {
      this.effects.spawnSparks(tipX, tipY, this.drill.angle + Math.PI, 3);
    }

    if (powerRatio < 0.45 && this.hardRockWarnCooldown <= 0) {
      this.hardRockWarnCooldown = 2.5;
      this.effects.spawnFloatingText(this.drill.x, this.drill.y - 32, 'Твёрдая порода!', '#fca5a5');
    }

    if (brokenCount === touchedCells.length) {
      this.drill.x = nextX;
      this.drill.y = nextY;
    } else {
      // Плавное продвижение сквозь разрыхляемую породу
      const advance = brokenCount > 0 ? 0.42 : 0.16;
      this.drill.x += dx * advance;
      this.drill.y += dy * advance;
    }

    return true;
  }

  _collectNearbyOres(stats) {
    const chunkPx = CHUNK_CELLS * CELL_SIZE;
    const cx = Math.floor(this.drill.x / chunkPx);
    const cy = Math.floor(this.drill.y / chunkPx);
    const noseX = this.drill.x + Math.cos(this.drill.angle) * 32;
    const noseY = this.drill.y + Math.sin(this.drill.angle) * 32;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.world.getOresInChunk(cx + dx, cy + dy);
        for (const dep of list) {
          if (dep.collected) continue;
          const dist = Math.min(
            Math.hypot(dep.x - this.drill.x, dep.y - this.drill.y),
            Math.hypot(dep.x - noseX, dep.y - noseY)
          );
          if (dist <= this.drill.radius + dep.radius) {
            const ore = ORES[dep.oreId];
            if (this.cargo.length < stats.maxCargo) {
              dep.collected = true;
              this.cargo.push(dep.oreId);
              audio.playCollectOre(ore.value);
              this.effects.spawnChips(dep.x, dep.y, ore.color, 9);
              this.effects.spawnSparks(dep.x, dep.y, this.drill.angle + Math.PI, 4);
              this.effects.spawnFloatingText(dep.x, dep.y - 16, `${ore.icon} +${ore.name}`, ore.glow);
            } else if (this.fullCargoWarnCooldown <= 0) {
              this.fullCargoWarnCooldown = 2.0;
              this.effects.spawnFloatingText(dep.x, dep.y - 18, 'Отсек полон!', '#f87171');
            }
          }
        }
      }
    }
  }

  _triggerOutOfFuel() {
    this.state = 'OUT_OF_FUEL';
    audio.playEmptyFuel();
    const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));
    this.ui.oofDepth.textContent = `${depthMeters} м`;
    this.ui.modalOof.classList.remove('hidden');
  }

  render() {
    const ctx = this.ctx;
    const w = this.viewW;
    const h = this.viewH;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);

    // Крупный зум для богатой детализации Hi-Bit моделей на ПК и мобильных
    const zoom = this._getZoom();
    const shake = this.effects.getShakeOffset();
    const camCenterX = this.camera.x + shake.x;
    const camCenterY = this.camera.y + shake.y;

    const halfW = w / (2 * zoom);
    const halfH = h / (2 * zoom);
    const camLeft = camCenterX - halfW;
    const camRight = camCenterX + halfW;
    const camTop = camCenterY - halfH;
    const camBottom = camCenterY + halfH;

    // Подготавливаем единый 3D-рейкаст и карту нормалей для бура на текущий кадр
    this.lighting.prepareFrame(this.world, this.drill);

    renderSky(ctx, w, h, camCenterX, camTop, zoom);

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-camCenterX, -camCenterY);

    // Бесшовная цельная подземная порода (чанки 384x384 с микро-клетками 24x24)
    renderWorldChunks(ctx, this.world, camLeft, camTop, camRight, camBottom);

    // Разнообразные жилы, кристаллы и жеоды + цветное свечение на породу
    renderOres(ctx, this.world, camLeft, camTop, camRight, camBottom);

    // Поверхность: объёмные скалистые горы, Купол, Копёр, Заправка и реалистичный свет
    renderSurface(ctx, this.spawnX, camCenterX);

    // 3D-освещение Пасс 1: подземный сумрак и реальные рейкастовые тени (строго ниже y = 0)
    this.lighting.renderUndergroundDarkness(
      ctx,
      this.world,
      this.drill,
      this.spawnX,
      camLeft,
      camTop,
      camRight,
      camBottom
    );

    // 3D-освещение Пасс 2: рельефное освещение породы по 3D-картам нормалей + Blinn-Phong блики
    this.lighting.render3DReliefLighting(ctx, camLeft, camTop, camRight, camBottom);

    // Тяжёлый бур игрока с промышленными 3D-фарами, маячком и вспышкой бурения
    renderDrill(ctx, this.drill, this.lighting.getPower());

    // 3D-освещение Пасс 3: объёмный конус прожектора, отскок от стен, пылинки и 3D-блики руд
    this.lighting.renderVolumetricAndGlints(
      ctx,
      this.world,
      this.drill,
      camLeft,
      camTop,
      camRight,
      camBottom
    );

    // Частицы (искры, дым, осколки) и всплывающий текст
    this.effects.render(ctx);

    ctx.restore();

    // Глубинная атмосферная виньетка под землёй
    renderUndergroundAtmosphere(ctx, w, h, this.drill.y);
  }
}
