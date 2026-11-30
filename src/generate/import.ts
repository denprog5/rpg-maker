// Импорт планов из внешних генераторов в MapSpec.
// watabou One Page Dungeon (JSON): rects — все клетки пола (комнаты, коридоры, клетки дверей), doors — клетка
//   двери x,y и направление прохода dir; тип 0 проход, 1 дверь, 2 арка, 3 вход-лестница, 4 решётка, 5 запертая,
//   6 потайная, 7 заколоченная, 8 выход-лестница, 9 ступени. notes — {text, ref, pos}, columns, water — клетки.
// donjon (JSON): cells — матрица битовых флагов (2 комната, 4 коридор, 0x20 вход, 0x10000… двери),
//   rooms[].doors.{north,south,east,west}[] — {row, col, type}; settings.bleed — сдвиг.
// Коридоры оригиналов шириной в 1 клетку, поэтому план масштабируется (по умолчанию × 2) и ширина маршрута
// равна масштабу; отклонение от правила P1 записывается в waivers.
import { readFileSync } from "node:fs";
import { LabelGrid, areaGeometry } from "./cells.ts";

export interface ImportOptions {
  id: string;
  name?: string;
  style: string;
  scale?: number;
}

interface Door { x: number; y: number; vertical: boolean; kind: string; state?: string; door?: string }

function buildFromCells(opts: ImportOptions, cols: number, rows: number, floor: (x: number, y: number) => boolean, doors: Door[], extras: {
  spawn?: [number, number];
  notes?: { x: number; y: number; text: string }[];
  columns?: [number, number][];
  water?: [number, number][];
  title?: string;
}) {
  const s = opts.scale ?? 2;
  const C = cols * s + 2;
  const R = rows * s + 2;
  const grid = new LabelGrid(C, R);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (floor(x, y)) grid.fillRect([x * s + 1, y * s + 1, s, s], 0);
  const mid = Math.floor(s / 2);
  const walls: Record<string, unknown>[] = [];
  const openings: Record<string, unknown>[] = [];
  doors.forEach((d, i) => {
    if (d.kind === "open") return;
    // Дверь посередине клетки двери, поперёк прохода; под ней — короткая стена, на которой лежит проём.
    const a: [number, number] = d.vertical ? [d.x * s + 1 + mid, d.y * s + 1] : [d.x * s + 1, d.y * s + 1 + mid];
    const b: [number, number] = d.vertical ? [a[0], a[1] + s] : [a[0] + s, a[1]];
    walls.push({ a, b });
    openings.push({ id: `door-${i + 1}`, a, b, kind: d.kind, ...(d.state ? { state: d.state } : {}), ...(d.door ? { door: d.door } : {}) });
  });
  const geo = areaGeometry(grid, 0);
  if (!geo) throw new Error("В плане нет клеток пола");
  const props = (extras.columns ?? []).map(([x, y], i) => ({ id: `column-${i + 1}`, asset: "pillar", at: [x * s + 1 + (s - 1) / 2, y * s + 1 + (s - 1) / 2] }));
  const decals = (extras.water ?? []).map(([x, y]) => ({ asset: "decal-puddle", at: [x * s + 1, y * s + 1], size: [s, s / 2], opacity: 0.8 }));
  const lights: Record<string, unknown>[] = [];
  for (let y = 1; y < R; y += 8) for (let x = 1; x < C; x += 8) if (grid.get(x, y) === 0) lights.push({ at: [x + 0.5, y + 0.5], preset: "torch" });
  const spawn = extras.spawn ? [Math.max(0, extras.spawn[0] * s + 1 - mid), Math.max(0, extras.spawn[1] * s + 1 - mid), Math.max(s, 2), Math.max(s, 2)] : undefined;
  const notes = (extras.notes ?? []).map((n) => `${n.text}`).join("\n");
  return {
    id: opts.id,
    name: opts.name ?? extras.title ?? opts.id,
    version: "1",
    approval: "draft",
    style: opts.style,
    grid: { cols: C, rows: R, cell: 100, distance: 1.5, units: "m" },
    environment: { darkness: 0.7, globalLight: false, fog: "individual" },
    ...(spawn ? { spawn } : {}),
    route: { width: Math.min(3, s) },
    party: 5,
    waivers: s < 3 ? { P1: `коридоры оригинала шириной 1 клетка, масштаб × ${s}`, P3: `импорт: площадки у дверей по ширине коридора × ${s}` } : {},
    levels: [{
      id: "main", name: extras.title ?? "План",
      areas: [{ id: "dungeon", name: extras.title ?? "Подземелье", kind: "room", floor: "slate", ...(notes ? { notes } : {}), ...geo }],
      walls, openings, props, decals, lights,
      scatter: [{ assets: ["decal-debris", "decal-cracks", "decal-moss"], density: 0.04, nearWalls: 0.7, seed: 1 }]
    }]
  };
}

