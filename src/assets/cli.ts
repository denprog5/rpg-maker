// rpgm asset …: список, генерация через Codex, приём готовых картинок, проверка и лист-превью.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { assetSource, loadPack, type GenEntry, type Pack } from "../library/pack.ts";
import { runCodexImage } from "./codex.ts";
import { processAsset, splitSheet } from "./process.ts";
import { codexBatchInstruction, sheetSubjectPrompt, sizeFor, subjectPrompt } from "./prompt.ts";
import { contactSheet } from "./sheet.ts";

export interface GenOutcome {
  id: string;
  ok: boolean;
  problems: string[];
  seconds: number;
}

export interface GenOptions {
  parallel?: number;
  /** Картинок на одну сессию Codex. */
  batch?: number;
  /** Мелкие предметы и декали без явного `sheet` собирать в листы 2 × 2. */
  autoSheets?: boolean;
  attempts?: number;
  log?: (s: string) => void;
  /** Вызывается после каждого принятого ассета: так лист-превью собирает только новое. */
  onAccepted?: (id: string) => void;
}

/** Мелочь, которой хватает четверти листа 1024 × 1024 (512 px на ≤ 2 клетки при ppc 200). */
export function sheetable(e: GenEntry): boolean {
  if (e.kind === "texture" || e.kind === "wall" || e.light === "mechanism") return false;
  const [w, h] = e.footprint ?? [1, 1];
  return e.kind === "decal" ? Math.max(w, h) <= 2 : Math.max(w, h) <= 1.6 && w * h <= 1.6;
}

/** Группы генерации: одиночные записи и листы 2 × 2 (явный `sheet` или автоматически для мелочи). */
export function plan(entries: GenEntry[], autoSheets = true): GenEntry[][] {
  const sheets = new Map<string, GenEntry[]>();
  const jobs: GenEntry[][] = [];
  for (const e of entries) {
    // sheet: none — всегда отдельной картинкой (например, ассет привязан к углу холста).
    // Запись со своими примерами генерируется отдельно: примеры передаются на всю картинку.
    const key = e.sheet === "none" || e.references.length ? undefined : e.sheet ?? (autoSheets && sheetable(e) ? `auto-${e.kind}` : undefined);
    if (!key) { jobs.push([e]); continue; }
    let group = sheets.get(key);
    if (!group || group.length === 4) { group = []; sheets.set(key, group); jobs.push(group); }
    group.push(e);
  }
  // Группа из одного предмета генерируется как обычная картинка в полном разрешении.
  return jobs;
}

interface Job {
  entries: GenEntry[];
  name: string;
  attempt: number;
  lastReason: string;
}

/**
 * Картинки-примеры для записей: общие примеры стиля пака плюс references записей (id ассета пака или библиотеки либо путь
 * от папки пака). derivedFrom — библиотеки, чьи ассеты стали примерами: их лицензия распространяется на результат.
 */
export function referencesFor(pack: Pack, entries: GenEntry[]): { files: string[]; derivedFrom: string[]; missing: string[] } {
  const files = pack.spec.style.references.map((r) => resolve(pack.dir, r)).filter(existsSync);
  const derivedFrom = new Set<string>();
  const missing: string[] = [];
  for (const ref of new Set(entries.flatMap((e) => e.references))) {
    if (pack.assets.has(ref)) {
      files.push(pack.assetPath(ref));
      const lib = pack.libraryOf.get(ref);
      if (lib) derivedFrom.add(lib);
      continue;
    }
    const path = resolve(pack.dir, ref);
    if (existsSync(path)) files.push(path);
    else missing.push(ref);
  }
  return { files: [...new Set(files)], derivedFrom: [...derivedFrom], missing };
}

