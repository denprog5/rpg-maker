// Автоматические проверки «Стандарта карты v1» по разрешённой модели.
import { crossedEdge, edgeCells, edgeKey, parseEdge, pointInPolygon, type Pt } from "../geometry/grid.ts";
import { validateV2 } from "./v2.ts";
import { COVER_RANK, MOVE_BLOCKING, secretSlide, type EdgeInfo, type ResolvedArea, type ResolvedLevel, type ResolvedMap, type ResolvedProp } from "../spec/resolve.ts";
import type { IssueList } from "./issues.ts";
import { compositePart } from "../library/composite.ts";
import { propLayers } from "../render/layers.ts";
import { trapPreset } from "../spec/trap-presets.ts";

export interface LaneResult {
  width: number;
  found: boolean;
  /** Верхние левые углы блоков w × w вдоль пути. */
  path: Pt[];
  cells: Set<number>;
  routeDoors: number[];
  /** Наибольшая ширина, при которой путь существует (если искомая не прошла). */
  maxWidth?: number;
}

export interface LevelReport {
  level: string;
  floorCells: number;
  walkableCells: number;
  reachableCells: number;
  lane?: LaneResult;
}

export interface ValidationReport {
  levels: LevelReport[];
  errors: number;
  warnings: number;
}

type DoorMode = { open: true } | { open: false; closed: Set<number> };

export function edgeBlocksMove(edge: EdgeInfo | undefined, mode: DoorMode = { open: true }): boolean {
  if (!edge) return false;
  switch (edge.kind) {
    case "wall": return MOVE_BLOCKING.has(edge.profile);
    case "window": return true;
    case "door":
    case "secret": return mode.open ? false : mode.closed.has(edge.opening!);
    default: return false;
  }
}

export function validateMap(map: ResolvedMap): ValidationReport {
  const { issues, spec } = map;
  const levels: LevelReport[] = [];

  if (map.widthPx > 8192 || map.heightPx > 8192) {
    issues.error("G1", `Фон ${map.widthPx} × ${map.heightPx} px больше 8192 px по стороне: на части устройств не загрузится. Уменьшите клетку или разделите карту`);
  }
  if (map.cell < 50) issues.error("G1", `Клетка ${map.cell} px меньше 50 px`);
  else if (map.cell < 100) issues.warn("G1", `Клетка ${map.cell} px меньше рекомендованных Foundry 100 px`);
  for (const [id, style] of Object.entries(map.pack.spec.walls)) {
    if (style.inner > 0.15) issues.error("G4", `Стиль стены «${id}» заходит на клетку на ${style.inner} > 0,15`);
    if (style.partition > 0.15) issues.warn("G4", `Перегородка «${id}» заходит на клетку на ${style.partition} > 0,15`);
  }

  const propIds = new Set(map.levels.flatMap((level) => level.props.map((p) => p.id)));
  for (const ref of spec.references) {
    if (ref.prop && !propIds.has(ref.prop)) issues.error("A2", `Отсылка «${ref.title}» ссылается на отсутствующий предмет ${ref.prop}`);
  }

  for (const level of map.levels) levels.push(validateLevel(map, level, issues));
  validateV2(map, issues, levels);

  return {
    levels,
    errors: issues.items.filter((i) => i.severity === "error").length,
    warnings: issues.items.filter((i) => i.severity === "warn").length
  };
}

function validateLevel(map: ResolvedMap, level: ResolvedLevel, issues: IssueList): LevelReport {
  const { cols, rows, areaAt, blocked, edges } = level;
  const where = { level: level.id };
  const floor = (x: number, y: number) => x >= 0 && y >= 0 && x < cols && y < rows && areaAt[y * cols + x] >= 0;
  const walkable = (x: number, y: number) => floor(x, y) && !blocked[y * cols + x];
  const floorCells = level.areas.reduce((sum, a) => sum + a.cells.length, 0);
  let walkableCells = 0;
  for (let c = 0; c < cols * rows; c++) if (areaAt[c] >= 0 && !blocked[c]) walkableCells++;

  checkProps(level, issues, floor);
  checkLights(level, issues, floor);

  const width = map.spec.route.width;
  const routeLevel = map.spec.route.level ?? map.spec.levels[0].id;
  let lane: LaneResult | undefined;
  if (level.id === routeLevel) lane = checkLane(map, level, issues, width, walkable);

  checkDoors(map, level, issues, width, walkable, lane);
  const reachableCells = checkReachability(map, level, issues, walkable, lane);
  // Улицы поселения, глобальная карта и сцена-иллюстрация — не комнаты: проверки обстановки к ним не относятся.
  const scale = map.spec.scale;
  const outdoor = (a: { spec: { kind: string } }) => a.spec.kind === "corridor" || scale === "overland" || scale === "theater" || (scale === "settlement" && a.spec.kind === "yard");
  checkRooms(level, issues, walkable, outdoor);
  checkSecrets(level, issues, floor, walkable);
  checkDesign(level, issues, lane, outdoor);

  if (map.spec.spawn && level.id === routeLevel) {
    const [sx, sy, sw, sh] = map.spec.spawn;
    let free = 0;
    for (let y = sy; y < sy + sh; y++) for (let x = sx; x < sx + sw; x++) if (walkable(x, y)) free++;
    if (free < map.spec.party) issues.error("P3", `На стартовой площадке ${free} свободных клеток при отряде из ${map.spec.party}`, { ...where, at: [sx, sy] });
    if (sw < width || sh < width) issues.error("P3", `Стартовая площадка ${sw} × ${sh} меньше ${width} × ${width}`, { ...where, at: [sx, sy] });
  }
  return { level: level.id, floorCells, walkableCells, reachableCells, lane };
}

function blockOk(level: ResolvedLevel, x: number, y: number, w: number, walkable: (x: number, y: number) => boolean) {
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) if (!walkable(x + i, y + j)) return false;
  for (let j = 1; j < w; j++) for (let i = 0; i < w; i++) if (edgeBlocksMove(level.edges.get(edgeKey("h", x + i, y + j)))) return false;
  for (let i = 1; i < w; i++) for (let j = 0; j < w; j++) if (edgeBlocksMove(level.edges.get(edgeKey("v", x + i, y + j)))) return false;
  return true;
}

