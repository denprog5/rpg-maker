// Текстовый план комнат: ASCII-сетка с буквами предметов, стенами и проёмами и легенда с тем,
// где стоит каждый предмет, — чтобы разбирать расстановку по коду и данным, без картинок.
import { parseEdge } from "../geometry/grid.ts";
import { COVER_LABEL, type ResolvedArea, type ResolvedLevel, type ResolvedMap, type ResolvedProp } from "../spec/resolve.ts";
import type { Issue } from "../validate/issues.ts";
import type { LaneResult } from "../validate/validate.ts";

type Side = "С" | "В" | "Ю" | "З";
type Pt = [number, number];

export interface PropFacts {
  key: string;
  id: string;
  asset: string;
  label?: string;
  kind: string;
  box: [number, number, number, number];
  rot: number;
  profile: string;
  rug: boolean;
  walls: Side[];
  facing?: Side;
  facesProp?: string;
  on?: string;
  group?: string;
  touches: string[];
  /** Укрытие в бою (½, ¾, полное) и трудная местность — такие предметы в боевых комнатах стоят отдельно намеренно. */
  cover?: string;
  difficult?: boolean;
}

export interface RoomFacts {
  id: string;
  name: string;
  level: string;
  bbox: [number, number, number, number];
  cells: number;
  openings: { id: string; kind: string; side: Side | "?"; span: string; to?: string }[];
  grid: string[];
  props: PropFacts[];
  issues: Issue[];
}

// Теги, которые не говорят, что это за предмет: материалы, цвета, профили, служебные.
const NOISE = new Set([
  "prop", "decal", "none", "low", "solid", "limited", "window", "furniture", "wood", "dark", "light", "ashen", "walnut", "metal", "stone",
  "fabric", "cloth", "leather", "rusty", "gray", "black", "white", "red", "blue", "green", "purple", "yellow", "orange", "brown", "beige",
  "tan", "navy", "olive", "gold", "brass", "filled", "empty", "fancy", "large", "small", "medium", "pattern", "patterned", "striped",
  "a", "b", "c", "clutter", "interior", "decor", "structure", "polished", "wrought", "volcanic", "slate", "sandstone", "redrock", "earthy"
]);
const SIDES: Side[] = ["С", "В", "Ю", "З"];
/** Куда смотрит предмет: у FA при rot 0 стул и кресло развёрнуты лицом на юг, поворот — по часовой стрелке. */
const FACING: Record<number, Side> = { 0: "Ю", 90: "З", 180: "С", 270: "В" };
const STEP: Record<Side, Pt> = { С: [0, -1], В: [1, 0], Ю: [0, 1], З: [-1, 0] };
const SYMBOLS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789".split("");

const inside = (pt: Pt, b: PropFacts["box"]) => pt[0] > b[0] && pt[0] < b[0] + b[2] && pt[1] > b[1] && pt[1] < b[1] + b[3];
const gap = (a: PropFacts["box"], b: PropFacts["box"]) => Math.max(0, a[0] - (b[0] + b[2]), b[0] - (a[0] + a[2]), a[1] - (b[1] + b[3]), b[1] - (a[1] + a[3]));
const r1 = (v: number) => Math.round(v * 10) / 10;

function areaAt(level: ResolvedLevel, x: number, y: number) {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= level.cols || cy >= level.rows) return -1;
  return level.areaAt[cy * level.cols + cx];
}

/** Что за предмет: слова id ассета (у FA это «double bed blanket», «table round arrangement»), иначе значимые теги. */
function kindOf(p: ResolvedProp): string {
  const meaningful = (w: string) => w.length > 1 && !NOISE.has(w) && !/\d/.test(w);
  const words = p.spec.asset.replace(/^fa-/, "").split("-").filter(meaningful);
  const tags = (p.meta?.tags ?? []).filter((t) => meaningful(t) && t !== p.spec.asset && !words.includes(t));
  return [...new Set(words.length ? words : tags)].slice(0, 4).join(" ");
}

