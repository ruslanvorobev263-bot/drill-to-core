# Контекст для продолжения работы (Handoff)

> Этот файл автоматически читается агентом в начале нового чата (см. `GEMINI.md`) и обновляется при отправке изменений на GitHub.

## Репозиторий и синхронизация
- **GitHub (приватный)**: `https://github.com/ruslanvorobev263-bot/drill-to-core.git`
- **Основная ветка**: `main`
- **Быстрый скрипт в корне (`sync.cmd`)**:
  - `.\sync.cmd pull` — подтянуть свежие изменения с GitHub (с авто-сохранением локальных правок через `stash`)
  - `.\sync.cmd push "Описание"` — закоммитить и отправить всё на GitHub
  - `.\sync.cmd status` — проверить статус синхронизации

## Локальный запуск
Проект использует ES-модули (`type="module"`), поэтому запускается только через HTTP-сервер из корня:
```powershell
python -m http.server 8080
```
Открыть в браузере: `http://localhost:8080`

## Текущее состояние проекта
- Базовый контекст, стек и правила описаны в [GEMINI.md](../GEMINI.md).
- Ключевые модули в `src/`:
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

## Что сделано в последней сессии
- **Мобильная адаптация UI и чистка интерфейса (`index.html`, `style.css`, `src/game.js`)**:
  - Сделан компактный 2×2-макет окна приветствия (`#modal-welcome`) и компактные карточки улучшений/предметов (`#modal-base`) для мобильной альбомной ориентации (`max-height: 500px`).
  - Убрано окно подсказки прицеливания динамита (`#dynamite-aim-hint`).
- **Ребаланс сложности, топлива и лифта (`src/config.js`, `src/storage.js`)**:
  - Усложнена экономика и рост характеристик: повышены цены и `costMult` улучшений, замедлен рост мощности бура (`1.25 × 1.21^(lvl-1)`), грузового отсека (`7 + 2×(lvl-1)`), скорости в туннелях и цены руды (`+12%` за уровень).
  - Переработан бак топлива (`48 + 18×(lvl-1) + ...`, повышен расход при бурении и в туннелях), чтобы его прокачка оставалась актуальной и после 1–2 уровня.
  - Трос лифта сокращён до 3 улучшений (`[3, 50, 100, 150]` м, цены `420 / 1850 / 6200`); Турбо-бур подтверждён на 60 сек (1 мин).
  - Убрано лишнее улучшение «Двигатель и гусеницы» (`engine`); скорость в туннелях (`315 + 18×(lvl-1)`) теперь масштабируется от уровня Бура.
  - Все предметы в магазине на базе (включая Динамит C4, Канистру топлива и Дрона-доставщика) теперь можно получать за Rewarded-рекламу (`src/game.js`, `src/sdk.js`).
  - Накопительные задания (`ore`, `special`, `geodes`, `dynamite_used`) теперь считаются с момента открытия этапа (через `quests.baseline`), а пороговые (`depth`, `level`, `upgrades`) остались глобальными (`src/game.js`).
  - Усилен Динамит C4 (`src/config.js`, `src/game.js`): радиус взрыва увеличен (`148 → 215 px`), а взрыв теперь сразу собирает руду в радиусе поражения (пока есть место в отсеке) и наносит мощный урон жеодам.
  - Добавлены живые трекеры прогресса в HUD (`index.html`, `style.css`, `src/game.js`): ближайший доступный апгрейд (с учётом руды в отсеке) под монетами и прогресс до ближайшего слоя породы под глубиной; также повышена ценность глубоких руд (золото/рубин/алмаз/ядронит) в `src/config.js`.
  - Ограничены стаки расходников (`drone: 2`, `canister: 3`, `dynamite: 5`) и добавлено масштабирование цен предметов от `maxDepth` в `getItemCost()` (`src/config.js`), чтобы в лейте нельзя было бесконечно сидеть в шахте за копейки.
  - Переименованы CSS-классы рекламных кнопок (`ad-btn`/`ad-tag`/`big-ad-btn`/`item-ad-btn` → `bonus-btn`/`bonus-tag`/`big-bonus-btn`/`item-bonus-btn` в `index.html`, `style.css`, `src/game.js`), чтобы косметические фильтры адблокеров не скрывали кнопки интерфейса.
- **Фикс разворота лифта (`src/elevator.js`)**: при нажатии «Вверх» во время ручного спуска обновляются `targetY = ELEVATOR_TOP_Y` и `startRideY = this.y`, чтобы лифт плавно возвращался наверх вместе с буром, а не телепортировался на дно шахты, оставляя бур в стволе.
- **Фикс ширины шнека (`src/game.js`)**: в `_probeAxisStep` и `_moveAndDrill` зона бурения переведена с круга радиуса `miningRadius` на направленный эллипс — теперь ширина шнека расширяет срез строго поперёк движения и больше не увеличивает дальность/мощность бурения вперёд.
- **Публикация в ВКонтакте (`app54951445`)**:
  - Оформлены и загружены иконки, большой сниппет и 3 геймплейных скриншота в `dev.vk.ru`.
  - Включена публикация через GitHub Pages (`https://ruslanvorobev263-bot.github.io/drill-to-core/`), привязан исполнитель в `cashout.vk.ru`, заявка отправлена на модерацию.
  - Добавлено автоматическое обновление ветки `gh-pages` (VK-версии с `vk-bridge.min.js`) в `sync.ps1` при каждом `.\sync.cmd push`.
