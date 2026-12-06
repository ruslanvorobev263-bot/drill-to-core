/**
 * Слой абстракции над платформенным SDK (Яндекс Игры).
 * Сейчас работают чистые заглушки для Rewarded-рекламы.
 * При интеграции YaGames достаточно заменить showRewardedAd на вызов ysdk.adv.showRewardedVideo.
 */

const REWARD_LABELS = {
  refuel: 'Дозаправка под землёй (+70% топлива)',
  double_sell: 'Удвоение выручки за руду (x2)',
};

class PlatformSDK {
  constructor() {
    this.ysdk = null;
    this.adShowing = false;
  }

  async init() {
    if (window.YaGames && typeof window.YaGames.init === 'function') {
      try {
        this.ysdk = await window.YaGames.init();
      } catch (err) {
        console.warn('YaGames init failed, fallback to stub:', err);
      }
    }
  }

  /**
   * Показывает Rewarded-рекламу (или заглушку в браузере).
   * @param {'refuel' | 'double_sell'} rewardType
   * @param {() => void} onRewarded
   */
  showRewardedAd(rewardType, onRewarded) {
    if (this.adShowing) return;

    // Если подключён реальный Yandex SDK:
    if (this.ysdk?.adv?.showRewardedVideo) {
      this.adShowing = true;
      this.ysdk.adv.showRewardedVideo({
        callbacks: {
          onRewarded: () => {
            if (typeof onRewarded === 'function') onRewarded();
          },
          onClose: () => {
            this.adShowing = false;
          },
          onError: () => {
            this.adShowing = false;
          },
        },
      });
      return;
    }

    // Заглушка для локального тестирования без SDK
    this._runStubAd(rewardType, onRewarded);
  }

  _runStubAd(rewardType, onRewarded) {
    this.adShowing = true;
    const modal = document.getElementById('modal-ad-stub');
    const desc = document.getElementById('ad-stub-desc');
    const fill = document.getElementById('ad-progress-fill');

    if (!modal || !fill) {
      this.adShowing = false;
      if (typeof onRewarded === 'function') onRewarded();
      return;
    }

    desc.textContent = REWARD_LABELS[rewardType] || 'Имитация Rewarded-рекламы...';
    fill.style.width = '0%';
    modal.classList.remove('hidden');

    const durationMs = 1300;
    const start = performance.now();

    const step = (now) => {
      const progress = Math.min(1, (now - start) / durationMs);
      fill.style.width = `${Math.round(progress * 100)}%`;

      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        modal.classList.add('hidden');
        this.adShowing = false;
        if (typeof onRewarded === 'function') onRewarded();
      }
    };

    requestAnimationFrame(step);
  }
}

export const sdk = new PlatformSDK();
