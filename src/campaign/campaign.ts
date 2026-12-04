// Кампания: загрузка карт мест, проверки L/K/W/S3, сводка campaign-brief.json и граф мест.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkMap, findSpec } from "../build.ts";
import { concealedOf, objectPlace, pinNear, portalConcealed } from "../brief/brief.ts";
import { MODULE_ID, stableId } from "../export/foundry.ts";
import type { ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";
import { IssueList } from "../validate/issues.ts";
import type { ValidationReport } from "../validate/validate.ts";
import { castSource } from "./cast.ts";
import { loadCampaignFile, type CampaignSpec, type CastSpec, type LinkEndSpec, type LinkSpec, type QuestGoalSpec, type QuestSpec } from "./schema.ts";

export const BRIEF_VERSION = 2;
export const campaignFolder = (id: string) => `campaign--${id}`;

export interface CampaignMap {
  id: string;
  path: string;
  map: ResolvedMap;
  report: ValidationReport;
}

export interface Campaign {
  spec: CampaignSpec;
  dir: string;
  path: string;
  maps: Map<string, CampaignMap>;
  missing: string[];
  issues: IssueList;
}

export function findCampaign(target: string, root: string): string {
  for (const c of [target, join(root, "campaigns", target, "campaign.yaml"), join(root, "campaigns", `${target}.yaml`)]) {
    if (existsSync(c) && c.endsWith(".yaml")) return c;
  }
  throw new Error(`Кампания не найдена: ${target}. Ожидается campaigns/<id>/campaign.yaml`);
}

export function loadCampaign(target: string, root: string): Campaign {
  const path = findCampaign(target, root);
  const spec = loadCampaignFile(path);
  const maps = new Map<string, CampaignMap>();
  const missing: string[] = [];
  const ids = new Set([...spec.sites.map((s) => s.map), ...spec.templates.map((t) => t.map)].filter(Boolean) as string[]);
  for (const id of ids) {
    let specPath: string;
    try { specPath = findSpec(id, root); } catch { missing.push(id); continue; }
    const { map, report } = checkMap(specPath, root);
    maps.set(id, { id, path: specPath, map, report });
  }
  return { spec, dir: join(path, ".."), path, maps, missing, issues: new IssueList() };
}

/** Место по id или карта по id → id карты. */
export function mapOfSite(c: Campaign, siteOrMap: string): string | undefined {
  const site = c.spec.sites.find((s) => s.id === siteOrMap);
  if (site) return site.map;
  return c.maps.has(siteOrMap) ? siteOrMap : undefined;
}

const portalLevel = (map: ResolvedMap, portal: string): ResolvedLevel | undefined => map.levels.find((l) => l.portals.some((p) => p.id === portal));

/** Конец связи → адрес «карта/этаж/точка» и сама точка перехода. */
export function endOf(c: Campaign, end: LinkEndSpec) {
  let mapId: string | undefined, portal: string;
  if ("overland" in end) {
    mapId = mapOfSite(c, end.overland);
    portal = end.site;
  } else {
    mapId = mapOfSite(c, end.map) ?? end.map;
    portal = end.portal;
  }
  const cm = mapId ? c.maps.get(mapId) : undefined;
  const level = cm ? ("level" in end && end.level ? cm.map.levels.find((l) => l.id === end.level) : portalLevel(cm.map, portal)) : undefined;
  const spec = level?.portals.find((p) => p.id === portal);
  return { mapId, portal, level, spec, addr: mapId && level ? `${mapId}/${level.id}/${portal}` : null };
}

/** Адрес «место-или-карта/этаж/объект» → адрес по карте. */
export function normAddr(c: Campaign, addr: string): string {
  const [head, ...rest] = addr.split("/");
  return [mapOfSite(c, head) ?? head, ...rest].join("/");
}

/** Связи как рёбра графа карт: из какой карты в какую, кому нужен ключ. */
function edges(c: Campaign) {
  const out: { from: string; to: string; link: LinkSpec; keys: string[] }[] = [];
  for (const l of c.spec.links) {
    const a = endOf(c, l.a), b = endOf(c, l.b);
    if (!a.mapId || !b.mapId) continue;
    const keys = (side: typeof a) => [
      ...(l.key ? [l.key] : []),
      ...c.spec.keys.filter((k) => k.opens.some((o) => normAddr(c, o) === side.addr || o === l.id)).map((k) => k.id),
      ...(side.spec?.lock?.key ? [side.spec.lock.key] : [])
    ];
    out.push({ from: a.mapId, to: b.mapId, link: l, keys: [...new Set(keys(a))] });
    if (!l.oneWay) out.push({ from: b.mapId, to: a.mapId, link: l, keys: [...new Set(keys(b))] });
  }
  return out;
}

/** Карты, достижимые от старта без ключей из without. */
export function reachable(c: Campaign, without: Set<string> = new Set()): Set<string> {
  const start = mapOfSite(c, c.spec.start.site);
  const seen = new Set<string>(start ? [start] : []);
  const queue = [...seen];
  const all = edges(c);
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of all) {
      if (e.from !== cur || seen.has(e.to)) continue;
      if (e.keys.some((k) => without.has(k))) continue;
      seen.add(e.to);
      queue.push(e.to);
    }
  }
  return seen;
}

/**
 * Карты, достижимые от старта с учётом ключей: ключ берётся, когда дошли до карты, где он лежит, и открывает свои
 * замки дальше. Замки карт без ключа в keys считаются открываемыми (их решает мастер на месте).
 */
