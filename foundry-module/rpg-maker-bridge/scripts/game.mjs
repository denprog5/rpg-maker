// Логика типов поведения моста: ловушка, полоса у ловушки, поиск, плита и рычаг, механизм, опасная зона.
// Регион несёт только данные (system поведения), решения — в тайной сводке у ГМа. Решает активный ГМ:
// событие региона приходит на все клиенты, а бросок, урон и запись состояния делает один.
import { hazardDamage, HAZARD_PRESETS, partyLevelOf, scaleTrap } from "./rules.mjs";
import { CHECK_LABEL, emit, escapeHtml, flagOf, gameOf, isActiveGM, MODULE_ID, ownersOf, saveGame, secretBrief, warnGM } from "./store.mjs";
import { applyEffects, checkConditions, mechanismInfo, puzzleInfo, setMechanismIn, solvePuzzleIn, withGame } from "./effects.mjs";
import { rpgmPlayTrapFx, rpgmPushToken } from "./trap-fx.mjs";
import { regionBounds } from "./traps.mjs";

const VISIBLE = 2;
const displaced = (event) => event?.data?.movement?.passed?.waypoints?.at(-1)?.action === "displace";
const tokenOf = (event) => event?.data?.token ?? null;

/** Уровень группы для тяжести: настройка мира (0 — по персонажам игроков) или опорный уровень сборки. */
export function partyLevel(scene) {
  let setting = 0;
  try { setting = Number(game.settings.get(MODULE_ID, "partyLevel")) || 0; } catch { setting = 0; }
  if (setting > 0) return setting;
  const pcs = (game.actors?.filter?.((a) => a.type === "character" && a.hasPlayerOwner) ?? []);
  return partyLevelOf(pcs, flagOf(scene, "refLevel") ?? 3);
}

/** Числа ловушки с тяжестью пересчитываются под текущий уровень группы; без тяжести — как в сборке. */
export function trapNumbers(T, scene) {
  if (!T.severity) return { dc: T.dc, bonus: T.bonus, damage: T.damage };
  const s = scaleTrap({ severity: T.severity, attack: T.mode === "attack" ? { bonus: T.bonus } : undefined, save: { ability: T.ability, dc: T.dc }, damage: T.damage }, partyLevel(scene));
  return { dc: s.save?.dc ?? T.dc, bonus: s.attack?.bonus ?? T.bonus, damage: s.damage ?? T.damage };
}

export function damageParts(damage) {
  if (!damage) return [];
  return String(damage).split(",").map((part) => {
    const [formula, type = ""] = part.trim().split(/\s+/);
    return { formula, type };
  }).filter((p) => p.formula);
}

/** Бросок за одну цель: спасбросок или атака, урон с половиной при успехе, состояния и толчок при провале. */
async function resolveHit(t, { mode, ability, dc, bonus, parts, half, status, push, pushFrom }, rolls) {
  const who = escapeHtml(t.name);
  const actor = t.actor;
  if (!actor?.system?.attributes?.hp) return { line: `<p><strong>${who}</strong>: ${mode === "attack" ? `атака +${bonus} против КД` : `спасбросок ${ability} Сл ${dc}`}.</p>`, ok: null };
  let ok, detail;
  if (mode === "attack") {
    const r = await new Roll(`1d20 + ${bonus}`).evaluate();
    rolls.push(r);
    const ac = actor.system.attributes.ac?.value ?? 10;
    ok = r.total < ac;
    detail = `${ok ? "промах" : "попадание"} (${r.total} против КД ${ac})`;
  } else {
    const save = (await actor.rollSavingThrow({ ability, target: dc }, { configure: false }))?.[0];
    ok = !!save && save.total >= dc;
    detail = `${ok ? "успех" : "провал"} (${save?.total ?? "—"} против ${dc})`;
  }
  const damages = [];
  for (const p of parts) {
    const r = await new Roll(p.formula).evaluate();
    rolls.push(r);
    const value = ok ? (mode === "save" && half ? Math.floor(r.total / 2) : 0) : r.total;
    if (value > 0) damages.push({ type: p.type || undefined, value });
  }
  const hp = actor.system.attributes.hp.value;
  if (damages.length) await actor.applyDamage(damages);
  const lost = hp - actor.system.attributes.hp.value;
  const got = [];
  if (!ok) for (const id of status ?? []) {
    const s = CONFIG.statusEffects.find((e) => e.id === id);
    if (!s) continue;
    await actor.toggleStatusEffect(id, { active: true });
    got.push(game.i18n.localize(s.name ?? id));
  }
  const pushed = !ok && push ? await rpgmPushToken(t, pushFrom, push) : 0;
  if (pushed) got.push(`отброшен на ${pushed} кл.`);
  return { ok, line: `<p><strong>${who}</strong>: ${detail}${parts.length ? `, −${lost} ОЗ` : ""}${got.length ? ", " + got.join(", ") : ""}.</p>` };
}

