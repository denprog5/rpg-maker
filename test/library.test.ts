import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import sharp from "sharp";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { plan, referencesFor, sheetable } from "../src/assets/cli.ts";
import { tokensUsed } from "../src/assets/codex.ts";
import { codexBatchInstruction } from "../src/assets/prompt.ts";
import { cleanOutDir } from "../src/build.ts";
import { zipDirectory } from "../src/deploy/zip.ts";
import { openSource } from "../src/library/archive.ts";
import { assetIds, classify, footprintFromName, importLibrary, pathWords } from "../src/library/import.ts";
import { assetSource, expandAssetRef, packFromSpec, PackSpec } from "../src/library/pack.ts";
import { assetSources } from "../src/export/report.ts";
import { wallPosts } from "../src/render/render.ts";
import { expandScatter, wallSides } from "../src/render/scatter.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack, twoRooms } from "./helpers.ts";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

describe("чтение наборов ассетов", () => {
  it("ZIP: читает то, что записал наш упаковщик", () => {
    const src = tmp("rpgm-zsrc-");
    mkdirSync(join(src, "Furniture"));
    writeFileSync(join(src, "Furniture", "Table_A1_2x1.png"), Buffer.alloc(5000, 7));
    writeFileSync(join(src, "readme.txt"), "hello");
    const zip = join(tmp("rpgm-z-"), "set.zip");
    zipDirectory(src, zip, "Set");
    const set = openSource(zip);
    expect(set.kind).toBe("zip");
    expect(set.entries.map((e) => e.path).sort()).toEqual(["Set/Furniture/Table_A1_2x1.png", "Set/readme.txt"]);
    expect(set.entries.find((e) => e.path.endsWith(".png"))!.read().equals(Buffer.alloc(5000, 7))).toBe(true);
    set.close();
  });

  it("Dungeondraft (Godot PCK v1): находит файлы по смещениям", () => {
    const files: [string, Buffer][] = [["res://packs/x/pack.json", Buffer.from("{}")], ["res://packs/x/textures/objects/chair.png", Buffer.from("PNGDATA")]];
    const header = Buffer.alloc(4 + 4 * 4 + 16 * 4 + 4);
    header.write("GDPC", 0, "latin1");
    header.writeUInt32LE(1, 4);
    header.writeUInt32LE(3, 8);
    header.writeUInt32LE(files.length, header.length - 4);
    const table: Buffer[] = [];
    let tableLen = 0;
    for (const [name] of files) tableLen += 4 + Buffer.byteLength(name) + 32;
    let offset = header.length + tableLen;
    for (const [name, data] of files) {
      const n = Buffer.from(name);
      const e = Buffer.alloc(4 + n.length + 32);
      e.writeUInt32LE(n.length, 0);
      n.copy(e, 4);
      e.writeBigUInt64LE(BigInt(offset), 4 + n.length);
      e.writeBigUInt64LE(BigInt(data.length), 12 + n.length);
      table.push(e);
      offset += data.length;
    }
    const file = join(tmp("rpgm-pck-"), "set.dungeondraft_pack");
    writeFileSync(file, Buffer.concat([header, ...table, ...files.map((f) => f[1])]));
    const set = openSource(file);
    expect(set.kind).toBe("pck");
    expect(set.entries.map((e) => e.path)).toEqual(["packs/x/pack.json", "packs/x/textures/objects/chair.png"]);
    expect(set.entries[1].read().toString()).toBe("PNGDATA");
    set.close();
  });
});