/** Клетки пола, примыкающие к рёбрам границы (входа/выхода). */
function insideCells(level: ResolvedLevel, keys: string[]): Pt[] {
  return keys.map((key) => {
    const [a, b] = edgeCells(key);
    return level.areaAt[a[1] * level.cols + a[0]] >= 0 && a[0] >= 0 && a[1] >= 0 && a[0] < level.cols && a[1] < level.rows ? a : b;
  });
}

function laneSearch(level: ResolvedLevel, w: number, starts: Pt[], goals: Pt[], walkable: (x: number, y: number) => boolean) {
  const { cols, rows } = level;
  const ok = new Map<number, boolean>();
  const valid = (x: number, y: number) => {
    if (x < 0 || y < 0 || x + w > cols || y + w > rows) return false;
    const k = y * cols + x;
    let v = ok.get(k);
    if (v === undefined) ok.set(k, v = blockOk(level, x, y, w, walkable));
    return v;
  };
  const covers = (bx: number, by: number, [cx, cy]: Pt) => cx >= bx && cx < bx + w && cy >= by && cy < by + w;
  const goalSet = goals;
  const prev = new Map<number, number>();
  const queue: number[] = [];
  for (const s of starts) {
    for (let by = s[1] - w + 1; by <= s[1]; by++) for (let bx = s[0] - w + 1; bx <= s[0]; bx++) {
      const k = by * cols + bx;
      if (bx >= 0 && by >= 0 && !prev.has(k) && valid(bx, by)) { prev.set(k, -1); queue.push(k); }
    }
  }
  let found = -1;
  let best = { k: -1, d: Infinity };
  for (let qi = 0; qi < queue.length; qi++) {
    const k = queue[qi];
    const x = k % cols;
    const y = Math.floor(k / cols);
    if (goalSet.some((g) => covers(x, y, g))) { found = k; break; }
    for (const g of goalSet) {
      const d = Math.abs(g[0] - x) + Math.abs(g[1] - y);
      if (d < best.d) best = { k, d };
    }
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      const nk = ny * cols + nx;
      if (nx < 0 || ny < 0 || prev.has(nk) || !valid(nx, ny)) continue;
      prev.set(nk, k);
      queue.push(nk);
    }
  }
  const path: Pt[] = [];
  for (let k = found; k >= 0; k = prev.get(k)!) path.unshift([k % cols, Math.floor(k / cols)]);
  return { found: found >= 0, path, closest: best.k >= 0 ? [best.k % cols, Math.floor(best.k / cols)] as Pt : undefined };
}

function checkLane(map: ResolvedMap, level: ResolvedLevel, issues: IssueList, width: number, walkable: (x: number, y: number) => boolean): LaneResult | undefined {
  const where = { level: level.id };
  let starts: Pt[] = insideCells(level, level.entrance);
  if (!starts.length && map.spec.spawn) {
    const [sx, sy, sw, sh] = map.spec.spawn;
    starts = [];
    for (let y = sy; y < sy + sh; y++) for (let x = sx; x < sx + sw; x++) starts.push([x, y]);
  }
  const goals = insideCells(level, level.exit);
  if (!starts.length || !goals.length) {
    issues.info("P1", "Вход или выход не заданы: ширина маршрута не проверялась", where);
    return undefined;
  }
  if (level.entrance.length && level.entrance.length < width) issues.error("P1", `Вход шириной ${level.entrance.length} клеток, нужно ${width}`, where);
  if (level.exit.length && level.exit.length < width) issues.error("P1", `Выход шириной ${level.exit.length} клеток, нужно ${width}`, where);

  const result = laneSearch(level, width, starts, goals, walkable);
  const lane: LaneResult = { width, found: result.found, path: result.path, cells: new Set(), routeDoors: [] };
  if (!result.found) {
    for (let w = width - 1; w >= 1; w--) {
      if (laneSearch(level, w, starts, goals, walkable).found) { lane.maxWidth = w; break; }
    }
    issues.error("P1", `Нет непрерывного маршрута шириной ${width} клетки от входа до выхода` +
      (lane.maxWidth ? ` (проходит только ширина ${lane.maxWidth})` : " (выход недостижим)") +
      (result.closest ? `. Узкое место рядом с клеткой ${result.closest[0]},${result.closest[1]}` : ""), { ...where, at: result.closest });
    return lane;
  }
  for (const [x, y] of result.path) for (let j = 0; j < width; j++) for (let i = 0; i < width; i++) lane.cells.add((y + j) * level.cols + x + i);
  const doors = new Set<number>();
  for (const edge of level.edges.values()) {
    if ((edge.kind === "door" || edge.kind === "secret") && edge.opening !== undefined) {
      const [a, b] = edgeCells(edge.key);
      if (lane.cells.has(a[1] * level.cols + a[0]) && lane.cells.has(b[1] * level.cols + b[0])) doors.add(edge.opening);
    }
  }
  lane.routeDoors = [...doors];
  issues.info("P1", `Маршрут шириной ${width} клетки найден: ${result.path.length} шагов, дверей на пути ${doors.size}`, where);
  return lane;
}

function checkDoors(map: ResolvedMap, level: ResolvedLevel, issues: IssueList, width: number, walkable: (x: number, y: number) => boolean, lane?: LaneResult) {
  for (const opening of level.openings) {
    const { kind } = opening.spec;
    if (kind !== "door" && kind !== "secret" && kind !== "arch") continue;
    const onRoute = lane?.routeDoors.includes(opening.index) ?? false;
    const where = { level: level.id, at: [...opening.a] as Pt };
    if (kind !== "arch" && (opening.length < 2 || opening.length > 3)) {
      issues.warn("P2", `Проём ${opening.id} шириной ${opening.length} клеток, по стандарту 2–3`, where);
    }
    if (onRoute && opening.length < width) issues.error("P2", `Дверь ${opening.id} на основном маршруте уже ${width} клеток`, where);
    const [x1, y1] = opening.a;
    const [x2, y2] = opening.b;
    const lo = Math.min(opening.o === "h" ? x1 : y1, opening.o === "h" ? x2 : y2);
    const hi = Math.max(opening.o === "h" ? x1 : y1, opening.o === "h" ? x2 : y2);
    const line = opening.o === "h" ? y1 : x1;
    const sides = [-width, 0];
    const failed: string[] = [];
    for (const side of sides) {
      let ok = false;
      const from = Math.min(lo, hi - width);
      const to = Math.max(lo, hi - width);
      for (let p = from; p <= to && !ok; p++) {
        const [bx, by] = opening.o === "h" ? [p, line + side] : [line + side, p];
        ok = bx >= 0 && by >= 0 && blockOk(level, bx, by, width, walkable);
      }
      if (!ok) failed.push(side < 0 ? (opening.o === "h" ? "сверху" : "слева") : (opening.o === "h" ? "снизу" : "справа"));
    }
    if (failed.length) {
      const text = `У проёма ${opening.id} нет свободной площадки ${width} × ${width} ${failed.join(" и ")}`;
      if (onRoute) issues.error("P3", text, where); else issues.warn("P3", text, where);
    }
  }
}

