// Мост 2.x: механизмы и каскады, состояния карты, хуки, восстановление после обновления, связывание кампании, API без исключений.
import { describe, expect, it } from "vitest";
// @ts-expect-error — модуль Foundry без типов
import { reapplyGame, setMechanism, setState } from "../foundry-module/rpg-maker-bridge/scripts/effects.mjs";
// @ts-expect-error — модуль Foundry без типов
import { buildApi, importCampaign, linkCampaign, lockWith } from "../foundry-module/rpg-maker-bridge/scripts/api.mjs";
// @ts-expect-error — модуль Foundry без типов
import { forgetKeys, hasKey, keyNames, travel } from "../foundry-module/rpg-maker-bridge/scripts/portals.mjs";
// @ts-expect-error — модуль Foundry без типов
import { slotCells } from "../foundry-module/rpg-maker-bridge/scripts/slots.mjs";
// @ts-expect-error — модуль Foundry без типов
import { cacheSecret } from "../foundry-module/rpg-maker-bridge/scripts/store.mjs";
import { fakeWorld } from "./foundry-fake.ts";

const MODULE = "rpg-maker-bridge";

const SECRET = {
  brief: 2, map: "m",
  mechanisms: {
    "m/l/winch": {
      name: "Ворот", kind: "winch", states: ["up", "down"], initial: "up",
      effects: {
        down: [
          { target: "door", set: "open", id: "gate", doc: { type: "Wall", id: "w1" } },
          { target: "light", set: "on", id: "lamp", doc: { type: "AmbientLight", id: "L1" } },
          { target: "state", set: "on", id: "flooded" },
          { target: "say", say: "Вода хлынула в зал" }
        ],
        up: [{ target: "door", set: "closed", id: "gate", doc: { type: "Wall", id: "w1" } }]
      }
    }
  },
  states: [
    { id: "flooded", name: "Затоплено", group: "water", darkness: 0.4, effects: [{ target: "hazard", set: "on", id: "water", doc: { type: "Region", id: "hz" } }] },
    { id: "drained", name: "Сухо", group: "water", initial: true, effects: [{ target: "tile", set: "shown", id: "mud", doc: { type: "Tile", id: "T1" } }] }
  ],
  puzzles: [], traps: []
};

function world() {
  const w = fakeWorld();
  const hooks: [string, Record<string, unknown>][] = [];
  (globalThis as any).Hooks = { call: () => true, callAll: (name: string, data: Record<string, unknown>) => { hooks.push([name, data]); } };
  w.addWall("w1", { door: 1, ds: 0 });
  w.addDoc("AmbientLight", { _id: "L1", hidden: true });
  w.addDoc("Tile", { _id: "T1", hidden: true });
  w.addRegion({ _id: "hz", name: "Вода", visibility: 0, flags: { [MODULE]: { hazard: "water" } }, behaviors: [{ _id: "hb", type: `${MODULE}.hazard`, disabled: true }] });
  cacheSecret("m", SECRET);
  return { ...w, hooks };
}