export async function generateAssets(pack: Pack, entries: GenEntry[], options: GenOptions = {}): Promise<GenOutcome[]> {
  const log = options.log ?? ((s: string) => console.log(s));
  const rawDir = join(pack.dir, "_raw");
  mkdirSync(rawDir, { recursive: true });
  const attempts = options.attempts ?? 2;
  const batch = Math.max(1, Math.min(6, options.batch ?? 3));
  const queue: Job[] = plan(entries, options.autoSheets !== false).map((group) => ({
    entries: group,
    name: group.length > 1 ? `sheet-${group.map((e) => e.id).join("+")}`.slice(0, 120) : group[0].id,
    attempt: 1,
    lastReason: ""
  }));
  const results: GenOutcome[] = [];
  let stopped = "";
  let tokens = 0;
  let sessions = 0;
  const fail = (job: Job) => {
    for (const e of job.entries) if (!results.some((r) => r.id === e.id)) results.push({ id: e.id, ok: false, problems: [job.lastReason || "неизвестно"], seconds: 0 });
  };
  const retry = (job: Job) => {
    if (job.attempt >= attempts) return fail(job);
    job.attempt++;
    queue.push(job);
  };

  const worker = async () => {
    while (queue.length && !stopped) {
      // Повторы идут по одной картинке: если сессия на несколько картинок сорвалась, остальные не страдают.
      // Задания со своими примерами — отдельной сессией: примеры Codex видит на все картинки сессии.
      const own = (j: Job) => j.entries.some((e) => e.references.length);
      let take: Job[];
      if (queue[0].attempt > 1 || own(queue[0])) take = queue.splice(0, 1);
      else {
        const n = queue.findIndex((j, i) => i >= batch || j.attempt > 1 || own(j));
        take = queue.splice(0, n < 0 ? Math.min(batch, queue.length) : n);
      }
      const refs = referencesFor(pack, take.flatMap((j) => j.entries));
      if (refs.missing.length) log(`  ▲ примеры не найдены: ${refs.missing.join(", ")}`);
      const files = take.map((j) => `${j.name}${j.attempt > 1 ? `-try${j.attempt}` : ""}.png`);
      const requests = take.map((j, i) => ({
        subject: j.entries.length > 1 ? sheetSubjectPrompt(pack, j.entries) : subjectPrompt(pack, j.entries[0]),
        size: j.entries.length > 1 ? "1024x1024" as const : sizeFor(j.entries[0]),
        fileName: files[i]
      }));
      for (const [i, j] of take.entries()) log(`→ ${j.name}: генерация (${requests[i].size}, попытка ${j.attempt}${take.length > 1 ? `, сессия на ${take.length}` : ""})`);
      // Своя папка на каждую сессию: параллельные запуски не подхватят чужую картинку как свою.
      const runDir = join(rawDir, `s${Date.now().toString(36)}-${++sessions}`);
      mkdirSync(runDir, { recursive: true });
      const run = await runCodexImage({ cwd: runDir, instruction: codexBatchInstruction(requests, refs.files.length), expectedFiles: files, references: refs.files });
      tokens += run.tokens ?? 0;
      for (const [i, job] of take.entries()) {
        const file = run.files[i];
        if (!file) {
          job.lastReason = run.reason ?? "файл не появился";
          log(`  ✖ ${job.name}: ${job.lastReason} (${run.seconds.toFixed(0)} с)`);
          if (run.limit) { fail(job); continue; }
          if (/IMAGEGEN_UNAVAILABLE/.test(job.lastReason)) { fail(job); continue; }
          retry(job);
          continue;
        }
        const inputs = job.entries.length > 1 ? await splitSheet(file) : [file];
        let allOk = true;
        for (const [k, entry] of job.entries.entries()) {
          try {
            const { qa } = await processAsset(pack, entry, inputs[k], {
              raw: relative(pack.dir, file), attempt: job.attempt,
              seconds: Math.round(run.seconds / take.length), size: requests[i].size, ...(job.entries.length > 1 ? { sheet: k } : {}),
              ...(refs.files.length ? { references: [...pack.spec.style.references, ...entry.references] } : {}),
              ...(refs.derivedFrom.length ? { derivedFrom: refs.derivedFrom } : {})
            });
            log(`  ${qa.ok ? "✔" : "▲"} ${entry.id}${qa.problems.length ? `: ${qa.problems.join("; ")}` : ""}`);
            const prev = results.findIndex((r) => r.id === entry.id);
            if (prev >= 0) results.splice(prev, 1);
            results.push({ id: entry.id, ok: qa.ok, problems: qa.problems, seconds: run.seconds / take.length });
            options.onAccepted?.(entry.id);
            if (!qa.ok) allOk = false;
          } catch (error) {
            allOk = false;
            job.lastReason = (error as Error).message;
            log(`  ✖ ${entry.id}: ${job.lastReason}`);
          }
        }
        // Повтор только при явном браке одиночного ассета; результат с замечаниями уже сохранён.
        if (!allOk && job.entries.length === 1 && job.attempt < attempts) {
          log(`  ↻ ${job.name}: повтор из-за замечаний проверки`);
          job.lastReason ||= "замечания проверки";
          retry(job);
        }
      }
      if (run.limit && !stopped) {
        stopped = run.reason ?? "лимит подписки";
        log(`■ Генерация остановлена: ${stopped}. Продолжить: rpgm asset gen ${pack.spec.id} --missing`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.parallel ?? 2) }, worker));
  // Задания, до которых не дошла очередь после остановки по лимиту.
  if (stopped) for (const e of entries) if (!results.some((r) => r.id === e.id)) results.push({ id: e.id, ok: false, problems: [stopped], seconds: 0 });
  if (sessions) log(`Сессий Codex: ${sessions}, токенов: ${tokens.toLocaleString("ru-RU")}${tokens ? ` (≈${Math.round(tokens / Math.max(1, results.filter((r) => r.seconds > 0).length)).toLocaleString("ru-RU")} на ассет)` : ""}`);
  return results;
}

