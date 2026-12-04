// API моста для мастера-человека, макросов и ИИ-мастера: game.modules.get("rpg-maker-bridge").api.
// Работает без холста: адреса «карта/этаж/объект», сводки и состояние сцены читаются из данных мира и файлов сборки.
import { BRIDGE_TYPES } from "./fields.mjs";
import { HAZARD_PRESETS } from "./rules.mjs";
import { cacheOpen, fetchJson, flagOf, fullBrief, gameOf, MAPS_ROOT, mapDirs, MODULE_ID, openBrief, saveGame, secretBrief, warnGM } from "./store.mjs";
import { applyEffect, mechanismInfo, puzzleInfo, reapplyGame, setMechanism as setMech, setState as setSt, stateInfo, withGame } from "./effects.mjs";
import { partyLevel, pressPlate, resetPuzzle as resetP, resetTrap as resetT, useMechanism } from "./game.mjs";
import { forgetKeys, portalRegion, portalSystem, travel as travelVia } from "./portals.mjs";
import { openSlotsDialog, placeSlots } from "./slots.mjs";

export const API_VERSION = 2;

const mapOf = (sceneOrMap) => (typeof sceneOrMap === "string" ? sceneOrMap.split("/")[0] : flagOf(sceneOrMap, "mapId"));
export const sceneOfMap = (mapId) => game.scenes.find((s) => flagOf(s, "mapId") === mapId) ?? null;
const sceneArg = (x) => (!x ? canvas?.scene ?? null : typeof x === "string" ? sceneOfMap(mapOf(x)) : x);

/** Сводка карты: открытая часть, для ГМа — с тайной, плюс текущее состояние игры и движки мира. */
export async function getBrief(sceneOrMap) {
  const scene = sceneArg(sceneOrMap);
  if (!scene) return null;
  const brief = await fullBrief(scene);
  return { ...brief, sceneId: scene.id, game: gameOf(scene), engines: flagOf(scene, "engines") ?? null, partyLevel: partyLevel(scene) };
}

/** Сводка кампании: assets/maps/campaign--<id>/campaign-brief.json (+ тайная у ГМа). */
export async function getCampaign(id) {
  const campaignId = id ?? game.settings.get(MODULE_ID, "campaign");
  if (!campaignId) return null;
  const folder = `campaign--${campaignId}`;
  const open = await fetchJson(`${MAPS_ROOT}/${folder}/campaign-brief.json`).catch(() => null);
  if (!open) return null;
  let secret = null;
  if (game.user.isGM) {
    const { gm } = await mapDirs(folder);
    if (gm) secret = await fetchJson(`${gm}/campaign-brief.secret.json`).catch(() => null);
  }
  return { ...open, secret };
}

/** Все объекты сводки, у которых есть адрес: комнаты, двери, переходы, механизмы, тайники, слоты, лестницы, здания. */
function addressed(brief) {
  const s = brief.secret ?? {};
  return [
    ...(brief.rooms ?? []).map((x) => ({ ...x, kind: "room" })), ...(s.secretRooms ?? []).map((x) => ({ ...x, kind: "room" })),
    ...(brief.doors ?? []).map((x) => ({ ...x, kind: "door" })), ...(s.doors ?? []).map((x) => ({ ...x, kind: "door" })),
    ...(brief.portals ?? []).map((x) => ({ ...x, kind: "portal" })), ...(s.portals ?? []).map((x) => ({ ...x, kind: "portal" })),
    ...(brief.mechanisms ?? []).map((x) => ({ ...x, kind: "mechanism" })), ...(s.hiddenMechanisms ?? []).map((x) => ({ ...x, kind: "mechanism" })),
    ...(brief.hazards ?? []).map((x) => ({ ...x, kind: "hazard" })), ...(s.hazards ?? []).map((x) => ({ ...x, kind: "hazard" })),
    ...(brief.caches ?? []).map((x) => ({ ...x, kind: "cache" })), ...(s.hiddenCaches ?? []).map((x) => ({ ...x, kind: "cache" })),
    ...(brief.stairs ?? []).map((x) => ({ ...x, kind: "stairs" })), ...(s.stairs ?? []).map((x) => ({ ...x, kind: "stairs" })),
    ...(brief.buildings ?? []).map((x) => ({ ...x, kind: "building" })),
    ...(s.slots ?? []).map((x) => ({ ...x, kind: "slot" })), ...(s.puzzles ?? []).map((x) => ({ ...x, kind: "puzzle" })),
    ...(s.traps ?? []).map((x) => ({ ...x, kind: "trap" }))
  ];
}

