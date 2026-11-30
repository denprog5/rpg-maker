import { describe, expect, it } from "vitest";
import { dasContainers, dasTrapRegion, dasWallHidden, damageData, exportTrapActors, lockOf } from "../src/export/das.ts";
import { checkBehaviors } from "../src/export/foundry-validate.ts";
import { gameplayRegions } from "../src/export/gameplay.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();
const ids = { mapId: "m", levelId: "l", doorWall: (id: string) => `wall-${id}`, stableId: (...p: string[]) => p.join("-"), px: (v: number) => v * 100, moduleId: "rpg-maker-bridge" };
const base = { levels: ["l"], elevation: { bottom: null, top: null }, visibility: 0, hidden: false, locked: false };
type Region = { _id: string; behaviors: { _id: string; type: string; system: Record<string, any> }[]; flags: Record<string, any> };

const TRAP = { id: "pit", name: "Яма", rect: [17, 3, 1, 1], save: { ability: "dex", dc: 13 }, damage: "2d6 bludgeoning, 1d4+1 poison", detect: 13, disarmDc: 14, status: ["prone"], half: false, clue: "Рыхлая земля" };

function build() {
  return resolveMap(twoRooms((s) => {
    s.levels[0].openings[0].state = "locked";
    s.levels[0].traps = [TRAP, { id: "spark", name: "Искра", rect: [18, 3, 1, 1], save: { ability: "con", dc: 12 }, damage: "1d6 lightning", once: true }];
    s.levels[0].puzzles = [{ id: "look", name: "Тайник", kind: "search", dc: 12, skill: "inv", zone: [18, 3, 3, 3], opens: ["door"], success: "Царапины", solution: "Царапины" }];
    s.levels[0].loot = [{ id: "stash", name: "Заначка", at: [3, 3], items: ["монета"], lock: "Заперт, Сл 16" }];
  }), pack);
}

describe("родные зоны DAS · Loot & Trade", () => {
  const map = build();
  const level = map.levels[0];

  it("ловушка — зона darsh-loot.trap с актёром, активностью, обнаружением и разминированием", () => {
    const [pit, spark] = level.traps.map((t) => dasTrapRegion(level, t, ids, base)[0] as unknown as Region);
    const b = pit.behaviors[0];
    expect(b.type).toBe("darsh-loot.trap");
    expect(b.system).toMatchObject({ actor: "Actor.m-trap-actor-pit", activity: "m-trap-activity-pit", activation: "enter", armed: true, rearm: "time", delay: 0, disarmDc: 14, failure: "trigger" });
    // Пассивное Восприятие замечает её за alert + 1 клетку (1 + 1 = 2 клетки = 10 фт), поиск — в 15 фт.
    expect(b.system.hidden).toMatchObject({ enabled: true, skill: "prc", dc: 13, passive: 10, radius: 15, found: false, text: "Рыхлая земля" });
    expect(pit.flags["rpg-maker-bridge"].engine).toBe("das");
    // Одноразовая не взводится, без detect её не найти, без disarmDc не обезвредить.
    expect(spark.behaviors[0].system).toMatchObject({ rearm: "never", disarmDc: 40 });
    expect(spark.behaviors[0].system.hidden.enabled).toBe(false);
  });

  it("актёр-ловушка: НПС «Trap» со спасброском, уроном по частям и состояниями, без [[/check]] в описании", () => {
    const [actor] = exportTrapActors(map, ids);
    expect(actor._id).toBe("m-trap-actor-pit");
    expect(actor.system.details.type).toEqual({ value: "custom", custom: "Trap" });
    const item = actor.items[0];
    const activity = item.system.activities["m-trap-activity-pit"];
    expect(activity).toMatchObject({ type: "save", save: { ability: ["dex"], dc: { calculation: "", formula: "13" } }, damage: { onSave: "none" } });
    expect(activity.damage.parts).toEqual([
      { number: 2, denomination: 6, bonus: "", types: ["bludgeoning"], custom: { enabled: false, formula: "" } },
      { number: 1, denomination: 4, bonus: "1", types: ["poison"], custom: { enabled: false, formula: "" } }
    ]);
    expect(item.effects.map((e) => e.statuses)).toEqual([["prone"]]);
    expect(activity.effects).toEqual([{ _id: item.effects[0]._id, onSave: false }]);
    expect(item.system.description.value).not.toContain("[[/check");
    expect(actor.flags["rpg-maker-bridge"].fx.burst.length).toBeGreaterThan(0);
  });

  it("тайник без предмета — пустой контейнер в его клетке, замок из текста", () => {
    const regions = dasContainers(level, ids, base) as Region[];
    const stash = regions.find((r) => r.flags["rpg-maker-bridge"].container === "stash")!;
    expect(stash.behaviors[0].type).toBe("darsh-loot.container");
    // Лут не задаётся: хранилище DAS создаёт сам, его наполняет ГМ.
    expect(stash.behaviors[0].system).toEqual(expect.objectContaining({ label: "Заначка", locked: true, dc: 16 }));
    expect(stash.behaviors[0].system.actor).toBeUndefined();
    expect(lockOf({ lock: "Не заперт" } as never).locked).toBe(false);
  });

  it("потайную дверь поиска находит DAS: навык и DC головоломки", () => {
    expect(dasWallHidden(level, "door")).toEqual({ "darsh-loot": { hidden: { enabled: true, skill: "inv", dc: 12, passive: 10, radius: 15, found: false, text: "Царапины" } } });
    expect(dasWallHidden(level, "nothing")).toBeUndefined();
  });

  it("запасные скрипты помечены engine: core, проверка поведений знает типы DAS", () => {
    const core = gameplayRegions(map, level, ids) as Region[];
    const traps = core.filter((r) => r.flags?.["rpg-maker-bridge"]?.trap);
    expect(traps.length).toBeGreaterThan(0);
    expect(traps.every((r) => r.flags["rpg-maker-bridge"].engine === "core")).toBe(true);
    const das = [...dasContainers(level, ids, base), ...level.traps.flatMap((t) => dasTrapRegion(level, t, ids, base))];
    expect(checkBehaviors({ regions: das } as never)).toEqual([]);
  });

  it("постоянный урон уходит в custom", () => {
    expect(damageData("5", "fire")).toMatchObject({ custom: { enabled: true, formula: "5" }, types: ["fire"] });
  });
});
