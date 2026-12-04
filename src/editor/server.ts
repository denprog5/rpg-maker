// Веб-редактор: статический клиент из editor/ и JSON API поверх тех же модулей, что и CLI.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { parseDocument } from "yaml";
import { buildMap } from "../build.ts";
import { parseEdge } from "../geometry/grid.ts";
import { type AssetMeta, assetSource, GenEntry, libraryDir, libraryRoot, listPacks, loadPack, packChain, type Pack } from "../library/pack.ts";
import { compositeNote } from "../library/composite.ts";
import { catalogOf, type CatalogQuery } from "../library/catalog.ts";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { propLayers } from "../render/layers.ts";
import { resolveMap } from "../spec/resolve.ts";
import { MapSpec } from "../spec/schema.ts";
import { MECHANISM_KINDS, PORTAL_KINDS, SLOT_KINDS } from "../spec/entities.ts";
import { TRAP_PRESETS } from "../spec/trap-presets.ts";
import { patchDocument, stringifyLike } from "../spec/yaml-patch.ts";
import { validateMap } from "../validate/validate.ts";
import { writeSpecFile } from "../generate/cells.ts";

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webp": "image/webp", ".png": "image/png",
  ".md": "text/markdown; charset=utf-8", ".svg": "image/svg+xml", ".dd2vtt": "application/json"
};
const ID = /^[a-z0-9-]+$/;

interface Job { id: number; title: string; status: "running" | "done" | "failed"; log: string; started: number }

