// Точка входа генераторов: rpgm gen / import / new.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadPack, type Pack } from "../library/pack.ts";
import { resolveMap } from "../spec/resolve.ts";
import { MapSpec } from "../spec/schema.ts";
import { isCombatArea, validateMap } from "../validate/validate.ts";
import { generateCave } from "./cave.ts";
import { generateDungeon } from "./bsp.ts";
import { writeSpecFile } from "./cells.ts";
import { furnishSpec } from "./furnish.ts";
import { importFile } from "./import.ts";
import { generateBuilding } from "./building.ts";
import { generateEncounter, type EncounterKind } from "./encounter.ts";
import { generateSettlement } from "./settlement.ts";
import { generateTiers } from "./tiers.ts";
import { generateOverland, generateTheater } from "../overland/generate.ts";
import { findCampaign } from "../campaign/campaign.ts";
import { loadCampaignFile, type CampaignSpec } from "../campaign/schema.ts";

export interface GenOptions {
  cols: number;
  rows: number;
  rooms: number;
  seed: number;
  furnish: boolean;
  style: string;
  force?: boolean;
  name?: string;
  /** building: назначение (tavern, smithy…), этажей, погреб. */
  purpose?: string;
  floors?: number;
  cellar?: boolean;
  /** tiers: ярусов и ям на ярус. */
  tiers?: number;
  pits?: number;
  /** settlement: hamlet | village | town, река, частокол, без интерьеров. */
  size?: string;
  river?: boolean;
  wall?: boolean;
  simple?: boolean;
  /** overland: миль в гексе, картинка-основа, климат, кампания и место. */
  miles?: number;
  image?: string;
  climate?: "temperate" | "cold" | "dry";
  campaign?: string;
  site?: string;
  /** theater: звук и текст. */
  sound?: string;
  text?: string;
  /** encounter: вид поля. */
  kind?: string;
  /** Сюда генератор пишет, каких ассетов не хватает (уличный пак). */
  needs?: string[];
}

function target(root: string, id: string, force = false) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("id карты — латиница, цифры и дефис");
  const path = join(root, "maps", id, "map.yaml");
  if (existsSync(path) && !force) throw new Error(`Карта ${id} уже есть: ${path}. Выберите другой id`);
  return path;
}

/**
 * Боевым комнатам — слот encounter в режиме open: где ждать боя, видно в сводке, а кого ставить — решает мастер.
 * Так генератор не оставляет пробел S2, а автор правит угрозу и пожелание, а не расставляет слоты с нуля.
 */
export function addEncounterSlots(raw: Record<string, any>, pack: Pack) {
  const map = resolveMap(MapSpec.parse(raw), pack);
  map.levels.forEach((level, i) => {
    const own = (raw.levels[i].slots ??= []) as { kind: string; area?: string }[];
    for (const area of level.areas) {
      if (!isCombatArea(area) || area.spec.quiet || own.some((s) => s.kind === "encounter" && s.area === area.spec.id)) continue;
      own.push({ id: `fight-${area.spec.id}`, kind: "encounter", mode: "open", area: area.spec.id, threat: "medium" } as never);
    }
    if (!own.length) delete raw.levels[i].slots;
  });
  return raw;
}

function finish(root: string, path: string, raw: unknown, furnish: boolean, seed: number, header: string) {
  let spec = MapSpec.parse(raw);
  let out: unknown = raw;
  if (furnish) {
    const pack = loadPack(spec.style, root);
    const res = furnishSpec(spec, pack, seed);
    spec = res.spec;
    out = { ...(raw as object), levels: (raw as { levels: Record<string, unknown>[] }).levels.map((l, i) => ({ ...l, props: [...((l.props as unknown[]) ?? []), ...res.added[i].map((p) => ({ id: p.id, asset: p.asset, at: p.at, ...(p.rot ? { rot: p.rot } : {}), ...(p.flip ? { flip: true } : {}) }))] })) };
  }
  writeSpecFile(path, out, header);
  return path;
}

