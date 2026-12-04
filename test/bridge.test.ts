// Модуль-мост на заглушках Foundry API: логика создания, обновления и проверки маршрута.
import { beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error — модуль Foundry без типов
import { checkRoute, importMap, listMaps } from "../foundry-module/rpg-maker-bridge/scripts/bridge.mjs";

const MODULE = "rpg-maker-bridge";
type Doc = { id: string; data: any; getFlag: (scope: string, key: string) => unknown };
const doc = (data: any): Doc & { behaviors?: any[] } => ({
  id: data._id, data, getFlag: (s, k) => data.flags?.[s]?.[k],
  behaviors: data.behaviors?.map((b: any) => ({ id: b._id, type: b.type, system: b.system }))
});

class FakeCollection extends Map<string, Doc> {
  filter(fn: (d: Doc) => boolean) { return [...this.values()].filter(fn); }
}

class FakeScene {
  data: any;
  embedded: Record<string, FakeCollection> = {};
  calls: string[] = [];
  constructor(data: any) {
    this.data = data;
    for (const [type, key] of [["Level", "levels"], ["Wall", "walls"], ["AmbientLight", "lights"], ["Region", "regions"], ["Note", "notes"], ["Tile", "tiles"], ["AmbientSound", "sounds"]]) {
      this.embedded[type] = new FakeCollection((data[key] ?? []).map((d: any) => [d._id, doc(d)]));
    }
  }
  get name() { return this.data.name; }
  get flags() { return this.data.flags; }
  getFlag(s: string, k: string) { return this.data.flags?.[s]?.[k]; }
  async unsetFlag(s: string, k: string) { this.calls.push(`unset:${k}`); delete this.data.flags?.[s]?.[k]; }
  getEmbeddedCollection(type: string) { return this.embedded[type]; }
  async update(changes: any) {
    this.calls.push(`update:${Object.keys(changes).sort().join(",")}`);
    // Как в Foundry: флаги сливаются по областям, а не заменяются.
    const { flags, ...rest } = changes;
    Object.assign(this.data, rest);
    for (const [scope, value] of Object.entries(flags ?? {})) this.data.flags[scope] = { ...(this.data.flags[scope] ?? {}), ...(value as object) };
  }
  async deleteEmbeddedDocuments(type: string, ids: string[]) { this.calls.push(`delete:${type}:${ids.length}`); ids.forEach((id) => this.embedded[type].delete(id)); }
  async updateEmbeddedDocuments(type: string, docs: any[], op: any) {
    this.calls.push(`update:${type}:${docs.length}:${op.recursive}`);
    for (const d of docs) Object.assign(this.embedded[type].get(d._id)!.data, d);
  }
  async createEmbeddedDocuments(type: string, docs: any[], op: any) {
    this.calls.push(`create:${type}:${docs.length}:${op.keepId}`);
    for (const d of docs) this.embedded[type].set(d._id, doc(structuredClone(d)));
  }
}

const sceneJson = (walls: any[]) => ({
  name: "Карта", active: false, navigation: true, initial: null, width: 1000, height: 1000, _stats: { coreVersion: "14" },
  levels: [{ _id: "defaultLevel0000", name: "Этаж", background: { src: "bg.webp" } }],
  walls, lights: [], regions: [], notes: [],
  flags: { [MODULE]: { mapId: "m1", buildHash: "h2", managed: true, routes: [] } }
});
const managed = (id: string, extra: any = {}) => ({ _id: id, c: [0, 0, 100, 0], flags: { [MODULE]: { managed: true } }, ...extra });

let scenes: FakeScene[];
let served: any;
let created: any[];
beforeEach(() => {
  scenes = [];
  created = [];
  const g = globalThis as any;
  g.foundry = { utils: { deepClone: structuredClone } };
  g.game = { scenes: { find: (fn: (s: FakeScene) => boolean) => scenes.find(fn) } };
  g.ui = { notifications: { info: () => {}, warn: () => {}, error: () => {} } };
  g.canvas = { ready: false };
  g.fetch = async () => ({ ok: true, json: async () => structuredClone(served) });
  g.Scene = { implementation: { create: async (data: any, op: any) => { created.push({ data, op }); const s = new FakeScene(data); scenes.push(s); return s; } } };
});

describe("модуль-мост", () => {
  it("создаёт сцену с сохранением id вложенных документов", async () => {
    served = sceneJson([managed("wallA0000000000A")]);
    const res = await importMap("assets/maps/m1", { id: "m1", scene: "scene.json" });
    expect(res.created).toBe(true);
    expect(created[0].op.keepEmbeddedIds).toBe(true);
  });

  it("обновляет на месте: удаляет устаревшие свои стены, не трогает ручные и этажи, сохраняет состояние дверей", async () => {
    const existing = new FakeScene({
      ...sceneJson([
        managed("wallOld000000000"),
        managed("doorA00000000000", { door: 1, ds: 2 }),
        { _id: "gmWall0000000000", c: [1, 1, 2, 2], flags: {} }
      ]),
      name: "Переименовано ГМом",
      levels: [{ _id: "defaultLevel0000" }, { _id: "gmLevel000000000" }]
    });
    existing.data.flags[MODULE].mapId = "m1";
    scenes.push(existing);
    served = sceneJson([managed("doorA00000000000", { door: 1, ds: 0 }), managed("wallNew000000000")]);
    const res = await importMap("assets/maps/m1", { id: "m1", scene: "scene.json" });
    expect(res.created).toBe(false);
    const walls = existing.embedded.Wall;
    expect([...walls.keys()].sort()).toEqual(["doorA00000000000", "gmWall0000000000", "wallNew000000000"]);
    expect(walls.get("doorA00000000000")!.data.ds).toBe(2);
    expect(existing.embedded.Level.has("gmLevel000000000")).toBe(true);
    expect(existing.data.name).toBe("Переименовано ГМом");
    const baseUpdate = existing.calls.find((c) => c.startsWith("update:") && !c.includes(":Wall") && !c.includes(":Level"))!;
    expect(baseUpdate).not.toMatch(/_stats|name|levels|walls/);
    expect(existing.calls).toContain("create:Wall:1:true");
    expect(existing.calls).toContain("delete:Wall:1");
  });

  it("регионы под DAS пересоздаются, склад контейнера и лут сохраняются, игра сохраняется, а сброс — только по просьбе", async () => {
    const g = globalThis as any;
    g.game.modules = new Map([["darsh-loot", { active: true }]]);
    const region = (id: string, engine: string | undefined, behaviors: any[] = []) =>
      ({ _id: id, behaviors, flags: { [MODULE]: { managed: true, ...(engine ? { engine } : {}) } } });
    const chest = (system: any) => [{ _id: "chestB0000000000", type: "darsh-loot.container", system }];
    const existing = new FakeScene({
      ...sceneJson([managed("secretDoor000000", { door: 2, ds: 1 }), managed("plainDoor0000000", { door: 1, ds: 1 })]),
      regions: [region("chest00000000000", "das", chest({ label: "Сундук", actor: "Actor.store", rolled: true })), region("handMade00000000", undefined)]
    });
    existing.data.regions[1].flags = {};
    existing.data.flags.world = { "rpgm-trap-pit": { off: true }, other: 1 };
    scenes.push(existing);
    served = {
      ...sceneJson([managed("secretDoor000000", { door: 2, ds: 0 }), managed("plainDoor0000000", { door: 1, ds: 0 })]),
      regions: [region("chest00000000000", "das", chest({ label: "Сундук" })), region("coreTrap00000000", "core"), region("dasTrap000000000", "das"), region("plate00000000000", undefined)]
    };
    await importMap("assets/maps/m1", { id: "m1", scene: "scene.json" });
    const regions = existing.embedded.Region;
    expect([...regions.keys()].sort()).toEqual(["chest00000000000", "dasTrap000000000", "handMade00000000", "plate00000000000"]);
    expect(regions.get("chest00000000000")!.data.behaviors[0].system).toEqual({ label: "Сундук", actor: "Actor.store", rolled: true });
    // Обновление карты не стирает игру: флаги состояния на месте.
    expect(existing.calls.filter((c) => c.startsWith("unset:"))).toEqual([]);
    await importMap("assets/maps/m1", { id: "m1", scene: "scene.json" }, { reset: true });
    expect(existing.calls.filter((c) => c.startsWith("unset:"))).toEqual(["unset:rpgm-trap-pit"]);
    expect(existing.embedded.Wall.get("secretDoor000000")!.data.ds).toBe(0);
    expect(existing.embedded.Wall.get("plainDoor0000000")!.data.ds).toBe(1);
  });

  it("без DAS остаются запасные скрипты ядра", async () => {
    (globalThis as any).game.modules = new Map();
    served = { ...sceneJson([]), regions: [{ _id: "coreTrap00000000", flags: { [MODULE]: { engine: "core" } } }, { _id: "dasTrap000000000", flags: { [MODULE]: { engine: "das" } } }] };
    await importMap("assets/maps/m1", { id: "m1", scene: "scene.json" });
    // Регионы создаются вторым шагом: им нужен UUID сцены для ссылок «@REGION:…».
    expect(created[0].data.regions).toEqual([]);
    expect([...scenes[0].embedded.Region.keys()]).toEqual(["coreTrap00000000"]);
  });

  it("без модуля (макрос) поведения моста отбрасываются, а поведения чужого движка — по пометке engine", async () => {
    const { forEngine } = await import("../foundry-module/rpg-maker-bridge/scripts/bridge.mjs" as string);
    const regions = [{
      _id: "r", flags: {}, behaviors: [
        { _id: "a", type: "rpg-maker-bridge.plate" },
        { _id: "b", type: "darsh-loot.mechanism", flags: { [MODULE]: { engine: "das" } } },
        { _id: "c", type: "displayScrollingText" }
      ]
    }];
    expect(forEngine(regions, { das: false, bridge: false })[0].behaviors.map((b: any) => b._id)).toEqual(["c"]);
    expect(forEngine(regions, { das: true, bridge: true })[0].behaviors.map((b: any) => b._id)).toEqual(["a", "b", "c"]);
    expect(forEngine(regions, { das: false, bridge: true })[0].behaviors.map((b: any) => b._id)).toEqual(["a", "c"]);
  });

  it("ссылки сборки на регионы становятся UUID этой сцены", async () => {
    const { resolveRefs } = await import("../foundry-module/rpg-maker-bridge/scripts/bridge.mjs" as string);
    const scene = { uuid: "Scene.abc" };
    const out = resolveRefs({ a: "@REGION:aaaaaaaaaaaaaaaa", b: ["@BEHAVIOR:aaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbb"], c: "@REGION:short", d: 1 }, scene);
    expect(out).toEqual({ a: "Scene.abc.Region.aaaaaaaaaaaaaaaa", b: ["Scene.abc.Region.aaaaaaaaaaaaaaaa.RegionBehavior.bbbbbbbbbbbbbbbb"], c: "@REGION:short", d: 1 });
  });

  it("находит сцену в скрытой папке ГМа, а старую раскладку — рядом с фонами", async () => {
    const g = globalThis as any;
    const files: Record<string, unknown> = {
      "assets/maps/new/manifest.json": { id: "new", name: "Новая", private: true },
      "assets/maps/new/gm-0a/manifest.json": { id: "new", name: "Новая", scene: "scene.json", builtAt: "2026-01-01" },
      "assets/maps/new/gm-ff/manifest.json": { id: "new", name: "Новая", scene: "scene.json", builtAt: "2026-02-01" },
      "assets/maps/old/manifest.json": { id: "old", name: "Старая", scene: "scene.json" }
    };
    g.fetch = async (url: string) => {
      const data = files[url.replace(/\?t=\d+$/, "")];
      return { ok: data !== undefined, status: data ? 200 : 404, json: async () => structuredClone(data) };
    };
    g.FilePicker = { browse: async (_src: string, path: string) => ({
      dirs: path === "assets/maps" ? ["assets/maps/new", "assets/maps/old"] : path === "assets/maps/new" ? ["assets/maps/new/gm-0a", "assets/maps/new/gm-ff"] : []
    }) };
    const maps = await listMaps();
    expect(maps.map((m: { dir: string }) => m.dir)).toEqual(["assets/maps/new/gm-ff", "assets/maps/old"]);
  });

  it("проверка маршрута: двери не считаются препятствием, стены — да", () => {
    const g = globalThis as any;
    const scene = {
      id: "s1", grid: { size: 100 }, levels: { get: () => "L" },
      getFlag: () => [{ level: "defaultLevel0000", width: 3, points: [[150, 150], [950, 150]] }]
    };
    let hit: any[] = [];
    g.canvas = { scene: { id: "s1" }, level: "L" };
    g.CONFIG = { Canvas: { polygonBackends: { move: { testCollision: () => hit } } } };
    expect(checkRoute(scene)).toMatchObject({ ok: true, routes: 1, doors: 0 });
    hit = [{ x: 500, y: 150, edges: [{ object: { document: { id: "d1", door: 1 } } }] }];
    expect(checkRoute(scene)).toMatchObject({ ok: true, doors: 1 });
    hit = [{ x: 500, y: 150, edges: [{ object: { document: { id: "w1", door: 0 } } }] }];
    const bad = checkRoute(scene);
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]).toContain("w1");
  });
});