export function reachableWithKeys(c: Campaign): Set<string> {
  const held = new Set<string>();
  let reach = new Set<string>();
  for (let i = 0; i <= c.spec.keys.length; i++) {
    reach = reachable(c, new Set(c.spec.keys.map((k) => k.id).filter((k) => !held.has(k))));
    let grew = false;
    for (const k of c.spec.keys) {
      if (held.has(k.id)) continue;
      if (reach.has(normAddr(c, k.placed.at).split("/")[0])) { held.add(k.id); grew = true; }
    }
    if (!grew) break;
  }
  return reach;
}

/** Где в кампании адрес: карта, этаж, объект, точка метки и скрыт ли он до находки входа. */
export interface Place {
  addr: string;
  kind: string;
  map: string | null;
  level: string | null;
  room: string | null;
  pin: [number, number] | null;
  /** Метка выдала бы тайное: до находки входа (until) ставить её в fallback или не ставить. */
  concealed: { until: string[]; fallback: { room: string; pin: [number, number] | null } | null } | null;
  /** Место ещё не открыто на глобальной карте. */
  hiddenSite?: boolean;
  /** Для адреса-места: карта самого места (map и pin — точка на глобальной карте). */
  siteMap?: string | null;
}

/** Точка места на глобальной карте: переход места на карте-overland. */
function sitePin(c: Campaign, siteId: string): { map: string; level: string; pin: [number, number] | null } | null {
  const site = c.spec.sites.find((s) => s.id === siteId);
  if (!site?.on) return null;
  const mapId = mapOfSite(c, site.on.overland);
  const cm = mapId ? c.maps.get(mapId) : undefined;
  if (!cm) return null;
  for (const level of cm.map.levels) {
    const p = level.portals.find((x) => x.id === siteId);
    if (p) return { map: cm.id, level: level.id, pin: pinNear(level, [p.enter[0] + p.enter[2] / 2, p.enter[1] + p.enter[3] / 2]) };
  }
  return null;
}

/** Адрес кампании → место: «место», «место/этаж», «место/этаж/объект» или id ключа. Нет такого — null. */
export function placeOf(c: Campaign, address: string, depth = 0): Place | null {
  const key = c.spec.keys.find((k) => k.id === address);
  if (key && depth === 0) {
    const at = placeOf(c, key.placed.at, depth + 1);
    return at ? { ...at, addr: address, kind: "key" } : null;
  }
  const [head, levelId, obj] = address.split("/");
  const site = c.spec.sites.find((s) => s.id === head);
  if (!levelId) {
    if (!site) return null;
    const onMap = sitePin(c, site.id);
    return {
      addr: address, kind: "site", map: onMap?.map ?? site.map ?? null, level: onMap?.level ?? null, room: null, pin: onMap?.pin ?? null, concealed: null,
      siteMap: site.map ?? null, ...(site.discovered ? {} : { hiddenSite: true })
    };
  }
  const mapId = mapOfSite(c, head);
  const cm = mapId ? c.maps.get(mapId) : undefined;
  const level = cm?.map.levels.find((l) => l.id === levelId);
  if (!cm || !level) return null;
  const hiddenSite = site && !site.discovered ? { hiddenSite: true } : {};
  if (!obj) return { addr: `${cm.id}/${level.id}`, kind: "level", map: cm.id, level: level.id, room: null, pin: null, concealed: null, ...hiddenSite };
  const p = objectPlace(cm.map, level, obj);
  if (!p) return null;
  const hidden = p.room ? concealedOf(cm.map, level).find((x) => x.room === p.room) : undefined;
  return {
    addr: `${cm.id}/${level.id}/${obj}`, kind: p.kind, map: cm.id, level: level.id, room: p.room, pin: p.pin,
    concealed: hidden ? { until: hidden.until, fallback: hidden.fallback } : null, ...hiddenSite
  };
}

const GOAL_FIELDS = ["at", "who", "what", "to"] as const;

