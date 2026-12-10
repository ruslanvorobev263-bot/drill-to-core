/**
 * Мультиплатформенный слой интеграции SDK:
 * - Яндекс Игры (YaGames SDK v2: /sdk.js)
 * - ВКонтакте / VK Direct Games (VK Bridge: window.vkBridge)
 * - Одноклассники / OK Games (FAPI5: https://api.ok.ru/js/fapi5.js)
 * - Локальный режим разработки (заглушка Rewarded-рекламы без SDK)
 *
 * Целевая платформа определяется через <meta name="game-platform" content="yandex|vk|ok">
 * или автоматически по глобальным объектам и URL-параметрам площадки.
 */

const CLOUD_SAVE_KEY = 'drill_to_core_save_v1';

const REWARD_LABELS = {
  refuel: 'Дозаправка под землёй (+70% топлива)',
  double_sell: 'Удвоение выручки за руду (x2)',
  teleport: 'Телепорт на базу (+1 шт.)',
  teleport_50: 'Телепорт 50 м (+1 шт.)',
  teleport_100: 'Телепорт 100 м (+1 шт.)',
  teleport_150: 'Телепорт 150 м (+1 шт.)',
  teleport_200: 'Телепорт 200 м (+1 шт.)',
  dynamite: 'Динамит C4 (+1 шт.)',
  canister: 'Канистра топлива (+1 шт.)',
  drone: 'Дрон-доставщик (+1 шт.)',
  turbo: 'Турбо-бур ×1.5 мощности и скорости (60 сек)',
};

const INTERSTITIAL_COOLDOWN_MS = 180 * 1000; // Не чаще 1 раза в 3 минуты
const CLOUD_SAVE_THROTTLE_MS = 3500;
const OK_LOAD_AD_COOLDOWN_MS = 32 * 1000; // Лимит вызовов FAPI.UI.loadAd на ОК

function withTimeout(promise, ms, fallbackValue = null) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallbackValue), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function getMetaPlatform() {
  const meta = document.querySelector('meta[name="game-platform"]');
  const val = meta?.getAttribute('content')?.trim().toLowerCase();
  if (val === 'yandex' || val === 'vk' || val === 'ok') return val;
  return null;
}

class PlatformSDK {
  constructor() {
    this.platform = 'local'; // 'yandex' | 'vk' | 'ok' | 'local'
    this.targetPlatform = getMetaPlatform();

    // Яндекс Игры
    this.ysdk = null;
    this.player = null;

    // ВКонтакте (VK Bridge)
    this.vkBridge = null;
    this._vkEmbedded = false;

    // Одноклассники (FAPI5)
    this.okReady = false;
    this._okParams = {};
    this._okAdLoaded = false;
    this._okAdLoading = false;
    this._okLastLoadAdAt = 0;
    this._okPendingReward = null;
    this._okPendingInterstitial = null;
    this._okPreloadTimer = null;

    // Общее состояние
    this.adShowing = false;
    this._readySent = false;
    this._gameplayActive = false;
    this._lastAdEndedAt = Date.now(); // Не показываем Interstitial в первые 3 минуты после старта
    this._cloudSaveTimer = null;
    this._pendingCloudData = null;
    this.onPauseChange = null; // (paused: boolean) => void
  }

  async init() {
    const params = new URLSearchParams(window.location.search);
    const meta = this.targetPlatform;

    // 1. ВКонтакте (VK Bridge)
    const hasVkParams = params.has('vk_app_id') || params.has('vk_user_id') || params.has('api_id');
    if ((meta === 'vk' || (!meta && hasVkParams)) && window.vkBridge && typeof window.vkBridge.send === 'function') {
      const ok = await this._initVK(hasVkParams);
      if (ok) return;
    }

    // 2. Одноклассники (FAPI5)
    const hasOkParams = params.has('api_server') && params.has('apiconnection');
    if ((meta === 'ok' || (!meta && hasOkParams)) && window.FAPI && typeof window.FAPI.init === 'function') {
      const ok = await this._initOK();
      if (ok) return;
    }

    // 3. Яндекс Игры (YaGames SDK v2)
    if ((meta === 'yandex' || !meta) && window.YaGames && typeof window.YaGames.init === 'function') {
      const ok = await this._initYandex();
      if (ok) return;
    }

    // 4. Резервная автопроверка если скрипт загрузился без совпадения meta
    if (window.YaGames && typeof window.YaGames.init === 'function') {
      const ok = await this._initYandex();
      if (ok) return;
    }

    this.platform = 'local';
  }

