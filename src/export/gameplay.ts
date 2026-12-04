// Игровая механика сцены: трудная местность, плиты и рычаги, поиск, ловушки, телепорты, булавки ГМа и журнал.
// В сцене лежат только данные: поведения моста (rpg-maker-bridge.plate, .search, .trap, .trapAlert) хранят настройки,
// а логику исполняет модуль у активного ГМа. Решения головоломок в сцену не попадают — они в тайной части сводки
// (gm-brief.secret.json), её читает мост на клиенте ГМа. Так любопытный игрок не найдёт ответ в консоли.
import type { ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";
import { COVER_LABEL, COVER_RANK } from "../spec/resolve.ts";
import type { LootSpec, PuzzleSpec, TrapSpec } from "../spec/schema.ts";
import { trapPreset } from "../spec/trap-presets.ts";
import { isCombatArea } from "../validate/validate.ts";
import { describedAreas, roomPage } from "./gm-rooms.ts";
import { trapFx, trapPlan } from "./trap-plan.ts";

export interface GameplayIds {
  mapId: string;
  levelId: string;
  /** _id стены двери по id проёма. */
  doorWall: (openingId: string) => string;
  stableId: (...parts: string[]) => string;
  px: (v: number) => number;
  moduleId: string;
}

const PUZZLE_KIND: Record<PuzzleSpec["kind"], string> = {
  sequence: "по порядку",
  pressure: "командная: все плиты одновременно",
  levers: "рычаги",
  search: "поиск",
  condition: "условие над механизмами"
};
const ABILITY: Record<string, string> = { str: "Сила", dex: "Ловкость", con: "Телосложение", int: "Интеллект", wis: "Мудрость", cha: "Харизма" };
const DAMAGE: Record<string, string> = {
  acid: "кислотой", bludgeoning: "дробящий", cold: "холодом", fire: "огнём", force: "силовым полем", lightning: "электричеством",
  necrotic: "некротический", piercing: "колющий", poison: "ядом", psychic: "психический", radiant: "излучением", slashing: "рубящий", thunder: "звуком"
};

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]!);

export const journalId = (ids: Pick<GameplayIds, "stableId" | "mapId">) => ids.stableId(ids.mapId, "gm-journal");
const pageId = (ids: GameplayIds, ...key: string[]) => ids.stableId(ids.mapId, "gm-page", ...key);

/** Тип поведения региона, который регистрирует модуль-мост (module.json → documentTypes.RegionBehavior). */
export const bridgeType = (moduleId: string, name: "plate" | "search" | "trap" | "trapAlert" | "portal" | "mechanism" | "hazard") => `${moduleId}.${name}`;

/** Части урона: "2d6 fire, 1d6 poison" → формула и тип каждой. Без урона — пусто. */
export function damageParts(damage?: string) {
  if (!damage) return [];
  return damage.split(",").map((part) => {
    const [formula, type = ""] = part.trim().split(/\s+/);
    return { formula, type };
  });
}

export function damageText(damage?: string) {
  return damageParts(damage).map(({ formula, type }) => `${formula} ${DAMAGE[type] ?? type}`.trim()).join(" + ");
}

/** Эффекты ловушки одним списком: сначала снаряд и луч, потом вспышка. */
export const fxOf = (trap: TrapSpec) => {
  const fx = trapFx(trap);
  return [...fx.bolt, ...fx.beam, ...fx.burst];
};

export const STATUS: Record<string, string> = {
  blinded: "ослеплён", charmed: "очарован", deafened: "оглох", frightened: "испуган", grappled: "схвачен", incapacitated: "недееспособен",
  paralyzed: "парализован", petrified: "окаменел", poisoned: "отравлен", prone: "сбит с ног", restrained: "опутан", stunned: "ошеломлён", unconscious: "без сознания"
};

