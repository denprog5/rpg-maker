# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Команды

- `npx tsx src/cli.ts <команда>` — CLI `rpgm`; список команд даёт `--help`. Карту можно указать как id (`maps/<id>/map.yaml`) или путь.
- `npx tsc --noEmit` — проверка типов. `npx vitest run` — все тесты, `npx vitest run test/core.test.ts -t "P1"` — один тест. `npm run check` — оба шага.
- `npx tsx src/cli.ts check <карта> -v` — проверка без рендера, `build <карта>` — полная сборка в `out/<id>/`.
- `npx tsx src/cli.ts schema` — пересобрать `schemas/*.schema.json` после правки `src/spec/schema.ts` или `src/library/pack.ts`.
- `npx tsx src/cli.ts editor` — веб-редактор на 127.0.0.1:5317. Сервер раздаёт `editor/` как есть, сборки фронтенда нет.
- Отладочные логи генераторов и стек ошибок CLI включаются переменной `RPGM_DEBUG=1`.

## Архитектура

Цепочка `map.yaml` → `resolveMap` → `validateMap` → `renderLevel` → экспорт. Всё собирает `buildMap` в `src/build.ts`, и её же вызывают CLI, редактор и deploy.

- **`src/spec/resolve.ts`.** Превращает MapSpec и стиль-пак в `ResolvedMap`:
  - сетка площадей `areaAt`;
  - словарь рёбер `edges` с ключами `edgeKey("h"|"v", x, y)` из `src/geometry/grid.ts`. Стены — это рёбра на границе разных площадей; `openTo` их убирает, проёмы меняют `kind`;
  - занятые предметами клетки `blocked`, полигоны коллизий и свет.

  Все замечания копятся в `map.issues` с кодом правила стандарта.
- **`src/validate/validate.ts`.** Маршрут ищется квадратом `width × width` с кэшем `blockOk`. Здесь же площадки у дверей, достижимость с отсечением закрытыми дверями и проверки предметов и света. Отклонения из `waivers` понижают ошибки до сведений.
- **`src/export/foundry.ts`.** Порядок ID в сцене строго стабильный: `stableId` (sha256 → base62) от id карты, этажа и элемента. Модуль-мост узнаёт свои документы по флагу `rpg-maker-bridge.managed` и обновляет их без дублей. Первый этаж всегда `defaultLevel0000`. Профили стен задаются в трёх местах, и они должны совпадать: `SENSES` в `foundry.ts`, `MOVE_BLOCKING` в `resolve.ts` и таблица в `docs/map-standard.md`.
- **`src/export/foundry-validate.ts`.** Загружает `vendor/foundry/common/server.mjs` из дистрибутива и прогоняет сцену через настоящий `Scene` DataModel.
- **`src/render/render.ts`.** Рендер детерминирован: `Math.random` не используется, тест сравнивает хэши двух прогонов. Отсутствующие ассеты рисуются заглушками и попадают в `missingAssets`.
- **`src/library/pack.ts`.** Пак — это `pack.yaml` плюс `assets/<id>.webp|json`.
  - **Библиотеки.** Пак подмешивает ассеты из `libraries` (`library/external/<lib>/` вне Git, затем `library/<lib>/`). Свои ассеты важнее одноимённых библиотечных. Путь к файлу берётся только через `pack.assetPath`. Библиотека по ссылке (`lib import --link`) хранит один `index.json`, а картинки лежат в `root` из `library.yaml`, например на другом диске; индекс кэшируется в `readLibraryAssets`. `pack.assets` содержит всё вместе с библиотеками (это сотни тысяч записей), а для списков, QA, листа-превью и палитры редактора есть `pack.own`. `aliases` закрывают записи `generate` библиотечными ассетами (`pack.aliased`), и `--missing` их не генерирует. Происхождение ассета даёт `assetSource`: generated, ingested, library, planned. Он используется в `asset list --source`, палитре редактора и разделе «Источники ассетов» в `report.md`. Эксклюзивы (`maps` у записи generate) видны в `#тегах` только своей карте: `expandAssetRef(pack, ref, kind, mapId)`. `references` записи передаются Codex через `referencesFor`; пример из библиотеки пишет в результат `source.derivedFrom`.
  - **Ссылки по тегам.** `"#тег+тег"` в мебели и scatter раскрывает `expandAssetRef`.
  - **Запланированные ассеты.** Позиция из `generate` без файла считается «запланированной» (`isPlanned`): проверки её принимают, рендер рисует заглушку, а мелочь scatter пропускает.
- **`src/library/archive.ts`, `import.ts`.** Чтение папки, ZIP64 и Godot PCK (`.dungeondraft_pack`) кусками, без распаковки. Эвристики вида, footprint, профиля, света и тегов по пути файла.
- **`src/assets/`.**
  - `prompt.ts` строит промпт: стиль пака, вид сверху, прозрачность, запрет перегенерации из-за размера и проверки файлов.
  - `codex.ts` вызывает `codex exec` через stdin, на одну сессию несколько картинок. Каждая сессия идёт в своей папке `_raw/s…/`, иначе параллельные запуски подхватывают чужие PNG. Дерево процессов гасится `taskkill /T`.
  - `cli.ts` собирает мелочь в листы 2 × 2 (`plan`).
  - `process.ts` вырезает фон, вписывает ассет в footprint × ppc, делает текстуры бесшовными и собирает QA-метрики.
- **`src/render/scatter.ts`.** Правила `scatter`: `place: floor|wall|corner`, `layer: floor|props`, `rotate: align` (спиной к стене). Клетки маршрута, проёмов и мебели исключает `clutterMask`.
- **`src/render/render.ts`.** Стены дополнены столбами `wallPosts` (`post`, `postEvery` в стиле стены) и обводкой `ink`. Порядок слоёв:
  1. проходимые предметы;
  2. мелочь;
  3. мебель;
  4. предметы, лежащие на мебели.
- **`src/generate/`.** Генераторы выдают сырой объект MapSpec. `generate/index.ts` перебирает сиды, пока карта не пройдёт проверку, затем при `--furnish` расставляет мебель по `themes.ts` и пишет YAML через `writeSpecFile`. Перед записью YAML проверяется по схеме.
- **`foundry-module/rpg-maker-bridge/scripts/bridge.mjs`.** Работает внутри Foundry и в виде макроса (`rpgm module macro` вырезает `export`). Читает `assets/maps/*/manifest.json`, синхронизирует Level, Wall, AmbientLight и Region; токены и ручные документы не трогает.

## Для Claude Code

- Задачи с картами и ассетами ведутся по навыкам `rpgm-map` и `rpgm-assets` (`.claude/skills/`, копии `.agents/skills/` для Codex). Если правишь навык, правь обе копии.
- Сначала ищи готовые ассеты (`rpgm lib list/sheet`), генерируй только недостающее и только через `rpgm asset gen`, а не напрямую через `codex-image`: так работают листы, сессии на несколько картинок, обработка и QA.
- Экономь контекст на картинках. Смотри один лист (`contact-sheet-last.webp` или `rpgm lib sheet … --tag`), а не каждый ассет. Карту смотри через уменьшенное превью или кроп `ffmpeg` шириной до 1400 px.
- Генерация в фоне: `run_in_background`, прогресс читай через Monitor по строкам `✔|▲|✖|■|Готово` из лога.
- Вход на сервер работает без интерактива: `ssh -o BatchMode=yes <host>`, где `host` — из `rpgm.local.json` (файл вне Git).