/** Адрес → документы мира: сцена, этаж Foundry, объект сводки и его документ (стена, регион). */
export async function resolve(addr) {
  const [mapId, levelId] = String(addr).split("/");
  const scene = sceneOfMap(mapId);
  if (!scene) return null;
  const brief = await getBrief(scene);
  const item = addressed(brief).find((x) => x.addr === addr) ?? null;
  const level = (brief.levels ?? []).find((l) => l.id === levelId) ?? null;
  const docId = item?.regionId ?? item?.wallId ?? null;
  const doc = docId ? (scene.regions.get(docId) ?? scene.walls.get(docId) ?? null) : null;
  return { addr, scene, level: level ? scene.levels?.get?.(level.foundryId) ?? level.foundryId : null, kind: item?.kind ?? (level && !item ? "level" : null), item, doc };
}

/** Документ мира → адрес: по флагам региона, id стены или точке (комната). */
export async function addressOf(doc) {
  const scene = doc?.parent ?? null;
  if (!scene) return null;
  const brief = await getBrief(scene);
  const list = addressed(brief);
  const byId = list.find((x) => x.regionId === doc.id || x.wallId === doc.id);
  if (byId) return byId.addr;
  const grid = scene.grid.size;
  if (doc.documentName === "Token" || (doc.x !== undefined && doc.y !== undefined)) {
    const cx = (doc.x + (doc.width ?? 1) * grid / 2) / grid, cy = (doc.y + (doc.height ?? 1) * grid / 2) / grid;
    const levelId = (brief.levels ?? []).find((l) => l.foundryId === (doc.level?.id ?? doc.level))?.id ?? brief.levels?.[0]?.id;
    const rooms = [...(brief.rooms ?? []), ...(brief.secret?.secretRooms ?? [])].filter((r) => r.level === levelId);
    const room = rooms.find((r) => (r.rects?.length ? r.rects : [r.bbox]).some((q) => q && cx >= q[0] && cy >= q[1] && cx < q[0] + q[2] && cy < q[1] + q[3]));
    return room?.addr ?? null;
  }
  return null;
}

/** Связи кампании, где участвует карта: откуда и куда ведут её переходы. */
export async function links(sceneOrMap) {
  const mapId = mapOf(sceneArg(sceneOrMap) ?? sceneOrMap);
  const campaign = await getCampaign();
  // Скрытые связи (неоткрытые места, скрытые переходы) лежат в тайной части: их видит только ГМ.
  const all = [...(campaign?.links ?? []), ...(campaign?.secret?.hiddenLinks ?? []).map((l) => ({ ...l, hidden: true }))];
  return all.filter((l) => String(l.from).startsWith(`${mapId}/`) || String(l.to).startsWith(`${mapId}/`));
}

/** Перевести группу или токены через переход по адресу, без вопроса (ведёт ГМ). */
export async function travel(portalAddr, tokens = null) {
  const r = await resolve(portalAddr);
  if (!r?.scene) throw new Error(`Нет перехода ${portalAddr}`);
  const id = portalAddr.split("/").at(-1);
  const region = portalRegion(r.scene, id);
  const T = portalSystem(region);
  if (!T) throw new Error(`У перехода ${portalAddr} нет поведения ${MODULE_ID}.portal`);
  const list = tokens ?? r.scene.tokens.filter((t) => t.actor?.hasPlayerOwner && !t.hidden);
  if (!list.length) throw new Error("Некого переводить: нет токенов игроков");
  return travelVia(r.scene, region, T, { token: list[0], tokens: list, force: true });
}

