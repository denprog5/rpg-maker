// Карты для встреч в пути: небольшие тактические поля с тегами местности. ИИ-мастер берёт подходящую, когда в дороге
// случается бой. Укрытия — уличные предметы пака (деревья, кусты, телеги, камни); чего нет, то в списке «нужны ассеты».
import { rng } from "../geometry/grid.ts";
import type { Pack } from "../library/pack.ts";
import type { Rect4 } from "./cells.ts";
import { assetCells, pickMaterial, pickWall, streetAssetId } from "./purpose.ts";

export const ENCOUNTER_KINDS = ["road", "clearing", "ford", "camp", "cave-mouth", "ruins", "alley"] as const;
export type EncounterKind = (typeof ENCOUNTER_KINDS)[number];

const NAMES: Record<EncounterKind, string> = {
  road: "Засада на дороге", clearing: "Лесная поляна", ford: "Брод", camp: "Лагерь", "cave-mouth": "Вход в пещеру", ruins: "Развалины", alley: "Переулок"
};
const TAGS: Record<EncounterKind, string[]> = {
  road: ["encounter", "road", "forest"], clearing: ["encounter", "forest"], ford: ["encounter", "river"], camp: ["encounter", "camp", "wilderness"],
  "cave-mouth": ["encounter", "cave", "hills"], ruins: ["encounter", "ruins"], alley: ["encounter", "town", "urban"]
};

export interface EncounterOptions { id: string; kind: EncounterKind; style: string; seed: number; pack?: Pack; name?: string }

