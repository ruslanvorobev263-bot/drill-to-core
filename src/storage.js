import { sdk } from './sdk.js';

const SAVE_KEY = 'drill_to_core_save_v1';

export const DEFAULT_SAVE = {
  version: 4,
  money: 0,
  maxDepth: 0,
  muted: false,
  coreReached: false,
  welcomeSeen: false,
  onboardingDone: false,
  lastTeleportAdAt: 0,
  selectedElevatorLevel: 1,
  levels: {
    drill: 1,
    fuel: 1,
    cargo: 1,
    price: 1,
    elevator: 1,
    engine: 1,
    width: 1,
  },
  items: {
    teleport_50: 0,
    teleport_100: 0,
    teleport_150: 0,
    teleport_200: 0,
    dynamite: 0,
    canister: 0,
    drone: 0,
  },
  stats: {
    oresMined: {
      coal: 0,
      iron: 0,
      gold: 0,
      ruby: 0,
      diamond: 0,
      corenite: 0,
    },
    geodesMined: 0,
    capsulesOpened: 0,
    dynamitesUsed: 0,
    playTimeSec: 0,
    coreTimeSec: null,
    totalEarned: 0,
  },
  quests: {
    tierIndex: 0,
    claimed: {},
    notified: {},
  },
};

export function normalizeSave(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    return structuredClone(DEFAULT_SAVE);
  }
  const mergedStats = {
    ...structuredClone(DEFAULT_SAVE.stats),
    ...(parsed.stats || {}),
    oresMined: {
      ...DEFAULT_SAVE.stats.oresMined,
      ...(parsed.stats?.oresMined || {}),
    },
  };
  if (!Number.isFinite(mergedStats.playTimeSec) || mergedStats.playTimeSec < 0) {
    mergedStats.playTimeSec = 0;
  }
  if (!Number.isFinite(mergedStats.totalEarned) || mergedStats.totalEarned < 0) {
    mergedStats.totalEarned = Math.max(0, Number(parsed.money) || 0);
  } else if (mergedStats.totalEarned === 0 && (Number(parsed.money) || 0) > 0) {
    mergedStats.totalEarned = Number(parsed.money) || 0;
  }
  const mergedItems = {
    ...DEFAULT_SAVE.items,
    ...(parsed.items || {}),
  };
  // Миграция старых ключей телепорта (teleport -> teleport_50, deep_teleport -> teleport_200)
  if (parsed.items && typeof parsed.items.teleport === 'number' && parsed.items.teleport > 0) {
    mergedItems.teleport_50 = Math.min(3, (mergedItems.teleport_50 || 0) + parsed.items.teleport);
    delete mergedItems.teleport;
  }
  if (parsed.items && typeof parsed.items.deep_teleport === 'number' && parsed.items.deep_teleport > 0) {
    mergedItems.teleport_200 = Math.min(3, (mergedItems.teleport_200 || 0) + parsed.items.deep_teleport);
    delete mergedItems.deep_teleport;
  }
  return {
    ...structuredClone(DEFAULT_SAVE),
    ...parsed,
    levels: {
      ...DEFAULT_SAVE.levels,
      ...(parsed.levels || {}),
      width: Math.max(1, Math.min(4, Number(parsed.levels?.width) || 1)),
      elevator: Math.max(1, Math.min(4, Number(parsed.levels?.elevator) || 1)),
    },
    items: mergedItems,
    stats: mergedStats,
    quests: {
      ...structuredClone(DEFAULT_SAVE.quests),
      ...(parsed.quests || {}),
      claimed: { ...(parsed.quests?.claimed || {}) },
      notified: { ...(parsed.quests?.notified || {}) },
    },
  };
}

export function loadProgress() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return structuredClone(DEFAULT_SAVE);
    return normalizeSave(JSON.parse(raw));
  } catch (err) {
    console.warn('Не удалось загрузить сохранение:', err);
    return structuredClone(DEFAULT_SAVE);
  }
}

function progressScore(s) {
  let lvlSum = 0;
  for (const v of Object.values(s.levels || {})) lvlSum += Number(v) || 1;
  return (
    (s.coreReached ? 1_000_000 : 0) +
    (Number(s.maxDepth) || 0) * 1000 +
    lvlSum * 200 +
    (Number(s.stats?.totalEarned) || 0) +
    Math.floor(Number(s.stats?.playTimeSec) || 0)
  );
}

// Безопасное слияние локального и облачного сохранения Яндекс Игр (берём более продвинутый прогресс)
export function mergeProgress(localSave, cloudRaw) {
  const local = normalizeSave(localSave);
  if (!cloudRaw || typeof cloudRaw !== 'object') return local;
  const cloud = normalizeSave(cloudRaw);
  const chosen = progressScore(cloud) > progressScore(local) ? cloud : local;
  return chosen;
}

export function saveProgress(data, immediateCloud = false) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn('Не удалось сохранить прогресс:', err);
  }
  sdk.saveCloudData(data, immediateCloud);
}
