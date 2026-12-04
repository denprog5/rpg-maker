// Детерминированный рендер фона этажа по слоям. Тени, AO и переходы рисует рендер,
// поэтому ассеты остаются без вшитых подложек и одинаково освещены по всей карте.
import { renderOverland, renderTheater } from "../overland/overland.ts";
import { createCanvas, loadImage, type Canvas, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import { hashString, parseEdge, rng } from "../geometry/grid.ts";
import { propLayers } from "./layers.ts";
import type { Pack } from "../library/pack.ts";
import type { EdgeInfo, ResolvedArea, ResolvedDecal, ResolvedLevel, ResolvedMap, ResolvedProp } from "../spec/resolve.ts";
import { expandScatter } from "./scatter.ts";

type Ctx = SKRSContext2D;

export interface RenderOptions {
  /** Пикселей на клетку на выходе. По умолчанию — клетка сцены. */
  cell?: number;
  lane?: Set<number>;
  /** Прозрачная пустота: для верхних этажей. */
  transparentVoid?: boolean;
  /** Папка map.yaml: от неё считаются пути картинок глобальной карты и сцены-иллюстрации. */
  mapDir?: string;
}

export interface RenderResult {
  canvas: Canvas;
  decals: ResolvedDecal[];
  missingAssets: string[];
  /** Плиты потайных дверей: текстура створки Foundry из той же стены (вдоль A→B, по высоте — толщина стены). */
  slabs: SecretSlab[];
}

export interface SecretSlab {
  opening: string;
  canvas: Canvas;
}

const imageCache = new Map<string, Promise<Image | undefined>>();

export function loadAsset(pack: Pack, id: string): Promise<Image | undefined> {
  const key = `${pack.dir}|${id}`;
  let promise = imageCache.get(key);
  if (!promise) {
    promise = pack.assets.has(id) ? loadImage(pack.assetPath(id)).catch(() => undefined) : Promise.resolve(undefined);
    imageCache.set(key, promise);
  }
  return promise;
}

export function clearImageCache() { imageCache.clear(); }

function canvas(w: number, h: number) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.imageSmoothingEnabled = true;
  x.imageSmoothingQuality = "high";
  return { c, x };
}

function areaPath(ctx: Ctx, level: ResolvedLevel, area: ResolvedArea, cell: number) {
  const { cols } = level;
  const rowsMap = new Map<number, number[]>();
  for (const c of area.cells) {
    const y = Math.floor(c / cols);
    let row = rowsMap.get(y);
    if (!row) rowsMap.set(y, row = []);
    row.push(c % cols);
  }
  for (const [y, xs] of rowsMap) {
    xs.sort((a, b) => a - b);
    let start = xs[0];
    for (let i = 0; i < xs.length; i++) {
      if (xs[i + 1] === xs[i] + 1) continue;
      ctx.rect(start * cell, y * cell, (xs[i] + 1 - start) * cell, cell);
      start = xs[i + 1];
    }
  }
}

/**
 * Текстура с уже применённым CSS-фильтром. Фильтр в контексте при каждом drawImage заставляет Skia
 * создавать слой на каждую плитку (сотни на фон) — это было ~90 % времени рендера.
 */
function filtered(img: Image | Canvas, filter: string): Image | Canvas {
  if (!filter || filter === "none") return img;
  const out = canvas(img.width, img.height);
  out.x.filter = filter;
  out.x.drawImage(img, 0, 0);
  return out.c;
}

function tile(ctx: Ctx, img: Image | Canvas, x: number, y: number, w: number, h: number, tilePx: number, ox: number, oy: number, flipX = false, flipY = false) {
  const tw = tilePx;
  const th = tilePx * (img.height / img.width);
  const startX = x - (((ox % tw) + tw) % tw) - tw;
  const startY = y - (((oy % th) + th) % th) - th;
  for (let ty = startY; ty < y + h; ty += th) {
    for (let tx = startX; tx < x + w; tx += tw) {
      if (!flipX && !flipY) { ctx.drawImage(img, tx, ty, tw + 0.5, th + 0.5); continue; }
      ctx.save();
      ctx.translate(tx + (flipX ? tw : 0), ty + (flipY ? th : 0));
      ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
      ctx.drawImage(img, 0, 0, tw + 0.5, th + 0.5);
      ctx.restore();
    }
  }
}

/** Плавный шум: случайные значения на грубой сетке, растянутые сглаживанием. */
function noise(w: number, h: number, cellsPerBlob: number, cell: number, seed: number) {
  const random = rng(seed);
  const gw = Math.max(2, Math.ceil(w / (cell * cellsPerBlob)) + 2);
  const gh = Math.max(2, Math.ceil(h / (cell * cellsPerBlob)) + 2);
  const small = canvas(gw, gh);
  const data = small.x.createImageData(gw, gh);
  for (let i = 0; i < gw * gh; i++) {
    const v = Math.round(random() * 255);
    data.data[i * 4] = v; data.data[i * 4 + 1] = v; data.data[i * 4 + 2] = v; data.data[i * 4 + 3] = 255;
  }
  small.x.putImageData(data, 0, 0);
  const big = canvas(w, h);
  big.x.drawImage(small.c, -w / (gw - 2), -h / (gh - 2), w * gw / (gw - 2), h * gh / (gh - 2));
  return big.c;
}

