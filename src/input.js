export class InputController {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();

    // Вектор от мыши/указателя на канвасе
    this.pointerActive = false;
    this.pointerVec = { x: 0, y: 0 };

    // Вектор от тач-стика
    this.joyActive = false;
    this.joyVec = { x: 0, y: 0 };

    this.onBaseShortcut = null;
    this.onAnyGesture = null;

    this._bindKeyboard();
    this._bindCanvasPointer();
    this._bindJoystick();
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

      if (code === 'KeyB' || code === 'Space') {
        if (typeof this.onBaseShortcut === 'function') {
          this.onBaseShortcut();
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

  _bindCanvasPointer() {
    const updateVec = (clientX, clientY) => {
      const rect = this.canvas.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist < 14) {
        this.pointerVec = { x: 0, y: 0 };
      } else {
        this.pointerVec = { x: dx / dist, y: dy / dist };
      }
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      this._notifyGesture();
      if (e.pointerType === 'touch') {
        this._showTouchJoystick();
      }
      this.pointerActive = true;
      updateVec(e.clientX, e.clientY);
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.pointerActive) return;
      updateVec(e.clientX, e.clientY);
    });

    window.addEventListener('pointerup', () => {
      this.pointerActive = false;
      this.pointerVec = { x: 0, y: 0 };
    });

    window.addEventListener('pointercancel', () => {
      this.pointerActive = false;
      this.pointerVec = { x: 0, y: 0 };
    });
  }

  _showTouchJoystick() {
    const joyEl = document.getElementById('touch-joystick');
    if (joyEl) joyEl.classList.remove('hidden');
  }

  _bindJoystick() {
    const joyEl = document.getElementById('touch-joystick');
    const knobEl = document.getElementById('joystick-knob');
    if (!joyEl || !knobEl) return;

    // Показываем стик на тач-экранах сразу
    if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
      joyEl.classList.remove('hidden');
    }

    const maxRadius = 38;
    let activeTouchId = null;

    const updateStick = (clientX, clientY) => {
      const rect = joyEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);

      if (dist > maxRadius) {
        dx = (dx / dist) * maxRadius;
        dy = (dy / dist) * maxRadius;
      }

      knobEl.style.transform = `translate(${dx}px, ${dy}px)`;

      if (dist < 6) {
        this.joyVec = { x: 0, y: 0 };
      } else {
        this.joyVec = { x: dx / maxRadius, y: dy / maxRadius };
      }
    };

    const resetStick = () => {
      activeTouchId = null;
      this.joyActive = false;
      this.joyVec = { x: 0, y: 0 };
      knobEl.style.transform = 'translate(0px, 0px)';
    };

    joyEl.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._notifyGesture();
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
   */
  getDirection() {
    let kx = 0;
    let ky = 0;

    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ky -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) ky += 1;

    if (kx !== 0 || ky !== 0) {
      const len = Math.hypot(kx, ky);
      return { x: kx / len, y: ky / len };
    }

    if (this.joyActive && (this.joyVec.x !== 0 || this.joyVec.y !== 0)) {
      return this.joyVec;
    }

    if (this.pointerActive && (this.pointerVec.x !== 0 || this.pointerVec.y !== 0)) {
      return this.pointerVec;
    }

    return { x: 0, y: 0 };
  }
}