const splitAddr = (addrOrId) => {
  const parts = String(addrOrId).split("/");
  return parts.length >= 3 ? { scene: sceneOfMap(parts[0]), id: parts.at(-1) } : { scene: canvas?.scene ?? null, id: parts[0] };
};

/** Сцена, её тайная сводка и механизм по адресу или id; чего-то нет — исключение с причиной (API вернёт ok: false). */
async function mechanismAt(addrOrId) {
  const { scene, id } = splitAddr(addrOrId);
  if (!scene) throw new Error(`Нет сцены для ${addrOrId}`);
  const secret = await secretBrief(scene);
  if (!secret) throw new Error("Нет тайной сводки карты: вызов доступен ГМу после rpgm deploy");
  const info = mechanismInfo(secret, id);
  if (!info) throw new Error(`Нет механизма ${id} на карте ${flagOf(scene, "mapId")}`);
  return { scene, id, info };
}

/** Механизм в состояние (без проверки навыка и без «кто дёрнул»). */
export async function setMechanism(addrOrId, state) {
  const { scene, id, info } = await mechanismAt(addrOrId);
  if (info.states && !info.states.includes(state)) throw new Error(`У механизма ${id} нет состояния ${state}: есть ${info.states.join(", ")}`);
  await setMech(scene, id, state);
  return { ok: true, state: gameOf(scene).mechanisms[id] ?? state };
}

/**
 * Использовать механизм от имени токена: проверка, предмет, следующее состояние — как щелчок игрока.
 * changed: false — механизм не поддался (провал проверки, нет предмета, уже сработал).
 */
export async function use(addrOrId, token = null) {
  const { scene, id, info } = await mechanismAt(addrOrId);
  const before = gameOf(scene).mechanisms[id] ?? info.initial ?? null;
  await useMechanism(scene, id, { token });
  const state = gameOf(scene).mechanisms[id] ?? info.initial ?? null;
  return { ok: true, changed: state !== before, state };
}

/** Состояние карты: «ночь», «затоплено», «тревога». */
export async function setState(id, on = true, sceneOrMap) {
  const scene = sceneArg(sceneOrMap);
  if (!scene) throw new Error("Нет сцены");
  const secret = await secretBrief(scene);
  if (!secret) throw new Error("Нет тайной сводки карты: вызов доступен ГМу после rpgm deploy");
  if (!stateInfo(secret, id)) throw new Error(`Нет состояния ${id}: есть ${(secret.states ?? []).map((s) => s.id).join(", ") || "—"}`);
  await setSt(scene, id, !!on);
  return { ok: true, on: !!gameOf(scene).states[id] };
}

/** Открыть тайное по адресу: переход, механизм, тайник, потайную дверь, лестницу. */
export async function reveal(addr) {
  const { scene } = splitAddr(addr);
  if (!scene) throw new Error(`Нет сцены для ${addr}`);
  const r = await resolve(addr);
  const docId = r?.item?.regionId ?? r?.item?.wallId;
  if (!docId) throw new Error(`Нечего открыть по адресу ${addr}`);
  const type = scene.walls.get(docId) ? "Wall" : "Region";
  return withGame(scene, (ctx) => applyEffect(scene, { target: "reveal", id: addr, doc: { type, id: docId } }, ctx));
}