- **Полировка гейм-фила, звука и производительности**:
  - `src/particles.js`: исправлен пул частиц (удаление самой старой через `shift()` вместо потери свежих частиц) и переделана тряска камеры на затухающую квадратичную травму (`trauma²`).
  - `src/audio.js`: добавлен мастер `DynamicsCompressorNode` (защита от клиппинга) и шумовой синтез для хруста породы и взрыва C4.
  - `src/game.js`: добавлен микро `hit-stop` при взрывах C4 (60 мс) и расколе геодов (40 мс), а на мобильных `dpr` ограничен `1.5`.
- **Физика ствола лифта и станций (`src/game.js`)**: убран телепорт вниз к лифту при заезде в верхние станции; разрешён переезд поперёк открытых станций, но езда вверх/вниз по пустому стволу без лифта по-прежнему заблокирована.
- **Прокачка ширины шнека (`src/config.js`, `src/storage.js`, `src/game.js`)**: переведена на явный шаг `+1 блок (24 px)` с каждой стороны за уровень (4 уровня: 3 → 5 → 7 → 9 блоков, цены `240 / 648 / 1750`); физический радиус корпуса (`drill.radius = 34`) отделён от радиуса бурения (`drill.miningRadius`), чтобы бур всегда свободно заезжал в лифт и узкие туннели.
- **Архивы для платформ (`dist/`)**: пересобраны `bur_do_yadra_yandex_v1.0.zip`, `bur_do_yadra_vk_v1.0.zip` и `bur_do_yadra_ok_v1.0.zip` с актуальным кодом.
- **Правила в `GEMINI.md`**: добавлен пункт о предварительном предупреждении пользователя перед сложными задачами для переключения на более сильную модель.

## Скиллы агента (для настройки на новом ПК / ноутбуке)
> На новом устройстве после `.\sync.cmd pull` просто напиши агенту в чате: **«Установи скиллы по инструкции из HANDOFF.md»** (или выполни команды ниже).

Целевая папка глобальных скиллов Antigravity: `~/.gemini/config/skills/` (`$env:USERPROFILE\.gemini\config\skills`).

1. **Игровые скиллы** (13 шт.) из `https://github.com/gamedev-skills/awesome-gamedev-agent-skills`:
   - `disciplines/`: `audio-design`, `camera-systems`, `create-game-assets`, `game-feel`, `game-ui-ux`, `input-systems`, `level-design`, `performance-optimization`, `physics-tuning`, `procedural-gen`, `save-systems`
   - `genres/`: `survival-crafting`
   - `workflows/`: `prototype-fast`
2. **Дополнительные веб/JS/отладочные скиллы** (6 шт.) из `https://github.com/sickn33/agentic-awesome-skills` (папка `skills/`):
   - `frontend-design`, `web-design-guidelines`, `javascript-pro`, `debugging-strategies`, `brainstorming`, `concise-planning`

Быстрая установка на Windows (PowerShell):
```powershell
$dst = "$env:USERPROFILE\.gemini\config\skills"
New-Item -ItemType Directory -Force -Path $dst | Out-Null

$gdRepo = "$env:USERPROFILE\.gemini\config\_awesome_gamedev_skills_repo"
if (!(Test-Path $gdRepo)) { git clone --depth 1 https://github.com/gamedev-skills/awesome-gamedev-agent-skills.git $gdRepo }
foreach ($rel in @("disciplines\audio-design","disciplines\camera-systems","disciplines\create-game-assets","disciplines\game-feel","disciplines\game-ui-ux","disciplines\input-systems","disciplines\level-design","disciplines\performance-optimization","disciplines\physics-tuning","disciplines\procedural-gen","disciplines\save-systems","genres\survival-crafting","workflows\prototype-fast")) {
  Copy-Item -Path (Join-Path "$gdRepo\skills" $rel) -Destination (Join-Path $dst (Split-Path $rel -Leaf)) -Recurse -Force
}

$webRepo = "$env:TEMP\_aas_tmp"
git clone --depth 1 --filter=blob:none --sparse https://github.com/sickn33/agentic-awesome-skills.git $webRepo
git -C $webRepo sparse-checkout set skills/frontend-design skills/web-design-guidelines skills/javascript-pro skills/debugging-strategies skills/brainstorming skills/concise-planning
foreach ($s in @("frontend-design","web-design-guidelines","javascript-pro","debugging-strategies","brainstorming","concise-planning")) {
  Copy-Item -Path "$webRepo\skills\$s" -Destination (Join-Path $dst $s) -Recurse -Force
}
Remove-Item $webRepo -Recurse -Force
```
