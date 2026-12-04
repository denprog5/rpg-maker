// Переходы между картами кампании: дверь в дом, спуск в пещеру, дорога на соседнюю карту.
// Регион перехода хранит только данные; куда он ведёт (destination — UUID региона прибытия, возможно в другой сцене),
// мост записывает при связывании кампании (api.linkCampaign). Переход делает активный ГМ: только он создаёт токены
// в чужой сцене. Игрока он спрашивает через запрос пользователю; режим party ведёт всю группу и переключает сцену.
import { CHECK_LABEL, emit, escapeHtml, fetchJson, flagOf, gameOf, gmIds, isActiveGM, mapDirs, MODULE_ID, ownersOf, saveGame, warnGM } from "./store.mjs";
import { regionBounds } from "./traps.mjs";

const displaced = (event) => event?.data?.movement?.passed?.waypoints?.at(-1)?.action === "displace";
export const CONFIRM_QUERY = `${MODULE_ID}.confirm`;

/** Запрос игроку «перейти?»: показывается у того, кто двигал токен. */
export async function confirmDialog({ title, text }) {
  const DialogV2 = foundry.applications.api.DialogV2;
  return DialogV2.confirm({ window: { title: title ?? "Переход" }, content: `<p>${escapeHtml(text)}</p>`, rejectClose: false, modal: false });
}

export function registerPortalQuery() {
  CONFIG.queries ??= {};
  CONFIG.queries[CONFIRM_QUERY] = async (data) => !!(await confirmDialog(data));
}

/** Спросить пользователя: себя — диалогом, другого — запросом (ждём минуту). */
async function ask(user, data) {
  if (!user || user.isSelf) return !!(await confirmDialog(data));
  try {
    return !!(await user.query(CONFIRM_QUERY, data, { timeout: 60_000 }));
  } catch {
    return false;
  }
}

/** Группа: токены персонажей игроков на сцене (на том же этаже), не скрытые. Без игроков — сам токен. */
export function partyTokens(scene, token) {
  const sameLevel = (t) => !token.level || !t.level || t.level === token.level;
  const party = scene.tokens.filter((t) => !t.hidden && t.actor?.hasPlayerOwner && sameLevel(t));
  return party.some((t) => t.id === token.id) ? party : [token, ...party];
}

const norm = (v) => String(v ?? "").trim().toLowerCase();

let keyCache = { id: null, names: null };

/**
 * Названия ключей кампании { id: название } — только у ГМа, из тайной сводки кампании. В поведении региона лежит лишь
 * id ключа: сцену читают клиенты игроков, а название ключа («Ключ от хода контрабандистов») выдало бы тайну.
 */
export async function keyNames() {
  const id = game.settings?.get?.(MODULE_ID, "campaign");
  if (!id || !game.user?.isGM) return {};
  if (keyCache.id === id && keyCache.names) return keyCache.names;
  const { gm } = await mapDirs(`campaign--${id}`);
  const secret = gm ? await fetchJson(`${gm}/campaign-brief.secret.json`).catch(() => null) : null;
  const names = Object.fromEntries((secret?.keys ?? []).filter((k) => k.name).map((k) => [k.id, k.name]));
  if (secret) keyCache = { id, names };
  return names;
}

/** Сводку кампании перезагрузили или связали заново — названия ключей читаются снова. */
export const forgetKeys = () => { keyCache = { id: null, names: null }; };

/**
 * Ключ в инвентаре у любого из идущих: предмет с identifier или именем, равным id ключа, либо с названием ключа
 * из кампании (lock.name — его подставляет ГМ-клиент из тайной сводки, в данных региона названия нет).
 */
export function keyItem(tokens, lock) {
  const id = norm(lock.key), name = norm(lock.name);
  for (const t of tokens) {
    const item = t.actor?.items?.find?.((it) => {
      const n = norm(it.name);
      return (id && (n === id || norm(it.system?.identifier) === id)) || (name && n === name);
    });
    if (item) return item;
  }
  return null;
}

export const hasKey = (tokens, lock) => !!keyItem(tokens, lock);

/** Режим перехода: «по одному» — только если так задано; пусто — вся группа (решение владельца для v2). */
export const partyMode = (T) => T.mode !== "token";

/** Шаг в регион перехода. */
export async function onPortal(T, { scene, region, event }) {
  if (displaced(event)) return;
  const token = event.data?.token;
  if (!token) return;
  if (event.user?.isSelf && T.destination) token.stopMovement?.();
  if (!isActiveGM()) return;
  return travel(scene, region, T, { token, user: event.user });
}

