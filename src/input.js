export class InputController {
  constructor(canvas, { isMobile = false } = {}) {
    this.canvas = canvas;
    this.isMobileDevice = Boolean(isMobile);
    this.keys = new Set();

    // Координаты указателя/мыши на канвасе (вектор считается от позиции бура, а не от центра экрана)
    this.pointerActive = false;
    this._activePointerId = null;
    this._canvasRect = null;
    this.pointerClientX = 0;
    this.pointerClientY = 0;
    this.hoverClientX = 0;
    this.hoverClientY = 0;
    this.hasHover = false;

    // Вектор от тач-стика
    this.joyActive = false;
    this.joyVec = { x: 0, y: 0 };
    this._resetStickFn = null;
    this._dirOut = { x: 0, y: 0 };

    this.onBaseShortcut = null;
    this.onAnyGesture = null;
    this.onCanvasClick = null;

    this._bindKeyboard();
    this._bindCanvasPointer();
    this._bindJoystick();
    window.addEventListener('resize', () => {
      this._canvasRect = null;
    });
  }

  reset() {
    this.keys.clear();
    this.pointerActive = false;
    this._activePointerId = null;
    if (typeof this._resetStickFn === 'function') {
      this._resetStickFn();
    } else {
      this.joyActive = false;
      this.joyVec = { x: 0, y: 0 };
    }
  }

  _notifyGesture() {
    if (typeof this.onAnyGesture === 'function') {
      this.onAnyGesture();
    }
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      this._notifyGesture();
      const code = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
        e.preventDefault();
      }
      this.keys.add(code);

      if (!e.repeat && (code === 'KeyB' || code === 'Space')) {
        if (typeof this.onBaseShortcut === 'function') {
          this.onBaseShortcut(code);
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.pointerActive = false;
    });
  }

  getCanvasLocalPoint(clientX, clientY) {
    const rect = this._canvasRect || (this._canvasRect = this.canvas.getBoundingClientRect());
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
      rect,
    };
  }

  _bindCanvasPointer() {
    this.canvas.addEventListener('pointerdown', (e) => {
      this._notifyGesture();
      this._canvasRect = this.canvas.getBoundingClientRect();
      this.hoverClientX = e.clientX;
      this.hoverClientY = e.clientY;
      this.hasHover = true;

      if (typeof this.onCanvasClick === 'function') {
        const consumed = this.onCanvasClick(e.clientX, e.clientY, e.button);
        if (consumed) return;
      }

      if (e.button === 2) return;

      if (e.pointerType === 'touch') {
        this._showTouchJoystick();
      }
      if (this.pointerActive && this._activePointerId !== null) return;
      this._activePointerId = e.pointerId;
      this.pointerActive = true;
      this.pointerClientX = e.clientX;
      this.pointerClientY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'touch' || (this.pointerActive && e.pointerId === this._activePointerId)) {
        this.hoverClientX = e.clientX;
        this.hoverClientY = e.clientY;
        this.hasHover = true;
      }
      if (!this.pointerActive || e.pointerId !== this._activePointerId) return;
      this.pointerClientX = e.clientX;
      this.pointerClientY = e.clientY;
    });

    const clearPointer = (e) => {
      if (this._activePointerId !== null && e.pointerId !== this._activePointerId) return;
      this.pointerActive = false;
      this._activePointerId = null;
    };

    window.addEventListener('pointerup', clearPointer);
    window.addEventListener('pointercancel', clearPointer);
  }

  _showTouchJoystick() {
    const joyEl = document.getElementById('touch-joystick');
    if (joyEl) joyEl.classList.remove('hidden');
  }

  _bindJoystick() {
    const joyEl = document.getElementById('touch-joystick');
    const knobEl = document.getElementById('joystick-knob');
    if (!joyEl || !knobEl) return;

    // Показываем стик на тач-экранах и мобильных устройствах Яндекс Игр сразу
    if (this.isMobileDevice || 'ontouchstart' in window || navigator.maxTouchPoints > 0) {
      joyEl.classList.remove('hidden');
    }

    let activeTouchId = null;
    let cachedJoyRect = null;
    let maxRadius = 38;

    const updateStick = (clientX, clientY) => {
      const rect = cachedJoyRect || joyEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);

      if (dist > maxRadius) {
        dx = (dx / dist) * maxRadius;
        dy = (dy / dist) * maxRadius;
      }

      knobEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;

      if (dist < 6) {
        this.joyVec.x = 0;
        this.joyVec.y = 0;
      } else {
        this.joyVec.x = dx / maxRadius;
        this.joyVec.y = dy / maxRadius;
      }
    };

    const resetStick = () => {
      activeTouchId = null;
      cachedJoyRect = null;
      this.joyActive = false;
      this.joyVec.x = 0;
      this.joyVec.y = 0;
      knobEl.style.transform = 'translate3d(0px, 0px, 0)';
    };
    this._resetStickFn = resetStick;

    joyEl.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._notifyGesture();
      cachedJoyRect = joyEl.getBoundingClientRect();
      maxRadius = Math.max(28, Math.round(cachedJoyRect.width * 0.33));
      const touch = e.changedTouches[0];
      activeTouchId = touch.identifier;
      this.joyActive = true;
      updateStick(touch.clientX, touch.clientY);
    }, { passive: false });

    joyEl.addEventListener('touchmove', (e) => {
      e.preventDefault();
      e.stopPropagation();
      for (const touch of e.changedTouches) {
        if (touch.identifier === activeTouchId) {
          updateStick(touch.clientX, touch.clientY);
          break;
        }
      }
    }, { passive: false });

    joyEl.addEventListener('touchend', (e) => {
      e.stopPropagation();
      for (const touch of e.changedTouches) {
        if (touch.identifier === activeTouchId) {
          resetStick();
          break;
        }
      }
    });

    joyEl.addEventListener('touchcancel', resetStick);
  }

  /**
   * Возвращает нормализованный вектор направления { x, y }
   * @param {{x: number, y: number}|null} drillScreenPos — экранные координаты самого бура (относительно canvas)
   */
  getDirection(drillScreenPos = null) {
    let kx = 0;
    let ky = 0;

    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ky -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) ky += 1;

    const out = this._dirOut;
    if (kx !== 0 || ky !== 0) {
      const len = Math.hypot(kx, ky);
      out.x = kx / len;
      out.y = ky / len;
      return out;
    }

    if (this.joyActive && (this.joyVec.x !== 0 || this.joyVec.y !== 0)) {
      return this.joyVec;
    }

    if (this.pointerActive) {
      const rect = this._canvasRect || (this._canvasRect = this.canvas.getBoundingClientRect());
      const ox = drillScreenPos ? drillScreenPos.x : rect.width * 0.5;
      const oy = drillScreenPos ? drillScreenPos.y : rect.height * 0.5;
      const dx = (this.pointerClientX - rect.left) - ox;
      const dy = (this.pointerClientY - rect.top) - oy;
      const dist = Math.hypot(dx, dy);
      if (dist >= 18) {
        out.x = dx / dist;
        out.y = dy / dist;
        return out;
      }
    }

    out.x = 0;
    out.y = 0;
    return out;
  }
}
