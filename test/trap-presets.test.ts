import { describe, expect, it } from "vitest";
import { dasTrapRegion, exportTrapActors } from "../src/export/das.ts";
import { checkBehaviors } from "../src/export/foundry-validate.ts";
import { gameplayRegions } from "../src/export/gameplay.ts";
import { trapPlan } from "../src/export/trap-plan.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { Trap } from "../src/spec/schema.ts";
import { applyTrapPreset, presetArea, TRAP_PRESETS, trapPreset } from "../src/spec/trap-presets.ts";
import { validateMap } from "../src/validate/validate.ts";
// @ts-expect-error — модуль Foundry без типов
import { rpgmPushToken } from "../foundry-module/rpg-maker-bridge/scripts/trap-fx.mjs";
// @ts-expect-error — модуль Foundry без типов
import { onSaveMessage, onTrapFired, regionBounds } from "../foundry-module/rpg-maker-bridge/scripts/traps.mjs";
// @ts-expect-error — модуль Foundry без типов
import { onTrap } from "../foundry-module/rpg-maker-bridge/scripts/game.mjs";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();
const ids = { mapId: "m", levelId: "l", doorWall: (id: string) => `wall-${id}`, stableId: (...p: string[]) => p.join("-"), px: (v: number) => v * 100, moduleId: "rpg-maker-bridge" };
const base = { levels: ["l"], elevation: { bottom: null, top: null }, visibility: 0, hidden: false, locked: false };
type Region = { _id: string; name: string; shapes: Record<string, any>[]; behaviors: { _id: string; type: string; system: Record<string, any> }[]; flags: Record<string, any> };

/** Статуя (ящик) в восточной комнате, огненный шар из неё по плитке, стрела из стены, порыв ветра. */
function build(traps: Record<string, unknown>[]) {
  const map = resolveMap(twoRooms((s) => {
    s.levels[0].props = [{ id: "statue", asset: "crate", at: [20, 2] }];
    s.levels[0].traps = traps;
  }), pack);
  return { map, level: map.levels[0] };
}

describe("каталог ловушек", () => {
  it("пресет заполняет только недостающее; атака и спасбросок не смешиваются", () => {
    expect(applyTrapPreset({ id: "a", name: "A", rect: [1, 1, 1, 1], preset: "fireball" })).toMatchObject({ save: { ability: "dex", dc: 15 }, damage: "8d6 fire", spell: "fireball", detect: 15 });
    expect(applyTrapPreset({ id: "a", name: "A", rect: [1, 1, 1, 1], preset: "fireball", damage: "4d6 fire", save: { ability: "con", dc: 11 } }))
      .toMatchObject({ save: { ability: "con", dc: 11 }, damage: "4d6 fire" });
    const arrow = applyTrapPreset({ id: "a", name: "A", rect: [1, 1, 1, 1], preset: "arrow", save: { ability: "dex", dc: 12 } }) as Record<string, unknown>;
    expect(arrow.attack).toBeUndefined();
    expect(Trap.safeParse({ id: "a", name: "A", rect: [1, 1, 1, 1] }).success).toBe(false);
    expect(Trap.safeParse({ id: "a", name: "A", rect: [1, 1, 1, 1], preset: "net" }).success).toBe(true);
    expect(Trap.safeParse({ id: "a", name: "A", rect: [1, 1, 1, 1], preset: "meteor" }).success).toBe(false);
    for (const p of TRAP_PRESETS) expect(p.save || p.attack, p.id).toBeTruthy();
  });

  it("зона по умолчанию: квадрат вокруг плитки, линия от источника через плитку", () => {
    expect(presetArea(trapPreset("fireball"), [10, 5, 1, 1])).toEqual([9, 4, 4, 4]);
    expect(presetArea(trapPreset("lightning"), [10, 5, 1, 1], [3.5, 5.5])).toEqual([4, 5, 12, 1]);
    expect(presetArea(trapPreset("lightning"), [10, 5, 1, 1], [16.5, 5.5])).toEqual([4, 5, 12, 1]);
    expect(presetArea(trapPreset("gust"), [10, 5, 1, 1], [10.5, 1.5])).toEqual([10, 2, 2, 8]);
    expect(presetArea(trapPreset("arrow"), [10, 5, 1, 1], [3.5, 5.5])).toEqual([10, 5, 1, 1]);
  });

  it("раскладка: источник-предмет, отдельная зона, эффекты пресета", () => {
    const { level } = build([{ id: "fb", name: "Шар", preset: "fireball", rect: [17, 4, 1, 1], source: "statue", area: [15, 3, 4, 4] }]);
    const plan = trapPlan(level, level.traps[0]);
    expect(plan.source).toMatchObject({ at: [20.5, 2.5], prop: "statue" });
    expect(plan.separate).toBe(true);
    expect(plan.fx.bolt[0]).toBe("jb2a.fireball.beam.orange");
    expect(plan.fx.burst[0]).toBe("jb2a.fireball.explosion.orange");
  });

  it("проверка Z8: нет предмета-источника — ошибка, зона за картой — ошибка", () => {
    const { map } = build([
      { id: "a", name: "A", preset: "fireball", rect: [17, 4, 1, 1], source: "ghost" },
      { id: "b", name: "B", preset: "net", rect: [16, 4, 1, 1], area: [20, 4, 5, 2] }
    ]);
    validateMap(map);
    const z8 = map.issues.items.filter((i) => i.rule === "Z8");
    expect(z8.map((i) => i.severity)).toEqual(["error", "error"]);
  });
});