function placeholder(ctx: Ctx, w: number, h: number, label: string) {
  ctx.fillStyle = "rgba(92,74,56,0.92)";
  ctx.strokeStyle = "rgba(230,200,150,0.8)";
  ctx.lineWidth = Math.max(2, Math.min(w, h) * 0.04);
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-w / 2, -h / 2); ctx.lineTo(w / 2, h / 2);
  ctx.moveTo(w / 2, -h / 2); ctx.lineTo(-w / 2, h / 2);
  ctx.stroke();
  ctx.fillStyle = "rgba(255,240,210,0.9)";
  ctx.font = `${Math.max(10, Math.min(w, h) * 0.16)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, 0, 0, w * 0.9);
}

function drawSprite(ctx: Ctx, img: Image | undefined, center: [number, number], size: [number, number], rot: number, flip: boolean, cell: number, label: string, inset = 0.02) {
  const w = (size[0] - inset * 2) * cell;
  const h = (size[1] - inset * 2) * cell;
  ctx.save();
  ctx.translate(center[0] * cell, center[1] * cell);
  ctx.rotate((rot * Math.PI) / 180);
  if (flip) ctx.scale(-1, 1);
  if (img) {
    const ar = img.width / img.height;
    let dw = w;
    let dh = w / ar;
    if (dh > h) { dh = h; dw = h * ar; }
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  } else placeholder(ctx, w, h, label);
  ctx.restore();
}

const contentCache = new WeakMap<object, [number, number, number, number]>();

/** Доли рамки картинки, где есть непрозрачные пиксели: [слева, сверху, справа, снизу]. У FA предмет нарисован в реальном размере с полями. */
function contentBox(img: Image): [number, number, number, number] {
  const hit = contentCache.get(img);
  if (hit) return hit;
  const k = Math.min(1, 96 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const c = canvas(w, h);
  c.x.drawImage(img, 0, 0, w, h);
  const data = c.x.getImageData(0, 0, w, h).data;
  let l = w, t = h, r = -1, btm = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] < 24) continue;
    if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > btm) btm = y;
  }
  const box: [number, number, number, number] = r < 0 ? [0, 0, 1, 1] : [l / w, t / h, (r + 1) / w, (btm + 1) / h];
  contentCache.set(img, box);
  return box;
}

/**
 * Центр рисунка предмета, прижатого к стене. Рамка стоит у стены, а рисунок FA меньше рамки и по центру —
 * кровать или шкаф «висят» в 0,3 клетки от стены. Сдвигаем рисунок к стене, которой касается сторона рамки.
 */
function wallSnappedCenter(level: ResolvedLevel, pack: Pack, prop: ResolvedProp, img: Image | undefined): [number, number] {
  if (!img || prop.rot % 90 !== 0 || prop.profile === "none") return prop.center;
  const [x, y, w, h] = prop.box;
  const near = (v: number) => Math.abs(v - Math.round(v)) < 0.12;
  const sideWall = (keys: string[]) => {
    let hits = 0;
    let depth = 0;
    for (const key of keys) {
      const e = level.edges.get(key);
      if (!e || e.kind === "door" || e.kind === "arch" || e.kind === "open" || e.kind === "window") continue;
      hits++;
      const st = wallThickness(pack, e);
      depth = Math.max(depth, e.role === "perimeter" ? st.inner : st.partition);
    }
    return keys.length && hits * 2 >= keys.length ? depth + 0.03 : undefined;
  };
  const span = (a: number, len: number) => {
    const out: number[] = [];
    for (let i = Math.floor(a + 0.05); i < Math.ceil(a + len - 0.05); i++) out.push(i);
    return out;
  };
  const top = near(y) ? sideWall(span(x, w).map((cx) => `h${cx},${Math.round(y)}`)) : undefined;
  const bottom = near(y + h) ? sideWall(span(x, w).map((cx) => `h${cx},${Math.round(y + h)}`)) : undefined;
  const left = near(x) ? sideWall(span(y, h).map((cy) => `v${Math.round(x)},${cy}`)) : undefined;
  const right = near(x + w) ? sideWall(span(y, h).map((cy) => `v${Math.round(x + w)},${cy}`)) : undefined;
  if (top === undefined && bottom === undefined && left === undefined && right === undefined) return prop.center;

  // Рисунок в локальных координатах рамки (до поворота), как его кладёт drawSprite.
  const [fw, fh] = [prop.size[0] - 0.04, prop.size[1] - 0.04];
  const ar = img.width / img.height;
  let dw = fw, dh = fw / ar;
  if (dh > fh) { dh = fh; dw = fh * ar; }
  const [l, t, r, b] = contentBox(img);
  let x0 = -dw / 2 + l * dw, x1 = -dw / 2 + r * dw;
  const y0 = -dh / 2 + t * dh, y1 = -dh / 2 + b * dh;
  if (prop.spec.flip) [x0, x1] = [-x1, -x0];
  const ang = (prop.rot * Math.PI) / 180;
  const cos = Math.round(Math.cos(ang)), sin = Math.round(Math.sin(ang));
  const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([px, py]) => [px * cos - py * sin, px * sin + py * cos]);
  const wx0 = Math.min(...pts.map((p) => p[0])), wx1 = Math.max(...pts.map((p) => p[0]));
  const wy0 = Math.min(...pts.map((p) => p[1])), wy1 = Math.max(...pts.map((p) => p[1]));
  let dx = 0, dy = 0;
  if (top !== undefined && bottom === undefined) dy = Math.min(0, -h / 2 + top - wy0);
  if (bottom !== undefined && top === undefined) dy = Math.max(0, h / 2 - bottom - wy1);
  if (left !== undefined && right === undefined) dx = Math.min(0, -w / 2 + left - wx0);
  if (right !== undefined && left === undefined) dx = Math.max(0, w / 2 - right - wx1);
  return [prop.center[0] + dx, prop.center[1] + dy];
}

function wallThickness(pack: Pack, edge: EdgeInfo) {
  const style = pack.spec.walls[edge.style] ?? pack.spec.walls[pack.spec.defaultWall];
  return style;
}

export async function renderLevel(map: ResolvedMap, level: ResolvedLevel, options: RenderOptions = {}): Promise<RenderResult> {
  const pack = map.pack;
  const cell = options.cell ?? map.cell;
  const W = level.cols * cell;
  const H = level.rows * cell;
  // Глобальная карта и сцена-иллюстрация — свои фоны: без пола, стен и мебели.
  if (map.spec.scale === "overland" && map.spec.overland) return { canvas: await renderOverland(map.spec, W, H, cell, options.mapDir), decals: [], missingAssets: [], slabs: [] };
  if (map.spec.scale === "theater") return { canvas: await renderTheater(map.spec, W, H, options.mapDir), decals: [], missingAssets: [], slabs: [] };
  const seed = hashString(`${map.spec.id}:${level.id}`);
  const missing = new Set<string>();
  const asset = async (id: string) => {
    const img = await loadAsset(pack, id);
    if (!img) missing.add(id);
    return img;
  };
  const light = pack.spec.light;
  const lightRad = (light.angle * Math.PI) / 180;
  const toLight: [number, number] = [Math.cos(lightRad), Math.sin(lightRad)];

  const main = canvas(W, H);
  const ctx = main.x;

  // 1. Пустота за пределами пола: скала/земля, не чёрная дыра.
  const floorMask = canvas(W, H);
  floorMask.x.fillStyle = "#fff";
  floorMask.x.beginPath();
  for (const area of level.areas) areaPath(floorMask.x, level, area, cell);
  floorMask.x.fill();
  if (!options.transparentVoid) {
    const voidImg = await asset(pack.spec.void.texture);
    ctx.fillStyle = "#14110f";
    ctx.fillRect(0, 0, W, H);
    if (voidImg) {
      tile(ctx, filtered(voidImg, `brightness(${pack.spec.void.brightness})`), 0, 0, W, H, pack.spec.void.tileCells * cell, seed % 997, seed % 389);
    }
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 0.5;
    ctx.drawImage(noise(W, H, 5, cell, seed + 1), 0, 0);
    ctx.restore();
  }

  // 2. Полы по площадям: бесшовная текстура, случайный сдвиг и отражение, макровариация яркости.
  const variation = noise(W, H, 3, cell, seed + 2);
  for (const area of level.areas) {
    const material = pack.spec.materials[area.spec.floor];
    if (!material) continue;
    const tex = await asset(material.texture);
    const random = rng(seed ^ hashString(area.spec.id));
    ctx.save();
    ctx.beginPath();
    areaPath(ctx, level, area, cell);
    ctx.clip();
    const [bx, by, bw, bh] = area.bbox.map((v) => v * cell);
    if (tex) {
      tile(ctx, filtered(tex, `brightness(${material.brightness}) saturate(${material.saturation})`), bx, by, bw, bh,
        material.tileCells * cell, random() * 1000, random() * 1000, !material.directional && random() < 0.5, random() < 0.5);
    } else {
      ctx.fillStyle = "#5a5047";
      ctx.fillRect(bx, by, bw, bh);
    }
    const tint = area.spec.tint ?? material.tint;
    if (tint) {
      ctx.globalCompositeOperation = "color";
      ctx.globalAlpha = material.tintStrength;
      ctx.fillStyle = tint;
      ctx.fillRect(bx, by, bw, bh);
    }
    ctx.globalCompositeOperation = "soft-light";
    ctx.globalAlpha = 0.45;
    ctx.drawImage(variation, 0, 0);
    ctx.restore();
  }

  // 3. Декали: явные и разложенные правилами scatter. Не выходят за пол. Мелочь слоя props рисуется с мебелью.
  const decals = [...level.decals, ...expandScatter(map, level, options.lane)];
  const floorDecals = decals.filter((d) => d.layer !== "props");
  const clutter = decals.filter((d) => d.layer === "props");
  if (floorDecals.length) {
    const layer = canvas(W, H);
    for (const decal of floorDecals) {
      const img = await asset(decal.asset);
      if (!img) continue;
      layer.x.globalAlpha = decal.opacity;
      drawSprite(layer.x, img, [decal.at[0] + decal.size[0] / 2, decal.at[1] + decal.size[1] / 2], decal.size, decal.rot, false, cell, decal.asset, 0);
    }
    layer.x.globalAlpha = 1;
    layer.x.globalCompositeOperation = "destination-in";
    layer.x.drawImage(floorMask.c, 0, 0);
    ctx.drawImage(layer.c, 0, 0);
  }

  // 4. Маска стен: наружная часть (в пустоте) с квадратными торцами, внутренняя — по полу.
  const drawnAll = [...level.edges.values()].filter((e) =>
    (e.kind === "wall" && (e.profile === "solid" || e.profile === "limited")) || e.kind === "window" || e.kind === "secret");
  // Потайная дверь на фоне — открытый проём. Стену на её месте рисует створка Foundry: плита из текстуры этой же стены,
  // которая при открытии уезжает в соседнюю стену. Тень и столбы считаются как у сплошной стены, чтобы проём не выдавал себя.
  const drawn = drawnAll.filter((e) => e.kind !== "secret");
  const secretOpenings = level.openings.filter((o) => o.spec.kind === "secret");
  const outerMask = canvas(W, H);
  const innerMask = canvas(W, H);
  const vertexKinds = new Map<string, Set<string>>();
  const stroke = (x: Ctx, e: EdgeInfo, width: number, cap: "butt" | "square") => {
    const { o, x: gx, y: gy } = parseEdge(e.key);
    x.lineWidth = width;
    x.lineCap = cap;
    x.beginPath();
    x.moveTo(gx * cell, gy * cell);
    x.lineTo((o === "h" ? gx + 1 : gx) * cell, (o === "h" ? gy : gy + 1) * cell);
    x.stroke();
  };
  outerMask.x.strokeStyle = "#fff";
  innerMask.x.strokeStyle = "#fff";
  let maxInner = 0;
  for (const e of drawn) {
    const style = wallThickness(pack, e);
    if (e.role === "perimeter") {
      stroke(outerMask.x, e, style.outer * 2 * cell, "square");
      stroke(innerMask.x, e, style.inner * 2 * cell, "butt");
      maxInner = Math.max(maxInner, style.inner);
    } else {
      stroke(innerMask.x, e, style.partition * 2 * cell, "butt");
      maxInner = Math.max(maxInner, style.partition);
    }
    const { o, x: gx, y: gy } = parseEdge(e.key);
    for (const v of [[gx, gy], o === "h" ? [gx + 1, gy] : [gx, gy + 1]]) {
      const k = v.join(",");
      let set = vertexKinds.get(k);
      if (!set) vertexKinds.set(k, set = new Set());
      set.add(o);
    }
  }
  innerMask.x.fillStyle = "#fff";
  for (const [k, set] of vertexKinds) {
    if (set.size < 2) continue;
    const [vx, vy] = k.split(",").map(Number);
    const r = maxInner * cell;
    innerMask.x.fillRect(vx * cell - r, vy * cell - r, r * 2, r * 2);
  }
  outerMask.x.globalCompositeOperation = "destination-out";
  outerMask.x.drawImage(floorMask.c, 0, 0);
  innerMask.x.globalCompositeOperation = "destination-in";
  innerMask.x.drawImage(floorMask.c, 0, 0);
  const wallMask = canvas(W, H);
  if (!options.transparentVoid) wallMask.x.drawImage(outerMask.c, 0, 0);
  wallMask.x.drawImage(innerMask.c, 0, 0);
  // Столбы: углы, развилки, концы стен и косяки проёмов, плюс шаг postEvery на длинных прямых.
  const insideSecret = (p: { x: number; y: number }) => secretOpenings.some((o) => {
    const [a, b] = [o.a, o.b];
    if (o.o === "h") return p.y === a[1] && p.x > Math.min(a[0], b[0]) && p.x < Math.max(a[0], b[0]);
    return p.x === a[0] && p.y > Math.min(a[1], b[1]) && p.y < Math.max(a[1], b[1]);
  });
  const posts = wallPosts(pack, drawnAll).filter((p) => !insideSecret(p));
  // Полоса каждой потайной двери: для тени — как стена, сама полоса после тени очищается.
  const secretBand = canvas(W, H);
  secretBand.x.strokeStyle = "#fff";
  for (const e of drawnAll) if (e.kind === "secret") stroke(secretBand.x, e, wallThickness(pack, e).partition * 2 * cell, "butt");
  const aoSource = canvas(W, H);
  aoSource.x.drawImage(wallMask.c, 0, 0);
  if (secretOpenings.length) aoSource.x.drawImage(secretBand.c, 0, 0);
  wallMask.x.fillStyle = "#fff";
  for (const p of posts) wallMask.x.fillRect((p.x - p.size / 2) * cell, (p.y - p.size / 2) * cell, p.size * cell, p.size * cell);

  // 5. Затенение пола у стен и тень стены, падающая от света.
  const ao = canvas(W, H);
  ao.x.filter = `blur(${Math.round(cell * 0.22)}px)`;
  ao.x.drawImage(aoSource.c, 0, 0);
  ao.x.filter = `blur(${Math.round(cell * light.shadowBlur)}px)`;
  ao.x.drawImage(aoSource.c, -toLight[0] * cell * light.shadowOffset * 1.4, -toLight[1] * cell * light.shadowOffset * 1.4);
  ao.x.filter = "none";
  ao.x.globalCompositeOperation = "source-in";
  ao.x.fillStyle = "#000";
  ao.x.fillRect(0, 0, W, H);
  ao.x.globalCompositeOperation = "destination-in";
  ao.x.drawImage(floorMask.c, 0, 0);
  if (secretOpenings.length) {
    ao.x.globalCompositeOperation = "destination-out";
    ao.x.drawImage(secretBand.c, 0, 0);
  }
  ctx.save();
  ctx.globalAlpha = 0.62;
  ctx.drawImage(ao.c, 0, 0);
  ctx.restore();

  // 6. Тени предметов и мелочи: силуэты, размытые и сдвинутые от источника света.
  const silhouettes = canvas(W, H);
  const propImages = new Map<ResolvedProp, Image | undefined>();
  for (const prop of level.props) propImages.set(prop, await asset(prop.spec.asset));
  const at = new Map(level.props.map((prop) => [prop, wallSnappedCenter(level, pack, prop, propImages.get(prop))]));
  const clutterImages = await Promise.all(clutter.map((d) => asset(d.asset)));
  for (const prop of level.props) {
    if (prop.profile === "none") continue;
    drawSprite(silhouettes.x, propImages.get(prop), at.get(prop)!, prop.size, prop.rot, prop.spec.flip, cell, "", 0.02);
  }
  clutter.forEach((d, i) => {
    if (clutterImages[i]) drawSprite(silhouettes.x, clutterImages[i], [d.at[0] + d.size[0] / 2, d.at[1] + d.size[1] / 2], d.size, d.rot, false, cell, "", 0);
  });
  silhouettes.x.globalCompositeOperation = "source-in";
  silhouettes.x.fillStyle = "#000";
  silhouettes.x.fillRect(0, 0, W, H);
  ctx.save();
  ctx.globalAlpha = light.shadowOpacity;
  ctx.filter = `blur(${Math.max(1, Math.round(cell * light.shadowBlur))}px)`;
  ctx.drawImage(silhouettes.c, -toLight[0] * cell * light.shadowOffset, -toLight[1] * cell * light.shadowOffset);
  ctx.filter = `blur(${Math.max(1, Math.round(cell * 0.03))}px)`;
  ctx.globalAlpha = 0.5;
  ctx.drawImage(silhouettes.c, 0, 0);
  ctx.restore();

  // 7. Ковры и прочие проходимые предметы, мелочь, затем мебель. Обводка «тушью» — под каждым слоем.
  const ink = pack.spec.ink;
  // Проходимая мелочь, лежащая на мебели (центр внутри рамки стола, кровати), рисуется поверх неё (src/render/layers.ts).
  const layers = propLayers(level.props);
  const hard = level.props.filter((_, i) => layers[i] === 1);
  const soft = level.props.filter((_, i) => layers[i] === 0);
  const onTop = level.props.filter((_, i) => layers[i] === 2);
  const inked = (draw: (x: Ctx) => void) => {
    if (ink.props <= 0) return draw(ctx);
    const sil = canvas(W, H);
    draw(sil.x);
    ctx.save();
    ctx.globalAlpha = ink.opacity;
    ctx.drawImage(dilate(sil.c, W, H, ink.props * cell, ink.color), 0, 0);
    ctx.restore();
    ctx.drawImage(sil.c, 0, 0);
  };
  inked((x) => { for (const prop of soft) drawSprite(x, propImages.get(prop), at.get(prop)!, prop.size, prop.rot, prop.spec.flip, cell, prop.spec.asset); });
  if (clutter.length) {
    inked((x) => {
      // Мелочь из scatter — украшение: пока ассета нет, её не рисуем (в отчёте она есть среди недостающих).
      clutter.forEach((d, i) => {
        if (!clutterImages[i]) return;
        x.globalAlpha = d.opacity;
        drawSprite(x, clutterImages[i], [d.at[0] + d.size[0] / 2, d.at[1] + d.size[1] / 2], d.size, d.rot, false, cell, d.asset, 0);
      });
      x.globalAlpha = 1;
    });
  }
  inked((x) => { for (const prop of hard) drawSprite(x, propImages.get(prop), at.get(prop)!, prop.size, prop.rot, prop.spec.flip, cell, prop.spec.asset); });
  if (onTop.length) inked((x) => { for (const prop of onTop) drawSprite(x, propImages.get(prop), at.get(prop)!, prop.size, prop.rot, prop.spec.flip, cell, prop.spec.asset); });

  // 8. Стены: текстура по маске, фаски со стороны света и тени.
  const wallLayer = canvas(W, H);
  const styleIds = new Set(drawnAll.map((e) => e.style));
  const slabs: SecretSlab[] = [];
  const slabJobs = secretOpenings.map((o) => {
    const edge = level.edges.get(o.edges[0]);
    const style = edge ? wallThickness(pack, edge) : pack.spec.walls[pack.spec.defaultWall];
    const half = edge?.role === "perimeter" ? Math.max(style.inner, style.outer) : style.partition;
    const inkPx = Math.max(1, Math.round(ink.walls * cell));
    const w = Math.round(o.length * cell);
    const h = Math.round(half * 2 * cell) + inkPx * 2;
    return { o, styleId: edge?.style ?? pack.spec.defaultWall, half, inkPx, slab: canvas(w, h) };
  });
  for (const styleId of styleIds) {
    const style = pack.spec.walls[styleId] ?? pack.spec.walls[pack.spec.defaultWall];
    const tex = await asset(style.texture);
    const layer = canvas(W, H);
    if (tex) {
      tile(layer.x, filtered(tex, `brightness(${style.brightness})`), 0, 0, W, H, cell * 2, seed % 311, seed % 173);
    } else {
      layer.x.fillStyle = "#6e665c";
      layer.x.fillRect(0, 0, W, H);
    }
    // Плита потайной двери берёт текстуру той же стены в той же фазе узора: створка в закрытом виде сливается со стеной.
    for (const job of slabJobs) {
      if (job.styleId !== styleId) continue;
      const [a, b] = [job.o.a, job.o.b];
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const sx = job.slab.x;
      sx.save();
      sx.translate(0, job.slab.c.height / 2);
      sx.rotate(-ang);
      sx.translate(-a[0] * cell, -a[1] * cell);
      sx.drawImage(layer.c, 0, 0);
      sx.restore();
    }
    const mask = canvas(W, H);
    mask.x.strokeStyle = "#fff";
    for (const e of drawn) {
      if (e.style !== styleId) continue;
      const s = wallThickness(pack, e);
      if (e.role === "perimeter") stroke(mask.x, e, (s.outer + s.inner + 0.3) * 2 * cell, "square");
      else stroke(mask.x, e, (s.partition + 0.3) * 2 * cell, "square");
    }
    mask.x.fillStyle = "#fff";
    for (const p of posts) if (p.style === styleId) mask.x.fillRect((p.x - p.size / 2) * cell, (p.y - p.size / 2) * cell, p.size * cell, p.size * cell);
    mask.x.globalCompositeOperation = "destination-in";
    mask.x.drawImage(wallMask.c, 0, 0);
    layer.x.globalCompositeOperation = "destination-in";
    layer.x.drawImage(mask.c, 0, 0);
    wallLayer.x.drawImage(layer.c, 0, 0);
  }
  const bevel = Math.max(2, Math.round(cell * 0.035));
  for (const job of slabJobs) {
    const { slab, inkPx, o } = job;
    const [w, h] = [slab.c.width, slab.c.height];
    const band = Math.round(job.half * 2 * cell);
    // Оставить только полосу стены, по краям — фаски и тушь, как у нарисованных стен.
    const shaped = canvas(w, h);
    shaped.x.fillStyle = ink.color;
    shaped.x.globalAlpha = ink.opacity;
    shaped.x.fillRect(0, 0, w, h);
    shaped.x.globalAlpha = 1;
    shaped.x.drawImage(slab.c, 0, inkPx, w, band, 0, inkPx, w, band);
    const ang = Math.atan2(o.b[1] - o.a[1], o.b[0] - o.a[0]);
    const down: [number, number] = [-Math.sin(ang), Math.cos(ang)];
    const lightBelow = down[0] * toLight[0] + down[1] * toLight[1] > 0;
    shaped.x.globalAlpha = 0.38;
    shaped.x.fillStyle = "#f3e2c4";
    shaped.x.fillRect(0, lightBelow ? inkPx + band - bevel : inkPx, w, bevel);
    shaped.x.globalAlpha = 0.55;
    shaped.x.fillStyle = "#000";
    shaped.x.fillRect(0, lightBelow ? inkPx : inkPx + band - bevel, w, bevel);
    shaped.x.globalAlpha = 1;
    slabs.push({ opening: o.id, canvas: shaped.c });
  }
  const edgeBand = (towardLight: boolean) => {
    const band = canvas(W, H);
    band.x.drawImage(wallMask.c, 0, 0);
    band.x.globalCompositeOperation = "destination-out";
    const s = towardLight ? -1 : 1;
    band.x.drawImage(wallMask.c, s * toLight[0] * bevel, s * toLight[1] * bevel);
    band.x.globalCompositeOperation = "source-in";
    band.x.fillStyle = towardLight ? "#f3e2c4" : "#000";
    band.x.fillRect(0, 0, W, H);
    return band.c;
  };
  wallLayer.x.save();
  wallLayer.x.globalAlpha = 0.38;
  wallLayer.x.drawImage(edgeBand(true), 0, 0);
  wallLayer.x.globalAlpha = 0.55;
  wallLayer.x.drawImage(edgeBand(false), 0, 0);
  wallLayer.x.restore();
  if (ink.walls > 0) {
    ctx.save();
    ctx.globalAlpha = ink.opacity;
    ctx.drawImage(dilate(wallMask.c, W, H, ink.walls * cell, ink.color), 0, 0);
    ctx.restore();
  }
  ctx.drawImage(wallLayer.c, 0, 0);
  // Шапки столбов: чуть светлее стены, с тёмным кантом — как каменные опоры на углах.
  for (const p of posts) {
    const style = pack.spec.walls[p.style] ?? pack.spec.walls[pack.spec.defaultWall];
    const tex = await asset(style.texture);
    const x0 = (p.x - p.size / 2) * cell + bevel;
    const y0 = (p.y - p.size / 2) * cell + bevel;
    const size = p.size * cell - bevel * 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, size, size);
    ctx.clip();
    if (tex) tile(ctx, filtered(tex, `brightness(${style.brightness * style.postBrightness})`), x0, y0, size, size, cell * 1.2, p.x * 97, p.y * 53);
    else { ctx.fillStyle = "#857b70"; ctx.fillRect(x0, y0, size, size); }
    ctx.restore();
    ctx.strokeStyle = "rgba(10,8,6,0.6)";
    ctx.lineWidth = Math.max(1.5, cell * 0.022);
    ctx.strokeRect(x0, y0, size, size);
    ctx.strokeStyle = "rgba(240,225,200,0.22)";
    ctx.lineWidth = Math.max(1, cell * 0.012);
    ctx.beginPath();
    ctx.moveTo(x0 + size, y0 + bevel * 0.5);
    ctx.lineTo(x0 + bevel * 0.5, y0 + bevel * 0.5);
    ctx.lineTo(x0 + bevel * 0.5, y0 + size);
    ctx.stroke();
  }

  // 9. Косяки и пороги в дверных проёмах и арках; окна — светлая полоса стекла.
  for (const opening of level.openings) {
    const kind = opening.spec.kind;
    if (kind === "open") continue;
    const edge = level.edges.get(opening.edges[0]);
    const style = edge ? wallThickness(pack, edge) : pack.spec.walls[pack.spec.defaultWall];
    const across = Math.max(style.partition, style.inner) * 2 + 0.12;
    const [a, b] = [opening.a, opening.b];
    const horizontal = opening.o === "h";
    if (kind === "door" || kind === "arch") {
      for (const [end, dir] of [[a, 1], [b, -1]] as const) {
        const along = 0.16;
        const x = horizontal ? end[0] - (dir > 0 ? along : 0) : end[0] - across / 2;
        const y = horizontal ? end[1] - across / 2 : end[1] - (dir > 0 ? along : 0);
        const w = horizontal ? along : across;
        const h = horizontal ? across : along;
        ctx.fillStyle = "rgba(38,33,29,0.92)";
        ctx.fillRect(x * cell, y * cell, w * cell, h * cell);
        ctx.fillStyle = "rgba(225,205,170,0.25)";
        ctx.fillRect(x * cell, y * cell, w * cell, Math.max(2, cell * 0.03));
      }
      ctx.fillStyle = "rgba(20,16,12,0.22)";
      const t = 0.16;
      if (horizontal) ctx.fillRect(Math.min(a[0], b[0]) * cell, (a[1] - t / 2) * cell, opening.length * cell, t * cell);
      else ctx.fillRect((a[0] - t / 2) * cell, Math.min(a[1], b[1]) * cell, t * cell, opening.length * cell);
    } else if (kind === "window") {
      const t = 0.07;
      ctx.fillStyle = "rgba(150,185,200,0.55)";
      if (horizontal) ctx.fillRect(Math.min(a[0], b[0]) * cell, (a[1] - t / 2) * cell, opening.length * cell, t * cell);
      else ctx.fillRect((a[0] - t / 2) * cell, Math.min(a[1], b[1]) * cell, t * cell, opening.length * cell);
    }
  }

  // 10. Мягкое запечённое свечение у светильников, не просачивается за стены своей площади.
  for (const lamp of level.lights) {
    const { glow, glowRadius, color } = lamp.config;
    if (glow <= 0) continue;
    const cx = Math.floor(lamp.at[0]);
    const cy = Math.floor(lamp.at[1]);
    const ai = level.areaAt[cy * level.cols + cx];
    if (ai === undefined || ai < 0) continue;
    const r = glowRadius * cell;
    const g = ctx.createRadialGradient(lamp.at[0] * cell, lamp.at[1] * cell, 0, lamp.at[0] * cell, lamp.at[1] * cell, r);
    g.addColorStop(0, hexA(color, glow));
    g.addColorStop(0.35, hexA(color, glow * 0.45));
    g.addColorStop(1, hexA(color, 0));
    ctx.save();
    ctx.beginPath();
    areaPath(ctx, level, level.areas[ai], cell);
    ctx.clip();
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = g;
    ctx.fillRect(lamp.at[0] * cell - r, lamp.at[1] * cell - r, r * 2, r * 2);
    ctx.restore();
  }

  // 11. Общая цветокоррекция пака и виньетка.
  const grade = pack.spec.grade;
  const out = canvas(W, H);
  out.x.filter = `brightness(${grade.brightness}) saturate(${grade.saturation})`;
  out.x.drawImage(main.c, 0, 0);
  out.x.filter = "none";
  if (grade.tint && grade.tintStrength > 0) {
    out.x.globalCompositeOperation = "color";
    out.x.globalAlpha = grade.tintStrength;
    out.x.fillStyle = grade.tint;
    out.x.fillRect(0, 0, W, H);
    out.x.globalAlpha = 1;
    out.x.globalCompositeOperation = "source-over";
  }
  if (grade.vignette > 0) {
    const v = out.x.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
    v.addColorStop(0, "rgba(0,0,0,0)");
    v.addColorStop(1, `rgba(0,0,0,${grade.vignette})`);
    out.x.fillStyle = v;
    out.x.fillRect(0, 0, W, H);
  }
  if (options.transparentVoid) {
    const keep = canvas(W, H);
    keep.x.drawImage(floorMask.c, 0, 0);
    keep.x.drawImage(wallMask.c, 0, 0);
    out.x.globalCompositeOperation = "destination-in";
    out.x.drawImage(keep.c, 0, 0);
  }
  return { canvas: out.c, decals, missingAssets: [...missing], slabs };
}

function hexA(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

/** Обводка силуэта: копии маски по кругу радиуса r, закрашенные цветом туши (рисуется под самим слоем). */
function dilate(mask: Canvas, W: number, H: number, r: number, color: string): Canvas {
  const out = canvas(W, H);
  const steps = r > 4 ? 16 : 8;
  for (let k = 0; k < steps; k++) {
    const t = (2 * Math.PI * k) / steps;
    out.x.drawImage(mask, Math.cos(t) * r, Math.sin(t) * r);
  }
  out.x.globalCompositeOperation = "source-in";
  out.x.fillStyle = color;
  out.x.fillRect(0, 0, W, H);
  return out.c;
}

export interface WallPost {
  x: number;
  y: number;
  size: number;
  style: string;
}

/** Узлы стен, где нужен столб: конец стены (косяк проёма), угол, развилка; на прямой — каждые postEvery клеток. */
export function wallPosts(pack: Pack, drawn: EdgeInfo[]): WallPost[] {
  const nodes = new Map<string, { dirs: Set<string>; style: string }>();
  for (const e of drawn) {
    const { o, x, y } = parseEdge(e.key);
    const ends: [number, number, string][] = o === "h" ? [[x, y, "E"], [x + 1, y, "W"]] : [[x, y, "S"], [x, y + 1, "N"]];
    for (const [vx, vy, dir] of ends) {
      const k = `${vx},${vy}`;
      let n = nodes.get(k);
      if (!n) nodes.set(k, n = { dirs: new Set(), style: e.style });
      n.dirs.add(dir);
    }
  }
  const out: WallPost[] = [];
  for (const [k, n] of nodes) {
    const style = pack.spec.walls[n.style] ?? pack.spec.walls[pack.spec.defaultWall];
    if (!style.post) continue;
    const [x, y] = k.split(",").map(Number);
    const straight = n.dirs.size === 2 && ((n.dirs.has("E") && n.dirs.has("W")) || (n.dirs.has("N") && n.dirs.has("S")));
    const every = style.postEvery > 0 && straight && (n.dirs.has("E") ? x : y) % style.postEvery === 0;
    if (!straight || every) out.push({ x, y, size: style.post, style: n.style });
  }
  return out.sort((a, b) => a.y - b.y || a.x - b.x);
}
