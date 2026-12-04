// Эффекты механизмов, головоломок и состояний карты: дверь, регион, тайл, свет, звук, опасная зона, переход,
// раскрытие тайного, реплика и каскад в другой механизм или состояние. Цели — готовые id документов из тайной
// сводки (сборка посчитала их сама), поэтому мост не знает формулу id и не читает решения из данных сцены.
import { conditionMet, inverseSet } from "./rules.mjs";
import { emit, escapeHtml, flagOf, gameOf, gmIds, saveGame, secretBrief, warnGM } from "./store.mjs";

const DOOR = { NONE: 0, DOOR: 1, SECRET: 2 };
const DS = { CLOSED: 0, OPEN: 1, LOCKED: 2 };
const VISIBLE = 2;
const HIDDEN = 0;

const embedded = (scene, type) => scene.getEmbeddedCollection?.(type) ?? null;
const docIn = (scene, type, id) => embedded(scene, type)?.get?.(id) ?? null;

async function setBehaviors(region, on) {
  const list = [...(region.behaviors ?? [])].filter((b) => b.disabled === on);
  if (list.length) await region.updateEmbeddedDocuments("RegionBehavior", list.map((b) => ({ _id: b.id, disabled: !on })));
}

/** Значки неоткрытых мест глобальной карты: тайлы с флагом revealWith открываются вместе с переходом. */
async function revealTiles(scene, portalId) {
  if (!portalId) return;
  const tiles = embedded(scene, "Tile")?.filter?.((t) => flagOf(t, "revealWith") === portalId && t.hidden) ?? [];
  if (tiles.length) await scene.updateEmbeddedDocuments("Tile", tiles.map((t) => ({ _id: t.id, hidden: false })));
}

/** Механизм по id: открытая часть (без эффектов) и тайная (эффекты, проверка, предмет). */
export function mechanismInfo(secret, id) {
  if (!secret) return null;
  const hidden = (secret.hiddenMechanisms ?? []).find((m) => m.id === id);
  if (hidden) return hidden;
  const key = Object.keys(secret.mechanisms ?? {}).find((addr) => addr.split("/").at(-1) === id);
  return key ? { addr: key, id, ...secret.mechanisms[key] } : null;
}

export const puzzleInfo = (secret, id) => (secret?.puzzles ?? []).find((p) => p.id === id || p.addr === id) ?? null;
export const trapInfo = (secret, id) => (secret?.traps ?? []).find((t) => t.id === id || t.addr === id) ?? null;
export const stateInfo = (secret, id) => (secret?.states ?? []).find((s) => s.id === id) ?? null;

/**
 * Выполнить эффект. ctx: { secret, game, silent, depth, who }. silent — восстановление после обновления карты:
 * без реплик, звуков и каскадов (их итог уже в состоянии игры). game меняется на месте; сохраняет вызывающий.
 */
export async function applyEffect(scene, effect, ctx) {
  const { target, doc, set } = effect;
  const silent = !!ctx.silent;
  switch (target) {
    case "door": {
      const wall = doc && docIn(scene, "Wall", doc.id);
      if (!wall) return warnGM(`эффект: нет двери ${effect.id}`);
      const data = set === "open" ? { ds: DS.OPEN, ...(wall.door === DOOR.SECRET ? { door: DOOR.DOOR } : {}) }
        : set === "closed" ? { ds: DS.CLOSED, ...(wall.door === DOOR.NONE ? { door: DOOR.DOOR } : {}) }
          : set === "locked" ? { ds: DS.LOCKED } : set === "secret" ? { door: DOOR.SECRET, ds: DS.CLOSED } : null;
      if (data) await scene.updateEmbeddedDocuments("Wall", [{ _id: wall.id, ...data }]);
      return;
    }
    case "region":
    case "portal": {
      const region = doc && docIn(scene, "Region", doc.id);
      if (!region) return warnGM(`эффект: нет региона ${effect.id}`);
      const on = set === "on";
      await setBehaviors(region, on);
      if (target === "portal" && on && region.visibility !== VISIBLE) await region.update({ visibility: VISIBLE });
      if (target === "portal" && on) await revealTiles(scene, flagOf(region, "portal"));
      if (target === "portal") ctx.game.portals[effect.id] = { ...(ctx.game.portals[effect.id] ?? {}), on };
      return;
    }
    case "hazard": {
      const region = doc && docIn(scene, "Region", doc.id);
      if (!region) return warnGM(`эффект: нет опасной зоны ${effect.id}`);
      const on = set === "on";
      await setBehaviors(region, on);
      await region.update({ visibility: on ? VISIBLE : HIDDEN });
      ctx.game.hazards[effect.id] = on;
      return;
    }
    case "tile": {
      const tile = doc && docIn(scene, "Tile", doc.id);
      if (!tile) return warnGM(`эффект: нет тайла ${effect.id}`);
      await scene.updateEmbeddedDocuments("Tile", [{ _id: tile.id, hidden: set === "hidden" }]);
      return;
    }
    case "light": {
      const light = doc && docIn(scene, "AmbientLight", doc.id);
      if (!light) return warnGM(`эффект: нет света ${effect.id}`);
      await scene.updateEmbeddedDocuments("AmbientLight", [{ _id: light.id, hidden: set === "off" }]);
      return;
    }
    case "sound": {
      const sound = doc && docIn(scene, "AmbientSound", doc.id);
      if (sound && set !== "play") return scene.updateEmbeddedDocuments("AmbientSound", [{ _id: sound.id, hidden: set === "off" }]);
      if (silent) return;
      const src = sound?.path ?? effect.id;
      if (/[./]/.test(src)) globalThis.foundry?.audio?.AudioHelper?.play({ src, volume: 0.8, autoplay: true, loop: false }, true);
      return;
    }
    case "reveal": {
      if (!doc) return warnGM(`эффект: нечего открыть — ${effect.id}`);
      ctx.game.revealed[doc.id] = true;
      if (doc.type === "Wall") {
        const wall = docIn(scene, "Wall", doc.id);
        if (wall && wall.door === DOOR.SECRET) await scene.updateEmbeddedDocuments("Wall", [{ _id: wall.id, door: DOOR.DOOR }]);
        return;
      }
      const region = docIn(scene, "Region", doc.id);
      if (!region) return;
      await setBehaviors(region, true);
      if (region.visibility !== VISIBLE) await region.update({ visibility: VISIBLE });
      await revealTiles(scene, flagOf(region, "portal"));
      return;
    }
    case "say": {
      if (silent) return;
      const text = String(effect.say ?? "");
      return globalThis.ChatMessage?.create({
        speaker: { alias: ctx.who ?? "rpg-maker" }, content: `<p>${escapeHtml(text)}</p>`, ...(effect.gm ? { whisper: gmIds() } : {})
      });
    }
    case "mechanism":
      if (silent) return;
      return setMechanismIn(scene, effect.id, set, ctx);
    case "state":
      if (silent) return;
      return setStateIn(scene, effect.id, set === "on", ctx);
    default:
      return warnGM(`эффект без цели: ${JSON.stringify(effect)}`);
  }
}

