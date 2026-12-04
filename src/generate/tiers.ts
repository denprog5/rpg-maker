// Ярусы подземелья: несколько этажей одной сцены (BSP на каждом), лестницы 2 × 2 в клетках, где пол есть на обоих
// этажах, и ямы-провалы: ловушка pit с drop — падение на нижний ярус в той же точке.
import { rng } from "../geometry/grid.ts";
import type { Pack } from "../library/pack.ts";
import { resolveMap } from "../spec/resolve.ts";
import { MapSpec } from "../spec/schema.ts";
import { validateMap } from "../validate/validate.ts";
import { generateDungeon } from "./bsp.ts";
import type { Rect4 } from "./cells.ts";

export interface TiersOptions {
  id: string;
  name?: string;
  style: string;
  cols: number;
  rows: number;
  rooms: number;
  tiers: number;
  seed: number;
  /** Сколько ям-провалов на каждом ярусе, кроме нижнего. */
  pits?: number;
  /** С паком каждый ярус проверяется отдельно: без ошибок и без недостижимых клеток. */
  pack?: Pack;
}

type Raw = ReturnType<typeof generateDungeon>;
type RawLevel = Raw["levels"][number];

const roomRects = (level: RawLevel): Rect4[] => level.areas.filter((a) => (a as { kind?: string }).kind === "room" && (a as { rect?: Rect4 }).rect).map((a) => (a as { rect: Rect4 }).rect);

const intersect = (a: Rect4, b: Rect4): Rect4 | undefined => {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]), y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  return x1 - x0 >= 4 && y1 - y0 >= 4 ? [x0, y0, x1 - x0, y1 - y0] : undefined;
};

/** Клетки, где ставить лестницу или яму: общий пол двух ярусов, с отступом 1 от стен комнат. */
function overlaps(upper: RawLevel, lower: RawLevel): Rect4[] {
  const out: Rect4[] = [];
  for (const a of roomRects(upper)) for (const b of roomRects(lower)) {
    const r = intersect(a, b);
    if (r) out.push([r[0] + 1, r[1] + 1, r[2] - 2, r[3] - 2]);
  }
  return out.sort((p, q) => q[2] * q[3] - p[2] * p[3]);
}

const near = (r: Rect4, x: number, y: number, d: number) => x >= r[0] - d && x <= r[0] + r[2] + d && y >= r[1] - d && y <= r[1] + r[3] + d;

export function generateTiers(o: TiersOptions) {
  if (o.tiers < 2 || o.tiers > 5) throw new Error("Ярусов от 2 до 5");
  const random = rng(o.seed * 48271 + 7);
  const gen = (seed: number) => generateDungeon({ id: o.id, cols: o.cols, rows: o.rows, rooms: o.rooms, seed, style: o.style, name: o.name });
  // Ярус годится, если как отдельная карта проходит проверку: без ошибок и весь пол достижим.
  const good = (raw: Raw) => {
    if (!o.pack) return true;
    const report = validateMap(resolveMap(MapSpec.parse(raw), o.pack));
    return !report.errors && !report.levels.some((l) => l.reachableCells < l.walkableCells);
  };
  let base = gen(o.seed);
  for (let k = 1; k <= 40 && !good(base); k++) base = gen(o.seed + k * 1009);
  const levels: RawLevel[] = [base.levels[0]];
  const stairs: Record<string, unknown>[] = [];
  const levelId = (k: number) => `tier-${k + 1}`;
  for (let k = 1; k < o.tiers; k++) {
    let found: { level: RawLevel; spot: Rect4 } | undefined;
    for (let attempt = 0; attempt < 40 && !found; attempt++) {
      const raw = gen(o.seed + k * 7919 + attempt * 104729);
      const spot = overlaps(levels[k - 1], raw.levels[0]).find((r) => r[2] >= 2 && r[3] >= 2);
      if (spot && good(raw)) found = { level: raw.levels[0], spot };
    }
    if (!found) throw new Error(`Не нашлось общего пола для лестницы между ярусами ${k} и ${k + 1}: попробуйте больший размер или другой --seed`);
    levels.push(found.level);
    const [x, y, w, h] = found.spot;
    const sx = x + Math.floor((w - 2) / 2), sy = y + Math.floor((h - 2) / 2);
    stairs.push({ id: `stairs-${k}`, name: `Спуск на ярус ${k + 1}`, kind: "stairs", rect: [sx, sy, 2, 2], levels: [levelId(k - 1), levelId(k)] });
  }
  // Ямы: общий пол с нижним ярусом, не у лестниц.
  const traps: Record<string, unknown>[][] = levels.map(() => []);
  for (let k = 0; k < levels.length - 1 && (o.pits ?? 0) > 0; k++) {
    const spots = overlaps(levels[k], levels[k + 1]);
    let placed = 0;
    for (const r of spots) {
      if (placed >= (o.pits ?? 0)) break;
      const x = r[0] + Math.floor(random() * Math.max(1, r[2] - 1)), y = r[1] + Math.floor(random() * Math.max(1, r[3] - 1));
      if (stairs.some((s) => near(s.rect as Rect4, x, y, 2))) continue;
      traps[k].push({
        id: `pit-${k + 1}-${placed + 1}`, name: "Провал", preset: "pit", rect: [x, y, 1, 1], severity: "dangerous",
        detect: 13, clue: "Плиты пола здесь просели и потрескались", drop: { to: levelId(k + 1) }
      });
      placed++;
    }
  }
  const NAMES = ["Верхний ярус", "Второй ярус", "Третий ярус", "Четвёртый ярус", "Пятый ярус"];
  return {
    ...base,
    name: o.name ?? `Ярусы ${o.seed}`,
    levels: levels.map((l, k) => ({
      ...l, id: levelId(k), name: NAMES[k], elevation: [-3 * k, -3 * k + 3],
      ...(traps[k].length ? { traps: [...((l as { traps?: unknown[] }).traps ?? []), ...traps[k]] } : {})
    })),
    route: { ...base.route, level: levelId(0) },
    stairs
  };
}