/** Стороны рамки, вдоль которых стоит стена этой площади (точки в 0,35 клетки снаружи лежат вне её пола). */
function wallSides(level: ResolvedLevel, area: ResolvedArea, p: ResolvedProp): Side[] {
  const [x, y, w, h] = p.box;
  const d = 0.35;
  const probe = (pts: Pt[]) => pts.filter(([px, py]) => areaAt(level, px, py) !== area.index).length >= 2;
  const ts = [0.2, 0.5, 0.8];
  const out: Side[] = [];
  if (probe(ts.map((t) => [x + w * t, y - d]))) out.push("С");
  if (probe(ts.map((t) => [x + w + d, y + h * t]))) out.push("В");
  if (probe(ts.map((t) => [x + w * t, y + h + d]))) out.push("Ю");
  if (probe(ts.map((t) => [x - d, y + h * t]))) out.push("З");
  return out;
}

function sideOfOpening(level: ResolvedLevel, area: ResolvedArea, edges: string[]): { side: Side | "?"; to?: number } {
  for (const key of edges) {
    const { o, x, y } = parseEdge(key);
    const before = o === "h" ? areaAt(level, x + 0.5, y - 0.5) : areaAt(level, x - 0.5, y + 0.5);
    const after = o === "h" ? areaAt(level, x + 0.5, y + 0.5) : areaAt(level, x + 0.5, y + 0.5);
    if (after === area.index) return { side: o === "h" ? "С" : "З", to: before };
    if (before === area.index) return { side: o === "h" ? "Ю" : "В", to: after };
  }
  return { side: "?" };
}

/** Сетка комнаты: клетка — символ предмета, «~» ковёр, «:» маршрут, «.» пол; рёбра — стены «-|», двери «D», потайные «S», окна «=». */
function drawGrid(level: ResolvedLevel, area: ResolvedArea, props: PropFacts[], lane: Set<number>): string[] {
  const [bx, by, bw, bh] = area.bbox;
  const edgeChar = (key: string, horizontal: boolean) => {
    const e = level.edges.get(key);
    if (!e || e.kind === "open" || e.kind === "arch") return " ";
    if (e.kind === "door") return "D";
    if (e.kind === "secret") return "S";
    if (e.kind === "window") return "=";
    return horizontal ? "-" : "|";
  };
  // Порядок наложения: ковры снизу, крупное, затем мелкое — мелочь на столе видна вместо стола только если занимает клетку.
  // Мелочь на мебели (на столе, тумбочке) в сетку не рисуется: её место — в легенде («на K»).
  const hosts = new Set(props.filter((p) => !p.rug).map((p) => p.key));
  const order = [...props].filter((p) => !(p.on && hosts.has(p.on))).sort((a, b) => Number(b.rug) - Number(a.rug) || b.box[2] * b.box[3] - a.box[2] * a.box[3]);
  const lines: string[] = [];
  const header = Array.from({ length: bw }, (_, i) => String((bx + i) % 10)).join(" ");
  lines.push(`      ${header}`);
  for (let row = 0; row <= bh * 2; row++) {
    const y = by + Math.floor(row / 2);
    let line = row % 2 ? String(y).padStart(4) + " " : "     ";
    for (let col = 0; col <= bw * 2; col++) {
      const x = bx + Math.floor(col / 2);
      if (row % 2 === 0 && col % 2 === 0) {
        const near = [`h${x - 1},${y}`, `h${x},${y}`, `v${x},${y - 1}`, `v${x},${y}`].some((k) => { const e = level.edges.get(k); return e && e.kind !== "open"; });
        line += near ? "+" : " ";
      } else if (row % 2 === 0) line += edgeChar(`h${x},${y}`, true);
      else if (col % 2 === 0) line += edgeChar(`v${x},${y}`, false);
      else {
        const cell = y * level.cols + x;
        if (level.areaAt[cell] !== area.index) { line += " "; continue; }
        let ch = lane.has(cell) ? ":" : ".";
        for (const p of order) {
          const [px, py, pw, ph] = p.box;
          const cover = Math.max(0, Math.min(x + 1, px + pw) - Math.max(x, px)) * Math.max(0, Math.min(y + 1, py + ph) - Math.max(y, py));
          if (cover >= 0.3) ch = p.rug ? "~" : p.key;
        }
        line += ch;
      }
    }
    // Строка рёбер внутри комнаты без стен и дверей ничего не сообщает — пропускаем её.
    if (row % 2 === 0 && row > 0 && row < bh * 2 && !/[-DS=]/.test(line)) continue;
    lines.push(line.trimEnd());
  }
  return lines;
}

