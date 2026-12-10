export const TILE_SIZE = 96; // 1 метр глубины в мировых пикселях
export const CELL_SIZE = 24; // Мелкая разрушаемая микро-клетка (4x4 на метр)
export const CELLS_PER_METER = 4;
export const CHUNK_CELLS = 16; // Размер чанка кэша (16x16 клеток = 384x384 px)
export const WORLD_COLS = 34; // Ширина шахты (34 тайла)
export const MAX_ROWS = 200; // Глубина ядра (200 м)
export const CORE_TARGET_DEPTH = MAX_ROWS - 3; // Точка достижения Ядра (197 м, отображается как цель 200 м)
export const METERS_PER_ROW = 1;

// Слои породы по глубине — глубокая тёмная палитра под мощный контраст 3D-освещения бура (ресурсы остаются отчётливо видны)
export const LAYERS = [
  {
    id: 'dirt',
    name: 'Земля',
    minRow: 0,
    maxRow: 18,
    hardness: 0.9,
    color: '#23150c',
    accent: '#150c07',
    speckle: '#321f13',
    vein: '#1a0f08',
    fleck: '#482e1d',
  },
  {
    id: 'soil',
    name: 'Каменистый реголит',
    minRow: 19,
    maxRow: 38,
    hardness: 1.6,
    color: '#0e1016',
    accent: '#07080c',
    speckle: '#171b24',
    vein: '#1f2530',
    fleck: '#2b3342',
  },
  {
    id: 'clay',
    name: 'Железистый сланец',
    minRow: 39,
    maxRow: 62,
    hardness: 2.8,
    color: '#120e0e',
    accent: '#080606',
    speckle: '#1d1716',
    vein: '#2b1e18',
    fleck: '#402d24',
  },
  {
    id: 'limestone',
    name: 'Тёмный известняк',
    minRow: 63,
    maxRow: 90,
    hardness: 4.6,
    color: '#0b0f16',
    accent: '#05070a',
    speckle: '#141b26',
    vein: '#1d2736',
    fleck: '#2d3b50',
  },
  {
    id: 'granite',
    name: 'Глубинный гранит',
    minRow: 91,
    maxRow: 120,
    hardness: 7.4,
    color: '#0b0c13',
    accent: '#050509',
    speckle: '#131521',
    vein: '#1e1b2c',
    fleck: '#2d3147',
  },
  {
    id: 'basalt',
    name: 'Чёрный базальт',
    minRow: 121,
    maxRow: 150,
    hardness: 11.5,
    color: '#09070f',
    accent: '#040307',
    speckle: '#110e1c',
    vein: '#0f1f2b',
    fleck: '#242b42',
  },
  {
    id: 'magma',
    name: 'Раскалённая мантия',
    minRow: 151,
    maxRow: 172,
    hardness: 16.5,
    color: '#110608',
    accent: '#080203',
    speckle: '#1e0a0d',
    vein: '#61200e',
    fleck: '#995318',
  },
  {
    id: 'core',
    name: 'Ядро планеты',
    minRow: 173,
    maxRow: 999,
    hardness: 23.0,
    color: '#1a0905',
    accent: '#0d0402',
    speckle: '#301107',
    vein: '#85480f',
    fleck: '#bd9838',
  },
];

