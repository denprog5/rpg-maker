// Загрузка сборки на сервер Foundry: только в data/Data/assets/maps/<id>/, без перезапуска Foundry.
// Сцену в мир добавляет модуль-мост rpg-maker-bridge по кнопке в каталоге сцен.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMap } from "../build.ts";

export interface DeployConfig {
  host: string;
  /** Каталог Data Foundry на сервере. */
  remoteData: string;
}

export function deployConfig(root: string, overrides: { host?: string; remote?: string } = {}): DeployConfig {
  const local = join(root, "rpgm.local.json");
  const file = existsSync(local) ? JSON.parse(readFileSync(local, "utf8")) : {};
  const host = overrides.host ?? process.env.RPGM_HOST ?? file.host;
  const remoteData = overrides.remote ?? process.env.RPGM_REMOTE_DATA ?? file.remoteData;
  // Адрес сервера не хранится в Git: только в rpgm.local.json или переменных окружения.
  if (!host || !remoteData) {
    throw new Error(`Не задан сервер Foundry: создайте ${local} с полями host ("user@host" для ssh) и remoteData (каталог Data Foundry на сервере) или задайте RPGM_HOST и RPGM_REMOTE_DATA.`);
  }
  return { host, remoteData };
}

// Локальные файлы передаются относительными путями с cwd: scp из Git Bash принимает «E:\…» за хост «E».
function run(cmd: string, args: string[], dryRun: boolean, cwd?: string): { ok: boolean; out: string } {
  const shown = `${cmd} ${args.map((a) => (/[\s'"]/.test(a) ? JSON.stringify(a) : a)).join(" ")}`;
  if (dryRun) { console.log(`  [dry-run] ${shown}`); return { ok: true, out: "" }; }
  const res = spawnSync(cmd, args, { encoding: "utf8", timeout: 10 * 60_000, cwd });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  if (res.status !== 0) console.error(`  ✖ ${shown}\n${out}`);
  return { ok: res.status === 0, out };
}

const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15"];

export interface UploadPlan {
  /** Папка в assets/maps/: id карты или campaign--<id>. */
  folder: string;
  /** Локальная папка с файлами. */
  from: string;
  /** Открытые файлы: фоны, тайлы, открытая сводка. */
  publicFiles: string[];
  /** Файлы ГМа: сцена, журнал, ловушки, тайная сводка — в папку gm-<случайное имя>. */
  gmFiles: string[];
  publicManifest: Record<string, unknown>;
  gmManifest: Record<string, unknown>;
  /** Чьи старые файлы чистить в папке: префикс имени. */
  prefix: string;
}

/**
 * Загрузка одной папки: открытое — рядом с manifest.json, тайное — в gm-<случайное имя>. Старые фоны, прежние папки
 * ГМа и файлы прежних раскладок удаляются только внутри своей папки assets/maps/<folder>/.
 */
