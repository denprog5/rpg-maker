// Импорт готового набора ассетов (Forgotten Adventures, 2-Minute Tabletop, паки Dungeondraft, любые PNG)
// в библиотеку rpg-maker: вид (предмет, декаль, текстура), footprint, профиль коллизии, свет и теги
// угадываются по пути и картинке; результат правится в JSON рядом с ассетом.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { stringify } from "yaml";
import type { WallProfile } from "../spec/schema.ts";
import { openSource, type SourceEntry } from "./archive.ts";
import type { AssetMeta } from "./pack.ts";

export interface ImageInfo {
  width: number;
  height: number;
  opaque: boolean;
}

export interface Classified {
  kind: AssetMeta["kind"];
  footprint: [number, number];
  profile?: WallProfile;
  collision?: "rect" | "ellipse";
  light?: string;
  tags: string[];
  name: string;
}

const IMAGE = /\.(png|webp|jpe?g)$/i;
// Служебные картинки наборов; проверяются по целым словам пути, чтобы «Covered_Furniture» и «Banners» не отсеивались.
const SKIP_WORDS = new Set(["thumb", "thumbs", "thumbnail", "thumbnails", "preview", "previews", "icon", "icons", "logo", "logos", "watermark",
  "readme", "license", "promo", "cover", "example", "examples", "battlemap", "battlemaps"]);
// Сетки-наложения Forgotten Adventures: это не ассеты.
const SKIP_PATH = /texture_overlays\/grids\//i;
// В паках Dungeondraft это служебные или особые текстуры, а не предметы.
const DD_SKIP = /textures\/(lights|paths|portals|walls|tilesets|caves|materials|patterns|simple_tiles|terrain_brush)\//i;
const TEXTURE_HINT = /(terrain|texture|(^|[/_-])tex([_-]|$)|floor|ground|tiles?\b|material|pattern|seamless|grass|sand|cobble|planks?|flagstone|brick|marble|carpet_tile)/i;

// «clutter» здесь нет: в Forgotten Adventures это раздел с мелкими предметами, а не пятна на полу.
const DECAL_WORDS = new Set(["decal", "stain", "blood", "splat", "splatter", "puddle", "crack", "cobweb", "web", "moss", "leaves", "leaf",
  "debris", "dust", "dirt", "scorch", "burn", "footprint", "track", "scatter", "vine", "ivy", "grass", "lichen", "mud", "spill", "blast", "mark",
  "overlay", "grunge", "fog", "spore", "smoke"]);
const NONE_WORDS = new Set(["rug", "carpet", "mat", "blanket", "cloth", "towel", "pillow", "cushion", "clothes", "clothing", "paper", "papers", "book", "books",
  "scroll", "letter", "note", "coin", "coins", "gold", "gem", "jewel", "food", "plate", "bowl", "cup", "mug", "tankard", "goblet", "bottle", "flask",
  "potion", "key", "tool", "tools", "knife", "dagger", "bone", "bones", "skull", "feather", "quill", "ink", "dice", "card", "cards", "chair", "stool",
  "bench", "sack_small", "pouch", "candle", "rope", "chain", "bucket", "broom", "basket", "loot", "treasure", "map", "weapon", "sword", "axe", "bow",
  "chandelier", "beam", "tarp", "doily", "runner", "adornment", "seating", "rag", "pelt", "fur", "hide", "straw", "glassware", "dish", "cutlery"]);
const OVERLAY_WORDS = new Set(["blanket", "blankets", "pillow", "pillows"]);
const LOW_WORDS = new Set(["table", "desk", "bed", "chest", "counter", "bar", "altar", "sarcophagus", "coffin", "cart", "wagon", "pedestal", "sack",
  "bag", "well", "fountain", "anvil", "workbench", "trough", "tub", "bath", "bathtub", "cauldron", "sofa", "couch", "throne", "bunk", "cot", "crib",
  "drawer", "dresser", "nightstand", "chest_of_drawers", "barricade", "fence", "log", "stump", "hay", "haystack", "pile", "heap", "planter",
  "display", "orrery", "toilet", "sink", "stove", "grave", "tomb", "tombstone", "pew", "sidetable", "lectern", "podium", "sawhorse"]);