export async function applyEffects(scene, list, ctx) {
  for (const e of list ?? []) {
    try {
      await applyEffect(scene, e, ctx);
    } catch (error) {
      console.error("rpg-maker-bridge | эффект", e, error);
    }
  }
}

const MAX_DEPTH = 6;

/** Перевести механизм в состояние и выполнить его эффекты; потом проверить головоломки-условия. */
export async function setMechanismIn(scene, id, state, ctx) {
  if ((ctx.depth ?? 0) > MAX_DEPTH) return warnGM(`механизмы зациклились на ${id}`);
  const info = mechanismInfo(ctx.secret, id);
  if (!info) return warnGM(`нет механизма ${id} в тайной сводке`);
  if (info.states && !info.states.includes(state)) return warnGM(`у механизма ${id} нет состояния ${state}`);
  if (ctx.game.mechanisms[id] === state) return;
  const from = ctx.game.mechanisms[id] ?? info.initial ?? null;
  ctx.game.mechanisms[id] = state;
  if (!ctx.silent) emit("mechanismChanged", { scene, id, state, from, by: ctx.byUser ?? null });
  const inner = { ...ctx, depth: (ctx.depth ?? 0) + 1, who: info.name ?? ctx.who };
  await applyEffects(scene, info.effects?.[state] ?? [], inner);
  await checkConditions(scene, inner);
}

/** Головоломки «условие над механизмами»: все условия when выполнены — решена. */
export async function checkConditions(scene, ctx) {
  for (const p of ctx.secret?.puzzles ?? []) {
    if (p.kind !== "condition" || ctx.game.puzzles[p.id]?.solved) continue;
    if (conditionMet(p.when, ctx.game.mechanisms)) await solvePuzzleIn(scene, p, ctx);
  }
}

/** Решить головоломку: открыть её двери, выполнить эффекты, сказать об успехе. */
export async function solvePuzzleIn(scene, puzzle, ctx, { doorState = DS.OPEN, quiet = false } = {}) {
  ctx.game.puzzles[puzzle.id] = { ...(ctx.game.puzzles[puzzle.id] ?? {}), solved: true };
  if (!ctx.silent) emit("puzzleSolved", { scene, id: puzzle.id });
  const walls = (puzzle.opens ?? []).map((o) => o.wallId).filter((id) => docIn(scene, "Wall", id) || embedded(scene, "Wall")?.has?.(id));
  if (walls.length) await scene.updateEmbeddedDocuments("Wall", walls.map((id) => ({ _id: id, door: DOOR.DOOR, ds: doorState })));
  await applyEffects(scene, puzzle.effects ?? [], { ...ctx, who: puzzle.name });
  if (ctx.silent || quiet) return;
  globalThis.foundry?.audio?.AudioHelper?.play({ src: "sounds/lock.wav", volume: 0.9, autoplay: true, loop: false }, true);
  await globalThis.ChatMessage?.create({ speaker: { alias: puzzle.name }, content: `<p>${escapeHtml(puzzle.success ?? "Где-то щёлкнул механизм.")}</p>` });
}

