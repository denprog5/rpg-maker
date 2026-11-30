// Проверочные превью: сетка, коллизии, маршрут, свет и замечания поверх фона.
import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import { parseEdge } from "../geometry/grid.ts";
import type { ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";
import { grow, searchZone } from "../export/gameplay.ts";
import { trapPlan } from "../export/trap-plan.ts";
import type { Issue } from "../validate/issues.ts";
import type { LaneResult } from "../validate/validate.ts";

const PROFILE_COLORS: Record<string, string> = {
  solid: "#ff4d4d", low: "#ffa23a", limited: "#ffd54a", foliage: "#7fd36b", window: "#5fd3ff", veil: "#c78bff"
};

/** Цвет контура предмета по укрытию: половинное, три четверти, полное. */
const COVER_COLORS: Record<string, string> = { half: "#ffa23a", threeQuarters: "#ffd54a", total: "#ff4d4d" };

/** Плиты и рычаги головоломок, ловушки и тайники. */
function drawGameplay(ctx: SKRSContext2D, level: ResolvedLevel, cell: number, lw: number) {
  ctx.save();
  ctx.font = `bold ${Math.round(cell * 0.3)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const puzzle of level.puzzles) {
    for (const plate of puzzle.plates) {
      const [x, y, w, h] = plate.rect;
      ctx.fillStyle = "rgba(226,169,72,0.28)";
      ctx.fillRect(x * cell, y * cell, w * cell, h * cell);
      ctx.strokeStyle = "#e2a948";
      ctx.lineWidth = lw * 1.2;
      ctx.strokeRect(x * cell, y * cell, w * cell, h * cell);
      ctx.fillStyle = "#ffe2a0";
      ctx.fillText(plate.label ?? plate.id, (x + w / 2) * cell, (y + h / 2) * cell);
    }
  }
  const dashed = (r: readonly number[], color: string, label: string) => {
    const [x, y, w, h] = r;
    ctx.strokeStyle = color;
    ctx.lineWidth = lw * 0.8;
    ctx.setLineDash([cell * 0.08, cell * 0.1]);
    ctx.strokeRect(x * cell, y * cell, w * cell, h * cell);
    ctx.setLineDash([]);
    if (label) {
      ctx.fillStyle = color;
      ctx.fillText(label, (x + w / 2) * cell, (y + 0.22) * cell);
    }
  };
  // Где замечают ловушку и ищут тайник; фиолетовым — телепорты.
  for (const trap of level.traps) if (trap.detect || trap.disarmDc) dashed(grow(level, trap.rect, trap.alert), "#e0873a", "");
  for (const puzzle of level.puzzles) {
    const zone = puzzle.kind === "search" ? searchZone(level, puzzle) : undefined;
    if (zone) dashed(zone, "#4fa3d9", `ПОИСК ${puzzle.dc ?? ""}`.trim());
  }
  for (const tp of level.teleports) {
    for (const [r, label] of [[tp.from, "ТП"], [tp.to, "ТП ВЫХОД"]] as const) {
      const [x, y, w, h] = r;
      ctx.fillStyle = "rgba(138,92,255,0.22)";
      ctx.fillRect(x * cell, y * cell, w * cell, h * cell);
      ctx.strokeStyle = "#8a5cff";
      ctx.lineWidth = lw;
      ctx.strokeRect(x * cell, y * cell, w * cell, h * cell);
      ctx.fillStyle = "#c9b5ff";
      ctx.fillText(label, (x + w / 2) * cell, (y + h / 2) * cell);
    }
  }
  for (const trap of level.traps) {
    // Зона поражения (оранжевая) и линия из источника в неё: огненный шар из статуи, молния по коридору.
    const plan = trapPlan(level, trap);
    if (plan.separate) {
      const [ax, ay, aw, ah] = plan.area;
      ctx.fillStyle = "rgba(255,150,50,0.16)";
      ctx.fillRect(ax * cell, ay * cell, aw * cell, ah * cell);
      dashed(plan.area, "#ff9a3a", "");
    }
    if (plan.source) {
      const [sx, sy] = plan.source.at;
      const [ax, ay, aw, ah] = plan.area;
      ctx.strokeStyle = "#ffb03a";
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(sx * cell, sy * cell);
      ctx.lineTo((ax + aw / 2) * cell, (ay + ah / 2) * cell);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx * cell, sy * cell, cell * 0.3, 0, Math.PI * 2);
      ctx.stroke();
    }
    const [x, y, w, h] = trap.rect;
    ctx.fillStyle = "rgba(220,50,40,0.22)";
    ctx.fillRect(x * cell, y * cell, w * cell, h * cell);
    ctx.strokeStyle = "#ff4a3a";
    ctx.lineWidth = lw;
    ctx.setLineDash([cell * 0.12, cell * 0.08]);
    ctx.strokeRect(x * cell, y * cell, w * cell, h * cell);
    ctx.setLineDash([]);
    ctx.fillStyle = "#ff8a7a";
    ctx.fillText("ЛОВУШКА", (x + w / 2) * cell, (y + h / 2) * cell);
  }
  for (const loot of level.loot) {
    const [x, y] = loot.at;
    ctx.fillStyle = "#7dffb0";
    ctx.beginPath();
    ctx.moveTo(x * cell, (y - 0.32) * cell);
    ctx.lineTo((x + 0.32) * cell, y * cell);
    ctx.lineTo(x * cell, (y + 0.32) * cell);
    ctx.lineTo((x - 0.32) * cell, y * cell);
    ctx.closePath();
    ctx.fill();
    ctx.fillText("$", x * cell, (y - 0.62) * cell);
  }
  ctx.restore();
}

export function drawGrid(ctx: SKRSContext2D, level: ResolvedLevel, cell: number, alpha = 0.35) {
  ctx.save();
  ctx.strokeStyle = `rgba(230,220,200,${alpha})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= level.cols; x++) { ctx.moveTo(x * cell + 0.5, 0); ctx.lineTo(x * cell + 0.5, level.rows * cell); }
  for (let y = 0; y <= level.rows; y++) { ctx.moveTo(0, y * cell + 0.5); ctx.lineTo(level.cols * cell, y * cell + 0.5); }
  ctx.stroke();
  ctx.restore();
}

