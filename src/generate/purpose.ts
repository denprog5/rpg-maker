// Назначение зданий: комнаты по этажам, крыша, вид интерьера в поселении и слоты, которые здание получает само.
// Таблица размеров поселения — какие здания строит rpgm gen settlement. Те же таблицы — в docs/map-standard.md.
import type { Pack } from "../library/pack.ts";
import { expandAssetRef, lookupAsset } from "../library/pack.ts";

export interface RoomRole {
  role: string;
  name: string;
  theme?: string;
  function: string[];
}

export interface SlotTemplate {
  id: string;
  kind: string;
  role?: string;
  type?: string;
  posture?: string;
  hint?: string;
  tags?: string[];
  /** Индекс комнаты первого этажа, где слот. */
  room: number;
  safety?: string;
  wealth?: string;
}

export interface Purpose {
  id: string;
  name: string;
  /** Пятно здания в клетках (ширина × глубина) для поселения. */
  size: [number, number];
  ground: RoomRole[];
  upper?: RoomRole[];
  cellar?: RoomRole[];
  roof: "thatch" | "shingle" | "tile" | "slate";
  /** Вид интерьера по умолчанию в поселении. */
  interior: "inline" | "levels" | "linked" | "abstract";
  slots: SlotTemplate[];
  /** Свет внутри: пресет пака. */
  light: string;
}

const r = (role: string, name: string, theme: string | undefined, ...fn: string[]): RoomRole => ({ role, name, theme, function: fn.length ? fn : [role] });

