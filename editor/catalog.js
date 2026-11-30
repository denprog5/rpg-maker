// Каталог ассетов редактора: лоток во всю ширину под холстом, как каталог строительства.
// Сверху поиск и разделы (Мебель, Свет, Мелочь…), под ними подразделы (Столы, Стулья и кресла, Кровати…).
// Карточка — семейство: все цвета и варианты предмета. Щелчок по карточке берёт предмет в руку, щелчок по карте ставит,
// R поворачивает. Кровать FA берётся вместе с постелью, набор пака — целиком. Справа — варианты и цвет постели.
const PAGE = 120;
const VIRTUAL = [
  { id: "fav", name: "★ Избранное" },
  { id: "recent", name: "Недавние" },
  { id: "map", name: "На карте" }
];

export function initCatalog(app) {
  const { $, api, escapeHtml, status } = app;
  const root = $("#catalog");
  const els = {
    sections: $("#catSections"), subs: $("#catSubs"), grid: $("#catGrid"), detail: $("#catDetail"), count: $("#catCount"),
    search: $("#catSearch"), filters: $("#catFilters"), handle: $("#catHandle")
  };
  const cat = {
    sections: null, packId: null, section: "", sub: "", virtual: "", q: "", size: "", profile: "",
    items: [], total: 0, loading: false, seq: 0, family: null, variants: [], picked: null, bedding: null
  };
  const store = (name) => `rpgm-${name}:${cat.packId}`;
  const readList = (name) => { try { return JSON.parse(localStorage.getItem(store(name)) ?? "[]"); } catch { return []; } };
  const writeList = (name, list) => localStorage.setItem(store(name), JSON.stringify(list));
  const thumbUrl = (a) => `/api/thumb/${cat.packId}/${a.id}${a.v ? `?v=${a.v}` : ""}`;
  const sizeText = (a) => (a.footprint ?? [1, 1]).map((v) => String(+v.toFixed(2)).replace(".", ",")).join("×");
  const num = (n) => n.toLocaleString("ru-RU");

  // ── Открытие и высота лотка ─────────────────────────────────────────────
  function setOpen(open) {
    document.body.classList.toggle("catalog-open", open);
    root.hidden = !open;
    $("#catalogToggle").classList.toggle("active", open);
    localStorage.setItem("rpgm-catalog-open", open ? "1" : "");
    if (open) { ensureLoaded(); requestAnimationFrame(() => els.search.focus({ preventScroll: true })); }
    app.render();
  }
  const setHeight = (px) => {
    const h = Math.round(Math.max(220, Math.min(window.innerHeight * 0.78, px)));
    document.documentElement.style.setProperty("--cat-h", `${h}px`);
    localStorage.setItem("rpgm-catalog-share", (h / window.innerHeight).toFixed(3));
  };
  // Высота в доле окна: лоток, открытый на ноутбуке, не остаётся крошечным на 2K и наоборот.
  const setShare = (share) => setHeight(window.innerHeight * share);
  setShare(Number(localStorage.getItem("rpgm-catalog-share")) || 0.4);
  els.handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = root.getBoundingClientRect().height;
    document.body.classList.add("resizing-v");
    const move = (ev) => { setHeight(startH + startY - ev.clientY); app.render(); };
    const up = () => { document.body.classList.remove("resizing-v"); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
  els.handle.addEventListener("dblclick", () => { setShare(0.4); app.render(); });
  window.addEventListener("resize", () => setShare(Number(localStorage.getItem("rpgm-catalog-share")) || 0.4));
  $("#catalogToggle").addEventListener("click", () => setOpen(root.hidden));
  $("#catClose").addEventListener("click", () => setOpen(false));
  window.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "c" || k === "с") { e.preventDefault(); setOpen(root.hidden); }
    // «/» — сразу к поиску, как в большинстве каталогов.
    if (e.key === "/") { e.preventDefault(); if (root.hidden) setOpen(true); else els.search.focus(); }
  });

  // ── Данные ─────────────────────────────────────────────────────────────
  async function ensureLoaded() {
    const packId = app.state.pack?.id;
    if (!packId) return;
    if (cat.packId === packId && cat.sections) return;
    cat.packId = packId;
    const { sections } = await api("GET", `/api/catalog/${packId}`);
    cat.sections = sections;
    if (!cat.section && !cat.virtual) cat.section = localStorage.getItem(store("section")) || "furniture";
    renderNav();
    reload();
  }
  const query = (offset) => {
    const p = new URLSearchParams({ offset: String(offset), limit: String(PAGE), map: app.state.id ?? "" });
    if (cat.section) p.set("cat", cat.section);
    for (const k of ["sub", "q", "size", "profile"]) if (cat[k]) p.set(k, cat[k]);
    return p;
  };
  async function reload() {
    const seq = ++cat.seq;
    els.grid.scrollTop = 0;
    if (cat.virtual) {
      const ids = virtualIds(cat.virtual);
      const assets = ids.length ? await api("GET", `/api/catalog/${cat.packId}/assets?ids=${ids.join(",")}`) : [];
      if (seq !== cat.seq) return;
      const words = cat.q.toLowerCase().split(/\s+/).filter(Boolean);
      // Свои списки — поштучно: в избранное кладут конкретный вариант.
      cat.items = assets.filter((a) => words.every((w) => a.id.includes(w) || a.tags.some((t) => t.includes(w))))
        .map((a) => ({ key: `asset|${a.id}`, name: a.id.replace(/^fa-/, "").replace(/-/g, " "), count: 1, cover: a, single: true }));
      cat.total = cat.items.length;
    } else {
      const page = await api("GET", `/api/catalog/${cat.packId}/list?${query(0)}`);
      if (seq !== cat.seq) return;
      Object.assign(cat, { items: page.items, total: page.total });
    }
    els.count.textContent = cat.total ? num(cat.total) : "";
    renderGrid();
  }
  async function more() {
    if (cat.virtual || cat.loading || cat.items.length >= cat.total) return;
    cat.loading = true;
    const seq = cat.seq;
    try {
      const page = await api("GET", `/api/catalog/${cat.packId}/list?${query(cat.items.length)}`);
      if (seq === cat.seq) { cat.items.push(...page.items); renderGrid(true); }
    } finally { cat.loading = false; }
  }
  function virtualIds(name) {
    if (name !== "map") return readList(name);
    // На карте: свои предметы и декали всех этажей и предметы развёрнутых наборов.
    const ids = new Set();
    for (const lv of app.state.spec?.levels ?? []) for (const x of [...(lv.props ?? []), ...(lv.decals ?? [])]) if (x.asset && !x.asset.startsWith("#")) ids.add(x.asset);
    for (const lv of app.state.analysis?.levels ?? []) for (const g of lv.groupItems ?? []) ids.add(g.asset);
    return [...ids].slice(0, 200);
  }

  // ── Разделы и подразделы ───────────────────────────────────────────────
  function renderNav() {
    const chip = (attrs, text, on, title = "") => `<button ${attrs} class="${on ? "active" : ""}" aria-pressed="${on}"${title ? ` title="${escapeHtml(title)}"` : ""}>${text}</button>`;
    els.sections.innerHTML =
      VIRTUAL.map((v) => chip(`data-virtual="${v.id}"`, v.name, cat.virtual === v.id)).join("") + `<i></i>` +
      cat.sections.map((s) => chip(`data-section="${s.id}"`, escapeHtml(s.name), !cat.virtual && cat.section === s.id, `${num(s.count)} ассетов`)).join("");
    const section = cat.sections.find((s) => s.id === cat.section);
    const subs = !cat.virtual && section && section.subs.length > 1 ? section.subs : [];
    els.subs.hidden = !subs.length;
    els.subs.innerHTML = subs.length ? chip(`data-sub=""`, "Все", !cat.sub) + subs.map((s) => chip(`data-sub="${escapeHtml(s.id)}"`, escapeHtml(s.name), cat.sub === s.id, `${num(s.count)} ассетов`)).join("") : "";
  }
  els.sections.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.virtual) Object.assign(cat, { virtual: b.dataset.virtual, sub: "" });
    else if (cat.q && cat.section === b.dataset.section) Object.assign(cat, { section: "", sub: "" });
    else { Object.assign(cat, { virtual: "", section: b.dataset.section, sub: "" }); if (!cat.q) localStorage.setItem(store("section"), cat.section); }
    renderNav();
    reload();
  });
  // На узком экране разделы не помещаются в строку: колесо мыши листает их вбок.
  for (const row of [els.sections, els.subs]) {
    row.addEventListener("wheel", (e) => {
      if (row.scrollWidth <= row.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      row.scrollLeft += e.deltaY;
    }, { passive: false });
  }
  els.subs.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    cat.sub = b.dataset.sub;
    renderNav();
    reload();
  });

  // ── Сетка ──────────────────────────────────────────────────────────────
  function card(f) {
    const a = f.cover;
    const tip = `${f.name}${f.en && f.en !== f.name ? `\n${f.en}` : ""}\n${sizeText(a)} кл.${f.count > 1 ? ` · вариантов: ${f.count}` : ""}${f.kit ? ` · набор: ${f.kit.items.length} предм.` : ""}${f.bedding ? " · с постелью" : ""}`;
    return `<button class="card ${cat.family?.key === f.key ? "active" : ""}" data-key="${escapeHtml(f.key)}" title="${escapeHtml(tip)}">
      <span class="pic"><img loading="lazy" decoding="async" src="${thumbUrl(a)}" alt=""></span>
      ${f.kit ? `<b class="badge kit">набор</b>` : f.bedding ? `<b class="badge kit">комплект</b>` : f.count > 1 ? `<b class="badge">${f.count}</b>` : ""}
      <span class="name">${escapeHtml(f.name)}</span>
    </button>`;
  }
  function renderGrid(append = false) {
    if (!cat.items.length) {
      const empty = cat.virtual === "fav" ? "Здесь будет то, что отмечено ★" : cat.virtual === "recent" ? "Здесь будет то, что вы брали из каталога"
        : cat.q ? `Ничего не нашлось${cat.section ? ` в разделе «${escapeHtml(cat.sections.find((s) => s.id === cat.section)?.name ?? "")}»` : ""}` : "Пусто";
      els.grid.innerHTML = `<p class="empty">${empty}${cat.q && cat.section ? ` <button data-everywhere>искать везде</button>` : ""}</p>`;
      return;
    }
    const shown = append ? els.grid.querySelectorAll(".card").length : 0;
    const html = cat.items.slice(shown).map(card).join("");
    if (append) els.grid.insertAdjacentHTML("beforeend", html); else els.grid.innerHTML = html;
  }
  els.grid.addEventListener("scroll", () => { if (els.grid.scrollTop + els.grid.clientHeight > els.grid.scrollHeight - 500) more(); });
  els.grid.addEventListener("click", async (e) => {
    if (e.target.closest("[data-everywhere]")) { Object.assign(cat, { section: "", sub: "", virtual: "" }); renderNav(); reload(); return; }
    const b = e.target.closest(".card");
    const f = b && cat.items.find((x) => x.key === b.dataset.key);
    if (!f) return;
    cat.family = f;
    cat.bedding = null;
    for (const c of els.grid.querySelectorAll(".card")) c.classList.toggle("active", c === b);
    cat.variants = [f.cover];
    if (!f.single && !f.kit && f.count > 1) {
      const p = query(0);
      p.set("key", f.key);
      const variants = await api("GET", `/api/catalog/${cat.packId}/family?${p}`);
      if (cat.family !== f) return;
      cat.variants = variants;
    }
    if (f.bedding || /^fa-(single|double)-bed-(ashen|dark|light)-/.test(f.cover.id)) await loadBedding(f.cover.id);
    if (cat.family !== f) return;
    pick(cat.variants.find((v) => v.id === f.cover.id) ?? cat.variants[0]);
  });

  // ── Постель для кровати ────────────────────────────────────────────────
  async function loadBedding(baseId) {
    const res = await api("GET", `/api/catalog/${cat.packId}/bedding?id=${baseId}`);
    if (!res.options.length) { cat.bedding = null; return; }
    app.addAssets(res.assets);
    const saved = localStorage.getItem(store("bedding"));
    cat.bedding = { options: res.options, color: res.options.some((o) => o.color === saved) ? saved : res.options[0].color };
  }
  const COLOR = { blue: "#4a6fb0", brown: "#7a5232", green: "#4f8a4a", purple: "#7d4fa0", red: "#a8403a", yellow: "#c9a53c", white: "#ddd6c8", black: "#2b2b2b", gray: "#8a8a8a", pink: "#c77a9a", orange: "#c9772f" };

  // ── Справа: варианты, постель, избранное ───────────────────────────────
  function renderDetail() {
    const f = cat.family;
    const a = cat.picked;
    if (!f || !a) { els.detail.innerHTML = `<div class="big"></div>`; return; }
    const fav = new Set(readList("fav"));
    const bed = cat.bedding;
    els.detail.innerHTML = `
      <div class="big"><img src="/api/asset/${cat.packId}/${a.id}${a.v ? `?v=${a.v}` : ""}" alt=""></div>
      <div class="title">
        <b title="${escapeHtml(a.id)}">${escapeHtml(f.name)}</b>
        <span class="size" title="Размер в клетках">${f.kit ? f.kit.size.join("×") : sizeText(a)}</span>
        <button class="star ${fav.has(a.id) ? "on" : ""}" data-star="${a.id}" title="${fav.has(a.id) ? "Убрать из избранного" : "В избранное"}" aria-pressed="${fav.has(a.id)}">★</button>
      </div>
      ${bed ? `<div class="colors" role="radiogroup" aria-label="Постель">${bed.options.map((o) => `<button role="radio" aria-checked="${o.color === bed.color}" class="${o.color === bed.color ? "active" : ""}" data-bedding="${o.color}" title="Постель: ${escapeHtml(o.name)}" style="--c:${COLOR[o.color] ?? "#888"}"></button>`).join("")}</div>` : ""}
      ${cat.variants.length > 1 ? `<div class="swatches">${cat.variants.map((v) => `<button class="${v.id === a.id ? "active" : ""}" data-variant="${v.id}" title="${escapeHtml(v.id)} · ${sizeText(v)}"><img loading="lazy" src="${thumbUrl(v)}" alt=""></button>`).join("")}</div>` : ""}`;
  }
  els.detail.addEventListener("click", (e) => {
    const star = e.target.closest("[data-star]");
    if (star) {
      const list = readList("fav");
      const id = star.dataset.star;
      writeList("fav", list.includes(id) ? list.filter((x) => x !== id) : [id, ...list].slice(0, 300));
      renderDetail();
      return;
    }
    const color = e.target.closest("[data-bedding]");
    if (color) { cat.bedding.color = color.dataset.bedding; localStorage.setItem(store("bedding"), cat.bedding.color); pick(cat.picked); return; }
    const v = e.target.closest("[data-variant]");
    if (v) pick(cat.variants.find((x) => x.id === v.dataset.variant));
  });

  /** Взять в руку: одиночный ассет, кровать с постелью или набор целиком. */
  function pick(asset) {
    if (!asset) return;
    cat.picked = asset;
    const f = cat.family;
    let kit = null;
    if (f?.kit) {
      app.addAssets(f.kitAssets ?? []);
      kit = f.kit;
    } else if (cat.bedding) {
      const option = cat.bedding.options.find((o) => o.color === cat.bedding.color);
      kit = { name: f.name, size: asset.footprint, items: [{ slot: "bed", asset: asset.id, at: [0, 0] }, ...option.items] };
    }
    app.takeAsset(asset, kit);
    writeList("recent", [asset.id, ...readList("recent").filter((x) => x !== asset.id)].slice(0, 60));
    renderDetail();
  }

  // ── Поиск и фильтры ────────────────────────────────────────────────────
  let timer;
  els.search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const q = els.search.value.trim();
      // Поиск идёт по всему каталогу; раздел, выбранный во время поиска, сужает его. Пустой поиск возвращает прежний раздел.
      if (q && !cat.q) { cat.home = { section: cat.section, sub: cat.sub, virtual: cat.virtual }; Object.assign(cat, { section: "", sub: "", virtual: "" }); }
      if (!q && cat.q && cat.home) Object.assign(cat, cat.home);
      cat.q = q;
      renderNav();
      reload();
    }, 180);
  });
  els.search.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { if (els.search.value) { els.search.value = ""; els.search.dispatchEvent(new Event("input")); } else setOpen(false); }
    // Enter — взять первую карточку: «стол ↵» и можно ставить.
    if (e.key === "Enter") els.grid.querySelector(".card")?.click();
  });
  els.filters.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-filter]");
    if (!b) return;
    const key = b.dataset.filter;
    cat[key] = cat[key] === b.dataset.value ? "" : b.dataset.value;
    for (const x of els.filters.querySelectorAll(`button[data-filter="${key}"]`)) {
      const on = cat[key] === x.dataset.value;
      x.classList.toggle("active", on);
      x.setAttribute("aria-pressed", String(on));
    }
    reload();
  });

  renderDetail();
  if (localStorage.getItem("rpgm-catalog-open")) setOpen(true);
  return {
    /** Карта или пак сменились: перечитать разделы. */
    refresh() {
      if (app.state.pack?.id !== cat.packId) Object.assign(cat, { sections: null, family: null, picked: null });
      if (!root.hidden) ensureLoaded();
    }
  };
}
