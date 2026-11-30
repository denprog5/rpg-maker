// Крупный план выбранных комнат с фона последней сборки: дешёвая проверка глазами после правки, без пересборки.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadImage, createCanvas } from "@napi-rs/canvas";
import { checkMap } from "../build.ts";
import { roomsSheet } from "./overlay.ts";

export async function lookRooms(specPath: string, rooms: string[], options: { root?: string; ppc?: number } = {}): Promise<string> {
  const root = options.root ?? process.cwd();
  const { map } = checkMap(specPath, root);
  const outDir = join(root, "out", map.spec.id);
  const manifestPath = join(outDir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`Нет сборки ${map.spec.id}: сначала rpgm build ${map.spec.id}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { backgrounds: Record<string, string> };
  const want = new Set(rooms);
  const sheets = [];
  for (const level of map.levels) {
    if (!level.areas.some((a) => want.has(a.spec.id))) continue;
    const bg = manifest.backgrounds[level.id];
    if (!bg) continue;
    const image = await loadImage(join(outDir, bg.split("/").pop()!));
    const base = createCanvas(image.width, image.height);
    base.getContext("2d").drawImage(image, 0, 0);
    // Замечания свежей проверки: если карту правили после сборки, кружки покажут уже исправленное.
    const sheet = roomsSheet(base, level, map.cell, map.issues.items, options.ppc ?? 48, want);
    if (sheet) sheets.push(sheet);
  }
  const known = new Set(map.levels.flatMap((l) => l.areas.map((a) => a.spec.id)));
  const unknown = rooms.filter((r) => !known.has(r));
  if (unknown.length) throw new Error(`Нет комнат: ${unknown.join(", ")}`);
  if (!sheets.length) throw new Error("Выбраны только коридоры или нет фона");
  const out = createCanvas(Math.max(...sheets.map((s) => s.width)), sheets.reduce((h, s) => h + s.height, 0));
  let y = 0;
  for (const s of sheets) { out.getContext("2d").drawImage(s, 0, y); y += s.height; }
  const file = join(outDir, "look.webp");
  writeFileSync(file, await out.encode("webp", 86));
  return file;
}