export function uploadFolder(cfg: DeployConfig, plan: UploadPlan, dryRun = false): { ok: boolean; gmDir: string; stale: number } {
  const remoteDir = `${cfg.remoteData}/assets/maps/${plan.folder}`;
  if (!/^[a-z0-9-]+$/.test(plan.folder) || !remoteDir.includes("/assets/maps/") || /['\\\n]/.test(remoteDir)) throw new Error(`Недопустимый путь загрузки: ${remoteDir}`);
  const gmDir = `gm-${randomBytes(12).toString("hex")}`;
  const stage = mkdtempSync(join(tmpdir(), "rpgm-deploy-"));
  try {
    for (const f of plan.publicFiles) copyFileSync(join(plan.from, f), join(stage, f));
    mkdirSync(join(stage, gmDir));
    for (const f of plan.gmFiles) copyFileSync(join(plan.from, f), join(stage, gmDir, f));
    writeFileSync(join(stage, gmDir, "manifest.json"), JSON.stringify({ ...plan.gmManifest, gm: gmDir }, null, 2));
    writeFileSync(join(stage, "manifest.json"), JSON.stringify(plan.publicManifest, null, 2));
    if (!run("ssh", [...SSH_OPTS, cfg.host, `mkdir -p '${remoteDir}'`], dryRun).ok) return { ok: false, gmDir, stale: 0 };
    if (!run("scp", [...SSH_OPTS, "-q", "-r", ...plan.publicFiles, gmDir, "manifest.json", `${cfg.host}:${remoteDir}/`], dryRun, stage).ok) return { ok: false, gmDir, stale: 0 };
    const keep = new Set([...plan.publicFiles, "manifest.json", `${gmDir}/`]);
    const list = run("ssh", [...SSH_OPTS, cfg.host, `ls -1 -p '${remoteDir}'`], dryRun);
    const legacy = /^(scene\.json|journal\.json|report\.(md|json)|rooms\.txt|preview-[a-z0-9-]+\.webp|[a-z0-9-]+\.dd2vtt|gm-brief\.json|campaign-brief\.json)$/;
    // Имена идут в команду rm: берём только простые (буквы, цифры, точка, дефис, подчёркивание), прочее не трогаем.
    const stale = list.out.split(/\r?\n/).filter((n) => /^[A-Za-z0-9._-]+\/?$/.test(n) && !keep.has(n) && (
      (n.startsWith(plan.prefix) && n.endsWith(".webp")) || /^gm-[0-9a-f]{24}\/$/.test(n) || legacy.test(n)
    ));
    if (stale.length) run("ssh", [...SSH_OPTS, cfg.host, `cd '${remoteDir}' && rm -rf ${stale.map((n) => `'${n.replace(/\/$/, "")}'`).join(" ")}`], dryRun);
    const check = run("ssh", [...SSH_OPTS, cfg.host, `cd '${remoteDir}' && ls -1 . '${gmDir}'`], dryRun);
    if (!dryRun) {
      const missing = [...plan.publicFiles, ...plan.gmFiles].filter((f) => !check.out.includes(f));
      if (missing.length) { console.error(`На сервере нет файлов: ${missing.join(", ")}`); return { ok: false, gmDir, stale: stale.length }; }
    }
    return { ok: true, gmDir, stale: stale.length };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export type JournalMode = "world" | "none";

/** Готовая сборка карты без ошибок: выгрузка кампании не собирает карту второй раз. */
export interface Prebuilt { id: string; outDir: string; buildHash: string }

export async function deployMap(specPath: string, options: { root: string; dryRun?: boolean; host?: string; remote?: string; prebuilt?: Prebuilt; journal?: JournalMode }): Promise<number> {
  const { root, dryRun = false, journal = "world" } = options;
  const cfg = deployConfig(root, options);
  let result: Prebuilt;
  if (options.prebuilt) result = options.prebuilt;
  else {
    const built = await buildMap(specPath, { root });
    if (built.report.errors) {
      console.error(`Сборка с ошибками (${built.report.errors}) — загрузка отменена. Смотрите ${join(built.outDir, "report.md")}`);
      return 1;
    }
    result = { id: built.map.spec.id, outDir: built.outDir, buildHash: built.buildHash };
  }
  const id = result.id;
  const manifest = JSON.parse(readFileSync(join(result.outDir, "manifest.json"), "utf8"));
  if (manifest.buildHash !== result.buildHash) {
    console.error(`Сборка ${id} в ${result.outDir} не та, что проверена (${manifest.buildHash} вместо ${result.buildHash}): пересоберите кампанию с --force.`);
    return 1;
  }
  // Foundry раздаёт файлы Data любому, кто знает адрес, а адрес папки карты виден по фону сцены. Поэтому открыто лежат
  // только фоны, тайлы и открытая сводка, а данные ГМа (сцена с потайными дверями, журнал с решениями, тайная сводка) —
  // в папке со случайным именем: её находит мост через файловый браузер ГМа. Превью, отчёты и .dd2vtt остаются локально.
  const publicFiles = [...(manifest.files as string[]).filter((f) => f.startsWith(`${id}-`) && f.endsWith(".webp")), manifest.brief].filter(Boolean);
  const withJournal = journal !== "none";
  const gmFiles = [manifest.scene, withJournal ? manifest.journal : null, manifest.traps, manifest.briefSecret].filter(Boolean) as string[];
  console.log(`Загрузка ${id} (${result.buildHash}) → ${cfg.host}:${cfg.remoteData}/assets/maps/${id}${withJournal ? "" : " (без журнала ГМа)"}`);
  const up = uploadFolder(cfg, {
    folder: id, from: result.outDir, publicFiles, gmFiles, prefix: `${id}-`,
    publicManifest: { id, name: manifest.name, version: manifest.version, buildHash: manifest.buildHash, brief: manifest.brief, private: true },
    gmManifest: { ...manifest, files: undefined, journal: withJournal ? manifest.journal : null }
  }, dryRun);
  if (!up.ok) return 1;
  console.log(`Готово: открыто ${publicFiles.length} (фоны, тайлы, сводка), данные ГМа в ${up.gmDir}/${up.stale ? `, удалено старого ${up.stale}` : ""}.`);
  console.log("В Foundry: каталог сцен → «rpg-maker: импорт карт» → выбрать карту → Импортировать/Обновить.");
  return 0;
}
