// rpg-maker-bridge: импорт и обновление карт rpg-maker из Data/assets/maps/<id>/.
// Сборка кладёт туда manifest.json, scene.json и фон; мост создаёт сцену или обновляет её на месте
// по стабильным _id. Документы без флага managed (токены, заметки, свои стены ГМа) не трогаются.
// Обновление не стирает игру: состояние (механизмы, головоломки, ловушки) живёт во флаге сцены game, а модуль
// после импорта заново применяет его к свежим регионам (хук rpgMakerBridge.imported). Сброс — только по просьбе.
// Этот же файл без `export` работает как макрос (см. `rpgm module macro`): без модуля автоматики нет.

const MODULE_ID = "rpg-maker-bridge";
const MAPS_ROOT = "assets/maps";
const EMBEDDED = [["Level", "levels"], ["Wall", "walls"], ["AmbientLight", "lights"], ["Region", "regions"], ["Note", "notes"], ["Tile", "tiles"], ["AmbientSound", "sounds"]];
const BRIDGE_TYPE = `${MODULE_ID}.`;

/** Флаг моста без getFlag: в режиме макроса модуль не активен, и getFlag с его scope бросает ошибку. */
function flag(doc, key) {
  try {
    return doc.getFlag(MODULE_ID, key);
  } catch {
    return doc?.flags?.[MODULE_ID]?.[key];
  }
}

function filePicker() {
  return foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
}

async function fetchJson(path) {
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

export function findScene(mapId) {
  return game.scenes.find((s) => flag(s, "mapId") === mapId) ?? null;
}

export async function listMaps() {
  let dirs = [];
  try {
    dirs = (await filePicker().browse("data", MAPS_ROOT)).dirs ?? [];
  } catch (error) {
    console.warn(`${MODULE_ID} | нет папки ${MAPS_ROOT}`, error);
    return [];
  }
  const maps = [];
  for (const dir of dirs) {
    try {
      // Открыто лежат только фоны и краткий manifest.json. Сцена и журнал ГМа — в папке gm-<случайное имя>,
      // её видит только тот, у кого есть файловый браузер. Старые сборки держали всё рядом с фонами.
      let manifest = await fetchJson(`${dir}/manifest.json`).catch(() => null);
      if (manifest?.campaign) continue;
      let base = dir;
      if (!manifest?.scene) {
        const sub = (await filePicker().browse("data", dir)).dirs ?? [];
        // Если чистка прошлой загрузки не удалась и папок несколько, берём самую свежую сборку.
        const found = [];
        for (const gm of sub.filter((d) => /\/gm-[0-9a-f]+$/.test(d))) {
          const m = await fetchJson(`${gm}/manifest.json`).catch(() => null);
          if (m?.scene) found.push({ gm, m });
        }
        const latest = found.sort((a, b) => String(b.m.builtAt ?? "").localeCompare(String(a.m.builtAt ?? "")))[0];
        if (!latest) continue;
        manifest = latest.m;
        base = latest.gm;
      }
      if (!manifest?.id || !manifest.scene) continue;
      maps.push({ dir: base, manifest, scene: findScene(manifest.id) });
    } catch {
      // Папка без manifest.json — не сборка rpg-maker.
    }
  }
  return maps.sort((a, b) => String(a.manifest.name).localeCompare(String(b.manifest.name)));
}

/** Кампании в Data/assets/maps/campaign--<id>/: открытая сводка рядом с manifest.json. */
export async function listCampaigns() {
  let dirs = [];
  try {
    dirs = (await filePicker().browse("data", MAPS_ROOT)).dirs ?? [];
  } catch {
    return [];
  }
  const out = [];
  for (const dir of dirs.filter((d) => /\/campaign--[a-z0-9-]+$/.test(d))) {
    const manifest = await fetchJson(`${dir}/manifest.json`).catch(() => null);
    const brief = manifest?.campaign ? await fetchJson(`${dir}/${manifest.brief ?? "campaign-brief.json"}`).catch(() => null) : null;
    if (brief) out.push({ dir, manifest, brief });
  }
  return out;
}

const DAS = "darsh-loot";
const dasActive = () => !!game.modules?.get(DAS)?.active;
const SECRET_DOOR = 2;

/**
 * Ссылки сборки на регионы этой же сцены: «@REGION:<id>» и «@BEHAVIOR:<регион>:<поведение>» — в настоящие UUID.
 * _id сцены известен только в мире, а полям DAS (плитка-триггер, источник, реле) нужен полный UUID.
 */
export function resolveRefs(value, scene) {
  if (typeof value === "string") {
    const region = /^@REGION:([A-Za-z0-9]{16})$/.exec(value);
    if (region) return `${scene.uuid}.Region.${region[1]}`;
    const behavior = /^@BEHAVIOR:([A-Za-z0-9]{16}):([A-Za-z0-9]{16})$/.exec(value);
    if (behavior) return `${scene.uuid}.Region.${behavior[1]}.RegionBehavior.${behavior[2]}`;
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, scene));
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) value[key] = resolveRefs(value[key], scene);
  }
  return value;
}

