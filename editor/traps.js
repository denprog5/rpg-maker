// Ловушки в редакторе: зона по умолчанию, отрисовка «плитка → источник → зона» и панель свойств.
// Каталог пресетов приходит с сервером вместе с картой (src/spec/trap-presets.ts), здесь его не дублируем.

export const STATUS_RU = {
  prone: "сбит с ног", poisoned: "отравлен", restrained: "опутан", blinded: "ослеплён", frightened: "испуган",
  grappled: "схвачен", stunned: "ошеломлён", paralyzed: "парализован", incapacitated: "недееспособен", deafened: "оглох"
};
const ABILITIES = { str: "Сила", dex: "Ловкость", con: "Телосложение", int: "Интеллект", wis: "Мудрость", cha: "Харизма" };
/** Поля, которые заполняет пресет: при смене пресета они сбрасываются, чтобы взялись его значения. */
export const PRESET_FIELDS = ["save", "attack", "damage", "half", "status", "push", "spell", "detect", "disarmDc"];

/** То же, что presetArea в src/spec/trap-presets.ts: квадрат вокруг плитки или линия от источника через неё. */
export function presetArea(preset, plate, source) {
  const [x, y, w, h] = plate;
  const cx = x + w / 2, cy = y + h / 2;
  const kind = preset?.area?.kind ?? "plate";
  if (kind === "burst") {
    const s = Math.max(preset.area.size ?? 3, w, h);
    return [Math.round(cx - s / 2), Math.round(cy - s / 2), s, s];
  }
  if (kind === "line") {
    const len = preset.area.size ?? 6;
    const wd = preset.area.width ?? 1;
    const [sx, sy] = source ?? [x - 0.5, cy];
    if (Math.abs(cx - sx) >= Math.abs(cy - sy)) {
      const start = cx >= sx ? Math.floor(sx) + 1 : Math.ceil(sx) - 1 - len;
      return [start, Math.round(cy - wd / 2), len, wd];
    }
    const start = cy >= sy ? Math.floor(sy) + 1 : Math.ceil(sy) - 1 - len;
    return [Math.round(cx - wd / 2), start, wd, len];
  }
  return [x, y, w, h];
}

/** Точка источника в клетках: центр предмета по id или заданная точка. */
export function sourcePoint(trap, lv, propGeom) {
  if (trap.source === undefined) return null;
  if (typeof trap.source === "string") {
    const prop = (lv.props ?? []).find((p) => p.id === trap.source);
    return prop ? propGeom(prop).center : null;
  }
  return trap.source;
}

/** Действующее значение: своё поле ловушки или пресета. */
export const effective = (trap, preset, key) => trap[key] ?? preset?.[key];

function arrow(ctx, [ax, ay], [bx, by], px) {
  const a = Math.atan2(by - ay, bx - ax);
  const s = 0.32;
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx - s * Math.cos(a - 0.45), by - s * Math.sin(a - 0.45));
  ctx.lineTo(bx - s * Math.cos(a + 0.45), by - s * Math.sin(a + 0.45));
  ctx.closePath(); ctx.fill();
  void px;
}

