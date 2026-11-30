// Ловушки DAS с картами rpg-maker: эффект JB2A из источника в зону и отталкивание.
// DAS бросает за ловушку сам; мост только показывает полёт снаряда (модули анимации без токена-источника молчат)
// и толкает того, кто провалил спасбросок порыва ветра: это видно по сообщению броска dnd5e (type "save").
import { rpgmPlayTrapFx, rpgmPushToken } from "./trap-fx.mjs";

const MODULE_ID = "rpg-maker-bridge";
/** Сколько ждать спасброска после срабатывания: игрок может бросать сам. */
const PUSH_WAIT_MS = 120_000;
/** Ждущие толчка: id токена → { from, cells, ability, dc, until }. */
const pending = new Map();

/** Рамка региона по его прямоугольникам и многоугольникам, в px (без холста — по данным документа). */
export function regionBounds(region) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of region?.shapes ?? []) {
    if (s.hole) continue;
    if (s.type === "rectangle") {
      x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x + s.width); y1 = Math.max(y1, s.y + s.height);
    } else if (s.points?.length) {
      for (let i = 0; i < s.points.length; i += 2) {
        x0 = Math.min(x0, s.points[i]); x1 = Math.max(x1, s.points[i]);
        y0 = Math.min(y0, s.points[i + 1]); y1 = Math.max(y1, s.points[i + 1]);
      }
    }
  }
  if (!Number.isFinite(x0)) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const centerOf = (r) => (r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null);
const docOf = (t) => t?.document ?? t;

/** DAS: ловушка сработала (хук `darsh-loot.trapFired` у активного ГМа). */
export function onTrapFired({ actor, targets, region, effectRegion, source } = {}) {
  if (!game.users.activeGM?.isSelf) return;
  const own = actor?.flags?.[MODULE_ID];
  if (!own) return;
  const zone = regionBounds(effectRegion ?? region);
  const plate = regionBounds(region);
  const from = centerOf(regionBounds(source?.documentName === "Region" ? source : null))
    ?? (source?.documentName === "Tile" ? { x: source.x + source.width / 2, y: source.y + source.height / 2 } : null);
  const list = [...(targets ?? [])];
  try {
    // Старый флаг fx — просто список: тогда он играется на целях, как раньше.
    const fx = Array.isArray(own.fx) ? { bolt: [], beam: [], burst: own.fx } : own.fx;
    rpgmPlayTrapFx({ fx, from, area: zone ?? plate, targets: list, wide: !!own.wide });
  } catch (error) {
    console.warn(`${MODULE_ID} | эффект ловушки`, error);
  }
  const push = own.push;
  if (!push?.cells) return;
  const pushFrom = from ?? centerOf(plate);
  const until = Date.now() + PUSH_WAIT_MS;
  for (const t of list) pending.set(docOf(t).id, { from: pushFrom, cells: push.cells, ability: push.ability, dc: push.dc, until });
}

/** Сообщение спасброска dnd5e 6: type "save", system.ability; токен — говорящий или единственный токен актёра на сцене. */
export async function onSaveMessage(message) {
  if (!pending.size || !game.users.activeGM?.isSelf) return;
  if (message.type !== "save") return;
  const roll = message.rolls?.[0];
  if (!roll || !Number.isFinite(roll.total)) return;
  const { scene: sceneId, token: tokenId, actor: actorId } = message.speaker ?? {};
  const scene = game.scenes.get(sceneId) ?? canvas?.scene;
  if (!scene) return;
  const token = tokenId ? scene.tokens.get(tokenId) : scene.tokens.find((t) => t.actorId === actorId && pending.has(t.id));
  const wait = token && pending.get(token.id);
  if (!wait) return;
  if (Date.now() > wait.until) { pending.delete(token.id); return; }
  // Бросок засчитывается только от ГМа или владельца актёра: чужое сообщение не толкает токен.
  const author = message.author ?? message.user;
  if (!author || !(author.isGM || token.actor?.testUserPermission?.(author, "OWNER"))) return;
  if (message.system?.ability && wait.ability && message.system.ability !== wait.ability) return;
  pending.delete(token.id);
  const dc = wait.dc ?? roll.options?.target;
  if (roll.total >= dc) return;
  await rpgmPushToken(token, wait.from, wait.cells);
}

export function registerTraps() {
  Hooks.on("darsh-loot.trapFired", onTrapFired);
  Hooks.on("createChatMessage", (message) => {
    onSaveMessage(message).catch((error) => console.warn(`${MODULE_ID} | толчок ловушки`, error));
  });
}
