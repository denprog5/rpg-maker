// Клиент редактора rpg-maker: правка MapSpec на холсте, живая проверка сервером, сборка и загрузка.
import { initCatalog } from "./catalog.js";
import { drawTraps, hitTrap, presetArea, sourcePoint, trapPanel } from "./traps.js";
const $ = (s) => document.querySelector(s);
const canvas = $("#canvas");
const ctx = canvas.getContext("2d");

// Группы инструментов — по тому, что меняется на карте: план, проёмы, наполнение, маршрут отряда.
const TOOLS = [
  { id: "select", group: "Правка", label: "Выбор", key: "V", hint: "Клик — выбрать, тянуть — двигать. R — поворот, F — отражение, Del — удалить." },
  { id: "erase", group: "Правка", label: "Ластик", key: "D", hint: "Щёлкните по объекту, чтобы удалить." },
  { id: "room", group: "План", label: "Комната", key: "1", hint: "Тяните прямоугольник по клеткам. Стены строятся сами по границам." },
  { id: "corridor", group: "План", label: "Коридор", key: "2", hint: "Тяните прямоугольник. Чтобы коридор открывался в комнату без стены, добавьте её id в openTo." },
  { id: "wall", group: "План", label: "Стена", key: "7", hint: "Дополнительная стена внутри площади: тяните по линии сетки." },
  { id: "door", group: "Проёмы", label: "Дверь", key: "3", hint: "Тяните вдоль стены по линии сетки: 2–3 клетки, 3 на основном маршруте." },
  { id: "arch", group: "Проёмы", label: "Арка", key: "4", hint: "Проём без двери: тяните вдоль стены." },
  { id: "secret", group: "Проёмы", label: "Потайная", key: "5", hint: "Потайная дверь: видна только ГМу." },
  { id: "window", group: "Проёмы", label: "Окно", key: "6", hint: "Окно: видно насквозь, пройти нельзя." },
  { id: "prop", group: "Наполнение", label: "Предмет", key: "8", hint: "Выберите ассет в палитре и щёлкните по карте." },
  { id: "decal", group: "Наполнение", label: "Декаль", key: "9", hint: "Проходимая деталь пола из палитры." },
  { id: "light", group: "Наполнение", label: "Свет", key: "L", hint: "Щёлкните, чтобы поставить источник; пресет — в свойствах." },
  { id: "trap", group: "Механика", label: "Ловушка", key: "T", hint: "Выберите ловушку на панели над картой и протяните плитку, на которую наступают." },
  { id: "mechanism", group: "Механика", label: "Механизм", key: "M", hint: "Щёлкните по предмету (рычаг, котёл, люстра) — он станет механизмом; по полу — механизм на клетке. Состояния и эффекты — в свойствах." },
  { id: "slot", group: "Кампания", label: "Слот", key: "O", hint: "Щёлкните по полу: место, которое мастер наполнит (житель, бой, тайник, доска объявлений). Вид слота — в свойствах." },
  { id: "portal", group: "Кампания", label: "Переход", key: "P", hint: "Тяните клетки входа у края или двери. Прибытие — площадка 3 × 3 рядом, поправьте в свойствах. Куда ведёт — решает campaign.yaml." },
  { id: "spawn", group: "Маршрут", label: "Старт", key: "S", hint: "Тяните прямоугольник стартовой зоны отряда." },
  { id: "entrance", group: "Маршрут", label: "Вход", key: "E", hint: "Тяните по краю карты: откуда приходит отряд." },
  { id: "exit", group: "Маршрут", label: "Выход", key: "X", hint: "Тяните по краю карты: куда ведёт маршрут." }
];

const state = {
  maps: [], id: null, spec: null, pack: null, analysis: null, level: 0, tool: "select", sel: null,
  view: { scale: 26, ox: 30, oy: 30 }, drag: null, asset: null, history: [], dirty: false,
  images: new Map(), patterns: new Map(), show: { lane: true, blocked: true, lights: true, game: true }, mouse: null,
  source: localStorage.getItem("rpgm-asset-source") ?? "",
  // Предмет в руке: kit — комплект (кровать с постелью, набор пака), placeRot — поворот следующей постановки.
  kit: null, placeRot: 0, hover: null,
  // Ловушки: каталог пресетов с сервера, выбранный пресет и шаг размещения { index, step: "source" | "area" }.
  trapPresets: [], trapPreset: localStorage.getItem("rpgm-trap-preset") ?? "fireball", trapStep: null
};

