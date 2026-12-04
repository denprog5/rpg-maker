// Полный цикл: MapSpec → проверка → рендер → экспорт Foundry и UVTT → превью и отчёт.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { loadPack } from "./library/pack.ts";
import { exportFoundryScene, exportJournal, exportTraps } from "./export/foundry.ts";
import { validateWithFoundry, type SchemaResult } from "./export/foundry-validate.ts";
import { exportUvtt } from "./export/uvtt.ts";
import { assetSources, writeReport } from "./export/report.ts";
import { describeRooms, formatRooms } from "./describe/describe.ts";
import { gmGuideHtml } from "./export/gm-rooms.ts";
import { checkPreview, gridPreview, openingsSheet, roomsSheet, scaleCanvas } from "./render/overlay.ts";
import { renderLevel } from "./render/render.ts";
import { loadSpecFile, resolveMap, type ResolvedMap } from "./spec/resolve.ts";
import { validateMap, type ValidationReport } from "./validate/validate.ts";
import { checkLeaks } from "./validate/v2.ts";
import { buildBrief } from "./brief/brief.ts";
import { roofRect, type TileTextures } from "./export/mechanics.ts";
import { renderRoof, renderTile } from "./render/tiles.ts";

export interface BuildOptions {
  root?: string;
  outDir?: string;
  render?: boolean;
  previews?: boolean;
  uvtt?: boolean;
}

export interface BuildResult {
  map: ResolvedMap;
  report: ValidationReport;
  schema: SchemaResult;
  outDir: string;
  files: string[];
  buildHash: string;
  scene: Record<string, unknown>;
  /** Комнаты, у которых картинка изменилась с прошлой сборки или есть замечания D/I/C: `этаж/комната`. */
  review: string[];
}

export function findSpec(target: string, root = process.cwd()): string {
  const candidates = [target, join(root, "maps", target, "map.yaml"), join(root, "maps", `${target}.yaml`)];
  for (const c of candidates) if (existsSync(c) && c.endsWith(".yaml")) return resolve(c);
  throw new Error(`Карта не найдена: ${target}. Ожидается путь к map.yaml или id из maps/<id>/map.yaml`);
}

/**
 * Чистит папку сборки перед новой. Удаляет только своё: файлы из прошлого manifest.json или всё внутри out/.
 * Чужую непустую папку (например, ошибочный --out .) не трогает.
 */
export function cleanOutDir(outDir: string, root: string) {
  mkdirSync(outDir, { recursive: true });
  const names = readdirSync(outDir);
  if (!names.length) return;
  const manifest = join(outDir, "manifest.json");
  if (existsSync(manifest)) {
    let listed: string[] = [];
    try { listed = (JSON.parse(readFileSync(manifest, "utf8")).files ?? []) as string[]; } catch { listed = []; }
    for (const name of new Set([...listed, "manifest.json"])) {
      if (typeof name === "string" && !name.includes("/") && !name.includes("\\") && name !== "..") rmSync(join(outDir, name), { force: true });
    }
    return;
  }
  const rel = relative(join(root, "out"), outDir);
  if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) {
    for (const name of names) rmSync(join(outDir, name), { recursive: true, force: true });
    return;
  }
  throw new Error(`Папка ${outDir} не пуста и не похожа на сборку rpg-maker (нет manifest.json). Укажите пустую папку или папку внутри out/.`);
}

export function checkMap(specPath: string, root = process.cwd()) {
  const spec = loadSpecFile(specPath);
  const pack = loadPack(spec.style, root);
  const map = resolveMap(spec, pack);
  // Картинка-основа глобальной карты и сцены-иллюстрации: без файла фон молча стал бы пустым.
  for (const [what, image] of [["overland.image", spec.overland?.image], ["theater.image", spec.theater?.image]] as const) {
    if (!image) continue;
    const file = isAbsolute(image) ? image : join(dirname(specPath), image);
    if (!existsSync(file)) map.issues.error("W2", `Нет картинки ${what}: ${image} (ищется от папки карты ${dirname(specPath)})`);
  }
  const report = validateMap(map);
  return { map, report };
}

