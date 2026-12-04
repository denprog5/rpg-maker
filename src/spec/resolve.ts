// Превращает MapSpec в разрешённую модель: клетки, рёбра стен, проёмы, предметы, свет.
import { applyOverland } from "../overland/overland.ts";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { expandAssetRef, isPlanned, lookupAsset, type AssetMeta, type LightPreset, type Pack } from "../library/pack.ts";
import { IssueList } from "../validate/issues.ts";
import {
  edgeCells, edgeKey, parseEdge, pointInPolygon, rectCells, segmentEdges, type Pt
} from "../geometry/grid.ts";
import {
  MapSpec, type AreaSpec, type BuildingSpec, type Cover, type HazardSpec, type LevelSpec, type LootSpec, type MapStateSpec,
  type MechanismSpec, type OpeningSpec, type PortalSpec, type PropSpec, type PuzzleSpec, type RoofSpec, type SlotSpec, type SoundSpec,
  type StairSpec, type TeleportSpec, type TileSpec, type TrapSpec, type WallProfile
} from "./schema.ts";
import { scaleTrap } from "../../foundry-module/rpg-maker-bridge/scripts/rules.mjs";

export type EdgeKind = "wall" | "door" | "secret" | "window" | "arch" | "open" | "border";

export interface EdgeInfo {
  key: string;
  kind: EdgeKind;
  profile: WallProfile;
  role: "perimeter" | "partition" | "extra";
  /** Для периметра: -1 — пол сверху/слева, 1 — снизу/справа. 0 — пол с обеих сторон. */
  floorSide: -1 | 0 | 1;
  areas: [number, number];
  style: string;
  opening?: number;
}

export interface ResolvedArea {
  index: number;
  spec: AreaSpec;
  cells: number[];
  bbox: [number, number, number, number];
}

export interface ResolvedOpening {
  index: number;
  id: string;
  spec: OpeningSpec;
  edges: string[];
  o: "h" | "v";
  a: Pt;
  b: Pt;
  length: number;
}

export interface ResolvedProp {
  index: number;
  id: string;
  spec: PropSpec;
  meta?: AssetMeta;
  /** Размер до поворота, в клетках. */
  size: [number, number];
  rot: number;
  /** Повернутая рамка в клетках: x, y, w, h. */
  box: [number, number, number, number];
  center: Pt;
  /** Контур коллизии в клетках. */
  poly: Pt[];
  profile: WallProfile;
  /** Укрытие по 5e, которое даёт предмет. */
  cover: Cover;
  /** Проходим, но шаг по нему вдвое дороже. */
  difficult: boolean;
  blocks: number[];
}

export const COVER_RANK: Record<Cover, number> = { none: 0, half: 1, threeQuarters: 2, total: 3 };
export const COVER_LABEL: Record<Cover, string> = { none: "нет", half: "½ (+2 КД)", threeQuarters: "¾ (+5 КД)", total: "полное" };

/** Укрытие по умолчанию для профиля коллизии. */
/** Сколько единичных рёбер сплошной стены продолжают проём за концом `from` (в сторону от второго конца). */
export function wallRunBeyond(level: Pick<ResolvedLevel, "edges">, opening: Pick<ResolvedOpening, "a" | "b">, from: "a" | "b"): number {
  const [p, q] = from === "a" ? [opening.a, opening.b] : [opening.b, opening.a];
  const dx = Math.sign(p[0] - q[0]);
  const dy = Math.sign(p[1] - q[1]);
  let [x, y] = p;
  let run = 0;
  for (let i = 0; i < 256; i++) {
    const key = dx !== 0 ? `h${dx > 0 ? x : x - 1},${y}` : `v${x},${dy > 0 ? y : y - 1}`;
    const e = level.edges.get(key);
    if (!e || !((e.kind === "wall" && (e.profile === "solid" || e.profile === "limited")) || e.kind === "window")) break;
    run++;
    x += dx;
    y += dy;
  }
  return run;
}

/**
 * Куда уезжает плита потайной двери (анимация slide в Foundry): direction 1 — к концу A, −1 — к B.
 * strength < 1 — стены с обеих сторон короче проёма, плита откроет его не целиком.
 */
