// Этап 8 плана версии 2: звук по комнатам, расстановка по слотам, облик существ (cast/), второй жанровый пак.
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { castPrompt, drawCastToken, portraitStyle, writeCast } from "../src/campaign/cast.ts";
import { exportFoundryScene } from "../src/export/foundry.ts";
import { loadPack, lookupAsset, mergePackRaw, PackSpec, packFromSpec } from "../src/library/pack.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack, twoRooms } from "./helpers.ts";
// @ts-expect-error — модуль Foundry без типов
import { placeSlots, slotCells, slotCount } from "../foundry-module/rpg-maker-bridge/scripts/slots.mjs";
// @ts-expect-error — модуль Foundry без типов
import { cacheOpen, cacheSecret } from "../foundry-module/rpg-maker-bridge/scripts/store.mjs";
import { fakeWorld } from "./foundry-fake.ts";

describe("звук по комнатам", () => {
  const withThemeSounds = () => {
    const base = testPack();
    const spec = PackSpec.parse({ ...base.spec, sounds: { tavern: { src: "sounds/pack/tavern.ogg", volume: 0.3 } } });
    return packFromSpec(spec, base.dir);
  };

  it("sound комнаты и звук темы пака становятся AmbientSound на всю комнату за стенами", () => {
    const map = resolveMap(twoRooms((s) => {
      s.levels[0].areas[0].sound = "sounds/own/crypt.ogg";
      s.levels[0].areas[2].theme = "tavern";
    }), withThemeSounds());
    const sounds = map.levels[0].sounds;
    expect(sounds.map((s) => s.id).sort()).toEqual(["room-east", "room-west"]);
    const west = sounds.find((s) => s.id === "room-west")!;
    // Комната 8 × 6 с углом [0, 2]: центр [4, 5], радиус до угла 5 клеток.
    expect(west).toMatchObject({ src: "sounds/own/crypt.ogg", at: [4, 5], radius: 5, walls: true, volume: 0.4 });
    expect(sounds.find((s) => s.id === "room-east")).toMatchObject({ src: "sounds/pack/tavern.ogg", volume: 0.3 });
    const scene = exportFoundryScene(map, { backgrounds: { main: "bg.webp" }, buildHash: "x" }) as { sounds: Record<string, any>[] };
    const doc = scene.sounds.find((s) => s.name === "room-west")!;
    expect(doc).toMatchObject({ path: "sounds/own/crypt.ogg", walls: true, repeat: true });
    expect(doc.radius).toBeCloseTo(5 * 1.5);
  });

  it("sound: none выключает звук темы, эффект может ссылаться на звук комнаты", () => {
    const map = resolveMap(twoRooms((s) => {
      s.levels[0].areas[2].theme = "tavern";
      s.levels[0].areas[2].sound = "none";
      s.levels[0].areas[0].sound = { src: "sounds/x.ogg", volume: 0.2, hidden: true };
      s.levels[0].mechanisms = [{ id: "bell", name: "Колокол", kind: "bell", at: [3.5, 4.5], effects: { on: [{ sound: "room-west", set: "on" }] } }];
    }), withThemeSounds());
    validateMap(map);
    expect(map.levels[0].sounds.map((s) => s.id)).toEqual(["room-west"]);
    expect(map.levels[0].sounds[0]).toMatchObject({ hidden: true, volume: 0.2 });
    expect(map.issues.items.filter((i) => i.rule === "M1" && i.severity === "error")).toEqual([]);
  });
});