const SOLID_WORDS = new Set(["shelf", "shelves", "bookshelf", "bookcase", "cabinet", "wardrobe", "closet", "pillar", "column", "statue", "barrel",
  "keg", "crate", "crates", "box", "stack", "tree", "rock", "boulder", "stalagmite", "stalactite", "furnace", "oven", "fireplace", "forge", "machine",
  "organ", "piano", "clock", "totem", "obelisk", "cage", "rack", "armoire", "locker", "kiln", "still", "tank", "silo", "monolith", "menhir",
  "cupboard", "divider", "support", "chimney"]);
const ROUND_WORDS = new Set(["round", "circle", "circular", "barrel", "keg", "well", "pillar", "column", "tree", "boulder", "rock", "pot", "vase",
  "cauldron", "tub", "stool", "bush", "plant", "shrub", "stump", "fountain", "brazier", "urn", "orb"]);
const LIGHT_WORDS: [RegExp, string][] = [
  [/^(candle|candles|candelabra|candlestick)$/, "candle"],
  [/^(lantern|lamp|chandelier)$/, "lamp"],
  [/^(torch|sconce)$/, "torch"],
  [/^(brazier|campfire|firepit|bonfire|fireplace|forge|furnace|hearth)$/, "brazier"]
];
const NOISE = new Set(["res", "packs", "textures", "texture", "objects", "object", "assets", "asset", "png", "webp", "jpg", "jpeg", "fa", "dd",
  "free", "pack", "the", "and", "with", "of", "a", "an", "top", "down", "topdown", "hd", "sd", "variant", "var", "ver", "copy", "final",
  "core", "settlements", "settlement", "misc", "base"]);

function singular(w: string) {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) return w.slice(0, -1);
  return w;
}