export function secretSlide(level: Pick<ResolvedLevel, "edges">, opening: Pick<ResolvedOpening, "a" | "b" | "length">) {
  const runA = wallRunBeyond(level, opening, "a");
  const runB = wallRunBeyond(level, opening, "b");
  if (runA >= opening.length) return { direction: 1 as const, strength: 1, full: true };
  if (runB >= opening.length) return { direction: -1 as const, strength: 1, full: true };
  return runA >= runB
    ? { direction: 1 as const, strength: Math.round((runA / opening.length) * 100) / 100, full: false }
    : { direction: -1 as const, strength: Math.round((runB / opening.length) * 100) / 100, full: false };
}

export function coverOfProfile(profile: WallProfile): Cover {
  switch (profile) {
    case "solid": return "total";
    case "limited":
    case "window": return "threeQuarters";
    case "low": return "half";
    default: return "none";
  }
}

export interface ResolvedLight {
  id: string;
  at: Pt;
  preset: string;
  config: LightPreset;
  source: "spec" | "prop";
  /** Погашен с начала: зажжёт механизм или состояние карты. */
  off?: boolean;
}

export interface ResolvedDecal {
  asset: string;
  meta?: AssetMeta;
  at: Pt;
  size: [number, number];
  rot: number;
  opacity: number;
  /** floor — декаль под мебелью; props — мелкий предмет с тенью и обводкой. */
  layer: "floor" | "props";
}

export interface ResolvedLevel {
  index: number;
  spec: LevelSpec;
  id: string;
  cols: number;
  rows: number;
  areaAt: Int32Array;
  areas: ResolvedArea[];
  edges: Map<string, EdgeInfo>;
  openings: ResolvedOpening[];
  props: ResolvedProp[];
  lights: ResolvedLight[];
  decals: ResolvedDecal[];
  blocked: Uint8Array;
  entrance: string[];
  exit: string[];
  puzzles: PuzzleSpec[];
  traps: TrapSpec[];
  teleports: TeleportSpec[];
  loot: LootSpec[];
  portals: PortalSpec[];
  mechanisms: MechanismSpec[];
  hazards: HazardSpec[];
  slots: SlotSpec[];
  tiles: TileSpec[];
  /** Крыши этажа: roofs[] и короткая запись roof у площадей. */
  roofs: RoofSpec[];
  sounds: SoundSpec[];
  buildings: BuildingSpec[];
}

export interface ResolvedMap {
  spec: MapSpec;
  pack: Pack;
  cell: number;
  cols: number;
  rows: number;
  widthPx: number;
  heightPx: number;
  levels: ResolvedLevel[];
  issues: IssueList;
  /** Уровень группы, по которому сборка считает числа тяжести (середина partyLevel, иначе 3). */
  refLevel: number;
  stairs: StairSpec[];
  /** Состояния карты, включая day и night из ambience. */
  states: MapStateSpec[];
}

/** Уровень группы для чисел тяжести при сборке: середина диапазона partyLevel. */
export function referenceLevel(spec: Pick<MapSpec, "partyLevel">): number {
  const [lo, hi] = spec.partyLevel ?? [3, 3];
  return Math.round((lo + hi) / 2);
}

/** Ловушка с тяжестью получает числа по уровню группы; явные save, attack и damage без тяжести не трогаются. */
export function scaleTrapSpec(trap: TrapSpec, level: number): TrapSpec {
  if (!trap.severity) return trap;
  const base = trap.save || trap.attack ? trap : { ...trap, save: { ability: "dex" as const, dc: 10 } };
  const n = scaleTrap(base, level);
  return { ...base, ...(n.save ? { save: n.save as TrapSpec["save"], attack: undefined } : {}), ...(n.attack ? { attack: n.attack } : {}), ...(n.damage ? { damage: n.damage } : {}) };
}