const insideRect = (scene, area) => (t) => {
  const s = scene.grid.size;
  const x = t.x + t.width * s / 2, y = t.y + t.height * s / 2;
  return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;
};

/**
 * Ловушка: токен остановлен, зона открыта всем, эффект из источника, бросок за каждого в зоне поражения,
 * урон с сопротивлениями, состояния, толчок, провал на нижний этаж и одна карточка итога.
 */
export async function onTrap(T, { scene, region, event }) {
  if (displaced(event)) return;
  const tok = tokenOf(event);
  if (!tok) return;
  const st = gameOf(scene).traps[T.trap] ?? {};
  if (st.off) return;
  if (event.user?.isSelf) tok.stopMovement?.();
  if (!isActiveGM()) return;
  const game = gameOf(scene);
  const state = (game.traps[T.trap] ??= {});
  state.found = true;
  emit("trapTriggered", { scene, trap: T.trap, token: tok });
  if (region.visibility !== VISIBLE) await region.update({ visibility: VISIBLE });
  const targets = T.area ? scene.tokens.filter((t) => insideRect(scene, T.area)(t) && (!tok.level || !t.level || t.level === tok.level)) : [tok];
  try { rpgmPlayTrapFx({ fx: T.fx, from: T.from, area: T.area ?? T.plate, targets, wide: T.wide }); } catch (err) { console.warn(err); }
  const n = trapNumbers(T, scene);
  const cfg = { mode: T.mode, ability: T.ability, dc: n.dc, bonus: n.bonus, parts: damageParts(n.damage), half: T.half, status: T.status, push: T.push, pushFrom: T.pushFrom };
  const lines = [];
  const rolls = [];
  for (const t of targets) {
    const hit = await resolveHit(t, cfg, rolls);
    lines.push(hit.line);
    // Провал в яму: токен уходит на нижний этаж в той же точке.
    if (hit.ok === false && T.drop) {
      const level = scene.levels?.get?.(T.drop);
      await t.update?.({ level: T.drop, ...(level?.elevation ? { elevation: level.elevation.bottom ?? 0 } : {}) });
      lines.push(`<p><em>${escapeHtml(t.name)} проваливается вниз.</em></p>`);
    }
  }
  if (!targets.length) lines.push("<p><em>В зоне никого.</em></p>");
  const head = `<h3>${escapeHtml(T.name)}</h3>${T.text ? `<p>${escapeHtml(T.text)}</p>` : ""}`;
  await ChatMessage.create({ speaker: { alias: T.name }, flavor: head + lines.join(""), rolls });
  if (T.once) {
    state.off = true;
    await region.updateEmbeddedDocuments("RegionBehavior", region.behaviors.map((b) => ({ _id: b.id, disabled: true })));
  }
  await saveGame(scene, game);
}

/**
 * Полоса вокруг ловушки: пассивное Восприятие ≥ detect останавливает токен и открывает зону всем; бросок Восприятия
 * или Расследования в полосе — то же; Ловкость рук или воровские инструменты ≥ disarmDc выключает ловушку.
 */
