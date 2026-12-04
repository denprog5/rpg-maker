// Экспорт сущностей rpg-maker 2 в сцену Foundry 14: переходы между картами, лестницы между этажами, механизмы,
// опасные зоны, тайлы, крыши и звук. В регионах — только данные для поведений моста; эффекты механизмов, условия
// головоломок и роли слотов лежат в тайной части сводки (src/brief), а не в сцене.
import { HAZARD_PRESETS, checkDc } from "../../foundry-module/rpg-maker-bridge/scripts/rules.mjs";
import type { ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";
import type { HazardSpec, MechanismSpec, RoofSpec } from "../spec/schema.ts";
import { bridgeType, dasClick } from "./gameplay.ts";

type Rect = [number, number, number, number];

export interface MechanicsIds {
  mapId: string;
  levelId: string;
  stableId: (...parts: string[]) => string;
  px: (v: number) => number;
  moduleId: string;
}

const rect = (ids: MechanicsIds, [x, y, w, h]: readonly number[]) => ({
  type: "rectangle", x: ids.px(x), y: ids.px(y), width: ids.px(w), height: ids.px(h), rotation: 0, anchorX: 0, anchorY: 0
});

/** Область механизма: rect, рамка предмета или клетка точки at. */
export function mechanismRect(level: ResolvedLevel, m: MechanismSpec): Rect {
  if (m.rect) return m.rect as Rect;
  const prop = m.prop ? level.props.find((p) => p.id === m.prop) : undefined;
  if (prop && !m.at) return prop.box;
  const [x, y] = m.at ?? [0, 0];
  return [Math.floor(x), Math.floor(y), 1, 1];
}

export function hazardRects(h: HazardSpec): Rect[] {
  return (h.rects ?? (h.rect ? [h.rect] : [])) as Rect[];
}

/** Рамка крыши: явный rect или общая рамка площадей. */
export function roofRect(level: ResolvedLevel, roof: RoofSpec): Rect | undefined {
  if (roof.rect) return roof.rect as Rect;
  const areas = level.areas.filter((a) => roof.areas?.includes(a.spec.id));
  if (!areas.length) return undefined;
  const x0 = Math.min(...areas.map((a) => a.bbox[0])), y0 = Math.min(...areas.map((a) => a.bbox[1]));
  const x1 = Math.max(...areas.map((a) => a.bbox[0] + a.bbox[2])), y1 = Math.max(...areas.map((a) => a.bbox[1] + a.bbox[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

/** Регион точки перехода (вход) и клетки прибытия на этой карте. Куда ведёт переход, мост узнаёт из сводки кампании. */
export const portalRegionId = (ids: Pick<MechanicsIds, "stableId" | "mapId">, level: string, portal: string) => ids.stableId(ids.mapId, level, "portal", portal);
export const arriveRegionId = (ids: Pick<MechanicsIds, "stableId" | "mapId">, level: string, portal: string) => ids.stableId(ids.mapId, level, "portal", portal, "arrive");
export const mechanismRegionId = (ids: Pick<MechanicsIds, "stableId" | "mapId">, level: string, m: string) => ids.stableId(ids.mapId, level, "mechanism", m);
export const hazardRegionId = (ids: Pick<MechanicsIds, "stableId" | "mapId">, level: string, h: string) => ids.stableId(ids.mapId, level, "hazard", h);
export const stairRegionId = (ids: Pick<MechanicsIds, "stableId" | "mapId">, stair: string) => ids.stableId(ids.mapId, "stairs", stair);
export const tileId = (ids: Pick<MechanicsIds, "stableId" | "mapId">, level: string, tile: string) => ids.stableId(ids.mapId, level, "tile", tile);
export const soundId = (ids: Pick<MechanicsIds, "stableId" | "mapId">, level: string, sound: string) => ids.stableId(ids.mapId, level, "sound", sound);

/** Родные поведения пресета опасной зоны: трудная местность, цена движения, темнота. */
function hazardNative(ids: MechanicsIds, h: HazardSpec) {
  const p = HAZARD_PRESETS[h.preset];
  const out: Record<string, unknown>[] = [];
  if (p.difficult) out.push({ _id: ids.stableId(ids.mapId, h.id, "hazard-difficult"), name: "Трудная местность", type: "dnd5e.difficultTerrain", system: { magical: false, types: [], ignoredDispositions: [] } });
  if (p.movement) out.push({ _id: ids.stableId(ids.mapId, h.id, "hazard-move"), name: "Цена движения", type: "modifyMovementCost", system: { difficulties: { walk: 1, fly: 1, swim: 1, burrow: 1, ...p.movement } } });
  if (p.darkness !== undefined) out.push({ _id: ids.stableId(ids.mapId, h.id, "hazard-dark"), name: "Темнота", type: "adjustDarknessLevel", system: { mode: 0, modifier: p.darkness } });
  return out;
}

export function mechanicsRegions(map: ResolvedMap, level: ResolvedLevel, ids: MechanicsIds) {
  const regions: Record<string, unknown>[] = [];
  const flags = (extra: Record<string, unknown>) => ({ [ids.moduleId]: { managed: true, level: level.id, ...extra } });
  const base = { levels: [ids.levelId], elevation: { bottom: null, top: null }, visibility: 0, hidden: false, locked: false };
  const T = (name: Parameters<typeof bridgeType>[1]) => bridgeType(ids.moduleId, name);

  for (const portal of level.portals) {
    const name = portal.name ?? portal.id;
    regions.push({
      _id: portalRegionId(ids, level.id, portal.id), name: `Переход: ${name}`, color: "#3fb6a8", ...base,
      // Видимый переход игроки видят на холсте (дверь, дорога); скрытый — только на слое регионов.
      visibility: portal.hidden ? 0 : 2,
      shapes: [rect(ids, portal.enter)],
      behaviors: [{
        _id: ids.stableId(ids.mapId, portal.id, "portal"), name: `Переход: ${name}`, type: T("portal"), disabled: portal.hidden,
        system: {
          portal: portal.id, kind: portal.kind, mode: portal.mode ?? "", ask: portal.ask, oneWay: portal.oneWay,
          lock: portal.lock ? { key: portal.lock.key ?? "", dc: portal.lock.check ? checkDc(portal.lock.check.severity) : 0, skill: portal.lock.check?.skill ?? "" } : null,
          // Назначение проставляет мост после импорта всех карт кампании (api.linkCampaign): UUID региона прибытия.
          destination: "", link: "", scene: ""
        }
      }],
      flags: flags({ portal: portal.id, hidden: portal.hidden })
    });
    regions.push({
      _id: arriveRegionId(ids, level.id, portal.id), name: `Прибытие: ${name}`, color: "#8fe0d6", ...base,
      shapes: [rect(ids, portal.arrive)], behaviors: [],
      flags: flags({ portal: portal.id, arrive: true, facing: portal.facing ?? "" })
    });
  }

  for (const m of level.mechanisms) {
    const behaviors: Record<string, unknown>[] = [{
      _id: ids.stableId(ids.mapId, m.id, "mechanism"), name: `Механизм: ${m.name}`, type: T("mechanism"), disabled: m.hidden,
      system: {
        mechanism: m.id, kind: m.kind, use: m.use, item: m.item ?? "", states: m.states, initial: m.initial ?? m.states[0],
        cycle: m.cycle, reach: m.reach, label: m.label ?? m.name,
        check: m.check ? { skill: m.check.skill, dc: checkDc(m.check.severity) } : null
      }
    }];
    if (m.use === "click") behaviors.push({ ...dasClick(ids, ["mechanism", m.id], m.label ?? m.name), disabled: m.hidden });
    regions.push({
      _id: mechanismRegionId(ids, level.id, m.id), name: `Механизм: ${m.name}`, color: "#d9b24f", ...base,
      shapes: [rect(ids, mechanismRect(level, m))], behaviors,
      flags: flags({ mechanism: m.id, use: m.use, hidden: m.hidden })
    });
  }

  for (const h of level.hazards) {
    const p = HAZARD_PRESETS[h.preset];
    const behaviors = [
      ...hazardNative(ids, h),
      { _id: ids.stableId(ids.mapId, h.id, "hazard"), name: `Опасность: ${h.name ?? p.name}`, type: T("hazard"), system: { hazard: h.id, preset: h.preset, severity: h.severity, once: !!p.once, text: h.text ?? p.text ?? "" } }
    ].map((b) => ({ ...b, disabled: !h.active }));
    regions.push({
      _id: hazardRegionId(ids, level.id, h.id), name: `Опасность: ${h.name ?? p.name}`, color: p.color, ...base,
      visibility: h.active ? 2 : 0,
      shapes: hazardRects(h).map((r) => rect(ids, r)), behaviors,
      flags: flags({ hazard: h.id, preset: h.preset, active: h.active })
    });
  }
  return regions;
}

/** Лестницы и люки: один регион на всех этажах лестницы с поведением ядра changeLevel. */
export function stairRegions(map: ResolvedMap, ids: Omit<MechanicsIds, "levelId">, levelIds: Record<string, string>) {
  return map.stairs.map((s) => ({
    _id: stairRegionId(ids, s.id), name: `${({ stairs: "Лестница", ladder: "Лестница-стремянка", trapdoor: "Люк", rope: "Верёвка", cliff: "Обрыв", well: "Колодец", pit: "Провал", lift: "Подъёмник" } as Record<string, string>)[s.kind]}: ${s.name ?? s.id}`,
    color: "#c58cff", levels: s.levels.map((l) => levelIds[l]).filter(Boolean), elevation: { bottom: null, top: null },
    visibility: s.hidden ? 0 : 2, hidden: false, locked: false,
    shapes: [rect({ ...ids, levelId: "" }, s.rect)],
    behaviors: [{ _id: ids.stableId(ids.mapId, s.id, "change-level"), name: "Сменить этаж", type: "changeLevel", disabled: s.hidden, system: { movementActions: [] } }],
    flags: { [ids.moduleId]: { managed: true, stair: s.id, kind: s.kind, ...(s.check ? { check: { skill: s.check.skill, dc: checkDc(s.check.severity) } } : {}) } }
  }));
}

export interface TileTextures {
  /** Этаж → id тайла или крыши → путь текстуры относительно Data Foundry. */
  [level: string]: Record<string, string>;
}

const OCC: Record<string, number> = { none: 0, fade: 1, radial: 4, vision: 8 };

export function mechanicsTiles(map: ResolvedMap, level: ResolvedLevel, ids: MechanicsIds, textures: TileTextures, elevation: [number, number]) {
  const tiles: Record<string, unknown>[] = [];
  const own = textures[level.id] ?? {};
  const doc = (id: string, key: string, r: Rect, extra: Record<string, unknown>) => ({
    _id: id, name: key, x: ids.px(r[0]), y: ids.px(r[1]), width: ids.px(r[2]), height: ids.px(r[3]),
    levels: [ids.levelId], sort: 0, rotation: 0, alpha: 1, hidden: false, locked: false,
    restrictions: { light: false, weather: false }, occlusion: { modes: [], alpha: 0 },
    video: { loop: true, autoplay: true, volume: 0 },
    texture: { src: own[key] ?? null, anchorX: 0.5, anchorY: 0.5, fit: "fill", scaleX: 1, scaleY: 1, rotation: 0, tint: "#ffffff", alphaThreshold: 0.75, offsetX: 0, offsetY: 0 },
    ...extra
  });
  for (const t of level.tiles) {
    const src = t.src ?? own[t.id];
    if (!src) continue;
    tiles.push({
      ...doc(tileId(ids, level.id, t.id), t.id, t.rect as Rect, {}),
      texture: { ...doc("", t.id, t.rect as Rect, {}).texture, src },
      rotation: t.rot, alpha: t.alpha, hidden: t.hidden,
      elevation: t.overhead ? elevation[1] : elevation[0],
      occlusion: { modes: t.occlusion === "none" ? (t.overhead ? [OCC.fade] : []) : [OCC[t.occlusion]], alpha: 0 },
      sort: t.overhead ? 100 : 10,
      flags: { [ids.moduleId]: { managed: true, level: level.id, tile: t.id, ...(t.revealWith ? { revealWith: t.revealWith } : {}) } }
    });
  }
  // Крыша — тайл над этажом: растворяется, когда фишка под ней. Погода над ней идёт, под ней — нет (restrictions.weather).
  for (const roof of level.roofs) {
    const r = roofRect(level, roof);
    const src = own[roof.id];
    if (!r || !src) continue;
    tiles.push({
      ...doc(tileId(ids, level.id, roof.id), roof.id, r, {}),
      texture: { ...doc("", roof.id, r, {}).texture, src },
      elevation: elevation[1], sort: 200,
      restrictions: { light: false, weather: true },
      occlusion: { modes: [OCC[roof.occlusion]], alpha: roof.alpha },
      flags: { [ids.moduleId]: { managed: true, level: level.id, roof: roof.id } }
    });
  }
  return tiles;
}

export function mechanicsSounds(map: ResolvedMap, level: ResolvedLevel, ids: MechanicsIds, elevation: number) {
  return level.sounds.map((s) => ({
    _id: soundId(ids, level.id, s.id), name: s.id, x: ids.px(s.at[0]), y: ids.px(s.at[1]), elevation, levels: [ids.levelId],
    radius: s.radius * map.spec.grid.distance, path: s.src, repeat: true, volume: s.volume, walls: s.walls, easing: true,
    hidden: s.hidden, locked: false, darkness: { min: 0, max: 1 }, effects: { base: { type: "", intensity: 5 }, muffled: { type: "", intensity: 5 } },
    flags: { [ids.moduleId]: { managed: true, level: level.id, sound: s.id } }
  }));
}