export function gridPreview(base: Canvas, level: ResolvedLevel, cell: number): Canvas {
  const c = createCanvas(base.width, base.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(base, 0, 0);
  drawGrid(ctx, level, cell);
  return c;
}

export function checkPreview(base: Canvas, map: ResolvedMap, level: ResolvedLevel, cell: number, lane: LaneResult | undefined, issues: Issue[]): Canvas {
  const c = createCanvas(base.width, base.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(base, 0, 0);
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(0, 0, c.width, c.height);
  drawGrid(ctx, level, cell, 0.25);
  const lw = Math.max(2, cell * 0.04);

  if (lane?.found) {
    ctx.fillStyle = "rgba(40,220,230,0.22)";
    for (const cc of lane.cells) ctx.fillRect((cc % level.cols) * cell, Math.floor(cc / level.cols) * cell, cell, cell);
    ctx.strokeStyle = "rgba(60,240,255,0.9)";
    ctx.lineWidth = lw * 1.5;
    ctx.beginPath();
    lane.path.forEach(([x, y], i) => {
      const px = (x + lane.width / 2) * cell;
      const py = (y + lane.width / 2) * cell;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    });
    ctx.stroke();
  }

  ctx.fillStyle = "rgba(255,120,40,0.18)";
  for (let cc = 0; cc < level.blocked.length; cc++) {
    if (level.blocked[cc]) ctx.fillRect((cc % level.cols) * cell, Math.floor(cc / level.cols) * cell, cell, cell);
  }

  ctx.lineCap = "round";
  for (const edge of level.edges.values()) {
    const { o, x, y } = parseEdge(edge.key);
    let color: string | undefined;
    if (edge.kind === "wall") color = PROFILE_COLORS[edge.profile];
    else if (edge.kind === "door") color = "#4d7cff";
    else if (edge.kind === "secret") color = "#b04dff";
    else if (edge.kind === "window") color = PROFILE_COLORS.window;
    else if (edge.kind === "border") color = "#4dff88";
    if (!color) continue;
    ctx.strokeStyle = color;
    ctx.lineWidth = edge.kind === "door" || edge.kind === "secret" ? lw * 2 : lw;
    ctx.beginPath();
    ctx.moveTo(x * cell, y * cell);
    ctx.lineTo((o === "h" ? x + 1 : x) * cell, (o === "h" ? y : y + 1) * cell);
    ctx.stroke();
  }
  for (const prop of level.props) {
    if (prop.difficult) {
      // Трудная местность — штриховка поверх предмета.
      ctx.save();
      ctx.beginPath();
      prop.poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * cell, y * cell) : ctx.moveTo(x * cell, y * cell)));
      ctx.closePath();
      ctx.clip();
      ctx.strokeStyle = "rgba(200,160,90,0.85)";
      ctx.lineWidth = lw * 0.7;
      const [bx, by, bw, bh] = prop.box;
      for (let t = -bh; t < bw + bh; t += 0.25) {
        ctx.beginPath();
        ctx.moveTo((bx + t) * cell, by * cell);
        ctx.lineTo((bx + t - bh) * cell, (by + bh) * cell);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (prop.profile === "none") continue;
    ctx.strokeStyle = COVER_COLORS[prop.cover] ?? PROFILE_COLORS[prop.profile] ?? "#fff";
    ctx.lineWidth = lw * (prop.cover === "total" ? 1.4 : 1);
    ctx.beginPath();
    prop.poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * cell, y * cell) : ctx.moveTo(x * cell, y * cell)));
    ctx.closePath();
    ctx.stroke();
  }
  drawGameplay(ctx, level, cell, lw);
  for (const lamp of level.lights) {
    const [x, y] = lamp.at;
    ctx.strokeStyle = "rgba(255,220,90,0.55)";
    ctx.lineWidth = lw * 0.6;
    ctx.setLineDash([cell * 0.15, cell * 0.12]);
    ctx.beginPath();
    ctx.arc(x * cell, y * cell, lamp.config.dim * cell, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#ffd84d";
    ctx.beginPath();
    ctx.arc(x * cell, y * cell, cell * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  if (map.spec.spawn) {
    const [sx, sy, sw, sh] = map.spec.spawn;
    ctx.strokeStyle = "#4dff88";
    ctx.lineWidth = lw;
    ctx.setLineDash([cell * 0.2, cell * 0.1]);
    ctx.strokeRect(sx * cell, sy * cell, sw * cell, sh * cell);
    ctx.setLineDash([]);
  }
  ctx.font = `bold ${Math.round(cell * 0.32)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const issue of issues) {
    if (!issue.at || issue.severity === "info" || (issue.level && issue.level !== level.id)) continue;
    const [x, y] = issue.at;
    ctx.strokeStyle = issue.severity === "error" ? "#ff2a2a" : "#ffcc00";
    ctx.lineWidth = lw * 1.5;
    ctx.beginPath();
    ctx.arc((x + 0.5) * cell, (y + 0.5) * cell, cell * 0.7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText(issue.rule, (x + 0.5) * cell, (y - 0.5) * cell);
  }
  return c;
}

/** Лист крупных планов всех проёмов при 100 %. */
export function openingsSheet(base: Canvas, level: ResolvedLevel, cell: number, lane?: LaneResult): Canvas | undefined {
  const items = level.openings.filter((o) => o.spec.kind !== "window");
  const borders = [level.entrance, level.exit].filter((e) => e.length);
  const crops: { x: number; y: number; label: string }[] = [];
  const span = 7;
  for (const o of items) {
    const cx = (o.a[0] + o.b[0]) / 2;
    const cy = (o.a[1] + o.b[1]) / 2;
    crops.push({ x: cx - span / 2, y: cy - span / 2, label: o.id });
  }
  for (const keys of borders) {
    const first = parseEdge(keys[0]);
    const last = parseEdge(keys[keys.length - 1]);
    crops.push({ x: (first.x + last.x) / 2 - span / 2 + 0.5, y: (first.y + last.y) / 2 - span / 2 + 0.5, label: keys === level.entrance ? "вход" : "выход" });
  }
  if (!crops.length) return undefined;
  const size = span * cell;
  const perRow = Math.min(4, crops.length);
  const sheet = createCanvas(perRow * (size + 20) + 20, Math.ceil(crops.length / perRow) * (size + 60) + 20);
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "#1b1917";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  crops.forEach((crop, i) => {
    const dx = 20 + (i % perRow) * (size + 20);
    const dy = 20 + Math.floor(i / perRow) * (size + 60);
    ctx.save();
    ctx.beginPath();
    ctx.rect(dx, dy, size, size);
    ctx.clip();
    ctx.drawImage(base, crop.x * cell, crop.y * cell, size, size, dx, dy, size, size);
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1;
    for (let k = 0; k <= span; k++) {
      const ox = dx + ((Math.ceil(crop.x) - crop.x) + k) * cell;
      const oy = dy + ((Math.ceil(crop.y) - crop.y) + k) * cell;
      ctx.beginPath(); ctx.moveTo(ox, dy); ctx.lineTo(ox, dy + size); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(dx, oy); ctx.lineTo(dx + size, oy); ctx.stroke();
    }
    if (lane?.found) {
      ctx.fillStyle = "rgba(40,220,230,0.18)";
      for (const cc of lane.cells) {
        const x = cc % level.cols;
        const y = Math.floor(cc / level.cols);
        ctx.fillRect(dx + (x - crop.x) * cell, dy + (y - crop.y) * cell, cell, cell);
      }
    }
    ctx.restore();
    ctx.fillStyle = "#e8dcc8";
    ctx.font = "24px sans-serif";
    ctx.fillText(crop.label, dx, dy + size + 34);
  });
  return sheet;
}

export function scaleCanvas(src: Canvas, maxWidth: number): Canvas {
  if (src.width <= maxWidth) return src;
  const k = maxWidth / src.width;
  const c = createCanvas(Math.round(src.width * k), Math.round(src.height * k));
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/**
 * Лист комнат для дешёвой визуальной оценки интерьера: каждая комната крупно (ppc px на клетку) с подписью,
 * размером и метками замечаний D, I и C. Один файл вместо осмотра всей карты.
 */
export function roomsSheet(base: Canvas, level: ResolvedLevel, cell: number, issues: Issue[], ppc = 30, only?: Set<string>): Canvas | undefined {
  const rooms = level.areas.filter((a) => a.spec.kind !== "corridor" && (!only || only.has(a.spec.id)));
  if (!rooms.length) return undefined;
  const pad = 0.4;
  const gap = 18;
  const capH = 50;
  const maxW = 2200;
  const tiles = rooms.map((a) => {
    const [x, y, w, h] = a.bbox;
    return { a, x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2, pw: Math.round((w + pad * 2) * ppc), ph: Math.round((h + pad * 2) * ppc), dx: 0, dy: 0 };
  }).sort((p, q) => q.ph - p.ph);
  let cx = gap;
  let cy = gap;
  let rowH = 0;
  for (const t of tiles) {
    if (cx > gap && cx + t.pw + gap > maxW) { cx = gap; cy += rowH + capH + gap; rowH = 0; }
    t.dx = cx;
    t.dy = cy;
    cx += t.pw + gap;
    rowH = Math.max(rowH, t.ph);
  }
  const sheet = createCanvas(Math.max(...tiles.map((t) => t.dx + t.pw)) + gap, cy + rowH + capH + gap);
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "#1b1917";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  const mine = issues.filter((i) => i.severity !== "info" && (!i.level || i.level === level.id) && /^[DIC]\d/.test(i.rule) && i.at);
  for (const t of tiles) {
    // Источник может выходить за край фона: обрезаем и сдвигаем приёмник.
    const sx = Math.max(0, t.x * cell);
    const sy = Math.max(0, t.y * cell);
    const ex = Math.min(base.width, (t.x + t.w) * cell);
    const ey = Math.min(base.height, (t.y + t.h) * cell);
    const k = ppc / cell;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(base, sx, sy, ex - sx, ey - sy, t.dx + (sx - t.x * cell) * k, t.dy + (sy - t.y * cell) * k, (ex - sx) * k, (ey - sy) * k);
    const [bx, by, bw, bh] = t.a.bbox;
    const here = mine.filter((i) => i.at![0] >= bx - 0.5 && i.at![0] <= bx + bw + 0.5 && i.at![1] >= by - 0.5 && i.at![1] <= by + bh + 0.5);
    ctx.font = "bold 13px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const i of here) {
      const px = t.dx + (i.at![0] - t.x) * ppc;
      const py = t.dy + (i.at![1] - t.y) * ppc;
      ctx.beginPath();
      ctx.arc(px, py, 12, 0, Math.PI * 2);
      ctx.fillStyle = i.severity === "error" ? "rgba(220,40,40,0.9)" : "rgba(235,120,20,0.88)";
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(i.rule, px, py + 1);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#e8dcc8";
    ctx.font = "18px sans-serif";
    const title = `${t.a.spec.name ?? t.a.spec.id} · ${bw}×${bh}${t.a.spec.combat ? " · бой" : ""}${t.a.spec.secret ? " · тайная" : ""}`;
    ctx.fillText(title, t.dx, t.dy + t.ph + 22, t.pw);
    const codes = [...new Set(here.map((i) => i.rule))].sort();
    ctx.fillStyle = codes.length ? "#ff9a4a" : "#8fc98a";
    ctx.font = "15px sans-serif";
    ctx.fillText(codes.length ? codes.map((c) => `${c}×${here.filter((i) => i.rule === c).length}`).join("  ") : "без замечаний", t.dx, t.dy + t.ph + 42, t.pw);
  }
  return sheet;
}
