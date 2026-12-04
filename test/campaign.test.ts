// Кампания: проверки L1–L3, K1, W1, S3, сводка без утечек и граф — на синтетических картах без диска.
import { describe, expect, it } from "vitest";
import { campaignBrief, campaignGraphHtml, campaignSecrets, castSlots, checkCampaign, endOf, placeOf, questJournal, reachable, reachableWithKeys, type Campaign } from "../src/campaign/campaign.ts";
import { drawQuestMarker } from "../src/campaign/markers.ts";
import { CampaignSpec } from "../src/campaign/schema.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { validateMap } from "../src/validate/validate.ts";
import { IssueList } from "../src/validate/issues.ts";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();

/** Карта «две комнаты» с точками перехода: id → [вход, прибытие]. */
function mapWith(id: string, portals: Record<string, { enter: number[]; arrive: number[]; lock?: { key: string } }>, extra: (s: Record<string, any>) => void = () => {}) {
  const spec = twoRooms((s) => {
    s.id = id;
    s.levels[0].portals = Object.entries(portals).map(([pid, p]) => ({ id: pid, name: pid, ...p }));
    extra(s);
  });
  const map = resolveMap(spec, pack);
  const report = validateMap(map);
  return { id, path: `${id}/map.yaml`, map, report };
}

const VILLAGE = mapWith("village", { gate: { enter: [0, 3, 1, 3], arrive: [1, 3, 3, 3] }, cellar: { enter: [20, 3, 1, 3], arrive: [16, 3, 3, 3] } }, (s) => {
  s.levels[0].slots = [
    { id: "elder", kind: "inhabitant", role: "quest-giver", at: [5.5, 6.5] },
    { id: "board", kind: "board", area: "west" }
  ];
  // Стол в комнате запада: метка комнаты не должна встать на него.
  s.levels[0].props = [{ id: "desk", asset: "table", at: [3, 4] }];
});
const CELLAR = mapWith("cellar", { up: { enter: [0, 3, 1, 3], arrive: [1, 3, 3, 3] }, tunnel: { enter: [20, 3, 1, 3], arrive: [16, 3, 3, 3], lock: { key: "iron-key" } } });
const CAVE = mapWith("cave", { mouth: { enter: [0, 3, 1, 3], arrive: [1, 3, 3, 3] } }, (s) => {
  // Восточная комната — за потайной дверью: метка задания не должна её выдать.
  s.levels[0].openings = [{ id: "door", a: [14, 3], b: [14, 6], kind: "secret" }];
  delete s.exit;
  s.levels[0].slots = [{ id: "captive", kind: "inhabitant", role: "prisoner", at: [18.5, 4.5] }];
});

function campaign(over: (s: Record<string, any>) => void = () => {}): Campaign {
  const raw: Record<string, any> = {
    id: "demo", name: "Демо",
    party: { size: [3, 5], levels: [1, 3] },
    start: { site: "village", portal: "gate" },
    sites: [
      { id: "village", kind: "settlement", map: "village" },
      { id: "cellar", kind: "building", map: "cellar", parent: "village" },
      { id: "cave", kind: "cave", map: "cave", notes: "Огр влюблён в мельничиху и боится воды" }
    ],
    links: [
      { id: "to-cellar", a: { map: "village", portal: "cellar" }, b: { map: "cellar", portal: "up" }, mode: "token" },
      { id: "tunnel", a: { map: "cellar", portal: "tunnel" }, b: { map: "cave", portal: "mouth" } }
    ],
    keys: [{ id: "iron-key", name: "Железный ключ", opens: ["cellar/main/tunnel"], placed: { mode: "open", at: "village/main" } }],
    hooks: { premise: "Мельничиха пропала три ночи назад", truths: ["Огр не похищал её — она ушла сама"] }
  };
  over(raw);
  const spec = CampaignSpec.parse(raw);
  const maps = new Map([VILLAGE, CELLAR, CAVE].filter((m) => spec.sites.some((s) => s.map === m.id)).map((m) => [m.id, m]));
  return { spec, dir: ".", path: "campaign.yaml", maps, missing: [], issues: new IssueList() };
}

