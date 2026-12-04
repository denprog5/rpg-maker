// Экспорт сцены Foundry VTT 14 (схема 14.370).
import { GRID_TYPE } from "../spec/world.ts";
import { createHash } from "node:crypto";
import { mergeEdges, type Pt } from "../geometry/grid.ts";
import { secretSlide, type EdgeInfo, type ResolvedLevel, type ResolvedMap } from "../spec/resolve.ts";
import type { RegionSpec as RegionSpecSchema, WallProfile } from "../spec/schema.ts";
import type { z } from "zod";
type RegionSpecType = z.infer<typeof RegionSpecSchema>;
import { dasContainers, dasTrapRegion, dasWallHidden, exportTrapActors } from "./das.ts";
import { exportGmJournal, gameplayNotes, gameplayRegions } from "./gameplay.ts";
import { mechanicsRegions, mechanicsSounds, mechanicsTiles, stairRegions, type TileTextures } from "./mechanics.ts";

const SENSES: Record<Exclude<WallProfile, "none">, { move: number; sight: number; light: number; sound: number }> = {
  solid: { move: 20, sight: 20, light: 20, sound: 20 },
  low: { move: 20, sight: 0, light: 0, sound: 0 },
  limited: { move: 20, sight: 10, light: 10, sound: 20 },
  foliage: { move: 0, sight: 10, light: 10, sound: 10 },
  window: { move: 20, sight: 30, light: 30, sound: 20 },
  veil: { move: 0, sight: 20, light: 20, sound: 0 }
};

