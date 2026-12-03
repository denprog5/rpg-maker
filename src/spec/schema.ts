// Схема MapSpec — единственного источника истины для карты.
// Координаты стен, проёмов и площадей заданы в клетках сетки, начало — верхний левый угол.
import { z } from "zod";
import { applyTrapPreset, TRAP_PRESET_IDS } from "./trap-presets.ts";

const int = z.number().int();
export const GridPoint = z.tuple([int, int]);
export const Vec2 = z.tuple([z.number(), z.number()]);
export const IntRect = z.tuple([int, int, int.positive(), int.positive()]);
export const Rect = z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()]);

export const WALL_PROFILES = ["solid", "low", "limited", "foliage", "window", "veil", "none"] as const;
export const WallProfile = z.enum(WALL_PROFILES);
export type WallProfile = z.infer<typeof WallProfile>;

/** Укрытие по D&D 5e: половинное (+2 КД), три четверти (+5 КД), полное (нельзя выбрать целью). */
export const COVER_LEVELS = ["none", "half", "threeQuarters", "total"] as const;
export const Cover = z.enum(COVER_LEVELS);
export type Cover = z.infer<typeof Cover>;

export const Area = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  kind: z.enum(["room", "corridor", "yard"]).default("room"),
  rect: IntRect.optional(),
  /** Прямоугольники, объединяемые в одну площадь (для Г- и Т-образных комнат). */
  rects: z.array(IntRect).optional(),
  floor: z.string(),
  wall: z.string().optional(),
  /** Площади, с которыми общая граница открыта целиком (без стены). */
  openTo: z.array(z.string()).default([]),
  mood: z.string().optional(),
  /** Тип помещения для автомебели: crypt, tavern, library, temple, storage, guard, cave … */
  theme: z.string().optional(),
  notes: z.string().optional(),
  /** Что видят игроки при входе: текст, который ГМ читает вслух (журнал ГМа и gm-guide.html). */
  read: z.string().optional(),
  tint: z.string().optional(),
  /** Тайная комната: вход только через потайную дверь или головоломку, внутри — тайник. */
  secret: z.boolean().default(false),
  /** Комната для боя: нужны укрытия и свободное место. По умолчанию — комната от 100 клеток. */
  combat: z.boolean().optional()
}).refine((a) => a.rect || a.rects?.length, { message: "Площадь требует rect или rects" });

export const OPENING_KINDS = ["door", "secret", "window", "arch", "open"] as const;
export const Opening = z.object({
  id: z.string().optional(),
  a: GridPoint,
  b: GridPoint,
  kind: z.enum(OPENING_KINDS).default("door"),
  state: z.enum(["closed", "open", "locked"]).default("closed"),
  /** Пресет двери из стиль-пака (текстура, анимация). */
  door: z.string().optional(),
  animation: z.enum(["swing", "slide", "ascend", "descend", "swivel"]).optional(),
  double: z.boolean().optional(),
  direction: z.union([z.literal(1), z.literal(-1)]).optional(),
  label: z.string().optional()
});

export const ExtraWall = z.object({
  a: GridPoint,
  b: GridPoint,
  style: z.string().optional(),
  profile: WallProfile.default("solid")
});

export const Prop = z.object({
  id: z.string().optional(),
  asset: z.string(),
  /** Верхний левый угол занимаемой (уже повернутой) рамки, в клетках. */
  at: Vec2,
  /** Размер в клетках до поворота. По умолчанию — footprint ассета. */
  size: Vec2.optional(),
  rot: z.number().default(0),
  flip: z.boolean().default(false),
  profile: WallProfile.optional(),
  /** Укрытие, которое даёт предмет. По умолчанию из профиля: solid — полное, limited — ¾, low — половинное. */
  cover: Cover.optional(),
  /** Трудная местность: предмет проходим, но шаг по нему стоит вдвое дороже (обломки, кусты, хлам). */
  difficult: z.boolean().optional(),
  /** false — не ставить свет из метаданных ассета; строка — пресет. */
  light: z.union([z.string(), z.literal(false)]).optional(),
  label: z.string().optional()
});

/** Предмет набора мебели: как Prop, но координаты — внутри рамки набора, а slot — имя места (bed, rug, chair-1 …). */
export const SetItem = Prop.omit({ id: true }).extend({ slot: z.string().min(1) });

/**
 * Набор мебели — функциональная группа: кровать с тумбочками и ковром, стол со стульями, рабочее место.
 * Задаётся один раз в паке (`sets`) или в карте и ставится группой (`groups`) с поворотом.
 */
export const FurnitureSet = z.object({
  name: z.string().optional(),
  /** Для каких помещений (theme площади): bedroom, kitchen, tavern … */
  use: z.array(z.string()).default([]),
  /** Рамка набора в клетках до поворота. */
  size: Vec2,
  items: z.array(SetItem).min(1)
});