describe("разбор чужих ассетов", () => {
  it("имена в стиле Forgotten Adventures: размер, вид, профиль, теги", () => {
    expect(footprintFromName("Furniture/Table_Wood_Round_A1_2x2.png")).toEqual([2, 2]);
    expect(footprintFromName("Bed_Double_A_2x2.5.png")).toEqual([2, 2.5]);
    expect(footprintFromName("chair.png")).toBeUndefined();
    expect(pathWords("Furniture/Tables/Table_Wood_Round_A1_2x2.png")).toEqual(["furniture", "tables", "table", "wood", "round"]);
    const table = classify("Furniture/Tables/Table_Wood_Round_A1_2x2.png", { width: 400, height: 400, opaque: false });
    expect(table).toMatchObject({ kind: "prop", footprint: [2, 2], profile: "low", collision: "ellipse" });
    expect((table as any).tags).toContain("table");
    expect(classify("Clutter/Cobweb_Corner_A_1x1.png", { width: 200, height: 200, opaque: false })).toMatchObject({ kind: "decal" });
    expect(classify("Lights/Candle_Lit_A1_0.5x0.5.png", { width: 100, height: 100, opaque: false })).toMatchObject({ kind: "prop", profile: "none", light: "candle" });
    expect(classify("Storage/Barrel_Closed_A1_1x1.png", { width: 200, height: 200, opaque: false })).toMatchObject({ profile: "solid", collision: "ellipse" });
    expect(classify("Terrain/Grass_Tile_A.jpg", { width: 1024, height: 1024, opaque: true })).toMatchObject({ kind: "texture" });
    expect(classify("Maps/Tavern_Battlemap.jpg", { width: 3000, height: 2000, opaque: true })).toHaveProperty("skip");
    // Разделы Forgotten Adventures: «Covered_Furniture» и «Banners» — не обложки, «Clutter» — предметы, а не пятна.
    expect(classify("Furniture/Covered_Furniture/Covered_Chair_A1_1x1.png", { width: 200, height: 200, opaque: false })).not.toHaveProperty("skip");
    expect(classify("Decor/Banners/Banner_Red_A1_1x2.png", { width: 200, height: 400, opaque: false })).not.toHaveProperty("skip");
    expect(classify("Clutter/Food/Bread_Loaf_A1_1x1.png", { width: 200, height: 200, opaque: false })).toMatchObject({ kind: "prop" });
    expect(classify("Previews/Thumb_Table.png", { width: 200, height: 200, opaque: false })).toHaveProperty("skip");
    expect(classify("!Effects/Texture_Overlays/Grids/Grid_Square_A_10x10.png", { width: 2000, height: 2000, opaque: false })).toHaveProperty("skip");
  });

  it("Dungeondraft: 256 пикселей на клетку, служебные папки пропускаются", () => {
    const shelf = classify("packs/x/textures/objects/furniture/bookshelf_tall.png", { width: 512, height: 256, opaque: false }, { dungeondraft: true });
    expect(shelf).toMatchObject({ kind: "prop", footprint: [2, 1], profile: "solid", collision: "rect" });
    expect(classify("packs/x/textures/portals/door.png", { width: 256, height: 64, opaque: false }, { dungeondraft: true })).toHaveProperty("skip");
  });
});