/** Q1, Q2: заготовки заданий ссылаются на то, что есть, и выполнимы от старта. */
function checkQuests(c: Campaign) {
  const { spec, issues } = c;
  const quests = spec.hooks?.quests ?? [];
  const ids = new Set<string>();
  for (const q of quests) { if (ids.has(q.id)) issues.error("C1", `Задание «${q.id}» повторяется`); ids.add(q.id); }
  const reach = reachableWithKeys(c);
  const reachable = (p: Place) => { const m = p.siteMap ?? p.map; return !m || reach.has(m); };
  for (const q of quests) {
    const label = `Задание «${q.title}» (${q.id})`;
    for (const [field, value] of [["giver", q.giver], ["turnIn", q.turnIn]] as const) {
      if (!value) continue;
      const p = placeOf(c, value);
      if (!p) { issues.error("Q1", `${label}: ${field === "giver" ? "заказчика" : "места сдачи"} ${value} нет в кампании`); continue; }
      if (field === "giver" && p.kind === "slot") {
        const [, levelId, obj] = p.addr.split("/");
        const slot = c.maps.get(p.map!)!.map.levels.find((l) => l.id === levelId)!.slots.find((x) => x.id === obj)!;
        if (!["inhabitant", "board", "encounter"].includes(slot.kind)) issues.warn("Q1", `${label}: заказчик ${value} — слот вида ${slot.kind}, ожидается inhabitant или board`);
      }
      if (field === "giver" && !["slot", "prop", "room", "building"].includes(p.kind)) issues.warn("Q1", `${label}: заказчик ${value} — ${p.kind}, ожидается слот жителя или доска`);
      if (!reachable(p)) issues.error("Q2", `${label}: ${field === "giver" ? "заказчик" : "место сдачи"} ${value} не достижим от старта`);
    }
    if (!q.giver && q.kind !== "personal") issues.info("Q1", `${label}: нет заказчика (giver) — мастер придумает, кто выдаёт`);
    for (const a of q.after) if (!ids.has(a)) issues.error("Q1", `${label}: нет задания ${a} из after`);
    if (q.kind === "main" && !q.goals.filter((g) => !g.optional).length) issues.error("Q2", `${label}: у главного задания нет ни одной обязательной цели`);
    q.goals.forEach((g, i) => {
      for (const f of GOAL_FIELDS) {
        const v = g[f];
        if (!v) continue;
        const p = placeOf(c, v);
        if (!p) { issues.error("Q1", `${label}, цель ${i + 1} (${g.do}): адреса ${f}: ${v} нет в кампании`); continue; }
        if (!reachable(p)) issues.error("Q2", `${label}, цель ${i + 1} (${g.do}): ${v} не достижим от старта с учётом ключей`);
      }
      if ((g.do === "deliver" || g.do === "escort") && !g.to) issues.warn("Q1", `${label}, цель ${i + 1} (${g.do}): не указано, куда (to)`);
      if ((g.do === "talk" || g.do === "escort" || g.do === "defeat") && !g.who && !g.at) issues.warn("Q1", `${label}, цель ${i + 1} (${g.do}): не указано, кто (who)`);
    });
  }
  // Цепочка after не должна замыкаться.
  const byId = new Map(quests.map((q) => [q.id, q]));
  for (const q of quests) {
    const seen = new Set<string>();
    const stack = [...q.after];
    while (stack.length) {
      const x = stack.pop()!;
      if (x === q.id) { issues.error("Q1", `Задание ${q.id} само себя ждёт через after`); break; }
      if (seen.has(x)) continue;
      seen.add(x);
      stack.push(...(byId.get(x)?.after ?? []));
    }
  }
}

/** Слоты роли: адреса из for и слоты карт кампании с signature.look: "cast/<id>". */
export function castSlots(c: Campaign, member: CastSpec): string[] {
  const out = new Set(member.for.map((a) => normAddr(c, a)));
  for (const [mapId, cm] of c.maps) {
    for (const level of cm.map.levels) for (const s of level.slots) if (s.signature?.look === `cast/${member.id}`) out.add(`${mapId}/${level.id}/${s.id}`);
  }
  return [...out];
}

/** Облик ролей: адреса for — слоты кампании, ссылки cast/<id> из карт — существующие роли, у роли есть портрет (N1). */
function checkCast(c: Campaign) {
  const { issues } = c;
  const ids = new Set<string>();
  for (const m of c.spec.cast) {
    if (ids.has(m.id)) issues.error("C1", `Роль облика «${m.id}» повторяется`);
    ids.add(m.id);
    for (const a of m.for) {
      const p = placeOf(c, a);
      if (!p) issues.warn("N1", `Облик ${m.id}: адреса ${a} нет в кампании`);
      else if (p.kind !== "slot") issues.warn("N1", `Облик ${m.id}: ${a} — ${p.kind}, ожидается слот жителя или встречи`);
    }
    if (!castSource(c.dir, m.id)) issues.info("N1", `Облик ${m.id}: нет портрета cast/${m.id}.webp — rpgm campaign cast ${c.spec.id}`);
  }
  for (const [mapId, cm] of c.maps) {
    for (const level of cm.map.levels) for (const s of level.slots) {
      const look = s.signature?.look;
      if (look?.startsWith("cast/") && !ids.has(look.slice(5))) issues.warn("N1", `Слот ${mapId}/${level.id}/${s.id}: облика ${look.slice(5)} нет в cast кампании`);
    }
  }
}

/** Заготовка задания для сводки: адреса раскрыты, у каждого — точка метки и признак тайного. */
function questDoc(c: Campaign, q: QuestSpec) {
  const place = (v?: string) => (v ? placeOf(c, v) ?? { addr: v, missing: true } : null);
  const goal = (g: QuestGoalSpec) => ({ do: g.do, at: place(g.at), who: place(g.who), what: place(g.what), to: place(g.to), text: g.text ?? null, optional: g.optional });
  return {
    id: q.id, kind: q.kind, mode: q.mode, title: q.title, marker: q.kind, reward: q.reward, after: q.after,
    giver: place(q.giver), turnIn: place(q.turnIn ?? q.giver), goals: q.goals.map(goal), hint: q.hint ?? null, secret: q.secret ?? null
  };
}

