// Родные зоны DAS · Loot & Trade (модуль darsh-loot 0.23): контейнеры, ловушки с актёром-ловушкой и скрытые двери.
// Их поиск («Осмотреть окрестности»), пассивное Восприятие, разминирование, подсветку и окна лута ведёт DAS. Мост ставит
// эти регионы, если DAS включён, и запасные скрипты ядра, если нет (флаг региона engine).
import type { ResolvedLevel, ResolvedMap, ResolvedProp } from "../spec/resolve.ts";
import type { LootSpec, PuzzleSpec, TrapSpec } from "../spec/schema.ts";
import { ruName } from "../library/catalog.ts";
import { damageParts, STATUS, trapEffectText } from "./gameplay.ts";
import { trapPlan } from "./trap-plan.ts";

export const DAS = "darsh-loot";
/** Расстояния DAS пишутся в футах; на метрической сцене он сам пересчитывает их (5 фт = 1,5 м). */
const FT_PER_CELL = 5;

export interface DasIds {
  mapId: string;
  levelId: string;
  stableId: (...parts: string[]) => string;
  px: (v: number) => number;
  moduleId: string;
}

/** Скрытое DAS: найти пассивным Восприятием на расстоянии passive или поиском в радиусе radius (футы). */
export function dasHidden(dc: number | undefined, opts: { skill?: "prc" | "inv"; passiveCells?: number; text?: string } = {}) {
  return {
    enabled: dc !== undefined, skill: opts.skill ?? "prc", dc: dc ?? 15,
    passive: Math.round((opts.passiveCells ?? 2) * FT_PER_CELL), radius: 15, found: false, text: opts.text ?? ""
  };
}

// ── Контейнеры ──

/** Предметы, в которые можно что-то положить: сундуки, шкафы, бочки, ящики, мешки, тумбы, стеллажи, гробы. */
const CONTAINER = /(^|[-_ ])(chests?|trunks?|coffins?|sarcophag\w*|barrels?|crates?|wardrobes?|cabinets?|cupboards?|dressers?|drawers?|nightstands?|bedside|safes?|lockers?|strongbox\w*|toolbox\w*|sacks?|bags?|baskets?|shel(f|ves)|bookshel\w*|bookcases?|desks?|caskets?|urns?|fridge|refrigerator)(?=$|[-_ \d])/i;
/** Не контейнеры, хоть и похожи по названию. */
const NOT_CONTAINER = /(sandbag|punching|bag[-_]?pipe|chest[-_]?plate|shelf[-_]?fungus|drawbridge)/i;

const assetOf = (p: ResolvedProp) => p.meta?.id ?? p.spec.asset ?? p.id;

export function isContainer(p: ResolvedProp) {
  const key = `${assetOf(p)} ${(p.meta?.tags ?? []).join(" ")}`;
  return CONTAINER.test(key) && !NOT_CONTAINER.test(key);
}

/** Понятное имя по виду: имя ассета библиотеки («Полка дерево тёмное заполненные») в окне лута только мешает. */
const NOUNS: [RegExp, string][] = [
  [/coffin|sarcophag|casket/i, "Гроб"], [/chest|trunk/i, "Сундук"], [/barrel/i, "Бочка"], [/crate/i, "Ящик"],
  [/wardrobe/i, "Шкаф"], [/bookshel|bookcase/i, "Книжный шкаф"], [/cabinet|cupboard/i, "Шкаф"], [/dresser|drawer/i, "Комод"],
  [/nightstand|bedside/i, "Тумбочка"], [/safe|strongbox/i, "Сейф"], [/locker/i, "Шкафчик"], [/toolbox/i, "Ящик с инструментами"],
  [/sack|bag/i, "Мешок"], [/basket/i, "Корзина"], [/shel(f|ves)/i, "Полка"], [/desk/i, "Стол"], [/urn/i, "Урна"],
  [/fridge|refrigerator/i, "Холодильник"]
];