const rules = (c: Campaign, severity = "error") => c.issues.items.filter((i) => i.severity === severity).map((i) => i.rule);

describe("кампания: проверки", () => {
  it("исходная кампания чистая", () => {
    const c = campaign();
    checkCampaign(c);
    expect(c.issues.errors).toEqual([]);
    // Выход gate деревни не связан: только предупреждение, не ошибка.
    expect(c.issues.items.some((i) => i.rule === "L1" && i.message.includes("gate"))).toBe(false);
  });

  it("конец связи находит этаж и точку перехода", () => {
    const c = campaign();
    expect(endOf(c, { map: "cellar", portal: "tunnel" }).addr).toBe("cellar/main/tunnel");
    expect(endOf(c, { map: "cellar", portal: "nope" }).spec).toBeUndefined();
  });

  it("L1: точки перехода нет на карте", () => {
    const c = campaign((s) => { s.links[1].b.portal = "back-door"; });
    checkCampaign(c);
    expect(c.issues.errors.some((i) => i.rule === "L1" && i.message.includes("back-door"))).toBe(true);
  });

  it("L2: клеток прибытия меньше, чем группа", () => {
    const c = campaign((s) => { s.party.size = [3, 12]; });
    checkCampaign(c);
    expect(rules(c)).toContain("L2");
  });

  it("L3: место без пути от старта", () => {
    const c = campaign((s) => { s.links = s.links.slice(0, 1); s.keys = []; });
    checkCampaign(c);
    expect(c.issues.errors.some((i) => i.rule === "L3" && i.message.includes("cave"))).toBe(true);
  });

  it("L3: связь в одну сторону в тупик", () => {
    const c = campaign((s) => { s.links[1].oneWay = true; });
    checkCampaign(c);
    expect(c.issues.errors.some((i) => i.rule === "L3" && i.message.includes("тупик"))).toBe(true);
  });

  it("K1: ключ за собственным замком", () => {
    const c = campaign((s) => { s.keys[0].placed.at = "cave/main"; });
    checkCampaign(c);
    expect(c.issues.errors.some((i) => i.rule === "K1" && i.message.includes("без самого ключа"))).toBe(true);
    expect(reachable(c, new Set(["iron-key"])).has("cave")).toBe(false);
    expect(reachable(c).has("cave")).toBe(true);
  });

  it("K1: два ключа лежат за замками друг друга", () => {
    const c = campaign((s) => {
      s.links[0].key = "brass-key";
      s.links[1] = { id: "tunnel", a: { map: "village", portal: "gate" }, b: { map: "cave", portal: "mouth" }, key: "iron-key" };
      s.keys = [
        { id: "iron-key", opens: ["tunnel"], placed: { mode: "open", at: "cellar/main" } },
        { id: "brass-key", opens: ["to-cellar"], placed: { mode: "open", at: "cave/main" } }
      ];
    });
    checkCampaign(c);
    // По одному каждый ключ достижим (если держать другой), вместе — тупик.
    expect(c.issues.errors.some((i) => i.message.includes("без самого ключа"))).toBe(false);
    expect(c.issues.errors.filter((i) => i.rule === "K1" && i.message.includes("заперто ключами")).map((i) => i.message.split(" ")[1]).sort()).toEqual(["cave", "cellar"]);
    expect([...reachableWithKeys(c)]).toEqual(["village"]);
  });

  it("K1: ключ открывает несуществующую точку", () => {
    const c = campaign((s) => { s.keys[0].opens = ["cellar/main/vault"]; });
    checkCampaign(c);
    expect(c.issues.errors.some((i) => i.rule === "K1" && i.message.includes("vault"))).toBe(true);
  });

  it("K1: связь требует неизвестного ключа", () => {
    const c = campaign((s) => { s.links[0].key = "gold-key"; });
    checkCampaign(c);
    expect(c.issues.errors.some((i) => i.rule === "K1" && i.message.includes("gold-key"))).toBe(true);
  });

  it("C1: повтор id и L1: нет карты", () => {
    const c = campaign((s) => { s.sites.push({ id: "cave", kind: "cave" }); });
    c.missing.push("mill");
    checkCampaign(c);
    expect(rules(c)).toContain("C1");
    expect(c.issues.errors.some((i) => i.rule === "L1" && i.message.includes("mill"))).toBe(true);
  });

  it("S3: в поселении нет ночлега и лавки", () => {
    const c = campaign();
    checkCampaign(c);
    expect(rules(c, "warn")).toContain("S3");
  });

  it("W1: место на глобальной карте, которой нет", () => {
    const c = campaign((s) => { s.sites[2].on = { overland: "village", hex: [1, 1] }; });
    checkCampaign(c);
    expect(c.issues.errors.some((i) => i.rule === "W1")).toBe(true);
  });
});

