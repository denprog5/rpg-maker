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
  rpgm check <карта>                       проверить «Стандарт карты v2» без рендера
  rpgm describe <карта> [--room id] [--level id] [--json]
                                           текстовый план комнат: сетка с буквами предметов, стены, двери,
                                           у какой стены стоит предмет, куда смотрит, на чём лежит
  rpgm build <карта> [--out dir] [--no-previews] [--no-uvtt]
                                           собрать фон, scene.json, .dd2vtt, превью и отчёт в out/<id>/
  rpgm look <карта> <комната…> [--ppc 48] крупный план комнат с фона последней сборки (без пересборки);
                                           build сам кладёт preview-review.webp — изменённые комнаты и с замечаниями
  rpgm deploy <карта> [--dry-run] [--journal world|none] [--host user@host] [--remote dir]
                                           загрузить сборку в data/Data/assets/maps/<id>/ на сервере;
                                           --journal none — без журнала ГМа (тайное только в сводке)
  rpgm brief <карта> [--secret] [--json]   сводка для мастера и ИИ-мастера: адреса, выходы, механизмы, слоты;
                                           пробелы (пустые боевые комнаты, слоты без пожеланий) — предупреждениями
  rpgm list                                карты и стиль-паки

Кампании (campaigns/<id>/campaign.yaml):
  rpgm campaign new <id> [--name "Имя"]    заготовка кампании
  rpgm campaign check <id>                 правила L1–L3, K1–K2, Q1–Q2, W1, S3, C1–C2, N1, T2 и проверки всех карт
  rpgm campaign graph <id>                 граф мест, связей, ключей и заданий одной страницей (out/campaigns/<id>/graph.html)
  rpgm campaign build <id> [--force]       пересобрать изменившиеся карты, сводки, граф, значки меток и журнал заготовок заданий
  rpgm campaign brief <id> [--secret] [--json]   сводка кампании
  rpgm campaign deploy <id> [--dry-run] [--journal world|none]   выгрузить все карты и сводку кампании
  rpgm campaign pack <id> [--journal world|none]  архив кампании для другого мира (out/<id>-campaign.zip)
  rpgm campaign cast <id> [--dry-run] [--force]   портреты ролей cast через Codex (одна сессия, только недостающие);
                                           фишку из портрета вырезает сборка