// Виды руд (колоколообразное распределение по глубине: выше родного слоя руда встречается очень редко)
export const ORES = {
  coal: {
    id: 'coal',
    name: 'Уголь',
    value: 14,
    hardness: 1.0,
    mineHp: 0.78,
    color: '#1f2937',
    glow: '#94a3b8',
    icon: '🪨',
    minRow: 1,
    peakRow: 14,
    maxRow: 52,
    peakWeight: 1.0,
  },
  iron: {
    id: 'iron',
    name: 'Железо',
    value: 32,
    hardness: 2.0,
    mineHp: 1.5,
    color: '#cbd5e1',
    glow: '#e2e8f0',
    icon: '🔩',
    minRow: 10,
    peakRow: 34,
    maxRow: 88,
    peakWeight: 0.95,
  },
  gold: {
    id: 'gold',
    name: 'Золото',
    value: 72,
    hardness: 4.2,
    mineHp: 2.85,
    color: '#facc15',
    glow: '#fef08a',
    icon: '🪙',
    minRow: 28,
    peakRow: 66,
    maxRow: 128,
    peakWeight: 0.9,
  },
  ruby: {
    id: 'ruby',
    name: 'Рубин',
    value: 150,
    hardness: 8.5,
    mineHp: 5.3,
    color: '#f43f5e',
    glow: '#fda4af',
    icon: '♦️',
    minRow: 58,
    peakRow: 108,
    maxRow: 168,
    peakWeight: 0.85,
  },
  diamond: {
    id: 'diamond',
    name: 'Алмаз',
    value: 310,
    hardness: 15.0,
    mineHp: 9.2,
    color: '#38bdf8',
    glow: '#bae6fd',
    icon: '💎',
    minRow: 96,
    peakRow: 150,
    maxRow: 186,
    peakWeight: 0.92,
  },
  corenite: {
    id: 'corenite',
    name: 'Ядронит',
    value: 650,
    hardness: 21.0,
    mineHp: 13.5,
    color: '#fb923c',
    glow: '#fde047',
    icon: '☀️',
    minRow: 145,
    peakRow: 186,
    maxRow: 198,
    peakWeight: 1.0,
  },
};

// Вес появления руды на глубине mr (м): в зоне более дешёвой руды нарастает по степенной кривой (очень редко!)
export function getOreWeightAtRow(ore, mr) {
  if (mr < ore.minRow || mr > ore.maxRow) return 0;
  if (mr <= ore.peakRow) {
    const span = Math.max(1, ore.peakRow - ore.minRow);
    const norm = (mr - ore.minRow) / span;
    return ore.peakWeight * Math.pow(norm, 2.6);
  }
  const span = Math.max(1, ore.maxRow - ore.peakRow);
  const norm = 1 - (mr - ore.peakRow) / span;
  return ore.peakWeight * Math.pow(norm, 1.8);
}

// Глубины станций шахтного лифта по уровню прокачки троса (0 / 50 / 100 / 150 м — 3 улучшения)
export const ELEVATOR_DEPTHS = [3, 50, 100, 150];
export const ELEVATOR_COSTS = [420, 1850, 6200];

export function getElevatorDepthMeters(level = 1) {
  const idx = Math.max(0, Math.min(ELEVATOR_DEPTHS.length - 1, level - 1));
  return ELEVATOR_DEPTHS[idx];
}

export function getDrillPower(lvl = 1) {
  return Number((1.25 * Math.pow(1.21, lvl - 1)).toFixed(1));
}

export function getMaxFuel(lvl = 1) {
  return Math.round(48 + (lvl - 1) * 18 + Math.pow(lvl - 1, 1.25) * 2.5);
}

export function getMaxCargo(lvl = 1) {
  return 7 + (lvl - 1) * 2 + Math.floor((lvl - 1) / 3);
}

export function getPriceMultiplier(lvl = 1) {
  return Number((1 + (lvl - 1) * 0.12).toFixed(2));
}

export function getTunnelSpeed(lvl = 1) {
  return 275 + (lvl - 1) * 20;
}

export function getTunnelFuelDrain(lvl = 1) {
  return Number(Math.max(0.32, 0.72 - (lvl - 1) * 0.042).toFixed(2));
}

export function getDrillRadius(lvl = 1) {
  const clamped = Math.max(1, Math.min(4, Math.round(lvl)));
  return 34 + (clamped - 1) * CELL_SIZE;
}

// Расход топлива (ед/сек): дешёвая езда по готовым туннелям и сильный рост расхода при бурении породы сверх силы бура
export const FUEL_TUNNEL_DRAIN = 0.72;
export const FUEL_DRILL_BASE_DRAIN = 4.4;

export function getDrillFuelLoadMultiplier(hardness, drillPower) {
  const loadRatio = hardness / Math.max(0.1, drillPower);
  if (loadRatio <= 1.0) {
    return 0.72 + loadRatio * 0.28;
  }
  return Math.min(5.5, 1.0 + Math.pow(loadRatio - 1.0, 1.35) * 2.4);
}

