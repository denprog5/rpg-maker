// Глобальная карта: места превращаются в переходы группы, неоткрытые — в скрытые переходы и скрытые значки-тайлы.
// Фон: картинка владельца или местность по гексам; дороги, реки, подписи и значки открытых мест рисует сборка поверх.
import { createCanvas, loadImage, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { hashString, rng } from "../geometry/grid.ts";
import type { MapSpec } from "../spec/schema.ts";
import { hexCenter, hexCorners, overlandGrid, type OverlandSpec } from "../spec/world.ts";

/** Клетки карты под переход места: квадрат внутри гекса (в клетках размером с гекс). */
export function siteRect(spec: OverlandSpec, hex: readonly [number, number]): [number, number, number, number] {
  const [cx, cy] = hexCenter(hex[0], hex[1], 1, spec.layout);
  const r = 0.36;
  return [round3(cx - r), round3(cy - r), r * 2, r * 2];
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Места глобальной карты → переходы группы (id перехода = id места) и значки неоткрытых мест скрытыми тайлами.
 * Сетка и единственная площадь выводятся из cols × rows гексов, если автор их не задал.
 */
export function applyOverland(spec: MapSpec): MapSpec {
  const o = spec.overland;
  if (spec.scale !== "overland" || !o) return spec;
  const grid = overlandGrid(o.cols, o.rows);
  const level = spec.levels[0];
  const portals = [...level.portals];
  const tiles = [...level.tiles];
  for (const s of o.sites) {
    if (portals.some((p) => p.id === s.id)) continue;
    const rect = siteRect(o, s.hex);
    portals.push({ id: s.id, name: s.name, kind: "road", enter: rect, arrive: rect, ask: true, hidden: !s.discovered, mode: "party", oneWay: false });
    if (!s.discovered) {
      const [cx, cy] = hexCenter(s.hex[0], s.hex[1], 1, o.layout);
      tiles.push({ id: `site-${s.id}`, asset: `@site:${s.icon}`, rect: [round3(cx - 0.5), round3(cy - 0.5), 1, 1], rot: 0, hidden: true, alpha: 1, overhead: false, occlusion: "none", label: s.name, revealWith: s.id });
    }
  }
  return {
    ...spec,
    grid: { ...spec.grid, cols: Math.max(spec.grid.cols, grid.cols), rows: Math.max(spec.grid.rows, grid.rows), distance: o.miles, units: "mi" },
    environment: { darkness: 0, globalLight: true, fog: "none" },
    levels: [{ ...level, portals, tiles }, ...spec.levels.slice(1)]
  };
}

// ── Рисование ──

export const TERRAIN_COLORS: Record<string, { fill: string; mark: string }> = {
  plain: { fill: "#b9c17f", mark: "#97a05e" },
  farmland: { fill: "#cdbd78", mark: "#a8964f" },
  forest: { fill: "#6f8f4e", mark: "#3f5d2c" },
  hills: { fill: "#a9a26a", mark: "#7a7144" },
  mountain: { fill: "#9a9184", mark: "#5d564c" },
  swamp: { fill: "#7f8f64", mark: "#4d5f3f" },
  water: { fill: "#6d9bb8", mark: "#4d7c99" },
  desert: { fill: "#dcc48c", mark: "#b89d5e" },
  tundra: { fill: "#d4d9d4", mark: "#a5aca8" }
};

function terrainAt(o: OverlandSpec): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of o.terrain.paint) for (const [c, r] of p.hexes) m.set(`${c},${r}`, p.terrain);
  return m;
}

