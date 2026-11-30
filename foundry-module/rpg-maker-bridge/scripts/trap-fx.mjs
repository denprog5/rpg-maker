// Общий код ловушек: эффекты JB2A от источника и отталкивание. Модуль-мост импортирует этот файл, а сборка rpg-maker
// вставляет его же текст (без export) в запасные скрипты регионов — один код для DAS и для ядра.
// Только объявления функций: никаких import и кода верхнего уровня.

/** Первый эффект списка, который есть в базе Sequencer (бесплатный JB2A или Patreon). */
export function rpgmPickFx(list) {
  if (!globalThis.Sequencer || !list?.length) return null;
  return list.find((f) => globalThis.Sequencer.Database.entryExists(f)) ?? null;
}

/**
 * Эффект ловушки. fx: { bolt, beam, burst } — снаряд из источника, луч через зону, вспышка в зоне.
 * from: точка источника в px или null; area: { x, y, width, height } в px; wide: эффект на всю зону, а не на каждую цель.
 */
export function rpgmPlayTrapFx({ fx, from, area, targets = [], wide = false }) {
  if (!globalThis.Sequence || !fx || !area) return null;
  const bolt = rpgmPickFx(fx.bolt);
  const beam = rpgmPickFx(fx.beam);
  const burst = rpgmPickFx(fx.burst);
  if (!bolt && !beam && !burst) return null;
  const center = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  const at = (t) => t?.object ?? t;
  const seq = new globalThis.Sequence();
  if (beam && from) {
    // Луч — от источника до дальнего края зоны вдоль её длинной стороны.
    const far = area.width >= area.height
      ? { x: from.x <= center.x ? area.x + area.width : area.x, y: center.y }
      : { x: center.x, y: from.y <= center.y ? area.y + area.height : area.y };
    seq.effect().file(beam).atLocation(from).stretchTo(far);
  } else if (bolt && from) {
    if (wide) seq.effect().file(bolt).atLocation(from).stretchTo(center).waitUntilFinished(-400);
    else for (const t of targets) seq.effect().file(bolt).atLocation(from).stretchTo(at(t));
  }
  if (burst) {
    if (wide) seq.effect().file(burst).atLocation(center).size({ width: area.width, height: area.height });
    else for (const t of targets) seq.effect().file(burst).atLocation(at(t)).size(2, { gridUnits: true });
  }
  return seq.play();
}

/**
 * Толкнуть токен от точки from на cells клеток по одной из восьми сторон. Шаг за шагом с проверкой стен:
 * у стены токен останавливается. Возвращает true, если сдвинул.
 */
export async function rpgmPushToken(token, from, cells) {
  const doc = token?.document ?? token;
  const scene = doc?.parent;
  if (!scene || !from || !(cells > 0)) return 0;
  const size = scene.grid.size;
  const w = doc.width * size;
  const h = doc.height * size;
  const c = { x: doc.x + w / 2, y: doc.y + h / 2 };
  let dx = c.x - from.x;
  const dy = c.y - from.y;
  if (!dx && !dy) dx = 1;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const step = { x: ax >= ay / 2 ? Math.sign(dx) : 0, y: ay >= ax / 2 ? Math.sign(dy) : 0 };
  const backend = globalThis.CONFIG?.Canvas?.polygonBackends?.move;
  const level = typeof doc.level === "string" ? scene.levels?.get?.(doc.level) : doc.level;
  const dim = scene.dimensions ?? {};
  let end = c;
  let moved = 0;
  for (let i = 1; i <= cells; i++) {
    const next = { x: c.x + step.x * size * i, y: c.y + step.y * size * i };
    if (next.x < 0 || next.y < 0 || (dim.width && next.x > dim.width) || (dim.height && next.y > dim.height)) break;
    let blocked = false;
    try {
      blocked = !!backend?.testCollision(end, next, { type: "move", mode: "any", ...(level ? { level } : {}) });
    } catch {
      blocked = false;
    }
    if (blocked) break;
    end = next;
    moved = i;
  }
  if (!moved) return 0;
  await doc.update({ x: end.x - w / 2, y: end.y - h / 2 });
  return moved;
}