/** Что сработавшая ловушка делает, словами — для журнала и описания актёра. */
export function trapEffectText(trap: TrapSpec) {
  const how = trap.attack ? `атака +${trap.attack.bonus} против КД` : trap.save ? `спасбросок ${ABILITY[trap.save.ability]} Сл ${trap.save.dc}` : "";
  const dmg = trap.damage ? `урон ${damageText(trap.damage)}${trap.attack ? " при попадании" : trap.half ? ", при успехе половина" : ", при успехе урона нет"}` : "";
  const when = trap.attack ? "при попадании" : "при провале";
  const status = trap.status.length ? `${when}: ${trap.status.map((s) => STATUS[s] ?? s).join(", ")}` : "";
  const push = trap.push ? `${when} отбрасывает на ${trap.push} кл.` : "";
  const sev = trap.severity ? `тяжесть ${({ setback: "неудобство", dangerous: "опасно", deadly: "смертельно" } as Record<string, string>)[trap.severity]} — числа пересчитываются по уровню группы` : "";
  return [how, dmg, status, push, sev].filter(Boolean).join("; ");
}

const pxRect = (ids: GameplayIds, [x, y, w, h]: readonly number[]) => ({ x: ids.px(x), y: ids.px(y), width: ids.px(w), height: ids.px(h) });
const pxPoint = (ids: GameplayIds, [x, y]: readonly number[]) => ({ x: ids.px(x), y: ids.px(y) });

/**
 * Настройки ловушки для поведения rpg-maker-bridge.trap: бросок, урон, состояния, толчок, эффекты и зона поражения.
 * Исполняет мост у активного ГМа (scripts/behaviors.mjs); тяжесть severity он пересчитывает по уровню группы.
 */
export function trapConfig(level: ResolvedLevel, trap: TrapSpec, ids: GameplayIds, levelIds: Record<string, string> = {}) {
  const plan = trapPlan(level, trap);
  const source = plan.source ? pxPoint(ids, plan.source.at) : null;
  const plateCenter = pxPoint(ids, [plan.plate[0] + plan.plate[2] / 2, plan.plate[1] + plan.plate[3] / 2]);
  return {
    trap: trap.id, name: trap.name, text: trap.text ?? "", mode: trap.attack ? "attack" : "save",
    ability: trap.save?.ability ?? "dex", dc: trap.save?.dc ?? 10, bonus: trap.attack?.bonus ?? 0,
    damage: trap.damage ?? "", half: trap.half, status: trap.status, once: trap.once, push: trap.push ?? 0,
    severity: trap.severity ?? "", preset: trap.preset ?? "",
    fx: plan.fx, from: source, pushFrom: source ?? plateCenter,
    plate: pxRect(ids, plan.plate), area: plan.separate ? pxRect(ids, plan.area) : null, wide: plan.separate || plan.area[2] * plan.area[3] > 1,
    drop: trap.drop ? (levelIds[trap.drop.to] ?? "") : ""
  };
}

const rect = (ids: GameplayIds, [x, y, w, h]: [number, number, number, number], hole = false) => ({
  type: "rectangle", x: ids.px(x), y: ids.px(y), width: ids.px(w), height: ids.px(h), rotation: 0, anchorX: 0, anchorY: 0, ...(hole ? { hole } : {})
});

/** Прямоугольник, расширенный на d клеток и обрезанный краем карты. */
export function grow(level: Pick<ResolvedLevel, "cols" | "rows">, [x, y, w, h]: readonly number[], d: number): [number, number, number, number] {
  const x0 = Math.max(0, x - d), y0 = Math.max(0, y - d);
  return [x0, y0, Math.min(level.cols, x + w + d) - x0, Math.min(level.rows, y + h + d) - y0];
}

/** Зона поиска тайника: заданная или 4 × 4 вокруг булавки. */
export function searchZone(level: Pick<ResolvedLevel, "cols" | "rows">, puzzle: PuzzleSpec): [number, number, number, number] | undefined {
  if (puzzle.zone) return puzzle.zone as [number, number, number, number];
  if (!puzzle.note) return undefined;
  return grow(level, [puzzle.note[0], puzzle.note[1], 0, 0], 2);
}

/** Рычаг по умолчанию дёргают рукой, плиту — шагом. */
export const plateUse = (puzzle: PuzzleSpec, plate: PuzzleSpec["plates"][number]) => plate.use ?? (puzzle.kind === "levers" ? "click" : "step");