describe("механизмы и состояния карты", () => {
  it("механизм выполняет эффекты, каскадом включает состояние и сообщает хуками", async () => {
    const w = world();
    await setMechanism(w.scene, "winch", "down");
    expect(w.scene.walls.get("w1").ds).toBe(1);
    expect(w.scene.lights.get("L1").hidden).toBe(false);
    const hz = w.scene.regions.get("hz");
    expect(hz.behaviors[0].disabled).toBe(false);
    expect(hz.visibility).toBe(2);
    expect(w.scene.environment).toEqual({ darknessLevel: 0.4 });
    const g = w.gameState()!;
    expect(g.mechanisms).toEqual({ winch: "down" });
    expect(g.states).toMatchObject({ flooded: true });
    expect(g.hazards).toEqual({ water: true });
    expect(w.log.messages.map((m) => m.content)).toEqual(["<p>Вода хлынула в зал</p>"]);
    expect(w.hooks.map(([n]) => n)).toEqual(["rpgMakerBridge.mechanismChanged", "rpgMakerBridge.mapStateChanged"]);
    expect(w.hooks[0][1]).toMatchObject({ id: "winch", state: "down", from: "up" });
  });

  it("состояние из группы выключает соседнее и обращает его эффекты", async () => {
    const w = world();
    await setState(w.scene, "drained", true);
    expect(w.scene.tiles.get("T1").hidden).toBe(false);
    await setState(w.scene, "flooded", true);
    expect(w.gameState()!.states).toEqual({ drained: false, flooded: true });
    // У «Сухо» нет off: обратный эффект — тайл снова скрыт.
    expect(w.scene.tiles.get("T1").hidden).toBe(true);
    await setState(w.scene, "flooded", false);
    expect(w.scene.regions.get("hz").behaviors[0].disabled).toBe(true);
    expect(w.gameState()!.hazards.water).toBe(false);
  });

  it("после обновления карты состояние игры восстанавливается без реплик и хуков", async () => {
    const w = world();
    await setMechanism(w.scene, "winch", "down");
    // Обновление: документы пришли из сборки «как в начале».
    Object.assign(w.scene.walls.get("w1"), { ds: 0 });
    Object.assign(w.scene.lights.get("L1"), { hidden: true });
    const hz = w.scene.regions.get("hz");
    hz.behaviors[0].disabled = true;
    hz.visibility = 0;
    // Счётчик «кого задело» не должен включать зону сам по себе.
    w.flags[MODULE].game = { ...(w.flags[MODULE].game as object), hazards: { water: true, "water:hit": { tok: true } } };
    const before = { messages: w.log.messages.length, hooks: w.hooks.length };
    await reapplyGame(w.scene, SECRET);
    expect(w.scene.walls.get("w1").ds).toBe(1);
    expect(w.scene.lights.get("L1").hidden).toBe(false);
    expect(hz.behaviors[0].disabled).toBe(false);
    expect(hz.visibility).toBe(2);
    expect(w.log.messages.length).toBe(before.messages);
    expect(w.hooks.length).toBe(before.hooks);
  });

  it("механизм в начальном положении после обновления ничего не трогает", async () => {
    const w = world();
    w.flags[MODULE].game = { mechanisms: { winch: "up" } };
    const n = w.log.updates.length;
    await reapplyGame(w.scene, SECRET);
    expect(w.log.updates.length).toBe(n);
  });
});

describe("API: ошибки — ответ, а не исключение", () => {
  it("неизвестная сцена и неизвестный механизм", async () => {
    world();
    const api = buildApi();
    const bad = await api.setMechanism("nowhere/l/winch", "down");
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/Нет сцены/);
    const ok = await api.setMechanism("m/l/winch", "down");
    expect(ok).toMatchObject({ ok: true, state: "down" });
    expect(api.capabilities().hooks).toContain("rpgMakerBridge.mechanismChanged");
  });

  it("нет такого механизма, состояния или плиты — ok: false с причиной, а не «выполнено»", async () => {
    world();
    const api = buildApi();
    expect(await api.setMechanism("m/l/crank", "down")).toMatchObject({ ok: false, reason: expect.stringMatching(/Нет механизма crank/) });
    expect(await api.setMechanism("m/l/winch", "sideways")).toMatchObject({ ok: false, reason: expect.stringMatching(/нет состояния sideways/) });
    expect(await api.setState("midnight", true)).toMatchObject({ ok: false, reason: expect.stringMatching(/Нет состояния midnight/) });
    expect(await api.press("m/l/riddle", "a")).toMatchObject({ ok: false, reason: expect.stringMatching(/Нет головоломки riddle/) });
    expect(await api.hazard.clear("nope")).toMatchObject({ ok: false });
    expect(await api.hazard.place({ preset: "fire" })).toMatchObject({ ok: false, reason: expect.stringMatching(/rect|at/) });
    // use сообщает, переключился ли механизм.
    expect(await api.use("m/l/winch")).toMatchObject({ ok: true, changed: true, state: "down" });
    expect(await api.setState("flooded", false)).toMatchObject({ ok: true, on: false });
  });
});

