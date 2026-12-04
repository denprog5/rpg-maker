// Здание по контуру: комнаты по назначению, несущие стены одна над другой (одно разбиение на все этажи), лестница
// в одних и тех же клетках каждого этажа, погреб, крыша над первым этажом, слоты по назначению.
// layoutBuilding — для поселения (inline и levels), generateBuilding — отдельная карта здания (rpgm gen building).
import type { Pack } from "../library/pack.ts";
import type { Rect4 } from "./cells.ts";
import { pickMaterial, PURPOSES, type Purpose, type RoomRole } from "./purpose.ts";
import { THEMES } from "./themes.ts";

export type Side = "s" | "n" | "w" | "e";
type Raw = Record<string, unknown>;

export interface FloorLayout {
  /** ground, upper, upper2…, cellar */
  floor: string;
  areas: Raw[];
  openings: Raw[];
  lights: Raw[];
}

export interface BuildingLayout {
  id: string;
  purpose: Purpose;
  rect: Rect4;
  floors: FloorLayout[];
  /** Клетки лестницы: одни и те же на всех этажах. */
  stairs?: Rect4;
  /** Ячейки разбиения в глобальных клетках: [0] — главная комната. */
  cells: Rect4[];
  front: { a: [number, number]; b: [number, number]; outside: [number, number] };
  slots: Raw[];
  roof: { id: string; areas: string[]; material: string };
  /** Комнаты первого этажа по индексу ячейки. */
  groundAreas: string[];
}

/** Локальная рамка: u — вдоль фасада, v — вглубь от фасада. */
function toGlobal(rect: Rect4, front: Side, [u, v, uw, vd]: Rect4): Rect4 {
  const [x, y, w, h] = rect;
  switch (front) {
    case "s": return [x + u, y + h - v - vd, uw, vd];
    case "n": return [x + u, y + v, uw, vd];
    case "w": return [x + v, y + u, vd, uw];
    case "e": return [x + w - v - vd, y + u, vd, uw];
  }
}

/** Разбиение пятна: главная комната у фасада, остальные — полосой сзади или сбоку, не уже 4 клеток. */
export function partition(rect: Rect4, front: Side, rooms: number): Rect4[] {
  const W = front === "s" || front === "n" ? rect[2] : rect[3];
  const D = front === "s" || front === "n" ? rect[3] : rect[2];
  const extra = rooms - 1;
  if (extra <= 0 || (W < 9 && D < 9)) return [toGlobal(rect, front, [0, 0, W, D])];
  const cells: Rect4[] = [];
  if (D >= 9 && (D >= W * 0.8 || W < 9)) {
    // Полоса сзади: делится вдоль фасада.
    const ds = Math.max(4, Math.min(D - 5, Math.round(D * 0.42)));
    cells.push(toGlobal(rect, front, [0, 0, W, D - ds]));
    const n = Math.max(1, Math.min(extra, Math.floor(W / 4)));
    for (let i = 0; i < n; i++) {
      const u0 = Math.round((W * i) / n), u1 = Math.round((W * (i + 1)) / n);
      cells.push(toGlobal(rect, front, [u0, D - ds, u1 - u0, ds]));
    }
  } else {
    // Полоса сбоку (справа от входа): делится вглубь.
    const ws = Math.max(4, Math.min(W - 5, Math.round(W * 0.38)));
    cells.push(toGlobal(rect, front, [0, 0, W - ws, D]));
    const n = Math.max(1, Math.min(extra, Math.floor(D / 4)));
    for (let i = 0; i < n; i++) {
      const v0 = Math.round((D * i) / n), v1 = Math.round((D * (i + 1)) / n);
      cells.push(toGlobal(rect, front, [W - ws, v0, ws, v1 - v0]));
    }
  }
  return cells;
}

/** Общий отрезок границы двух прямоугольников и дверь шириной 2 посередине. */
export function doorBetween(a: Rect4, b: Rect4, width = 2): { a: [number, number]; b: [number, number] } | undefined {
  const seg = (p0: number, p1: number, q0: number, q1: number) => [Math.max(p0, q0), Math.min(p1, q1)] as const;
  const mk = (fixed: number, lo: number, hi: number, vertical: boolean) => {
    if (hi - lo < width) return undefined;
    const s = Math.floor((lo + hi - width) / 2);
    return vertical ? { a: [fixed, s] as [number, number], b: [fixed, s + width] as [number, number] } : { a: [s, fixed] as [number, number], b: [s + width, fixed] as [number, number] };
  };
  if (a[0] + a[2] === b[0] || b[0] + b[2] === a[0]) {
    const x = a[0] + a[2] === b[0] ? b[0] : a[0];
    const [lo, hi] = seg(a[1], a[1] + a[3], b[1], b[1] + b[3]);
    return mk(x, lo, hi, true);
  }
  if (a[1] + a[3] === b[1] || b[1] + b[3] === a[1]) {
    const y = a[1] + a[3] === b[1] ? b[1] : a[1];
    const [lo, hi] = seg(a[0], a[0] + a[2], b[0], b[0] + b[2]);
    return mk(y, lo, hi, false);
  }
  return undefined;
}