describe("кампания: сводка и граф", () => {
  it("тайное — только в тайной части, неоткрытые места скрыты", () => {
    const c = campaign((s) => { s.sites[2].discovered = false; });
    checkCampaign(c);
    const { open, secret } = campaignBrief(c, { village: "abc" });
    const text = JSON.stringify(open).toLowerCase();
    for (const s of campaignSecrets(c)) expect(text).not.toContain(s.toLowerCase());
    expect(open.sites.map((s) => s.id)).toEqual(["village", "cellar"]);
    expect(open.links.map((l) => l.id)).toEqual(["to-cellar"]);
    expect(secret.hiddenLinks.map((l) => l.id)).toEqual(["tunnel"]);
    expect(secret.hiddenSites[0].notes).toContain("мельничиху");
    expect(secret.keys[0]).toMatchObject({ id: "iron-key", opens: ["cellar/main/tunnel"] });
    expect(open.start.addr).toBe("village/main/gate");
    expect(open.maps.find((m) => m.id === "village")?.build).toBe("abc");
    // Карта неоткрытого места и её название — только у ГМа; мост импортирует её из тайной части.
    expect(open.maps.map((m) => m.id)).toEqual(["village", "cellar"]);
    expect(secret.hiddenMaps.map((m) => m.id)).toEqual(["cave"]);
    // Режим связи переходит в сводку: мост ставит его в поведение перехода.
    expect(open.links[0]).toMatchObject({ from: "village/main/cellar", to: "cellar/main/up", mode: "token" });
  });

  it("связь к скрытому переходу и связь, заданная id неоткрытого места, — тайные", () => {
    // Скрытый переход: о ходе из погреба игроки не знают, хотя оба места открыты.
    const c = campaign();
    c.maps.set("cellar", mapWith("cellar", { up: { enter: [0, 3, 1, 3], arrive: [1, 3, 3, 3] }, tunnel: { enter: [20, 3, 1, 3], arrive: [16, 3, 3, 3] } }, (s) => { s.levels[0].portals[1].hidden = true; }));
    const a = campaignBrief(c);
    expect(a.open.links.map((l) => l.id)).toEqual(["to-cellar"]);
    expect(a.secret.hiddenLinks.map((l) => l.id)).toEqual(["tunnel"]);
    expect(a.open.maps.map((m) => m.id)).toEqual(["village", "cellar", "cave"]);
    expect(JSON.stringify(a.open)).not.toContain("cellar/main/tunnel");
    // Конец связи задан id места, а не карты.
    const d = campaign((s) => {
      s.sites[2] = { id: "lair", name: "Логово у Чёрной воды", kind: "cave", map: "cave", discovered: false };
      s.links[1].b = { map: "lair", portal: "mouth" };
    });
    const b = campaignBrief(d);
    expect(b.open.links.map((l) => l.id)).toEqual(["to-cellar"]);
    expect(b.secret.hiddenLinks[0]).toMatchObject({ id: "tunnel", to: "cave/main/mouth" });
    expect(campaignSecrets(d)).toContain("Логово у Чёрной воды");
    expect(JSON.stringify(b.open)).not.toContain("Чёрной воды");
  });

  it("граф рисует все места и замок на связи с ключом", () => {
    const c = campaign();
    checkCampaign(c);
    const html = campaignGraphHtml(c);
    for (const id of ["village", "cellar", "cave"]) expect(html).toContain(id);
    expect(html).toContain("iron-key");
    expect(html).not.toContain("Огр влюблён");
  });
});