/** Временная опасная зона (пожар от заклинания, обвал по решению мастера). Возвращает id региона. */
export async function placeHazard({ scene: sceneOrMap, preset = "fire", severity = "dangerous", rect, at, size = 2, level, text = "" } = {}) {
  const scene = sceneArg(sceneOrMap);
  if (!scene) throw new Error("Нет сцены");
  if (!HAZARD_PRESETS[preset]) throw new Error(`Нет пресета ${preset}: ${Object.keys(HAZARD_PRESETS).join(", ")}`);
  if (!rect && !at) throw new Error("Нужна область зоны: rect [x, y, ширина, высота] или точка at [x, y] в клетках");
  const g = scene.grid.size;
  const [x, y, w, h] = rect ?? [at[0] - size / 2, at[1] - size / 2, size, size];
  const id = `tmp-${foundry.utils.randomID(8)}`;
  const p = HAZARD_PRESETS[preset];
  const behaviors = [{ type: `${MODULE_ID}.hazard`, name: p.name, system: { hazard: id, preset, severity, once: !!p.once, text } }];
  if (p.difficult) behaviors.push({ type: "modifyMovementCost", name: "Трудная местность", system: { difficulties: { walk: 2, fly: 1, swim: 2, burrow: 2 } } });
  const [region] = await scene.createEmbeddedDocuments("Region", [{
    name: `${p.icon ?? ""} ${p.name}`.trim(), color: p.color ?? "#ff6a2a", visibility: 2,
    shapes: [{ type: "rectangle", x: x * g, y: y * g, width: w * g, height: h * g, rotation: 0, anchorX: 0, anchorY: 0 }],
    ...(level ? { levels: [level] } : {}), behaviors, flags: { [MODULE_ID]: { hazard: id, preset, temporary: true } }
  }]);
  return region?.id ?? null;
}

export async function clearHazard(regionOrHazardId, sceneOrMap) {
  const scene = sceneArg(sceneOrMap);
  const region = scene?.regions.get(regionOrHazardId) ?? scene?.regions.find((r) => flagOf(r, "hazard") === regionOrHazardId && flagOf(r, "temporary"));
  if (!region) throw new Error(`Нет временной опасной зоны ${regionOrHazardId}`);
  await region.delete();
  return true;
}

/**
 * Точки для фишек: n свободных клеток слота или комнаты, ближе к центру, без занятых токенами. Координаты — px
 * левого верхнего угла клетки (как у токена 1×1) и уровень Foundry.
 */
export async function spawnPoints(addr, n = 1) {
  const r = await resolve(addr);
  if (!r?.scene) return [];
  const brief = await getBrief(r.scene);
  const levelId = addr.split("/")[1];
  const level = (brief.levels ?? []).find((l) => l.id === levelId);
  const rows = String(level?.walk ?? "").split("\n");
  const item = r.item ?? {};
  const rects = item.rect ? [item.rect] : item.rects ?? (item.at ? [[Math.floor(item.at[0]) - 1, Math.floor(item.at[1]) - 1, 3, 3]] : []);
  const g = r.scene.grid.size;
  const taken = new Set(r.scene.tokens.map((t) => `${Math.round(t.x / g)},${Math.round(t.y / g)}`));
  const cells = [];
  for (const [x0, y0, w, h] of rects) {
    for (let y = Math.floor(y0); y < Math.ceil(y0 + h); y++) for (let x = Math.floor(x0); x < Math.ceil(x0 + w); x++) {
      if (rows[y]?.[x] === "." && !taken.has(`${x},${y}`)) cells.push([x, y]);
    }
  }
  const [cx, cy] = item.at ?? (rects[0] ? [rects[0][0] + rects[0][2] / 2, rects[0][1] + rects[0][3] / 2] : [0, 0]);
  cells.sort((a, b) => Math.hypot(a[0] + 0.5 - cx, a[1] + 0.5 - cy) - Math.hypot(b[0] + 0.5 - cx, b[1] + 0.5 - cy));
  return cells.slice(0, n).map(([x, y]) => ({ x: x * g, y: y * g, level: level?.foundryId ?? null }));
}

/**
 * Интерьер по шаблону: копия сцены-шаблона (дом, лавка, таверна) под новым именем. Переходы копии связываются
 * с дверью здания на карте поселения, если она указана.
 */
