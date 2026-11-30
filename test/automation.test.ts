import { describe, expect, it } from "vitest";
import { checkBehaviors } from "../src/export/foundry-validate.ts";
import { gameplayRegions } from "../src/export/gameplay.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { Trap } from "../src/spec/schema.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();
const ids = { mapId: "m", levelId: "l", doorWall: (id: string) => `wall-${id}`, stableId: (...p: string[]) => p.join("-"), px: (v: number) => v * 100, moduleId: "rpg-maker-bridge" };
type Behavior = { _id: string; type: string; system: Record<string, any>; flags?: Record<string, any> };
type Region = { _id: string; name: string; shapes: Record<string, unknown>[]; behaviors: Behavior[]; visibility: number };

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

/** Минимальная среда клиента Foundry и dnd5e: ровно то, чем пользуются скрипты регионов. */
function runtime({ save = 8, dice = 5, passive = 10 } = {}) {
  const log = { messages: [] as Record<string, any>[], damage: [] as unknown[], statuses: [] as string[], stopped: 0, walls: [] as unknown[] };
  const flags: Record<string, unknown> = {};
  const hp = { value: 30 };
  const actor = {
    system: { attributes: { hp }, skills: { prc: { passive } } },
    rollSavingThrow: async (cfg: { ability: string; target: number }) => [{ total: save, cfg }],
    applyDamage: async (d: { value: number }[]) => { log.damage.push(d); hp.value -= d.reduce((s, x) => s + x.value, 0); },
    toggleStatusEffect: async (id: string) => { log.statuses.push(id); },
    testUserPermission: () => true
  };
  const tok = { name: "Вампир <b>", actor, stopMovement: () => { log.stopped++; }, getCenterPoint: () => ({ x: 0, y: 0 }) };
  const regionDoc = (id: string) => ({
    id, name: id, visibility: 0, behaviors: [{ id: `${id}-b` }],
    update: async function (this: Record<string, unknown>, data: Record<string, unknown>) { Object.assign(this, data); },
    updateEmbeddedDocuments: async function (this: Record<string, unknown>, _t: string, data: unknown[]) { this.disabledBehaviors = data; }
  });
  const regions = new Map<string, any>();
  const scene = {
    getFlag: (_s: string, k: string) => flags[k],
    setFlag: async (_s: string, k: string, v: unknown) => { flags[k] = structuredClone(v); },
    walls: { has: () => true },
    regions: { get: (id: string) => regions.get(id) ?? (regions.set(id, regionDoc(id)), regions.get(id)) },
    updateEmbeddedDocuments: async (_t: string, data: unknown[]) => { log.walls.push(...data); }
  };
  const self = { isSelf: true, isGM: true, id: "gm" };
  Object.assign(globalThis, {
    window: globalThis,
    game: { users: Object.assign([self], { activeGM: self }), i18n: { localize: (s: string) => `«${s}»` } },
    foundry: { utils: { deepClone: structuredClone, escapeHTML: (s: string) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;") } },
    CONST: { REGION_VISIBILITY: { ALWAYS: 2 } },
    CONFIG: { statusEffects: [{ id: "prone", name: "Сбит с ног" }] },
    ChatMessage: { create: async (m: Record<string, any>) => { log.messages.push(m); return m; } },
    Roll: class { total = dice; constructor(public formula: string) {} async evaluate() { return this; } }
  });
  const run = async (source: string, region: any, data: Record<string, unknown> = {}) => {
    const fn = new (Object.getPrototypeOf(async () => {}).constructor)("scene", "region", "behavior", "event", `{${source}\n}`);
    await fn(scene, region, {}, { user: self, data: { token: tok, ...data } });
  };
  return { log, flags, hp, scene, regionDoc, run };
}

const script = (regions: Region[], name: RegExp) => regions.find((r) => name.test(r.name))!.behaviors.find((b) => b.type === "executeScript")!.system.source as string;

describe("автоматика ловушек, поиска и телепортов", () => {
  it("проходит проверки карты и поведений Foundry", () => {
    const { map, regions } = build();
    expect(validateMap(map).errors, map.issues.items.map((i) => `${i.rule} ${i.message}`).join("; ")).toBe(0);
    expect(checkBehaviors({ regions })).toEqual([]);
    for (const r of regions) for (const b of r.behaviors) {
      if (b.type === "executeScript") expect(() => new Function(`return (async () => {${b.system.source}})`)).not.toThrow();
    }
  });

  it("ловушка сама кидает спасбросок, наносит урон по типам, ставит состояние и показывает себя всем", async () => {
    const { regions } = build();
    const rt = runtime({ save: 8, dice: 5 });
    const trap = rt.regionDoc("trap");
    await rt.run(script(regions, /^Ловушка/), trap);
    expect(rt.log.stopped).toBe(1);
    expect(trap.visibility).toBe(2);
    expect(rt.log.damage).toEqual([[{ type: "bludgeoning", value: 5 }, { type: "poison", value: 5 }]]);
    expect(rt.log.statuses).toEqual(["prone"]);
    const card = rt.log.messages[0];
    expect(card.rolls).toHaveLength(2);
    expect(card.flavor).toContain("провал (8 против 13), −10 ОЗ, «Сбит с ног»");
    expect(card.flavor).toContain("Вампир &lt;b&gt;");
  });

  it("успех — половина урона и без состояния; once выключает ловушку", async () => {
    const { regions } = build((s) => { s.levels[0].traps[0].once = true; });
    const rt = runtime({ save: 15, dice: 5 });
    const trap = rt.regionDoc("trap");
    await rt.run(script(regions, /^Ловушка/), trap);
    expect(rt.log.damage).toEqual([[{ type: "bludgeoning", value: 2 }, { type: "poison", value: 2 }]]);
    expect(rt.log.statuses).toEqual([]);
    expect(rt.flags["rpgm-trap-pit"]).toEqual({ found: true, off: true });
    await rt.run(script(regions, /^Ловушка/), trap);
    expect(rt.log.messages).toHaveLength(1);
  });

  it("пассивное Восприятие останавливает токен перед ловушкой, бросок Ловкости рук обезвреживает", async () => {
    const { regions } = build();
    const ring = regions.find((r) => /^Рядом ловушка/.test(r.name))!;
    expect(ring.shapes).toHaveLength(2);
    expect(ring.shapes[1]).toMatchObject({ hole: true, x: 1700, y: 300 });
    expect(ring.behaviors[0].flags).toEqual({ "rpg-maker-bridge": { check: true } });
    const trapId = regions.find((r) => /^Ловушка/.test(r.name))!._id;

    const blind = runtime({ passive: 10 });
    await blind.run(script(regions, /^Рядом ловушка/), {});
    expect(blind.log.stopped).toBe(0);
    expect(blind.log.messages).toEqual([]);

    const rt = runtime({ passive: 14 });
    await rt.run(script(regions, /^Рядом ловушка/), {});
    expect(rt.log.stopped).toBe(1);
    expect(rt.scene.regions.get(trapId).visibility).toBe(2);
    expect(rt.log.messages[0].whisper).toEqual(["gm"]);
    expect(rt.log.messages[0].content).toContain("пассивное Восприятие 14");
    expect(rt.log.messages[0].content).toContain("Рыхлая земля");

    await rt.run(script(regions, /^Рядом ловушка/), {}, { rpgmCheck: { skill: "slt", tool: null, total: 16 } });
    expect(rt.flags["rpgm-trap-pit"]).toEqual({ found: true, off: true });
    expect(rt.scene.regions.get(trapId).disabledBehaviors).toEqual([{ _id: `${trapId}-b`, disabled: true }]);
  });

  it("поиск: пассивное Восприятие или бросок в зоне делает потайную дверь обычной", async () => {
    const { regions } = build();
    const low = runtime({ passive: 10 });
    await low.run(script(regions, /^Поиск/), {});
    expect(low.log.walls).toEqual([]);
    await low.run(script(regions, /^Поиск/), {}, { rpgmCheck: { skill: "inv", tool: null, total: 13 } });
    expect(low.log.walls).toEqual([{ _id: "wall-door", door: 1, ds: 0 }]);
    expect(low.log.messages[0].content).toContain("Расследование 13");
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
