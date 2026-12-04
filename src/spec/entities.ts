// Сущности rpg-maker 2 в map.yaml: переходы, лестницы, механизмы, состояния карты, опасные зоны, слоты, тайлы, крыши, звук.
// Всё, что игрок может потрогать, — факт мира: дверь, механизм, зона, тайник. Числа боя здесь не живут — только тяжесть.
import { z } from "zod";
import { CHECK_SEVERITIES, HAZARD_IDS, SEVERITIES } from "../../foundry-module/rpg-maker-bridge/scripts/rules.mjs";

const int = z.number().int();
const Vec2 = z.tuple([z.number(), z.number()]);
const Rect = z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()]);
const Id = z.string().regex(/^[A-Za-z0-9_-]+$/, "id — латиница, цифры, _ и -");

export const Severity = z.enum(SEVERITIES as [string, ...string[]]);
export const CheckSeverity = z.union([z.enum(CHECK_SEVERITIES as [string, ...string[]]), int.positive()]);
export const SKILLS = ["acr", "ani", "arc", "ath", "dec", "his", "ins", "itm", "inv", "med", "nat", "prc", "prf", "per", "rel", "slt", "ste", "sur"] as const;
const Check = z.object({
  /** Навык dnd5e (ath, slt, prc…) или характеристика (str, dex…). */
  skill: z.string(),
  severity: CheckSeverity.default("medium"),
  /** Что видит мастер: «сорвать заржавевший ворот». */
  text: z.string().optional()
});

/** Режим любого «наполняемого» места: open — решает мастер, hint — пожелание автора, fixed — воля автора. */
export const SlotMode = z.enum(["open", "hint", "fixed"]);

/** Ссылка на запись компендиума: UUID или имя с источником. */
const FixedRef = z.union([z.string(), z.object({ uuid: z.string().optional(), name: z.string().optional(), source: z.string().optional() })]);

// ── Переходы ──

export const PORTAL_KINDS = ["door", "gate", "stairs", "ladder", "trapdoor", "road", "path", "cave", "boat", "portal", "edge", "rope", "well"] as const;
export const SIDES = ["n", "s", "e", "w"] as const;

/**
 * Точка перехода на другую карту. Куда ведёт, знает только campaign.yaml (links): карту можно переиспользовать.
 * enter — клетки, где начинается переход; arrive — клетки, куда встаёт группа, пришедшая сюда с другой карты.
 */
export const Portal = z.object({
  id: Id,
  name: z.string().optional(),
  kind: z.enum(PORTAL_KINDS).default("door"),
  enter: Rect,
  arrive: Rect,
  /** Куда смотрит группа на клетках прибытия. */
  facing: z.enum(SIDES).optional(),
  /** Спросить перед переходом. */
  ask: z.boolean().default(true),
  /** Скрытый переход: регион выключен, пока его не найдут или мастер не откроет (reveal). */
  hidden: z.boolean().default(false),
  /** Замок: ключ из keys кампании или вскрытие по тяжести. */
  lock: z.object({ key: z.string().optional(), check: Check.optional() }).optional(),
  /** Условие для мастера: «паромщик перевозит только днём». */
  condition: z.string().optional(),
  /** token — каждый сам, party — вся группа разом. По умолчанию — из связи кампании, иначе party. */
  mode: z.enum(["token", "party"]).optional(),
  /** Только вход: из этой точки не выйти обратно. */
  oneWay: z.boolean().default(false)
});

/** Переход между этажами одной сцены: регион на всех этажах из levels с поведением ядра changeLevel. */
export const Stair = z.object({
  id: Id,
  name: z.string().optional(),
  kind: z.enum(["stairs", "ladder", "trapdoor", "rope", "cliff", "well", "pit", "lift"]).default("stairs"),
  rect: Rect,
  levels: z.array(z.string()).min(2),
  /** Связь без ступеней: подсказка проверки («спуск по стене — лазание, опасно»). Число выберет мастер. */
  check: Check.optional(),
  hidden: z.boolean().default(false)
});

