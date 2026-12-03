import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exportFoundryScene, stableId } from "../src/export/foundry.ts";
import { foundryVendorPath, validateWithFoundry } from "../src/export/foundry-validate.ts";
import { exportUvtt } from "../src/export/uvtt.ts";
import { renderLevel } from "../src/render/render.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();
const build = () => {
  const map = resolveMap(twoRooms((s) => { s.levels[0].props = [{ id: "t", asset: "table", at: [16, 6] }]; }), pack);
  const report = validateMap(map);
  return { map, report };
};

describe("экспорт Foundry", () => {
  it("стабильные id и предсказуемая структура", () => {
    const { map } = build();
    const a = exportFoundryScene(map, { backgrounds: { main: "assets/maps/two-rooms/bg.webp" }, buildHash: "x" });
    const b = exportFoundryScene(build().map, { backgrounds: { main: "assets/maps/two-rooms/bg.webp" }, buildHash: "x" });
    expect(a).toEqual(b);
    expect(stableId("a", "b")).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(a.levels[0]._id).toBe("defaultLevel0000");
    expect(a.levels[0].background.src).toBe("assets/maps/two-rooms/bg.webp");
    expect(a.width).toBe(2200);
    const doors = a.walls.filter((w: any) => w.door === 1);
    expect(doors).toHaveLength(1);
    expect((doors[0] as any).animation.texture).toContain("canvas/doors/");
    expect((doors[0] as any).c).toEqual([1400, 300, 1400, 600]);
    // Профиль low у стола: движение блокирует, обзор нет.
    const table = a.walls.filter((w: any) => w.flags["rpg-maker-bridge"].prop === "t");
    expect(table.length).toBeGreaterThanOrEqual(4);
    expect((table[0] as any).move).toBe(20);
    expect((table[0] as any).sight).toBe(0);
    expect((a.lights[0] as any).config.dim).toBe(9);
  });

  it("скрытая зона остаётся включённой: прячется только контур", () => {
    const spec = twoRooms((s) => {
      s.levels[0].regions = [
        { id: "boss", name: "Сцена", rect: [16, 3, 2, 3], hidden: true, pause: true, text: { text: "ГОСТИ!", once: true } },
        { id: "mud", name: "Грязь", rect: [3, 3, 2, 2], movement: { walk: 2 } }
      ];
    });
    const scene = exportFoundryScene(resolveMap(spec, pack), { backgrounds: { main: "bg.webp" }, buildHash: "x" });
    const boss = scene.regions.find((r: any) => r.name === "Сцена") as any;
    const mud = scene.regions.find((r: any) => r.name === "Грязь") as any;
    // Галочка Foundry «Скрыт» выключает все поведения региона: её не ставит ни одна зона.
    expect(scene.regions.every((r: any) => r.hidden === false)).toBe(true);
    expect(boss.visibility).toBe(0);
    expect(mud.visibility).toBe(4);
    expect(boss.behaviors.map((b: any) => b.type)).toEqual(expect.arrayContaining(["pauseGame", "displayScrollingText"]));
  });

  it.skipIf(!existsSync(foundryVendorPath()))("проходит настоящую схему Foundry 14", async () => {
    const { map } = build();
    const scene = exportFoundryScene(map, { backgrounds: { main: "assets/maps/two-rooms/bg.webp" }, buildHash: "x" });
    const res = await validateWithFoundry(scene);
    expect(res.message).toContain("Схема Foundry");
    expect(res.ok).toBe(true);
    const broken = structuredClone(scene) as any;
    broken.walls[0].c = [0, 0, "x"];
    expect((await validateWithFoundry(broken)).ok).toBe(false);
  });

  it("UVTT 0.3: стены, порталы, свет", () => {
    const { map } = build();
    const uv = exportUvtt(map, map.levels[0], "AAAA") as any;
    expect(uv.format).toBe(0.3);
    expect(uv.resolution.map_size).toEqual({ x: 22, y: 10 });
    expect(uv.resolution.pixels_per_grid).toBe(100);
    expect(uv.portals).toHaveLength(1);
    expect(uv.portals[0].closed).toBe(true);
    expect(uv.line_of_sight.length).toBeGreaterThan(0);
    expect(uv.lights).toHaveLength(2);
    expect(uv.lights[0].color).toMatch(/^ff[0-9a-f]{6}$/);
  });
});

describe("рендер", () => {
  it("даёт фон нужного размера и детерминирован", async () => {
    const { map, report } = build();
    const one = await renderLevel(map, map.levels[0], { lane: report.levels[0].lane?.cells });
    const two = await renderLevel(map, map.levels[0], { lane: report.levels[0].lane?.cells });
    expect(one.canvas.width).toBe(2200);
    expect(one.canvas.height).toBe(1000);
    const h = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    expect(h(one.canvas.toBuffer("image/png"))).toBe(h(two.canvas.toBuffer("image/png")));
    expect(one.missingAssets).toContain("tex-stone");
  });
});

describe("модуль-мост", () => {
  it("архив ZIP читается и содержит module.json", async () => {
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { inflateRawSync } = await import("node:zlib");
    const { zipDirectory } = await import("../src/deploy/zip.ts");
    const zip = join(mkdtempSync(join(tmpdir(), "rpgm-zip-")), "m.zip");
    const dir = resolve(import.meta.dirname, "../foundry-module/rpg-maker-bridge");
    const files = zipDirectory(dir, zip, "rpg-maker-bridge");
    expect(files).toContain("module.json");
    const buf = readFileSync(zip);
    // Первая запись: заголовок, имя, сжатые данные, распаковка совпадает с исходником.
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    const nameLen = buf.readUInt16LE(26), size = buf.readUInt32LE(18);
    const name = buf.subarray(30, 30 + nameLen).toString();
    const data = inflateRawSync(buf.subarray(30 + nameLen, 30 + nameLen + size));
    expect(data.equals(readFileSync(join(dir, name.replace("rpg-maker-bridge/", ""))))).toBe(true);
    expect(buf.readUInt32LE(buf.length - 22)).toBe(0x06054b50);
  });

  it("макрос — корректное тело async-функции", async () => {
    const { writeMacro } = await import("../src/deploy/module.ts");
    const { readFileSync, mkdtempSync, cpSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "rpgm-macro-"));
    cpSync(resolve(import.meta.dirname, "../foundry-module"), join(root, "foundry-module"), { recursive: true });
    const src = readFileSync(writeMacro(root), "utf8");
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    expect(() => new AsyncFunction(src)).not.toThrow();
    expect(src).not.toMatch(/^export /m);
  });
});