export function generateMap(root: string, kind: string, id: string, opts: GenOptions): string {
  const path = target(root, id, opts.force);
  const cmd = `rpgm gen ${kind} ${id}`;
  if (kind === "dungeon") {
    // Генератор не всегда даёт проходимый план: перебираем варианты, пока проверка стандарта не пройдёт.
    const pack = loadPack(opts.style, root);
    let raw = generateDungeon({ id, cols: opts.cols, rows: opts.rows, rooms: opts.rooms, seed: opts.seed, style: opts.style, name: opts.name ?? `Подземелье ${opts.seed}` });
    for (let k = 1; k <= 40; k++) {
      const report = validateMap(resolveMap(MapSpec.parse(raw), pack));
      const unreachable = report.levels.some((l) => l.reachableCells < l.walkableCells);
      if (!report.errors && !unreachable) break;
      if (k === 40) throw new Error("Не удалось получить проходимое подземелье: попробуйте другой --seed или больший размер");
      raw = generateDungeon({ id, cols: opts.cols, rows: opts.rows, rooms: opts.rooms, seed: opts.seed + k * 1009, style: opts.style, name: opts.name ?? `Подземелье ${opts.seed}` });
    }
    addEncounterSlots(raw as Record<string, any>, pack);
    return finish(root, path, raw, opts.furnish, opts.seed, `Сгенерировано: ${cmd} --cols ${opts.cols} --rows ${opts.rows} --rooms ${opts.rooms} --seed ${opts.seed}`);
  }
  if (kind === "cave") {
    const pack = loadPack(opts.style, root);
    const raw = generateCave({ id, cols: opts.cols, rows: opts.rows, seed: opts.seed, style: opts.style });
    addEncounterSlots(raw as Record<string, any>, pack);
    return finish(root, path, raw, opts.furnish, opts.seed, `Сгенерировано: ${cmd} --cols ${opts.cols} --rows ${opts.rows} --seed ${opts.seed}`);
  }
  if (kind === "tiers") {
    const pack = loadPack(opts.style, root);
    const raw = generateTiers({ id, name: opts.name, style: opts.style, cols: opts.cols, rows: opts.rows, rooms: opts.rooms, tiers: opts.tiers ?? 2, seed: opts.seed, pits: opts.pits ?? 1, pack });
    addEncounterSlots(raw as Record<string, any>, pack);
    return finish(root, path, raw, opts.furnish, opts.seed, `Сгенерировано: ${cmd} --tiers ${opts.tiers ?? 2} --pits ${opts.pits ?? 1} --cols ${opts.cols} --rows ${opts.rows} --rooms ${opts.rooms} --seed ${opts.seed}`);
  }
  if (kind === "building") {
    const pack = loadPack(opts.style, root);
    const raw = generateBuilding({ id, name: opts.name, style: opts.style, purpose: opts.purpose ?? "house", floors: opts.floors, cellar: opts.cellar, seed: opts.seed, pack });
    return finish(root, path, raw, opts.furnish, opts.seed, `Сгенерировано: ${cmd} --purpose ${opts.purpose ?? "house"}${opts.floors ? ` --floors ${opts.floors}` : ""}${opts.cellar ? " --cellar" : ""}`);
  }
  if (kind === "settlement") {
    const pack = loadPack(opts.style, root);
    const g = generateSettlement({ id, name: opts.name, style: opts.style, size: (opts.size ?? "village") as "village", seed: opts.seed, river: opts.river, wall: opts.wall, simple: opts.simple, pack });
    opts.needs?.push(...g.needs);
    return finish(root, path, g.spec, opts.furnish, opts.seed, `Сгенерировано: ${cmd} --size ${opts.size ?? "village"} --seed ${opts.seed}${opts.river ? " --river" : ""}${opts.wall ? " --wall" : ""}`);
  }
  if (kind === "encounter") {
    const pack = loadPack(opts.style, root);
    const g = generateEncounter({ id, name: opts.name, kind: (opts.kind ?? "road") as EncounterKind, style: opts.style, seed: opts.seed, pack });
    opts.needs?.push(...g.needs);
    return finish(root, path, g.spec, false, opts.seed, `Сгенерировано: ${cmd} --kind ${opts.kind ?? "road"} --seed ${opts.seed}`);
  }
  if (kind === "overland") {
    let campaign: CampaignSpec | undefined;
    if (opts.campaign) campaign = loadCampaignFile(findCampaign(opts.campaign, root));
    const raw = generateOverland({ id, name: opts.name, style: opts.style, cols: opts.cols, rows: opts.rows, seed: opts.seed, miles: opts.miles, image: opts.image, climate: opts.climate, campaign, site: opts.site ?? (campaign?.sites.find((s) => s.kind === "overland" && s.map === id)?.id) });
    return finish(root, path, raw, false, opts.seed, `Сгенерировано: ${cmd} --cols ${opts.cols} --rows ${opts.rows} --seed ${opts.seed}${opts.campaign ? ` --campaign ${opts.campaign}` : ""}`);
  }
  if (kind === "theater") {
    if (!opts.image) throw new Error("Сцене-иллюстрации нужна картинка: --image <файл рядом с map.yaml>");
    const raw = generateTheater({ id, name: opts.name, style: opts.style, image: opts.image, sound: opts.sound, text: opts.text });
    return finish(root, path, raw, false, opts.seed, `Сгенерировано: ${cmd} --image ${opts.image}`);
  }
  throw new Error(`Неизвестный генератор ${kind}: dungeon, cave, tiers, building, settlement, encounter, overland или theater`);
}

export function importMap(root: string, format: string, file: string, id: string, opts: { style: string; scale?: number; furnish?: boolean }): string {
  const path = target(root, id);
  const raw = importFile(format, file, { id, style: opts.style, scale: opts.scale });
  return finish(root, path, raw, Boolean(opts.furnish), 1, `Импорт ${format}: ${file}`);
}