/** Слова пути без размеров, номеров и кодов вариантов (A1, b2). */
export function pathWords(path: string): string[] {
  return path.replace(IMAGE, "").toLowerCase().split(/[\/\\_\-\s.()[\]!&,'+]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/)
    .filter((w) => w && !/^\d+$/.test(w) && !/^[a-z]\d{0,2}$/.test(w) && !/^\d+x\d+$/.test(w) && !NOISE.has(w));
}

/** Footprint из имени в стиле Forgotten Adventures: «Table_Wood_A1_2x1.png» → [2, 1]. */
export function footprintFromName(path: string): [number, number] | undefined {
  const m = [...basename(path).matchAll(/(?:^|[_\-\s(])(\d+(?:[.,]\d+)?)x(\d+(?:[.,]\d+)?)(?=$|[_\-\s).])/gi)].at(-1);
  if (!m) return undefined;
  const w = Number(m[1].replace(",", "."));
  const h = Number(m[2].replace(",", "."));
  return w > 0 && h > 0 && w <= 40 && h <= 40 ? [w, h] : undefined;
}

const quarter = (v: number) => Math.max(0.25, Math.round(v * 4) / 4);

export function classify(path: string, info: ImageInfo, options: { ppc?: number; dungeondraft?: boolean } = {}): Classified | { skip: string } {
  if (!IMAGE.test(path)) return { skip: "не картинка" };
  if (SKIP_PATH.test(path) || pathWords(path).some((w) => SKIP_WORDS.has(w))) return { skip: "превью, иконка или готовая карта" };
  if (options.dungeondraft && DD_SKIP.test(path)) return { skip: "служебная текстура Dungeondraft" };
  const words = pathWords(path);
  const nameWords = pathWords(basename(path));
  const all = new Set(words.flatMap((w) => [w, singular(w)]));
  const has = (set: Set<string>) => [...all].some((w) => set.has(w));
  const ppc = options.ppc ?? (options.dungeondraft ? 256 : undefined);
  let footprint = footprintFromName(path);
  if (!footprint) {
    const p = ppc ?? 200;
    footprint = [quarter(info.width / p), quarter(info.height / p)];
  }
  const tags = [...new Set(words.map(singular))].slice(0, 14);
  const name = (nameWords.length ? nameWords : words).join("-").replace(/[^a-z0-9-]+/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "") || "asset";

  // Размер в имени бывает только у предметов: лестница или колодец во всю клетку тоже бывают без прозрачности.
  if (info.opaque && !footprintFromName(path)) {
    const square = Math.abs(info.width - info.height) <= Math.max(info.width, info.height) * 0.05;
    const dd = options.dungeondraft && /textures\/terrain\//i.test(path);
    if (dd || (TEXTURE_HINT.test(path) && square) || (square && info.width >= 512 && !footprintFromName(path) && TEXTURE_HINT.test(path))) {
      return { kind: "texture", footprint: [1, 1], tags: [...tags, "texture"], name };
    }
    return { skip: "непрозрачная картинка без признаков текстуры (похоже на карту или превью)" };
  }

  const decal = has(DECAL_WORDS) && !has(SOLID_WORDS) && !has(LOW_WORDS);
  if (decal) return { kind: "decal", footprint, tags: [...tags, "decal"], name };

  let profile: WallProfile;
  // Одеяло и подушка кровати — накладки на кровать (составная мебель), сами по себе не мешают ходить.
  // Подушка на подставке-витрине (display pillow) — не накладка, а мебель.
  if (nameWords.some((w) => OVERLAY_WORDS.has(w)) && !all.has("display")) profile = "none";
  else if (has(SOLID_WORDS)) profile = "solid";
  else if (has(LOW_WORDS)) profile = "low";
  else if (has(NONE_WORDS)) profile = "none";
  else profile = footprint[0] * footprint[1] >= 1 ? "low" : "none";
  // Мелочь меньше трёх четвертей клетки не мешает ходить, что бы ни было в названии.
  if (Math.max(...footprint) < 0.75) profile = "none";
  const collision = has(ROUND_WORDS) ? "ellipse" : "rect";
  const light = LIGHT_WORDS.find(([re]) => [...all].some((w) => re.test(w)))?.[1];
  return {
    kind: "prop", footprint, profile, ...(profile !== "none" ? { collision } : {}), ...(light ? { light } : {}),
    tags: [...tags, "prop", profile], name
  };
}

export interface ImportOptions {
  /** Пикселей на клетку в источнике, если размер не написан в имени файла. */
  ppc?: number;
  /** Пикселей на клетку в библиотеке: крупнее не храним. */
  maxPpc?: number;
  name?: string;
  license?: string;
  filter?: RegExp;
  limit?: number;
  dryRun?: boolean;
  /**
   * Не копировать картинки: в библиотеке остаётся только index.json, а рендер читает файлы прямо из папки-источника
   * (например, с другого диска). Только для папки; папку после импорта нельзя переносить.
   */
  link?: boolean;
  log?: (s: string) => void;
}

export interface ImportResult {
  dir: string;
  imported: number;
  skipped: Record<string, number>;
  byKind: Record<string, number>;
  tags: [string, number][];
}

async function imageInfo(input: Buffer | string, cheap: boolean): Promise<ImageInfo> {
  const img = sharp(input, { failOn: "none" });
  const meta = await img.metadata();
  // Размер в имени («_2x1») бывает только у предметов: у такой картинки с альфа-каналом прозрачность не проверяем,
  // иначе пришлось бы раскодировать каждую из сотен тысяч картинок целиком.
  const opaque = !meta.hasAlpha || (!cheap && (await img.stats()).isOpaque);
  return { width: meta.width ?? 0, height: meta.height ?? 0, opaque };
}

/** Устойчивые id: из имени файла (с кодом варианта и размером), при совпадении — с папкой, затем с номером. */
export function assetIds(lib: string, paths: string[]): string[] {
  const clean = (s: string) => s.toLowerCase().replace(IMAGE, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const used = new Set<string>();
  return paths.map((p) => {
    const parts = p.split("/");
    const name = clean(parts.at(-1)!) || "asset";
    const base = `${lib}-${name}`.slice(0, 90).replace(/-+$/, "");
    let id = base;
    if (used.has(id)) id = `${lib}-${clean(parts.at(-2) ?? "")}-${name}`.slice(0, 90).replace(/-+$/, "");
    for (let n = 2; used.has(id); n++) id = `${base.slice(0, 85)}-${n}`;
    used.add(id);
    return id;
  });
}

export async function importLibrary(source: string, id: string, libRoot: string, options: ImportOptions = {}): Promise<ImportResult> {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("id библиотеки — латиница, цифры и дефис");
  const log = options.log ?? (() => {});
  const dir = join(libRoot, "external", id);
  const assetDir = join(dir, "assets");
  const src = openSource(source);
  if (options.link && src.kind !== "folder") throw new Error("--link работает только с распакованной папкой: из архива картинки нужно копировать");
  const dungeondraft = src.kind === "pck" || src.entries.some((e) => /(^|\/)textures\/objects\//.test(e.path));
  const maxPpc = options.maxPpc ?? 200;
  const skipped: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  const tagCount = new Map<string, number>();
  const candidates = src.entries.filter((e) => IMAGE.test(e.path) && (!options.filter || options.filter.test(e.path)));
  const ids = assetIds(id, candidates.map((e) => e.path));
  const results: (AssetMeta | undefined)[] = new Array(candidates.length);
  let imported = 0;
  // Библиотека по ссылке заменяет индекс только в конце: пока идёт повторный импорт, карты работают со старым.
  if (!options.dryRun) {
    if (!options.link) rmSync(assetDir, { recursive: true, force: true });
    mkdirSync(options.link ? dir : assetDir, { recursive: true });
  }
  const work = async (i: number) => {
    const entry = candidates[i];
    const cheap = Boolean(footprintFromName(entry.path));
    let info: ImageInfo;
    try { info = await imageInfo(options.link ? entry.file! : entry.read(), cheap); } catch { skipped["не читается"] = (skipped["не читается"] ?? 0) + 1; return; }
    const c = classify(entry.path, info, { ppc: options.ppc, dungeondraft });
    if ("skip" in c) { skipped[c.skip] = (skipped[c.skip] ?? 0) + 1; return; }
    if (options.limit && imported >= options.limit) return;
    imported++;
    byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
    for (const t of c.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
    if (options.dryRun) return;
    const assetId = ids[i];
    const extra = {
      ...(c.kind !== "texture" ? { footprint: c.footprint } : {}),
      ...(c.profile ? { profile: c.profile } : {}), ...(c.collision ? { collision: c.collision } : {}), ...(c.light ? { light: c.light } : {}),
      tags: c.tags
    };
    if (options.link) {
      const ppc = c.kind === "texture" ? maxPpc : Math.round(info.width / c.footprint[0]);
      results[i] = { id: assetId, kind: c.kind, file: entry.path, width: info.width, height: info.height, ppc, ...extra };
      return;
    }
    const buf = entry.read();
    const srcPpc = info.width / c.footprint[0];
    const ppc = c.kind === "texture" ? Math.min(info.width, 1024) : Math.min(maxPpc, Math.round(srcPpc));
    const width = c.kind === "texture" ? ppc : Math.max(8, Math.round(c.footprint[0] * ppc));
    const height = c.kind === "texture" ? ppc : Math.max(8, Math.round(c.footprint[1] * ppc));
    const file = `${assetId}.webp`;
    await sharp(buf, { failOn: "none" }).resize(width, height, { fit: "fill", kernel: "lanczos3" })
      .webp({ quality: 86, alphaQuality: 100, effort: 4 }).toFile(join(assetDir, file));
    const meta: AssetMeta = {
      id: assetId, kind: c.kind, file, width, height, ppc: c.kind === "texture" ? maxPpc : ppc, ...extra,
      source: { library: id, path: entry.path, srcWidth: info.width, srcHeight: info.height }
    };
    writeFileSync(join(assetDir, `${assetId}.json`), JSON.stringify(meta) + "\n");
  };
  let next = 0;
  let done = 0;
  const step = candidates.length > 20000 ? 10000 : 250;
  const workers = Array.from({ length: options.link ? 8 : 4 }, async () => {
    while (next < candidates.length) {
      await work(next++);
      if (++done % step === 0) log(`  … ${done} из ${candidates.length}`);
    }
  });
  await Promise.all(workers);
  src.close();
  if (!options.dryRun) {
    const metas = results.filter((m): m is AssetMeta => m !== undefined);
    const indexFile = join(dir, "index.json");
    if (options.link) {
      // Одна запись на строку: файл читается целиком один раз и остаётся пригодным для поиска глазами и grep.
      writeFileSync(`${indexFile}.tmp`, `{"version":1,"assets":[\n${metas.map((m) => JSON.stringify(m)).join(",\n")}\n]}\n`);
      renameSync(`${indexFile}.tmp`, indexFile);
      rmSync(assetDir, { recursive: true, force: true });
    } else rmSync(indexFile, { force: true });
    writeFileSync(join(dir, "library.yaml"), stringify({
      id, name: options.name ?? id, source: options.link ? resolve(source) : basename(source),
      license: options.license ?? "уточните лицензию набора", importedAt: new Date().toISOString(),
      ...(options.link ? { root: resolve(source), count: metas.length } : {})
    }));
  }
  return { dir, imported, skipped, byKind, tags: [...tagCount].sort((a, b) => b[1] - a[1]) };
}

export function libraryExists(libRoot: string, id: string) {
  return existsSync(join(libRoot, "external", id, "library.yaml"));
}