export function generateEncounter(o: EncounterOptions) {
  if (!ENCOUNTER_KINDS.includes(o.kind)) throw new Error(`Вид встречи: ${ENCOUNTER_KINDS.join(", ")}`);
  const random = rng(o.seed * 2246822519 + 3);
  const cols = 32, rows = 24;
  const mid = Math.floor(rows / 2) - 2;
  const needs = new Set<string>();
  const grass = pickMaterial(o.pack, "grass", "dirt");
  const dirt = pickMaterial(o.pack, "dirt", "cobble");
  const areas: Record<string, unknown>[] = [];
  const props: Record<string, unknown>[] = [];
  const hazards: Record<string, unknown>[] = [];
  const lights: Record<string, unknown>[] = [];
  const portals: Record<string, unknown>[] = [];
  const taken: Rect4[] = [];
  const free = (r: Rect4, pad = 1) => !taken.some((t) => r[0] < t[0] + t[2] + pad && t[0] < r[0] + r[2] + pad && r[1] < t[1] + t[3] + pad && t[1] < r[1] + r[3] + pad);
  // Полоса маршрута (3 клетки) от входа к выходу держится свободной.
  const lane: Rect4 = [0, mid, cols, 4];
  taken.push(lane);
  /** Укрытия: count предметов роли в области, не на маршруте и не вплотную друг к другу. */
  const cover = (role: string, count: number, zone: Rect4, size = 1) => {
    // Укрытие не больше size + 1 клетки: огромная крона библиотечного дерева закрыла бы поле и вылезла за край.
    if (!streetAssetId(o.pack, role, 0, size + 1)) { needs.add(role); return; }
    for (let k = 0, tries = 0; k < count && tries < 200; tries++) {
      const asset = streetAssetId(o.pack, role, k, size + 1)!;
      const [w, h] = assetCells(o.pack, asset, size);
      const x = zone[0] + Math.floor(random() * Math.max(1, zone[2] - w)), y = zone[1] + Math.floor(random() * Math.max(1, zone[3] - h));
      const r: Rect4 = [x, y, w, h];
      if (!free(r) || !onFloor(r)) continue;
      taken.push(r);
      props.push({ id: `${role}-${++k}`, asset, at: [x, y], size: [w, h] });
    }
  };
  const wall = pickWall(o.pack, "cave", "stone");
  /** Клетки прямоугольника — на полу какой-нибудь площади (а не в пустоте между домами переулка). */
  const onFloor = (r: Rect4) => {
    const rects = areas.flatMap((a) => ((a as { rects?: Rect4[] }).rects ?? [(a as { rect: Rect4 }).rect]));
    for (let y = r[1]; y < r[1] + r[3]; y++) for (let x = r[0]; x < r[0] + r[2]; x++) {
      if (!rects.some((q) => x >= q[0] && y >= q[1] && x < q[0] + q[2] && y < q[1] + q[3])) return false;
    }
    return true;
  };
  switch (o.kind) {
    case "road":
    case "clearing": {
      areas.push({ id: "field", name: NAMES[o.kind], kind: "yard", rect: [0, 0, cols, rows], floor: grass, combat: true });
      if (o.kind === "road") areas.splice(0, 1,
        { id: "verge-n", name: "Обочина", kind: "yard", rect: [0, 0, cols, mid], floor: grass, openTo: ["road", "verge-s"], combat: false },
        { id: "road", name: "Дорога", kind: "yard", rect: [0, mid, cols, 4], floor: dirt, openTo: ["verge-n", "verge-s"], combat: true },
        { id: "verge-s", name: "Обочина", kind: "yard", rect: [0, mid + 4, cols, rows - mid - 4], floor: grass, openTo: ["road", "verge-n"], combat: false });
      cover("tree", 10, [1, 1, cols - 2, mid - 1], 2);
      cover("tree", 10, [1, mid + 5, cols - 2, rows - mid - 6], 2);
      cover("bush", 8, [1, 1, cols - 2, rows - 2]);
      if (o.kind === "road") cover("cart", 1, [cols / 2 - 3, mid - 3, 6, 2], 2);
      break;
    }
    case "ford": {
      const rx = Math.floor(cols / 2) - 2;
      areas.push(
        { id: "west-bank", name: "Западный берег", kind: "yard", rect: [0, 0, rx, rows], floor: grass, openTo: ["stream"], combat: true },
        { id: "stream", name: "Ручей", kind: "yard", rect: [rx, 0, 5, rows], floor: pickMaterial(o.pack, "water", "slate"), openTo: ["west-bank", "east-bank"], combat: false },
        { id: "east-bank", name: "Восточный берег", kind: "yard", rect: [rx + 5, 0, cols - rx - 5, rows], floor: grass, openTo: ["stream"], combat: false }
      );
      hazards.push({ id: "deep-n", name: "Омут", preset: "deep-water", rect: [rx, 0, 5, mid - 1], severity: "setback" }, { id: "deep-s", name: "Омут", preset: "deep-water", rect: [rx, mid + 5, 5, rows - mid - 5], severity: "setback" });
      hazards.push({ id: "ford-mud", name: "Ил брода", preset: "mud", rect: [rx, mid - 1, 5, 6], severity: "setback" });
      cover("tree", 6, [1, 1, rx - 2, rows - 2], 2);
      cover("bush", 6, [rx + 6, 1, cols - rx - 7, rows - 2]);
      break;
    }
    case "camp": {
      areas.push({ id: "camp", name: NAMES.camp, kind: "yard", rect: [0, 0, cols, rows], floor: grass, combat: true });
      lights.push({ id: "campfire", at: [cols / 2, mid - 3], preset: "brazier" });
      // Место костра свободно: палатка или ящик на огне не встают.
      taken.push([cols / 2 - 1, mid - 4, 2, 2]);
      cover("tent", 3, [4, 2, cols - 8, mid - 3], 3);
      cover("crate", 4, [3, mid + 5, cols - 6, rows - mid - 7]);
      cover("tree", 6, [1, 1, cols - 2, rows - 2], 2);
      break;
    }
    case "cave-mouth": {
      // Скальная стена сверху: пустота; переход «вход в пещеру» у её подножия.
      const top = 8;
      areas.push({ id: "slope", name: "Склон", kind: "yard", rect: [0, top, cols, rows - top], floor: dirt, ...(wall ? { wall } : {}), combat: true });
      areas.push({ id: "mouth", name: "Зев пещеры", kind: "yard", rect: [cols / 2 - 3, top - 4, 6, 4], floor: dirt, openTo: ["slope"], ...(wall ? { wall } : {}) });
      portals.push({ id: "cave", name: "В пещеру", kind: "cave", enter: [cols / 2 - 2, top - 4, 4, 1], arrive: [cols / 2 - 3, top - 3, 6, 3], ask: true, mode: "party" });
      cover("rock", 6, [1, top + 1, cols - 2, rows - top - 2], 2);
      cover("bush", 6, [1, top + 1, cols - 2, rows - top - 2]);
      break;
    }
    case "ruins": {
      areas.push({ id: "ruins", name: NAMES.ruins, kind: "yard", rect: [0, 0, cols, rows], floor: pickMaterial(o.pack, "cobble", "dirt"), combat: true });
      cover("pillar", 6, [2, 2, cols - 4, rows - 4]);
      cover("rubble", 6, [2, 2, cols - 4, rows - 4], 2);
      cover("tree", 3, [1, 1, cols - 2, rows - 2], 2);
      break;
    }
    case "alley": {
      // Узкие проходы между пятнами домов (пустота) — укрытия за углами.
      areas.push({ id: "alley", name: NAMES.alley, kind: "yard", rects: [[0, mid, cols, 4], [8, 0, 3, mid], [20, mid + 4, 3, rows - mid - 4], [14, 0, 4, mid]], floor: pickMaterial(o.pack, "cobble", "dirt"), combat: true });
      cover("barrel", 4, [0, mid, cols, 4]);
      cover("crate", 4, [8, 0, 10, mid]);
      break;
    }
  }
  // Концы тропы: так встречу можно взять местом кампании, а не только шаблоном.
  portals.push(
    { id: "trail-west", name: "Тропа на запад", kind: "road", enter: [0, mid, 1, 4], arrive: [1, mid, 3, 4], facing: "e", ask: true, mode: "party" },
    { id: "trail-east", name: "Тропа на восток", kind: "road", enter: [cols - 1, mid, 1, 4], arrive: [cols - 4, mid, 3, 4], facing: "w", ask: true, mode: "party" }
  );
  const slots: Record<string, unknown>[] = [
    { id: "fight", kind: "encounter", mode: "open", area: (areas.find((a) => a.combat) as { id: string }).id, threat: "medium" },
    { id: "wave-west", kind: "entry", mode: "open", rect: [0, mid, 2, 4], wave: 1 },
    { id: "wave-east", kind: "entry", mode: "open", rect: [cols - 2, mid, 2, 4], wave: 2 }
  ];
  // Где спрятаться: свободная клетка пола рядом с укрытием.
  const hide: Record<string, unknown>[] = [];
  for (const p of props) {
    if (hide.length >= 3) break;
    const [x, y] = p.at as [number, number];
    const [w, h] = p.size as [number, number];
    const spot = ([[x - 1, y], [x + w, y], [x, y - 1], [x, y + h]] as [number, number][]).find(([cx, cy]) => onFloor([cx, cy, 1, 1]) && free([cx, cy, 1, 1], 0));
    if (spot) { hide.push({ id: `hide-${hide.length + 1}`, kind: "hide", mode: "open", at: [spot[0] + 0.5, spot[1] + 0.5] }); taken.push([spot[0], spot[1], 1, 1]); }
  }
  return {
    spec: {
      id: o.id, name: o.name ?? NAMES[o.kind], version: "1", approval: "draft", scale: "tactical", style: o.style, genre: TAGS[o.kind],
      grid: { cols, rows, cell: 100, distance: 1.5, units: "m" },
      environment: { darkness: 0, globalLight: true, fog: "individual" },
      entrance: { a: [0, mid], b: [0, mid + 4] },
      exit: { a: [cols, mid], b: [cols, mid + 4] },
      spawn: [0, mid, 3, 3],
      route: { width: 3 },
      party: 5,
      levels: [{
        id: "field", name: NAMES[o.kind], areas, props: props.map(({ size: _s, ...p }) => p), lights,
        ...(hazards.length ? { hazards } : {}), ...(portals.length ? { portals } : {}),
        slots: [...slots, ...hide]
      }]
    },
    needs: [...needs]
  };
}
