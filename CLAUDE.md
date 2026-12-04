# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Команды

- `npx tsx src/cli.ts <команда>` — CLI `rpgm`; список команд даёт `--help`. Карту можно указать как id (`maps/<id>/map.yaml`) или путь.
- `npx tsc --noEmit` — проверка типов. `npx vitest run` — все тесты, `npx vitest run test/core.test.ts -t "P1"` — один тест. `npm run check` — оба шага.
- `npx tsx src/cli.ts check <карта> -v` — проверка без рендера, `build <карта>` — полная сборка в `out/<id>/`.
- `npx tsx src/cli.ts schema` — пересобрать `schemas/*.schema.json` после правки `src/spec/schema.ts`, `src/spec/entities.ts`, `src/library/pack.ts` или `src/campaign/schema.ts`.
- `npx tsx src/cli.ts campaign check|build|graph <id>` — кампания `campaigns/<id>/campaign.yaml`; `brief <карта>` — сводка мастера; `campaign cast <id> [--dry-run]` — портреты ролей через Codex; `module slots-macro` — макрос окна «Расставить по слотам».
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
  - **Жанровые паки.** `extends: <родитель>` в `pack.yaml`: `readPackRaw` сливает сырые YAML через `mergePackRaw` (словари по ключам, `generate` по id), `packFromSpec` подмешивает ассеты родителей; путь к ассету родителя тоже только через `pack.assetPath`.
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
- **`src/validate/v2.ts`.** Правила версии 2 для одной карты: X, L2, L4, S1–S3, M1–M2, H1, R1, B1, T1.
- **`src/brief/brief.ts`.** Сводка `gm-brief.json` (открытая) и `gm-brief.secret.json` (тайная): адреса объектов, точки меток `pinNear`, комнаты, скрытые до находки входа (`concealedOf`), `objectPlace` для адресов кампании.
- **`src/campaign/`.** `schema.ts` — `campaign.yaml` (места, связи, дороги, ключи, шаблоны, `hooks.quests`). `campaign.ts` — загрузка карт, проверки L1–L3, K, Q, W, S3, C, N1, достижимость с ключами `reachableWithKeys`, разбор адресов `placeOf`, сводка и граф, журнал заготовок `questJournal`. `build.ts` — сборка только изменившихся карт по хешу, deploy и pack. `markers.ts` — значки меток заданий кодом. `cast.ts` — облик ролей: промпт портрета в стиле пака (`portraitStyle`), круглая фишка `drawCastToken`, запись в сборку `writeCast`, генерация `generateCast`.
- **`foundry-module/rpg-maker-bridge/scripts/bridge.mjs`.** Работает внутри Foundry и в виде макроса (`rpgm module macro` вырезает `export`). Читает `assets/maps/*/manifest.json`, синхронизирует Level, Wall, AmbientLight и Region; токены и ручные документы не трогает. Версия 2.0: `portals.mjs` — переходы и фишка отряда на глобальной карте, `effects.mjs` — механизмы, состояния, `reapplyGame` после обновления, `api.mjs` — API для ИИ-мастера (`{ ok:false, reason }` вместо исключений), `fields.mjs` — поля своих типов поведений, общие со сборкой. Версия 2.1: `slots.mjs` — «Расставить по слотам» (`placeSlots`, окно `openSlotsDialog`, облик из `cast`).

## Для Claude Code

- Задачи с картами, кампаниями и ассетами ведутся по навыкам `rpgm-map`, `rpgm-campaign` и `rpgm-assets` (`.claude/skills/`, копии `.agents/skills/` для Codex). Если правишь навык, правь обе копии.
- Сначала ищи готовые ассеты (`rpgm lib list/sheet`), генерируй только недостающее и только через `rpgm asset gen`, а не напрямую через `codex-image`: так работают листы, сессии на несколько картинок, обработка и QA.
- Экономь контекст на картинках. Смотри один лист (`contact-sheet-last.webp` или `rpgm lib sheet … --tag`), а не каждый ассет. Карту смотри через уменьшенное превью или кроп `ffmpeg` шириной до 1400 px.
- Генерация в фоне: `run_in_background`, прогресс читай через Monitor по строкам `✔|▲|✖|■|Готово` из лога.
- Вход на сервер работает без интерактива: `ssh -o BatchMode=yes <host>`, где `host` — из `rpgm.local.json` (файл вне Git).