// Конфигурация улучшений на базе
export const UPGRADE_DEFS = [
  {
    id: 'drill',
    name: 'Бур',
    icon: '🔩',
    baseCost: 75,
    costMult: 1.66,
    maxLevel: 15,
    describe: (lvl) => `Мощность бурения: ${getDrillPower(lvl).toFixed(1)}`,
  },
  {
    id: 'fuel',
    name: 'Бак топлива',
    icon: '⛽',
    baseCost: 60,
    costMult: 1.58,
    maxLevel: 15,
    describe: (lvl) => `Ёмкость бака: ${getMaxFuel(lvl)} ед.`,
  },
  {
    id: 'cargo',
    name: 'Грузовой отсек',
    icon: '📦',
    baseCost: 70,
    costMult: 1.64,
    maxLevel: 15,
    describe: (lvl) => `Вместимость: ${getMaxCargo(lvl)} руд`,
  },
  {
    id: 'price',
    name: 'Обогащение руды',
    icon: '💎',
    baseCost: 115,
    costMult: 1.72,
    maxLevel: 12,
    describe: (lvl) => `Цена продажи: +${(lvl - 1) * 12}%`,
  },
  {
    id: 'engine',
    name: 'Двигатель и гусеницы',
    icon: '⚙️',
    baseCost: 85,
    costMult: 1.62,
    maxLevel: 10,
    describe: (lvl) =>
      `Скорость в туннелях: ${getTunnelSpeed(lvl)} • Расход: ${getTunnelFuelDrain(lvl)}/с`,
  },
  {
    id: 'width',
    name: 'Ширина шнека',
    icon: '📐',
    baseCost: 320,
    costMult: 2.85,
    maxLevel: 4,
    describe: (lvl) => {
      const blocks = 3 + (Math.max(1, Math.min(4, lvl)) - 1) * 2;
      return lvl === 1
        ? `Ширина бурения: ${blocks} блока`
        : `Ширина бурения: ${blocks} блоков (+${lvl - 1} с каждой стороны)`;
    },
  },
  {
    id: 'elevator',
    name: 'Трос лифта',
    icon: '⛓️',
    baseCost: 160,
    costMult: 1,
    maxLevel: ELEVATOR_DEPTHS.length,
    describe: (lvl) => {
      const cur = getElevatorDepthMeters(lvl);
      const next = lvl < ELEVATOR_DEPTHS.length ? getElevatorDepthMeters(lvl + 1) : null;
      return next ? `Глубина спуска: ${cur} м → ${next} м` : `Глубина спуска: ${cur} м (макс.)`;
    },
  },
];

// Покупаемые расходуемые предметы: 4 тира телепортов (50/100/150/200 м) + Динамит, Канистра, Дрон
export const TELEPORT_TIERS = [
  {
    id: 'teleport_50',
    name: 'Телепорт 50 м',
    shortName: 'ТП 50м',
    description: 'Поднимает бур на базу с глубины до 50 м со всей рудой.',
    baseCost: 190,
    maxStack: 3,
    maxDepthMeters: 50,
    isTeleport: true,
    color: '#38bdf8',
  },
  {
    id: 'teleport_100',
    name: 'Телепорт 100 м',
    shortName: 'ТП 100м',
    description: 'Поднимает бур на базу с глубины до 100 м со всей рудой.',
    baseCost: 580,
    maxStack: 3,
    maxDepthMeters: 100,
    isTeleport: true,
    color: '#4ade80',
  },
  {
    id: 'teleport_150',
    name: 'Телепорт 150 м',
    shortName: 'ТП 150м',
    description: 'Поднимает бур на базу с глубины до 150 м со всей рудой.',
    baseCost: 1750,
    maxStack: 3,
    maxDepthMeters: 150,
    isTeleport: true,
    color: '#f59e0b',
  },
  {
    id: 'teleport_200',
    name: 'Телепорт 200 м',
    shortName: 'ТП 200м',
    description: 'Работает на любой глубине вплоть до Ядра (200 м).',
    baseCost: 4800,
    maxStack: 3,
    maxDepthMeters: 200,
    isTeleport: true,
    color: '#c084fc',
  },
];

