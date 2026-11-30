// Каталог готовых ловушек: что срабатывает, откуда летит и что видно. Пресет заполняет поля ловушки, которых нет в map.yaml;
// всё заданное явно остаётся. Тот же каталог показывает редактор (карточки инструмента «Ловушка»).

export type TrapAreaKind = "plate" | "burst" | "line";

export interface TrapPreset {
  id: string;
  name: string;
  /** Значок карточки в редакторе. */
  icon: string;
  /** Одна строка под названием: что делает. */
  hint: string;
  save?: { ability: "str" | "dex" | "con" | "int" | "wis" | "cha"; dc: number };
  attack?: { bonus: number };
  damage?: string;
  half?: boolean;
  status?: string[];
  /** Отталкивает на столько клеток от источника при проваленном спасброске. */
  push?: number;
  /** Заклинание dnd5e (идентификатор в компендиуме spells24): мост берёт из него значок и описание. */
  spell?: string;
  /** Нужен ли источник — статуя, отверстие в стене, сопло: need — эффект летит из него. */
  source: "need" | "none";
  /** Зона поражения по умолчанию: плитка, квадрат size × size вокруг плитки, линия от источника через плитку. */
  area: { kind: TrapAreaKind; size?: number; width?: number };
  /** Эффекты JB2A: bolt летит из источника в цель, beam тянется лучом через зону, burst — в зоне. Берётся первый найденный. */
  fx: { bolt?: string[]; beam?: string[]; burst?: string[] };
  detect: number;
  disarmDc: number;
}

export const TRAP_PRESETS: TrapPreset[] = [
  {
    id: "arrow", name: "Стрела", icon: "🏹", hint: "Атака +6 из стены или статуи, 1d10 колющего",
    attack: { bonus: 6 }, damage: "1d10 piercing", source: "need", area: { kind: "plate" },
    fx: { bolt: ["jb2a.arrow.physical.white", "jb2a.arrow.physical.blue"] }, detect: 13, disarmDc: 13
  },
  {
    id: "dart", name: "Ядовитый дротик", icon: "🎯", hint: "Атака +8, яд и отравление",
    attack: { bonus: 8 }, damage: "1d4 piercing, 2d6 poison", status: ["poisoned"], source: "need", area: { kind: "plate" },
    fx: { bolt: ["jb2a.arrow.poison.green", "jb2a.arrow.physical.white"] }, detect: 15, disarmDc: 15
  },
  {
    id: "fireball", name: "Огненный шар", icon: "🔥", hint: "Шар из статуи, взрыв: Лов 15, 8d6 огня",
    save: { ability: "dex", dc: 15 }, damage: "8d6 fire", half: true, spell: "fireball", source: "need", area: { kind: "burst", size: 4 },
    fx: { bolt: ["jb2a.fireball.beam.orange", "jb2a.fire_bolt.orange"], burst: ["jb2a.fireball.explosion.orange", "jb2a.explosion.01.orange"] },
    detect: 15, disarmDc: 15
  },
  {
    id: "lightning", name: "Молния", icon: "⚡", hint: "Разряд по линии: Лов 15, 8d6 электричества",
    save: { ability: "dex", dc: 15 }, damage: "8d6 lightning", half: true, spell: "lightning-bolt", source: "need", area: { kind: "line", size: 12, width: 1 },
    fx: { beam: ["jb2a.lightning_bolt.wide.blue", "jb2a.lightning_bolt.narrow.blue"] }, detect: 15, disarmDc: 15
  },
  {
    id: "gust", name: "Порыв ветра", icon: "💨", hint: "Сдувает на 3 клетки: Сил 13",
    save: { ability: "str", dc: 13 }, push: 3, spell: "gust-of-wind", source: "need", area: { kind: "line", size: 8, width: 2 },
    fx: { beam: ["jb2a.gust_of_wind.default", "jb2a.gust_of_wind.veryfast"] }, detect: 12, disarmDc: 12
  },
  {
    id: "flame", name: "Струя пламени", icon: "🌋", hint: "Огонь из сопла на 3 клетки: Лов 13, 3d6",
    save: { ability: "dex", dc: 13 }, damage: "3d6 fire", half: true, spell: "burning-hands", source: "need", area: { kind: "line", size: 3, width: 3 },
    fx: { beam: ["jb2a.burning_hands.01.orange", "jb2a.fire_jet"] }, detect: 13, disarmDc: 13
  },
  {
    id: "rocks", name: "Камнепад", icon: "🪨", hint: "С потолка: Лов 14, 4d10 дробящего, сбивает с ног",
    save: { ability: "dex", dc: 14 }, damage: "4d10 bludgeoning", half: true, status: ["prone"], source: "none", area: { kind: "burst", size: 2 },
    fx: { burst: ["jb2a.falling_rocks.top.1x1.grey", "jb2a.impact"] }, detect: 14, disarmDc: 14
  },
  {
    id: "pit", name: "Яма с кольями", icon: "🕳️", hint: "Лов 13 или 2d10 колющего и ничком",
    save: { ability: "dex", dc: 13 }, damage: "2d10 piercing", half: false, status: ["prone"], source: "none", area: { kind: "plate" },
    fx: { burst: ["jb2a.spike_trap", "jb2a.impact"] }, detect: 13, disarmDc: 13
  },
  {
    id: "net", name: "Сеть", icon: "🕸️", hint: "Падает сверху: Лов 13 или опутан",
    save: { ability: "dex", dc: 13 }, status: ["restrained"], source: "none", area: { kind: "burst", size: 3 },
    fx: { burst: ["jb2a.web.02", "jb2a.web.01"] }, detect: 12, disarmDc: 12
  },
  {
    id: "gas", name: "Ядовитый газ", icon: "☠️", hint: "Облако: Тел 13, 2d8 яда, отравлен",
    save: { ability: "con", dc: 13 }, damage: "2d8 poison", half: true, status: ["poisoned"], source: "none", area: { kind: "burst", size: 3 },
    fx: { burst: ["jb2a.fog_cloud", "jb2a.smoke"] }, detect: 13, disarmDc: 13
  }
];

