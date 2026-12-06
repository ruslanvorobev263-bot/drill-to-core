import { Game } from './game.js';
import { sdk } from './sdk.js';

async function bootstrap() {
  await sdk.init();

  const canvas = document.getElementById('game-canvas');
  const game = new Game(canvas);

  let lastTime = performance.now();
  function loop(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    game.update(dt);
    game.render();

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

bootstrap();