describe("ловушки DAS из пресетов", () => {
  it("огненный шар из статуи: зона, плитка с реле и источник ссылаются друг на друга", () => {
    const { level } = build([{ id: "fb", name: "Шар", preset: "fireball", rect: [17, 4, 1, 1], source: "statue", area: [15, 3, 4, 4] }]);
    const [zone, plate, source] = dasTrapRegion(level, level.traps[0], ids, base) as unknown as Region[];
    const trap = zone.behaviors[0];
    expect(zone.shapes[0]).toMatchObject({ x: 1500, y: 300, width: 400, height: 400 });
    expect(trap.system.triggerRegion).toBe(`@REGION:${plate._id}`);
    expect(trap.system.source.uuid).toBe(`@REGION:${source._id}`);
    expect(trap.system.source.hidden).toMatchObject({ enabled: true, dc: 15 });
    expect(plate.behaviors[0]).toMatchObject({ type: "darsh-loot.trapTrigger", system: { trap: `@BEHAVIOR:${zone._id}:${trap._id}` } });
    expect(source.shapes[0]).toMatchObject({ x: 2000, y: 200, width: 100, height: 100 });
    expect(checkBehaviors({ regions: [zone, plate, source] } as never)).toEqual([]);
  });

  it("стрела — атака по КД, ветер — толчок во флаге актёра, заклинание — для значка", () => {
    const { map } = build([
      { id: "ar", name: "Стрела", preset: "arrow", rect: [17, 4, 1, 1], source: [21.5, 4.5] },
      { id: "gu", name: "Ветер", preset: "gust", rect: [16, 4, 1, 1], source: "statue" }
    ]);
    const [arrow, gust] = exportTrapActors(map, ids);
    const act = Object.values(arrow.items[0].system.activities)[0] as Record<string, any>;
    expect(act).toMatchObject({ type: "attack", attack: { bonus: "6", flat: true, type: { value: "ranged" } } });
    expect(act.damage.parts[0]).toMatchObject({ number: 1, denomination: 10, types: ["piercing"] });
    expect(gust.flags["rpg-maker-bridge"]).toMatchObject({ push: { cells: 3, ability: "str", dc: 13 }, spell: "gust-of-wind" });
    const gustAct = Object.values(gust.items[0].system.activities)[0] as Record<string, any>;
    expect(gustAct.damage.parts).toEqual([]);
  });
});