export function checkCampaign(c: Campaign): IssueList {
  const { spec, issues } = c;
  const siteIds = new Set(spec.sites.map((s) => s.id));
  const dup = (list: { id: string }[], what: string) => {
    const seen = new Set<string>();
    for (const x of list) { if (seen.has(x.id)) issues.error("C1", `${what} «${x.id}» повторяется`); seen.add(x.id); }
  };
  dup(spec.sites, "Место"); dup(spec.links, "Связь"); dup(spec.routes, "Дорога"); dup(spec.keys, "Ключ"); dup(spec.templates, "Шаблон");
  for (const m of c.missing) issues.error("L1", `Карты ${m} нет в maps/: создайте её (rpgm new ${m}) или уберите из кампании`);
  for (const [id, cm] of c.maps) {
    if (cm.report.errors) issues.error("C2", `Карта ${id}: ошибок ${cm.report.errors} — см. rpgm check ${id}`);
  }
  if (!siteIds.has(spec.start.site)) issues.error("L1", `Старт: нет места ${spec.start.site}`);
  else if (spec.start.portal) {
    const mapId = mapOfSite(c, spec.start.site);
    const cm = mapId ? c.maps.get(mapId) : undefined;
    if (cm && !portalLevel(cm.map, spec.start.portal)) issues.error("L1", `Старт: на карте ${mapId} нет точки перехода ${spec.start.portal}`);
  }
  for (const s of spec.sites) {
    if (s.parent && !siteIds.has(s.parent)) issues.error("L1", `Место ${s.id}: нет родителя ${s.parent}`);
    if (s.map && c.maps.has(s.map)) {
      const scale = c.maps.get(s.map)!.map.spec.scale;
      if (s.kind === "overland" && scale !== "overland") issues.warn("W1", `Место ${s.id} — глобальная карта, а у карты ${s.map} масштаб ${scale}`);
      if (s.kind === "settlement" && scale === "tactical") issues.info("S3", `Поселение ${s.id} на тактической карте ${s.map}: проверки поселения (ночлег, лавка) не идут`);
    }
  }

  // ── L1, L2: концы связей ──
  const partyMax = spec.party.size[1];
  for (const l of spec.links) {
    for (const [side, end] of [["a", l.a], ["b", l.b]] as const) {
      const e = endOf(c, end);
      const label = "overland" in end ? `${end.overland}:${end.site}` : `${end.map}/${end.portal}`;
      if ("overland" in end && !siteIds.has(end.site)) { issues.error("L1", `Связь ${l.id}.${side}: на глобальной карте нет места ${end.site}`); continue; }
      if (!e.mapId) { issues.error("L1", `Связь ${l.id}.${side}: нет карты для ${label}`); continue; }
      if (!c.maps.has(e.mapId)) continue;
      if (!e.spec) { issues.error("L1", `Связь ${l.id}.${side}: на карте ${e.mapId} нет точки перехода ${e.portal}`); continue; }
      const free = freeArrive(e.level!, e.spec.arrive);
      // На глобальной карте группа — одна фишка отряда.
      if (c.maps.get(e.mapId)!.map.spec.scale === "overland") { if (free < 1) issues.error("L2", `Связь ${l.id}.${side}: место ${e.addr} вне суши карты`); }
      else if (free < partyMax) issues.error("L2", `Связь ${l.id}.${side}: клеток прибытия у ${e.addr} свободно ${free}, а группа до ${partyMax}`);
      if (l.mode === "party" && e.spec.mode === "token") issues.info("L2", `Связь ${l.id}: на карте ${e.addr} режим token, кампания задаёт party`);
    }
    if (l.key && !spec.keys.some((k) => k.id === l.key)) issues.error("K1", `Связь ${l.id}: нет ключа ${l.key} в keys`);
  }
  // Точки перехода карт, не участвующие ни в одной связи.
  for (const [id, cm] of c.maps) {
    const siteIdsOfMap = spec.sites.filter((s) => s.map === id).map((s) => s.id);
    for (const level of cm.map.levels) for (const p of level.portals) {
      const addr = `${id}/${level.id}/${p.id}`;
      const used = spec.links.some((l) => endOf(c, l.a).addr === addr || endOf(c, l.b).addr === addr) || (spec.start.portal === p.id && mapOfSite(c, spec.start.site) === id);
      if (used || spec.templates.some((t) => t.map === id)) continue;
      // Место глобальной карты без своей карты — только точка и рассказ.
      if (cm.map.spec.scale === "overland" && spec.sites.some((s) => s.id === p.id && !s.map)) continue;
      // Дверь здания без интерьера: дом по шаблону кампании или описание словами.
      const building = level.buildings.find((b) => b.portal === p.id);
      if (building) {
        const templated = spec.templates.some((t) => t.for.some((f) => siteIdsOfMap.includes(f.split("/")[0]) && f.split("/")[1] === building.id));
        if (templated) continue;
        if (building.interior === "abstract") { issues.info("L1", `Здание ${id}/${building.id} без интерьера и шаблона: внутри мастер описывает словами`); continue; }
      }
      issues.warn("L1", `Переход ${addr} ни с чем не связан в кампании`);
    }
  }

  // ── L3: достижимость и тупики ──
  const all = edges(c);
  const reach = reachable(c);
  for (const s of spec.sites) {
    if (!s.map || !c.maps.has(s.map)) continue;
    const isTemplate = spec.templates.some((t) => t.map === s.map);
    if (!reach.has(s.map) && !isTemplate) issues.error("L3", `Место ${s.id} (${s.map}) не достижимо от старта ${spec.start.site}`);
  }
  for (const l of spec.links.filter((x) => x.oneWay)) {
    const to = endOf(c, l.b).mapId;
    if (to && !all.some((e) => e.from === to)) issues.error("L3", `Связь ${l.id} в одну сторону ведёт в тупик: из ${to} выхода нет`);
  }

  // ── K1: ключ лежит там, куда можно дойти без его замка ──
  for (const k of spec.keys) {
    const at = normAddr(c, k.placed.at);
    const mapId = at.split("/")[0];
    if (!c.maps.has(mapId)) { issues.error("K1", `Ключ ${k.id}: нет карты места ${k.placed.at}`); continue; }
    const without = reachable(c, new Set([k.id]));
    if (!without.has(mapId)) issues.error("K1", `Ключ ${k.id} лежит в ${mapId}, а туда не дойти без самого ключа`);
    if (k.placed.mode === "fixed") {
      const [, levelId, obj] = at.split("/");
      const level = c.maps.get(mapId)!.map.levels.find((l) => l.id === levelId);
      const ok = level && (level.loot.some((x) => x.id === obj) || level.slots.some((x) => x.id === obj) || level.props.some((x) => x.id === obj));
      if (!ok) issues.warn("K2", `Ключ ${k.id}: на ${at} нет тайника, слота или предмета ${obj ?? ""}`);
    }
    for (const o of k.opens) {
      const addr = normAddr(c, o);
      const [m, lv, p] = addr.split("/");
      const cm = c.maps.get(m);
      const isLink = spec.links.some((l) => l.id === o);
      const exists = isLink || (cm && cm.map.levels.some((l) => l.id === lv && (l.portals.some((x) => x.id === p) || l.openings.some((x) => x.id === p))));
      if (!exists) issues.error("K1", `Ключ ${k.id} открывает ${o}, а такой точки или двери нет`);
    }
  }

  // Ключи по кругу: каждый лежит за замком другого. По одному K1 этого не видит.
  const withKeys = reachableWithKeys(c);
  for (const s of spec.sites) {
    if (!s.map || !reach.has(s.map) || withKeys.has(s.map) || spec.templates.some((t) => t.map === s.map)) continue;
    issues.error("K1", `Место ${s.id} (${s.map}) заперто ключами, до которых не дойти раньше их замков: проверьте, где лежат ${spec.keys.map((k) => k.id).join(", ")}`);
  }

  // ── W1: глобальная карта и дороги ──
  for (const s of spec.sites) {
    if (!s.on) continue;
    const ov = spec.sites.find((x) => x.id === s.on!.overland);
    if (!ov || ov.kind !== "overland") { issues.error("W1", `Место ${s.id} стоит на ${s.on.overland}, а это не глобальная карта`); continue; }
    const cm = ov.map ? c.maps.get(ov.map) : undefined;
    if (cm) {
      const [x, y] = s.on.hex;
      if (x < 0 || y < 0 || x >= cm.map.cols || y >= cm.map.rows) issues.error("W1", `Место ${s.id}: гекс ${x},${y} за краем глобальной карты ${ov.map}`);
      if (!cm.map.levels.some((l) => l.portals.some((p) => p.id === s.id))) issues.warn("W1", `На глобальной карте ${ov.map} у места ${s.id} нет точки перехода: добавьте его в overland.sites карты`);
    }
  }
  for (const r of spec.routes) {
    for (const end of [r.from, r.to]) if (!siteIds.has(end)) issues.error("W1", `Дорога ${r.id}: нет места ${end}`);
    const from = spec.sites.find((s) => s.id === r.from), to = spec.sites.find((s) => s.id === r.to);
    if (from?.on && to?.on && from.on.overland !== to.on.overland) issues.warn("W1", `Дорога ${r.id} соединяет места разных глобальных карт`);
  }

  // ── Шаблоны ──
  for (const t of spec.templates) {
    if (!c.maps.has(t.map) && !c.missing.includes(t.map)) issues.error("L1", `Шаблон ${t.id}: нет карты ${t.map}`);
    for (const f of t.for) {
      const [site, building] = f.split("/");
      const mapId = mapOfSite(c, site);
      const cm = mapId ? c.maps.get(mapId) : undefined;
      if (!cm) { issues.error("L1", `Шаблон ${t.id}: нет места ${site}`); continue; }
      if (building && !cm.map.levels.some((l) => l.buildings.some((b) => b.id === building))) issues.warn("L1", `Шаблон ${t.id}: на ${mapId} нет здания ${building}`);
    }
  }

  checkQuests(c);
  checkCast(c);

  // ── S3: поселения ──
  for (const s of spec.sites.filter((x) => x.kind === "settlement" && x.map && c.maps.has(x.map))) {
    const map = c.maps.get(s.map!)!.map;
    const slots = map.levels.flatMap((l) => l.slots);
    if (!slots.some((x) => x.kind === "rest" || (x.kind === "service" && /inn|tavern/i.test(x.type ?? "")))) issues.warn("S3", `Поселение ${s.id}: нет ночлега (слот rest или service type: inn)`);
    if (!slots.some((x) => x.kind === "shop")) issues.warn("S3", `Поселение ${s.id}: нет лавки (слот shop)`);
  }
  return issues;
}

