// Загрузчик Hi-Bit пиксель-арт спрайтов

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
  fuel_station: './assets/sprites/fuel_station.png',
  ore_coal: './assets/sprites/ore_coal.png',
  ore_iron: './assets/sprites/ore_iron.png',
  ore_gold: './assets/sprites/ore_gold.png',
  ore_ruby: './assets/sprites/ore_ruby.png',
  ore_diamond: './assets/sprites/ore_diamond.png',
};

export const sprites = {};

let started = false;

export function loadSprites() {
  if (started) return;
  started = true;

  for (const [key, src] of Object.entries(SPRITE_PATHS)) {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      sprites[key] = img;
    };
    img.onerror = () => {
      console.warn(`Не удалось загрузить спрайт: ${src}`);
    };
    img.src = src;
  }
}

export function getSprite(key) {
  const img = sprites[key];
  return img && img.complete && img.naturalWidth > 0 ? img : null;
}