  // ===================== ЯНДЕКС ИГРЫ =====================

  async _initYandex() {
    try {
      this.ysdk = await window.YaGames.init();
    } catch (err) {
      console.warn('YaGames.init не удался, используется локальный режим:', err);
      this.ysdk = null;
      return false;
    }

    this.platform = 'yandex';

    try {
      if (typeof this.ysdk.on === 'function') {
        this.ysdk.on('game_api_pause', () => this._notifyPause(true));
        this.ysdk.on('game_api_resume', () => {
          if (!this.adShowing) this._notifyPause(false);
        });
      }
    } catch (err) {
      console.warn('Не удалось подписаться на события паузы YaGames:', err);
    }

    try {
      if (typeof this.ysdk.getPlayer === 'function') {
        this.player = await this.ysdk.getPlayer({ scopes: false });
      }
    } catch (err) {
      console.warn('Облачный игрок недоступен, используются локальные сохранения:', err);
      this.player = null;
    }

    return true;
  }

  // ===================== ВКОНТАКТЕ (VK BRIDGE) =====================

  async _initVK(hasVkParams) {
    const bridge = window.vkBridge;
    const host = window.location.hostname || '';
    const isLocal = host === 'localhost' || host === '127.0.0.1' || window.location.protocol === 'file:';
    const inIframe = (() => {
      try {
        return window.self !== window.top;
      } catch (_) {
        return true;
      }
    })();

    const isEmbedded = Boolean(
      hasVkParams ||
      (!isLocal && inIframe) ||
      (typeof bridge.isEmbedded === 'function' && bridge.isEmbedded()) ||
      (typeof bridge.isWebView === 'function' && bridge.isWebView())
    );

    // Если VK-билд открыт локально на ПК в обычном браузере — оставляем локальный режим с заглушкой рекламы
    if (!isEmbedded) {
      return false;
    }

    this.vkBridge = bridge;
    this._vkEmbedded = true;
    this.platform = 'vk';

    try {
      if (typeof bridge.subscribe === 'function') {
        bridge.subscribe((e) => {
          const type = e?.detail?.type;
          if (type === 'VKWebAppViewHide') {
            this._notifyPause(true);
          } else if (type === 'VKWebAppViewRestore') {
            if (!this.adShowing) this._notifyPause(false);
          }
        });
      }
    } catch (err) {
      console.warn('vkBridge.subscribe error:', err);
    }

    try {
      await withTimeout(bridge.send('VKWebAppInit'), 4000, null);
    } catch (err) {
      console.warn('VKWebAppInit error:', err);
    }

    // Тихо проверяем/прогреваем наличие нативной рекламы (не блокируя старт)
    try {
      bridge.send('VKWebAppCheckNativeAds', { ad_format: 'reward' }).catch(() => {});
      bridge.send('VKWebAppCheckNativeAds', { ad_format: 'interstitial' }).catch(() => {});
    } catch (_) {
      // ignore
    }

    return true;
  }

  // ===================== ОДНОКЛАССНИКИ (FAPI5) =====================

  async _initOK() {
    const FAPI = window.FAPI;
    let rParams = {};
    try {
      rParams = FAPI.Util?.getRequestParameters ? FAPI.Util.getRequestParameters() : {};
    } catch (_) {
      rParams = {};
    }

    const urlParams = new URLSearchParams(window.location.search);
    const apiServer = rParams.api_server || urlParams.get('api_server');
    const apiConnection = rParams.apiconnection || urlParams.get('apiconnection');

    // Вне контейнера Одноклассников (локальный тест) оставляем локальный режим
    if (!apiServer || !apiConnection) {
      return false;
    }

    this._okParams = rParams;

    // Регистрируем обязательный глобальный обработчик ответов FAPI.UI.*
    const prevCallback = typeof window.API_callback === 'function' ? window.API_callback : null;
    window.API_callback = (method, result, data) => {
      this._handleOkCallback(method, result, data);
      if (prevCallback) {
        try {
          prevCallback(method, result, data);
        } catch (_) {
          // ignore
        }
      }
    };

    const okInit = await withTimeout(
      new Promise((resolve) => {
        try {
          FAPI.init(
            apiServer,
            apiConnection,
            () => resolve(true),
            (err) => {
              console.warn('FAPI.init error:', err);
              resolve(false);
            }
          );
        } catch (err) {
          console.warn('FAPI.init exception:', err);
          resolve(false);
        }
      }),
      4500,
      false
    );

    if (!okInit) return false;

    this.okReady = true;
    this.platform = 'ok';

    // Фоновая предзагрузка первого Rewarded-ролика (через короткую паузу после старта)
    this._scheduleOkPreload(1500);
    return true;
  }