function freeArrive(level: ResolvedLevel, r: readonly number[]) {
  let n = 0;
  for (let y = Math.floor(r[1]); y < Math.ceil(r[1] + r[3]); y++) for (let x = Math.floor(r[0]); x < Math.ceil(r[0] + r[2]); x++) {
    const c = y * level.cols + x;
    if (x >= 0 && y >= 0 && x < level.cols && y < level.rows && level.areaAt[c] >= 0 && !level.blocked[c]) n++;
  }
  return n;
}

/** Сводка кампании: открытая часть и тайная (ключи, заготовки, неоткрытые места, опасность дорог). */
export function campaignBrief(c: Campaign, builds: Record<string, string> = {}, markers?: Record<string, string>, castFiles: Record<string, { portrait: string; token: string }> = {}) {
  const { spec } = c;
  const hidden = new Set(spec.sites.filter((s) => !s.discovered).map((s) => s.id));
  const linkOut = (l: LinkSpec) => {
    const a = endOf(c, l.a), b = endOf(c, l.b);
    return { id: l.id, name: l.name ?? null, from: a.addr, to: b.addr, mode: l.mode, oneWay: l.oneWay, key: l.key ?? null, kind: a.spec?.kind ?? null };
  };
  // Карта скрыта, пока не открыто ни одно её место (шаблоны и карты открытых мест видны).
  const hiddenMaps = new Set([...c.maps.keys()].filter((id) => {
    const sites = spec.sites.filter((s) => s.map === id);
    return sites.length > 0 && sites.every((s) => hidden.has(s.id)) && !spec.templates.some((t) => t.map === id);
  }));
  // Связь тайная, если её конец — неоткрытое место, его карта или скрытый переход (hidden либо в тайной комнате).
  const endHidden = (e: LinkEndSpec) => {
    if ("overland" in e) return hidden.has(e.site);
    const end = endOf(c, e);
    if (hidden.has(e.map) || spec.sites.some((s) => hidden.has(s.id) && s.map === end.mapId)) return true;
    return !!(end.level && end.spec && portalConcealed(end.level, end.spec));
  };
  const touchesHidden = (l: LinkSpec) => endHidden(l.a) || endHidden(l.b);
  const mapOut = (m: CampaignMap) => ({ id: m.id, name: m.map.spec.name, scale: m.map.spec.scale, folder: m.id, build: builds[m.id] ?? null });
  const startMap = mapOfSite(c, spec.start.site);
  const startLevel = startMap && spec.start.portal ? portalLevel(c.maps.get(startMap)!.map, spec.start.portal) : undefined;
  const open = {
    brief: BRIEF_VERSION, campaign: spec.id, name: spec.name, version: spec.version, genre: spec.genre, party: spec.party, style: spec.style ?? null,
    start: { site: spec.start.site, map: startMap ?? null, addr: startMap && startLevel ? `${startMap}/${startLevel.id}/${spec.start.portal}` : null },
    sites: spec.sites.filter((s) => s.discovered).map((s) => ({ id: s.id, name: s.name ?? null, kind: s.kind, map: s.map ?? null, parent: s.parent ?? null, on: s.on ?? null, pin: sitePin(c, s.id), levels: s.levels ?? null, tags: s.tags })),
    maps: [...c.maps.values()].filter((m) => !hiddenMaps.has(m.id)).map(mapOut),
    links: spec.links.filter((l) => !touchesHidden(l)).map(linkOut),
    routes: spec.routes.filter((r) => !hidden.has(r.from) && !hidden.has(r.to)).map((r) => ({ id: r.id, name: r.name ?? null, from: r.from, to: r.to, miles: r.miles, terrain: r.terrain, path: r.path })),
    // Значки меток заданий в стиле пака (сами задания — в тайной части).
    markers: markers ?? null,
    module: "rpg-maker-bridge"
  };
  const secret = {
    brief: BRIEF_VERSION, campaign: spec.id,
    hooks: spec.hooks ?? null,
    // Карты неоткрытых мест: их названия и само их существование игрокам не видны, мост импортирует их у ГМа.
    hiddenMaps: [...c.maps.values()].filter((m) => hiddenMaps.has(m.id)).map(mapOut),
    hiddenSites: spec.sites.filter((s) => !s.discovered).map((s) => ({ id: s.id, name: s.name ?? null, kind: s.kind, map: s.map ?? null, on: s.on ?? null, pin: sitePin(c, s.id), notes: s.notes ?? null })),
    quests: (spec.hooks?.quests ?? []).map((q) => questDoc(c, q)),
    siteNotes: Object.fromEntries(spec.sites.filter((s) => s.notes).map((s) => [s.id, s.notes])),
    hiddenLinks: spec.links.filter(touchesHidden).map(linkOut),
    routes: spec.routes.map((r) => ({ id: r.id, danger: r.danger, from: r.from, to: r.to })),
    keys: spec.keys.map((k) => ({ id: k.id, name: k.name ?? null, opens: k.opens.map((o) => normAddr(c, o)), placed: { mode: k.placed.mode, at: normAddr(c, k.placed.at) } })),
    templates: spec.templates.map((t) => ({ id: t.id, map: t.map, for: t.for.map((f) => normAddr(c, f)) })),
    // Облик ролей: портрет и фишка (файлы рядом, в тайной папке) и слоты, которым он нужен.
    cast: spec.cast.map((m) => ({ id: m.id, name: m.name, look: m.look, for: castSlots(c, m), portrait: castFiles[m.id]?.portrait ?? null, token: castFiles[m.id]?.token ?? null }))
  };
  return { open, secret };
}

