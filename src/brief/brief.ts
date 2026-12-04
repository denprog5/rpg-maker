// Сводка карты для мастера (человека или ИИ-мастера) — контракт rpg-maker ↔ iluha-gm, версия brief: 2.
// Две части: открытая gm-brief.json (лежит рядом с manifest.json, её может скачать и игрок) и тайная
// gm-brief.secret.json (папка gm-<случайное имя>, её находит только клиент ГМа). Мост склеивает их для ГМа.
// У каждой комнаты, двери, механизма и слота — постоянный адрес «карта/этаж/объект»: память мастера переживает пересборку.
import { parseEdge } from "../geometry/grid.ts";
import { HAZARD_PRESETS, checkDc, effectTarget } from "../../foundry-module/rpg-maker-bridge/scripts/rules.mjs";
import { levelDocId, levelElevation, MODULE_ID, stableId } from "../export/foundry.ts";
import { journalId, searchZone } from "../export/gameplay.ts";
import { arriveRegionId, hazardRects, hazardRegionId, mechanismRect, mechanismRegionId, portalRegionId, roofRect, soundId, stairRegionId, tileId } from "../export/mechanics.ts";
import { MOVE_BLOCKING, type ResolvedArea, type ResolvedLevel, type ResolvedMap } from "../spec/resolve.ts";
import type { EffectSpec, SlotSpec } from "../spec/schema.ts";
import { isCombatArea } from "../validate/validate.ts";
import { trapPlan } from "../export/trap-plan.ts";

export const BRIEF_VERSION = 2;

type Rect = [number, number, number, number];
type Side = "n" | "s" | "e" | "w";

export const addr = (map: string, level: string, id: string) => `${map}/${level}/${id}`;

/** Площадь клетки: индекс или −1. */
const areaAt = (level: ResolvedLevel, x: number, y: number) => {
  const cx = Math.floor(x), cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= level.cols || cy >= level.rows) return -1;
  return level.areaAt[cy * level.cols + cx];
};

/** Точка в тайной комнате: всё, что там стоит, игроки не видят — оно уходит в тайную часть сводки. */
const inSecret = (level: ResolvedLevel, x: number, y: number) => {
  const a = areaAt(level, x, y);
  return a >= 0 && !!level.areas[a].spec.secret;
};

/** Переход, о котором игроки не знают: скрытый (hidden) или стоящий в тайной комнате. */
export const portalConcealed = (level: ResolvedLevel, p: { hidden?: boolean; enter: readonly number[] }) =>
  !!p.hidden || inSecret(level, p.enter[0] + p.enter[2] / 2, p.enter[1] + p.enter[3] / 2);

/** Прямоугольники площади. */
const rectsOf = (area: ResolvedArea): Rect[] => (area.spec.rects ?? (area.spec.rect ? [area.spec.rect] : [])) as Rect[];

/** Комната, в которой точка, — её адрес. */
export function roomAt(map: ResolvedMap, level: ResolvedLevel, x: number, y: number): string | null {
  const a = areaAt(level, x, y);
  return a >= 0 ? addr(map.spec.id, level.id, level.areas[a].spec.id) : null;
}

/**
 * Точка метки (задания, зацепки): свободная клетка пола, без предмета, ближайшая к want; внутри площади areaIndex,
 * если она задана. Так метка не встаёт на стену или шкаф. Центр клетки, в клетках сетки.
 */
export function pinNear(level: ResolvedLevel, want: readonly number[], areaIndex?: number): [number, number] | null {
  const cells = areaIndex !== undefined && areaIndex >= 0 ? level.areas[areaIndex].cells : level.areas.flatMap((a) => a.cells);
  let best: [number, number] | null = null;
  let bd = Infinity;
  for (const c of cells) {
    if (level.blocked[c]) continue;
    const x = c % level.cols, y = Math.floor(c / level.cols);
    const d = (x + 0.5 - want[0]) ** 2 + (y + 0.5 - want[1]) ** 2;
    if (d < bd) { bd = d; best = [x + 0.5, y + 0.5]; }
  }
  return best;
}

const centerOf = (r: readonly number[]): [number, number] => [r[0] + r[2] / 2, r[1] + r[3] / 2];