/** Группа на карте: набор в точке at (верхний левый угол повернутой рамки) с поворотом 0/90/180/270 по часовой. */
export const Group = z.object({
  id: z.string().optional(),
  set: z.string(),
  at: Vec2,
  rot: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
  /** Замена ассета по слоту: { bed: fa-…, rug: "#rug+red" }. */
  swap: z.record(z.string(), z.string()).default({}),
  /** Слоты, которые не ставить. */
  omit: z.array(z.string()).default([]),
  /** Подписи по слоту. */
  labels: z.record(z.string(), z.string()).default({})
});

export const Decal = z.object({
  asset: z.string(),
  at: Vec2,
  size: Vec2.optional(),
  rot: z.number().default(0),
  opacity: z.number().min(0).max(1).default(1)
});

export const Scatter = z.object({
  /** id ассетов или "#тег" ("#table+round" — все теги сразу): берётся любой подходящий ассет пака и его библиотек. */
  assets: z.array(z.string()).min(1),
  /** Среднее число штук на подходящую клетку. */
  density: z.number().min(0).max(2),
  areas: z.array(z.string()).optional(),
  avoidRoute: z.boolean().default(true),
  /** 0 — равномерно, 1 — только у стен (для place: floor). */
  nearWalls: z.number().min(0).max(1).default(0.5),
  /** floor — по полу; wall — вплотную к стене, спиной к ней; corner — во внутренние углы (паутина, мусор). */
  place: z.enum(["floor", "wall", "corner"]).default("floor"),
  /** floor — декаль под всем; props — мелкий предмет с тенью и обводкой, без коллизии. */
  layer: z.enum(["floor", "props"]).default("floor"),
  /** random — любой угол; align — спиной к стене или по сетке; none — без поворота. */
  rotate: z.enum(["random", "align", "none"]).default("random"),
  /** Минимальное расстояние между центрами, в клетках. */
  spacing: z.number().min(0).default(0),
  max: int.positive().optional(),
  /** Наибольшая сторона ассета в клетках: отсекает крупное из широких выборок по тегам. У стен и в углах по умолчанию 1.2. */
  maxSize: z.number().positive().optional(),
  /** По умолчанию [0.6, 1.2] для декалей и [0.85, 1.05] для предметов. */
  scale: Vec2.optional(),
  /** По умолчанию [0.55, 0.9] для декалей и 1 для предметов. */
  opacity: Vec2.optional(),
  seed: z.number().int().default(1)
});

export const Light = z.object({
  at: Vec2,
  preset: z.string(),
  dim: z.number().optional(),
  bright: z.number().optional(),
  color: z.string().optional(),
  alpha: z.number().optional(),
  glow: z.number().optional()
});

export const RegionSpec = z.object({
  id: z.string(),
  name: z.string(),
  rect: Rect,
  color: z.string().default("#cc4444"),
  /** Контур виден только на слое регионов (видимость LAYER). Галочку Foundry «Скрыт» экспорт не ставит: она выключает регион. */
  hidden: z.boolean().default(false),
  /** Поведения в формате Foundry (type + system), переносятся как есть. */
  behaviors: z.array(z.record(z.string(), z.any())).default([]),
  /** Надпись над токеном при входе в зону (displayScrollingText). */
  text: z.union([z.string(), z.object({
    text: z.string(),
    color: z.string().default("#ffffff"),
    once: z.boolean().default(false),
    /** Видна только ГМу. */
    gm: z.boolean().default(false)
  })]).optional(),
  /** Уровень темноты внутри зоны, 0–1 (adjustDarknessLevel, режим override). */
  darkness: z.number().min(0).max(1).optional(),
  /** Множители цены движения по видам: вода swim 1 и walk 2, болото walk 2 (modifyMovementCost). */
  movement: z.object({ walk: z.number(), fly: z.number(), swim: z.number(), burrow: z.number() }).partial().optional(),
  /** Трудная местность dnd5e: магическая не действует на существ с иммунитетом к магической. */
  difficult: z.union([z.boolean(), z.object({ magical: z.boolean().default(false) })]).optional(),
  /** Поле антимагии dnd5e. */
  antimagic: z.boolean().optional(),
  /** Под крышей: погода сцены здесь не идёт (suppressWeather). */
  noWeather: z.boolean().optional(),
  /** Пауза игры при входе токена, для сюжетной сцены (pauseGame, один раз). */
  pause: z.boolean().optional()
});

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;

/** Нажимная плита или рычаг: токен встаёт на клетки rect. */
export const Plate = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  rect: Rect,
  /** Подпись для ГМа и бегущий текст над плитой. */
  label: z.string().optional()
});