/** Включить или выключить состояние карты (ночь, затопление, тревога). Группа — взаимоисключающие состояния. */
export async function setStateIn(scene, id, on, ctx) {
  if ((ctx.depth ?? 0) > MAX_DEPTH) return warnGM(`состояния зациклились на ${id}`);
  const st = stateInfo(ctx.secret, id);
  if (!st) return warnGM(`нет состояния ${id}`);
  if (!!ctx.game.states[id] === on && !ctx.force) return;
  const inner = { ...ctx, depth: (ctx.depth ?? 0) + 1, who: st.name, force: false };
  if (on && st.group) {
    for (const other of ctx.secret.states.filter((s) => s.group === st.group && s.id !== id && ctx.game.states[s.id])) {
      await setStateIn(scene, other.id, false, inner);
    }
  }
  ctx.game.states[id] = on;
  if (!ctx.silent) emit("mapStateChanged", { scene, id, on });
  if (on) await applyEffects(scene, st.effects, inner);
  else {
    const off = st.off?.length ? st.off : (st.effects ?? []).map((e) => ({ ...e, set: inverseSet(e.target, e.set) })).filter((e) => e.set);
    await applyEffects(scene, off, inner);
  }
  const env = {};
  if (on && st.darkness !== undefined) env.environment = { darknessLevel: st.darkness };
  if (on && st.weather !== undefined) env.weather = st.weather;
  if (!on && st.weather && scene.weather === st.weather) env.weather = "";
  if (Object.keys(env).length) await scene.update(env);
}

// ── Внешние входы: читают сводку и состояние, сохраняют итог ──

export async function withGame(scene, fn, extra = {}) {
  const secret = extra.secret ?? (await secretBrief(scene));
  if (!secret) { warnGM("нет тайной сводки карты: пересоберите и загрузите карту (rpgm deploy)"); return null; }
  const game = gameOf(scene);
  const ctx = { secret, game, ...extra };
  const result = await fn(ctx);
  await saveGame(scene, game);
  return result ?? game;
}

export const setMechanism = (scene, id, state, extra) => withGame(scene, (ctx) => setMechanismIn(scene, id, state, ctx), extra);
export const setState = (scene, id, on, extra) => withGame(scene, (ctx) => setStateIn(scene, id, on, { ...ctx, force: true }), extra);

/**
 * После обновления карты: регионы и свет пришли из сборки «как в начале», а игра уже шла. Повторно, без реплик,
 * применяем то, что изменила игра: механизмы не в начальном положении, включённые состояния, открытое, решённые
 * головоломки, выключенные и найденные ловушки, опасные зоны.
 */
export async function reapplyGame(scene, secret) {
  const game = gameOf(scene);
  if (!secret) return game;
  const ctx = { secret, game, silent: true, depth: 0 };
  const all = [...Object.entries(secret.mechanisms ?? {}).map(([addr, m]) => ({ addr, id: addr.split("/").at(-1), ...m })), ...(secret.hiddenMechanisms ?? [])];
  const initial = new Map((secret.hiddenMechanisms ?? []).map((m) => [m.id, m.initial]));
  for (const m of all) {
    const state = game.mechanisms[m.id];
    if (state === undefined || state === (m.initial ?? initial.get(m.id))) continue;
    await applyEffects(scene, m.effects?.[state] ?? [], ctx);
  }
  for (const st of secret.states ?? []) {
    if (game.states[st.id] === undefined || game.states[st.id] === !!st.initial) continue;
    await applyEffects(scene, game.states[st.id] ? st.effects : (st.off?.length ? st.off : st.effects.map((e) => ({ ...e, set: inverseSet(e.target, e.set) })).filter((e) => e.set)), ctx);
  }
  for (const p of secret.puzzles ?? []) if (game.puzzles[p.id]?.solved) await solvePuzzleIn(scene, p, ctx, { doorState: p.kind === "search" ? DS.CLOSED : DS.OPEN, quiet: true });
  for (const [id, on] of Object.entries(game.hazards ?? {})) {
    // «<id>:hit» — кого зона уже задела (once); это не включение зоны.
    if (typeof on !== "boolean") continue;
    const regionId = embedded(scene, "Region")?.find?.((r) => flagOf(r, "hazard") === id)?.id;
    if (regionId) await applyEffect(scene, { target: "hazard", id, set: on ? "on" : "off", doc: { type: "Region", id: regionId } }, ctx);
  }
  for (const id of Object.keys(game.revealed ?? {})) {
    const type = docIn(scene, "Wall", id) ? "Wall" : "Region";
    await applyEffect(scene, { target: "reveal", id, doc: { type, id } }, ctx);
  }
  for (const [id, st] of Object.entries(game.traps ?? {})) {
    const t = trapInfo(secret, id);
    if (!t) continue;
    for (const rid of [t.regionId, t.dasRegionId]) {
      const region = docIn(scene, "Region", rid);
      if (!region) continue;
      if (st.found && region.visibility !== VISIBLE) await region.update({ visibility: VISIBLE });
      if (st.off) await setBehaviors(region, false);
    }
  }
  return game;
}