/** Факты о комнатах карты. Предметы относятся к комнате по центру. */
export function describeRooms(map: ResolvedMap, lanes: Map<string, LaneResult | undefined> = new Map(), filter?: { room?: string; level?: string }): RoomFacts[] {
  const rooms: RoomFacts[] = [];
  for (const level of map.levels) {
    if (filter?.level && level.id !== filter.level) continue;
    const lane = new Set(lanes.get(level.id)?.cells ?? []);
    const groupIds = level.spec.groups.map((g, gi) => g.id ?? `${g.set}-${gi + 1}`);
    for (const area of level.areas) {
      if (area.spec.kind === "corridor" && !filter?.room) continue;
      if (filter?.room && area.spec.id !== filter.room) continue;
      const inRoom = level.props.filter((p) => areaAt(level, p.center[0], p.center[1]) === area.index);
      const facts: PropFacts[] = inRoom.map((p, i) => {
        const key = SYMBOLS[i] ?? "?";
        const group = groupIds.find((g) => p.id.startsWith(`${g}-`) && level.props.indexOf(p) >= level.spec.props.length);
        const rug = p.profile === "none" && !p.difficult && p.size[0] * p.size[1] >= 2;
        return {
          key, id: p.id, asset: p.spec.asset, label: p.spec.label, kind: kindOf(p), box: p.box.map(r1) as PropFacts["box"], rot: p.rot,
          profile: p.profile, rug, walls: rug ? [] : wallSides(level, area, p), group, touches: [],
          cover: p.cover !== "none" ? COVER_LABEL[p.cover] : undefined, difficult: p.difficult || undefined
        };
      });
      for (const [i, f] of facts.entries()) {
        const p = inRoom[i];
        const others = facts.filter((o) => o !== f);
        const host = others.filter((o) => !o.rug && inside(p.center, o.box) && o.box[2] * o.box[3] > f.box[2] * f.box[3])
          .sort((a, b) => a.box[2] * a.box[3] - b.box[2] * b.box[3])[0]
          ?? (f.rug ? undefined : others.find((o) => o.rug && inside(p.center, o.box)));
        if (host) f.on = host.key;
        // Соседи вплотную, кроме того, на чём предмет лежит, и мелочи, лежащей на нём самом.
        if (!f.rug) {
          const centerOf = (o: PropFacts): Pt => [o.box[0] + o.box[2] / 2, o.box[1] + o.box[3] / 2];
          f.touches = others.filter((o) => !o.rug && o.key !== f.on && gap(o.box, f.box) <= 0.3
            && !(inside(centerOf(o), f.box) && o.box[2] * o.box[3] < f.box[2] * f.box[3])).map((o) => o.key);
        }
        if (p.rot % 90 === 0 && /chair|stool|armchair|couch|sofa|bench|seating|throne|toilet/.test(`${f.kind} ${p.spec.asset}`)) {
          f.facing = FACING[((p.rot % 360) + 360) % 360];
          const [dx, dy] = STEP[f.facing];
          for (let s = 0.6; s <= 3.5 && !f.facesProp; s += 0.25) {
            const pt: Pt = [p.center[0] + dx * s, p.center[1] + dy * s];
            if (areaAt(level, pt[0], pt[1]) !== area.index) break;
            f.facesProp = others.find((o) => !o.rug && o.key !== f.on && inside(pt, o.box))?.key;
          }
        }
      }
      const openings = level.openings
        .map((o) => ({ o, s: sideOfOpening(level, area, o.edges) }))
        .filter(({ s }) => s.side !== "?")
        .map(({ o, s }) => ({
          id: o.id, kind: o.spec.kind, side: s.side,
          span: o.o === "h" ? `x ${o.a[0]}–${o.b[0]}` : `y ${o.a[1]}–${o.b[1]}`,
          to: s.to !== undefined && s.to >= 0 ? level.areas[s.to]?.spec.id : undefined
        }));
      const [bx, by, bw, bh] = area.bbox;
      const issues = map.issues.items.filter((i) => i.severity !== "info" && (!i.level || i.level === level.id) && i.at
        && areaAt(level, i.at[0], i.at[1]) === area.index && i.at[0] >= bx && i.at[1] >= by && i.at[0] <= bx + bw && i.at[1] <= by + bh);
      rooms.push({
        id: area.spec.id, name: area.spec.name ?? area.spec.id, level: level.id, bbox: area.bbox, cells: area.cells.length,
        openings, grid: drawGrid(level, area, facts, lane), props: facts, issues
      });
    }
  }
  return rooms;
}

