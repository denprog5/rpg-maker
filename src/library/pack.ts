// Стиль-пак: материалы, стены, свет, двери и ассеты единого стиля.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { Cover, FurnitureSet, WallProfile } from "../spec/schema.ts";

export const ASSET_KINDS = ["prop", "texture", "wall", "decal"] as const;

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const LightPreset = z.object({
  dim: z.number().positive(),
  bright: z.number().min(0),
  color: Hex,
  alpha: z.number().min(0).max(1).default(0.4),
  luminosity: z.number().min(-1).max(1).default(0.5),
  animation: z.object({
    type: z.string(),
    speed: z.number().int().min(0).max(10).default(5),
    intensity: z.number().int().min(0).max(10).default(5)
  }).optional(),
  /** Сила запечённого свечения на фоне, 0 — без свечения. */
  glow: z.number().min(0).max(1).default(0.15),
  glowRadius: z.number().positive().default(2.2)
});
export type LightPreset = z.infer<typeof LightPreset>;

export const Material = z.object({
  texture: z.string(),
  tileCells: z.number().positive().default(4),
  brightness: z.number().positive().default(1),
  saturation: z.number().min(0).default(1),
  tint: Hex.optional(),
  tintStrength: z.number().min(0).max(1).default(0.25),
  /** Направленная фактура (доски) нельзя вращать на 90°. */
  directional: z.boolean().default(false)
});
export type Material = z.infer<typeof Material>;

export const WallStyle = z.object({
  texture: z.string(),
  brightness: z.number().positive().default(1),
  /** Толщина в долях клетки: внутрь комнаты, наружу, перегородка. */
  inner: z.number().min(0).max(0.3).default(0.12),
  outer: z.number().min(0).max(1).default(0.36),
  partition: z.number().min(0.05).max(0.4).default(0.15),
  /** Столбы на углах, развилках, концах стен и у косяков: сторона квадрата в клетках, 0 — без столбов. */
  post: z.number().min(0).max(0.8).default(0),
  /** Дополнительный столб каждые N клеток прямой стены, 0 — только на узлах. */
  postEvery: z.number().int().min(0).default(0),
  postBrightness: z.number().positive().default(1.12)
});
export type WallStyle = z.infer<typeof WallStyle>;

export const DoorPreset = z.object({
  texture: z.string(),
  animation: z.enum(["swing", "slide", "ascend", "descend", "swivel"]).default("swing"),
  double: z.boolean().default(false),
  sound: z.string().optional()
});

/** Тип помещения для автомебели; asset — id или "#тег". */
export const ThemeSpec = z.object({
  names: z.array(z.string()).default([]),
  floor: z.string(),
  light: z.string().optional(),
  furniture: z.array(z.object({
    asset: z.string(),
    count: z.tuple([z.number().int().min(0), z.number().int().min(0)]),
    place: z.enum(["wall", "center", "corner"])
  })).default([]),
  scatter: z.array(z.string()).default([])
});

export const GenEntry = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(ASSET_KINDS),
  prompt: z.string(),
  footprint: z.tuple([z.number().positive(), z.number().positive()]).optional(),
  profile: WallProfile.optional(),
  /** Укрытие по 5e; по умолчанию выводится из profile. */
  cover: Cover.optional(),
  /** Трудная местность (обломки, кусты): проходимо, шаг вдвое дороже. */
  difficult: z.boolean().optional(),
  collision: z.union([z.enum(["rect", "ellipse"]), z.object({ poly: z.array(z.tuple([z.number(), z.number()])) })]).optional(),
  inset: z.number().min(0).max(0.4).optional(),
  light: z.string().optional(),
  tags: z.array(z.string()).default([]),
  /** Предметы с одинаковым sheet генерируются одним листом 2 × 2; мелочь попадает в листы сама, "none" — запретить. */
  sheet: z.string().optional(),
  /**
   * Эксклюзив: ассет делается под эти карты. В выборки по тегам, автомебель и палитру других карт он не попадает,
   * а прямое использование в чужой карте даёт предупреждение.
   */
  maps: z.array(z.string()).optional(),
  /**
   * Примеры для генерации: id ассетов пака или библиотек либо пути от папки пака. Передаются Codex вместе с промптом.
   * Ассет по примеру из библиотеки помечается как производный от неё и наследует её лицензию.
   */
  references: z.array(z.string()).default([])
});
export type GenEntry = z.infer<typeof GenEntry>;

