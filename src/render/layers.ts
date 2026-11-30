// Порядок слоёв предметов: одинаковый у рендерера фона и у веб-редактора.
import { compositePart } from "../library/composite.ts";
import type { ResolvedProp } from "../spec/resolve.ts";

/** 0 — ковры и проходимое на полу, 1 — мебель, 2 — проходимое, лежащее на мебели (мелочь на столе, подушки и одеяло на кровати). */
export type PropLayer = 0 | 1 | 2;

const RUG_WORDS = ["rug", "carpet", "mat", "pelt", "fur", "hide", "runner"];

/** Ковёр, шкура, дорожка: лежит на полу, даже если центром попал под мебель. */
export function rugLike(p: ResolvedProp): boolean {
  if (p.profile !== "none") return false;
  if (p.box[2] * p.box[3] >= 2) return true;
  const words = p.spec.asset.split("-");
  return RUG_WORDS.some((t) => p.meta?.tags.includes(t) || words.includes(t));
}

export function propLayers(props: ResolvedProp[]): PropLayer[] {
  const hard = props.filter((p) => p.profile !== "none");
  const area = (p: ResolvedProp) => p.box[2] * p.box[3];
  // Накладка составной мебели (одеяло на кровати) того же размера, что основа, тоже лежит на ней.
  const overlay = (p: ResolvedProp) => !!compositePart(String(p.meta?.source?.alias ?? p.spec.asset))?.needsUnder;
  // Ковёр под столом больше стола и лежит на полу, а не на нём. Вещь того же размера, что подставка
  // (маска на постаменте), лежит на ней.
  const fits = (p: ResolvedProp, h: ResolvedProp) =>
    area(p) < area(h) || ((overlay(p) || !rugLike(p)) && area(p) <= area(h) + 1e-6);
  const onFurniture = (p: ResolvedProp) => hard.some((h) => fits(p, h)
    && p.center[0] > h.box[0] && p.center[0] < h.box[0] + h.box[2] && p.center[1] > h.box[1] && p.center[1] < h.box[1] + h.box[3]);
  return props.map((p) => (p.profile !== "none" ? 1 : onFurniture(p) ? 2 : 0));
}
