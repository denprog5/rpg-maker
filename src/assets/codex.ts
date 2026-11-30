// Запуск `codex exec` на одну или несколько картинок: промпт через stdin, рабочая папка — сырьё пака.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface CodexRun {
  ok: boolean;
  /** Найденный файл для каждого ожидаемого имени, по порядку; undefined — картинка не появилась. */
  files: (string | undefined)[];
  /** Первый файл — для запусков на одну картинку. */
  file?: string;
  log: string;
  reason?: string;
  /** Исчерпан лимит подписки ChatGPT: дальнейшие запуски бессмысленны до указанного времени. */
  limit?: boolean;
  seconds: number;
  /** Сколько токенов Codex сообщил в конце сессии. */
  tokens?: number;
}

/** Сообщение Codex о лимите подписки, например «You've hit your usage limit … try again at 3:02 PM». */
export function usageLimit(log: string): { retryAt?: string } | undefined {
  if (!/hit your usage limit|usage limit reached|rate limit exceeded/i.test(log)) return undefined;
  return { retryAt: /try again (?:at|in) ([^.\n]+)/i.exec(log)?.[1]?.trim() };
}

/** «tokens used\n26 014» в конце лога Codex. */
export function tokensUsed(log: string): number | undefined {
  const m = /tokens used\s*\n\s*([\d\s ,.]+)/i.exec(log);
  if (!m) return undefined;
  const n = Number(m[1].replace(/[^\d]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function codexCommand(): { cmd: string; args: string[]; shell: boolean } {
  // Дополнительные аргументы Codex задаёт пользователь (например, `-c model_reasoning_effort=low`); сами мы настройки не меняем.
  const extra = (process.env.RPGM_CODEX_ARGS ?? "").split(/\s+/).filter(Boolean);
  if (process.env.RPGM_CODEX) return { cmd: process.env.RPGM_CODEX, args: extra, shell: process.platform === "win32" };
  if (process.platform === "win32" && process.env.APPDATA) {
    const js = join(process.env.APPDATA, "npm/node_modules/@openai/codex/bin/codex.js");
    if (existsSync(js)) return { cmd: process.execPath, args: [js, ...extra], shell: false };
    return { cmd: "codex.cmd", args: extra, shell: true };
  }
  return { cmd: "codex", args: extra, shell: false };
}

/** Живые запуски: при остановке rpgm гасим их вместе с дочерним codex.exe, иначе он остаётся сиротой. */
const running = new Set<ChildProcess>();

export function killTree(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else child.kill("SIGTERM");
}

let hooked = false;
function hookExit() {
  if (hooked) return;
  hooked = true;
  const stopAll = () => { for (const c of running) killTree(c); };
  process.once("exit", stopAll);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(sig, () => { stopAll(); process.exit(130); });
  }
}

export function runCodexImage(options: {
  cwd: string;
  instruction: string;
  expectedFile?: string;
  expectedFiles?: string[];
  references?: string[];
  timeoutMs?: number;
}): Promise<CodexRun> {
  const expected = options.expectedFiles ?? (options.expectedFile ? [options.expectedFile] : []);
  if (!expected.length) throw new Error("runCodexImage: не указаны ожидаемые файлы");
  const started = Date.now();
  const { cmd, args, shell } = codexCommand();
  const refs = (options.references ?? []).flatMap((r) => ["-i", r]);
  const fullArgs = [...args, "exec", "-s", "workspace-write", "--skip-git-repo-check", "-C", options.cwd, ...refs, "-"];
  const before = new Set(existsSync(options.cwd) ? readdirSync(options.cwd) : []);
  hookExit();
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, fullArgs, { cwd: options.cwd, shell, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    running.add(child);
    let log = "";
    child.stdout.on("data", (d) => { log += d; });
    child.stderr.on("data", (d) => { log += d; });
    const timeout = options.timeoutMs ?? 12 * 60_000 * expected.length;
    const timer = setTimeout(() => { log += "\n[rpgm] timeout"; killTree(child); }, timeout);
    child.on("error", (error) => { log += `\n[rpgm] ${error.message}`; });
    child.on("close", (code) => {
      running.delete(child);
      clearTimeout(timer);
      const seconds = (Date.now() - started) / 1000;
      const logTail = log.slice(-6000);
      const base = expected[0].replace(/\.png$/, "");
      writeFileSync(join(options.cwd, `${base}${expected.length > 1 ? `+${expected.length - 1}` : ""}.log`), log);
      const fresh = (name: string) => {
        const p = join(options.cwd, name);
        return existsSync(p) && statSync(p).mtimeMs >= started - 1000 ? p : undefined;
      };
      const files = expected.map(fresh);
      // Codex иногда сохраняет под другим именем: раздаём новые PNG недостающим именам, если их ровно столько же.
      const missingIdx = files.flatMap((f, i) => (f ? [] : [i]));
      if (missingIdx.length) {
        const known = new Set(expected);
        const extra = readdirSync(options.cwd)
          .filter((n) => n.toLowerCase().endsWith(".png") && !before.has(n) && !known.has(n))
          .map((n) => ({ n, t: statSync(join(options.cwd, n)).mtimeMs }))
          .sort((a, b) => a.t - b.t);
        if (extra.length === missingIdx.length) missingIdx.forEach((idx, k) => { files[idx] = join(options.cwd, extra[k].n); });
      }
      const tokens = tokensUsed(log);
      const small = files.map((f) => (f && statSync(f).size < 20_000 ? f : undefined));
      for (let i = 0; i < files.length; i++) if (small[i]) files[i] = undefined;
      const got = files.filter(Boolean).length;
      const base0 = { files, file: files[0], log: logTail, seconds, tokens };
      const limit = usageLimit(log);
      if (limit && got < expected.length) {
        resolvePromise({ ...base0, ok: false, limit: true,
          reason: `лимит подписки ChatGPT исчерпан${limit.retryAt ? `, повторить после ${limit.retryAt}` : ""}` });
      } else if (/IMAGEGEN_UNAVAILABLE/.test(logTail) && !got) {
        resolvePromise({ ...base0, ok: false, reason: "генератор недоступен (IMAGEGEN_UNAVAILABLE)" });
      } else if (small.some(Boolean) && !got) {
        resolvePromise({ ...base0, ok: false, reason: "файл подозрительно мал — похоже на заглушку" });
      } else if (!got) {
        resolvePromise({ ...base0, ok: false, reason: `Codex завершился с кодом ${code}, файл не появился` });
      } else {
        resolvePromise({ ...base0, ok: got === expected.length, reason: got < expected.length ? `появилось ${got} из ${expected.length} картинок` : undefined });
      }
    });
    child.stdin.end(options.instruction);
  });
}