/** Механизм DAS «по щелчку»: игрок подходит и жмёт на регион, DAS шлёт хук darsh-loot.mechanismActuated. */
export function dasClick(ids: Pick<GameplayIds, "stableId" | "mapId" | "moduleId">, key: string[], label: string) {
  return {
    _id: ids.stableId(ids.mapId, ...key, "das-click"), name: label, type: "darsh-loot.mechanism", disabled: false,
    system: { label, reach: true, activation: "click", mode: "always", actions: [{ type: "sound", src: "sounds/lock.wav", volume: 0.6 }] },
    flags: { [ids.moduleId]: { engine: "das" } }
  };
}

export function gameplayRegions(map: ResolvedMap, level: ResolvedLevel, ids: GameplayIds, levelIds: Record<string, string> = {}) {
  const regions: Record<string, unknown>[] = [];
  const flags = (extra: Record<string, unknown>) => ({ [ids.moduleId]: { managed: true, level: level.id, ...extra } });
  const base = { levels: [ids.levelId], elevation: { bottom: null, top: null }, visibility: 0, hidden: false, locked: false };
  const T = (name: Parameters<typeof bridgeType>[1]) => bridgeType(ids.moduleId, name);

  // Трудная местность: предмет проходим, шаг стоит вдвое дороже — путь токена Foundry учитывает это сам.
  for (const prop of level.props) {
    if (!prop.difficult) continue;
    const points = prop.poly.flatMap(([x, y]) => [ids.px(x), ids.px(y)]);
    const [cx, cy] = prop.poly.reduce(([sx, sy], [x, y]) => [sx + x / prop.poly.length, sy + y / prop.poly.length], [0, 0]);
    const inBounds = cx >= 0 && cy >= 0 && cx < level.cols && cy < level.rows;
    const area = inBounds ? level.areas[level.areaAt[Math.floor(cy) * level.cols + Math.floor(cx)]] : undefined;
    const where = prop.spec.label ?? area?.spec.name ?? prop.id;
    regions.push({
      _id: ids.stableId(ids.mapId, level.id, "difficult", prop.id),
      name: `Трудная местность: ${where}`, color: "#8a6a3a", ...base,
      shapes: [{ type: "polygon", points }],
      behaviors: [{
        // Поведение dnd5e: удваивает цену шага и учитывает свойства существ, игнорирующих трудную местность.
        _id: ids.stableId(ids.mapId, prop.id, "difficult-behavior"), name: "Трудная местность", type: "dnd5e.difficultTerrain", disabled: false,
        system: { magical: false, types: [], ignoredDispositions: [] }
      }],
      flags: flags({ prop: prop.id, difficult: true })
    });
  }

  for (const puzzle of level.puzzles) {
    const walls = puzzle.opens.map((id) => ids.doorWall(id));
    if (puzzle.kind === "search") {
      const zone = searchZone(level, puzzle);
      if (!zone) continue;
      regions.push({
        _id: ids.stableId(ids.mapId, level.id, "search", puzzle.id),
        name: `Поиск: ${puzzle.name}`, color: "#4fa3d9", ...base,
        shapes: [rect(ids, zone)],
        behaviors: [{
          _id: ids.stableId(ids.mapId, puzzle.id, "search-script"), name: `Поиск (DC ${puzzle.dc ?? 10})`, type: T("search"), disabled: false,
          system: { puzzle: puzzle.id, dc: puzzle.dc ?? 10, skill: puzzle.skill ?? "", walls }
        }],
        flags: flags({ puzzle: puzzle.id, search: true, engine: "core" })
      });
      continue;
    }
    for (const plate of puzzle.plates) {
      const label = plate.label ?? plate.id;
      const use = plateUse(puzzle, plate);
      const key = [puzzle.id, plate.id];
      const behaviors: Record<string, unknown>[] = [];
      // Надпись при шаге — только у плиты: рычаг шагом не переключается.
      if (use === "step") behaviors.push({
        _id: ids.stableId(ids.mapId, ...key, "text"), name: "Щелчок плиты", type: "displayScrollingText", disabled: false,
        system: { events: ["tokenAnimateIn"], text: puzzle.kind === "levers" ? `Рычаг ${label}` : `Щёлк: ${label}`, color: "#ffd27a", visibility: 2, once: false }
      });
      behaviors.push(
        {
          // Только данные: какая плита какой головоломки. Порядок и условие мост проверяет по тайной части сводки.
          _id: ids.stableId(ids.mapId, ...key, "script"), name: puzzle.kind === "levers" ? `Рычаг: ${label}` : `Плита: ${label}`, type: T("plate"), disabled: false,
          system: { puzzle: puzzle.id, plate: plate.id, label, use }
        }
      );
      if (use === "click") behaviors.push(dasClick(ids, key, puzzle.kind === "levers" ? `Рычаг: ${label}` : label));
      regions.push({
        _id: ids.stableId(ids.mapId, level.id, "plate", puzzle.id, plate.id),
        name: `${puzzle.kind === "levers" ? "Рычаг" : "Плита"}: ${label}`, color: "#e2a948", ...base,
        shapes: [rect(ids, plate.rect)], behaviors,
        flags: flags({ puzzle: puzzle.id, plate: plate.id, use })
      });
    }
  }

  for (const trap of level.traps) {
    const trapId = ids.stableId(ids.mapId, level.id, "trap", trap.id);
    regions.push({
      _id: trapId,
      name: `Ловушка: ${trap.name}`, color: "#d23a2a", ...base,
      shapes: [rect(ids, trap.rect)],
      behaviors: [
        {
          _id: ids.stableId(ids.mapId, trap.id, "text"), name: "Ловушка сработала", type: "displayScrollingText", disabled: false,
          system: { events: ["tokenAnimateIn"], text: trap.name, color: "#ff6a4a", visibility: 2, once: trap.once }
        },
        {
          _id: ids.stableId(ids.mapId, trap.id, "script"), name: `Ловушка: ${trap.name}`, type: T("trap"), disabled: false,
          system: trapConfig(level, trap, ids, levelIds)
        }
      ],
      flags: flags({ trap: trap.id, engine: "core" })
    });
    // Полоса вокруг ловушки (сама ловушка — дыра): здесь её замечают и обезвреживают.
    if (!trap.detect && !trap.disarmDc) continue;
    const dcs = [trap.detect ? `заметить ${trap.detect}` : "", trap.disarmDc ? `обезвредить ${trap.disarmDc}` : ""].filter(Boolean).join(", ");
    regions.push({
      _id: ids.stableId(ids.mapId, level.id, "trap-alert", trap.id),
      name: `Рядом ловушка: ${trap.name}`, color: "#e0873a", ...base,
      shapes: [rect(ids, grow(level, trap.rect, trap.alert)), rect(ids, trap.rect, true)],
      behaviors: [{
        _id: ids.stableId(ids.mapId, trap.id, "alert-script"), name: `Заметить ловушку (${dcs})`, type: T("trapAlert"), disabled: false,
        system: { trap: trap.id, region: trapId, name: trap.name, detect: trap.detect ?? 0, disarmDc: trap.disarmDc ?? 0, clue: trap.clue ?? "" }
      }],
      flags: flags({ trap: trap.id, alert: true, engine: "core" })
    });
  }

  // Телепорты ядра Foundry: назначение — соседний регион сцены (относительный UUID «..id» от поведения).
  for (const tp of level.teleports) {
    const fromId = ids.stableId(ids.mapId, level.id, "teleport", tp.id, "from");
    const toId = ids.stableId(ids.mapId, level.id, "teleport", tp.id, "to");
    const behavior = (key: string, dest: string) => ({
      _id: ids.stableId(ids.mapId, tp.id, "teleport", key), name: `Телепорт: ${tp.name}`, type: "teleportToken", disabled: false,
      system: {
        destinations: [`..${dest}`], placement: "random", snap: true, choice: tp.ask, revealed: true,
        dialog: { revealed: null, unrevealed: null }, transition: { type: null, duration: 1500 }
      }
    });
    const zone = { ...base, visibility: tp.hidden ? 0 : 2 };
    regions.push({
      _id: fromId, name: tp.name, color: "#8a5cff", ...zone,
      shapes: [rect(ids, tp.from)], behaviors: [behavior("from", toId)],
      flags: flags({ teleport: tp.id })
    });
    regions.push({
      // Выход виден игрокам, только если через него можно вернуться: иначе портал не выдаёт себя заранее.
      _id: toId, name: `${tp.name}: выход`, color: "#b79cff", ...zone, visibility: tp.back ? zone.visibility : 0,
      shapes: [rect(ids, tp.to)], behaviors: tp.back ? [behavior("to", fromId)] : [],
      flags: flags({ teleport: tp.id, exit: true })
    });
  }
  return regions;
}