/** Клиент Foundry для скриптов ядра и моста: токены с позициями, КД, стены по оси x = wallX. */
function world({ dice = 10, save = 5, wallX = Infinity }: { dice?: number; save?: number; wallX?: number } = {}) {
  const log = { messages: [] as Record<string, any>[], damage: [] as unknown[], statuses: [] as string[], moved: [] as unknown[] };
  const flags: Record<string, Record<string, unknown>> = {};
  const scene: Record<string, any> = {
    grid: { size: 100 }, dimensions: { width: 2200, height: 1000 },
    getFlag: (s: string, k: string) => flags[s]?.[k], setFlag: async (s: string, k: string, v: unknown) => { (flags[s] ??= {})[k] = v; }, unsetFlag: async (s: string, k: string) => { delete flags[s]?.[k]; }
  };
  const token = (name: string, x: number, y: number, ac = 12) => {
    const hp = { value: 30 };
    const doc: Record<string, any> = {
      id: name, name, x, y, width: 1, height: 1, parent: scene,
      actor: {
        system: { attributes: { hp, ac: { value: ac } } },
        rollSavingThrow: async () => [{ total: save }],
        applyDamage: async (d: { value: number }[]) => { log.damage.push([name, d]); hp.value -= d.reduce((s, x) => s + x.value, 0); },
        toggleStatusEffect: async (id: string) => { log.statuses.push(id); }
      },
      stopMovement: () => {},
      update: async (u: Record<string, number>) => { Object.assign(doc, u); log.moved.push([name, u]); }
    };
    return doc;
  };
  scene.tokens = [] as Record<string, any>[];
  const self = { isSelf: true, isGM: true, id: "gm" };
  Object.assign(globalThis, {
    window: globalThis,
    game: { users: Object.assign([self], { activeGM: self }), i18n: { localize: (s: string) => s }, scenes: { get: () => scene }, settings: { get: () => 0 }, actors: [] },
    canvas: { scene },
    foundry: { utils: { deepClone: structuredClone, escapeHTML: (s: string) => s } },
    CONST: { REGION_VISIBILITY: { ALWAYS: 2 } },
    CONFIG: {
      statusEffects: [{ id: "prone", name: "Сбит с ног" }],
      Canvas: { polygonBackends: { move: { testCollision: (a: { x: number }, b: { x: number }) => Math.min(a.x, b.x) < wallX && Math.max(a.x, b.x) > wallX } } }
    },
    ChatMessage: { create: async (m: Record<string, any>) => { log.messages.push(m); return m; } },
    Roll: class { total = dice; constructor(public formula: string) {} async evaluate() { return this; } }
  });
  const run = async (T: Record<string, any>, tok: Record<string, any>) => {
    const region = { visibility: 0, behaviors: [], update: async () => {}, updateEmbeddedDocuments: async () => {} };
    await onTrap(T, { scene, region, event: { user: self, data: { token: tok } } });
  };
  return { log, scene, token, run };
}

const trapSource = (regions: Region[], name: string) => regions.find((r) => r.name === `Ловушка: ${name}`)!.behaviors.find((b) => b.type === "rpg-maker-bridge.trap")!.system;

