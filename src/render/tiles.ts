// Картинки тайлов и крыш. Тайл из ассета пака — отдельный файл в размер прямоугольника; крыша — текстура материала
// с коньком и скатами, светлый скат к северо-западу (как свет на фоне карты).
import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import { hashString, rng } from "../geometry/grid.ts";
import type { ResolvedMap } from "../spec/resolve.ts";
import type { RoofSpec, TileSpec } from "../spec/schema.ts";
import { loadAsset } from "./render.ts";
import { siteIconCanvas } from "../overland/overland.ts";

type Rect = readonly number[];

export const ROOF_MATERIALS: Record<string, { base: string; dark: string; light: string; pattern: "straw" | "shingle" | "tile" | "slate" }> = {
  thatch: { base: "#a58a4f", dark: "#6e5a2f", light: "#c9ad6c", pattern: "straw" },
  shingle: { base: "#6b5644", dark: "#433427", light: "#8d7560", pattern: "shingle" },
  tile: { base: "#a5533a", dark: "#6c3121", light: "#c77a5c", pattern: "tile" },
  slate: { base: "#4f5660", dark: "#30353c", light: "#6f7782", pattern: "slate" }
};

export async function renderTile(map: ResolvedMap, tile: TileSpec, cell = map.cell): Promise<Canvas | undefined> {
  if (!tile.asset) return undefined;
  // Встроенные рисунки сборки: «@site:<вид>» — значок места глобальной карты.
  if (tile.asset.startsWith("@site:")) return siteIconCanvas(tile.asset.slice(6), Math.round(tile.rect[2] * cell));
  const img = await loadAsset(map.pack, tile.asset);
  if (!img) return undefined;
  const w = Math.max(1, Math.round(tile.rect[2] * cell)), h = Math.max(1, Math.round(tile.rect[3] * cell));
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

function rows(ctx: SKRSContext2D, w: number, h: number, step: number, draw: (x: number, y: number, row: number) => void) {
  for (let row = 0, y = 0; y < h + step; row++, y += step) {
    const shift = row % 2 ? step * 0.5 : 0;
    for (let x = -step + shift; x < w + step; x += step) draw(x, y, row);
  }
}

/** Скат крыши: полоса материала, ряды идут поперёк ската. */
function paintSlope(ctx: SKRSContext2D, w: number, h: number, mat: (typeof ROOF_MATERIALS)[string], cell: number, seed: number) {
  const r = rng(seed);
  ctx.fillStyle = mat.base;
  ctx.fillRect(0, 0, w, h);
  const step = Math.max(8, Math.round(cell * (mat.pattern === "straw" ? 0.12 : 0.3)));
  if (mat.pattern === "straw") {
    ctx.lineWidth = Math.max(1, cell * 0.012);
    for (let i = 0; i < (w * h) / (cell * 0.6); i++) {
      const x = r() * w, y = r() * h, len = cell * (0.15 + r() * 0.25);
      ctx.strokeStyle = r() < 0.5 ? mat.dark : mat.light;
      ctx.globalAlpha = 0.35 + r() * 0.3;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (r() - 0.5) * cell * 0.05, y + len); ctx.stroke();
    }
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = mat.dark;
    ctx.lineWidth = Math.max(1, cell * 0.03);
    for (let y = step * 3; y < h; y += step * 4) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    ctx.globalAlpha = 1;
    return;
  }
  ctx.lineWidth = Math.max(1, cell * 0.02);
  rows(ctx, w, h, step, (x, y) => {
    const tone = r();
    ctx.fillStyle = tone < 0.33 ? mat.dark : tone > 0.8 ? mat.light : mat.base;
    ctx.globalAlpha = 0.25 + r() * 0.2;
    if (mat.pattern === "tile") {
      ctx.beginPath();
      ctx.arc(x + step / 2, y + step * 0.2, step / 2, 0, Math.PI);
      ctx.fill();
      ctx.globalAlpha = 0.6; ctx.strokeStyle = mat.dark; ctx.stroke();
    } else {
      ctx.fillRect(x + 1, y + 1, step - 2, step * (mat.pattern === "slate" ? 0.9 : 0.95));
      ctx.globalAlpha = 0.55; ctx.strokeStyle = mat.dark;
      ctx.strokeRect(x + 1, y + 1, step - 2, step);
    }
    ctx.globalAlpha = 1;
  });
}

export async function renderRoof(map: ResolvedMap, roof: RoofSpec, rect: Rect, cell = map.cell): Promise<Canvas> {
  const w = Math.max(1, Math.round(rect[2] * cell)), h = Math.max(1, Math.round(rect[3] * cell));
  const horizontal = roof.ridge === "h" || (roof.ridge === "auto" && rect[2] >= rect[3]);
  // Крыша рисуется с горизонтальным коньком; для вертикального холст поворачивается так, что светлый скат — западный.
  const W = horizontal ? w : h, H = horizontal ? h : w;
  const flat = createCanvas(W, H);
  const ctx = flat.getContext("2d");
  const seed = hashString(`${map.spec.id}|${roof.id}`);
  const packMat = map.pack.spec.materials[roof.material];
  const mat = ROOF_MATERIALS[roof.material] ?? ROOF_MATERIALS.shingle;
  const slope = createCanvas(W, Math.ceil(H / 2));
  const sctx = slope.getContext("2d");
  const tex = packMat ? await loadAsset(map.pack, packMat.texture) : undefined;
  if (tex) {
    sctx.fillStyle = sctx.createPattern(tex, "repeat")!;
    sctx.fillRect(0, 0, slope.width, slope.height);
  } else paintSlope(sctx, slope.width, slope.height, mat, cell, seed);
  // Северный скат светлее, южный (зеркальный) — в тени.
  ctx.drawImage(slope, 0, 0);
  ctx.fillStyle = "#fff4d8"; ctx.globalAlpha = 0.08; ctx.fillRect(0, 0, W, slope.height);
  ctx.globalAlpha = 1;
  ctx.save(); ctx.translate(0, H); ctx.scale(1, -1); ctx.drawImage(slope, 0, 0); ctx.restore();
  ctx.fillStyle = "#000000"; ctx.globalAlpha = 0.22; ctx.fillRect(0, H - slope.height, W, slope.height);
  ctx.globalAlpha = 1;
  // Конёк и карниз.
  ctx.strokeStyle = mat.dark;
  ctx.lineWidth = Math.max(2, cell * 0.08);
  ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
  ctx.strokeStyle = mat.light; ctx.globalAlpha = 0.5; ctx.lineWidth = Math.max(1, cell * 0.025);
  ctx.beginPath(); ctx.moveTo(0, H / 2 - cell * 0.04); ctx.lineTo(W, H / 2 - cell * 0.04); ctx.stroke();
  ctx.globalAlpha = 0.7;
  ctx.strokeStyle = "#1d1712";
  ctx.lineWidth = Math.max(2, cell * 0.05);
  ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2, W - ctx.lineWidth, H - ctx.lineWidth);
  ctx.globalAlpha = 1;
  if (horizontal) return flat;
  const c = createCanvas(w, h);
  const out = c.getContext("2d");
  out.translate(0, h);
  out.rotate(-Math.PI / 2);
  out.drawImage(flat, 0, 0);
  return c;
}