describe("расставить по слотам", () => {
  const WALK = ["#####", "#...#", "#...#", "#...#", "#####"].join("\n");
  const setup = () => {
    const w = fakeWorld();
    const tokens = w.scene.tokens as Record<string, any>[];
    w.scene.createEmbeddedDocuments = async (_type: string, data: Record<string, any>[]) => {
      for (const d of data) tokens.push({ ...d, id: `t${tokens.length}` });
      return data;
    };
    w.scene.deleteEmbeddedDocuments = async (_type: string, ids: string[]) => { for (const id of ids) tokens.splice(tokens.findIndex((t) => t.id === id), 1); };
    cacheOpen("m", { levels: [{ id: "main", walk: WALK, foundryId: "L0" }] });
    cacheSecret("m", {
      slots: [
        { id: "boss", kind: "encounter", level: "main", at: [2.5, 2.5], count: [2, 3], fixed: { name: "Огр" }, signature: { look: "cast/grykh" } },
        { id: "bard", kind: "inhabitant", level: "main", at: [1.5, 1.5] },
        { id: "rest", kind: "rest", level: "main", at: [3.5, 3.5] }
      ]
    });
    const actor = (name: string) => ({ name, getTokenDocument: async (o: Record<string, unknown>) => ({ toObject: () => ({ name, texture: { src: `${name}.webp` }, ...o }) }) });
    const find = async (ref: string) => (ref === "Огр" || ref === "Actor.bard" ? actor(ref === "Огр" ? "Огр" : "Бард") : null);
    const cast = async () => ({ grykh: { token: "assets/maps/campaign--demo/gm-x/demo-cast-grykh-token.webp" } });
    return { w, tokens, find, cast };
  };

  it("число по count, свободные клетки у точки слота, ближе к центру — раньше", () => {
    expect(slotCount({ count: [2, 4] })).toBe(2);
    expect(slotCount({})).toBe(1);
    const cells = slotCells({ at: [2.5, 2.5] }, WALK, new Set(["2,2"]), 3);
    expect(cells).toHaveLength(3);
    expect(cells.every(([x, y]: number[]) => x >= 1 && x <= 3 && y >= 1 && y <= 3 && !(x === 2 && y === 2))).toBe(true);
  });

  it("ставит fixed и указанных в окне, облик из cast/, пропускает пустые, не дублирует", async () => {
    const { w, tokens, find, cast } = setup();
    const r = await placeSlots(w.scene, { find, cast });
    expect(r.placed).toEqual([{ slot: "boss", actor: "Огр", n: 2 }]);
    expect(r.skipped).toEqual([{ slot: "bard", reason: expect.stringContaining("нет существа") }]);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toMatchObject({ hidden: true, level: "L0", texture: { src: "assets/maps/campaign--demo/gm-x/demo-cast-grykh-token.webp" }, flags: { "rpg-maker-bridge": { slot: "boss" } } });
    const again = await placeSlots(w.scene, { find, cast, actors: { bard: "Actor.bard" } });
    expect(again.placed).toEqual([{ slot: "bard", actor: "Бард", n: 1 }]);
    expect(again.skipped).toEqual([{ slot: "boss", reason: "уже расставлен" }]);
    expect(tokens).toHaveLength(3);
    const replaced = await placeSlots(w.scene, { find, cast, only: ["boss"], replace: true });
    expect(replaced.placed[0]).toMatchObject({ slot: "boss", n: 2 });
    expect(tokens).toHaveLength(3);
  });
});

