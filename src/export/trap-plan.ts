// Раскладка ловушки по карте: плитка-триггер, зона поражения, источник и эффекты JB2A. Общая для родных зон DAS и
// запасных скриптов ядра, чтобы обе дороги стреляли из одной точки по одной зоне.
import type { ResolvedLevel } from "../spec/resolve.ts";
import type { TrapSpec } from "../spec/schema.ts";
import { presetArea, trapPreset } from "../spec/trap-presets.ts";

type Rect = [number, number, number, number];
type Pt = [number, number];

export interface TrapFx { bolt: string[]; beam: string[]; burst: string[] }

export interface TrapPlan {
  plate: Rect;
  area: Rect;
  /** Зона поражения не совпадает с плиткой: в Foundry это два региона. */
  separate: boolean;
  /** Точка источника в клетках и его рамка (предмет или клетка точки). */
  source?: { at: Pt; box: Rect; prop?: string };
  fx: TrapFx;
}

/** Эффекты по типу урона для ловушек без пресета: играются в зоне. */
const BY_DAMAGE: Record<string, string[]> = {
  fire: ["jb2a.fire_jet", "jb2a.flames", "jb2a.explosion"],
  lightning: ["jb2a.lightning_strike", "jb2a.static_electricity"],
  thunder: ["jb2a.thunderwave", "jb2a.explosion"],
  cold: ["jb2a.ice_spikes", "jb2a.impact"],
  necrotic: ["jb2a.toll_the_dead", "jb2a.impact"],
  radiant: ["jb2a.sacred_flame", "jb2a.impact"],
  poison: ["jb2a.smoke", "jb2a.liquid"],
  acid: ["jb2a.liquid", "jb2a.smoke"],
  bludgeoning: ["jb2a.falling_rocks", "jb2a.impact"],
  force: ["jb2a.explosion", "jb2a.impact"]
};

const firstType = (damage?: string) => damage?.split(",")[0]?.trim().split(/\s+/)[1] ?? "";

export function trapFx(trap: TrapSpec): TrapFx {
  if (trap.fx === "none") return { bolt: [], beam: [], burst: [] };
  if (trap.fx) return { bolt: [], beam: [], burst: [trap.fx] };
  const p = trapPreset(trap.preset)?.fx;
  if (p) return { bolt: p.bolt ?? [], beam: p.beam ?? [], burst: p.burst ?? [] };
  return { bolt: [], beam: [], burst: [...(BY_DAMAGE[firstType(trap.damage)] ?? []), "jb2a.impact"] };
}

export function trapSource(level: ResolvedLevel, trap: TrapSpec): TrapPlan["source"] {
  if (trap.source === undefined) return undefined;
  if (typeof trap.source === "string") {
    const prop = level.props.find((p) => p.id === trap.source);
    return prop ? { at: [prop.center[0], prop.center[1]], box: prop.box, prop: prop.id } : undefined;
  }
  const [x, y] = trap.source;
  return { at: [x, y], box: [Math.floor(x), Math.floor(y), 1, 1] };
}

export function trapPlan(level: ResolvedLevel, trap: TrapSpec): TrapPlan {
  const source = trapSource(level, trap);
  const area = trap.area ?? presetArea(trapPreset(trap.preset), trap.rect, source?.at);
  const separate = area.some((v, i) => v !== trap.rect[i]);
  return { plate: trap.rect, area, separate, source, fx: trapFx(trap) };
}
