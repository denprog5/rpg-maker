// Каталог ассетов для редактора. Библиотека FA — 148 тыс. картинок в 2,4 тыс. папок; в каталоге они сведены
// в плоские разделы, как в каталоге строительства: «Мебель → Столы, Стулья и кресла, Кровати…». Цвета и буквы
// вариантов — внутри одной карточки (семейства). Кровать FA берётся сразу комплектом с постелью, наборы пака —
// целиком. Поиск — по-русски и по-английски. Строится один раз на пак и живёт, пока пак в памяти редактора.
import { compositePart } from "./composite.ts";
import type { AssetMeta, Pack } from "./pack.ts";

export interface CatalogSection {
  id: string;
  name: string;
  count: number;
  subs: { id: string; name: string; count: number }[];
}

/** Предмет комплекта относительно рамки комплекта, как в наборах пака. */
export interface KitItem {
  slot: string;
  asset: string;
  at: [number, number];
  size?: [number, number];
  rot?: number;
  flip?: boolean;
  profile?: string;
}

export interface Kit {
  name: string;
  size: [number, number];
  items: KitItem[];
}

interface Family {
  key: string;
  cat: string;
  sub: string;
  name: string;
  en: string;
  ids: string[];
  /** Всё, по чему ищется семейство: раздел, имя, теги вариантов, русские названия. */
  hay: string;
  /** Набор пака: ставится целиком. */
  kit?: Kit;
  /** Накладка составной мебели (одеяло): в разделах не показывается, только в поиске. */
  overlay?: boolean;
}

export interface CatalogQuery {
  cat?: string;
  sub?: string;
  q?: string;
  kind?: string;
  /** `1x1`, `2x1` (и 1×2), `2x2`, `big` — от 3 клеток по стороне. */
  size?: string;
  /** `furniture` — с коллизией, `passable` — проходимое. */
  profile?: string;
  mapId?: string;
  offset?: number;
  limit?: number;
}

export interface CatalogFamily {
  key: string;
  name: string;
  en: string;
  count: number;
  cover: string;
  kit?: Kit;
  /** Кровать-основа: при постановке к ней добавляется постель. */
  bedding?: boolean;
}

export interface Catalog {
  sections: CatalogSection[];
  list(query: CatalogQuery): { total: number; assets: number; items: CatalogFamily[] };
  family(key: string, query?: CatalogQuery): string[];
  /** Постель для кровати-основы FA: по цвету одеяло и подушки на своих местах. */
  bedding(baseId: string): { color: string; name: string; items: KitItem[] }[];
}