export async function onTrapAlert(T, { scene, event }) {
  const tok = tokenOf(event);
  if (!tok) return;
  const st0 = gameOf(scene).traps[T.trap] ?? {};
  if (st0.off) return;
  const check = event.data?.rpgmCheck;
  let how;
  if (!check) {
    if (displaced(event)) return;
    const pp = tok.actor?.system?.skills?.prc?.passive ?? 0;
    if (st0.found || !T.detect || pp < T.detect) return;
    if (event.user?.isSelf) tok.stopMovement?.();
    how = `пассивное Восприятие ${pp}`;
  }
  if (!isActiveGM()) return;
  const game = gameOf(scene);
  const st = (game.traps[T.trap] ??= {});
  const who = escapeHtml(tok.name);
  const to = ownersOf(tok);
  const trap = scene.regions.get(T.region);
  if (check && T.disarmDc && (check.skill === "slt" || check.tool === "thief")) {
    if (!st.found) return;
    if (check.total < T.disarmDc) return ChatMessage.create({ speaker: { alias: T.name }, whisper: to, content: `<p><strong>${who}</strong>: обезвредить не вышло.</p>` });
    st.off = true;
    await saveGame(scene, game);
    if (trap) {
      await trap.updateEmbeddedDocuments("RegionBehavior", trap.behaviors.map((b) => ({ _id: b.id, disabled: true })));
      await trap.update({ color: "#7a7a7a", name: `${trap.name} (обезврежена)` });
    }
    return ChatMessage.create({ speaker: { alias: T.name }, content: `<p><strong>${who}</strong> обезвреживает ловушку (${CHECK_LABEL[check.skill ?? check.tool] ?? ""} ${check.total}).</p>` });
  }
  if (check) {
    if (st.found || !T.detect || !["prc", "inv"].includes(check.skill) || check.total < T.detect) return;
    how = `${CHECK_LABEL[check.skill]} ${check.total}`;
  }
  st.found = true;
  await saveGame(scene, game);
  if (trap && trap.visibility !== VISIBLE) await trap.update({ visibility: VISIBLE });
  await ChatMessage.create({ speaker: { alias: T.name }, whisper: to, content: `<p><strong>${who}</strong> замечает ловушку (${how}).</p>${T.clue ? `<p><em>${escapeHtml(T.clue)}</em></p>` : ""}` });
}

/** Поиск тайника: пассивное Восприятие в зоне или бросок Восприятия/Расследования ≥ DC — потайная дверь становится обычной. */
export async function onSearch(T, { scene, event }) {
  const tok = tokenOf(event);
  if (!tok || !isActiveGM()) return;
  const game = gameOf(scene);
  if (game.puzzles[T.puzzle]?.solved) return;
  const check = event.data?.rpgmCheck;
  const skills = T.skill ? [T.skill] : ["prc", "inv"];
  let how;
  if (check) {
    if (!skills.includes(check.skill) || check.total < T.dc) return;
    how = `${CHECK_LABEL[check.skill] ?? check.skill} ${check.total}`;
  } else {
    if (displaced(event)) return;
    const pp = tok.actor?.system?.skills?.prc?.passive ?? 0;
    if (pp < T.dc) return;
    how = `пассивное Восприятие ${pp}`;
  }
  game.puzzles[T.puzzle] = { ...(game.puzzles[T.puzzle] ?? {}), solved: true };
  const walls = (T.walls ?? []).filter((id) => scene.walls.has(id)).map((id) => ({ _id: id, door: 1, ds: 0 }));
  if (walls.length) await scene.updateEmbeddedDocuments("Wall", walls);
  // Эффекты поиска (кроме дверей) — из тайной сводки; без неё поиск всё равно открывает свои двери.
  const secret = await secretBrief(scene).catch(() => null);
  const p = puzzleInfo(secret, T.puzzle);
  if (p?.effects?.length) await applyEffects(scene, p.effects, { secret, game, who: p.name });
  await saveGame(scene, game);
  await ChatMessage.create({
    speaker: { alias: p?.name ?? "Поиск" }, whisper: ownersOf(tok),
    content: `<p><strong>${escapeHtml(tok.name)}</strong> находит тайник (${how}).</p>${p?.success ? `<p>${escapeHtml(p.success)}</p>` : ""}`
  });
}

/** Плита или рычаг головоломки: порядок, давление и набор рычагов проверяются по тайной сводке. */
export async function onPlate(T, { scene, region, event }) {
  if (displaced(event)) return;
  if (!tokenOf(event) || !isActiveGM()) return;
  return pressPlate(scene, T.puzzle, T.plate, { region });
}

