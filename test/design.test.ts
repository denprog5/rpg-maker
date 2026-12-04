import { describe, expect, it } from "vitest";
import { exportJournal, presetBehaviors } from "../src/export/foundry.ts";
import { gmGuideHtml } from "../src/export/gm-rooms.ts";
import { propLayers } from "../src/render/layers.ts";
import { gameplayRegions } from "../src/export/gameplay.ts";
import { checkBehaviors } from "../src/export/foundry-validate.ts";
import { describeRooms, formatRooms } from "../src/describe/describe.ts";
import { GenEntry } from "../src/library/pack.ts";
import { resolveMap, secretSlide } from "../src/spec/resolve.ts";
import { RegionSpec, Trap } from "../src/spec/schema.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();

describe("наборы мебели (groups)", () => {
  const withGroup = (group: Record<string, unknown>) => twoRooms((s) => {
    s.sets = { pair: { size: [2, 1], items: [{ slot: "a", asset: "crate", at: [0, 0] }, { slot: "b", asset: "crate", at: [1, 0], label: "Б" }] } };
    s.levels[0].groups = [group];
  });

  it("поворачивает набор по часовой стрелке вокруг рамки", () => {
    const map = resolveMap(withGroup({ set: "pair", at: [3, 3], rot: 90 }), pack);
    const props = map.levels[0].props;
    const a = props.find((p) => p.id === "pair-1-a")!;
    const b = props.find((p) => p.id === "pair-1-b")!;
    expect(a.box).toEqual([3, 3, 1, 1]);
    expect(b.box).toEqual([3, 4, 1, 1]);
    expect(a.rot).toBe(90);
    expect(b.spec.label).toBe("Б");
  });

  it("убирает слоты omit и подменяет ассет swap", () => {
    const map = resolveMap(withGroup({ id: "g", set: "pair", at: [3, 3], omit: ["a"], swap: { b: "barrel" } }), pack);
    const ids = map.levels[0].props.map((p) => p.id);
    expect(ids).not.toContain("g-a");
    expect(map.levels[0].props.find((p) => p.id === "g-b")!.spec.asset).toBe("barrel");
  });
});

describe("проверки интерьера D", () => {
  const rule = (spec: ReturnType<typeof twoRooms>, code: string) => {
    const map = resolveMap(spec, pack);
    validateMap(map);
    return map.issues.items.filter((i) => i.rule === code);
  };

  it("D1: одиночный стол посреди комнаты", () => {
    const lone = twoRooms((s) => { s.levels[0].props = [{ id: "t", asset: "table", at: [17, 4] }]; });
    expect(rule(lone, "D1").map((i) => i.message).join()).toContain("t ");
  });

  it("D1: стол с соседями — группа, замечания нет", () => {
    const group = twoRooms((s) => {
      s.levels[0].props = [
        { id: "t", asset: "table", at: [17, 4] },
        { id: "c1", asset: "crate", at: [16, 4] },
        { id: "c2", asset: "crate", at: [19, 4] }
      ];
    });
    expect(rule(group, "D1")).toHaveLength(0);
  });
});