/** Значок и ссылка на заклинание dnd5e из компендиума (spells24, потом spells) для предмета ловушки: видно, что за чары. */
async function spellLook(identifier) {
  for (const id of ["dnd5e.spells24", "dnd5e.spells"]) {
    const pack = game.packs?.get(id);
    if (!pack) continue;
    try {
      const index = await pack.getIndex({ fields: ["system.identifier"] });
      const entry = index.find((e) => e.system?.identifier === identifier);
      if (!entry) continue;
      const doc = await pack.getDocument(entry._id);
      return { img: doc.img, uuid: doc.uuid, name: doc.name };
    } catch (error) {
      console.warn(`${MODULE_ID} | компендиум ${id}`, error);
    }
  }
  return null;
}

/**
 * Регионы пересоздаются целиком: обновление региона не меняет его поведения, а их состояние (сработавшая ловушка,
 * найденный тайник) должно сбрасываться повторным импортом. Контейнеры DAS сохраняют свой склад (system.actor), поэтому
 * положенный ГМом лут переживает обновление: _id поведения тот же, и склад остаётся «своим» (containerOf совпадает).
 * Переходы сохраняют место прибытия (destination): обновление карты не рвёт связи кампании.
 */
async function syncRegions(scene, docs) {
  const collection = scene.getEmbeddedCollection("Region");
  const stores = new Map();
  // Куда связан переход (другая сцена кампании или копия по шаблону), знает только мир: в сборке этого нет.
  const routes = new Map();
  for (const region of collection.values()) {
    for (const b of region.behaviors ?? []) {
      if (b.type === `${DAS}.container` && b.system?.actor) stores.set(b.id, { actor: b.system.actor, rolled: b.system.rolled });
      if (b.type === `${BRIDGE_TYPE}portal` && b.system?.destination) {
        routes.set(b.id, { destination: b.system.destination, link: b.system.link ?? "", scene: b.system.scene ?? "" });
      }
    }
  }
  const data = docs.map((doc) => {
    const copy = resolveRefs(foundry.utils.deepClone(doc), scene);
    for (const b of copy.behaviors ?? []) {
      const keep = stores.get(b._id) ?? routes.get(b._id);
      if (keep) Object.assign((b.system ??= {}), keep);
    }
    return copy;
  });
  const remove = collection.filter((d) => flag(d, "managed")).map((d) => d.id);
  const kept = collection.filter((d) => !flag(d, "managed")).map((d) => d.id);
  const create = data.filter((d) => !kept.includes(d._id));
  const before = new Set(remove);
  const incoming = new Set(create.map((d) => d._id));
  if (remove.length) await scene.deleteEmbeddedDocuments("Region", remove);
  if (create.length) await scene.createEmbeddedDocuments("Region", create, { keepId: true });
  const updated = create.filter((d) => before.has(d._id)).length;
  return { created: create.length - updated, updated, removed: remove.filter((id) => !incoming.has(id)).length };
}

/**
 * Актёры-ловушки для зон «Ловушка» DAS: спасбросок, урон и состояния — активность save на предмете актёра.
 * Пересоздаются при каждом импорте с тем же _id, на который ссылаются зоны. Игрокам не видны.
 */
