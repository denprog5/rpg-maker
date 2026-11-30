// Постобработка сырой картинки в ассет пака: альфа, обрезка, ориентация, размер по footprint,
// бесшовность текстур и автоматическая проверка качества.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp, { type Sharp } from "sharp";
import type { AssetMeta, GenEntry, Pack } from "../library/pack.ts";

export interface Raw {
  data: Buffer;
  width: number;
  height: number;
}

export interface QaReport {
  ok: boolean;
  problems: string[];
  notes: string[];
  metrics: Record<string, number | boolean>;
}

async function readRaw(input: string | Buffer | Sharp): Promise<Raw> {
  const img = typeof input === "string" || Buffer.isBuffer(input) ? sharp(input) : input;
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function toSharp(raw: Raw) {
  return sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } });
}

export function transparentFraction(raw: Raw, threshold = 16): number {
  let n = 0;
  for (let i = 3; i < raw.data.length; i += 4) if (raw.data[i] < threshold) n++;
  return n / (raw.width * raw.height);
}

/** Если генератор вернул непрозрачный фон, вырезаем его заливкой от краёв по цвету рамки. */
export function removeFlatBackground(raw: Raw, tolerance = 38): { raw: Raw; removed: number; bg: [number, number, number] } {
  const { width: w, height: h, data } = raw;
  const border: number[][] = [];
  for (let x = 0; x < w; x += 4) { border.push([...data.subarray((x) * 4, x * 4 + 3)]); border.push([...data.subarray(((h - 1) * w + x) * 4, ((h - 1) * w + x) * 4 + 3)]); }
  for (let y = 0; y < h; y += 4) { border.push([...data.subarray((y * w) * 4, (y * w) * 4 + 3)]); border.push([...data.subarray((y * w + w - 1) * 4, (y * w + w - 1) * 4 + 3)]); }
  const median = (k: number) => border.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(border.length / 2)];
  const bg: [number, number, number] = [median(0), median(1), median(2)];
  const out = Buffer.from(data);
  const seen = new Uint8Array(w * h);
  const queue: number[] = [];
  const near = (i: number) => {
    const d = Math.abs(data[i * 4] - bg[0]) + Math.abs(data[i * 4 + 1] - bg[1]) + Math.abs(data[i * 4 + 2] - bg[2]);
    return d <= tolerance * 3 * 0.6;
  };
  for (let x = 0; x < w; x++) { queue.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { queue.push(y * w, y * w + w - 1); }
  let removed = 0;
  for (let qi = 0; qi < queue.length; qi++) {
    const i = queue[qi];
    if (seen[i] || !near(i)) continue;
    seen[i] = 1;
    out[i * 4 + 3] = 0;
    removed++;
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) queue.push(i - 1);
    if (x < w - 1) queue.push(i + 1);
    if (y > 0) queue.push(i - w);
    if (y < h - 1) queue.push(i + w);
  }
  // Смягчаем край: пиксели рядом с вырезанным фоном получают частичную прозрачность.
  for (let i = 0; i < w * h; i++) {
    if (seen[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    let n = 0;
    for (const j of [i - 1, i + 1, i - w, i + w]) {
      const jx = j % w;
      if (j >= 0 && j < w * h && Math.abs(jx - x) <= 1 && Math.abs(((j - jx) / w) - y) <= 1 && seen[j]) n++;
    }
    if (n) out[i * 4 + 3] = Math.min(out[i * 4 + 3], 255 - n * 50);
  }
  return { raw: { data: out, width: w, height: h }, removed: removed / (w * h), bg };
}

export function alphaBBox(raw: Raw, threshold = 24): [number, number, number, number] | undefined {
  let x0 = raw.width, y0 = raw.height, x1 = -1, y1 = -1;
  for (let y = 0; y < raw.height; y++) {
    for (let x = 0; x < raw.width; x++) {
      if (raw.data[(y * raw.width + x) * 4 + 3] > threshold) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? undefined : [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
}

function meanStd(raw: Raw) {
  let sum = 0, sum2 = 0, n = 0;
  for (let i = 0; i < raw.data.length; i += 4) {
    const l = 0.2126 * raw.data[i] + 0.7152 * raw.data[i + 1] + 0.0722 * raw.data[i + 2];
    sum += l; sum2 += l * l; n++;
  }
  const mean = sum / n;
  return { mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)) };
}

/** Средняя разница соседних пикселей через шов, нормированная на обычную разницу соседей внутри. */
export function seamScore(raw: Raw): number {
  const { width: w, height: h, data } = raw;
  const px = (x: number, y: number, c: number) => data[(y * w + x) * 4 + c];
  let seam = 0, inner = 0, ns = 0, ni = 0;
  for (let y = 0; y < h; y += 2) for (let c = 0; c < 3; c++) {
    seam += Math.abs(px(w - 1, y, c) - px(0, y, c)); ns++;
    inner += Math.abs(px(w / 2, y, c) - px(w / 2 - 1, y, c)); ni++;
  }
  for (let x = 0; x < w; x += 2) for (let c = 0; c < 3; c++) {
    seam += Math.abs(px(x, h - 1, c) - px(x, 0, c)); ns++;
    inner += Math.abs(px(x, h / 2, c) - px(x, h / 2 - 1, c)); ni++;
  }
  return (seam / ns) / Math.max(1, inner / ni);
}

/** Бесшовность: смешиваем текстуру с её копией, сдвинутой на половину, по мягкой маске у краёв. */
export function makeSeamless(raw: Raw, band = 0.22): Raw {
  const { width: w, height: h, data } = raw;
  const out = Buffer.alloc(data.length);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = Math.min(x, w - 1 - x) / (w * band);
      const dy = Math.min(y, h - 1 - y) / (h * band);
      const m = smooth(Math.min(1, dx)) * smooth(Math.min(1, dy));
      const sx = (x + w / 2) % w;
      const sy = (y + h / 2) % h;
      const i = (y * w + x) * 4;
      const j = (sy * w + sx) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(data[i + c] * m + data[j + c] * (1 - m));
      out[i + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

export interface ProcessResult {
  meta: AssetMeta;
  qa: QaReport;
}

export async function processAsset(pack: Pack, entry: GenEntry, input: string | Buffer, source: Record<string, unknown> = {}): Promise<ProcessResult> {
  const assetDir = join(pack.dir, "assets");
  mkdirSync(assetDir, { recursive: true });
  const problems: string[] = [];
  const notes: string[] = [];
  const metrics: Record<string, number | boolean> = {};
  const ppc = pack.spec.ppc;
  let raw = await readRaw(input);
  metrics.rawWidth = raw.width;
  metrics.rawHeight = raw.height;
  let out: Sharp;
  let width: number;
  let height: number;

  if (entry.kind === "texture" || entry.kind === "wall") {
    const side = Math.min(raw.width, raw.height);
    const square = await readRaw(toSharp(raw).extract({ left: Math.floor((raw.width - side) / 2), top: Math.floor((raw.height - side) / 2), width: side, height: side }).resize(1024, 1024, { kernel: "lanczos3" }));
    metrics.seamBefore = round(seamScore(square));
    const seamless = metrics.seamBefore > 1.6 ? makeSeamless(square) : square;
    metrics.seamAfter = round(seamScore(seamless));
    metrics.madeSeamless = seamless !== square;
    const { mean, std } = meanStd(seamless);
    metrics.mean = round(mean);
    metrics.std = round(std);
    if (metrics.seamAfter > 2.2) problems.push(`заметный шов (${metrics.seamAfter})`);
    if (std < 6) problems.push("текстура почти однотонная");
    if (mean < 18) notes.push("очень тёмная текстура");
    if (mean > 220) problems.push("пересвечена");
    // Уровень освещённости по полю: большой перепад между четвертями — признак виньетки или блика.
    const quarters = await Promise.all([0, 1, 2, 3].map(async (q) => meanStd(await readRaw(toSharp(seamless).extract({ left: (q % 2) * 512, top: Math.floor(q / 2) * 512, width: 512, height: 512 }))).mean));
    metrics.lightingSpread = round(Math.max(...quarters) - Math.min(...quarters));
    if (metrics.lightingSpread > 40) problems.push(`неравномерное освещение (${metrics.lightingSpread})`);
    out = toSharp(seamless).removeAlpha();
    width = 1024;
    height = 1024;
  } else {
    let tf = transparentFraction(raw);
    metrics.transparentRaw = round(tf);
    if (tf < 0.04) {
      const cut = removeFlatBackground(raw);
      raw = cut.raw;
      tf = transparentFraction(raw);
      metrics.backgroundRemoved = round(cut.removed);
      notes.push(`фон без альфы вырезан по цвету rgb(${cut.bg.join(",")})`);
      if (cut.removed < 0.04) problems.push("нет прозрачного фона и вырезать его не удалось");
    }
    const box = alphaBBox(raw);
    if (!box) throw new Error(`${entry.id}: картинка полностью прозрачна`);
    const [bx, by, bw, bh] = box;
    const touches = bx <= 1 || by <= 1 || bx + bw >= raw.width - 1 || by + bh >= raw.height - 1;
    metrics.touchesEdge = touches;
    if (touches && entry.kind === "prop") problems.push("объект упирается в край холста — возможно, обрезан");
    let obj = toSharp(raw).extract({ left: bx, top: by, width: bw, height: bh });
    let ow = bw;
    let oh = bh;
    const [fw, fh] = entry.footprint ?? [1, 1];
    const fa = fw / fh;
    let ia = ow / oh;
    if ((fa > 1.15 && ia < 0.87) || (fa < 0.87 && ia > 1.15)) {
      obj = sharp(await obj.rotate(90).png().toBuffer());
      [ow, oh] = [oh, ow];
      ia = ow / oh;
      notes.push("повёрнут на 90° под footprint");
    }
    metrics.aspectMatch = round(Math.min(ia, fa) / Math.max(ia, fa));
    if (metrics.aspectMatch < 0.7) problems.push(`пропорции ${round(ia)} не совпадают с footprint ${round(fa)}`);
    width = Math.round(fw * ppc);
    height = Math.round(fh * ppc);
    const margin = entry.kind === "decal" ? 0 : Math.round(Math.min(width, height) * 0.02);
    const fitted = await obj.png().toBuffer().then((b) => sharp(b).resize(width - margin * 2, height - margin * 2, { fit: "inside", kernel: "lanczos3" }).png().toBuffer({ resolveWithObject: true }));
    const padX = width - fitted.info.width;
    const padY = height - fitted.info.height;
    out = sharp(fitted.data).extend({
      left: Math.floor(padX / 2), right: Math.ceil(padX / 2), top: Math.floor(padY / 2), bottom: Math.ceil(padY / 2),
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    });
    const final = await readRaw(sharp(await out.png().toBuffer()));
    metrics.coverage = round(1 - transparentFraction(final, 24));
    if (entry.kind === "prop" && metrics.coverage < 0.25) problems.push(`объект занимает только ${Math.round(metrics.coverage * 100)}% своей клетки`);
    out = sharp(await out.png().toBuffer());
  }

  const file = `${entry.id}.webp`;
  await out.webp({ quality: 90, alphaQuality: 100, effort: 5 }).toFile(join(assetDir, file));
  const qa: QaReport = { ok: problems.length === 0, problems, notes, metrics };
  const meta: AssetMeta = {
    id: entry.id, kind: entry.kind, file, width, height, ppc,
    ...(entry.footprint ? { footprint: entry.footprint } : {}),
    ...(entry.profile ? { profile: entry.profile } : {}),
    ...(entry.collision ? { collision: entry.collision } : {}),
    ...(entry.inset !== undefined ? { inset: entry.inset } : {}),
    ...(entry.light ? { light: entry.light } : {}),
    tags: entry.tags, prompt: entry.prompt,
    source: { generator: "codex-image", processedAt: new Date().toISOString(), ...source },
    qa: { ok: qa.ok, problems, notes, ...metrics }
  };
  writeFileSync(join(assetDir, `${entry.id}.json`), JSON.stringify(meta, null, 2) + "\n");
  pack.assets.set(entry.id, meta);
  pack.own.set(entry.id, meta);
  pack.aliased.delete(entry.id);
  pack.libraryOf.delete(entry.id);
  return { meta, qa };
}

/** Делит лист 2 × 2 на четыре сырые картинки. */
export async function splitSheet(file: string): Promise<Buffer[]> {
  const meta = await sharp(file).metadata();
  const w = Math.floor((meta.width ?? 0) / 2);
  const h = Math.floor((meta.height ?? 0) / 2);
  return Promise.all([0, 1, 2, 3].map((q) => sharp(file).extract({ left: (q % 2) * w, top: Math.floor(q / 2) * h, width: w, height: h }).png().toBuffer()));
}

function round(v: number) {
  return Math.round(v * 1000) / 1000;
}
