// rpgm gen overland и rpgm gen theater: заготовки map.yaml глобальной карты и сцены-иллюстрации.
// Местность — шум высоты и влажности по гексам (или картинка владельца); места и дороги — из campaign.yaml.
import { hashString, rng } from "../geometry/grid.ts";
import type { CampaignSpec } from "../campaign/schema.ts";
import { overlandGrid, type OVERLAND_TERRAINS, type SITE_ICONS } from "../spec/world.ts";

type Terrain = (typeof OVERLAND_TERRAINS)[number];
type Icon = (typeof SITE_ICONS)[number];

/** Сглаженный шум значений на решётке: без внешних библиотек и детерминированный по seed. */
function valueNoise(seed: number, scale: number) {
  const random = rng(seed);
  const size = 64;
  const table = Array.from({ length: size * size }, () => random());
  const at = (x: number, y: number) => table[((y % size) + size) % size * size + (((x % size) + size) % size)];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const fx = x / scale, fy = y / scale;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = smooth(fx - x0), ty = smooth(fy - y0);
    const a = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
    const b = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
    return a * (1 - ty) + b * ty;
  };
}

/** Местность по гексам: высота даёт воду, холмы и горы, влажность — лес, болото, степь. */
export function proceduralTerrain(cols: number, rows: number, seed: number, climate: "temperate" | "cold" | "dry" = "temperate") {
  const h1 = valueNoise(seed, 6), h2 = valueNoise(seed + 17, 2.5), m1 = valueNoise(seed + 101, 5);
  const paint = new Map<Terrain, [number, number][]>();
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const h = h1(c, r) * 0.75 + h2(c, r) * 0.25;
    const m = m1(c, r);
    let t: Terrain;
    if (h < 0.24) t = "water";
    else if (h > 0.78) t = "mountain";
    else if (h > 0.64) t = "hills";
    else if (m > 0.68 && h < 0.38) t = "swamp";
    else if (m > 0.52) t = climate === "dry" ? "plain" : "forest";
    else if (m < 0.22) t = climate === "dry" ? "desert" : climate === "cold" ? "tundra" : "farmland";
    else t = climate === "cold" ? "tundra" : "plain";
    if (t === "plain") continue;
    (paint.get(t) ?? paint.set(t, []).get(t)!).push([c, r]);
  }
  return [...paint.entries()].map(([terrain, hexes]) => ({ terrain, hexes }));
}

const ICON_OF_KIND: Record<string, Icon> = {
  settlement: "village", building: "inn", dungeon: "dungeon", cave: "cave", wilderness: "camp", lair: "lair", landmark: "landmark", encounter: "camp", theater: "landmark", overland: "landmark"
};

export interface OverlandOptions {
  id: string;
  name?: string;
  style: string;
  cols: number;
  rows: number;
  seed: number;
  miles?: number;
  cell?: number;
  image?: string;
  climate?: "temperate" | "cold" | "dry";
  /** Кампания и id места-глобальной карты: места с on.overland и дороги с path переносятся на карту. */
  campaign?: CampaignSpec;
  site?: string;
}

export function generateOverland(o: OverlandOptions) {
  const grid = overlandGrid(o.cols, o.rows);
  const sites: Record<string, unknown>[] = [];
  const roads: Record<string, unknown>[] = [];
  if (o.campaign && o.site) {
    for (const s of o.campaign.sites.filter((x) => x.on?.overland === o.site)) {
      sites.push({ id: s.id, name: s.name ?? s.id, hex: s.on!.hex, icon: ICON_OF_KIND[s.kind] ?? "landmark", discovered: s.discovered });
    }
    // Дорога к неоткрытому месту выдала бы его на фоне: такие дороги не рисуются, пока место не откроют.
    const ids = new Set(sites.filter((s) => s.discovered !== false).map((s) => s.id as string));
    for (const r of o.campaign.routes.filter((x) => ids.has(x.from) && ids.has(x.to))) {
      const from = sites.find((s) => s.id === r.from)!.hex as [number, number];
      const to = sites.find((s) => s.id === r.to)!.hex as [number, number];
      const path = r.path.length >= 2 ? r.path : [from, to];
      roads.push({ id: r.id, kind: r.terrain === "road" ? "road" : r.terrain === "water" ? "river" : "trail", path, ...(r.name ? { name: r.name } : {}) });
    }
  }
  return {
    id: o.id, name: o.name ?? "Глобальная карта", version: "1", approval: "draft", scale: "overland", style: o.style,
    grid: { cols: grid.cols, rows: grid.rows, cell: o.cell ?? 200, distance: o.miles ?? 6, units: "mi" },
    environment: { darkness: 0, globalLight: true, fog: "none" },
    overland: {
      layout: "even-r", cols: o.cols, rows: o.rows, miles: o.miles ?? 6, seed: o.seed,
      ...(o.image ? { image: o.image } : {}),
      terrain: { default: "plain", paint: o.image ? [] : proceduralTerrain(o.cols, o.rows, o.seed ^ hashString(o.id), o.climate) },
      sites, roads, labels: []
    },
    levels: [{ id: "world", name: "Мир", areas: [{ id: "land", name: "Земли", kind: "yard", rect: [0, 0, grid.cols, grid.rows], floor: "land", quiet: true }] }]
  };
}

export interface TheaterOptions { id: string; name?: string; style: string; image: string; sound?: string; text?: string; cols?: number; rows?: number }

/** Сцена-иллюстрация: картинка 16:9 без сетки, звук фоном на всю сцену, текст для чтения вслух. */
export function generateTheater(o: TheaterOptions) {
  const cols = o.cols ?? 32, rows = o.rows ?? 18;
  return {
    id: o.id, name: o.name ?? "Сцена", version: "1", approval: "draft", scale: "theater", style: o.style,
    grid: { cols, rows, cell: 100 },
    environment: { darkness: 0, globalLight: true, fog: "none" },
    theater: { image: o.image, ...(o.sound ? { sound: o.sound } : {}), ...(o.text ? { text: o.text } : {}) },
    levels: [{
      id: "scene", name: o.name ?? "Сцена",
      areas: [{ id: "view", name: o.name ?? "Сцена", kind: "yard", rect: [0, 0, cols, rows], floor: "land", quiet: true, ...(o.text ? { read: o.text } : {}) }],
      sounds: o.sound ? [{ id: "theme", src: o.sound, at: [cols / 2, rows / 2], radius: Math.max(cols, rows), volume: 0.5, walls: false }] : []
    }]
  };
}
