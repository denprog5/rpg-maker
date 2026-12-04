// Мост 2.x: механизмы и каскады, состояния карты, хуки, восстановление после обновления, связывание кампании, API без исключений.
import { describe, expect, it } from "vitest";
// @ts-expect-error — модуль Foundry без типов
import { reapplyGame, setMechanism, setState } from "../foundry-module/rpg-maker-bridge/scripts/effects.mjs";
// @ts-expect-error — модуль Foundry без типов
import { buildApi, importCampaign, linkCampaign } from "../foundry-module/rpg-maker-bridge/scripts/api.mjs";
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
    expect(ok.ok).toBe(true);
    expect(api.capabilities().hooks).toContain("rpgMakerBridge.mechanismChanged");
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
        hiddenLinks: [{ id: "chute", from: "cellar/main/up", to: "village/main/cellar", mode: "party", oneWay: true }]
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