export const PackSpec = z.object({
  id: z.string(),
  name: z.string(),
  /** Пак-родитель: жанр меняет облик (полы, стены, свет, стиль, звук), остальное наследует (loadPack сливает). */
  extends: z.string().optional(),
  /** Пикселей на клетку в хранимых ассетах. */
  ppc: z.number().int().positive().default(200),
  light: z.object({
    /** Направление на источник света в градусах экрана (225 — сверху слева). */
    angle: z.number().default(225),
    shadowOffset: z.number().min(0).default(0.08),
    shadowBlur: z.number().min(0).default(0.1),
    shadowOpacity: z.number().min(0).max(1).default(0.55)
  }).default({ angle: 225, shadowOffset: 0.08, shadowBlur: 0.1, shadowOpacity: 0.55 }),
  grade: z.object({
    brightness: z.number().positive().default(1),
    saturation: z.number().min(0).default(1),
    gamma: z.number().positive().default(1),
    tint: Hex.optional(),
    tintStrength: z.number().min(0).max(1).default(0),
    vignette: z.number().min(0).max(1).default(0.25)
  }).default({ brightness: 1, saturation: 1, gamma: 1, tintStrength: 0, vignette: 0.25 }),
  void: z.object({ texture: z.string(), brightness: z.number().positive().default(0.45), tileCells: z.number().positive().default(6) }),
  /** Тёмная обводка «тушью» вокруг стен и предметов, в долях клетки; объединяет ассеты разного происхождения. */
  ink: z.object({
    walls: z.number().min(0).max(0.2).default(0),
    props: z.number().min(0).max(0.1).default(0),
    color: Hex.default("#0d0b09"),
    opacity: z.number().min(0).max(1).default(0.85)
  }).default({ walls: 0, props: 0, color: "#0d0b09", opacity: 0.85 }),
  /** Подключённые библиотеки готовых ассетов: library/external/<id>/ или library/<id>/. */
  libraries: z.array(z.string()).default([]),
  /**
   * Замены ассетов пака библиотечными: id ассета пака → id или "#тег+тег" из библиотеки.
   * Действует, пока своего ассета нет: такой ассет не генерируется, а карты и темы с ним работают как раньше.
   */
  aliases: z.record(z.string(), z.string()).default({}),
  /** Наборы мебели: функциональные группы предметов (кровать с тумбочками, стол со стульями), ставятся на карту через groups. */
  sets: z.record(z.string(), FurnitureSet).default({}),
  /** Свои типы помещений для автомебели (дополняют и переопределяют встроенные crypt, tavern …). */
  themes: z.record(z.string(), ThemeSpec).default({}),
  /**
   * Звук комнат по умолчанию: theme или тег function комнаты → петля. Путь в Data Foundry (звуки с понятной
   * лицензией кладёт владелец), комната может заменить его своим sound или выключить: sound: none.
   */
  sounds: z.record(z.string(), z.object({ src: z.string(), volume: z.number().min(0).max(1).default(0.35) })).default({}),
  materials: z.record(z.string(), Material),
  walls: z.record(z.string(), WallStyle),
  defaultWall: z.string(),
  lights: z.record(z.string(), LightPreset),
  doors: z.record(z.string(), DoorPreset),
  defaultDoor: z.string(),
  style: z.object({
    prompt: z.string(),
    avoid: z.string().default(""),
    references: z.array(z.string()).default([])
  }),
  generate: z.array(GenEntry).default([])
});
export type PackSpec = z.infer<typeof PackSpec>;