async function importTraps(dir, manifest) {
  if (!manifest.traps || !dasActive()) return 0;
  const actors = await fetchJson(`${dir}/${manifest.traps}`);
  if (!actors.length) return 0;
  const folderName = "rpg-maker · ловушки";
  let folder = game.folders.find((f) => f.type === "Actor" && flag(f, "traps"));
  if (!folder) folder = await Folder.implementation.create({ name: folderName, type: "Actor", flags: { [MODULE_ID]: { traps: true } } });
  // Ловушка-заклинание выглядит как заклинание сервера: значок и текст из компендиума, механика — из карты.
  for (const actor of actors) {
    const spell = actor.flags?.[MODULE_ID]?.spell;
    const item = actor.items?.[0];
    if (!spell || !item) continue;
    const look = await spellLook(spell);
    if (!look) continue;
    item.img = look.img;
    actor.img = look.img;
    if (actor.prototypeToken?.texture) actor.prototypeToken.texture.src = look.img;
    // Только ссылка: текст заклинания движок DAS прочёл бы как правила НПС (толчок «на 15 футов» сработал бы дважды).
    item.system.description.value += `<p>Заклинание: @UUID[${look.uuid}]{${escapeHtml(look.name)}}</p>`;
  }
  const old = actors.map((a) => a._id).filter((id) => game.actors.has(id));
  if (old.length) await Actor.implementation.deleteDocuments(old);
  await Actor.implementation.createDocuments(actors.map((a) => ({ ...a, folder: folder.id })), { keepId: true });
  return actors.length;
}

/**
 * Сброс игры по просьбе ГМа: состояние механизмов, головоломок и ловушек (флаг game) и старые флаги rpgm-* версии 1.
 * Обычное обновление карты его не вызывает.
 */
export async function resetState(scene) {
  const keys = Object.keys(scene.flags?.world ?? {}).filter((k) => k.startsWith("rpgm-"));
  for (const key of keys) await scene.unsetFlag("world", key);
  if (scene.flags?.[MODULE_ID]?.game) await scene.unsetFlag(MODULE_ID, "game");
  return keys.length;
}

const bridgeActive = () => !!game.modules?.get?.(MODULE_ID)?.active;

/**
 * Регионы и поведения под движок мира: DAS включён — его зоны (engine: "das"), выключен — поведения моста ("core");
 * общие — без пометки. Без модуля (макрос) Foundry не знает типов rpg-maker-bridge.*: такие поведения отбрасываются.
 */
export function forEngine(regions, { das = dasActive(), bridge = bridgeActive() } = {}) {
  const engine = das ? "das" : "core";
  const fits = (doc) => {
    const e = doc.flags?.[MODULE_ID]?.engine;
    return !e || e === engine;
  };
  return regions.filter(fits).map((r) => ({
    ...r,
    behaviors: (r.behaviors ?? []).filter((b) => fits(b) && (bridge || !String(b.type ?? "").startsWith(BRIDGE_TYPE)))
  }));
}

async function syncEmbedded(scene, type, docs) {
  if (type === "Region") return syncRegions(scene, docs);
  const collection = scene.getEmbeddedCollection(type);
  const incoming = new Set(docs.map((d) => d._id));
  // Этажи не удаляем: на них могут стоять токены и заметки ГМа.
  const remove = type === "Level" ? [] : collection.filter((d) => flag(d, "managed") && !incoming.has(d.id)).map((d) => d.id);
  const update = [];
  const create = [];
  for (const doc of docs) {
    if (collection.has(doc._id)) {
      const changes = foundry.utils.deepClone(doc);
      // Открытые и запертые по ходу игры двери остаются как есть; найденная потайная снова прячется и закрывается.
      if (type === "Wall" && doc.door !== SECRET_DOOR) delete changes.ds;
      update.push(changes);
    } else create.push(doc);
  }
  if (remove.length) await scene.deleteEmbeddedDocuments(type, remove);
  if (update.length) await scene.updateEmbeddedDocuments(type, update, { diff: true, recursive: false });
  if (create.length) await scene.createEmbeddedDocuments(type, create, { keepId: true });
  return { created: create.length, updated: update.length, removed: remove.length };
}

async function refreshThumbnail(scene) {
  try {
    if (!canvas?.ready) return;
    const t = await scene.createThumbnail();
    if (t?.thumb) await scene.update({ thumb: t.thumb });
  } catch (error) {
    console.warn(`${MODULE_ID} | миниатюра не создана`, error);
  }
}

