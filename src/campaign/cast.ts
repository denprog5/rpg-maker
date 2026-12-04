// Облик именованных ролей кампании (этап 8 плана v2): портрет в стиле пака и круглая фишка из него.
// Портрет — campaigns/<id>/cast/<роль>.webp: его рисует Codex (rpgm campaign cast) или кладёт владелец. Фишку вырезает
// код: круг по лицу, кайма тушью пака и латунью, без второй генерации. Листов существ здесь нет — только графика.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage, type Image } from "@napi-rs/canvas";
import { runCodexImage } from "../assets/codex.ts";
import { codexBatchInstruction } from "../assets/prompt.ts";
import type { Pack } from "../library/pack.ts";
import type { CastSpec } from "./schema.ts";

/** Исходный портрет роли: webp, png или jpg в campaigns/<id>/cast/. */
export function castSource(dir: string, id: string): string | null {
  for (const ext of ["webp", "png", "jpg", "jpeg"]) {
    const f = join(dir, "cast", `${id}.${ext}`);
    if (existsSync(f)) return f;
  }
  return null;
}

/**
 * Стиль пака для портрета: палитра и манера те же, а ракурс «строго сверху» и «ассет карты» убираются — портрет
 * рисуется лицом к зрителю.
 */
export function portraitStyle(prompt: string): string {
  return prompt.replace(/tabletop battle ?map asset/gi, "character illustration").split(",").map((p) => p.trim())
    .filter((p) => p && !/top-down|orthographic|straight down|from above|degrees|battle ?map|readable silhouette/i.test(p)).join(", ");
}

/** Промпт портрета: голова и плечи, стиль пака, без текста и рамки — фишку из него вырежет код. */
export function castPrompt(pack: Pack | undefined, member: CastSpec): string {
  const style = portraitStyle(pack?.spec.style.prompt ?? "hand-painted dark fantasy illustration");
  return [
    `Character portrait, head and shoulders, of ${member.name}: ${member.look.replace(/\s+/g, " ").trim()}.`,
    "Facing the viewer three-quarter view, face in the upper middle of the canvas, whole head visible with space around it, expressive and readable at small size.",
    "Plain softly lit dark background, no scenery details.",
    `Style: ${style}.`,
    "No text, no letters, no logos, no frame, no border, no watermark."
  ].join(" ");
}

/** Квадратный кроп cover → size × size. */
function square(img: Image, size: number, focusY = 0.42) {
  const c = createCanvas(size, size);
  const ctx = c.getContext("2d");
  const s = Math.min(img.width, img.height);
  const sx = (img.width - s) / 2;
  const sy = Math.max(0, Math.min(img.height - s, img.height * focusY - s / 2));
  ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size);
  return c;
}

/** Фишка: круг по лицу (верх портрета чуть крупнее), кайма латунью и тушью пака, прозрачный фон. */
export function drawCastToken(img: Image, px = 256, ink = "#3b2c1e") {
  const c = createCanvas(px, px);
  const ctx = c.getContext("2d");
  const r = px * 0.46, cx = px / 2, cy = px / 2;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  // Лицо крупнее, чем на портрете: берём центральные 80% по ширине и верхнюю часть.
  const s = Math.min(img.width, img.height) * 0.8;
  ctx.drawImage(img, (img.width - s) / 2, Math.max(0, img.height * 0.4 - s / 2), s, s, cx - r, cy - r, r * 2, r * 2);
  ctx.restore();
  ctx.lineWidth = px * 0.045; ctx.strokeStyle = "#b08a3e";
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = px * 0.016; ctx.strokeStyle = ink;
  ctx.beginPath(); ctx.arc(cx, cy, r + px * 0.022, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r - px * 0.022, 0, Math.PI * 2); ctx.stroke();
  return c;
}

export interface CastFiles { portrait: string; token: string }

/**
 * Записывает облик в папку сборки кампании: <prefix>cast-<id>.webp (портрет 512) и <prefix>cast-<id>-token.webp (256).
 * Возвращает файлы по ролям; ролей без портрета в ответе нет.
 */
export async function writeCast(dir: string, cast: CastSpec[], outDir: string, prefix: string, ink?: string): Promise<Record<string, CastFiles>> {
  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) if (f.startsWith(`${prefix}cast-`)) rmSync(join(outDir, f), { force: true });
  const out: Record<string, CastFiles> = {};
  for (const m of cast) {
    const src = castSource(dir, m.id);
    if (!src) continue;
    const img = await loadImage(src);
    const portrait = `${prefix}cast-${m.id}.webp`, token = `${prefix}cast-${m.id}-token.webp`;
    writeFileSync(join(outDir, portrait), await square(img, 512).encode("webp", 88));
    writeFileSync(join(outDir, token), await drawCastToken(img, 256, ink).encode("webp", 90));
    out[m.id] = { portrait, token };
  }
  return out;
}

/**
 * Портреты ролей через Codex одной сессией (фабрика ассетов: свои правила экономии токенов). Только роли без файла,
 * с force — все. dryRun печатает промпты и ничего не генерирует. Готовый PNG сохраняется в cast/<id>.webp.
 */
export async function generateCast(dir: string, cast: CastSpec[], pack: Pack | undefined, options: { force?: boolean; dryRun?: boolean; log?: (s: string) => void } = {}) {
  const log = options.log ?? ((s: string) => console.log(s));
  const todo = cast.filter((m) => options.force || !castSource(dir, m.id));
  if (!todo.length) { log("Все портреты на месте."); return { made: [] as string[], failed: [] as string[] }; }
  const requests = todo.map((m) => ({ subject: castPrompt(pack, m), size: "1024x1024" as const, fileName: `cast-${m.id}.png` }));
  if (options.dryRun) {
    for (const r of requests) log(`→ ${r.fileName}: ${r.subject}`);
    return { made: [], failed: [] };
  }
  const runDir = join(dir, "cast", "_raw", `s${Date.now().toString(36)}`);
  mkdirSync(runDir, { recursive: true });
  log(`→ портреты: ${todo.map((m) => m.id).join(", ")} (одна сессия Codex на ${todo.length})`);
  const run = await runCodexImage({ cwd: runDir, instruction: codexBatchInstruction(requests), expectedFiles: requests.map((r) => r.fileName) });
  const made: string[] = [], failed: string[] = [];
  for (const [i, m] of todo.entries()) {
    const file = run.files[i];
    if (!file) { failed.push(m.id); log(`  ✖ ${m.id}: ${run.reason ?? "файл не появился"}`); continue; }
    const img = await loadImage(file);
    writeFileSync(join(dir, "cast", `${m.id}.webp`), await square(img, 768, 0.5).encode("webp", 90));
    made.push(m.id);
    log(`  ✔ ${m.id}`);
  }
  if (run.tokens) log(`  токенов Codex: ${run.tokens}`);
  return { made, failed };
}