/**
 * Перейти: проверить замок, спросить, перенести токен или группу в регион прибытия, переключить сцену.
 * options.force — без вопроса и без замка (API, ГМ ведёт группу сам); options.keys — откуда брать названия ключей.
 */
export async function travel(scene, region, T, { token, user = null, force = false, tokens = null, keys = keyNames } = {}) {
  const name = T.portal || region?.name || "переход";
  if (!T.destination) {
    await ChatMessage.create({ speaker: { alias: "rpg-maker" }, whisper: game.users.filter((u) => u.isGM).map((u) => u.id),
      content: `<p>Переход <strong>${escapeHtml(name)}</strong> не связан: загрузите кампанию (<code>rpgm campaign deploy</code>) и свяжите её в мире.</p>` });
    return { ok: false, reason: "unlinked" };
  }
  const dest = await fromUuid(T.destination).catch(() => null);
  if (!dest) {
    ui.notifications?.warn(`rpg-maker: нет места прибытия ${T.destination}`);
    return { ok: false, reason: "missing" };
  }
  const group = partyMode(T);
  const party = tokens ?? (group ? partyTokens(scene, token) : [token]);
  const veto = Hooks.call("rpgMakerBridge.portalRequest", { scene, region, portal: T, token, tokens: party, user, destination: dest });
  if (veto === false) return { ok: false, reason: "vetoed" };

  const stored = gameOf(scene);
  const state = (stored.portals[T.portal] ??= {});
  if (T.lock && !state.unlocked && !force) {
    let opened = false, how = "";
    // Название ключа знает только ГМ-клиент (переход выполняет он): игроку до открытия оно не показывается.
    const keyName = (T.lock.key && (await keys().catch(() => ({})))[T.lock.key]) || T.lock.key;
    // В общее сообщение идёт имя предмета, который игроки и так держат в руках, а не название ключа из кампании.
    const item = T.lock.key ? keyItem(party, { key: T.lock.key, name: keyName }) : null;
    if (item) { opened = true; how = `ключ «${item.name}»`; }
    else if (T.lock.dc) {
      const skill = T.lock.skill || "ath";
      const roll = token.actor?.rollSkill ? (await token.actor.rollSkill({ skill, target: T.lock.dc }, { configure: false }))?.[0] : null;
      if (roll && roll.total >= T.lock.dc) { opened = true; how = `${CHECK_LABEL[skill] ?? skill} ${roll.total}`; }
    }
    if (!opened) {
      await ChatMessage.create({ speaker: { alias: name }, whisper: ownersOf(token), content: `<p><em>Заперто${T.lock.key ? ": нужен ключ" : ""}.</em></p>` });
      if (T.lock.key) await ChatMessage.create({ speaker: { alias: "rpg-maker" }, whisper: gmIds(), content: `<p>Переход <strong>${escapeHtml(name)}</strong> заперт: нужен ключ «${escapeHtml(keyName)}».</p>` });
      return { ok: false, reason: "locked" };
    }
    state.unlocked = true;
    await saveGame(scene, stored);
    await ChatMessage.create({ speaker: { alias: name }, content: `<p>${escapeHtml(token.name)} открывает проход (${escapeHtml(how)}).</p>` });
  }

  const other = dest.parent && dest.parent !== scene;
  if (other) game.scenes?.preload?.(dest.parent.id);
  if (T.ask && !force) {
    const where = other ? (dest.parent.navName || dest.parent.name) : dest.name;
    const ok = await ask(user, { title: name, text: `${group ? "Вся группа" : token.name} переходит: ${where}?` });
    if (!ok) return { ok: false, reason: "declined" };
  }
  // Глобальная карта: группа — одна фишка отряда (актёр dnd5e «группа»), обратно — фишки участников.
  // Перенос может не выйти (нет прав, занято место прибытия, сцена удалена): мост не падает, ГМ видит причину.
  let moved;
  try {
    const overland = other && group ? await overlandTravel(scene, dest, party) : null;
    moved = overland ?? await dest.teleportTokens(party, { placement: "random", snap: true, avoidOccupied: true });
  } catch (error) {
    console.error(`${MODULE_ID} | переход ${name}`, error);
    warnGM(`переход «${name}» не удался: ${error?.message ?? error}`);
    return { ok: false, reason: "failed" };
  }
  if (other) {
    // Группа — сцена становится активной для всех; один токен — переносим тех, кто его видит.
    if (group) await dest.parent.activate();
    else dest.parent.pullUsers?.(game.users.filter((u) => u.active && !u.isGM && token.testUserPermission?.(u, "OWNER")));
  }
  emit("portalDone", { from: scene, to: dest.parent, portal: T, tokens: [...(moved?.values?.() ?? moved ?? [])] });
  return { ok: true, scene: dest.parent, region: dest };
}