const GOAL_RU: Record<string, string> = { reach: "добраться", get: "добыть", defeat: "победить", talk: "поговорить", use: "использовать", deliver: "доставить", escort: "сопроводить", defend: "защитить" };
const KIND_RU: Record<string, string> = { main: "главное", side: "дополнительное", personal: "личное" };
const MODE_RU: Record<string, string> = { open: "придумать самому", hint: "пожелание автора", fixed: "закреплено" };
const REWARD_RU: Record<string, string> = { minor: "малая", normal: "обычная", major: "большая" };

/**
 * Журнал мастера с заготовками заданий — одна страница, только для ГМа-человека (`--journal world`). Статусов,
 * наград в монетах и логики меток здесь нет: это ведёт мастер. Нет заданий — нет журнала.
 */
export function questJournal(c: Campaign) {
  const quests = c.spec.hooks?.quests ?? [];
  if (!quests.length) return null;
  const e = (v: unknown) => esc(v);
  const where = (v?: string) => {
    if (!v) return "";
    const p = placeOf(c, v);
    if (!p) return `<code>${e(v)}</code> (нет в кампании)`;
    const tail = p.concealed ? ` — <em>тайное: метку до находки входа ${p.concealed.fallback ? `ставить в ${e(p.concealed.fallback.room)}` : "не показывать"}</em>` : p.hiddenSite ? " — <em>место ещё не открыто</em>" : "";
    return `<code>${e(p.addr)}</code>${tail}`;
  };
  const body = quests.map((q) => {
    const goals = q.goals.map((g) => `<li>${e(GOAL_RU[g.do] ?? g.do)}${g.optional ? " (необязательно)" : ""}: ${[g.who && `кто ${where(g.who)}`, g.what && `что ${where(g.what)}`, g.at && `где ${where(g.at)}`, g.to && `куда ${where(g.to)}`].filter(Boolean).join(", ")}${g.text ? ` — ${e(g.text)}` : ""}</li>`).join("");
    return [
      `<h2>${e(q.title)}</h2>`,
      `<p><strong>${e(KIND_RU[q.kind])}</strong> · ${e(MODE_RU[q.mode])} · награда ${e(REWARD_RU[q.reward])}${q.after.length ? ` · после: ${e(q.after.join(", "))}` : ""}</p>`,
      q.giver ? `<p>Выдаёт: ${where(q.giver)}${q.turnIn ? `; сдать: ${where(q.turnIn)}` : ""}</p>` : "",
      q.hint ? `<p>${e(q.hint)}</p>` : "",
      goals ? `<ul>${goals}</ul>` : "<p>Цели придумывает мастер.</p>",
      q.secret ? `<p><em>Тайна:</em> ${e(q.secret)}</p>` : ""
    ].join("");
  }).join("");
  const id = stableId("campaign", c.spec.id, "quests");
  return {
    _id: id,
    name: `${c.spec.name} — заготовки заданий`,
    ownership: { default: 0 },
    pages: [{
      _id: stableId("campaign", c.spec.id, "quests", "page"), name: "Задания", type: "text", sort: 100000,
      title: { show: true, level: 1 },
      text: { format: 1, content: `<p>Заготовки автора кампании. Журнал заданий, статусы, метки и награды ведёт мастер; адреса — «карта/этаж/объект», как в сводке.</p>${body}` },
      flags: { [MODULE_ID]: { managed: true } }
    }],
    flags: { [MODULE_ID]: { managed: true, campaign: c.spec.id } }
  };
}