export function bfs(level: ResolvedLevel, starts: Pt[], walkable: (x: number, y: number) => boolean, mode: { open: true } | { open: false; closed: Set<number> }) {
  const { cols } = level;
  const seen = new Uint8Array(level.cols * level.rows);
  const queue: number[] = [];
  for (const [x, y] of starts) if (walkable(x, y)) { seen[y * cols + x] = 1; queue.push(y * cols + x); }
  for (let qi = 0; qi < queue.length; qi++) {
    const c = queue[qi];
    const x = c % cols;
    const y = Math.floor(c / cols);
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (!walkable(nx, ny)) continue;
      const nc = ny * cols + nx;
      if (seen[nc]) continue;
      if (edgeBlocksMove(level.edges.get(crossedEdge(x, y, nx, ny)), mode)) continue;
      seen[nc] = 1;
      queue.push(nc);
    }
  }
  return seen;
}

function checkReachability(map: ResolvedMap, level: ResolvedLevel, issues: IssueList, walkable: (x: number, y: number) => boolean, lane?: LaneResult): number {
  const where = { level: level.id };
  let starts = insideCells(level, level.entrance);
  const routeLevel = map.spec.route.level ?? map.spec.levels[0].id;
  if (!starts.length && map.spec.spawn && level.id === routeLevel) {
    const [sx, sy] = map.spec.spawn;
    starts = [[sx, sy]];
  }
  // Этаж, куда попадают по лестнице или переходом: оттуда и считаем достижимость.
  const cellsOfRect = (r: readonly number[]) => {
    const out: Pt[] = [];
    for (let y = Math.floor(r[1]); y < Math.ceil(r[1] + r[3]); y++) for (let x = Math.floor(r[0]); x < Math.ceil(r[0] + r[2]); x++) if (walkable(x, y)) out.push([x, y]);
    return out;
  };
  for (const st of map.stairs) if (st.levels.includes(level.id)) starts.push(...cellsOfRect(st.rect));
  for (const p of level.portals) starts.push(...cellsOfRect(p.arrive));
  if (!starts.length) {
    const first = level.areas.find((a) => a.cells.some((c) => !level.blocked[c]));
    const c = first?.cells.find((cc) => !level.blocked[cc]);
    if (c === undefined) return 0;
    starts = [[c % level.cols, Math.floor(c / level.cols)]];
  }
  const seen = bfs(level, starts, walkable, { open: true });
  let reachable = 0;
  const lost: number[] = [];
  for (let c = 0; c < seen.length; c++) {
    if (level.areaAt[c] < 0 || level.blocked[c]) continue;
    if (seen[c]) reachable++; else lost.push(c);
  }
  if (lost.length) {
    const c = lost[0];
    issues.warn("P4", `${lost.length} клеток пола недостижимы даже при открытых дверях (первая ${c % level.cols},${Math.floor(c / level.cols)})`, { ...where, at: [c % level.cols, Math.floor(c / level.cols)] });
  }
  for (const opening of level.openings) {
    if (opening.spec.kind !== "door" && opening.spec.kind !== "secret") continue;
    const closed = bfs(level, starts, walkable, { open: false, closed: new Set([opening.index]) });
    let cut = 0;
    for (let c = 0; c < seen.length; c++) if (seen[c] && !closed[c]) cut++;
    if (cut === 0) issues.info("P4", `Закрытая дверь ${opening.id} ничего не отсекает (есть обход)`, where);
    else if (opening.spec.state === "locked") issues.info("P4", `Запертая дверь ${opening.id} отсекает ${cut} клеток до выполнения условия`, where);
  }
  void lane;
  return reachable;
}

function segmentsIntersect(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const cross = (o: Pt, p: Pt, q: Pt) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

function polyCrossesEdge(poly: Pt[], key: string): boolean {
  const { o, x, y } = parseEdge(key);
  const a: Pt = [x, y];
  const b: Pt = o === "h" ? [x + 1, y] : [x, y + 1];
  const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (pointInPolygon(mid[0], mid[1], poly)) return true;
  for (let i = 0; i < poly.length; i++) if (segmentsIntersect(poly[i], poly[(i + 1) % poly.length], a, b)) return true;
  return false;
}

function checkProps(level: ResolvedLevel, issues: IssueList, floor: (x: number, y: number) => boolean) {
  const owner = new Map<number, string>();
  for (const prop of level.props) {
    const where = { level: level.id, at: [prop.box[0], prop.box[1]] as Pt };
    const [bx, by, bw, bh] = prop.box;
    let offFloor = false;
    for (let y = Math.floor(by); y < Math.ceil(by + bh - 1e-6); y++) {
      for (let x = Math.floor(bx); x < Math.ceil(bx + bw - 1e-6); x++) {
        let inside = false;
        for (let sy = 0; sy < 4 && !inside; sy++) for (let sx = 0; sx < 4 && !inside; sx++) {
          inside = pointInPolygon(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4, prop.poly);
        }
        if (inside && !floor(x, y)) offFloor = true;
      }
    }
    if (offFloor) issues.error("G5", `Предмет ${prop.id} выходит за пол комнаты`, where);
    for (const edge of level.edges.values()) {
      if (edge.kind === "arch" || edge.kind === "open" || edge.kind === "border") {
        if (MOVE_BLOCKING.has(prop.profile) && polyCrossesEdge(prop.poly, edge.key)) issues.error("P2", `Предмет ${prop.id} перекрывает проём`, where);
        continue;
      }
      if (polyCrossesEdge(prop.poly, edge.key)) {
        issues.error(edge.kind === "door" || edge.kind === "secret" ? "P2" : "G5", `Предмет ${prop.id} пересекает ${edge.kind === "door" || edge.kind === "secret" ? "дверь" : "стену"} (${edge.key})`, where);
        break;
      }
    }
    for (const c of prop.blocks) {
      const other = owner.get(c);
      if (other && other !== prop.id) { issues.info("G5", `Предметы ${other} и ${prop.id} занимают одну клетку`, where); break; }
      owner.set(c, prop.id);
    }
  }
}

function checkLights(level: ResolvedLevel, issues: IssueList, floor: (x: number, y: number) => boolean) {
  const lit = new Set<number>();
  for (const light of level.lights) {
    const [x, y] = light.at;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const where = { level: level.id, at: [x, y] as Pt };
    if (!floor(cx, cy)) { issues.error("F2", `Источник ${light.id} стоит вне пола`, where); continue; }
    lit.add(level.areaAt[cy * level.cols + cx]);
    if (light.source === "spec" && level.blocked[cy * level.cols + cx]) {
      const insideProp = level.props.some((p) => pointInPolygon(x, y, p.poly));
      if (insideProp) issues.info("F2", `Источник ${light.id} стоит на предмете`, where);
    }
  }
  for (const area of level.areas) {
    if (area.spec.kind === "room" && !lit.has(area.index)) issues.warn("F2", `В комнате «${area.spec.id}» нет источника света`, { level: level.id });
  }
}

/** Площадь, в которой лежит точка (в клетках), или -1. */
function areaAtPoint(level: ResolvedLevel, x: number, y: number): number {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= level.cols || cy >= level.rows) return -1;
  return level.areaAt[cy * level.cols + cx];
}

