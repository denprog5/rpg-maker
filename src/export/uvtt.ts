// Экспорт Universal VTT (.dd2vtt). Формат проще сцены Foundry: здесь нет профилей стен,
// замков и анимации. Низкая мебель не экспортируется, иначе импортёр превратит её в сплошные стены.
import { mergeEdges } from "../geometry/grid.ts";
import type { EdgeInfo, ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";

export function exportUvtt(map: ResolvedMap, level: ResolvedLevel, imageBase64: string) {
  const point = ([x, y]: readonly number[]) => ({ x: round(x), y: round(y) });
  const solid = [...level.edges.values()].filter((e) => e.kind === "wall" && (e.profile === "solid" || e.profile === "limited"));
  const segments = mergeEdges(solid.map((e) => e.key), (key) => level.edges.get(key)!, (e: EdgeInfo) => e.profile);
  const objects = level.props
    .filter((p) => p.profile === "solid")
    .map((p) => [...p.poly, p.poly[0]].map(point));
  const portals = level.openings
    .filter((o) => o.spec.kind === "door" || o.spec.kind === "secret" || o.spec.kind === "window")
    .map((o) => ({
      position: point([(o.a[0] + o.b[0]) / 2, (o.a[1] + o.b[1]) / 2]),
      bounds: [point(o.a), point(o.b)],
      rotation: o.o === "h" ? 0 : Math.PI / 2,
      closed: o.spec.kind !== "window",
      freestanding: false
    }));
  const lights = level.lights.map((l) => ({
    position: point(l.at),
    range: l.config.dim,
    // dd-import переводит intensity в alpha как 0,05 × intensity: сохраняем яркость Foundry.
    intensity: round(l.config.alpha / 0.05),
    color: "ff" + l.config.color.slice(1),
    shadows: true
  }));
  return {
    format: 0.3,
    software: "rpg-maker",
    creator: "rpg-maker",
    resolution: {
      map_origin: { x: 0, y: 0 },
      map_size: { x: map.cols, y: map.rows },
      pixels_per_grid: map.cell
    },
    line_of_sight: segments.map((s) => [point(s.a), point(s.b)]),
    objects_line_of_sight: objects,
    portals,
    environment: { baked_lighting: true, ambient_light: "ffffffff" },
    lights,
    image: imageBase64
  };
}

const round = (v: number) => Math.round(v * 1000) / 1000;