export function gameplayNotes(level: ResolvedLevel, ids: GameplayIds) {
  const notes: Record<string, unknown>[] = [];
  const entryId = journalId(ids);
  const note = (key: string[], at: [number, number], icon: string, text: string, page: string) => ({
    _id: ids.stableId(ids.mapId, level.id, "note", ...key),
    entryId, pageId: page, x: ids.px(at[0]), y: ids.px(at[1]), elevation: 0, levels: [ids.levelId],
    texture: { src: `icons/svg/${icon}.svg`, anchorX: 0.5, anchorY: 0.5, fit: "contain", tint: "#ffd27a" },
    iconSize: 40, text, fontSize: 22, textAnchor: 1, textColor: "#ffe8b0", global: false,
    flags: { [ids.moduleId]: { managed: true, level: level.id } }
  });
  for (const puzzle of level.puzzles) {
    const first = puzzle.plates[0];
    const at: [number, number] = puzzle.note ?? (first ? [first.rect[0] + first.rect[2] / 2, first.rect[1] + first.rect[3] / 2] : [0, 0]);
    notes.push(note(["puzzle", puzzle.id], at, puzzle.kind === "levers" ? "lever" : puzzle.kind === "search" ? "eye" : "clockwork", puzzle.name, pageId(ids, "puzzle", puzzle.id)));
  }
  for (const trap of level.traps) {
    const [x, y, w, h] = trap.rect;
    notes.push(note(["trap", trap.id], [x + w / 2, y + h / 2], "trap", trap.name, pageId(ids, "trap", trap.id)));
  }
  for (const loot of level.loot) notes.push(note(["loot", loot.id], loot.at as [number, number], "chest", loot.name, pageId(ids, "loot", loot.id)));
  // Булавка комнаты у северной стены: клик открывает её страницу (что видят игроки, выходы, отсылки, механики).
  for (const area of level.areas) {
    if (area.spec.kind === "corridor") continue;
    const [x, y, w] = area.bbox;
    notes.push(note(["room", area.spec.id], [x + w / 2, y + 0.45], "book", area.spec.name ?? area.spec.id, pageId(ids, "room", area.spec.id)));
  }
  return notes;
}

