#!/usr/bin/env node
// rpgm — командная строка rpg-maker. Каждая команда — тонкая обёртка над модулями src/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildMap, checkMap, findSpec } from "./build.ts";
import { describeRooms, formatRooms } from "./describe/describe.ts";
import { mapJsonSchema } from "./spec/schema.ts";
import { packJsonSchema, listPacks, loadPack } from "./library/pack.ts";
import type { Issue } from "./validate/issues.ts";

const ROOT = resolve(import.meta.dirname, "..");

const HELP = `rpgm — сборка карт для Foundry VTT 14

Карты:
  rpgm new <id> [--name "Имя"] [--cols 30 --rows 20] [--style dark-dungeon]   заготовка maps/<id>/map.yaml
  rpgm check <карта>                       проверить «Стандарт карты v1» без рендера
  rpgm describe <карта> [--room id] [--level id] [--json]
                                           текстовый план комнат: сетка с буквами предметов, стены, двери,
                                           у какой стены стоит предмет, куда смотрит, на чём лежит
  rpgm build <карта> [--out dir] [--no-previews] [--no-uvtt]
                                           собрать фон, scene.json, .dd2vtt, превью и отчёт в out/<id>/
  rpgm look <карта> <комната…> [--ppc 48] крупный план комнат с фона последней сборки (без пересборки);
                                           build сам кладёт preview-review.webp — изменённые комнаты и с замечаниями
  rpgm deploy <карта> [--dry-run] [--host user@host] [--remote dir]
                                           загрузить сборку в data/Data/assets/maps/<id>/ на сервере
  rpgm list                                карты и стиль-паки

Генераторы и импорт:
  rpgm gen dungeon <id> [--cols 40 --rows 30 --rooms 9 --seed 1 --furnish]
  rpgm gen cave <id> [--cols 40 --rows 30 --seed 1]
  rpgm furnish <карта> [--seed 1]          расставить мебель по типам комнат
  rpgm import watabou <файл.json> <id> [--scale 2] [--furnish]   импорт One Page Dungeon (JSON)
  rpgm import donjon <файл.json> <id> [--scale 2] [--furnish]    импорт donjon (JSON)

Ассеты (стиль-пак library/<pack>/):
  rpgm asset list <pack> [--source own|library|exclusive|missing] [--map id]   что есть, откуда и чего не хватает
  rpgm asset gen <pack> [id...] [--missing] [--force] [--parallel 2] [--batch 3] [--no-sheets]
                                           сгенерировать через Codex, обработать, проверить; мелочь идёт
                                           листами 2 × 2, несколько картинок — в одной сессии Codex
  rpgm asset ingest <pack> <id> <файл.png> обработать готовую картинку как ассет
  rpgm asset sheet <pack> [id...]          лист-превью пака (или только указанных ассетов)
  rpgm asset qa <pack>                     повторная проверка всех ассетов

Готовые библиотеки ассетов (library/external/<lib>/, в Git не попадают):
  rpgm lib import <папка|.zip|.dungeondraft_pack> <lib> [--link] [--ppc 200] [--max-ppc 200] [--license "…"] [--filter regex] [--limit N] [--dry-run]
                                           разобрать чужой набор PNG: вид, footprint, профиль, свет и теги
  rpgm lib list <lib> [--tag t] [--kind prop] [--size 2x1]   теги и ассеты библиотеки
  rpgm lib sheet <lib> [id …] [--tag t] [--kind prop] [--size 2x1] [--limit 96]   лист-превью выборки
  Подключение к паку: libraries: [<lib>] в pack.yaml; в мебели и scatter можно писать "#тег".

Прочее:
  rpgm editor [--port 5317]                веб-редактор карт
  rpgm schema                              JSON Schema для map.yaml и pack.yaml в schemas/
  rpgm setup-foundry [путь к FoundryVTT-Node-*.zip]
                                           распаковать код Foundry в vendor/ для проверки схемы
  rpgm module pack                         собрать модуль-мост в out/rpg-maker-bridge.zip
  rpgm module macro                        тот же мост одним макросом (без установки модуля)
  rpgm module install --yes                загрузить модуль в data/Data/modules/ на сервере
`;