export async function instantiate(templateMapId, { name, door = null } = {}) {
  const template = sceneOfMap(templateMapId);
  if (!template) throw new Error(`Нет сцены-шаблона ${templateMapId}: импортируйте карту шаблона`);
  const data = template.toObject();
  delete data._id;
  data.name = name ?? `${template.name} (копия)`;
  data.active = false;
  data.flags[MODULE_ID] = { ...data.flags[MODULE_ID], instanceOf: templateMapId, mapId: `${templateMapId}~${foundry.utils.randomID(6)}`, game: null };
  const scene = await Scene.implementation.create(data);
  if (door) {
    const outer = await resolve(door);
    const inner = scene.regions.find((r) => flagOf(r, "arrive"));
    const exit = scene.regions.find((r) => flagOf(r, "portal") && !flagOf(r, "arrive"));
    const outerRegion = outer?.doc ?? (outer?.scene ? portalRegion(outer.scene, door.split("/").at(-1)) : null);
    if (outerRegion && inner) await setDestination(outerRegion, inner, "instance");
    const back = outer?.scene?.regions.find((r) => flagOf(r, "portal") === door.split("/").at(-1) && flagOf(r, "arrive"));
    if (exit && back) await setDestination(exit, back, "instance");
  }
  return scene;
}

/**
 * Замок перехода с ключом кампании: ключ связи запирает обе её стороны, даже если на карте замка нет. В регион пишется
 * только id ключа: название читает ГМ-клиент из тайной сводки (portals.keyNames), игрокам оно в данных сцены не видно.
 * Вскрытие (dc, skill) — только из карты.
 */
export function lockWith(current, key) {
  if (!key) return current ?? null;
  return { key: current?.key || key.id, dc: current?.dc ?? 0, skill: current?.skill ?? "" };
}

async function setDestination(region, arrive, link, mode, key = null) {
  const b = region.behaviors.find((x) => x.type === `${MODULE_ID}.portal`);
  if (!b) return false;
  // Название ключа в регионе не хранится; если оно осталось от сборки, которая его писала, — стираем.
  const current = b.system?.lock;
  const next = key ? lockWith(current, key) : current?.name ? current : null;
  const lock = next ? { lock: { ...next, ...(current?.name ? { name: "" } : {}) } } : {};
  await region.updateEmbeddedDocuments("RegionBehavior", [{ _id: b.id, system: { destination: arrive.uuid, link, scene: arrive.parent?.id ?? "", ...(mode ? { mode } : {}), ...lock } }]);
  return true;
}

let campaignImports = 0;
/** Идёт импорт кампании целиком: связи проставит он сам, когда закончит. */
export const importingCampaign = () => campaignImports > 0;

/**
 * Кампания целиком: импортировать (или обновить) каждую карту из сводки, что лежит в Data/assets/maps/, и связать
 * переходы. Карты, которых нет на сервере, попадают в missing.
 */
export async function importCampaign(id, { reset = false, listMaps, importMap, importJournal } = {}) {
  const campaign = await getCampaign(id);
  if (!campaign) throw new Error(`Нет сводки кампании ${id}`);
  await game.settings.set(MODULE_ID, "campaign", id);
  const list = listMaps ?? game.modules.get(MODULE_ID)?.api?.listMaps;
  const doImport = importMap ?? game.modules.get(MODULE_ID)?.api?.importMap;
  const available = await list();
  let imported = 0;
  const missing = [];
  campaignImports++;
  try {
    // Карты неоткрытых мест — в тайной части сводки: их названия игрокам не видны.
    for (const m of [...(campaign.maps ?? []), ...(campaign.secret?.hiddenMaps ?? [])]) {
      const found = available.find((x) => x.manifest.id === m.id);
      if (!found) { missing.push(m.id); continue; }
      if (!found.scene || flagOf(found.scene, "buildHash") !== found.manifest.buildHash || reset) await doImport(found.dir, found.manifest, { reset });
      imported++;
    }
  } finally {
    campaignImports--;
  }
  const r = await linkCampaign(id);
  // Заготовки заданий — отдельный журнал ГМа, только при «journal: world» (с ИИ-мастером журнала нет).
  let journal = false;
  const doJournal = importJournal ?? game.modules.get(MODULE_ID)?.api?.importJournal;
  if (doJournal && game.settings.get(MODULE_ID, "journal") !== "none") {
    const { gm } = await mapDirs(`campaign--${id}`);
    const manifest = gm ? await fetchJson(`${gm}/manifest.json`).catch(() => null) : null;
    if (manifest?.journal) { await doJournal(gm, manifest); journal = true; }
  }
  return { ok: true, imported, linked: r.linked, missing: [...missing, ...r.missing], journal };
}

