// Глобальная карта и сцена-иллюстрация: гексы как в ядре Foundry, места — переходы группы, неоткрытое скрыто.
import { describe, expect, it } from "vitest";
import { buildBrief } from "../src/brief/brief.ts";
import { exportFoundryScene } from "../src/export/foundry.ts";
import { generateOverland, generateTheater } from "../src/overland/generate.ts";
import { renderOverland } from "../src/overland/overland.ts";
import { CampaignSpec } from "../src/campaign/schema.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { MapSpec } from "../src/spec/schema.ts";
import { hexCenter, hexHeight } from "../src/spec/world.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack } from "./helpers.ts";

const pack = testPack();

function vale() {
  const raw = generateOverland({ id: "vale", style: "test", cols: 12, rows: 9, seed: 3 }) as Record<string, any>;
  raw.overland.sites = [
    { id: "village", name: "Деревня", hex: [3, 4], icon: "village" },
    { id: "cave", name: "Пещера", hex: [8, 2], icon: "cave", discovered: false }
  ];
  raw.overland.roads = [{ kind: "road", path: [[3, 4], [5, 3], [8, 2]] }];
  return MapSpec.parse(raw);
}

describe("гексы", () => {
  it("центры совпадают с формулой ядра: even-r — нечётные строки сдвинуты влево", () => {
    const S = 200;
    expect(hexCenter(0, 0, S, "even-r")).toEqual([100, hexHeight(S) * 0.5]);
    expect(hexCenter(0, 1, S, "even-r")[0]).toBe(0);
    expect(hexCenter(0, 0, S, "odd-r")[0]).toBe(0);
    expect(hexCenter(0, 1, S, "odd-r")[0]).toBe(100);
    expect(hexCenter(2, 2, S, "even-r")[1]).toBeCloseTo(hexHeight(S) * 2, 6);
  });
});

describe("глобальная карта", () => {
  it("места — переходы группы; неоткрытое — скрытый переход и скрытый значок", () => {
    const map = resolveMap(vale(), pack);
    const report = validateMap(map);
    expect(report.errors, map.issues.errors.map((i) => i.message).join("; ")).toBe(0);
    const level = map.levels[0];
    expect(level.portals.map((p) => [p.id, p.mode, p.hidden])).toEqual([["village", "party", false], ["cave", "party", true]]);
    expect(level.tiles).toHaveLength(1);
    expect(level.tiles[0]).toMatchObject({ id: "site-cave", hidden: true, revealWith: "cave" });
    expect(map.spec.environment).toMatchObject({ globalLight: true, fog: "none" });
  });

  it("сцена: гексы ядра, мили, без стен и зрения; неоткрытое — в тайной сводке", () => {
    const map = resolveMap(vale(), pack);
    validateMap(map);
    const scene = exportFoundryScene(map, { backgrounds: { world: "assets/maps/vale/bg.webp" }, buildHash: "x", tileTextures: { world: { "site-cave": "assets/maps/vale/t.webp" } } }) as Record<string, any>;
    expect(scene.grid).toMatchObject({ type: 3, size: 200, distance: 6, units: "mi" });
    expect(scene.walls).toEqual([]);
    expect(scene.tokenVision).toBe(false);
    expect(scene.tiles[0]).toMatchObject({ hidden: true, flags: { "rpg-maker-bridge": { revealWith: "cave" } } });
    const brief = buildBrief(map, "x");
    expect(JSON.stringify(brief.open)).not.toContain("Пещера");
    expect(JSON.stringify(brief.secret)).toContain("Пещера");
  });

  it("W2: место и дорога за краем гексов — ошибка; дорога и подпись не выдают неоткрытое место", () => {
    const warned = resolveMap(vale(), pack);
    validateMap(warned);
    // Дорога из vale() кончается в неоткрытой пещере: она была бы нарисована на фоне.
    expect(warned.issues.items.some((i) => i.rule === "W2" && i.severity === "warn" && i.message.includes("cave"))).toBe(true);
    const raw = vale() as Record<string, any>;
    raw.overland.sites.push({ id: "far", name: "Дальний хутор", hex: [12, 4], icon: "village", discovered: true, label: true }, { id: "twin", name: "Двойник", hex: [3, 4], icon: "camp", discovered: true, label: true });
    raw.overland.roads.push({ kind: "trail", path: [[3, 4], [3, 9]] });
    raw.overland.labels.push({ text: "Тропа к месту «Пещера»", hex: [6, 3], size: "s" });
    const bad = resolveMap(MapSpec.parse(raw), pack);
    validateMap(bad);
    const errors = bad.issues.errors.map((i) => `${i.rule} ${i.message}`);
    expect(errors.some((m) => m.startsWith("W2") && m.includes("far"))).toBe(true);
    expect(errors.some((m) => m.startsWith("W2") && m.includes("Дорога"))).toBe(true);
    expect(errors.some((m) => m.startsWith("T1") && m.includes("cave"))).toBe(true);
    expect(bad.issues.items.some((i) => i.rule === "W2" && i.severity === "warn" && i.message.includes("twin"))).toBe(true);
  });

  it("рисуется без картинки-основы", async () => {
    const spec = vale();
    const map = resolveMap(spec, pack);
    const canvas = await renderOverland(map.spec, map.widthPx, map.heightPx, map.cell);
    expect([canvas.width, canvas.height]).toEqual([map.widthPx, map.heightPx]);
  });

  it("места и дороги берутся из кампании", () => {
    const campaign = CampaignSpec.parse({
      id: "c", name: "К", start: { site: "village" },
      sites: [
        { id: "vale", kind: "overland", map: "vale" },
        { id: "village", kind: "settlement", on: { overland: "vale", hex: [2, 2] } },
        { id: "lair", kind: "lair", on: { overland: "vale", hex: [6, 5] }, discovered: false },
        { id: "mill", kind: "building", on: { overland: "vale", hex: [4, 1] } }
      ],
      routes: [{ id: "r1", from: "village", to: "lair", miles: 12, terrain: "forest" }, { id: "r2", from: "village", to: "mill", miles: 3, path: [[2, 2], [3, 1], [4, 1]] }]
    });
    const raw = generateOverland({ id: "vale", style: "test", cols: 10, rows: 8, seed: 1, campaign, site: "vale" }) as Record<string, any>;
    expect(raw.overland.sites.map((s: { id: string; discovered: boolean }) => [s.id, s.discovered])).toEqual([["village", true], ["lair", false], ["mill", true]]);
    // Дорога к неоткрытому логову не рисуется: она выдала бы место.
    expect(raw.overland.roads).toEqual([{ id: "r2", kind: "road", path: [[2, 2], [3, 1], [4, 1]] }]);
  });
});

describe("сцена-иллюстрация", () => {
  it("без сетки, стен и зрения; звук на всю сцену", () => {
    const map = resolveMap(MapSpec.parse(generateTheater({ id: "feast", style: "test", image: "feast.webp", sound: "music/feast.ogg", text: "Пир" })), pack);
    expect(validateMap(map).errors).toBe(0);
    const scene = exportFoundryScene(map, { backgrounds: { scene: "x.webp" }, buildHash: "x" }) as Record<string, any>;
    expect(scene.grid.type).toBe(0);
    expect(scene.walls).toEqual([]);
    expect(scene.sounds).toHaveLength(1);
  });
});