describe("библиотеки и теги", () => {
  it("пак подхватывает библиотеку, свои ассеты важнее, теги ищут по всем", () => {
    const root = tmp("rpgm-lib-");
    const libDir = join(root, "external", "fa", "assets");
    mkdirSync(libDir, { recursive: true });
    writeFileSync(join(root, "external", "fa", "library.yaml"), "id: fa\nname: FA\n");
    const meta = (id: string, tags: string[]) => ({ id, kind: "prop", file: `${id}.webp`, width: 200, height: 200, ppc: 200, footprint: [1, 1], profile: "none", tags });
    writeFileSync(join(libDir, "fa-mug.json"), JSON.stringify(meta("fa-mug", ["clutter", "tavern", "mug"])));
    writeFileSync(join(libDir, "fa-jar.json"), JSON.stringify(meta("fa-jar", ["clutter", "storage"])));
    const packDir = join(root, "p");
    mkdirSync(packDir);
    const base = testPack(packDir).spec;
    const pack = packFromSpec(PackSpec.parse({ ...base, libraries: ["fa"] }), packDir);
    expect(pack.assets.has("fa-mug")).toBe(true);
    expect(pack.assetPath("fa-mug")).toBe(join(libDir, "fa-mug.webp"));
    expect(expandAssetRef(pack, "#clutter")).toEqual(["fa-jar", "fa-mug", "jar"]);
    expect(expandAssetRef(pack, "#clutter+storage")).toEqual(["fa-jar", "jar"]);
    expect(expandAssetRef(pack, "crate")).toEqual(["crate"]);
    expect(() => packFromSpec(PackSpec.parse({ ...base, libraries: ["nope"] }), packDir)).toThrow(/rpgm lib import/);
  });

  it("библиотека по ссылке: на диске только индекс, картинки читаются из источника", async () => {
    const src = tmp("rpgm-linksrc-");
    mkdirSync(join(src, "!Core_Settlements", "Furniture", "Covered_Furniture"), { recursive: true });
    mkdirSync(join(src, "!Core_Settlements", "Clutter", "Food"), { recursive: true });
    const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 90, g: 60, b: 30, alpha: 0.9 } } }).png().toBuffer();
    writeFileSync(join(src, "!Core_Settlements", "Furniture", "Covered_Furniture", "Covered_Chair_A1_1x1.png"), await png(200, 200));
    writeFileSync(join(src, "!Core_Settlements", "Furniture", "Covered_Furniture", "Covered_Table_A1_2x1.png"), await png(400, 200));
    writeFileSync(join(src, "!Core_Settlements", "Clutter", "Food", "Bread_Loaf_A1_1x1.png"), await png(200, 200));
    const root = tmp("rpgm-linklib-");
    const result = await importLibrary(src, "fa", root, { link: true });
    expect(result.imported).toBe(3);
    const libDir = join(root, "external", "fa");
    expect(existsSync(join(libDir, "assets"))).toBe(false);
    const index = JSON.parse(readFileSync(join(libDir, "index.json"), "utf8")).assets;
    expect(index.map((m: { id: string }) => m.id).sort()).toEqual(["fa-bread-loaf-a1-1x1", "fa-covered-chair-a1-1x1", "fa-covered-table-a1-2x1"]);
    const bread = index.find((m: { id: string }) => m.id === "fa-bread-loaf-a1-1x1");
    expect(bread).toMatchObject({ kind: "prop", footprint: [1, 1], profile: "none" });
    expect(bread.tags).toContain("food");
    expect(bread.tags).not.toContain("core");

    const packDir = join(root, "p");
    mkdirSync(packDir);
    const base = testPack(packDir).spec;
    const pack = packFromSpec(PackSpec.parse({
      ...base, libraries: ["fa"], aliases: { crate: "#table+covered", jar: "fa-bread-loaf-a1-1x1" }
    }), packDir);
    expect(pack.assetPath("fa-covered-chair-a1-1x1")).toBe(join(src, "!Core_Settlements", "Furniture", "Covered_Furniture", "Covered_Chair_A1_1x1.png"));
    expect(pack.own.has("fa-covered-chair-a1-1x1")).toBe(false);
    // Свой ассет важнее замены; отсутствующий берётся из библиотеки и считается готовым.
    expect(pack.aliased.has("crate")).toBe(pack.own.has("crate") ? false : true);
    expect(pack.aliased.get("jar")).toBe("fa-bread-loaf-a1-1x1");
    expect(pack.assetPath("jar")).toBe(join(src, "!Core_Settlements", "Clutter", "Food", "Bread_Loaf_A1_1x1.png"));
    expect(pack.assets.get("jar")!.tags).toEqual(expect.arrayContaining(["clutter", "storage", "food", "jar"]));

    // Происхождение: библиотека (и замена из неё), запланированный эксклюзив, пример из библиотеки делает ассет производным.
    const spec2 = PackSpec.parse({
      ...base, libraries: ["fa"], aliases: { jar: "fa-bread-loaf-a1-1x1" },
      generate: [...base.generate, { id: "relic", kind: "prop", prompt: "relic", footprint: [0.6, 0.6], tags: ["clutter"], maps: ["m1"], references: ["fa-covered-chair-a1-1x1"] }]
    });
    const pack2 = packFromSpec(spec2, packDir);
    expect(assetSource(pack2, "fa-covered-chair-a1-1x1")).toEqual({ origin: "library", library: "fa" });
    expect(assetSource(pack2, "jar")).toMatchObject({ origin: "library", library: "fa" });
    expect(assetSource(pack2, "relic")).toEqual({ origin: "planned", maps: ["m1"] });
    expect(expandAssetRef(pack2, "#clutter", undefined, "m1")).toContain("relic");
    expect(expandAssetRef(pack2, "#clutter", undefined, "m2")).not.toContain("relic");
    expect(expandAssetRef(pack2, "#clutter")).not.toContain("relic");
    const refs = referencesFor(pack2, spec2.generate.filter((e) => e.id === "relic"));
    expect(refs.derivedFrom).toEqual(["fa"]);
    expect(refs.files).toContain(join(src, "!Core_Settlements", "Furniture", "Covered_Furniture", "Covered_Chair_A1_1x1.png"));
    // Запись со своими примерами генерируется отдельной картинкой, а не в листе 2 × 2.
    expect(plan(spec2.generate.filter((e) => e.id === "relic" || e.id === "jar")).map((g) => g.length)).toEqual([1, 1]);
    const sources = assetSources(pack2, ["jar", "relic", "fa-covered-chair-a1-1x1"]);
    expect(sources.libraries.fa.ids).toEqual(["fa-covered-chair-a1-1x1", "jar"]);
    expect(sources.exclusive).toEqual(["relic"]);
  });

  it("чужой эксклюзив на карте даёт предупреждение", () => {
    const dir = tmp("rpgm-excl-");
    const base = testPack(dir).spec;
    const pack = packFromSpec(PackSpec.parse({ ...base, generate: base.generate.map((e) => e.id === "crate" ? { ...e, maps: ["other-map"] } : e) }), dir);
    const spec = twoRooms();
    spec.levels[0].props.push({ asset: "crate", at: [3, 3] } as never);
    const map = resolveMap(spec, pack);
    expect(map.issues.items.some((i) => /crate сделан эксклюзивно для карт: other-map/.test(i.message))).toBe(true);
  });

  it("id из имени файла устойчивы и не зависят от порядка обработки", () => {
    expect(assetIds("fa", ["A/Table_A1_2x1.png", "B/Table_A1_2x1.png", "C/Table_A1_2x1.png", "A/Chair.png"]))
      .toEqual(["fa-table-a1-2x1", "fa-b-table-a1-2x1", "fa-c-table-a1-2x1", "fa-chair"]);
  });
});

