// Синтетический стиль-пак и карта для тестов: без настоящих ассетов (рендер рисует заглушки).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packFromSpec, PackSpec, type Pack } from "../src/library/pack.ts";
import { MapSpec } from "../src/spec/schema.ts";

export function testPack(dir = mkdtempSync(join(tmpdir(), "rpgm-pack-"))): Pack {
  const spec = PackSpec.parse({
    id: "test", name: "Тест",
    void: { texture: "tex-void" },
    // Материалы и пресеты, на которые ссылаются генераторы и темы комнат.
    materials: {
      ...Object.fromEntries(["stone", "slate", "oak", "bluestone", "limestone", "cobble", "dirt", "rock"].map((m) => [m, { texture: `tex-${m}` }])),
      wood: { texture: "tex-wood", directional: true }
    },
    walls: { stone: { texture: "tex-wall" }, timber: { texture: "tex-wood" }, cave: { texture: "tex-rock", outer: 0.6 } },
    defaultWall: "stone",
    lights: Object.fromEntries(
      ["torch", "candle", "lamp", "brazier", "cold", "cyan", "mechanism"].map((l) => [l, { dim: 6, bright: 2, color: "#ff9c40" }])
    ),
    doors: { wood: { texture: "canvas/doors/large/Door_Large_Wood_Dark_D_2x1.webp", sound: "woodBasic" } },
    defaultDoor: "wood",
    style: { prompt: "test" },
    generate: [
      { id: "crate", kind: "prop", prompt: "crate", footprint: [1, 1], profile: "solid", collision: "rect" },
      { id: "table", kind: "prop", prompt: "table", footprint: [2, 1], profile: "low", collision: "rect" },
      { id: "barrel", kind: "prop", prompt: "barrel", footprint: [1, 1], profile: "solid", collision: "ellipse", light: "torch" },
      { id: "rug", kind: "prop", prompt: "rug", footprint: [2, 2], profile: "none" },
      { id: "decal-dirt", kind: "decal", prompt: "dirt", footprint: [1, 1] },
      { id: "jar", kind: "prop", prompt: "jar", footprint: [0.6, 0.6], profile: "none", tags: ["clutter", "storage"] },
      { id: "cobweb", kind: "decal", prompt: "cobweb", footprint: [1, 1], sheet: "none", tags: ["cobweb"] }
    ]
  });
  return packFromSpec(spec, dir);
}

/** Две комнаты 8 × 6, коридор 4 × 3 между ними, дверь на 3 клетки, вход слева и выход справа. */
export function twoRooms(overrides: (spec: Record<string, any>) => void = () => {}): MapSpec {
  const spec: Record<string, any> = {
    id: "two-rooms", name: "Две комнаты", style: "test",
    grid: { cols: 22, rows: 10 },
    entrance: { a: [0, 3], b: [0, 6] },
    exit: { a: [22, 3], b: [22, 6] },
    spawn: [1, 3, 3, 3],
    levels: [{
      id: "main", name: "Этаж",
      areas: [
        { id: "west", rect: [0, 2, 8, 6], floor: "stone" },
        { id: "hall", kind: "corridor", rect: [8, 3, 6, 3], floor: "stone", openTo: ["west"] },
        { id: "east", rect: [14, 2, 8, 6], floor: "wood" }
      ],
      openings: [{ id: "door", a: [14, 3], b: [14, 6], kind: "door" }],
      lights: [{ at: [2, 3], preset: "torch" }, { at: [18, 3], preset: "torch" }]
    }]
  };
  overrides(spec);
  return MapSpec.parse(spec);
}
