// Масштабы карты вне тактики: глобальная карта (overland) и сцена-иллюстрация (theater).
// Глобальная карта — гексы ядра Foundry (строки, «острый верх»), места — переходы группы, дороги и подписи рисует сборка.
import { z } from "zod";

const int = z.number().int();
const Hex = z.tuple([int.min(0), int.min(0)]);
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "id: латиница в нижнем регистре, цифры и дефис");

/** even-r — HEXEVENR (чётные строки сдвинуты вправо, верхний ряд целый), odd-r — HEXODDR. */
export const HEX_LAYOUTS = ["even-r", "odd-r"] as const;
export const OVERLAND_TERRAINS = ["plain", "farmland", "forest", "hills", "mountain", "swamp", "water", "desert", "tundra"] as const;
export const SITE_ICONS = ["village", "town", "city", "castle", "tower", "cave", "dungeon", "ruin", "camp", "shrine", "lair", "landmark", "port", "mine", "bridge", "inn"] as const;

export const OverlandSite = z.object({
  /** id места кампании: переход на карте получает тот же id. */
  id: Id,
  name: z.string(),
  hex: Hex,
  icon: z.enum(SITE_ICONS).default("village"),
  /** Неоткрытое место: значок и переход скрыты, пока мастер не откроет (api.reveal). */
  discovered: z.boolean().default(true),
  label: z.boolean().default(true)
});

export const OverlandRoad = z.object({
  id: Id.optional(),
  kind: z.enum(["road", "trail", "river"]).default("road"),
  /** Гексы пути по порядку. */
  path: z.array(Hex).min(2),
  name: z.string().optional()
});

export const OverlandSpec = z.object({
  layout: z.enum(HEX_LAYOUTS).default("even-r"),
  /** Гексов по горизонтали и вертикали. Сетка карты (grid) выводится из них: rpgm gen overland считает сама. */
  cols: int.positive(),
  rows: int.positive(),
  /** Миль в гексе: 1 — окрестности, 6 — провинция, 24 — мир. */
  miles: z.number().positive().default(6),
  /** Готовая картинка-основа (путь от папки карты). Без неё местность рисуется по terrain. */
  image: z.string().optional(),
  terrain: z.object({
    default: z.enum(OVERLAND_TERRAINS).default("plain"),
    paint: z.array(z.object({ terrain: z.enum(OVERLAND_TERRAINS), hexes: z.array(Hex).min(1) })).default([])
  }).default({ default: "plain", paint: [] }),
  sites: z.array(OverlandSite).default([]),
  roads: z.array(OverlandRoad).default([]),
  labels: z.array(z.object({ text: z.string(), hex: Hex, size: z.enum(["s", "m", "l"]).default("m") })).default([]),
  seed: int.default(1)
});

export const TheaterSpec = z.object({
  /** Картинка сцены (путь от папки карты). */
  image: z.string(),
  /** Звук фоном: путь в Data Foundry или от папки карты. */
  sound: z.string().optional(),
  /** Текст для чтения вслух. */
  text: z.string().optional()
});

export type OverlandSpec = z.infer<typeof OverlandSpec>;
export type OverlandSiteSpec = z.infer<typeof OverlandSite>;
export type TheaterSpec = z.infer<typeof TheaterSpec>;

// ── Геометрия гексов: формулы ядра Foundry 14 (common/grid/hexagonal.mjs, строки, padding 0) ──

/** Высота гекса при ширине size (короткая диагональ). */
export const hexHeight = (size: number) => (2 * size) / Math.sqrt(3);

/** Центр гекса [столбец, строка] в пикселях сцены. */
export function hexCenter(col: number, row: number, size: number, layout: (typeof HEX_LAYOUTS)[number] = "even-r"): [number, number] {
  const y = hexHeight(size) * (0.75 * row + 0.5);
  const evenRow = (row + 1) % 2 === 0;
  const sameParity = (layout === "even-r") === evenRow;
  const x = (col + (sameParity ? 0 : 0.5)) * size;
  return [x, y];
}

/** Вершины гекса «острым верхом». */
export function hexCorners(cx: number, cy: number, size: number): [number, number][] {
  const r = hexHeight(size) / 2;
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 180) * (60 * i - 90);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as [number, number];
  });
}

/** Сетка карты (квадратные клетки размером с гекс), в которую помещаются cols × rows гексов. */
export function overlandGrid(cols: number, rows: number) {
  return { cols: cols + 1, rows: Math.ceil(hexHeight(1) * (0.75 * rows + 0.25)) };
}

export const GRID_TYPE: Record<(typeof HEX_LAYOUTS)[number], number> = { "odd-r": 2, "even-r": 3 };