/** day и night из ambience — обычные состояния карты из одной группы «time». */
export function ambienceStates(spec: MapSpec): MapStateSpec[] {
  const amb = spec.ambience;
  if (!amb) return [];
  const out: MapStateSpec[] = [];
  const allSounds = new Set([...(amb.day?.sounds ?? []), ...(amb.night?.sounds ?? [])]);
  const allLights = new Set([...(amb.day?.lights ?? []), ...(amb.night?.lights ?? [])]);
  for (const time of ["day", "night"] as const) {
    const t = amb[time];
    if (!t) continue;
    const effects = [
      ...[...allSounds].map((id) => ({ sound: id, set: t.sounds.includes(id) ? "on" : "off" })),
      ...[...allLights].map((id) => ({ light: id, set: t.lights.includes(id) ? "on" : "off" }))
    ];
    out.push({ id: time, name: time === "day" ? "День" : "Ночь", initial: amb.start === time, effects, darkness: t.darkness, weather: t.weather, group: "time" });
  }
  return out;
}

export const MOVE_BLOCKING: ReadonlySet<WallProfile> = new Set(["solid", "low", "limited", "window"]);

/**
 * Текст с запятой без кавычек внутри { … } YAML режет на ключи: `label: Батон, колбаса` даёт label «Батон»
 * и пустой ключ «колбаса», а схема молча отбрасывает лишнее. Такие ключи ищем до проверки схемы.
 */
export function splitScalars(raw: unknown, path = ""): string[] {
  const out: string[] = [];
  if (Array.isArray(raw)) raw.forEach((v, i) => out.push(...splitScalars(v, `${path}[${i}]`)));
  else if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (v === null && !/^[A-Za-z_][\w-]*$/.test(k)) out.push(`${path || "(корень)"}: «${k}»`);
      else out.push(...splitScalars(v, path ? `${path}.${k}` : k));
    }
  }
  return out;
}

