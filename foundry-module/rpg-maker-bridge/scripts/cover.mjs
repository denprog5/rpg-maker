// Автоукрытия dnd5e: при выборе цели считает укрытие методом углов из DMG
// (от лучшего угла клетки атакующего к четырём углам клетки цели) по стенам сцены и другим существам
// и ставит цели статус dnd5e «Укрытие». Стены предметов rpg-maker несут флаг cover (half | threeQuarters | total),
// для прочих стен уровень выводится из ограничений обзора и движения.

const MODULE_ID = "rpg-maker-bridge";
const RANK = { none: 0, half: 1, threeQuarters: 2, total: 3 };
export const COVER_STATUS = { 1: "coverHalf", 2: "coverThreeQuarters", 3: "coverTotal" };
const LABEL = ["без укрытия", "укрытие ½ · +2 КД", "укрытие ¾ · +5 КД", "полное укрытие"];
const COLOR = [0xd8d8d8, 0xffd27a, 0xff9a3a, 0xff4d4d];

/** Насколько стена укрывает: 0 — никак, 1 — половинное, 2 — три четверти, 3 — полное. */
export function wallCoverRank(doc) {
  const S = CONST.EDGE_SENSE_TYPES;
  if (doc.door && doc.ds === CONST.WALL_DOOR_STATES.OPEN) return 0;
  const own = doc.flags?.[MODULE_ID]?.cover;
  if (own && own in RANK) return RANK[own];
  if (doc.sight === S.NORMAL) return 3;
  if (doc.sight === S.LIMITED || doc.sight === S.PROXIMITY || doc.sight === S.DISTANCE) return 2;
  if (doc.move) return 1;
  return 0;
}

