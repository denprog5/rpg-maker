// Лист-превью: ассеты на одной картинке, текстуры показаны мозаикой 2 × 2, чтобы видеть швы.
// Подпись — id, вид, footprint и профиль; ассеты с замечаниями QA подписаны красным.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { AssetMeta, Pack } from "../library/pack.ts";

export interface SheetOptions {
  /** Только эти ассеты (по умолчанию — все). */
  ids?: string[];
  title?: string;
  cellPx?: number;
  perRow?: number;
  limit?: number;
}

export async function contactSheet(pack: Pack, options: SheetOptions = {}): Promise<Buffer> {
  const wanted = options.ids ? new Set(options.ids) : undefined;
  // Без списка id — только свои ассеты пака: библиотеки бывают на сотни тысяч картинок.
  const items = wanted ? [...wanted].map((id) => pack.assets.get(id)).filter((m) => m !== undefined) : [...pack.own.values()];
  return assetSheet(items, (m) => pack.assetPath(m.id), { ...options, title: `${pack.spec.name}${options.title ? ` — ${options.title}` : ""}` });
}

export async function assetSheet(all: AssetMeta[], pathOf: (m: AssetMeta) => string, options: SheetOptions = {}): Promise<Buffer> {
  const cellPx = options.cellPx ?? 180;
  const items = [...all].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)).slice(0, options.limit ?? 400);
  const perRow = options.perRow ?? 8;
  const pad = 14;
  const labelH = 34;
  const rows = Math.max(1, Math.ceil(items.length / perRow));
  const c = createCanvas(perRow * (cellPx + pad) + pad, rows * (cellPx + labelH + pad) + pad + 50);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#1d1a17";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#e9dcc5";
  ctx.font = "bold 26px sans-serif";
  ctx.fillText(`${options.title ?? ""} — ${items.length}${all.length > items.length ? ` из ${all.length}` : ""} ассетов`, pad, 36);
  for (let i = 0; i < items.length; i++) {
    const meta = items[i];
    const x = pad + (i % perRow) * (cellPx + pad);
    const y = 50 + pad + Math.floor(i / perRow) * (cellPx + labelH + pad);
    // Шахматка под прозрачными ассетами показывает, где альфа.
    for (let k = 0; k < 6; k++) for (let j = 0; j < 6; j++) {
      ctx.fillStyle = (k + j) % 2 ? "#3a352f" : "#2c2824";
      ctx.fillRect(x + (k * cellPx) / 6, y + (j * cellPx) / 6, cellPx / 6, cellPx / 6);
    }
    try {
      const img = await loadImage(pathOf(meta));
      if (meta.kind === "texture" || meta.kind === "wall") {
        for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) ctx.drawImage(img, x + (k * cellPx) / 2, y + (j * cellPx) / 2, cellPx / 2, cellPx / 2);
      } else {
        const s = Math.min(cellPx / img.width, cellPx / img.height) * 0.94;
        ctx.drawImage(img, x + (cellPx - img.width * s) / 2, y + (cellPx - img.height * s) / 2, img.width * s, img.height * s);
      }
    } catch {
      ctx.fillStyle = "#7a2b2b";
      ctx.fillRect(x, y, cellPx, cellPx);
    }
    const qa = meta.qa as { ok?: boolean } | undefined;
    ctx.fillStyle = qa && qa.ok === false ? "#ff8a6a" : "#d8ccb6";
    ctx.font = "15px sans-serif";
    ctx.fillText(meta.id, x, y + cellPx + 18, cellPx);
    ctx.fillStyle = "#8d8475";
    ctx.font = "12px sans-serif";
    ctx.fillText(`${meta.kind}${meta.footprint ? ` ${meta.footprint.join("×")}` : ""}${meta.profile ? ` · ${meta.profile}` : ""}${meta.light ? ` · ${meta.light}` : ""}`, x, y + cellPx + 32, cellPx);
  }
  return c.encode("webp", 85);
}