describe("переходы: замок, режим и отказ переноса", () => {
  function portalWorld() {
    const w = fakeWorld();
    (globalThis as any).Hooks = { call: () => true, callAll: () => {} };
    const region = w.addRegion({ _id: "p1", name: "Ход", flags: { [MODULE]: { portal: "tunnel" } }, behaviors: [{ _id: "pb", type: `${MODULE}.portal`, system: {} }] });
    const arrive = w.addRegion({ _id: "a1", name: "Прибытие", flags: { [MODULE]: { portal: "far", arrive: true } }, behaviors: [] });
    const moved: string[][] = [];
    arrive.teleportTokens = async (tokens: { id: string }[]) => { moved.push(tokens.map((t) => t.id)); return tokens; };
    (globalThis as any).fromUuid = async (uuid: string) => (uuid === arrive.uuid ? arrive : null);
    const hero = w.token("hero"), friend = w.token("friend", 100, 0);
    hero.actor.hasPlayerOwner = true;
    friend.actor.hasPlayerOwner = true;
    w.scene.tokens.push(hero, friend);
    // В регионе — только id ключа; название ГМ-клиент берёт из тайной сводки кампании.
    const T = { portal: "tunnel", mode: "", ask: false, lock: { key: "tunnel-key", dc: 0, skill: "" }, destination: arrive.uuid };
    const keys = async () => ({ "tunnel-key": "Ключ на кожаном шнурке" });
    return { w, region, arrive, moved, hero, friend, T, keys };
  }

  it("ключ кампании узнаётся по названию предмета; пустой режим — идёт вся группа", async () => {
    const { w, region, moved, hero, friend, T, keys } = portalWorld();
    const locked = await travel(w.scene, region, T, { token: hero, user: w.self, keys });
    expect(locked).toMatchObject({ ok: false, reason: "locked" });
    // Игроку — «заперто» без названия ключа; название — отдельным сообщением только ГМу.
    const [toPlayer, toGM] = w.log.messages.slice(-2);
    expect(toPlayer.content).toContain("нужен ключ");
    expect(toPlayer.content).not.toContain("Ключ на кожаном шнурке");
    expect(toGM.content).toContain("Ключ на кожаном шнурке");
    expect(toGM.whisper).toEqual(["gm"]);
    friend.actor.items.push({ name: "ключ на кожаном шнурке ", system: {} });
    expect(hasKey([hero, friend], { key: "tunnel-key", name: "Ключ на кожаном шнурке" })).toBe(true);
    expect(hasKey([hero, friend], T.lock)).toBe(false);
    expect(hasKey([hero], { key: "tunnel-key" })).toBe(false);
    hero.actor.items.push({ name: "Отмычка", system: { identifier: "tunnel-key" } });
    expect(hasKey([hero], { key: "tunnel-key" })).toBe(true);
    // Ключ узнан по identifier: в общее сообщение идёт имя предмета, а не название ключа из кампании.
    friend.actor.items.pop();
    const ok = await travel(w.scene, region, T, { token: hero, user: w.self, keys });
    expect(ok.ok).toBe(true);
    expect(w.log.messages.at(-1)!.content).toContain("Отмычка");
    expect(w.log.messages.at(-1)!.content).not.toContain("Ключ на кожаном шнурке");
    expect(moved).toEqual([["hero", "friend"]]);
    expect(w.gameState()!.portals.tunnel).toEqual({ unlocked: true });
    // «По одному» — только когда так задано.
    await travel(w.scene, region, { ...T, mode: "token" }, { token: hero, user: w.self });
    expect(moved.at(-1)).toEqual(["hero"]);
  });

  it("перенос не удался — ответ с причиной и предупреждение ГМу, а не исключение", async () => {
    const { w, region, arrive, hero, T } = portalWorld();
    const warned: string[] = [];
    (globalThis as any).ui.notifications.warn = (m: string) => { warned.push(m); };
    arrive.teleportTokens = async () => { throw new Error("нет свободного места"); };
    const r = await travel(w.scene, region, { ...T, lock: null }, { token: hero, user: w.self });
    expect(r).toEqual({ ok: false, reason: "failed" });
    expect(warned.join()).toContain("нет свободного места");
  });

  it("замок связи: ключ кампании запирает сторону без замка; названия ключа в данных региона нет", () => {
    const key = { id: "tunnel-key", name: "Ключ на кожаном шнурке" };
    expect(lockWith(null, key)).toEqual({ key: "tunnel-key", dc: 0, skill: "" });
    expect(lockWith({ key: "tunnel-key", dc: 15, skill: "slt" }, key)).toEqual({ key: "tunnel-key", dc: 15, skill: "slt" });
    // На карте свой ключ — он и остаётся.
    expect(lockWith({ key: "other", dc: 0, skill: "" }, key)).toEqual({ key: "other", dc: 0, skill: "" });
    expect(lockWith({ key: "x" }, null)).toEqual({ key: "x" });
  });

  it("слоты: клетки за краем сетки проходимости не занимаются", () => {
    const walk = "..#\n...";
    const cells = slotCells({ at: [0.5, 0.5] }, walk, new Set(["1,0"]), 9);
    expect(cells.every(([x, y]: number[]) => x >= 0 && y >= 0 && x < 3 && y < 2)).toBe(true);
    expect(cells).not.toContainEqual([1, 0]);
    expect(cells).not.toContainEqual([2, 0]);
    expect(cells).toHaveLength(4);
  });
});

