import { Game } from './game.js';
import { sdk } from './sdk.js';
import { loadSprites } from './sprites.js';
import { loadProgress, mergeProgress, saveProgress } from './storage.js';

// Запрещаем контекстное меню браузера (ПКМ и долгий тап на мобильных)
document.addEventListener('contextmenu', (e) => e.preventDefault());

function detectMobileDevice() {
  if (sdk.isPlatformEnvironment() && sdk.isMobile()) return true;
  const params = new URLSearchParams(window.location.search);
  const vkPlatform = params.get('vk_platform');
  if (vkPlatform && vkPlatform !== 'desktop_web') return true;
  const okMob = (params.get('mob') || params.get('platform') || '').toLowerCase();
  if (okMob && okMob !== 'web' && okMob !== 'desktop') return true;
  if (window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
    return true;
  }
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')) {
    return true;
  }
  const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  return hasTouch && Math.min(window.innerWidth, window.innerHeight) <= 900;
}

function setupLandscapeGuard(game) {
  const overlay = document.getElementById('rotate-overlay');

  const updateOrientation = () => {
    const isMobile = detectMobileDevice();
    const isPortrait = window.innerHeight > window.innerWidth;
    const locked = isMobile && isPortrait;
    if (overlay) {
      overlay.classList.toggle('hidden', !locked);
    }
    game.setOrientationPause(locked);
  };

  updateOrientation();
  window.addEventListener('resize', updateOrientation);
  window.addEventListener('orientationchange', updateOrientation);
  if (window.screen?.orientation?.addEventListener) {
    window.screen.orientation.addEventListener('change', updateOrientation);
  }

  // На Android/поддерживаемых WebView мягко запрашиваем блокировку альбомной ориентации по первому тапу
  if (window.screen?.orientation && typeof window.screen.orientation.lock === 'function') {
    const tryLockLandscape = () => {
      if (!detectMobileDevice()) return;
      try {
        const res = window.screen.orientation.lock('landscape');
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_) {
        // ignore
      }
    };
    window.addEventListener('pointerdown', tryLockLandscape, { once: true, passive: true });
  }
}

async function bootstrap() {
  // Параллельно инициализируем платформенный SDK и предзагружаем все пиксель-арт спрайты
  await Promise.all([sdk.init(), loadSprites()]);

  // Загружаем локальное и облачное сохранение, безопасно объединяем
  const localSave = loadProgress();
  const cloudSave = await sdk.loadCloudData();
  const mergedSave = mergeProgress(localSave, cloudSave);

  const canvas = document.getElementById('game-canvas');
  const game = new Game(canvas, mergedSave);

  // Ограничение мобильной версии только горизонтальным (альбомным) режимом
  setupLandscapeGuard(game);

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
