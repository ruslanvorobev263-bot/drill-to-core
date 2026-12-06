export const TILE_SIZE = 96; // 1 метр глубины в мировых пикселях
export const CELL_SIZE = 24; // Мелкая разрушаемая микро-клетка (4x4 на метр)
export const CELLS_PER_METER = 4;
export const CHUNK_CELLS = 16; // Размер чанка кэша (16x16 клеток = 384x384 px)
export const WORLD_COLS = 64; // Широкая шахта (64 тайла)
export const MAX_ROWS = 200; // Глубина ядра (200 м)
export const METERS_PER_ROW = 1;

// Слои породы по глубине — глубокая тёмная палитра под мощный контраст 3D-освещения бура (ресурсы остаются отчётливо видны)
export const LAYERS = [
  {
    id: 'soil',
    name: 'Каменистый реголит',
    minRow: 0,
    maxRow: 20,
    hardness: 1.0,
    color: '#0e1016',
    accent: '#07080c',
    speckle: '#171b24',
    vein: '#1f2530',
    fleck: '#2b3342',
  },
  {
    id: 'clay',
    name: 'Железистый сланец',
    minRow: 21,
    maxRow: 45,
    hardness: 2.2,
    color: '#120e0e',
    accent: '#080606',
    speckle: '#1d1716',
    vein: '#2b1e18',
    fleck: '#402d24',
  },
  {
    id: 'limestone',
    name: 'Тёмный известняк',
    minRow: 46,
    maxRow: 75,
    hardness: 3.8,
    color: '#0b0f16',
    accent: '#05070a',
    speckle: '#141b26',
    vein: '#1d2736',
    fleck: '#2d3b50',
  },
  {
    id: 'granite',
    name: 'Глубинный гранит',
    minRow: 76,
    maxRow: 110,
    hardness: 6.0,
    color: '#0b0c13',
    accent: '#050509',
    speckle: '#131521',
    vein: '#1e1b2c',
    fleck: '#2d3147',
  },
  {
    id: 'basalt',
    name: 'Чёрный базальт',
    minRow: 111,
    maxRow: 145,
    hardness: 9.0,
    color: '#09070f',
    accent: '#040307',
    speckle: '#110e1c',
    vein: '#0f1f2b',
    fleck: '#242b42',
  },
  {
    id: 'magma',
    name: 'Раскалённая мантия',
    minRow: 146,
    maxRow: 168,
    hardness: 13.0,
    color: '#110608',
    accent: '#080203',
    speckle: '#1e0a0d',
    vein: '#61200e',
    fleck: '#995318',
  },
  {
    id: 'core',
    name: 'Ядро планеты',
    minRow: 169,
    maxRow: 999,
    hardness: 20.0,
    color: '#1a0905',
    accent: '#0d0402',
    speckle: '#301107',
    vein: '#85480f',
    fleck: '#bd9838',
  },
];

// Виды руд
export const ORES = {
  coal: {
    id: 'coal',
    name: 'Уголь',
    value: 12,
    color: '#1f2937',
    glow: '#4b5563',
    icon: '🪨',
    minRow: 1,
    maxRow: 65,
    chance: 0.14,
  },
  iron: {
    id: 'iron',
    name: 'Железо',
    value: 28,
    color: '#cbd5e1',
    glow: '#94a3b8',
    icon: '🔩',
    minRow: 15,
    maxRow: 100,
    chance: 0.11,
  },
  gold: {
    id: 'gold',
    name: 'Золото',
    value: 65,
    color: '#facc15',
    glow: '#fef08a',
    icon: '🪙',
    minRow: 40,
    maxRow: 145,
    chance: 0.085,
  },
  ruby: {
    id: 'ruby',
    name: 'Рубин',
    value: 140,
    color: '#f43f5e',
    glow: '#fda4af',
    icon: '♦️',
    minRow: 75,
    maxRow: 168,
    chance: 0.065,
  },
  diamond: {
    id: 'diamond',
    name: 'Алмаз',
    value: 320,
    color: '#38bdf8',
    glow: '#bae6fd',
    icon: '💎',
    minRow: 110,
    maxRow: 170,
    chance: 0.05,
  },
};

// Конфигурация улучшений на базе
export const UPGRADE_DEFS = [
  {
    id: 'drill',
    name: 'Бур',
    icon: '🔩',
    baseCost: 50,
    costMult: 1.65,
    maxLevel: 15,
    describe: (lvl) => `Мощность бурения: ${(1.5 + (lvl - 1) * 1.1).toFixed(1)}`,
  },
  {
    id: 'fuel',
    name: 'Бак топлива',
    icon: '⛽',
    baseCost: 40,
    costMult: 1.55,
    maxLevel: 15,
    describe: (lvl) => `Ёмкость бака: ${Math.round(100 + (lvl - 1) * 45)} ед.`,
  },
  {
    id: 'cargo',
    name: 'Грузовой отсек',
    icon: '📦',
    baseCost: 45,
    costMult: 1.6,
    maxLevel: 15,
    describe: (lvl) => `Вместимость: ${8 + (lvl - 1) * 4} руд`,
  },
  {
    id: 'price',
    name: 'Обогащение руды',
    icon: '💎',
    baseCost: 80,
    costMult: 1.75,
    maxLevel: 12,
    describe: (lvl) => `Цена продажи: +${(lvl - 1) * 20}%`,
  },
];

export function getUpgradeCost(def, level) {
  return Math.round(def.baseCost * Math.pow(def.costMult, level - 1));
}

export function getPlayerStats(levels) {
  return {
    drillPower: 1.5 + (levels.drill - 1) * 1.1,
    drillSpeed: 295 + (levels.drill - 1) * 16, // px/sec под TILE_SIZE = 96
    maxFuel: 100 + (levels.fuel - 1) * 45,
    maxCargo: 8 + (levels.cargo - 1) * 4,
    priceMultiplier: 1 + (levels.price - 1) * 0.2,
  };
}

export function getLayerAtRow(row) {
  if (row < 0) {
    return { id: 'surface', name: 'Поверхность — База', hardness: 0 };
  }
  for (const layer of LAYERS) {
    if (row >= layer.minRow && row <= layer.maxRow) {
      return layer;
    }
  }
  return LAYERS[LAYERS.length - 1];
}
