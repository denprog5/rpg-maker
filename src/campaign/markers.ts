// Значки меток заданий: главное, дополнительное, личное, зацепка, «сдать задание». Рисуются кодом в облике значков
// глобальной карты (пергамент и тушь пака), чтобы метки мастера выглядели частью карты, а не значками ядра.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { QUEST_MARKERS } from "./schema.ts";

type Marker = (typeof QUEST_MARKERS)[number];

/** Цвет каймы по виду: золото — главное, серебро — дополнительное, роза — личное, синь — зацепка, зелень — сдать. */
const RIM: Record<Marker, string> = { main: "#d9a520", side: "#b8bcc4", personal: "#c4607a", clue: "#4f86c6", "turn-in": "#5aa05a" };
const NAME: Record<Marker, string> = { main: "Главное задание", side: "Дополнительное задание", personal: "Личное задание", clue: "Зацепка", "turn-in": "Сдать задание" };

function glyph(ctx: SKRSContext2D, kind: Marker, cx: number, cy: number, s: number, ink: string) {
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  switch (kind) {
    case "main":
    case "side":
      // Восклицательный знак.
      ctx.moveTo(cx - s * 0.13, cy - s * 0.7); ctx.lineTo(cx + s * 0.13, cy - s * 0.7); ctx.lineTo(cx + s * 0.08, cy + s * 0.25); ctx.lineTo(cx - s * 0.08, cy + s * 0.25); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(cx, cy + s * 0.52, s * 0.13, 0, Math.PI * 2); ctx.fill();
      break;
    case "personal": {
      // Пятиконечная звезда.
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? s * 0.32 : s * 0.75, a = -Math.PI / 2 + (i * Math.PI) / 5;
        if (i) ctx.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a)); else ctx.moveTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
      ctx.closePath(); ctx.fill();
      break;
    }
    case "clue":
      // Лупа.
      ctx.lineWidth = s * 0.16;
      ctx.arc(cx - s * 0.12, cy - s * 0.12, s * 0.38, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + s * 0.16, cy + s * 0.16); ctx.lineTo(cx + s * 0.6, cy + s * 0.6); ctx.lineWidth = s * 0.22; ctx.stroke();
      break;
    case "turn-in":
      // Галочка.
      ctx.lineWidth = s * 0.24;
      ctx.moveTo(cx - s * 0.55, cy + s * 0.02); ctx.lineTo(cx - s * 0.15, cy + s * 0.45); ctx.lineTo(cx + s * 0.6, cy - s * 0.5); ctx.stroke();
      break;
  }
}

/** Значок метки: круг-пергамент с каймой цвета вида, тушью пака по краю и знаком в середине. */
export function drawQuestMarker(kind: Marker, px = 128, ink = "#3b2c1e") {
  const c = createCanvas(px, px);
  const ctx = c.getContext("2d");
  const cx = px / 2, cy = px / 2, r = px * 0.44;
  ctx.shadowColor = "rgba(0,0,0,0.55)";
  ctx.shadowBlur = px * 0.05;
  ctx.fillStyle = RIM[kind];
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = px * 0.035;
  ctx.strokeStyle = ink;
  ctx.stroke();
  ctx.fillStyle = "#f3e7c9";
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.78, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = px * 0.02;
  ctx.stroke();
  glyph(ctx, kind, cx, cy, r * 0.62, ink);
  return c;
}

/**
 * Записывает значки рядом со сводкой: <dir>/<prefix>quest-<вид>.webp (плоско — так их выгружает uploadFolder и чистит
 * по префиксу). Возвращает имена файлов по видам — их кладёт открытая сводка кампании (markers). Значки ничего не
 * выдают: что за задания, знает только тайная часть.
 */
export async function writeQuestMarkers(dir: string, prefix: string, ink?: string): Promise<Record<string, string>> {
  mkdirSync(dir, { recursive: true });
  const out: Record<string, string> = {};
  for (const kind of QUEST_MARKERS) {
    const file = `${prefix}quest-${kind}.webp`;
    writeFileSync(join(dir, file), await drawQuestMarker(kind, 128, ink).encode("webp", 90));
    out[kind] = file;
  }
  return out;
}

export const QUEST_MARKER_NAMES = NAME;
