// Пещера: клеточный автомат вокруг гарантированного тоннеля шириной маршрута от левого края к правому.
import { rng } from "../geometry/grid.ts";
import { LabelGrid, areaGeometry } from "./cells.ts";

export interface CaveOptions {
  id: string;
  name?: string;
  cols: number;
  rows: number;
  seed: number;
  style: string;
  width?: number;
  fill?: number;
}

export function generateCave(opts: CaveOptions) {
  const random = rng(opts.seed * 40503 + 7);
  const { cols, rows } = opts;
  const W = opts.width ?? 3;
  const brush = W + 1;
  if (cols < 20 || rows < 14) throw new Error("Пещера требует не меньше 20 × 14 клеток");
  let floor = new Uint8Array(cols * rows);
  const tunnel = new Uint8Array(cols * rows);
  const idx = (x: number, y: number) => y * cols + x;
  for (let y = 1; y < rows - 1; y++) for (let x = 1; x < cols - 1; x++) floor[idx(x, y)] = random() < (opts.fill ?? 0.47) ? 1 : 0;

  // Тоннель: случайное блуждание слева направо, кисть (W+1) × (W+1).
  let y = Math.floor(rows / 2 - brush / 2 + (random() - 0.5) * rows * 0.3);
  const path: [number, number][] = [];
  const minY = 2;
  const maxY = rows - brush - 2;
  y = Math.max(minY, Math.min(maxY, y));
  const startY = y;
  for (let x = 0; x <= cols - brush; ) {
    path.push([x, y]);
    for (let j = 0; j < brush; j++) for (let i = 0; i < brush; i++) tunnel[idx(x + i, y + j)] = 1;
    const roll = random();
    if (roll < 0.62 || x === 0) x++;
    else if (roll < 0.81) y = Math.max(minY, y - 1);
    else y = Math.min(maxY, y + 1);
  }
  const endY = y;

  // Сглаживание: 4 прохода правила «5 из 9».
  for (let pass = 0; pass < 4; pass++) {
    const next = new Uint8Array(cols * rows);
    for (let yy = 1; yy < rows - 1; yy++) for (let xx = 1; xx < cols - 1; xx++) {
      let n = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) n += floor[idx(xx + i, yy + j)] || tunnel[idx(xx + i, yy + j)] ? 1 : 0;
      next[idx(xx, yy)] = n >= 5 ? 1 : 0;
    }
    floor = next;
  }
  for (let c = 0; c < cols * rows; c++) if (tunnel[c]) floor[c] = 1;

  // Оставляем связную часть с тоннелем.
  const keep = new Uint8Array(cols * rows);
  const queue = [idx(0, startY)];
  keep[queue[0]] = 1;
  for (let qi = 0; qi < queue.length; qi++) {
    const c = queue[qi];
    const cx = c % cols;
    const cy = (c - cx) / cols;
    for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const n = idx(nx, ny);
      if (keep[n] || !floor[n]) continue;
      keep[n] = 1;
      queue.push(n);
    }
  }
  // Мелкие островки скалы (меньше 4 клеток) превращаем в пол — из них получаются некрасивые «пеньки» стен.
  const seenRock = new Uint8Array(cols * rows);
  for (let c = 0; c < cols * rows; c++) {
    if (keep[c] || seenRock[c]) continue;
    const comp = [c];
    seenRock[c] = 1;
    let touchesBorder = false;
    for (let qi = 0; qi < comp.length; qi++) {
      const k = comp[qi];
      const kx = k % cols;
      const ky = (k - kx) / cols;
      if (kx === 0 || ky === 0 || kx === cols - 1 || ky === rows - 1) touchesBorder = true;
      for (const [nx, ny] of [[kx + 1, ky], [kx - 1, ky], [kx, ky + 1], [kx, ky - 1]]) {
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const n = idx(nx, ny);
        if (keep[n] || seenRock[n]) continue;
        seenRock[n] = 1;
        comp.push(n);
      }
    }
    if (!touchesBorder && comp.length < 4) for (const k of comp) keep[k] = 1;
  }

  const grid = new LabelGrid(cols, rows);
  for (let c = 0; c < cols * rows; c++) if (keep[c]) grid.data[c] = 0;
  const geo = areaGeometry(grid, 0)!;

  const lights: Record<string, unknown>[] = [];
  for (let i = 6; i < path.length; i += 12) {
    const [px, py] = path[i];
    lights.push({ at: [px + brush / 2, py + brush / 2], preset: "torch" });
  }
  const off = Math.floor((brush - W) / 2);
  return {
    id: opts.id,
    name: opts.name ?? `Пещера ${opts.seed}`,
    version: "1",
    approval: "draft",
    style: opts.style,
    grid: { cols, rows, cell: 100, distance: 1.5, units: "m" },
    environment: { darkness: 0.8, globalLight: false, fog: "individual" },
    entrance: { a: [0, startY + off], b: [0, startY + off + W] },
    exit: { a: [cols, endY + off], b: [cols, endY + off + W] },
    spawn: [0, startY + off, W, W],
    route: { width: W },
    party: 5,
    levels: [{
      id: "main", name: "Пещера",
      areas: [{ id: "cave", name: "Пещера", kind: "yard", floor: "dirt", wall: "cave", theme: "cave", ...geo }],
      lights,
      scatter: [{ assets: ["decal-debris", "decal-moss", "decal-puddle"], density: 0.08, nearWalls: 0.6, seed: opts.seed }]
    }]
  };
}