  _scheduleOkPreload(delayMs = OK_LOAD_AD_COOLDOWN_MS) {
    if (!this.okReady || !window.FAPI?.UI?.loadAd) return;
    if (this._okPreloadTimer) clearTimeout(this._okPreloadTimer);
    this._okPreloadTimer = setTimeout(() => {
      this._okPreloadTimer = null;
      if (!this.okReady || this.adShowing || this._okAdLoaded || this._okAdLoading) return;
      if (Date.now() - this._okLastLoadAdAt < OK_LOAD_AD_COOLDOWN_MS) return;
      this._okAdLoading = true;
      this._okLastLoadAdAt = Date.now();
      try {
        window.FAPI.UI.loadAd();
      } catch (_) {
        this._okAdLoading = false;
      }
    }, Math.max(0, delayMs));
  }

  _handleOkCallback(method, result, data) {
    if (method === 'loadAd') {
      this._okAdLoading = false;
      const isReady = result === 'ok' && (data === 'ready' || data === 'ad_prepared' || !data);
      if (isReady) {
        this._okAdLoaded = true;
        // Если игрок уже нажал кнопку Rewarded и ждёт загрузки — сразу запускаем показ
        if (this._okPendingReward && this._okPendingReward.waitingLoad) {
          this._okPendingReward.waitingLoad = false;
          try {
            window.FAPI.UI.showLoadedAd();
          } catch (err) {
            console.warn('FAPI.UI.showLoadedAd exception:', err);
            this._finishOkReward(false);
          }
        }
      } else {
        this._okAdLoaded = false;
        if (this._okPendingReward && this._okPendingReward.waitingLoad) {
          this._finishOkReward(false);
        }
      }
      return;
    }

    if (method === 'showLoadedAd') {
      this._okAdLoaded = false;
      const watched = result === 'ok' && (data === 'complete' || data === 'ad_shown');
      this._finishOkReward(watched);
      this._scheduleOkPreload(OK_LOAD_AD_COOLDOWN_MS);
      return;
    }

    if (method === 'showAd') {
      const shown = result === 'ok' && (data === 'ad_shown' || data === 'complete');
      this._finishOkInterstitial(shown);
    }
  }

  _finishOkReward(watched) {
    const pending = this._okPendingReward;
    if (!pending) return;
    this._okPendingReward = null;
    if (pending.timeoutId) clearTimeout(pending.timeoutId);

    this.adShowing = false;
    if (watched) {
      this._lastAdEndedAt = Date.now();
      if (typeof pending.onRewarded === 'function') {
        try {
          pending.onRewarded();
        } catch (err) {
          console.warn('OK onRewarded callback error:', err);
        }
      }
    }
    this._notifyPause(false);
  }

  _finishOkInterstitial(wasShown) {
    const pending = this._okPendingInterstitial;
    if (!pending) return;
    this._okPendingInterstitial = null;
    if (pending.timeoutId) clearTimeout(pending.timeoutId);

    this.adShowing = false;
    if (wasShown) this._lastAdEndedAt = Date.now();
    this._notifyPause(false);
    if (typeof pending.onDone === 'function') {
      pending.onDone();
    }
  }

  // ===================== ОБЩИЕ МЕТОДЫ ПЛАТФОРМЫ =====================

  isPlatformEnvironment() {
    return this.platform !== 'local';
  }

  isYandexEnvironment() {
    return this.platform === 'yandex';
  }

