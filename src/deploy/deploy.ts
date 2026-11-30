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

export async function deployMap(specPath: string, options: { root: string; dryRun?: boolean; host?: string; remote?: string; skipBuild?: boolean }): Promise<number> {
  const { root, dryRun = false } = options;
  const cfg = deployConfig(root, options);
  const result = await buildMap(specPath, { root });
  if (result.report.errors) {
    console.error(`Сборка с ошибками (${result.report.errors}) — загрузка отменена. Смотрите ${join(result.outDir, "report.md")}`);
    return 1;
  }
  const id = result.map.spec.id;
  const manifest = JSON.parse(readFileSync(join(result.outDir, "manifest.json"), "utf8"));
  const remoteDir = `${cfg.remoteData}/assets/maps/${id}`;
  if (!/^[a-z0-9-]+$/.test(id) || !remoteDir.includes("/assets/maps/") || /['\\\n]/.test(remoteDir)) throw new Error(`Недопустимый путь загрузки: ${remoteDir}`);

  // Foundry раздаёт файлы Data любому, кто знает адрес, а адрес папки карты виден по фону сцены. Поэтому открыто лежат
  // только фоны, а данные ГМа (сцена с потайными дверями и скриптами, журнал с решениями) — в папке со случайным
  // именем: её находит мост через файловый браузер ГМа. Превью, отчёты и .dd2vtt остаются локально.
  const publicFiles = (manifest.files as string[]).filter((f) => f.startsWith(`${id}-`) && f.endsWith(".webp"));
  const gmDir = `gm-${randomBytes(12).toString("hex")}`;
  const stage = mkdtempSync(join(tmpdir(), "rpgm-deploy-"));
  try {
    for (const f of publicFiles) copyFileSync(join(result.outDir, f), join(stage, f));
    mkdirSync(join(stage, gmDir));
    for (const f of [manifest.scene, manifest.journal, manifest.traps].filter(Boolean)) copyFileSync(join(result.outDir, f), join(stage, gmDir, f));
    writeFileSync(join(stage, gmDir, "manifest.json"), JSON.stringify({ ...manifest, files: undefined, gm: gmDir }, null, 2));
    writeFileSync(join(stage, "manifest.json"), JSON.stringify({ id, name: manifest.name, version: manifest.version, buildHash: manifest.buildHash, private: true }, null, 2));
    console.log(`Загрузка ${id} (${result.buildHash}) → ${cfg.host}:${remoteDir}`);

    if (!run("ssh", [...SSH_OPTS, cfg.host, `mkdir -p '${remoteDir}'`], dryRun).ok) return 1;
    if (!run("scp", [...SSH_OPTS, "-q", "-r", ...publicFiles, gmDir, "manifest.json", `${cfg.host}:${remoteDir}/`], dryRun, stage).ok) return 1;

    // Чистка своей папки: старые фоны, прежние папки ГМа и файлы ГМа, лежавшие открыто до версии с приватной папкой.
    const keep = new Set([...publicFiles, "manifest.json", `${gmDir}/`]);
    const list = run("ssh", [...SSH_OPTS, cfg.host, `ls -1 -p '${remoteDir}'`], dryRun);
    const legacy = /^(scene\.json|journal\.json|report\.(md|json)|rooms\.txt|preview-[a-z0-9-]+\.webp|[a-z0-9-]+\.dd2vtt)$/;
    const stale = list.out.split(/\r?\n/).filter((n) => !keep.has(n) && (
      (n.startsWith(`${id}-`) && n.endsWith(".webp")) || /^gm-[0-9a-f]{24}\/$/.test(n) || legacy.test(n)
    ));
    if (stale.length) run("ssh", [...SSH_OPTS, cfg.host, `cd '${remoteDir}' && rm -rf ${stale.map((n) => `'${n.replace(/\/$/, "")}'`).join(" ")}`], dryRun);

    const check = run("ssh", [...SSH_OPTS, cfg.host, `cd '${remoteDir}' && ls -1 . '${gmDir}'`], dryRun);
    if (!dryRun) {
      const missing = [...publicFiles, manifest.scene, manifest.journal, manifest.traps].filter((f) => f && !check.out.includes(f));
      if (missing.length) { console.error(`На сервере нет файлов: ${missing.join(", ")}`); return 1; }
    }
    console.log(`Готово: фонов ${publicFiles.length}, данные ГМа в ${gmDir}/${stale.length ? `, удалено старого ${stale.length}` : ""}.`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  console.log("В Foundry: каталог сцен → «rpg-maker: импорт карт» → выбрать карту → Импортировать/Обновить.");
  return 0;
}
