// Состояние игры на сцене и тайная сводка карты.
// Состояние (механизмы, головоломки, ловушки, состояния карты, открытое) — флаг сцены rpg-maker-bridge.game:
// обновление карты его не стирает. Тайная сводка gm-brief.secret.json лежит в папке gm-<случайное имя>; её находит
// и читает только клиент ГМа (файловый браузер), держит в памяти и в данные мира не пишет.

export const MODULE_ID = "rpg-maker-bridge";
export const MAPS_ROOT = "assets/maps";

export const emptyGame = () => ({ mechanisms: {}, puzzles: {}, traps: {}, states: {}, hazards: {}, revealed: {}, portals: {} });

/** Флаг без getFlag: модуль может быть выключен (макрос), тогда getFlag с его scope бросает ошибку. */
export function flagOf(doc, key) {
  try {
    return doc.getFlag(MODULE_ID, key);
  } catch {
    return doc?.flags?.[MODULE_ID]?.[key];
  }
}

export function gameOf(scene) {
  const g = foundry.utils.deepClone(flagOf(scene, "game") ?? {});
  return { ...emptyGame(), ...g };
}

/** Записать состояние целиком: вложенные ключи, которых нет в новом, удаляются (ForcedReplacement Foundry 14). */
export async function saveGame(scene, game) {
  const ops = globalThis.foundry?.data?.operators;
  if (ops?.ForcedReplacement) return scene.update({ flags: { [MODULE_ID]: { game: ops.ForcedReplacement.create(game) } } });
  await scene.unsetFlag?.(MODULE_ID, "game");
  return scene.setFlag(MODULE_ID, "game", game);
}

/** Изменить состояние: fn получает копию и правит её. */
export async function updateGame(scene, fn) {
  const game = gameOf(scene);
  const out = (await fn(game)) ?? game;
  await saveGame(scene, out);
  return out;
}

export const isActiveGM = () => !!game.users?.activeGM?.isSelf;

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
}

export function filePicker() {
  return foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
}

export async function fetchJson(path) {
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/** Кому шептать находку: владельцам токена и ГМам. */
export function ownersOf(tok) {
  return game.users.filter((u) => u.isGM || tok?.actor?.testUserPermission?.(u, "OWNER")).map((u) => u.id);
}

export const gmIds = () => game.users.filter((u) => u.isGM).map((u) => u.id);

export const CHECK_LABEL = {
  prc: "Восприятие", inv: "Расследование", slt: "Ловкость рук", thief: "воровские инструменты", ath: "Атлетика", acr: "Акробатика",
  arc: "Магия", rel: "Религия", sur: "Выживание", nat: "Природа", his: "История", ste: "Скрытность"
};

// ── Сводки ──

const secretCache = new Map();
const openCache = new Map();

/** Папка сборки карты: где лежит открытая сводка, и папка ГМа с тайной. */
export async function mapDirs(mapId) {
  const base = `${MAPS_ROOT}/${mapId}`;
  let gm = null;
  try {
    const dirs = (await filePicker().browse("data", base)).dirs ?? [];
    const found = [];
    for (const d of dirs.filter((x) => /\/gm-[0-9a-f]+$/.test(x))) {
      const m = await fetchJson(`${d}/manifest.json`).catch(() => null);
      if (m) found.push({ d, m });
    }
    gm = found.sort((a, b) => String(b.m.builtAt ?? "").localeCompare(String(a.m.builtAt ?? "")))[0]?.d ?? null;
  } catch {
    gm = null;
  }
  return { base, gm };
}

/** Чья сводка у сцены: копия по шаблону (api.instantiate) читает сводку карты-шаблона. */
export const briefIdOf = (scene) => (scene ? flagOf(scene, "instanceOf") ?? flagOf(scene, "mapId") : null);

/** Открытая сводка карты (её может прочесть и игрок). */
export async function openBrief(mapId) {
  if (openCache.has(mapId)) return openCache.get(mapId);
  const brief = await fetchJson(`${MAPS_ROOT}/${mapId}/gm-brief.json`).catch(() => null);
  if (brief) openCache.set(mapId, brief);
  return brief;
}

/**
 * Тайная сводка: только у ГМа. buildHash сверяется со сценой — после обновления карты читается свежая.
 * Без доступа к файловому браузеру (игрок) или без файла — null.
 */
export async function secretBrief(scene) {
  const mapId = briefIdOf(scene);
  if (!mapId || !game.user?.isGM) return null;
  const hash = flagOf(scene, "buildHash");
  const cached = secretCache.get(mapId);
  if (cached && (!hash || cached.build === hash)) return cached;
  const { gm } = await mapDirs(mapId);
  if (!gm) return null;
  const brief = await fetchJson(`${gm}/gm-brief.secret.json`).catch(() => null);
  if (brief) secretCache.set(mapId, brief);
  return brief;
}

/** Положить тайную сводку в память без сети (импорт, тесты). */
export function cacheSecret(mapId, brief) {
  if (brief) secretCache.set(mapId, brief); else secretCache.delete(mapId);
}

export function cacheOpen(mapId, brief) {
  if (brief) openCache.set(mapId, brief); else openCache.delete(mapId);
}

/** Сводка ГМа: открытая и тайная части одним объектом. Игроку — только открытая. */
export async function fullBrief(scene) {
  const mapId = briefIdOf(scene);
  const open = await openBrief(mapId);
  const secret = await secretBrief(scene);
  return { ...(open ?? {}), secret: secret ?? null };
}

/**
 * Хуки моста для ИИ-мастера и макросов: rpgMakerBridge.<name>. Список — в docs/foundry-mechanics.md.
 * mechanismChanged, puzzleSolved, plateChanged, mapStateChanged, hazardEntered, trapTriggered, portalRequest, portalDone, imported.
 */
export function emit(name, data) {
  try { globalThis.Hooks?.callAll?.(`rpgMakerBridge.${name}`, data); } catch (error) { console.warn(`${MODULE_ID} | хук ${name}`, error); }
}

export function warnGM(text) {
  if (game.user?.isGM) globalThis.ui?.notifications?.warn(`rpg-maker: ${text}`);
  console.warn(`${MODULE_ID} | ${text}`);
}
