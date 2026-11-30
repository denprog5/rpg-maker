import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { makeSeamless, processAsset, removeFlatBackground, seamScore, transparentFraction } from "../src/assets/process.ts";
import { codexInstruction, sizeFor, subjectPrompt } from "../src/assets/prompt.ts";
import { usageLimit } from "../src/assets/codex.ts";
import { generateCave } from "../src/generate/cave.ts";
import { generateDungeon } from "../src/generate/bsp.ts";
import { writeSpecFile } from "../src/generate/cells.ts";
import { furnishSpec } from "../src/generate/furnish.ts";
import { importWatabou } from "../src/generate/import.ts";
import { loadSpecFile, resolveMap } from "../src/spec/resolve.ts";
import { MapSpec } from "../src/spec/schema.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack } from "./helpers.ts";

const pack = testPack();
const errorsOf = (raw: unknown) => {
  const map = resolveMap(MapSpec.parse(raw), pack);
  const report = validateMap(map);
  return { report, map };
};

describe("генераторы", () => {
  it("пещера всегда проходима шириной 3", () => {
    for (const seed of [1, 2, 3, 4]) {
      const { report } = errorsOf({ ...generateCave({ id: "c", cols: 40, rows: 30, seed, style: "test" }), style: "test" });
      expect(report.errors, `seed ${seed}`).toBe(0);
      expect(report.levels[0].lane?.found).toBe(true);
    }
  });

  it("BSP-подземелье: среди вариантов есть проходимые, после записи и чтения карта та же", () => {
    let ok = 0;
    let sample: unknown;
    for (let seed = 1; seed <= 8; seed++) {
      const raw = { ...generateDungeon({ id: "d", cols: 40, rows: 30, rooms: 8, seed, style: "test" }), style: "test" };
      const { report } = errorsOf(raw);
      if (!report.errors) { ok++; sample ??= raw; }
    }
    // Сырой BSP проходим не всегда — generateMap перебирает до 40 сидов; здесь важно, что такие есть.
    expect(ok).toBeGreaterThanOrEqual(2);
    const dir = mkdtempSync(join(tmpdir(), "rpgm-map-"));
    const file = join(dir, "map.yaml");
    writeSpecFile(file, sample);
    expect(readFileSync(file, "utf8")).toContain("levels:");
    expect(loadSpecFile(file)).toEqual(MapSpec.parse(sample));
  });

  it("автомебель не ломает маршрут", () => {
    const raw = { ...generateCave({ id: "c", cols: 40, rows: 30, seed: 5, style: "test" }), style: "test" };
    raw.levels[0].areas[0].theme = "test-theme";
    const spec = MapSpec.parse(raw);
    spec.levels[0].areas[0].theme = undefined;
    spec.levels[0].areas[0].kind = "room";
    spec.levels[0].areas[0].floor = "stone";
    const { spec: furnished } = furnishSpec(spec, pack, 3);
    const report = validateMap(resolveMap(furnished, pack));
    expect(report.errors).toBe(0);
  });

  it("импорт One Page Dungeon: двери, колонны, масштаб", () => {
    const json = {
      title: "Тестовый склеп",
      rects: [{ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 1, w: 1, h: 3 }, { x: -2, y: 4, w: 5, h: 5 }, { x: 0, y: 9, w: 1, h: 1 }, { x: -1, y: 10, w: 3, h: 3 }],
      doors: [{ x: 0, y: 0, dir: { x: 0, y: 1 }, type: 3 }, { x: 0, y: 9, dir: { x: 0, y: 1 }, type: 1 }, { x: 0, y: 3, dir: { x: 0, y: 1 }, type: 6 }],
      notes: [{ text: "Здесь спят мертвецы", ref: "1", pos: { x: 0, y: 6 } }],
      columns: [{ x: -1, y: 5 }]
    };
    const raw = { ...importWatabou(json, { id: "w", style: "test" }), style: "test" } as any;
    raw.levels[0].areas[0].floor = "stone";
    raw.levels[0].props = [];
    const spec = MapSpec.parse(raw);
    expect(spec.grid.cols).toBe(5 * 2 + 2);
    expect(spec.levels[0].openings.map((o) => o.kind).sort()).toEqual(["door", "secret"]);
    expect(spec.levels[0].areas[0].notes).toContain("мертвецы");
    const map = resolveMap(spec, pack);
    validateMap(map);
    expect(map.issues.errors.filter((i) => i.rule !== "A1")).toEqual([]);
  });
});

describe("фабрика ассетов", () => {
  it("промпт: вид сверху, прозрачный фон, без модели и API", () => {
    const entry = pack.spec.generate.find((e) => e.id === "table")!;
    const text = codexInstruction(subjectPrompt(pack, entry), sizeFor(entry), "table.png");
    expect(text).toMatch(/directly above/);
    expect(text).toMatch(/transparent background/);
    expect(text).toMatch(/Do NOT use the \$imagegen/);
    expect(text).not.toMatch(/gpt-image|dall-e/i);
    expect(sizeFor(entry)).toBe("1536x1024");
  });

  it("вырезает однотонный фон и вписывает предмет в footprint", async () => {
    const c = createCanvas(600, 400);
    const x = c.getContext("2d");
    x.fillStyle = "#ffffff";
    x.fillRect(0, 0, 600, 400);
    x.fillStyle = "#7a4a22";
    x.fillRect(100, 100, 400, 200);
    const png = c.toBuffer("image/png");
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const cut = removeFlatBackground({ data, width: info.width, height: info.height });
    expect(transparentFraction(cut.raw)).toBeGreaterThan(0.6);
    const dir = mkdtempSync(join(tmpdir(), "rpgm-asset-"));
    const p = testPack(dir);
    const { meta, qa } = await processAsset(p, p.spec.generate.find((e) => e.id === "table")!, png);
    expect(meta.width).toBe(400);
    expect(meta.height).toBe(200);
    expect(qa.notes.join()).toContain("фон без альфы");
    expect(qa.metrics.aspectMatch).toBeGreaterThan(0.9);
  });

  it("распознаёт исчерпанный лимит подписки Codex", () => {
    const log = "ERROR: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:02 PM.\ntokens used";
    expect(usageLimit(log)).toEqual({ retryAt: "3:02 PM" });
    expect(usageLimit("image saved to table.png")).toBeUndefined();
  });

  it("делает текстуру бесшовной", () => {
    const w = 256;
    const data = Buffer.alloc(w * w * 4);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = x; data[i + 1] = y; data[i + 2] = 128; data[i + 3] = 255;
    }
    const raw = { data, width: w, height: w };
    const before = seamScore(raw);
    const after = seamScore(makeSeamless(raw));
    expect(before).toBeGreaterThan(50);
    expect(after).toBeLessThan(before / 10);
  });
});