// ── Журнал ГМа ──

const SET_RU: Record<string, string> = { open: "открыть", closed: "закрыть", locked: "запереть", secret: "спрятать", on: "включить", off: "выключить", shown: "показать", hidden: "спрятать", play: "проиграть" };
const TARGET_RU: Record<string, string> = { door: "дверь", region: "зону", tile: "тайл", light: "свет", sound: "звук", hazard: "опасную зону", state: "состояние карты", mechanism: "механизм", portal: "переход", reveal: "открыть тайное", say: "сказать" };

/** Эффект словами: «открыть дверь bridge-gate», «сказать: Мост опускается». */
export function effectText(e: Record<string, unknown>): string {
  if (e.say !== undefined) return `${e.gm ? "шёпот ГМу" : "в чат"}: «${e.say}»`;
  if (e.reveal !== undefined) return `открыть тайное: ${e.reveal}`;
  const key = Object.keys(TARGET_RU).find((k) => e[k] !== undefined) ?? "";
  if (key === "mechanism") return `механизм ${e.mechanism} → ${e.set}`;
  return `${SET_RU[String(e.set ?? "on")] ?? e.set} ${TARGET_RU[key] ?? key} ${e[key]}${e.level ? ` (этаж ${e.level})` : ""}`;
}

const list = (items: string[]) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "");

