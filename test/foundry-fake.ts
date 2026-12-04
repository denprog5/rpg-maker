// Заглушки клиента Foundry 14 и dnd5e для логики моста: ровно то, чем пользуются поведения и эффекты.
const MODULE = "rpg-maker-bridge";

export interface FakeLog {
  messages: Record<string, any>[];
  damage: unknown[];
  statuses: string[];
  stopped: number;
  walls: Record<string, any>[];
  moved: unknown[];
  updates: [string, Record<string, any>[]][];
}

export class FakeCollection<T extends { id: string }> extends Map<string, T> {
  filter(fn: (d: T) => boolean) { return [...this.values()].filter(fn); }
  find(fn: (d: T) => boolean) { return [...this.values()].find(fn); }
  map<U>(fn: (d: T) => U) { return [...this.values()].map(fn); }
  some(fn: (d: T) => boolean) { return [...this.values()].some(fn); }
  get size() { return super.size; }
}

/** Документ с id, флагами и update. */
function fakeDoc(data: Record<string, any>, log: FakeLog, type: string) {
  const doc: Record<string, any> = {
    ...data,
    id: data._id ?? data.id,
    flags: data.flags ?? {},
    getFlag(scope: string, key: string) { return this.flags?.[scope]?.[key]; },
    async update(changes: Record<string, any>) { log.updates.push([type, [{ _id: this.id, ...changes }]]); Object.assign(this, changes); return this; },
    async delete() { return this; }
  };
  return doc;
}

export function fakeRegion(data: Record<string, any>, log: FakeLog) {
  const region = fakeDoc({ visibility: 0, ...data }, log, "Region");
  region.behaviors = (data.behaviors ?? []).map((b: Record<string, any>) => ({ id: b._id ?? b.id, type: b.type, system: structuredClone(b.system ?? {}), disabled: !!b.disabled, flags: b.flags ?? {} }));
  region.tokens = new Set();
  region.updateEmbeddedDocuments = async (_t: string, changes: Record<string, any>[]) => {
    log.updates.push(["RegionBehavior", changes]);
    for (const c of changes) { const b = region.behaviors.find((x: { id: string }) => x.id === c._id); if (b && c.disabled !== undefined) b.disabled = c.disabled; if (b && c.system) Object.assign(b.system, c.system); }
  };
  region.uuid = `Scene.s.Region.${region.id}`;
  return region;
}

export interface WorldOptions { save?: number; dice?: number; passive?: number; wallX?: number; ac?: number }

