// Человекочитаемый отчёт сборки: что проверено, что нашлось, какие файлы получились.
import { assetSource, libraryDir, readLibraryAssets, type Pack } from "../library/pack.ts";
import type { ResolvedMap } from "../spec/resolve.ts";
import { resolve } from "node:path";
import type { ValidationReport } from "../validate/validate.ts";
import type { SchemaResult } from "./foundry-validate.ts";

const SEVERITY_LABEL = { error: "Ошибка", warn: "Предупреждение", info: "Сведения" } as const;

export interface AssetSources {
  generated: string[];
  ingested: string[];
  exclusive: string[];
  /** Библиотека → использованные id и её лицензия. */
  libraries: Record<string, { license?: string; ids: string[] }>;
  /** Сгенерированные по примерам из библиотек: на них распространяется лицензия библиотеки. */
  derived: Record<string, string[]>;
  missing: string[];
}

/** Откуда ассеты карты: свои, эксклюзивы, библиотеки с лицензиями — для учёта прав перед публикацией. */
export function assetSources(pack: Pack, used: Iterable<string>): AssetSources {
  const out: AssetSources = { generated: [], ingested: [], exclusive: [], libraries: {}, derived: {}, missing: [] };
  for (const id of [...new Set(used)].sort()) {
    const src = assetSource(pack, id);
    if (src.maps) out.exclusive.push(id);
    if (src.origin === "generated") out.generated.push(id);
    else if (src.origin === "ingested") out.ingested.push(id);
    else if (src.origin === "library") {
      const lib = (out.libraries[src.library!] ??= { ids: [] });
      if (lib.license === undefined) {
        const dir = libraryDir(resolve(pack.dir, ".."), src.library!);
        lib.license = dir ? readLibraryAssets(dir).spec.license : undefined;
      }
      lib.ids.push(id);
    } else out.missing.push(id);
    for (const lib of src.derivedFrom ?? []) (out.derived[lib] ??= []).push(id);
  }
  return out;
}