export async function pressPlate(scene, puzzleId, plateId, { region } = {}) {
  return withGame(scene, async (ctx) => {
    const p = puzzleInfo(ctx.secret, puzzleId);
    if (!p) return warnGM(`нет головоломки ${puzzleId} в тайной сводке`);
    const st = (ctx.game.puzzles[p.id] ??= {});
    if (st.solved) return;
    const plate = p.plates.find((x) => x.id === plateId);
    emit("plateChanged", { scene, puzzle: p.id, plate: plateId });
    const label = escapeHtml(plate?.label ?? plateId);
    const say = (html) => ChatMessage.create({ speaker: { alias: p.name }, content: html });
    if (p.kind === "sequence") {
      const order = p.order ?? [];
      let n = st.progress ?? 0;
      if (order[n] === plateId) n += 1;
      else {
        if (n > 0) await say("<p><em>Плиты с лязгом поднялись — комбинация сорвалась.</em></p>");
        n = order[0] === plateId ? 1 : 0;
      }
      st.progress = n;
      if (n >= order.length) return solvePuzzleIn(scene, p, ctx);
      return;
    }
    if (p.kind === "pressure") {
      const busy = (id) => id === region?.id || (scene.regions.get(id)?.tokens?.size ?? 0) > 0;
      const ids = p.plates.map((x) => x.regionId);
      if (ids.every(busy)) return solvePuzzleIn(scene, p, ctx);
      return say(`<p><em>Плита опустилась. Свободных плит: ${ids.filter((id) => !busy(id)).length}.</em></p>`);
    }
    // Рычаги: набор опущенных должен совпасть с target.
    st.levers ??= {};
    st.levers[plateId] = !st.levers[plateId];
    await say(`<p>Рычаг <strong>${label}</strong> ${st.levers[plateId] ? "опущен ⬇" : "поднят ⬆"}.</p>`);
    const on = Object.keys(st.levers).filter((k) => st.levers[k]).sort();
    const target = [...(p.target ?? [])].sort();
    if (on.length === target.length && on.every((k, i) => k === target[i])) return solvePuzzleIn(scene, p, ctx);
  });
}

/**
 * Механизм: щелчок (HUD «Использовать» или DAS), шаг на плиту или предмет. Переключает в следующее состояние
 * (или назад, если cycle: false и он уже в последнем). Проверка навыка — если задана: провал не переключает.
 */
export async function useMechanism(scene, id, { token = null, user = null, state = null, check = null } = {}) {
  return withGame(scene, async (ctx) => {
    const info = mechanismInfo(ctx.secret, id);
    if (!info) return warnGM(`нет механизма ${id}`);
    const region = scene.regions.find?.((r) => flagOf(r, "mechanism") === id);
    const sys = region?.behaviors?.find?.((b) => b.type === `${MODULE_ID}.mechanism`)?.system ?? {};
    const states = sys.states?.length ? sys.states : info.states ?? ["off", "on"];
    const current = ctx.game.mechanisms[id] ?? sys.initial ?? info.initial ?? states[0];
    const i = states.indexOf(current);
    const cycle = sys.cycle ?? info.cycle ?? true;
    if (!state && !cycle && i === states.length - 1) {
      return ChatMessage.create({ speaker: { alias: info.name ?? id }, whisper: token ? ownersOf(token) : undefined, content: "<p><em>Не поддаётся: механизм уже сработал.</em></p>" });
    }
    const next = state ?? states[(i + 1) % states.length];
    const need = info.check ?? (sys.check ? { skill: sys.check.skill, dc: sys.check.dc } : null);
    if (need && token && !check) {
      // Проверка навыка: сначала бросок, потом механизм. Игрок может бросить сам — тогда это сделает чат-хук.
      const actor = token.actor;
      const roll = actor?.rollSkill ? (await actor.rollSkill({ skill: need.skill, target: need.dc }, { configure: false }))?.[0] : null;
      check = roll ? { skill: need.skill, total: roll.total } : null;
    }
    if (need && check && check.total < need.dc) {
      return ChatMessage.create({ speaker: { alias: info.name ?? id }, content: `<p><strong>${escapeHtml(token?.name ?? "")}</strong>: не вышло (${CHECK_LABEL[need.skill] ?? need.skill} ${check.total}).</p>` });
    }
    if (info.item && token?.actor && !token.actor.items?.some?.((it) => it.name === info.item || it.system?.identifier === info.item)) {
      return ChatMessage.create({ speaker: { alias: info.name ?? id }, whisper: ownersOf(token), content: `<p><em>Нужен предмет: ${escapeHtml(info.item)}.</em></p>` });
    }
    const label = info.label ?? info.name ?? id;
    await ChatMessage.create({ speaker: { alias: label }, content: `<p>${escapeHtml(token?.name ?? "Кто-то")}: ${escapeHtml(label)} → <strong>${escapeHtml(next)}</strong>.</p>` });
    await setMechanismIn(scene, id, next, { ...ctx, who: label });
    await checkConditions(scene, ctx);
  }, { user });
}