function puzzlePage(map: ResolvedMap, level: ResolvedLevel, p: PuzzleSpec) {
  const opens = p.opens.map((id) => level.openings.find((o) => o.id === id)?.spec.label ?? id);
  const plates = p.plates.map((pl) => `<strong>${esc(pl.label ?? pl.id)}</strong> — клетки ${pl.rect[0]},${pl.rect[1]}`);
  const how: Record<PuzzleSpec["kind"], string> = {
    sequence: `Встаньте на плиты по порядку: <strong>${esc((p.order ?? []).map((id) => p.plates.find((pl) => pl.id === id)?.label ?? id).join(" → "))}</strong>. Неверная плита сбрасывает прогресс.`,
    pressure: "Все плиты должны быть заняты токенами одновременно. Подойдут и призванные существа, и брошенный на плиту тяжёлый предмет — тогда ГМ открывает дверь вручную.",
    levers: `Рычаг дёргают рукой (кнопка «Использовать» на фишке рядом или щелчок DAS), плиту — шагом. Решение — включены ровно: <strong>${esc((p.target ?? []).map((id) => p.plates.find((pl) => pl.id === id)?.label ?? id).join(", ") || "ни один")}</strong>.`,
    condition: `Решено, когда механизмы карты стоят так: <strong>${esc([...(p.when?.all ?? []), ...(p.when?.any ?? []).map((t) => `или ${t}`), ...(p.when?.none ?? []).map((t) => `не ${t}`)].join(", "))}</strong>. Мост проверяет условие после каждого переключения механизма.`,
    search: `Срабатывает само: персонаж с пассивным Восприятием от ${p.dc ?? 10} входит в синюю зону поиска — потайная дверь становится обычной, игрок получает шёпот. Остальные ищут броском Восприятия или Расследования, стоя в зоне (с модулем rpg-maker-bridge результат засчитывается сам). Вручную: тип стены «Дверь» вместо «Потайная».`
  };
  return [
    `<p><em>${PUZZLE_KIND[p.kind]}</em></p>`,
    p.hint ? `<h3>Что видят игроки</h3><blockquote>${esc(p.hint)}</blockquote>` : "",
    `<h3>Решение</h3><p>${esc(p.solution)}</p><p>${how[p.kind]}</p>`,
    plates.length ? `<h3>Плиты и рычаги</h3>${list(plates)}` : "",
    opens.length ? `<h3>Открывает</h3>${list(opens.map(esc))}` : "",
    p.effects.length ? `<h3>Что ещё меняет решение</h3>${list(p.effects.map((e) => esc(effectText(e))))}` : "",
    `<p>${p.kind !== "search" ? "Срабатывает само: решение проверяет модуль rpg-maker-bridge у активного ГМа по тайной части сводки. " : ""}Сбросить: <code>game.modules.get("rpg-maker-bridge").api.resetPuzzle("${map.spec.id}/${level.id}/${p.id}")</code>.</p>`
  ].join("");
}

function trapPage(t: TrapSpec) {
    return [
    t.text ? `<p>${esc(t.text)}</p>` : "",
    `<p>${t.preset ? `Пресет: <strong>${esc(trapPreset(t.preset)?.name ?? t.preset)}</strong>. ` : ""}${esc(trapEffectText(t))}.</p>`,
    t.source !== undefined || t.area ? `<p>Плитка ${t.rect.slice(0, 2).join(",")}${t.source !== undefined ? `, источник — ${typeof t.source === "string" ? esc(t.source) : `клетка ${t.source.join(",")}`}` : ""}${t.area ? `, зона поражения ${t.area[2]} × ${t.area[3]} кл. с ${t.area[0]},${t.area[1]}` : ""}.</p>` : "",
    t.detect ? `<p>Заметить: пассивное Восприятие от <strong>${t.detect}</strong> — токен сам останавливается в ${t.alert} кл. от ловушки, зона подсвечивается всем, игроку приходит шёпот. Остальные замечают броском Восприятия или Расследования в оранжевой полосе.</p>` : "",
    t.clue ? `<p>Подсказка заметившему: <em>${esc(t.clue)}</em></p>` : "",
    t.disarm || t.disarmDc ? `<p>Обезвредить: ${t.disarm ? esc(t.disarm) : ""}${t.disarmDc ? ` Бросок Ловкости рук или воровских инструментов от <strong>${t.disarmDc}</strong> в полосе у замеченной ловушки выключает её сам.` : ""}</p>` : "",
    "<h3>Что происходит само</h3>",
    list([
      "Токен останавливается на плитке, она становится видна всем, эффект JB2A летит из источника в зону (если включены Sequencer и JB2A).",
      `${t.attack ? "Атака кидается по каждому в зоне против КД" : "Спасбросок кидается за каждого в зоне"}, урон учитывает сопротивления и временные ОЗ, состояния ставятся статусами${t.push ? ", провалившего отбрасывает от источника" : ""}.`,
      "В чате одна карточка: успех или провал, кости урона и итог по ОЗ. Без листа персонажа — кнопки броска.",
      t.once ? "Срабатывает один раз, потом выключается." : "Срабатывает каждый раз."
    ]),
    `<p>Выключить: поведения региона «Ловушка: ${esc(t.name)}». Сбросить: <code>game.modules.get("rpg-maker-bridge").api.resetTrap("${t.id}")</code>.</p>`,
    "<p>Активные броски засчитывает модуль rpg-maker-bridge; без него решайте по броску сами.</p>"
  ].join("");
}