describe("экономия генерации", () => {
  it("мелочь собирается в листы 2 × 2, крупное и sheet: none — по одному", () => {
    const pack = testPack();
    const jobs = plan(pack.spec.generate);
    const ids = jobs.map((j) => j.map((e) => e.id).join("+"));
    expect(ids).toContain("table");
    expect(ids).toContain("cobweb");
    expect(ids.some((x) => x.includes("crate+barrel"))).toBe(true);
    expect(sheetable(pack.spec.generate.find((e) => e.id === "table")!)).toBe(false);
    expect(plan(pack.spec.generate, false)).toHaveLength(pack.spec.generate.length);
  });

  it("инструкция запрещает перегенерацию из-за размера и проверку файлов", () => {
    const text = codexBatchInstruction([
      { subject: "a crate", size: "1024x1024", fileName: "a.png" },
      { subject: "a table", size: "1536x1024", fileName: "b.png" }
    ]);
    expect(text).toMatch(/never regenerate because of size/);
    expect(text).toMatch(/Do not open, inspect, verify/);
    expect(text).toMatch(/Image 2 \(1536x1024\) → b\.png: a table/);
    expect(tokensUsed("...\ntokens used\n26 014\nDone")).toBe(26014);
  });
});

describe("наполнение и стены", () => {
  it("мелочь вдоль стен: у стены, не на маршруте, не в проёмах; паутина — в углах", () => {
    const pack = testPack();
    const spec = twoRooms((s) => {
      s.levels[0].scatter = [
        { assets: ["#clutter"], density: 1, place: "wall", layer: "props", seed: 3 },
        { assets: ["#cobweb"], density: 1, place: "corner", rotate: "align", avoidRoute: false, seed: 4 }
      ];
    });
    const map = resolveMap(spec, pack);
    const report = validateMap(map);
    const level = map.levels[0];
    const lane = report.levels[0].lane!.cells;
    const items = expandScatter(map, level, lane);
    const clutter = items.filter((d) => d.layer === "props");
    const webs = items.filter((d) => d.asset === "cobweb");
    expect(clutter.length).toBeGreaterThan(3);
    expect(webs.length).toBeGreaterThanOrEqual(4);
    for (const d of clutter) {
      const cx = Math.floor(d.at[0] + d.size[0] / 2);
      const cy = Math.floor(d.at[1] + d.size[1] / 2);
      expect(lane.has(cy * level.cols + cx)).toBe(false);
      expect(wallSides(level, cx, cy).some(Boolean)).toBe(true);
      // Дверь восточной комнаты: x = 14, y 3..6 — рядом с ней мелочи нет.
      expect(cx >= 13 && cx <= 14 && cy >= 2 && cy <= 6).toBe(false);
    }
    // Угол верх-лево западной комнаты (0, 2): паутина повернута на 0°, верх-право (7, 2) — на 90°.
    const at = (x: number, y: number) => webs.find((d) => Math.floor(d.at[0] + d.size[0] / 2) === x && Math.floor(d.at[1] + d.size[1] / 2) === y);
    expect(at(7, 2)?.rot).toBe(90);
    expect(at(21, 7)?.rot).toBe(180);
  });

  it("столбы на углах, у косяков и каждые postEvery клеток", () => {
    const base = testPack().spec;
    const pack = packFromSpec(PackSpec.parse({ ...base, walls: { ...base.walls, stone: { texture: "tex-wall", post: 0.4, postEvery: 4 } } }), tmp("rpgm-post-"));
    const map = resolveMap(twoRooms(), pack);
    const level = map.levels[0];
    const drawn = [...level.edges.values()].filter((e) => e.kind === "wall");
    const posts = wallPosts(pack, drawn);
    const has = (x: number, y: number) => posts.some((p) => p.x === x && p.y === y);
    expect(has(0, 2)).toBe(true); // угол
    expect(has(14, 3)).toBe(true); // косяк двери
    expect(has(4, 2)).toBe(true); // шаг 4 на прямой
    expect(has(3, 2)).toBe(false);
  });
});

describe("сборка", () => {
  it("чистит только свою папку: по manifest.json или внутри out/", () => {
    const root = tmp("rpgm-root-");
    const own = join(root, "out", "m");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "old.webp"), "x");
    cleanOutDir(own, root);
    expect(readdirSync(own)).toEqual([]);
    const foreign = tmp("rpgm-foreign-");
    writeFileSync(join(foreign, "important.txt"), "x");
    expect(() => cleanOutDir(foreign, root)).toThrow(/не похожа на сборку/);
    expect(existsSync(join(foreign, "important.txt"))).toBe(true);
    writeFileSync(join(foreign, "manifest.json"), JSON.stringify({ files: ["bg.webp", "../escape.txt"] }));
    writeFileSync(join(foreign, "bg.webp"), "x");
    cleanOutDir(foreign, root);
    expect(readdirSync(foreign).sort()).toEqual(["important.txt"]);
  });
});