export const AssetMeta = z.object({
  id: z.string(),
  kind: z.enum(ASSET_KINDS),
  file: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  ppc: z.number().positive(),
  footprint: z.tuple([z.number().positive(), z.number().positive()]).optional(),
  profile: WallProfile.optional(),
  cover: Cover.optional(),
  difficult: z.boolean().optional(),
  collision: GenEntry.shape.collision.optional(),
  inset: z.number().min(0).max(0.4).optional(),
  light: z.string().optional(),
  tags: z.array(z.string()).default([]),
  prompt: z.string().optional(),
  source: z.record(z.string(), z.any()).optional(),
  qa: z.record(z.string(), z.any()).optional()
});
export type AssetMeta = z.infer<typeof AssetMeta>;

export interface Pack {
  spec: PackSpec;
  dir: string;
  /** Ассеты пака и подключённых библиотек; собственные ассеты пака важнее одноимённых библиотечных. */
  assets: Map<string, AssetMeta>;
  /** Собственные ассеты пака (без библиотек): для списков, QA и листа-превью. */
  own: Map<string, AssetMeta>;
  /** Ассеты, взятые из библиотек по aliases: id пака → id библиотечного ассета. */
  aliased: Map<string, string>;
  /** Из какой библиотеки ассет (для замен — библиотека исходного ассета). */
  libraryOf: Map<string, string>;
  /** Эксклюзивы пака: id → карты, для которых он сделан. */
  exclusive: Map<string, string[]>;
  assetPath(id: string): string;
  /** Готовые ассеты (и запланированные записи generate), у которых есть все теги; эксклюзивы — только для своей карты. */
  withTags(tags: string[], kind?: AssetMeta["kind"], mapId?: string): string[];
}

export const LibrarySpec = z.object({
  id: z.string(),
  name: z.string(),
  source: z.string().optional(),
  license: z.string().optional(),
  importedAt: z.string().optional(),
  /** Для библиотеки по ссылке: папка с картинками, пути в index.json считаются от неё. */
  root: z.string().optional(),
  count: z.number().optional()
});
export type LibrarySpec = z.infer<typeof LibrarySpec>;

export function libraryRoot(root = process.cwd()): string {
  return resolve(root, "library");
}

/**
 * Пак-жанр поверх другого (extends): словари (материалы, стены, свет, двери, наборы, темы, звуки, замены) и разделы
 * облика сливаются по ключам, generate — по id, библиотеки складываются. Ассеты родителя видны наследнику.
 */
export function mergePackRaw(parent: Record<string, any>, child: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...parent, ...child };
  for (const k of ["materials", "walls", "lights", "doors", "sets", "themes", "sounds", "aliases", "light", "grade", "void", "ink", "style"]) {
    if (parent[k] || child[k]) out[k] = { ...(parent[k] ?? {}), ...(child[k] ?? {}) };
  }
  const own = new Set((child.generate ?? []).map((e: { id: string }) => e.id));
  out.generate = [...(parent.generate ?? []).filter((e: { id: string }) => !own.has(e.id)), ...(child.generate ?? [])];
  out.libraries = [...new Set([...(parent.libraries ?? []), ...(child.libraries ?? [])])];
  return out;
}

function readPackRaw(libRoot: string, id: string, depth = 0): Record<string, any> {
  const dir = join(libRoot, id);
  const file = join(dir, "pack.yaml");
  if (!existsSync(file)) throw new Error(`Стиль-пак не найден: ${file}`);
  let raw = parseYaml(readFileSync(file, "utf8")) ?? {};
  if (raw.extends) {
    if (depth > 3) throw new Error(`Слишком длинная цепочка extends у пака ${id}`);
    raw = { ...mergePackRaw(readPackRaw(libRoot, raw.extends, depth + 1), raw), id: raw.id, name: raw.name, extends: raw.extends };
  }
  return raw;
}

