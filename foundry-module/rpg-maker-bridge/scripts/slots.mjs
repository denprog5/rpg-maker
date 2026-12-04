// «Расставить по слотам» для ГМа-человека без ИИ-мастера: фишки существ на слоты жителей, встреч и патрулей карты.
// Существо берётся из окна (имя или UUID, можно перетащить актёра), иначе из fixed слота. Листы мост не создаёт:
// только ставит фишки актёров мира или компендиума. Облик из cast/ кампании (signature.look) заменяет картинку фишки.
import { escapeHtml, fetchJson, flagOf, fullBrief, MAPS_ROOT, mapDirs, MODULE_ID } from "./store.mjs";

/** Слоты, в которые ставятся существа. entry, shop, rest и прочие — места, а не фишки. */
export const PLACEABLE = ["inhabitant", "encounter", "patrol"];

/** Сколько фишек ставить: count — число или [мин, макс] (берётся минимум), жителю — одна. */
export const slotCount = (slot) => (Array.isArray(slot.count) ? slot.count[0] : Number(slot.count) || 1);

/** Ссылка на существо по умолчанию: fixed слота (строка-UUID или имя, либо { uuid, name }). */
export function defaultRef(slot) {
  const f = slot.fixed;
  if (!f) return "";
  if (typeof f === "string") return f;
  return f.uuid ?? f.name ?? "";
}

/** Свободные клетки слота: область rect, точка at (с соседями 3 × 3) или точка метки pin; ближе к центру — раньше. */
export function slotCells(slot, walk, taken, n) {
  const rows = walk ? String(walk).split("\n") : null;
  // Есть сетка проходимости — клетка за её краем занята; нет (старая сводка) — свободно всё, что на карте.
  const free = (x, y) => x >= 0 && y >= 0 && (rows ? rows[y]?.[x] === "." : true) && !taken.has(`${x},${y}`);
  const point = slot.at ?? slot.pin ?? (slot.path?.[0]);
  const rects = slot.rect ? [slot.rect] : point ? [[Math.floor(point[0]) - 1, Math.floor(point[1]) - 1, 3, 3]] : [];
  const [cx, cy] = point ?? (slot.rect ? [slot.rect[0] + slot.rect[2] / 2, slot.rect[1] + slot.rect[3] / 2] : [0, 0]);
  const cells = [];
  for (const [x0, y0, w, h] of rects) {
    for (let y = Math.floor(y0); y < Math.ceil(y0 + h); y++) for (let x = Math.floor(x0); x < Math.ceil(x0 + w); x++) if (free(x, y)) cells.push([x, y]);
  }
  // Мало места в слоте — расширяем кольцами вокруг центра (до 4 клеток), как ГМ ставит толпу рядом.
  for (let r = 2; cells.length < n && r <= 4; r++) {
    for (let y = Math.floor(cy) - r; y <= Math.floor(cy) + r; y++) for (let x = Math.floor(cx) - r; x <= Math.floor(cx) + r; x++) {
      if (free(x, y) && !cells.some(([a, b]) => a === x && b === y)) cells.push([x, y]);
    }
  }
  cells.sort((a, b) => Math.hypot(a[0] + 0.5 - cx, a[1] + 0.5 - cy) - Math.hypot(b[0] + 0.5 - cx, b[1] + 0.5 - cy));
  return cells.slice(0, n);
}

/** Актёр по ссылке: UUID (мир или компендиум — тогда импорт в мир), иначе имя в мире, затем в компендиумах актёров. */
export async function findActor(ref) {
  if (!ref) return null;
  const importDoc = async (doc) => {
    if (!doc?.pack) return doc;
    const existing = game.actors?.find?.((a) => a._stats?.compendiumSource === doc.uuid || a.flags?.core?.sourceId === doc.uuid);
    return existing ?? (await game.actors.importFromCompendium(game.packs.get(doc.pack), doc.id));
  };
  if (/^(Actor|Compendium)\./.test(ref)) return importDoc(await fromUuid(ref).catch(() => null));
  const own = game.actors?.getName?.(ref) ?? game.actors?.find?.((a) => a.name === ref);
  if (own) return own;
  for (const pack of game.packs?.filter?.((p) => p.documentName === "Actor") ?? []) {
    const index = await pack.getIndex();
    const hit = index.find((e) => e.name === ref);
    if (hit) return importDoc(await pack.getDocument(hit._id));
  }
  return null;
}

/** Облик слота из кампании: signature.look «cast/<id>» → картинка фишки из сводки кампании (тайная часть ГМа). */
export async function castImages() {
  const id = game.settings.get(MODULE_ID, "campaign");
  if (!id) return {};
  const { gm } = await mapDirs(`campaign--${id}`);
  const secret = gm ? await fetchJson(`${gm}/campaign-brief.secret.json`).catch(() => null) : null;
  return Object.fromEntries((secret?.cast ?? []).map((c) => [c.id, { token: c.token ? `${gm}/${c.token}` : null, portrait: c.portrait ? `${gm}/${c.portrait}` : null }]));
}

/**
 * Расставить фишки по слотам сцены. options: actors — { slotId: имя или UUID } (перекрывает fixed), only — список
 * слотов, replace — убрать прежние фишки слота, hidden — фишки скрыты от игроков (по умолчанию да).
 * Возвращает { ok, placed: [{ slot, actor, n }], skipped: [{ slot, reason }] }.
 */