export const MODULE_ID = "rpg-maker-bridge";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Стабильный 16-символьный _id: повторный экспорт даёт те же id, мост обновляет документы на месте. */
export function stableId(...parts: string[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000")).digest();
  let id = "";
  for (let i = 0; i < 16; i++) id += ALPHABET[digest[i] % ALPHABET.length];
  return id;
}

export interface ExportOptions {
  /** Путь к фону каждого этажа относительно Data Foundry. */
  backgrounds: Record<string, string>;
  buildHash: string;
  coreVersion?: string;
  /** Текстуры плит потайных дверей: этаж → id проёма → путь относительно Data Foundry. */
  secretTextures?: Record<string, Record<string, string>>;
  /** Основной маршрут по этажам (верхние левые углы блоков w × w) для проверки проходимости в Foundry. */
  routes?: Record<string, { width: number; path: Pt[] }>;
  /** Текстуры тайлов и крыш: этаж → id → путь относительно Data Foundry. */
  tileTextures?: TileTextures;
}

/** _id этажа сцены: первый всегда defaultLevel0000 (его создаёт ядро), остальные — стабильные. */
export const levelDocId = (mapId: string, level: { index: number; id: string }) => (level.index === 0 ? "defaultLevel0000" : stableId(mapId, "level", level.id));

export function levelElevation(map: ResolvedMap, level: ResolvedLevel): [number, number] {
  if (level.spec.elevation) return level.spec.elevation;
  const storey = map.spec.grid.distance * 2;
  return [level.index * storey, (level.index + 1) * storey];
}

export function exportFoundryScene(map: ResolvedMap, options: ExportOptions) {
  const { spec, cell } = map;
  const mapId = spec.id;
  const px = (v: number) => Math.round(v * cell);
  const levels = map.levels.map((level) => {
    const [bottom, top] = levelElevation(map, level);
    return {
      _id: levelDocId(mapId, level),
      name: level.spec.name,
      elevation: { bottom, top },
      background: { src: options.backgrounds[level.id], color: "#0c0b0a", tint: "#ffffff" },
      sort: level.index
    };
  });
  const levelIdOf = (level: ResolvedLevel) => levels[level.index]._id;
  const levelIds = Object.fromEntries(map.levels.map((l) => [l.id, levelIdOf(l)]));

  const walls: Record<string, unknown>[] = [];
  const lights: Record<string, unknown>[] = [];
  const regions: Record<string, unknown>[] = [];
  const notes: Record<string, unknown>[] = [];
  const tiles: Record<string, unknown>[] = [];
  const sounds: Record<string, unknown>[] = [];

  // Глобальная карта и сцена-иллюстрация: без стен и света, зрение фишек выключено.
  const open = spec.scale === "overland" || spec.scale === "theater";
  for (const level of map.levels) {
    const lid = levelIdOf(level);
    const flags = { [MODULE_ID]: { managed: true, level: level.id } };
    // Капитальные стены и перегородки: склеиваем рёбра одного профиля.
    const blocking = open ? [] : [...level.edges.values()].filter((e) => e.kind === "wall" && e.profile !== "none" || e.kind === "window");
    const segments = mergeEdges(blocking.map((e) => e.key), (key) => level.edges.get(key)!, (e: EdgeInfo) => `${e.kind}:${e.profile}`);
    for (const seg of segments) {
      const senses = SENSES[seg.g.profile as Exclude<WallProfile, "none">];
      walls.push({
        _id: stableId(mapId, level.id, "wall", seg.edges[0], seg.edges.at(-1)!),
        c: [px(seg.a[0]), px(seg.a[1]), px(seg.b[0]), px(seg.b[1])],
        levels: [lid], ...senses, door: 0, ds: 0, dir: 0,
        ...(seg.g.profile === "window" ? { threshold: { light: null, sight: null, sound: null, attenuation: true } } : {}),
        flags
      });
    }
    for (const opening of level.openings) {
      const kind = opening.spec.kind;
      if (kind !== "door" && kind !== "secret") continue;
      const preset = map.pack.spec.doors[opening.spec.door ?? map.pack.spec.defaultDoor];
      const state = opening.spec.state === "open" ? 1 : opening.spec.state === "locked" ? 2 : 0;
      const double = opening.spec.double ?? preset?.double ?? opening.length >= 2;
      // Потайная дверь: на фоне проём, закрытую дверь изображает плита из текстуры стены, при открытии она уезжает в стену.
      const slab = kind === "secret" ? options.secretTextures?.[level.id]?.[opening.id] : undefined;
      const slide = slab ? secretSlide(level, opening) : undefined;
      walls.push({
        _id: stableId(mapId, level.id, "door", opening.id),
        c: [px(opening.a[0]), px(opening.a[1]), px(opening.b[0]), px(opening.b[1])],
        levels: [lid], ...SENSES.solid, door: kind === "secret" ? 2 : 1, ds: state, dir: 0,
        ...(preset?.sound ? { doorSound: preset.sound } : {}),
        animation: kind === "secret" ? (slab && slide ? {
          type: "slide", texture: slab, double: false, direction: slide.direction, flip: false, duration: 1600, strength: slide.strength
        } : null) : {
          type: opening.spec.animation ?? preset?.animation ?? "swing",
          texture: preset?.texture ?? "canvas/doors/large/Door_Large_Wood_Dark_D_2x1.webp",
          double, direction: opening.spec.direction ?? 1, flip: false, duration: 800, strength: 1
        },
        flags: {
          ...(slab ? { core: { textureGridSize: cell } } : {}),
          // Потайную дверь, которую ищут (search), DAS находит поиском и пассивным Восприятием; без DAS флаг ничего не делает.
          ...(kind === "secret" ? dasWallHidden(level, opening.id) ?? {} : {}),
          [MODULE_ID]: { managed: true, level: level.id, opening: opening.id }
        }
      });
    }
    for (const prop of level.props) {
      if (prop.profile === "none") continue;
      const senses = SENSES[prop.profile as Exclude<WallProfile, "none">];
      const poly = prop.poly.map(([x, y]) => [px(x), px(y)] as Pt);
      poly.forEach((p, i) => {
        const q = poly[(i + 1) % poly.length];
        if (p[0] === q[0] && p[1] === q[1]) return;
        walls.push({
          _id: stableId(mapId, level.id, "prop", prop.id, String(i)),
          c: [p[0], p[1], q[0], q[1]], levels: [lid], ...senses, door: 0, ds: 0, dir: 0,
          flags: { [MODULE_ID]: { managed: true, level: level.id, prop: prop.id, cover: prop.cover } }
        });
      });
    }
    for (const light of level.lights) {
      const c = light.config;
      lights.push({
        _id: stableId(mapId, level.id, "light", light.id),
        x: px(light.at[0]), y: px(light.at[1]), elevation: levelElevation(map, level)[0],
        levels: [lid], walls: true, vision: false, rotation: 0, hidden: !!light.off,
        config: {
          dim: c.dim * spec.grid.distance, bright: c.bright * spec.grid.distance, color: c.color, alpha: c.alpha,
          luminosity: c.luminosity, angle: 360,
          ...(c.animation ? { animation: { type: c.animation.type, speed: c.animation.speed, intensity: c.animation.intensity } } : {})
        },
        flags: { [MODULE_ID]: { managed: true, level: level.id, light: light.id, preset: light.preset } }
      });
    }
    for (const region of level.spec.regions) {
      const [x, y, w, h] = region.rect;
      regions.push({
        _id: stableId(mapId, level.id, "region", region.id),
        // `hidden` карты — только контур: видимость LAYER (0) вместо умолчания LAYER_UNLOCKED (4). Галочка Foundry «Скрыт»
        // выключила бы регион целиком: поведения скрытого региона в Foundry 14 не срабатывают (docs/foundry-mechanics.md).
        name: region.name, color: region.color, hidden: false, visibility: region.hidden ? 0 : 4, levels: [lid],
        shapes: [{ type: "rectangle", x: px(x), y: px(y), width: px(w), height: px(h), rotation: 0, anchorX: 0, anchorY: 0 }],
        elevation: { bottom: null, top: null },
        behaviors: [
          ...region.behaviors.map((b, i) => ({ _id: stableId(mapId, region.id, "behavior", String(i)), name: "", disabled: false, ...b })),
          ...presetBehaviors(region).map((b) => ({ _id: stableId(mapId, region.id, "preset", b.type), disabled: false, ...b }))
        ],
        flags: { [MODULE_ID]: { managed: true, level: level.id, region: region.id } }
      });
    }
    const ids = {
      mapId, levelId: lid, moduleId: MODULE_ID, stableId, px,
      doorWall: (openingId: string) => stableId(mapId, level.id, "door", openingId)
    };
    regions.push(...gameplayRegions(map, level, ids, levelIds));
    regions.push(...mechanicsRegions(map, level, ids));
    tiles.push(...mechanicsTiles(map, level, ids, options.tileTextures ?? {}, levelElevation(map, level)));
    sounds.push(...mechanicsSounds(map, level, ids, levelElevation(map, level)[0]));
    // Родные зоны DAS · Loot & Trade (engine: "das"); мост оставляет их или запасные скрипты (engine: "core") по тому, включён ли DAS.
    const dasBase = { levels: [lid], elevation: { bottom: null, top: null }, visibility: 0, hidden: false, locked: false };
    regions.push(...dasContainers(level, ids, dasBase), ...level.traps.flatMap((t) => dasTrapRegion(level, t, ids, dasBase)));
    notes.push(...gameplayNotes(level, ids));
  }
  regions.push(...stairRegions(map, { mapId, moduleId: MODULE_ID, stableId, px }, levelIds));
  const startState = map.states.find((s) => s.initial && s.darkness !== undefined);

  const spawn = spec.spawn;
  const initial = spawn
    ? { x: px(spawn[0] + spawn[2] / 2), y: px(spawn[1] + spawn[3] / 2), scale: 0.8 }
    : { x: Math.round(map.widthPx / 2), y: Math.round(map.heightPx / 2), scale: 0.5 };
  const fogMode = { individual: 1, shared: 2, none: 0 }[spec.environment.fog];

  return {
    name: spec.name,
    active: false,
    navigation: false,
    width: map.widthPx,
    height: map.heightPx,
    padding: 0,
    shiftX: 0,
    shiftY: 0,
    initial,
    initialLevel: levels[0]._id,
    grid: spec.scale === "overland" && spec.overland
      ? { type: GRID_TYPE[spec.overland.layout], size: cell, distance: spec.overland.miles, units: "mi", color: "#3b2c1e", alpha: 0.18, thickness: 1, style: "solidLines" }
      : spec.scale === "theater"
        ? { type: 0, size: cell, distance: spec.grid.distance, units: spec.grid.units, color: "#000000", alpha: 0, thickness: 1, style: "solidLines" }
        : { type: 1, size: cell, distance: spec.grid.distance, units: spec.grid.units, color: "#d8c7a7", alpha: 0.22, thickness: 1, style: "solidLines" },
    tokenVision: !open,
    fog: { mode: open ? 0 : fogMode },
    environment: {
      darknessLevel: startState?.darkness ?? spec.environment.darkness,
      globalLight: { enabled: spec.environment.globalLight }
    },
    weather: map.states.find((s) => s.initial && s.weather)?.weather ?? "",
    levels,
    walls,
    lights,
    regions,
    notes,
    tiles,
    sounds,
    flags: {
      [MODULE_ID]: {
        mapId, version: spec.version, buildHash: options.buildHash, brief: 2, scale: spec.scale,
        routes: Object.entries(options.routes ?? {}).map(([level, r]) => ({
          level: levels[map.levels.find((l) => l.id === level)?.index ?? 0]._id,
          width: r.width,
          points: simplifyPath(r.path).map(([x, y]) => [px(x + r.width / 2), px(y + r.width / 2)])
        }))
      }
    },
    _stats: { coreVersion: options.coreVersion ?? "14.370", systemId: "dnd5e", systemVersion: "6.1.1" }
  };
}

/** Оставляет только точки поворота ломаной. */
function simplifyPath(path: Pt[]): Pt[] {
  if (path.length < 3) return path;
  const out: Pt[] = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const [a, b, c] = [out[out.length - 1], path[i], path[i + 1]];
    const d1 = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
    const d2 = [Math.sign(c[0] - b[0]), Math.sign(c[1] - b[1])];
    if (d1[0] !== d2[0] || d1[1] !== d2[1]) out.push(b);
  }
  out.push(path[path.length - 1]);
  return out;
}