function teleportPage(level: ResolvedLevel) {
  return list(level.teleports.map((tp) => `<strong>${esc(tp.name)}</strong> — клетки ${tp.from[0]},${tp.from[1]} → ${tp.to[0]},${tp.to[1]}`
    + `${tp.back ? ", в обе стороны" : ""}${tp.ask ? ", игрока спрашивают" : ""}${tp.hidden ? ", зона скрыта" : ""}`))
    + "<p>Телепорт ядра Foundry: шаг в фиолетовую зону переносит токен. Выключить — поведение «Телепорт» региона.</p>";
}

function lootPage(l: LootSpec) {
  return [
    `<h3>Содержимое</h3>${list(l.items.map(esc))}`,
    l.lock ? `<p><strong>Замок / ловушка:</strong> ${esc(l.lock)}</p>` : "",
    l.notes ? `<p>${esc(l.notes)}</p>` : ""
  ].join("");
}

function overviewPage(map: ResolvedMap, link: (key: string[], label: string) => string) {
  const { spec } = map;
  const rooms = map.levels.flatMap((level) => level.areas.filter((a) => a.spec.kind !== "corridor").map((a) => {
    const tags = [a.spec.secret ? "тайная" : "", isCombatArea(a) ? "боевая" : ""].filter(Boolean).join(", ");
    return `${link(["room", a.spec.id], esc(a.spec.name ?? a.spec.id))}${tags ? ` <em>(${tags})</em>` : ""}${a.spec.mood ? ` — ${esc(a.spec.mood)}` : ""}`;
  }));
  const count = (n: number, one: string, few: string, many: string) => {
    const m10 = n % 10;
    const m100 = n % 100;
    return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
  };
  const totals = map.levels.reduce((t, l) => ({ puzzles: t.puzzles + l.puzzles.length, traps: t.traps + l.traps.length, loot: t.loot + l.loot.length }), { puzzles: 0, traps: 0, loot: 0 });
  return [
    spec.gm?.summary ? `<p>${esc(spec.gm.summary)}</p>` : "",
    spec.gm?.level ? `<p><strong>Уровень отряда:</strong> ${esc(spec.gm.level)}</p>` : "",
    `<p><strong>Размер:</strong> ${spec.grid.cols} × ${spec.grid.rows} клеток по ${spec.grid.distance} ${esc(spec.grid.units)}, отряд ${spec.party}, основной маршрут шириной ${spec.route.width} клетки. `
      + `${count(totals.puzzles, "головоломка", "головоломки", "головоломок")}, ${count(totals.traps, "ловушка", "ловушки", "ловушек")}, ${count(totals.loot, "тайник", "тайника", "тайников")}, ${count(spec.references.length, "отсылка", "отсылки", "отсылок")}.</p>`,
    "<p><strong>Как пользоваться.</strong> На сцене у каждой комнаты стоит булавка-книга: клик открывает её страницу. Булавки ловушек, головоломок и тайников ведут на их страницы. Игроки булавок и этот журнал не видят.</p>",
    `<h3>Комнаты</h3>${list(rooms)}`,
    spec.gm?.tips.length ? `<h3>Советы ГМу</h3>${list(spec.gm.tips.map(esc))}` : ""
  ].join("");
}