export async function buildMap(specPath: string, options: BuildOptions = {}): Promise<BuildResult> {
  const root = options.root ?? process.cwd();
  const { map, report } = checkMap(specPath, root);
  const id = map.spec.id;
  const outDir = resolve(options.outDir ?? join(root, "out", id));
  // Отпечатки комнат прошлой сборки: по ним лист preview-review показывает только то, что изменилось.
  let prevRooms: Record<string, string> = {};
  try { prevRooms = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8")).rooms ?? {}; } catch { prevRooms = {}; }
  cleanOutDir(outDir, root);
  const roomHashes: Record<string, string> = {};
  const review: string[] = [];
  const files: string[] = [];
  const write = (name: string, data: string | Buffer) => {
    writeFileSync(join(outDir, name), data);
    files.push(name);
  };

  const backgrounds: Record<string, string> = {};
  const secretTextures: Record<string, Record<string, string>> = {};
  const images = new Map<string, Buffer>();
  const canvases = new Map<string, Awaited<ReturnType<typeof renderLevel>>>();
  const usedAssets = new Set<string>();
  const hasher = createHash("sha256");
  for (const level of map.levels) {
    const lane = report.levels.find((l) => l.level === level.id)?.lane;
    if (options.render === false) continue;
    const result = await renderLevel(map, level, { lane: lane?.cells, transparentVoid: level.index > 0, mapDir: dirname(specPath) });
    canvases.set(level.id, result);
    for (const p of level.props) usedAssets.add(p.spec.asset);
    for (const d of result.decals) usedAssets.add(d.asset);
    if (result.missingAssets.length) {
      map.issues.warn("A1", `Нет файлов ассетов, нарисованы заглушки: ${result.missingAssets.join(", ")}`, { level: level.id });
    }
    const webp = await result.canvas.encode("webp", 88);
    const hash = createHash("sha256").update(webp).digest("hex").slice(0, 10);
    hasher.update(webp);
    const name = `${id}-${level.id}-${hash}.webp`;
    write(name, webp);
    images.set(level.id, webp);
    backgrounds[level.id] = `assets/maps/${id}/${name}`;
    for (const slab of result.slabs) {
      const png = await slab.canvas.encode("webp", 90);
      // Имя без «secret» и id проёма: путь текстуры виден игрокам в данных стены.
      const slabName = `${id}-${level.id}-${createHash("sha256").update(png).digest("hex").slice(0, 10)}.webp`;
      write(slabName, png);
      hasher.update(png);
      (secretTextures[level.id] ??= {})[slab.opening] = `assets/maps/${id}/${slabName}`;
    }
  }

  // Тайлы из ассетов и крыши: отдельные картинки, в сцене — тайлы над этажом.
  const tileTextures: TileTextures = {};
  if (options.render !== false) {
    for (const level of map.levels) {
      const put = async (key: string, canvas: Awaited<ReturnType<typeof renderTile>>) => {
        if (!canvas) return;
        const webp = await canvas.encode("webp", 88);
        hasher.update(webp);
        const name = `${id}-${level.id}-t${createHash("sha256").update(webp).digest("hex").slice(0, 10)}.webp`;
        if (!files.includes(name)) write(name, webp);
        (tileTextures[level.id] ??= {})[key] = `assets/maps/${id}/${name}`;
      };
      for (const t of level.tiles) {
        if (t.src) continue;
        const canvas = await renderTile(map, t);
        if (!canvas) map.issues.warn("A1", `Тайл ${t.id}: нет картинки ассета ${t.asset}`, { level: level.id });
        await put(t.id, canvas);
      }
      for (const roof of level.roofs) {
        const r = roofRect(level, roof);
        if (r) await put(roof.id, await renderRoof(map, roof, r));
      }
    }
  }

  const routes: Record<string, { width: number; path: [number, number][] }> = {};
  for (const l of report.levels) if (l.lane?.found) routes[l.level] = { width: l.lane.width, path: l.lane.path };
  const draft = exportFoundryScene(map, { backgrounds, buildHash: "", routes, secretTextures, tileTextures });
  hasher.update(JSON.stringify(draft));
  const buildHash = hasher.digest("hex").slice(0, 12);
  const scene = exportFoundryScene(map, { backgrounds, buildHash, routes, secretTextures, tileTextures });
  const sceneText = JSON.stringify(scene, null, 2) + "\n";
  write("scene.json", sceneText);
  // Сводка для ИИ-мастера: открытая (рядом с манифестом) и тайная (только в папке ГМа на сервере).
  const brief = buildBrief(map, buildHash);
  const briefText = JSON.stringify(brief.open, null, 2) + "\n";
  write("gm-brief.json", briefText);
  write("gm-brief.secret.json", JSON.stringify(brief.secret, null, 2) + "\n");
  const journal = exportJournal(map);
  write("journal.json", JSON.stringify(journal, null, 2) + "\n");
  const trapActors = exportTraps(map);
  if (trapActors.length) write("traps.json", JSON.stringify(trapActors, null, 2) + "\n");
  const schema = await validateWithFoundry(scene, root);
  if (schema.checked && !schema.ok) map.issues.error("F0", `Сцена не прошла схему Foundry: ${schema.message}`);

  for (const level of map.levels) {
    const image = images.get(level.id);
    if (options.uvtt !== false && image) {
      const suffix = map.levels.length > 1 ? `-${level.id}` : "";
      write(`${id}${suffix}.dd2vtt`, JSON.stringify(exportUvtt(map, level, image.toString("base64"))));
    }
    const rendered = canvases.get(level.id);
    if (options.previews !== false && rendered) {
      const lane = report.levels.find((l) => l.level === level.id)?.lane;
      const suffix = map.levels.length > 1 ? `-${level.id}` : "";
      write(`preview-grid${suffix}.webp`, await scaleCanvas(gridPreview(rendered.canvas, level, map.cell), 2400).encode("webp", 85));
      write(`preview-check${suffix}.webp`, await scaleCanvas(checkPreview(rendered.canvas, map, level, map.cell, lane, map.issues.items), 2400).encode("webp", 85));
      const sheet = openingsSheet(rendered.canvas, level, map.cell, lane);
      if (sheet) write(`preview-openings${suffix}.webp`, await scaleCanvas(sheet, 3000).encode("webp", 88));
      const rooms = roomsSheet(rendered.canvas, level, map.cell, map.issues.items);
      if (rooms) write(`preview-rooms${suffix}.webp`, await rooms.encode("webp", 86));
      // Самопроверка без лишних картинок: отпечаток пикселей каждой комнаты на фоне. Крупно показываются только
      // изменённые комнаты и комнаты с замечаниями интерьера — их и надо посмотреть глазами после правки.
      const ctx = rendered.canvas.getContext("2d");
      const flagged = new Set(map.issues.items.filter((i) => i.severity !== "info" && /^[DIC]\d/.test(i.rule) && i.at && (!i.level || i.level === level.id))
        .map((i) => level.areas.find((a) => a.spec.kind !== "corridor" && i.at![0] >= a.bbox[0] - 0.5 && i.at![0] <= a.bbox[0] + a.bbox[2] + 0.5
          && i.at![1] >= a.bbox[1] - 0.5 && i.at![1] <= a.bbox[1] + a.bbox[3] + 0.5)?.spec.id).filter(Boolean));
      const pick = new Set<string>();
      for (const area of level.areas) {
        if (area.spec.kind === "corridor") continue;
        const [x, y, w, h] = area.bbox.map((v) => Math.round(v * map.cell));
        const key = `${level.id}/${area.spec.id}`;
        roomHashes[key] = createHash("sha256").update(ctx.getImageData(x, y, w, h).data).digest("hex").slice(0, 12);
        if (prevRooms[key] !== roomHashes[key] || flagged.has(area.spec.id)) { pick.add(area.spec.id); review.push(key); }
      }
      const changed = pick.size ? roomsSheet(rendered.canvas, level, map.cell, map.issues.items, 48, pick) : undefined;
      if (changed) write(`preview-review${suffix}.webp`, await changed.encode("webp", 86));
    }
  }

  // Справочник ГМа одним файлом: те же страницы, что в журнале Foundry, с оглавлением и картой — можно отдать ГМу без Foundry.
  const mapImages: string[] = [];
  if (options.previews !== false) {
    for (const level of map.levels) {
      const rendered = canvases.get(level.id);
      if (rendered) mapImages.push(`data:image/webp;base64,${(await scaleCanvas(gridPreview(rendered.canvas, level, map.cell), 1800).encode("webp", 72)).toString("base64")}`);
    }
  }
  write("gm-guide.html", gmGuideHtml(journal, mapImages));

  // Текстовый план комнат — для разбора расстановки без картинок (то же, что rpgm describe).
  write("rooms.txt", formatRooms(describeRooms(map, new Map(report.levels.map((l) => [l.level, l.lane])))));

  // T2: ни одна тайная строка не ушла игрокам — ни в сцену, ни в открытую сводку.
  checkLeaks(map, map.issues, { "scene.json": sceneText, "gm-brief.json": briefText });
  const finalReport = { ...report, errors: map.issues.errors.length, warnings: map.issues.items.filter((i) => i.severity === "warn").length };
  const sources = assetSources(map.pack, usedAssets);
  write("report.md", writeReport(map, finalReport, schema, files, buildHash, sources));
  write("report.json", JSON.stringify({ assets: sources, issues: map.issues.items, levels: finalReport.levels.map((l) => ({ ...l, lane: l.lane && { ...l.lane, cells: l.lane.cells.size } })), schema, buildHash }, null, 2));
  const manifest = {
    id, name: map.spec.name, version: map.spec.version, buildHash,
    scene: "scene.json", journal: "journal.json", ...(trapActors.length ? { traps: "traps.json" } : {}), backgrounds,
    brief: "gm-brief.json", briefSecret: "gm-brief.secret.json", tiles: tileTextures, files: [...files, "manifest.json"],
    builtAt: new Date().toISOString(), source: basename(dirname(specPath)), rooms: roomHashes, review
  };
  write("manifest.json", JSON.stringify(manifest, null, 2));
  return { map, report: finalReport, schema, outDir, files, buildHash, scene, review };
}