export function importWatabou(json: any, opts: ImportOptions) {
  const rects: { x: number; y: number; w: number; h: number }[] = json.rects ?? [];
  if (!rects.length) throw new Error("В JSON нет rects — это не экспорт One Page Dungeon");
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  const cols = maxX - minX;
  const rows = maxY - minY;
  const cells = new Set<string>();
  for (const r of rects) for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) cells.add(`${x - minX},${y - minY}`);
  const KIND: Record<number, Partial<Door>> = {
    0: { kind: "open" }, 1: { kind: "door" }, 2: { kind: "open" }, 3: { kind: "open" }, 4: { kind: "door", state: "locked", door: "portcullis" },
    5: { kind: "door", state: "locked" }, 6: { kind: "secret" }, 7: { kind: "door", state: "locked" }, 8: { kind: "open" }, 9: { kind: "door" }
  };
  let spawn: [number, number] | undefined;
  const doors: Door[] = (json.doors ?? []).map((d: any) => {
    const x = d.x - minX;
    const y = d.y - minY;
    if (d.type === 3 && !spawn) spawn = [x, y];
    cells.add(`${x},${y}`);
    // dir — направление прохода; дверь перпендикулярна ему.
    return { x, y, vertical: Math.abs(d.dir?.x ?? 0) > 0, ...(KIND[d.type] ?? { kind: "door" }) } as Door;
  });
  return buildFromCells(opts, cols, rows, (x, y) => cells.has(`${x},${y}`), doors, {
    spawn,
    title: json.title,
    notes: (json.notes ?? []).map((n: any) => ({ x: n.pos?.x ?? 0, y: n.pos?.y ?? 0, text: `${n.ref ?? ""} ${n.text ?? ""}`.trim() })),
    columns: (json.columns ?? []).map((c: any) => [Math.floor(c.x - minX), Math.floor(c.y - minY)] as [number, number]),
    water: (json.water ?? []).map((c: any) => [c.x - minX, c.y - minY] as [number, number])
  });
}

export function importDonjon(json: any, opts: ImportOptions) {
  const cells: number[][] = json.cells;
  if (!Array.isArray(cells) || !cells.length) throw new Error("В JSON нет cells — это не экспорт donjon");
  const bleed = json.settings?.bleed ?? 0;
  const rows = cells.length;
  const cols = cells[0].length;
  const DOORISH = 0x20 | 0x10000 | 0x20000 | 0x40000 | 0x80000 | 0x100000 | 0x200000 | 0x400000 | 0x800000;
  const walkable = (x: number, y: number) => {
    const v = cells[y]?.[x] ?? 0;
    return (v & 0x6) !== 0 || (v & DOORISH) !== 0;
  };
  const KIND: Record<string, Partial<Door>> = {
    door: { kind: "door" }, locked: { kind: "door", state: "locked" }, trapped: { kind: "door" },
    secret: { kind: "secret" }, portcullis: { kind: "door", state: "locked", door: "portcullis" }, arch: { kind: "open" }
  };
  const doors: Door[] = [];
  const seen = new Set<string>();
  for (const room of json.rooms ?? []) {
    if (!room?.doors) continue;
    for (const [dir, list] of Object.entries(room.doors as Record<string, any[]>)) {
      for (const d of list ?? []) {
        const x = d.col + bleed;
        const y = d.row + bleed;
        if (seen.has(`${x},${y}`)) continue;
        seen.add(`${x},${y}`);
        doors.push({ x, y, vertical: dir === "east" || dir === "west", ...(KIND[d.type] ?? { kind: "door" }) } as Door);
      }
    }
  }
  let spawn: [number, number] | undefined;
  for (let y = 0; y < rows && !spawn; y++) for (let x = 0; x < cols && !spawn; x++) if ((cells[y][x] & 0xC00000) !== 0) spawn = [x, y];
  return buildFromCells(opts, cols, rows, walkable, doors, { spawn, title: json.settings?.name });
}

export function importFile(format: string, file: string, opts: ImportOptions) {
  const json = JSON.parse(readFileSync(file, "utf8"));
  if (format === "watabou") return importWatabou(json, opts);
  if (format === "donjon") return importDonjon(json, opts);
  throw new Error(`Неизвестный формат ${format}: поддерживаются watabou и donjon`);
}