export const ITEM_DEFS = [
  ...TELEPORT_TIERS,
  {
    id: 'dynamite',
    hotkey: '2',
    name: 'Динамит C4',
    shortName: 'Динамит',
    description: 'Бросок по выбранной области: через 1.3 сек взрывает породу и валуны (руда цела!).',
    baseCost: 140,
    maxStack: 8,
  },
  {
    id: 'canister',
    hotkey: '3',
    name: 'Канистра топлива',
    shortName: 'Канистра',
    description: 'Мгновенно доливает +50% текущего максимума топлива под землёй.',
    baseCost: 110,
    maxStack: 8,
  },
  {
    id: 'drone',
    hotkey: '4',
    name: 'Дрон-доставщик',
    shortName: 'Дрон',
    description: 'Увозит и сразу продаёт всю руду из отсека прямо из шахты.',
    baseCost: 260,
    maxStack: 5,
  },
];

export function getItemCost(def) {
  return def.baseCost;
}

// Минимальный этап заданий (1..6), необходимый для покупки целевого уровня Троса лифта (2..7)
export function getRequiredQuestTierForElevator(targetLevel) {
  if (targetLevel <= 1) return 1;
  return Math.min(QUEST_TIERS.length, targetLevel);
}

// Возвращает самый дешёвый тир телепорта, покрывающий указанную глубину
export function getRequiredTeleportTierForDepth(depthMeters) {
  for (const tier of TELEPORT_TIERS) {
    if (depthMeters <= tier.maxDepthMeters) return tier;
  }
  return TELEPORT_TIERS[TELEPORT_TIERS.length - 1];
}

export const CORE_REWARD_MONEY = 15000;
export const EMERGENCY_EVAC_LOSS_RATIO = 0.7;
export const TELEPORT_AD_COOLDOWN_MS = 90 * 1000; // 1.5 мин между бесплатными телепортами за рекламу
export const DYNAMITE_THROW_RANGE = 320;
export const DYNAMITE_BLAST_RADIUS = 148;
export const TURBO_DURATION_SEC = 60;
export const TURBO_POWER_MULT = 1.5;
export const TURBO_SPEED_MULT = 1.5;