describe("кампания: заготовки заданий", () => {
  const quest = (over: Record<string, unknown> = {}) => ({
    id: "rescue", kind: "main", title: "Спасти мельничиху", giver: "village/main/elder",
    goals: [{ do: "get", what: "iron-key" }, { do: "escort", who: "cave/main/captive", to: "village/main/west" }],
    reward: "major", hint: "Староста просит тайно", ...over
  });
  const withQuests = (...quests: Record<string, unknown>[]) => campaign((s) => { s.hooks.quests = quests; s.keys[0].placed.at = "cellar/main"; });

  it("чистая заготовка: заказчик, цели и метки находятся", () => {
    const c = withQuests(quest(), { id: "side-job", title: "Доска: крысы в погребе", giver: "village/main/board", goals: [{ do: "reach", at: "cellar/main/east" }], after: ["rescue"] });
    checkCampaign(c);
    expect(c.issues.errors).toEqual([]);
    const { open, secret } = campaignBrief(c, {}, { main: "campaign--demo-quest-main.webp" });
    expect(open.markers).toEqual({ main: "campaign--demo-quest-main.webp" });
    // Задания — только в тайной части.
    expect(JSON.stringify(open)).not.toContain("мельничиху");
    for (const t of campaignSecrets(c)) expect(JSON.stringify(open).toLowerCase()).not.toContain(t.toLowerCase());
    const q = secret.quests[0];
    expect(q.giver).toMatchObject({ addr: "village/main/elder", kind: "slot", pin: [5.5, 6.5] });
    expect(q.goals[0].what).toMatchObject({ kind: "key", map: "cellar" });
    expect(q.turnIn).toMatchObject({ addr: "village/main/elder" });
  });

  it("цель в комнате за потайной дверью — метка у известного входа", () => {
    const c = withQuests(quest());
    const p = placeOf(c, "cave/main/captive")!;
    expect(p.room).toBe("cave/main/east");
    expect(p.concealed).toMatchObject({ until: ["cave/main/door"], fallback: { room: "cave/main/hall" } });
    expect(p.concealed!.fallback!.pin).toEqual([13.5, 4.5]);
    expect(placeOf(c, "village/main/west")!.concealed).toBeNull();
  });

  it("метка комнаты — на свободном полу, не на столе", () => {
    const c = withQuests(quest());
    const level = c.maps.get("village")!.map.levels[0];
    const [x, y] = placeOf(c, "village/main/west")!.pin!;
    expect(level.blocked[Math.floor(y) * level.cols + Math.floor(x)]).toBe(0);
    expect(level.areaAt[Math.floor(y) * level.cols + Math.floor(x)]).toBe(level.areas.findIndex((a) => a.spec.id === "west"));
  });

  it("Q1: заказчика и цели нет, after ссылается в никуда и по кругу", () => {
    const c = withQuests(quest({ giver: "village/main/nobody", goals: [{ do: "reach", at: "cave/main/vault" }], after: ["ghost"] }), { id: "a", title: "А", after: ["b"] }, { id: "b", title: "Б", after: ["a"] });
    checkCampaign(c);
    const q1 = c.issues.errors.filter((i) => i.rule === "Q1").map((i) => i.message).join(" | ");
    expect(q1).toContain("nobody");
    expect(q1).toContain("vault");
    expect(q1).toContain("ghost");
    expect(q1).toContain("само себя");
  });

  it("Q2: главное без целей; цель за замком, ключ от которого за тем же замком", () => {
    const empty = withQuests(quest({ goals: [] }));
    checkCampaign(empty);
    expect(empty.issues.errors.some((i) => i.rule === "Q2" && i.message.includes("нет ни одной"))).toBe(true);
    const locked = campaign((s) => { s.hooks.quests = [quest()]; s.keys[0].placed.at = "cave/main"; });
    checkCampaign(locked);
    expect(reachableWithKeys(locked).has("cave")).toBe(false);
    expect(locked.issues.errors.some((i) => i.rule === "Q2" && i.message.includes("captive"))).toBe(true);
    // С ключом в погребе пещера достижима.
    expect(reachableWithKeys(withQuests(quest())).has("cave")).toBe(true);
  });

  it("журнал ГМа: одна страница заготовок; без заданий журнала нет", () => {
    const j = questJournal(withQuests(quest()))!;
    expect(j.pages).toHaveLength(1);
    expect(j.ownership).toEqual({ default: 0 });
    expect(j.pages[0].text.content).toContain("Спасти мельничиху");
    expect(j.pages[0].text.content).toContain("cave/main/hall");
    expect(questJournal(campaign())).toBeNull();
  });

  it("значки меток рисуются", () => {
    for (const k of ["main", "side", "personal", "clue", "turn-in"] as const) expect(drawQuestMarker(k, 64).width).toBe(64);
  });
});