  isMobile() {
    try {
      if (this.platform === 'yandex' && this.ysdk?.deviceInfo) {
        return Boolean(this.ysdk.deviceInfo.isMobile() || this.ysdk.deviceInfo.isTablet());
      }
      if (this.platform === 'vk') {
        const vp = new URLSearchParams(window.location.search).get('vk_platform') || '';
        if (vp) {
          return vp !== 'desktop_web';
        }
      }
      if (this.platform === 'ok') {
        const mob = String(this._okParams.mob || this._okParams.platform || '').toLowerCase();
        if (mob && mob !== 'web' && mob !== 'desktop') {
          return true;
        }
      }
    } catch (_) {
      // ignore
    }
    return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  }

  // Сигнал о завершении загрузки игры (обязательно для Яндекс Игр)
  gameReady() {
    if (this._readySent) return;
    this._readySent = true;
    try {
      if (this.platform === 'yandex') {
        this.ysdk?.features?.LoadingAPI?.ready();
      }
    } catch (err) {
      console.warn('LoadingAPI.ready error:', err);
    }
  }

  gameplayStart() {
    if (this._gameplayActive || this.adShowing) return;
    this._gameplayActive = true;
    try {
      if (this.platform === 'yandex') {
        this.ysdk?.features?.GameplayAPI?.start();
      }
    } catch (_) {
      // ignore
    }
  }

  gameplayStop() {
    if (!this._gameplayActive) return;
    this._gameplayActive = false;
    try {
      if (this.platform === 'yandex') {
        this.ysdk?.features?.GameplayAPI?.stop();
      }
    } catch (_) {
      // ignore
    }
  }

  _notifyPause(paused) {
    if (paused) {
      this.gameplayStop();
    }
    if (typeof this.onPauseChange === 'function') {
      this.onPauseChange(Boolean(paused));
    }
  }

  // ===================== ОБЛАЧНЫЕ СОХРАНЕНИЯ =====================

  async loadCloudData() {
    // 1. Яндекс Игры
    if (this.platform === 'yandex' && this.player && typeof this.player.getData === 'function') {
      try {
        const data = await this.player.getData();
        if (data && typeof data === 'object' && Object.keys(data).length > 0) {
          return data;
        }
      } catch (err) {
        console.warn('Ошибка загрузки облачного сохранения (Яндекс):', err);
      }
      return null;
    }

    // 2. ВКонтакте (VKWebAppStorageGet)
    if (this.platform === 'vk' && this.vkBridge) {
      try {
        const res = await withTimeout(
          this.vkBridge.send('VKWebAppStorageGet', { keys: [CLOUD_SAVE_KEY] }),
          3500,
          null
        );
        const entry = res?.keys?.find((k) => k.key === CLOUD_SAVE_KEY);
        if (entry?.value) {
          const parsed = JSON.parse(entry.value);
          if (parsed && typeof parsed === 'object') return parsed;
        }
      } catch (err) {
        console.warn('Ошибка загрузки облачного сохранения (VK):', err);
      }
      return null;
    }

    // 3. Одноклассники (FAPI.Client.call storage.get)
    if (this.platform === 'ok' && this.okReady && window.FAPI?.Client?.call) {
      try {
        const raw = await withTimeout(
          new Promise((resolve) => {
            window.FAPI.Client.call(
              { method: 'storage.get', keys: CLOUD_SAVE_KEY },
              (status, data) => {
                if (status === 'ok' && data) {
                  const val = data?.data?.[CLOUD_SAVE_KEY] ?? data?.[CLOUD_SAVE_KEY] ?? null;
                  resolve(val);
                } else {
                  resolve(null);
                }
              }
            );
          }),
          3500,
          null
        );
        if (typeof raw === 'string' && raw.length > 0) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') return parsed;
        }
      } catch (err) {
        console.warn('Ошибка загрузки облачного сохранения (OK):', err);
      }
      return null;
    }