/** Боевая ли комната: явно combat или комната от 100 клеток (не тайник и не коридор). */
export function isCombatArea(area: ResolvedArea): boolean {
  if (area.spec.combat !== undefined) return area.spec.combat;
  return area.spec.kind === "room" && !area.spec.secret && area.cells.length >= 100;
}

/** Обстановка комнат (I1) и укрытия в боевых (C1–C3). */
function checkRooms(level: ResolvedLevel, issues: IssueList, walkable: (x: number, y: number) => boolean, skip: (a: ResolvedLevel["areas"][number]) => boolean) {
  for (const area of level.areas) {
    if (skip(area)) continue;
    const where = { level: level.id, at: [area.bbox[0], area.bbox[1]] as Pt };
    const name = area.spec.name ?? area.spec.id;
    const inside = level.props.filter((p) => areaAtPoint(level, p.center[0], p.center[1]) === area.index);
    const cells = area.cells.length;

    // I1: комната должна выглядеть жилой — мебель, а не пустой пол.
    const furniture = inside.filter((p) => p.size[0] * p.size[1] >= 0.8);
    const covered = furniture.reduce((sum, p) => sum + p.size[0] * p.size[1], 0);
    const need = Math.max(3, Math.ceil(cells / 15));
    if (furniture.length < need || covered / cells < 0.1) {
      issues.warn("I1", `Комната «${name}» выглядит пустой: мебели ${furniture.length} из ${need}, обставлено ${Math.round((covered / cells) * 100)}% пола (нужно от 10%)`, where);
    }

    if (!isCombatArea(area)) continue;
    const cover = inside.filter((p) => COVER_RANK[p.cover] > 0);
    const free = area.cells.filter((c) => walkable(c % level.cols, Math.floor(c / level.cols))).length;
    const minCover = Math.max(3, Math.round(cells / 30));
    if (cover.length < minCover) {
      issues.warn("C1", `В боевой комнате «${name}» укрытий ${cover.length}, нужно от ${minCover}: ящики, колонны, столы, баррикады`, where);
    }
    if (free / cells < 0.55) {
      issues.warn("C2", `В боевой комнате «${name}» свободно ${Math.round((free / cells) * 100)}% пола — тесно для боя (нужно от 55%)`, where);
    }
    const [bx, by, bw, bh] = area.bbox;
    const middle = cover.filter((p) => p.center[0] - bx >= 1.6 && bx + bw - p.center[0] >= 1.6 && p.center[1] - by >= 1.6 && by + bh - p.center[1] >= 1.6);
    if (middle.length < 2 && Math.min(bw, bh) >= 6) {
      issues.warn("C3", `В боевой комнате «${name}» укрытия только у стен: поставьте хотя бы 2 в середине зала`, where);
    }
    const count = (rank: number) => cover.filter((p) => COVER_RANK[p.cover] === rank).length;
    const difficult = inside.filter((p) => p.difficult).length;
    issues.info("C1", `«${name}»: укрытий ${cover.length} (½ ×${count(1)}, ¾ ×${count(2)}, полных ×${count(3)}), трудной местности ${difficult}, свободно ${Math.round((free / cells) * 100)}%`, where);
  }
}

const propArea = (p: ResolvedProp) => p.size[0] * p.size[1];
/** Есть ли у ассета предмета хотя бы один из тегов: теги библиотеки FA, свои теги пака или слово id ассета (bar-counter → counter). */
const hasTag = (p: ResolvedProp, ...tags: string[]) => {
  const words = p.spec.asset.split("-");
  return tags.some((t) => p.meta?.tags.includes(t) || words.includes(t));
};
/** id ассета, для псевдонимов пака — id библиотечного ассета (по нему узнаются слои составной мебели). */
const assetIdOf = (p: ResolvedProp) => String(p.meta?.source?.alias ?? p.spec.asset);
const isRug = (p: ResolvedProp) => p.profile === "none" && !p.difficult && propArea(p) >= 2;
const gapBetween = (a: ResolvedProp["box"], b: ResolvedProp["box"]) => {
  const dx = Math.max(0, Math.max(a[0], b[0]) - Math.min(a[0] + a[2], b[0] + b[2]));
  const dy = Math.max(0, Math.max(a[1], b[1]) - Math.min(a[1] + a[3], b[1] + b[3]));
  return Math.hypot(dx, dy);
};
const inside = (pt: Pt, b: ResolvedProp["box"]) => pt[0] > b[0] && pt[0] < b[0] + b[2] && pt[1] > b[1] && pt[1] < b[1] + b[3];