describe("кампания: облик ролей (cast)", () => {
  const OGRE = { id: "ogre", name: "Грых", look: "огромный огр в фартуке мельника", for: ["cave/main/captive"] };

  it("адреса for и signature.look «cast/<id>» дают слоты роли; облик — только в тайной сводке", () => {
    const slot = CAVE.map.levels[0].slots[0];
    slot.signature = { look: "cast/ogre" } as typeof slot.signature;
    try {
      const c = campaign((s) => { s.cast = [{ ...OGRE, for: [] }]; });
      checkCampaign(c);
      expect(castSlots(c, c.spec.cast[0])).toEqual(["cave/main/captive"]);
      expect(rules(c, "warn").filter((r) => r === "N1")).toEqual([]);
      // Портрета в cast/ нет: подсказка, а не ошибка.
      expect(c.issues.items.some((i) => i.rule === "N1" && i.severity === "info" && i.message.includes("rpgm campaign cast"))).toBe(true);
      const { open, secret } = campaignBrief(c, {}, undefined, { ogre: { portrait: "demo-cast-ogre.webp", token: "demo-cast-ogre-token.webp" } });
      expect(secret.cast).toEqual([{ id: "ogre", name: "Грых", look: OGRE.look, for: ["cave/main/captive"], portrait: "demo-cast-ogre.webp", token: "demo-cast-ogre-token.webp" }]);
      expect("cast" in open).toBe(false);
      const text = JSON.stringify(open).toLowerCase();
      expect(campaignSecrets(c)).toContain(OGRE.look);
      for (const s of campaignSecrets(c)) expect(text).not.toContain(s.toLowerCase());
    } finally {
      delete slot.signature;
    }
  });

  it("C1 — повтор роли, N1 — адрес не слот или его нет, ссылка на неизвестную роль", () => {
    const slot = CAVE.map.levels[0].slots[0];
    slot.signature = { look: "cast/ghost" } as typeof slot.signature;
    try {
      const c = campaign((s) => {
        s.cast = [OGRE, { ...OGRE, for: ["cave/main/mouth"] }, { id: "miller", name: "Мельничиха", look: "в муке", for: ["cave/main/nobody"] }];
      });
      checkCampaign(c);
      expect(rules(c)).toContain("C1");
      const n1 = c.issues.items.filter((i) => i.rule === "N1" && i.severity === "warn").map((i) => i.message);
      expect(n1.some((m) => m.includes("cave/main/mouth") && m.includes("ожидается слот"))).toBe(true);
      expect(n1.some((m) => m.includes("cave/main/nobody"))).toBe(true);
      expect(n1.some((m) => m.includes("облика ghost нет"))).toBe(true);
    } finally {
      delete slot.signature;
    }
  });
});