/** Подпись: label предмета, иначе вид контейнера («Сундук», «Бочка»), иначе русское имя ассета. */
export function containerLabel(p: ResolvedProp) {
  // Подпись видят игроки в окне лута: длинная заметка ГМа с тире («Шкаф двигается — за ним дверь») выдала бы секрет.
  if (p.spec.label && !/\s[—–-]\s/.test(p.spec.label) && p.spec.label.length <= 40) return p.spec.label;
  const key = `${assetOf(p)} ${(p.meta?.tags ?? []).join(" ")}`;
  const noun = NOUNS.find(([re]) => re.test(key))?.[1];
  if (noun) return noun;
  const ru = ruName(assetOf(p).replace(/^fa-/, "").replace(/-\d+x\d+$/, "").replace(/-/g, " "));
  return ru.charAt(0).toUpperCase() + ru.slice(1);
}

/** Замок тайника: «Заперт, Сл 15» / «заперт DC 15» → locked и DC. «Не заперт» — открыт. */
export function lockOf(loot?: LootSpec) {
  const text = loot?.lock ?? "";
  if (!/(^|[^е])заперт|locked/i.test(text) || /не\s+заперт|unlocked/i.test(text)) return { locked: false, dc: 15 };
  const dc = Number(/(?:DC|Сл)\s*(\d+)/i.exec(text)?.[1] ?? 15);
  return { locked: true, dc };
}

function containerBehavior(ids: DasIds, key: string, label: string, loot?: LootSpec) {
  const lock = lockOf(loot);
  return {
    _id: ids.stableId(ids.mapId, key, "das-container"), name: `Контейнер: ${label}`, type: `${DAS}.container`, disabled: false,
    // Пустая заготовка: актёра-хранилище DAS создаёт сам при появлении региона, лут ГМ кладёт в него руками.
    system: { label, locked: lock.locked, dc: lock.dc, hidden: dasHidden(undefined) }
  };
}

const rectShape = (ids: DasIds, [x, y, w, h]: readonly number[], hole = false) => ({
  type: "rectangle", x: ids.px(x), y: ids.px(y), width: ids.px(w), height: ids.px(h), rotation: 0, anchorX: 0, anchorY: 0, ...(hole ? { hole } : {})
});

export function dasContainers(level: ResolvedLevel, ids: DasIds, base: Record<string, unknown>) {
  const regions: Record<string, unknown>[] = [];
  const lootByProp = new Map(level.loot.filter((l) => l.prop).map((l) => [l.prop!, l]));
  for (const prop of level.props) {
    const loot = lootByProp.get(prop.id);
    if (!loot && !isContainer(prop)) continue;
    const label = loot?.name ?? containerLabel(prop);
    regions.push({
      _id: ids.stableId(ids.mapId, level.id, "das-container", prop.id), name: `Контейнер: ${label}`, color: "#c9a14a", ...base,
      shapes: [rectShape(ids, prop.box)], behaviors: [containerBehavior(ids, prop.id, label, loot)],
      flags: { [ids.moduleId]: { managed: true, level: level.id, engine: "das", container: prop.id } }
    });
  }
  // Тайник без предмета: небольшой контейнер в его точке.
  for (const loot of level.loot) {
    if (loot.prop && level.props.some((p) => p.id === loot.prop)) continue;
    const [x, y] = loot.at;
    regions.push({
      _id: ids.stableId(ids.mapId, level.id, "das-container", `loot-${loot.id}`), name: `Контейнер: ${loot.name}`, color: "#c9a14a", ...base,
      shapes: [rectShape(ids, [x - 0.5, y - 0.5, 1, 1])], behaviors: [containerBehavior(ids, `loot-${loot.id}`, loot.name, loot)],
      flags: { [ids.moduleId]: { managed: true, level: level.id, engine: "das", container: loot.id } }
    });
  }
  return regions;
}

// ── Ловушки ──

export const trapActorId = (ids: Pick<DasIds, "stableId" | "mapId">, trap: TrapSpec) => ids.stableId(ids.mapId, "trap-actor", trap.id);
const activityId = (ids: Pick<DasIds, "stableId" | "mapId">, trap: TrapSpec) => ids.stableId(ids.mapId, "trap-activity", trap.id);

/**
 * Ссылки на регионы этой же сцены: _id сцены известен только в мире, поэтому мост подставляет настоящий UUID
 * (Scene.<id>.Region.<id>) перед созданием регионов.
 */
export const regionRef = (regionId: string) => `@REGION:${regionId}`;
export const behaviorRef = (regionId: string, behaviorId: string) => `@BEHAVIOR:${regionId}:${behaviorId}`;