// Система этапов заданий и наград (6 этапов × 3 задания; следующий этап открывается после сбора всех 3 наград текущего)
export const QUEST_TIERS = [
  {
    tier: 1,
    name: 'Первые шаги',
    quests: [
      {
        id: 't1_coal',
        title: 'Первая добыча',
        desc: 'Добудь 6 ед. угля в шахте',
        type: 'ore',
        oreId: 'coal',
        target: 6,
        reward: { money: 120 },
      },
      {
        id: 't1_upg',
        title: 'Модернизация',
        desc: 'Купи 2 любых улучшения на базе',
        type: 'upgrades',
        target: 2,
        reward: { items: { teleport_50: 1 } },
      },
      {
        id: 't1_depth',
        title: 'Вглубь земли',
        desc: 'Опустись на глубину 18 м',
        type: 'depth',
        target: 18,
        reward: { money: 180, items: { canister: 1 } },
      },
    ],
  },
  {
    tier: 2,
    name: 'Каменистый реголит',
    quests: [
      {
        id: 't2_iron',
        title: 'Железный характер',
        desc: 'Добудь 8 ед. железа',
        type: 'ore',
        oreId: 'iron',
        target: 8,
        reward: { money: 280, items: { dynamite: 1 } },
      },
      {
        id: 't2_elev',
        title: 'Глубокий ствол',
        desc: 'Улучши Трос лифта до 2 ур. (50 м)',
        type: 'level',
        upgradeId: 'elevator',
        target: 2,
        reward: { money: 320 },
      },
      {
        id: 't2_depth',
        title: 'Проходка до сланца',
        desc: 'Достигни глубины 40 м',
        type: 'depth',
        target: 40,
        reward: { money: 400, items: { teleport_50: 1 } },
      },
    ],
  },
  {
    tier: 3,
    name: 'Золотая лихорадка',
    quests: [
      {
        id: 't3_gold',
        title: 'Золотоискатель',
        desc: 'Добудь 10 ед. золота',
        type: 'ore',
        oreId: 'gold',
        target: 10,
        reward: { money: 750, items: { drone: 1 } },
      },
      {
        id: 't3_upg',
        title: 'Инженерный подход',
        desc: 'Купи суммарно 8 улучшений на базе',
        type: 'upgrades',
        target: 8,
        reward: { money: 650, items: { dynamite: 2 } },
      },
      {
        id: 't3_discover',
        title: 'Охотник за тайниками',
        desc: 'Вскрой 1 древнюю капсулу или гигантскую жеоду',
        type: 'special',
        target: 1,
        reward: { money: 900, items: { teleport_100: 1 } },
      },
    ],
  },
  {
    tier: 4,
    name: 'Глубинный гранит',
    quests: [
      {
        id: 't4_ruby',
        title: 'Рубиновый блеск',
        desc: 'Добудь 10 ед. рубина',
        type: 'ore',
        oreId: 'ruby',
        target: 10,
        reward: { money: 1800, items: { teleport_150: 1 } },
      },
      {
        id: 't4_depth',
        title: 'Сотня метров',
        desc: 'Достигни глубины 100 м',
        type: 'depth',
        target: 100,
        reward: { money: 2200, items: { canister: 2 } },
      },
      {
        id: 't4_dyn',
        title: 'Взрывотехник',
        desc: 'Используй 2 заряда Динамита C4',
        type: 'dynamite_used',
        target: 2,
        reward: { money: 1500, items: { drone: 1 } },
      },
    ],
  },
  {
    tier: 5,
    name: 'Базальт и Мантия',
    quests: [
      {
        id: 't5_diamond',
        title: 'Алмазная жила',
        desc: 'Добудь 12 ед. алмаза',
        type: 'ore',
        oreId: 'diamond',
        target: 12,
        reward: { money: 4500, items: { teleport_150: 1 } },
      },
      {
        id: 't5_upg',
        title: 'Тяжёлая техника',
        desc: 'Купи суммарно 20 улучшений на базе',
        type: 'upgrades',
        target: 20,
        reward: { money: 4000, items: { drone: 2 } },
      },
      {
        id: 't5_depth',
        title: 'У порога мантии',
        desc: 'Достигни глубины 155 м',
        type: 'depth',
        target: 155,
        reward: { money: 5500, items: { dynamite: 3 } },
      },
    ],
  },
  {
    tier: 6,
    name: 'Штурм Ядра',
    quests: [
      {
        id: 't6_corenite',
        title: 'Солнечный металл',
        desc: 'Добудь 6 ед. Ядронита',
        type: 'ore',
        oreId: 'corenite',
        target: 6,
        reward: { money: 8500, items: { drone: 2 } },
      },
      {
        id: 't6_geodes',
        title: 'Мастер пещер',
        desc: 'Добудь 3 гигантские жеоды',
        type: 'geodes',
        target: 3,
        reward: { money: 7000, items: { teleport_200: 1 } },
      },
      {
        id: 't6_core',
        title: 'Покоритель Ядра',
        desc: 'Достигни Ядра планеты (197 м)',
        type: 'depth',
        target: 197,
        reward: { money: 15000 },
      },
    ],
  },
];

export function getUpgradeCost(def, level) {
  if (def.id === 'elevator') {
    const idx = Math.max(0, Math.min(ELEVATOR_COSTS.length - 1, level - 1));
    return ELEVATOR_COSTS[idx];
  }
  return Math.round(def.baseCost * Math.pow(def.costMult, level - 1));
}