const SIDE_NAME: Record<Side, string> = { С: "север", В: "восток", Ю: "юг", З: "запад" };

/** Текст для человека и агента: план, проёмы, легенда, замечания. */
export function formatRooms(rooms: RoomFacts[]): string {
  const out: string[] = [];
  out.push("Условные знаки: буква — предмет из легенды, ~ ковёр, : маршрут отряда, . пол; - | стена, D дверь, S потайная, = окно, пробел — проход.");
  out.push("Стороны: С север (вверх), В восток, Ю юг, З запад. «смотрит» — куда развёрнуто сиденье, «→» — что перед ним.\n");
  for (const r of rooms) {
    const [x, y, w, h] = r.bbox;
    out.push(`## ${r.name} (${r.id}) — ${w}×${h} кл., ${r.cells} клеток пола, рамка [${x}, ${y}]–[${x + w}, ${y + h}]`);
    if (r.openings.length) out.push(`Проёмы: ${r.openings.map((o) => `${o.id} (${o.kind}, ${SIDE_NAME[o.side as Side] ?? "?"}, ${o.span}${o.to ? ` → ${o.to}` : ""})`).join("; ")}`);
    out.push(...r.grid);
    for (const p of r.props) {
      const bits: string[] = [];
      bits.push(`${p.box[2]}×${p.box[3]} @[${p.box[0]}, ${p.box[1]}]${p.rot ? ` r${p.rot}` : ""}`);
      if (p.walls.length) bits.push(`у стены ${p.walls.join("")}`);
      if (p.on) bits.push(`на ${p.on}`);
      if (p.facing) bits.push(`смотрит ${p.facing}${p.facesProp ? ` → ${p.facesProp}` : ""}`);
      if (p.touches.length) bits.push(`рядом ${p.touches.join(",")}`);
      if (p.group) bits.push(`группа ${p.group}`);
      if (p.cover) bits.push(`укрытие ${p.cover}`);
      if (p.difficult) bits.push("трудная местность");
      if (!p.walls.length && !p.on && !p.touches.length && !p.rug && !p.cover && !p.difficult) bits.push("СВОБОДНО СТОИТ");
      out.push(`  ${p.key}  ${p.id}${p.label ? ` «${p.label.slice(0, 40)}»` : ""} — ${p.kind || p.asset}${p.rug ? " (ковёр)" : ""}; ${bits.join("; ")}`);
    }
    if (r.issues.length) for (const i of r.issues) out.push(`  ▲ ${i.rule} ${i.message}`);
    out.push("");
  }
  return out.join("\n");
}