/**
 * Ловушка DAS. Регион с поведением — зона поражения. Если плитка отдельно (огненный шар из статуи), она — свой регион
 * с реле darsh-loot.trapTrigger, а источник — регион на месте статуи: из него летит снаряд, его тоже можно заметить.
 */
export function dasTrapRegion(level: ResolvedLevel, trap: TrapSpec, ids: DasIds, base: Record<string, unknown>) {
  const plan = trapPlan(level, trap);
  const zoneId = ids.stableId(ids.mapId, level.id, "das-trap", trap.id);
  const behaviorId = ids.stableId(ids.mapId, trap.id, "das-trap");
  const plateId = ids.stableId(ids.mapId, level.id, "das-trap-plate", trap.id);
  const sourceId = ids.stableId(ids.mapId, level.id, "das-trap-source", trap.id);
  const flags = (extra: Record<string, unknown>) => ({ [ids.moduleId]: { managed: true, level: level.id, engine: "das", trap: trap.id, ...extra } });
  const hidden = dasHidden(trap.detect, { passiveCells: trap.alert + 1, text: trap.clue });
  const regions: Record<string, unknown>[] = [{
    _id: zoneId, name: `Ловушка: ${trap.name}`, color: "#d23a2a", ...base,
    shapes: [rectShape(ids, plan.area)],
    behaviors: [{
      _id: behaviorId, name: `Ловушка: ${trap.name}`, type: `${DAS}.trap`, disabled: false,
      system: {
        label: trap.name, actor: `Actor.${trapActorId(ids, trap)}`, activity: activityId(ids, trap),
        triggerRegion: plan.separate ? regionRef(plateId) : null, activation: "enter",
        minSize: "sm", height: 0, initiative: 20, armed: true,
        // Многоразовая ловушка взводится сразу (задержка 0 минут), одноразовая после срабатывания считается обезвреженной.
        rearm: trap.once ? "never" : "time", delay: 0, triggeredAt: null,
        // Без disarmDc ловушку не обезвредить: DC 40 — кнопка есть, но бросок не пройдёт.
        disarmDc: trap.disarmDc ?? 40, failure: "trigger", disarmed: false,
        hidden,
        source: plan.source
          ? { uuid: regionRef(sourceId), hidden: dasHidden(trap.detect, { passiveCells: 2, text: trap.clue }) }
          : { uuid: null, hidden: dasHidden(undefined) }
      }
    }],
    flags: flags({})
  }];
  if (plan.separate) {
    regions.push({
      _id: plateId, name: `Плитка: ${trap.name}`, color: "#ff6a4a", ...base,
      shapes: [rectShape(ids, plan.plate)],
      // Реле: DAS слышит вход только в регион своего поведения. Ставим его сами, DAS признаёт его своим (тот же trap).
      behaviors: [{
        _id: ids.stableId(ids.mapId, trap.id, "das-trap-relay"), name: `Плитка: ${trap.name}`, type: `${DAS}.trapTrigger`, disabled: false,
        system: { trap: behaviorRef(zoneId, behaviorId) }
      }],
      flags: flags({ plate: true })
    });
  }
  if (plan.source) {
    regions.push({
      _id: sourceId, name: `Источник: ${trap.name}`, color: "#ffb03a", ...base,
      shapes: [rectShape(ids, plan.source.box)], behaviors: [],
      flags: flags({ source: true })
    });
  }
  return regions;
}

const ABILITY_RU: Record<string, string> = { str: "Силы", dex: "Ловкости", con: "Телосложения", int: "Интеллекта", wis: "Мудрости", cha: "Харизмы" };

/** Часть урона dnd5e: "1d8+2 cold" → { number: 1, denomination: 8, bonus: "2", types: ["cold"] }. */
export function damageData(formula: string, type: string) {
  const m = /^(\d+)d(\d+)\s*(?:([+-])\s*(\d+))?$/.exec(formula.replace(/\s+/g, ""));
  // Постоянный урон («5») или сложная формула — через custom.
  if (!m) return { number: null, denomination: null, bonus: "", types: type ? [type] : [], custom: { enabled: true, formula } };
  return {
    number: Number(m[1]), denomination: Number(m[2]), bonus: m[3] ? `${m[3] === "-" ? "-" : ""}${m[4]}` : "",
    types: type ? [type] : [], custom: { enabled: false, formula: "" }
  };
}