describe("ловушки моста из пресетов", () => {
  it("стрела: атака по КД — попадание ранит, промах нет", async () => {
    const { map, level } = build([{ id: "ar", name: "Стрела", preset: "arrow", rect: [17, 4, 1, 1], source: [21.5, 4.5] }]);
    const src = trapSource(gameplayRegions(map, level, ids) as unknown as Region[], "Стрела");
    const hit = world({ dice: 15 });
    await hit.run(src, hit.token("Воин", 1700, 400, 14));
    expect(hit.log.damage).toEqual([["Воин", [{ type: "piercing", value: 15 }]]]);
    expect(hit.log.messages[0].flavor).toContain("попадание (15 против КД 14)");
    const miss = world({ dice: 15 });
    await miss.run(src, miss.token("Рыцарь", 1700, 400, 18));
    expect(miss.log.damage).toEqual([]);
    expect(miss.log.messages[0].flavor).toContain("промах");
  });

  it("огненный шар бьёт всех в зоне, а не только наступившего", async () => {
    const { map, level } = build([{ id: "fb", name: "Шар", preset: "fireball", rect: [17, 4, 1, 1], source: "statue", area: [15, 3, 4, 4] }]);
    const src = trapSource(gameplayRegions(map, level, ids) as unknown as Region[], "Шар");
    const w = world({ dice: 20, save: 5 });
    const a = w.token("A", 1700, 400);
    w.scene.tokens.push(a, w.token("B", 1500, 600), w.token("Далеко", 300, 400));
    await w.run(src, a);
    expect(w.log.damage.map((d) => (d as unknown[])[0])).toEqual(["A", "B"]);
  });

  it("порыв ветра: провал — отбрасывает от источника до стены", async () => {
    const { map, level } = build([{ id: "gu", name: "Ветер", preset: "gust", rect: [17, 4, 1, 1], source: [13.5, 4.5], area: [14, 4, 8, 1] }]);
    const src = trapSource(gameplayRegions(map, level, ids) as unknown as Region[], "Ветер");
    const w = world({ save: 5, wallX: 2000 });
    const a = w.token("A", 1700, 400);
    w.scene.tokens.push(a);
    await w.run(src, a);
    // Толкает вправо на 3 клетки, но стена на x = 2000: остаётся у неё через 2 клетки.
    expect(w.log.moved).toEqual([["A", { x: 1900, y: 400 }]]);
    expect(w.log.messages[0].flavor).toContain("отброшен на 2 кл.");
  });
});

describe("мост под DAS: эффект и толчок по спасброску из чата", () => {
  it("толкает того, кто провалил спасбросок Силы, и только его", async () => {
    const w = world({ wallX: Infinity });
    const a = w.token("A", 500, 400);
    const b = w.token("B", 500, 600);
    w.scene.tokens = Object.assign([a, b], { get: (id: string) => [a, b].find((t) => t.id === id) });
    const source = { documentName: "Region", shapes: [{ type: "rectangle", x: 100, y: 400, width: 100, height: 100 }] };
    const zone = { shapes: [{ type: "rectangle", x: 200, y: 400, width: 800, height: 200 }] };
    expect(regionBounds(zone)).toEqual({ x: 200, y: 400, width: 800, height: 200 });
    onTrapFired({ actor: { flags: { "rpg-maker-bridge": { fx: { bolt: [], beam: [], burst: [] }, push: { cells: 2, ability: "str", dc: 13 } } } }, targets: [a, b], region: zone, effectRegion: zone, source });
    const player = { isGM: false, id: "p" };
    for (const t of [a, b]) t.actor.testUserPermission = (u: { id: string }) => u.id === (t === a ? "p" : "q");
    const msg = (token: string, total: number, author = player) => ({ type: "save", author, system: { ability: "str" }, rolls: [{ total, options: { target: 1 } }], speaker: { scene: "s", token } });
    await onSaveMessage(msg("B", 8)); // игрок не владеет B: подделка не толкает
    await onSaveMessage(msg("A", 8)); // своя Сл 1 в броске не в счёт, сравнивается с 13
    await onSaveMessage(msg("B", 17, { isGM: true, id: "gm" }));
    expect(w.log.moved).toEqual([["A", { x: 700, y: 400 }]]);
  });

  it("толчок упирается в край сцены и не двигает с места без пути", async () => {
    const w = world({ wallX: 500 });
    const a = w.token("A", 400, 400);
    expect(await rpgmPushToken(a, { x: 0, y: 450 }, 3)).toBe(0);
    expect(w.log.moved).toEqual([]);
  });
});
