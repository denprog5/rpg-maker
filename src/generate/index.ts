// Точка входа генераторов: rpgm gen / import / new.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadPack } from "../library/pack.ts";
import { resolveMap } from "../spec/resolve.ts";
import { MapSpec } from "../spec/schema.ts";
import { validateMap } from "../validate/validate.ts";
import { generateCave } from "./cave.ts";
import { generateDungeon } from "./bsp.ts";
import { writeSpecFile } from "./cells.ts";
import { furnishSpec } from "./furnish.ts";
import { importFile } from "./import.ts";

export interface GenOptions {
  cols: number;
  rows: number;
  rooms: number;
  seed: number;
  furnish: boolean;
  style: string;
  force?: boolean;
}

function target(root: string, id: string, force = false) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("id карты — латиница, цифры и дефис");
  const path = join(root, "maps", id, "map.yaml");
  if (existsSync(path) && !force) throw new Error(`Карта ${id} уже есть: ${path}. Выберите другой id`);
  return path;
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
  if (kind === "dungeon") {
    // Генератор не всегда даёт проходимый план: перебираем варианты, пока проверка стандарта не пройдёт.
    const pack = loadPack(opts.style, root);
    let raw = generateDungeon({ id, cols: opts.cols, rows: opts.rows, rooms: opts.rooms, seed: opts.seed, style: opts.style, name: `Подземелье ${opts.seed}` });
    for (let k = 1; k <= 40; k++) {
      const report = validateMap(resolveMap(MapSpec.parse(raw), pack));
      const unreachable = report.levels.some((l) => l.reachableCells < l.walkableCells);
      if (!report.errors && !unreachable) break;
      if (k === 40) throw new Error("Не удалось получить проходимое подземелье: попробуйте другой --seed или больший размер");
      raw = generateDungeon({ id, cols: opts.cols, rows: opts.rows, rooms: opts.rooms, seed: opts.seed + k * 1009, style: opts.style, name: `Подземелье ${opts.seed}` });
    }
    return finish(root, path, raw, opts.furnish, opts.seed, `Сгенерировано: rpgm gen dungeon ${id} --cols ${opts.cols} --rows ${opts.rows} --rooms ${opts.rooms} --seed ${opts.seed}`);
  }
  if (kind === "cave") {
    const raw = generateCave({ id, cols: opts.cols, rows: opts.rows, seed: opts.seed, style: opts.style });
    return finish(root, path, raw, opts.furnish, opts.seed, `Сгенерировано: rpgm gen cave ${id} --cols ${opts.cols} --rows ${opts.rows} --seed ${opts.seed}`);
  }
  throw new Error(`Неизвестный генератор ${kind}: dungeon или cave`);
}

export function importMap(root: string, format: string, file: string, id: string, opts: { style: string; scale?: number; furnish?: boolean }): string {
  const path = target(root, id);
  const raw = importFile(format, file, { id, style: opts.style, scale: opts.scale });
  return finish(root, path, raw, Boolean(opts.furnish), 1, `Импорт ${format}: ${file}`);
}
