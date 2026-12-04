// Поселение одной сценой: улицы, площадь, река с мостом, частокол, участки вдоль улиц и здания по таблице размера.
// Здание: inline — интерьер на сцене улицы под крышей; levels — ещё этажи и погреб этой же сцены; linked и abstract —
// пятно под крышей и переход у двери (отдельная сцена или шаблон кампании). Слоты, день и ночь — сразу.
import { rng } from "../geometry/grid.ts";
import type { Pack } from "../library/pack.ts";
import { layoutBuilding, type Side } from "./building.ts";
import { areaGeometry, LabelGrid, type Rect4 } from "./cells.ts";
import { pickMaterial, pickWall, PURPOSES, SETTLEMENT_SIZES, streetAsset, streetAssetId } from "./purpose.ts";

export interface SettlementOptions {
  id: string;
  name?: string;
  style: string;
  size: keyof typeof SETTLEMENT_SIZES;
  seed: number;
  river?: boolean;
  wall?: boolean;
  /** Здания только пятном под крышей с переходом: быстрая сцена без интерьеров. */
  simple?: boolean;
  pack?: Pack;
}

type Raw = Record<string, any>;

const LBL = { road: 0, square: 1, river: 2 } as const;

export function generateSettlement(o: SettlementOptions) {
  const size = SETTLEMENT_SIZES[o.size];
  if (!size) throw new Error(`Размер поселения: ${Object.keys(SETTLEMENT_SIZES).join(", ")}`);
  const random = rng(o.seed * 69069 + 1);
  const { cols, rows } = size;
  const grid = new LabelGrid(cols, rows);
  const ry = Math.floor(rows / 2) - 2;
  const rx = Math.floor(cols / 2) - 2;
  const road: Rect4[] = [[0, ry, cols, 4]];
  if (o.size !== "hamlet") road.push([rx, o.size === "town" ? 0 : 3, 4, o.size === "town" ? rows : rows - 6]);
  const sq: Rect4 | undefined = o.size === "hamlet" ? undefined : o.size === "town" ? [rx - 7, ry - 5, 18, 14] : [rx - 5, ry - 3, 14, 10];
  const riverX = Math.floor(cols * 0.8);
  if (o.river) grid.fillRect([riverX, 0, 3, rows], LBL.river);
  for (const r of road) grid.fillRect(r, LBL.road);
  // Площадь — поверх перекрёстка: дороги сходятся в неё.
  if (sq) grid.fillRect(sq, LBL.square);

  // ── Участки: пятно здания фасадом к улице или площади, отступ 1 клетка, между зданиями 2 ──
  const taken: Rect4[] = [];
  const clear = (r: Rect4, pad: number) => {
    if (r[0] < 2 || r[1] < 2 || r[0] + r[2] > cols - 2 || r[1] + r[3] > rows - 2) return false;
    for (let y = r[1] - 1; y < r[1] + r[3] + 1; y++) for (let x = r[0] - 1; x < r[0] + r[2] + 1; x++) if (grid.get(x, y) >= 0) return false;
    return !taken.some((t) => r[0] < t[0] + t[2] + pad && t[0] < r[0] + r[2] + pad && r[1] < t[1] + t[3] + pad && t[1] < r[1] + r[3] + pad);
  };
  /** Перед фасадом три клетки свободной земли: туда встаёт группа у двери. */
  const frontClear = (r: Rect4, side: Side) => {
    const [x, y, w, h] = r;
    const strip: Rect4 = side === "s" ? [x, y + h, w, 3] : side === "n" ? [x, y - 3, w, 3] : side === "e" ? [x + w, y, 3, h] : [x - 3, y, 3, h];
    if (strip[0] < 0 || strip[1] < 0 || strip[0] + strip[2] > cols || strip[1] + strip[3] > rows) return false;
    for (let j = strip[1]; j < strip[1] + strip[3]; j++) for (let i = strip[0]; i < strip[0] + strip[2]; i++) if (grid.get(i, j) === LBL.river) return false;
    return !taken.some((t) => strip[0] < t[0] + t[2] && t[0] < strip[0] + strip[2] && strip[1] < t[1] + t[3] && t[1] < strip[1] + strip[3]);
  };
  const center: [number, number] = sq ? [sq[0] + sq[2] / 2, sq[1] + sq[3] / 2] : [cols / 2, ry + 2];
  const fronts: { side: Side; edge: Rect4 }[] = [];
  const along = (r: Rect4) => {
    fronts.push({ side: "s", edge: [r[0], r[1], r[2], 0] }, { side: "n", edge: [r[0], r[1] + r[3], r[2], 0] });
    fronts.push({ side: "e", edge: [r[0], r[1], 0, r[3]] }, { side: "w", edge: [r[0] + r[2], r[1], 0, r[3]] });
  };
  for (const r of road) along(r);
  if (sq) along(sq);
  const candidates = (w: number, d: number) => {
    const out: { rect: Rect4; side: Side; dist: number }[] = [];
    for (const f of fronts) {
      const [ex, ey, ew, eh] = f.edge;
      if (f.side === "s" || f.side === "n") {
        for (let x = ex; x + w <= ex + ew; x++) {
          const y = f.side === "s" ? ey - 1 - d : ey + 1;
          out.push({ rect: [x, y, w, d], side: f.side, dist: 0 });
        }
      } else {
        for (let y = ey; y + w <= ey + eh; y++) {
          const x = f.side === "e" ? ex - 1 - d : ex + 1;
          out.push({ rect: [x, y, d, w], side: f.side, dist: 0 });
        }
      }
    }
    for (const c of out) c.dist = Math.hypot(c.rect[0] + c.rect[2] / 2 - center[0], c.rect[1] + c.rect[3] / 2 - center[1]) + random() * 6;
    return out.sort((a, b) => a.dist - b.dist);
  };
  /** Запасной участок во втором ряду: где угодно на свободной земле, фасадом к ближайшей улице. */
  const backRow = (w: number, d: number) => {
    const out: { rect: Rect4; side: Side; dist: number }[] = [];
    for (let y = 2; y < rows - 2; y += 2) for (let x = 2; x < cols - 2; x += 2) {
      const toRoad = y + d / 2 < ry ? "s" : "n";
      out.push({ rect: [x, y, w, d], side: toRoad, dist: Math.hypot(x + w / 2 - center[0], y + d / 2 - center[1]) + random() * 4 });
    }
    return out.sort((a, b) => a.dist - b.dist);
  };

  const street: Raw = { id: "street", name: "Улицы", elevation: [0, 3], areas: [], openings: [], lights: [], roofs: [], slots: [], buildings: [], portals: [], props: [], scatter: [], hazards: [] };
  const upper: Raw = { id: "upper", name: "Верхние этажи", elevation: [3, 6], areas: [], openings: [], lights: [] };
  const cellar: Raw = { id: "cellar", name: "Погреба", elevation: [-3, 0], areas: [], openings: [], lights: [] };
  const stairs: Raw[] = [];
  const counts = new Map<string, number>();
  const placed: { id: string; purpose: string }[] = [];
  for (const purposeId of size.buildings) {
    const purpose = PURPOSES[purposeId];
    const [w, d] = purpose.size;
    const fits = (c: { rect: Rect4; side: Side }) => clear(c.rect, 2) && frontClear(c.rect, c.side);
    const spot = candidates(w, d).find(fits) ?? backRow(w, d).find(fits);
    if (!spot) continue;
    taken.push(spot.rect);
    const n = (counts.get(purposeId) ?? 0) + 1;
    counts.set(purposeId, n);
    const id = n > 1 ? `${purposeId}-${n}` : purposeId;
    const name = n > 1 ? `${purpose.name} ${n}` : purpose.name;
    const interior = o.simple && purpose.interior !== "linked" ? "abstract" : purpose.interior;
    placed.push({ id, purpose: purposeId });
    if (interior === "inline" || interior === "levels") {
      const lay = layoutBuilding({ id, rect: spot.rect, purpose: purposeId, front: spot.side, floors: interior === "levels" ? 2 : 1, cellar: interior === "levels" && !!purpose.cellar, pack: o.pack });
      for (const f of lay.floors) {
        const target = f.floor === "ground" ? street : f.floor === "cellar" ? cellar : upper;
        target.areas.push(...f.areas);
        target.openings.push(...f.openings);
        target.lights.push(...f.lights);
      }
      street.openings.push({ id: `${id}-front`, a: lay.front.a, b: lay.front.b, kind: "door" });
      street.roofs.push(lay.roof);
      street.slots.push(...lay.slots);
      street.buildings.push({ id, name, purpose: purposeId, rect: spot.rect, areas: lay.groundAreas, interior, roof: lay.roof.id });
      if (lay.stairs) stairs.push({ id: `${id}-stairs`, name: `Лестница: ${name}`, kind: "stairs", rect: lay.stairs, levels: lay.floors.map((f) => (f.floor === "ground" ? "street" : f.floor === "cellar" ? "cellar" : "upper")) });
    } else {
      // Пятно без интерьера: крыша над пустотой и переход у двери.
      const door = doorFront(spot.rect, spot.side);
      street.roofs.push({ id: `${id}-roof`, rect: spot.rect, material: purpose.roof });
      street.portals.push({ id: `${id}-door`, name, kind: "door", enter: door.enter, arrive: door.arrive, ask: true, mode: "token" });
      street.buildings.push({ id, name, purpose: purposeId, rect: spot.rect, interior, portal: `${id}-door`, roof: `${id}-roof`, ...(interior === "abstract" ? { template: purposeId } : {}) });
      if (interior === "abstract") for (const s of purpose.slots) street.slots.push({ id: `${id}-${s.id}`, kind: s.kind, mode: "open", rect: door.arrive, ...(s.role ? { role: s.role } : {}), ...(s.posture ? { posture: s.posture } : {}) });
    }
  }

  // ── Улицы, площадь, река, дворы ──
  const groundFloor = pickMaterial(o.pack, "grass", "dirt");
  // Улица должна отличаться от дворов: без травы в паке дворы — грунт, улица — брусчатка.
  const roadFloor = o.size === "town" || groundFloor !== "grass" ? pickMaterial(o.pack, "cobble", "flagstone", "dirt") : pickMaterial(o.pack, "dirt", "cobble");
  const squareFloor = pickMaterial(o.pack, "flagstone", "cobble", "stone");
  const yardWall = o.wall ? pickWall(o.pack, "palisade", "timber", "fence") : undefined;
  const yard = (id: string, name: string, floor: string, label: number) => {
    const geo = areaGeometry(grid, label);
    return geo ? { id, name, kind: "yard", floor, quiet: true, ...(yardWall ? { wall: yardWall } : {}), ...geo } : undefined;
  };
  // Дворы: всё, что не улица, не площадь, не река и не пятно здания.
  const GROUNDS = 3;
  for (const t of taken) grid.fillRect(t, 99);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (grid.get(x, y) < 0) grid.set(x, y, GROUNDS);
  const yards = [
    yard("road", "Дорога", roadFloor, LBL.road),
    sq ? yard("square", "Площадь", squareFloor, LBL.square) : undefined,
    o.river ? yard("river", "Река", pickMaterial(o.pack, "water", "slate"), LBL.river) : undefined,
    yard("grounds", "Дворы", groundFloor, GROUNDS)
  ].filter(Boolean) as Raw[];
  for (const a of yards) a.openTo = yards.filter((b) => b !== a).map((b) => b.id);
  street.areas.unshift(...yards);
  if (o.river) {
    const geo = areaGeometry(grid, LBL.river);
    const rects = geo && ("rects" in geo ? geo.rects : [geo.rect]);
    street.hazards.push({ id: "river-current", name: "Быстрая река", preset: "deep-water", rects, severity: "setback", text: "Течение сносит" });
  }

  // ── Площадь: колодец, лотки, фонари; улица: деревья, кусты, поленницы ──
  const needs: string[] = [];
  if (o.pack && !o.pack.spec.materials.grass) needs.push("материал grass");
  if (o.pack && o.river && !o.pack.spec.materials.water) needs.push("материал water");
  const asset = (role: string) => { const a = streetAsset(o.pack, role); if (!a) needs.push(role); return a; };
  const lampIds: string[] = [];
  if (sq) {
    const well = asset("well") ? streetAssetId(o.pack, "well") : undefined;
    if (well) street.props.push({ id: "well", asset: well, at: [sq[0] + sq[2] / 2 - 0.5, sq[1] + 1.5] });
    for (const [i, [x, y]] of ([[sq[0] + 0.5, sq[1] + 0.5], [sq[0] + sq[2] - 0.5, sq[1] + sq[3] - 0.5]] as [number, number][]).entries()) {
      lampIds.push(`lamp-${i + 1}`);
      street.lights.push({ id: `lamp-${i + 1}`, at: [x, y], preset: "lamp", off: true });
    }
    street.slots.push(
      { id: "square-crowd", kind: "inhabitant", mode: "open", area: "square", role: "villager", posture: "working" },
      { id: "notice-board", kind: "board", mode: "open", area: "square", hint: "доска объявлений: здесь группа узнаёт о делах" },
      { id: "market", kind: "shop", mode: "open", area: "square", type: "market" }
    );
  }
  const scatter = (role: string, density: number, areas: string[], extra: Raw = {}) => {
    const a = asset(role);
    if (a) street.scatter.push({ assets: [a], density, areas, layer: "props", rotate: "random", ...extra });
  };
  scatter("tree", 0.012, ["grounds"], { nearWalls: 0.2, spacing: 4, maxSize: 3 });
  scatter("bush", 0.015, ["grounds"], { nearWalls: 0.6, spacing: 2 });
  scatter("woodpile", 0.004, ["grounds"], { nearWalls: 0.9, place: "wall", spacing: 6 });
  if (sq) scatter("stall", 0.01, ["square"], { nearWalls: 0.8, spacing: 4, max: o.size === "town" ? 6 : 3 });
  const grass = streetAsset(o.pack, "grass");
  if (grass) street.scatter.push({ assets: [grass], density: 0.05, areas: ["grounds"], nearWalls: 0.3 });

  // Хутор без таверны и лавки: ночлег и мена — у старосты.
  if (o.size === "hamlet" && placed.some((b) => b.id === "elder")) {
    const area = street.buildings.find((b: Raw) => b.id === "elder")?.areas?.[0];
    if (area) street.slots.push({ id: "elder-lodging", kind: "rest", mode: "open", area, safety: "risky" }, { id: "barter", kind: "shop", mode: "open", area, type: "barter", wealth: "poor" });
  }

  // ── Ворота и стража ──
  if (o.wall) {
    street.slots.push(
      { id: "gate-west-guard", kind: "inhabitant", mode: "open", rect: [1, ry, 2, 4], role: "guard", posture: "stationed" },
      { id: "raid-west", kind: "entry", mode: "open", rect: [0, ry, 2, 4], wave: 1 },
      { id: "gate-east-guard", kind: "inhabitant", mode: "open", rect: [cols - 3, ry, 2, 4], role: "guard", posture: "stationed" }
    );
  }

  // Концы главной дороги — точки перехода всей группой: кампания связывает их с местом на глобальной карте.
  street.portals.push(
    { id: "road-west", name: "Дорога на запад", kind: "road", enter: [0, ry, 1, 4], arrive: [1, ry, 3, 4], facing: "e", ask: true, mode: "party" },
    { id: "road-east", name: "Дорога на восток", kind: "road", enter: [cols - 1, ry, 1, 4], arrive: [cols - 4, ry, 3, 4], facing: "w", ask: true, mode: "party" }
  );

  const levels = [street, ...(upper.areas.length ? [upper] : []), ...(cellar.areas.length ? [cellar] : [])];
  for (const l of levels) for (const k of Object.keys(l)) if (Array.isArray(l[k]) && !l[k].length && k !== "areas") delete l[k];
  return {
    spec: {
      id: o.id, name: o.name ?? (o.size === "town" ? "Городок" : o.size === "village" ? "Деревня" : "Хутор"), version: "1", approval: "draft",
      scale: "settlement", style: o.style,
      // Сторона фона не больше 8192 px: городок — клетка 80 px.
      grid: { cols, rows, cell: Math.min(100, Math.floor(8192 / Math.max(cols, rows) / 10) * 10), distance: 1.5, units: "m" },
      environment: { darkness: 0, globalLight: true, fog: "none" },
      ambience: {
        day: { darkness: 0, globalLight: true },
        night: { darkness: 0.85, globalLight: false, lights: lampIds },
        start: "day"
      },
      entrance: { a: [0, ry], b: [0, ry + 4] },
      exit: { a: [cols, ry], b: [cols, ry + 4] },
      spawn: [1, ry, 3, 3],
      route: { width: 3, level: "street" },
      party: 5,
      levels,
      ...(stairs.length ? { stairs } : {})
    },
    buildings: placed,
    needs: [...new Set(needs)]
  };
}

/** Переход у двери здания без интерьера: вход — клетки перед фасадом, прибытие — площадка 3 × 2 за ними. */
function doorFront(rect: Rect4, side: Side) {
  const [x, y, w, h] = rect;
  const cx = x + Math.floor(w / 2) - 1, cy = y + Math.floor(h / 2) - 1;
  switch (side) {
    case "s": return { enter: [cx, y + h, 2, 1] as Rect4, arrive: [cx, y + h, 2, 3] as Rect4 };
    case "n": return { enter: [cx, y - 1, 2, 1] as Rect4, arrive: [cx, y - 3, 2, 3] as Rect4 };
    case "e": return { enter: [x + w, cy, 1, 2] as Rect4, arrive: [x + w, cy, 3, 2] as Rect4 };
    case "w": return { enter: [x - 1, cy, 1, 2] as Rect4, arrive: [x - 3, cy, 3, 2] as Rect4 };
  }
}