export type FoundrySceneData = ReturnType<typeof exportFoundryScene>;

/** Журнал ГМа к сцене: обзор, укрытия, решения головоломок, ловушки и тайники. Булавки сцены ссылаются на его страницы. */
export function exportJournal(map: ResolvedMap) {
  return exportGmJournal(map, { mapId: map.spec.id, stableId, moduleId: MODULE_ID });
}

/** Актёры-ловушки для DAS: мост создаёт их в мире со стабильными _id, зоны ловушек ссылаются на них. */
export function exportTraps(map: ResolvedMap) {
  return exportTrapActors(map, { mapId: map.spec.id, stableId, moduleId: MODULE_ID });
}

/** Готовые механики зоны из map.yaml → поведения регионов Foundry 14 и dnd5e 6. */
export function presetBehaviors(region: RegionSpecType): { type: string; name: string; system: Record<string, unknown> }[] {
  const out: { type: string; name: string; system: Record<string, unknown> }[] = [];
  if (region.text !== undefined) {
    const t = typeof region.text === "string" ? { text: region.text, color: "#ffffff", once: false, gm: false } : region.text;
    out.push({ type: "displayScrollingText", name: "Надпись", system: { events: ["tokenAnimateIn"], text: t.text, color: t.color, visibility: t.gm ? 0 : 2, once: t.once } });
  }
  if (region.darkness !== undefined) out.push({ type: "adjustDarknessLevel", name: "Темнота", system: { mode: 0, modifier: region.darkness } });
  if (region.movement) {
    const d = { walk: 1, fly: 1, swim: 1, burrow: 1, ...region.movement };
    out.push({ type: "modifyMovementCost", name: "Цена движения", system: { difficulties: d } });
  }
  if (region.difficult) {
    const magical = typeof region.difficult === "object" && region.difficult.magical;
    out.push({ type: "dnd5e.difficultTerrain", name: "Трудная местность", system: { magical, types: [], ignoredDispositions: [] } });
  }
  if (region.antimagic) out.push({ type: "dnd5e.antimagic", name: "Антимагия", system: {} });
  if (region.noWeather) out.push({ type: "suppressWeather", name: "Без погоды", system: {} });
  if (region.pause) out.push({ type: "pauseGame", name: "Пауза", system: { once: true } });
  return out;
}