/**
 * Связать кампанию: для каждой связи «переход → переход» записать в поведение перехода UUID региона прибытия
 * другой карты. Сцены должны быть импортированы. Возвращает число связанных и список недостающих.
 */
export async function linkCampaign(id, { only = null, quiet = false } = {}) {
  const campaign = await getCampaign(id);
  if (!campaign) throw new Error(`Нет сводки кампании ${id ?? ""}: загрузите её (rpgm campaign deploy)`);
  if (id) await game.settings.set(MODULE_ID, "campaign", id);
  forgetKeys();
  let linked = 0;
  const missing = [];
  const arriveOf = (addr) => {
    const [mapId, , portal] = addr.split("/");
    const scene = sceneOfMap(mapId);
    return scene?.regions.find((r) => flagOf(r, "portal") === portal && flagOf(r, "arrive")) ?? null;
  };
  const keys = campaign.secret?.keys ?? [];
  // Ключ стороны связи: ключ самой связи либо ключ, который открывает эту связь или этот переход (keys[].opens).
  const keyOf = (l, addr) => keys.find((k) => k.id === l.key) ?? keys.find((k) => (k.opens ?? []).some((o) => o === l.id || o === addr))
    ?? (l.key ? { id: l.key, name: null } : null);
  for (const l of [...(campaign.links ?? []), ...(campaign.secret?.hiddenLinks ?? [])]) {
    if (!l.from || !l.to) continue;
    const pairs = [[l.from, l.to], ...(l.oneWay ? [] : [[l.to, l.from]])];
    for (const [from, to] of pairs) {
      const [mapId, , portal] = from.split("/");
      // only — связи одной карты (после её импорта): её переходы и переходы соседей к ней.
      if (only && mapId !== only && to.split("/")[0] !== only) continue;
      const scene = sceneOfMap(mapId);
      const region = scene ? portalRegion(scene, portal) : null;
      const arrive = arriveOf(to);
      if (!region || !arrive) { missing.push(`${from} → ${to}`); continue; }
      if (await setDestination(region, arrive, l.id, l.mode, keyOf(l, from))) linked++;
    }
  }
  if (missing.length && !quiet) warnGM(`не связано ${missing.length}: ${missing.slice(0, 4).join("; ")} — импортируйте недостающие карты`);
  return { linked, missing };
}

/** Что умеет мост в этом мире: для ИИ-мастера перед первым вызовом. */
export function capabilities() {
  return {
    api: API_VERSION,
    module: game.modules.get(MODULE_ID)?.version ?? null,
    foundry: game.version ?? null,
    behaviors: BRIDGE_TYPES.map((t) => `${MODULE_ID}.${t}`),
    das: !!game.modules.get("darsh-loot")?.active,
    sequencer: !!game.modules.get("sequencer")?.active,
    system: game.system?.id ?? null,
    journal: game.settings.get(MODULE_ID, "journal"),
    campaign: game.settings.get(MODULE_ID, "campaign") || null,
    partyLevel: game.settings.get(MODULE_ID, "partyLevel") || "auto",
    hooks: ["portalRequest", "portalDone", "mechanismChanged", "puzzleSolved", "plateChanged", "mapStateChanged", "hazardEntered", "trapTriggered", "imported"]
      .map((h) => `rpgMakerBridge.${h}`),
    calls: ["getBrief", "getCampaign", "resolve", "addressOf", "links", "travel", "setMechanism", "use", "setState", "reveal",
      "hazard.place", "hazard.clear", "spawnPoints", "instantiate", "importCampaign", "linkCampaign", "resetPuzzle", "resetTrap", "rescale", "press",
      "reapply", "mechanismInfo", "placeSlots", "openSlotsDialog"]
  };
}

export async function resetPuzzle(addrOrId) {
  const { scene, id } = splitAddr(addrOrId);
  if (!scene) throw new Error(`Нет сцены для ${addrOrId}`);
  return resetP(scene, id);
}

