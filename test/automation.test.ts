import { describe, expect, it } from "vitest";
import { checkBehaviors } from "../src/export/foundry-validate.ts";
import { gameplayRegions } from "../src/export/gameplay.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { Trap } from "../src/spec/schema.ts";
import { validateMap } from "../src/validate/validate.ts";
// @ts-expect-error — модуль Foundry без типов
import { onSearch, onTrap, onTrapAlert, pressPlate, resetTrap } from "../foundry-module/rpg-maker-bridge/scripts/game.mjs";
// @ts-expect-error — модуль Foundry без типов
import { cacheSecret } from "../foundry-module/rpg-maker-bridge/scripts/store.mjs";
import { fakeWorld } from "./foundry-fake.ts";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();
const ids = { mapId: "m", levelId: "l", doorWall: (id: string) => `wall-${id}`, stableId: (...p: string[]) => p.join("-"), px: (v: number) => v * 100, moduleId: "rpg-maker-bridge" };
type Behavior = { _id: string; type: string; system: Record<string, any>; flags?: Record<string, any> };
type Region = { _id: string; name: string; shapes: Record<string, unknown>[]; behaviors: Behavior[]; visibility: number; flags?: Record<string, any> };

const TRAP = { id: "pit", name: "Яма", rect: [17, 3, 1, 1], save: { ability: "dex", dc: 13 }, damage: "2d6 bludgeoning, 1d4 poison", detect: 13, disarmDc: 14, status: ["prone"], clue: "Рыхлая земля" };

function build(extra: (s: Record<string, any>) => void = () => {}) {
  const map = resolveMap(twoRooms((s) => {
    s.levels[0].openings[0].state = "locked";
    s.levels[0].traps = [TRAP];
    s.levels[0].puzzles = [{ id: "look", name: "Тайник", kind: "search", dc: 12, zone: [18, 3, 3, 3], opens: ["door"], solution: "Царапины" }];
    s.levels[0].teleports = [{ id: "tp", name: "Портал", from: [2, 4, 1, 1], to: [19, 6, 2, 1], back: true }];
    extra(s);
  }), pack);
  return { map, regions: gameplayRegions(map, map.levels[0], ids) as Region[] };
}

const system = (regions: Region[], name: RegExp, type: string) => regions.find((r) => name.test(r.name))!.behaviors.find((b) => b.type === `rpg-maker-bridge.${type}`)!.system;