describe("смысл предметов D7 и текстовый план", () => {
  const semantic = testPack();
  semantic.spec.generate.push(
    GenEntry.parse({ id: "chair", kind: "prop", prompt: "chair", footprint: [1, 1], profile: "none", tags: ["seating", "chair"] }),
    GenEntry.parse({ id: "floor-pillow", kind: "prop", prompt: "pillow", footprint: [1, 1], profile: "none", tags: ["bedding", "pillow"] }),
    GenEntry.parse({ id: "bed", kind: "prop", prompt: "bed", footprint: [2, 2], profile: "low", tags: ["bedding", "bed"] })
  );
  const room = (props: Record<string, unknown>[]) => {
    const map = resolveMap(twoRooms((s) => { s.levels[0].props = props; }), semantic);
    validateMap(map);
    return map;
  };
  const d7 = (map: ReturnType<typeof room>) => map.issues.items.filter((i) => i.rule === "D7").map((i) => i.message);

  it("подушка на полу и стул без стола — замечание, у кровати и у стола — нет", () => {
    expect(d7(room([{ id: "p", asset: "floor-pillow", at: [18, 5] }, { id: "c", asset: "chair", at: [20, 3] }])).join(" | "))
      .toMatch(/Подушка p[\s\S]*Стул c/);
    expect(d7(room([
      { id: "b", asset: "bed", at: [15, 2] }, { id: "p", asset: "floor-pillow", at: [17, 2] },
      { id: "t", asset: "table", at: [18, 2] }, { id: "c", asset: "chair", at: [18.5, 3], rot: 180 }
    ]))).toEqual([]);
  });

  it("D8: составная кровать — каркас без одеяла и одеяло без каркаса замечание, комплект — нет", () => {
    const layered = testPack();
    layered.spec.generate.push(
      GenEntry.parse({ id: "fa-double-bed-dark-a-2x2", kind: "prop", prompt: "bed", footprint: [2, 2], profile: "low", tags: ["bed"] }),
      GenEntry.parse({ id: "fa-double-bed-purple-blanket-e-2x2", kind: "prop", prompt: "blanket", footprint: [2, 2], profile: "none", tags: ["bed", "blanket"] }),
      GenEntry.parse({ id: "fa-pillow-purple-c-1x1", kind: "prop", prompt: "pillow", footprint: [1, 1], profile: "none", tags: ["pillow"] })
    );
    const d8 = (props: Record<string, unknown>[]) => {
      const map = resolveMap(twoRooms((s) => { s.levels[0].props = props; }), layered);
      validateMap(map);
      return map.issues.items.filter((i) => i.rule === "D8").map((i) => i.message);
    };
    expect(d8([{ id: "base", asset: "fa-double-bed-dark-a-2x2", at: [15, 2] }]).join(" | ")).toMatch(/base — кровать без постели[\s\S]*одеяло и подушка/);
    expect(d8([{ id: "cover", asset: "fa-double-bed-purple-blanket-e-2x2", at: [15, 2] }]).join(" | ")).toMatch(/cover — одеяло-накладка[\s\S]*кровать/);
    const full = [
      { id: "base", asset: "fa-double-bed-dark-a-2x2", at: [15, 2] },
      { id: "pillow", asset: "fa-pillow-purple-c-1x1", at: [15.2, 2.1], size: [0.8, 0.8] },
      { id: "cover", asset: "fa-double-bed-purple-blanket-e-2x2", at: [15, 2] }
    ];
    expect(d8(full)).toEqual([]);
    // Одеяло того же размера, что кровать, рисуется поверх неё — и на фоне, и в редакторе.
    const map = resolveMap(twoRooms((s) => { s.levels[0].props = full; }), layered);
    expect(propLayers(map.levels[0].props)).toEqual([1, 2, 2]);
  });

  it("D9/D10/Z6: спрятанный предмет, мебель на краю круглого ковра, ловушка на предмете", () => {
    const extra = testPack();
    extra.spec.generate.push(
      GenEntry.parse({ id: "mask", kind: "prop", prompt: "mask", footprint: [1, 1], profile: "none", tags: ["reference"] }),
      GenEntry.parse({ id: "round-rug", kind: "prop", prompt: "rug", footprint: [4, 4], profile: "none", tags: ["rug", "circle"] })
    );
    const check = (props: Record<string, unknown>[], traps: Record<string, unknown>[] = []) => {
      const map = resolveMap(twoRooms((s) => { s.levels[0].props = props; s.levels[0].traps = traps; }), extra);
      validateMap(map);
      return { map, codes: map.issues.items.filter((i) => /^(D9|D10|Z6)$/.test(i.rule)).map((i) => `${i.rule} ${i.message}`) };
    };
    // Маска того же размера, что ящик под ней, лежит на нём (слой 2) — не спрятана.
    const onTop = check([{ id: "stand", asset: "crate", at: [17, 3] }, { id: "m", asset: "mask", at: [17, 3] }]);
    expect(propLayers(onTop.map.levels[0].props)).toEqual([1, 2]);
    expect(onTop.codes).toEqual([]);
    // Два ящика в одной клетке: первый не виден.
    expect(check([{ id: "a", asset: "crate", at: [17, 3] }, { id: "b", asset: "crate", at: [17, 3] }]).codes.join()).toMatch(/D9 Предмет a спрятан под b/);
    // Ящик наполовину на круглом ковре.
    expect(check([{ id: "rug", asset: "round-rug", at: [15, 1] }, { id: "c", asset: "crate", at: [18.6, 2.5] }]).codes.join()).toMatch(/D10/);
    // Зона ловушки на ящике и рядом с ним.
    const trap = { id: "t", name: "Капкан", rect: [17, 3, 1, 1], save: { ability: "dex", dc: 12 }, damage: "1d6 piercing", detect: 12 };
    expect(check([{ id: "c", asset: "crate", at: [17, 3] }], [trap]).codes.join()).toMatch(/Z6 Ловушка «Капкан» накрывает предмет c/);
    expect(check([{ id: "c", asset: "crate", at: [17, 3] }], [{ ...trap, rect: [17, 4, 1, 1] }]).codes).toEqual([]);
  });

  it("справочник ГМа: страница комнаты с текстом для игроков, gm-guide без @UUID", () => {
    const map = resolveMap(twoRooms((s) => {
      s.levels[0].areas[2].read = "Пахнет <пылью> и старым деревом";
      s.levels[0].areas[2].notes = "Здесь сидит хозяин";
    }), semantic);
    validateMap(map);
    const journal = exportJournal(map);
    const pages = journal.pages as { _id: string; name: string; text: { content: string } }[];
    const east = pages.find((p) => p.name === "Комната: east")!;
    expect(east.text.content).toContain("<blockquote>Пахнет &lt;пылью&gt; и старым деревом</blockquote>");
    expect(east.text.content).toMatch(/дверь в западной стене → west|дверь в западной стене → hall/);
    expect(pages[0].text.content).toContain(`@UUID[JournalEntry.${journal._id}.JournalEntryPage.${east._id}]`);
    const html = gmGuideHtml(journal);
    expect(html).not.toContain("@UUID");
    expect(html).toContain(`<section id="${east._id}">`);
    expect(html).toContain(`<a href="#${east._id}">`);
  });

  it("describe: стена, взгляд стула на стол и сетка с буквами", () => {
    const map = room([{ id: "t", asset: "table", at: [18, 2] }, { id: "c", asset: "chair", at: [18.5, 3], rot: 180 }]);
    const [east] = describeRooms(map, new Map(), { room: "east" });
    const table = east.props.find((p) => p.id === "t")!;
    const chair = east.props.find((p) => p.id === "c")!;
    expect(table.walls).toEqual(["С"]);
    expect(chair.facing).toBe("С");
    expect(chair.facesProp).toBe(table.key);
    expect(east.openings.map((o) => [o.id, o.side])).toEqual([["door", "З"]]);
    const text = formatRooms([east]);
    expect(text).toContain(`${table.key} ${table.key}`);
    expect(text).toContain("смотрит С → A");
  });
});

