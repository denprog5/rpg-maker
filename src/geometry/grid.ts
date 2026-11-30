// Единичные рёбра сетки и операции над клетками.
// Ребро "h x,y" идёт от (x,y) до (x+1,y) и разделяет клетки (x,y-1) сверху и (x,y) снизу.
// Ребро "v x,y" идёт от (x,y) до (x,y+1) и разделяет клетки (x-1,y) слева и (x,y) справа.

export type Orientation = "h" | "v";
export type Pt = [number, number];

export const edgeKey = (o: Orientation, x: number, y: number) => `${o}${x},${y}`;

export function parseEdge(key: string): { o: Orientation; x: number; y: number } {
  const o = key[0] as Orientation;
  const [x, y] = key.slice(1).split(",").map(Number);
  return { o, x, y };
}

/** Клетки по обе стороны ребра: [до, после] (сверху/снизу или слева/справа). */
export function edgeCells(key: string): [Pt, Pt] {
  const { o, x, y } = parseEdge(key);
  return o === "h" ? [[x, y - 1], [x, y]] : [[x - 1, y], [x, y]];
}

export function edgeEnds(key: string): [Pt, Pt] {
  const { o, x, y } = parseEdge(key);
  return o === "h" ? [[x, y], [x + 1, y]] : [[x, y], [x, y + 1]];
}

/** Единичные рёбра отрезка по линии сетки. Бросает ошибку для диагонали. */
export function segmentEdges(a: Pt, b: Pt): string[] {
  const [x1, y1] = a;
  const [x2, y2] = b;
  if (x1 !== x2 && y1 !== y2) throw new Error(`Отрезок ${JSON.stringify(a)}–${JSON.stringify(b)} не лежит на линии сетки`);
  if (x1 === x2 && y1 === y2) throw new Error(`Отрезок нулевой длины в ${JSON.stringify(a)}`);
  const edges: string[] = [];
  if (y1 === y2) {
    for (let x = Math.min(x1, x2); x < Math.max(x1, x2); x++) edges.push(edgeKey("h", x, y1));
  } else {
    for (let y = Math.min(y1, y2); y < Math.max(y1, y2); y++) edges.push(edgeKey("v", x1, y));
  }
  return edges;
}

/** Ребро, которое пересекает шаг между соседними клетками. */
export function crossedEdge(x: number, y: number, nx: number, ny: number): string {
  if (x === nx) return edgeKey("h", x, Math.max(y, ny));
  return edgeKey("v", Math.max(x, nx), y);
}

export function rectCells([x, y, w, h]: readonly number[], visit: (cx: number, cy: number) => void) {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) visit(i, j);
}

/**
 * Склеивает единичные рёбра в максимальные отрезки по одной линии.
 * group возвращает ключ группы: склеиваются только рёбра одной группы.
 */
export function mergeEdges<T>(keys: Iterable<string>, group: (key: string) => T, groupKey: (g: T) => string) {
  const lines = new Map<string, { o: Orientation; line: number; g: T; positions: number[] }>();
  for (const key of keys) {
    const { o, x, y } = parseEdge(key);
    const g = group(key);
    const line = o === "h" ? y : x;
    const pos = o === "h" ? x : y;
    const id = `${o}|${line}|${groupKey(g)}`;
    let entry = lines.get(id);
    if (!entry) lines.set(id, entry = { o, line, g, positions: [] });
    entry.positions.push(pos);
  }
  const segments: { a: Pt; b: Pt; g: T; edges: string[] }[] = [];
  for (const { o, line, g, positions } of lines.values()) {
    positions.sort((p, q) => p - q);
    let start = positions[0];
    for (let i = 0; i < positions.length; i++) {
      const next = positions[i + 1];
      if (next === positions[i] + 1) continue;
      const end = positions[i] + 1;
      const edges: string[] = [];
      for (let p = start; p < end; p++) edges.push(o === "h" ? edgeKey("h", p, line) : edgeKey("v", line, p));
      segments.push(o === "h" ? { a: [start, line], b: [end, line], g, edges } : { a: [line, start], b: [line, end], g, edges });
      start = next;
    }
  }
  return segments;
}

/** Точка внутри многоугольника (чётно-нечётное правило). */
export function pointInPolygon(px: number, py: number, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Детерминированный генератор случайных чисел (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
