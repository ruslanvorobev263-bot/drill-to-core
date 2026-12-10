// Контроллер и физика анимации промышленного шахтного лифта (спуск до дна шахты и подъём вверх)

export const ELEVATOR_TOP_Y = -5;      // Верхняя остановка: настил вровень с бетонной поверхностью
export const ELEVATOR_BOTTOM_Y = 278;  // Нижняя остановка: у самого дна 312px стального ствола (ножки на y=315)
export const DRILL_DECK_OFFSET = 43;   // Расстояние от drill.y (-48) до палубы (-5)
export const ELEVATOR_HALF_W = 88;     // Половина ширины спрайта elevator_platform (176 px)
export const ELEVATOR_CAGE_H = 105;    // Высота от палубы до верхнего шкива платформы

function shortestAngleDiff(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class Elevator {
  constructor(spawnX, bottomY = ELEVATOR_BOTTOM_Y) {
    this.spawnX = spawnX;
    this.bottomY = bottomY;
    this.y = ELEVATOR_TOP_Y;
    this.targetY = bottomY;
    this.startRideY = ELEVATOR_TOP_Y;
    this.vy = 0;
    this.state = 'IDLE_TOP'; // 'IDLE_TOP' | 'DESCENDING' | 'IDLE_BOTTOM' | 'ASCENDING'

    this.carryingDrill = false;
    this.returnToBaseAfterAscent = false;
    this.fastMode = false;
    this.autoRide = false; // автоматическая поездка (кнопка «В шахту!» или подтверждение подъёма)

    // Пока true — табличка «Подняться на поверхность?» не всплывает (игрок только что спустился или нажал «Остаться»)
    this.mustLeaveBeforePrompt = true;
    this.promptVisible = false;

    this.cableOffset = 0;
    this.winchAngle = 0;
    this.cushionOffset = 0;
    this.cushionVel = 0;
    this.beaconPhase = 0;
    this.railEffectCooldown = 0;
    this.soundTickCooldown = 0;
    this.arrivalCooldown = 0;
  }

  setBottomY(newBottomY) {
    this.bottomY = Math.max(ELEVATOR_BOTTOM_Y, newBottomY);
    if (this.state === 'IDLE_BOTTOM') {
      this.y = this.bottomY;
    }
  }

  isMoving() {
    return this.state === 'DESCENDING' || this.state === 'ASCENDING';
  }

  isControllingDrill() {
    return this.carryingDrill && this.isMoving();
  }

  getDeckY() {
    return this.y + this.cushionOffset;
  }

  // Проверяет, касается ли бур платформы/клети лифта на нижней остановке
  isDrillTouchingBottomCage(drill) {
    if (this.state !== 'IDLE_BOTTOM') return false;
    const dx = Math.abs(drill.x - this.spawnX);
    const deckY = this.y;
    return (
      dx <= ELEVATOR_HALF_W + 18 &&
      drill.y >= deckY - ELEVATOR_CAGE_H - 12 &&
      drill.y <= deckY + 42
    );
  }

  // Закрыть табличку, не поднимаясь (появится снова, когда игрок отъедет и вернётся)
  dismissPrompt() {
    this.promptVisible = false;
    this.mustLeaveBeforePrompt = true;
  }

  // Запуск спуска вниз до дна шахты (ручной или автоматический по кнопке «В шахту!»)
  startDescent(drill, effects, audio, { snapToPlatform = false, auto = false } = {}) {
    if (this.state === 'DESCENDING') return;
    this.state = 'DESCENDING';
    this.startRideY = this.y;
    this.targetY = this.bottomY;
    this.carryingDrill = true;
    this.returnToBaseAfterAscent = false;
    this.fastMode = false;
    this.autoRide = auto;
    this.promptVisible = false;
    this.mustLeaveBeforePrompt = true;
    this.cushionVel = 24;
    this.soundTickCooldown = 0;

    if (snapToPlatform) {
      this.y = ELEVATOR_TOP_Y;
      this.vy = 0;
      drill.x = this.spawnX;
      drill.y = ELEVATOR_TOP_Y - DRILL_DECK_OFFSET;
      drill.angle = 0;
      drill.bitSpinVel = 0;
      drill.isDrilling = false;
    }

    if (audio && audio.playElevatorStart) audio.playElevatorStart('down');
    this._spawnBrakeDust(effects, -1);
  }

  // Запуск подъёма вверх на поверхность (по табличке у лифта или по кнопке «На базу»)
  startAscent(drill, effects, audio, { returnToBase = false, fast = false, snapToBottom = false } = {}) {
    if (this.state === 'ASCENDING') {
      if (returnToBase) {
        this.returnToBaseAfterAscent = true;
        this.fastMode = true;
      }
      return;
    }
    this.state = 'ASCENDING';
    this.startRideY = snapToBottom
      ? Math.min(this.bottomY, Math.max(ELEVATOR_BOTTOM_Y, drill.y + DRILL_DECK_OFFSET))
      : this.y;
    this.targetY = ELEVATOR_TOP_Y;
    this.carryingDrill = true;
    this.returnToBaseAfterAscent = returnToBase;
    this.fastMode = fast;
    this.autoRide = true;
    this.promptVisible = false;
    this.mustLeaveBeforePrompt = true;
    this.cushionVel = -22;
    this.soundTickCooldown = 0;

    if (snapToBottom) {
      // Ставим платформу и бур на дно ствола для зрелищного подъёма из глубины на поверхность
      this.y = Math.min(this.bottomY, Math.max(ELEVATOR_BOTTOM_Y, drill.y + DRILL_DECK_OFFSET));
      this.vy = 0;
      drill.x = this.spawnX;
      drill.y = this.y - DRILL_DECK_OFFSET;
      drill.angle = Math.cos(drill.angle) < -0.05 ? Math.PI : 0;
      drill.bitSpinVel = 0;
      drill.isDrilling = false;
    }

    if (audio && audio.playElevatorStart) audio.playElevatorStart('up');
    this._spawnBrakeDust(effects, 1);
  }

  // Переезд лифта на выбранную подземную станцию (вверх или вниз) прямо из шахты
  rideToStation(stationBottomY, drill, effects, audio) {
    const target = Math.max(ELEVATOR_BOTTOM_Y, stationBottomY);
    this.bottomY = target;
    if (Math.abs(target - this.y) < 4) {
      this.y = target;
      return false;
    }

    const goingDown = target > this.y;
    this.startRideY = this.y;
    this.targetY = target;
    this.state = goingDown ? 'DESCENDING' : 'ASCENDING';
    this.carryingDrill = true;
    this.returnToBaseAfterAscent = false;
    this.fastMode = false;
    this.autoRide = true;
    this.promptVisible = false;
    this.mustLeaveBeforePrompt = true;
    this.cushionVel = goingDown ? 24 : -22;
    this.soundTickCooldown = 0;

    if (audio && audio.playElevatorStart) audio.playElevatorStart(goingDown ? 'down' : 'up');
    this._spawnBrakeDust(effects, goingDown ? -1 : 1);
    return true;
  }

  snapToTop() {
    this.y = ELEVATOR_TOP_Y;
    this.vy = 0;
    this.state = 'IDLE_TOP';
    this.carryingDrill = false;
    this.returnToBaseAfterAscent = false;
    this.fastMode = false;
    this.autoRide = false;
    this.promptVisible = false;
    this.mustLeaveBeforePrompt = true;
    this.cushionOffset = 0;
    this.cushionVel = 0;
  }

  updatePassive(dt) {
    this.beaconPhase += dt * 2.8;
    if (Math.abs(this.cushionOffset) > 0.01) {
      this.cushionOffset *= Math.pow(0.02, dt);
      if (Math.abs(this.cushionOffset) < 0.04) this.cushionOffset = 0;
    }
    this.cushionVel = 0;
  }

  _spawnBrakeDust(effects, dirSign) {
    if (!effects) return;
    const deckY = this.getDeckY();
    effects.spawnTrackDust(this.spawnX - ELEVATOR_HALF_W + 8, deckY + 6, -0.7, -0.4 * dirSign, '#94a3b8');
    effects.spawnTrackDust(this.spawnX + ELEVATOR_HALF_W - 8, deckY + 6, 0.7, -0.4 * dirSign, '#94a3b8');
  }

  // Обновление физики лифта; возвращает { arrivedTop, arrivedBottom, openBase, promptVisible }
  update(dt, drill, inputDir, effects, audio) {
    const events = {
      arrivedTop: false,
      arrivedBottom: false,
      openBase: false,
      promptVisible: false,
    };

    if (this.arrivalCooldown > 0) this.arrivalCooldown = Math.max(0, this.arrivalCooldown - dt);
    if (this.railEffectCooldown > 0) this.railEffectCooldown = Math.max(0, this.railEffectCooldown - dt);
    if (this.soundTickCooldown > 0) this.soundTickCooldown = Math.max(0, this.soundTickCooldown - dt);

    // Затухающая пружина гидравлических буферов платформы
    if (Math.abs(this.cushionOffset) > 0.01 || Math.abs(this.cushionVel) > 0.05) {
      const stiffness = 175;
      const damping = 16;
      const acc = -stiffness * this.cushionOffset - damping * this.cushionVel;
      this.cushionVel += acc * dt;
      this.cushionOffset += this.cushionVel * dt;
      if (Math.abs(this.cushionOffset) < 0.04 && Math.abs(this.cushionVel) < 0.4) {
        this.cushionOffset = 0;
        this.cushionVel = 0;
      }
    }

    // Пульсация сигнальных маячков (ускоряется при движении)
    this.beaconPhase += dt * (this.isMoving() ? 11.5 : 2.8);

    const dxCenter = Math.abs(drill.x - this.spawnX);

    // 1. Обработка стоянки наверху и касания лифта внизу
    if (this.state === 'IDLE_TOP' && this.arrivalCooldown <= 0) {
      this.promptVisible = false;
      const onDeck = drill.y <= 4 && dxCenter < ELEVATOR_HALF_W + 6;
      if (onDeck && inputDir.y > 0.38) {
        this.startDescent(drill, effects, audio, { snapToPlatform: false, auto: false });
      }
    } else if (this.state === 'IDLE_BOTTOM') {
      const touching = this.isDrillTouchingBottomCage(drill);
      if (!touching) {
        // Игрок отъехал от лифта в шахту — при следующем касании покажем табличку!
        this.mustLeaveBeforePrompt = false;
        this.promptVisible = false;
      } else if (!this.mustLeaveBeforePrompt && this.arrivalCooldown <= 0) {
        this.promptVisible = true;
      }
    } else if (this.state === 'DESCENDING' && !this.autoRide) {
      // При ручном спуске можно передумать и нажать ВВЕРХ
      if (inputDir.y < -0.55) {
        this.state = 'ASCENDING';
        this.targetY = ELEVATOR_TOP_Y;
        this.startRideY = this.y;
        if (audio && audio.playElevatorStart) audio.playElevatorStart('up');
      }
    }

    // 2. Движение платформы вниз или вверх с плавным разгоном и торможением
    if (this.isMoving()) {
      this.promptVisible = false;
      const goingDown = this.state === 'DESCENDING';
      const targetY = this.targetY;
      const distRemaining = Math.abs(targetY - this.y);
      const totalSpan = Math.max(280, Math.abs(targetY - this.startRideY));
      // Скорость адаптируется под длину троса, чтобы глубокие спуски были бодрыми (2–4 сек)
      const depthBoost = Math.min(950, totalSpan * 0.24);
      const maxSpeed = this.fastMode ? 420 + depthBoost * 1.25 : 220 + depthBoost;
      const decelZone = Math.min(260, 52 + depthBoost * 0.22);

      const desiredSpeed =
        distRemaining < decelZone
          ? Math.max(54, (distRemaining / decelZone) * maxSpeed)
          : maxSpeed;
      const desiredVy = goingDown ? desiredSpeed : -desiredSpeed;

      const accel = (this.fastMode ? 960 : 680) + depthBoost * 1.4;
      const dv = desiredVy - this.vy;
      const maxDv = accel * dt;
      if (Math.abs(dv) <= maxDv) {
        this.vy = desiredVy;
      } else {
        this.vy += Math.sign(dv) * maxDv;
      }

      const step = this.vy * dt;
      this.y += step;
      this.cableOffset += step;
      this.winchAngle += step * 0.068;

      if (this.soundTickCooldown <= 0) {
        this.soundTickCooldown = 0.13;
        if (audio && audio.playElevatorTick) {
          audio.playElevatorTick(goingDown ? 'down' : 'up', Math.abs(this.vy) / maxSpeed);
        }
      }

      if (this.railEffectCooldown <= 0 && Math.abs(this.vy) > 95) {
        this.railEffectCooldown = 0.16;
        const side = Math.random() < 0.5 ? -1 : 1;
        const sx = this.spawnX + side * (ELEVATOR_HALF_W - 6);
        const sy = this.y + 4;
        if (effects) {
          effects.spawnTrackDust(sx, sy, -side * 0.35, goingDown ? -0.8 : 0.8, '#64748b');
        }
      }

      // Плавное выравнивание бура на платформе во время поездки
      if (this.carryingDrill) {
        const prevX = drill.x;
        drill.x += (this.spawnX - drill.x) * Math.min(1, dt * 8.5);
        const alignShift = Math.abs(drill.x - prevX);
        if (alignShift > 0.15) {
          drill.trackDist = (drill.trackDist || 0) + alignShift * (320 / 196);
        }

        const desiredDeckDrillY = this.getDeckY() - DRILL_DECK_OFFSET;
        const shiftedY = drill.y + step;
        if (Math.abs(desiredDeckDrillY - shiftedY) <= 2.5) {
          drill.y = desiredDeckDrillY;
        } else {
          drill.y = shiftedY + (desiredDeckDrillY - shiftedY) * Math.min(1, dt * 16);
        }

        const targetAngle = Math.cos(drill.angle) < -0.05 ? Math.PI : 0;
        const aDiff = shortestAngleDiff(drill.angle, targetAngle);
        drill.angle += aDiff * Math.min(1, dt * 9);
      }

      // Прибытие на подземную станцию или на поверхность
      if ((goingDown && this.y >= targetY) || (!goingDown && this.y <= targetY)) {
        const arrivedAtBottom = targetY > ELEVATOR_TOP_Y + 10;
        this.y = targetY;
        this.vy = 0;
        this.state = arrivedAtBottom ? 'IDLE_BOTTOM' : 'IDLE_TOP';
        this.cushionVel = arrivedAtBottom ? 58 : -44;
        this.arrivalCooldown = 0.25;

        if (this.carryingDrill) {
          drill.y = this.y - DRILL_DECK_OFFSET;
        }
        const shouldOpenBase = !arrivedAtBottom && this.returnToBaseAfterAscent;
        this.carryingDrill = false;
        this.returnToBaseAfterAscent = false;
        this.fastMode = false;
        this.autoRide = false;
        // После прибытия вниз ждём, пока игрок съедет с лифта, прежде чем предлагать подъём
        this.mustLeaveBeforePrompt = true;
        this.promptVisible = false;

        if (effects) {
          effects.addShake(2.2, 0.1);
          this._spawnBrakeDust(effects, arrivedAtBottom ? 1 : -1);
        }
        if (audio && audio.playElevatorDock) audio.playElevatorDock();

        events.arrivedBottom = arrivedAtBottom;
        events.arrivedTop = !arrivedAtBottom;
        events.openBase = shouldOpenBase;
      }
    }

    events.promptVisible = this.promptVisible;
    return events;
  }
}
