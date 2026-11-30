// Заготовка новой карты: одна комната со входом слева и выходом справа — дальше правится руками или в редакторе.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { writeSpecFile } from "./cells.ts";

export function scaffoldMap(root: string, id: string, opts: { name?: string; cols: number; rows: number; style: string }): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("id карты — латиница, цифры и дефис");
  const path = join(root, "maps", id, "map.yaml");
  if (existsSync(path)) throw new Error(`Карта уже существует: ${path}`);
  const { cols, rows } = opts;
  const cy = Math.floor(rows / 2) - 1;
  const spec = {
    id,
    name: opts.name ?? id,
    version: "1",
    approval: "draft",
    style: opts.style,
    grid: { cols, rows, cell: 100, distance: 1.5, units: "m" },
    environment: { darkness: 0.6, globalLight: false, fog: "individual" },
    entrance: { a: [0, cy], b: [0, cy + 3] },
    exit: { a: [cols, cy], b: [cols, cy + 3] },
    spawn: [1, cy, 3, 3],
    route: { width: 3 },
    party: 5,
    levels: [{
      id: "main",
      name: "Этаж 1",
      areas: [
        { id: "hall", name: "Зал", kind: "room", rect: [4, 2, cols - 8, rows - 4], floor: "limestone", theme: "temple" },
        { id: "west", name: "Вход", kind: "corridor", rect: [0, cy, 4, 3], floor: "cobble", openTo: ["hall"] },
        { id: "east", name: "Выход", kind: "corridor", rect: [cols - 4, cy, 4, 3], floor: "cobble" }
      ],
      openings: [{ id: "east-door", a: [cols - 4, cy], b: [cols - 4, cy + 3], kind: "door" }],
      lights: [{ at: [6, 4], preset: "torch" }, { at: [cols - 6, rows - 4], preset: "torch" }]
    }]
  };
  writeSpecFile(path, spec, "Заготовка rpgm new. Правьте площади, проёмы, предметы и свет; проверка — rpgm check " + id);
  return path;
}