/** Активность dnd5e 6: спасбросок всех в зоне или атака по каждому (стрела, дротик). Эффекты — при провале или попадании. */
function trapActivity(trap: TrapSpec, id: string, effects: { _id: string }[]) {
  const parts = damageParts(trap.damage).map((p) => damageData(p.formula, p.type));
  const common = { _id: id, name: trap.name, activation: { type: "special" }, effects: effects.map((e) => ({ _id: e._id, onSave: false })) };
  if (trap.attack) {
    return {
      ...common, type: "attack",
      attack: { ability: "none", bonus: String(trap.attack.bonus), flat: true, critical: { threshold: null }, type: { value: "ranged", classification: "weapon" } },
      damage: { includeBase: false, critical: { bonus: "" }, parts }
    };
  }
  return {
    ...common, type: "save",
    damage: { onSave: trap.half ? "half" : "none", parts },
    save: { ability: [trap.save!.ability], dc: { calculation: "", formula: String(trap.save!.dc) } }
  };
}

/**
 * Актёр-ловушка для DAS: НПС с типом «Trap» и способностью со спасброском или атакой, уроном и состояниями. DAS использует
 * её активность на тех, кто в зоне; урон, спасброски и эффекты считает dnd5e и движок DAS. В описании нет [[/check]]: иначе DAS
 * перечитал бы из него DC и затёр значения карты. Флаги моста: эффекты JB2A, толчок и заклинание компендиума для значка.
 */
export function trapActor(map: ResolvedMap, level: ResolvedLevel, trap: TrapSpec, ids: Pick<DasIds, "stableId" | "mapId" | "moduleId">) {
  const act = activityId(ids, trap);
  const effects = trap.status.map((id) => ({
    _id: ids.stableId(ids.mapId, "trap-effect", trap.id, id), name: STATUS[id] ? STATUS[id][0].toUpperCase() + STATUS[id].slice(1) : id,
    img: "icons/svg/trap.svg", statuses: [id], transfer: false, disabled: false
  }));
  const description = [
    trap.text ? `<p>${trap.text}</p>` : "",
    `<p>${trapEffectText(trap)}.</p>`,
    trap.detect ? `<p>Заметить: Восприятие Сл ${trap.detect}.</p>` : "",
    trap.disarmDc ? `<p>Обезвредить: воровские инструменты Сл ${trap.disarmDc}.</p>` : "<p>Не обезвреживается.</p>"
  ].join("");
  const plan = trapPlan(level, trap);
  return {
    _id: trapActorId(ids, trap), name: `Ловушка: ${trap.name}`, type: "npc", img: "icons/svg/trap.svg",
    system: { details: { type: { value: "custom", custom: "Trap" } }, attributes: { hp: { value: 10, max: 10 } } },
    prototypeToken: { name: trap.name, texture: { src: "icons/svg/trap.svg" } },
    ownership: { default: 0 },
    items: [{
      _id: ids.stableId(ids.mapId, "trap-item", trap.id), name: trap.name, type: "feat", img: "icons/svg/trap.svg",
      system: { description: { value: description, chat: "" }, activities: { [act]: trapActivity(trap, act, effects) } },
      effects
    }],
    flags: {
      [ids.moduleId]: {
        managed: true, mapId: map.spec.id, trap: trap.id, fx: plan.fx, wide: plan.separate || plan.area[2] * plan.area[3] > 1,
        ...(trap.push && trap.save ? { push: { cells: trap.push, ability: trap.save.ability, dc: trap.save.dc } } : {}),
        ...(trap.spell ? { spell: trap.spell } : {})
      }
    }
  };
}

export function exportTrapActors(map: ResolvedMap, ids: Pick<DasIds, "stableId" | "mapId" | "moduleId">) {
  return map.levels.flatMap((level) => level.traps.map((trap) => trapActor(map, level, trap, ids)));
}

// ── Скрытые двери ──

/** Флаги DAS для потайной двери, которую открывает поиск: её найдёт «Осмотреть окрестности» или пассивное Восприятие. */
export function dasWallHidden(level: ResolvedLevel, openingId: string) {
  const puzzle = level.puzzles.find((p: PuzzleSpec) => p.kind === "search" && p.opens.includes(openingId));
  if (!puzzle) return undefined;
  return { [DAS]: { hidden: dasHidden(puzzle.dc ?? 10, { skill: puzzle.skill, passiveCells: 2, text: puzzle.success }) } };
}
