// Загрузчик Hi-Bit пиксель-арт спрайтов (возвращает Promise для LoadingAPI.ready())

const SPRITE_PATHS = {
  bg_mountains_forest: './assets/sprites/bg_mountains_forest.png',
  moon_3d: './assets/sprites/moon_3d.png',
  cloud_bank_1: './assets/sprites/cloud_bank_1.png',
  cloud_bank_2: './assets/sprites/cloud_bank_2.png',
  cloud_mid_1: './assets/sprites/cloud_mid_1.png',
  cloud_mid_2: './assets/sprites/cloud_mid_2.png',
  cloud_mid_3: './assets/sprites/cloud_mid_3.png',
  drill: './assets/sprites/drill.png',
  dome_base: './assets/sprites/dome_base.png',
  headframe: './assets/sprites/headframe.png',
  elevator_platform: './assets/sprites/elevator_platform.png',
  fuel_station: './assets/sprites/fuel_station.png',
  ore_coal: './assets/sprites/ore_coal.png',
  ore_iron: './assets/sprites/ore_iron.png',
  ore_gold: './assets/sprites/ore_gold.png',
  ore_ruby: './assets/sprites/ore_ruby.png',
  ore_diamond: './assets/sprites/ore_diamond.png',
  ore_corenite: './assets/sprites/ore_corenite.png',
};

export const sprites = {};

let loadPromise = null;

export function loadSprites() {
  if (loadPromise) return loadPromise;

  const entries = Object.entries(SPRITE_PATHS);
  const allLoaded = Promise.all(
    entries.map(
      ([key, src]) =>
        new Promise((resolve) => {
          const img = new Image();
          img.decoding = 'async';
          img.onload = () => {
            sprites[key] = img;
            resolve();
          };
          img.onerror = () => {
            console.warn(`Не удалось загрузить спрайт: ${src}`);
            resolve();
          };
          img.src = src;
        })
    )
  );

  // Гарантируем завершение загрузки даже при медленной сети (не вешаем LoadingAPI.ready)
  let timerId = null;
  const safetyTimeout = new Promise((resolve) => {
    timerId = setTimeout(resolve, 4000);
  });
  loadPromise = Promise.race([
    allLoaded.then(() => {
      if (timerId !== null) clearTimeout(timerId);
    }),
    safetyTimeout,
  ]);
  return loadPromise;
}

export function getSprite(key) {
  const img = sprites[key];
  return img && img.complete && img.naturalWidth > 0 ? img : null;
}
