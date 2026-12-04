// Проверки rpg-maker 2 для одной карты: слоты (S), механизмы (M), опасные зоны (H), крыши (R), бюджет сцены (B),
// тайное (T1), лестницы (L4), переходы (L2 в пределах карты) и ссылки fixed (K2). Правила кампании — src/campaign/check.ts.
import { EFFECT_TARGETS, effectTarget } from "../../foundry-module/rpg-maker-bridge/scripts/rules.mjs";
import type { Pt } from "../geometry/grid.ts";
import { lookupAsset } from "../library/pack.ts";
import type { ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";
import type { EffectSpec } from "../spec/schema.ts";
import { hazardRects, mechanismRect, roofRect } from "../export/mechanics.ts";
import { secretStrings } from "../brief/brief.ts";
import type { IssueList } from "./issues.ts";
import { bfs, isCombatArea, type LevelReport } from "./validate.ts";

type Rect = readonly [number, number, number, number] | readonly number[];

/** Пределы бюджета сцены (B1). Предварительные: уточняются замером в живом мире на слабом устройстве и в окне хоста. */
export const SCENE_BUDGET = { walls: 4000, lights: 150, regions: 300, tiles: 250, sounds: 60 };

const cellsOf = ([x, y, w, h]: Rect, visit: (cx: number, cy: number) => void) => {
  for (let cy = Math.floor(y); cy < Math.ceil(y + h - 1e-6); cy++) for (let cx = Math.floor(x); cx < Math.ceil(x + w - 1e-6); cx++) visit(cx, cy);
};

function helpers(level: ResolvedLevel) {
  const floor = (x: number, y: number) => x >= 0 && y >= 0 && x < level.cols && y < level.rows && level.areaAt[y * level.cols + x] >= 0;
  const walkable = (x: number, y: number) => floor(x, y) && !level.blocked[y * level.cols + x];
  const freeCells = (r: Rect) => { let n = 0; cellsOf(r, (x, y) => { if (walkable(x, y)) n++; }); return n; };
  const allFloor = (r: Rect) => { let ok = true; cellsOf(r, (x, y) => { if (!floor(x, y)) ok = false; }); return ok; };
  const onMap = (r: Rect) => r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= level.cols + 1e-6 && r[1] + r[3] <= level.rows + 1e-6;
  return { floor, walkable, freeCells, allFloor, onMap };
}

export function validateV2(map: ResolvedMap, issues: IssueList, reports: LevelReport[]) {
  const levelById = new Map(map.levels.map((l) => [l.id, l]));
  const stateIds = new Set(map.states.map((s) => s.id));
  const mechanisms = new Map(map.levels.flatMap((l) => l.mechanisms.map((m) => [m.id, m] as const)));

  // ── Ссылки эффектов (M1) ──
  const checkEffect = (e: EffectSpec, level: ResolvedLevel | undefined, where: string, at?: Pt) => {
    const extra = { level: level?.id, at };
    const target = effectTarget(e as Record<string, unknown>);
    if (!target) return;
    const allowed = EFFECT_TARGETS[target];
    if (allowed && e.set !== undefined && !allowed.includes(e.set)) issues.error("M1", `${where}: ${target} не принимает set: ${e.set} (можно ${allowed.join(", ")})`, extra);
    if (allowed && e.set === undefined && target !== "sound") issues.error("M1", `${where}: у эффекта ${target} нет set`, extra);
    const lv = e.level ? levelById.get(e.level) : undefined;
    if (e.level && !lv) { issues.error("M1", `${where}: нет этажа ${e.level}`, extra); return; }
    const scope = lv ? [lv] : map.levels;
    const id = (e as Record<string, unknown>)[target] as string;
    const exists = (pick: (l: ResolvedLevel) => string[]) => scope.some((l) => pick(l).includes(id));
    let ok = true;
    switch (target) {
      case "door": ok = exists((l) => l.openings.filter((o) => o.spec.kind === "door" || o.spec.kind === "secret").map((o) => o.id)); break;
      case "region": ok = exists((l) => l.spec.regions.map((r) => r.id)); break;
      case "tile": ok = exists((l) => [...l.tiles.map((t) => t.id), ...l.roofs.map((r) => r.id)]); break;
      case "light": ok = exists((l) => l.lights.map((x) => x.id)); break;
      case "sound": ok = exists((l) => l.sounds.map((s) => s.id)) || /[./]/.test(id); break;
      case "hazard": ok = exists((l) => l.hazards.map((h) => h.id)); break;
      case "portal": ok = exists((l) => l.portals.map((p) => p.id)); break;
      case "state": ok = stateIds.has(id); break;
      case "mechanism": {
        const m = mechanisms.get(id);
        ok = !!m;
        if (e.set === undefined) issues.error("M1", `${where}: у эффекта mechanism нет set — в какое состояние перевести ${id}`, extra);
        if (m && e.set !== undefined && !m.states.includes(e.set)) issues.error("M1", `${where}: у механизма ${id} нет состояния ${e.set} (${m.states.join(", ")})`, extra);
        break;
      }
      case "reveal": ok = exists((l) => [...l.portals.map((p) => p.id), ...l.mechanisms.map((m) => m.id), ...l.openings.map((o) => o.id), ...l.loot.map((x) => x.id), ...l.hazards.map((h) => h.id)])
        || map.stairs.some((s) => s.id === id) || id.includes("/"); break;
      default: ok = true;
    }
    if (!ok) issues.error("M1", `${where}: ${target} «${id}» нет на карте`, extra);
  };

  for (const level of map.levels) {
    const { floor, walkable, freeCells, allFloor, onMap } = helpers(level);
    const where = { level: level.id };
    const report = reports.find((r) => r.level === level.id);
    // Адрес «карта/этаж/объект» один на этаж: комнаты, предметы, тайники, проёмы и здания занимают имена раньше
    // слотов, переходов, механизмов и зон — иначе адрес из кампании укажет не на тот объект.
    const ids = new Map<string, string>();
    for (const a of level.areas) ids.set(a.spec.id, "комнаты");
    for (const b of level.buildings) if (!ids.has(b.id)) ids.set(b.id, "здания");
    for (const o of level.openings) if (!ids.has(o.id)) ids.set(o.id, "проёма");
    for (const l of level.loot) if (!ids.has(l.id)) ids.set(l.id, "тайника");
    for (const p of level.props) if (p.id && !ids.has(p.id)) ids.set(p.id, "предмета");
    const unique = (kind: string, id: string, rule: string) => {
      if (ids.has(id)) issues.error(rule, `id «${id}» уже занят (${ids.get(id)}): у ${kind} должен быть свой адрес`, where);
      else ids.set(id, kind);
    };

    // ── Слоты (S1, S2, S3, K2) ──
    const areaIds = new Set(level.areas.map((a) => a.spec.id));
    for (const s of level.slots) {
      unique("слота", s.id, "S1");
      const at = { ...where, at: (s.at ?? (s.rect ? [s.rect[0], s.rect[1]] : undefined)) as Pt | undefined };
      if (s.area && !areaIds.has(s.area)) issues.error("S1", `Слот ${s.id}: нет комнаты ${s.area}`, at);
      if (!s.at && !s.rect && !s.area && !s.prop) issues.error("S1", `Слоту ${s.id} нужна точка at, область rect, комната area или предмет prop`, at);
      if (s.at && !walkable(Math.floor(s.at[0]), Math.floor(s.at[1]))) issues.error("S1", `Слот ${s.id} стоит вне пола или под предметом (${s.at.join(",")}): фишку туда не поставить`, at);
      if (s.rect && !freeCells(s.rect)) issues.error("S1", `В области слота ${s.id} нет свободного пола`, at);
      for (const p of s.path ?? []) if (!walkable(Math.floor(p[0]), Math.floor(p[1]))) issues.error("S1", `Маршрут патруля ${s.id} проходит вне пола или через предмет (${p.join(",")})`, { ...where, at: p as Pt });
      if (s.mode === "fixed" && ["inhabitant", "encounter"].includes(s.kind) && !s.fixed && !s.signature) {
        issues.warn("K2", `Слот ${s.id} закреплён (fixed), но не указано существо: fixed — UUID или имя с источником`, at);
      }
      if (s.mode === "hint" && !s.hint && !s.signature && !s.fixed) issues.info("S1", `Слот ${s.id} в режиме hint без пожелания hint`, at);
      if (s.prop && !level.props.some((p) => p.id === s.prop)) issues.warn("S1", `Слот ${s.id}: нет предмета ${s.prop}`, at);
    }
    for (const l of level.loot) if (l.mode === "fixed" && !l.items.length) issues.warn("K2", `Тайник «${l.name}» закреплён (fixed), но вещей items нет`, { ...where, at: l.at as Pt });
    for (const area of level.areas) {
      if (!isCombatArea(area) || area.spec.secret || area.spec.quiet) continue;
      const has = level.slots.some((s) => s.kind === "encounter" && (s.area === area.spec.id
        || (s.at && level.areaAt[Math.floor(s.at[1]) * level.cols + Math.floor(s.at[0])] === area.index)
        || (s.rect && level.areaAt[Math.floor(s.rect[1] + s.rect[3] / 2) * level.cols + Math.floor(s.rect[0] + s.rect[2] / 2)] === area.index)));
      if (!has) issues.warn("S2", `В боевой комнате «${area.spec.name ?? area.spec.id}» нет слота encounter: мастер заполнит пустоту выдумкой. Добавьте слот или пометку quiet: true`, { ...where, at: [area.bbox[0], area.bbox[1]] });
    }

    // ── Переходы (L2 в пределах карты) ──
    for (const p of level.portals) {
      unique("перехода", p.id, "L1");
      const at = { ...where, at: [p.enter[0], p.enter[1]] as Pt };
      if (!onMap(p.enter) || !onMap(p.arrive)) { issues.error("L2", `Переход ${p.id} выходит за карту`, at); continue; }
      if (!allFloor(p.enter)) issues.error("L2", `Вход перехода ${p.id} лежит вне пола`, at);
      const free = freeCells(p.arrive);
      // На глобальной карте группа — одна фишка.
      const need = map.spec.scale === "overland" ? 1 : map.spec.party;
      if (free < need) issues.error("L2", `Клетки прибытия перехода ${p.id}: свободно ${free}, а группа ${need}`, { ...where, at: [p.arrive[0], p.arrive[1]] });
      if (p.lock?.key === "" ) issues.error("L2", `У замка перехода ${p.id} пустой ключ`, at);
    }

    // ── Механизмы (M1) ──
    for (const m of level.mechanisms) {
      unique("механизма", m.id, "M1");
      const r = mechanismRect(level, m);
      const at = { ...where, at: [r[0], r[1]] as Pt };
      if (m.prop && !level.props.some((p) => p.id === m.prop)) issues.error("M1", `Механизм ${m.id}: предмета ${m.prop} нет на этаже`, at);
      if (!onMap(r)) issues.error("M1", `Механизм ${m.id} за краем карты`, at);
      if (m.initial && !m.states.includes(m.initial)) issues.error("M1", `Механизм ${m.id}: начальное состояние ${m.initial} не из ${m.states.join(", ")}`, at);
      for (const state of Object.keys(m.effects)) if (!m.states.includes(state)) issues.error("M1", `Механизм ${m.id}: эффекты для неизвестного состояния ${state}`, at);
      for (const [state, list] of Object.entries(m.effects)) list.forEach((e, i) => checkEffect(e, level, `Механизм ${m.id} → ${state} #${i + 1}`, at.at));
      if (m.use === "item" && !m.item) issues.warn("M1", `Механизм ${m.id} работает от предмета (use: item), но item не задан`, at);
      // Дотянуться: рядом с механизмом есть свободная клетка.
      let reach = false;
      cellsOf([r[0] - m.reach, r[1] - m.reach, r[2] + 2 * m.reach, r[3] + 2 * m.reach], (x, y) => { if (walkable(x, y)) reach = true; });
      if (!reach) issues.error("M1", `К механизму ${m.id} не подойти: вокруг нет свободного пола`, at);
      if (m.use === "step" && !freeCells(r)) issues.error("M1", `На механизм-плиту ${m.id} не встать: под ним нет свободного пола`, at);
    }
    for (const p of level.puzzles) {
      for (const e of p.effects) checkEffect(e, level, `Головоломка ${p.id}`);
      for (const term of [...(p.when?.all ?? []), ...(p.when?.any ?? []), ...(p.when?.none ?? [])]) {
        const [id, state] = term.split(":").map((x) => x.trim());
        const m = mechanisms.get(id);
        if (!m) issues.error("M1", `Условие головоломки ${p.id}: нет механизма ${id}`, where);
        else if (!m.states.includes(state)) issues.error("M1", `Условие головоломки ${p.id}: у механизма ${id} нет состояния ${state}`, where);
      }
      if (p.kind === "condition" && !(p.when?.all?.length || p.when?.any?.length)) issues.error("M1", `Головоломке ${p.id} (condition) нужно условие when`, where);
    }

    // ── M2: механизм не запирает группу ──
    const blockingDoors = (m: (typeof level.mechanisms)[number], state: string) => {
      const set = new Set<number>();
      for (const e of m.effects[state] ?? []) {
        if (e.door === undefined || (e.level && e.level !== level.id)) continue;
        if (e.set !== "locked" && e.set !== "secret") continue;
        const op = level.openings.find((o) => o.id === e.door);
        if (op) set.add(op.index);
      }
      return set;
    };
    const exitCells: Pt[] = [];
    pushStarts(level.entrance, walkable, exitCells);
    pushStarts(level.exit, walkable, exitCells);
    for (const p of level.portals) cellsOf(p.enter, (x, y) => { if (walkable(x, y)) exitCells.push([x, y]); });
    for (const s of map.stairs) if (s.levels.includes(level.id)) cellsOf(s.rect, (x, y) => { if (walkable(x, y)) exitCells.push([x, y]); });
    if (exitCells.length) {
      for (const m of level.mechanisms) {
        if (m.cycle) continue;
        for (const state of m.states) {
          const closed = blockingDoors(m, state);
          if (!closed.size) continue;
          const r = mechanismRect(level, m);
          const starts: Pt[] = [];
          cellsOf([r[0] - m.reach, r[1] - m.reach, r[2] + 2 * m.reach, r[3] + 2 * m.reach], (x, y) => { if (walkable(x, y)) starts.push([x, y]); });
          const seen = bfs(level, starts, walkable, { open: false, closed });
          if (!exitCells.some(([x, y]) => seen[y * level.cols + x])) {
            issues.error("M2", `Механизм ${m.id} в состоянии ${state} запирает группу без выхода: он не переключается назад (cycle: false), а двери ${[...closed].map((i) => level.openings[i].id).join(", ")} закрыты`, { ...where, at: [r[0], r[1]] });
          }
        }
      }
    }

    // ── Опасные зоны (H1) ──
    for (const h of level.hazards) {
      unique("опасной зоны", h.id, "H1");
      const rects = hazardRects(h);
      if (rects.some((r) => !onMap(r))) { issues.error("H1", `Опасная зона ${h.id} выходит за карту`, where); continue; }
      if (!h.active) continue;
      const lane = report?.lane;
      if (lane?.found && level.entrance.length && level.exit.length) {
        const hot = new Set<number>();
        for (const r of rects) cellsOf(r, (x, y) => hot.add(y * level.cols + x));
        const cool = (x: number, y: number) => walkable(x, y) && !hot.has(y * level.cols + x);
        const starts: Pt[] = [];
        pushStarts(level.entrance, cool, starts);
        const seen = bfs(level, starts, cool, { open: true });
        const goals: Pt[] = [];
        pushStarts(level.exit, cool, goals);
        if (goals.length && !goals.some(([x, y]) => seen[y * level.cols + x])) {
          issues.warn("H1", `Опасная зона ${h.id} накрывает единственный проход от входа к выходу: обхода нет`, { ...where, at: [rects[0][0], rects[0][1]] as Pt });
        }
      }
    }

    // ── Крыши (R1) ──
    for (const roof of level.roofs) {
      const r = roofRect(level, roof);
      if (!r) { issues.error("R1", `Крыше ${roof.id} не найти контур: нет площадей ${roof.areas?.join(", ")}`, where); continue; }
      const covered = level.areas.filter((a) => roof.areas?.includes(a.spec.id) || (a.bbox[0] >= r[0] && a.bbox[1] >= r[1] && a.bbox[0] + a.bbox[2] <= r[0] + r[2] && a.bbox[1] + a.bbox[3] <= r[1] + r[3]));
      for (const b of level.buildings) {
        const inside = b.rect[0] >= r[0] - 1e-6 && b.rect[1] >= r[1] - 1e-6 && b.rect[0] + b.rect[2] <= r[0] + r[2] + 1e-6 && b.rect[1] + b.rect[3] <= r[1] + r[3] + 1e-6;
        const overlaps = b.rect[0] < r[0] + r[2] && b.rect[0] + b.rect[2] > r[0] && b.rect[1] < r[1] + r[3] && b.rect[1] + b.rect[3] > r[1];
        if (overlaps && !inside && (b.roof === roof.id || b.areas.some((a) => roof.areas?.includes(a)))) issues.warn("R1", `Крыша ${roof.id} не покрывает здание ${b.id} целиком`, where);
      }
      const roofed = new Set(covered.map((a) => a.index));
      const entry = level.openings.some((o) => o.spec.kind !== "window" && o.edges.some((k) => {
        const e = level.edges.get(k);
        return e && (roofed.has(e.areas[0]) !== roofed.has(e.areas[1]));
      })) || level.portals.some((p) => roofed.has(level.areaAt[Math.floor(p.enter[1]) * level.cols + Math.floor(p.enter[0])]))
        || covered.some((a) => a.spec.openTo.length);
      // Крыша над пустотой (здание без интерьера) входа не требует: вход — переход у двери.
      if (!entry && covered.length) issues.warn("R1", `Под крышей ${roof.id} нет входа: ни двери наружу, ни перехода`, { ...where, at: [r[0], r[1]] });
      if (!map.pack.spec.materials[roof.material] && !["thatch", "shingle", "tile", "slate"].includes(roof.material)) {
        issues.error("A1", `Материал крыши «${roof.material}» не найден: thatch, shingle, tile, slate или материал пака`, where);
      }
    }

    // ── Тайлы ──
    for (const t of level.tiles) {
      if (t.asset && !t.asset.startsWith("@") && !lookupAsset(map.pack, t.asset)) issues.error("A1", `Тайл ${t.id}: ассета «${t.asset}» нет в паке`, where);
      if (!onMap(t.rect)) issues.warn("G1", `Тайл ${t.id} выходит за карту`, where);
    }
    for (const s of level.sounds) if (!floor(Math.floor(s.at[0]), Math.floor(s.at[1]))) issues.info("F2", `Звук ${s.id} стоит вне пола`, where);
  }

  // ── Лестницы (L4) ──
  for (const s of map.stairs) {
    const missing = s.levels.filter((l) => !levelById.has(l));
    if (missing.length) { issues.error("L4", `Лестница ${s.id}: нет этажей ${missing.join(", ")}`); continue; }
    for (const id of s.levels) {
      const level = levelById.get(id)!;
      const { freeCells, allFloor } = helpers(level);
      if (!allFloor(s.rect)) issues.error("L4", `Лестница ${s.id} на этаже ${id} выходит за пол: концы должны совпадать по клеткам и лежать на полу`, { level: id, at: [s.rect[0], s.rect[1]] });
      else if (!freeCells(s.rect)) issues.error("L4", `Лестница ${s.id} на этаже ${id} под предметом`, { level: id, at: [s.rect[0], s.rect[1]] });
    }
  }

  // ── Состояния карты ──
  const seenStates = new Set<string>();
  for (const st of map.states) {
    if (seenStates.has(st.id) && !["day", "night"].includes(st.id)) issues.error("M1", `Состояние ${st.id} повторяется`);
    seenStates.add(st.id);
    for (const e of [...st.effects, ...(st.off ?? [])]) checkEffect(e, undefined, `Состояние ${st.id}`);
  }

  // ── W2: глобальная карта — места и дороги в пределах гексов, фон не выдаёт неоткрытое ──
  const o = map.spec.overland;
  if (map.spec.scale === "overland" && o) {
    const inside = (h: readonly number[]) => h[0] < o.cols && h[1] < o.rows;
    const byHex = new Map<string, string>();
    const ids = new Set<string>();
    for (const s of o.sites) {
      if (ids.has(s.id)) issues.error("W2", `Место ${s.id} на глобальной карте повторяется`);
      ids.add(s.id);
      if (!inside(s.hex)) issues.error("W2", `Место ${s.id}: гекс ${s.hex.join(",")} за краем карты ${o.cols} × ${o.rows}`);
      const k = s.hex.join(",");
      if (byHex.has(k)) issues.warn("W2", `Места ${byHex.get(k)} и ${s.id} стоят в одном гексе ${k}: их переходы совпадут`);
      else byHex.set(k, s.id);
    }
    const hiddenAt = new Map(o.sites.filter((s) => !s.discovered).map((s) => [s.hex.join(","), s]));
    for (const r of o.roads) {
      const label = r.name ?? r.id ?? r.path[0].join(",");
      if (r.path.some((h) => !inside(h))) issues.error("W2", `Дорога «${label}»: гекс пути за краем карты ${o.cols} × ${o.rows}`);
      // Дорога нарисована на фоне, который видят игроки: её конец в неоткрытом месте выдаёт это место.
      for (const end of [r.path[0], r.path[r.path.length - 1]]) {
        const s = hiddenAt.get(end.join(","));
        if (s) issues.warn("W2", `Дорога «${label}» кончается в неоткрытом месте ${s.id}: на фоне она выдаёт его игрокам`);
      }
    }
    for (const l of o.labels) {
      if (!inside(l.hex)) issues.warn("W2", `Подпись «${l.text}»: гекс ${l.hex.join(",")} за краем карты`);
      const hit = o.sites.find((s) => !s.discovered && s.name.trim().length >= 4 && l.text.toLowerCase().includes(s.name.trim().toLowerCase()));
      if (hit) issues.error("T1", `Подпись «${l.text}» на фоне называет неоткрытое место ${hit.id}`);
    }
  }

  // ── Бюджет сцены (B1) ──
  const open = map.spec.scale === "overland" || map.spec.scale === "theater";
  const walls = open ? 0 : map.levels.reduce((n, l) => n + [...l.edges.values()].filter((e) => e.kind === "wall").length + l.props.reduce((s, p) => s + (p.profile === "none" ? 0 : p.poly.length), 0), 0);
  const lights = map.levels.reduce((n, l) => n + l.lights.length, 0);
  const regions = map.levels.reduce((n, l) => n + l.spec.regions.length + l.traps.length * 3 + l.puzzles.reduce((s, p) => s + Math.max(1, p.plates.length), 0)
    + l.portals.length * 2 + l.mechanisms.length + l.hazards.length + l.loot.length + l.props.filter((p) => p.difficult).length, 0) + map.stairs.length;
  const tiles = map.levels.reduce((n, l) => n + l.tiles.length + l.roofs.length, 0);
  const sounds = map.levels.reduce((n, l) => n + l.sounds.length, 0);
  const over = Object.entries({ walls, lights, regions, tiles, sounds }).filter(([k, v]) => v > SCENE_BUDGET[k as keyof typeof SCENE_BUDGET]);
  if (over.length) issues.warn("B1", `Сцена тяжела для слабых устройств и окна хоста: ${over.map(([k, v]) => `${k} ${v} > ${SCENE_BUDGET[k as keyof typeof SCENE_BUDGET]}`).join(", ")}`);
  else issues.info("B1", `Бюджет сцены: рёбер стен ~${walls}, света ${lights}, регионов ~${regions}, тайлов ${tiles}, звуков ${sounds}`);

  // ── T1: тайное не попадает в открытые тексты ──
  const secrets = secretStrings(map).map((s) => s.toLowerCase());
  for (const level of map.levels) {
    for (const a of level.areas) {
      if (a.spec.secret) continue;
      for (const text of [a.spec.read, a.spec.name]) {
        if (!text) continue;
        const low = text.toLowerCase();
        const hit = secrets.find((s) => low.includes(s));
        if (hit) issues.error("T1", `В открытом тексте комнаты «${a.spec.name ?? a.spec.id}» есть тайное: «${hit.slice(0, 60)}»`, { level: level.id, at: [a.bbox[0], a.bbox[1]] });
      }
    }
  }

  // ── S3: поселению хватает обязательных мест ──
  if (map.spec.scale === "settlement") {
    const slots = map.levels.flatMap((l) => l.slots);
    const inn = slots.some((s) => (s.kind === "service" && /inn|tavern|lodging|постоял|таверн/i.test(s.type ?? "")) || s.kind === "rest");
    const shop = slots.some((s) => s.kind === "shop");
    if (!inn) issues.warn("S3", "В поселении нет ночлега: добавьте слот service (type: inn) или rest");
    if (!shop) issues.warn("S3", "В поселении нет лавки: добавьте слот shop");
  }
}

function pushStarts(keys: string[], walkable: (x: number, y: number) => boolean, out: Pt[]) {
  for (const k of keys) {
    const m = /^([hv])(-?\d+),(-?\d+)$/.exec(k);
    if (!m) continue;
    const x = Number(m[2]), y = Number(m[3]);
    const cand: Pt[] = m[1] === "h" ? [[x, y], [x, y - 1]] : [[x, y], [x - 1, y]];
    for (const c of cand) if (walkable(c[0], c[1])) out.push(c);
  }
}

/** T2: ни одна тайная строка не попала в данные, которые получает игрок: сцену, открытую сводку, открытый манифест. */
export function checkLeaks(map: ResolvedMap, issues: IssueList, open: Record<string, string>) {
  const secrets = secretStrings(map);
  for (const [name, text] of Object.entries(open)) {
    const low = text.toLowerCase();
    for (const s of secrets) {
      // В JSON кавычки и переводы строк экранированы: сравниваем по экранированной форме тоже.
      const esc = JSON.stringify(s).slice(1, -1).toLowerCase();
      if (low.includes(s.toLowerCase()) || low.includes(esc)) {
        issues.error("T2", `Тайное попало в ${name}: «${s.slice(0, 60)}»`);
        break;
      }
    }
  }
}