/** Дверь на фасаде главной комнаты и клетка снаружи перед ней. */
function frontDoor(main: Rect4, front: Side, width = 2) {
  const [x, y, w, h] = main;
  if (front === "s" || front === "n") {
    const s = x + Math.floor((w - width) / 2);
    const fy = front === "s" ? y + h : y;
    return { a: [s, fy] as [number, number], b: [s + width, fy] as [number, number], outside: [s, front === "s" ? fy : fy - 1] as [number, number] };
  }
  const s = y + Math.floor((h - width) / 2);
  const fx = front === "e" ? x + w : x;
  return { a: [fx, s] as [number, number], b: [fx, s + width] as [number, number], outside: [front === "e" ? fx : fx - 1, s] as [number, number] };
}

/** Лестница 2 × 2 в глубине главной комнаты, в углу у полосы — подальше от двери и от проёмов. */
function stairsCell(main: Rect4, front: Side, cells: Rect4[]): Rect4 {
  const [x, y, w, h] = main;
  const corners: Rect4[] = [[x + 1, y + 1, 2, 2], [x + w - 3, y + 1, 2, 2], [x + 1, y + h - 3, 2, 2], [x + w - 3, y + h - 3, 2, 2]];
  const door = frontDoor(main, front);
  const dist = (r: Rect4) => Math.hypot(r[0] + 1 - door.a[0], r[1] + 1 - door.a[1]);
  // Подальше от фасада и от дверей в комнаты полосы.
  const doors = cells.slice(1).map((c) => doorBetween(main, c)).filter(Boolean) as { a: [number, number] }[];
  const near = (r: Rect4) => doors.some((d) => Math.abs(d.a[0] - (r[0] + 1)) < 3.5 && Math.abs(d.a[1] - (r[1] + 1)) < 3.5);
  return corners.filter((r) => !near(r)).sort((a, b) => dist(b) - dist(a))[0] ?? corners.sort((a, b) => dist(b) - dist(a))[0];
}

export interface LayoutOptions {
  id: string;
  rect: Rect4;
  purpose: string;
  front?: Side;
  /** Этажей над землёй (1 — только первый). */
  floors?: number;
  cellar?: boolean;
  pack?: Pack;
  name?: string;
}

const roleList = (roles: RoomRole[] | undefined, n: number): RoomRole[] => {
  if (!roles?.length) return [];
  return Array.from({ length: n }, (_, i) => roles[Math.min(i, roles.length - 1)]);
};

export function layoutBuilding(o: LayoutOptions): BuildingLayout {
  const purpose = PURPOSES[o.purpose] ?? PURPOSES.house;
  const front = o.front ?? "s";
  const upperCount = Math.max(0, (o.floors ?? (purpose.upper ? 2 : 1)) - 1);
  const withCellar = o.cellar ?? !!purpose.cellar;
  const rooms = Math.max(purpose.ground.length, upperCount ? purpose.upper?.length ?? 1 : 0, withCellar ? purpose.cellar?.length ?? 1 : 0);
  const cells = partition(o.rect, front, rooms);
  const multi = upperCount > 0 || withCellar;
  const stairs = multi ? stairsCell(cells[0], front, cells) : undefined;
  const p = o.id;
  const floorOf = (floor: string, roles: RoomRole[]): FloorLayout => {
    const list = roleList(roles, cells.length);
    const areas = cells.map((c, i) => {
      const role = list[i] ?? list[list.length - 1];
      const theme = role.theme ? THEMES[role.theme] : undefined;
      const floorMat = pickMaterial(o.pack, theme?.floor ?? "wood", "wood", "oak", "stone");
      return {
        id: `${p}-${floor}-${i + 1}`, name: role.name, kind: role.theme ? "room" : "corridor", rect: c, floor: floorMat,
        ...(role.theme ? { theme: role.theme } : {}), function: role.function,
        // Комнаты здания — не арена: бой в таверне автор включает сам (combat: true и слот encounter).
        combat: false
      };
    });
    const openings = cells.slice(1).map((c, i) => {
      const d = doorBetween(cells[0], c);
      return d ? { id: `${p}-${floor}-d${i + 1}`, ...d, kind: "door" } : undefined;
    }).filter(Boolean) as Raw[];
    const lights = cells.map((c, i) => ({ id: `${p}-${floor}-l${i + 1}`, at: [c[0] + c[2] - 1, c[1] + 1], preset: purpose.light }));
    return { floor, areas, openings, lights };
  };
  const floors: FloorLayout[] = [floorOf("ground", purpose.ground)];
  for (let k = 1; k <= upperCount; k++) floors.push(floorOf(k === 1 ? "upper" : `upper${k}`, purpose.upper ?? purpose.ground));
  if (withCellar) floors.push(floorOf("cellar", purpose.cellar ?? [{ role: "cellar", name: "Погреб", theme: "storage", function: ["cellar"] }]));
  const groundAreas = floors[0].areas.map((a) => a.id as string);
  const slots = purpose.slots.map((s) => ({
    id: `${p}-${s.id}`, kind: s.kind, mode: "open", area: groundAreas[Math.min(s.room, groundAreas.length - 1)],
    ...(s.role ? { role: s.role } : {}), ...(s.type ? { type: s.type } : {}), ...(s.posture ? { posture: s.posture } : {}),
    ...(s.hint ? { hint: s.hint } : {}), ...(s.tags?.length ? { tags: s.tags } : {}), ...(s.safety ? { safety: s.safety } : {}), ...(s.wealth ? { wealth: s.wealth } : {})
  }));
  return {
    id: p, purpose, rect: o.rect, floors, stairs, cells, front: frontDoor(cells[0], front), slots, groundAreas,
    roof: { id: `${p}-roof`, areas: groundAreas, material: purpose.roof }
  };
}