/** Папки пака и его родителей по extends: [сам, родитель, …]. От них зависят сборка карты и кэши пака. */
export function packChain(dir: string): string[] {
  const out = [dir];
  for (let d = dir; out.length <= 4;) {
    const file = join(d, "pack.yaml");
    const parent = existsSync(file) ? (parseYaml(readFileSync(file, "utf8")) ?? {}).extends : undefined;
    if (!parent) break;
    d = resolve(d, "..", String(parent));
    if (out.includes(d)) break;
    out.push(d);
  }
  return out;
}

export function loadPack(id: string, root = process.cwd()): Pack {
  const dir = join(libraryRoot(root), id);
  const raw = readPackRaw(libraryRoot(root), id);
  // pack.local.yaml (вне Git) дополняет пак ассетами личных карт: generate и aliases.
  const localFile = join(dir, "pack.local.yaml");
  if (existsSync(localFile)) {
    const local = parseYaml(readFileSync(localFile, "utf8")) ?? {};
    if (Array.isArray(local.generate)) raw.generate = [...(raw.generate ?? []), ...local.generate];
    if (local.aliases) raw.aliases = { ...(raw.aliases ?? {}), ...local.aliases };
  }
  const spec = PackSpec.parse(raw);
  return packFromSpec(spec, dir);
}

/** Папка библиотеки: сначала library/external/<id> (сторонние наборы вне Git), затем library/<id>. */
export function libraryDir(libRoot: string, id: string): string | undefined {
  for (const d of [join(libRoot, "external", id), join(libRoot, id)]) if (existsSync(join(d, "library.yaml"))) return d;
  return undefined;
}

function readAssetDir(assetDir: string, into: Map<string, AssetMeta>, files: Map<string, string>, overwrite: boolean) {
  if (!existsSync(assetDir)) return;
  for (const name of readdirSync(assetDir)) {
    if (!name.endsWith(".json")) continue;
    const meta = AssetMeta.parse(JSON.parse(readFileSync(join(assetDir, name), "utf8")));
    if (!overwrite && into.has(meta.id)) continue;
    into.set(meta.id, meta);
    files.set(meta.id, join(assetDir, meta.file));
  }
}

export interface LibraryAssets {
  dir: string;
  spec: LibrarySpec;
  metas: AssetMeta[];
  pathOf(meta: AssetMeta): string;
}

const libraryCache = new Map<string, { stamp: string; lib: LibraryAssets }>();

/**
 * Ассеты библиотеки. Скопированная библиотека хранит картинки и JSON в assets/, библиотека по ссылке —
 * один index.json, а картинки берёт из папки root (например, с другого диска). Индекс кэшируется до его изменения.
 */
export function readLibraryAssets(dir: string): LibraryAssets {
  const spec = LibrarySpec.parse(parseYaml(readFileSync(join(dir, "library.yaml"), "utf8")));
  const indexFile = join(dir, "index.json");
  if (existsSync(indexFile)) {
    const st = statSync(indexFile);
    const stamp = `${st.size}:${st.mtimeMs}:${spec.root}`;
    const cached = libraryCache.get(dir);
    if (cached?.stamp === stamp) return cached.lib;
    if (!spec.root) throw new Error(`В ${join(dir, "library.yaml")} нет root — папки с картинками библиотеки`);
    // Индекс пишет rpgm lib import, поэтому строгая проверка схемы для каждой из сотен тысяч записей не нужна.
    const metas = (JSON.parse(readFileSync(indexFile, "utf8")).assets as AssetMeta[]).map((m) => ({ ...m, tags: m.tags ?? [] }));
    const root = spec.root;
    const lib: LibraryAssets = { dir, spec, metas, pathOf: (m) => resolve(root, m.file) };
    libraryCache.set(dir, { stamp, lib });
    return lib;
  }
  const assetDir = join(dir, "assets");
  const metas = existsSync(assetDir)
    ? readdirSync(assetDir).filter((n) => n.endsWith(".json")).map((n) => AssetMeta.parse(JSON.parse(readFileSync(join(assetDir, n), "utf8"))))
    : [];
  return { dir, spec, metas, pathOf: (m) => join(assetDir, m.file) };
}