export const TRAP_PRESET_IDS = TRAP_PRESETS.map((p) => p.id) as [string, ...string[]];
export const trapPreset = (id?: string) => TRAP_PRESETS.find((p) => p.id === id);

/** Поля пресета, которых нет в ловушке. Атака и спасбросок взаимоисключают: заданное явно побеждает пресет. */
export function applyTrapPreset(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const t = raw as Record<string, unknown>;
  const p = trapPreset(t.preset as string | undefined);
  if (!p) return raw;
  const out: Record<string, unknown> = { ...t };
  const mine = t.save !== undefined || t.attack !== undefined;
  if (!mine) {
    if (p.save) out.save = { ...p.save };
    if (p.attack) out.attack = { ...p.attack };
  }
  for (const key of ["damage", "half", "status", "push", "spell", "detect", "disarmDc"] as const) {
    if (out[key] === undefined && p[key] !== undefined) out[key] = structuredClone(p[key]);
  }
  return out;
}

type Rect = [number, number, number, number];
type Pt = [number, number];

/**
 * Зона поражения по умолчанию в клетках. Плитка — сама плитка; burst — квадрат size × size с центром на плитке;
 * line — полоса шириной width от источника через центр плитки длиной size (без источника — от плитки вправо).
 */
export function presetArea(preset: TrapPreset | undefined, plate: Rect, source?: Pt): Rect {
  const [x, y, w, h] = plate;
  const cx = x + w / 2, cy = y + h / 2;
  const kind = preset?.area.kind ?? "plate";
  if (kind === "burst") {
    const s = Math.max(preset?.area.size ?? 3, w, h);
    return [Math.round(cx - s / 2), Math.round(cy - s / 2), s, s];
  }
  if (kind === "line") {
    const len = preset?.area.size ?? 6;
    const wd = preset?.area.width ?? 1;
    const [sx, sy] = source ?? [x - 0.5, cy];
    const horizontal = Math.abs(cx - sx) >= Math.abs(cy - sy);
    if (horizontal) {
      const dir = cx >= sx ? 1 : -1;
      const start = dir > 0 ? Math.floor(sx) + 1 : Math.ceil(sx) - 1 - len;
      return [start, Math.round(cy - wd / 2), len, wd];
    }
    const dir = cy >= sy ? 1 : -1;
    const start = dir > 0 ? Math.floor(sy) + 1 : Math.ceil(sy) - 1 - len;
    return [Math.round(cx - wd / 2), start, wd, len];
  }
  return [x, y, w, h];
}