/**
 * Журнал ГМа: решения головоломок, ловушки, тайники. Создаётся со стабильным _id, булавки сцены ссылаются на его страницы.
 * Страницы, добавленные ГМом вручную (без флага managed), при обновлении сохраняются.
 */
export async function importJournal(dir, manifest) {
  if (!manifest.journal || typeof JournalEntry === "undefined") return null;
  const data = await fetchJson(`${dir}/${manifest.journal}`);
  const existing = game.journal?.get(data._id);
  if (!existing) return JournalEntry.implementation.create(data, { keepId: true });
  const { pages, ownership, ...base } = data;
  void ownership;
  await existing.update(base);
  const collection = existing.pages;
  const incoming = new Set(pages.map((p) => p._id));
  const remove = collection.filter((p) => flag(p, "managed") && !incoming.has(p.id)).map((p) => p.id);
  const update = pages.filter((p) => collection.has(p._id));
  const create = pages.filter((p) => !collection.has(p._id));
  if (remove.length) await existing.deleteEmbeddedDocuments("JournalEntryPage", remove);
  if (update.length) await existing.updateEmbeddedDocuments("JournalEntryPage", update);
  if (create.length) await existing.createEmbeddedDocuments("JournalEntryPage", create, { keepId: true });
  return existing;
}

/** Журнал ГМа в мире: «world» — как в v1, «none» — без журнала (тайное только в сводке, ИИ-мастер ведёт сам). */
function journalMode() {
  try {
    return game.settings.get(MODULE_ID, "journal") ?? "world";
  } catch {
    return "world";
  }
}

/**
 * Чем в этом мире работают части карты. loot и traps — das (Dungeon Alchemist Secrets) или core (сам мост);
 * fx — sequencer или none. Поля das/sequencer/bridge/module оставлены для совместимости со сценами 1.x.
 */
export function enginesOf(bridge = bridgeActive()) {
  const das = dasActive();
  const sequencer = !!game.modules?.get?.("sequencer")?.active;
  return {
    loot: das ? "das" : "core", traps: bridge ? "core" : das ? "das" : "none", fx: sequencer ? "sequencer" : "none",
    das, sequencer, bridge, module: game.modules?.get?.(MODULE_ID)?.version ?? null
  };
}

export async function importMap(dir, manifest, { reset = false } = {}) {
  const data = await fetchJson(`${dir}/${manifest.scene}`);
  const bridge = bridgeActive();
  const before = (data.regions ?? []).reduce((n, r) => n + (r.behaviors ?? []).length, 0);
  data.regions = forEngine(data.regions ?? [], { bridge });
  const dropped = before - data.regions.reduce((n, r) => n + r.behaviors.length, 0);
  if (!bridge && dropped && (data.regions ?? []).length) {
    ui.notifications.warn(`rpg-maker: модуль-мост не включён — ловушки, механизмы и переходы карты не работают (${dropped} поведений отброшено). Включите модуль rpg-maker bridge.`);
  }
  data.flags ??= {};
  data.flags[MODULE_ID] = { ...(data.flags[MODULE_ID] ?? {}), engines: enginesOf(bridge) };
  const withJournal = manifest.journal && journalMode() !== "none";
  // Без журнала булавкам не на что ссылаться: они не создаются.
  if (!withJournal) data.notes = [];
  if (withJournal) {
    try {
      await importJournal(dir, manifest);
    } catch (error) {
      console.warn(`${MODULE_ID} | журнал ГМа не загружен`, error);
      ui.notifications.warn(`rpg-maker: журнал ГМа не загружен — ${error.message}`);
    }
  }
  try {
    await importTraps(dir, manifest);
  } catch (error) {
    console.warn(`${MODULE_ID} | ловушки DAS не загружены`, error);
    ui.notifications.warn(`rpg-maker: ловушки DAS не загружены — ${error.message}`);
  }
  const existing = findScene(manifest.id);
  if (!existing) {
    // Регионам нужны UUID сцены (ссылки «@REGION:…»), поэтому они создаются вторым шагом.
    const scene = await Scene.implementation.create({ ...data, regions: [] }, { keepEmbeddedIds: true });
    if (data.regions.length) await syncRegions(scene, data.regions);
    ui.notifications.info(`rpg-maker: сцена «${scene.name}» создана`);
    globalThis.Hooks?.callAll?.("rpgMakerBridge.imported", { scene, created: true, dir, manifest });
    return { scene, created: true };
  }
  if (reset) await resetState(existing);
  // Имя, активность, навигацию и стартовый вид ГМ мог поменять сам; _stats ведёт сервер. Состояние игры (флаг game)
  // в сборке не приходит и сохраняется: флаги сливаются, а не заменяются.
  const { levels, walls, lights, regions, notes, tiles, sounds, name, active, navigation, initial, _stats, ...base } = data;
  void levels; void walls; void lights; void regions; void notes; void tiles; void sounds; void name; void active; void navigation; void initial; void _stats;
  await existing.update(base);
  const counts = {};
  for (const [type, key] of EMBEDDED) counts[type] = await syncEmbedded(existing, type, data[key] ?? []);
  await refreshThumbnail(existing);
  const total = (k) => Object.values(counts).reduce((s, c) => s + c[k], 0);
  ui.notifications.info(`rpg-maker: «${existing.name}» обновлена${reset ? " и сброшена" : ""} — создано ${total("created")}, изменено ${total("updated")}, удалено ${total("removed")}`);
  globalThis.Hooks?.callAll?.("rpgMakerBridge.imported", { scene: existing, created: false, reset, dir, manifest });
  return { scene: existing, created: false, counts };
}