/**
 * Дизайн интерьера (D1–D4): мебель стоит группами и у стен, мелочь — кучками или на мебели, у комнаты есть главный предмет,
 * в мирных комнатах нет больших пустых пятен. Укрытия боевых комнат, плиты головоломок и трудная местность не проверяются.
 */
function checkDesign(level: ResolvedLevel, issues: IssueList, lane: LaneResult | undefined, skip: (a: ResolvedLevel["areas"][number]) => boolean) {
  const gameplay = [
    ...level.puzzles.flatMap((p) => p.plates.map((pl) => pl.rect)),
    ...level.traps.map((t) => t.rect)
  ];
  // Предмет-носитель механизма (рычаг, ворот) — игровой объект: одиночная деталь здесь задумана.
  const mechanismProps = new Set((level.mechanisms ?? []).map((m) => m.prop).filter(Boolean));
  const onGameplay = (p: ResolvedProp) => mechanismProps.has(p.id) || gameplay.some(([x, y, w, h]) => inside(p.center, [x - 0.2, y - 0.2, w + 0.4, h + 0.4]));
  const name = (p: ResolvedProp) => p.spec.label ? `«${p.spec.label.slice(0, 40)}»` : p.id;
  for (const area of level.areas) {
    if (skip(area)) continue;
    const combat = isCombatArea(area);
    const where = (at: Pt) => ({ level: level.id, at });
    const props = level.props.filter((p) => areaAtPoint(level, p.center[0], p.center[1]) === area.index);
    // Касается ли рамка стены: точки в 0,35 клетки за каждой стороной лежат вне пола этой площади.
    const nearWall = (p: ResolvedProp) => {
      const [x, y, w, h] = p.box;
      const d = 0.35;
      const probes: Pt[] = [];
      for (const t of [0.2, 0.5, 0.8]) probes.push([x + w * t, y - d], [x + w * t, y + h + d], [x - d, y + h * t], [x + w + d, y + h * t]);
      return probes.some(([px, py]) => areaAtPoint(level, px, py) !== area.index);
    };
    const big = props.filter((p) => !isRug(p) && !p.difficult && propArea(p) >= 1.5);
    const furniture = props.filter((p) => !isRug(p) && !p.difficult && propArea(p) >= 0.5);
    const rugs = props.filter(isRug);
    // Группы: предметы, стоящие вплотную (зазор до полуклетки). Группа опирается, если касается стены или ковра,
    // если в ней 3 предмета и больше (стол со стульями) или крупный предмет с соседом.
    const parent = furniture.map((_, i) => i);
    const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    furniture.forEach((p, i) => furniture.forEach((q, j) => {
      if (j > i && (gapBetween(p.box, q.box) <= 0.5 || inside(p.center, q.box) || inside(q.center, p.box))) parent[root(i)] = root(j);
    }));
    const cluster = new Map<number, ResolvedProp[]>();
    furniture.forEach((p, i) => cluster.set(root(i), [...(cluster.get(root(i)) ?? []), p]));
    const anchoredRoot = new Set<number>();
    for (const [r, members] of cluster) {
      if (members.length >= 3 || (members.length >= 2 && members.some((m) => big.includes(m)))
        || members.some((m) => nearWall(m) || rugs.some((rug) => inside(m.center, rug.box)))) anchoredRoot.add(r);
    }
    for (const [i, p] of furniture.entries()) {
      if (onGameplay(p) || (combat && COVER_RANK[p.cover] > 0)) continue;
      const anchored = anchoredRoot.has(root(i));
      if (!anchored) issues.warn("D1", `${name(p)} стоит посреди комнаты «${area.spec.name ?? area.spec.id}» отдельно: поставьте к стене, в группу у стола или кровати, или на ковёр`, where(p.center));
    }
    const small = props.filter((p) => p.profile === "none" && !p.difficult && propArea(p) < 0.5 && !onGameplay(p));
    for (const p of small) {
      const onFurniture = furniture.some((f) => f !== p && f.profile !== "none" && inside(p.center, f.box));
      const near = nearWall(p) || furniture.some((f) => f !== p && gapBetween(f.box, p.box) <= 0.4)
        || small.some((q) => q !== p && gapBetween(q.box, p.box) <= 0.8);
      if (!onFurniture && !near) issues.warn("D2", `Мелочь ${name(p)} лежит одна посреди пола — её не разобрать: положите на стол или полку, к стене или в кучку`, where(p.center));
    }
    // D7: смысл предмета по тегам ассета. Подушка на полу читается как часть кровати, стул без стола — как брошенный,
    // деталь составного объекта (FA «part») без соседних деталей — как обломок.
    for (const p of props) {
      if (onGameplay(p)) continue;
      const touching = (pred: (q: ResolvedProp) => boolean, gap: number) =>
        props.some((q) => q !== p && pred(q) && (gapBetween(q.box, p.box) <= gap || inside(p.center, q.box)));
      if (hasTag(p, "pillow", "cushion") && !hasTag(p, "bedroll", "display", "case")
        && !touching((q) => hasTag(q, "bed", "couch", "sofa", "armchair", "bench", "ottoman"), 0.15)) {
        issues.warn("D7", `Подушка ${name(p)} лежит на полу отдельно от кровати или дивана и читается как часть кровати: положите её на кровать, диван или кресло, а для сидения на полу возьмите пуф (#ottoman)`, where(p.center));
      }
      if (hasTag(p, "chair", "stool") && !hasTag(p, "armchair", "arrangement", "throne", "ottoman") && !p.spec.label
        && !touching((q) => hasTag(q, "table", "desk", "counter", "workbench", "bar", "altar", "anvil", "forge"), 0.5)) {
        issues.warn("D7", `Стул ${name(p)} стоит без стола: придвиньте к столу или верстаку, уберите или подпишите (label), если он сюжетный`, where(p.center));
      }
      if (hasTag(p, "part") && !touching((q) => hasTag(q, "part"), 0.3)) {
        issues.warn("D7", `${name(p)} — деталь составного объекта, а стоит одна и читается как обломок: соберите детали вместе или возьмите цельный предмет`, where(p.center));
      }
      // D10: мебель стоит на краю круглого ковра — полкорпуса на ковре, полкорпуса на полу, выглядит как «залезла под ковёр».
      // У прямоугольного ковра край прямой и это читается нормально, поэтому проверяем только круглые.
      if (p.profile !== "none" && !hasTag(p, "rug", "carpet")) {
        for (const rug of props.filter((q) => q !== p && isRug(q) && hasTag(q, "circle", "round", "oval"))) {
          const r = Math.min(rug.box[2], rug.box[3]) / 2 * 0.92;
          const corners: Pt[] = [[p.box[0], p.box[1]], [p.box[0] + p.box[2], p.box[1]], [p.box[0], p.box[1] + p.box[3]], [p.box[0] + p.box[2], p.box[1] + p.box[3]]];
          const inRug = corners.filter(([x, y]) => Math.hypot(x - rug.center[0], y - rug.center[1]) < r).length;
          const centerIn = Math.hypot(p.center[0] - rug.center[0], p.center[1] - rug.center[1]) < r;
          if (inRug > 0 && !centerIn) {
            issues.warn("D10", `${name(p)} стоит на краю круглого ковра ${rug.id}: часть на ковре, часть на полу. Сдвиньте целиком на ковёр или с него`, where(p.center));
          }
        }
      }
      // D8: составная мебель (src/library/composite.ts) ставится комплектом: основа и накладки вместе.
      const part = compositePart(assetIdOf(p));
      if (part) {
        const over = (test: RegExp) => props.some((q) => q !== p && test.test(assetIdOf(q)) && inside(q.center, p.box));
        const under = (test: RegExp) => props.some((q) => q !== p && test.test(assetIdOf(q)) && inside(p.center, q.box));
        const missing = [...(part.needsOn ?? []).filter((n) => !over(n.test)), ...(part.needsUnder ?? []).filter((n) => !under(n.test))];
        if (missing.length) {
          issues.warn("D8", `${name(p)} — ${part.role}, слой составной мебели: не хватает ${missing.map((m) => m.what).join(" и ")}. Поставьте комплектом (${missing.map((m) => m.hint).join("; ")}) или возьмите цельный предмет`, where(p.center));
        }
      }
    }
    if (!big.some((p) => propArea(p) >= 2 || p.size[0] >= 2 || p.size[1] >= 2)) {
      issues.warn("D3", `В комнате «${area.spec.name ?? area.spec.id}» нет главного предмета (кровать, стол, верстак, алтарь, стойка): комната не читается`, where([area.bbox[0], area.bbox[1]]));
    }
    if (combat) continue;
    // D5: стены заняты мебелью. Клетка у стены (не у проёма) считается занятой, если её касается предмет, кроме ковра.
    {
      const solidEdge = (key: string) => {
        const e = level.edges.get(key);
        return !!e && e.kind === "wall";
      };
      let total = 0;
      let covered = 0;
      for (const c of area.cells) {
        const x = c % level.cols;
        const y = Math.floor(c / level.cols);
        const sides = [`h${x},${y}`, `h${x},${y + 1}`, `v${x},${y}`, `v${x + 1},${y}`];
        if (!sides.some(solidEdge)) continue;
        total++;
        if (props.some((p) => !isRug(p) && p.box[0] < x + 1 && p.box[0] + p.box[2] > x && p.box[1] < y + 1 && p.box[1] + p.box[3] > y)) covered++;
      }
      const share = total ? covered / total : 1;
      if (total >= 12 && share < 0.5) issues.warn("D5", `В комнате «${area.spec.name ?? area.spec.id}» у стен занято ${Math.round(share * 100)}% клеток (нужно от 50%): поставьте вдоль стен стеллажи, шкафы, сундуки, ящики`, where([area.bbox[0], area.bbox[1]]));
    }
    // D6: заполненность. Мебель FA нарисована в реальном размере, поэтому жилой комнате нужно от 22% пола под мебелью (без ковров).
    const laneSet = new Set(lane?.cells ?? []);
    const living = area.cells.filter((c) => !laneSet.has(c)).length;
    const filled = furniture.reduce((sum, p) => sum + propArea(p), 0) / Math.max(1, living);
    if (living >= 20 && filled < 0.22) issues.warn("D6", `Комната «${area.spec.name ?? area.spec.id}» пустовата: мебель занимает ${Math.round(filled * 100)}% пола вне маршрута (нужно от 22%). Добавьте вторую зону: набор мебели, стеллажи по стене, штабель ящиков`, where([area.bbox[0] + area.bbox[2] / 2, area.bbox[1] + area.bbox[3] / 2]));
    // D4: самый большой пустой квадрат без предметов, ковров и маршрута.
    const used = new Uint8Array(level.cols * level.rows);
    for (const p of props) {
      const [x, y, w, h] = p.box;
      for (let cy = Math.floor(y); cy < Math.ceil(y + h); cy++) for (let cx = Math.floor(x); cx < Math.ceil(x + w); cx++) {
        if (cx >= 0 && cy >= 0 && cx < level.cols && cy < level.rows) used[cy * level.cols + cx] = 1;
      }
    }
    if (lane) for (const c of lane.cells) used[c] = 1;
    const [bx, by, bw, bh] = area.bbox;
    const dp = new Int32Array((bw + 1) * (bh + 1));
    let best = 0;
    let bestAt: Pt = [bx, by];
    for (let j = 1; j <= bh; j++) for (let i = 1; i <= bw; i++) {
      const cx = bx + i - 1;
      const cy = by + j - 1;
      const c = cy * level.cols + cx;
      if (level.areaAt[c] !== area.index || used[c]) continue;
      const v = 1 + Math.min(dp[(j - 1) * (bw + 1) + i], dp[j * (bw + 1) + i - 1], dp[(j - 1) * (bw + 1) + i - 1]);
      dp[j * (bw + 1) + i] = v;
      if (v > best) { best = v; bestAt = [cx - v + 1, cy - v + 1]; }
    }
    if (best >= 5 || (best >= 4 && best * best >= area.cells.length * 0.2)) issues.warn("D4", `В комнате «${area.spec.name ?? area.spec.id}» пустое пятно ${best} × ${best} клеток: поставьте туда группу мебели или ковёр`, where(bestAt));
  }
}