export const Puzzle = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  name: z.string(),
  /**
   * sequence — встать на плиты в порядке order; ошибка сбрасывает прогресс.
   * pressure — все плиты заняты токенами одновременно (командная).
   * levers — каждый шаг на рычаг переключает его; решено, когда включены ровно target.
   * search — без механики: ГМ открывает дверь после проверки с DC dc.
   */
  kind: z.enum(["sequence", "pressure", "levers", "search"]),
  plates: z.array(Plate).default([]),
  order: z.array(z.string()).optional(),
  target: z.array(z.string()).optional(),
  /** id проёмов (потайных или запертых дверей), которые открываются при решении. */
  opens: z.array(z.string()).min(1),
  /** Что видят игроки: надпись, рисунок, слух. */
  hint: z.string().optional(),
  /** Ответ для ГМа. */
  solution: z.string(),
  /** Сообщение в чат при решении; для search — что нашёл персонаж. */
  success: z.string().optional(),
  /** search: DC Восприятия или Расследования. Пассивное Восприятие не ниже — тайник находится сам. */
  dc: int.positive().optional(),
  /** search: навык поиска — Восприятие (prc) или Расследование (inv). */
  skill: z.enum(["prc", "inv"]).optional(),
  /** search: зона, где ищут, в клетках. По умолчанию 4 × 4 вокруг булавки. */
  zone: Rect.optional(),
  /** Точка булавки ГМа, в клетках. По умолчанию — центр первой плиты. */
  note: Vec2.optional()
});

/** Состояния dnd5e, которые ловушка накладывает при проваленном спасброске. */
export const TRAP_STATUSES = [
  "blinded", "charmed", "deafened", "frightened", "grappled", "incapacitated", "paralyzed",
  "petrified", "poisoned", "prone", "restrained", "stunned", "unconscious"
] as const;

const DAMAGE_PART = String.raw`\d+d\d+(\s*[+-]\s*\d+)?(\s+[a-z]+)?`;

const TrapObject = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  name: z.string(),
  /** Готовая ловушка из каталога (src/spec/trap-presets.ts): заполняет поля, которых нет здесь. */
  preset: z.enum(TRAP_PRESET_IDS).optional(),
  /** Плитка-триггер: на неё наступают. */
  rect: Rect,
  /** Зона поражения, если она не совпадает с плиткой: взрыв шара, линия молнии. */
  area: Rect.optional(),
  /** Источник эффекта: id предмета (статуя, сопло) или точка [x, y] в клетках. Из него летит снаряд и от него отталкивает. */
  source: z.union([z.string(), Vec2]).optional(),
  /** Спасбросок всех в зоне. Нужен он или attack. */
  save: z.object({ ability: z.enum(ABILITIES), dc: int.positive() }).optional(),
  /** Бросок атаки по каждому в зоне (стрела, дротик): бонус к попаданию против КД. */
  attack: z.object({ bonus: int }).optional(),
  /** Урон в формате dnd5e: "2d6 fire", "1d8+2 cold", несколько типов через запятую: "2d6 fire, 1d6 poison". Без урона — только состояния или толчок. */
  damage: z.string().regex(new RegExp(String.raw`^${DAMAGE_PART}(\s*,\s*${DAMAGE_PART})*$`), "урон в формате «2d6 fire» или «2d6 fire, 1d6 poison»").optional(),
  /** Отталкивание от источника (или от плитки) на столько клеток при проваленном спасброске. */
  push: z.number().int().min(1).max(6).optional(),
  /** Заклинание dnd5e (идентификатор в компендиуме spells24: fireball, lightning-bolt): мост берёт его значок и описание. */
  spell: z.string().regex(/^[a-z0-9-]+$/).optional(),
  /** При успешном спасброске половина урона (по умолчанию) или ничего. */
  half: z.boolean().default(true),
  /** Состояния при провале: prone, poisoned, restrained… */
  status: z.array(z.enum(TRAP_STATUSES)).default([]),
  /** DC Мудрости (Восприятие): пассивное Восприятие не ниже — токен сам останавливается перед ловушкой и видит её. */
  detect: int.positive().optional(),
  /** Ширина полосы вокруг ловушки, где её замечают и обезвреживают, в клетках. */
  alert: z.number().min(0.5).max(4).default(1),
  /** Что видит заметивший: подсказка в шёпоте игроку. */
  clue: z.string().optional(),
  /** Что происходит, для чата. */
  text: z.string().optional(),
  /** Как обезвредить — для ГМа. */
  disarm: z.string().optional(),
  /** DC Ловкости рук или воровских инструментов: успешный бросок рядом с замеченной ловушкой выключает её (модуль-мост). */
  disarmDc: int.positive().optional(),
  /** Эффект Sequencer (база JB2A), например "jb2a.fire_jet". По умолчанию — по типу урона; "none" — без эффекта. */
  fx: z.string().optional(),
  /** Срабатывает один раз. */
  once: z.boolean().default(false)
});

