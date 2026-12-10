import {
  TILE_SIZE,
  CELL_SIZE,
  CHUNK_CELLS,
  WORLD_COLS,
  MAX_ROWS,
  CORE_TARGET_DEPTH,
  ORES,
  LAYERS,
  UPGRADE_DEFS,
  ITEM_DEFS,
  TELEPORT_TIERS,
  QUEST_TIERS,
  FUEL_DRILL_BASE_DRAIN,
  CORE_REWARD_MONEY,
  EMERGENCY_EVAC_LOSS_RATIO,
  TELEPORT_AD_COOLDOWN_MS,
  DYNAMITE_THROW_RANGE,
  DYNAMITE_BLAST_RADIUS,
  TURBO_DURATION_SEC,
  TURBO_POWER_MULT,
  TURBO_SPEED_MULT,
  getItemCost,
  getRequiredQuestTierForElevator,
  getRequiredTeleportTierForDepth,
  getDrillFuelLoadMultiplier,
  getUpgradeCost,
  getPlayerStats,
  getLayerAtRow,
  ELEVATOR_DEPTHS,
  getElevatorDepthMeters,
} from './config.js';
import { DEFAULT_SAVE, loadProgress, saveProgress } from './storage.js';
import { audio } from './audio.js';
import { sdk } from './sdk.js';
import { World } from './world.js';
import { Effects } from './particles.js';
import { InputController } from './input.js';
import { DebugTool } from './debug.js';
import {
  renderSky,
  renderSurface,
  renderElevatorStations,
  renderElevatorPlatform,
  renderWorldChunks,
  renderOres,
  renderDrill,
  renderWorldEntities,
  renderDynamiteAim,
  renderUndergroundAtmosphere,
  clearChunkCache,
} from './renderer.js';
import {
  Elevator,
  ELEVATOR_BOTTOM_Y,
  DRILL_DECK_OFFSET,
  ELEVATOR_HALF_W,
} from './elevator.js';
import { DrillLighting3D } from './lighting3d.js';
import { loadSprites } from './sprites.js';

function formatMetersWord(n) {
  const abs = Math.abs(n);
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  let word = 'метров';
  if (mod100 < 11 || mod100 > 19) {
    if (mod10 === 1) word = 'метр';
    else if (mod10 >= 2 && mod10 <= 4) word = 'метра';
  }
  return `${n} ${word}`;
}