/** Знаки местности внутри гекса: деревья, холмы, горы, камыш, волны. */
function terrainMarks(ctx: SKRSContext2D, terrain: string, cx: number, cy: number, size: number, random: () => number) {
  const col = TERRAIN_COLORS[terrain] ?? TERRAIN_COLORS.plain;
  ctx.strokeStyle = col.mark;
  ctx.fillStyle = col.mark;
  ctx.lineWidth = Math.max(1, size * 0.025);
  const jitter = () => (random() - 0.5) * size * 0.5;
  const n = terrain === "forest" ? 5 : terrain === "plain" || terrain === "tundra" ? 2 : 3;
  for (let i = 0; i < n; i++) {
    const x = cx + jitter(), y = cy + jitter() * 0.8;
    const s = size * (0.1 + random() * 0.05);
    ctx.beginPath();
    switch (terrain) {
      case "forest":
        ctx.moveTo(x, y - s * 1.4); ctx.lineTo(x + s * 0.8, y + s * 0.5); ctx.lineTo(x - s * 0.8, y + s * 0.5); ctx.closePath(); ctx.fill();
        ctx.fillRect(x - s * 0.1, y + s * 0.5, s * 0.2, s * 0.4);
        break;
      case "hills":
        ctx.arc(x, y + s * 0.4, s, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
        break;
      case "mountain":
        ctx.moveTo(x - s * 1.3, y + s * 0.8); ctx.lineTo(x, y - s * 1.4); ctx.lineTo(x + s * 1.3, y + s * 0.8); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, y - s * 1.4); ctx.lineTo(x + s * 0.35, y - s * 0.5); ctx.lineTo(x - s * 0.1, y - s * 0.3); ctx.closePath(); ctx.fill();
        break;
      case "swamp":
        for (let k = -1; k <= 1; k++) { ctx.moveTo(x + k * s * 0.4, y + s * 0.4); ctx.lineTo(x + k * s * 0.55, y - s * 0.5); }
        ctx.moveTo(x - s, y + s * 0.4); ctx.lineTo(x + s, y + s * 0.4); ctx.stroke();
        break;
      case "water":
        ctx.moveTo(x - s, y); ctx.quadraticCurveTo(x - s * 0.5, y - s * 0.4, x, y); ctx.quadraticCurveTo(x + s * 0.5, y + s * 0.4, x + s, y); ctx.stroke();
        break;
      case "farmland":
        for (let k = -1; k <= 1; k++) { ctx.moveTo(x - s, y + k * s * 0.4); ctx.lineTo(x + s, y + k * s * 0.4); }
        ctx.stroke();
        break;
      case "desert":
        ctx.arc(x, y, s * 0.12, 0, Math.PI * 2); ctx.fill();
        break;
      default:
        ctx.moveTo(x - s * 0.3, y); ctx.lineTo(x, y - s * 0.4); ctx.lineTo(x + s * 0.3, y); ctx.stroke();
    }
  }
}