export const PURPOSES: Record<string, Purpose> = {
  tavern: {
    id: "tavern", name: "Таверна", size: [16, 12], roof: "thatch", interior: "levels", light: "lamp",
    ground: [r("hall", "Общий зал", "tavern", "tavern-hall"), r("kitchen", "Кухня", "kitchen"), r("storage", "Кладовая", "storage")],
    upper: [r("landing", "Галерея", undefined, "corridor"), r("bedroom", "Комната постояльцев", "bedroom", "guest-room"), r("bedroom", "Комната постояльцев", "bedroom", "guest-room"), r("bedroom", "Комната хозяина", "bedroom", "owner-room")],
    cellar: [r("cellar", "Погреб", "storage", "cellar"), r("storage", "Бочки", "storage")],
    slots: [
      { id: "innkeeper", kind: "inhabitant", role: "innkeeper", posture: "working", room: 0, hint: "хозяин таверны" },
      { id: "lodging", kind: "service", type: "inn", room: 0, wealth: "modest" },
      { id: "rest", kind: "rest", room: 0, safety: "safe" },
      { id: "rumors", kind: "clue", room: 0, tags: ["rumor"], hint: "слухи за кружкой" },
      { id: "patrons", kind: "inhabitant", role: "patron", posture: "stationed", room: 0 }
    ]
  },
  inn: {
    id: "inn", name: "Постоялый двор", size: [18, 12], roof: "tile", interior: "levels", light: "lamp",
    ground: [r("hall", "Зал", "tavern", "tavern-hall"), r("kitchen", "Кухня", "kitchen"), r("storage", "Кладовая", "storage"), r("stable", "Конюшня", "storage", "stable")],
    upper: [r("landing", "Коридор", undefined, "corridor"), r("bedroom", "Номер", "bedroom", "guest-room"), r("bedroom", "Номер", "bedroom", "guest-room"), r("bedroom", "Номер", "bedroom", "guest-room")],
    slots: [
      { id: "innkeeper", kind: "inhabitant", role: "innkeeper", posture: "working", room: 0 },
      { id: "lodging", kind: "service", type: "inn", room: 0, wealth: "comfortable" },
      { id: "rest", kind: "rest", room: 0, safety: "safe" }
    ]
  },
  smithy: {
    id: "smithy", name: "Кузница", size: [12, 10], roof: "slate", interior: "inline", light: "brazier",
    ground: [r("forge", "Кузня", "workshop", "forge"), r("storage", "Склад металла", "storage")],
    slots: [
      { id: "smith", kind: "inhabitant", role: "smith", posture: "working", room: 0, hint: "кузнец" },
      { id: "smithy-shop", kind: "shop", type: "smith", room: 0, wealth: "modest" }
    ]
  },
  shop: {
    id: "shop", name: "Лавка", size: [12, 10], roof: "shingle", interior: "inline", light: "lamp",
    ground: [r("shop", "Торговый зал", "shop", "shop"), r("storage", "Подсобка", "storage")],
    slots: [
      { id: "merchant", kind: "inhabitant", role: "merchant", posture: "working", room: 0 },
      { id: "goods", kind: "shop", type: "general", room: 0, wealth: "modest" }
    ]
  },
  shrine: {
    id: "shrine", name: "Святилище", size: [10, 12], roof: "slate", interior: "inline", light: "candle",
    ground: [r("nave", "Святилище", "temple", "shrine"), r("vestry", "Ризница", "library", "vestry")],
    slots: [
      { id: "priest", kind: "inhabitant", role: "priest", posture: "stationed", room: 0 },
      { id: "healing", kind: "service", type: "healing", room: 0 }
    ]
  },
  temple: {
    id: "temple", name: "Храм", size: [16, 14], roof: "slate", interior: "linked", light: "brazier",
    ground: [r("nave", "Неф", "temple", "temple"), r("vestry", "Ризница", "library", "vestry"), r("cell", "Келья", "bedroom", "cell")],
    cellar: [r("crypt", "Крипта", "crypt", "crypt")],
    slots: [
      { id: "priest", kind: "inhabitant", role: "priest", posture: "stationed", room: 0 },
      { id: "healing", kind: "service", type: "healing", room: 0, wealth: "comfortable" }
    ]
  },
  elder: {
    id: "elder", name: "Дом старосты", size: [12, 10], roof: "shingle", interior: "inline", light: "candle",
    ground: [r("hall", "Горница", "hall", "living"), r("study", "Кабинет", "library", "study"), r("kitchen", "Кухня", "kitchen")],
    slots: [
      { id: "elder", kind: "inhabitant", role: "quest-giver", posture: "stationed", room: 0, hint: "староста" },
      { id: "village-records", kind: "clue", room: 1, tags: ["records"] }
    ]
  },
  guild: {
    id: "guild", name: "Гильдия", size: [16, 12], roof: "tile", interior: "linked", light: "lamp",
    ground: [r("hall", "Зал гильдии", "hall", "guild-hall"), r("study", "Архив", "library", "archive"), r("storage", "Склад", "storage")],
    upper: [r("landing", "Галерея", undefined, "corridor"), r("study", "Кабинет мастера", "library", "study"), r("bedroom", "Спальня", "bedroom")],
    slots: [
      { id: "guildmaster", kind: "inhabitant", role: "quest-giver", posture: "stationed", room: 0 },
      { id: "guild-service", kind: "service", type: "guild", room: 0 }
    ]
  },
  barracks: {
    id: "barracks", name: "Караульня", size: [14, 10], roof: "slate", interior: "inline", light: "torch",
    ground: [r("guard", "Казарма", "guard", "barracks"), r("armory", "Оружейная", "guard", "armory")],
    slots: [{ id: "watch", kind: "inhabitant", role: "guard", posture: "stationed", room: 0 }]
  },
  house: {
    id: "house", name: "Дом", size: [10, 8], roof: "thatch", interior: "abstract", light: "candle",
    ground: [r("hall", "Горница", "hall", "living"), r("kitchen", "Кухня", "kitchen")],
    upper: [r("landing", "Лестница", undefined, "corridor"), r("bedroom", "Спальня", "bedroom")],
    cellar: [r("cellar", "Погреб", "storage", "cellar")],
    slots: [{ id: "family", kind: "inhabitant", role: "villager", posture: "working", room: 0 }]
  },
  shed: {
    id: "shed", name: "Сарай", size: [8, 6], roof: "thatch", interior: "abstract", light: "torch",
    ground: [r("shed", "Сарай", "storage", "shed")],
    slots: []
  },
  tower: {
    id: "tower", name: "Башня", size: [10, 10], roof: "slate", interior: "levels", light: "torch",
    ground: [r("hall", "Нижний зал", "guard", "guard"), r("storage", "Кладовая", "storage")],
    upper: [r("study", "Кабинет", "library", "study"), r("bedroom", "Спальня", "bedroom")],
    slots: [{ id: "keeper", kind: "inhabitant", role: "guard", posture: "stationed", room: 0 }]
  }
};