export const Trap = z.preprocess(applyTrapPreset, TrapObject.refine((t) => t.save || t.attack, {
  message: "ловушке нужен спасбросок save или атака attack (или пресет preset)", path: ["save"]
}));

/** Телепорт ядра Foundry: шаг в from переносит токен в to (с вопросом, если ask). */
export const Teleport = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  name: z.string(),
  from: Rect,
  to: Rect,
  /** Спросить игрока перед переносом. */
  ask: z.boolean().default(true),
  /** Обратный телепорт из to в from. */
  back: z.boolean().default(false),
  /** Зону видит только ГМ (ловушка-портал). */
  hidden: z.boolean().default(false)
});

export const Loot = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  name: z.string(),
  at: Vec2,
  /** Предмет на карте (сундук), к которому относится тайник. */
  prop: z.string().optional(),
  items: z.array(z.string()).min(1),
  /** Замок или ловушка на сундуке, для ГМа. */
  lock: z.string().optional(),
  notes: z.string().optional()
});

export const Level = z.object({
  id: z.string().regex(/^[A-Za-z0-9-]+$/),
  name: z.string(),
  elevation: Vec2.optional(),
  areas: z.array(Area).min(1),
  openings: z.array(Opening).default([]),
  walls: z.array(ExtraWall).default([]),
  props: z.array(Prop).default([]),
  /** Наборы мебели (sets пака или карты), поставленные группой. */
  groups: z.array(Group).default([]),
  decals: z.array(Decal).default([]),
  scatter: z.array(Scatter).default([]),
  lights: z.array(Light).default([]),
  regions: z.array(RegionSpec).default([]),
  puzzles: z.array(Puzzle).default([]),
  traps: z.array(Trap).default([]),
  teleports: z.array(Teleport).default([]),
  loot: z.array(Loot).default([])
});

export const BorderOpening = z.object({ a: GridPoint, b: GridPoint, level: z.string().optional() });

export const MapSpec = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "id — латиница, цифры и дефис"),
  name: z.string(),
  version: z.string().default("1"),
  approval: z.enum(["draft", "approved"]).default("draft"),
  style: z.string(),
  grid: z.object({
    cols: int.positive(),
    rows: int.positive(),
    cell: int.min(20).default(100),
    distance: z.number().positive().default(1.5),
    units: z.string().default("m")
  }),
  environment: z.object({
    darkness: z.number().min(0).max(1).default(0.3),
    globalLight: z.boolean().default(false),
    fog: z.enum(["individual", "shared", "none"]).default("individual")
  }).default({ darkness: 0.3, globalLight: false, fog: "individual" }),
  void: z.string().optional(),
  /** Свои наборы мебели карты: дополняют и переопределяют sets стиль-пака. */
  sets: z.record(z.string(), FurnitureSet).default({}),
  levels: z.array(Level).min(1),
  entrance: BorderOpening.optional(),
  exit: BorderOpening.optional(),
  spawn: IntRect.optional(),
  route: z.object({
    width: int.min(1).max(5).default(3),
    level: z.string().optional()
  }).default({ width: 3 }),
  party: int.min(1).max(8).default(5),
  references: z.array(z.object({
    id: z.string(),
    prop: z.string().optional(),
    title: z.string(),
    note: z.string().optional()
  })).default([]),
  /** Отклонения от «Стандарта карты v1» с объяснением: { P5: "почему" }. */
  waivers: z.record(z.string(), z.string()).default({}),
  design: z.string().optional(),
  /** Заметки для ГМа: попадают в журнал сцены (только ГМ). */
  gm: z.object({
    summary: z.string().optional(),
    level: z.string().optional(),
    tips: z.array(z.string()).default([])
  }).optional()
});

export type MapSpec = z.infer<typeof MapSpec>;
export type LevelSpec = z.infer<typeof Level>;
export type AreaSpec = z.infer<typeof Area>;
export type OpeningSpec = z.infer<typeof Opening>;
export type PropSpec = z.infer<typeof Prop>;
export type FurnitureSetSpec = z.infer<typeof FurnitureSet>;
export type GroupSpec = z.infer<typeof Group>;
export type LightSpec = z.infer<typeof Light>;
export type ScatterSpec = z.infer<typeof Scatter>;
export type RegionSpecT = z.infer<typeof RegionSpec>;
export type PuzzleSpec = z.infer<typeof Puzzle>;
export type TrapSpec = z.infer<typeof Trap>;
export type TeleportSpec = z.infer<typeof Teleport>;
export type LootSpec = z.infer<typeof Loot>;

export function mapJsonSchema(): unknown {
  return z.toJSONSchema(MapSpec, { io: "input", unrepresentable: "any" });
}