export interface BuildingMapOptions {
  id: string;
  name?: string;
  style: string;
  purpose: string;
  /** Пятно здания: ширина × глубина. По умолчанию — из таблицы назначения. */
  size?: [number, number];
  floors?: number;
  cellar?: boolean;
  seed: number;
  pack?: Pack;
}

/** Карта одного здания: двор шириной 4 клетки вокруг, вход с запада, выход на восток, крыша над первым этажом. */
export function generateBuilding(o: BuildingMapOptions) {
  const purpose = PURPOSES[o.purpose];
  if (!purpose) throw new Error(`Неизвестное назначение здания ${o.purpose}: ${Object.keys(PURPOSES).join(", ")}`);
  const [bw, bh] = o.size ?? purpose.size;
  if (bw < 6 || bh < 6) throw new Error("Здание не меньше 6 × 6 клеток");
  const margin = 4;
  const cols = bw + margin * 2, rows = bh + margin * 2 + 1;
  const rect: Rect4 = [margin, margin, bw, bh];
  const layout = layoutBuilding({ id: "b", rect, purpose: o.purpose, front: "s", floors: o.floors, cellar: o.cellar, pack: o.pack });
  const yardFloor = pickMaterial(o.pack, "grass", "dirt", "cobble");
  // Двор — рамка вокруг пятна здания из четырёх прямоугольников.
  const yardRects: Rect4[] = [[0, 0, cols, margin], [0, margin + bh, cols, rows - margin - bh], [0, margin, margin, bh], [margin + bw, margin, cols - margin - bw, bh]];
  const elevation = (floor: string) => floor === "cellar" ? [-3, 0] : floor === "ground" ? [0, 3] : [3 * Number(floor.replace("upper", "") || 1), 3 * Number(floor.replace("upper", "") || 1) + 3];
  const NAMES: Record<string, string> = { ground: "Первый этаж", upper: "Второй этаж", upper2: "Третий этаж", cellar: "Погреб" };
  const levels = layout.floors.map((f) => {
    const ground = f.floor === "ground";
    return {
      id: f.floor, name: NAMES[f.floor] ?? f.floor, elevation: elevation(f.floor),
      areas: ground ? [...f.areas, { id: "yard", name: "Двор", kind: "yard", rects: yardRects, floor: yardFloor, quiet: true }] : f.areas,
      openings: ground ? [...f.openings, { id: "front-door", a: layout.front.a, b: layout.front.b, kind: "door" }] : f.openings,
      lights: f.lights,
      ...(ground ? { roofs: [layout.roof], slots: layout.slots, buildings: [{ id: "b", name: o.name ?? purpose.name, purpose: purpose.id, rect, areas: layout.groundAreas, interior: layout.floors.length > 1 ? "levels" : "inline", roof: layout.roof.id }] } : {})
    };
  });
  const cy = Math.floor(rows / 2) - 1;
  // Выход на улицу: по этой точке кампания (или api.instantiate для дома по шаблону) связывает здание с дверью
  // в поселении. Прибытие — площадка двора перед входной дверью, выход — нижний край двора напротив неё.
  const doorX = layout.front.a[0] - 1;
  const street = { id: "street", name: "На улицу", kind: "door", enter: [doorX, rows - 1, 4, 1], arrive: [doorX, margin + bh, 4, 2], facing: "n", ask: true, mode: "token" };
  (levels[0] as Raw).portals = [street];
  return {
    id: o.id, name: o.name ?? purpose.name, version: "1", approval: "draft", scale: "tactical", style: o.style,
    grid: { cols, rows, cell: 100, distance: 1.5, units: "m" },
    environment: { darkness: 0.2, globalLight: false, fog: "individual" },
    entrance: { a: [0, cy], b: [0, cy + 3] },
    exit: { a: [cols, cy], b: [cols, cy + 3] },
    spawn: [0, cy, 3, 3],
    route: { width: 3 },
    party: 5,
    levels,
    ...(layout.stairs ? { stairs: [{ id: "stairs", name: "Лестница", kind: "stairs", rect: layout.stairs, levels: layout.floors.map((f) => f.floor) }] } : {})
  };
}
