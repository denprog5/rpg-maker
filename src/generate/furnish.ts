// Автомебель: расставляет предметы по типу помещения вдоль стен, в углах и в глубине,
// не заходя на основной маршрут, площадки у проёмов и стартовую зону. После расстановки
// карта перепроверяется, и предметы, добавившие ошибки, снимаются.
import { readFileSync, writeFileSync } from "node:fs";
import { parseDocument } from "yaml";
import { edgeCells, parseEdge, rng } from "../geometry/grid.ts";
import { expandAssetRef, loadPack, lookupAsset, type Pack } from "../library/pack.ts";
import { resolveMap } from "../spec/resolve.ts";
import { MapSpec, type PropSpec } from "../spec/schema.ts";
import { validateMap } from "../validate/validate.ts";
import { themeOf } from "./themes.ts";

type Box = [number, number, number, number];

function overlaps(a: Box, b: Box, pad = 0.05) {
  return a[0] < b[0] + b[2] + pad && b[0] < a[0] + a[2] + pad && a[1] < b[1] + b[3] + pad && b[1] < a[1] + a[3] + pad;
}

export function furnishSpec(spec: MapSpec, pack: Pack, seed = 1): { spec: MapSpec; added: PropSpec[][] } {
  const random = rng(seed * 7919 + 13);
  const map = resolveMap(spec, pack);
  const report = validateMap(map);
  // Оценка: ошибки плюс замечания о недостижимых клетках — мебель не должна запирать углы.
  const score = (m: ReturnType<typeof resolveMap>) => {
    const r = validateMap(m);
    return r.errors + m.issues.items.filter((i) => i.rule === "P4" && i.severity === "warn").length;
  };
  const baseErrors = score(resolveMap(spec, pack));
  const added: PropSpec[][] = spec.levels.map(() => []);

  spec.levels.forEach((levelSpec, li) => {
    const level = map.levels[li];
    const lane = report.levels[li]?.lane;
    const { cols } = level;
    // Запретные клетки: маршрут, площадки 3 × 3 по обе стороны проёмов, вход и выход, старт, уже занятые.
    const banned = new Uint8Array(level.cols * level.rows);
    const ban = (x: number, y: number) => { if (x >= 0 && y >= 0 && x < level.cols && y < level.rows) banned[y * cols + x] = 1; };
    if (lane?.found) for (const c of lane.cells) banned[c] = 1;
    const w = spec.route.width;
    // Площадки у проёмов: полоса ширины проёма глубиной w клеток по обе стороны.
    for (const op of level.openings) {
      for (const key of op.edges) {
        const { o, x, y } = parseEdge(key);
        for (let k = 0; k < w; k++) {
          if (o === "h") { ban(x, y - 1 - k); ban(x, y + k); } else { ban(x - 1 - k, y); ban(x + k, y); }
        }
      }
    }
    for (const keys of [level.entrance, level.exit]) for (const key of keys) for (const [cx, cy] of edgeCells(key)) for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) ban(cx + i, cy + j);
    if (spec.spawn) { const [sx, sy, sw, sh] = spec.spawn; for (let y = sy; y < sy + sh; y++) for (let x = sx; x < sx + sw; x++) ban(x, y); }
    const boxes: Box[] = level.props.map((p) => p.box);
    for (const p of level.props) for (const c of p.blocks) banned[c] = 1;

    for (const area of level.areas) {
      const theme = themeOf(area.spec, pack);
      if (!theme) continue;
      const inArea = (x: number, y: number) => level.areaAt[y * cols + x] === area.index;
      const why: Record<string, number> = {};
      const fits = (box: Box) => {
        const [bx, by, bw, bh] = box;
        for (let y = Math.floor(by); y < Math.ceil(by + bh - 1e-6); y++) for (let x = Math.floor(bx); x < Math.ceil(bx + bw - 1e-6); x++) {
          if (x < 0 || y < 0 || x >= level.cols || y >= level.rows) { why.out = (why.out ?? 0) + 1; return false; }
          if (!inArea(x, y)) { why.area = (why.area ?? 0) + 1; return false; }
          if (banned[y * cols + x]) { why.banned = (why.banned ?? 0) + 1; return false; }
        }
        if (boxes.some((b) => overlaps(b, box))) { why.overlap = (why.overlap ?? 0) + 1; return false; }
        return true;
      };
      if (process.env.RPGM_DEBUG) queueMicrotask(() => console.log(`furnish ${area.spec.id} (${theme.id})`, why));
      const [ax, ay, aw, ah] = area.bbox;
      for (const rule of theme.furniture) {
        // asset — id или "#тег": для тега на каждое место берётся случайный подходящий предмет.
        const ids = expandAssetRef(pack, rule.asset, "prop", spec.id).filter((id) => lookupAsset(pack, id));
        if (!ids.length) continue;
        const want = rule.count[0] + Math.floor(random() * (rule.count[1] - rule.count[0] + 1));
        let placed = 0;
        for (let attempt = 0; attempt < 60 && placed < want; attempt++) {
          const assetId = ids[Math.floor(random() * ids.length)];
          const [fw, fh] = lookupAsset(pack, assetId)!.footprint ?? [1, 1];
          let at: [number, number];
          let rot = 0;
          const gap = 0.06;
          if (rule.place === "center") {
            at = [ax + 1 + random() * Math.max(0, aw - fw - 2), ay + 1 + random() * Math.max(0, ah - fh - 2)];
            at = [Math.round(at[0] * 2) / 2, Math.round(at[1] * 2) / 2];
          } else if (rule.place === "corner") {
            const cx = random() < 0.5 ? ax + gap : ax + aw - fw - gap;
            const cy = random() < 0.5 ? ay + gap : ay + ah - fh - gap;
            at = [cx + (random() < 0.5 ? 0 : Math.floor(random() * 3)) * (cx === ax + gap ? 1 : -1), cy];
          } else {
            const side = Math.floor(random() * 4);
            const along = (n: number, len: number) => n + Math.floor(random() * Math.max(1, len));
            if (side === 0) at = [along(ax, aw - fw + 1), ay + gap];
            else if (side === 1) at = [along(ax, aw - fw + 1), ay + ah - fh - gap];
            else {
              // Спиной к стене: у левой стены верх картинки смотрит влево (270°), у правой — вправо (90°).
              rot = side === 2 ? 270 : 90;
              at = side === 2 ? [ax + gap, along(ay, ah - fw + 1)] : [ax + aw - fh - gap, along(ay, ah - fw + 1)];
            }
            if (side === 1) rot = 180;
          }
          const rotated = rot % 180 !== 0;
          const box: Box = [at[0], at[1], rotated ? fh : fw, rotated ? fw : fh];
          if (!fits(box)) continue;
          boxes.push(box);
          const prop: PropSpec = { id: `${area.spec.id}-${assetId}-${placed + 1}`, asset: assetId, at: [round(at[0]), round(at[1])], rot, flip: random() < 0.5 };
          added[li].push(prop);
          placed++;
        }
      }
    }
  });

  // Перепроверка: снимаем добавленные предметы с конца, пока число ошибок не вернётся к исходному.
  const build = () => MapSpec.parse({
    ...spec,
    levels: spec.levels.map((l, i) => ({ ...l, props: [...l.props, ...added[i]] }))
  });
  let next = build();
  let errors = score(resolveMap(next, pack));
  while (errors > baseErrors) {
    const li = added.findLastIndex((list) => list.length);
    if (li < 0) break;
    added[li].pop();
    next = build();
    errors = score(resolveMap(next, pack));
  }
  return { spec: next, added };
}

/** Добавляет предметы в map.yaml, сохраняя комментарии и порядок. Возвращает число добавленных. */
export function furnishFile(specPath: string, root: string, seed = 1): number {
  const text = readFileSync(specPath, "utf8");
  const doc = parseDocument(text);
  const spec = MapSpec.parse(doc.toJS());
  const pack = loadPack(spec.style, root);
  const { added } = furnishSpec(spec, pack, seed);
  let total = 0;
  added.forEach((props, li) => {
    if (!props.length) return;
    const path = ["levels", li, "props"];
    if (!doc.hasIn(path)) doc.setIn(path, doc.createNode([]));
    for (const p of props) {
      const node = doc.createNode({ id: p.id, asset: p.asset, at: p.at, ...(p.rot ? { rot: p.rot } : {}), ...(p.flip ? { flip: true } : {}) });
      node.flow = true;
      (doc.getIn(path) as { add(v: unknown): void }).add(node);
      total++;
    }
  });
  writeFileSync(specPath, doc.toString({ lineWidth: 0, flowCollectionPadding: true }));
  return total;
}

const round = (v: number) => Math.round(v * 100) / 100;