function coverPage(map: ResolvedMap) {
  const rows = map.levels.flatMap((level) => level.areas.filter(isCombatArea).map((a) => {
    const inside = level.props.filter((p) => level.areaAt[Math.floor(p.center[1]) * level.cols + Math.floor(p.center[0])] === a.index);
    const by = (rank: number) => inside.filter((p) => COVER_RANK[p.cover] === rank).map((p) => esc(p.spec.label ?? p.meta?.id ?? p.id));
    const parts = [1, 2, 3].map((r) => [r, by(r)] as const).filter(([, l]) => l.length)
      .map(([r, l]) => `${COVER_LABEL[(["none", "half", "threeQuarters", "total"] as const)[r]]}: ${l.length}`);
    const difficult = inside.filter((p) => p.difficult).length;
    return `<strong>${esc(a.spec.name ?? a.spec.id)}</strong> — ${parts.join(", ") || "укрытий нет"}${difficult ? `, трудная местность: ${difficult}` : ""}`;
  }));
  return [
    "<p>Укрытия заложены в стены предметов:</p>",
    list([
      "<strong>Полное</strong> (шкафы, колонны, статуи, стеллажи) — стена закрывает обзор и движение: цель за ним не видна и не выбирается.",
      "<strong>Три четверти, +5 КД и спасброски Ловкости</strong> — решётки, баррикады, крупные машины, повозки и троны: движение закрыто, тело укрыто почти целиком.",
      "<strong>Половинное, +2 КД и спасброски Ловкости</strong> — столы, кровати, бочки, низкие ящики: движение закрыто, обзор свободен.",
      "<strong>Трудная местность</strong> — обломки и хлам: пройти можно, клетка стоит вдвое дороже; путь токена Foundry считает сам."
    ]),
    "<p>С модулем <em>rpg-maker-bridge</em> укрытие считается само при выборе цели (метод углов из DMG: стены предметов и другие существа) и ставится статусом dnd5e «Укрытие». Без модуля назначьте статус вручную по таблице выше.</p>",
    `<h3>Боевые комнаты</h3>${list(rows)}`
  ].join("");
}

export function exportGmJournal(map: ResolvedMap, ids: Pick<GameplayIds, "stableId" | "mapId" | "moduleId">) {
  const full = ids as GameplayIds;
  const pages: Record<string, unknown>[] = [];
  let sort = 0;
  const page = (key: string[], name: string, content: string) => pages.push({
    _id: pageId(full, ...key), name, type: "text", sort: (sort += 100000),
    title: { show: true, level: 1 }, text: { content, format: 1 }, flags: { [ids.moduleId]: { managed: true } }
  });
  const jid = journalId(ids);
  const link = (key: string[], label: string) => `@UUID[JournalEntry.${jid}.JournalEntryPage.${pageId(full, ...key)}]{${label}}`;
  page(["overview"], "Обзор", overviewPage(map, link));
  for (const { level, area } of describedAreas(map)) page(["room", area.spec.id], `Комната: ${area.spec.name ?? area.spec.id}`, roomPage(map, level, area, link));
  page(["cover"], "Укрытия и бой", coverPage(map));
  for (const level of map.levels) {
    for (const p of level.puzzles) page(["puzzle", p.id], `Головоломка: ${p.name}`, puzzlePage(map, level, p));
    for (const t of level.traps) page(["trap", t.id], `Ловушка: ${t.name}`, trapPage(t));
    if (level.teleports.length) page(["teleports", level.id], `Телепорты: ${level.spec.name}`, teleportPage(level));
    for (const l of level.loot) page(["loot", l.id], `Тайник: ${l.name}`, lootPage(l));
  }
  if (map.spec.references.length) {
    page(["refs"], "Отсылки", list(map.spec.references.map((r) => `<strong>${esc(r.title)}</strong>${r.note ? ` — ${esc(r.note)}` : ""}`)));
  }
  return {
    _id: journalId(ids),
    name: `${map.spec.name} — заметки ГМа`,
    ownership: { default: 0 },
    pages,
    flags: { [ids.moduleId]: { managed: true, mapId: map.spec.id } }
  };
}
