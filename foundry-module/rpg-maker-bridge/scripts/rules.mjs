// Общие правила rpg-maker 2: тяжесть вместо чисел, пресеты опасных зон, словарь эффектов механизмов.
// Один файл на сборку (TypeScript импортирует его как модуль) и на мост в Foundry: числа считаются одинаково везде.
// Таблицы — SRD 5.1 (CC-BY-4.0), раздел «Traps»: «Trap Save DCs and Attack Bonuses» и «Damage Severity by Level».

/** Тяжесть ловушки или опасной зоны: неудобство, опасно, смертельно. */
export const SEVERITIES = ["setback", "dangerous", "deadly"];
/** Сложность проверки: легко, средне, трудно, очень трудно. */
export const CHECK_SEVERITIES = ["easy", "medium", "hard", "very-hard"];

const SAVE_DC = { setback: [10, 11], dangerous: [12, 15], deadly: [16, 20] };
const ATTACK = { setback: [3, 5], dangerous: [6, 8], deadly: [9, 12] };
/** Число d10 урона по ступени уровня (1–4, 5–10, 11–16, 17–20). */
const DAMAGE_D10 = {
  setback: [1, 2, 4, 10],
  dangerous: [2, 4, 10, 18],
  deadly: [4, 10, 18, 24]
};
const CHECK_DC = { easy: 10, medium: 15, hard: 20, "very-hard": 25 };

export const clampLevel = (level) => Math.max(1, Math.min(20, Math.round(Number(level) || 1)));
const tierOf = (level) => (level <= 4 ? 0 : level <= 10 ? 1 : level <= 16 ? 2 : 3);
/** Положение уровня внутри ступени, 0–1: DC растёт от нижней границы диапазона к верхней. */
const within = (level) => {
  const [lo, hi] = [[1, 4], [5, 10], [11, 16], [17, 20]][tierOf(level)];
  return hi === lo ? 0 : (level - lo) / (hi - lo);
};

/** DC спасброска, бонус атаки и средний урон ловушки заданной тяжести для группы уровня level. */
export function severityNumbers(severity, level) {
  const s = SEVERITIES.includes(severity) ? severity : "dangerous";
  const lv = clampLevel(level);
  const t = within(lv);
  const pick = ([lo, hi]) => Math.round(lo + (hi - lo) * t);
  const dice = DAMAGE_D10[s][tierOf(lv)];
  return { dc: pick(SAVE_DC[s]), attack: pick(ATTACK[s]), dice, damage: `${dice}d10`, average: dice * 5.5 };
}

/** DC проверки по словесной сложности (механизм, лазание по стене). Число вместо слова остаётся числом. */
export function checkDc(severity) {
  if (typeof severity === "number") return severity;
  return CHECK_DC[severity] ?? 15;
}

const PART = /^(\d+)d(\d+)\s*(?:([+-])\s*(\d+))?$/;

/** Средний урон части «2d6+1». */
export function partAverage(formula) {
  const m = PART.exec(String(formula).replace(/\s+/g, ""));
  if (!m) return Number(formula) || 0;
  const bonus = m[3] ? (m[3] === "-" ? -1 : 1) * Number(m[4]) : 0;
  return Number(m[1]) * (Number(m[2]) + 1) / 2 + bonus;
}

/**
 * Масштабирует урон «1d4 piercing, 2d6 poison» к среднему target, сохраняя кости и типы: доля каждой части та же.
 * Без исходного урона — target в d10 с типом fallbackType.
 */
export function scaleDamage(damage, target, fallbackType = "") {
  const parts = String(damage ?? "").split(",").map((p) => p.trim()).filter(Boolean).map((p) => {
    const [formula, type = ""] = p.split(/\s+/);
    return { formula, type, avg: partAverage(formula), die: Number(PART.exec(formula.replace(/\s+/g, ""))?.[2] ?? 10) };
  });
  if (!parts.length) {
    const n = Math.max(1, Math.round(target / 5.5));
    return `${n}d10${fallbackType ? ` ${fallbackType}` : ""}`;
  }
  const total = parts.reduce((s, p) => s + p.avg, 0) || 1;
  return parts.map((p) => {
    const want = target * (p.avg / total);
    const n = Math.max(1, Math.round(want / ((p.die + 1) / 2)));
    return `${n}d${p.die}${p.type ? ` ${p.type}` : ""}`;
  }).join(", ");
}

/**
 * Числа ловушки по тяжести: спасбросок или атака из пресета (вид броска), DC и урон — по таблице для уровня группы.
 * trap — объект ловушки карты (save/attack/damage после пресета), level — уровень группы.
 */
export function scaleTrap(trap, level) {
  const n = severityNumbers(trap.severity, level);
  const out = {};
  if (trap.attack) out.attack = { bonus: n.attack };
  else out.save = { ability: trap.save?.ability ?? "dex", dc: n.dc };
  // Ловушка без урона (сеть, порыв) остаётся без урона: тяжесть меняет только DC.
  if (trap.damage) out.damage = scaleDamage(trap.damage, n.average);
  return out;
}

// ── Опасные зоны ──

/**
 * Пресеты опасных зон: что делает зона, когда в неё входят и когда в ней начинают ход.
 * save — спасбросок от урона и состояния; damage — тип урона (числа — по тяжести); factor — доля урона таблицы за раз;
 * movement / difficult / darkness — родные поведения Foundry и dnd5e; status — состояние при провале.
 */