/**
 * Комнаты, скрытые, пока не найден вход: потайные и те, куда с известных мест ведут только потайные двери и скрытые
 * переходы. Для каждой — что её открывает (until) и где поставить метку до находки (fallback: известная комната
 * у потайного входа) или null — тогда метку не показывать вовсе.
 */
function concealedRooms(map: ResolvedMap, level: ResolvedLevel, exits: Map<number, Exit[]>) {
  const index = new Map(level.areas.map((a) => [addr(map.spec.id, level.id, a.spec.id), a.index]));
  const seeds = new Set<number>();
  const add = (x: number, y: number) => { const i = areaAt(level, x, y); if (i >= 0 && !level.areas[i].spec.secret) seeds.add(i); };
  const routeLevel = map.spec.route?.level ?? map.levels[0].id;
  if (level.id === routeLevel) {
    if (map.spec.spawn) add(...centerOf(map.spec.spawn));
    for (const b of [map.spec.entrance, map.spec.exit]) if (b && (b.level ?? routeLevel) === level.id) {
      const mx = (b.a[0] + b.b[0]) / 2, my = (b.a[1] + b.b[1]) / 2;
      for (const [px, py] of [[mx + 0.5, my + 0.5], [mx - 0.5, my - 0.5], [mx + 0.5, my - 0.5], [mx - 0.5, my + 0.5]]) add(px, py);
    }
  }
  for (const p of level.portals) if (!p.hidden) add(...centerOf(p.arrive));
  for (const s of map.stairs) if (!s.hidden && s.levels.includes(level.id)) add(...centerOf(s.rect));
  if (!seeds.size) for (const a of level.areas) if (!a.spec.secret) seeds.add(a.index);
  const known = new Set(seeds);
  const queue = [...seeds];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of exits.get(cur) ?? []) {
      if (e.secret || !e.to) continue;
      const j = index.get(e.to);
      if (j !== undefined && !known.has(j) && !level.areas[j].spec.secret) { known.add(j); queue.push(j); }
    }
  }
  const out: { room: string; level: string; until: string[]; fallback: { room: string; pin: [number, number] | null } | null }[] = [];
  for (const area of level.areas) {
    if (known.has(area.index)) continue;
    const hidden = (exits.get(area.index) ?? []).filter((e) => e.secret);
    const until = hidden.map((e) => addr(map.spec.id, level.id, e.via.replace(/^(secret|portal):/, "")));
    let fallback: { room: string; pin: [number, number] | null } | null = null;
    for (const e of hidden) {
      const j = e.to ? index.get(e.to) : undefined;
      if (j === undefined || !known.has(j)) continue;
      const op = level.openings.find((o) => `secret:${o.id}` === e.via);
      const near = op ? [(op.a[0] + op.b[0]) / 2, (op.a[1] + op.b[1]) / 2] : centerOf(level.areas[j].bbox);
      fallback = { room: e.to!, pin: pinNear(level, near, j) };
      break;
    }
    out.push({ room: addr(map.spec.id, level.id, area.spec.id), level: level.id, until: [...new Set(until)], fallback });
  }
  return out;
}

/** Скрытые комнаты этажа (см. concealedRooms) — для меток заданий в сводке кампании. */
export function concealedOf(map: ResolvedMap, level: ResolvedLevel) {
  return concealedRooms(map, level, levelExits(map, level));
}

/**
 * Объект этажа по id → что это, в какой комнате и где поставить метку. Ищет комнаты, слоты, переходы, предметы,
 * тайники, механизмы, двери, здания и лестницы. Нет такого — null.
 */