/** Зона поражения — оранжевая, плитка — красная со значком пресета, источник — кольцо, стрелка из него в зону. */
export function drawTraps(ctx, lv, px, { presets, propGeom, selected }) {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  (lv.traps ?? []).forEach((trap, i) => {
    const preset = presets.find((p) => p.id === trap.preset);
    const on = selected === i;
    const [x, y, w, h] = trap.rect;
    const area = trap.area;
    const src = sourcePoint(trap, lv, propGeom);
    if (area) {
      const [ax, ay, aw, ah] = area;
      ctx.fillStyle = on ? "rgba(255,150,50,0.26)" : "rgba(255,150,50,0.16)";
      ctx.fillRect(ax, ay, aw, ah);
      ctx.strokeStyle = "#ff9a3a"; ctx.lineWidth = 1.5 * px; ctx.setLineDash([0.22, 0.12]);
      ctx.strokeRect(ax, ay, aw, ah); ctx.setLineDash([]);
    }
    const plateCenter = [x + w / 2, y + h / 2];
    const target = area ? [area[0] + area[2] / 2, area[1] + area[3] / 2] : plateCenter;
    if (src) {
      // Плитка «будит» источник (тонкий пунктир), из источника эффект летит в зону (стрелка).
      ctx.strokeStyle = "rgba(255,220,160,0.7)"; ctx.lineWidth = 1.2 * px; ctx.setLineDash([0.08, 0.12]);
      ctx.beginPath(); ctx.moveTo(...plateCenter); ctx.lineTo(...src); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = "#ffb03a"; ctx.fillStyle = "#ffb03a"; ctx.lineWidth = 2.4 * px;
      const d = Math.hypot(target[0] - src[0], target[1] - src[1]);
      if (d > 0.5) arrow(ctx, src, [target[0] - (target[0] - src[0]) * 0.35 / d, target[1] - (target[1] - src[1]) * 0.35 / d], px);
      ctx.beginPath(); ctx.arc(src[0], src[1], 0.34, 0, Math.PI * 2);
      ctx.fillStyle = "#2a1a0a"; ctx.fill(); ctx.strokeStyle = "#ffb03a"; ctx.lineWidth = 2.5 * px; ctx.stroke();
      ctx.fillStyle = "#ffd59a"; ctx.font = "bold 0.38px Bahnschrift, sans-serif"; ctx.fillText("◎", src[0], src[1] + 0.01);
    }
    ctx.fillStyle = on ? "rgba(230,60,45,0.45)" : "rgba(220,50,40,0.3)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "#ff4a3a"; ctx.lineWidth = 2 * px; ctx.setLineDash([0.15, 0.1]);
    ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
    ctx.font = `${Math.min(0.7, Math.min(w, h) * 0.62)}px "Segoe UI Emoji", sans-serif`;
    ctx.fillStyle = "#ffd2c8";
    ctx.fillText(preset?.icon ?? "⚠", x + w / 2, y + h / 2 + 0.02);
  });
  ctx.restore();
}

/** Что под курсором из ловушек: плитка, источник-точка, зона. */
export function hitTrap(lv, [gx, gy], propGeom) {
  const traps = lv.traps ?? [];
  const inBox = ([x, y, w, h]) => gx >= x && gx <= x + w && gy >= y && gy <= y + h;
  for (let i = traps.length - 1; i >= 0; i--) if (inBox(traps[i].rect)) return i;
  for (let i = traps.length - 1; i >= 0; i--) {
    const s = Array.isArray(traps[i].source) ? traps[i].source : null;
    if (s && Math.hypot(s[0] - gx, s[1] - gy) < 0.4) return i;
  }
  for (let i = traps.length - 1; i >= 0; i--) if (traps[i].area && inBox(traps[i].area)) return i;
  void propGeom;
  return -1;
}

const html = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);

/**
 * Панель свойств ловушки: пресет, название, бросок, урон, состояния, толчок, обнаружение и обезвреживание.
 * Пустое поле — значение пресета (видно серым). edit(fn) — правка с отменой; step(kind) — заново указать источник или зону.
 */