export async function placeSlots(scene, { actors = {}, only = null, replace = false, hidden = true, find = findActor, cast = castImages } = {}) {
  if (!scene) throw new Error("Нет сцены");
  const brief = await fullBrief(scene);
  if (!brief.secret) throw new Error("Нет тайной сводки карты: расстановка доступна только ГМу");
  const slots = (brief.secret.slots ?? []).filter((s) => PLACEABLE.includes(s.kind) && (!only || only.includes(s.id)));
  const looks = slots.some((s) => s.signature?.look?.startsWith?.("cast/")) ? await cast() : {};
  const g = scene.grid?.size ?? 100;
  const placed = [], skipped = [];
  for (const slot of slots) {
    const mine = scene.tokens.filter((t) => flagOf(t, "slot") === slot.id);
    if (mine.length && !replace) { skipped.push({ slot: slot.id, reason: "уже расставлен" }); continue; }
    const ref = actors[slot.id] || defaultRef(slot);
    if (!ref) { skipped.push({ slot: slot.id, reason: "нет существа: укажите в окне или fixed в map.yaml" }); continue; }
    const actor = await find(ref);
    if (!actor) { skipped.push({ slot: slot.id, reason: `не найден актёр «${ref}»` }); continue; }
    if (mine.length) await scene.deleteEmbeddedDocuments?.("Token", mine.map((t) => t.id));
    const level = (brief.levels ?? []).find((l) => l.id === slot.level);
    const taken = new Set(scene.tokens.map((t) => `${Math.round(t.x / g)},${Math.round(t.y / g)}`));
    const cells = slotCells(slot, level?.walk, taken, slotCount(slot));
    if (!cells.length) { skipped.push({ slot: slot.id, reason: "нет свободных клеток" }); continue; }
    const look = slot.signature?.look?.startsWith?.("cast/") ? looks[slot.signature.look.slice(5)] : null;
    const data = [];
    for (const [x, y] of cells) {
      const doc = await actor.getTokenDocument({ x: x * g, y: y * g, hidden, ...(level?.foundryId ? { level: level.foundryId } : {}) });
      const t = doc.toObject();
      if (look?.token) t.texture = { ...(t.texture ?? {}), src: look.token };
      if (slot.fixed?.name && cells.length === 1) t.name = slot.fixed.name;
      t.flags = { ...(t.flags ?? {}), [MODULE_ID]: { ...(t.flags?.[MODULE_ID] ?? {}), slot: slot.id, managed: false } };
      data.push(t);
    }
    await scene.createEmbeddedDocuments("Token", data);
    placed.push({ slot: slot.id, actor: actor.name, n: data.length });
  }
  return { ok: true, placed, skipped };
}

const KIND = { inhabitant: "житель", encounter: "встреча", patrol: "патруль" };

/** Окно ГМа: слоты сцены, поле существа у каждого (имя, UUID или перетащенный актёр), кнопка «Расставить». */
export async function openSlotsDialog(scene = canvas?.scene) {
  if (!game.user?.isGM) return ui.notifications.warn("rpg-maker: расставлять по слотам может только ГМ");
  const brief = await fullBrief(scene);
  const slots = (brief.secret?.slots ?? []).filter((s) => PLACEABLE.includes(s.kind));
  if (!slots.length) return ui.notifications.info("rpg-maker: на этой сцене нет слотов жителей и встреч");
  const rows = slots.map((s) => {
    const what = [KIND[s.kind], s.role, s.threat, s.count ? `×${Array.isArray(s.count) ? s.count.join("–") : s.count}` : "", s.room].filter(Boolean).join(" · ");
    const hint = s.hint ?? s.signature?.concept ?? "";
    return `<div class="form-group rpgm-slot"><label title="${escapeHtml(hint)}"><b>${escapeHtml(s.id)}</b><br><small>${escapeHtml(what)}</small></label>
      <input type="text" name="slot-${escapeHtml(s.id)}" value="${escapeHtml(defaultRef(s))}" placeholder="имя или UUID актёра — перетащите из списка"></div>`;
  }).join("");
  const content = `<p>Фишки ставятся скрытыми, рядом с точкой слота. Пустое поле — слот пропускается.</p>${rows}
    <label class="rpgm-reset"><input type="checkbox" name="replace"> Заменить уже расставленные</label>`;
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: "Расставить по слотам" }, content, position: { width: 520 },
    render: (event, dialog) => {
      for (const input of dialog.element.querySelectorAll(".rpgm-slot input")) {
        input.addEventListener("drop", (e) => {
          e.preventDefault();
          const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(e);
          if (data?.uuid) input.value = data.uuid;
        });
      }
    },
    buttons: [{
      action: "place", label: "Расставить", default: true,
      callback: (event, button) => {
        const form = button.form.elements;
        const actors = Object.fromEntries(slots.map((s) => [s.id, form[`slot-${s.id}`]?.value?.trim() ?? ""]));
        return { actors, replace: !!form.replace?.checked };
      }
    }, { action: "cancel", label: "Отмена" }]
  });
  if (!result || typeof result !== "object") return null;
  const r = await placeSlots(scene, result);
  const skipped = r.skipped.filter((s) => s.reason !== "уже расставлен" || result.replace);
  ui.notifications.info(`rpg-maker: расставлено ${r.placed.reduce((n, p) => n + p.n, 0)} фишек в ${r.placed.length} слотах${skipped.length ? `; пропущено: ${skipped.map((s) => `${s.slot} (${s.reason})`).join(", ")}` : ""}`);
  return r;
}