/** Что строит поселение по размеру: порядок — от главного (ближе к площади) к простому. */
export const SETTLEMENT_SIZES: Record<string, { cols: number; rows: number; buildings: string[] }> = {
  hamlet: { cols: 48, rows: 36, buildings: ["elder", "house", "house", "house", "shed", "shed"] },
  village: { cols: 72, rows: 52, buildings: ["tavern", "smithy", "shop", "shrine", "elder", "house", "house", "house", "house", "house", "house", "shed", "shed", "shed"] },
  town: { cols: 96, rows: 72, buildings: ["tavern", "inn", "smithy", "shop", "shop", "temple", "guild", "elder", "barracks", "house", "house", "house", "house", "house", "house", "house", "house", "house", "house", "shed", "shed", "shed", "shed"] }
};

/**
 * Уличные предметы: роль → ссылки на ассеты по порядку (первая, что нашлась в паке или его библиотеках). Свои теги пака
 * (#street-tree, #street-bush) идут первыми: в больших библиотеках под #tree попадают ёлки, цветные кроны и деревья 8 × 9.
 */
export const STREET_ALIASES: Record<string, string[]> = {
  tree: ["#street-tree", "#tree", "tree", "oak-tree", "pine-tree"],
  bush: ["#street-bush", "#bush", "bush", "shrub"],
  fence: ["#fence", "fence", "fence-wood"],
  cart: ["#cart", "cart", "wagon"],
  stall: ["#stall", "market-stall", "stall"],
  well: ["#well", "well"],
  woodpile: ["#woodpile", "woodpile", "firewood"],
  barrel: ["#barrel", "barrel"],
  crate: ["#crate", "crate"],
  tent: ["#tent", "tent"],
  rock: ["#boulder", "boulder", "rock"],
  pillar: ["#pillar", "pillar"],
  rubble: ["#rubble", "rubble"],
  grass: ["#grass-tuft", "decal-grass", "decal-moss"],
  mud: ["decal-mud", "decal-puddle", "decal-dirt"]
};

/** Первая ссылка роли, которая что-то находит в паке. Ничего — undefined (роль попадает в список «нужны ассеты»). */
export function streetAsset(pack: Pack | undefined, role: string): string | undefined {
  for (const ref of STREET_ALIASES[role] ?? [role]) {
    if (!pack) return ref;
    try {
      if (ref.startsWith("#") ? expandAssetRef(pack, ref).length : lookupAsset(pack, ref)) return ref;
    } catch { /* нет ссылки */ }
  }
  return undefined;
}

/**
 * Конкретный id ассета для роли: тег раскрывается в подходящий ассет пака. max — наибольшая сторона в клетках:
 * у деревьев библиотек крона бывает 8 × 9 клеток, а укрытию на поле встречи нужно 1–3.
 */
export function streetAssetId(pack: Pack | undefined, role: string, pick = 0, max?: number): string | undefined {
  const ref = streetAsset(pack, role);
  if (!ref || !pack) return ref;
  const fits = (id: string) => {
    const meta = lookupAsset(pack, id);
    if (!meta) return false;
    const fp = meta.footprint;
    return max === undefined || !fp || Math.max(fp[0], fp[1]) <= max;
  };
  const ids = (ref.startsWith("#") ? expandAssetRef(pack, ref, "prop") : [ref]).filter(fits);
  return ids.length ? ids[pick % ids.length] : undefined;
}

/** Размер ассета в клетках (вверх до целых); без данных — size × size. */
export function assetCells(pack: Pack | undefined, id: string, size = 1): [number, number] {
  const fp = pack ? lookupAsset(pack, id)?.footprint : undefined;
  return fp ? [Math.ceil(fp[0]), Math.ceil(fp[1])] : [size, size];
}

/** Первый материал из списка, который есть в паке. */
export function pickMaterial(pack: Pack | undefined, ...ids: string[]): string {
  if (!pack) return ids[0];
  return ids.find((id) => pack.spec.materials[id]) ?? Object.keys(pack.spec.materials)[0] ?? ids[0];
}

export function pickWall(pack: Pack | undefined, ...ids: string[]): string | undefined {
  if (!pack) return ids[0];
  return ids.find((id) => pack.spec.walls[id]);
}
