import { Game } from './game.js';
import { sdk } from './sdk.js';
import { loadSprites } from './sprites.js';
import { loadProgress, mergeProgress, saveProgress } from './storage.js';

// Запрещаем контекстное меню браузера (ПКМ и долгий тап на мобильных — требование Яндекс Игр)
document.addEventListener('contextmenu', (e) => e.preventDefault());

async function bootstrap() {
  // Параллельно инициализируем Яндекс SDK v2 и предзагружаем все пиксель-арт спрайты
  await Promise.all([sdk.init(), loadSprites()]);

  // Загружаем локальное и облачное сохранение, безопасно объединяем
  const localSave = loadProgress();
  const cloudSave = await sdk.loadCloudData();
  const mergedSave = mergeProgress(localSave, cloudSave);

  const canvas = document.getElementById('game-canvas');
  const game = new Game(canvas, mergedSave);

  // Подключаем платформенные паузы (реклама, game_api_pause/resume)
  sdk.onPauseChange = (paused) => {
    game.setExternalPause(paused);
  };

  // Пауза игры, отключение звука и немедленное сохранение при сворачивании вкладки или потере фокуса
  document.addEventListener('visibilitychange', () => {
    const hidden = document.hidden;
    game.setExternalPause(hidden);
    if (hidden) {
      saveProgress(game.save, true);
    }
  });

  window.addEventListener('blur', () => {
    game.setExternalPause(true);
  });

  window.addEventListener('focus', () => {
    if (!document.hidden && !sdk.adShowing) {
      game.setExternalPause(false);
    }
  });

  window.addEventListener('pagehide', () => {
    saveProgress(game.save, true);
  });

  // Первый рендер + обязательный сигнал Яндекс Играм о готовности игры (LoadingAPI.ready)
  game.render();
  sdk.gameReady();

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