describe("механики зон", () => {
  it("пресеты превращаются в поведения Foundry, которые проходят проверку", () => {
    const region = RegionSpec.parse({
      id: "z", name: "Зона", rect: [1, 1, 2, 2],
      text: { text: "BONFIRE LIT", once: true }, darkness: 0.8, movement: { walk: 2, swim: 1 },
      difficult: { magical: true }, antimagic: true, noWeather: true, pause: true
    });
    const behaviors = presetBehaviors(region);
    expect(behaviors.map((b) => b.type)).toEqual([
      "displayScrollingText", "adjustDarknessLevel", "modifyMovementCost", "dnd5e.difficultTerrain", "dnd5e.antimagic", "suppressWeather", "pauseGame"
    ]);
    expect(behaviors[2].system.difficulties).toEqual({ walk: 2, fly: 1, swim: 1, burrow: 1 });
    expect(checkBehaviors({ regions: [{ name: "Зона", behaviors }] })).toEqual([]);
  });

  it("валидатор ловит лишнее поле и неизвестное событие", () => {
    const bad = { regions: [{ name: "R", behaviors: [{ type: "pauseGame", system: { once: true, extra: 1 } }, { type: "displayScrollingText", system: { events: ["tokenDance"], text: "x", color: "#fff", visibility: 2, once: false } }] }] };
    expect(checkBehaviors(bad).length).toBe(2);
  });
});

describe("потайная дверь", () => {
  it("плита уезжает в сторону, где стена не короче проёма", () => {
    const map = resolveMap(twoRooms((s) => { s.levels[0].openings.push({ id: "s", a: [16, 2], b: [18, 2], kind: "secret" }); }), pack);
    const level = map.levels[0];
    const opening = level.openings.find((o) => o.id === "s")!;
    expect(secretSlide(level, opening)).toEqual({ direction: 1, strength: 1, full: true });
  });
});

describe("скрипты регионов не исполняют данные карты", () => {
  it("урон ловушки — только формат костей", () => {
    const base = { id: "t", name: "Т", rect: [1, 1, 1, 1], save: { ability: "dex", dc: 12 } };
    expect(Trap.safeParse({ ...base, damage: "2d6 fire" }).success).toBe(true);
    expect(Trap.safeParse({ ...base, damage: "1d8+2 cold" }).success).toBe(true);
    expect(Trap.safeParse({ ...base, damage: "2d6 fire]]<img src=x onerror=alert(1)>" }).success).toBe(false);
  });

  it("подпись рычага с ` и ${ — только данные поведения, кода в регионах нет", () => {
    const evil = "`${globalThis.pwned = 1}`";
    const map = resolveMap(twoRooms((s) => {
      s.levels[0].openings[0].state = "locked";
      s.levels[0].puzzles = [{ id: "lv", name: "Рычаги", kind: "levers", plates: [{ id: "a", rect: [16, 3, 1, 1], label: evil }], target: ["a"], opens: ["door"], solution: "a" }];
    }), pack);
    const ids = { mapId: "m", levelId: "l", doorWall: () => "w", stableId: (...p: string[]) => p.join("-").slice(0, 16), px: (v: number) => v * 100, moduleId: "rpg-maker-bridge" };
    const regions = gameplayRegions(map, map.levels[0], ids) as { behaviors: { type: string; system: Record<string, unknown> }[] }[];
    const behaviors = regions.flatMap((r) => r.behaviors);
    expect(behaviors.some((b) => b.type === "executeScript" || b.type === "executeMacro")).toBe(false);
    expect(behaviors.find((b) => b.type === "rpg-maker-bridge.plate")!.system.label).toBe(evil);
  });
});