export function writeReport(map: ResolvedMap, report: ValidationReport, schema: SchemaResult, files: string[], buildHash: string, sources?: AssetSources): string {
  const { spec } = map;
  const lines: string[] = [];
  const status = report.errors ? "НЕ ГОТОВА" : report.warnings ? "готова с замечаниями" : "готова";
  lines.push(`# ${spec.name}`, "");
  lines.push(`Статус: **${status}** · ошибок ${report.errors} · предупреждений ${report.warnings} · сборка \`${buildHash}\``, "");
  lines.push(`- Сетка: ${map.cols} × ${map.rows} клеток по ${map.cell} px (${spec.grid.distance} ${spec.grid.units}), фон ${map.widthPx} × ${map.heightPx} px`);
  lines.push(`- Стиль: ${map.pack.spec.name} (\`${map.pack.spec.id}\`), ассетов в паке ${map.pack.own.size}${map.pack.spec.libraries.length ? `, библиотеки: ${map.pack.spec.libraries.join(", ")}` : ""}`);
  lines.push(`- Этажей: ${map.levels.length}; отряд ${spec.party}; маршрут шириной ${spec.route.width}`);
  lines.push(`- Схема Foundry: ${schema.checked ? (schema.ok ? "пройдена" : "НЕ пройдена") : "не проверялась"} — ${schema.message.split("\n")[0]}`);
  lines.push("");

  if (sources) {
    lines.push("## Источники ассетов", "");
    lines.push(`- Свои: сгенерировано ${sources.generated.length}, принято ${sources.ingested.length}; эксклюзивы карты: ${sources.exclusive.join(", ") || "нет"}`);
    for (const [lib, { license, ids }] of Object.entries(sources.libraries)) {
      lines.push(`- Библиотека \`${lib}\`: ${ids.length} шт. Лицензия: ${license ?? "не указана"}`);
    }
    for (const [lib, ids] of Object.entries(sources.derived)) lines.push(`- По примерам из \`${lib}\` (лицензия библиотеки распространяется и на них): ${ids.join(", ")}`);
    if (sources.missing.length) lines.push(`- Нет файла: ${sources.missing.join(", ")}`);
    lines.push("");
  }

  lines.push("## Этажи", "");
  lines.push("| Этаж | Пол | Проходимо | Достижимо | Маршрут | Дверей на пути |", "|---|---:|---:|---:|---|---:|");
  for (const l of report.levels) {
    const level = map.levels.find((x) => x.id === l.level)!;
    const lane = l.lane ? (l.lane.found ? `${l.lane.width} кл., ${l.lane.path.length} шагов` : `нет (макс. ${l.lane.maxWidth ?? 0})`) : "—";
    lines.push(`| ${level.spec.name ?? l.level} | ${l.floorCells} | ${l.walkableCells} | ${l.reachableCells} | ${lane} | ${l.lane?.routeDoors.length ?? 0} |`);
  }
  lines.push("");

  for (const level of map.levels) {
    const walls = [...level.edges.values()];
    const count = (pred: (e: (typeof walls)[number]) => boolean) => walls.filter(pred).length;
    lines.push(`### ${level.spec.name ?? level.id}`, "");
    lines.push(`- Площадей ${level.areas.length}, проёмов ${level.openings.length}, предметов ${level.props.length}, источников света ${level.lights.length}, декалей ${level.decals.length}`);
    lines.push(`- Рёбер: стен ${count((e) => e.kind === "wall")}, дверей ${count((e) => e.kind === "door")}, секретных ${count((e) => e.kind === "secret")}, окон ${count((e) => e.kind === "window")}, арок ${count((e) => e.kind === "arch")}`);
    lines.push("");
  }

  const groups = (["error", "warn", "info"] as const).map((s) => [s, map.issues.items.filter((i) => i.severity === s)] as const);
  lines.push("## Замечания", "");
  if (!map.issues.items.length) lines.push("Замечаний нет.", "");
  for (const [severity, items] of groups) {
    if (!items.length) continue;
    lines.push(`### ${SEVERITY_LABEL[severity]} (${items.length})`, "");
    for (const i of items) {
      const where = [i.level && map.levels.length > 1 ? i.level : "", i.at ? `клетка ${i.at.map((v) => Math.round(v * 10) / 10).join(",")}` : ""].filter(Boolean).join(", ");
      lines.push(`- **${i.rule}** ${i.message}${where ? ` _(${where})_` : ""}`);
    }
    lines.push("");
  }

  if (spec.references.length) {
    lines.push("## Отсылки", "");
    for (const ref of spec.references) lines.push(`- **${ref.title}**${ref.prop ? ` — предмет \`${ref.prop}\`` : ""}${ref.note ? `: ${ref.note}` : ""}`);
    lines.push("");
  }

  lines.push("## Файлы", "");
  for (const f of files) lines.push(`- \`${f}\``);
  lines.push("- `report.md`, `report.json`, `manifest.json`", "");
  lines.push("## Что проверить руками в Foundry", "");
  lines.push("1. Сцена открывается, фон совпадает с сеткой на всех краях.");
  lines.push("2. Двери открываются, текстуры и звук на месте; секретные видны только ГМу.");
  lines.push("3. Токен проходит маршрут от входа до выхода; обзор за стенами закрыт.");
  lines.push("4. Свет не протекает через стены, тёмные зоны действительно тёмные.");
  const puzzles = map.levels.flatMap((l) => l.puzzles);
  const traps = map.levels.flatMap((l) => l.traps);
  let n = 5;
  lines.push(`${n++}. Цель за ящиком получает «Укрытие ½», за колонной — полное (модуль rpg-maker-bridge); по коврам токен ходит, через столы и шкафы — нет.`);
  if (map.levels.some((l) => l.props.some((p) => p.difficult))) lines.push(`${n++}. На трудной местности путь токена стоит вдвое дороже.`);
  for (const p of puzzles) {
    const how = p.kind === "search" ? `персонаж с пассивным Восприятием от ${p.dc ?? 10} входит в синюю зону — дверь ${p.opens.join(", ")} становится видимой` : `${p.solution} → открывается ${p.opens.join(", ")}`;
    lines.push(`${n++}. Головоломка «${p.name}»: ${how}.`);
  }
  for (const t of traps) {
    const seen = t.detect ? `с пассивным Восприятием от ${t.detect} токен останавливается перед ней и видит зону; ` : "";
    lines.push(`${n++}. Ловушка «${t.name}»: ${seen}шаг в зону — спасбросок и урон считаются сами, в чате одна карточка${t.status.length ? ", ставятся состояния" : ""}${t.once ? ", второй раз не срабатывает" : ""}.`);
  }
  for (const tp of map.levels.flatMap((l) => l.teleports)) lines.push(`${n++}. Телепорт «${tp.name}»: шаг в фиолетовую зону ${tp.ask ? "спрашивает и " : ""}переносит токен к выходу.`);
  if (puzzles.length || traps.length || map.levels.some((l) => l.loot.length)) {
    lines.push(`${n++}. Журнал «${spec.name} — заметки ГМа» скрыт от игроков, булавки на карте открывают его страницы.`);
  }
  return lines.join("\n") + "\n";
}