function formatCooldownMMSS(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function formatPlayTime(sec) {
  const total = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export class Game {
  constructor(canvas, initialSave = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');

    loadSprites();
    this.save = initialSave || loadProgress();
    audio.setMuted(this.save.muted);

    const initStats = this.getStats();
    this.world = new World(initStats.elevatorDepthMeters);
    this.effects = new Effects();
    this.lighting = new DrillLighting3D();
    this.lighting.onToggle = (isOn) => audio.playLightToggle(isOn);
    this.input = new InputController(canvas, { isMobile: sdk.isMobile() });
    this.externalPaused = false;
    this.orientationPaused = false;

    this.input.onAnyGesture = () => {
      if (this.externalPaused && !document.hidden && !sdk.adShowing) {
        this.setExternalPause(false);
      }
      audio.init();
    };
    this.input.onBaseShortcut = (code) => {
      if (this.state === 'PLAYING' && this.isUnderground()) {
        // На Пробел под землёй случайно платный телепорт не тратим — только по клавише B
        if (code === 'KeyB') {
          this.useTeleportToBase();
        }
      } else if (this.state === 'PLAYING' && !this.isUnderground()) {
        this.openBaseModal();
      }
    };
    this.input.onCanvasClick = (clientX, clientY, button) =>
      this._handleCanvasClick(clientX, clientY, button);

    const centerCol = Math.floor(WORLD_COLS / 2);
    this.spawnX = centerCol * TILE_SIZE;
    this.spawnY = -TILE_SIZE * 0.5;
    const selDepth = getElevatorDepthMeters(this._getSelectedElevatorLevel());
    this.elevator = new Elevator(this.spawnX, this.world.getStationBottomY(selDepth));

    this.drill = {
      x: this.spawnX,
      y: this.spawnY,
      angle: 0, // стоит горизонтально на поверхности под копром
      bitSpin: 0,
      bitSpinVel: 0,
      trackDist: 0,
      moveSpeedNorm: 0,
      exhaustHeat: 0,
      radius: 34,
      isDrilling: false,
      isMoving: false,
    };

    this.smokeTimer = 0.15;
    this.exhaustPipeToggle = 0;
    this.trackDustTimer = 0;
    this.rockDustTimer = 0;
    this.drillSparkTimer = 0;
    this.breakSoundCooldown = 0;
    this.pendingCrumbleCells = [];
    this.pendingCrumbleSet = new Set();
    this.crumbleTimer = 0;
    this._uiCache = {};
    this._turboStats = {};
    this._drillTouchMap = new Map();

    this.camera = {
      x: this.spawnX,
      y: this.spawnY - 165, // На старте (на поверхности) камера поднята выше к небу и горам
    };

    const stats = this.getStats();
    this.drill.radius = 34;
    this.drill.miningRadius = stats.drillRadius;
    this.drill.turboActive = false;
    this.fuel = stats.maxFuel;
    this.currentFuelLoadMult = 1.0;
    this.cargo = []; // массив oreId
    this.dynamites = []; // активные заряды C4 в мире
    this.dynamiteAimMode = false; // режим прицельного броска Динамита C4 по области
    this.drones = []; // летящие дроны-доставщики
    this.turboTimeLeft = 0; // таймер активного Турбо-бура (сек)
    this.state = 'PLAYING'; // 'PLAYING' | 'WELCOME_MODAL' | 'BASE_MODAL' | 'QUESTS_MODAL' | 'VICTORY_MODAL' | 'OUT_OF_FUEL'
    this.runNewRecordDepth = 0;
    this._lastAdTickSec = -1;
    this._hotbarSignature = '';
    this._playTimeSaveTimer = 0;

    this.fullCargoWarnCooldown = 0;
    this.hardRockWarnCooldown = 0;
    this.boulderWarnCooldown = 0;
    this.oreSparkCooldown = 0;
    this.hitStopTimer = 0;
    this.teleportWarnCooldown = 0;

    this._bindUI();
    this._resize();
    // Сразу выставляем стартовую камеру высоко на поверхности (после расчёта viewH!)
    this.camera.y = this._getTargetCameraY();
    window.addEventListener('resize', () => this._resize());

    this._syncUI();

    // Панель разработчика (DEV) строго только для локальной разработки — никогда не показывается на платформах!
    const host = window.location.hostname || '';
    const isLocalHost = host === 'localhost' || host === '127.0.0.1' || window.location.protocol === 'file:';
    const hasDebugParam = new URLSearchParams(window.location.search).get('debug') === '1';
    this.debug = !sdk.isPlatformEnvironment() && (isLocalHost || hasDebugParam) ? new DebugTool(this) : null;

    if (!this.save.welcomeSeen) {
      this.openWelcomeModal();
    } else {
      this._syncGameplayApi();
    }
  }

  isPaused() {
    return this.externalPaused || this.orientationPaused;
  }

  _syncGameplayApi() {
    if (this.state === 'PLAYING' && !this.isPaused() && !sdk.adShowing) {
      sdk.gameplayStart();
    } else {
      sdk.gameplayStop();
    }
  }

  _applyPauseState() {
    const paused = this.isPaused();
    audio.setSuspended(paused);
    if (paused) {
      this.dynamiteAimMode = false;
      this.input.reset();
      this.drill.isDrilling = false;
      this.drill.isMoving = false;
      saveProgress(this.save, true);
    }
    this._syncGameplayApi();
  }

  // Системная пауза от SDK (реклама, сворачивание вкладки, потеря фокуса)
  setExternalPause(paused) {
    this.externalPaused = Boolean(paused);
    this._applyPauseState();
  }

  // Пауза при вертикальной (портретной) ориентации на мобильных устройствах
  setOrientationPause(paused) {
    const next = Boolean(paused);
    if (this.orientationPaused === next) return;
    this.orientationPaused = next;
    this._applyPauseState();
  }

  _getZoom() {
    // Узкий экран (портрет) или низкий (телефон в альбоме) — отдаляем камеру, чтобы видеть больше шахты
    return this.viewW < 640 || this.viewH < 500 ? 0.66 : 0.86;
  }

  _clampCamera(cx, cy) {
    const zoom = this._getZoom();
    const halfW = this.viewW / (2 * zoom);
    const halfH = this.viewH / (2 * zoom);
    const worldW = WORLD_COLS * TILE_SIZE;
    const worldH = MAX_ROWS * TILE_SIZE;

    const clampedX =
      worldW <= halfW * 2
        ? worldW / 2
        : Math.max(halfW, Math.min(worldW - halfW, cx));
    const clampedY = Math.min(worldH - halfH, cy);

    return { x: clampedX, y: clampedY };
  }

  getStats() {
    return getPlayerStats(this.save.levels);
  }

  isUnderground() {
    return this.drill.y > 0;
  }

  triggerHitStop(duration = 0.05) {
    this.hitStopTimer = Math.max(this.hitStopTimer, duration);
  }

  _resize() {
    const maxDpr = this.input?.isMobileDevice ? 1.5 : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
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
      upgGoalRow: document.getElementById('ui-upg-goal'),
      upgGoalLabel: document.getElementById('ui-upg-goal-label'),
      upgGoalFill: document.getElementById('ui-upg-goal-fill'),
      depth: document.getElementById('ui-depth'),
      maxDepth: document.getElementById('ui-max-depth'),
      coreGoalRow: document.getElementById('ui-core-goal'),
      coreGoalLabel: document.getElementById('ui-core-goal-label'),
      coreGoalFill: document.getElementById('ui-core-goal-fill'),
      fuelText: document.getElementById('ui-fuel-text'),
      fuelFill: document.getElementById('ui-fuel-fill'),
      fuelLoad: document.getElementById('ui-fuel-load'),
      cargoText: document.getElementById('ui-cargo-text'),
      cargoFill: document.getElementById('ui-cargo-fill'),
      btnMute: document.getElementById('btn-mute'),
      btnOpenQuests: document.getElementById('btn-open-quests'),
      questBadge: document.getElementById('ui-quest-badge'),
      btnTurboAd: document.getElementById('btn-turbo-ad'),
      turboBtnLabel: document.getElementById('ui-turbo-btn-label'),
      btnRefuelAd: document.getElementById('btn-refuel-ad'),
      btnReturnBase: document.getElementById('btn-return-base'),
      teleportBtnLabel: document.getElementById('ui-teleport-btn-label'),
      btnGoMine: document.getElementById('btn-go-mine'),
      btnOpenUpgrades: document.getElementById('btn-open-upgrades'),

      onboardingTip: document.getElementById('onboarding-tip'),
      onboardingArrow: document.getElementById('onboarding-arrow'),
      onboardingText: document.getElementById('onboarding-text'),
      itemHotbar: document.getElementById('item-hotbar'),

      elevatorPrompt: document.getElementById('elevator-prompt'),
      btnElevatorUp: document.getElementById('btn-elevator-up'),
      btnElevatorStay: document.getElementById('btn-elevator-stay'),
      hudStationBar: document.getElementById('hud-station-bar'),
      hudStationButtons: document.getElementById('hud-station-buttons'),
      elevatorStationPicker: document.getElementById('elevator-station-picker'),
      stationButtons: document.getElementById('station-buttons'),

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
      itemsGrid: document.getElementById('items-grid'),

      modalWelcome: document.getElementById('modal-welcome'),
      btnWelcomeStart: document.getElementById('btn-welcome-start'),

      modalVictory: document.getElementById('modal-victory'),
      victoryRewardMoney: document.getElementById('victory-reward-money'),
      victoryTime: document.getElementById('victory-time'),
      victoryOres: document.getElementById('victory-ores'),
      victoryEarned: document.getElementById('victory-earned'),
      victoryDepth: document.getElementById('victory-depth'),
      victoryActions: document.getElementById('victory-actions'),
      btnVictoryContinue: document.getElementById('btn-victory-continue'),
      btnVictoryRestart: document.getElementById('btn-victory-restart'),
      victoryRestartConfirm: document.getElementById('victory-restart-confirm'),
      btnVictoryRestartYes: document.getElementById('btn-victory-restart-yes'),
      btnVictoryRestartNo: document.getElementById('btn-victory-restart-no'),

      modalQuests: document.getElementById('modal-quests'),
      btnCloseQuests: document.getElementById('btn-close-quests'),
      questsTierSubtitle: document.getElementById('quests-tier-subtitle'),
      questsTierPips: document.getElementById('quests-tier-pips'),
      questsList: document.getElementById('quests-list'),
      questsFooterHint: document.getElementById('quests-footer-hint'),

      modalOof: document.getElementById('modal-out-of-fuel'),
      oofRecord: document.getElementById('oof-record'),
      btnOofTeleport: document.getElementById('btn-oof-teleport'),
      oofTeleportLabel: document.getElementById('oof-teleport-label'),
      btnOofTeleportAd: document.getElementById('btn-oof-teleport-ad'),
      oofTeleportAdLabel: document.getElementById('oof-teleport-ad-label'),
      btnOofRefuel: document.getElementById('btn-oof-refuel'),
      btnOofBase: document.getElementById('btn-oof-base'),
      oofEvacLabel: document.getElementById('oof-evac-label'),
    };

    this.ui.btnMute.classList.toggle('is-muted', Boolean(this.save.muted));
    const hudTopEl = document.getElementById('hud-top');
    if (hudTopEl) {
      hudTopEl.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b) b.blur();
      });
    }
    this.ui.btnMute.addEventListener('click', () => {
      audio.init();
      this.save.muted = !this.save.muted;
      audio.setMuted(this.save.muted);
      this.ui.btnMute.classList.toggle('is-muted', Boolean(this.save.muted));
    const hudTopEl = document.getElementById('hud-top');
    if (hudTopEl) {
      hudTopEl.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b) b.blur();
      });
    }
      saveProgress(this.save);
    });

    this.ui.btnReturnBase.addEventListener('click', () => {
      audio.init();
      this.useTeleportToBase();
    });

    if (this.ui.btnGoMine) {
      this.ui.btnGoMine.addEventListener('click', () => {
        audio.init();
        this.enterMineByElevator();
      });
    }

    if (this.ui.btnOpenQuests) {
      this.ui.btnOpenQuests.addEventListener('click', () => {
        audio.init();
        if (this.state === 'QUESTS_MODAL') {
          this.closeQuestsModal();
        } else if (this.state === 'PLAYING') {
          this.openQuestsModal();
        }
      });
    }

    if (this.ui.btnCloseQuests) {
      this.ui.btnCloseQuests.addEventListener('click', () => this.closeQuestsModal());
    }

    this.ui.btnOpenUpgrades.addEventListener('click', () => {
      audio.init();
      this.openBaseModal();
    });

    this.ui.btnCloseBase.addEventListener('click', () => this.closeBaseModal());
    this.ui.btnStartDig.addEventListener('click', () => {
      audio.init();
      this.closeBaseModal();
      this.enterMineByElevator();
    });

    if (this.ui.btnElevatorUp) {
      this.ui.btnElevatorUp.addEventListener('click', () => {
        audio.init();
        this._confirmElevatorAscent();
      });
    }

    if (this.ui.btnElevatorStay) {
      this.ui.btnElevatorStay.addEventListener('click', () => {
        this.elevator.dismissPrompt();
        this._syncElevatorPrompt();
      });
    }

    // Горячие клавиши: Q (задания), Esc (закрытие модалок/лифта/прицела), E/Enter (лифт/бросок), 1–4 (хотбар)
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (this.state === 'WELCOME_MODAL') {
        if (e.code === 'Enter' || e.code === 'Space' || e.code === 'Escape') {
          e.preventDefault();
          audio.init();
          this.closeWelcomeModal();
        }
        return;
      }
      if (this.state === 'QUESTS_MODAL') {
        if (e.code === 'Escape' || e.code === 'KeyQ') {
          e.preventDefault();
          this.closeQuestsModal();
        }
        return;
      }
      if (this.state === 'BASE_MODAL') {
        if ((e.code === 'Escape' || e.code === 'KeyB') && this.cargo.length === 0) {
          e.preventDefault();
          this.closeBaseModal();
        }
        return;
      }
      if (this.state !== 'PLAYING') return;
      if (this.dynamiteAimMode) {
        if (e.code === 'Escape') {
          e.preventDefault();
          this.setDynamiteAimMode(false);
          return;
        }
        if (e.code === 'Enter' || e.code === 'Digit2') {
          e.preventDefault();
          audio.init();
          const aim = this._getDynamiteAimWorldPoint();
          this._throwDynamiteTo(aim.x, aim.y);
          return;
        }
      }
      if (e.code === 'KeyQ') {
        e.preventDefault();
        audio.init();
        this.openQuestsModal();
        return;
      }
      if (this.elevator.promptVisible) {
        if (e.code === 'KeyE' || e.code === 'Enter') {
          e.preventDefault();
          audio.init();
          this._confirmElevatorAscent();
          return;
        } else if (e.code === 'Escape') {
          e.preventDefault();
          this.elevator.dismissPrompt();
          this._syncElevatorPrompt();
          return;
        }
      }
      if (this.isUnderground() && !this.elevator.isControllingDrill()) {
        if (e.code === 'Digit1') {
          e.preventDefault();
          audio.init();
          this.useTeleportToBase();
        } else if (e.code === 'Digit2') {
          e.preventDefault();
          audio.init();
          this.useItem('dynamite');
        } else if (e.code === 'Digit3') {
          e.preventDefault();
          audio.init();
          this.useItem('canister');
        } else if (e.code === 'Digit4') {
          e.preventDefault();
          audio.init();
          this.useItem('drone');
        }
      }
    });

    this.ui.btnSellNormal.addEventListener('click', () => this._sellCargo(1));
    this.ui.btnSellX2.addEventListener('click', () => {
      sdk.showRewardedAd('double_sell', () => this._sellCargo(2));
    });

    if (this.ui.btnTurboAd) {
      this.ui.btnTurboAd.addEventListener('click', () => {
        if (this.turboTimeLeft > 0) return;
        audio.init();
        sdk.showRewardedAd('turbo', () => {
          this.turboTimeLeft = TURBO_DURATION_SEC;
          audio.playTurboActivate();
          this.effects.spawnChips(this.drill.x, this.drill.y, '#fde047', 16);
          this.effects.spawnFloatingText(
            this.drill.x,
            this.drill.y - 32,
            '⚡ ТУРБО-БУР ×1.5 (60 сек)!',
            '#fde047'
          );
          this._syncUI();
        });
      });
    }

    this.ui.btnRefuelAd.addEventListener('click', () => {
      sdk.showRewardedAd('refuel', () => this._refuelInMine(0.75));
    });

    if (this.ui.btnWelcomeStart) {
      this.ui.btnWelcomeStart.addEventListener('click', () => {
        audio.init();
        this.closeWelcomeModal();
      });
    }

    if (this.ui.btnVictoryContinue) {
      this.ui.btnVictoryContinue.addEventListener('click', () => {
        audio.init();
        this.closeVictoryModal();
      });
    }

    if (this.ui.btnVictoryRestart) {
      this.ui.btnVictoryRestart.addEventListener('click', () => {
        audio.init();
        if (this.ui.victoryActions) this.ui.victoryActions.classList.add('hidden');
        if (this.ui.victoryRestartConfirm) this.ui.victoryRestartConfirm.classList.remove('hidden');
      });
    }

    if (this.ui.btnVictoryRestartNo) {
      this.ui.btnVictoryRestartNo.addEventListener('click', () => {
        if (this.ui.victoryRestartConfirm) this.ui.victoryRestartConfirm.classList.add('hidden');
        if (this.ui.victoryActions) this.ui.victoryActions.classList.remove('hidden');
      });
    }

    if (this.ui.btnVictoryRestartYes) {
      this.ui.btnVictoryRestartYes.addEventListener('click', () => {
        audio.init();
        this.restartNewGame();
      });
    }

    if (this.ui.btnOofTeleport) {
      this.ui.btnOofTeleport.addEventListener('click', () => {
        audio.init();
        this.ui.modalOof.classList.add('hidden');
        this.state = 'PLAYING';
        this.useTeleportToBase();
      });
    }

    if (this.ui.btnOofTeleportAd) {
      this.ui.btnOofTeleportAd.addEventListener('click', () => {
        if (this.getTeleportAdRemainingSec() > 0) return;
        audio.init();
        const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));
        const reqTier = getRequiredTeleportTierForDepth(depthMeters);
        sdk.showRewardedAd(reqTier.id, () => {
          this.save.lastTeleportAdAt = Date.now();
          saveProgress(this.save);
          this.ui.modalOof.classList.add('hidden');
          this.state = 'PLAYING';
          audio.playTeleport();
          this.effects.spawnChips(this.drill.x, this.drill.y, reqTier.color || '#38bdf8', 16);
          this.effects.spawnFloatingText(
            this.drill.x,
            this.drill.y - 28,
            `⚡ ${reqTier.name}!`,
            reqTier.color || '#7dd3fc'
          );
          this.returnToBase();
        });
      });
    }

    this.ui.btnOofRefuel.addEventListener('click', () => {
      sdk.showRewardedAd('refuel', () => {
        this.ui.modalOof.classList.add('hidden');
        this.state = 'PLAYING';
        this._refuelInMine(0.7);
      });
    });

    this.ui.btnOofBase.addEventListener('click', () => {
      audio.init();
      this.ui.modalOof.classList.add('hidden');
      this.emergencyEvacuate();
    });
  }

  _refuelInMine(fraction) {
    const stats = this.getStats();
    this.fuel = Math.min(stats.maxFuel, this.fuel + stats.maxFuel * fraction);
    audio.playUpgrade();
    this.effects.spawnFloatingText(this.drill.x, this.drill.y - 24, '⛽ Топливо пополнено!', '#4ade80');
    this._syncUI();
  }

  // Автоматический спуск лифта до конца шахты (по кнопке «В шахту!» в базе или на HUD)
  enterMineByElevator() {
    if (this.state !== 'PLAYING') return;
    if (this.elevator.state === 'IDLE_TOP' || !this.isUnderground()) {
      this.runNewRecordDepth = 0;
      this.elevator.startDescent(this.drill, this.effects, audio, {
        snapToPlatform: true,
        auto: true,
      });
      this._syncUI();
    }
  }

  // Подтверждение подъёма на поверхность из таблички при касании лифта
  _confirmElevatorAscent() {
    if (this.state !== 'PLAYING' || this.elevator.state !== 'IDLE_BOTTOM') return;
    this.elevator.startAscent(this.drill, this.effects, audio, {
      returnToBase: false,
      fast: false,
      snapToBottom: false,
    });
    this._syncUI();
  }

  _syncElevatorPrompt() {
    if (!this.ui.elevatorPrompt) return;
    const show = this.state === 'PLAYING' && this.elevator.promptVisible;
    this._setUiClass('elevPromptHidden', this.ui.elevatorPrompt, 'hidden', !show);
  }

  openWelcomeModal() {
    if (!this.ui.modalWelcome) return;
    this.dynamiteAimMode = false;
    this.state = 'WELCOME_MODAL';
    this.ui.modalWelcome.classList.remove('hidden');
  }

  closeWelcomeModal() {
    if (this.ui.modalWelcome) {
      this.ui.modalWelcome.classList.add('hidden');
    }
    this.save.welcomeSeen = true;
    saveProgress(this.save);
    this.state = 'PLAYING';
    this._syncUI();
  }

  _recordEarnedMoney(amount) {
    if (!amount || amount <= 0) return;
    this._ensureQuestState();
    this.save.money += amount;
    this.save.stats.totalEarned = (this.save.stats.totalEarned || 0) + amount;
  }

  _getTotalOresMined() {
    this._ensureQuestState();
    const map = this.save.stats.oresMined || {};
    let total = 0;
    for (const v of Object.values(map)) {
      total += Number(v) || 0;
    }
    return total;
  }

  _triggerCoreVictory(currentRow) {
    this._ensureQuestState();
    this.save.coreReached = true;
    this.save.maxDepth = Math.max(this.save.maxDepth || 0, currentRow);
    this.save.stats.coreTimeSec = Math.round(this.save.stats.playTimeSec || 0);
    this._recordEarnedMoney(CORE_REWARD_MONEY);
    saveProgress(this.save);

    this.drill.bitSpinVel = 0;
    this.drill.moveSpeedNorm = 0;
    this.drill.exhaustHeat = 0;
    this.drill.isDrilling = false;
    this.drill.isMoving = false;
    this.currentFuelLoadMult = 1.0;

    audio.playVictoryFanfare();
    this.effects.addShake(8.0, 0.35);
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      this.effects.spawnSparks(this.drill.x, this.drill.y, ang, 3);
    }
    this.effects.spawnChips(this.drill.x, this.drill.y, '#fde047', 22);
    this.effects.spawnChips(this.drill.x, this.drill.y, '#fb923c', 18);
    this.effects.spawnChips(this.drill.x, this.drill.y, '#38bdf8', 12);
    this.effects.spawnFloatingText(
      this.drill.x,
      this.drill.y - 34,
      `🌋 ЯДРО ДОСТИГНУТО! +${CORE_REWARD_MONEY} 🪙`,
      '#fde047'
    );

    this._syncUI();
    this.openVictoryModal();
  }

  openVictoryModal() {
    if (!this.ui.modalVictory) return;
    this.dynamiteAimMode = false;
    this.state = 'VICTORY_MODAL';
    if (this.ui.elevatorPrompt) this.ui.elevatorPrompt.classList.add('hidden');

    const timeSec =
      this.save.stats.coreTimeSec !== null && this.save.stats.coreTimeSec !== undefined
        ? this.save.stats.coreTimeSec
        : this.save.stats.playTimeSec || 0;

    if (this.ui.victoryRewardMoney) {
      this.ui.victoryRewardMoney.textContent = String(CORE_REWARD_MONEY);
    }
    if (this.ui.victoryTime) {
      this.ui.victoryTime.textContent = formatPlayTime(timeSec);
    }
    if (this.ui.victoryOres) {
      this.ui.victoryOres.textContent = `${this._getTotalOresMined()} шт.`;
    }
    if (this.ui.victoryEarned) {
      this.ui.victoryEarned.textContent = `${Math.round(this.save.stats.totalEarned || 0)}`;
    }
    if (this.ui.victoryDepth) {
      this.ui.victoryDepth.textContent = `${Math.max(this.save.maxDepth || 0, CORE_TARGET_DEPTH)} м`;
    }
    if (this.ui.victoryRestartConfirm) this.ui.victoryRestartConfirm.classList.add('hidden');
    if (this.ui.victoryActions) this.ui.victoryActions.classList.remove('hidden');

    this.ui.modalVictory.classList.remove('hidden');
  }

  closeVictoryModal() {
    if (this.ui.modalVictory) {
      this.ui.modalVictory.classList.add('hidden');
    }
    this.state = 'PLAYING';
    this._syncUI();
  }

  restartNewGame() {
    const keepMuted = Boolean(this.save.muted);
    this.save = structuredClone(DEFAULT_SAVE);
    this.save.muted = keepMuted;
    this.save.welcomeSeen = true;
    this.save.onboardingDone = true;
    saveProgress(this.save);

    this.cargo = [];
    this.dynamites = [];
    this.dynamiteAimMode = false;
    this.drones = [];
    this.pendingCrumbleCells = [];
    this.pendingCrumbleSet.clear();
    this.turboTimeLeft = 0;
    this.runNewRecordDepth = 0;
    this.currentFuelLoadMult = 1.0;
    this._hotbarSignature = '';
    this._uiCache = {};

    const stats = this.getStats();
    this.fuel = stats.maxFuel;
    this.drill.radius = 34;
    this.drill.miningRadius = stats.drillRadius;
    this.drill.turboActive = false;
    this.drill.bitSpinVel = 0;
    this.drill.moveSpeedNorm = 0;
    this.drill.exhaustHeat = 0;
    this.drill.isDrilling = false;
    this.drill.isMoving = false;
    this.drill.x = this.spawnX;
    this.drill.y = this.spawnY;
    this.drill.angle = 0;

    clearChunkCache();
    this.world.generate(stats.elevatorDepthMeters);
    this.elevator.setBottomY(this.world.getElevatorBottomY());
    this.elevator.snapToTop();
    this.camera.x = this.spawnX;
    this.camera.y = this._getTargetCameraY();

    if (this.ui.modalVictory) this.ui.modalVictory.classList.add('hidden');
    if (this.ui.modalBase) this.ui.modalBase.classList.add('hidden');
    if (this.ui.modalQuests) this.ui.modalQuests.classList.add('hidden');
    if (this.ui.modalOof) this.ui.modalOof.classList.add('hidden');

    this.state = 'PLAYING';
    this._renderStationSelectors();
    this.debug?.renderUpgrades();
    this._syncUI();
  }

  // === СИСТЕМА ЭТАПОВ ЗАДАНИЙ И НАГРАД (6 этапов × 3 задания) ===
  _ensureQuestState() {
    if (!this.save.stats) {
      this.save.stats = { oresMined: {}, geodesMined: 0, capsulesOpened: 0, dynamitesUsed: 0 };
    }
    if (!this.save.stats.oresMined) this.save.stats.oresMined = {};
    if (!this.save.quests) {
      this.save.quests = { tierIndex: 0, claimed: {}, notified: {}, baseline: null };
    }
    if (!this.save.quests.claimed) this.save.quests.claimed = {};
    if (!this.save.quests.notified) this.save.quests.notified = {};
    if (!this.save.quests.baseline) {
      this.save.quests.baseline = { oresMined: {}, special: 0, geodes: 0, dynamitesUsed: 0 };
    }
    const maxIdx = QUEST_TIERS.length - 1;
    if (this.save.quests.tierIndex > maxIdx) this.save.quests.tierIndex = maxIdx;
    return this.save.quests;
  }

  _snapshotQuestBaseline() {
    const s = this.save.stats || {};
    return {
      oresMined: { ...(s.oresMined || {}) },
      special: (s.geodesMined || 0) + (s.capsulesOpened || 0),
      geodes: s.geodesMined || 0,
      dynamitesUsed: s.dynamitesUsed || 0,
    };
  }

  _getQuestProgress(q) {
    const qState = this._ensureQuestState();
    const s = this.save.stats;
    const base = qState.baseline || {};
    if (q.type === 'ore') {
      return Math.max(0, (s.oresMined[q.oreId] || 0) - (base.oresMined?.[q.oreId] || 0));
    }
    if (q.type === 'upgrades') {
      let total = 0;
      for (const def of UPGRADE_DEFS) {
        total += Math.max(0, (this.save.levels[def.id] || 1) - 1);
      }
      return total;
    }
    if (q.type === 'depth') return this.save.maxDepth || 0;
    if (q.type === 'level') return this.save.levels[q.upgradeId] || 1;
    if (q.type === 'special') {
      return Math.max(0, (s.geodesMined || 0) + (s.capsulesOpened || 0) - (base.special || 0));
    }
    if (q.type === 'geodes') {
      return Math.max(0, (s.geodesMined || 0) - (base.geodes || 0));
    }
    if (q.type === 'dynamite_used') {
      return Math.max(0, (s.dynamitesUsed || 0) - (base.dynamitesUsed || 0));
    }
    return 0;
  }

  _syncQuestsBadgeAndNotify() {
    const qState = this._ensureQuestState();
    const tierDef = QUEST_TIERS[qState.tierIndex];
    if (!tierDef) return;

    let readyCount = 0;
    let dirty = false;

    for (const q of tierDef.quests) {
      if (qState.claimed[q.id]) continue;
      const prog = this._getQuestProgress(q);
      if (prog >= q.target) {
        readyCount++;
        if (!qState.notified[q.id]) {
          qState.notified[q.id] = true;
          dirty = true;
          if (this.state === 'PLAYING' && this.save.welcomeSeen) {
            audio.playUpgrade();
            this.effects.spawnFloatingText(
              this.drill.x,
              this.drill.y - 44,
              `🏆 Задание: «${q.title}» готово!`,
              '#fde047'
            );
          }
        }
      }
    }

    if (dirty) saveProgress(this.save);

    if (this.ui.questBadge) {
      this._setUiClass('questBadgeHidden', this.ui.questBadge, 'hidden', readyCount <= 0);
      this._setUiText('questBadgeText', this.ui.questBadge, String(readyCount));
    }
    if (this.ui.btnOpenQuests) {
      this._setUiClass('questBtnReady', this.ui.btnOpenQuests, 'has-ready', readyCount > 0);
    }
  }

  _getCurrentQuestTier() {
    const qState = this._ensureQuestState();
    return (qState.tierIndex || 0) + 1;
  }

  openQuestsModal() {
    if (!this.ui.modalQuests) return;
    this.dynamiteAimMode = false;
    this.state = 'QUESTS_MODAL';
    if (this.ui.elevatorPrompt) this.ui.elevatorPrompt.classList.add('hidden');
    this._renderQuestsModal();
    this.ui.modalQuests.classList.remove('hidden');
  }

  closeQuestsModal() {
    if (this.ui.modalQuests) {
      this.ui.modalQuests.classList.add('hidden');
    }
    this.state = 'PLAYING';
    this._syncUI();
  }

  // Начисление предмета с учётом лимита стака (излишек поверх максимума честно конвертируется в монеты)
  _grantItemWithCap(itemId, qty = 1) {
    if (!this.save.items) this.save.items = {};
    const def = ITEM_DEFS.find((it) => it.id === itemId);
    const cur = this.getItemCount(itemId);
    if (!def) {
      this.save.items[itemId] = cur + qty;
      return { added: qty, bonusMoney: 0, def: null };
    }
    const space = Math.max(0, def.maxStack - cur);
    const added = Math.min(qty, space);
    const overflow = qty - added;
    if (added > 0) {
      this.save.items[itemId] = cur + added;
    }
    const bonusMoney = overflow > 0 ? overflow * def.baseCost : 0;
    if (bonusMoney > 0) {
      this._recordEarnedMoney(bonusMoney);
    }
    return { added, bonusMoney, def };
  }

  _claimQuestReward(questId) {
    const qState = this._ensureQuestState();
    const tierDef = QUEST_TIERS[qState.tierIndex];
    if (!tierDef) return;
    const q = tierDef.quests.find((item) => item.id === questId);
    if (!q || qState.claimed[q.id]) return;

    const prog = this._getQuestProgress(q);
    if (prog < q.target) return;

    qState.claimed[q.id] = true;

    // Выдаём монеты и предметы (с защитой от переполнения стака)
    if (q.reward.money) {
      this._recordEarnedMoney(q.reward.money);
    }
    if (q.reward.items) {
      for (const [itemId, qty] of Object.entries(q.reward.items)) {
        this._grantItemWithCap(itemId, qty);
      }
    }

    // Если собраны все 3 награды этапа — открываем следующий этап заданий!
    const allClaimed = tierDef.quests.every((item) => Boolean(qState.claimed[item.id]));
    let advancedTier = false;
    if (allClaimed && qState.tierIndex < QUEST_TIERS.length - 1) {
      qState.tierIndex++;
      qState.baseline = this._snapshotQuestBaseline();
      advancedTier = true;
    }

    saveProgress(this.save);
    audio.playSell();
    if (advancedTier) {
      const nextTier = QUEST_TIERS[qState.tierIndex];
      this.effects.spawnFloatingText(
        this.drill.x,
        this.drill.y - 38,
        `🏆 Открыт Этап ${nextTier.tier}: ${nextTier.name}!`,
        '#fde047'
      );
    }

    this._renderQuestsModal();
    this._syncUI();
  }

  _renderQuestsModal() {
    if (!this.ui.questsList) return;
    const qState = this._ensureQuestState();
    const tierDef = QUEST_TIERS[qState.tierIndex];
    const allFinalDone =
      qState.tierIndex === QUEST_TIERS.length - 1 &&
      tierDef.quests.every((q) => Boolean(qState.claimed[q.id]));

    if (this.ui.questsTierSubtitle) {
      this.ui.questsTierSubtitle.textContent = allFinalDone
        ? `Все ${QUEST_TIERS.length} этапов пройдены!`
        : `Этап ${tierDef.tier} из ${QUEST_TIERS.length} — ${tierDef.name}`;
    }

    if (this.ui.questsTierPips) {
      this.ui.questsTierPips.innerHTML = QUEST_TIERS.map((t, idx) => {
        const done =
          idx < qState.tierIndex ||
          (idx === qState.tierIndex && t.quests.every((q) => Boolean(qState.claimed[q.id])));
        const current = idx === qState.tierIndex && !done;
        const cls = done ? 'tier-pip is-done' : current ? 'tier-pip is-current' : 'tier-pip';
        return `<div class="${cls}">Этап ${t.tier}${done ? ' ✓' : ''}</div>`;
      }).join('');
    }

    this.ui.questsList.innerHTML = tierDef.quests
      .map((q) => {
        const claimed = Boolean(qState.claimed[q.id]);
        const prog = Math.min(q.target, this._getQuestProgress(q));
        const ready = !claimed && prog >= q.target;
        const pct = Math.min(100, Math.round((prog / Math.max(1, q.target)) * 100));

        const rewardChips = [];
        if (q.reward.money) {
          rewardChips.push(
            `<span class="quest-reward-chip">+${q.reward.money} <span class="coin-dot small" aria-hidden="true"></span></span>`
          );
        }
        if (q.reward.items) {
          for (const [itemId, qty] of Object.entries(q.reward.items)) {
            const iDef = ITEM_DEFS.find((d) => d.id === itemId);
            const label = iDef ? iDef.shortName : itemId;
            rewardChips.push(
              `<span class="quest-reward-chip is-item">${this._getItemIconSvg(itemId)}+${qty} ${label}</span>`
            );
          }
        }

        const cardCls = claimed ? 'quest-card is-claimed' : ready ? 'quest-card is-ready' : 'quest-card';
        const btnHtml = claimed
          ? `<button class="quest-claim-btn claimed" disabled>Получено ✓</button>`
          : ready
          ? `<button class="primary-btn quest-claim-btn" data-claim-quest="${q.id}">Забрать!</button>`
          : `<button class="secondary-btn quest-claim-btn" disabled>В процессе</button>`;

        return `
          <div class="${cardCls}">
            <div class="quest-main">
              <div class="quest-head">
                <span class="quest-title">${q.title}</span>
                <span class="quest-progress-text">${prog} / ${q.target}</span>
              </div>
              <div class="quest-desc">${q.desc}</div>
              <div class="quest-bar-track">
                <div class="quest-bar-fill" style="width: ${pct}%"></div>
              </div>
              <div class="quest-rewards">${rewardChips.join('')}</div>
            </div>
            ${btnHtml}
          </div>
        `;
      })
      .join('');

    this.ui.questsList.querySelectorAll('[data-claim-quest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        audio.init();
        this._claimQuestReward(btn.dataset.claimQuest);
      });
    });

    if (this.ui.questsFooterHint) {
      this.ui.questsFooterHint.textContent = allFinalDone
        ? '🏆 Все этапы заданий пройдены! Вы — легенда подземного бурения!'
        : 'Соберите все 3 награды этапа, чтобы открыть следующий уровень заданий!';
    }
  }

  getTeleportAdRemainingSec() {
    const last = this.save.lastTeleportAdAt || 0;
    const remMs = TELEPORT_AD_COOLDOWN_MS - (Date.now() - last);
    return remMs > 0 ? Math.ceil(remMs / 1000) : 0;
  }

  _syncTeleportAdButtons() {
    const rem = this.getTeleportAdRemainingSec();
    const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));
    const reqTier = getRequiredTeleportTierForDepth(depthMeters);

    // Кнопка в окне «Нет топлива»
    if (this.ui.btnOofTeleportAd && this.ui.oofTeleportAdLabel) {
      this.ui.btnOofTeleportAd.disabled = rem > 0;
      this.ui.oofTeleportAdLabel.innerHTML =
        rem > 0
          ? `${reqTier.name} <span class="bonus-tag">[${formatCooldownMMSS(rem)}]</span>`
          : `${reqTier.name} <span class="bonus-tag">[Реклама]</span>`;
    }

    // Кнопки всех 4 тиров телепортов в магазине на базе
    if (this.ui.itemsGrid) {
      this.ui.itemsGrid.querySelectorAll('.item-bonus-btn[data-item-bonus]').forEach((adBtn) => {
        const itemId = adBtn.dataset.itemBonus;
        const tpDef = ITEM_DEFS.find((item) => item.id === itemId);
        const tpCount = this.getItemCount(itemId);
        const isFull = tpDef ? tpCount >= tpDef.maxStack : false;
        adBtn.disabled = isFull || rem > 0;
        adBtn.innerHTML = isFull
          ? 'МАКСИМУМ'
          : rem > 0
          ? `<span>Реклама</span> <span class="bonus-tag">[${formatCooldownMMSS(rem)}]</span>`
          : `<span>+1</span> <span class="bonus-tag">[Реклама]</span>`;
      });
    }
  }

  getItemCount(itemId) {
    return (this.save.items && this.save.items[itemId]) || 0;
  }

  _getUsableTeleportForDepth(depthMeters) {
    for (const tier of TELEPORT_TIERS) {
      if (tier.maxDepthMeters >= depthMeters && this.getItemCount(tier.id) > 0) {
        return tier;
      }
    }
    return null;
  }

  _getUsableTeleportCount(depthMeters) {
    let total = 0;
    for (const tier of TELEPORT_TIERS) {
      if (tier.maxDepthMeters >= depthMeters) {
        total += this.getItemCount(tier.id);
      }
    }
    return total;
  }

  _getTotalTeleportCount() {
    let total = 0;
    for (const tier of TELEPORT_TIERS) {
      total += this.getItemCount(tier.id);
    }
    return total;
  }

  _getDrillScreenPos() {
    const zoom = this._getZoom();
    return {
      x: this.viewW * 0.5 + (this.drill.x - this.camera.x) * zoom,
      y: this.viewH * 0.5 + (this.drill.y - this.camera.y) * zoom,
    };
  }

  _clientToWorld(clientX, clientY) {
    const zoom = this._getZoom();
    const local = this.input.getCanvasLocalPoint(clientX, clientY);
    return {
      x: this.camera.x + (local.x - this.viewW * 0.5) / zoom,
      y: this.camera.y + (local.y - this.viewH * 0.5) / zoom,
    };
  }

  _clampDynamiteTarget(worldX, worldY) {
    let dx = worldX - this.drill.x;
    let dy = worldY - this.drill.y;
    const dist = Math.hypot(dx, dy);
    if (dist > DYNAMITE_THROW_RANGE) {
      const k = DYNAMITE_THROW_RANGE / dist;
      dx *= k;
      dy *= k;
    }
    const minX = TILE_SIZE + 20;
    const maxX = (WORLD_COLS - 1) * TILE_SIZE - 20;
    const minY = 16;
    const maxY = (MAX_ROWS - 1) * TILE_SIZE - 20;
    return {
      x: Math.max(minX, Math.min(maxX, this.drill.x + dx)),
      y: Math.max(minY, Math.min(maxY, this.drill.y + dy)),
    };
  }

  _getDynamiteAimWorldPoint() {
    if (this.input.hasHover) {
      const wPos = this._clientToWorld(this.input.hoverClientX, this.input.hoverClientY);
      return this._clampDynamiteTarget(wPos.x, wPos.y);
    }
    const tx = this.drill.x + Math.cos(this.drill.angle) * 170;
    const ty = this.drill.y + Math.sin(this.drill.angle) * 170;
    return this._clampDynamiteTarget(tx, ty);
  }

  setDynamiteAimMode(enabled) {
    const next = Boolean(enabled) && this.state === 'PLAYING' && this.isUnderground() && this.getItemCount('dynamite') > 0;
    if (this.dynamiteAimMode === next) return;
    this.dynamiteAimMode = next;
    this._hotbarSignature = '';
    this._syncUI();
  }

  _handleCanvasClick(clientX, clientY, button) {
    if (this.state !== 'PLAYING' || !this.dynamiteAimMode) return false;
    if (!this.isUnderground() || this.elevator.isControllingDrill()) {
      this.setDynamiteAimMode(false);
      return false;
    }
    if (button === 2) {
      this.setDynamiteAimMode(false);
      return true;
    }
    const wPos = this._clientToWorld(clientX, clientY);
    const target = this._clampDynamiteTarget(wPos.x, wPos.y);
    this._throwDynamiteTo(target.x, target.y);
    return true;
  }

  _throwDynamiteTo(targetX, targetY) {
    const count = this.getItemCount('dynamite');
    if (count <= 0) {
      this.setDynamiteAimMode(false);
      this._warnTeleport('Динамит закончился! Купи на базе');
      return false;
    }
    if (!this.save.items) this.save.items = {};
    this.save.items.dynamite = count - 1;
    this._ensureQuestState();
    this.save.stats.dynamitesUsed = (this.save.stats.dynamitesUsed || 0) + 1;
    saveProgress(this.save);

    this.dynamiteAimMode = false;
    this._hotbarSignature = '';

    const dist = Math.hypot(targetX - this.drill.x, targetY - this.drill.y);
    const flyTime = Math.max(0.14, Math.min(0.36, dist / 900));
    this.dynamites.push({
      startX: this.drill.x,
      startY: this.drill.y,
      targetX,
      targetY,
      x: this.drill.x,
      y: this.drill.y,
      arcY: 0,
      flyElapsed: 0,
      flyTime,
      timer: 1.3,
      fuse: 1.3,
      radius: DYNAMITE_BLAST_RADIUS,
      beepTimer: 0.28,
    });
    audio.playDynamiteBeep(false);
    this.effects.spawnFloatingText(targetX, targetY - 24, '🧨 Динамит C4!', '#fca5a5');
    this._syncUI();
    return true;
  }

  useItem(itemId) {
    if (!this.isUnderground() || this.elevator.isControllingDrill()) return false;
    const count = this.getItemCount(itemId);
    const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));

    const tpTier = TELEPORT_TIERS.find((t) => t.id === itemId);
    if (tpTier) {
      if (count <= 0) {
        this._warnTeleport(`Нет ${tpTier.shortName}! К лифту или купи на базе`);
        return false;
      }
      if (depthMeters > tpTier.maxDepthMeters) {
        const reqTier = getRequiredTeleportTierForDepth(depthMeters);
        this._warnTeleport(`Глубже ${tpTier.maxDepthMeters} м нужен ${reqTier.name}!`);
        return false;
      }
      if (!this.save.items) this.save.items = {};
      this.save.items[itemId] = count - 1;
      saveProgress(this.save);
      audio.playTeleport();
      this.effects.spawnChips(this.drill.x, this.drill.y, tpTier.color || '#38bdf8', 16);
      this.effects.spawnFloatingText(
        this.drill.x,
        this.drill.y - 28,
        `⚡ ${tpTier.name}!`,
        tpTier.color || '#7dd3fc'
      );
      this.returnToBase();
      return true;
    }

    if (count <= 0) {
      this._warnTeleport('Предмет закончился! Купи на базе');
      return false;
    }

    if (itemId === 'dynamite') {
      // Переключаем режим прицеливания по области (клик по шахте бросает заряд в нужную точку)
      this.setDynamiteAimMode(!this.dynamiteAimMode);
      return true;
    }

    if (itemId === 'canister') {
      const stats = this.getStats();
      if (this.fuel >= stats.maxFuel - 0.5) {
        this._warnTeleport('Бак уже полный!');
        return false;
      }
      if (!this.save.items) this.save.items = {};
      this.save.items.canister = count - 1;
      saveProgress(this.save);
      this.fuel = Math.min(stats.maxFuel, this.fuel + stats.maxFuel * 0.5);
      audio.playUpgrade();
      this.effects.spawnChips(this.drill.x, this.drill.y, '#4ade80', 10);
      this.effects.spawnFloatingText(this.drill.x, this.drill.y - 28, '⛽ Канистра: +50% бака!', '#4ade80');
      this._syncUI();
      return true;
    }

    if (itemId === 'drone') {
      if (this.cargo.length === 0) {
        this._warnTeleport('Отсек пуст — дрону нечего везти!');
        return false;
      }
      if (!this.save.items) this.save.items = {};
      this.save.items.drone = count - 1;
      const { total } = this._calculateCargoValue();
      const shippedCount = this.cargo.length;
      this._recordEarnedMoney(total);
      this.cargo = [];
      if (!this.save.onboardingDone) this.save.onboardingDone = true;
      saveProgress(this.save);

      this.drones.push({
        x: this.drill.x,
        y: this.drill.y - 26,
        vy: -360,
        life: 3.5,
      });
      audio.playDroneLaunch();
      this.effects.spawnChips(this.drill.x, this.drill.y - 20, '#38bdf8', 12);
      this.effects.spawnFloatingText(
        this.drill.x,
        this.drill.y - 34,
        `🛸 Дрон: ${shippedCount} руд → +${total} 🪙`,
        '#fde047'
      );
      this._syncUI();
      return true;
    }

    return false;
  }

  _warnTeleport(msg) {
    if (this.teleportWarnCooldown <= 0) {
      this.teleportWarnCooldown = 1.6;
      audio.playTone({ freq: 185, endFreq: 120, duration: 0.11, type: 'square', volume: 0.08 });
      this.effects.spawnFloatingText(this.drill.x, this.drill.y - 28, msg, '#fca5a5');
    }
  }

  useTeleportToBase() {
    const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));
    const usable = this._getUsableTeleportForDepth(depthMeters);
    if (!usable) {
      const reqTier = getRequiredTeleportTierForDepth(depthMeters);
      if (this._getTotalTeleportCount() > 0) {
        this._warnTeleport(`На ${depthMeters} м нужен ${reqTier.name}!`);
      } else {
        this._warnTeleport(`Нет ${reqTier.shortName}! К лифту или купи на базе`);
      }
      return false;
    }
    return this.useItem(usable.id);
  }

  emergencyEvacuate() {
    const lostCount = Math.round(this.cargo.length * EMERGENCY_EVAC_LOSS_RATIO);
    if (lostCount > 0) {
      this.cargo.splice(this.cargo.length - lostCount, lostCount);
    }
    this.returnToBase();
    if (lostCount > 0) {
      this.effects.spawnFloatingText(
        this.spawnX,
        this.spawnY - 36,
        `⚠️ Потеряно ${lostCount} руд при эвакуации`,
        '#fca5a5'
      );
    }
  }

  returnToBase() {
    audio.playReturnBase();
    this.dynamiteAimMode = false;
    this.drill.bitSpinVel = 0;
    this.drill.moveSpeedNorm = 0;
    this.drill.exhaustHeat = 0;
    this.drill.isDrilling = false;
    this.currentFuelLoadMult = 1.0;
    this.runNewRecordDepth = 0;
    this.fuel = this.getStats().maxFuel;

    // Если находимся под землёй — запускаем зрелищный подъём лифта на поверхность!
    if (this.isUnderground() || this.elevator.state !== 'IDLE_TOP') {
      this.state = 'PLAYING';
      this.ui.modalOof.classList.add('hidden');
      this.elevator.startAscent(this.drill, this.effects, audio, {
        returnToBase: true,
        fast: true,
        snapToBottom: true,
      });
      this._syncUI();
      return;
    }

    this.drill.x = this.spawnX;
    this.drill.y = this.spawnY;
    this.drill.angle = 0;
    this.openBaseModal();
    this._syncUI();
  }

  openBaseModal() {
    this.dynamiteAimMode = false;
    this.state = 'BASE_MODAL';
    this.fuel = this.getStats().maxFuel;
    if (this.ui.elevatorPrompt) this.ui.elevatorPrompt.classList.add('hidden');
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
    this._recordEarnedMoney(earned);
    this.cargo = [];
    if (!this.save.onboardingDone) {
      this.save.onboardingDone = true;
    }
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
    if (upgradeId === 'elevator') {
      const reqTier = getRequiredQuestTierForElevator(lvl + 1);
      if (this._getCurrentQuestTier() < reqTier) return;
    }
    const cost = getUpgradeCost(def, lvl);
    if (this.save.money < cost) return;

    this.save.money -= cost;
    this.save.levels[upgradeId] = lvl + 1;
    const newStats = this.getStats();
    this.fuel = newStats.maxFuel;
    this.drill.miningRadius = newStats.drillRadius;

    if (upgradeId === 'elevator') {
      this.save.selectedElevatorLevel = lvl + 1;
      this.onElevatorLevelChanged();
      this.effects.spawnFloatingText(
        this.drill.x,
        this.drill.y - 34,
        `⛓️ Лифт углублён до ${newStats.elevatorDepthMeters} м!`,
        '#fde68a'
      );
    }

    saveProgress(this.save);
    audio.playUpgrade();
    this._renderBaseModal();
    this._syncUI();
    this.debug?.renderUpgrades();
  }

  _getSelectedElevatorLevel() {
    const unlocked = Math.max(1, this.save.levels.elevator || 1);
    const sel = this.save.selectedElevatorLevel || unlocked;
    return Math.max(1, Math.min(unlocked, sel));
  }

  _setSelectedElevatorLevel(lvl) {
    const unlocked = Math.max(1, this.save.levels.elevator || 1);
    const clamped = Math.max(1, Math.min(unlocked, lvl));
    this.save.selectedElevatorLevel = clamped;
    const depthMeters = getElevatorDepthMeters(clamped);
    const targetY = this.world.getStationBottomY(depthMeters);

    if (
      this.state === 'PLAYING' &&
      this.elevator.state === 'IDLE_BOTTOM' &&
      this.elevator.isDrillTouchingBottomCage(this.drill)
    ) {
      this.elevator.rideToStation(targetY, this.drill, this.effects, audio);
    } else {
      this.elevator.setBottomY(targetY);
    }

    saveProgress(this.save);
    this._renderStationSelectors();
    this._syncUI();
  }

  onElevatorLevelChanged() {
    const unlocked = Math.max(1, this.save.levels.elevator || 1);
    const maxDepth = getElevatorDepthMeters(unlocked);
    this.world.extendElevatorShaft(maxDepth);
    const selLvl = this._getSelectedElevatorLevel();
    this.elevator.setBottomY(this.world.getStationBottomY(getElevatorDepthMeters(selLvl)));
    this._renderStationSelectors();
  }

  _renderStationSelectors() {
    const unlocked = Math.max(1, this.save.levels.elevator || 1);
    const selected = this._getSelectedElevatorLevel();
    const showPicker = unlocked > 1;

    if (this.ui.elevatorStationPicker) {
      this.ui.elevatorStationPicker.classList.toggle('hidden', !showPicker);
    }

    const html = showPicker
      ? Array.from({ length: unlocked }, (_, i) => {
          const lvl = i + 1;
          const m = ELEVATOR_DEPTHS[i];
          const active = lvl === selected ? 'active' : '';
          return `<button class="station-btn ${active}" data-station-lvl="${lvl}">${lvl} · ${m}м</button>`;
        }).join('')
      : '';

    for (const container of [this.ui.stationButtons, this.ui.hudStationButtons]) {
      if (!container) continue;
      container.innerHTML = html;
      container.querySelectorAll('.station-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          audio.init();
          this._setSelectedElevatorLevel(Number(btn.dataset.stationLvl));
        });
      });
    }
  }

  _buyItem(itemId) {
    const def = ITEM_DEFS.find((item) => item.id === itemId);
    if (!def) return;
    const count = this.getItemCount(itemId);
    if (count >= def.maxStack) return;
    const cost = getItemCost(def, this.save.maxDepth);
    if (this.save.money < cost) return;

    this.save.money -= cost;
    if (!this.save.items) this.save.items = {};
    this.save.items[itemId] = count + 1;
    saveProgress(this.save);
    audio.playUpgrade();
    this._renderBaseModal();
    this._syncUI();
  }

  _getItemIconSvg(itemId) {
    const ICONS = {
      teleport_50: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="6" y="1" width="4" height="2" fill="#e0f2fe"/><rect x="4" y="3" width="8" height="2" fill="#38bdf8"/><rect x="6" y="5" width="4" height="6" fill="#7dd3fc"/><rect x="3" y="11" width="10" height="2" fill="#38bdf8"/><rect x="2" y="13" width="12" height="2" fill="#0284c7"/></svg>`,
      teleport_100: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="6" y="1" width="4" height="2" fill="#dcfce7"/><rect x="4" y="3" width="8" height="2" fill="#4ade80"/><rect x="5" y="5" width="6" height="6" fill="#22c55e"/><rect x="7" y="6" width="2" height="4" fill="#fef08a"/><rect x="3" y="11" width="10" height="2" fill="#16a34a"/><rect x="2" y="13" width="12" height="2" fill="#15803d"/></svg>`,
      teleport_150: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="6" y="1" width="4" height="2" fill="#fef3c7"/><rect x="4" y="3" width="8" height="2" fill="#fbbf24"/><rect x="5" y="5" width="6" height="6" fill="#f59e0b"/><rect x="7" y="6" width="2" height="4" fill="#fffbeb"/><rect x="3" y="11" width="10" height="2" fill="#d97706"/><rect x="2" y="13" width="12" height="2" fill="#b45309"/></svg>`,
      teleport_200: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="6" y="1" width="4" height="2" fill="#fae8ff"/><rect x="4" y="3" width="8" height="2" fill="#c084fc"/><rect x="5" y="5" width="6" height="6" fill="#a855f7"/><rect x="7" y="6" width="2" height="4" fill="#fde047"/><rect x="3" y="11" width="10" height="2" fill="#9333ea"/><rect x="2" y="13" width="12" height="2" fill="#6b21a8"/></svg>`,
      dynamite: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="9" y="1" width="2" height="2" fill="#fde047"/><rect x="7" y="2" width="2" height="3" fill="#cbd5e1"/><rect x="3" y="5" width="3" height="9" fill="#ef4444"/><rect x="7" y="5" width="3" height="9" fill="#dc2626"/><rect x="11" y="5" width="2" height="9" fill="#b91c1c"/><rect x="3" y="8" width="10" height="3" fill="#1e293b"/><rect x="6" y="9" width="4" height="1" fill="#fde047"/></svg>`,
      canister: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="5" y="2" width="6" height="2" fill="#cbd5e1"/><rect x="3" y="4" width="10" height="10" fill="#16a34a"/><rect x="4" y="5" width="2" height="8" fill="#4ade80"/><rect x="7" y="7" width="4" height="4" fill="#fde047"/></svg>`,
      drone: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="1" y="3" width="4" height="2" fill="#cbd5e1"/><rect x="11" y="3" width="4" height="2" fill="#cbd5e1"/><rect x="3" y="5" width="10" height="4" fill="#475569"/><rect x="6" y="6" width="4" height="2" fill="#38bdf8"/><rect x="5" y="9" width="6" height="5" fill="#d97706"/><rect x="6" y="10" width="4" height="2" fill="#fde68a"/></svg>`,
    };
    return ICONS[itemId] || '';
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
          return `<span class="ore-chip"><img class="ore-chip-img" src="assets/sprites/ore_${oreId}.png" alt="${ore.name}" />${ore.name} ×${count}</span>`;
        })
        .join('');
    } else {
      this.ui.cargoSellBox.classList.add('hidden');
    }

    const UPGRADE_PIXEL_ICONS = {
      drill: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="2" y="4" width="4" height="8" fill="#64748b"/><rect x="6" y="5" width="3" height="6" fill="#94a3b8"/><rect x="9" y="6" width="3" height="4" fill="#cbd5e1"/><rect x="12" y="7" width="2" height="2" fill="#f8fafc"/><rect x="6" y="6" width="2" height="1" fill="#334155"/><rect x="9" y="8" width="2" height="1" fill="#475569"/></svg>`,
      fuel: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="4" y="2" width="6" height="2" fill="#94a3b8"/><rect x="3" y="4" width="8" height="10" fill="#dc2626"/><rect x="4" y="5" width="2" height="8" fill="#f87171"/><rect x="6" y="7" width="4" height="4" fill="#fbbf24"/><rect x="11" y="5" width="2" height="5" fill="#cbd5e1"/></svg>`,
      cargo: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="2" y="3" width="12" height="10" fill="#92400e"/><rect x="3" y="4" width="10" height="8" fill="#b45309"/><rect x="2" y="3" width="12" height="2" fill="#d97706"/><rect x="7" y="4" width="2" height="8" fill="#78350f"/><rect x="3" y="7" width="10" height="2" fill="#78350f"/></svg>`,
      price: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="5" y="2" width="6" height="2" fill="#bae6fd"/><rect x="3" y="4" width="10" height="3" fill="#38bdf8"/><rect x="5" y="7" width="6" height="3" fill="#0284c7"/><rect x="7" y="10" width="2" height="3" fill="#0369a1"/><rect x="5" y="4" width="2" height="2" fill="#f0f9ff"/></svg>`,
      engine: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="6" y="1" width="4" height="3" fill="#94a3b8"/><rect x="6" y="12" width="4" height="3" fill="#94a3b8"/><rect x="1" y="6" width="3" height="4" fill="#94a3b8"/><rect x="12" y="6" width="3" height="4" fill="#94a3b8"/><rect x="3" y="3" width="10" height="10" fill="#cbd5e1"/><rect x="6" y="6" width="4" height="4" fill="#1e293b"/></svg>`,
      width: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="1" y="7" width="14" height="2" fill="#fde047"/><rect x="2" y="5" width="2" height="6" fill="#f59e0b"/><rect x="12" y="5" width="2" height="6" fill="#f59e0b"/><rect x="6" y="3" width="4" height="10" fill="#94a3b8"/><rect x="7" y="4" width="2" height="8" fill="#e2e8f0"/></svg>`,
      elevator: `<svg class="px-svg" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><rect x="7" y="1" width="2" height="6" fill="#94a3b8"/><rect x="3" y="7" width="10" height="2" fill="#eab308"/><rect x="2" y="9" width="12" height="4" fill="#475569"/><rect x="4" y="10" width="8" height="2" fill="#cbd5e1"/><rect x="3" y="13" width="3" height="2" fill="#1e293b"/><rect x="10" y="13" width="3" height="2" fill="#1e293b"/></svg>`,
    };

    // Карточки улучшений
    const currentQuestTier = this._getCurrentQuestTier();
    this.ui.upgradesGrid.innerHTML = UPGRADE_DEFS.map((def) => {
      const lvl = this.save.levels[def.id] || 1;
      const isMax = lvl >= def.maxLevel;
      const cost = getUpgradeCost(def, lvl);
      const reqQuestTier = !isMax && def.id === 'elevator' ? getRequiredQuestTierForElevator(lvl + 1) : 1;
      const lockedByQuest = !isMax && def.id === 'elevator' && currentQuestTier < reqQuestTier;
      const canBuy = !isMax && !lockedByQuest && this.save.money >= cost;
      const iconSvg = UPGRADE_PIXEL_ICONS[def.id] || '';
      const descText = lockedByQuest
        ? `${def.describe(lvl)} • Требуется Этап ${reqQuestTier} заданий`
        : def.describe(lvl);
      const btnCls = lockedByQuest ? 'upgrade-buy-btn is-locked' : 'upgrade-buy-btn';
      const btnLabel = isMax
        ? 'МАКСИМУМ'
        : lockedByQuest
        ? `🔒 Этап ${reqQuestTier} заданий`
        : `<span>Улучшить • ${cost}</span><span class="coin-dot small" aria-hidden="true"></span>`;

      return `
        <div class="upgrade-card">
          <div>
            <div class="upgrade-top">
              <span class="upgrade-name">${iconSvg}${def.name}</span>
              <span class="upgrade-lvl">Ур. ${lvl}${isMax ? ' MAX' : ''}</span>
            </div>
            <p class="upgrade-desc">${descText}</p>
          </div>
          <button
            class="${btnCls}"
            data-upgrade="${def.id}"
            ${canBuy ? '' : 'disabled'}
          >
            ${btnLabel}
          </button>
        </div>
      `;
    }).join('');

    this.ui.upgradesGrid.querySelectorAll('.upgrade-buy-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._buyUpgrade(btn.dataset.upgrade));
    });

    // Секция покупаемых предметов (4 тира телепортов с рекламой на каждый + Динамит, Канистра, Дрон)
    if (this.ui.itemsGrid) {
      const remAdSec = this.getTeleportAdRemainingSec();
      this.ui.itemsGrid.innerHTML = ITEM_DEFS.map((def) => {
        const count = this.getItemCount(def.id);
        const isFull = count >= def.maxStack;
        const cost = getItemCost(def, this.save.maxDepth);
        const canBuy = !isFull && this.save.money >= cost;
        const iconSvg = this._getItemIconSvg(def.id);
        const adButtonHtml = `<button
          class="bonus-btn item-bonus-btn"
          data-item-bonus="${def.id}"
          ${isFull || remAdSec > 0 ? 'disabled' : ''}
        >
          ${
            isFull
              ? 'МАКСИМУМ'
              : remAdSec > 0
              ? `<span>Реклама</span> <span class="bonus-tag">[${formatCooldownMMSS(remAdSec)}]</span>`
              : `<span>+1</span> <span class="bonus-tag">[Реклама]</span>`
          }
        </button>`;
        return `
          <div class="item-card">
            <div class="item-info">
              <div class="upgrade-top">
                <span class="upgrade-name">${iconSvg}${def.name}</span>
                <span class="item-stock">${count} / ${def.maxStack}</span>
              </div>
              <p class="upgrade-desc">${def.description}</p>
            </div>
            <div class="item-actions">
              <button
                class="item-buy-btn"
                data-item="${def.id}"
                ${canBuy ? '' : 'disabled'}
              >
                ${isFull ? 'МАКС.' : `<span>Купить • ${cost}</span><span class="coin-dot small" aria-hidden="true"></span>`}
              </button>
              ${adButtonHtml}
            </div>
          </div>
        `;
      }).join('');

      this.ui.itemsGrid.querySelectorAll('.item-buy-btn').forEach((btn) => {
        btn.addEventListener('click', () => this._buyItem(btn.dataset.item));
      });

      this.ui.itemsGrid.querySelectorAll('.item-bonus-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const itemId = btn.dataset.itemBonus;
          const itemDef = ITEM_DEFS.find((item) => item.id === itemId);
          if (!itemDef) return;
          if (this.getTeleportAdRemainingSec() > 0) return;
          const cur = this.getItemCount(itemId);
          if (cur >= itemDef.maxStack) return;

          audio.init();
          sdk.showRewardedAd(itemId, () => {
            if (!this.save.items) this.save.items = {};
            this.save.items[itemId] = Math.min(itemDef.maxStack, cur + 1);
            this.save.lastTeleportAdAt = Date.now();
            saveProgress(this.save);
            audio.playUpgrade();
            this._renderBaseModal();
            this._syncUI();
          });
        });
      });
    }

    this._renderStationSelectors();
  }

  _setUiText(key, el, val) {
    if (!el) return;
    const str = String(val);
    if (this._uiCache[key] !== str) {
      this._uiCache[key] = str;
      el.textContent = str;
    }
  }

  _setUiClass(key, el, cls, flag) {
    if (!el) return;
    const b = Boolean(flag);
    if (this._uiCache[key] !== b) {
      this._uiCache[key] = b;
      el.classList.toggle(cls, b);
    }
  }

  _setUiWidth(key, el, pctStr) {
    if (!el) return;
    if (this._uiCache[key] !== pctStr) {
      this._uiCache[key] = pctStr;
      el.style.width = pctStr;
    }
  }

  _syncUI() {
    const stats = this.getStats();
    const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));
    if (depthMeters > this.save.maxDepth) {
      this.save.maxDepth = depthMeters;
      this.runNewRecordDepth = depthMeters;
      saveProgress(this.save);
    }

    this._setUiText('money', this.ui.money, this.save.money);
    this._setUiText('depth', this.ui.depth, `${depthMeters} м`);
    this._setUiText('maxDepth', this.ui.maxDepth, `(рекорд: ${this.save.maxDepth} м)`);

    // Индикатор прогресса до ближайшего доступного улучшения (с учётом руды в отсеке)
    if (this.ui.upgGoalRow && this.ui.upgGoalLabel && this.ui.upgGoalFill) {
      let cargoRaw = 0;
      for (let i = 0; i < this.cargo.length; i++) {
        const o = ORES[this.cargo[i]];
        if (o) cargoRaw += o.value;
      }
      const effectiveMoney = this.save.money + Math.round(cargoRaw * stats.priceMultiplier);
      const curQuestTier = this._getCurrentQuestTier();
      let bestDef = null;
      let bestCost = Infinity;
      for (const def of UPGRADE_DEFS) {
        const lvl = this.save.levels[def.id] || 1;
        if (lvl >= def.maxLevel) continue;
        if (def.id === 'elevator' && curQuestTier < getRequiredQuestTierForElevator(lvl + 1)) {
          continue;
        }
        const cost = getUpgradeCost(def, lvl);
        if (cost < bestCost) {
          bestCost = cost;
          bestDef = def;
        }
      }
      if (bestDef) {
        const ready = effectiveMoney >= bestCost;
        const pct = ready ? 100 : Math.max(0, Math.min(99, Math.round((effectiveMoney / bestCost) * 100)));
        this._setUiClass('upgReady', this.ui.upgGoalRow, 'is-ready', ready);
        this._setUiWidth('upgFill', this.ui.upgGoalFill, `${pct}%`);
        this._setUiText(
          'upgLabel',
          this.ui.upgGoalLabel,
          ready ? `✓ Хватает: ${bestDef.name}!` : `${bestDef.icon} ${bestDef.name}: ${pct}%`
        );
      } else {
        this._setUiClass('upgReady', this.ui.upgGoalRow, 'is-ready', true);
        this._setUiWidth('upgFill', this.ui.upgGoalFill, '100%');
        this._setUiText('upgLabel', this.ui.upgGoalLabel, 'ВСЕ УЛУЧШЕНИЯ МАКС. ✓');
      }
    }

    // Индикатор прогресса до ближайшего слоя (а в финальном слое — до Ядра 200 м)
    if (this.ui.coreGoalRow && this.ui.coreGoalLabel && this.ui.coreGoalFill) {
      const reached = Boolean(this.save.coreReached);
      let nextLayer = null;
      let prevMin = 0;
      if (!reached) {
        for (let i = 0; i < LAYERS.length; i++) {
          if (this.save.maxDepth < LAYERS[i].minRow) {
            nextLayer = LAYERS[i];
            prevMin = i > 0 ? LAYERS[i - 1].minRow : 0;
            break;
          }
        }
      }
      if (reached) {
        this._setUiClass('coreReached', this.ui.coreGoalRow, 'is-reached', true);
        this._setUiWidth('coreFill', this.ui.coreGoalFill, '100%');
        this._setUiText('coreLabel', this.ui.coreGoalLabel, 'ЯДРО ДОСТИГНУТО ✓');
      } else if (nextLayer) {
        const pct = Math.max(
          0,
          Math.min(99, Math.round(((this.save.maxDepth - prevMin) / Math.max(1, nextLayer.minRow - prevMin)) * 100))
        );
        this._setUiClass('coreReached', this.ui.coreGoalRow, 'is-reached', false);
        this._setUiWidth('coreFill', this.ui.coreGoalFill, `${pct}%`);
        this._setUiText('coreLabel', this.ui.coreGoalLabel, `ДО СЛОЯ ${nextLayer.minRow} м • ${pct}%`);
      } else {
        const pct = Math.max(0, Math.min(99, Math.round((this.save.maxDepth / CORE_TARGET_DEPTH) * 100)));
        this._setUiClass('coreReached', this.ui.coreGoalRow, 'is-reached', false);
        this._setUiWidth('coreFill', this.ui.coreGoalFill, `${pct}%`);
        this._setUiText('coreLabel', this.ui.coreGoalLabel, `ЯДРО 200 м • ${pct}%`);
      }
    }

    const rawFuelPct = Math.max(0, Math.min(100, (this.fuel / stats.maxFuel) * 100));
    // Квантуем ширину полоски топлива с шагом 0.5%, чтобы не перезапускать CSS-transition на каждом кадре
    const quantizedFuelPct = Math.round(rawFuelPct * 2) * 0.5;
    this._setUiText('fuelText', this.ui.fuelText, `${Math.ceil(this.fuel)} / ${stats.maxFuel}`);
    this._setUiWidth('fuelFill', this.ui.fuelFill, `${quantizedFuelPct}%`);

    const underground = this.isUnderground();
    const isOverload = underground && this.drill.isDrilling && this.currentFuelLoadMult > 1.25;
    this._setUiClass('fuelOverload', this.ui.fuelFill, 'overload', isOverload);
    if (this.ui.fuelLoad) {
      this._setUiClass('fuelLoadHidden', this.ui.fuelLoad, 'hidden', !isOverload);
      if (isOverload) {
        this._setUiText('fuelLoadText', this.ui.fuelLoad, `×${this.currentFuelLoadMult.toFixed(1)}`);
      }
    }

    const cargoPct = Math.round(Math.max(0, Math.min(100, (this.cargo.length / stats.maxCargo) * 100)) * 2) * 0.5;
    this._setUiText('cargoText', this.ui.cargoText, `${this.cargo.length} / ${stats.maxCargo}`);
    this._setUiWidth('cargoFill', this.ui.cargoFill, `${cargoPct}%`);

    const canGoMine = !underground && this.elevator.state === 'IDLE_TOP';
    const usableTp = this._getUsableTeleportForDepth(depthMeters);
    const reqTp = getRequiredTeleportTierForDepth(depthMeters);
    const usableTpCount = this._getUsableTeleportCount(depthMeters);
    const displayTp = usableTp || reqTp;

    this._setUiClass('btnBaseHidden', this.ui.btnReturnBase, 'hidden', !underground);
    this._setUiClass('btnBaseEmpty', this.ui.btnReturnBase, 'is-empty', !usableTp);
    this._setUiText(
      'tpBtnLabel',
      this.ui.teleportBtnLabel,
      `${displayTp.shortName} (${usableTpCount})`
    );
    this._setUiClass('btnMineHidden', this.ui.btnGoMine, 'hidden', !canGoMine);

    if (this.ui.hudStationBar) {
      const atElevatorUnderground =
        this.state === 'PLAYING' &&
        this.elevator.state === 'IDLE_BOTTOM' &&
        this.elevator.isDrillTouchingBottomCage(this.drill);
      const elevLvl = this.save.levels.elevator || 1;
      const showHudStations = (canGoMine || atElevatorUnderground) && elevLvl > 1;
      this._setUiClass('hudStationsHidden', this.ui.hudStationBar, 'hidden', !showHudStations);
      if (showHudStations && this.ui.hudStationButtons && this.ui.hudStationButtons.childElementCount !== elevLvl) {
        this._renderStationSelectors();
      }
    }
    this._setUiClass('btnUpgHidden', this.ui.btnOpenUpgrades, 'hidden', underground);
    this._setUiClass('btnRefuelHidden', this.ui.btnRefuelAd, 'hidden', !underground || rawFuelPct > 55);

    // Кнопка Турбо-бура ×1.5 (60 сек) под землёй — без ежекадрового перепарсинга innerHTML!
    if (this.ui.btnTurboAd && this.ui.turboBtnLabel) {
      this._setUiClass('btnTurboHidden', this.ui.btnTurboAd, 'hidden', !underground);
      const isTurbo = this.turboTimeLeft > 0;
      this._setUiClass('btnTurboActive', this.ui.btnTurboAd, 'turbo-active', isTurbo);
      if (this._uiCache.btnTurboDisabled !== isTurbo) {
        this._uiCache.btnTurboDisabled = isTurbo;
        this.ui.btnTurboAd.disabled = isTurbo;
      }
      if (isTurbo) {
        const label = `ТУРБО ${formatCooldownMMSS(this.turboTimeLeft)}`;
        if (this._uiCache.turboLabelState !== label) {
          this._uiCache.turboLabelState = label;
          this.ui.turboBtnLabel.textContent = label;
        }
      } else if (this._uiCache.turboLabelState !== 'IDLE_AD') {
        this._uiCache.turboLabelState = 'IDLE_AD';
        this.ui.turboBtnLabel.innerHTML = `Турбо ×1.5 <span class="bonus-tag">[Реклама]</span>`;
      }
    }

    this._syncHotbar(underground, depthMeters);
    this._syncOnboarding(underground);
    this._syncQuestsBadgeAndNotify();
    this._syncElevatorPrompt();
  }

  _syncHotbar(underground, depthMeters) {
    if (!this.ui.itemHotbar) return;
    const show = underground && this.state === 'PLAYING' && !this.elevator.isControllingDrill();
    if (!show && this.dynamiteAimMode) {
      this.dynamiteAimMode = false;
    }
    this._setUiClass('hotbarHidden', this.ui.itemHotbar, 'hidden', !show);
    if (!show) return;

    const usableTp = this._getUsableTeleportForDepth(depthMeters);
    const reqTp = getRequiredTeleportTierForDepth(depthMeters);
    const usableTpCount = this._getUsableTeleportCount(depthMeters);
    const anyTpCount = this._getTotalTeleportCount();
    const displayTp = usableTp || reqTp;
    const tpOutOfRange = !usableTp && anyTpCount > 0;

    const dynDef = ITEM_DEFS.find((d) => d.id === 'dynamite');
    const canDef = ITEM_DEFS.find((d) => d.id === 'canister');
    const drnDef = ITEM_DEFS.find((d) => d.id === 'drone');

    const sig = [
      displayTp.id,
      usableTpCount,
      tpOutOfRange ? 1 : 0,
      this.getItemCount('dynamite'),
      this.dynamiteAimMode ? 1 : 0,
      this.getItemCount('canister'),
      this.getItemCount('drone'),
    ].join('|');
    if (sig === this._hotbarSignature) return;
    this._hotbarSignature = sig;

    const slots = [
      {
        action: 'teleport_smart',
        hotkey: '1',
        count: usableTpCount,
        iconId: displayTp.id,
        label: displayTp.shortName,
        title: `${displayTp.name} [1 / B] — ${displayTp.description}`,
        isEmpty: usableTpCount <= 0,
        outOfRange: tpOutOfRange,
        isAiming: false,
      },
      {
        action: 'dynamite',
        hotkey: '2',
        count: this.getItemCount('dynamite'),
        iconId: 'dynamite',
        label: dynDef.shortName,
        title: `${dynDef.name} [2] — ${dynDef.description}`,
        isEmpty: this.getItemCount('dynamite') <= 0,
        outOfRange: false,
        isAiming: this.dynamiteAimMode,
      },
      {
        action: 'canister',
        hotkey: '3',
        count: this.getItemCount('canister'),
        iconId: 'canister',
        label: canDef.shortName,
        title: `${canDef.name} [3] — ${canDef.description}`,
        isEmpty: this.getItemCount('canister') <= 0,
        outOfRange: false,
        isAiming: false,
      },
      {
        action: 'drone',
        hotkey: '4',
        count: this.getItemCount('drone'),
        iconId: 'drone',
        label: drnDef.shortName,
        title: `${drnDef.name} [4] — ${drnDef.description}`,
        isEmpty: this.getItemCount('drone') <= 0,
        outOfRange: false,
        isAiming: false,
      },
    ];

    this.ui.itemHotbar.innerHTML = slots
      .map((slot) => {
        const cls = [
          'hotbar-slot',
          slot.isEmpty ? 'is-empty' : '',
          slot.outOfRange ? 'is-out-of-range' : '',
          slot.isAiming ? 'is-aiming' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `
          <button
            class="${cls}"
            data-hotbar-item="${slot.action}"
            title="${slot.title}"
          >
            <span class="hotbar-key">${slot.hotkey}</span>
            <span class="hotbar-count">${slot.count}</span>
            ${this._getItemIconSvg(slot.iconId)}
            <span class="hotbar-label">${slot.label}</span>
          </button>
        `;
      })
      .join('');

    this.ui.itemHotbar.querySelectorAll('.hotbar-slot').forEach((btn) => {
      btn.addEventListener('click', () => {
        audio.init();
        const act = btn.dataset.hotbarItem;
        if (act === 'teleport_smart') {
          this.useTeleportToBase();
        } else {
          this.useItem(act);
        }
      });
    });
  }

  _syncOnboarding(underground) {
    if (!this.ui.onboardingTip) return;
    const shouldShow =
      this.save.welcomeSeen &&
      !this.save.onboardingDone &&
      this.state === 'PLAYING' &&
      !this.elevator.isControllingDrill();

    this._setUiClass('onboardHidden', this.ui.onboardingTip, 'hidden', !shouldShow);
    if (!shouldShow) return;

    this._setUiClass('onboardUnderground', this.ui.onboardingTip, 'is-underground', underground);
    const touch = this._isTouchUI();
    if (!underground) {
      this._setUiText('onboardArrow', this.ui.onboardingArrow, '▲');
      this._setUiText(
        'onboardText',
        this.ui.onboardingText,
        touch ? 'Нажми «В шахту», чтобы спуститься' : 'Нажми «В шахту» или ↓, чтобы спуститься'
      );
    } else if (this.cargo.length === 0) {
      this._setUiText('onboardArrow', this.ui.onboardingArrow, '⛏');
      this._setUiText('onboardText', this.ui.onboardingText, 'Добудь уголь рядом и вернись к лифту');
    } else {
      this._setUiText('onboardArrow', this.ui.onboardingArrow, '▲');
      this._setUiText(
        'onboardText',
        this.ui.onboardingText,
        touch
          ? 'Вернись к лифту или нажми «Телепорт», чтобы продать руду!'
          : 'Вернись к лифту (или нажми B), чтобы продать руду!'
      );
    }
  }

  // Тач-интерфейс (телефоны/планшеты): скрываем клавиатурные подсказки
  _isTouchUI() {
    if (this._touchUI === undefined) {
      const coarse = window.matchMedia ? window.matchMedia('(hover: none) and (pointer: coarse)').matches : false;
      this._touchUI = Boolean(this.input?.isMobileDevice || coarse);
    }
    return this._touchUI;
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
    if (this.isPaused()) {
      return;
    }
    this._syncGameplayApi();

    this.effects.update(dt);
    if (this.hitStopTimer > 0) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
      return;
    }
    if (this.fullCargoWarnCooldown > 0) this.fullCargoWarnCooldown -= dt;
    if (this.hardRockWarnCooldown > 0) this.hardRockWarnCooldown -= dt;
    if (this.boulderWarnCooldown > 0) this.boulderWarnCooldown -= dt;
    if (this.breakSoundCooldown > 0) this.breakSoundCooldown -= dt;
    if (this.oreSparkCooldown > 0) this.oreSparkCooldown -= dt;
    if (this.teleportWarnCooldown > 0) this.teleportWarnCooldown -= dt;

    if (this.state !== 'PLAYING') {
      // Живое обновление таймера 1-минутного КД телепорта за рекламу в открытых модалках
      if (this.state === 'BASE_MODAL' || this.state === 'OUT_OF_FUEL') {
        const rem = this.getTeleportAdRemainingSec();
        if (rem !== this._lastAdTickSec) {
          this._lastAdTickSec = rem;
          this._syncTeleportAdButtons();
        }
      }
      // Плавная камера, затухание буферов лифта и 3D-свет даже на паузе/при возврате на базу
      this.elevator.updatePassive(dt);
      this.lighting.update(dt, this.drill);
      this.camera.x += (this.drill.x - this.camera.x) * Math.min(1, dt * 8);
      this.camera.y += (this._getTargetCameraY() - this.camera.y) * Math.min(1, dt * 6);
      const clamped = this._clampCamera(this.camera.x, this.camera.y);
      this.camera.x = clamped.x;
      this.camera.y = clamped.y;
      return;
    }

    const baseStats = this.getStats();
    this.drill.miningRadius = baseStats.drillRadius;

    // Учёт активного игрового времени (на паузе и в модалках таймер не тикает)
    this._ensureQuestState();
    this.save.stats.playTimeSec = (this.save.stats.playTimeSec || 0) + dt;
    this._playTimeSaveTimer += dt;
    if (this._playTimeSaveTimer >= 5.0) {
      this._playTimeSaveTimer = 0;
      saveProgress(this.save);
    }

    // Таймер Турбо-бура (×1.5 мощность и скорость на 60 сек)
    if (this.turboTimeLeft > 0) {
      this.turboTimeLeft = Math.max(0, this.turboTimeLeft - dt);
    }
    const turboOn = this.turboTimeLeft > 0;
    this.drill.turboActive = turboOn;
    let stats = baseStats;
    if (turboOn) {
      const ts = this._turboStats;
      Object.assign(ts, baseStats);
      ts.drillPower = baseStats.drillPower * TURBO_POWER_MULT;
      ts.drillSpeed = baseStats.drillSpeed * TURBO_SPEED_MULT;
      ts.tunnelSpeed = baseStats.tunnelSpeed * TURBO_SPEED_MULT;
      stats = ts;
    }

    // Обновляем тикающие заряды Динамита C4 и летящих Дронов-доставщиков
    this._updateWorldEntities(dt, stats);

    const dir = this.input.getDirection(this._getDrillScreenPos());
    const inputMag = Math.hypot(dir.x, dir.y);
    const moving = inputMag > 0.05;

    const prevX = this.drill.x;
    const prevY = this.drill.y;
    this.drill.isDrilling = false;

    // --- ОБНОВЛЕНИЕ АНИМАЦИИ ШАХТНОГО ЛИФТА (ВНИЗ / ВВЕРХ) ---
    const elevEvents = this.elevator.update(dt, this.drill, dir, this.effects, audio);
    if (elevEvents.arrivedTop) {
      this.fuel = stats.maxFuel;
      this.runNewRecordDepth = 0;
      if (elevEvents.openBase || this.cargo.length > 0) {
        sdk.showInterstitialAd(() => {
          this.openBaseModal();
        });
      }
    }

    const ridingElevator = this.elevator.isControllingDrill();
    // На поверхности движение бура заблокировано — спуск в шахту только на лифте (вниз или кнопкой «В шахту»)
    const activeMove = !ridingElevator && this.isUnderground() && moving;
    this.drill.isMoving = activeMove;

    if (activeMove) {
      this.drill.angle = Math.atan2(dir.y, dir.x);

      // Сначала проверяем, высверливаем ли мы рудную жилу/жеоду/капсулу прямо перед буром
      const oreRes = this._mineNearbyOres(dt, stats);
      const speedFactor = oreRes.mining ? 0.24 : 1.0;

      // В пустых туннелях работает скорость двигателя (tunnelSpeed), при бурении — скорость бурения (drillSpeed)
      const baseSpeed = this._wasDrillingLastFrame ? stats.drillSpeed : stats.tunnelSpeed;
      const moveSpeed = baseSpeed * speedFactor;
      const dx = dir.x * moveSpeed * dt;
      let dy = dir.y * moveSpeed * dt;

      // Пока лифт стоит наверху — платформа держит бур как прочный мост над стволом (спуск только через лифт!)
      if (this.elevator.state === 'IDLE_TOP' && !this.isUnderground() && dy > 0) {
        dy = 0;
      }

      // Единый проход бурения и двух-осевого скольжения (без двойного урона/спавна искр и независимо от 60/120 Гц)
      const moveRes = this._moveAndDrill(dx, dy, dt, stats);
      const rockDrilled = moveRes.drilled;
      this.drill.isDrilling = rockDrilled || oreRes.mining;
      this._wasDrillingLastFrame = rockDrilled;
      const activeHardness = Math.max(moveRes.maxHardness, oreRes.maxHardness);

      // Когда бурение закончилось — через короткую паузу осыпаем оставшиеся тонкие куски (1-2 блока)
      this._processPendingCrumble(dt);

      // Твёрдая физика платформы лифта и пустого ствола:
      // — нельзя пройти сквозь платформу лифта ни вверх, ни вниз
      // — в пустом стволе выше лифта нельзя ездить вертикально, но можно переехать через открытую станцию
      if (!this.elevator.isMoving() && Math.abs(this.drill.x - this.spawnX) < ELEVATOR_HALF_W + 10) {
        const deckY = this.elevator.y;
        const onDeckY = deckY - DRILL_DECK_OFFSET;
        const underDeckY = deckY + 34 + this.drill.radius;

        if (this.elevator.state === 'IDLE_BOTTOM' && prevY < onDeckY - 36) {
          // Бур находится выше стоящего внизу лифта (например, заехал на верхнюю станцию):
          // не телепортируем вниз, даём переехать поперёк станции, но запрещаем ездить по стволу вверх/вниз
          let onStationBridge = false;
          const maxElevLvl = Math.min(ELEVATOR_DEPTHS.length, this.save.levels.elevator || 1);
          for (let i = 0; i < maxElevLvl; i++) {
            const stOnDeckY = this.world.getStationBottomY(ELEVATOR_DEPTHS[i]) - DRILL_DECK_OFFSET;
            if (Math.abs(prevY - stOnDeckY) <= 44) {
              this.drill.y = Math.max(stOnDeckY - 40, Math.min(stOnDeckY, this.drill.y));
              onStationBridge = true;
              break;
            }
          }
          if (!onStationBridge) {
            this.drill.y = prevY;
          }
        } else if (prevY <= onDeckY + 8) {
          // Сверху от платформы — нельзя провалиться вниз сквозь лифт или улететь вверх в ствол мимо лифта
          if (this.drill.y > onDeckY) {
            this.drill.y = onDeckY;
          }
          if (this.elevator.state === 'IDLE_BOTTOM' && this.drill.y < onDeckY) {
            this.drill.y = onDeckY;
          }
        } else if (prevY >= underDeckY - 8 && this.drill.y < underDeckY) {
          // Снизу от платформы — нельзя пролететь вверх сквозь днище лифта
          this.drill.y = underDeckY;
        }
      }

      // Расход топлива только под землёй:
      // — по готовым туннелям езда очень дешёвая (FUEL_TUNNEL_DRAIN)
      // — при бурении расход зависит от нагрузки (твёрдость породы / мощность бура)!
      if (this.isUnderground()) {
        if (this.debug?.infiniteFuel) {
          this.fuel = stats.maxFuel;
          this.currentFuelLoadMult = 1.0;
        } else {
          let drainRate;
          if (this.drill.isDrilling) {
            const loadMult = getDrillFuelLoadMultiplier(activeHardness, stats.drillPower);
            this.currentFuelLoadMult = loadMult;
            drainRate = FUEL_DRILL_BASE_DRAIN * loadMult;
            if (loadMult >= 1.45 && this.hardRockWarnCooldown <= 0) {
              this.hardRockWarnCooldown = 2.6;
              this.effects.spawnFloatingText(
                this.drill.x,
                this.drill.y - 34,
                `Перегрузка! Топливо ×${loadMult.toFixed(1)}`,
                '#fca5a5'
              );
            }
          } else {
            this.currentFuelLoadMult = 1.0;
            drainRate = stats.tunnelFuelDrain;
          }

          this.fuel = Math.max(0, this.fuel - drainRate * dt);
          if (this.fuel <= 0) {
            this._triggerOutOfFuel();
          }
        }
      } else {
        // На поверхности топливо мгновенно пополняется
        this.fuel = stats.maxFuel;
        this.currentFuelLoadMult = 1.0;
        // Если выехали на поверхность с рудой — сразу открываем продажу
        if (this.cargo.length > 0 && this.drill.y < -TILE_SIZE * 0.45) {
          this.openBaseModal();
        }
      }
    } else {
      // Если стоим на поверхности или едем на лифте вверх — бак пополняется на поверхности
      this.currentFuelLoadMult = 1.0;
      if (!this.isUnderground()) {
        this.fuel = stats.maxFuel;
      }
      this._processPendingCrumble(dt);
    }

    // Ограничение по небу и границам мира
    this.drill.y = Math.max(-TILE_SIZE * 0.56, this.drill.y);
    this.drill.x = Math.max(TILE_SIZE + this.drill.radius, Math.min((WORLD_COLS - 1) * TILE_SIZE - this.drill.radius, this.drill.x));

    // --- КИНЕМАТИКА ГУСЕНИЦ И ВРАЩЕНИЯ БУРА ---
    const movedDist = Math.hypot(this.drill.x - prevX, this.drill.y - prevY);
    const spriteScale = 320 / 196; // перевод мировых пикселей в нативные пиксели спрайта
    if (activeMove) {
      // При бурении гусеницы продолжают уверенно грести с пробуксовкой, вдавливая бур в породу
      const trackStep = this.drill.isDrilling
        ? Math.max(movedDist * spriteScale, dt * 138)
        : movedDist * spriteScale;
      this.drill.trackDist += trackStep;
    }

    const targetMoveNorm = activeMove && (movedDist > 0.1 || this.drill.isDrilling) ? Math.min(1, inputMag) : 0;
    this.drill.moveSpeedNorm += (targetMoveNorm - this.drill.moveSpeedNorm) * Math.min(1, dt * 10);

    // Шнек бура раскручивается ТОЛЬКО во время бурения и плавно останавливается по инерции!
    if (this.drill.isDrilling) {
      const targetSpin = 6.2; // полных оборотов витка в секунду
      this.drill.bitSpinVel += (targetSpin - this.drill.bitSpinVel) * Math.min(1, dt * 18);
    } else if (this.drill.bitSpinVel > 0) {
      this.drill.bitSpinVel = Math.max(0, this.drill.bitSpinVel - dt * 15);
    }
    this.drill.bitSpin += this.drill.bitSpinVel * dt;

    // Нагрев выхлопа под нагрузкой
    const targetHeat = this.drill.isDrilling ? 1 : activeMove ? 0.2 : 0;
    this.drill.exhaustHeat += (targetHeat - this.drill.exhaustHeat) * Math.min(1, dt * 6);

    // --- ДЕТАЛИЗИРОВАННЫЙ ВЫХЛОПНОЙ ДЫМ ИЗ ДВОЙНЫХ ТРУБ (холостой / езда / бурение) ---
    const flip = Math.cos(this.drill.angle) < -0.05 ? -1 : 1;
    const cosA = Math.cos(this.drill.angle);
    const sinA = Math.sin(this.drill.angle);
    const localToWorld = (lx, ly) => ({
      x: this.drill.x + (lx * cosA - ly * flip * sinA),
      y: this.drill.y + (lx * sinA + ly * flip * cosA),
    });

    this.smokeTimer -= dt;
    if (this.smokeTimer <= 0) {
      const smokeMode = this.drill.isDrilling ? 'drill' : activeMove ? 'move' : 'idle';
      this.smokeTimer =
        smokeMode === 'drill'
          ? 0.042 + Math.random() * 0.02
          : smokeMode === 'move'
          ? 0.09 + Math.random() * 0.035
          : 0.34 + Math.random() * 0.16;

      // Направление выброса вдоль загнутых назад-вверх выхлопных патрубков
      const jetLocalX = -0.54;
      const jetLocalY = -0.84;
      const dirX = jetLocalX * cosA - jetLocalY * flip * sinA;
      const dirY = jetLocalX * sinA + jetLocalY * flip * cosA;

      // Точные координаты срезов обеих выхлопных труб из drill.png
      const pipeCoords = [
        [-60.5, -46.2], // задняя труба
        [-47.6, -46.2], // передняя труба
      ];
      this.exhaustPipeToggle = (this.exhaustPipeToggle + 1) & 1;
      const pPos = localToWorld(pipeCoords[this.exhaustPipeToggle][0], pipeCoords[this.exhaustPipeToggle][1]);
      this.effects.spawnExhaustSmoke(pPos.x, pPos.y, {
        mode: smokeMode,
        dirX,
        dirY,
        count: smokeMode === 'drill' && Math.random() < 0.35 ? 2 : 1,
      });

      // Под пиковой нагрузкой бурения вторая труба периодически тоже выдаёт плотный клуб
      if (smokeMode === 'drill' && Math.random() < 0.42) {
        const other = pipeCoords[this.exhaustPipeToggle ^ 1];
        const p2 = localToWorld(other[0], other[1]);
        this.effects.spawnExhaustSmoke(p2.x, p2.y, {
          mode: 'drill',
          dirX,
          dirY,
          count: 1,
        });
      }
    }

    // Мелкая пыль из-под заднего края движущихся гусениц
    if (activeMove && (movedDist > 0.35 || this.drill.isDrilling)) {
      this.trackDustTimer -= dt;
      if (this.trackDustTimer <= 0) {
        this.trackDustTimer = this.drill.isDrilling ? 0.075 : 0.105;
        const rearTrack = localToWorld(-68, 41);
        const backX = -cosA;
        const backY = -sinA;
        const dustLayer = this.isUnderground() ? getLayerAtRow(Math.floor(this.drill.y / TILE_SIZE)) : null;
        const dustColor = dustLayer ? dustLayer.speckle : '#64748b';
        this.effects.spawnTrackDust(rearTrack.x, rearTrack.y, backX, backY, dustColor);
      }
    }

    if (this.rockDustTimer > 0) this.rockDustTimer -= dt;
    if (this.drillSparkTimer > 0) this.drillSparkTimer -= dt;

    // Проверка достижения Ядра планеты (финал v1.0)
    const currentRow = Math.floor(this.drill.y / TILE_SIZE);
    if (!this.save.coreReached && currentRow >= CORE_TARGET_DEPTH) {
      this._triggerCoreVictory(currentRow);
      return;
    }

    // Обновляем 3D-освещение бура (автоматическое включение под землёй и выключение на поверхности)
    this.lighting.update(dt, this.drill);

    // Камера (на поверхности выше, при спуске в шахту плавно следует за буром)
    this.camera.x += (this.drill.x - this.camera.x) * Math.min(1, dt * 8);
    this.camera.y += (this._getTargetCameraY() - this.camera.y) * Math.min(1, dt * 6);
    const clamped = this._clampCamera(this.camera.x, this.camera.y);
    this.camera.x = clamped.x;
    this.camera.y = clamped.y;

    this._syncUI();
  }

  // Вспомогательное разрешение Circle-vs-AABB скольжения вдоль непробиваемых границ и сбор задетых клеток породы
  _probeAxisStep(startX, startY, dx, dy, touchMap, drillPower = Infinity, dirX = null, dirY = null) {
    let resolvedX = startX + dx;
    let resolvedY = startY + dy;
    const r = this.drill.radius; // Физический радиус корпуса (не меняется от ширины шнека)
    const miningR = this.drill.miningRadius || r;
    const bodyReach = r + CELL_SIZE * 0.42;
    const bodyReachSq = bodyReach * bodyReach;
    const mineReach = miningR + CELL_SIZE * 0.42;
    const invBody = 1 / bodyReach;
    const invMine = 1 / mineReach;

    let ux = dirX;
    let uy = dirY;
    if (ux === null || uy === null) {
      const stepLen = Math.hypot(dx, dy);
      if (stepLen > 1e-6) {
        ux = dx / stepLen;
        uy = dy / stepLen;
      } else {
        ux = Math.cos(this.drill.angle);
        uy = Math.sin(this.drill.angle);
      }
    }

    const minCol = Math.floor((resolvedX - r) / CELL_SIZE);
    const maxCol = Math.floor((resolvedX + r) / CELL_SIZE);
    const minRow = Math.floor((resolvedY - r) / CELL_SIZE);
    const maxRow = Math.floor((resolvedY + r) / CELL_SIZE);

    let rockCount = 0;
    let brokenHere = 0;
    let boulderHit = false;

    // 1. Сначала выталкиваем круг корпуса из непробиваемых бронестенок/фундамента
    for (let row = minRow; row <= maxRow; row++) {
      if (row < 0) continue;
      for (let col = minCol; col <= maxCol; col++) {
        if (!this.world.isBorder(col, row)) continue;
        const left = col * CELL_SIZE;
        const right = left + CELL_SIZE;
        const top = row * CELL_SIZE;
        const bottom = top + CELL_SIZE;
        const closestX = Math.max(left, Math.min(right, resolvedX));
        const closestY = Math.max(top, Math.min(bottom, resolvedY));
        const ox = resolvedX - closestX;
        const oy = resolvedY - closestY;
        const distSq = ox * ox + oy * oy;
        if (distSq < (r - 0.01) * (r - 0.01)) {
          const dist = Math.sqrt(distSq);
          if (dist > 0.0001) {
            const push = r - dist;
            resolvedX += (ox / dist) * push;
            resolvedY += (oy / dist) * push;
          } else {
            if (dx !== 0) resolvedX = dx > 0 ? left - r : right + r;
            if (dy !== 0) resolvedY = dy > 0 ? top - r : bottom + r;
          }
        }
      }
    }

    // 2. Проверяем микро-клетки породы вокруг скорректированной позиции:
    // коллизия/замедление считается по корпусу (bodyReachSq), а разрушение — по ширине шнека (mineReachSq)
    const mineMinCol = Math.floor((resolvedX - miningR) / CELL_SIZE);
    const mineMaxCol = Math.floor((resolvedX + miningR) / CELL_SIZE);
    const mineMinRow = Math.floor((resolvedY - miningR) / CELL_SIZE);
    const mineMaxRow = Math.floor((resolvedY + miningR) / CELL_SIZE);
    const cols = this.world.cols;
    for (let row = mineMinRow; row <= mineMaxRow; row++) {
      if (row < 0) continue;
      for (let col = mineMinCol; col <= mineMaxCol; col++) {
        if (this.world.isBorder(col, row)) continue;
        const key = row * cols + col;
        const prevHit = touchMap ? touchMap.get(key) : undefined;
        const stillSolid = this.world.isSolid(col, row);
        if (!stillSolid && !prevHit) continue;

        const cx = (col + 0.5) * CELL_SIZE;
        const cy = (row + 0.5) * CELL_SIZE;
        const ddx = cx - resolvedX;
        const ddy = cy - resolvedY;
        const dSq = ddx * ddx + ddy * ddy;
        if (dSq <= bodyReachSq) {
          rockCount++;
          if (prevHit && prevHit.broken) {
            brokenHere++;
          } else if (
            (prevHit && prevHit.blockedBoulder) ||
            (stillSolid &&
              this.world.isBoulder(col, row) &&
              drillPower < this.world.getCellLayer(col, row).hardness * 1.75)
          ) {
            boulderHit = true;
          } else if (stillSolid && touchMap && !prevHit) {
            touchMap.set(key, { col, row, cx, cy, broken: false, blockedBoulder: false });
          }
        } else if (miningR > r && stillSolid && touchMap && !prevHit) {
          // Ширина шнека расширяет срез только поперёк движения, не удлиняя бур вперёд
          const along = ddx * ux + ddy * uy;
          const perp = -ddx * uy + ddy * ux;
          const ellipSq = along * invBody * (along * invBody) + perp * invMine * (perp * invMine);
          if (ellipSq <= 1) {
            touchMap.set(key, { col, row, cx, cy, broken: false, blockedBoulder: false });
          }
        }
      }
    }

    return { resolvedX, resolvedY, rockCount, brokenHere, boulderHit };
  }

  _moveAndDrill(dx, dy, dt, stats) {
    const touchMap = this._drillTouchMap;
    touchMap.clear();

    const moveLen = Math.hypot(dx, dy);
    const dirX = moveLen > 1e-6 ? dx / moveLen : Math.cos(this.drill.angle);
    const dirY = moveLen > 1e-6 ? dy / moveLen : Math.sin(this.drill.angle);

    // Пробный сбор всех уникальных микро-клеток породы по X и Y
    this._probeAxisStep(this.drill.x, this.drill.y, dx, 0, touchMap, Infinity, dirX, dirY);
    this._probeAxisStep(this.drill.x, this.drill.y, 0, dy, touchMap, Infinity, dirX, dirY);

    if (touchMap.size === 0) {
      const stepX = this._probeAxisStep(this.drill.x, this.drill.y, dx, 0, null, Infinity, dirX, dirY);
      this.drill.x = stepX.resolvedX;
      this.drill.y = stepX.resolvedY;
      const stepY = this._probeAxisStep(this.drill.x, this.drill.y, 0, dy, null, Infinity, dirX, dirY);
      this.drill.x = stepY.resolvedX;
      this.drill.y = stepY.resolvedY;
      return { drilled: false, maxHardness: 0 };
    }

    // Наносим урон по каждой задетой микро-клетке ровно 1 раз за кадр (сохраняя точный баланс DPS = 6.2 * drillPower)
    let maxHardness = 0.9;
    let brokenCount = 0;
    let blockedByBoulder = false;
    let dustColor = '#7b8eab';
    let dustShadow = '#181c26';
    const totalDamage = stats.drillPower * dt * 6.2;
    const cols = this.world.cols;

    for (const [key, cell] of touchMap) {
      const res = this.world.damageCell(cell.col, cell.row, totalDamage, stats.drillPower);
      if (!res) continue;
      dustColor = res.layer.speckle || dustColor;
      dustShadow = res.layer.accent || dustShadow;
      const effHard = res.effectiveHardness || res.layer.hardness;
      if (effHard > maxHardness) maxHardness = effHard;
      if (res.blockedBoulder) {
        cell.blockedBoulder = true;
        blockedByBoulder = true;
        continue;
      }
      if (res.broken) {
        cell.broken = true;
        brokenCount++;
        if (!this.pendingCrumbleSet.has(key)) {
          this.pendingCrumbleSet.add(key);
          this.pendingCrumbleCells.push({ col: cell.col, row: cell.row });
        }
        this.crumbleTimer = 0.22;
        this.effects.spawnLayerCrumble(cell.cx, cell.cy, res.layer, 0.85);
      }
    }

    // Продвигаем бур по осям X и Y (свободное скольжение вдоль стен и валунов по незаблокированной оси!)
    const stepX = this._probeAxisStep(this.drill.x, this.drill.y, dx, 0, touchMap, stats.drillPower, dirX, dirY);
    if (!stepX.boulderHit) {
      if (stepX.rockCount === 0 || stepX.brokenHere === stepX.rockCount) {
        this.drill.x = stepX.resolvedX;
        this.drill.y = stepX.resolvedY;
      } else {
        const advX = stepX.brokenHere > 0 ? 0.42 : 0.16;
        this.drill.x += (stepX.resolvedX - this.drill.x) * advX;
        this.drill.y += (stepX.resolvedY - this.drill.y) * advX;
      }
    }

    const stepY = this._probeAxisStep(this.drill.x, this.drill.y, 0, dy, touchMap, stats.drillPower, dirX, dirY);
    if (!stepY.boulderHit) {
      if (stepY.rockCount === 0 || stepY.brokenHere === stepY.rockCount) {
        this.drill.x = stepY.resolvedX;
        this.drill.y = stepY.resolvedY;
      } else {
        const advY = stepY.brokenHere > 0 ? 0.42 : 0.16;
        this.drill.x += (stepY.resolvedX - this.drill.x) * advY;
        this.drill.y += (stepY.resolvedY - this.drill.y) * advY;
      }
    }

    if (blockedByBoulder && brokenCount === 0) {
      audio.playBoulderClang();
      this.effects.addShake(2.8, 0.08);
      if (this.drillSparkTimer <= 0) {
        this.drillSparkTimer = 0.055;
        const tipX = this.drill.x + Math.cos(this.drill.angle) * 76;
        const tipY = this.drill.y + Math.sin(this.drill.angle) * 76;
        this.effects.spawnSparks(tipX, tipY, this.drill.angle + Math.PI, 5);
      }
      if (this.boulderWarnCooldown <= 0) {
        this.boulderWarnCooldown = 2.6;
        this.effects.spawnFloatingText(
          this.drill.x,
          this.drill.y - 34,
          'Твёрдый валун! Обойди или взорви Динамитом',
          '#cbd5e1'
        );
      }
      return { drilled: true, maxHardness };
    }

    audio.playDrillTick(maxHardness);
    this.effects.addShake(Math.min(5.0, 1.6 + maxHardness * 0.24), 0.09);

    if (brokenCount > 0 && this.breakSoundCooldown <= 0) {
      this.breakSoundCooldown = 0.08;
      audio.playBreakBlock();
    }

    // Искры и каменная пыль строго по таймерам (одинаково плавно на 60 Гц и 120 Гц экранах!)
    const tipX = this.drill.x + Math.cos(this.drill.angle) * 84;
    const tipY = this.drill.y + Math.sin(this.drill.angle) * 84;
    if (this.drillSparkTimer <= 0) {
      this.drillSparkTimer = 0.038;
      this.effects.spawnSparks(tipX, tipY, this.drill.angle + Math.PI, 3);
    }
    if (this.rockDustTimer <= 0) {
      this.rockDustTimer = 0.065;
      this.effects.spawnRockDust(tipX, tipY, dustColor, this.drill.angle + Math.PI, 2, dustShadow);
    }

    return { drilled: true, maxHardness };
  }

  _processPendingCrumble(dt) {
    if (this.drill.isDrilling || this.pendingCrumbleCells.length === 0) return;
    this.crumbleTimer -= dt;
    if (this.crumbleTimer > 0) return;

    const cells = this.pendingCrumbleCells;
    this.pendingCrumbleCells = [];
    this.pendingCrumbleSet.clear();
    const crumbled = this.world.cleanupThinFragments(cells);
    if (crumbled.length > 0) {
      // Ограничиваем пиковый залп частиц при обрушении длинной перемычки, чтобы не было статтера
      const stride = Math.max(1, Math.ceil(crumbled.length / 14));
      for (let i = 0; i < crumbled.length; i += stride) {
        const frag = crumbled[i];
        this.effects.spawnLayerCrumble(frag.cx, frag.cy, frag.layer, 0.95);
      }
      this.effects.addShake(2.4, 0.09);
      if (this.breakSoundCooldown <= 0) {
        this.breakSoundCooldown = 0.08;
        audio.playBreakBlock();
      }
    }
  }

  _updateWorldEntities(dt, stats = this.getStats()) {
    // 1. Летящие и тикающие заряды Динамита C4
    for (let i = this.dynamites.length - 1; i >= 0; i--) {
      const bomb = this.dynamites[i];
      if (bomb.flyTime > 0 && bomb.flyElapsed < bomb.flyTime) {
        bomb.flyElapsed = Math.min(bomb.flyTime, bomb.flyElapsed + dt);
        const t = bomb.flyElapsed / bomb.flyTime;
        bomb.x = bomb.startX + (bomb.targetX - bomb.startX) * t;
        bomb.y = bomb.startY + (bomb.targetY - bomb.startY) * t;
        bomb.arcY = -Math.sin(t * Math.PI) * 34;
        if (bomb.flyElapsed >= bomb.flyTime) {
          bomb.x = bomb.targetX;
          bomb.y = bomb.targetY;
          bomb.arcY = 0;
          audio.playDynamiteBeep(false);
        }
        continue;
      }

      bomb.timer -= dt;
      bomb.beepTimer -= dt;
      if (bomb.beepTimer <= 0 && bomb.timer > 0) {
        const urgent = bomb.timer < 0.55;
        bomb.beepTimer = urgent ? 0.12 : 0.26;
        audio.playDynamiteBeep(urgent);
      }
      if (bomb.timer <= 0) {
        this.dynamites.splice(i, 1);
        const broken = this.world.blastRadius(bomb.x, bomb.y, bomb.radius);
        audio.playExplosion();
        this.effects.addShake(9.5, 0.34);
        this.triggerHitStop(0.06);

        let bouldersBroken = 0;
        const brokenCoords = [];
        for (const cell of broken) {
          if (cell.wasBoulder) bouldersBroken++;
          brokenCoords.push({ col: cell.col, row: cell.row });
          if (Math.random() < 0.45) {
            this.effects.spawnLayerCrumble(cell.cx, cell.cy, cell.layer, 1.15);
          }
        }
        // Осыпаем оставшиеся тонкие перемычки после взрыва
        const crumbled = this.world.cleanupThinFragments(brokenCoords);
        for (const frag of crumbled) {
          this.effects.spawnLayerCrumble(frag.cx, frag.cy, frag.layer, 0.9);
        }

        // Огненная вспышка взрыва
        for (let k = 0; k < 14; k++) {
          const ang = (k / 14) * Math.PI * 2;
          this.effects.spawnSparks(bomb.x, bomb.y, ang, 3);
        }
        this.effects.spawnChips(bomb.x, bomb.y, '#f97316', 18);
        this.effects.spawnChips(bomb.x, bomb.y, '#fde047', 12);

        // Добыча руды и урон жеодам в радиусе взрыва
        const chunkPx = CHUNK_CELLS * CELL_SIZE;
        const minCx = Math.floor((bomb.x - bomb.radius - 40) / chunkPx);
        const maxCx = Math.floor((bomb.x + bomb.radius + 40) / chunkPx);
        const minCy = Math.floor((bomb.y - bomb.radius - 40) / chunkPx);
        const maxCy = Math.floor((bomb.y + bomb.radius + 40) / chunkPx);
        const blastNow = performance.now();
        let oresBlasted = 0;
        for (let cy = minCy; cy <= maxCy; cy++) {
          for (let cx = minCx; cx <= maxCx; cx++) {
            const list = this.world.getOresInChunk(cx, cy);
            for (const dep of list) {
              if (dep.collected || dep.isCapsule) continue;
              const dist = Math.hypot(dep.x - bomb.x, dep.y - bomb.y);
              if (dist > bomb.radius + (dep.radius || 0)) continue;
              const ore = ORES[dep.oreId];
              if (!ore) continue;
              if (this.cargo.length >= stats.maxCargo) continue;
              if (dep.isGeode) {
                dep.hp -= Math.max((dep.maxHp || dep.hp) * 0.65, 8);
                dep.lastHitTime = blastNow;
                this.effects.spawnChips(dep.x, dep.y, ore.color, 10);
                if (dep.hp <= 0) {
                  oresBlasted += this._collectOreDeposit(dep, ore, stats);
                }
              } else {
                oresBlasted += this._collectOreDeposit(dep, ore, stats);
              }
            }
          }
        }

        const blastLabel =
          bouldersBroken > 0
            ? '💥 БАБАХ! Валун уничтожен!'
            : oresBlasted > 0
            ? `💥 БАБАХ! +${oresBlasted} руды!`
            : '💥 БАБАХ!';
        this.effects.spawnFloatingText(bomb.x, bomb.y - 24, blastLabel, '#fde047');
      }
    }

    // 2. Летящие Дроны-доставщики руды
    for (let i = this.drones.length - 1; i >= 0; i--) {
      const d = this.drones[i];
      d.y += d.vy * dt;
      d.life -= dt;
      if (Math.random() < 0.5) {
        this.effects.spawnChips(d.x, d.y + 14, '#38bdf8', 1);
      }
      if (d.life <= 0 || d.y < -120) {
        this.drones.splice(i, 1);
      }
    }
  }

  _collectOreDeposit(dep, ore, stats) {
    dep.hp = 0;
    dep.collected = true;
    const yieldAmt = dep.isGeode ? dep.yieldCount || 3 : 1;
    const spaceLeft = stats.maxCargo - this.cargo.length;
    const gained = Math.min(yieldAmt, spaceLeft);
    for (let k = 0; k < gained; k++) {
      this.cargo.push(dep.oreId);
    }
    this._ensureQuestState();
    this.save.stats.oresMined[dep.oreId] = (this.save.stats.oresMined[dep.oreId] || 0) + gained;
    if (dep.isGeode) {
      this.save.stats.geodesMined = (this.save.stats.geodesMined || 0) + 1;
      this.effects.addShake(5.5, 0.16);
      this.triggerHitStop(0.04);
    }
    saveProgress(this.save);
    audio.playCollectOre(ore.value * (dep.isGeode ? 1.35 : 1));
    this.effects.spawnChips(dep.x, dep.y, ore.color, dep.isGeode ? 20 : 11);
    this.effects.spawnSparks(dep.x, dep.y, this.drill.angle + Math.PI, dep.isGeode ? 9 : 5);
    this.effects.spawnFloatingText(
      dep.x,
      dep.y - 16,
      dep.isGeode
        ? `✨ Жеода! ${ore.icon} +${gained} ${ore.name}`
        : `${ore.icon} +${ore.name}`,
      ore.glow
    );
    return gained;
  }

  // Высверливание рудных жил, гигантских жеод и древних капсул
  _mineNearbyOres(dt, stats) {
    const chunkPx = CHUNK_CELLS * CELL_SIZE;
    const cx = Math.floor(this.drill.x / chunkPx);
    const cy = Math.floor(this.drill.y / chunkPx);
    const mineR = this.drill.miningRadius || this.drill.radius;
    const noseX = this.drill.x + Math.cos(this.drill.angle) * (this.drill.radius + 4);
    const noseY = this.drill.y + Math.sin(this.drill.angle) * (this.drill.radius + 4);
    const now = performance.now();

    let mining = false;
    let maxHardness = 0;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.world.getOresInChunk(cx + dx, cy + dy);
        for (const dep of list) {
          if (dep.collected) continue;
          const dist = Math.min(
            Math.hypot(dep.x - this.drill.x, dep.y - this.drill.y),
            Math.hypot(dep.x - noseX, dep.y - noseY)
          );
          if (dist <= mineR + dep.radius - 2) {
            // Древняя капсула в пещере: не требует места в отсеке, даёт деньги + предмет!
            if (dep.isCapsule) {
              mining = true;
              const capHard = dep.hardness || 2.5;
              if (capHard > maxHardness) maxHardness = capHard;
              dep.hp -= stats.drillPower * dt * 2.1;
              dep.lastHitTime = now;
              audio.playOreDrillTick(260);
              this.effects.addShake(2.2, 0.07);
              if (this.oreSparkCooldown <= 0) {
                this.oreSparkCooldown = 0.085;
                this.effects.spawnChips(dep.x, dep.y, '#38bdf8', 3);
                this.effects.spawnSparks(dep.x, dep.y, this.drill.angle + Math.PI, 2);
              }
              if (dep.hp <= 0) {
                dep.hp = 0;
                dep.collected = true;
                this._recordEarnedMoney(dep.rewardMoney);
                this._ensureQuestState();
                this.save.stats.capsulesOpened = (this.save.stats.capsulesOpened || 0) + 1;
                let totalCoinGain = dep.rewardMoney;
                let itemNote = '';
                if (dep.rewardItem) {
                  const granted = this._grantItemWithCap(dep.rewardItem, 1);
                  if (granted.added > 0 && granted.def) {
                    itemNote = ` + ${granted.def.shortName}`;
                  } else if (granted.bonusMoney > 0) {
                    totalCoinGain += granted.bonusMoney;
                  }
                }
                saveProgress(this.save);
                audio.playSell();
                this.effects.spawnChips(dep.x, dep.y, '#38bdf8', 14);
                this.effects.spawnChips(dep.x, dep.y, '#fde047', 12);
                this.effects.spawnFloatingText(
                  dep.x,
                  dep.y - 20,
                  `📦 Капсула: +${totalCoinGain} 🪙${itemNote}!`,
                  '#7dd3fc'
                );
              }
              continue;
            }

            const ore = ORES[dep.oreId];
            if (!ore) continue;
            if (this.cargo.length >= stats.maxCargo) {
              if (this.fullCargoWarnCooldown <= 0) {
                this.fullCargoWarnCooldown = 2.0;
                this.effects.spawnFloatingText(dep.x, dep.y - 18, 'Отсек полон!', '#f87171');
              }
              continue;
            }

            // Высверливаем жилу или гигантскую жеоду с учётом мощности бура
            mining = true;
            if (ore.hardness > maxHardness) maxHardness = ore.hardness;
            const mineDmg = stats.drillPower * dt * 2.15;
            dep.hp -= mineDmg;
            dep.lastHitTime = now;

            audio.playOreDrillTick(ore.value);
            this.effects.addShake(Math.min(3.4, 1.2 + ore.hardness * 0.16), 0.07);

            if (this.oreSparkCooldown <= 0) {
              this.oreSparkCooldown = 0.085;
              this.effects.spawnChips(dep.x, dep.y, ore.color, dep.isGeode ? 5 : 3);
              this.effects.spawnSparks(dep.x, dep.y, this.drill.angle + Math.PI, 2);
            }

            if (dep.hp <= 0) {
              this._collectOreDeposit(dep, ore, stats);
            }
          }
        }
      }
    }

    return { mining, maxHardness };
  }

  _triggerOutOfFuel() {
    this.dynamiteAimMode = false;
    this.state = 'OUT_OF_FUEL';
    this.currentFuelLoadMult = 1.0;
    audio.playEmptyFuel();

    // Показываем надпись рекорда ТОЛЬКО если игрок побил рекорд в этом спуске
    if (this.ui.oofRecord) {
      if (this.runNewRecordDepth > 0) {
        this.ui.oofRecord.textContent = `Новый рекорд: ${formatMetersWord(this.runNewRecordDepth)}`;
        this.ui.oofRecord.classList.remove('hidden');
      } else {
        this.ui.oofRecord.classList.add('hidden');
      }
    }

    const depthMeters = Math.max(0, Math.floor(this.drill.y / TILE_SIZE));
    const usableTp = this._getUsableTeleportForDepth(depthMeters);
    if (this.ui.btnOofTeleport) {
      this.ui.btnOofTeleport.classList.toggle('hidden', !usableTp);
      if (this.ui.oofTeleportLabel && usableTp) {
        const cnt = this.getItemCount(usableTp.id);
        this.ui.oofTeleportLabel.textContent = `${usableTp.name} (${cnt} шт.)`;
      }
    }

    this._lastAdTickSec = -1;
    this._syncTeleportAdButtons();

    if (this.ui.oofEvacLabel) {
      this.ui.oofEvacLabel.textContent =
        this.cargo.length > 0
          ? 'Аварийная эвакуация (−70% руды)'
          : 'Аварийная эвакуация на базу';
    }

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
    const clamped = this._clampCamera(this.camera.x + shake.x, this.camera.y + shake.y);
    const camCenterX = clamped.x;
    const camCenterY = clamped.y;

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

    // 3D-освещение Пасс 1: рельефное освещение самой ПОРОДЫ по 3D-картам нормалей (строго ДО руд, чтобы камень не просвечивал сквозь руды!)
    this.lighting.render3DReliefLighting(ctx, camLeft, camTop, camRight, camBottom);

    // Непрозрачные жилы, кристаллы и жеоды поверх освещённой породы
    renderOres(ctx, this.world, camLeft, camTop, camRight, camBottom);

    // Поверхность рисуем только когда верх экрана действительно видит зону копра/света (y <= 135)
    if (camTop < 135) {
      renderSurface(ctx, this.spawnX, camCenterX, this.elevator);
    }

    // 3D-освещение Пасс 2: подземный сумрак и реальные рейкастовые тени (строго ниже y = 0)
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

    // Спрайты станций лифта на каждом открытом уровне прокачки
    renderElevatorStations(
      ctx,
      this.world,
      this.spawnX,
      this.save.levels.elevator || 1,
      this._getSelectedElevatorLevel(),
      camTop,
      camBottom
    );

    // Анимированная промышленная платформа-лифт (движется вниз и вверх по стволу шахты)
    renderElevatorPlatform(ctx, this.spawnX, this.elevator);

    // Тяжёлый бур игрока с промышленными 3D-фарами, маячком и вспышкой бурения
    renderDrill(ctx, this.drill, this.lighting.getPower());

    // Активные заряды Динамита C4 и летящие Дроны-доставщики
    const now = performance.now();
    renderWorldEntities(ctx, this.dynamites, this.drones, now);

    // Прицел броска Динамита C4 по выбранной области
    if (this.dynamiteAimMode && this.state === 'PLAYING' && this.isUnderground() && !this.elevator.isControllingDrill()) {
      const aim = this._getDynamiteAimWorldPoint();
      renderDynamiteAim(ctx, this.drill, aim.x, aim.y, DYNAMITE_THROW_RANGE, DYNAMITE_BLAST_RADIUS, now);
    }

    // 3D-освещение Пасс 3: мягкий объёмный луч, пылинки и 3D-блики на гранях руд
    this.lighting.renderVolumetricAndGlints(
      ctx,
      this.world,
      this.drill,
      camLeft,
      camTop,
      camRight,
      camBottom
    );

    // Частицы (искры, дым, осколки) и всплывающий текст (с отсечением за пределами экрана)
    this.effects.render(ctx, camLeft, camTop, camRight, camBottom);

    ctx.restore();

    // Глубинная атмосферная виньетка под землёй
    renderUndergroundAtmosphere(ctx, w, h, this.drill.y);
  }
}
