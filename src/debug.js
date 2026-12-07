import { UPGRADE_DEFS, ITEM_DEFS, ORES, TILE_SIZE, CELL_SIZE, MAX_ROWS } from './config.js';
import { saveProgress, DEFAULT_SAVE } from './storage.js';
import { clearChunkCache } from './renderer.js';

export class DebugTool {
  constructor(game) {
    this.game = game;
    this.infiniteFuel = false;
    this.isOpen = false;
    this.panel = null;
    this.toggleBtn = null;

    this._mount();
    this._bindHotkey();
  }

  _mount() {
    // Компактная кнопка [DEV] в правом нижнем углу
    const btn = document.createElement('button');
    btn.id = 'btn-debug-toggle';
    btn.className = 'debug-toggle-btn';
    btn.textContent = 'DEV';
    btn.title = 'Панель разработчика (F9)';
    btn.addEventListener('click', () => this.toggle());
    document.getElementById('game-root').appendChild(btn);
    this.toggleBtn = btn;

    // Плавающая панель дебага
    const panel = document.createElement('aside');
    panel.id = 'debug-panel';
    panel.className = 'debug-panel hidden';
    panel.innerHTML = `
      <div class="debug-header">
        <span>🛠️ Дебаг <small id="dbg-fps" style="color:#4ade80;margin-left:6px">-- FPS</small></span>
        <button id="dbg-close" class="debug-close-btn" title="Закрыть (F9)">✕</button>
      </div>

      <div class="debug-section">
        <div class="debug-label">Монеты</div>
        <div class="debug-row">
          <button data-dbg="money" data-val="100">+100</button>
          <button data-dbg="money" data-val="1000">+1K</button>
          <button data-dbg="money" data-val="10000">+10K</button>
          <button data-dbg="money-zero" class="dbg-warn">0</button>
        </div>
      </div>

      <div class="debug-section">
        <div class="debug-label">Уровни улучшений</div>
        <div id="dbg-upgrades" class="debug-upgrades"></div>
        <button data-dbg="max-all" class="debug-full-btn">Макс. все уровни</button>
      </div>

      <div class="debug-section">
        <div class="debug-label">Топливо и груз</div>
        <label class="debug-check">
          <input type="checkbox" id="dbg-inf-fuel" />
          <span>Бесконечное топливо</span>
        </label>
        <div class="debug-row">
          <button data-dbg="fuel-full">100% бак</button>
          <button data-dbg="fuel-empty">0% бак</button>
        </div>
        <div class="debug-row">
          <button data-dbg="cargo-fill">Заполнить рудой</button>
          <button data-dbg="cargo-clear">Очистить</button>
        </div>
        <div class="debug-row">
          <button data-dbg="add-tp">+3 всех предметов</button>
        </div>
      </div>

      <div class="debug-section">
        <div class="debug-label">Телепорт по глубине</div>
        <div class="debug-row">
          <button data-dbg="tp" data-m="0">0 м</button>
          <button data-dbg="tp" data-m="30">30 м</button>
          <button data-dbg="tp" data-m="65">65 м</button>
          <button data-dbg="tp" data-m="115">115 м</button>
          <button data-dbg="tp" data-m="165">165 м</button>
          <button data-dbg="tp" data-m="197">Ядро</button>
        </div>
      </div>

      <div class="debug-section">
        <div class="debug-label">Мир и сохранение</div>
        <div class="debug-row">
          <button data-dbg="regen">Новая шахта</button>
          <button data-dbg="reset-save" class="dbg-danger">Сброс сейва</button>
        </div>
      </div>
    `;
    document.getElementById('game-root').appendChild(panel);
    this.panel = panel;

    panel.querySelector('#dbg-close').addEventListener('click', () => this.toggle(false));

    const infFuelCb = panel.querySelector('#dbg-inf-fuel');
    infFuelCb.addEventListener('change', (e) => {
      this.infiniteFuel = e.target.checked;
      if (this.infiniteFuel) {
        this.game.fuel = this.game.getStats().maxFuel;
        this.game._syncUI();
      }
    });

    panel.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-dbg]');
      if (!btn) return;
      this._handleAction(btn.dataset);
    });

    this.renderUpgrades();
    this._startFpsMonitor();
  }

  _startFpsMonitor() {
    const fpsEl = this.panel?.querySelector('#dbg-fps');
    if (!fpsEl) return;
    let frames = 0;
    let lastCheck = performance.now();
    const tick = (now) => {
      frames++;
      if (now - lastCheck >= 500) {
        if (this.isOpen) {
          const fps = Math.round((frames * 1000) / (now - lastCheck));
          fpsEl.textContent = `${fps} FPS`;
          fpsEl.style.color = fps >= 55 ? '#4ade80' : fps >= 35 ? '#facc15' : '#f87171';
        }
        frames = 0;
        lastCheck = now;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  _bindHotkey() {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F9' || e.code === 'Backquote') {
        e.preventDefault();
        this.toggle();
      }
    });
  }

  toggle(force) {
    this.isOpen = typeof force === 'boolean' ? force : !this.isOpen;
    this.panel.classList.toggle('hidden', !this.isOpen);
    if (this.isOpen) {
      this.renderUpgrades();
    }
  }

  renderUpgrades() {
    const container = this.panel?.querySelector('#dbg-upgrades');
    if (!container) return;
    const levels = this.game.save.levels;

    container.innerHTML = UPGRADE_DEFS.map((def) => {
      const lvl = levels[def.id] || 1;
      return `
        <div class="dbg-upg-row">
          <span class="dbg-upg-name">${def.name}</span>
          <div class="dbg-upg-ctrl">
            <button data-dbg="upg-delta" data-id="${def.id}" data-delta="-1">-</button>
            <span class="dbg-upg-val">${lvl}/${def.maxLevel}</span>
            <button data-dbg="upg-delta" data-id="${def.id}" data-delta="1">+</button>
          </div>
        </div>
      `;
    }).join('');
  }

  _handleAction(ds) {
    const g = this.game;
    const action = ds.dbg;

    if (action === 'money') {
      g.save.money += Number(ds.val || 0);
      saveProgress(g.save);
    } else if (action === 'money-zero') {
      g.save.money = 0;
      saveProgress(g.save);
    } else if (action === 'upg-delta') {
      const def = UPGRADE_DEFS.find((u) => u.id === ds.id);
      if (!def) return;
      const cur = g.save.levels[def.id] || 1;
      const next = Math.max(1, Math.min(def.maxLevel, cur + Number(ds.delta)));
      g.save.levels[def.id] = next;
      const stats = g.getStats();
      g.fuel = stats.maxFuel;
      if (def.id === 'elevator') {
        if (next > cur) {
          g.world.extendElevatorShaft(stats.elevatorDepthMeters);
        } else {
          g.world.generate(stats.elevatorDepthMeters);
        }
        g.save.selectedElevatorLevel = next;
        g.onElevatorLevelChanged();
      }
      saveProgress(g.save);
      this.renderUpgrades();
    } else if (action === 'max-all') {
      for (const def of UPGRADE_DEFS) {
        g.save.levels[def.id] = def.maxLevel;
      }
      const stats = g.getStats();
      g.fuel = stats.maxFuel;
      g.world.extendElevatorShaft(stats.elevatorDepthMeters);
      g.save.selectedElevatorLevel = g.save.levels.elevator;
      g.onElevatorLevelChanged();
      saveProgress(g.save);
      this.renderUpgrades();
    } else if (action === 'add-tp') {
      if (!g.save.items) g.save.items = {};
      for (const def of ITEM_DEFS) {
        g.save.items[def.id] = Math.min(def.maxStack, (g.save.items[def.id] || 0) + 3);
      }
      saveProgress(g.save);
    } else if (action === 'fuel-full') {
      g.fuel = g.getStats().maxFuel;
    } else if (action === 'fuel-empty') {
      g.fuel = 0;
      if (g.isUnderground()) {
        g._triggerOutOfFuel();
      }
    } else if (action === 'cargo-fill') {
      const maxCargo = g.getStats().maxCargo;
      const oreIds = Object.keys(ORES);
      while (g.cargo.length < maxCargo) {
        g.cargo.push(oreIds[g.cargo.length % oreIds.length]);
      }
    } else if (action === 'cargo-clear') {
      g.cargo = [];
    } else if (action === 'tp') {
      const meters = Math.min(MAX_ROWS - 3, Math.max(0, Number(ds.m || 0)));
      this._teleportToDepth(meters);
    } else if (action === 'regen') {
      const stats = g.getStats();
      clearChunkCache();
      g.world.generate(stats.elevatorDepthMeters);
      g.elevator.setBottomY(g.world.getElevatorBottomY());
      g.returnToBase();
      g.closeBaseModal();
    } else if (action === 'reset-save') {
      g.save = structuredClone(DEFAULT_SAVE);
      saveProgress(g.save);
      g.cargo = [];
      g.runNewRecordDepth = 0;
      g._uiCache = {};
      const stats = g.getStats();
      clearChunkCache();
      g.world.generate(stats.elevatorDepthMeters);
      g.elevator.setBottomY(g.world.getElevatorBottomY());
      g.returnToBase();
      g.closeBaseModal();
      g.openWelcomeModal();
      this.renderUpgrades();
    }

    if (g.state === 'BASE_MODAL') {
      g._renderBaseModal();
    }
    g._syncUI();
  }

  _teleportToDepth(meters) {
    const g = this.game;
    if (meters <= 0) {
      g.returnToBase();
      g.closeBaseModal();
      return;
    }

    const targetY = meters * TILE_SIZE + TILE_SIZE * 0.5;
    g.drill.x = g.spawnX;
    g.drill.y = targetY;
    g.drill.angle = Math.PI / 2;

    // Расчищаем небольшую камеру вокруг бура, чтобы не застрять в породе
    const cc = Math.floor(g.drill.x / CELL_SIZE);
    const cr = Math.floor(g.drill.y / CELL_SIZE);
    for (let r = cr - 2; r <= cr + 2; r++) {
      for (let c = cc - 2; c <= cc + 2; c++) {
        if (r >= 0 && r < g.world.rows && c >= 0 && c < g.world.cols) {
          const idx = g.world._idx(c, r);
          if (g.world.solid[idx] !== 0 && g.world.solid[idx] !== 2) {
            g.world.solid[idx] = 0;
            g.world.hp[idx] = 0;
            g.world.damagedCells.delete(idx);
          }
        }
      }
    }
    g.world.markAreaDirty(cc, cr, 3);
    g.elevator.state = 'IDLE_BOTTOM';
    g.elevator.y = g.world.getElevatorBottomY();
    g.elevator.carryingDrill = false;
    g.elevator.promptVisible = false;
    g.closeBaseModal();
    g.camera.x = g.drill.x;
    g.camera.y = g.drill.y;
  }
}