/** Значок места: круг с рисунком по виду. Тот же рисунок — у скрытого тайла неоткрытого места. */
export function drawSiteIcon(ctx: SKRSContext2D, icon: string, cx: number, cy: number, size: number) {
  const r = size * 0.28;
  ctx.save();
  ctx.fillStyle = "#f3e7c9";
  ctx.strokeStyle = "#3b2c1e";
  ctx.lineWidth = Math.max(2, size * 0.035);
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = "#3b2c1e";
  ctx.lineWidth = Math.max(1.5, size * 0.025);
  const s = r * 0.62;
  ctx.beginPath();
  switch (icon) {
    case "village": case "inn":
      ctx.moveTo(cx - s, cy + s * 0.6); ctx.lineTo(cx - s, cy - s * 0.1); ctx.lineTo(cx, cy - s * 0.8); ctx.lineTo(cx + s, cy - s * 0.1); ctx.lineTo(cx + s, cy + s * 0.6); ctx.closePath(); ctx.fill();
      break;
    case "town": case "city":
      ctx.rect(cx - s, cy - s * 0.2, s * 0.8, s * 0.8); ctx.rect(cx + s * 0.1, cy - s * 0.7, s * 0.8, s * 1.3); ctx.fill();
      if (icon === "city") { ctx.beginPath(); ctx.arc(cx, cy, r * 0.85, 0, Math.PI * 2); ctx.stroke(); }
      break;
    case "castle": case "tower":
      ctx.rect(cx - s * 0.5, cy - s * 0.6, s, s * 1.3);
      if (icon === "castle") { ctx.rect(cx - s, cy - s * 0.2, s * 0.4, s * 0.9); ctx.rect(cx + s * 0.6, cy - s * 0.2, s * 0.4, s * 0.9); }
      ctx.fill();
      break;
    case "cave": case "mine": case "dungeon":
      ctx.arc(cx, cy + s * 0.5, s * 0.8, Math.PI, 0); ctx.closePath(); ctx.fill();
      if (icon === "mine") { ctx.strokeStyle = "#f3e7c9"; ctx.beginPath(); ctx.moveTo(cx - s * 0.3, cy + s * 0.4); ctx.lineTo(cx + s * 0.3, cy - s * 0.1); ctx.stroke(); }
      break;
    case "ruin":
      ctx.rect(cx - s, cy - s * 0.1, s * 0.35, s * 0.7); ctx.rect(cx - s * 0.2, cy - s * 0.6, s * 0.35, s * 1.2); ctx.rect(cx + s * 0.55, cy + s * 0.2, s * 0.35, s * 0.4); ctx.fill();
      break;
    case "camp":
      ctx.moveTo(cx - s, cy + s * 0.6); ctx.lineTo(cx, cy - s * 0.8); ctx.lineTo(cx + s, cy + s * 0.6); ctx.closePath(); ctx.fill();
      break;
    case "shrine":
      ctx.rect(cx - s * 0.15, cy - s * 0.9, s * 0.3, s * 1.6); ctx.rect(cx - s * 0.6, cy - s * 0.45, s * 1.2, s * 0.3); ctx.fill();
      break;
    case "lair":
      ctx.arc(cx - s * 0.35, cy - s * 0.1, s * 0.22, 0, Math.PI * 2); ctx.arc(cx + s * 0.35, cy - s * 0.1, s * 0.22, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx - s * 0.5, cy + s * 0.5); ctx.lineTo(cx + s * 0.5, cy + s * 0.5); ctx.stroke();
      break;
    case "port":
      ctx.moveTo(cx, cy - s * 0.8); ctx.lineTo(cx, cy + s * 0.6); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy + s * 0.1, s * 0.6, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
      break;
    case "bridge":
      ctx.arc(cx, cy + s * 0.6, s * 0.9, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
      break;
    default:
      ctx.moveTo(cx, cy - s); ctx.lineTo(cx + s * 0.4, cy); ctx.lineTo(cx, cy + s); ctx.lineTo(cx - s * 0.4, cy); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
}

/** Картинка значка для скрытого тайла: квадрат в гекс. */
export function siteIconCanvas(icon: string, px: number): Canvas {
  const c = createCanvas(px, px);
  drawSiteIcon(c.getContext("2d"), icon, px / 2, px / 2, px);
  return c;
}

function strokePath(ctx: SKRSContext2D, pts: [number, number][]) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  ctx.stroke();
}

/** Фон глобальной карты целиком. mapDir — папка map.yaml, от неё считается путь картинки-основы. */
export async function renderOverland(spec: MapSpec, widthPx: number, heightPx: number, cell: number, mapDir?: string): Promise<Canvas> {
  const o = spec.overland!;
  const canvas = createCanvas(widthPx, heightPx);
  const ctx = canvas.getContext("2d");
  const random = rng(hashString(spec.id) ^ o.seed);
  const image = o.image && mapDir ? (isAbsolute(o.image) ? o.image : join(mapDir, o.image)) : undefined;
  if (image && existsSync(image)) {
    const img = await loadImage(image);
    const k = Math.max(widthPx / img.width, heightPx / img.height);
    ctx.drawImage(img, (widthPx - img.width * k) / 2, (heightPx - img.height * k) / 2, img.width * k, img.height * k);
  } else {
    const terr = terrainAt(o);
    ctx.fillStyle = TERRAIN_COLORS[o.terrain.default].fill;
    ctx.fillRect(0, 0, widthPx, heightPx);
    // Лишний ряд и столбец по краям: гексы, срезанные рамкой сцены, тоже закрашены.
    for (let r = -1; r <= o.rows + 1; r++) for (let c = -1; c <= o.cols + 1; c++) {
      const t = terr.get(`${c},${r}`) ?? o.terrain.default;
      const [cx, cy] = hexCenter(c, r, cell, o.layout);
      const pts = hexCorners(cx, cy, cell);
      ctx.fillStyle = TERRAIN_COLORS[t].fill;
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill();
      // Мягкие переходы: края гекса слегка темнее.
      ctx.strokeStyle = "rgba(60,50,30,0.06)"; ctx.lineWidth = cell * 0.04; ctx.stroke();
      terrainMarks(ctx, t, cx, cy, cell, random);
    }
    // Зерно бумаги.
    for (let i = 0; i < (widthPx * heightPx) / 900; i++) {
      ctx.fillStyle = `rgba(70,55,30,${0.03 + random() * 0.05})`;
      ctx.fillRect(random() * widthPx, random() * heightPx, 1.5, 1.5);
    }
  }
  const center = (h: readonly [number, number]) => hexCenter(h[0], h[1], cell, o.layout);
  for (const road of o.roads) {
    const pts = road.path.map(center);
    ctx.save();
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    if (road.kind === "river") {
      ctx.strokeStyle = "#4d7c99"; ctx.lineWidth = cell * 0.12; strokePath(ctx, pts);
      ctx.strokeStyle = "#7fb0cc"; ctx.lineWidth = cell * 0.05; strokePath(ctx, pts);
    } else {
      ctx.strokeStyle = road.kind === "road" ? "#6b4a2b" : "#7d6446";
      ctx.lineWidth = road.kind === "road" ? cell * 0.07 : cell * 0.045;
      if (road.kind === "trail") ctx.setLineDash([cell * 0.12, cell * 0.08]);
      strokePath(ctx, pts);
    }
    ctx.restore();
  }
  const font = (size: string) => `${size === "l" ? cell * 0.42 : size === "s" ? cell * 0.2 : cell * 0.28}px serif`;
  const text = (t: string, x: number, y: number, size: string) => {
    ctx.save();
    ctx.font = `italic ${font(size)}`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.lineWidth = cell * 0.05; ctx.strokeStyle = "rgba(243,231,201,0.85)"; ctx.strokeText(t, x, y);
    ctx.fillStyle = "#2f2216"; ctx.fillText(t, x, y);
    ctx.restore();
  };
  for (const l of o.labels) { const [x, y] = center(l.hex); text(l.text, x, y, l.size); }
  // Открытые места — прямо на фоне; неоткрытые — скрытыми тайлами (их нет на картинке, которую видят игроки).
  for (const s of o.sites.filter((x) => x.discovered)) {
    const [x, y] = center(s.hex);
    drawSiteIcon(ctx, s.icon, x, y, cell);
    if (s.label) text(s.name, x, y + cell * 0.48, "s");
  }
  return canvas;
}

/** Фон сцены-иллюстрации: картинка, вписанная с обрезкой в размер сцены. */
export async function renderTheater(spec: MapSpec, widthPx: number, heightPx: number, mapDir?: string): Promise<Canvas> {
  const canvas = createCanvas(widthPx, heightPx);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#14110d";
  ctx.fillRect(0, 0, widthPx, heightPx);
  const src = spec.theater?.image;
  const path = src && mapDir ? (isAbsolute(src) ? src : join(mapDir, src)) : undefined;
  if (path && existsSync(path)) {
    const img = await loadImage(path);
    const k = Math.max(widthPx / img.width, heightPx / img.height);
    ctx.drawImage(img, (widthPx - img.width * k) / 2, (heightPx - img.height * k) / 2, img.width * k, img.height * k);
  }
  return canvas;
}

export const mapDirOf = (specPath?: string) => (specPath ? dirname(specPath) : undefined);