/** Тайные строки кампании: заготовки сюжета, заметки мест. Не должны попасть в открытую сводку (T2). */
export function campaignSecrets(c: Campaign): string[] {
  const out: string[] = [];
  const add = (v?: string) => { if (v && v.trim().length >= 6) out.push(v.trim()); };
  add(c.spec.hooks?.premise); c.spec.hooks?.truths.forEach(add); add(c.spec.hooks?.notes);
  for (const q of c.spec.hooks?.quests ?? []) { add(q.title); add(q.hint); add(q.secret); q.goals.forEach((g) => add(g.text)); }
  for (const s of c.spec.sites) { add(s.notes); if (!s.discovered) add(s.name); }
  for (const k of c.spec.keys) add(k.name);
  for (const m of c.spec.cast) { add(m.name); add(m.look); }
  return out;
}

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[ch]!);

/**
 * Граф кампании одной страницей: места (слоями от старта), связи (толстая — группа, тонкая — по одному, стрелка —
 * в одну сторону, замок — нужен ключ), где лежат ключи и что не так по проверкам. Схему утверждает владелец до графики.
 */
export function campaignGraphHtml(c: Campaign): string {
  const { spec } = c;
  const start = spec.start.site;
  const depth = new Map<string, number>([[start, 0]]);
  const siteOfMap = (mapId?: string) => spec.sites.find((s) => s.map === mapId)?.id;
  const e = edges(c).map((x) => ({ ...x, a: siteOfMap(x.from), b: siteOfMap(x.to) })).filter((x) => x.a && x.b) as { a: string; b: string; link: LinkSpec; keys: string[] }[];
  for (const s of spec.sites) if (s.parent) e.push({ a: s.parent, b: s.id, link: { id: `${s.parent}>${s.id}`, mode: "token", oneWay: false } as LinkSpec, keys: [] });
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const x of e) if (x.a === cur && !depth.has(x.b)) { depth.set(x.b, depth.get(cur)! + 1); queue.push(x.b); }
  }
  let maxD = Math.max(0, ...depth.values());
  for (const s of spec.sites) if (!depth.has(s.id)) depth.set(s.id, ++maxD);
  const cols = new Map<number, string[]>();
  for (const s of spec.sites) { const d = depth.get(s.id)!; cols.set(d, [...(cols.get(d) ?? []), s.id]); }
  const W = 240, H = 110;
  const pos = new Map<string, [number, number]>();
  for (const [d, ids] of cols) ids.forEach((id, i) => pos.set(id, [60 + d * W, 60 + i * H]));
  const width = 120 + (Math.max(...cols.keys()) + 1) * W, height = 120 + Math.max(...[...cols.values()].map((v) => v.length)) * H;
  const KIND_COLOR: Record<string, string> = { overland: "#5b8c5a", settlement: "#c9a227", building: "#b07a4a", dungeon: "#7a5aa6", cave: "#6b6b6b", wilderness: "#4f8f7f", lair: "#a64040", landmark: "#4a7ab0", encounter: "#8a8a3a", theater: "#999" };
  const drawn = new Set<string>();
  const lines: string[] = [];
  for (const x of e) {
    const key = [x.a, x.b].sort().join("|") + x.link.id;
    if (drawn.has(key)) continue;
    drawn.add(key);
    const [x1, y1] = pos.get(x.a)!, [x2, y2] = pos.get(x.b)!;
    const both = e.some((y) => y.a === x.b && y.b === x.a && y.link.id === x.link.id);
    const party = x.link.mode === "party";
    lines.push(`<line x1="${x1 + 80}" y1="${y1 + 25}" x2="${x2 + 80}" y2="${y2 + 25}" stroke="${x.keys.length ? "#c0392b" : "#555"}" stroke-width="${party ? 4 : 1.5}" ${both ? "" : 'marker-end="url(#arrow)"'} ${x.link.id.includes(">") ? 'stroke-dasharray="5 4"' : ""}><title>${esc(x.link.id)}${x.keys.length ? ` · ключ: ${esc(x.keys.join(", "))}` : ""}</title></line>`);
    if (x.keys.length) lines.push(`<text x="${(x1 + x2) / 2 + 80}" y="${(y1 + y2) / 2 + 20}" font-size="16">🔒</text>`);
  }
  const nodes = spec.sites.map((s) => {
    const [x, y] = pos.get(s.id)!;
    const keysHere = spec.keys.filter((k) => normAddr(c, k.placed.at).split("/")[0] === s.map).map((k) => k.id);
    const quests = (spec.hooks?.quests ?? []).filter((q) => q.giver && normAddr(c, q.giver).split("/")[0] === s.map).length;
    const extra = [keysHere.length ? `🗝 ${keysHere.join(", ")}` : "", quests ? `! заданий ${quests}` : ""].filter(Boolean).join(" · ");
    return `<g><rect x="${x}" y="${y}" width="160" height="${extra ? 64 : 50}" rx="8" fill="${KIND_COLOR[s.kind] ?? "#888"}" opacity="${s.discovered ? 1 : 0.45}" stroke="${s.id === start ? "#000" : "none"}" stroke-width="3"/>
      <text x="${x + 80}" y="${y + 21}" text-anchor="middle" font-size="13" fill="#fff" font-weight="600">${esc(s.name ?? s.id)}</text>
      <text x="${x + 80}" y="${y + 39}" text-anchor="middle" font-size="11" fill="#fff">${esc(s.kind)}${s.map ? ` · ${esc(s.map)}` : ""}</text>
      ${extra ? `<text x="${x + 80}" y="${y + 55}" text-anchor="middle" font-size="11" fill="#fff">${esc(extra)}</text>` : ""}</g>`;
  });
  const problems = c.issues.items.filter((i) => i.severity !== "info");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(spec.name)} — граф кампании</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#222;background:#faf8f3}h1{margin:0 0 4px}svg{background:#fff;border:1px solid #ddd;border-radius:8px;max-width:100%}
