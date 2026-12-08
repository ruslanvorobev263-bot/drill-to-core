# Контекст для продолжения работы (Handoff)

## Репозиторий и синхронизация
- **GitHub (приватный)**: `https://github.com/ruslanvorobev263-bot/drill-to-core.git`
- **Основная ветка**: `main`
- **Перед началом работы на устройстве**: `git pull`
- **После завершения работы**: `git add -A && git commit -m "..." && git push`

## Локальный запуск
Проект использует ES-модули (`type="module"`), поэтому запускается только через HTTP-сервер из корня:
```bash
python -m http.server 8080
```
Открыть в браузере: `http://localhost:8080`

## Текущее состояние проекта (на момент последнего коммита)
- Базовый контекст, стек и правила описаны в [GEMINI.md](../GEMINI.md).
- Из ключевых модулей в `src/` присутствуют:
  - `main.js`, `game.js`, `config.js`, `world.js`, `renderer.js`, `input.js`, `particles.js`, `audio.js`, `storage.js`, `sdk.js`, `sprites.js`
  - `lighting3d.js` — 3D-освещение
  - `elevator.js` — лифтовые станции
  - `drillAnimator.js` — анимация бура
  - `debug.js` — отладочный инструмент
- В `index.html`, `style.css`, `src/main.js`, `src/game.js` добавлена проверка и блокировка портретной ориентации на мобильных устройствах (игра работает только в альбомном режиме).
- В `assets/` добавлены:
  - `assets/fonts/` — пиксельный шрифт Tiny5
  - `assets/sdk/vk-bridge.min.js`
  - `assets/promo/` — промо-материалы (`banner_1280x720.png`, `icon_512x512.png`)
- В `docs/` находится документ `Идеи_баланса_и_развития.docx`.