// ── API ──────────────────────────────────────────────────────────────────────
async function api(method, url, body) {
  // Сервер принимает изменения только как JSON (защита от запросов с чужих сайтов), поэтому заголовок есть всегда.
  const write = method !== "GET";
  const res = await fetch(url, { method, headers: write ? { "content-type": "application/json" } : {}, body: write ? JSON.stringify(body ?? {}) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { conflict: res.status === 409 && data.conflict });
  return data;
}
const status = (text, kind = "") => { const el = $("#status"); el.textContent = text; el.style.color = kind === "err" ? "var(--err)" : kind === "ok" ? "var(--ok)" : ""; };

// ── Модель ───────────────────────────────────────────────────────────────────
const level = () => state.spec.levels[state.level];
const arr = (obj, key) => (obj[key] ??= []);
function snapshot() {
  state.history.push(JSON.stringify(state.spec));
  if (state.history.length > 120) state.history.shift();
}
function setDirty(dirty) {
  state.dirty = dirty;
  $("#save").classList.toggle("dirty", dirty);
  $("#save").title = dirty ? "Есть несохранённые изменения (Ctrl+S)" : "Ctrl+S";
}
function changed() {
  setDirty(true);
  status("есть несохранённые изменения");
  scheduleCheck();
  render();
  showSelection();
}
function uniqueId(prefix, list) {
  const ids = new Set(list.map((x) => x.id));
  let n = list.length + 1;
  while (ids.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}
// Индекс ассетов пака по id: assetMeta зовётся на каждый предмет при каждой перерисовке.
const metaIndex = { list: null, size: -1, map: new Map() };
const assetMeta = (id) => {
  const list = state.pack?.assets;
  if (!list) return undefined;
  if (metaIndex.list !== list || metaIndex.size !== list.length) Object.assign(metaIndex, { list, size: list.length, map: new Map(list.map((a) => [a.id, a])) });
  return metaIndex.map.get(id);
};
/** Адрес картинки с версией файла: такой адрес браузер кэширует и при перезагрузке страницы не запрашивает. */
const assetUrl = (a) => `/api/asset/${state.pack.id}/${a.id}${a.v ? `?v=${a.v}` : ""}`;
const areaRects = (a) => (a.rect ? [a.rect] : a.rects ?? []);

let checkTimer;
function scheduleCheck() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(runCheck, 250);
}
async function runCheck() {
  try {
    const result = await api("POST", "/api/check", { spec: state.spec });
    if (result.schemaError) { showIssues([{ rule: "схема", severity: "error", message: result.schemaError }]); return; }
    state.analysis = result;
    showIssues(result.issues);
    render();
  } catch (e) { status(e.message, "err"); }
}

// ── Загрузка ────────────────────────────────────────────────────────────────
async function loadMaps(select) {
  const { maps } = await api("GET", "/api/maps");
  state.maps = maps;
  $("#mapSelect").innerHTML = maps.map((m) => `<option value="${m.id}">${escapeHtml(m.name)} (${m.id})</option>`).join("");
  const id = select ?? location.hash.slice(1) ?? maps[0]?.id;
  if (maps.length) await loadMap(maps.some((m) => m.id === id) ? id : maps[0].id);
}
async function loadMap(id) {
  if (state.dirty && !confirm("Есть несохранённые изменения. Открыть другую карту?")) { $("#mapSelect").value = state.id; return; }
  const data = await api("GET", `/api/map/${id}`);
  Object.assign(state, { id, spec: data.raw, fileHash: data.fileHash, pack: data.pack, analysis: data.analysis, level: 0, sel: null, history: [], trapStep: null });
  state.trapPresets = data.trapPresets ?? [];
  state.kinds = data.kinds ?? { slot: [], portal: [], mechanism: [] };
  renderTrapBar();
  setDirty(false);
  location.hash = id;
  $("#mapSelect").value = id;
  $("#levelSelect").innerHTML = state.spec.levels.map((l, i) => `<option value="${i}">${escapeHtml(l.name)}</option>`).join("");
  $("#packName").textContent = state.pack.name;
  fitView();
  renderPalette();
  catalog?.refresh();
  showIssues(data.analysis.issues);
  showSelection();
  status(`${state.spec.name}: ${state.spec.grid.cols}×${state.spec.grid.rows}`);
  render();
  api("GET", `/api/build/${id}`).then(showBuild).catch(() => showBuild(null));
}

// ── Изображения ──────────────────────────────────────────────────────────────
function image(assetId) {
  if (!assetId) return null;
  let entry = state.images.get(assetId);
  if (!entry) {
    entry = { img: new Image(), ok: false };
    const meta = assetMeta(assetId);
    if (meta?.ready) {
      entry.img.decoding = "async";
      entry.img.onload = () => { entry.ok = true; renderSoon(); };
      entry.img.src = assetUrl(meta);
    }
    state.images.set(assetId, entry);
  }
  return entry.ok ? entry.img : null;
}
function floorFill(floor) {
  const mat = state.pack?.materials[floor];
  if (!mat) return "#4b4036";
  const img = image(mat.texture);
  if (!img) return colorOf(floor);
  const key = `${floor}`;
  let pat = state.patterns.get(key);
  if (!pat) {
    pat = ctx.createPattern(img, "repeat");
    pat.setTransform(new DOMMatrix().scaleSelf(mat.tileCells / img.width));
    state.patterns.set(key, pat);
  }
  return pat;
}
function colorOf(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 22% 30%)`;
}

// ── Вид ─────────────────────────────────────────────────────────────────────
function fitView() {
  const r = canvas.getBoundingClientRect();
  const { cols, rows } = state.spec.grid;
  const scale = Math.min((r.width - 40) / cols, (r.height - 40) / rows);
  state.view = { scale, ox: (r.width - cols * scale) / 2, oy: (r.height - rows * scale) / 2 };
  state.fitScale = scale;
}
const toGrid = (px, py) => [(px - state.view.ox) / state.view.scale, (py - state.view.oy) / state.view.scale];
const toScreen = (gx, gy) => [gx * state.view.scale + state.view.ox, gy * state.view.scale + state.view.oy];
const snap = (v, step = 1) => Math.round(v / step) * step;

// ── Отрисовка ───────────────────────────────────────────────────────────────
// Картинки догружаются по одной; перерисовка по каждой из сотни onload сливается в одну на кадр.
let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}
function render() {
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#0d0c0b";
  ctx.fillRect(0, 0, r.width, r.height);
  if (!state.spec) return;
  const { scale, ox, oy } = state.view;
  const { cols, rows } = state.spec.grid;
  const lv = level();
  $("#zoom").textContent = `${Math.round((scale / (state.fitScale || scale)) * 100)}%`;
  const an = state.analysis?.levels?.[state.level];
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);
  const px = 1 / scale;

  ctx.fillStyle = "#1a1714";
  ctx.fillRect(0, 0, cols, rows);
  for (const area of lv.areas) {
    ctx.fillStyle = floorFill(area.floor);
    for (const [x, y, w, h] of areaRects(area)) ctx.fillRect(x, y, w, h);
  }
  for (const d of lv.decals ?? []) {
    const meta = assetMeta(d.asset);
    const size = d.size ?? meta?.footprint ?? [1, 1];
    drawSprite(image(d.asset), [d.at[0] + size[0] / 2, d.at[1] + size[1] / 2], size, d.rot ?? 0, false, d.opacity ?? 1, d.asset, true);
  }

  ctx.strokeStyle = "rgba(230,220,200,0.13)";
  ctx.lineWidth = px;
  ctx.beginPath();
  for (let x = 0; x <= cols; x++) { ctx.moveTo(x, 0); ctx.lineTo(x, rows); }
  for (let y = 0; y <= rows; y++) { ctx.moveTo(0, y); ctx.lineTo(cols, y); }
  ctx.stroke();

  if (an && state.show.lane && an.lane?.found) {
    ctx.fillStyle = "rgba(40,220,230,0.16)";
    for (const c of an.lane.cells) ctx.fillRect(c % cols, Math.floor(c / cols), 1, 1);
    ctx.strokeStyle = "rgba(60,240,255,0.8)";
    ctx.lineWidth = 2.5 * px;
    ctx.beginPath();
    an.lane.path.forEach(([x, y], i) => (i ? ctx.lineTo(x + an.lane.width / 2, y + an.lane.width / 2) : ctx.moveTo(x + an.lane.width / 2, y + an.lane.width / 2)));
    ctx.stroke();
  }
  if (an && state.show.blocked) {
    ctx.fillStyle = "rgba(255,120,40,0.2)";
    for (const c of an.blocked) ctx.fillRect(c % cols, Math.floor(c / cols), 1, 1);
  }

  const props = lv.props ?? [];
  // Слои как у фона (src/render/layers.ts): ковры и проходимое на полу, мебель, затем то, что лежит на мебели
  // (одеяло и подушки на кровати, мелочь на столе). Слой приходит с сервера; пока анализа нет — по профилю ассета.
  // Наборы мебели (groups) рисуются по развёрнутым сервером данным; правятся в map.yaml. Внутри слоя порядок тот же,
  // что у фона: сначала свои предметы карты, потом предметы наборов.
  const fallbackLayer = (asset) => ((assetMeta(asset)?.profile ?? "low") === "none" ? 0 : 1);
  const drawList = [
    ...(an?.groupItems ?? []).map((g, i) => ({ layer: g.layer ?? (g.profile === "none" ? 0 : 1), order: 1e6 + i, draw: () => drawSprite(image(g.asset), g.center, g.size, g.rot ?? 0, g.flip, 1, g.asset, false) })),
    ...props.map((p, i) => ({
      layer: an?.props?.[i]?.id === p.id ? an.props[i].layer ?? fallbackLayer(p.asset) : fallbackLayer(p.asset), order: i,
      draw: () => { const g = propGeom(p); drawSprite(image(p.asset), g.center, g.size, p.rot ?? 0, p.flip, 1, p.asset, false); }
    }))
  ];
  for (const item of drawList.sort((a, b) => a.layer - b.layer || a.order - b.order)) item.draw();
  drawGhost(px);

  if (an) {
    const COLORS = { solid: "#ff4d4d", low: "#ffa23a", limited: "#ffd54a", foliage: "#7fd36b", window: "#5fd3ff", veil: "#c78bff" };
    for (const [o, x, y, kind, profile] of an.edges) {
      let color = kind === "wall" ? COLORS[profile] ?? "#ccc" : kind === "door" ? "#4d7cff" : kind === "secret" ? "#b04dff" : kind === "window" ? "#5fd3ff" : kind === "border" ? "#4dff88" : kind === "arch" ? "#e0c080" : null;
      if (!color || (kind === "wall" && profile === "none")) continue;
      ctx.strokeStyle = color;
      ctx.lineWidth = (kind === "door" || kind === "secret" ? 5 : 3) * px;
      ctx.setLineDash(kind === "arch" ? [0.2, 0.15] : []);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(o === "h" ? x + 1 : x, o === "h" ? y : y + 1);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // Контур предмета — по укрытию: оранжевый ½, жёлтый ¾, красный полное; штриховка — трудная местность.
    const COVER = { half: "#ffa23a", threeQuarters: "#ffd54a", total: "#ff4d4d" };
    for (const prop of an.props) {
      const path = () => { ctx.beginPath(); prop.poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); };
      if (prop.difficult && state.show.blocked) {
        ctx.save(); path(); ctx.clip();
        ctx.strokeStyle = "rgba(210,170,100,0.8)"; ctx.lineWidth = 1.2 * px;
        const xs = prop.poly.map((p) => p[0]); const ys = prop.poly.map((p) => p[1]);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        ctx.beginPath();
        for (let t = x0 - (y1 - y0); t < x1; t += 0.22) { ctx.moveTo(t, y1); ctx.lineTo(t + (y1 - y0), y0); }
        ctx.stroke(); ctx.restore();
      }
      if (prop.profile === "none") continue;
      ctx.strokeStyle = COVER[prop.cover] ?? COLORS[prop.profile] ?? "#fff";
      ctx.lineWidth = (prop.cover === "total" ? 2 : 1.5) * px;
      path();
      ctx.stroke();
    }
    if (state.show.lights) {
      for (const l of an.lights) {
        ctx.strokeStyle = l.color + "88";
        ctx.lineWidth = 1.2 * px;
        ctx.setLineDash([0.18, 0.14]);
        ctx.beginPath(); ctx.arc(l.at[0], l.at[1], l.dim, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = l.color;
        ctx.beginPath(); ctx.arc(l.at[0], l.at[1], 0.16, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  if (state.spec.spawn) {
    const [sx, sy, sw, sh] = state.spec.spawn;
    ctx.strokeStyle = "#4dff88";
    ctx.lineWidth = 2 * px;
    ctx.setLineDash([0.25, 0.15]);
    ctx.strokeRect(sx, sy, sw, sh);
    ctx.setLineDash([]);
  }

  if (state.show.game) {
    drawGameplay(lv, px);
    drawTraps(ctx, lv, px, { presets: state.trapPresets, propGeom, selected: state.sel?.type === "trap" ? state.sel.index : -1 });
  }
  drawSelection(px);
  drawDragPreview(px);
  drawLabels();
}

/** Плиты и рычаги головоломок, ловушки и тайники из map.yaml. */
function drawGameplay(lv, px) {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 0.42px Bahnschrift, sans-serif";
  for (const puzzle of lv.puzzles ?? []) {
    for (const plate of puzzle.plates ?? []) {
      const [x, y, w, h] = plate.rect;
      ctx.fillStyle = "rgba(226,169,72,0.3)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "#e2a948"; ctx.lineWidth = 2 * px;
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = "#ffe2a0";
      ctx.fillText(plate.label ?? plate.id, x + w / 2, y + h / 2);
    }
  }
  drawCampaignObjects(lv, px);
  for (const loot of lv.loot ?? []) {
    const [x, y] = loot.at;
    ctx.fillStyle = "#7dffb0"; ctx.strokeStyle = "#0d0c0b"; ctx.lineWidth = 2 * px;
    ctx.beginPath(); ctx.moveTo(x, y - 0.34); ctx.lineTo(x + 0.34, y); ctx.lineTo(x, y + 0.34); ctx.lineTo(x - 0.34, y); ctx.closePath();
    ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

/** Слот как точка или область: центр для значка. */
function slotCenter(lv, s) {
  if (s.at) return s.at;
  if (s.rect) return [s.rect[0] + s.rect[2] / 2, s.rect[1] + s.rect[3] / 2];
  const prop = s.prop && (lv.props ?? []).find((p) => p.id === s.prop);
  if (prop) return propGeom(prop).center;
  const area = s.area && lv.areas.find((a) => a.id === s.area);
  const r = area && areaRects(area)[0];
  return r ? [r[0] + r[2] / 2, r[1] + r[3] / 2] : null;
}
/** Прямоугольник механизма: предмет или своя область. */
function mechanismBox(lv, m) {
  const prop = m.prop && (lv.props ?? []).find((p) => p.id === m.prop);
  return prop ? propGeom(prop).box : m.rect ?? null;
}
const SLOT_LETTER = { inhabitant: "Ж", encounter: "Б", entry: "В", patrol: "П", objective: "Ц", shop: "Л", service: "У", cache: "Т", clue: "З", rest: "О", hide: "С", vantage: "Н", seat: "М", board: "Д" };

/** Слоты, переходы и механизмы — данные кампании и мастера. На сцене они не рисуются, только здесь. */
function drawCampaignObjects(lv, px) {
  for (const p of lv.portals ?? []) {
    const [x, y, w, h] = p.enter;
    ctx.fillStyle = "rgba(138,92,255,0.32)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "#b79cff"; ctx.lineWidth = 2 * px;
    ctx.strokeRect(x, y, w, h);
    if (p.arrive) { ctx.setLineDash([0.2, 0.12]); ctx.strokeRect(...p.arrive); ctx.setLineDash([]); }
    ctx.fillStyle = "#e6dcff";
    ctx.fillText(`⇄ ${p.id}`, x + w / 2, y + h / 2);
  }
  for (const m of lv.mechanisms ?? []) {
    const box = mechanismBox(lv, m);
    if (!box) continue;
    const [x, y, w, h] = box;
    ctx.strokeStyle = "#5fd3ff"; ctx.lineWidth = 2.5 * px;
    ctx.setLineDash([0.15, 0.1]); ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
    ctx.fillStyle = "#bff0ff";
    ctx.fillText(`⚙ ${m.id}`, x + w / 2, y - 0.3);
  }
  for (const s of lv.slots ?? []) {
    const c = slotCenter(lv, s);
    if (!c) continue;
    if (s.rect) { ctx.strokeStyle = "rgba(127,211,107,0.8)"; ctx.lineWidth = 1.5 * px; ctx.strokeRect(...s.rect); }
    // Не меньше 8 пикселей экрана: на обзорном масштабе клетка — несколько пикселей.
    const r = Math.max(0.32, 8 * px);
    ctx.fillStyle = s.secret ? "#c78bff" : "#7fd36b"; ctx.strokeStyle = "#0d0c0b"; ctx.lineWidth = 2 * px;
    ctx.beginPath(); ctx.arc(c[0], c[1], r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.save();
    ctx.font = `bold ${r * 1.25}px Bahnschrift, sans-serif`;
    ctx.fillStyle = "#0d0c0b";
    ctx.fillText(SLOT_LETTER[s.kind] ?? "?", c[0], c[1] + r * 0.06);
    ctx.restore();
  }
}

function propGeom(p) {
  const meta = assetMeta(p.asset);
  const size = p.size ?? meta?.footprint ?? [1, 1];
  const rad = ((p.rot ?? 0) * Math.PI) / 180;
  const bw = Math.abs(size[0] * Math.cos(rad)) + Math.abs(size[1] * Math.sin(rad));
  const bh = Math.abs(size[0] * Math.sin(rad)) + Math.abs(size[1] * Math.cos(rad));
  return { size, box: [p.at[0], p.at[1], bw, bh], center: [p.at[0] + bw / 2, p.at[1] + bh / 2] };
}

function drawSprite(img, center, size, rot, flip, alpha, label, decal) {
  ctx.save();
  ctx.translate(center[0], center[1]);
  ctx.rotate((rot * Math.PI) / 180);
  if (flip) ctx.scale(-1, 1);
  ctx.globalAlpha = alpha;
  const [w, h] = size;
  if (img) {
    const ar = img.width / img.height;
    let dw = w, dh = w / ar;
    if (dh > h) { dh = h; dw = h * ar; }
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  } else {
    ctx.fillStyle = decal ? "rgba(120,110,90,0.25)" : "rgba(110,86,60,0.75)";
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.strokeStyle = "rgba(240,210,160,0.7)";
    ctx.lineWidth = 0.04;
    ctx.strokeRect(-w / 2, -h / 2, w, h);
  }
  ctx.restore();
}

function drawSelection(px) {
  const sel = state.sel;
  if (!sel) return;
  ctx.strokeStyle = "#ffe27a";
  ctx.lineWidth = 2.5 * px;
  ctx.setLineDash([0.2, 0.12]);
  const lv = level();
  if (sel.type === "prop") { const [x, y, w, h] = propGeom(lv.props[sel.index]).box; ctx.strokeRect(x, y, w, h); }
  if (sel.type === "decal") { const d = lv.decals[sel.index]; const s = d.size ?? assetMeta(d.asset)?.footprint ?? [1, 1]; ctx.strokeRect(d.at[0], d.at[1], s[0], s[1]); }
  if (sel.type === "area") for (const [x, y, w, h] of areaRects(lv.areas[sel.index])) ctx.strokeRect(x, y, w, h);
  if (sel.type === "light") { const l = lv.lights[sel.index]; ctx.beginPath(); ctx.arc(l.at[0], l.at[1], 0.4, 0, Math.PI * 2); ctx.stroke(); }
  if (sel.type === "opening" || sel.type === "wall") {
    const o = (sel.type === "opening" ? lv.openings : lv.walls)[sel.index];
    ctx.lineWidth = 8 * px;
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(255,226,122,0.6)";
    ctx.beginPath(); ctx.moveTo(o.a[0], o.a[1]); ctx.lineTo(o.b[0], o.b[1]); ctx.stroke();
  }
  ctx.setLineDash([]);
}

function drawDragPreview(px) {
  const d = state.drag;
  if (!d || !d.preview) return;
  ctx.strokeStyle = "#ffe27a";
  ctx.lineWidth = 3 * px;
  if (d.preview.rect) { const [x, y, w, h] = d.preview.rect; ctx.strokeRect(x, y, w, h); }
  if (d.preview.seg) { const [a, b] = d.preview.seg; ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); }
}

function drawLabels() {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = "12px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const area of level().areas) {
    const [x, y, w, h] = areaRects(area)[0] ?? [0, 0, 0, 0];
    const [sx, sy] = toScreen(x + w / 2, y + h / 2);
    if (state.view.scale * Math.min(w, h) < 30) continue;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    const text = area.name ?? area.id;
    const tw = ctx.measureText(text).width + 10;
    ctx.fillRect(sx - tw / 2, sy - 9, tw, 18);
    ctx.fillStyle = "#e9dcc5";
    ctx.fillText(text, sx, sy);
  }
  for (const issue of state.analysis?.issues ?? []) {
    if (!issue.at || issue.severity === "info" || (issue.level && issue.level !== level().id)) continue;
    const [sx, sy] = toScreen(issue.at[0] + 0.5, issue.at[1] + 0.5);
    ctx.strokeStyle = issue.severity === "error" ? "#ff4a3a" : "#ffc94a";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(sx, sy, Math.max(10, state.view.scale * 0.7), 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText(issue.rule, sx, sy - Math.max(14, state.view.scale * 0.9));
  }
}

// ── Попадание ────────────────────────────────────────────────────────────────
function distToSeg([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function hit([gx, gy]) {
  const lv = level();
  const inBox = ([x, y, w, h]) => gx >= x && gx <= x + w && gy >= y && gy <= y + h;
  for (let i = (lv.lights ?? []).length - 1; i >= 0; i--) if (Math.hypot(lv.lights[i].at[0] - gx, lv.lights[i].at[1] - gy) < 0.4) return { type: "light", index: i };
  for (let i = (lv.openings ?? []).length - 1; i >= 0; i--) if (distToSeg([gx, gy], lv.openings[i].a, lv.openings[i].b) < 0.25) return { type: "opening", index: i };
  for (let i = (lv.walls ?? []).length - 1; i >= 0; i--) if (distToSeg([gx, gy], lv.walls[i].a, lv.walls[i].b) < 0.2) return { type: "wall", index: i };
  if (state.show.game) {
    const slotR = Math.max(0.4, 9 / state.view.scale);
    for (let i = (lv.slots ?? []).length - 1; i >= 0; i--) { const c = slotCenter(lv, lv.slots[i]); if (c && Math.hypot(c[0] - gx, c[1] - gy) < slotR) return { type: "slot", index: i }; }
    for (let i = (lv.portals ?? []).length - 1; i >= 0; i--) if (inBox(lv.portals[i].enter)) return { type: "portal", index: i };
    for (let i = (lv.mechanisms ?? []).length - 1; i >= 0; i--) { const b = mechanismBox(lv, lv.mechanisms[i]); if (b && !lv.mechanisms[i].prop && inBox(b)) return { type: "mechanism", index: i }; }
  }
  for (let i = (lv.props ?? []).length - 1; i >= 0; i--) if (inBox(propGeom(lv.props[i]).box)) {
    // Предмет-механизм выбирается как механизм: свойства механизма важнее свойств картинки.
    const m = state.show.game && state.tool === "select" ? (lv.mechanisms ?? []).findIndex((x) => x.prop === lv.props[i].id) : -1;
    return m >= 0 ? { type: "mechanism", index: m } : { type: "prop", index: i };
  }
  if (state.show.game) { const t = hitTrap(lv, [gx, gy], propGeom); if (t >= 0) return { type: "trap", index: t }; }
  for (let i = (lv.decals ?? []).length - 1; i >= 0; i--) {
    const d = lv.decals[i]; const s = d.size ?? assetMeta(d.asset)?.footprint ?? [1, 1];
    if (inBox([d.at[0], d.at[1], s[0], s[1]])) return { type: "decal", index: i };
  }
  for (let i = lv.areas.length - 1; i >= 0; i--) if (areaRects(lv.areas[i]).some(inBox)) return { type: "area", index: i };
  return null;
}
const listOf = (type) => ({ prop: "props", decal: "decals", light: "lights", opening: "openings", wall: "walls", area: "areas", trap: "traps", slot: "slots", portal: "portals", mechanism: "mechanisms" })[type];

// ── Мышь ─────────────────────────────────────────────────────────────────────
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  const mx = e.clientX - r.left, my = e.clientY - r.top;
  const [gx, gy] = toGrid(mx, my);
  state.view.scale = Math.max(4, Math.min(160, state.view.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  state.view.ox = mx - gx * state.view.scale;
  state.view.oy = my - gy * state.view.scale;
  render();
}, { passive: false });

canvas.addEventListener("mousedown", (e) => {
  if (!state.spec) return;
  const r = canvas.getBoundingClientRect();
  const m = [e.clientX - r.left, e.clientY - r.top];
  const g = toGrid(...m);
  if (e.button === 1 || e.button === 2 || state.space) { state.drag = { pan: true, start: m, ox: state.view.ox, oy: state.view.oy }; return; }
  const tool = state.tool;
  const lv = level();
  if (tool === "select") {
    state.sel = hit(g);
    showSelection();
    if (state.sel && state.sel.type !== "opening" && state.sel.type !== "wall") {
      const obj = lv[listOf(state.sel.type)][state.sel.index];
      snapshot();
      state.drag = { move: true, start: g, orig: JSON.parse(JSON.stringify(obj)), moved: false };
    }
    render();
    return;
  }
  if (tool === "erase") {
    const h = hit(g);
    if (h) { snapshot(); lv[listOf(h.type)].splice(h.index, 1); state.sel = null; changed(); }
    return;
  }
  if (tool === "prop" || tool === "decal") {
    if (!state.asset) { status("выберите ассет в палитре или каталоге (C)", "err"); return; }
    const items = placement(g);
    snapshot();
    if (tool === "prop") {
      for (const it of items) {
        const prop = { id: uniqueId(it.asset, lv.props), asset: it.asset, at: it.at };
        for (const k of ["rot", "size", "flip", "profile"]) if (it[k]) prop[k] = it[k];
        arr(lv, "props").push(prop);
      }
      state.sel = { type: "prop", index: lv.props.length - items.length };
    } else {
      const decal = { asset: state.asset, at: items[0].at };
      if (items[0].rot) decal.rot = items[0].rot;
      arr(lv, "decals").push(decal);
      state.sel = { type: "decal", index: lv.decals.length - 1 };
    }
    changed();
    return;
  }
  if (tool === "light") {
    snapshot();
    const preset = state.lightPreset ?? Object.keys(state.pack.lights)[0];
    arr(lv, "lights").push({ at: [snap(g[0], 0.5), snap(g[1], 0.5)], preset });
    state.sel = { type: "light", index: lv.lights.length - 1 };
    changed();
    return;
  }
  if (tool === "trap") {
    const step = state.trapStep;
    const trap = step && lv.traps?.[step.index];
    if (trap && step.step === "source") {
      // Источник — предмет под курсором (статуя, сопло) или центр клетки.
      const h = hit(g);
      snapshot();
      trap.source = h?.type === "prop" ? lv.props[h.index].id : [Math.floor(g[0]) + 0.5, Math.floor(g[1]) + 0.5];
      const preset = state.trapPresets.find((p) => p.id === trap.preset);
      if (preset && preset.area.kind !== "plate") trap.area = presetArea(preset, trap.rect, sourcePoint(trap, lv, propGeom));
      state.trapStep = { index: step.index, step: "area" };
      changed();
      trapHint();
      return;
    }
    state.drag = { rect: true, trap: trap && step.step === "area" ? "area" : "plate", start: [Math.floor(g[0]), Math.floor(g[1])] };
    return;
  }
  if (tool === "slot") {
    const cx = Math.floor(g[0]) + 0.5, cy = Math.floor(g[1]) + 0.5;
    snapshot();
    const kind = state.slotKind ?? "inhabitant";
    arr(lv, "slots").push({ id: uniqueId(kind, lv.slots), kind, mode: "open", at: [cx, cy] });
    state.sel = { type: "slot", index: lv.slots.length - 1 };
    changed();
    showSelection();
    return;
  }
  if (tool === "mechanism") {
    const h = hit(g);
    snapshot();
    const prop = h?.type === "prop" ? lv.props[h.index] : null;
    const base = { name: prop ? prop.id : "Механизм", kind: "lever", states: ["off", "on"], effects: {} };
    const mech = prop ? { id: uniqueId(prop.id.replace(/-\d+$/, ""), lv.mechanisms), ...base, prop: prop.id } : { id: uniqueId("lever", lv.mechanisms), ...base, rect: [Math.floor(g[0]), Math.floor(g[1]), 1, 1] };
    arr(lv, "mechanisms").push(mech);
    state.sel = { type: "mechanism", index: lv.mechanisms.length - 1 };
    changed();
    showSelection();
    return;
  }
  if (["room", "corridor", "spawn", "portal"].includes(tool)) { state.drag = { rect: true, start: [Math.floor(g[0]), Math.floor(g[1])] }; return; }
  state.drag = { seg: true, start: [snap(g[0]), snap(g[1])] };
});

window.addEventListener("mousemove", (e) => {
  if (!state.spec) return;
  const r = canvas.getBoundingClientRect();
  const m = [e.clientX - r.left, e.clientY - r.top];
  const g = toGrid(...m);
  $("#coords").textContent = `${g[0].toFixed(1)}, ${g[1].toFixed(1)}`;
  const inside = m[0] >= 0 && m[1] >= 0 && m[0] <= r.width && m[1] <= r.height;
  const ghost = (state.tool === "prop" || state.tool === "decal") && state.asset;
  if (ghost && (inside || state.hover)) { state.hover = inside ? g : null; renderSoon(); }
  const d = state.drag;
  if (!d) return;
  if (d.pan) { state.view.ox = d.ox + m[0] - d.start[0]; state.view.oy = d.oy + m[1] - d.start[1]; render(); return; }
  if (d.move) {
    const dx = g[0] - d.start[0], dy = g[1] - d.start[1];
    const obj = level()[listOf(state.sel.type)][state.sel.index];
    const step = ["area", "trap", "portal", "mechanism"].includes(state.sel.type) ? 1 : 0.5;
    const sx = snap(dx, step), sy = snap(dy, step);
    if (!sx && !sy && !d.moved) return;
    d.moved = true;
    if (state.sel.type === "trap") {
      const sh = ([x, y, w, h]) => [x + Math.round(sx), y + Math.round(sy), w, h];
      obj.rect = sh(d.orig.rect);
      if (d.orig.area) obj.area = sh(d.orig.area);
      if (Array.isArray(d.orig.source)) obj.source = [d.orig.source[0] + Math.round(sx), d.orig.source[1] + Math.round(sy)];
    } else if (state.sel.type === "portal") {
      const sh = ([x, y, w, h]) => [x + Math.round(sx), y + Math.round(sy), w, h];
      obj.enter = sh(d.orig.enter);
      if (d.orig.arrive) obj.arrive = sh(d.orig.arrive);
    } else if (state.sel.type === "mechanism" || (state.sel.type === "slot" && !d.orig.at)) {
      if (d.orig.rect) obj.rect = [d.orig.rect[0] + Math.round(sx), d.orig.rect[1] + Math.round(sy), d.orig.rect[2], d.orig.rect[3]];
    } else if (state.sel.type === "area") {
      if (obj.rect) obj.rect = [d.orig.rect[0] + sx, d.orig.rect[1] + sy, obj.rect[2], obj.rect[3]];
      if (obj.rects) obj.rects = d.orig.rects.map(([x, y, w, h]) => [x + sx, y + sy, w, h]);
    } else obj.at = [d.orig.at[0] + sx, d.orig.at[1] + sy];
    render();
    return;
  }
  if (d.rect) {
    const x0 = Math.min(d.start[0], Math.floor(g[0])), y0 = Math.min(d.start[1], Math.floor(g[1]));
    const x1 = Math.max(d.start[0], Math.floor(g[0])) + 1, y1 = Math.max(d.start[1], Math.floor(g[1])) + 1;
    d.preview = { rect: [x0, y0, x1 - x0, y1 - y0] };
  }
  if (d.seg) {
    const end = [snap(g[0]), snap(g[1])];
    if (Math.abs(end[0] - d.start[0]) >= Math.abs(end[1] - d.start[1])) end[1] = d.start[1]; else end[0] = d.start[0];
    d.preview = { seg: [d.start, end] };
  }
  render();
});

window.addEventListener("mouseup", () => {
  const d = state.drag;
  state.drag = null;
  if (!d || !state.spec) return;
  if (d.move) { if (d.moved) changed(); else state.history.pop(); return; }
  if (!d.preview) return;
  const lv = level();
  if (d.rect && d.trap) {
    snapshot();
    placeTrap(d.trap, d.preview.rect);
    changed();
    trapHint();
    return;
  }
  if (d.rect) {
    const rect = d.preview.rect;
    snapshot();
    if (state.tool === "spawn") state.spec.spawn = rect;
    else if (state.tool === "portal") {
      // Прибытие — 3 × 3 рядом со входом внутри карты: вход у края смотрит внутрь, у двери — в комнату.
      const { cols, rows } = state.spec.grid;
      const ax = Math.max(0, Math.min(cols - 3, rect[0] === 0 ? rect[2] : rect[0] + rect[2] >= cols ? cols - rect[2] - 3 : rect[0]));
      const ay = Math.max(0, Math.min(rows - 3, rect[1] === 0 ? rect[3] : rect[1] + rect[3] >= rows ? rows - rect[3] - 3 : rect[1]));
      arr(lv, "portals").push({ id: uniqueId("portal", lv.portals), name: "Переход", kind: "door", enter: rect, arrive: [ax, ay, 3, 3] });
      state.sel = { type: "portal", index: lv.portals.length - 1 };
      showSelection();
    } else {
      const corridor = state.tool === "corridor";
      const floors = Object.keys(state.pack.materials);
      lv.areas.push({
        id: uniqueId(corridor ? "corridor" : "room", lv.areas), name: corridor ? "Коридор" : "Комната", kind: corridor ? "corridor" : "room",
        rect, floor: corridor ? (floors.includes("cobble") ? "cobble" : floors[0]) : (floors.includes("limestone") ? "limestone" : floors[0])
      });
      state.sel = { type: "area", index: lv.areas.length - 1 };
    }
    changed();
  }
  if (d.seg) {
    const [a, b] = d.preview.seg;
    if (a[0] === b[0] && a[1] === b[1]) return;
    const seg = { a: [Math.min(a[0], b[0]), Math.min(a[1], b[1])], b: [Math.max(a[0], b[0]), Math.max(a[1], b[1])] };
    snapshot();
    if (state.tool === "entrance" || state.tool === "exit") state.spec[state.tool] = seg;
    else if (state.tool === "wall") { arr(lv, "walls").push(seg); state.sel = { type: "wall", index: lv.walls.length - 1 }; }
    else {
      arr(lv, "openings").push({ id: uniqueId(state.tool, lv.openings), ...seg, kind: state.tool });
      state.sel = { type: "opening", index: lv.openings.length - 1 };
    }
    changed();
  }
});

// ── Клавиатура ───────────────────────────────────────────────────────────────
window.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select")) return;
  if (e.code === "Space") { state.space = true; e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); return; }
  const sel = state.sel;
  if (sel && (e.key === "Delete" || e.key === "Backspace")) { deleteSelection(); return; }
  if ((state.tool === "prop" || state.tool === "decal") && state.asset && (e.key.toLowerCase() === "r" || e.key.toLowerCase() === "к")) {
    state.placeRot = (state.placeRot + (e.shiftKey ? 270 : 90)) % 360;
    renderSoon();
    return;
  }
  if (sel?.type === "prop" && e.key.toLowerCase() === "r") { snapshot(); const p = level().props[sel.index]; p.rot = ((p.rot ?? 0) + (e.shiftKey ? 270 : 90)) % 360; changed(); return; }
  if (sel?.type === "prop" && e.key.toLowerCase() === "f") { snapshot(); const p = level().props[sel.index]; p.flip = !p.flip; changed(); return; }
  if (e.key === "Enter" && state.trapStep) { skipTrapStep(); return; }
  if (e.key === "Escape" && state.trapStep) { state.trapStep = null; trapHint(); render(); return; }
  if (e.key === "Escape") { setTool("select"); state.sel = null; showSelection(); render(); return; }
  if (e.key === "Home" && state.spec) { fitView(); render(); return; }
  const tool = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
  if (tool) setTool(tool.id);
});
window.addEventListener("keyup", (e) => { if (e.code === "Space") state.space = false; });

function undo() {
  const prev = state.history.pop();
  if (!prev) return;
  state.spec = JSON.parse(prev);
  state.sel = null;
  changed();
}
function deleteSelection() {
  const sel = state.sel;
  if (!sel) return;
  snapshot();
  level()[listOf(sel.type)].splice(sel.index, 1);
  state.sel = null;
  changed();
}

// ── Панели ───────────────────────────────────────────────────────────────────
function setTool(id) {
  state.tool = id;
  if (id !== "trap") state.trapStep = null;
  $("#trapBar").hidden = id !== "trap";
  for (const b of document.querySelectorAll("#tools button")) b.classList.toggle("active", b.dataset.tool === id);
  $("#toolHint").textContent = TOOLS.find((t) => t.id === id)?.hint ?? "";
  canvas.style.cursor = id === "select" ? "default" : "crosshair";
  if (id === "trap") trapHint();
}

// ── Ловушки ──────────────────────────────────────────────────────────────────
/** Панель над картой: карточки пресетов. Выбранный пресет получат следующие плитки. */
function renderTrapBar() {
  const bar = $("#trapBar");
  if (!state.trapPresets.some((p) => p.id === state.trapPreset)) state.trapPreset = state.trapPresets[0]?.id ?? "";
  bar.innerHTML = state.trapPresets.map((p) => `<button type="button" data-preset="${p.id}" class="${p.id === state.trapPreset ? "active" : ""}" title="${escapeHtml(p.hint)}">
    <span class="ico">${p.icon}</span><span class="name">${escapeHtml(p.name)}</span><small>${escapeHtml(p.hint)}</small></button>`).join("");
}
$("#trapBar").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-preset]");
  if (!b) return;
  state.trapPreset = b.dataset.preset;
  localStorage.setItem("rpgm-trap-preset", state.trapPreset);
  state.trapStep = null;
  renderTrapBar();
  trapHint();
});

/** Подсказка шага: плитка → источник → зона. */
function trapHint() {
  if (state.tool !== "trap") return;
  const step = state.trapStep;
  const trap = step && level().traps?.[step.index];
  const preset = state.trapPresets.find((p) => p.id === (trap?.preset ?? state.trapPreset));
  const text = !trap ? `${preset ? `${preset.icon} ${preset.name}: ` : ""}протяните плитку, на которую наступают.`
    : step.step === "source" ? "Щёлкните статую, сопло или клетку стены, откуда летит эффект. Enter — без источника."
    : "Протяните зону поражения. Enter — оставить как есть, Esc — готово.";
  $("#toolHint").textContent = text;
}

/** Новая плитка — новая ловушка с выбранным пресетом; иначе — зона поражения выбранной ловушки. */
function placeTrap(kind, rect) {
  const lv = level();
  if (kind === "area" && state.trapStep) {
    const trap = lv.traps[state.trapStep.index];
    if (rect.every((v, i) => v === trap.rect[i])) delete trap.area; else trap.area = rect;
    state.sel = { type: "trap", index: state.trapStep.index };
    state.trapStep = null;
    return;
  }
  const preset = state.trapPresets.find((p) => p.id === state.trapPreset);
  const traps = arr(lv, "traps");
  const trap = { id: uniqueId(preset?.id ?? "trap", traps), name: preset?.name ?? "Ловушка", rect };
  if (preset) trap.preset = preset.id;
  else { trap.save = { ability: "dex", dc: 13 }; trap.damage = "2d6 bludgeoning"; }
  if (preset && preset.area.kind !== "plate" && preset.source !== "need") trap.area = presetArea(preset, rect);
  traps.push(trap);
  const index = traps.length - 1;
  state.sel = { type: "trap", index };
  state.trapStep = preset?.source === "need" ? { index, step: "source" } : preset && preset.area.kind !== "plate" ? { index, step: "area" } : null;
}

function skipTrapStep() {
  const step = state.trapStep;
  const trap = level().traps?.[step.index];
  if (step.step === "source" && trap) {
    // Без источника эффект возникает прямо в зоне; зона пресета строится от плитки.
    const preset = state.trapPresets.find((p) => p.id === trap.preset);
    if (preset && preset.area.kind !== "plate" && !trap.area) { snapshot(); trap.area = presetArea(preset, trap.rect); changed(); }
    state.trapStep = { index: step.index, step: "area" };
  } else state.trapStep = null;
  trapHint();
  render();
}
function renderTools() {
  const groups = [...new Set(TOOLS.map((t) => t.group))];
  $("#tools").innerHTML = groups.map((g) => `<div class="tool-group"><span>${g}</span><div>${TOOLS.filter((t) => t.group === g)
    .map((t) => `<button data-tool="${t.id}" title="${escapeHtml(t.hint)}">${t.label}<kbd>${t.key}</kbd></button>`).join("")}</div></div>`).join("");
  $("#tools").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setTool(b.dataset.tool); });
  setTool("select");
}

function renderPalette() {
  const filter = $("#assetFilter").value.trim().toLowerCase();
  const words = filter.split(/[\s+,]+/).filter(Boolean);
  const source = state.source;
  for (const b of document.querySelectorAll("#assetSource button")) {
    const on = b.dataset.value === source;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", String(on));
  }
  const bySource = (a) => !source || (source === "own" && (a.origin === "generated" || a.origin === "ingested")) ||
    (source === "exclusive" && a.maps) || (source === "library" && a.origin === "library") || (source === "planned" && a.origin === "planned");
  const items = state.pack.assets.filter((a) => (a.kind === "prop" || a.kind === "decal") && bySource(a) &&
    words.every((w) => a.id.includes(w) || a.tags.some((t) => t.includes(w)) || (a.prompt ?? "").toLowerCase().includes(w)));
  // «Мои» и эксклюзивы — новые сверху (по дате генерации или приёма), ещё не созданные — в конце.
  if (source === "own" || source === "exclusive") items.sort((x, y) => (y.created ?? "").localeCompare(x.created ?? ""));
  // Метка происхождения: библиотека (FA), эксклюзив карты (★), сделан по примерам из библиотеки (≈FA).
  const badge = (a) => a.origin === "library" ? `<b class="badge library">${escapeHtml(a.library.toUpperCase())}</b>`
    : a.maps ? `<b class="badge exclusive" title="эксклюзив: ${escapeHtml(a.maps.join(", "))}">★</b>`
    : a.derivedFrom ? `<b class="badge derived" title="по примерам из ${escapeHtml(a.derivedFrom.join(", "))}">≈${escapeHtml(a.derivedFrom[0].toUpperCase())}</b>` : "";
  $("#palette").innerHTML = items.map((a) => `
    <div class="item ${a.ready ? "" : "planned"} ${state.asset === a.id ? "active" : ""}" data-id="${a.id}" title="${escapeHtml(`${a.id} · ${a.kind} ${a.footprint.join("×")}${a.profile ? " · " + a.profile : ""}${a.origin === "library" ? ` · из библиотеки ${a.library}` : ""}${a.maps ? ` · эксклюзив: ${a.maps.join(", ")}` : ""}${a.composite ? `\n⚠ ${a.composite} — ставьте комплектом` : ""}${a.created ? ` · создан ${new Date(a.created).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}\n${a.prompt ?? ""}${a.ready ? "" : "\nещё не сгенерирован — двойной щелчок, чтобы сгенерировать"}`)}">
      ${badge(a)}${a.ready ? `<img loading="lazy" decoding="async" src="${assetUrl(a)}">` : `<div class="ph">?</div>`}
      <span>${a.id}</span>
    </div>`).join("") || `<div class="empty">${emptyPaletteText(source, words)}</div>`;
  const libHint = state.pack.libraryAssets && words.join("").length < 3 ? " · библиотеки ищутся от 3 букв" : "";
  $("#paletteCount").textContent = `${items.length} шт.${libHint}`;
}
function emptyPaletteText(source, words) {
  if (words.length) return "Ничего не нашлось. Попробуйте другое слово или тег — например, barrel, crypt, #bone+pile.";
  if (source === "planned") return "Все ассеты пака уже нарисованы.";
  if (source === "library") return "Библиотеки большие, поэтому показываются только через поиск. Введите от 3 букв.";
  return "В этом разделе пока пусто.";
}
$("#assetSource").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.source = b.dataset.value;
  localStorage.setItem("rpgm-asset-source", state.source);
  renderPalette();
});
// Размер миниатюр палитры — на широком экране удобнее крупные.
function setTile(px) {
  document.documentElement.style.setProperty("--tile", `${px}px`);
  for (const b of document.querySelectorAll(".tile-size button")) b.classList.toggle("active", b.dataset.tile === String(px));
  localStorage.setItem("rpgm-tile", String(px));
}
document.querySelector(".tile-size").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setTile(Number(b.dataset.tile)); });
setTile(Number(localStorage.getItem("rpgm-tile") ?? 88));
$("#palette").addEventListener("click", (e) => {
  const item = e.target.closest(".item");
  if (!item) return;
  state.asset = item.dataset.id;
  state.kit = null;
  const meta = assetMeta(state.asset);
  setTool(meta?.kind === "decal" ? "decal" : "prop");
  renderPalette();
});
$("#palette").addEventListener("dblclick", async (e) => {
  const item = e.target.closest(".item");
  if (!item || assetMeta(item.dataset.id)?.ready) return;
  await startAssetJob({ id: item.dataset.id });
});
// Библиотеки бывают на сотни тысяч ассетов, поэтому в палитру они попадают только через поиск по тегам.
let librarySearchTimer;
$("#assetFilter").addEventListener("input", () => {
  renderPalette();
  clearTimeout(librarySearchTimer);
  const q = $("#assetFilter").value.trim();
  if (!state.pack?.libraryAssets || q.length < 3) return;
  librarySearchTimer = setTimeout(async () => {
    const found = await api("GET", `/api/lib-search/${state.pack.id}?q=${encodeURIComponent(q)}`).catch(() => []);
    const known = new Set(state.pack.assets.map((a) => a.id));
    state.pack.assets.push(...found.filter((a) => !known.has(a.id)));
    if ($("#assetFilter").value.trim() === q) renderPalette();
  }, 300);
});
$("#newAssetForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const entry = { id: f.get("id"), kind: f.get("kind"), prompt: f.get("prompt") };
  if (entry.kind !== "texture") entry.footprint = [Number(f.get("fw")), Number(f.get("fh"))];
  if (f.get("profile")) { entry.profile = f.get("profile"); entry.collision = "rect"; }
  const refs = String(f.get("references") ?? "").split(/[\s,]+/).filter(Boolean);
  if (refs.length) entry.references = refs;
  if (f.get("exclusive")) entry.maps = [state.id];
  await startAssetJob({ entry });
  e.target.reset();
});
async function startAssetJob(body) {
  try {
    await api("POST", `/api/asset-gen/${state.pack.id}`, body);
    status("генерация запущена — это 2–3 минуты", "ok");
    pollJobs();
  } catch (err) { status(err.message, "err"); }
}

let jobsTimer;
async function pollJobs() {
  clearTimeout(jobsTimer);
  const jobs = await api("GET", "/api/jobs").catch(() => []);
  $("#jobs").innerHTML = jobs.map((j) => `<div class="job ${j.status}"><b>${j.status === "running" ? "…" : j.status === "done" ? "✔" : "✖"}</b> ${escapeHtml(j.title)}<pre>${escapeHtml(j.log.split("\n").slice(-6).join("\n"))}</pre></div>`).join("") || `<div class="hint">Задач нет. Здесь появятся генерация ассетов, новые карты и выгрузка.</div>`;
  const running = jobs.some((j) => j.status === "running");
  const active = jobs.filter((j) => j.status === "running").length;
  const count = $("#jobsCount");
  count.textContent = active ? `идёт ${active}` : jobs.length ? `${jobs.length}` : "";
  count.classList.toggle("running", active > 0);
  if (running && !state.lastRunning) $("#jobsSection").open = true;
  const finishedNow = state.lastRunning && !running;
  state.lastRunning = running;
  if (finishedNow && state.id) {
    // Обновляем пак и список карт: появились новые ассеты или карта.
    const data = await api("GET", `/api/map/${state.id}`).catch(() => null);
    if (data) { state.pack = data.pack; state.images.clear(); state.patterns.clear(); renderPalette(); render(); }
    const { maps } = await api("GET", "/api/maps");
    if (maps.length !== state.maps.length) await loadMaps(state.pendingMap ?? state.id);
  }
  if (running) jobsTimer = setTimeout(pollJobs, 3000);
}

function showIssues(issues) {
  const errors = issues.filter((i) => i.severity === "error").length;
  const warns = issues.filter((i) => i.severity === "warn").length;
  $("#checkSummary").innerHTML = errors ? `<span class="e">ошибок ${errors}</span> · <span class="w">${warns}</span>` : warns ? `<span class="w">замечаний ${warns}</span>` : `<span class="ok">всё в порядке</span>`;
  const order = { error: 0, warn: 1, info: 2 };
  $("#issues").innerHTML = [...issues].sort((a, b) => order[a.severity] - order[b.severity]).map((i, k) =>
    `<li class="${i.severity}" data-k="${k}" data-at="${i.at ? i.at.join(",") : ""}"><b>${escapeHtml(i.rule)}</b>${escapeHtml(i.message)}</li>`).join("");
  const st = state.analysis?.levels?.[state.level]?.stats;
  $("#stats").textContent = st ? `пол ${st.floor} · проходимо ${st.walkable} · достижимо ${st.reachable}` : "";
}
$("#issues").addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (!li?.dataset.at) return;
  const [x, y] = li.dataset.at.split(",").map(Number);
  const r = canvas.getBoundingClientRect();
  state.view.ox = r.width / 2 - (x + 0.5) * state.view.scale;
  state.view.oy = r.height / 2 - (y + 0.5) * state.view.scale;
  render();
});

function showSelection() {
  const sel = state.sel;
  const quick = $("#quick");
  quick.innerHTML = "";
  if (!state.spec) return;
  let obj;
  if (!sel) {
    const { levels, ...top } = state.spec;
    obj = top;
    $("#props").value = JSON.stringify(top, null, 2);
    $("#deleteSel").disabled = true;
    $("#selName").textContent = "карта целиком";
    return;
  }
  obj = level()[listOf(sel.type)][sel.index];
  const KIND = { prop: "предмет", decal: "декаль", light: "свет", opening: "проём", wall: "стена", area: "площадь", trap: "ловушка", slot: "слот", portal: "переход", mechanism: "механизм" };
  $("#selName").textContent = `${KIND[sel.type]}${obj.id || obj.name ? ` · ${obj.name ?? obj.id}` : obj.asset ? ` · ${obj.asset}` : ""}`;
  $("#props").value = JSON.stringify(obj, null, 2);
  $("#deleteSel").disabled = false;
  const field = (label, options, key) => {
    const l = document.createElement("label");
    l.innerHTML = `${label}<select>${options.map((o) => `<option value="${o}" ${(obj[key] ?? "") === o ? "selected" : ""}>${o || "—"}</option>`).join("")}</select>`;
    l.querySelector("select").addEventListener("change", (e) => {
      snapshot();
      // Пустой вариант — «по умолчанию»: поле убирается, а не пишется пустой строкой (схема её не примет).
      if (e.target.value === "") delete obj[key]; else obj[key] = e.target.value;
      if (key === "preset") state.lightPreset = e.target.value;
      changed();
    });
    quick.append(l);
  };
  if (sel.type === "area") {
    field("Пол", Object.keys(state.pack.materials), "floor");
    field("Тип", ["room", "corridor", "yard"], "kind");
    field("Стена", ["", ...state.pack.walls], "wall");
  }
  if (sel.type === "opening") {
    field("Вид", ["door", "secret", "window", "arch", "open"], "kind");
    field("Состояние", ["closed", "open", "locked"], "state");
    field("Дверь", ["", ...state.pack.doors], "door");
  }
  if (sel.type === "light") field("Пресет", Object.keys(state.pack.lights), "preset");
  if (sel.type === "trap") {
    const index = sel.index;
    trapPanel(quick, obj, {
      presets: state.trapPresets,
      edit: (fn) => { snapshot(); fn(); changed(); },
      reshape: (trap, preset) => {
        const area = presetArea(preset, trap.rect, sourcePoint(trap, level(), propGeom));
        if (area.every((v, i) => v === trap.rect[i])) delete trap.area; else trap.area = area;
      },
      step: (kind) => { setTool("trap"); state.sel = { type: "trap", index }; state.trapStep = { index, step: kind }; trapHint(); render(); }
    });
  }
  if (sel.type === "wall") field("Профиль", ["solid", "low", "limited", "foliage", "window", "veil"], "profile");
  if (sel.type === "slot") {
    field("Вид", state.kinds.slot, "kind");
    field("Режим", ["open", "hint", "fixed"], "mode");
    quick.lastElementChild.previousElementSibling.querySelector("select").addEventListener("change", (e) => { state.slotKind = e.target.value; });
  }
  if (sel.type === "portal") {
    field("Вид", state.kinds.portal, "kind");
    field("Режим", ["", "party", "token"], "mode");
  }
  if (sel.type === "mechanism") field("Вид", state.kinds.mechanism, "kind");
}
$("#applyProps").addEventListener("click", () => {
  try {
    const value = JSON.parse($("#props").value);
    snapshot();
    if (!state.sel) Object.assign(state.spec, value, { levels: state.spec.levels });
    else level()[listOf(state.sel.type)][state.sel.index] = value;
    changed();
  } catch (e) { status(`JSON: ${e.message}`, "err"); }
});
$("#deleteSel").addEventListener("click", deleteSelection);

// ── Сохранение, сборка, загрузка ────────────────────────────────────────────
async function save(force = false) {
  try {
    let res;
    try {
      res = await api("PUT", `/api/map/${state.id}`, { spec: state.spec, baseHash: state.fileHash, force });
    } catch (e) {
      if (!e.conflict) throw e;
      // Файл поменяли вне редактора: спросить, чью версию оставить.
      if (confirm("map.yaml изменён вне редактора после открытия карты.\n\nOK — записать мои правки поверх (внешние изменения пропадут).\nОтмена — ничего не сохранять; перезагрузите карту, чтобы увидеть внешние правки.")) return save(true);
      status("не сохранено: файл изменён вне редактора", "err");
      return;
    }
    state.fileHash = res.fileHash;
    setDirty(false);
    state.analysis = res.analysis;
    showIssues(res.analysis.issues);
    status("сохранено", "ok");
    render();
  } catch (e) { status(e.message, "err"); }
}
$("#save").addEventListener("click", () => save());
$("#undo").addEventListener("click", undo);
$("#build").addEventListener("click", async () => {
  if (state.dirty) await save();
  status("сборка…");
  try {
    const res = await api("POST", `/api/build/${state.id}`);
    showBuild(res);
    status(res.errors ? "собрано с ошибками" : "собрано", res.errors ? "err" : "ok");
  } catch (e) { status(e.message, "err"); }
});

/** Панель «Сборка»: итоговая картинка (то, что увидят игроки), превью проверки и файлы сборки. */
function showBuild(res) {
  if (!res || res.none) {
    $("#buildOut").innerHTML = `<p class="hint">Карта ещё не собиралась. Нажмите «Собрать», чтобы получить итоговую картинку, сцену и превью.</p>`;
    return;
  }
  const t = Date.now();
  const preview = res.files.find((f) => f.includes("preview-check"));
  const grid = res.files.find((f) => f.includes("preview-grid"));
  const rooms = res.files.find((f) => f.includes("preview-rooms"));
  const review = res.files.find((f) => f.includes("preview-review"));
  const reviewNames = (res.review ?? []).map((r) => r.split("/").pop()).map((id) => state.spec?.levels?.flatMap((l) => l.areas ?? []).find((a) => a.id === id)?.name ?? id);
  const guide = res.files.find((f) => f.endsWith("gm-guide.html"));
  const when = res.builtAt ? new Date(res.builtAt).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  const thumb = (src, title) => `<figure><img src="${src}?t=${t}" data-full="${src}?t=${t}" title="${title} — открыть крупно" alt="${title}"><figcaption>${title}</figcaption></figure>`;
  $("#buildOut").innerHTML = `
    <div>Сборка <b>${res.buildHash}</b>${when ? ` от ${when}` : ""}: ошибок ${res.errors}, замечаний ${res.warnings}</div>
    ${res.schema ? `<div class="hint">${escapeHtml(res.schema.message.split("\n")[0])}</div>` : ""}
    ${(res.backgrounds ?? []).map((b) => `<div class="final">${thumb(b.url, `Итоговая картинка${res.backgrounds.length > 1 ? ` — этаж ${escapeHtml(b.level)}` : ""}`)}<a href="${b.url}" target="_blank">открыть в полном размере</a></div>`).join("")}
    ${review
      ? `<div class="review">${thumb(review, `Что посмотреть: ${reviewNames.length} ${reviewNames.length === 1 ? "комната" : "комн."}`)}<div class="hint">Изменились с прошлой сборки или есть замечания: ${escapeHtml(reviewNames.join(", "))}</div></div>`
      : `<div class="hint">Комнаты не изменились с прошлой сборки.</div>`}
    <div class="thumbs">
      ${grid ? thumb(grid, "С сеткой") : ""}
      ${preview ? thumb(preview, "Проверка") : ""}
      ${rooms ? thumb(rooms, "Комнаты крупно") : ""}
    </div>
    ${guide ? `<a href="${guide}" target="_blank">Справочник ГМа (gm-guide.html)</a>` : ""}
    <details><summary>Все файлы сборки</summary><div class="files">${res.files.map((f) => `<a href="${f}" target="_blank">${f.split("/").pop()}</a>`).join("")}</div></details>`;
}
$("#buildOut").addEventListener("click", (e) => {
  if (e.target.tagName !== "IMG") return;
  $("#previewImg").src = e.target.dataset.full;
  $("#previewDialog").showModal();
});
$("#deploy").addEventListener("click", async () => {
  if (!confirm(`Загрузить «${state.spec.name}» на сервер Foundry (Data/assets/maps/${state.id}/)?`)) return;
  if (state.dirty) await save();
  await api("POST", `/api/deploy/${state.id}`).catch((e) => status(e.message, "err"));
  pollJobs();
});
$("#newMap").addEventListener("click", () => $("#newDialog").showModal());
$("#newDialog").addEventListener("close", async () => {
  if ($("#newDialog").returnValue !== "ok") return;
  const f = new FormData($("#newForm"));
  const body = Object.fromEntries(f.entries());
  body.furnish = f.get("furnish") === "on";
  try {
    await api("POST", "/api/new", body);
    state.pendingMap = body.id;
    status(`создаю ${body.id}…`);
    pollJobs();
  } catch (e) { status(e.message, "err"); }
});
$("#mapSelect").addEventListener("change", (e) => loadMap(e.target.value));
$("#levelSelect").addEventListener("change", (e) => { state.level = Number(e.target.value); state.sel = null; render(); showSelection(); });
for (const [id, key] of [["showLane", "lane"], ["showBlocked", "blocked"], ["showLights", "lights"], ["showGame", "game"]]) {
  $(`#${id}`).addEventListener("change", (e) => { state.show[key] = e.target.checked; render(); });
}
window.addEventListener("resize", render);
window.addEventListener("beforeunload", (e) => { if (state.dirty) e.preventDefault(); });
$("#fit").addEventListener("click", () => { if (state.spec) { fitView(); render(); } });

