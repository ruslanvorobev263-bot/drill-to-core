export class Effects {
  constructor() {
    this.particles = [];
    this.texts = [];
    this.shakeTime = 0;
    this.shakeIntensity = 0;
  }

  addShake(intensity = 4, duration = 0.12) {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
    this.shakeTime = Math.max(this.shakeTime, duration);
  }

  // Крупные угловатые осколки породы с тёмной пиксельной обводкой
  spawnChips(x, y, color, count = 6) {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 55 + Math.random() * 175;
      const size = 4 + Math.floor(Math.random() * 6);
      const maxLife = 0.35 + Math.random() * 0.3;
      this.particles.push({
        type: 'chip',
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 55,
        size,
        color,
        life: maxLife,
        maxLife,
        gravity: 420,
      });
    }
  }

  // Раскалённые оранжево-жёлтые искры от титанового бура
  spawnSparks(x, y, backAngle, count = 5) {
    const sparkPalette = ['#ffffff', '#fef08a', '#fbbf24', '#f97316', '#ea580c'];
    for (let i = 0; i < count; i++) {
      const spread = (Math.random() - 0.5) * 1.9;
      const angle = backAngle + spread;
      const speed = 130 + Math.random() * 260;
      const maxLife = 0.16 + Math.random() * 0.22;
      this.particles.push({
        type: 'spark',
        x: x + (Math.random() - 0.5) * 8,
        y: y + (Math.random() - 0.5) * 8,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 25,
        size: 3 + Math.floor(Math.random() * 3),
        color: sparkPalette[Math.floor(Math.random() * sparkPalette.length)],
        life: maxLife,
        maxLife,
        gravity: 260,
      });
    }
  }

  // Пиксельный дым из выхлопных труб бура
  spawnSmoke(x, y, count = 1) {
    const smokePalette = ['#4b5563', '#6b7280', '#9ca3af'];
    for (let i = 0; i < count; i++) {
      const maxLife = 0.55 + Math.random() * 0.45;
      this.particles.push({
        type: 'smoke',
        x: x + (Math.random() - 0.5) * 6,
        y: y + (Math.random() - 0.5) * 4,
        vx: (Math.random() - 0.5) * 28 - 10,
        vy: -32 - Math.random() * 34,
        size: 6 + Math.floor(Math.random() * 6),
        color: smokePalette[Math.floor(Math.random() * smokePalette.length)],
        life: maxLife,
        maxLife,
        gravity: -18,
      });
    }
  }

  spawnFloatingText(x, y, text, color = '#ffd166') {
    this.texts.push({
      x,
      y,
      vy: -48,
      text,
      color,
      life: 1.05,
      maxLife: 1.05,
    });
  }

  update(dt) {
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      if (this.shakeTime === 0) this.shakeIntensity = 0;
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.type === 'smoke') {
        p.size += dt * 11;
        p.vx *= 0.96;
      } else if (p.type === 'spark') {
        p.vx *= 0.94;
      }
    }

    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.life -= dt;
      if (t.life <= 0) {
        this.texts.splice(i, 1);
        continue;
      }
      t.y += t.vy * dt;
    }
  }

  getShakeOffset() {
    if (this.shakeTime <= 0) return { x: 0, y: 0 };
    return {
      x: (Math.random() - 0.5) * 2 * this.shakeIntensity,
      y: (Math.random() - 0.5) * 2 * this.shakeIntensity,
    };
  }

  render(ctx) {
    for (const p of this.particles) {
      const ratio = Math.max(0, p.life / p.maxLife);
      const px = Math.round(p.x / 2) * 2;
      const py = Math.round(p.y / 2) * 2;
      const sz = Math.max(2, Math.round(p.size / 2) * 2);

      if (p.type === 'smoke') {
        ctx.globalAlpha = ratio * 0.55;
        ctx.fillStyle = '#1f2430';
        ctx.fillRect(px - sz / 2 - 2, py - sz / 2 - 2, sz + 4, sz + 4);
        ctx.fillStyle = p.color;
        ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
      } else if (p.type === 'spark') {
        ctx.globalAlpha = Math.min(1, ratio * 1.4);
        ctx.fillStyle = p.color;
        ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
        // Хвост искры
        ctx.globalAlpha = ratio * 0.65;
        ctx.fillStyle = '#f97316';
        ctx.fillRect(px - p.vx * 0.018 - 1, py - p.vy * 0.018 - 1, 2, 2);
      } else {
        ctx.globalAlpha = Math.min(1, ratio * 1.2);
        ctx.fillStyle = '#090b10';
        ctx.fillRect(px - sz / 2 - 2, py - sz / 2 - 2, sz + 4, sz + 4);
        ctx.fillStyle = p.color;
        ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
      }
    }

    ctx.font = 'bold 17px monospace';
    ctx.textAlign = 'center';
    for (const t of this.texts) {
      ctx.globalAlpha = Math.max(0, t.life / t.maxLife);
      ctx.fillStyle = '#05070c';
      ctx.fillText(t.text, t.x + 2, t.y + 2);
      ctx.fillText(t.text, t.x - 1, t.y - 1);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;
  }
}