export function loadSpecFile(path: string): MapSpec {
  const raw = parseYaml(readFileSync(path, "utf8"));
  const split = splitScalars(raw);
  if (split.length) {
    throw new Error(`В ${path} текст с запятой не в кавычках разрезан на части — возьмите значение в кавычки "…":\n${split.slice(0, 10).map((s) => `  ${s}`).join("\n")}`);
  }
  const result = MapSpec.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join(".") || "(корень)"}: ${i.message}`);
    throw new Error(`MapSpec ${path} не прошёл схему:\n${lines.join("\n")}`);
  }
  return result.data;
}

export function resolveMap(input: MapSpec, pack: Pack): ResolvedMap {
  // Глобальная карта: места → переходы группы и скрытые значки, сетка из гексов.
  const spec = applyOverland(input);
  const issues = new IssueList(spec.waivers);
  const { cols, rows, cell } = spec.grid;
  const levels = spec.levels.map((level, index) => resolveLevel(spec, level, index, pack, issues));
  const used = new Set<string>([pack.spec.void.texture]);
  for (const level of spec.levels) {
    for (const area of level.areas) {
      const m = pack.spec.materials[area.floor];
      if (m) used.add(m.texture);
      const wall = pack.spec.walls[area.wall ?? pack.spec.defaultWall];
      if (wall) used.add(wall.texture);
    }
    for (const p of level.props) used.add(p.asset);
    for (const d of level.decals) used.add(d.asset);
    for (const s of level.scatter) {
      for (const ref of s.assets) {
        const ids = expandAssetRef(pack, ref, undefined, spec.id);
        if (!ids.length) issues.warn("A1", `Правило scatter: по «${ref}» в паке и библиотеках ничего не нашлось`, { level: level.id });
        else if (!ref.startsWith("#")) used.add(ref);
        else if (ids.every((id) => isPlanned(lookupAsset(pack, id)))) used.add(ids[0]);
      }
    }
  }
  const foreign = [...used].filter((id) => pack.exclusive.has(id) && !pack.exclusive.get(id)!.includes(spec.id));
  for (const id of foreign) issues.warn("A1", `Ассет ${id} сделан эксклюзивно для карт: ${pack.exclusive.get(id)!.join(", ")}. Добавьте эту карту в его maps или возьмите другой`);
  const planned = [...used].filter((id) => isPlanned(lookupAsset(pack, id)));
  if (planned.length) issues.warn("A1", `Ещё не созданы ассеты (на фоне будут заглушки): ${planned.join(", ")}. Создать: rpgm asset gen ${pack.spec.id} --missing`);
  const refLevel = referenceLevel(spec);
  for (const level of levels) level.traps = level.traps.map((t) => scaleTrapSpec(t, refLevel));
  const own = new Set(spec.states.map((s) => s.id));
  const states = [...spec.states, ...ambienceStates(spec).filter((s) => !own.has(s.id))];
  return { spec, pack, cell, cols, rows, widthPx: cols * cell, heightPx: rows * cell, levels, issues, refLevel, stairs: spec.stairs, states };
}

function resolveLevel(map: MapSpec, spec: LevelSpec, index: number, pack: Pack, issues: IssueList): ResolvedLevel {
  const { cols, rows } = map.grid;
  const where = { level: spec.id };
  const areaAt = new Int32Array(cols * rows).fill(-1);
  const areas: ResolvedArea[] = [];
  const areaIndex = new Map<string, number>();

  spec.areas.forEach((areaSpec, i) => {
    if (areaIndex.has(areaSpec.id)) issues.error("X1", `Повторяется id площади «${areaSpec.id}»`, where);
    areaIndex.set(areaSpec.id, i);
    const rects = areaSpec.rects ?? (areaSpec.rect ? [areaSpec.rect] : []);
    const cells: number[] = [];
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const rect of rects) {
      rectCells(rect, (x, y) => {
        if (x < 0 || y < 0 || x >= cols || y >= rows) {
          issues.error("G1", `Площадь «${areaSpec.id}» выходит за сетку в клетке ${x},${y}`, { ...where, at: [x, y] });
          return;
        }
        const c = y * cols + x;
        if (areaAt[c] === i) return;
        if (areaAt[c] >= 0) {
          issues.error("X2", `Площади «${spec.areas[areaAt[c]].id}» и «${areaSpec.id}» пересекаются в клетке ${x},${y}`, { ...where, at: [x, y] });
          return;
        }
        areaAt[c] = i;
        cells.push(c);
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + 1); maxY = Math.max(maxY, y + 1);
      });
    }
    if (!pack.spec.materials[areaSpec.floor] && (map.scale === "tactical" || map.scale === "settlement")) issues.error("A1", `Материал пола «${areaSpec.floor}» нет в паке ${pack.spec.id}`, where);
    if (areaSpec.wall && !pack.spec.walls[areaSpec.wall]) issues.error("A1", `Стиль стены «${areaSpec.wall}» нет в паке`, where);
    areas.push({ index: i, spec: areaSpec, cells, bbox: [minX, minY, maxX - minX, maxY - minY] });
  });

  const openPairs = new Set<string>();
  for (const area of spec.areas) {
    for (const other of area.openTo) {
      const j = areaIndex.get(other);
      if (j === undefined) { issues.error("X3", `openTo ссылается на неизвестную площадь «${other}»`, where); continue; }
      const i = areaIndex.get(area.id)!;
      openPairs.add(`${Math.min(i, j)}|${Math.max(i, j)}`);
    }
  }

  const areaOf = (x: number, y: number) => (x < 0 || y < 0 || x >= cols || y >= rows ? -1 : areaAt[y * cols + x]);
  const styleOf = (i: number) => (i >= 0 ? spec.areas[i].wall : undefined) ?? pack.spec.defaultWall;
  const edges = new Map<string, EdgeInfo>();
  const consider = (key: string) => {
    const [[ax, ay], [bx, by]] = edgeCells(key);
    const a = areaOf(ax, ay);
    const b = areaOf(bx, by);
    if (a === b) return;
    if (a < 0 || b < 0) {
      edges.set(key, { key, kind: "wall", profile: "solid", role: "perimeter", floorSide: a >= 0 ? -1 : 1, areas: [a, b], style: styleOf(a >= 0 ? a : b) });
      return;
    }
    if (openPairs.has(`${Math.min(a, b)}|${Math.max(a, b)}`)) return;
    edges.set(key, { key, kind: "wall", profile: "solid", role: "partition", floorSide: 0, areas: [a, b], style: styleOf(a) });
  };
  for (let y = 0; y <= rows; y++) for (let x = 0; x < cols; x++) consider(edgeKey("h", x, y));
  for (let y = 0; y < rows; y++) for (let x = 0; x <= cols; x++) consider(edgeKey("v", x, y));

  for (const wall of spec.walls) {
    let keys: string[];
    try { keys = segmentEdges(wall.a, wall.b); } catch (e) { issues.error("X4", (e as Error).message, where); continue; }
    for (const key of keys) {
      const existing = edges.get(key);
      if (existing) { existing.profile = wall.profile; continue; }
      const [[ax, ay], [bx, by]] = edgeCells(key);
      const a = areaOf(ax, ay);
      const b = areaOf(bx, by);
      edges.set(key, { key, kind: "wall", profile: wall.profile, role: "extra", floorSide: 0, areas: [a, b], style: wall.style ?? styleOf(a >= 0 ? a : b) });
    }
  }

  const openings: ResolvedOpening[] = [];
  spec.openings.forEach((opening, i) => {
    const id = opening.id ?? `opening-${i + 1}`;
    let keys: string[];
    try { keys = segmentEdges(opening.a, opening.b); } catch (e) { issues.error("X4", `Проём ${id}: ${(e as Error).message}`, where); return; }
    for (const key of keys) {
      const edge = edges.get(key);
      if (!edge || edge.kind !== "wall") {
        const { x, y } = parseEdge(key);
        issues.error("P2", `Проём ${id} не лежит на стене в ребре ${key}`, { ...where, at: [x, y] });
        continue;
      }
      edge.kind = opening.kind;
      edge.opening = openings.length;
      if (opening.kind === "window") edge.profile = "window";
    }
    if (opening.door && !pack.spec.doors[opening.door]) issues.error("A1", `Пресет двери «${opening.door}» нет в паке`, where);
    const o = opening.a[1] === opening.b[1] ? "h" : "v";
    openings.push({ index: openings.length, id, spec: opening, edges: keys, o, a: opening.a, b: opening.b, length: keys.length });
  });

  const border = (which: "entrance" | "exit") => {
    const def = map[which];
    if (!def || (def.level ?? map.levels[0].id) !== spec.id) return [];
    let keys: string[];
    try { keys = segmentEdges(def.a, def.b); } catch (e) { issues.error("X4", `${which}: ${(e as Error).message}`, where); return []; }
    for (const key of keys) {
      const edge = edges.get(key);
      if (!edge || edge.role !== "perimeter") {
        issues.error("P5", `${which === "entrance" ? "Вход" : "Выход"} должен лежать на внешнем контуре пола (ребро ${key})`, where);
        continue;
      }
      edge.kind = "border";
    }
    return keys;
  };
  const entrance = border("entrance");
  const exit = border("exit");

  const blocked = new Uint8Array(cols * rows);
  const propSpecs = [...spec.props, ...expandGroups(map, spec, pack, issues)];
  const props: ResolvedProp[] = propSpecs.map((prop, i) => resolveProp(prop, i, pack, cols, rows, blocked, issues, spec.id));

  const lights: ResolvedLight[] = [];
  spec.lights.forEach((light, i) => {
    const preset = pack.spec.lights[light.preset];
    if (!preset) { issues.error("A1", `Пресета света «${light.preset}» нет в паке`, where); return; }
    lights.push({
      id: light.id ?? `light-${i + 1}`, at: light.at, preset: light.preset, source: "spec", off: light.off,
      config: { ...preset, ...pick(light, ["dim", "bright", "color", "alpha", "glow"]) }
    });
  });
  for (const prop of props) {
    const presetId = prop.spec.light === false ? undefined : (prop.spec.light ?? prop.meta?.light);
    if (!presetId) continue;
    const preset = pack.spec.lights[presetId];
    if (!preset) {
      // Свет, угаданный для библиотечного ассета, — подсказка: без такого пресета в паке предмет просто не светит.
      if (prop.spec.light) issues.error("A1", `Пресета света «${presetId}» у предмета ${prop.id} нет в паке`, where);
      else issues.info("A1", `У ассета ${prop.spec.asset} свет «${presetId}», но такого пресета в паке нет — предмет без света`, where);
      continue;
    }
    lights.push({ id: `prop-${prop.id}`, at: prop.center, preset: presetId, config: preset, source: "prop" });
  }

  const decals: ResolvedDecal[] = spec.decals.map((decal) => {
    const meta = lookupAsset(pack, decal.asset);
    if (!meta) issues.error("A1", `Декали «${decal.asset}» нет в паке`, where);
    return { asset: decal.asset, meta, at: decal.at, size: decal.size ?? meta?.footprint ?? [1, 1], rot: decal.rot, opacity: decal.opacity, layer: "floor" as const };
  });

  return {
    index, spec, id: spec.id, cols, rows, areaAt, areas, edges, openings, props, lights, decals, blocked, entrance, exit,
    puzzles: spec.puzzles, traps: spec.traps, teleports: spec.teleports, loot: spec.loot,
    portals: spec.portals, mechanisms: spec.mechanisms, hazards: spec.hazards, slots: spec.slots, tiles: spec.tiles,
    roofs: [...spec.roofs, ...spec.areas.filter((a) => a.roof && !spec.roofs.some((r) => r.areas?.includes(a.id)))
      .map((a) => ({ id: `roof-${a.id}`, areas: [a.id], material: a.roof!, occlusion: "fade" as const, alpha: 0, ridge: "auto" as const }))],
    sounds: [...spec.sounds, ...roomSounds(spec, areas, pack)], buildings: spec.buildings
  };
}

/**
 * Звуки комнат: sound площади или звук темы пака (theme, затем теги function). Источник — в центре комнаты, радиус —
 * до дальнего угла, стены глушат: за пределами комнаты почти не слышно. id — room-<площадь>, им же звук включают
 * и выключают эффекты механизмов и состояний ({ sound: room-pub, set: off }).
 */
export function roomSounds(spec: LevelSpec, areas: ResolvedArea[], pack: Pack): SoundSpec[] {
  const out: SoundSpec[] = [];
  for (const area of areas) {
    const a = area.spec;
    if (a.sound === "none" || spec.sounds.some((s) => s.id === `room-${a.id}`)) continue;
    const fromPack = a.sound ? undefined : [a.theme, ...a.function].map((t) => (t ? pack.spec.sounds[t] : undefined)).find(Boolean);
    const own = typeof a.sound === "string" ? { src: a.sound, volume: 0.4, hidden: false } : a.sound;
    const src = own?.src ?? fromPack?.src;
    if (!src || !area.cells.length) continue;
    const [x, y, w, h] = area.bbox;
    out.push({
      id: `room-${a.id}`, src, at: [x + w / 2, y + h / 2], radius: Math.max(1, Math.round(Math.hypot(w, h) * 5) / 10),
      volume: own?.volume ?? fromPack?.volume ?? 0.35, walls: true, hidden: own?.hidden ?? false
    });
  }
  return out;
}

function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Partial<T> {
  const out: Partial<T> = {};
  for (const key of keys) if (obj[key] !== undefined) out[key] = obj[key];
  return out;
}

/**
 * Разворачивает группы (наборы мебели) в обычные предметы: поворот рамки набора по часовой, id — `<группа>-<слот>`.
 * Ассет «#тег+тег» выбирается детерминированно по id группы и слота.
 */
export function expandGroups(map: MapSpec, level: LevelSpec, pack: Pack, issues: IssueList): PropSpec[] {
  const out: PropSpec[] = [];
  level.groups.forEach((group, gi) => {
    const set = map.sets[group.set] ?? pack.spec.sets[group.set];
    const gid = group.id ?? `${group.set}-${gi + 1}`;
    if (!set) {
      issues.error("A1", `Набора мебели «${group.set}» нет ни в карте, ни в паке ${pack.spec.id}`, { level: level.id, at: group.at });
      return;
    }
    const [W, H] = set.size;
    for (const item of set.items) {
      if (group.omit.includes(item.slot)) continue;
      const ref = group.swap[item.slot] ?? item.asset;
      let asset = ref;
      if (ref.startsWith("#")) {
        const found = expandAssetRef(pack, ref, "prop", map.id);
        if (!found.length) { issues.error("A1", `Для слота ${gid}/${item.slot} нет ассета по тегам ${ref}`, { level: level.id, at: group.at }); continue; }
        asset = found[hashText(`${map.id}:${gid}:${item.slot}`) % found.length];
      }
      const meta = lookupAsset(pack, asset);
      const [w, h] = item.size ?? meta?.footprint ?? [1, 1];
      const ir = ((item.rot % 360) + 360) % 360;
      const [bw, bh] = ir === 90 || ir === 270 ? [h, w] : [w, h];
      const [x, y] = item.at;
      const box: [number, number] = group.rot === 90 ? [H - y - bh, x] : group.rot === 180 ? [W - x - bw, H - y - bh] : group.rot === 270 ? [y, W - x - bw] : [x, y];
      const { slot, ...rest } = item;
      out.push({
        ...rest,
        id: `${gid}-${slot}`,
        asset,
        at: [round(group.at[0] + box[0]), round(group.at[1] + box[1])],
        rot: (ir + group.rot) % 360,
        label: group.labels[slot] ?? item.label
      });
    }
  });
  return out;
}

function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function resolveProp(spec: PropSpec, index: number, pack: Pack, cols: number, rows: number, blocked: Uint8Array, issues: IssueList, level: string): ResolvedProp {
  const meta = lookupAsset(pack, spec.asset);
  if (!meta) issues.error("A1", `Ассета «${spec.asset}» нет в паке ${pack.spec.id}`, { level, at: spec.at });
  const size: [number, number] = spec.size ?? meta?.footprint ?? [1, 1];
  const rot = ((spec.rot % 360) + 360) % 360;
  const rad = (rot * Math.PI) / 180;
  const [w, h] = size;
  const bw = Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad));
  const bh = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));
  const box: [number, number, number, number] = [spec.at[0], spec.at[1], round(bw), round(bh)];
  const center: Pt = [spec.at[0] + bw / 2, spec.at[1] + bh / 2];
  const inset = meta?.inset ?? 0.06;
  const shape = meta?.collision ?? "rect";
  let local: Pt[];
  if (shape === "ellipse") {
    const n = 16;
    local = Array.from({ length: n }, (_, k) => {
      const t = (2 * Math.PI * k) / n;
      return [Math.cos(t) * (w / 2 - inset), Math.sin(t) * (h / 2 - inset)] as Pt;
    });
  } else if (typeof shape === "object") {
    local = shape.poly.map(([u, v]) => [(u - 0.5) * w, (v - 0.5) * h] as Pt);
  } else {
    const hw = w / 2 - inset;
    const hh = h / 2 - inset;
    local = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  }
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const poly = local.map(([x, y]) => {
    const fx = spec.flip ? -x : x;
    return [round(center[0] + fx * cos - y * sin), round(center[1] + fx * sin + y * cos)] as Pt;
  });
  const difficult = spec.difficult ?? meta?.difficult ?? false;
  // Трудная местность проходима: без явного профиля она не блокирует движение.
  const profile: WallProfile = spec.profile ?? (difficult ? "none" : undefined) ?? meta?.profile ?? (meta?.kind === "decal" ? "none" : "low");
  const cover: Cover = spec.cover ?? (spec.profile ? undefined : meta?.cover) ?? coverOfProfile(profile);
  const blocks: number[] = [];
  if (MOVE_BLOCKING.has(profile)) {
    const samples = 6;
    const [x0, y0] = [Math.floor(box[0]), Math.floor(box[1])];
    const [x1, y1] = [Math.ceil(box[0] + box[2]), Math.ceil(box[1] + box[3])];
    for (let cy = Math.max(0, y0); cy < Math.min(rows, y1); cy++) {
      for (let cx = Math.max(0, x0); cx < Math.min(cols, x1); cx++) {
        let hits = 0;
        for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
          if (pointInPolygon(cx + (sx + 0.5) / samples, cy + (sy + 0.5) / samples, poly)) hits++;
        }
        if (hits >= 2) { const c = cy * cols + cx; blocked[c] = 1; blocks.push(c); }
      }
    }
  }
  return { index, id: spec.id ?? `${spec.asset}-${index + 1}`, spec, meta, size, rot, box, center, poly, profile, cover, difficult, blocks };
}

const round = (v: number) => Math.round(v * 1000) / 1000;