table{border-collapse:collapse;margin-top:16px}td,th{padding:4px 8px;border-bottom:1px solid #eee;text-align:left}.e{color:#b00}.w{color:#a60}</style></head><body>
<h1>${esc(spec.name)}</h1><p>${esc(spec.id)} · v${spec.version} · ${esc(spec.genre.join(", "))} · группа ${spec.party.size.join("–")} чел., уровни ${spec.party.levels.join("–")} · старт: ${esc(start)}</p>
<p><small>Толстая линия — переход всей группой (party), тонкая — по одному (token), стрелка — в одну сторону, красная с замком — нужен ключ, пунктир — дополнительная локация. Бледное место — ещё не открыто.</small></p>
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0L10,5L0,10z" fill="#555"/></marker></defs>
${lines.join("\n")}
${nodes.join("\n")}
</svg>
<h2>Дороги</h2><table><tr><th>Дорога</th><th>Откуда</th><th>Куда</th><th>Мили</th><th>Местность</th><th>Опасность</th></tr>
${spec.routes.map((r) => `<tr><td>${esc(r.name ?? r.id)}</td><td>${esc(r.from)}</td><td>${esc(r.to)}</td><td>${r.miles}</td><td>${esc(r.terrain)}</td><td>${r.danger}</td></tr>`).join("") || "<tr><td colspan=6>нет</td></tr>"}</table>
<h2>Ключи</h2><table><tr><th>Ключ</th><th>Где лежит</th><th>Что открывает</th></tr>
${spec.keys.map((k) => `<tr><td>${esc(k.name ?? k.id)}</td><td>${esc(k.placed.at)} (${k.placed.mode})</td><td>${esc(k.opens.join(", "))}</td></tr>`).join("") || "<tr><td colspan=3>нет</td></tr>"}</table>
<h2>Задания</h2><table><tr><th>Задание</th><th>Вид</th><th>Заказчик</th><th>Цели</th><th>Награда</th></tr>
${(spec.hooks?.quests ?? []).map((q) => `<tr><td>${esc(q.title)}${q.after.length ? ` <small>после ${esc(q.after.join(", "))}</small>` : ""}</td><td>${esc(q.kind)} · ${esc(q.mode)}</td><td>${esc(q.giver ?? "—")}</td><td>${q.goals.map((g) => `${esc(g.do)} ${esc([g.who, g.what, g.at, g.to && `→ ${g.to}`].filter(Boolean).join(" "))}${g.optional ? " (необяз.)" : ""}`).join("<br>")}</td><td>${esc(q.reward)}</td></tr>`).join("") || "<tr><td colspan=5>нет</td></tr>"}</table>
<h2>Проверки</h2>${problems.length ? `<ul>${problems.map((i) => `<li class="${i.severity === "error" ? "e" : "w"}">${esc(i.rule)} ${esc(i.message)}</li>`).join("")}</ul>` : "<p>Замечаний нет.</p>"}
</body></html>`;
}