export function packFromSpec(spec: PackSpec, dir: string): Pack {
  const assets = new Map<string, AssetMeta>();
  const files = new Map<string, string>();
  readAssetDir(join(dir, "assets"), assets, files, true);
  // Пак-жанр видит ассеты родителя (и его родителя): свои важнее.
  for (const parentDir of spec.extends ? packChain(dir).slice(1) : []) readAssetDir(join(parentDir, "assets"), assets, files, false);
  const own = new Map(assets);
  const libraryOf = new Map<string, string>();
  for (const lib of spec.libraries) {
    const libDir = libraryDir(resolve(dir, ".."), lib);
    if (!libDir) throw new Error(`Библиотека «${lib}» из pack.yaml не найдена: импортируйте её командой rpgm lib import <источник> ${lib}`);
    const { metas, pathOf } = readLibraryAssets(libDir);
    for (const m of metas) {
      if (assets.has(m.id)) continue;
      assets.set(m.id, m);
      files.set(m.id, pathOf(m));
      libraryOf.set(m.id, lib);
    }
  }
  const exclusive = new Map(spec.generate.filter((e) => e.maps?.length).map((e) => [e.id, e.maps!]));
  const visible = (id: string, mapId?: string) => !exclusive.has(id) || Boolean(mapId && exclusive.get(id)!.includes(mapId));
  const aliased = new Map<string, string>();
  let tagIndex: Map<string, Set<string>> | undefined;
  const index = () => {
    if (tagIndex) return tagIndex;
    tagIndex = new Map();
    const add = (id: string, tags: string[]) => {
      for (const t of tags) {
        let set = tagIndex!.get(t);
        if (!set) tagIndex!.set(t, set = new Set());
        set.add(id);
      }
    };
    for (const m of assets.values()) add(m.id, [...m.tags, m.id]);
    for (const e of spec.generate) if (!assets.has(e.id)) add(e.id, [...e.tags, e.id]);
    return tagIndex;
  };
  const withTagsIn = (tags: string[]) => {
    const sets = tags.map((t) => index().get(t.toLowerCase()) ?? new Set<string>());
    if (!sets.length) return [];
    const [first, ...rest] = sets;
    return [...first].filter((id) => rest.every((s) => s.has(id))).sort();
  };
  // Замены: пока своего ассета нет, id пака указывает на библиотечный (для "#тега" — первый подходящий,
  // предпочтительно того же размера, что в записи generate).
  for (const [id, ref] of Object.entries(spec.aliases)) {
    if (own.has(id)) continue;
    const want = spec.generate.find((e) => e.id === id);
    let target = ref;
    if (ref.startsWith("#")) {
      const found = withTagsIn(ref.slice(1).split("+").filter(Boolean)).filter((x) => x !== id && !spec.aliases[x]);
      target = found.find((x) => sameSize(assets.get(x)?.footprint, want?.footprint)) ?? found[0] ?? ref;
    }
    const meta = assets.get(target);
    if (!meta || target === id) continue;
    // Размер — от библиотечной картинки (у готовых наборов он в реальном масштабе), а роль в игре
    // (профиль, коллизия, свет) — из записи generate, под которую размечены карты.
    assets.set(id, {
      ...meta, id,
      ...(want ? { kind: want.kind, profile: want.profile ?? meta.profile, collision: want.collision, light: want.light ?? meta.light, inset: want.inset ?? meta.inset } : {}),
      tags: [...new Set([...(want?.tags ?? []), ...meta.tags, id])], source: { ...meta.source, alias: target }
    });
    files.set(id, files.get(target)!);
    aliased.set(id, target);
    if (libraryOf.has(target)) libraryOf.set(id, libraryOf.get(target)!);
  }
  return {
    spec,
    dir,
    assets,
    own,
    aliased,
    libraryOf,
    exclusive,
    assetPath: (assetId: string) => {
      // Свой ассет — из files: у пака-жанра часть «своих» лежит в папке родителя.
      const file = files.get(assetId) ?? (own.get(assetId) ? join(dir, "assets", own.get(assetId)!.file) : undefined);
      if (!file) throw new Error(`Ассет ${assetId} не найден в паке ${spec.id}`);
      return file;
    },
    withTags: (tags: string[], kind?: AssetMeta["kind"], mapId?: string) => withTagsIn(tags)
      .filter((id) => visible(id, mapId))
      .filter((id) => !kind || (assets.get(id)?.kind ?? spec.generate.find((e) => e.id === id)?.kind) === kind)
  };
}