/**
 * Проверка основного маршрута настоящими коллизиями Foundry на открытой сцене.
 * Блок w × w проверяется тремя параллельными лучами: по центру и по краям полосы.
 */
export function checkRoute(scene = canvas?.scene) {
  if (!scene || canvas.scene?.id !== scene.id) throw new Error("Откройте сцену на холсте, чтобы проверить маршрут");
  const routes = flag(scene, "routes") ?? [];
  const grid = scene.grid.size;
  const backend = CONFIG.Canvas.polygonBackends.move;
  const problems = [];
  const doors = new Set();
  for (const route of routes) {
    const level = scene.levels.get(route.level) ?? canvas.level;
    const half = ((route.width - 1) / 2) * grid;
    for (let i = 0; i < route.points.length - 1; i++) {
      const [x0, y0] = route.points[i];
      const [x1, y1] = route.points[i + 1];
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const nx = -(y1 - y0) / len;
      const ny = (x1 - x0) / len;
      for (const k of [-1, 0, 1]) {
        const o = { x: x0 + nx * half * k * 0.98, y: y0 + ny * half * k * 0.98 };
        const d = { x: x1 + nx * half * k * 0.98, y: y1 + ny * half * k * 0.98 };
        let hits = [];
        try {
          hits = backend.testCollision(o, d, { type: "move", mode: "all", level }) ?? [];
        } catch (error) {
          problems.push(`не удалось проверить отрезок ${i + 1}: ${error.message}`);
          continue;
        }
        for (const vertex of hits) {
          for (const edge of vertex.edges ?? []) {
            const wall = edge.object?.document ?? edge.object;
            if (wall?.door) doors.add(wall.id);
            else problems.push(`стена ${wall?.id ?? edge.id ?? "?"} у точки ${Math.round(vertex.x)},${Math.round(vertex.y)}`);
          }
        }
      }
    }
  }
  return { ok: problems.length === 0, problems: [...new Set(problems)], doors: doors.size, routes: routes.length };
}