// ── Эффекты механизмов и состояний ──

/**
 * Эффект: ровно одна цель (door, region, tile, light, sound, hazard, state, mechanism, portal, reveal, say) и значение set.
 * level — этаж цели, если id повторяется на разных этажах.
 */
export const Effect = z.object({
  door: z.string().optional(),
  region: z.string().optional(),
  tile: z.string().optional(),
  light: z.string().optional(),
  sound: z.string().optional(),
  hazard: z.string().optional(),
  state: z.string().optional(),
  mechanism: z.string().optional(),
  portal: z.string().optional(),
  reveal: z.string().optional(),
  say: z.string().optional(),
  set: z.string().optional(),
  level: z.string().optional(),
  /** say: только мастеру. */
  gm: z.boolean().optional()
}).refine((e) => ["door", "region", "tile", "light", "sound", "hazard", "state", "mechanism", "portal", "reveal", "say"].filter((k) => (e as Record<string, unknown>)[k] !== undefined).length === 1,
  { message: "эффект — ровно одна цель: door, region, tile, light, sound, hazard, state, mechanism, portal, reveal или say" });
export type EffectSpec = z.infer<typeof Effect>;

export const MECHANISM_KINDS = ["lever", "winch", "valve", "button", "plate", "altar", "brazier", "bell", "breakable", "wheel", "switch", "statue"] as const;

/** Всё, что можно дёрнуть, повернуть, зажечь, сломать. Эффекты по состояниям выполняет активный ГМ (мост). */
export const Mechanism = z.object({
  id: Id,
  name: z.string(),
  kind: z.enum(MECHANISM_KINDS).default("lever"),
  /** Клетка механизма (точка в клетках) или область rect. */
  at: Vec2.optional(),
  rect: Rect.optional(),
  /** Предмет карты, который изображает механизм. */
  prop: z.string().optional(),
  /** click — подойти и нажать; step — наступить; item — нужен предмет. */
  use: z.enum(["click", "step", "item"]).default("click"),
  item: z.string().optional(),
  states: z.array(z.string().min(1)).min(2).default(["off", "on"]),
  initial: z.string().optional(),
  /** Переключение по кругу (рычаг) или только вперёд (люстра падает один раз). */
  cycle: z.boolean().default(true),
  check: Check.optional(),
  /** Механизм не виден игрокам, пока его не найдут. */
  hidden: z.boolean().default(false),
  /** Дотянуться можно с соседней клетки (в клетках). */
  reach: z.number().min(0).max(3).default(1),
  effects: z.record(z.string(), z.array(Effect)).default({}),
  label: z.string().optional()
}).refine((m) => m.at || m.rect || m.prop, { message: "механизму нужна точка at, область rect или предмет prop" });

/** Именованное состояние карты: «ночь», «после набега», «затоплено». on — что включить, off — что вернуть (по умолчанию обратное). */
export const MapState = z.object({
  id: Id,
  name: z.string(),
  initial: z.boolean().default(false),
  effects: z.array(Effect).default([]),
  off: z.array(Effect).optional(),
  /** Темнота сцены в этом состоянии, 0–1. */
  darkness: z.number().min(0).max(1).optional(),
  /** Погода ядра Foundry: rain, snow, fog, blizzard… */
  weather: z.string().optional(),
  /** Взаимоисключающая группа: включение «ночь» выключает «день». */
  group: z.string().optional()
});

export const Hazard = z.object({
  id: Id,
  name: z.string().optional(),
  preset: z.enum(HAZARD_IDS as [string, ...string[]]),
  rect: Rect.optional(),
  rects: z.array(Rect).optional(),
  severity: Severity.default("dangerous"),
  /** Зона включена с начала (иначе её включит механизм, состояние или мастер). */
  active: z.boolean().default(true),
  text: z.string().optional()
}).refine((h) => h.rect || h.rects?.length, { message: "опасной зоне нужен rect или rects" });

