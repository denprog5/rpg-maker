// Схема campaign.yaml: места, переходы между картами, дороги, ключи, шаблоны и заготовки автора.
// Карта не знает, куда ведут её переходы: это знает только кампания, поэтому одну карту можно взять в несколько кампаний.
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "id: латиница в нижнем регистре, цифры и дефис");
const Range = z.tuple([z.number().int().min(1), z.number().int().min(1)]);

export const SITE_KINDS = ["overland", "settlement", "building", "dungeon", "cave", "wilderness", "lair", "landmark", "encounter", "theater"] as const;

export const Site = z.object({
  id: Id,
  name: z.string().optional(),
  kind: z.enum(SITE_KINDS),
  /** Карта места (id из maps/). Место без карты — только точка на глобальной карте и рассказ. */
  map: z.string().optional(),
  /** Где место на глобальной карте: id места-overland и гекс [колонка, строка]. */
  on: z.object({ overland: z.string(), hex: z.tuple([z.number().int(), z.number().int()]) }).optional(),
  /** Дополнительная локация к основной: погреб таверны, лагерь у пещеры. */
  parent: z.string().optional(),
  /** На какой уровень группы рассчитано место. */
  levels: Range.optional(),
  tags: z.array(z.string()).default([]),
  /** Неоткрытое место скрыто на глобальной карте, пока мастер его не откроет. */
  discovered: z.boolean().default(true),
  notes: z.string().optional()
});

/** Конец перехода: точка перехода на карте или место на глобальной карте. */
export const LinkEnd = z.union([
  z.object({ map: z.string(), portal: z.string(), level: z.string().optional() }),
  z.object({ overland: z.string(), site: z.string() })
]);

export const Link = z.object({
  id: Id,
  a: LinkEnd,
  b: LinkEnd,
  /** token — каждый сам; party — вся группа разом и смена сцены. */
  mode: z.enum(["token", "party"]).default("party"),
  /** Только из a в b. */
  oneWay: z.boolean().default(false),
  /** Ключ из keys, без которого переход не открыть (сверх замка на самой карте). */
  key: z.string().optional(),
  name: z.string().optional()
});

export const TERRAINS = ["road", "plain", "forest", "hills", "mountain", "swamp", "water", "desert", "tundra", "underground"] as const;

export const Route = z.object({
  id: Id,
  from: z.string(),
  to: z.string(),
  miles: z.number().positive(),
  terrain: z.enum(TERRAINS).default("road"),
  /** 0–4: что это значит в числах, решает мастер. */
  danger: z.number().int().min(0).max(4).default(1),
  /** Гексы пути на глобальной карте. */
  path: z.array(z.tuple([z.number().int(), z.number().int()])).default([]),
  name: z.string().optional()
});

export const Key = z.object({
  id: Id,
  name: z.string().optional(),
  /** Что открывает: адреса переходов или дверей «карта-или-место/этаж/точка» либо id связи. */
  opens: z.array(z.string()).min(1),
  /** Где лежит: fixed — в указанном тайнике; open — место выберет мастер (тогда at — место, где можно положить). */
  placed: z.object({ mode: z.enum(["fixed", "open"]).default("fixed"), at: z.string() })
});

export const Template = z.object({
  id: Id,
  /** Карта-шаблон: «типовой дом». */
  map: z.string(),
  /** Где он нужен: «место/здание». */
  for: z.array(z.string()).default([])
});

/** Цели задания словами: какие из них проверяются кодом, решает мастер. */
export const QUEST_GOALS = ["reach", "get", "defeat", "talk", "use", "deliver", "escort", "defend"] as const;
export const QUEST_KINDS = ["main", "side", "personal"] as const;
/** Значки меток заданий: главное, дополнительное, личное, зацепка, «сдать задание». */
export const QUEST_MARKERS = ["main", "side", "personal", "clue", "turn-in"] as const;

/**
 * Адрес в кампании: «место/этаж/объект» (комната, слот, переход, предмет, тайник, механизм, дверь, здание),
 * «место/этаж», «место» — или id ключа (для get и deliver).
 */
const Addr = z.string().min(1);