export async function resetTrap(addrOrId, sceneOrMap) {
  const parts = String(addrOrId).split("/");
  const scene = parts.length >= 3 ? sceneOfMap(parts[0]) : sceneArg(sceneOrMap);
  if (!scene) throw new Error(`Нет сцены для ${addrOrId}`);
  return resetT(scene, parts.at(-1));
}

/** Уровень группы для тяжести ловушек и зон: число или 0 — по персонажам игроков. */
export async function rescale(level = 0) {
  await game.settings.set(MODULE_ID, "partyLevel", Number(level) || 0);
  return capabilities().partyLevel;
}

/** Нажать плиту головоломки по адресу «карта/этаж/головоломка» и id плиты (ГМ за игрока). */
export const press = async (puzzleAddr, plate) => {
  const { scene, id } = splitAddr(puzzleAddr);
  if (!scene) throw new Error(`Нет сцены для ${puzzleAddr}`);
  const p = puzzleInfo(await secretBrief(scene), id);
  if (!p) throw new Error(`Нет головоломки ${id} на карте ${flagOf(scene, "mapId")}`);
  if (!(p.plates ?? []).some((x) => x.id === plate)) throw new Error(`У головоломки ${id} нет плиты ${plate}`);
  await pressPlate(scene, p.id, plate);
  return { ok: true, solved: !!gameOf(scene).puzzles[p.id]?.solved };
};

/**
 * Обёртка вызова API: исключение становится { ok: false, reason } — ИИ-мастер не падает на неудачном вызове.
 * Действия возвращают { ok: true, … }, запросы — данные (или null, если ничего нет).
 */
export function safe(fn, action = false) {
  return async (...args) => {
    try {
      const out = await fn(...args);
      if (!action) return out;
      // null от действия — не вышло (нет тайной сводки, не создан регион): так и говорим, а не ok: true.
      if (out === null) return { ok: false, reason: "не выполнено: нет тайной сводки карты или объекта" };
      if (out && typeof out === "object" && !Array.isArray(out) && "ok" in out) return out;
      return { ok: true, ...(out && typeof out === "object" && !Array.isArray(out) ? { result: out.id ?? out.uuid ?? true } : out !== undefined ? { result: out } : {}) };
    } catch (error) {
      console.warn(`${MODULE_ID} | API`, error);
      return { ok: false, reason: String(error?.message ?? error) };
    }
  };
}

export function buildApi(extra = {}) {
  const act = (fn) => safe(fn, true);
  const ask = (fn) => safe(fn, false);
  return {
    version: API_VERSION,
    getBrief: ask(getBrief), getCampaign: ask(getCampaign), resolve: ask(resolve), addressOf: ask(addressOf), links: ask(links),
    spawnPoints: ask(spawnPoints), capabilities,
    travel: act(travel), setMechanism: act(setMechanism), use: act(use), setState: act(setState), reveal: act(reveal),
    hazard: { place: act(placeHazard), clear: act(clearHazard) }, instantiate: act(instantiate), linkCampaign: act(linkCampaign),
    importCampaign: act((id, options = {}) => importCampaign(id, { ...options, listMaps: extra.listMaps, importMap: extra.importMap, importJournal: extra.importJournal })),
    resetPuzzle: act(resetPuzzle), resetTrap: act(resetTrap), rescale: act(rescale), press: act(press),
    placeSlots: act((sceneOrMap, options = {}) => placeSlots(sceneArg(sceneOrMap), options)), openSlotsDialog: (sceneOrMap) => openSlotsDialog(sceneArg(sceneOrMap)),
    reapply: act(async (sceneOrMap) => {
      const scene = sceneArg(sceneOrMap);
      const g = await reapplyGame(scene, await secretBrief(scene));
      await saveGame(scene, g);
      return { ok: true };
    }),
    mechanismInfo: ask(async (addrOrId) => { const { scene, id } = splitAddr(addrOrId); return mechanismInfo(await secretBrief(scene), id); }),
    openBrief: ask(openBrief), cacheOpen, ...extra
  };
}
