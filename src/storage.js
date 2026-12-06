const SAVE_KEY = 'drill_to_core_save_v1';

export const DEFAULT_SAVE = {
  version: 1,
  money: 0,
  maxDepth: 0,
  muted: false,
  coreReached: false,
  levels: {
    drill: 1,
    fuel: 1,
    cargo: 1,
    price: 1,
  },
};

export function loadProgress() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return structuredClone(DEFAULT_SAVE);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT_SAVE),
      ...parsed,
      levels: {
        ...DEFAULT_SAVE.levels,
        ...(parsed.levels || {}),
      },
    };
  } catch (err) {
    console.warn('Не удалось загрузить сохранение:', err);
    return structuredClone(DEFAULT_SAVE);
  }
}

export function saveProgress(data) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn('Не удалось сохранить прогресс:', err);
  }
}