/** Головоломки, ловушки, телепорты, тайники и тайные комнаты (Z1–Z7). */
function checkSecrets(level: ResolvedLevel, issues: IssueList, floor: (x: number, y: number) => boolean, walkable: (x: number, y: number) => boolean) {
  const where = { level: level.id };
  const openingById = new Map(level.openings.map((o) => [o.id, o]));
  const opened = new Set<string>();
  const rectOk = ([x, y, w, h]: [number, number, number, number], needWalk: boolean): Pt | undefined => {
    for (let cy = Math.floor(y); cy < Math.ceil(y + h - 1e-6); cy++) {
      for (let cx = Math.floor(x); cx < Math.ceil(x + w - 1e-6); cx++) {
        if (!floor(cx, cy) || (needWalk && !walkable(cx, cy))) return [cx, cy];
      }
    }
    return undefined;
  };
  const ids = new Set<string>();
  for (const puzzle of level.puzzles) {
    const first = puzzle.plates[0];
    const at = { ...where, at: (puzzle.note ?? (first ? [first.rect[0], first.rect[1]] : undefined)) as Pt | undefined };
    if (ids.has(puzzle.id)) issues.error("Z1", `Повторяется id головоломки «${puzzle.id}»`, at);
    ids.add(puzzle.id);
    for (const id of puzzle.opens) {
      const opening = openingById.get(id);
      if (!opening) { issues.error("Z1", `Головоломка «${puzzle.name}» открывает неизвестный проём ${id}`, at); continue; }
      if (opening.spec.kind !== "secret" && !(opening.spec.kind === "door" && opening.spec.state === "locked")) {
        issues.error("Z1", `Головоломка «${puzzle.name}» открывает ${id}, но это не потайная и не запертая дверь`, at);
      }
      opened.add(id);
    }
    const plateIds = new Set(puzzle.plates.map((p) => p.id));
    for (const plate of puzzle.plates) {
      const bad = rectOk(plate.rect, true);
      if (bad) issues.error("Z2", `Плита ${puzzle.id}/${plate.id} лежит вне пола или под предметом (клетка ${bad[0]},${bad[1]}): токен на неё не встанет`, { ...where, at: bad });
    }
    if (puzzle.kind === "sequence") {
      if (!puzzle.order?.length) issues.error("Z2", `Головоломке «${puzzle.name}» (sequence) нужен порядок order`, at);
      for (const id of puzzle.order ?? []) if (!plateIds.has(id)) issues.error("Z2", `В order головоломки «${puzzle.name}» неизвестная плита ${id}`, at);
      if (puzzle.plates.length < 2) issues.error("Z2", `Головоломке «${puzzle.name}» нужно от 2 плит`, at);
    }
    if (puzzle.kind === "pressure" && puzzle.plates.length < 2) issues.error("Z2", `Командной головоломке «${puzzle.name}» нужно от 2 плит`, at);
    if (puzzle.kind === "levers") {
      if (!puzzle.target) issues.error("Z2", `Рычагам «${puzzle.name}» нужен target — какие рычаги включить`, at);
      for (const id of puzzle.target ?? []) if (!plateIds.has(id)) issues.error("Z2", `В target головоломки «${puzzle.name}» неизвестный рычаг ${id}`, at);
    }
    if (puzzle.kind === "search" && !puzzle.dc) issues.warn("Z2", `Для поиска «${puzzle.name}» не задан DC`, at);
    if (puzzle.kind === "search" && !puzzle.zone && !puzzle.note) issues.warn("Z2", `У поиска «${puzzle.name}» нет зоны (zone или note): найти его можно только вручную`, at);
    if (puzzle.zone) {
      const [zx, zy, zw, zh] = puzzle.zone;
      let cells = 0;
      for (let cy = Math.floor(zy); cy < Math.ceil(zy + zh - 1e-6); cy++) for (let cx = Math.floor(zx); cx < Math.ceil(zx + zw - 1e-6); cx++) if (walkable(cx, cy)) cells++;
      if (!cells) issues.error("Z2", `В зоне поиска «${puzzle.name}» нет проходимого пола: туда не встанет токен`, at);
    }
    if (puzzle.kind !== "search" && !puzzle.hint) issues.warn("Z3", `У головоломки «${puzzle.name}» нет подсказки для игроков`, at);
  }
  // D9: предмет не спрятан под другим. Порядок отрисовки тот же, что у фона и редактора (src/render/layers.ts):
  // если более поздний слой закрывает больше половины предмета, на картинке его не видно (маска под постаментом).
  {
    const layers = propLayers(level.props);
    const order = level.props.map((p, i) => ({ p, i, layer: layers[i] }));
    const after = (a: (typeof order)[number], b: (typeof order)[number]) => b.layer > a.layer || (b.layer === a.layer && b.i > a.i);
    const overlayOf = (q: ResolvedProp, p: ResolvedProp) => !!compositePart(assetIdOf(q))?.needsUnder?.some((n) => n.test.test(assetIdOf(p)));
    for (const a of order) {
      const p = a.p;
      if (isRug(p)) continue;
      const area = p.box[2] * p.box[3];
      for (const b of order) {
        const q = b.p;
        if (q === p || !after(a, b) || overlayOf(q, p) || q.box[2] * q.box[3] < area * 0.6) continue;
        // Вещь, положенная на мебель (сметана на тумбочке, череп на наковальне), закрывает её намеренно.
        if (b.layer === 2 && inside(q.center, p.box)) continue;
        // Одеяло-накладка ложится на подушки своей кровати так задумано (отворот одеяла ниже подушек).
        if (compositePart(assetIdOf(q))?.needsUnder && a.layer === 2) continue;
        const ix = Math.min(p.box[0] + p.box[2], q.box[0] + q.box[2]) - Math.max(p.box[0], q.box[0]);
        const iy = Math.min(p.box[1] + p.box[3], q.box[1] + q.box[3]) - Math.max(p.box[1], q.box[1]);
        if (ix > 0 && iy > 0 && ix * iy >= area * 0.6) {
          issues.warn("D9", `Предмет ${p.id} спрятан под ${q.id}: на картинке его не видно. Сдвиньте, уменьшите (size) или поставьте поверх`, { ...where, at: [p.center[0], p.center[1]] as Pt });
          break;
        }
      }
    }
  }
  for (const trap of level.traps) {
    const bad = rectOk(trap.rect, false);
    if (bad) issues.error("Z4", `Ловушка «${trap.name}» выходит за пол (клетка ${bad[0]},${bad[1]})`, { ...where, at: bad });
    if (!trap.detect) issues.info("Z4", `Ловушку «${trap.name}» нельзя заметить заранее: задайте detect`, { ...where, at: [trap.rect[0], trap.rect[1]] as Pt });
    if (trap.disarmDc && !trap.detect) issues.warn("Z4", `Ловушку «${trap.name}» обезвреживают только замеченной, а detect не задан`, { ...where, at: [trap.rect[0], trap.rect[1]] as Pt });
    // Z6: зона ловушки не накрывает предметы — иначе в Foundry она лежит поверх черепа или витрины, а не на полу перед ними.
    const [tx, ty, tw, th] = trap.rect;
    for (const p of level.props) {
      if (isRug(p) || hasTag(p, "rug", "carpet", "pelt", "fur", "hide", "runner", "mat")) continue;
      const ix = Math.min(tx + tw, p.box[0] + p.box[2]) - Math.max(tx, p.box[0]);
      const iy = Math.min(ty + th, p.box[1] + p.box[3]) - Math.max(ty, p.box[1]);
      if (ix > 0.15 && iy > 0.15 && ix * iy >= 0.2) {
        issues.warn("Z6", `Ловушка «${trap.name}» накрывает предмет ${p.id}: поставьте зону на свободный пол рядом с ним`, { ...where, at: [p.center[0], p.center[1]] as Pt });
      }
    }
    // Z8: источник — предмет этого этажа или точка на карте; зона поражения в границах карты.
    const at = { ...where, at: [tx, ty] as Pt };
    const onMap = ([x, y]: readonly number[]) => x >= 0 && y >= 0 && x <= level.cols && y <= level.rows;
    if (typeof trap.source === "string" && !level.props.some((p) => p.id === trap.source)) {
      issues.error("Z8", `Источник ловушки «${trap.name}» — предмет ${trap.source}, а его нет на этаже`, at);
    } else if (Array.isArray(trap.source) && !onMap(trap.source)) {
      issues.error("Z8", `Источник ловушки «${trap.name}» за краем карты (${trap.source.join(", ")})`, at);
    } else if (trap.source === undefined && trapPreset(trap.preset)?.source === "need") {
      issues.info("Z8", `Ловушке «${trap.name}» не указан источник: эффект возникнет прямо в зоне, а не вылетит из статуи или стены`, at);
    }
    if (trap.area) {
      const [ax, ay, aw, ah] = trap.area;
      if (!onMap([ax, ay]) || !onMap([ax + aw, ay + ah])) issues.error("Z8", `Зона поражения ловушки «${trap.name}» выходит за карту`, { ...where, at: [Math.max(0, ax), Math.max(0, ay)] as Pt });
    }
  }
  // Z7: телепорт — вход на полу, выход целиком на свободном полу (ядро ставит токен в случайную клетку выхода).
  const tpIds = new Set<string>();
  for (const tp of level.teleports) {
    const at = { ...where, at: [tp.from[0], tp.from[1]] as Pt };
    if (tpIds.has(tp.id)) issues.error("Z7", `Повторяется id телепорта «${tp.id}»`, at);
    tpIds.add(tp.id);
    const badFrom = rectOk(tp.from as [number, number, number, number], false);
    if (badFrom) issues.error("Z7", `Вход телепорта «${tp.name}» вне пола (клетка ${badFrom[0]},${badFrom[1]})`, { ...where, at: badFrom });
    const badTo = rectOk(tp.to as [number, number, number, number], true);
    if (badTo) issues.error("Z7", `Выход телепорта «${tp.name}» вне пола или под предметом (клетка ${badTo[0]},${badTo[1]}): токен встанет в стену`, { ...where, at: badTo });
    if (tp.back) {
      const badBack = rectOk(tp.from as [number, number, number, number], true);
      if (badBack) issues.error("Z7", `Обратный выход телепорта «${tp.name}» под предметом (клетка ${badBack[0]},${badBack[1]})`, { ...where, at: badBack });
    }
  }
  const propIds = new Set(level.props.map((p) => p.id));
  const lootAreas = new Set<number>();
  for (const loot of level.loot) {
    const a = areaAtPoint(level, loot.at[0], loot.at[1]);
    if (a < 0) issues.error("Z5", `Тайник «${loot.name}» стоит вне пола`, { ...where, at: loot.at as Pt });
    else lootAreas.add(a);
    if (loot.prop && !propIds.has(loot.prop)) issues.error("Z5", `Тайник «${loot.name}» ссылается на отсутствующий предмет ${loot.prop}`, { ...where, at: loot.at as Pt });
  }
  for (const area of level.areas) {
    if (!area.spec.secret) continue;
    const name = area.spec.name ?? area.spec.id;
    const at = { ...where, at: [area.bbox[0], area.bbox[1]] as Pt };
    if (area.spec.openTo.length) issues.error("Z1", `Тайная комната «${name}» открыта в соседнюю площадь через openTo`, at);
    const doors = level.openings.filter((o) => o.edges.some((key) => level.edges.get(key)?.areas.includes(area.index)));
    if (!doors.length) issues.error("Z1", `В тайную комнату «${name}» нет ни одного проёма`, at);
    for (const door of doors) {
      const hidden = door.spec.kind === "secret" || (door.spec.kind === "door" && door.spec.state === "locked");
      if (!hidden) issues.warn("Z1", `Тайная комната «${name}» видна: проём ${door.id} — обычная дверь`, at);
    }
    if (!lootAreas.has(area.index)) issues.warn("Z5", `В тайной комнате «${name}» нет тайника (loot)`, at);
  }
  for (const opening of level.openings) {
    if (opening.spec.kind === "secret") {
      const slide = secretSlide(level, opening);
      if (!slide.full) {
        issues.warn("Z1", `Плита потайной двери ${opening.id} не уходит в стену целиком: стены с обеих сторон короче проёма (${opening.length} кл.). Укоротите проём или продлите стену`, { ...where, at: [...opening.a] as Pt });
      }
    }
    if (opening.spec.kind === "secret" && !opened.has(opening.id)) {
      issues.info("Z1", `Потайную дверь ${opening.id} открывает ГМ после проверки (головоломки нет)`, { ...where, at: [...opening.a] as Pt });
    }
  }
}