function crosses(a, b, c, d) {
  const cross = (o, p, q) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  const e = 1e-6;
  return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

function corners(b, inset) {
  return [
    { x: b.x + inset, y: b.y + inset }, { x: b.x + b.width - inset, y: b.y + inset },
    { x: b.x + b.width - inset, y: b.y + b.height - inset }, { x: b.x + inset, y: b.y + b.height - inset }
  ];
}

function rectEdges(b) {
  const p = corners(b, 0);
  return p.map((q, i) => [q, p[(i + 1) % 4]]);
}

function onLevel(doc, levelId) {
  if (!levelId) return true;
  const levels = doc.levels;
  if (!levels || !levels.size) return true;
  return levels.has(levelId);
}

/**
 * Препятствия между атакующим и целью: отрезки с рангом укрытия.
 * Существа дают половинное укрытие (DMG), сами атакующий и цель не считаются.
 */
function obstacles(scene, attacker, target) {
  const levelId = attacker.document.level ?? null;
  const out = [];
  for (const wall of scene.walls) {
    if (!onLevel(wall, levelId)) continue;
    const rank = wallCoverRank(wall);
    if (!rank) continue;
    const [x0, y0, x1, y1] = wall.c;
    out.push({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, rank });
  }
  for (const token of canvas.tokens.placeables) {
    if (token === attacker || token === target || token.document.hidden) continue;
    if (token.actor?.statuses?.has?.("dead")) continue;
    const b = token.bounds;
    const shrink = Math.min(b.width, b.height) * 0.1;
    const inner = new PIXI.Rectangle(b.x + shrink, b.y + shrink, b.width - 2 * shrink, b.height - 2 * shrink);
    for (const [a, c] of rectEdges(inner)) out.push({ a, b: c, rank: 1 });
  }
  return out;
}

/** Укрытие цели от атакующего: 0–3. */
export function computeCover(attacker, target) {
  const scene = canvas.scene;
  const list = obstacles(scene, attacker, target);
  let best = 3;
  for (const a of corners(attacker.bounds, 1)) {
    let blocked = 0;
    let cap = 0;
    let allTotal = true;
    for (const t of corners(target.bounds, 1)) {
      let strongest = 0;
      for (const o of list) if (o.rank > strongest && crosses(a, t, o.a, o.b)) strongest = o.rank;
      if (strongest) { blocked++; cap = Math.max(cap, strongest); }
      if (strongest < 3) allTotal = false;
    }
    let rank;
    if (allTotal) rank = 3;
    else if (!blocked) rank = 0;
    else if (blocked <= 2) rank = 1;
    else rank = cap >= 2 ? 2 : 1;
    best = Math.min(best, rank);
    if (!best) break;
  }
  return best;
}

const applied = new Map(); // tokenUuid -> { rank, by: id пользователя, чей выбор цели поставил статус }, только у ГМа

async function setCover(tokenDoc, rank, by = game.user.id) {
  const actor = tokenDoc?.actor;
  if (!actor) return;
  for (const [r, id] of Object.entries(COVER_STATUS)) {
    if (!CONFIG.statusEffects.some((s) => s.id === id)) continue;
    const want = Number(r) === rank;
    if (want !== actor.statuses.has(id)) await actor.toggleStatusEffect(id, { active: want });
  }
  if (rank) applied.set(tokenDoc.uuid, { rank, by }); else applied.delete(tokenDoc.uuid);
}

async function clearCover(tokenDoc) {
  if (!applied.has(tokenDoc.uuid)) return;
  await setCover(tokenDoc, 0);
}

function request(type, tokenDoc, rank = 0, attackerDoc = null) {
  if (game.user.isGM) return type === "set" ? setCover(tokenDoc, rank) : clearCover(tokenDoc);
  game.socket.emit(`module.${MODULE_ID}`, { type, uuid: tokenDoc.uuid, rank, attacker: attackerDoc?.uuid ?? null });
}

/**
 * Запрос игрока ГМу. Игроку не доверяем: статус ставится только токену сцены, который отправитель сейчас
 * выбрал целью, а укрытие ГМ пересчитывает сам от токена, которым отправитель владеет. Цели игрока видны ГМу
 * только на открытой у него сцене, поэтому на другой сцене запрос отклоняется.
 */
async function onSocket(msg, userId) {
  if (!game.users.activeGM?.isSelf || !msg?.uuid || typeof msg.uuid !== "string") return;
  const sender = game.users.get(userId);
  if (!sender) return;
  const doc = await fromUuid(msg.uuid);
  if (doc?.documentName !== "Token" || doc.parent !== canvas.scene) return;
  const targeted = [...sender.targets].some((t) => t.document === doc);
  // Снять статус может только тот, чей выбор цели его поставил: иначе игрок снимал бы укрытие, поставленное по выбору
  // другого. Список целей отправителя здесь не проверяем — снятие цели может дойти до ГМа позже этого сообщения.
  if (msg.type === "clear") return applied.get(doc.uuid)?.by === sender.id ? clearCover(doc) : undefined;
  if (msg.type !== "set") return;
  if (!targeted) return;
  const attacker = typeof msg.attacker === "string" ? await fromUuid(msg.attacker) : null;
  if (attacker?.documentName !== "Token" || attacker.parent !== canvas.scene || !attacker.testUserPermission(sender, "OWNER")) return;
  if (!attacker.object || !doc.object) return;
  await setCover(doc, computeCover(attacker.object, doc.object), sender.id);
}

function enabled() {
  try { return game.settings.get(MODULE_ID, "autoCover"); } catch { return true; }
}

function evaluate(target) {
  const attacker = canvas.tokens.controlled.find((t) => t !== target);
  if (!attacker || !target?.actor) return;
  const rank = computeCover(attacker, target);
  canvas.interface?.createScrollingText?.(target.center, LABEL[rank], {
    anchor: CONST.TEXT_ANCHOR_POINTS.TOP, fontSize: 26, fill: COLOR[rank], stroke: 0x000000, strokeThickness: 4, jitter: 0
  });
  request("set", target.document, rank, attacker.document);
}

export function registerCover() {
  game.settings.register(MODULE_ID, "autoCover", {
    name: "Автоукрытия при выборе цели",
    hint: "Считать укрытие цели методом углов (DMG) по стенам и существам и ставить статус dnd5e «Укрытие».",
    scope: "world", config: true, type: Boolean, default: true
  });

  Hooks.once("ready", () => {
    game.socket.on(`module.${MODULE_ID}`, onSocket);
  });

  Hooks.on("targetToken", (user, token, targeted) => {
    if (!enabled() || user.id !== game.user.id) return;
    if (targeted) evaluate(token);
    else if (!token.targeted.size) request("clear", token.document);
  });

  // Атакующий или цель сдвинулись — пересчитать для своих целей.
  Hooks.on("updateToken", (doc, changes) => {
    if (!enabled() || !("x" in changes || "y" in changes)) return;
    const moved = doc.object;
    const mine = canvas.tokens.controlled.includes(moved);
    for (const target of game.user.targets) {
      if (mine || target === moved) evaluate(target);
    }
  });

  // Новый ход — снять выставленные автоматически укрытия.
  Hooks.on("updateCombat", (combat, changes) => {
    if (!game.users.activeGM?.isSelf || !("turn" in changes || "round" in changes)) return;
    for (const uuid of [...applied.keys()]) fromUuid(uuid).then((doc) => doc && clearCover(doc));
  });
}