Генераторы и импорт:
  rpgm gen dungeon <id> [--cols 40 --rows 30 --rooms 9 --seed 1 --furnish]
  rpgm gen cave <id> [--cols 40 --rows 30 --seed 1]
  rpgm gen tiers <id> [--tiers 3 --pits 1 --cols 48 --rows 36 --rooms 7]   ярусы подземелья: лестницы и провалы между этажами
  rpgm gen building <id> --purpose tavern|inn|smithy|shop|shrine|temple|elder|guild|barracks|house|shed|tower [--floors 2 --cellar --furnish]
  rpgm gen settlement <id> [--size hamlet|village|town --river --wall --simple --furnish]   улицы, площадь, здания, слоты, день и ночь
  rpgm gen encounter <id> --kind road|clearing|ford|camp|cave-mouth|ruins|alley   поле для встречи в пути
  rpgm gen overland <id> [--cols 24 --rows 18 --miles 6 --image основа.webp --climate temperate|cold|dry --campaign <id> --site <место>]
  rpgm gen theater <id> --image картинка.webp [--sound путь --text "читать вслух"]   сцена-иллюстрация без сетки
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
  rpgm schema                              JSON Schema для map.yaml, pack.yaml и campaign.yaml в schemas/
  rpgm setup-foundry [путь к FoundryVTT-Node-*.zip]
                                           распаковать код Foundry в vendor/ для проверки схемы
  rpgm module pack                         собрать модуль-мост в out/rpg-maker-bridge.zip
  rpgm module macro                        тот же мост одним макросом (без установки модуля)
  rpgm module slots-macro                  макрос «Расставить по слотам» (окно моста 2.1: фишки существ на слоты)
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
      journal: { type: "string" }, secret: { type: "boolean" }, gaps: { type: "boolean" }, open: { type: "boolean" }, parties: { type: "string" },
      limit: { type: "string" }, tag: { type: "string" }, room: { type: "string" }, level: { type: "string" }, kind: { type: "string" }, link: { type: "boolean" }, size: { type: "string" }, source: { type: "string" }, map: { type: "string" },
      purpose: { type: "string" }, floors: { type: "string" }, cellar: { type: "boolean" }, tiers: { type: "string" }, pits: { type: "string" },
      river: { type: "boolean" }, wall: { type: "boolean" }, simple: { type: "boolean" }, miles: { type: "string" }, image: { type: "string" },
      campaign: { type: "string" }, site: { type: "string" }, climate: { type: "string" }, sound: { type: "string" }, text: { type: "string" }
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

    case "brief": {
      const specPath = findSpec(positionals[0] ?? "", ROOT);
      const { map } = checkMap(specPath, ROOT);
      const { buildBrief } = await import("./brief/brief.ts");
      const { formatBrief, briefGaps } = await import("./brief/format.ts");
      const brief = buildBrief(map, "check");
      if (values.json) { console.log(JSON.stringify(values.secret ? brief : brief.open, null, 2)); return 0; }
      console.log(formatBrief(map, brief.open, brief.secret, Boolean(values.secret)));
      return briefGaps(brief.open, brief.secret).length && values.gaps ? 1 : 0;
    }

    case "campaign": {
      const sub = positionals[0];
      const target = positionals[1] ?? "";
      const journal = ((values.journal as string | undefined) ?? "world") as "world" | "none";
      if (sub === "new") {
        const { scaffoldCampaign } = await import("./campaign/scaffold.ts");
        console.log(`→ ${relative(process.cwd(), scaffoldCampaign(ROOT, target, { name: values.name as string | undefined }))}`);
        return 0;
      }
      const { loadCampaign, checkCampaign, campaignBrief, campaignGraphHtml } = await import("./campaign/campaign.ts");
      if (sub === "check" || sub === "graph" || sub === "brief") {
        const c = loadCampaign(target, ROOT);
        checkCampaign(c);
        if (sub === "graph") {
          const dir = join(ROOT, "out", "campaigns", c.spec.id);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, "graph.html"), campaignGraphHtml(c));
          console.log(`→ ${relative(process.cwd(), join(dir, "graph.html"))}`);
        } else if (sub === "brief") {
          const b = campaignBrief(c);
          console.log(JSON.stringify(values.secret ? b : b.open, null, 2));
          return 0;
        }
        const errors = c.issues.errors.length;
        console.log(`${c.spec.name}: мест ${c.spec.sites.length}, карт ${c.maps.size}, связей ${c.spec.links.length}; ошибок ${errors}, предупреждений ${c.issues.items.filter((i) => i.severity === "warn").length}`);
        for (const [id, cm] of c.maps) console.log(`  карта ${id}: ошибок ${cm.report.errors}, предупреждений ${cm.report.warnings}`);
        printIssues(c.issues.items, Boolean(values.verbose));
        return errors ? 1 : 0;
      }
      if (sub === "build") {
        const { buildCampaign } = await import("./campaign/build.ts");
        const r = await buildCampaign(target, { root: ROOT, force: Boolean(values.force) });
        console.log(`${r.campaign.spec.name}: собрано ${r.built.join(", ") || "—"}; без изменений ${r.skipped.join(", ") || "—"}; ошибок ${r.errors}, предупреждений ${r.warnings}`);
        printIssues(r.campaign.issues.items, Boolean(values.verbose));
        console.log(`→ ${relative(process.cwd(), r.outDir)}: campaign-brief.json, campaign-brief.secret.json, graph.html, report.md`);
        return r.errors ? 1 : 0;
      }
      if (sub === "deploy") {
        const { deployCampaign } = await import("./campaign/build.ts");
        return deployCampaign(target, { root: ROOT, dryRun: Boolean(values["dry-run"]), host: values.host as string | undefined, remote: values.remote as string | undefined, journal });
      }
      if (sub === "cast") {
        const c = loadCampaign(target, ROOT);
        if (!c.spec.cast.length) { console.log("В кампании нет cast: опишите роли (id, name, look, for) в campaign.yaml"); return 0; }
        const { generateCast } = await import("./campaign/cast.ts");
        const style = c.spec.style ?? [...c.maps.values()][0]?.map.spec.style;
        const pack = style ? loadPack(style, ROOT) : undefined;
        const r = await generateCast(c.dir, c.spec.cast, pack, { force: Boolean(values.force), dryRun: Boolean(values["dry-run"]) });
        return r.failed.length ? 1 : 0;
      }
      if (sub === "pack") {
        const { packCampaign } = await import("./campaign/build.ts");
        console.log(`→ ${relative(process.cwd(), await packCampaign(target, { root: ROOT, journal }))}`);
        return 0;
      }
      throw new Error("Использование: rpgm campaign new|check|graph|build|brief|cast|deploy|pack <id>");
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
      const journal = (values.journal as string | undefined) ?? "world";
      if (journal !== "world" && journal !== "none") throw new Error("--journal world|none");
      return deployMap(specPath, { root: ROOT, dryRun: Boolean(values["dry-run"]), host: values.host as string | undefined, remote: values.remote as string | undefined, journal });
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
      if (!id) throw new Error("Использование: rpgm gen dungeon|cave|tiers|building|settlement|encounter|overland|theater <id>");
      const { generateMap } = await import("./generate/index.ts");
      const needs: string[] = [];
      const overland = kind === "overland";
      const path = generateMap(ROOT, kind, id, {
        cols: num(values.cols, overland ? 24 : 40), rows: num(values.rows, overland ? 18 : 30), rooms: num(values.rooms, 9),
        seed: num(values.seed, 1), furnish: Boolean(values.furnish), style: (values.style as string) ?? "dark-dungeon", force: Boolean(values.force),
        name: values.name as string | undefined, purpose: values.purpose as string | undefined, floors: values.floors ? Number(values.floors) : undefined,
        cellar: values.cellar as boolean | undefined, tiers: values.tiers ? Number(values.tiers) : undefined, pits: values.pits ? Number(values.pits) : undefined,
        size: values.size as string | undefined, river: Boolean(values.river), wall: Boolean(values.wall), simple: Boolean(values.simple),
        miles: values.miles ? Number(values.miles) : undefined, image: values.image as string | undefined, climate: values.climate as "temperate" | undefined,
        campaign: values.campaign as string | undefined, site: values.site as string | undefined, sound: values.sound as string | undefined,
        text: values.text as string | undefined, kind: values.kind as string | undefined, needs
      });
      console.log(`Создано: ${relative(process.cwd(), path)}. Дальше: rpgm check ${id}, затем rpgm build ${id}`);
      if (needs.length) console.log(`Нужны ассеты (уличный пак): ${[...new Set(needs)].join(", ")}. Без них — пустые улицы. Проверьте rpgm lib list, затем rpgm asset gen.`);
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
      const { campaignJsonSchema } = await import("./campaign/schema.ts");
      writeFileSync(join(ROOT, "schemas/campaign.schema.json"), JSON.stringify(campaignJsonSchema(), null, 2) + "\n");
      console.log("Записано: schemas/map.schema.json, schemas/pack.schema.json, schemas/campaign.schema.json");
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
      if (sub === "slots-macro") { console.log(`Макрос: ${relative(process.cwd(), mod.writeSlotsMacro(ROOT))} — «Расставить по слотам», вставьте в макрос типа «Скрипт»`); return 0; }
      if (sub === "install") {
        if (!values.yes && !values["dry-run"]) throw new Error("Установка меняет папку modules на сервере. Повторите с --yes (или --dry-run для просмотра команд)");
        return mod.installModule(ROOT, { host: values.host as string | undefined, remote: values.remote as string | undefined, dryRun: Boolean(values["dry-run"]) });
      }
      throw new Error("Использование: rpgm module pack|macro|slots-macro|install");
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