export function getPlayerStats(levels) {
  const drillLvl = levels.drill || 1;
  const fuelLvl = levels.fuel || 1;
  const cargoLvl = levels.cargo || 1;
  const priceLvl = levels.price || 1;
  const elevLvl = levels.elevator || 1;
  const engineLvl = levels.engine || 1;
  const widthLvl = levels.width || 1;
  return {
    drillPower: getDrillPower(drillLvl),
    drillSpeed: 285 + (drillLvl - 1) * 14 + (engineLvl - 1) * 10,
    tunnelSpeed: getTunnelSpeed(engineLvl),
    tunnelFuelDrain: getTunnelFuelDrain(engineLvl),
    drillRadius: getDrillRadius(widthLvl),
    maxFuel: getMaxFuel(fuelLvl),
    maxCargo: getMaxCargo(cargoLvl),
    priceMultiplier: getPriceMultiplier(priceLvl),
    elevatorDepthMeters: getElevatorDepthMeters(elevLvl),
  };
}

export const LAYER_BLEND_HALF_METERS = 2.0; // ±2.0 м (~384px) мягкая зона визуального перехода между слоями

// Быстрая периодическая таблица синуса (2048 отсчётов) — убирает сотни тысяч вызовов Math.sin/cos в 3D-свете и блендинге слоёв
const SIN_LUT_SIZE = 2048;
const SIN_LUT_MASK = SIN_LUT_SIZE - 1;
const SIN_COS_OFFSET = SIN_LUT_SIZE >> 2;
const RAD_TO_LUT = SIN_LUT_SIZE / (Math.PI * 2);
const SIN_LUT = new Float32Array(SIN_LUT_SIZE);
for (let i = 0; i < SIN_LUT_SIZE; i++) {
  SIN_LUT[i] = Math.sin((i / SIN_LUT_SIZE) * Math.PI * 2);
}

function fastSin(rad) {
  return SIN_LUT[Math.floor(rad * RAD_TO_LUT) & SIN_LUT_MASK];
}

function fastCos(rad) {
  return SIN_LUT[(Math.floor(rad * RAD_TO_LUT) + SIN_COS_OFFSET) & SIN_LUT_MASK];
}

export function getLayerWaveAtX(wx) {
  const cf = wx / CELL_SIZE;
  return (
    fastSin(cf * 0.085) * 1.65 +
    fastSin(cf * 0.21 + 1.3) * 0.85 +
    fastCos(cf * 0.041 - 0.7) * 1.1
  );
}

export function getLayerMicroWave(wx, wy) {
  return (
    fastSin(wx * 0.024 + wy * 0.015) * 0.52 +
    fastCos(wx * 0.061 - wy * 0.037) * 0.28 +
    fastSin(wx * 0.125 + wy * 0.092) * 0.14
  );
}

// Быстрый расчёт плавного смешивания слоёв в мировой точке (wx, wy) без аллокаций
export function evalLayerBlendAt(wx, wy, out, precomputedWaveX = null) {
  const waveX = precomputedWaveX !== null ? precomputedWaveX : getLayerWaveAtX(wx);
  const baseMeterY = wy / TILE_SIZE + waveX;
  const lastIdx = LAYERS.length - 1;
  const checkMargin = LAYER_BLEND_HALF_METERS + 1.05;

  for (let i = 0; i < lastIdx; i++) {
    const bound = LAYERS[i].maxRow + 0.5;
    if (baseMeterY < bound - checkMargin) {
      out.a = i;
      out.b = i;
      out.t = 0;
      return out;
    }
    if (baseMeterY <= bound + checkMargin) {
      const meterY = baseMeterY + getLayerMicroWave(wx, wy);
      const lo = bound - LAYER_BLEND_HALF_METERS;
      const hi = bound + LAYER_BLEND_HALF_METERS;
      if (meterY <= lo) {
        out.a = i;
        out.b = i;
        out.t = 0;
      } else if (meterY >= hi) {
        out.a = i + 1;
        out.b = i + 1;
        out.t = 0;
      } else {
        const u = (meterY - lo) / (LAYER_BLEND_HALF_METERS * 2);
        out.a = i;
        out.b = i + 1;
        out.t = u * u * (3 - 2 * u);
      }
      return out;
    }
  }

  out.a = lastIdx;
  out.b = lastIdx;
  out.t = 0;
  return out;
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