// ── Слоты ──

export const SLOT_KINDS = ["inhabitant", "encounter", "entry", "patrol", "objective", "shop", "service", "cache", "clue", "rest", "hide", "vantage", "seat", "board"] as const;

/** Особый моб — рецепт, а не лист: концепция, база для подбора листа, облик, черты и арена из зон и механизмов карты. */
export const Signature = z.object({
  concept: z.string(),
  base: z.string().optional(),
  look: z.string().optional(),
  traits: z.array(z.string()).default([]),
  arena: z.array(z.string()).default([])
});

/** Место на карте, которое автор подготовил, а мастер наполняет. На сцене слот ничего не создаёт. */
export const Slot = z.object({
  id: Id,
  kind: z.enum(SLOT_KINDS),
  mode: SlotMode.default("open"),
  /** Не показывать игрокам даже намёком. */
  secret: z.boolean().default(false),
  name: z.string().optional(),
  at: Vec2.optional(),
  rect: Rect.optional(),
  /** Комната (id площади), где слот. */
  area: z.string().optional(),
  /** inhabitant: innkeeper, smith, guard, priest, prisoner, quest-giver, boss, beast… */
  role: z.string().optional(),
  posture: z.enum(["stationed", "patrol", "asleep", "hidden", "working", "captive"]).optional(),
  /** Пожелание автора: «ворчливый кузнец-дварф». */
  hint: z.string().optional(),
  /** Закреплённое существо или вещь: UUID компендиума или имя с источником. */
  fixed: FixedRef.optional(),
  signature: Signature.optional(),
  /** encounter: угроза словами; числа и бюджет — у мастера. */
  threat: z.enum(["trivial", "easy", "medium", "hard", "deadly", "boss"]).optional(),
  count: z.union([int.positive(), z.tuple([int.positive(), int.positive()])]).optional(),
  tactics: z.enum(["hold", "ambush", "patrol", "swarm", "flee", "parley"]).optional(),
  tags: z.array(z.string()).default([]),
  /** entry: номер волны. */
  wave: int.positive().optional(),
  /** patrol: маршрут обхода, точки в клетках. */
  path: z.array(Vec2).optional(),
  loop: z.boolean().optional(),
  /** objective: что делать с целью. */
  goal: z.enum(["defend", "destroy", "reach", "escort", "steal", "rescue", "survive"]).optional(),
  target: z.string().optional(),
  /** shop / service: тип и достаток. */
  type: z.string().optional(),
  wealth: z.enum(["poor", "modest", "comfortable", "wealthy", "rich"]).optional(),
  /** cache: ценность тайника. */
  tier: z.enum(["minor", "major", "hoard"]).optional(),
  lock: z.string().optional(),
  /** clue: поверхность — стол, тело, надпись. */
  surface: z.string().optional(),
  /** rest: насколько безопасен отдых. */
  safety: z.enum(["safe", "risky", "unsafe"]).optional(),
  /** seat: место за столом совета: 1 — главное. */
  rank: z.union([int, z.string()]).optional(),
  /** board: предмет-носитель (доска объявлений, стол найма) — id предмета карты. */
  prop: z.string().optional(),
  notes: z.string().optional()
});

// ── Тайлы, крыши, звук, здания ──

export const OCCLUSION = ["none", "fade", "radial", "vision"] as const;

/** Тайл поверх фона: мост, решётка, обломки, люстра. Его включают и выключают эффекты (tile: id, set: shown|hidden). */
export const Tile = z.object({
  id: Id,
  /** Ассет пака (рисуется сборкой в отдельный файл) или путь в Data Foundry. */
  asset: z.string().optional(),
  src: z.string().optional(),
  rect: Rect,
  rot: z.number().default(0),
  hidden: z.boolean().default(false),
  alpha: z.number().min(0).max(1).default(1),
  /** Над фишками (крона, балка): прячется, когда фишка под ним. */
  overhead: z.boolean().default(false),
  occlusion: z.enum(OCCLUSION).default("none"),
  label: z.string().optional(),
  /** Скрытый тайл открывается вместе с переходом (значок неоткрытого места на глобальной карте). */
  revealWith: z.string().optional()
}).refine((t) => t.asset || t.src, { message: "тайлу нужен asset или src" });