/** Шаг на механизм use: step (нажимная плита, колокол под ногой). */
export async function onMechanismStep(T, { scene, event }) {
  if (displaced(event) || T.use !== "step") return;
  const tok = tokenOf(event);
  if (!tok || !isActiveGM()) return;
  return useMechanism(scene, T.mechanism, { token: tok, user: event.user });
}

/** Опасная зона: при входе и в начале хода — спасбросок и урон по тяжести, состояние при провале. */
export async function onHazard(T, { scene, region, event }) {
  if (displaced(event)) return;
  const tok = tokenOf(event);
  if (!tok || !isActiveGM()) return;
  const p = HAZARD_PRESETS[T.preset];
  if (!p) return;
  const game = gameOf(scene);
  if (game.hazards[T.hazard] === false) return;
  const dmg = hazardDamage(T.preset, T.severity, partyLevel(scene));
  if (!dmg && !p.status) {
    // Без урона и состояния (вода, грязь, тьма) — только надпись при первом входе.
    return;
  }
  emit("hazardEntered", { scene, hazard: T.hazard, token: tok, preset: T.preset });
  const once = T.once || p.once;
  const seen = (game.hazards[`${T.hazard}:hit`] ??= {});
  if (once && seen[tok.id]) return;
  seen[tok.id] = true;
  const rolls = [];
  const hit = await resolveHit(tok, {
    mode: "save", ability: dmg?.save ?? p.save ?? "dex", dc: dmg?.dc ?? partyDc(T, scene), bonus: 0,
    parts: dmg ? [{ formula: dmg.formula, type: dmg.type }] : [], half: true, status: p.status ? [p.status] : [], push: 0, pushFrom: null
  }, rolls);
  try { rpgmPlayTrapFx({ fx: { bolt: [], beam: [], burst: p.fx ?? [] }, from: null, area: regionBounds(region), targets: [tok], wide: false }); } catch { /* без Sequencer */ }
  await ChatMessage.create({ speaker: { alias: T.text || p.name }, flavor: `<h3>${escapeHtml(p.icon ?? "")} ${escapeHtml(p.name)}</h3>${hit.line}`, rolls });
  if (once) { game.hazards[T.hazard] = false; await region.updateEmbeddedDocuments("RegionBehavior", region.behaviors.map((b) => ({ _id: b.id, disabled: true }))); }
  await saveGame(scene, game);
}

const partyDc = (T, scene) => {
  const n = scaleTrap({ severity: T.severity, save: { ability: "dex" } }, partyLevel(scene));
  return n.save?.dc ?? 13;
};

/** DAS «механизм по щелчку» дёрнул регион: плита-рычаг головоломки или механизм карты. */
export async function onDasMechanism({ region, looter } = {}) {
  if (!isActiveGM() || !region) return;
  const scene = region.parent;
  const token = looter?.document ?? looter ?? null;
  const mech = flagOf(region, "mechanism");
  if (mech) return useMechanism(scene, mech, { token });
  const puzzle = flagOf(region, "puzzle");
  const plate = flagOf(region, "plate");
  if (puzzle && plate) return pressPlate(scene, puzzle, plate, { region });
}

/** Сброс головоломки (страница журнала, API). */
export async function resetPuzzle(scene, id) {
  const game = gameOf(scene);
  delete game.puzzles[id];
  await saveGame(scene, game);
}

/** Взвести ловушку заново: включить поведения, спрятать зону, забыть «найдена». */
export async function resetTrap(scene, id) {
  const game = gameOf(scene);
  delete game.traps[id];
  await saveGame(scene, game);
  for (const region of scene.regions.filter((r) => flagOf(r, "trap") === id)) {
    await region.updateEmbeddedDocuments("RegionBehavior", region.behaviors.map((b) => ({ _id: b.id, disabled: false })));
    if (!flagOf(region, "alert")) await region.update({ visibility: 0, name: region.name.replace(/ \(обезврежена\)$/, "") });
  }
}
