// Типы помещений: пол, название и набор мебели для автоматической расстановки.
// Пак может переопределить и дополнить их в pack.yaml (themes:), в том числе через теги библиотек: asset: "#table".
import type { Pack } from "../library/pack.ts";

export interface FurnitureRule {
  /** id ассета или "#тег". */
  asset: string;
  /** Сколько штук пробовать поставить: [мин, макс]. */
  count: [number, number];
  /** wall — вдоль стены длинной стороной, center — в глубине комнаты, corner — в углу. */
  place: "wall" | "center" | "corner";
}

export interface Theme {
  id: string;
  names: string[];
  floor: string;
  light: string;
  furniture: FurnitureRule[];
  scatter: string[];
}

export const THEMES: Record<string, Theme> = {
  crypt: {
    id: "crypt", names: ["Склеп", "Усыпальница", "Костница"], floor: "slate", light: "candle",
    furniture: [
      { asset: "sarcophagus", count: [2, 4], place: "wall" },
      { asset: "sarcophagus-open", count: [0, 1], place: "center" },
      { asset: "crypt-plinth", count: [0, 1], place: "center" },
      { asset: "candelabra", count: [1, 3], place: "corner" }
    ],
    scatter: ["decal-bones", "decal-wax", "decal-cracks"]
  },
  tavern: {
    id: "tavern", names: ["Таверна", "Пивной зал", "Харчевня"], floor: "oak", light: "lamp",
    furniture: [
      { asset: "bar-counter", count: [1, 1], place: "wall" },
      { asset: "table-round", count: [1, 3], place: "center" },
      { asset: "barrel", count: [2, 4], place: "corner" },
      { asset: "cask-rack", count: [0, 1], place: "wall" },
      { asset: "bench", count: [0, 2], place: "wall" },
      { asset: "rug", count: [0, 1], place: "center" }
    ],
    scatter: ["decal-straw", "decal-papers"]
  },
  library: {
    id: "library", names: ["Библиотека", "Архив", "Скрипторий"], floor: "bluestone", light: "cold",
    furniture: [
      { asset: "bookshelf", count: [2, 4], place: "wall" },
      { asset: "archive-cabinet", count: [1, 2], place: "wall" },
      { asset: "desk", count: [1, 2], place: "center" },
      { asset: "chair", count: [0, 2], place: "center" }
    ],
    scatter: ["decal-papers", "decal-cracks"]
  },
  temple: {
    id: "temple", names: ["Святилище", "Часовня", "Зал статуй"], floor: "limestone", light: "brazier",
    furniture: [
      { asset: "altar", count: [1, 1], place: "wall" },
      { asset: "statue", count: [1, 2], place: "corner" },
      { asset: "pillar", count: [2, 4], place: "center" },
      { asset: "brazier", count: [1, 2], place: "center" }
    ],
    scatter: ["decal-cracks", "decal-wax"]
  },
  storage: {
    id: "storage", names: ["Кладовая", "Склад", "Погреб"], floor: "dirt", light: "torch",
    furniture: [
      { asset: "crate", count: [2, 5], place: "corner" },
      { asset: "crate-stack", count: [1, 2], place: "corner" },
      { asset: "sack-pile", count: [1, 2], place: "wall" },
      { asset: "barrel", count: [1, 3], place: "wall" }
    ],
    scatter: ["decal-straw", "decal-debris"]
  },
  guard: {
    id: "guard", names: ["Караульная", "Казарма", "Оружейная"], floor: "cobble", light: "torch",
    furniture: [
      { asset: "weapon-rack", count: [1, 2], place: "wall" },
      { asset: "bed", count: [1, 3], place: "wall" },
      { asset: "table-long", count: [1, 1], place: "center" },
      { asset: "chest", count: [1, 2], place: "corner" }
    ],
    scatter: ["decal-debris", "decal-papers"]
  },
  cave: {
    id: "cave", names: ["Пещера", "Грот"], floor: "dirt", light: "torch",
    furniture: [
      { asset: "boulder", count: [3, 8], place: "wall" },
      { asset: "stalagmites", count: [3, 8], place: "wall" },
      { asset: "rubble", count: [1, 3], place: "wall" }
    ],
    scatter: ["decal-debris", "decal-moss", "decal-puddle"]
  }
};

export const ROOM_THEMES = ["crypt", "tavern", "library", "temple", "storage", "guard"];

export function themesFor(pack?: Pack): Record<string, Theme> {
  if (!pack || !Object.keys(pack.spec.themes).length) return THEMES;
  const own = Object.fromEntries(Object.entries(pack.spec.themes).map(([id, t]) => [id, { id, names: t.names, floor: t.floor, light: t.light ?? "torch", furniture: t.furniture, scatter: t.scatter }]));
  return { ...THEMES, ...own };
}

/** Тип по явному полю, затем по материалу пола. */
export function themeOf(area: { theme?: string; floor: string; kind?: string }, pack?: Pack): Theme | undefined {
  const themes = themesFor(pack);
  if (area.theme && themes[area.theme]) return themes[area.theme];
  if (area.kind && area.kind !== "room") return undefined;
  return Object.values(themes).find((t) => t.floor === area.floor && t.id !== "cave");
}