export async function openMapBrowser() {
  if (!game.user.isGM) return ui.notifications.warn("rpg-maker: импорт доступен только ГМу");
  const maps = await listMaps();
  const campaigns = await listCampaigns();
  const rows = maps.map((m, i) => {
    const v = m.manifest;
    const state = !m.scene ? "новая" : flag(m.scene, "buildHash") === v.buildHash ? "актуальна" : "есть обновление";
    return `<tr>
      <td><input type="radio" name="map" value="${i}" ${i === 0 ? "checked" : ""}></td>
      <td><strong>${escapeHtml(v.name)}</strong><br><small>${escapeHtml(v.id)} · v${escapeHtml(v.version)} · ${escapeHtml(v.buildHash)}</small></td>
      <td>${state}</td>
    </tr>`;
  }).join("");
  const content = maps.length
    ? `<p>Сборки из <code>Data/${MAPS_ROOT}/</code>. Обновление сохраняет игру: рычаги, решённые головоломки, сработавшие ловушки, двери, токены и лут остаются.</p>
       <p><small>${dasActive() ? "Ловушки, контейнеры и поиск — родные зоны DAS · Loot & Trade." : "DAS · Loot & Trade выключен: ловушки и поиск работают на поведениях моста."}${bridgeActive() ? "" : " Модуль-мост не включён: импорт без автоматики."}</small></p>
       <table class="rpgm-maps"><thead><tr><th></th><th>Карта</th><th>В мире</th></tr></thead><tbody>${rows}</tbody></table>
       <label class="rpgm-reset"><input type="checkbox" name="reset"> Сбросить игру на карте: взвести ловушки, вернуть рычаги и тайники</label>
       ${campaigns.length ? `<h3>Кампании</h3><table class="rpgm-maps"><tbody>${campaigns.map((c, i) => `<tr>
         <td><input type="radio" name="campaign" value="${i}" ${i === 0 ? "checked" : ""}></td>
         <td><strong>${escapeHtml(c.brief.name)}</strong><br><small>${escapeHtml(c.brief.campaign)} · v${escapeHtml(c.brief.version)} · карт ${(c.brief.maps ?? []).length}, переходов ${(c.brief.links ?? []).length}</small></td></tr>`).join("")}</tbody></table>` : ""}`
    : `<p>В <code>Data/${MAPS_ROOT}/</code> нет сборок rpg-maker. Загрузите карту командой <code>rpgm deploy &lt;карта&gt;</code>.</p>`;
  const DialogV2 = foundry.applications.api.DialogV2;
  const choice = await DialogV2.wait({
    window: { title: "rpg-maker: карты", icon: "fa-solid fa-map" },
    position: { width: 560 },
    content,
    buttons: [
      { action: "import", label: "Импортировать / обновить", icon: "fa-solid fa-file-import", default: true, disabled: !maps.length,
        callback: (event, button) => ({ index: Number(button.form.elements.map?.value ?? -1), reset: !!button.form.elements.reset?.checked }) },
      ...(campaigns.length && bridgeActive() ? [{ action: "campaign", label: "Кампания: импортировать и связать", icon: "fa-solid fa-diagram-project",
        callback: (event, button) => ({ campaign: Number(button.form.elements.campaign?.value ?? 0), reset: !!button.form.elements.reset?.checked }) }] : []),
      { action: "check", label: "Проверить маршрут на текущей сцене", icon: "fa-solid fa-route", callback: () => "check" },
      { action: "close", label: "Закрыть" }
    ],
    rejectClose: false
  });
  if (choice === "check") {
    try {
      const r = checkRoute();
      if (!r.routes) ui.notifications.warn("rpg-maker: у сцены нет сохранённого маршрута");
      else if (r.ok) ui.notifications.info(`rpg-maker: маршрут свободен, на пути дверей: ${r.doors}`);
      else ui.notifications.error(`rpg-maker: маршрут перекрыт — ${r.problems.slice(0, 3).join("; ")}`);
      console.log(`${MODULE_ID} | проверка маршрута`, r);
    } catch (error) {
      ui.notifications.warn(`rpg-maker: ${error.message}`);
    }
    return;
  }
  if (choice && typeof choice === "object" && choice.campaign !== undefined && campaigns[choice.campaign]) {
    try {
      const api = game.modules.get(MODULE_ID)?.api;
      const r = await api.importCampaign(campaigns[choice.campaign].brief.campaign, { reset: choice.reset });
      ui.notifications.info(`rpg-maker: кампания — карт ${r.imported}, связано переходов ${r.linked}${r.missing.length ? `, не хватает: ${r.missing.slice(0, 3).join(", ")}` : ""}`);
    } catch (error) {
      console.error(`${MODULE_ID} | кампания`, error);
      ui.notifications.error(`rpg-maker: кампания не импортирована — ${error.message}`);
    }
    return;
  }
  if (choice && typeof choice === "object" && maps[choice.index]) {
    const { dir, manifest } = maps[choice.index];
    try {
      const { scene } = await importMap(dir, manifest, { reset: choice.reset });
      scene.sheet?.render?.(false);
    } catch (error) {
      console.error(`${MODULE_ID} | импорт`, error);
      ui.notifications.error(`rpg-maker: импорт не удался — ${error.message}`);
    }
  }
}