// Слова названий папок и файлов FA → по-русски. Неизвестное слово остаётся английским.
const RU: Record<string, string> = {
  core: "основное", settlements: "поселения", settlement: "поселение", structures: "постройки", decor: "декор", clutter: "мелочь",
  furniture: "мебель", wilderness: "природа", horror: "хоррор", woodlands: "леса", underdark: "подземье", drow: "дроу",
  industrial: "индустриальное", base: "база", mountain: "горы", dwarf: "дварфы", dwarven: "дварфийское", astral: "астрал",
  ceremorph: "церемофы", jungle: "джунгли", feywilds: "страна фей", effects: "эффекты", volcanic: "вулкан", aquatic: "вода",
  swamp: "болото", botanical: "ботанический", garden: "сад", workplace: "мастерские", equipment: "оборудование",
  lightsources: "свет", combat: "бой", textures: "текстуры", vehicles: "транспорт", natural: "природный", burial: "погребение",
  graves: "могилы", and: "и", with: "с", the: "", in: "в", of: "", to: "", on: "на", under: "под", lean: "навес",
  arranged: "расставленные", arrangement: "композиция", arrangements: "композиции",
  // мебель
  tables: "столы", table: "стол", chairs: "стулья", chair: "стул", seating: "сиденья", benches: "скамьи", bench: "скамья",
  stools: "табуреты", armchairs: "кресла", armchair: "кресло", couches: "диваны", couch: "диван", thrones: "троны", pews: "церковные скамьи",
  beds: "кровати", bed: "кровать", bedding: "постель", bedrolls: "спальники", pillows: "подушки", pillow: "подушка", blankets: "одеяла",
  blanket: "одеяло", mattress: "матрас", mattresses: "матрасы", hammocks: "гамаки", sleeping: "спальное", double: "двуспальная", single: "односпальная",
  shelves: "полки", shelf: "полка", bookshelves: "книжные полки", bookshelf: "книжная полка", bookcase: "книжный шкаф", scrollshelves: "полки для свитков",
  cupboards: "буфеты", cupboard: "буфет", wardrobes: "гардеробы", drawers: "комоды", nightstands: "тумбочки", desks: "письменные столы", desk: "письменный стол",
  counters: "стойки", bars: "барные стойки", sidetables: "приставные столики", trolleys: "тележки", display: "витрина", cases: "витрины",
  mirrors: "зеркала", mirror: "зеркало", altars: "алтари", altar: "алтарь", bathroom: "ванная", bathtubs: "ванны", baths: "ванны", toilets: "туалеты",
  sinks: "раковины", basins: "умывальники", taps: "краны", privy: "уборная", nursery: "детская", cots: "кроватки", highchairs: "детские стульчики",
  strollers: "коляски", orreries: "планетарии", dividers: "ширмы", room: "комната", adornments: "украшения", covered: "под чехлом",
  cooking: "готовка", appliances: "приборы", stands: "подставки", stand: "подставка", book: "книжный", school: "школьные", round: "круглые",
  square: "квадратные", rectangle: "прямоугольные", oval: "овальные", corner: "угловые", ottomans: "пуфы", chaise: "шезлонги", lounges: "лежанки", barber: "парикмахерские",
  // декор
  rugs: "ковры", rug: "ковёр", carpets: "ковры", mats: "коврики", runners: "дорожки", storage: "хранение", barrels: "бочки", crates: "ящики",
  sacks: "мешки", baskets: "корзины", buckets: "вёдра", boxes: "коробки", chests: "сундуки", chest: "сундук", safes: "сейфы", parcels: "посылки",
  pottery: "керамика", vases: "вазы", urns: "урны", pots: "горшки", amphoras: "амфоры", potted: "в горшках", plants: "растения", plant: "растение",
  wall: "стена", walls: "стены", hangings: "на стену", banners: "знамёна", flags: "флаги", paintings: "картины", framed: "в рамах", tapestries: "гобелены",
  trophies: "трофеи", trophy: "трофей", heads: "головы", signs: "вывески", boards: "доски", noticeboards: "доски объявлений", blackboards: "грифельные доски",
  musical: "музыкальные", instruments: "инструменты", busts: "бюсты", mannequins: "манекены", holidays: "праздники", christmas: "рождество",
  restraints: "оковы", torture: "пытки", devices: "устройства", chains: "цепи", cages: "клетки", stocks: "колодки", office: "кабинет",
  clocks: "часы", globes: "глобусы", plaques: "таблички", mail: "почта", radiators: "радиаторы", pet: "питомцы", accessories: "аксессуары",
  hangers: "вешалки", rails: "стойки", clothing: "одежда", outdoor: "на улице",
  // мелочь
  food: "еда", meats: "мясо", meat: "мясо", fish: "рыба", breads: "хлеб", bread: "хлеб", cakes: "торты", pastries: "выпечка", fruits: "фрукты",
  vegetables: "овощи", cheese: "сыр", meals: "блюда", platters: "блюда", drinks: "напитки", kitchenware: "кухонная утварь", kitchen: "кухня",
  cutlery: "столовые приборы", plates: "тарелки", bowls: "миски", cups: "чашки", mugs: "кружки", steins: "пивные кружки", pitchers: "кувшины",
  jugs: "кувшины", bottles: "бутылки", glassware: "стекло", wine: "вино", kettles: "чайники", pans: "сковороды", knives: "ножи", cauldrons: "котлы",
  dishes: "посуда", paper: "бумага", goods: "товары", books: "книги", tomes: "фолианты", scrolls: "свитки", scroll: "свиток", letters: "письма",
  maps: "карты", newspapers: "газеты", journals: "журналы", writing: "письмо", implements: "принадлежности", inkwells: "чернильницы",
  candles: "свечи", candle: "свеча", treasure: "сокровища", coins: "монеты", gems: "самоцветы", jewelry: "украшения", ingots: "слитки",
  crowns: "короны", statuettes: "статуэтки", trinkets: "безделушки", magic: "магия", magical: "магическое", items: "предметы", potions: "зелья",
  orbs: "сферы", wands: "жезлы", games: "игры", toys: "игрушки", dice: "кости", cards: "карты", playing: "игральные", dolls: "куклы", doll: "кукла",
  cloth: "ткань", cloths: "ткани", clothes: "одежда", vanity: "туалетный столик", grooming: "уход", soaps: "мыло", perfume: "духи", smoking: "курение",
  adventuring: "снаряжение", gear: "снаряжение", backpacks: "рюкзаки", rope: "верёвка", misc: "разное", baby: "детское", canes: "трости",
  umbrellas: "зонты", tools: "инструменты", keys: "ключи", bells: "колокольчики",
  // бой
  weapons: "оружие", weapon: "оружие", armor: "доспехи", swords: "мечи", axes: "топоры", bows: "луки", crossbows: "арбалеты", daggers: "кинжалы",
  spears: "копья", polearms: "древковое", shields: "щиты", maces: "булавы", firearms: "огнестрел", siege: "осадные", cannons: "пушки",
  barricades: "баррикады", targets: "мишени", dummies: "чучела", racks: "стойки", arrows: "стрелы",
  // свет
  braziers: "жаровни", campfires: "костры", firepits: "кострища", candelabras: "канделябры", chandeliers: "люстры", coals: "угли",
  firewood: "дрова", lamps: "лампы", lanterns: "фонари", pyres: "погребальные костры", torches: "факелы", sconces: "бра", interior: "внутренние",
  lights: "светильники", fireplaces: "камины", fireplace: "камин",
  // постройки и природа
  building: "здание", doors: "двери", door: "дверь", windows: "окна", window: "окно", stairs: "лестницы", ladders: "приставные лестницы",
  roof: "крыша", roofs: "крыши", floors: "полы", floor: "пол", pillars: "колонны", beams: "балки", supports: "опоры", bridges: "мосты",
  rubble: "обломки", ruins: "руины", ruined: "разрушенные", broken: "сломанные", damaged: "повреждённые", shelters: "укрытия", tents: "палатки",
  tent: "палатка", statues: "статуи", water: "вода", wells: "колодцы", fountains: "фонтаны", fences: "заборы", fence: "забор", gates: "ворота",
  mechanical: "механизмы", parts: "детали", platforms: "платформы", aesthetics: "отделка", trapdoors: "люки", manholes: "люки",
  trees: "деревья", tree: "дерево", flora: "растения", flowers: "цветы", bushes: "кусты", grass: "трава", rocks: "камни", rock: "скала",
  stones: "камни", boulders: "валуны", cliff: "утёс", cliffs: "утёсы", mushrooms: "грибы", crystals: "кристаллы", logs: "брёвна", stumps: "пни",
  vines: "лианы", roots: "корни", bones: "кости", skulls: "черепа", skeletons: "скелеты", corpses: "трупы", bodies: "тела", blood: "кровь",
  gore: "кишки", webs: "паутина", cobwebs: "паутина", spider: "паучье", fire: "огонь", smoke: "дым", lightning: "молнии", fog: "туман",
  hay: "сено", sticks: "палки", crops: "урожай", coffins: "гробы", sarcophagi: "саркофаги", tombstones: "надгробия", headstones: "надгробия",
  boats: "лодки", carts: "телеги", wagons: "повозки", alchemy: "алхимия", art: "искусство", farming: "ферма", fishing: "рыбалка",
  medical: "медицина", mining: "шахта", smithing: "кузня", tailoring: "портной", woodworking: "столярная", leatherworking: "кожевенная",
  cleaning: "уборка", cranes: "краны", toolboxes: "ящики с инструментами", wheelbarrows: "тачки", law: "стража", enforcement: "",
  traps: "ловушки", paths: "тропы", overlays: "накладки", overlay: "накладка", decals: "декали", tiles: "плитка", stone: "камень",
  wood: "дерево", wooden: "деревянные", metal: "металл", brick: "кирпич", marble: "мрамор", glass: "стекло", small: "маленькие",
  medium: "средние", large: "большие", huge: "огромные", big: "большие", filled: "заполненные", empty: "пустые", open: "открытые",
  fancy: "нарядные", old: "старые", burnt: "обгоревшие", rotten: "гнилые", dirty: "грязные",
  // цвета и материалы в вариантах
  red: "красный", blue: "синий", green: "зелёный", yellow: "жёлтый", purple: "фиолетовый", pink: "розовый", orange: "оранжевый", black: "чёрный",
  white: "белый", gray: "серый", grey: "серый", brown: "коричневый", gold: "золотой", silver: "серебряный", dark: "тёмное", light: "светлое",
  ashen: "пепельное", rusty: "ржавый", clear: "прозрачный",
  // частые слова в названиях семейств
  walnut: "орех", body: "тело", slate: "сланец", pillar: "колонна", pile: "куча", crystal: "кристалл", sandstone: "песчаник", straight: "прямой",
  leather: "кожа", humanoid: "гуманоид", tarp: "брезент", basin: "умывальник", flesh: "плоть", path: "тропа", connector: "соединение",
  brass: "латунь", fabric: "ткань", top: "сверху", fallen: "упавший", vine: "лиана", mushroom: "гриб", box: "коробка", tendril: "щупальце",
  polished: "полированный", joint: "стык", ending: "конец", case: "витрина", pattern: "узор", bloody: "окровавленный", lid: "крышка",
  break: "пролом", circle: "круг", modular: "модульный", clay: "глина", commoner: "простолюдин", plank: "доска", decoration: "украшение",
  mannequin: "манекен", bone: "кость", outfit: "наряд", tooth: "зуб", pipe: "труба", cutout: "вырез", cut: "нарезанный", pot: "горшок",
  flower: "цветок", thorny: "колючий", frame: "рама", dirt: "земля", inlay: "инкрустация", striped: "полосатый", cog: "шестерня",
  beast: "зверь", walkway: "мостки", skeleton: "скелет", side: "сбоку", wound: "рана", sign: "вывеска", statue: "статуя", plate: "тарелка",
  hair: "волосы", fountain: "фонтан", cluster: "скопление", stick: "палка", gem: "самоцвет", plaque: "табличка", standing: "стоячий",
  ripped: "рваный", end: "конец", vertical: "вертикальный", leaf: "лист", banner: "знамя", support: "опора", torment: "мучения",
  debris: "мусор", leg: "нога", soot: "сажа", rough: "грубый", patterned: "узорчатый", coffee: "кофе", nude: "обнажённый", bottle: "бутылка",
  aqueduct: "акведук", potion: "зелье", rags: "лохмотья", edge: "край", raw: "сырой", hanging: "висячий", grate: "решётка", mossy: "замшелый",
  lit: "зажжённый", post: "столб", basket: "корзина", burned: "сгоревший", sack: "мешок", bowl: "миска", ore: "руда", cocoon: "кокон",
  coal: "уголь", board: "доска", spool: "катушка", corpse: "труп", face: "лицо", wax: "воск", crate: "ящик", runner: "дорожка",
  porcelain: "фарфор", rod: "штанга", awning: "навес", rack: "стойка", boulder: "валун", head: "голова", stitched: "сшитый",
  underwear: "бельё", tarps: "брезент", coin: "монета", piece: "кусок", tiny: "крошечный", shack: "лачуга", ladder: "лестница",
  lamp: "лампа", stalagmite: "сталагмит", giant: "гигантский", rolled: "свёрнутый", egg: "яйцо", platter: "блюдо", gift: "подарок",
  arm: "рука", barrel: "бочка", painting: "картина", entrance: "вход", skull: "череп", railing: "перила", tea: "чай", beam: "балка",
  long: "длинный", thin: "тонкий", drawer: "ящик", wheel: "колесо", bedroll: "спальник", platform: "платформа", chain: "цепь",
  sarcophagus: "саркофаг", carpet: "ковёр", chimney: "дымоход", hand: "рука", wicker: "плетёный", cage: "клетка", slice: "ломтик",
  arrow: "стрела", fur: "мех", arch: "арка", amphora: "амфора", ingot: "слиток", pitcher: "кувшин", tentacle: "щупальце", moss: "мох",
  throne: "трон", folded: "сложенный", closed: "закрытый", brain: "мозг", holder: "держатель", root: "корень", emblem: "эмблема",
  bag: "сумка", headstone: "надгробие", bell: "колокол", vase: "ваза", bust: "бюст", shadow: "тень", flat: "плоский", jug: "кувшин",
  spike: "шип", bush: "куст", palm: "пальма", cup: "чашка", torn: "порванный", mug: "кружка", stool: "табурет", horse: "лошадь",
  roasted: "жареный", soap: "мыло", knife: "нож", fork: "вилка", coffin: "гроб", sword: "меч", axe: "топор", shield: "щит",
  candelabra: "канделябр", chandelier: "люстра", torch: "факел", lantern: "фонарь", brazier: "жаровня", campfire: "костёр",
  tome: "фолиант", map: "карта", letter: "письмо", key: "ключ", chainmail: "кольчуга", helmet: "шлем",
  cauldron: "котёл", anvil: "наковальня", forge: "горн", loom: "ткацкий станок", wardrobe: "гардероб", dresser: "комод",
  nightstand: "тумбочка", sofa: "диван", bath: "ванна", tub: "ванна", toilet: "туалет", sink: "раковина", bucket: "ведро",
  mat: "коврик", pelt: "шкура", hide: "шкура", statuette: "статуэтка", trinket: "безделушка",
  broom: "метла", shovel: "лопата", pickaxe: "кирка", hammer: "молот", saw: "пила", wheelbarrow: "тачка", cart: "телега", boat: "лодка"
};
// Верхние разделы FA называются целиком, а не по словам.
const FOLDERS: Record<string, string> = {
  "!Core_Settlements": "Поселения: основное", Base_Woodlands_Settlement: "Лесное поселение", Botanical_Garden_Settlement: "Ботанический сад",
  Base_Industrial_Settlement: "Индустриальное поселение", Mountain_Dwarf_Settlement: "Город дварфов", Drow_Settlement: "Город дроу",
  Ceremorph_Settlement: "Поселение церемофов", "!Wilderness": "Природа", Workplace_Equipment: "Мастерские", "!Effects": "Эффекты",
  "!Arranged_Clutter": "Готовые композиции мелочи", "!Arranged_Furniture": "Готовые композиции мебели"
};