describe("автоматика ловушек, поиска и телепортов", () => {
  it("проходит проверки карты и поведений Foundry; в регионах нет исполняемого кода", () => {
    const { map, regions } = build();
    expect(validateMap(map).errors, map.issues.items.map((i) => `${i.rule} ${i.message}`).join("; ")).toBe(0);
    expect(checkBehaviors({ regions })).toEqual([]);
    expect(regions.flatMap((r) => r.behaviors).filter((b) => b.type === "executeScript")).toEqual([]);
  });

  it("ловушка сама кидает спасбросок, наносит урон по типам, ставит состояние и показывает себя всем", async () => {
    const { regions } = build();
    const w = fakeWorld({ save: 8, dice: 5 });
    const region = w.addRegion({ _id: "trap", name: "Ловушка", behaviors: [{ _id: "b1", type: "rpg-maker-bridge.trap" }] });
    const tok = w.token("Вампир <b>");
    await onTrap(system(regions, /^Ловушка/, "trap"), { scene: w.scene, region, event: w.event(tok) });
    expect(w.log.stopped).toBe(1);
    expect(region.visibility).toBe(2);
    expect(w.log.damage).toEqual([["Вампир <b>", [{ type: "bludgeoning", value: 5 }, { type: "poison", value: 5 }]]]);
    expect(w.log.statuses).toEqual(["prone"]);
    const card = w.log.messages[0];
    expect(card.rolls).toHaveLength(2);
    expect(card.flavor).toContain("провал (8 против 13), −10 ОЗ, «Сбит с ног»");
    expect(card.flavor).toContain("Вампир &lt;b&gt;");
    expect(w.gameState()!.traps.pit).toEqual({ found: true });
  });

  it("успех — половина урона и без состояния; once выключает ловушку", async () => {
    const { regions } = build((s) => { s.levels[0].traps[0].once = true; });
    const w = fakeWorld({ save: 15, dice: 5 });
    const region = w.addRegion({ _id: "trap", name: "Ловушка", behaviors: [{ _id: "b1", type: "rpg-maker-bridge.trap" }] });
    const T = system(regions, /^Ловушка/, "trap");
    const tok = w.token("Воин");
    await onTrap(T, { scene: w.scene, region, event: w.event(tok) });
    expect(w.log.damage).toEqual([["Воин", [{ type: "bludgeoning", value: 2 }, { type: "poison", value: 2 }]]]);
    expect(w.log.statuses).toEqual([]);
    expect(w.gameState()!.traps.pit).toEqual({ found: true, off: true });
    expect(region.behaviors[0].disabled).toBe(true);
    await onTrap(T, { scene: w.scene, region, event: w.event(tok) });
    expect(w.log.messages).toHaveLength(1);
    // Взвести заново: состояние забыто, поведения включены.
    w.scene.regions.get("trap").flags = { "rpg-maker-bridge": { trap: "pit" } };
    await resetTrap(w.scene, "pit");
    expect(w.gameState()!.traps.pit).toBeUndefined();
    expect(region.behaviors[0].disabled).toBe(false);
  });

  it("пассивное Восприятие останавливает токен перед ловушкой, бросок Ловкости рук обезвреживает", async () => {
    const { regions } = build();
    const ring = regions.find((r) => /^Рядом ловушка/.test(r.name))!;
    expect(ring.shapes).toHaveLength(2);
    expect(ring.shapes[1]).toMatchObject({ hole: true, x: 1700, y: 300 });
    const T = system(regions, /^Рядом ловушка/, "trapAlert");
    const trapId = regions.find((r) => /^Ловушка/.test(r.name))!._id;
    expect(T.region).toBe(trapId);

    const blind = fakeWorld({ passive: 10 });
    await onTrapAlert(T, { scene: blind.scene, event: blind.event(blind.token("Слепой")) });
    expect(blind.log.stopped).toBe(0);
    expect(blind.log.messages).toEqual([]);

    const w = fakeWorld({ passive: 14 });
    const trap = w.addRegion({ _id: trapId, name: "Ловушка: Яма", behaviors: [{ _id: "tb", type: "rpg-maker-bridge.trap" }] });
    const tok = w.token("Плут");
    await onTrapAlert(T, { scene: w.scene, event: w.event(tok) });
    expect(w.log.stopped).toBe(1);
    expect(trap.visibility).toBe(2);
    expect(w.log.messages[0].whisper).toEqual(["gm"]);
    expect(w.log.messages[0].content).toContain("пассивное Восприятие 14");
    expect(w.log.messages[0].content).toContain("Рыхлая земля");

    await onTrapAlert(T, { scene: w.scene, event: w.event(tok, { rpgmCheck: { skill: "slt", tool: null, total: 16 } }) });
    expect(w.gameState()!.traps.pit).toEqual({ found: true, off: true });
    expect(trap.behaviors[0].disabled).toBe(true);
    expect(trap.name).toContain("обезврежена");
  });

  it("поиск: пассивное Восприятие или бросок в зоне делает потайную дверь обычной", async () => {
    const { regions } = build();
    const T = system(regions, /^Поиск/, "search");
    expect(T.walls).toEqual(["wall-door"]);
    const w = fakeWorld({ passive: 10 });
    w.addWall("wall-door", { door: 2 });
    const tok = w.token("Маг");
    await onSearch(T, { scene: w.scene, event: w.event(tok) });
    expect(w.log.walls).toEqual([]);
    await onSearch(T, { scene: w.scene, event: w.event(tok, { rpgmCheck: { skill: "inv", tool: null, total: 13 } }) });
    expect(w.log.walls).toEqual([{ _id: "wall-door", door: 1, ds: 0 }]);
    expect(w.log.messages[0].content).toContain("Расследование 13");
    expect(w.gameState()!.puzzles.look).toEqual({ solved: true });
  });

  it("рычаги решаются по тайной сводке: порядок и набор не лежат в данных сцены", async () => {
    const { map, regions } = build((s) => {
      s.levels[0].puzzles.push({ id: "lv", name: "Рычаги", kind: "levers", plates: [{ id: "a", rect: [16, 3, 1, 1], label: "<b>левый</b>" }, { id: "b", rect: [16, 5, 1, 1] }], target: ["b"], opens: ["door"], solution: "Нужен правый" });
    });
    const plate = system(regions, /^Рычаг: <b>/, "plate");
    expect(plate).toEqual({ puzzle: "lv", plate: "a", label: "<b>левый</b>", use: "click" });
    expect(JSON.stringify(regions)).not.toContain("Нужен правый");
    const w = fakeWorld();
    w.addWall("doorwall", { door: 1, ds: 2 });
    cacheSecret("m", { build: "x", puzzles: [{ id: "lv", name: "Рычаги", kind: "levers", target: ["b"], plates: [{ id: "a", label: "<b>левый</b>" }, { id: "b", label: "b" }], opens: [{ door: "m/l/door", wallId: "doorwall" }], effects: [], success: "Щёлк" }] });
    await pressPlate(w.scene, "lv", "a");
    expect(w.log.messages[0].content).toContain("&lt;b&gt;левый&lt;/b&gt;");
    expect(w.gameState()!.puzzles.lv.solved).toBeUndefined();
    await pressPlate(w.scene, "lv", "a");
    await pressPlate(w.scene, "lv", "b");
    expect(w.gameState()!.puzzles.lv.solved).toBe(true);
    expect(w.log.walls.at(-1)).toEqual({ _id: "doorwall", door: 1, ds: 1 });
    expect(w.log.messages.at(-1)!.content).toContain("Щёлк");
    cacheSecret("m", null);
    void map;
  });

  it("телепорт ядра ведёт в соседний регион относительным UUID, в обе стороны", () => {
    const { regions } = build();
    const from = regions.find((r) => r.name === "Портал")!;
    const to = regions.find((r) => r.name === "Портал: выход")!;
    expect(from.behaviors[0].system.destinations).toEqual([`..${to._id}`]);
    expect(to.behaviors[0].system.destinations).toEqual([`..${from._id}`]);
    expect(from.behaviors[0].system.choice).toBe(true);
    expect(from.visibility).toBe(2);
  });

  it("урон из нескольких типов разрешён, разметка — нет", () => {
    const base = { id: "t", name: "Т", rect: [1, 1, 1, 1], save: { ability: "dex", dc: 12 } };
    expect(Trap.safeParse({ ...base, damage: "2d6 fire, 1d6 poison" }).success).toBe(true);
    expect(Trap.safeParse({ ...base, damage: "2d6 fire,]] <img>" }).success).toBe(false);
    expect(Trap.safeParse({ ...base, damage: "1d6", status: ["dead"] }).success).toBe(false);
  });

  it("выход телепорта под предметом — ошибка Z7", () => {
    const { map } = build((s) => {
      s.levels[0].props = [{ id: "c", asset: "crate", at: [19, 6] }];
    });
    validateMap(map);
    expect(map.issues.items.map((i) => i.rule)).toContain("Z7");
  });
});