export function trapPanel(root, trap, { presets, edit, step, reshape }) {
  const preset = presets.find((p) => p.id === trap.preset);
  const val = (k) => effective(trap, preset, k);
  const attack = !!val("attack") && !trap.save;
  const save = val("save");
  const status = val("status") ?? [];
  root.innerHTML = `
    <div class="trap-presets" role="radiogroup" aria-label="Пресет ловушки">
      ${presets.map((p) => `<button type="button" data-preset="${p.id}" class="${p.id === trap.preset ? "active" : ""}" title="${html(p.hint)}">
        <span class="ico">${p.icon}</span><span>${html(p.name)}</span></button>`).join("")}
      <button type="button" data-preset="" class="${trap.preset ? "" : "active"}" title="Всё задаётся вручную"><span class="ico">⚙️</span><span>Своя</span></button>
    </div>
    <label>Название<input data-k="name" value="${html(trap.name)}"></label>
    <div class="trap-steps">
      <button type="button" data-step="source" title="Щёлкните статую, сопло или точку стены, откуда летит эффект">${trap.source === undefined ? "Указать источник" : "Источник: " + html(typeof trap.source === "string" ? trap.source : trap.source.join(", "))}</button>
      ${trap.source !== undefined ? `<button type="button" data-step="nosource" title="Эффект прямо в зоне">Убрать</button>` : ""}
      <button type="button" data-step="area" title="Протяните прямоугольник зоны поражения">${trap.area ? `Зона ${trap.area[2]}×${trap.area[3]}` : "Зона = плитка"}</button>
    </div>
    <label>Бросок<select data-k="mode"><option value="save" ${attack ? "" : "selected"}>спасбросок</option><option value="attack" ${attack ? "selected" : ""}>атака по КД</option></select></label>
    ${attack
      ? `<label>Бонус атаки<input data-k="attack" type="number" min="0" max="20" placeholder="${val("attack")?.bonus ?? ""}" value="${trap.attack?.bonus ?? ""}"></label>`
      : `<label>Спасбросок<span class="pair"><select data-k="ability">${Object.entries(ABILITIES).map(([k, v]) => `<option value="${k}" ${(save?.ability ?? "dex") === k ? "selected" : ""}>${v}</option>`).join("")}</select>
          <input data-k="dc" type="number" min="1" max="30" title="Сложность" placeholder="${save?.dc ?? ""}" value="${trap.save?.dc ?? ""}"></span></label>`}
    <label>Урон<input data-k="damage" placeholder="${html(preset?.damage ?? "нет")}" value="${html(trap.damage ?? "")}" title="2d6 fire, 1d6 poison"></label>
    <div class="trap-status" aria-label="Состояния при провале">${Object.entries(STATUS_RU).map(([k, v]) =>
      `<button type="button" data-status="${k}" class="${status.includes(k) ? "active" : ""}">${v}</button>`).join("")}</div>
    <label>Отбросить<input data-k="push" type="number" min="0" max="6" placeholder="${preset?.push ?? 0}" value="${trap.push ?? ""}" title="клеток от источника при провале"></label>
    <label>Заметить, Сл<input data-k="detect" type="number" min="1" max="30" placeholder="${preset?.detect ?? "нельзя"}" value="${trap.detect ?? ""}"></label>
    <label>Обезвредить, Сл<input data-k="disarmDc" type="number" min="1" max="30" placeholder="${preset?.disarmDc ?? "нельзя"}" value="${trap.disarmDc ?? ""}"></label>
    <label class="check"><input data-k="once" type="checkbox" ${trap.once ? "checked" : ""}> срабатывает один раз</label>`;

  root.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => edit(() => {
    const next = presets.find((p) => p.id === b.dataset.preset);
    if (!trap.name || trap.name === preset?.name) trap.name = next?.name ?? "Ловушка";
    for (const k of PRESET_FIELDS) delete trap[k];
    if (next) trap.preset = next.id;
    else { delete trap.preset; trap.save = { ability: "dex", dc: 13 }; trap.damage = "2d6 bludgeoning"; }
    // Зона — по форме нового пресета: шар — квадрат, молния и ветер — линия от источника.
    reshape?.(trap, next);
  })));
  root.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.step === "nosource") edit(() => { delete trap.source; });
    else step(b.dataset.step);
  }));
  root.querySelectorAll("[data-status]").forEach((b) => b.addEventListener("click", () => edit(() => {
    const set = new Set(val("status") ?? []);
    set.has(b.dataset.status) ? set.delete(b.dataset.status) : set.add(b.dataset.status);
    trap.status = [...set];
  })));
  const num = (v) => (v === "" ? undefined : Number(v));
  root.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("change", () => edit(() => {
    const k = el.dataset.k;
    const v = el.type === "checkbox" ? el.checked : el.value.trim();
    if (k === "name") trap.name = v || "Ловушка";
    else if (k === "mode") {
      if (v === "attack") { delete trap.save; trap.attack = { bonus: val("attack")?.bonus ?? 6 }; }
      else { delete trap.attack; trap.save = { ...(save ?? { ability: "dex", dc: 13 }) }; }
    } else if (k === "attack") { if (num(v) === undefined) delete trap.attack; else trap.attack = { bonus: num(v) }; }
    else if (k === "ability") trap.save = { ability: v, dc: save?.dc ?? 13 };
    else if (k === "dc") { if (num(v) === undefined) delete trap.save; else trap.save = { ability: save?.ability ?? "dex", dc: num(v) }; }
    else if (k === "once") { if (v) trap.once = true; else delete trap.once; }
    else if (k === "damage") { if (v) trap.damage = v; else delete trap.damage; }
    else { const n = num(v); if (n === undefined || (k === "push" && n === 0)) delete trap[k]; else trap[k] = n; }
  })));
}