/** Мир: сцена с флагами, стенами, регионами, тайлами, светом; глобальные game, CONFIG, ChatMessage, Roll. */
export function fakeWorld({ save = 8, dice = 5, passive = 10, wallX = Infinity }: WorldOptions = {}) {
  const log: FakeLog = { messages: [], damage: [], statuses: [], stopped: 0, walls: [], moved: [], updates: [] };
  const flags: Record<string, Record<string, unknown>> = { [MODULE]: { mapId: "m" }, world: {} };
  const collections: Record<string, FakeCollection<any>> = {
    Wall: new FakeCollection(), Region: new FakeCollection(), Tile: new FakeCollection(), AmbientLight: new FakeCollection(), AmbientSound: new FakeCollection()
  };
  const scene: Record<string, any> = {
    id: "s", uuid: "Scene.s", name: "Сцена", grid: { size: 100 }, dimensions: { width: 2200, height: 1000 }, flags, weather: "",
    levels: new Map(),
    getFlag: (s: string, k: string) => flags[s]?.[k],
    setFlag: async (s: string, k: string, v: unknown) => { (flags[s] ??= {})[k] = structuredClone(v); },
    unsetFlag: async (s: string, k: string) => { delete flags[s]?.[k]; },
    async update(changes: Record<string, any>) { log.updates.push(["Scene", [changes]]); const { flags: f, ...rest } = changes; Object.assign(this, rest); for (const [k, v] of Object.entries(f ?? {})) flags[k] = { ...(flags[k] ?? {}), ...(v as object) }; },
    getEmbeddedCollection: (type: string) => collections[type],
    walls: collections.Wall, regions: collections.Region, tiles: collections.Tile, lights: collections.AmbientLight, sounds: collections.AmbientSound,
    tokens: Object.assign([] as Record<string, any>[], { get(id: string) { return (this as unknown as Record<string, any>[]).find((t) => t.id === id); } }),
    async updateEmbeddedDocuments(type: string, data: Record<string, any>[]) {
      log.updates.push([type, data]);
      if (type === "Wall") log.walls.push(...data);
      for (const d of data) { const doc = collections[type]?.get(d._id); if (doc) Object.assign(doc, d); }
      return data;
    },
    async createEmbeddedDocuments(type: string, data: Record<string, any>[]) {
      const out = data.map((d) => { const id = d._id ?? `new${collections[type].size}`.padEnd(16, "0"); const doc = type === "Region" ? fakeRegion({ ...d, _id: id }, log) : fakeDoc({ ...d, _id: id }, log, type); doc.parent = scene; collections[type].set(id, doc); return doc; });
      return out;
    }
  };
  const addWall = (id: string, data: Record<string, any> = {}) => { const w = fakeDoc({ _id: id, door: 1, ds: 0, ...data }, log, "Wall"); collections.Wall.set(id, w); return w; };
  const addRegion = (data: Record<string, any>) => { const r = fakeRegion(data, log); r.parent = scene; collections.Region.set(r.id, r); return r; };
  const addDoc = (type: string, data: Record<string, any>) => { const d = fakeDoc(data, log, type); collections[type].set(d.id, d); return d; };
  const token = (name: string, x = 0, y = 0, { ac = 12, pp = passive } = {}) => {
    const hp = { value: 30 };
    const doc: Record<string, any> = {
      id: name, name, x, y, width: 1, height: 1, parent: scene,
      actor: {
        system: { attributes: { hp, ac: { value: ac } }, skills: { prc: { passive: pp } } },
        items: [] as Record<string, any>[],
        rollSavingThrow: async () => [{ total: save }],
        rollSkill: async () => [{ total: dice }],
        applyDamage: async (d: { value: number }[]) => { log.damage.push([name, d]); hp.value -= d.reduce((s, v) => s + v.value, 0); },
        toggleStatusEffect: async (id: string) => { log.statuses.push(id); },
        testUserPermission: () => true
      },
      stopMovement: () => { log.stopped++; },
      testUserPermission: () => true,
      update: async (u: Record<string, number>) => { Object.assign(doc, u); log.moved.push([name, u]); }
    };
    return doc;
  };
  const self = { isSelf: true, isGM: true, id: "gm" };
  Object.assign(globalThis, {
    window: globalThis,
    game: {
      user: self, users: Object.assign([self], { activeGM: self, get: () => self }), i18n: { localize: (s: string) => `«${s}»` },
      scenes: Object.assign([scene], { get: () => scene, find: (fn: (s: unknown) => boolean) => [scene].find(fn) }),
      settings: { get: () => 0 }, modules: new Map(), actors: []
    },
    canvas: { scene },
    ui: { notifications: { info: () => {}, warn: () => {}, error: () => {} } },
    foundry: { utils: { deepClone: structuredClone, escapeHTML: (s: string) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;"), randomID: () => "abcdef" } },
    CONST: { REGION_VISIBILITY: { ALWAYS: 2 } },
    CONFIG: {
      statusEffects: [{ id: "prone", name: "Сбит с ног" }, { id: "poisoned", name: "Отравлен" }],
      Canvas: { polygonBackends: { move: { testCollision: (a: { x: number }, b: { x: number }) => Math.min(a.x, b.x) < wallX && Math.max(a.x, b.x) > wallX } } }
    },
    Hooks: { call: () => true, callAll: () => {} },
    ChatMessage: { create: async (m: Record<string, any>) => { log.messages.push(m); return m; } },
    Roll: class { total = dice; constructor(public formula: string) {} async evaluate() { return this; } }
  });
  const event = (tok: Record<string, any>, data: Record<string, unknown> = {}) => ({ user: self, data: { token: tok, ...data } });
  const gameState = () => flags[MODULE].game as Record<string, any> | undefined;
  return { log, scene, flags, token, event, addWall, addRegion, addDoc, gameState, self };
}
