// Составная мебель: предметы, которые в наборе нарисованы отдельными слоями и читаются только вместе.
// Кровать Forgotten Adventures — это каркас с матрасом, подушки и одеяло-накладка; решётка кровати — под матрас.
// Основа без накладок выглядит голым матрасом, накладка без основы — обрывком (так одеяло стояло вместо кровати).
// Ставить такие предметы комплектом: наборы пака (sets) уже собраны слоями, правило D8 ловит неполные.

/** Слой составного предмета и что ему нужно рядом. */
export interface CompositePart {
  /** Что это, для сообщений и списков. */
  role: string;
  test: RegExp;
  /** Что должно лежать на нём: центр накладки внутри рамки этого предмета. */
  needsOn?: { what: string; test: RegExp; hint: string }[];
  /** На чём он должен лежать: его центр внутри рамки основы. */
  needsUnder?: { what: string; test: RegExp; hint: string }[];
}

const BED_BASE = /^fa-(single|double)-bed-(ashen|dark|light)-[a-z]\d?-\d+x\d+$/;
const BLANKET = /^fa-(single|double)-bed-[a-z]+-blanket-/;
const FRAME = /^fa-(single|double)-bed-frame-/;
const HEADBOARD = /^fa-(single|double)-bed-headboards?-/;
const MATTRESS = /^fa-(single-|metal-)?bed-mattress-/;
const PILLOW = /(^|-)pillow(-|$)/;
const BED_UNDER = new RegExp(`${BED_BASE.source}|${FRAME.source}|${MATTRESS.source}`);

export const COMPOSITE_PARTS: CompositePart[] = [
  {
    role: "кровать без постели (каркас с матрасом)", test: BED_BASE,
    needsOn: [
      { what: "одеяло", test: BLANKET, hint: "одеяло того же размера: fa-double-bed-<цвет>-blanket-… или fa-single-bed-<цвет>-blanket-…" },
      { what: "подушка", test: PILLOW, hint: "подушки у изголовья: fa-pillow-<цвет>-…, около 0,8 клетки" }
    ]
  },
  { role: "одеяло-накладка", test: BLANKET, needsUnder: [{ what: "кровать", test: BED_UNDER, hint: "кровать того же размера: fa-double-bed-dark-a-2x2 или fa-single-bed-dark-a-1x2" }] },
  { role: "решётка кровати", test: FRAME, needsOn: [{ what: "матрас", test: MATTRESS, hint: "матрас того же размера: fa-bed-mattress-…" }] },
  { role: "спинки кровати", test: HEADBOARD, needsUnder: [{ what: "решётка кровати", test: FRAME, hint: "решётка того же размера: fa-double-bed-frame-…" }] }
];

/** Слой составного предмета по id ассета (для псевдонимов пака — id библиотечного ассета). */
export const compositePart = (assetId: string) => COMPOSITE_PARTS.find((c) => c.test.test(assetId));

/** Короткая пометка для списков ассетов: «составная: …, нужны …». */
export function compositeNote(assetId: string): string | undefined {
  const c = compositePart(assetId);
  if (!c) return undefined;
  const needs = [...(c.needsOn ?? []).map((n) => `сверху ${n.what}`), ...(c.needsUnder ?? []).map((n) => `под ним ${n.what}`)];
  return `составная: ${c.role}; нужно ${needs.join(", ")}`;
}