// ── Ширина панелей: разделители тянутся мышью или стрелками, ширина запоминается. Двойной щелчок — по умолчанию ──
const PANEL_MIN = { left: 220, right: 260 };
const panelMax = () => Math.max(340, Math.round(window.innerWidth * 0.4));
function setPanelWidth(side, w) {
  const clamped = Math.round(Math.min(panelMax(), Math.max(PANEL_MIN[side], w)));
  document.documentElement.style.setProperty(`--${side}-w`, `${clamped}px`);
  render();
  return clamped;
}
function restorePanelWidths() {
  for (const side of ["left", "right"]) {
    const saved = Number(localStorage.getItem(`rpgm-${side}-w`));
    if (saved) setPanelWidth(side, saved);
    else document.documentElement.style.removeProperty(`--${side}-w`);
  }
}
for (const sp of document.querySelectorAll(".splitter")) {
  const side = sp.dataset.side;
  const aside = document.querySelector(`aside.${side}`);
  const sign = side === "left" ? 1 : -1;
  sp.tabIndex = 0;
  sp.addEventListener("pointerdown", (e) => {
    const startX = e.clientX, startW = aside.getBoundingClientRect().width;
    sp.setPointerCapture(e.pointerId);
    sp.classList.add("dragging");
    document.body.classList.add("resizing");
    const move = (ev) => setPanelWidth(side, startW + sign * (ev.clientX - startX));
    // Конец перетаскивания ловим и по отпусканию, и по потере захвата: иначе ширина не запомнится.
    const up = () => {
      sp.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      sp.removeEventListener("lostpointercapture", up);
      sp.classList.remove("dragging");
      document.body.classList.remove("resizing");
      localStorage.setItem(`rpgm-${side}-w`, String(Math.round(aside.getBoundingClientRect().width)));
    };
    sp.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    sp.addEventListener("lostpointercapture", up);
  });
  sp.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const w = setPanelWidth(side, aside.getBoundingClientRect().width + sign * (e.key === "ArrowRight" ? 24 : -24));
    localStorage.setItem(`rpgm-${side}-w`, String(w));
  });
  sp.addEventListener("dblclick", () => { localStorage.removeItem(`rpgm-${side}-w`); document.documentElement.style.removeProperty(`--${side}-w`); render(); });
}
restorePanelWidths();

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
}