    return null;
  }

  saveCloudData(data, immediate = false) {
    if (!this.isPlatformEnvironment()) return;
    if (this.platform === 'yandex' && (!this.player || typeof this.player.setData !== 'function')) return;

    this._pendingCloudData = data;

    if (immediate) {
      this._flushCloudData();
      return;
    }

    if (this._cloudSaveTimer) return;
    this._cloudSaveTimer = setTimeout(() => {
      this._cloudSaveTimer = null;
      this._flushCloudData();
    }, CLOUD_SAVE_THROTTLE_MS);
  }

  _flushCloudData() {
    if (!this._pendingCloudData) return;
    const payload = this._pendingCloudData;
    this._pendingCloudData = null;

    if (this.platform === 'yandex' && this.player?.setData) {
      try {
        const p = this.player.setData(payload, false);
        if (p && typeof p.catch === 'function') {
          p.catch((err) => console.warn('Ошибка записи облачного сохранения (Яндекс):', err));
        }
      } catch (err) {
        console.warn('Ошибка вызова player.setData:', err);
      }
      return;
    }

    if (this.platform === 'vk' && this.vkBridge) {
      try {
        const json = JSON.stringify(payload);
        // Лимит VK Storage на значение одного ключа — 4096 символов
        if (json.length <= 4096) {
          this.vkBridge
            .send('VKWebAppStorageSet', { key: CLOUD_SAVE_KEY, value: json })
            .catch((err) => console.warn('Ошибка записи VKWebAppStorageSet:', err));
        }
      } catch (err) {
        console.warn('VK storage serialize error:', err);
      }
      return;
    }

    if (this.platform === 'ok' && this.okReady && window.FAPI?.Client?.call) {
      try {
        const json = JSON.stringify(payload);
        window.FAPI.Client.call(
          { method: 'storage.set', key: CLOUD_SAVE_KEY, value: json },
          (status, _data, error) => {
            if (status !== 'ok') {
              console.warn('Ошибка записи OK storage.set:', error);
            }
          }
        );
      } catch (err) {
        console.warn('OK storage serialize error:', err);
      }
    }
  }

  // ===================== РЕКЛАМА (REWARDED & INTERSTITIAL) =====================

  /**
   * Показывает Rewarded-рекламу (реальный SDK текущей площадки или локальная заглушка).
   * @param {string} rewardType
   * @param {() => void} onRewarded
   */
  showRewardedAd(rewardType, onRewarded) {
    if (this.adShowing) return;

    // 1. Яндекс Игры
    if (this.platform === 'yandex' && this.ysdk?.adv?.showRewardedVideo) {
      this.adShowing = true;
      let rewarded = false;
      this._notifyPause(true);

      try {
        this.ysdk.adv.showRewardedVideo({
          callbacks: {
            onOpen: () => this._notifyPause(true),
            onRewarded: () => {
              if (!rewarded) {
                rewarded = true;
                if (typeof onRewarded === 'function') onRewarded();
              }
            },
            onClose: () => {
              this.adShowing = false;
              this._lastAdEndedAt = Date.now();
              this._notifyPause(false);
            },
            onError: (err) => {
              console.warn('Rewarded video error (Яндекс):', err);
              this.adShowing = false;
              this._notifyPause(false);
            },
          },
        });
      } catch (err) {
        console.warn('showRewardedVideo exception:', err);
        this.adShowing = false;
        this._notifyPause(false);
      }
      return;
    }

    // 2. ВКонтакте (VK Bridge — VKWebAppShowNativeAds, ad_format: 'reward')
    if (this.platform === 'vk' && this.vkBridge) {
      this.adShowing = true;
      this._notifyPause(true);

      this.vkBridge
        .send('VKWebAppShowNativeAds', { ad_format: 'reward' })
        .then((data) => {
          this.adShowing = false;
          if (data?.result) {
            this._lastAdEndedAt = Date.now();
            if (typeof onRewarded === 'function') onRewarded();
          }
          this._notifyPause(false);
          // Предзагружаем следующий ролик
          this.vkBridge.send('VKWebAppCheckNativeAds', { ad_format: 'reward' }).catch(() => {});
        })
        .catch((err) => {
          console.warn('VKWebAppShowNativeAds (reward) error:', err);
          this.adShowing = false;
          this._notifyPause(false);
        });
      return;
    }

    // 3. Одноклассники (FAPI5 — FAPI.UI.loadAd -> FAPI.UI.showLoadedAd)
    if (this.platform === 'ok' && this.okReady && window.FAPI?.UI) {
      this.adShowing = true;
      this._notifyPause(true);

      const timeoutId = setTimeout(() => {
        // Защита от зависания, если рекламная сеть не вернула API_callback
        this._finishOkReward(false);
      }, 45000);

      if (this._okAdLoaded && typeof window.FAPI.UI.showLoadedAd === 'function') {
        this._okPendingReward = { waitingLoad: false, onRewarded, timeoutId };
        try {
          window.FAPI.UI.showLoadedAd();
        } catch (err) {
          console.warn('FAPI.UI.showLoadedAd exception:', err);
          this._finishOkReward(false);
        }
      } else if (typeof window.FAPI.UI.loadAd === 'function') {
        this._okPendingReward = { waitingLoad: true, onRewarded, timeoutId };
        this._okAdLoading = true;
        this._okLastLoadAdAt = Date.now();
        try {
          window.FAPI.UI.loadAd();
        } catch (err) {
          console.warn('FAPI.UI.loadAd exception:', err);
          this._okAdLoading = false;
          this._finishOkReward(false);
        }
      } else {
        clearTimeout(timeoutId);
        this.adShowing = false;
        this._notifyPause(false);
      }
      return;
    }

    // 4. Локальная заглушка (строго только вне продакшен-площадок!)
    this._runStubAd(rewardType, onRewarded);
  }

  /**
   * Мягкая межэкранная реклама (Interstitial) на естественных паузах, не чаще 1 раза в 3 минуты.
   * @param {() => void} [onDone]
   */
  showInterstitialAd(onDone) {
    const finish = () => {
      if (typeof onDone === 'function') onDone();
    };

    if (this.adShowing || Date.now() - this._lastAdEndedAt < INTERSTITIAL_COOLDOWN_MS) {
      finish();
      return;
    }

    // 1. Яндекс Игры
    if (this.platform === 'yandex' && this.ysdk?.adv?.showFullscreenAdv) {
      this.adShowing = true;
      let doneCalled = false;
      const safeDone = () => {
        if (doneCalled) return;
        doneCalled = true;
        this.adShowing = false;
        this._notifyPause(false);
        finish();
      };

      try {
        this.ysdk.adv.showFullscreenAdv({
          callbacks: {
            onOpen: () => this._notifyPause(true),
            onClose: (wasShown) => {
              if (wasShown) this._lastAdEndedAt = Date.now();
              safeDone();
            },
            onError: () => safeDone(),
          },
        });
      } catch (_) {
        safeDone();
      }
      return;
    }

    // 2. ВКонтакте (VKWebAppShowNativeAds, ad_format: 'interstitial')
    if (this.platform === 'vk' && this.vkBridge) {
      this.adShowing = true;
      this._notifyPause(true);

      this.vkBridge
        .send('VKWebAppShowNativeAds', { ad_format: 'interstitial' })
        .then((data) => {
          if (data?.result) this._lastAdEndedAt = Date.now();
          this.adShowing = false;
          this._notifyPause(false);
          finish();
          this.vkBridge.send('VKWebAppCheckNativeAds', { ad_format: 'interstitial' }).catch(() => {});
        })
        .catch(() => {
          this.adShowing = false;
          this._notifyPause(false);
          finish();
        });
      return;
    }

    // 3. Одноклассники (FAPI.UI.showAd)
    if (this.platform === 'ok' && this.okReady && typeof window.FAPI?.UI?.showAd === 'function') {
      this.adShowing = true;
      this._notifyPause(true);

      const timeoutId = setTimeout(() => {
        this._finishOkInterstitial(false);
      }, 25000);

      this._okPendingInterstitial = { onDone: finish, timeoutId };
      try {
        window.FAPI.UI.showAd();
      } catch (_) {
        this._finishOkInterstitial(false);
      }
      return;
    }

    finish();
  }

  _runStubAd(rewardType, onRewarded) {
    this.adShowing = true;
    this._notifyPause(true);

    const modal = document.getElementById('modal-ad-stub');
    const desc = document.getElementById('ad-stub-desc');
    const fill = document.getElementById('ad-progress-fill');

    if (!modal || !fill) {
      this.adShowing = false;
      this._notifyPause(false);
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
        this._lastAdEndedAt = Date.now();
        this._notifyPause(false);
        if (typeof onRewarded === 'function') onRewarded();
      }
    };

    requestAnimationFrame(step);
  }
}

export const sdk = new PlatformSDK();
