// Общие инструменты генераторов: сетка меток клеток → площади из прямоугольников, проёмы, запись map.yaml.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Document, isScalar, isSeq, visit } from "yaml";
import { MapSpec } from "../spec/schema.ts";

export type Rect4 = [number, number, number, number];

export class LabelGrid {
  readonly data: Int32Array;
  constructor(readonly cols: number, readonly rows: number) {
    this.data = new Int32Array(cols * rows).fill(-1);
  }
  inside(x: number, y: number) { return x >= 0 && y >= 0 && x < this.cols && y < this.rows; }
  get(x: number, y: number) { return this.inside(x, y) ? this.data[y * this.cols + x] : -1; }
  set(x: number, y: number, v: number) { if (this.inside(x, y)) this.data[y * this.cols + x] = v; }
  fillRect([x, y, w, h]: Rect4, v: number, onlyEmpty = false) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (!onlyEmpty || this.get(i, j) < 0) this.set(i, j, v);
  }
}

/** Жадное разбиение клеток одной метки на прямоугольники (строки, затем вниз). */
export function decompose(grid: LabelGrid, label: number): Rect4[] {
  const seen = new Uint8Array(grid.cols * grid.rows);
  const rects: Rect4[] = [];
  const free = (x: number, y: number) => grid.get(x, y) === label && !seen[y * grid.cols + x];
  for (let y = 0; y < grid.rows; y++) {
    for (let x = 0; x < grid.cols; x++) {
      if (!free(x, y)) continue;
      let w = 1;
      while (free(x + w, y)) w++;
      let h = 1;
      outer: while (y + h < grid.rows) {
        for (let i = 0; i < w; i++) if (!free(x + i, y + h)) break outer;
        h++;
      }
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) seen[(y + j) * grid.cols + x + i] = 1;
      rects.push([x, y, w, h]);
    }
  }
  return rects;
}

export function areaGeometry(grid: LabelGrid, label: number): { rect: Rect4 } | { rects: Rect4[] } | undefined {
  const rects = decompose(grid, label);
  if (!rects.length) return undefined;
  return rects.length === 1 ? { rect: rects[0] } : { rects };
}

/**
 * Проём поперёк полосы ширины w на переходе между клетками p → q (соседи по оси).
 * Возвращает отрезок по рёбрам сетки, если все w пар клеток по разные стороны — разные непустые метки.
 */
export function openingAcross(grid: LabelGrid, p: [number, number], q: [number, number], width: number): { a: [number, number]; b: [number, number] } | undefined {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const half = Math.floor(width / 2);
  for (let k = -half; k < width - half; k++) {
    const pa: [number, number] = dx ? [p[0], p[1] + k] : [p[0] + k, p[1]];
    const qa: [number, number] = dx ? [q[0], q[1] + k] : [q[0] + k, q[1]];
    const la = grid.get(...pa);
    const lb = grid.get(...qa);
    if (la < 0 || lb < 0 || la === lb) return undefined;
  }
  if (dx) {
    const x = Math.max(p[0], q[0]);
    return { a: [x, p[1] - half], b: [x, p[1] - half + width] };
  }
  const y = Math.max(p[1], q[1]);
  return { a: [p[0] - half, y], b: [p[0] - half + width, y] };
}

/** Записывает MapSpec в YAML: листовые объекты и массивы чисел — в одну строку. */
export function writeSpecFile(path: string, spec: unknown, header = ""): MapSpec {
  const parsed = MapSpec.safeParse(spec);
  if (!parsed.success) throw new Error(`Сгенерированная карта не прошла схему: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const doc = new Document(spec);
  visit(doc, {
    Seq(_, node) { if (node.items.every((i) => isScalar(i))) node.flow = true; },
    Map(_, node) {
      const simple = node.items.every((pair) => isScalar(pair.value) || (isSeq(pair.value) && pair.value.items.every((i) => isScalar(i) || (isSeq(i) && i.items.every(isScalar)))));
      if (simple && node.items.length <= 12) node.flow = true;
    }
  });
  mkdirSync(dirname(path), { recursive: true });
  const text = `# yaml-language-server: $schema=../../schemas/map.schema.json\n${header ? header.split("\n").map((l) => `# ${l}`).join("\n") + "\n" : ""}${doc.toString({ lineWidth: 0, flowCollectionPadding: true })}`;
  writeFileSync(path, text);
  return parsed.data;
}