/** Крыша над зданием: тайл над этажом, который растворяется, когда фишка внутри. */
export const Roof = z.object({
  id: Id,
  /** Площади под крышей (её контур — их рамка) или явный прямоугольник. */
  areas: z.array(z.string()).optional(),
  rect: Rect.optional(),
  /** Материал крыши: thatch (солома), shingle (дранка), tile (черепица), slate (сланец) или материал пака. */
  material: z.string().default("shingle"),
  occlusion: z.enum(["fade", "radial", "vision"]).default("fade"),
  /** Прозрачность растворённой крыши. */
  alpha: z.number().min(0).max(1).default(0),
  /** Конёк: по длинной стороне (auto), по горизонтали или вертикали. */
  ridge: z.enum(["auto", "h", "v"]).default("auto")
}).refine((r) => r.areas?.length || r.rect, { message: "крыше нужны areas или rect" });

export const Sound = z.object({
  id: Id,
  /** Путь в Data Foundry (sounds/…) или звук ядра. */
  src: z.string(),
  at: Vec2,
  /** Радиус в клетках. */
  radius: z.number().positive().default(6),
  volume: z.number().min(0).max(1).default(0.5),
  walls: z.boolean().default(true),
  /** Звук выключен с начала (его включит механизм или состояние). */
  hidden: z.boolean().default(false)
});

/** Вид интерьера здания поселения: inline — на сцене улицы, levels — этажи этой сцены, linked — отдельная сцена, abstract — без интерьера. */
export const INTERIORS = ["inline", "levels", "linked", "abstract"] as const;

export const Building = z.object({
  id: Id,
  name: z.string().optional(),
  /** Назначение: tavern, smithy, shop, shrine, elder, house, shed, guild, temple, gate, stable… */
  purpose: z.string().default("house"),
  rect: Rect,
  /** Площади здания (для inline и levels). */
  areas: z.array(z.string()).default([]),
  interior: z.enum(INTERIORS).default("inline"),
  /** linked и abstract: точка перехода у двери (portal карты). */
  portal: z.string().optional(),
  /** abstract: шаблон кампании (templates), которым размножается интерьер. */
  template: z.string().optional(),
  roof: z.string().optional(),
  notes: z.string().optional()
});

/** Заготовки звука, погоды и света по времени суток: превращаются в состояния карты day и night. */
export const AmbienceTime = z.object({
  darkness: z.number().min(0).max(1).optional(),
  globalLight: z.boolean().optional(),
  weather: z.string().optional(),
  /** id звуков карты, которые звучат в это время. */
  sounds: z.array(z.string()).default([]),
  /** id света карты, который горит в это время. */
  lights: z.array(z.string()).default([])
});
export const Ambience = z.object({
  day: AmbienceTime.optional(),
  night: AmbienceTime.optional(),
  /** С чего начинается сцена. */
  start: z.enum(["day", "night"]).default("day")
});

export type PortalSpec = z.infer<typeof Portal>;
export type StairSpec = z.infer<typeof Stair>;
export type MechanismSpec = z.infer<typeof Mechanism>;
export type MapStateSpec = z.infer<typeof MapState>;
export type HazardSpec = z.infer<typeof Hazard>;
export type SlotSpec = z.infer<typeof Slot>;
export type TileSpec = z.infer<typeof Tile>;
export type RoofSpec = z.infer<typeof Roof>;
export type SoundSpec = z.infer<typeof Sound>;
export type BuildingSpec = z.infer<typeof Building>;
export type AmbienceSpec = z.infer<typeof Ambience>;