export function objectPlace(map: ResolvedMap, level: ResolvedLevel, id: string): { kind: string; room: string | null; pin: [number, number] | null } | null {
  const near = (at: readonly number[], areaIndex?: number) => ({ room: roomAt(map, level, at[0], at[1]), pin: pinNear(level, at, areaIndex ?? areaAt(level, at[0], at[1])) });
  const area = level.areas.find((a) => a.spec.id === id);
  if (area) return { kind: "room", room: addr(map.spec.id, level.id, id), pin: pinNear(level, centerOf(area.bbox), area.index) };
  const slot = level.slots.find((x) => x.id === id);
  if (slot) { const p = slotPlace(map, level, slot); return { kind: "slot", room: p.room, pin: p.pin }; }
  const portal = level.portals.find((x) => x.id === id);
  if (portal) return { kind: "portal", room: roomAt(map, level, ...centerOf(portal.enter)), pin: pinNear(level, centerOf(portal.enter)) };
  const prop = level.props.find((x) => x.id === id);
  if (prop) return { kind: "prop", ...near(prop.center) };
  const loot = level.loot.find((x) => x.id === id);
  if (loot) return { kind: "cache", ...near(loot.at) };
  const mech = level.mechanisms.find((x) => x.id === id);
  if (mech) return { kind: "mechanism", ...near(centerOf(mechanismRect(level, mech))) };
  const op = level.openings.find((x) => x.id === id);
  if (op) {
    const mid = [(op.a[0] + op.b[0]) / 2, (op.a[1] + op.b[1]) / 2];
    return { kind: "door", room: null, pin: pinNear(level, mid) };
  }
  const b = level.buildings.find((x) => x.id === id);
  if (b) return { kind: "building", ...near(centerOf(b.rect)) };
  const st = map.stairs.find((x) => x.id === id && x.levels.includes(level.id));
  if (st) return { kind: "stairs", ...near(centerOf(st.rect)) };
  return null;
}

/** Сетка проходимости этажа строками: «.» — свободный пол, «#» — пол под предметом, « » — вне пола. */
export function walkGrid(level: ResolvedLevel): string {
  const rows: string[] = [];
  for (let y = 0; y < level.rows; y++) {
    let row = "";
    for (let x = 0; x < level.cols; x++) {
      const c = y * level.cols + x;
      row += level.areaAt[c] < 0 ? " " : level.blocked[c] ? "#" : ".";
    }
    rows.push(row);
  }
  return rows.join("\n");
}

/** Освещённость комнаты словом: тьма, полумрак, светло. */
function lightOf(map: ResolvedMap, level: ResolvedLevel, area: ResolvedArea): "dark" | "dim" | "bright" {
  if (map.spec.environment.globalLight || map.spec.environment.darkness < 0.25) return "bright";
  const n = level.lights.filter((l) => !l.off && areaAt(level, l.at[0], l.at[1]) === area.index).length;
  if (!n) return map.spec.environment.darkness >= 0.5 ? "dark" : "dim";
  return n * 30 >= area.cells.length ? "bright" : "dim";
}

interface Exit { to: string | null; via: string; state: string; side: Side; wallId?: string; secret?: boolean }

