import { describe, expect, it } from "vitest";
import { catalogOf } from "../src/library/catalog.ts";
import type { AssetMeta, Pack } from "../src/library/pack.ts";

/** Пак с библиотекой fa из нескольких файлов FA: каталогу нужны только ассеты, библиотека ассета и наборы. */
function fakePack(files: Record<string, string>): Pack {
  const assets = new Map<string, AssetMeta>();
  const libraryOf = new Map<string, string>();
  for (const [id, file] of Object.entries(files)) {
    const size = /(\d+)x(\d+)$/.exec(id)!;
    assets.set(id, { id, kind: "prop", file, width: 200, height: 200, ppc: 200, footprint: [+size[1], +size[2]], profile: /pillow|blanket|rug/.test(id) ? "none" : "low", tags: [] });
    libraryOf.set(id, "fa");
  }
  return { assets, libraryOf, exclusive: new Map(), spec: { sets: {} } } as unknown as Pack;
}

const pack = fakePack({
  "fa-table-round-wood-dark-a1-2x2": "!Core_Settlements/Furniture/Tables/Table_Round_Wood_Dark_A1_2x2.webp",
  "fa-table-round-wood-light-a1-2x2": "!Core_Settlements/Furniture/Tables/Table_Round_Wood_Light_A1_2x2.webp",
  "fa-chair-wood-dark-a1-1x1": "!Core_Settlements/Furniture/Seating/Chairs/Chair_Wood_Dark_A1_1x1.webp",
  "fa-double-bed-dark-a-2x2": "!Core_Settlements/Furniture/Bedding/Beds/Double_Bed_Dark_A_2x2.webp",
  "fa-double-bed-purple-blanket-e-2x2": "!Core_Settlements/Furniture/Bedding/Blankets/Double_Bed_Purple_Blanket_E_2x2.webp",
  "fa-pillow-purple-c-1x1": "!Core_Settlements/Furniture/Bedding/Pillows/Pillow_Purple_C_1x1.webp",
  "fa-barrel-wood-a1-1x1": "!Core_Settlements/Decor/Storage/Barrels/Barrel_Wood_A1_1x1.webp",
  "fa-rock-grey-a1-1x1": "Mountain/!Wilderness/Decor/Rocks/Rock_Grey_A1_1x1.webp"
});

describe("каталог ассетов", () => {
  const catalog = catalogOf(pack);

  it("раскладывает FA по плоским разделам, а цвета — в одно семейство", () => {
    const furniture = catalog.sections.find((s) => s.id === "furniture")!;
    expect(new Set(furniture.subs.map((s) => s.name))).toEqual(new Set(["Кровати", "Стулья и кресла", "Столы"]));
    expect(catalog.sections.find((s) => s.id === "storage")!.subs[0].name).toBe("Бочки");
    // Камни биома — в природе, а не в декоре.
    expect(catalog.sections.find((s) => s.id === "nature")!.count).toBe(1);
    const tables = catalog.list({ cat: "furniture", sub: "Столы" });
    expect(tables.items).toHaveLength(1);
    expect(tables.items[0].count).toBe(2);
  });

  it("ищет по-русски с любым окончанием, одеяло без кровати в разделе не показывает", () => {
    const names = (q: string) => catalog.list({ q }).items.map((i) => i.name);
    expect(names("столы")[0]).toMatch(/^Стол/);
    expect(names("стулья")[0]).toMatch(/^Стул/);
    expect(names("подушки")[0]).toMatch(/^Подушка/);
    expect(names("бочка")).toHaveLength(1);
    const beds = catalog.list({ cat: "furniture", sub: "Кровати" }).items;
    expect(beds.some((i) => i.cover.includes("blanket"))).toBe(false);
    expect(beds.find((i) => i.cover === "fa-double-bed-dark-a-2x2")?.bedding).toBe(true);
  });

  it("кровать берётся с постелью: одеяло на всю кровать и две подушки у изголовья", () => {
    const [purple] = catalog.bedding("fa-double-bed-dark-a-2x2");
    expect(purple.color).toBe("purple");
    expect(purple.items.map((i) => [i.asset, i.at])).toEqual([
      ["fa-pillow-purple-c-1x1", [0.2, 0.1]], ["fa-pillow-purple-c-1x1", [1, 0.1]], ["fa-double-bed-purple-blanket-e-2x2", [0, 0]]
    ]);
  });
});