// ── Предмет в руке: постановка и призрак под курсором ─────────────────────
/** Что поставит щелчок в точке g: один предмет или комплект, повёрнутый на placeRot вокруг своей рамки. */
function placement(g) {
  const rot = state.placeRot;
  const swap = (s, r) => (r % 180 ? [s[1], s[0]] : s);
  const kit = state.kit ?? { size: assetMeta(state.asset)?.footprint ?? [1, 1], items: [{ asset: state.asset, at: [0, 0] }] };
  const [W, H] = kit.size;
  const [fw, fh] = swap(kit.size, rot);
  const origin = [snap(g[0] - fw / 2, 0.5), snap(g[1] - fh / 2, 0.5)];
  return kit.items.map((it) => {
    const size = it.size ?? assetMeta(it.asset)?.footprint ?? [1, 1];
    const [bw, bh] = swap(size, it.rot ?? 0);
    const [x, y] = it.at;
    const at = rot === 90 ? [H - y - bh, x] : rot === 180 ? [W - x - bw, H - y - bh] : rot === 270 ? [y, W - x - bw] : [x, y];
    const r = ((it.rot ?? 0) + rot) % 360;
    return { ...it, at: [+(origin[0] + at[0]).toFixed(3), +(origin[1] + at[1]).toFixed(3)], rot: r || undefined };
  });
}
function drawGhost(px) {
  if (!state.hover || !state.asset || (state.tool !== "prop" && state.tool !== "decal")) return;
  const items = placement(state.hover);
  for (const it of items) {
    const g = propGeom(it);
    drawSprite(image(it.asset), g.center, g.size, it.rot ?? 0, it.flip, 0.6, it.asset, state.tool === "decal");
  }
  const xs = items.map((it) => propGeom(it).box);
  const x0 = Math.min(...xs.map((b) => b[0])), y0 = Math.min(...xs.map((b) => b[1]));
  const x1 = Math.max(...xs.map((b) => b[0] + b[2])), y1 = Math.max(...xs.map((b) => b[1] + b[3]));
  ctx.strokeStyle = "rgba(226,169,72,0.9)";
  ctx.lineWidth = 1.5 * px;
  ctx.setLineDash([0.2, 0.12]);
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  ctx.setLineDash([]);
}
canvas.addEventListener("mouseleave", () => { if (state.hover) { state.hover = null; renderSoon(); } });
/** Ассеты из каталога, которых ещё нет в палитре: нужны холсту для картинки и размера. */
function addAssets(list) {
  const known = new Set(state.pack.assets.map((a) => a.id));
  state.pack.assets.push(...list.filter((a) => !known.has(a.id)));
}
const catalog = initCatalog({
  $, api, escapeHtml, status, state, render, addAssets,
  takeAsset(asset, kit) {
    addAssets([asset]);
    state.asset = asset.id;
    state.kit = kit;
    setTool(asset.kind === "decal" ? "decal" : "prop");
    renderPalette();
    status(`в руке: ${kit?.name ?? asset.id}${kit ? ` (${kit.items.length} предм.)` : ""} — щёлкните по карте, R — повернуть`, "ok");
  }
});

renderTools();
loadMaps().then(pollJobs).catch((e) => status(e.message, "err"));
