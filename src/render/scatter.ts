// Детерминированная раскладка мелочи по правилам scatter: декали по полу, предметы вдоль стен, паутина в углах.
// Ничего не ставится на маршрут, в проёмы и на мебель; предметы-мелочь не дают коллизий.
import { edgeKey, hashString, parseEdge, rng } from "../geometry/grid.ts";
import { expandAssetRef, lookupAsset } from "../library/pack.ts";
import type { ResolvedDecal, ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";

/** Стороны клетки со сплошной стеной: верх, право, низ, лево. */
export function wallSides(level: ResolvedLevel, x: number, y: number): [boolean, boolean, boolean, boolean] {
  const isWall = (key: string) => {
    const e = level.edges.get(key);
    return Boolean(e && (e.kind === "wall" || e.kind === "window") && e.profile !== "none");
  };
  return [isWall(edgeKey("h", x, y)), isWall(edgeKey("v", x + 1, y)), isWall(edgeKey("h", x, y + 1)), isWall(edgeKey("v", x, y))];
}

/** Клетки, куда мелочь ставить нельзя: у проёмов, на входе и выходе, под мебелью (кроме больших ковров). */
export function clutterMask(level: ResolvedLevel): Uint8Array {
  const { cols, rows } = level;
  const mask = new Uint8Array(cols * rows);
  const mark = (x: number, y: number) => { if (x >= 0 && y >= 0 && x < cols && y < rows) mask[y * cols + x] = 1; };
  const keys = [...level.openings.flatMap((o) => o.edges), ...level.entrance, ...level.exit];
  for (const key of keys) {
    const { o, x, y } = parseEdge(key);
    for (let k = -1; k <= 1; k++) {
      if (o === "h") { mark(x + k, y - 1); mark(x + k, y); } else { mark(x - 1, y + k); mark(x, y + k); }
    }
  }
  for (const p of level.props) {
    const [bx, by, bw, bh] = p.box;
    if (p.profile === "none" && bw * bh >= 3) continue;
    for (let y = Math.floor(by); y < Math.ceil(by + bh); y++) for (let x = Math.floor(bx); x < Math.ceil(bx + bw); x++) {
      // Клетка занята, если рамка предмета накрывает её центр или большую часть.
      const ox = Math.min(x + 1, bx + bw) - Math.max(x, bx);
      const oy = Math.min(y + 1, by + bh) - Math.max(y, by);
      if (ox * oy >= 0.3) mark(x, y);
    }
  }
  return mask;
}

const ALIGN_ROT = [0, 90, 180, 270] as const;

export function expandScatter(map: ResolvedMap, level: ResolvedLevel, lane?: Set<number>): ResolvedDecal[] {
  const out: ResolvedDecal[] = [];
  const { cols, rows, areaAt, blocked } = level;
  const busy = clutterMask(level);
  level.spec.scatter.forEach((rule, ri) => {
    const random = rng(hashString(`${map.spec.id}:${level.id}:${ri}`) ^ rule.seed);
    const maxSize = rule.maxSize ?? (rule.place === "floor" ? undefined : 1.2);
    const pool = [...new Set(rule.assets.flatMap((ref) => expandAssetRef(map.pack, ref, undefined, map.spec.id)))].filter((id) => {
      const meta = lookupAsset(map.pack, id);
      return meta && (!maxSize || Math.max(...(meta.footprint ?? [1, 1])) <= maxSize);
    });
    if (!pool.length) return;
    const asProps = rule.layer === "props";
    const scale = rule.scale ?? (asProps ? [0.85, 1.05] : [0.6, 1.2]);
    const opacity = rule.opacity ?? (asProps ? [1, 1] : [0.55, 0.9]);
    const allowed = rule.areas ? new Set(rule.areas.map((id) => level.spec.areas.findIndex((a) => a.id === id))) : undefined;
    const candidates: { c: number; w: number; sides: [boolean, boolean, boolean, boolean] }[] = [];
    let total = 0;
    for (let c = 0; c < cols * rows; c++) {
      const a = areaAt[c];
      if (a < 0 || blocked[c]) continue;
      if (allowed && !allowed.has(a)) continue;
      if (rule.avoidRoute && lane?.has(c)) continue;
      if ((asProps || rule.place !== "floor") && busy[c]) continue;
      const x = c % cols;
      const y = Math.floor(c / cols);
      const sides = wallSides(level, x, y);
      const walls = sides.filter(Boolean).length;
      if (rule.place === "wall" && !walls) continue;
      if (rule.place === "corner" && !sides.some((s, i) => s && sides[(i + 1) % 4])) continue;
      const w = rule.place === "floor" ? 1 - rule.nearWalls + rule.nearWalls * (walls ? 1 : 0.08) : 1;
      candidates.push({ c, w, sides });
      total += w;
    }
    if (!candidates.length) return;
    let count = Math.round(rule.density * candidates.length);
    if (rule.max) count = Math.min(count, rule.max);
    const centers: [number, number][] = [];
    const usedCells = new Set<number>();
    for (let i = 0, tries = 0; i < count && tries < count * 6; tries++) {
      let pick = random() * total;
      let chosen = candidates[candidates.length - 1];
      for (const cand of candidates) { pick -= cand.w; if (pick <= 0) { chosen = cand; break; } }
      // Вдоль стен и в углах — не больше одной штуки на клетку.
      if (rule.place !== "floor" && usedCells.has(chosen.c)) continue;
      const asset = pool[Math.floor(random() * pool.length)];
      const meta = lookupAsset(map.pack, asset);
      const base = meta?.footprint ?? [1, 1];
      const s = scale[0] + random() * (scale[1] - scale[0]);
      const size: [number, number] = [base[0] * s, base[1] * s];
      const cx = chosen.c % cols;
      const cy = Math.floor(chosen.c / cols);
      let center: [number, number];
      let rot: number;
      if (rule.place === "wall") {
        const walls = chosen.sides.flatMap((on, k) => (on ? [k] : []));
        const side = walls[Math.floor(random() * walls.length)];
        const depth = 0.04 + size[1] / 2;
        const slack = Math.max(0, 1 - size[0]);
        const along = 0.5 + (random() - 0.5) * slack;
        center = [
          [cx + along, cx + 1 - depth, cx + along, cx + depth][side],
          [cy + depth, cy + along, cy + 1 - depth, cy + along][side]
        ];
        rot = rule.rotate === "random" ? Math.floor(random() * 360) : rule.rotate === "none" ? 0 : ALIGN_ROT[side];
      } else if (rule.place === "corner") {
        // Углы клетки, где сходятся две стены: 0 — верх-лево, 1 — верх-право, 2 — низ-право, 3 — низ-лево.
        const corners = [0, 1, 2, 3].filter((k) => chosen.sides[(k + 3) % 4] && chosen.sides[k]);
        const k = corners[Math.floor(random() * corners.length)];
        const turned = k % 2 === 1;
        const [hw, hh] = turned ? [size[1] / 2, size[0] / 2] : [size[0] / 2, size[1] / 2];
        center = [k === 0 || k === 3 ? cx + hw : cx + 1 - hw, k < 2 ? cy + hh : cy + 1 - hh];
        rot = rule.rotate === "none" ? 0 : rule.rotate === "random" ? Math.floor(random() * 360) : ALIGN_ROT[k];
      } else {
        center = [cx + 0.25 + random() * 0.5, cy + 0.25 + random() * 0.5];
        rot = rule.rotate === "none" ? 0 : rule.rotate === "align" ? ALIGN_ROT[Math.floor(random() * 4)] : Math.floor(random() * 360);
      }
      if (rule.spacing && centers.some(([px, py]) => Math.hypot(px - center[0], py - center[1]) < rule.spacing)) continue;
      centers.push(center);
      usedCells.add(chosen.c);
      i++;
      out.push({
        asset, meta, at: [center[0] - size[0] / 2, center[1] - size[1] / 2], size, rot,
        opacity: opacity[0] + random() * (opacity[1] - opacity[0]),
        layer: asProps ? "props" : "floor"
      });
    }
  });
  return out;
}