/** Выходы всех комнат этажа: двери и проходы между площадями, вход и выход карты, переходы на другие карты. */
function levelExits(map: ResolvedMap, level: ResolvedLevel) {
  const out = new Map<number, Exit[]>();
  const push = (a: number, e: Exit) => { if (a >= 0) (out.get(a) ?? out.set(a, []).get(a)!).push(e); };
  const room = (i: number) => (i >= 0 ? addr(map.spec.id, level.id, level.areas[i].spec.id) : null);
  const seen = new Set<string>();
  for (const edge of level.edges.values()) {
    const [a, b] = edge.areas;
    if (a === b) continue;
    const { o } = parseEdge(edge.key);
    // a — сверху или слева от ребра, b — снизу или справа.
    const sideA: Side = o === "h" ? "s" : "e";
    const sideB: Side = o === "h" ? "n" : "w";
    if (edge.opening !== undefined) {
      const op = level.openings[edge.opening];
      const key = `op:${op.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const kind = op.spec.kind;
      const state = kind === "secret" ? "secret" : kind === "door" ? op.spec.state : "open";
      const via = `${kind === "secret" ? "secret" : kind}:${op.id}`;
      const wallId = kind === "door" || kind === "secret" ? stableId(map.spec.id, level.id, "door", op.id) : undefined;
      push(a, { to: room(b), via, state, side: sideA, wallId, secret: kind === "secret" || undefined });
      push(b, { to: room(a), via, state, side: sideB, wallId, secret: kind === "secret" || undefined });
    }
  }
  // Открытые границы (openTo): проход без двери.
  for (const area of level.areas) {
    for (const other of area.spec.openTo) {
      const j = level.areas.find((x) => x.spec.id === other);
      if (!j) continue;
      push(area.index, { to: room(j.index), via: "open", state: "open", side: sideBetween(area, j) });
      push(j.index, { to: room(area.index), via: "open", state: "open", side: sideBetween(j, area) });
    }
  }
  const border = (def: { a: number[]; b: number[]; level?: string } | undefined, via: string) => {
    if (!def || (def.level ?? map.levels[0].id) !== level.id) return;
    const mx = (def.a[0] + def.b[0]) / 2, my = (def.a[1] + def.b[1]) / 2;
    for (const [px, py, side] of [[mx + 0.5, my + 0.5, "n"], [mx - 0.5, my - 0.5, "s"], [mx + 0.5, my - 0.5, "w"], [mx - 0.5, my + 0.5, "e"]] as const) {
      const i = areaAt(level, px, py);
      if (i >= 0) { push(i, { to: null, via, state: "open", side: side as Side }); return; }
    }
  };
  border(map.spec.entrance, "entrance");
  border(map.spec.exit, "exit");
  for (const p of level.portals) {
    const i = areaAt(level, p.enter[0] + p.enter[2] / 2, p.enter[1] + p.enter[3] / 2);
    push(i, { to: null, via: `portal:${p.id}`, state: p.hidden ? "secret" : p.lock ? "locked" : "open", side: p.facing ?? "n", secret: p.hidden || undefined });
  }
  return out;
}

function sideBetween(a: ResolvedArea, b: ResolvedArea): Side {
  const ca = [a.bbox[0] + a.bbox[2] / 2, a.bbox[1] + a.bbox[3] / 2];
  const cb = [b.bbox[0] + b.bbox[2] / 2, b.bbox[1] + b.bbox[3] / 2];
  const dx = cb[0] - ca[0], dy = cb[1] - ca[1];
  return Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "e" : "w") : dy > 0 ? "s" : "n";
}

/** Слот: адрес комнаты и клетки, куда можно поставить фишки. */
function slotPlace(map: ResolvedMap, level: ResolvedLevel, slot: SlotSpec) {
  const area = slot.area ? level.areas.find((a) => a.spec.id === slot.area) : undefined;
  const prop = slot.prop ? level.props.find((p) => p.id === slot.prop) : undefined;
  const at = slot.at ?? (slot.rect ? centerOf(slot.rect) : prop ? prop.center : area ? centerOf(area.bbox) : undefined);
  const room = area ? addr(map.spec.id, level.id, area.spec.id) : at ? roomAt(map, level, at[0], at[1]) : null;
  const areaIndex = area?.index ?? (at ? areaAt(level, at[0], at[1]) : -1);
  return { room, at: at ?? null, rect: slot.rect ?? (area ? area.bbox : null), pin: at ? pinNear(level, at, areaIndex) : null };
}

export interface BuiltBrief {
  open: Record<string, unknown>;
  secret: Record<string, unknown>;
}

/** Строит обе части сводки по разрешённой карте. buildHash — хеш сборки (тот же, что в manifest.json). */
export function buildBrief(map: ResolvedMap, buildHash: string): BuiltBrief {
  const { spec } = map;
  const mapId = spec.id;
  const A = (level: ResolvedLevel, id: string) => addr(mapId, level.id, id);
  const open: Record<string, any> = {
    brief: BRIEF_VERSION, map: mapId, name: spec.name, build: buildHash, scale: spec.scale, genre: spec.genre,
    partyLevel: spec.partyLevel ?? null, party: spec.party,
    grid: { cols: spec.grid.cols, rows: spec.grid.rows, cell: spec.grid.cell, distance: spec.grid.distance, units: spec.grid.units },
    environment: spec.environment,
    levels: [], rooms: [], doors: [], portals: [], stairs: [], mechanisms: [], hazards: [], caches: [], cover: [], lights: [], tiles: [],
    buildings: [], states: [], ambience: spec.ambience ?? null,
    entrance: spec.entrance ?? null, exit: spec.exit ?? null, spawn: spec.spawn ?? null,
    engines: null
  };
  const secret: Record<string, any> = {
    brief: BRIEF_VERSION, map: mapId, build: buildHash,
    gm: spec.gm ?? null, references: spec.references,
    rooms: {}, secretRooms: [], doors: [], portals: [], stairs: [], mechanisms: {}, hiddenMechanisms: [], puzzles: [], traps: [],
    caches: [], hiddenCaches: [], slots: [], states: [], hazards: [], cover: [], lights: [], concealed: [], journal: journalId({ stableId, mapId })
  };

  open.levels = map.levels.map((level) => ({
    id: level.id, addr: `${mapId}/${level.id}`, name: level.spec.name, elevation: levelElevation(map, level), foundryId: levelDocId(mapId, level),
    walk: walkGrid(level)
  }));

  for (const level of map.levels) {
    const exits = levelExits(map, level);
    for (const area of level.areas) {
      const s = area.spec;
      const all = exits.get(area.index) ?? [];
      const room = {
        addr: A(level, s.id), id: s.id, level: level.id, name: s.name ?? null, kind: s.kind, function: s.function,
        rects: rectsOf(area), bbox: area.bbox, cells: area.cells.length, light: lightOf(map, level, area), combat: isCombatArea(area),
        quiet: s.quiet ?? false, mood: s.mood ?? null, read: s.read ?? null, theme: s.theme ?? null,
        pin: pinNear(level, centerOf(area.bbox), area.index),
        // Открыто — только видимые выходы; потайные двери и скрытые переходы — в тайной части.
        exits: all.filter((e) => !e.secret).map(({ secret: _s, ...e }) => e)
      };
      if (s.secret) {
        secret.secretRooms.push({ ...room, exits: all, notes: s.notes ?? null, secrets: s.secrets });
        continue;
      }
      open.rooms.push(room);
      const hiddenExits = all.filter((e) => e.secret);
      if (s.notes || s.secrets.length || hiddenExits.length) secret.rooms[room.addr] = { notes: s.notes ?? null, secrets: s.secrets, exits: hiddenExits };
    }
    secret.concealed.push(...concealedRooms(map, level, exits));

    for (const op of level.openings) {
      if (op.spec.kind !== "door" && op.spec.kind !== "secret") continue;
      const door = {
        addr: A(level, op.id), id: op.id, level: level.id, kind: op.spec.kind, state: op.spec.state, a: op.a, b: op.b,
        wallId: stableId(mapId, level.id, "door", op.id), label: op.spec.label ?? null
      };
      if (op.spec.kind === "secret") secret.doors.push(door);
      else open.doors.push({ ...door, label: null });
      // Подпись двери ГМа может выдать тайну («Плита под ложем — Приданое»): она только в тайной части.
      if (op.spec.kind !== "secret" && op.spec.label) (secret.rooms[`door:${door.addr}`] = { label: op.spec.label });
    }

    for (const p of level.portals) {
      const portal = {
        addr: A(level, p.id), id: p.id, level: level.id, name: p.name ?? null, kind: p.kind, enter: p.enter, arrive: p.arrive,
        facing: p.facing ?? null, mode: p.mode ?? null, ask: p.ask, oneWay: p.oneWay, room: roomAt(map, level, p.enter[0] + p.enter[2] / 2, p.enter[1] + p.enter[3] / 2),
        pin: pinNear(level, centerOf(p.enter)),
        lock: p.lock ? { key: p.lock.key ?? null, dc: p.lock.check ? checkDc(p.lock.check.severity) : null } : null,
        regionId: portalRegionId({ stableId, mapId }, level.id, p.id), arriveRegionId: arriveRegionId({ stableId, mapId }, level.id, p.id)
      };
      // Скрытый переход и переход в тайной комнате — только мастеру.
      if (portalConcealed(level, p)) secret.portals.push({ ...portal, hidden: p.hidden, condition: p.condition ?? null });
      else {
        open.portals.push(portal);
        if (p.condition) secret.rooms[`portal:${portal.addr}`] = { condition: p.condition };
      }
    }

    for (const m of level.mechanisms) {
      const r = mechanismRect(level, m);
      const mech = {
        addr: A(level, m.id), id: m.id, level: level.id, name: m.name, kind: m.kind, use: m.use, states: m.states, initial: m.initial ?? m.states[0],
        cycle: m.cycle, rect: r, prop: m.prop ?? null, room: roomAt(map, level, r[0] + r[2] / 2, r[1] + r[3] / 2), regionId: mechanismRegionId({ stableId, mapId }, level.id, m.id)
      };
      const effects = Object.fromEntries(Object.entries(m.effects).map(([state, list]) => [state, list.map((e) => effectDoc(map, level, e))]));
      const hiddenPart = { effects, check: m.check ? { ...m.check, dc: checkDc(m.check.severity) } : null, item: m.item ?? null, label: m.label ?? null };
      if (m.hidden || inSecret(level, ...centerOf(r))) secret.hiddenMechanisms.push({ ...mech, ...hiddenPart, hidden: m.hidden });
      else { open.mechanisms.push(mech); secret.mechanisms[mech.addr] = hiddenPart; }
    }

    for (const h of level.hazards) {
      const hz = {
        addr: A(level, h.id), id: h.id, level: level.id, name: h.name ?? HAZARD_PRESETS[h.preset].name, preset: h.preset, severity: h.severity,
        rects: hazardRects(h), active: h.active, regionId: hazardRegionId({ stableId, mapId }, level.id, h.id)
      };
      // Выключенная зона — заготовка автора (обвал под люстрой): игроки о ней не знают.
      const first = hazardRects(h)[0];
      if (h.active && !(first && inSecret(level, ...centerOf(first)))) open.hazards.push(hz); else secret.hazards.push(hz);
    }

    for (const puzzle of level.puzzles) {
      secret.puzzles.push({
        addr: A(level, puzzle.id), id: puzzle.id, level: level.id, name: puzzle.name, kind: puzzle.kind,
        plates: puzzle.plates.map((pl) => ({
          id: pl.id, label: pl.label ?? pl.id, rect: pl.rect, use: pl.use ?? (puzzle.kind === "levers" ? "click" : "step"),
          regionId: stableId(mapId, level.id, "plate", puzzle.id, pl.id)
        })),
        order: puzzle.order ?? null, target: puzzle.target ?? null, when: puzzle.when ?? null,
        opens: puzzle.opens.map((id) => ({ door: A(level, id), wallId: stableId(mapId, level.id, "door", id) })),
        effects: puzzle.effects.map((e) => effectDoc(map, level, e)), hint: puzzle.hint ?? null, solution: puzzle.solution, success: puzzle.success ?? null,
        dc: puzzle.dc ?? null, skill: puzzle.skill ?? null, zone: searchZone(level, puzzle) ?? null,
        room: puzzle.plates[0] ? roomAt(map, level, puzzle.plates[0].rect[0] + 0.5, puzzle.plates[0].rect[1] + 0.5) : puzzle.note ? roomAt(map, level, puzzle.note[0], puzzle.note[1]) : null
      });
    }

    for (const t of level.traps) {
      const plan = trapPlan(level, t);
      secret.traps.push({
        addr: A(level, t.id), id: t.id, level: level.id, name: t.name, preset: t.preset ?? null, severity: t.severity ?? null,
        rect: t.rect, area: plan.area, source: plan.source?.at ?? null, save: t.save ?? null, attack: t.attack ?? null, damage: t.damage ?? null,
        status: t.status, push: t.push ?? null, detect: t.detect ?? null, disarmDc: t.disarmDc ?? null, clue: t.clue ?? null, disarm: t.disarm ?? null,
        text: t.text ?? null, once: t.once, drop: t.drop?.to ?? null, room: roomAt(map, level, t.rect[0] + t.rect[2] / 2, t.rect[1] + t.rect[3] / 2),
        regionId: stableId(mapId, level.id, "trap", t.id), dasRegionId: stableId(mapId, level.id, "das-trap", t.id)
      });
    }

    for (const l of level.loot) {
      const cache = {
        addr: A(level, l.id), id: l.id, level: level.id, name: l.name, at: l.at, prop: l.prop ?? null, room: roomAt(map, level, l.at[0], l.at[1]),
        regionId: stableId(mapId, level.id, "das-container", l.prop && level.props.some((p) => p.id === l.prop) ? l.prop : `loot-${l.id}`)
      };
      const roomSecret = level.areas[areaAt(level, l.at[0], l.at[1])]?.spec.secret;
      const full = { ...cache, tier: l.tier ?? null, tags: l.tags, items: l.items, mode: l.mode ?? (l.items.length ? "fixed" : "open"), lock: l.lock ?? null, notes: l.notes ?? null };
      if (l.hidden || roomSecret) secret.hiddenCaches.push(full);
      else { open.caches.push(cache); secret.caches.push(full); }
    }

    for (const slot of level.slots) {
      const place = slotPlace(map, level, slot);
      secret.slots.push({ addr: A(level, slot.id), level: level.id, ...slot, room: place.room, at: place.at, rect: place.rect, pin: place.pin });
    }

    for (const p of level.props) {
      if (p.cover === "none" && !p.difficult) continue;
      (inSecret(level, p.center[0], p.center[1]) ? secret.cover : open.cover)
        .push({ level: level.id, prop: p.id, box: p.box, cover: p.cover, difficult: p.difficult, room: roomAt(map, level, p.center[0], p.center[1]) });
    }
    for (const l of level.lights) {
      (inSecret(level, l.at[0], l.at[1]) ? secret.lights : open.lights)
        .push({ id: l.id, level: level.id, at: l.at, preset: l.preset, off: !!l.off, room: roomAt(map, level, l.at[0], l.at[1]) });
    }
    for (const t of level.tiles) open.tiles.push({ id: t.id, level: level.id, rect: t.rect, hidden: t.hidden, tileId: tileId({ stableId, mapId }, level.id, t.id) });
    for (const r of level.roofs) open.tiles.push({ id: r.id, level: level.id, rect: roofRect(level, r), roof: true, tileId: tileId({ stableId, mapId }, level.id, r.id) });
    for (const b of level.buildings) {
      open.buildings.push({
        addr: A(level, b.id), id: b.id, level: level.id, name: b.name ?? null, purpose: b.purpose, rect: b.rect, interior: b.interior,
        areas: b.areas.map((a) => A(level, a)), portal: b.portal ? A(level, b.portal) : null, template: b.template ?? null
      });
      if (b.notes) secret.rooms[`building:${A(level, b.id)}`] = { notes: b.notes };
    }
  }

  for (const s of map.stairs) {
    const stair = {
      addr: addr(mapId, s.levels[0], s.id), id: s.id, name: s.name ?? null, kind: s.kind, rect: s.rect, levels: s.levels,
      check: s.check ? { skill: s.check.skill, dc: checkDc(s.check.severity), text: s.check.text ?? null } : null,
      regionId: stairRegionId({ stableId, mapId }, s.id)
    };
    const tucked = s.levels.some((id) => { const l = map.levels.find((x) => x.id === id); return !!l && inSecret(l, ...centerOf(s.rect)); });
    if (s.hidden || tucked) secret.stairs.push({ ...stair, hidden: s.hidden }); else open.stairs.push(stair);
  }
  open.states = map.states.map((s) => ({ id: s.id, name: s.name, group: s.group ?? null, initial: s.initial }));
  secret.states = map.states.map((st) => ({ ...st, effects: st.effects.map((e) => effectDoc(map, undefined, e)), off: (st.off ?? []).map((e) => effectDoc(map, undefined, e)) }));
  open.module = MODULE_ID;
  return { open, secret };
}

/**
 * Эффект с адресом документа Foundry: мост не считает id сам, а берёт готовый. Этаж эффекта — свой или этаж владельца;
 * для состояний карты без этажа ищется первый этаж, где есть цель.
 */
export function effectDoc(map: ResolvedMap, level: ResolvedLevel | undefined, e: EffectSpec) {
  const mapId = map.spec.id;
  const target = effectTarget(e as Record<string, unknown>);
  const id = target ? String((e as Record<string, unknown>)[target]) : "";
  const has = (l: ResolvedLevel) => {
    switch (target) {
      case "door": return l.openings.some((o) => o.id === id);
      case "region": return l.spec.regions.some((r) => r.id === id);
      case "tile": return l.tiles.some((t) => t.id === id) || l.roofs.some((r) => r.id === id);
      case "light": return l.lights.some((x) => x.id === id);
      case "sound": return l.sounds.some((x) => x.id === id);
      case "hazard": return l.hazards.some((x) => x.id === id);
      case "portal": return l.portals.some((x) => x.id === id);
      case "mechanism": return l.mechanisms.some((x) => x.id === id);
      case "reveal": return revealDoc(map, l, id) !== null;
      default: return false;
    }
  };
  const lv = (e.level ? map.levels.find((l) => l.id === e.level) : undefined) ?? (level && has(level) ? level : map.levels.find(has)) ?? level;
  const L = lv?.id ?? "";
  let doc: { type: string; id: string; extra?: string } | null = null;
  switch (target) {
    case "door": doc = { type: "Wall", id: stableId(mapId, L, "door", id) }; break;
    case "region": doc = { type: "Region", id: stableId(mapId, L, "region", id) }; break;
    case "tile": doc = { type: "Tile", id: tileId({ stableId, mapId }, L, id) }; break;
    case "light": doc = { type: "AmbientLight", id: stableId(mapId, L, "light", id) }; break;
    case "sound": doc = lv?.sounds.some((x) => x.id === id) ? { type: "AmbientSound", id: soundId({ stableId, mapId }, L, id) } : null; break;
    case "hazard": doc = { type: "Region", id: hazardRegionId({ stableId, mapId }, L, id) }; break;
    case "portal": doc = { type: "Region", id: portalRegionId({ stableId, mapId }, L, id) }; break;
    case "mechanism": doc = { type: "Mechanism", id: addr(mapId, L, id) }; break;
    case "reveal": doc = lv ? revealDoc(map, lv, id) : null; break;
    default: doc = null;
  }
  return { ...e, target, id, level: L || null, doc };
}

/** Что открыть по эффекту reveal: регион перехода, механизма, опасной зоны, тайника, лестницы или стену потайной двери. */
function revealDoc(map: ResolvedMap, level: ResolvedLevel, id: string): { type: string; id: string } | null {
  const mapId = map.spec.id;
  if (level.portals.some((p) => p.id === id)) return { type: "Region", id: portalRegionId({ stableId, mapId }, level.id, id) };
  if (level.mechanisms.some((m) => m.id === id)) return { type: "Region", id: mechanismRegionId({ stableId, mapId }, level.id, id) };
  if (level.hazards.some((h) => h.id === id)) return { type: "Region", id: hazardRegionId({ stableId, mapId }, level.id, id) };
  if (level.openings.some((o) => o.id === id)) return { type: "Wall", id: stableId(mapId, level.id, "door", id) };
  const loot = level.loot.find((l) => l.id === id);
  if (loot) return { type: "Region", id: stableId(mapId, level.id, "das-container", loot.prop && level.props.some((p) => p.id === loot.prop) ? loot.prop : `loot-${loot.id}`) };
  if (map.stairs.some((s) => s.id === id && s.levels.includes(level.id))) return { type: "Region", id: stairRegionId({ stableId, mapId }, id) };
  return null;
}

/** Тайные строки карты: решения, заметки, тайны комнат, роли и пожелания слотов. Ни одна не должна попасть в открытое (T1, T2). */
export function secretStrings(map: ResolvedMap): string[] {
  const out: string[] = [];
  const add = (v: unknown) => { if (typeof v === "string" && v.trim().length >= 6) out.push(v.trim()); };
  add(map.spec.gm?.summary);
  map.spec.gm?.tips.forEach(add);
  for (const level of map.levels) {
    for (const a of level.areas) { add(a.spec.notes); a.spec.secrets.forEach(add); }
    for (const p of level.puzzles) add(p.solution);
    for (const s of level.slots) { add(s.hint); add(s.notes); add(s.signature?.concept); s.signature?.traits.forEach(add); if (typeof s.fixed === "string") add(s.fixed); else add(s.fixed?.name); }
    for (const l of level.loot) { add(l.notes); }
    for (const p of level.portals) add(p.condition);
    // Подпись двери ГМа и реплики «только мастеру» (say с gm: true) тоже не для игроков.
    for (const o of level.openings) add(o.spec.label);
    const says = (list: EffectSpec[] = []) => list.forEach((e) => { if (e.gm) add(e.say); });
    for (const m of level.mechanisms) Object.values(m.effects).forEach(says);
    for (const p of level.puzzles) says(p.effects);
    for (const b of level.buildings) add(b.notes);
  }
  for (const st of map.states) for (const e of [...st.effects, ...(st.off ?? [])]) if (e.gm) add(e.say);
  return [...new Set(out)];
}