function sameSize(a?: [number, number], b?: [number, number]) {
  return Boolean(a && b && ((a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0])));
}

/**
 * Ссылка на ассет в мебели и scatter: id или "#тег" (несколько тегов — "#table+round").
 * Для тега возвращает все подходящие id; пустой список — ничего не найдено.
 */
export function expandAssetRef(pack: Pack, ref: string, kind?: AssetMeta["kind"], mapId?: string): string[] {
  if (!ref.startsWith("#")) return [ref];
  return pack.withTags(ref.slice(1).split("+").filter(Boolean), kind, mapId);
}

export type AssetOrigin = "generated" | "ingested" | "library" | "planned" | "missing";

export interface AssetSource {
  origin: AssetOrigin;
  /** Библиотека, из которой взят ассет. */
  library?: string;
  /** Карты, под которые сделан эксклюзив. */
  maps?: string[];
  /** Библиотеки, ассеты которых были примерами при генерации: их лицензия распространяется и на результат. */
  derivedFrom?: string[];
  /** Когда свой ассет создан (сгенерирован или принят), ISO-время: для сортировки «новые сверху». */
  created?: string;
}

/** Откуда ассет: сгенерирован или принят в пак, взят из библиотеки, только запланирован. */
export function assetSource(pack: Pack, id: string): AssetSource {
  const maps = pack.exclusive.get(id);
  const extra = maps ? { maps } : {};
  const library = pack.libraryOf.get(id);
  if (library) return { origin: "library", library, ...extra };
  const meta = pack.own.get(id);
  if (meta) {
    const source = meta.source as { derivedFrom?: string[]; generator?: string; processedAt?: string } | undefined;
    const derived = source?.derivedFrom;
    let created = source?.processedAt;
    if (!created) {
      try { created = statSync(pack.assetPath(id)).mtime.toISOString(); } catch { /* файла нет — без даты */ }
    }
    return {
      origin: source?.generator === "codex-image" ? "generated" : "ingested", ...extra,
      ...(derived?.length ? { derivedFrom: derived } : {}), ...(created ? { created } : {})
    };
  }
  if (pack.spec.generate.some((e) => e.id === id)) return { origin: "planned", ...extra };
  return { origin: "missing" };
}

/** Метаданные ассета; для ещё не созданного ассета — из записи generate (footprint, профиль, свет). */
export function lookupAsset(pack: Pack, id: string): AssetMeta | undefined {
  const meta = pack.assets.get(id);
  if (meta) return meta;
  const entry = pack.spec.generate.find((e) => e.id === id);
  if (!entry) return undefined;
  return {
    id, kind: entry.kind, file: "", width: 0, height: 0, ppc: pack.spec.ppc,
    footprint: entry.footprint, profile: entry.profile, cover: entry.cover, difficult: entry.difficult, collision: entry.collision, inset: entry.inset,
    light: entry.light, tags: entry.tags, prompt: entry.prompt, qa: { planned: true }
  };
}

export function isPlanned(meta: AssetMeta | undefined): boolean {
  return Boolean(meta && !meta.file);
}

export function packJsonSchema(): unknown {
  return z.toJSONSchema(PackSpec, { io: "input", unrepresentable: "any" });
}

export function listPacks(root = process.cwd()): string[] {
  const dir = libraryRoot(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => existsSync(join(dir, name, "pack.yaml")));
}