export const HAZARD_PRESETS = {
  fire: { name: "Огонь", icon: "🔥", color: "#ff6a2a", damage: "fire", save: "dex", factor: 0.5, fx: ["jb2a.flames.01.orange", "jb2a.fire_ring.500px.red"], text: "Пламя лижет ноги" },
  smoke: { name: "Дым", icon: "🌫️", color: "#8d8d8d", darkness: 0.6, save: "con", status: "blinded", fx: ["jb2a.fog_cloud", "jb2a.smoke"], text: "Едкий дым ест глаза" },
  gas: { name: "Ядовитый газ", icon: "☠️", color: "#79b84a", damage: "poison", save: "con", status: "poisoned", factor: 0.5, fx: ["jb2a.fog_cloud", "jb2a.stinking_cloud"], text: "Сладковатый запах яда" },
  "deep-water": { name: "Глубокая вода", icon: "🌊", color: "#2a6adf", movement: { walk: 3, swim: 1 }, text: "Здесь не достать дна" },
  ice: { name: "Лёд", icon: "🧊", color: "#9fe0ff", difficult: true, save: "dex", status: "prone", text: "Скользко" },
  collapse: { name: "Обвал", icon: "🪨", color: "#8a6a3a", difficult: true, damage: "bludgeoning", save: "dex", status: "prone", once: true, factor: 1, fx: ["jb2a.falling_rocks.top.1x1.grey", "jb2a.impact"], text: "Сверху сыплются камни" },
  lava: { name: "Лава", icon: "🌋", color: "#ff3d00", damage: "fire", factor: 2, movement: { walk: 2 }, fx: ["jb2a.flames.01.orange"], text: "Лава!" },
  darkness: { name: "Тьма", icon: "🌑", color: "#1b1033", darkness: 1, text: "Свет здесь гаснет" },
  web: { name: "Паутина", icon: "🕸️", color: "#d8d8d8", difficult: true, save: "dex", status: "restrained", fx: ["jb2a.web.01"], text: "Липкая паутина" },
  acid: { name: "Кислота", icon: "🧪", color: "#a6ff2a", damage: "acid", save: "dex", factor: 0.5, text: "Пол шипит" },
  steam: { name: "Пар", icon: "♨️", color: "#e8e8e8", damage: "fire", save: "con", factor: 0.5, darkness: 0.3, fx: ["jb2a.smoke"], text: "Обжигающий пар" },
  mud: { name: "Грязь", icon: "🟫", color: "#6b4a2b", difficult: true, movement: { walk: 2 }, text: "Ноги вязнут" }
};
export const HAZARD_IDS = Object.keys(HAZARD_PRESETS);

/** Урон опасной зоны за одно срабатывание: доля factor от урона таблицы. Нет урона — null. */
export function hazardDamage(preset, severity, level) {
  const p = HAZARD_PRESETS[preset];
  if (!p?.damage) return null;
  const n = severityNumbers(severity, level);
  const dice = Math.max(1, Math.round(n.dice * (p.factor ?? 1)));
  return { formula: `${dice}d10`, type: p.damage, dc: n.dc, save: p.save ?? null };
}

// ── Эффекты механизмов и состояний карты ──

/** Цели эффектов: ключ — что меняем, значения set — допустимые состояния. */
export const EFFECT_TARGETS = {
  door: ["open", "closed", "locked", "secret"],
  region: ["on", "off"],
  tile: ["shown", "hidden"],
  light: ["on", "off"],
  sound: ["on", "off", "play"],
  hazard: ["on", "off"],
  state: ["on", "off"],
  mechanism: null,
  portal: ["on", "off"],
  reveal: null,
  say: null
};

/** Противоположное значение set: эффект состояния карты, выключенного обратно. */
export function inverseSet(target, set) {
  const pairs = { open: "closed", closed: "open", locked: "open", secret: "open", on: "off", off: "on", shown: "hidden", hidden: "shown" };
  if (target === "say" || target === "reveal" || target === "mechanism" || set === "play") return null;
  return pairs[set] ?? null;
}

/** Цель эффекта: первый ключ из EFFECT_TARGETS, который в нём есть. */
export function effectTarget(effect) {
  return Object.keys(EFFECT_TARGETS).find((k) => effect?.[k] !== undefined) ?? null;
}

/** Условие головоломки над механизмами: { all: ["lever-a: on"], any: [...] } по текущим состояниям. */
export function conditionMet(when, states) {
  const ok = (term) => {
    const [id, want] = String(term).split(":").map((s) => s.trim());
    return states[id] === want;
  };
  const all = (when?.all ?? []).every(ok);
  const any = !(when?.any?.length) || when.any.some(ok);
  const none = !(when?.none ?? []).some(ok);
  return all && any && none;
}

/** Уровень группы по персонажам игроков: среднее, округлённое вниз, или fallback. */
export function partyLevelOf(actors, fallback = 1) {
  const levels = actors.map((a) => Number(a?.system?.details?.level ?? a?.system?.details?.cr ?? 0)).filter((n) => n > 0);
  if (!levels.length) return clampLevel(fallback);
  return clampLevel(Math.floor(levels.reduce((s, n) => s + n, 0) / levels.length));
}