describe("связывание кампании", () => {
  it("переход получает регион прибытия другой сцены, режим и id связи; в одну сторону — без обратной", async () => {
    const a = fakeWorld();
    const village = a.scene;
    const toCellar = a.addRegion({ _id: "vc", name: "В погреб", flags: { [MODULE]: { portal: "cellar" } }, behaviors: [{ _id: "pb", type: `${MODULE}.portal`, system: {} }] });
    const fromCellarArrive = a.addRegion({ _id: "va", name: "Прибытие", flags: { [MODULE]: { portal: "cellar", arrive: true } }, behaviors: [] });
    const b = fakeWorld();
    const cellar = b.scene;
    Object.assign(cellar, { id: "s2", uuid: "Scene.s2" });
    b.flags[MODULE].mapId = "cellar";
    a.flags[MODULE].mapId = "village";
    const up = b.addRegion({ _id: "cu", name: "Наверх", flags: { [MODULE]: { portal: "up" } }, behaviors: [{ _id: "pb2", type: `${MODULE}.portal`, system: {} }] });
    const upArrive = b.addRegion({ _id: "ca", name: "Прибытие", flags: { [MODULE]: { portal: "up", arrive: true } }, behaviors: [] });
    upArrive.parent = cellar;
    fromCellarArrive.parent = village;
    const scenes = [village, cellar];
    const settings = new Map<string, unknown>();
    Object.assign((globalThis as any).game, {
      scenes: Object.assign(scenes, { get: (id: string) => scenes.find((s) => s.id === id) }),
      settings: { get: (_m: string, k: string) => settings.get(k) ?? "", set: async (_m: string, k: string, v: unknown) => { settings.set(k, v); } }
    });
    const files: Record<string, unknown> = {
      "assets/maps/campaign--demo/campaign-brief.json": {
        campaign: "demo", maps: [{ id: "village" }, { id: "cellar" }],
        links: [{ id: "to-cellar", from: "village/main/cellar", to: "cellar/main/up", mode: "token", oneWay: false }]
      },
      "assets/maps/campaign--demo/gm-0123456789abcdef01234567/manifest.json": { campaign: true, journal: "campaign-journal.json" },
      "assets/maps/campaign--demo/gm-0123456789abcdef01234567/campaign-brief.secret.json": {
        hiddenLinks: [{ id: "chute", from: "cellar/main/up", to: "village/main/cellar", mode: "party", oneWay: true }],
        keys: [{ id: "cellar-key", name: "Ржавый ключ", opens: ["to-cellar"] }]
      }
    };
    (globalThis as any).fetch = async (url: string) => {
      const path = url.split("?")[0];
      return path in files ? { ok: true, json: async () => structuredClone(files[path]) } : { ok: false, status: 404 };
    };
    (globalThis as any).foundry.applications = { apps: { FilePicker: { implementation: { browse: async (_s: string, dir: string) => ({ dirs: dir === "assets/maps/campaign--demo" ? ["assets/maps/campaign--demo/gm-0123456789abcdef01234567"] : [] }) } } } };
    const r = await linkCampaign("demo");
    expect(r.missing).toEqual([]);
    expect(r.linked).toBe(3);
    expect(settings.get("campaign")).toBe("demo");
    // Последней записана тайная связь «chute» в одну сторону: из погреба в деревню.
    expect(up.behaviors[0].system).toMatchObject({ destination: fromCellarArrive.uuid, link: "chute", mode: "party", scene: "s" });
    expect(toCellar.behaviors[0].system).toMatchObject({ destination: upArrive.uuid, link: "to-cellar", mode: "token", scene: "s2" });
    // Ключ, открывающий связь, запирает обе её стороны. Название ключа в регион не пишется (сцену читают игроки):
    // его знает только ГМ-клиент из тайной сводки.
    expect(toCellar.behaviors[0].system.lock).toEqual({ key: "cellar-key", dc: 0, skill: "" });
    expect(up.behaviors[0].system.lock).toMatchObject({ key: "cellar-key" });
    expect(JSON.stringify([toCellar.behaviors, up.behaviors])).not.toContain("Ржавый ключ");
    // Название, оставшееся в регионе от прежней сборки, при связывании стирается.
    toCellar.behaviors[0].system.lock.name = "Ржавый ключ";
    await linkCampaign("demo");
    expect(toCellar.behaviors[0].system.lock.name).toBe("");
    expect(await keyNames()).toEqual({ "cellar-key": "Ржавый ключ" });
    (globalThis as any).game.user.isGM = false;
    forgetKeys();
    expect(await keyNames()).toEqual({});
    (globalThis as any).game.user.isGM = true;
    // Связи одной карты (после её импорта): чужая карта ничего не трогает и не ругается.
    expect(await linkCampaign("demo", { only: "elsewhere", quiet: true })).toEqual({ linked: 0, missing: [] });
    expect((await linkCampaign("demo", { only: "cellar" })).linked).toBe(3);

    // Импорт кампании: карты без сцены импортируются, журнал заготовок заданий — только при journal: world.
    const imported: string[] = [];
    const journals: string[] = [];
    const listMaps = async () => [{ manifest: { id: "village", buildHash: "a" }, scene: null, dir: "assets/maps/village" }];
    const importMap = async (dir: string) => { imported.push(dir); };
    const importJournal = async (dir: string, m: { journal: string }) => { journals.push(`${dir}/${m.journal}`); };
    settings.set("journal", "world");
    const full = await importCampaign("demo", { listMaps, importMap, importJournal });
    expect(full).toMatchObject({ ok: true, imported: 1, journal: true });
    expect(full.missing).toContain("cellar");
    expect(imported).toEqual(["assets/maps/village"]);
    expect(journals).toEqual(["assets/maps/campaign--demo/gm-0123456789abcdef01234567/campaign-journal.json"]);
    settings.set("journal", "none");
    expect((await importCampaign("demo", { listMaps, importMap, importJournal })).journal).toBe(false);
    expect(journals).toHaveLength(1);
  });
});
