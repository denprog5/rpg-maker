// BSP-подземелье: комнаты в листьях дерева, коридоры шириной маршрута между соседними ветвями,
// двери на переходах комната ↔ коридор, вход слева и выход справа по краю карты.
import { rng } from "../geometry/grid.ts";
import { LabelGrid, areaGeometry, openingAcross, type Rect4 } from "./cells.ts";
import { ROOM_THEMES, THEMES } from "./themes.ts";

export interface DungeonOptions {
  id: string;
  name?: string;
  cols: number;
  rows: number;
  rooms: number;
  seed: number;
  style: string;
  width?: number;
}

interface Node { rect: Rect4; left?: Node; right?: Node; room?: Rect4 }

const randInt = (r: () => number, a: number, b: number) => a + Math.floor(r() * (b - a + 1));

export function generateDungeon(opts: DungeonOptions) {
  const random = rng(opts.seed * 2654435761);
  const W = opts.width ?? 3;
  const { cols, rows } = opts;
  if (cols < 24 || rows < 18) throw new Error("Подземелье требует не меньше 24 × 18 клеток");

  // 1. Разбиение: делим самый большой лист, пока листьев меньше нужного числа комнат.
  const root: Node = { rect: [1, 1, cols - 2, rows - 2] };
  const leaves: Node[] = [root];
  const minLeaf = 9;
  while (leaves.length < opts.rooms) {
    leaves.sort((a, b) => b.rect[2] * b.rect[3] - a.rect[2] * a.rect[3]);
    const idx = leaves.findIndex((l) => l.rect[2] >= minLeaf * 2 || l.rect[3] >= minLeaf * 2);
    if (idx < 0) break;
    const leaf = leaves[idx];
    const [x, y, w, h] = leaf.rect;
    const vertical = w >= minLeaf * 2 && (w > h * 1.15 || h < minLeaf * 2 || random() < 0.5);
    const span = vertical ? w : h;
    const cut = randInt(random, minLeaf, span - minLeaf);
    leaf.left = { rect: vertical ? [x, y, cut, h] : [x, y, w, cut] };
    leaf.right = { rect: vertical ? [x + cut, y, w - cut, h] : [x, y + cut, w, h - cut] };
    leaves.splice(idx, 1, leaf.left, leaf.right);
  }

  // 2. Комнаты внутри листьев с отступом, не меньше 6 × 6, чтобы у двери была площадка 3 × 3.
  const grid = new LabelGrid(cols, rows);
  const rooms: Rect4[] = [];
  for (const leaf of leaves) {
    const [x, y, w, h] = leaf.rect;
    const rw = randInt(random, Math.min(6, w - 2), Math.min(w - 2, 15));
    const rh = randInt(random, Math.min(6, h - 2), Math.min(h - 2, 12));
    const rx = x + randInt(random, 1, Math.max(1, w - rw - 1));
    const ry = y + randInt(random, 1, Math.max(1, h - rh - 1));
    leaf.room = [rx, ry, rw, rh];
    grid.fillRect(leaf.room, rooms.length);
    rooms.push(leaf.room);
  }
  const CORRIDOR = rooms.length;
  const center = (r: Rect4): [number, number] => [Math.floor(r[0] + r[2] / 2), Math.floor(r[1] + r[3] / 2)];

  // 3. Коридоры: L-образная полоса ширины W от центра к центру, вырезается только в пустоте.
  const corridors: [number, number][][] = [];
  const carve = (path: [number, number][]) => {
    const half = Math.floor(W / 2);
    for (let i = 0; i < path.length - 1; i++) {
      const [x0, y0] = path[i];
      const [x1, y1] = path[i + 1];
      const xs = [Math.min(x0, x1) - half, Math.max(x0, x1) + (W - half - 1)];
      const ys = [Math.min(y0, y1) - half, Math.max(y0, y1) + (W - half - 1)];
      for (let y = ys[0]; y <= ys[1]; y++) for (let x = xs[0]; x <= xs[1]; x++) if (grid.get(x, y) < 0 && grid.inside(x, y)) grid.set(x, y, CORRIDOR);
    }
    corridors.push(path);
  };
  const roomsOf = (n: Node): Rect4[] => (n.room ? [n.room] : [...roomsOf(n.left!), ...roomsOf(n.right!)]);
  const half0 = Math.floor(W / 2);
  const inRect = ([px, py]: [number, number], [x, y, w, h]: Rect4, m: number) => px >= x - m && px < x + w + m && py >= y - m && py < y + h + m;
  /** Трасса, при которой полоса ширины W входит в обе комнаты целиком: прямая в зоне перекрытия или угол вне комнат. */
  const corridorPath = (a: Rect4, b: Rect4): [number, number][] | undefined => {
    const [ax, ay] = center(a);
    const [bx, by] = center(b);
    const ox0 = Math.max(a[0], b[0]) + half0 + 1;
    const ox1 = Math.min(a[0] + a[2], b[0] + b[2]) - (W - half0) - 1;
    if (ox0 <= ox1) { const x = Math.floor((ox0 + ox1) / 2); return [[x, ay], [x, by]]; }
    const oy0 = Math.max(a[1], b[1]) + half0 + 1;
    const oy1 = Math.min(a[1] + a[3], b[1] + b[3]) - (W - half0) - 1;
    if (oy0 <= oy1) { const y = Math.floor((oy0 + oy1) / 2); return [[ax, y], [bx, y]]; }
    const elbows: [number, number][] = random() < 0.5 ? [[bx, ay], [ax, by]] : [[ax, by], [bx, ay]];
    for (const e of elbows) if (!inRect(e, a, half0 + 2) && !inRect(e, b, half0 + 2)) return [[ax, ay], e, [bx, by]];
    return undefined;
  };
  const connect = (n: Node) => {
    if (!n.left || !n.right) return;
    connect(n.left);
    connect(n.right);
    const pairs: { a: Rect4; b: Rect4; d: number }[] = [];
    for (const a of roomsOf(n.left)) for (const b of roomsOf(n.right)) {
      const [ax, ay] = center(a);
      const [bx, by] = center(b);
      pairs.push({ a, b, d: Math.abs(ax - bx) + Math.abs(ay - by) });
    }
    pairs.sort((p, q) => p.d - q.d);
    for (const { a, b } of pairs) {
      const path = corridorPath(a, b);
      if (path) { carve(path); return; }
    }
  };
  connect(root);

  // 4. Вход и выход: коридоры от крайних комнат к левому и правому краю.
  const byX = [...rooms].sort((a, b) => center(a)[0] - center(b)[0]);
  const first = byX[0];
  const last = byX[byX.length - 1];
  const [fx, fy] = center(first);
  const [lx, ly] = center(last);
  carve([[fx, fy], [0, fy]]);
  carve([[lx, ly], [cols - 1, ly]]);
  const half = Math.floor(W / 2);

  // 5. Двери на переходах вдоль осевых линий коридоров.
  const openings: Record<string, unknown>[] = [];
  const used = new Set<string>();
  let doorN = 0;
  for (const path of corridors) {
    for (let i = 0; i < path.length - 1; i++) {
      const [x0, y0] = path[i];
      const [x1, y1] = path[i + 1];
      const steps = Math.abs(x1 - x0) + Math.abs(y1 - y0);
      const sx = Math.sign(x1 - x0);
      const sy = Math.sign(y1 - y0);
      for (let s = 0; s < steps; s++) {
        const p: [number, number] = [x0 + sx * s, y0 + sy * s];
        const q: [number, number] = [p[0] + sx, p[1] + sy];
        const la = grid.get(...p);
        const lb = grid.get(...q);
        if (la < 0 || lb < 0 || la === lb) continue;
        const op = openingAcross(grid, p, q, W);
        if (!op) continue;
        const key = `${op.a}-${op.b}`;
        if (used.has(key)) continue;
        used.add(key);
        const roll = random();
        openings.push({
          id: `door-${++doorN}`, a: op.a, b: op.b,
          kind: roll < 0.22 ? "arch" : roll < 0.27 ? "secret" : "door",
          ...(roll > 0.92 ? { state: "locked" } : {})
        });
      }
    }
  }

  // 6. Площади, темы и свет.
  const themes = rooms.map((_, i) => THEMES[ROOM_THEMES[Math.floor(random() * ROOM_THEMES.length)] ?? "storage"]);
  const usedNames = new Map<string, number>();
  const areas = rooms.map((r, i) => {
    const t = themes[i];
    const base = t.names[Math.floor(random() * t.names.length)];
    const n = (usedNames.get(base) ?? 0) + 1;
    usedNames.set(base, n);
    return { id: `room-${i + 1}`, name: n > 1 ? `${base} ${n}` : base, kind: "room", rect: r, floor: t.floor, theme: t.id };
  });
  const corridorGeo = areaGeometry(grid, CORRIDOR);
  if (corridorGeo) areas.push({ id: "corridors", name: "Коридоры", kind: "corridor", floor: "cobble", ...corridorGeo } as never);

  const lights: Record<string, unknown>[] = [];
  rooms.forEach((r, i) => {
    const preset = themes[i].light;
    lights.push({ at: [r[0] + 1, r[1] + 1], preset });
    if (r[2] * r[3] > 50) lights.push({ at: [r[0] + r[2] - 1, r[1] + r[3] - 1], preset });
  });
  for (const path of corridors) {
    for (let i = 0; i < path.length - 1; i++) {
      const [x0, y0] = path[i];
      const [x1, y1] = path[i + 1];
      const len = Math.abs(x1 - x0) + Math.abs(y1 - y0);
      for (let s = 5; s < len; s += 10) {
        const t = s / len;
        const cx = Math.round(x0 + (x1 - x0) * t);
        const cy = Math.round(y0 + (y1 - y0) * t);
        if (grid.get(cx, cy) === CORRIDOR) lights.push({ at: [cx + 0.5, cy + 0.5], preset: "torch" });
      }
    }
  }

  const scatter = [
    ...ROOM_THEMES.filter((t) => themes.some((x) => x.id === t)).map((t, k) => ({
      assets: THEMES[t].scatter, density: 0.05, areas: areas.filter((a) => (a as { theme?: string }).theme === t).map((a) => a.id), nearWalls: 0.7, seed: k + 1
    })),
    ...(corridorGeo ? [{ assets: ["decal-debris", "decal-moss", "decal-puddle"], density: 0.05, areas: ["corridors"], nearWalls: 0.7, seed: 99 }] : [])
  ];

  return {
    id: opts.id,
    name: opts.name ?? `Подземелье ${opts.seed}`,
    version: "1",
    approval: "draft",
    style: opts.style,
    grid: { cols, rows, cell: 100, distance: 1.5, units: "m" },
    environment: { darkness: 0.7, globalLight: false, fog: "individual" },
    entrance: { a: [0, fy - half], b: [0, fy - half + W] },
    exit: { a: [cols, ly - half], b: [cols, ly - half + W] },
    spawn: [first[0] + 1, Math.max(first[1], fy - 1), Math.min(3, first[2] - 1), 3],
    route: { width: W },
    party: 5,
    levels: [{ id: "main", name: "Подземелье", areas, openings, lights, scatter }]
  };
}