describe("пак-жанр поверх другого (extends)", () => {
  it("mergePackRaw: словари по ключам, generate по id, библиотеки складываются", () => {
    const parent = { id: "p", materials: { stone: { texture: "a" }, oak: { texture: "b" } }, aliases: { lever: "x" }, libraries: ["fa"],
      generate: [{ id: "crate", prompt: "старый" }, { id: "barrel", prompt: "бочка" }], style: { prompt: "тёмное фэнтези", tags: [] } };
    const child = { id: "c", materials: { stone: { texture: "metal" } }, aliases: { lever: "y" }, libraries: ["fa", "extra"],
      generate: [{ id: "crate", prompt: "железный" }], style: { prompt: "стимпанк" } };
    const m = mergePackRaw(parent, child);
    expect(m.materials).toEqual({ stone: { texture: "metal" }, oak: { texture: "b" } });
    expect(m.aliases).toEqual({ lever: "y" });
    expect(m.libraries).toEqual(["fa", "extra"]);
    expect(m.generate.map((e: { id: string; prompt: string }) => `${e.id}:${e.prompt}`)).toEqual(["barrel:бочка", "crate:железный"]);
    expect(m.style).toEqual({ prompt: "стимпанк", tags: [] });
    expect(m.id).toBe("c");
  });

  it("наследник видит ассеты родителя по его пути, свои ассеты важнее", () => {
    const root = mkdtempSync(join(tmpdir(), "rpgm-extends-"));
    const lib = join(root, "library");
    const meta = (id: string, file: string) => JSON.stringify({ id, kind: "prop", file, width: 100, height: 100, ppc: 100, footprint: [1, 1], tags: [] });
    mkdirSync(join(lib, "base", "assets"), { recursive: true });
    mkdirSync(join(lib, "genre", "assets"), { recursive: true });
    const base = testPack().spec;
    writeFileSync(join(lib, "base", "pack.yaml"), stringifyYaml({ ...base, id: "base", name: "База", materials: { ...base.materials, stone: { texture: "tex-stone" }, oak: { texture: "tex-oak" } }, aliases: { chest: "crate" } }));
    writeFileSync(join(lib, "genre", "pack.yaml"), "id: genre\nname: Жанр\nextends: base\nmaterials:\n  stone: { texture: tex-metal }\n");
    for (const [pack, id] of [["base", "crate"], ["base", "barrel"], ["genre", "barrel"]]) {
      writeFileSync(join(lib, pack, "assets", `${id}.json`), meta(id, `${id}.webp`));
      writeFileSync(join(lib, pack, "assets", `${id}.webp`), "x");
    }
    const pack = loadPack("genre", root);
    expect(pack.spec.id).toBe("genre");
    expect(pack.spec.materials.stone.texture).toBe("tex-metal");
    expect(pack.spec.materials.oak.texture).toBe("tex-oak");
    expect(pack.spec.aliases.chest).toBe("crate");
    expect(lookupAsset(pack, "crate")).toBeTruthy();
    expect(pack.assetPath("crate")).toBe(join(lib, "base", "assets", "crate.webp"));
    expect(pack.assetPath("barrel")).toBe(join(lib, "genre", "assets", "barrel.webp"));
  });
});

describe("облик ролей: портрет и фишка", () => {
  it("стиль пака без ракурса «сверху» и слов карты", () => {
    const s = portraitStyle("tabletop battle map asset, strict top-down orthographic view, hand-painted, warm palette, readable silhouette");
    expect(s).toBe("character illustration, hand-painted, warm palette");
    expect(castPrompt(undefined, { id: "x", name: "Грых", look: "огр\n  в фартуке", for: [] })).toContain("Грых: огр в фартуке.");
  });

  it("фишка круглая с прозрачными углами; writeCast пишет портрет и фишку и убирает старые", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpgm-cast-"));
    mkdirSync(join(dir, "cast"));
    const src = createCanvas(300, 400);
    const ctx = src.getContext("2d");
    ctx.fillStyle = "#c04030"; ctx.fillRect(0, 0, 300, 400);
    writeFileSync(join(dir, "cast", "grykh.png"), await src.encode("png"));
    const token = drawCastToken(src as unknown as Parameters<typeof drawCastToken>[0], 128);
    const px = token.getContext("2d").getImageData(0, 0, 128, 128).data;
    expect(px[3]).toBe(0);
    expect(px[(64 * 128 + 64) * 4 + 3]).toBe(255);
    const out = join(dir, "out");
    mkdirSync(out);
    writeFileSync(join(out, "demo-cast-old.webp"), "x");
    writeFileSync(join(out, "demo-other.webp"), "x");
    const files = await writeCast(dir, [{ id: "grykh", name: "Грых", look: "", for: [] }, { id: "fifi", name: "Фифи", look: "", for: [] }], out, "demo-");
    expect(files).toEqual({ grykh: { portrait: "demo-cast-grykh.webp", token: "demo-cast-grykh-token.webp" } });
    expect(readdirSync(out).sort()).toEqual(["demo-cast-grykh-token.webp", "demo-cast-grykh.webp", "demo-other.webp"]);
    const portrait = await loadImage(join(out, "demo-cast-grykh.webp"));
    expect([portrait.width, portrait.height]).toEqual([512, 512]);
  });
});