function printIssues(items: Issue[], verbose = false) {
  const icon = { error: "✖", warn: "▲", info: "·" } as const;
  for (const i of items) {
    if (i.severity === "info" && !verbose) continue;
    const at = i.at ? ` @${i.at.map((v) => Math.round(v * 10) / 10).join(",")}` : "";
    console.log(`  ${icon[i.severity]} ${i.rule.padEnd(3)} ${i.message}${at}`);
  }
}

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: false,
    options: {
      out: { type: "string" }, "no-previews": { type: "boolean" }, "no-uvtt": { type: "boolean" },
      "dry-run": { type: "boolean" }, host: { type: "string" }, remote: { type: "string" },
      name: { type: "string" }, cols: { type: "string" }, rows: { type: "string" }, style: { type: "string" },
      rooms: { type: "string" }, seed: { type: "string" }, furnish: { type: "boolean" },
      missing: { type: "boolean" }, force: { type: "boolean" }, parallel: { type: "string" },
      port: { type: "string" }, verbose: { type: "boolean", short: "v" }, json: { type: "boolean" }, yes: { type: "boolean" }, scale: { type: "string" },
      batch: { type: "string" }, "no-sheets": { type: "boolean" },
      ppc: { type: "string" }, "max-ppc": { type: "string" }, license: { type: "string" }, filter: { type: "string" },
      limit: { type: "string" }, tag: { type: "string" }, room: { type: "string" }, level: { type: "string" }, kind: { type: "string" }, link: { type: "boolean" }, size: { type: "string" }, source: { type: "string" }, map: { type: "string" }
    }
  });
  const num = (v: unknown, d: number) => (v === undefined ? d : Number(v));

  switch (command) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return 0;

    case "check": {
      const specPath = findSpec(positionals[0] ?? "", ROOT);
      const { map, report } = checkMap(specPath, ROOT);
      if (values.json) { console.log(JSON.stringify({ issues: map.issues.items, report: { ...report, levels: report.levels.map((l) => ({ ...l, lane: l.lane && { ...l.lane, cells: l.lane.cells.size } })) } }, null, 2)); return report.errors ? 1 : 0; }
      console.log(`${map.spec.name}: ${map.cols}×${map.rows}, ошибок ${report.errors}, предупреждений ${report.warnings}`);
      for (const l of report.levels) {
        const lane = l.lane ? (l.lane.found ? `маршрут ${l.lane.width} кл. найден (${l.lane.path.length} шагов)` : `маршрута ${l.lane.width} кл. нет`) : "маршрут не проверялся";
        console.log(`  этаж ${l.level}: пол ${l.floorCells}, проходимо ${l.walkableCells}, достижимо ${l.reachableCells}; ${lane}`);
      }
      printIssues(map.issues.items, Boolean(values.verbose));
      return report.errors ? 1 : 0;
    }

    case "look": {
      const specPath = findSpec(positionals[0] ?? "", ROOT);
      const rooms = positionals.slice(1).flatMap((r) => r.split(","));
      if (!rooms.length) throw new Error("Использование: rpgm look <карта> <комната…>");
      const { lookRooms } = await import("./render/look.ts");
      const file = await lookRooms(specPath, rooms, { root: ROOT, ppc: num(values.ppc, 48) });
      console.log(`→ ${relative(process.cwd(), file)}`);
      return 0;
    }

    case "describe": {
      const specPath = findSpec(positionals[0] ?? "", ROOT);
      const { map, report } = checkMap(specPath, ROOT);
      const lanes = new Map(report.levels.map((l) => [l.level, l.lane]));
      const rooms = describeRooms(map, lanes, { room: values.room as string | undefined, level: values.level as string | undefined });
      if (!rooms.length) { console.error(`Комната ${values.room ?? ""} не найдена`); return 1; }
      console.log(values.json ? JSON.stringify(rooms, null, 2) : formatRooms(rooms));
      return 0;
    }

    case "build": {
      const specPath = findSpec(positionals[0] ?? "", ROOT);
      const started = Date.now();
      const result = await buildMap(specPath, {
        root: ROOT, outDir: values.out as string | undefined,
        previews: !values["no-previews"], uvtt: !values["no-uvtt"]
      });
      console.log(`${result.map.spec.name}: сборка ${result.buildHash} за ${((Date.now() - started) / 1000).toFixed(1)} с`);
      console.log(`  ${result.schema.message.split("\n")[0]}`);
      console.log(`  ошибок ${result.report.errors}, предупреждений ${result.report.warnings}`);
      printIssues(result.map.issues.items, Boolean(values.verbose));
      const review = result.files.filter((f) => f.startsWith("preview-review"));
      console.log(review.length
        ? `  посмотреть глазами (изменились или с замечаниями): ${result.review.map((r) => r.split("/")[1]).join(", ")} → ${review.join(", ")}`
        : "  комнаты не изменились с прошлой сборки");
      console.log(`  → ${relative(process.cwd(), result.outDir) || "."}: ${result.files.join(", ")}`);
      return result.report.errors ? 1 : 0;
    }

    case "deploy": {
      const { deployMap } = await import("./deploy/deploy.ts");
      const specPath = findSpec(positionals[0] ?? "", ROOT);
      return deployMap(specPath, { root: ROOT, dryRun: Boolean(values["dry-run"]), host: values.host as string | undefined, remote: values.remote as string | undefined });
    }

    case "new": {
      const { scaffoldMap } = await import("./generate/scaffold.ts");
      const id = positionals[0];
      if (!id) throw new Error("Укажите id карты: rpgm new <id>");
      const path = scaffoldMap(ROOT, id, { name: values.name as string | undefined, cols: num(values.cols, 30), rows: num(values.rows, 20), style: (values.style as string) ?? "dark-dungeon" });
      console.log(`Создано: ${relative(process.cwd(), path)}`);
      return 0;
    }

    case "gen": {
      const [kind, id] = positionals;
      if (!id) throw new Error("Использование: rpgm gen dungeon|cave <id>");
      const { generateMap } = await import("./generate/index.ts");
      const path = generateMap(ROOT, kind, id, {
        cols: num(values.cols, 40), rows: num(values.rows, 30), rooms: num(values.rooms, 9),
        seed: num(values.seed, 1), furnish: Boolean(values.furnish), style: (values.style as string) ?? "dark-dungeon", force: Boolean(values.force)
      });
      console.log(`Создано: ${relative(process.cwd(), path)}. Дальше: rpgm build ${id}`);
      return 0;
    }

    case "furnish": {
      const { furnishFile } = await import("./generate/furnish.ts");
      const specPath = findSpec(positionals[0] ?? "", ROOT);
      const added = furnishFile(specPath, ROOT, num(values.seed, 1));
      console.log(`Добавлено предметов: ${added}`);
      return 0;
    }

    case "import": {
      const [format, file, id] = positionals;
      if (!format || !file || !id) throw new Error("Использование: rpgm import watabou|donjon <файл> <id>");
      const { importMap } = await import("./generate/index.ts");
      const path = importMap(ROOT, format, file, id, { style: (values.style as string) ?? "dark-dungeon", scale: values.scale ? Number(values.scale) : undefined, furnish: Boolean(values.furnish) });
      console.log(`Создано: ${relative(process.cwd(), path)}`);
      return 0;
    }

    case "asset": {
      const { assetCommand } = await import("./assets/cli.ts");
      return assetCommand(ROOT, positionals, values as Record<string, unknown>);
    }

    case "lib": {
      const { libCommand } = await import("./library/lib-cli.ts");
      return libCommand(ROOT, positionals, values as Record<string, unknown>);
    }

    case "editor": {
      const { startEditor } = await import("./editor/server.ts");
      await startEditor({ root: ROOT, port: num(values.port, 5317) });
      return new Promise<number>(() => {});
    }

    case "schema": {
      mkdirSync(join(ROOT, "schemas"), { recursive: true });
      writeFileSync(join(ROOT, "schemas/map.schema.json"), JSON.stringify(mapJsonSchema(), null, 2) + "\n");
      writeFileSync(join(ROOT, "schemas/pack.schema.json"), JSON.stringify(packJsonSchema(), null, 2) + "\n");
      console.log("Записано: schemas/map.schema.json, schemas/pack.schema.json");
      return 0;
    }

    case "setup-foundry": {
      const { setupFoundry } = await import("./export/setup-foundry.ts");
      return setupFoundry(ROOT, positionals[0]);
    }

    case "module": {
      const mod = await import("./deploy/module.ts");
      const sub = positionals[0] ?? "pack";
      if (sub === "pack") { console.log(`Модуль собран: ${relative(process.cwd(), await mod.packModule(ROOT))}`); return 0; }
      if (sub === "macro") { console.log(`Макрос: ${relative(process.cwd(), mod.writeMacro(ROOT))} — вставьте в макрос типа «Скрипт» в Foundry`); return 0; }
      if (sub === "install") {
        if (!values.yes && !values["dry-run"]) throw new Error("Установка меняет папку modules на сервере. Повторите с --yes (или --dry-run для просмотра команд)");
        return mod.installModule(ROOT, { host: values.host as string | undefined, remote: values.remote as string | undefined, dryRun: Boolean(values["dry-run"]) });
      }
      throw new Error("Использование: rpgm module pack|macro|install");
    }

    case "list": {
      const maps = existsSync(join(ROOT, "maps"))
        ? (await import("node:fs")).readdirSync(join(ROOT, "maps")).filter((d) => existsSync(join(ROOT, "maps", d, "map.yaml")))
        : [];
      console.log("Карты:");
      for (const m of maps) {
        const text = readFileSync(join(ROOT, "maps", m, "map.yaml"), "utf8");
        const name = /^name:\s*(.+)$/m.exec(text)?.[1] ?? "";
        console.log(`  ${m.padEnd(28)} ${name}`);
      }
      console.log("Стиль-паки:");
      for (const p of listPacks(ROOT)) {
        const pack = loadPack(p, ROOT);
        console.log(`  ${p.padEnd(28)} ${pack.spec.name}: ассетов ${pack.own.size + pack.aliased.size} из ${pack.spec.generate.length}${pack.spec.libraries.length ? `, библиотеки: ${pack.spec.libraries.join(", ")}` : ""}`);
      }
      return 0;
    }

    default:
      console.error(`Неизвестная команда: ${command}\n`);
      console.log(HELP);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error: Error) => {
    console.error(`Ошибка: ${error.message}`);
    if (process.env.RPGM_DEBUG) console.error(error.stack);
    process.exitCode = 1;
  }
);