export async function startEditor(options: { root: string; port: number }) {
  const { root } = options;
  const jobs: Job[] = [];
  let jobSeq = 0;

  const send = (res: ServerResponse, code: number, body: unknown, type = "application/json; charset=utf-8") => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) => new Promise<any>((ok, fail) => {
    let data = "";
    req.on("data", (d) => { data += d; if (data.length > 20_000_000) { fail(new Error("слишком большой запрос")); req.destroy(); } });
    req.on("end", () => { try { ok(data ? JSON.parse(data) : {}); } catch (e) { fail(e); } });
    req.on("error", fail);
  });
  const serveFile = (res: ServerResponse, base: string, rel: string) => {
    const full = normalize(join(base, rel));
    if (!full.startsWith(normalize(base + sep)) && full !== normalize(base)) return send(res, 403, { error: "forbidden" });
    if (!existsSync(full) || !statSync(full).isFile()) return send(res, 404, { error: "not found" });
    send(res, 200, readFileSync(full), MIME[extname(full)] ?? "application/octet-stream");
  };
  // Пак с подключёнными библиотеками собирается 200–400 мс (у Forgotten Adventures ~150 тыс. ассетов), а редактор
  // запрашивает его на каждую картинку. Держим собранный пак, пока не изменились pack.yaml, его ассеты и индексы
  // библиотек; файлы проверяем не чаще раза в 2 секунды — пачка запросов при открытии карты их не перечитывает.
  const packs = new Map<string, { stamp: string; checked: number; pack: Pack }>();
  const mtime = (file: string) => { try { const st = statSync(file); return `${st.size}:${st.mtimeMs}`; } catch { return "-"; } };
  const packStamp = (id: string, libraries: string[]) => {
    // Пак-жанр зависит и от родителей по extends: их pack.yaml и ассеты тоже входят в отпечаток.
    const dirs = packChain(join(libraryRoot(root), id));
    const dir = dirs[0];
    const own = dirs.map((d) => {
      const assets = join(d, "assets");
      return existsSync(assets) ? readdirSync(assets).filter((n) => n.endsWith(".json")).map((n) => mtime(join(assets, n))).join(",") : "";
    }).join(";");
    const libs = libraries.map((lib) => {
      const d = libraryDir(libraryRoot(root), lib);
      return d ? [mtime(join(d, "library.yaml")), mtime(join(d, "index.json")), mtime(join(d, "assets"))].join("/") : "?";
    });
    return [...dirs.map((d) => mtime(join(d, "pack.yaml"))), mtime(join(dir, "pack.local.yaml")), own, ...libs].join("|");
  };
  const getPack = (id: string): Pack => {
    const cached = packs.get(id);
    const now = Date.now();
    if (cached && now - cached.checked < 2000) return cached.pack;
    if (cached) {
      cached.checked = now;
      if (packStamp(id, cached.pack.spec.libraries) === cached.stamp) return cached.pack;
    }
    const pack = loadPack(id, root);
    packs.set(id, { stamp: packStamp(id, pack.spec.libraries), checked: now, pack });
    return pack;
  };
  /** Версия файла ассета для адреса картинки: браузер кэширует картинку навсегда, а новая версия меняет адрес. */
  const assetVersion = (pack: Pack, aid: string) => {
    try { const st = statSync(pack.assetPath(aid)); return `${st.size.toString(36)}${Math.round(st.mtimeMs).toString(36)}`; } catch { return undefined; }
  };
  const hashText = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 16);
  const mapPath = (id: string) => {
    if (!ID.test(id)) throw new Error("bad id");
    return join(root, "maps", id, "map.yaml");
  };
  /** Итоговые картинки этажей последней сборки (без сетки и пометок) — то, что увидят игроки в Foundry. */
  const lastBackgrounds = (id: string) => {
    const manifest = join(root, "out", id, "manifest.json");
    if (!existsSync(manifest)) return [];
    const m = JSON.parse(readFileSync(manifest, "utf8")) as { backgrounds?: Record<string, string> };
    return Object.entries(m.backgrounds ?? {}).map(([level, path]) => ({ level, url: `/out/${id}/${path.split("/").pop()}` }));
  };

  /** Разрешённая модель в компактном виде для отрисовки в браузере. */
  const analyze = (spec: MapSpec) => {
    const pack = getPack(spec.style);
    const map = resolveMap(spec, pack);
    const report = validateMap(map);
    return {
      issues: map.issues.items,
      levels: map.levels.map((level, i) => {
        const lr = report.levels[i];
        const layers = propLayers(level.props);
        return {
          id: level.id,
          edges: [...level.edges.values()].filter((e) => e.kind !== "open").map((e) => {
            const { o, x, y } = parseEdge(e.key);
            return [o, x, y, e.kind, e.profile];
          }),
          blocked: [...level.blocked.keys()].filter((c) => level.blocked[c]),
          lane: lr?.lane ? { found: lr.lane.found, width: lr.lane.width, path: lr.lane.path, cells: [...lr.lane.cells] } : null,
          lights: level.lights.map((l) => ({ id: l.id, at: l.at, dim: l.config.dim, bright: l.config.bright, color: l.config.color, source: l.source })),
          props: level.props.map((p, i) => ({ id: p.id, poly: p.poly, profile: p.profile, cover: p.cover, difficult: p.difficult, layer: layers[i] })),
          // Предметы наборов мебели (groups): в YAML их нет поштучно, редактор рисует их по развёрнутым данным.
          // resolveLevel кладёт предметы групп после собственных props уровня, поэтому это ровно хвост списка.
          // layer — слой отрисовки как у фона: одеяло и подушки лежат поверх кровати.
          groupItems: level.props.slice(level.spec.props.length)
            .map((p, i) => ({ id: p.id, asset: p.spec.asset, center: p.center, size: p.size, rot: p.rot, flip: p.spec.flip, profile: p.profile, layer: layers[level.spec.props.length + i] })),
          stats: lr ? { floor: lr.floorCells, walkable: lr.walkableCells, reachable: lr.reachableCells } : null
        };
      }),
      errors: report.errors,
      warnings: report.warnings
    };
  };

  const assetInfo = (pack: Pack, aid: string) => {
    const meta = pack.assets.get(aid);
    const entry = pack.spec.generate.find((e) => e.id === aid);
    return {
      id: aid, kind: meta?.kind ?? entry?.kind, footprint: meta?.footprint ?? entry?.footprint ?? [1, 1],
      profile: meta?.profile ?? entry?.profile, light: meta?.light ?? entry?.light, ready: Boolean(meta), v: meta ? assetVersion(pack, aid) : undefined,
      qa: meta?.qa, prompt: entry?.prompt ?? meta?.prompt, tags: meta?.tags ?? entry?.tags ?? [],
      composite: compositeNote(String(meta?.source?.alias ?? aid)),
      ...assetSource(pack, aid)
    };
  };
  /** Ассеты для палитры: свои и запланированные, плюс библиотечные, которые уже стоят на карте (остальные — через поиск). */
  const packInfo = (id: string, mapRaw?: unknown) => {
    const pack = getPack(id);
    const used = new Set<string>();
    const walk = (v: unknown, key?: string) => {
      if (typeof v === "string") { if ((key === "asset" || key === "assets") && pack.assets.has(v)) used.add(v); return; }
      if (Array.isArray(v)) for (const x of v) walk(x, key);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
    };
    walk(mapRaw);
    // Ассеты наборов мебели, поставленных группами: в YAML карты их нет поштучно.
    const raw = mapRaw as { sets?: Record<string, { items?: { asset?: string }[] }>; levels?: { groups?: { set?: string; swap?: Record<string, string> }[] }[] } | undefined;
    for (const level of raw?.levels ?? []) for (const group of level.groups ?? []) {
      const set = (group.set && (raw?.sets?.[group.set] ?? pack.spec.sets[group.set])) || undefined;
      for (const item of set?.items ?? []) if (item.asset && pack.assets.has(item.asset)) used.add(item.asset);
      for (const swap of Object.values(group.swap ?? {})) if (pack.assets.has(swap)) used.add(swap);
    }
    // Эксклюзивы других карт в палитру не попадают (если только уже не стоят на этой карте).
    const mapId = (mapRaw as { id?: string } | undefined)?.id;
    const foreign = (aid: string) => pack.exclusive.has(aid) && !(mapId && pack.exclusive.get(aid)!.includes(mapId)) && !used.has(aid);
    const ids = [...new Set([...pack.spec.generate.map((e) => e.id), ...pack.own.keys(), ...pack.aliased.keys(), ...used])].filter((aid) => !foreign(aid));
    return {
      id: pack.spec.id, name: pack.spec.name, materials: pack.spec.materials, walls: Object.keys(pack.spec.walls),
      lights: pack.spec.lights, doors: Object.keys(pack.spec.doors), assets: ids.map((aid) => assetInfo(pack, aid)), ppc: pack.spec.ppc,
      libraryAssets: pack.assets.size - pack.own.size - pack.aliased.size
    };
  };
  /** Поиск по библиотекам пака: все слова запроса должны быть в тегах или id. */
  const searchLibrary = (id: string, query: string) => {
    const pack = getPack(id);
    const words = query.toLowerCase().split(/[\s+,]+/).filter((w) => w.length >= 2);
    if (!words.length) return [];
    const found: AssetMeta[] = [];
    for (const m of pack.assets.values()) {
      if (pack.own.has(m.id) || (m.kind !== "prop" && m.kind !== "decal")) continue;
      if (words.every((w) => m.id.includes(w) || m.tags.some((t) => t.startsWith(w)))) found.push(m);
      if (found.length >= 160) break;
    }
    return found.map((m) => assetInfo(pack, m.id));
  };

  // Миниатюры каталога: картинки FA бывают до 4000 px, а в сетке нужны 160 px. Делаются один раз и лежат в .cache/thumbs.
  const thumbDir = join(root, ".cache", "thumbs");
  let thumbsBusy = 0;
  const thumbQueue: (() => void)[] = [];
  const thumb = async (pack: Pack, aid: string): Promise<string> => {
    const v = assetVersion(pack, aid) ?? "0";
    const file = join(thumbDir, `${aid}-${v}.webp`);
    if (existsSync(file)) return file;
    // Не больше четырёх картинок одновременно: огромные текстуры FA иначе съедают память.
    if (thumbsBusy >= 4) await new Promise<void>((done) => thumbQueue.push(done));
    thumbsBusy++;
    try {
      if (existsSync(file)) return file;
      const image = await loadImage(pack.assetPath(aid));
      const k = Math.min(1, 160 / Math.max(image.width, image.height));
      const w = Math.max(1, Math.round(image.width * k));
      const h = Math.max(1, Math.round(image.height * k));
      const canvas = createCanvas(w, h);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, 0, 0, w, h);
      mkdirSync(thumbDir, { recursive: true });
      writeFileSync(file, await canvas.encode("webp", 82));
      return file;
    } finally {
      thumbsBusy--;
      thumbQueue.shift()?.();
    }
  };
  const catalogQuery = (url: URL, mapId?: string): CatalogQuery => ({
    cat: url.searchParams.get("cat") ?? undefined, sub: url.searchParams.get("sub") ?? undefined, q: url.searchParams.get("q") ?? undefined,
    kind: url.searchParams.get("kind") || undefined, size: url.searchParams.get("size") || undefined,
    profile: url.searchParams.get("profile") || undefined, mapId: url.searchParams.get("map") ?? mapId,
    offset: Number(url.searchParams.get("offset") ?? 0), limit: Number(url.searchParams.get("limit") ?? 120)
  });

  const startJob = (title: string, args: string[]) => {
    const job: Job = { id: ++jobSeq, title, status: "running", log: "", started: Date.now() };
    jobs.unshift(job);
    const child = spawn(process.execPath, [join(root, "bin", "rpgm.mjs"), ...args], { cwd: root, windowsHide: true });
    child.stdout.on("data", (d) => { job.log += d; });
    child.stderr.on("data", (d) => { job.log += d; });
    child.on("close", (code) => { job.status = code === 0 ? "done" : "failed"; });
    return job;
  };

  // Редактор слушает только 127.0.0.1, но страницу в браузере может открыть любой сайт: чужие Host (DNS rebinding)
  // и Origin отклоняем, а изменения принимаем только как JSON — такой запрос с чужого сайта требует preflight.
  const allowedHosts = new Set([`127.0.0.1:${options.port}`, `localhost:${options.port}`]);
  const server = createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(String(req.headers.host ?? ""))) return send(res, 403, { error: "bad host" });
      const origin = req.headers.origin;
      if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ""))) return send(res, 403, { error: "bad origin" });
      if (req.method !== "GET" && req.method !== "HEAD" && !String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return send(res, 415, { error: "нужен Content-Type: application/json" });
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      if (parts[0] !== "api") {
        if (parts[0] === "out") return serveFile(res, join(root, "out"), parts.slice(1).join("/"));
        return serveFile(res, join(root, "editor"), parts.length ? parts.join("/") : "index.html");
      }
      const [, route, a, b] = parts;
      if (route === "maps" && req.method === "GET") {
        const dir = join(root, "maps");
        const maps = existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(join(dir, d, "map.yaml"))).map((d) => {
          const text = readFileSync(join(dir, d, "map.yaml"), "utf8");
          return { id: d, name: /^name:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? d };
        }) : [];
        return send(res, 200, { maps, packs: listPacks(root) });
      }
      if (route === "map" && a) {
        const path = mapPath(a);
        if (req.method === "GET") {
          const text = readFileSync(path, "utf8");
          const doc = parseDocument(text);
          const spec = MapSpec.parse(doc.toJS());
          return send(res, 200, {
            spec, raw: doc.toJS(), fileHash: hashText(text), pack: packInfo(spec.style, doc.toJS()), analysis: analyze(spec), trapPresets: TRAP_PRESETS,
            kinds: { slot: SLOT_KINDS, portal: PORTAL_KINDS, mechanism: MECHANISM_KINDS }
          });
        }
        if (req.method === "PUT") {
          const body = await readBody(req);
          const parsed = MapSpec.safeParse(body.spec);
          if (!parsed.success) return send(res, 400, { error: parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
          if (existsSync(path)) {
            const text = readFileSync(path, "utf8");
            // Файл мог поменяться вне редактора (агент, другая вкладка): молча затирать эти правки нельзя.
            if (body.baseHash && body.baseHash !== hashText(text) && !body.force) {
              return send(res, 409, { conflict: true, error: "map.yaml изменён вне редактора после открытия карты" });
            }
            if (!existsSync(path + ".bak")) copyFileSync(path, path + ".bak");
            // Правки накладываются на документ: комментарии и оформление файла сохраняются.
            const doc = patchDocument(parseDocument(text), body.spec);
            const out = stringifyLike(doc, text);
            writeFileSync(path, out);
            return send(res, 200, { ok: true, fileHash: hashText(out), analysis: analyze(parsed.data) });
          }
          writeSpecFile(path, body.spec, "Сохранено веб-редактором rpg-maker");
          return send(res, 200, { ok: true, fileHash: hashText(readFileSync(path, "utf8")), analysis: analyze(parsed.data) });
        }
      }
      if (route === "check" && req.method === "POST") {
        const body = await readBody(req);
        const parsed = MapSpec.safeParse(body.spec);
        if (!parsed.success) return send(res, 200, { schemaError: parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
        return send(res, 200, analyze(parsed.data));
      }
      if (route === "build" && a && req.method === "POST") {
        if (!ID.test(a)) throw new Error("bad id");
        const result = await buildMap(mapPath(a), { root });
        return send(res, 200, {
          buildHash: result.buildHash, errors: result.report.errors, warnings: result.report.warnings, schema: result.schema,
          files: result.files.map((f) => `/out/${a}/${f}`), backgrounds: lastBackgrounds(a),
          builtAt: new Date().toISOString(), review: result.review
        });
      }
      // Последняя сборка карты: итоговая картинка и превью видны сразу при открытии, без новой сборки.
      if (route === "build" && a && req.method === "GET") {
        if (!ID.test(a)) throw new Error("bad id");
        const manifest = join(root, "out", a, "manifest.json");
        if (!existsSync(manifest)) return send(res, 200, { none: true });
        const m = JSON.parse(readFileSync(manifest, "utf8")) as { buildHash: string; files: string[]; builtAt: string; review?: string[] };
        const report = join(root, "out", a, "report.json");
        const issues = existsSync(report) ? (JSON.parse(readFileSync(report, "utf8")).issues ?? []) as { severity: string }[] : [];
        return send(res, 200, {
          buildHash: m.buildHash, builtAt: m.builtAt, errors: issues.filter((i) => i.severity === "error").length,
          warnings: issues.filter((i) => i.severity === "warn").length, files: m.files.map((f) => `/out/${a}/${f}`), backgrounds: lastBackgrounds(a),
          review: m.review ?? []
        });
      }
      if (route === "deploy" && a && req.method === "POST") {
        if (!ID.test(a)) throw new Error("bad id");
        const job = startJob(`Загрузка ${a} на сервер`, ["deploy", a]);
        return send(res, 200, job);
      }
      if (route === "new" && req.method === "POST") {
        const body = await readBody(req);
        if (!ID.test(body.id ?? "")) throw new Error("id карты — латиница, цифры и дефис");
        const args = body.kind === "empty"
          ? ["new", body.id, "--cols", String(body.cols ?? 30), "--rows", String(body.rows ?? 20)]
          : ["gen", body.kind, body.id, "--cols", String(body.cols ?? 40), "--rows", String(body.rows ?? 30), "--seed", String(body.seed ?? 1), ...(body.furnish ? ["--furnish"] : [])];
        const job = startJob(`Новая карта ${body.id}`, args);
        return send(res, 200, job);
      }
      if (route === "asset" && a && b && req.method === "GET") {
        if (!ID.test(a) || !ID.test(b)) throw new Error("bad id");
        const pack = getPack(a);
        if (!pack.assets.has(b)) return send(res, 404, { error: "not generated" });
        // Путь берётся из метаданных пака или библиотеки (картинки библиотеки по ссылке лежат вне проекта), а не из запроса.
        const file = pack.assetPath(b);
        if (!existsSync(file)) return send(res, 404, { error: "file missing" });
        // Адрес с ?v= (версия файла из палитры) неизменен — браузер берёт картинку из кэша без запроса.
        // Без версии браузер переспрашивает и получает 304, пока файл тот же.
        const st = statSync(file);
        const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
        const headers = {
          etag,
          "cache-control": url.searchParams.has("v") ? "private, max-age=31536000, immutable" : "no-cache",
          "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream"
        };
        if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers); return res.end(); }
        res.writeHead(200, headers);
        return res.end(readFileSync(file));
      }
      // Каталог ассетов: разделы по папкам библиотек, семейства вариантов, поиск по-русски и по-английски.
      if (route === "catalog" && a && req.method === "GET") {
        if (!ID.test(a)) throw new Error("bad pack id");
        const pack = getPack(a);
        const catalog = catalogOf(pack);
        const query = catalogQuery(url);
        if (!b) return send(res, 200, { sections: catalog.sections });
        if (b === "list") {
          const page = catalog.list(query);
          // Для наборов отдаются и ассеты всех предметов: их рисует призрак под курсором и холст сразу после постановки.
          return send(res, 200, {
            ...page, items: page.items.map((f) => ({
              ...f, cover: assetInfo(pack, f.cover),
              ...(f.kit ? { kitAssets: [...new Set(f.kit.items.map((i) => i.asset))].map((id) => assetInfo(pack, id)) } : {})
            }))
          });
        }
        if (b === "family") return send(res, 200, catalog.family(url.searchParams.get("key") ?? "", query).slice(0, 400).map((id) => assetInfo(pack, id)));
        // Постель для кровати FA: варианты цвета, в каждом одеяло и подушки на местах; картинки — сразу с ассетами.
        if (b === "bedding") {
          const options = catalog.bedding(url.searchParams.get("id") ?? "");
          const ids = [...new Set(options.flatMap((o) => o.items.map((i) => i.asset)))];
          return send(res, 200, { options, assets: ids.map((id) => assetInfo(pack, id)) });
        }
        if (b === "assets") {
          const ids = (url.searchParams.get("ids") ?? "").split(",").filter((id) => ID.test(id) && pack.assets.has(id)).slice(0, 200);
          return send(res, 200, ids.map((id) => assetInfo(pack, id)));
        }
        return send(res, 404, { error: "unknown catalog route" });
      }
      if (route === "thumb" && a && b && req.method === "GET") {
        if (!ID.test(a) || !ID.test(b)) throw new Error("bad id");
        const pack = getPack(a);
        if (!pack.assets.has(b)) return send(res, 404, { error: "not generated" });
        const file = await thumb(pack, b);
        res.writeHead(200, { "content-type": "image/webp", "cache-control": url.searchParams.has("v") ? "private, max-age=31536000, immutable" : "no-cache" });
        return res.end(readFileSync(file));
      }
      if (route === "lib-search" && a && req.method === "GET") {
        if (!ID.test(a)) throw new Error("bad pack id");
        return send(res, 200, searchLibrary(a, url.searchParams.get("q") ?? ""));
      }
      if (route === "asset-gen" && a && req.method === "POST") {
        if (!ID.test(a)) throw new Error("bad pack id");
        const body = await readBody(req);
        const pack = getPack(a);
        if (body.entry) {
          // Новый ассет: дописываем запись в generate пака с сохранением комментариев.
          const entry = GenEntry.parse(body.entry);
          const file = join(pack.dir, "pack.yaml");
          const doc = parseDocument(readFileSync(file, "utf8"));
          const list = doc.get("generate") as { items: { get(k: string): unknown }[]; add(v: unknown): void };
          if (list.items.some((i) => i.get("id") === entry.id)) throw new Error(`Ассет ${entry.id} уже есть в паке`);
          const node = doc.createNode(Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))));
          node.flow = true;
          list.add(node);
          writeFileSync(file, doc.toString({ lineWidth: 0 }));
          packs.delete(a);
        }
        const id = body.entry?.id ?? body.id;
        if (!ID.test(id ?? "")) throw new Error("bad asset id");
        const job = startJob(`Генерация ${id}`, ["asset", "gen", a, id, ...(body.force ? ["--force"] : [])]);
        return send(res, 200, job);
      }
      // ── Кампании: список, граф, проверки, места и заготовки заданий ──
      if (route === "campaigns" && req.method === "GET") {
        const dir = join(root, "campaigns");
        const list = existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(join(dir, d, "campaign.yaml"))).map((d) => {
          const text = readFileSync(join(dir, d, "campaign.yaml"), "utf8");
          return { id: d, name: /^name:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? d };
        }) : [];
        return send(res, 200, { campaigns: list });
      }
      if (route === "campaign" && a && req.method === "GET") {
        if (!ID.test(a)) throw new Error("bad id");
        const { loadCampaign, checkCampaign, campaignBrief, campaignGraphHtml } = await import("../campaign/campaign.ts");
        const { castSource } = await import("../campaign/cast.ts");
        const c = loadCampaign(a, root);
        checkCampaign(c);
        if (b === "graph") return send(res, 200, campaignGraphHtml(c), "text/html; charset=utf-8");
        const brief = campaignBrief(c);
        const out = join(root, "out", "campaigns", c.spec.id, "manifest.json");
        return send(res, 200, {
          spec: c.spec,
          issues: c.issues.items,
          maps: [...c.maps.values()].map((m) => ({ id: m.id, name: m.map.spec.name, scale: m.map.spec.scale, approval: m.map.spec.approval, errors: m.report.errors, warnings: m.report.warnings })),
          missing: c.missing,
          quests: brief.secret.quests,
          // Облик ролей: описание, слоты и есть ли портрет в cast/ кампании (файлы сборки — в build.cast).
          cast: brief.secret.cast.map((m) => ({ id: m.id, name: m.name, look: m.look, for: m.for, portrait: !!castSource(c.dir, m.id) })),
          build: existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null
        });
      }
      if (route === "campaign" && a && b === "build" && req.method === "POST") {
        if (!ID.test(a)) throw new Error("bad id");
        return send(res, 200, startJob(`Сборка кампании ${a}`, ["campaign", "build", a]));
      }
      if (route === "jobs") return send(res, 200, jobs.slice(0, 20).map((j) => ({ ...j, log: j.log.slice(-3000) })));
      send(res, 404, { error: "unknown api" });
    } catch (error) {
      send(res, 500, { error: (error as Error).message });
    }
  });
  await new Promise<void>((ok) => server.listen(options.port, "127.0.0.1", ok));
  console.log(`Редактор: http://127.0.0.1:${options.port}/  (Ctrl+C — остановить)`);
  return server;
}

export const editorRoot = (root: string) => resolve(root, "editor");