const COLORS = new Set(["red", "blue", "green", "yellow", "purple", "violet", "pink", "orange", "black", "white", "gray", "grey", "brown", "gold", "golden",
  "silver", "teal", "cyan", "magenta", "beige", "tan", "dark", "light", "ashen", "earthy", "rusty", "clear", "dirty", "bronze", "copper", "navy", "maroon", "crimson"]);

const tokens = (name: string) => name.replace(/^[!_]+/, "").split(/[_\s-]+/).filter(Boolean);
/** Название папки по-русски: «Cupboards_and_Wardrobes» → «Буфеты и гардеробы». */
export function ruName(name: string): string {
  if (FOLDERS[name]) return FOLDERS[name];
  const words = tokens(name).map((w) => {
    const ru = RU[w.toLowerCase()];
    return ru === undefined ? w : ru;
  }).filter(Boolean);
  const text = words.join(" ") || name;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Признак варианта в имени файла: размер `2x1`, буква с цифрой `A1`, номер `01` и цвет. Остаток — имя семейства. */
function familyStem(file: string): string[] {
  return tokens(file.replace(/\.\w+$/, "")).filter((w) => {
    const l = w.toLowerCase();
    return !/^\d+(\.\d+)?x\d+(\.\d+)?$/.test(l) && !/^[a-z]\d*$/.test(l) && !/^\d+$/.test(l) && !COLORS.has(l);
  });
}

const sizeClass = (m: AssetMeta) => {
  const [w, h] = m.footprint ?? [1, 1];
  const a = Math.max(w, h);
  const b = Math.min(w, h);
  if (a >= 3) return "big";
  if (a <= 1.25) return "1x1";
  if (b <= 1.25) return "2x1";
  return "2x2";
};

// ── Разделы ────────────────────────────────────────────────────────────────
// Порядок — как ищут при обстановке комнаты. Подраздел — по папке FA, мелкие папки сведены вместе.
export const SECTIONS: { id: string; name: string }[] = [
  { id: "mine", name: "Мои" }, { id: "sets", name: "Наборы" }, { id: "furniture", name: "Мебель" }, { id: "storage", name: "Хранение" },
  { id: "rugs", name: "Ковры" }, { id: "light", name: "Свет" }, { id: "clutter", name: "Мелочь" }, { id: "decor", name: "Декор" },
  { id: "combat", name: "Оружие" }, { id: "work", name: "Мастерские" }, { id: "grim", name: "Кости и кровь" }, { id: "nature", name: "Природа" },
  { id: "build", name: "Постройки" }, { id: "vehicles", name: "Транспорт" }, { id: "effects", name: "Эффекты" }
];

const SUBS: Record<string, Record<string, string>> = {
  furniture: {
    tables: "Столы", seating: "Стулья и кресла", bedding: "Кровати", cupboards_and_wardrobes: "Шкафы", shelves: "Полки", book_stands: "Полки",
    display_cases: "Витрины", bathroom: "Ванная", mirrors: "Зеркала", altars: "Алтари", nursery: "Детская", cooking_appliances: "Кухня"
  },
  clutter: {
    food: "Еда", kitchenware: "Посуда", glassware: "Посуда", paper_goods: "Книги и бумаги", writing_implements: "Книги и бумаги",
    treasure: "Сокровища", magic_items: "Магия", clothing: "Одежда и ткань", cloth: "Одежда и ткань", games_and_toys: "Игрушки",
    baby_accessories: "Игрушки", adventuring_gear: "Снаряжение", vanity: "Туалетные мелочи", arranged_clutter: "Готовые композиции"
  },
  light: {
    candles: "Свечи", candelabras: "Свечи", chandeliers: "Люстры", torches_and_sconces: "Факелы и бра", interior_wall_lights: "Факелы и бра",
    lamps: "Лампы и фонари", lanterns: "Лампы и фонари", braziers: "Костры и жаровни", campfires_and_firepits: "Костры и жаровни",
    pyres: "Костры и жаровни", coals_and_firewood: "Костры и жаровни", wood_debris_burnt: "Костры и жаровни"
  },
  decor: {
    wall_hangings: "На стены", plaques: "На стены", signs_and_boards: "Вывески", pottery: "Вазы и горшки", restraints_and_torture: "Пытки и оковы",
    busts: "Бюсты и манекены", mannequins: "Бюсты и манекены", musical_instruments: "Музыка", holidays: "Праздники", office: "Кабинет",
    clothing_rails_and_hangers: "Вешалки", pet_accessories: "Питомцы"
  },
  storage: { arranged_storage: "Композиции", covered_storage: "Под чехлом" },
  rugs: { modular_rugs: "Модульные", mats: "Коврики", rugs: "Ковры" },
  combat: { weapons: "Оружие", armor: "Доспехи", siege_weapons: "Осадные", targets_and_dummies: "Мишени", barricades: "Баррикады" },
  grim: { coffins: "Гробы и саркофаги", sarcophagi: "Гробы и саркофаги", graves: "Могилы", tombstones: "Могилы" },
  build: {
    walls_and_curbs: "Стены", walls: "Стены", doors: "Двери и окна", windows: "Двери и окна", rubble: "Обломки", beams_and_supports: "Колонны и балки", pillars: "Колонны и балки",
    stairs: "Лестницы", ladders: "Лестницы", water_structures: "Вода", statues: "Статуи", bridges: "Мосты", shelters: "Навесы и палатки",
    mechanical_parts: "Механизмы", platforms: "Платформы", aesthetics: "Отделка"
  }
};
const NATURE: [RegExp, string][] = [
  [/tree|trunk|palm/, "Деревья"], [/mushroom|fung/, "Грибы"], [/rock|boulder|stone|cliff|stalag|crystal|pebble|ridge/, "Камни"],
  [/water|aquatic|pool|coral|lily|cattail|reed/, "Вода"], [/log|stump|stick|twig|branch|hay/, "Ветки и брёвна"],
  [/bush|plant|flora|flower|grass|vine|fern|ivy|moss|lichen|weed|crop|root|leaf|leaves|foliage/, "Растения"]
];

const norm = (s: string) => s.replace(/^[!_]+/, "").toLowerCase();

/** Раздел и подраздел по пути файла FA: ищется знакомая папка на любой глубине (у поселений дроу и дварфов своя «Мебель»). */
function sectionOf(parts: string[]): [string, string] | undefined {
  const segs = parts.map(norm);
  const at = (name: string) => segs.indexOf(name);
  const next = (i: number) => segs[i + 1] ?? "";
  const named = (cat: string, sub: string) => SUBS[cat]?.[sub] ?? (sub ? ruName(parts[segs.indexOf(sub)] ?? sub) : "Прочее");
  if (segs[0] === "horror") return ["grim", segs.some((s) => /bod|corpse|flesh|gore|blood|wound/.test(s)) ? "Тела и кровь" : "Хоррор"];
  if (at("effects") >= 0) return ["effects", ruName(parts[at("effects") + 1] ?? "Прочее")];
  if (at("burial_and_graves") >= 0) return ["grim", named("grim", next(at("burial_and_graves")))];
  // Природа раньше декора: у биомов FA своя папка Decor с камнями, кристаллами и костями.
  if (at("wilderness") >= 0 || at("natural_decor") >= 0) {
    const text = segs.join("/");
    return ["nature", NATURE.find(([re]) => re.test(text))?.[1] ?? "Прочее"];
  }
  let i = at("furniture");
  if (i >= 0) return ["furniture", SUBS.furniture[next(i)] ?? "Прочее"];
  i = at("decor");
  if (i >= 0) {
    if (next(i) === "storage") return ["storage", SUBS.storage[segs[i + 2] ?? ""] ?? ruName(parts[i + 2] ?? "Хранение")];
    if (next(i) === "rugs_and_carpets") return ["rugs", SUBS.rugs[segs[i + 2] ?? ""] ?? ruName(parts[i + 2] ?? "Ковры")];
    return ["decor", SUBS.decor[next(i)] ?? "Прочее"];
  }
  i = at("clutter");
  if (i >= 0) return ["clutter", SUBS.clutter[next(i)] ?? "Прочее"];
  i = at("lightsources");
  if (i >= 0) return ["light", SUBS.light[next(i)] ?? "Прочее"];
  i = at("combat");
  if (i >= 0) return ["combat", SUBS.combat[next(i)] ?? "Прочее"];
  i = at("workplace_equipment");
  if (i >= 0) return ["work", ruName(parts[i + 1] ?? "Прочее")];
  i = at("vehicles");
  if (i >= 0) return ["vehicles", ruName(parts[i + 1] ?? "Транспорт")];
  i = at("structures");
  if (i >= 0) {
    // Внутри «Building» — стены, двери, окна, крыши: подраздел по следующей папке.
    const sub = next(i) === "building" ? segs[i + 2] ?? "" : next(i);
    return ["build", SUBS.build[sub] ?? ruName(parts[segs.indexOf(sub)] ?? "Прочее")];
  }
  return undefined;
}

// ── Постель для кровати FA ─────────────────────────────────────────────────
const BED_BASE = /^fa-(single|double)-bed-(ashen|dark|light)-[a-z]\d?-(\d+x\d+)$/;
const BLANKET = /^fa-(single|double)-bed-([a-z]+)-blanket-([a-z]\d?)-(\d+x\d+)$/;
const PILLOW = /^fa-pillow-([a-z]+)-([a-z]\d?)-1x1$/;
// Подушки у изголовья, как в наборах bed-double и bed-single пака dark-dungeon.
const PILLOW_SPOTS: Record<string, { at: [number, number]; size: [number, number] }[]> = {
  double: [{ at: [0.2, 0.1], size: [0.8, 0.8] }, { at: [1, 0.1], size: [0.8, 0.8] }],
  single: [{ at: [0.125, 0.12], size: [0.75, 0.75] }]
};

const cache = new WeakMap<Pack, Catalog>();

export function catalogOf(pack: Pack): Catalog {
  let catalog = cache.get(pack);
  if (!catalog) { catalog = buildCatalog(pack); cache.set(pack, catalog); }
  return catalog;
}

function buildCatalog(pack: Pack): Catalog {
  const byKey = new Map<string, Family>();
  const add = (cat: string, sub: string, key: string, name: string, en: string, id: string) => {
    let f = byKey.get(key);
    if (!f) { f = { key, cat, sub, name, en, ids: [], hay: "" }; byKey.set(key, f); }
    f.ids.push(id);
  };
  const blankets = new Map<string, string>();
  const pillows = new Map<string, string>();
  for (const m of pack.assets.values()) {
    if (m.kind !== "prop" && m.kind !== "decal") continue;
    const lib = pack.libraryOf.get(m.id);
    if (!lib) {
      // Свои ассеты пака: каждый — своё семейство; эксклюзивы карт отдельным подразделом.
      add("mine", pack.exclusive.has(m.id) ? "Для карт" : "Пак", `mine|${m.id}`, m.id, m.id, m.id);
      continue;
    }
    const blanket = BLANKET.exec(m.id);
    if (blanket) { const k = `${blanket[1]}|${blanket[2]}`; if (!blankets.has(k) || m.id < blankets.get(k)!) blankets.set(k, m.id); }
    const pillow = PILLOW.exec(m.id);
    if (pillow) { if (!pillows.has(pillow[1]) || m.id < pillows.get(pillow[1])!) pillows.set(pillow[1], m.id); }
    const parts = m.file.replace(/\\/g, "/").split("/");
    const file = parts.pop()!;
    const section = sectionOf(parts);
    if (!section) continue;
    const stem = familyStem(file);
    const en = stem.join(" ") || file.replace(/\.\w+$/, "");
    add(section[0], section[1], `${lib}:${parts.join("/")}|${stem.join("_").toLowerCase()}`, ruName(stem.join("_") || file), en, m.id);
  }
  // Наборы пака (кровать с тумбочками, стол со стульями) — целиком, одной карточкой.
  for (const [id, set] of Object.entries(pack.spec.sets)) {
    const items = set.items.filter((it) => !it.asset.startsWith("#") && pack.assets.has(it.asset));
    if (!items.length) continue;
    const kit: Kit = {
      name: set.name ?? id, size: set.size as [number, number],
      items: items.map((it) => ({ slot: it.slot, asset: it.asset, at: it.at as [number, number], size: it.size as [number, number] | undefined, rot: it.rot, flip: it.flip, profile: it.profile }))
    };
    const cover = items.reduce((a, b) => (area(b) > area(a) && b.profile !== "none" ? b : a), items[0]).asset;
    const f: Family = { key: `set|${id}`, cat: "sets", sub: "Наборы пака", name: set.name ?? id, en: id, ids: [cover], hay: "", kit };
    byKey.set(f.key, f);
  }
  function area(it: { asset: string; size?: number[] }) {
    const [w, h] = it.size ?? pack.assets.get(it.asset)?.footprint ?? [1, 1];
    return w * h;
  }

  const families = [...byKey.values()];
  for (const f of families) {
    f.ids.sort();
    f.overlay = !f.kit && Boolean(compositePart(f.ids[0])?.needsUnder);
    const tagWords = new Set<string>();
    for (const id of f.ids.slice(0, 40)) for (const t of pack.assets.get(id)?.tags ?? []) tagWords.add(t);
    const words = [...f.en.toLowerCase().split(/[\s_-]+/), ...tagWords];
    const section = SECTIONS.find((s) => s.id === f.cat)?.name ?? "";
    f.hay = ` ${[...words, ...words.map((w) => RU[w] ?? ""), f.name, section, f.sub].join(" ").toLowerCase()} `.replace(/ё/g, "е");
  }
  families.sort((a, b) => a.sub.localeCompare(b.sub, "ru") || a.name.localeCompare(b.name, "ru"));

  // Не больше 10 подразделов в разделе: мелкие папки уходят в «Прочее», чтобы не дробить каталог.
  for (const s of SECTIONS) {
    const sizes = new Map<string, number>();
    for (const f of families) if (f.cat === s.id && !f.overlay) sizes.set(f.sub, (sizes.get(f.sub) ?? 0) + f.ids.length);
    const keep = new Set([...sizes].filter(([name]) => name !== "Прочее").sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name]) => name));
    for (const f of families) if (f.cat === s.id && !keep.has(f.sub)) f.sub = "Прочее";
  }
  const sections: CatalogSection[] = SECTIONS.map((s) => {
    const subs = new Map<string, number>();
    let count = 0;
    for (const f of families) {
      if (f.cat !== s.id || f.overlay) continue;
      count += f.ids.length;
      subs.set(f.sub, (subs.get(f.sub) ?? 0) + f.ids.length);
    }
    // «Прочее» — в конце, остальное по размеру.
    const list = [...subs].map(([name, n]) => ({ id: name, name, count: n })).sort((a, b) => (a.name === "Прочее" ? 1 : b.name === "Прочее" ? -1 : b.count - a.count));
    return { id: s.id, name: s.name, count, subs: list };
  }).filter((s) => s.count);
  // «Все» в разделе — подразделами в том же порядке, что и чипы: сначала крупные (стулья, столы, кровати), «Прочее» в конце.
  const subRank = new Map(sections.flatMap((s) => s.subs.map((sub, i) => [`${s.id}|${sub.id}`, i] as const)));
  families.sort((a, b) => (subRank.get(`${a.cat}|${a.sub}`) ?? 99) - (subRank.get(`${b.cat}|${b.sub}`) ?? 99) || a.name.localeCompare(b.name, "ru"));

  const passes = (id: string, q: CatalogQuery) => {
    const m = pack.assets.get(id);
    if (!m) return false;
    if (q.kind && m.kind !== q.kind) return false;
    if (q.size && sizeClass(m) !== q.size) return false;
    if (q.profile === "furniture" && (m.profile ?? "none") === "none") return false;
    if (q.profile === "passable" && (m.profile ?? "none") !== "none") return false;
    // Эксклюзив чужой карты в каталоге не показывается.
    if (pack.exclusive.has(id) && !(q.mapId && pack.exclusive.get(id)!.includes(q.mapId))) return false;
    return true;
  };

  const bedding = (baseId: string) => {
    const base = BED_BASE.exec(baseId);
    if (!base) return [];
    const type = base[1];
    const meta = pack.assets.get(baseId);
    const size = (meta?.footprint ?? [type === "double" ? 2 : 1, 2]) as [number, number];
    const colors = [...blankets.keys()].filter((k) => k.startsWith(`${type}|`)).map((k) => k.split("|")[1]).filter((c) => pillows.has(c)).sort();
    return colors.map((color) => ({
      color, name: RU[color] ?? color,
      items: [
        ...PILLOW_SPOTS[type].map((p, i) => ({ slot: `pillow-${i + 1}`, asset: pillows.get(color)!, at: p.at, size: p.size, profile: "none" })),
        { slot: "blanket", asset: blankets.get(`${type}|${color}`)!, at: [0, 0] as [number, number], size, profile: "none" }
      ]
    }));
  };

  return {
    sections,
    list(q) {
      // Русские окончания отрезаются: «кровати», «столы», «стулья», «подушки» находят «кровать», «стол», «стул», «подушка».
      const words = (q.q ?? "").toLowerCase().replace(/ё/g, "е").split(/[\s,+]+/).filter((w) => w.length >= 2)
        .map((w) => (/^[а-я]{5,}$/.test(w) ? w.replace(/[аеиоуыэюяйь]+$/, "") : w));
      const hits: { f: Family; ids: string[]; rank: number }[] = [];
      let assets = 0;
      for (const f of families) {
        if (words.length) { if ((q.cat && f.cat !== q.cat) || (q.sub && f.sub !== q.sub)) continue; }
        else if (f.cat !== q.cat || f.overlay || (q.sub && f.sub !== q.sub)) continue;
        if (words.length && !words.every((w) => f.hay.includes(w))) continue;
        const ids = f.kit ? f.ids : f.ids.filter((id) => passes(id, q));
        if (!ids.length) continue;
        assets += ids.length;
        // Совпадение в названии важнее совпадения в разделе и тегах; мебель — раньше мелочи с тем же словом.
        const name = ` ${f.name} ${f.en}`.toLowerCase().replace(/ё/g, "е");
        const rank = words.reduce((r, w) => r + (name.startsWith(` ${w}`) ? 4 : name.includes(` ${w}`) ? 2 : name.includes(w) ? 1 : 0), 0)
          + (f.kit || BED_BASE.test(f.ids[0]) ? 2 : 0) - (f.overlay ? 3 : 0);
        hits.push({ f, ids, rank });
      }
      if (words.length) hits.sort((a, b) => b.rank - a.rank || b.ids.length - a.ids.length);
      const offset = Math.max(0, q.offset ?? 0);
      const limit = Math.min(300, Math.max(1, q.limit ?? 120));
      return {
        total: hits.length, assets,
        items: hits.slice(offset, offset + limit).map(({ f, ids }) => ({
          key: f.key, name: f.name, en: f.en, count: f.kit ? f.kit.items.length : ids.length, cover: ids[0],
          ...(f.kit ? { kit: f.kit } : {}), ...(BED_BASE.test(ids[0]) ? { bedding: true } : {})
        }))
      };
    },
    family(key, q = {}) {
      const f = byKey.get(key);
      if (!f) return [];
      return f.kit ? f.ids : f.ids.filter((id) => passes(id, q));
    },
    bedding
  };
}