export async function assetCommand(root: string, positionals: string[], values: Record<string, unknown>): Promise<number> {
  const [sub, packId, ...ids] = positionals;
  if (!sub || !packId) throw new Error("Использование: rpgm asset list|gen|ingest|sheet|qa <pack> …");
  const pack = loadPack(packId, root);
  switch (sub) {
    case "list": {
      // --source own (сгенерированные и принятые) | library | exclusive | missing; --map — эксклюзивы этой карты.
      const want = values.source as string | undefined;
      const mapId = values.map as string | undefined;
      const known = new Set(pack.spec.generate.map((e) => e.id));
      const rows = pack.spec.generate.map((e) => ({ e, src: assetSource(pack, e.id), meta: pack.assets.get(e.id) }))
        .filter(({ e, src }) => (!mapId || src.maps?.includes(mapId)) && (!want ||
          (want === "own" && (src.origin === "generated" || src.origin === "ingested")) || (want === "library" && src.origin === "library") ||
          (want === "exclusive" && Boolean(src.maps)) || (want === "missing" && src.origin === "planned")));
      // Свои и эксклюзивы — новые сверху.
      if (want === "own" || want === "exclusive") rows.sort((x, y) => (y.src.created ?? "").localeCompare(x.src.created ?? ""));
      const label = { generated: "сгенерирован", ingested: "принят", library: "из библиотеки", planned: "нет", missing: "нет" } as const;
      for (const { e, src, meta } of rows) {
        const qa = meta?.qa as { ok?: boolean; problems?: string[] } | undefined;
        const notes = [
          src.origin === "library" ? `${src.library}: ${pack.aliased.get(e.id)}` : "",
          src.created ? new Date(src.created).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "",
          src.maps ? `эксклюзив: ${src.maps.join(", ")}` : "",
          src.derivedFrom ? `по примерам из ${src.derivedFrom.join(", ")}` : "",
          src.origin !== "library" && qa?.ok === false ? `замечания: ${qa.problems?.join("; ")}` : ""
        ].filter(Boolean).join(" · ");
        console.log(`  ${e.kind.padEnd(8)} ${e.id.padEnd(22)} ${label[src.origin].padEnd(13)} ${notes}`);
      }
      if (!want && !mapId) for (const id of pack.own.keys()) if (!known.has(id)) console.log(`  (вне списка) ${id}`);
      const count = (o: string) => pack.spec.generate.filter((e) => assetSource(pack, e.id).origin === o).length;
      console.log(`Всего ${pack.spec.generate.length}: сгенерировано ${count("generated")}, принято ${count("ingested")}, из библиотек ${count("library")}, нет ${count("planned")}; эксклюзивов ${pack.exclusive.size}` +
        (pack.spec.libraries.length ? `; в библиотеках ${pack.spec.libraries.join(", ")} — ${pack.libraryOf.size - pack.aliased.size} ассетов` : ""));
      return 0;
    }
    case "gen": {
      let entries = pack.spec.generate;
      if (ids.length) entries = entries.filter((e) => ids.includes(e.id));
      else if (values.missing || !values.force) entries = entries.filter((e) => !pack.assets.has(e.id));
      if (!entries.length) { console.log("Генерировать нечего: все ассеты на месте (используйте --force или укажите id)"); return 0; }
      const autoSheets = !values["no-sheets"];
      const jobs = plan(entries, autoSheets);
      const batch = Number(values.batch ?? 3);
      console.log(`Генерация ${entries.length} ассетов: ${jobs.length} картинок, по ${batch} на сессию Codex, параллельно ${values.parallel ?? 2}. Сырьё: ${join(pack.dir, "_raw")}`);
      const fresh: string[] = [];
      const results = await generateAssets(pack, entries, { parallel: Number(values.parallel ?? 2), batch, autoSheets, onAccepted: (id) => fresh.push(id) });
      writeFileSync(join(pack.dir, "contact-sheet.webp"), await contactSheet(pack));
      // Отдельный лист только с новыми ассетами: для просмотра не нужно грузить весь пак.
      if (fresh.length) writeFileSync(join(pack.dir, "contact-sheet-last.webp"), await contactSheet(pack, { ids: fresh, title: "новые" }));
      const bad = results.filter((r) => !r.ok);
      console.log(`Готово: ${results.length - bad.length} без замечаний, ${bad.length} с замечаниями. Новые: ${join(pack.dir, "contact-sheet-last.webp")}`);
      return bad.length ? 1 : 0;
    }
    case "ingest": {
      const [id, file] = ids;
      const entry = pack.spec.generate.find((e) => e.id === id);
      if (!entry || !file) throw new Error("Использование: rpgm asset ingest <pack> <id из generate> <файл>");
      const { qa } = await processAsset(pack, entry, resolve(file), { generator: "ingest", file });
      console.log(`${id}: ${qa.ok ? "принят" : `принят с замечаниями: ${qa.problems.join("; ")}`}`);
      return 0;
    }
    case "sheet": {
      const out = join(pack.dir, ids.length ? "contact-sheet-last.webp" : "contact-sheet.webp");
      writeFileSync(out, await contactSheet(pack, ids.length ? { ids } : {}));
      console.log(`Лист-превью: ${out}`);
      return 0;
    }
    case "qa": {
      let bad = 0;
      for (const meta of pack.own.values()) {
        const qa = meta.qa as { ok?: boolean; problems?: string[] } | undefined;
        if (qa?.ok === false) { bad++; console.log(`  ▲ ${meta.id}: ${qa.problems?.join("; ")}`); }
      }
      console.log(`Проверено ${pack.own.size}, с замечаниями ${bad}`);
      return bad ? 1 : 0;
    }
    case "clean-raw": {
      rmSync(join(pack.dir, "_raw"), { recursive: true, force: true });
      console.log("Сырьё удалено");
      return 0;
    }
    default:
      throw new Error(`Неизвестная подкоманда asset ${sub}`);
  }
}