/** Найти регион перехода на сцене по id перехода. */
export function portalRegion(scene, portalId) {
  return scene.regions.find((r) => flagOf(r, "portal") === portalId && !flagOf(r, "arrive")) ?? null;
}

export const portalSystem = (region) => region?.behaviors?.find?.((b) => b.type === `${MODULE_ID}.portal`)?.system ?? null;

// ── Отряд на глобальной карте ──

const scaleOf = (scene) => flagOf(scene, "scale") ?? "tactical";
const membersOf = (group) => [...(group?.system?.members ?? [])].map((m) => m?.actor ?? m).filter((a) => a?.id);

/** Актёр-группа dnd5e, в которой есть хотя бы один из идущих. */
export function groupActorFor(tokens) {
  const ids = new Set(tokens.map((t) => t.actor?.id).filter(Boolean));
  const groups = game.actors?.filter?.((a) => a.type === "group") ?? [];
  return groups.find((g) => membersOf(g).some((a) => ids.has(a.id))) ?? (ids.size ? null : groups[0] ?? null);
}

/** Клетки внутри региона прибытия по сетке сцены: сюда встают фишки участников. */
function cellsIn(region, n) {
  const b = regionBounds(region) ?? { x: 0, y: 0, width: 0, height: 0 };
  const size = region.parent?.grid?.size ?? 100;
  const out = [];
  for (let y = b.y; y + size <= b.y + b.height + 1 && out.length < n; y += size) {
    for (let x = b.x; x + size <= b.x + b.width + 1 && out.length < n; x += size) out.push({ x, y });
  }
  // Регион меньше клетки (место на глобальной карте): фишка встаёт в его центр.
  const c = { x: Math.round(b.x + b.width / 2 - size / 2), y: Math.round(b.y + b.height / 2 - size / 2) };
  while (out.length < n) out.push({ ...c });
  return out;
}

/**
 * Перенос группы с участием глобальной карты. На неё — фишка отряда в место прибытия, фишки персонажей (связанных
 * с актёром) убираются со сцены, которую группа покинула. С неё — фишки участников отряда в клетках прибытия.
 * Нет актёра-группы — null: переход идёт обычным переносом всех фишек.
 */
export async function overlandTravel(scene, dest, party) {
  const to = dest.parent;
  const toOverland = scaleOf(to) === "overland", fromOverland = scaleOf(scene) === "overland";
  if (!toOverland && !fromOverland) return null;
  const group = groupActorFor(party);
  if (!group) return null;
  if (toOverland) {
    const [cell] = cellsIn(dest, 1);
    const existing = to.tokens.find((t) => t.actor?.id === group.id);
    const token = existing
      ? (await existing.update({ x: cell.x, y: cell.y }, { animate: false }), existing)
      : (await to.createEmbeddedDocuments("Token", [(await group.getTokenDocument({ x: cell.x, y: cell.y })).toObject()]))[0];
    const linked = party.filter((t) => t.actorLink && t.actor?.id !== group.id).map((t) => t.id);
    if (linked.length) await scene.deleteEmbeddedDocuments("Token", linked);
    const left = party.filter((t) => !t.actorLink && t.actor?.id !== group.id);
    if (left.length) warnGM(`на сцене «${scene.name}» остались несвязанные фишки: ${left.map((t) => t.name).join(", ")}`);
    return [token];
  }
  const members = membersOf(group);
  if (!members.length) { warnGM(`у группы «${group.name}» нет участников`); return null; }
  const cells = cellsIn(dest, members.length);
  const out = [];
  const create = [];
  const level = [...(dest.levels ?? [])][0];
  members.forEach((actor, i) => {
    const at = { ...cells[i], ...(level ? { level } : {}) };
    const existing = to.tokens.find((t) => t.actor?.id === actor.id);
    if (existing) out.push(existing.update(at, { animate: false }).then(() => existing));
    else create.push(actor.getTokenDocument(at).then((d) => d.toObject()));
  });
  const created = create.length ? await to.createEmbeddedDocuments("Token", await Promise.all(create)) : [];
  return [...(await Promise.all(out)), ...created];
}