export const QuestGoal = z.object({
  do: z.enum(QUEST_GOALS),
  /** Где: reach, use, defend — место действия; get — где лежит; defeat, talk — где искать. */
  at: Addr.optional(),
  /** Кто: слот существа (talk, defeat, escort). */
  who: Addr.optional(),
  /** Что: тайник, предмет или ключ (get, deliver, use). */
  what: Addr.optional(),
  /** Куда: deliver, escort. */
  to: Addr.optional(),
  text: z.string().optional(),
  optional: z.boolean().default(false)
}).refine((g) => g.at || g.who || g.what || g.to, { message: "цели нужен адрес: at, who, what или to" });

export const Quest = z.object({
  id: Id,
  kind: z.enum(QUEST_KINDS).default("side"),
  /** open — придумай сам, hint — пожелание, fixed — закреплено. */
  mode: z.enum(["open", "hint", "fixed"]).default("hint"),
  title: z.string(),
  /** Кто выдаёт: слот жителя (роль quest-giver или любая) или слот board. */
  giver: Addr.optional(),
  /** Где сдать, если не заказчику. */
  turnIn: Addr.optional(),
  goals: z.array(QuestGoal).default([]),
  /** Награда словами: суммы считает мастер. */
  reward: z.enum(["minor", "normal", "major"]).default("normal"),
  /** Какие задания должны быть выполнены раньше. */
  after: z.array(Id).default([]),
  hint: z.string().optional(),
  secret: z.string().optional()
});

/**
 * Облик именованной роли (этап 8): портрет и фишка в стиле пака. Это графика, а не лист: существо подбирает мастер.
 * Портрет лежит в campaigns/<id>/cast/<id>.webp (rpgm campaign cast делает недостающие), фишку сборка вырезает кругом.
 * Слот получает облик по for (адреса слотов) или по signature.look: "cast/<id>" в map.yaml.
 */
export const CastMember = z.object({
  id: Id,
  name: z.string(),
  /** Описание для портрета: внешность, одежда, характер в позе. В открытую сводку не попадает. */
  look: z.string(),
  for: z.array(z.string()).default([])
});

export const Hooks = z.object({
  premise: z.string().optional(),
  truths: z.array(z.string()).default([]),
  factions: z.array(z.object({ id: Id, name: z.string(), wants: z.string().optional() })).default([]),
  /** Заготовки заданий автора: механика (журнал, статусы, метки, награды) — у мастера. */
  quests: z.array(Quest).default([]),
  notes: z.string().optional()
});

export const CampaignSpec = z.object({
  id: Id,
  name: z.string(),
  version: z.number().int().positive().default(1),
  genre: z.array(z.string()).default(["fantasy"]),
  party: z.object({ size: Range.default([3, 5]), levels: Range.default([1, 5]) }).default({ size: [3, 5], levels: [1, 5] }),
  style: z.string().optional(),
  start: z.object({ site: z.string(), portal: z.string().optional() }),
  sites: z.array(Site).min(1),
  links: z.array(Link).default([]),
  routes: z.array(Route).default([]),
  keys: z.array(Key).default([]),
  templates: z.array(Template).default([]),
  cast: z.array(CastMember).default([]),
  hooks: Hooks.optional()
});

export type CampaignSpec = z.infer<typeof CampaignSpec>;
export type SiteSpec = z.infer<typeof Site>;
export type LinkSpec = z.infer<typeof Link>;
export type LinkEndSpec = z.infer<typeof LinkEnd>;
export type QuestSpec = z.infer<typeof Quest>;
export type QuestGoalSpec = z.infer<typeof QuestGoal>;
export type CastSpec = z.infer<typeof CastMember>;

export function loadCampaignFile(path: string): CampaignSpec {
  const raw = parseYaml(readFileSync(path, "utf8"));
  const result = CampaignSpec.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join(".") || "(корень)"}: ${i.message}`);
    throw new Error(`campaign.yaml не прошёл схему:\n${lines.join("\n")}`);
  }
  return result.data;
}

export function campaignJsonSchema() {
  return z.toJSONSchema(CampaignSpec, { io: "input", unrepresentable: "any" });
}
