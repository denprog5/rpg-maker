// Модуль-мост: архив для установки, макрос без установки и загрузка в data/Data/modules/ (только по явной команде).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deployConfig } from "./deploy.ts";
import { zipDirectory } from "./zip.ts";

const MODULE_ID = "rpg-maker-bridge";

export function moduleDir(root: string) {
  return join(root, "foundry-module", MODULE_ID);
}

export async function packModule(root: string): Promise<string> {
  const out = join(root, "out");
  mkdirSync(out, { recursive: true });
  const zip = join(out, `${MODULE_ID}.zip`);
  rmSync(zip, { force: true });
  zipDirectory(moduleDir(root), zip, MODULE_ID);
  return zip;
}

/** Тот же код моста одним скриптом для макроса Foundry: не нужна установка модуля и перезапуск сервера. */
export function writeMacro(root: string): string {
  const source = readFileSync(join(moduleDir(root), "scripts/bridge.mjs"), "utf8").replace(/^export /gm, "");
  const macro = `// rpg-maker: импорт карт. Создайте макрос типа «Скрипт», вставьте этот текст и запустите.\n${source}\nawait openMapBrowser();\n`;
  const file = join(root, "out", "rpg-maker-macro.js");
  mkdirSync(join(root, "out"), { recursive: true });
  writeFileSync(file, macro);
  return file;
}

/** Макрос «Расставить по слотам»: окно моста 2.1 для ГМа-человека (фишки существ на слоты жителей и встреч сцены). */
export function writeSlotsMacro(root: string): string {
  const macro = `// rpg-maker: расставить фишки по слотам текущей сцены. Макрос типа «Скрипт», нужен модуль rpg-maker-bridge 2.1+.
const api = game.modules.get("rpg-maker-bridge")?.api;
if (!api?.openSlotsDialog) ui.notifications.warn("rpg-maker: нужен модуль rpg-maker-bridge 2.1 или новее");
else await api.openSlotsDialog();
`;
  const file = join(root, "out", "rpg-maker-slots-macro.js");
  mkdirSync(join(root, "out"), { recursive: true });
  writeFileSync(file, macro);
  return file;
}

export function installModule(root: string, options: { host?: string; remote?: string; dryRun?: boolean }): number {
  const cfg = deployConfig(root, options);
  const target = `${cfg.remoteData}/modules/${MODULE_ID}`;
  const ssh = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15"];
  const steps: [string, string[]][] = [
    ["ssh", [...ssh, cfg.host, `mkdir -p '${target}'`]],
    ["scp", [...ssh, "-q", "-r", "module.json", "scripts", "styles", "lang", `${cfg.host}:${target}/`]],
    ["ssh", [...ssh, cfg.host, `ls -la '${target}' '${target}/scripts'`]]
  ];
  for (const [cmd, args] of steps) {
    if (options.dryRun) { console.log(`  [dry-run] ${cmd} ${args.join(" ")}`); continue; }
    const res = spawnSync(cmd, args, { encoding: "utf8", cwd: moduleDir(root) });
    if (res.status !== 0) { console.error(res.stdout + res.stderr); return 1; }
    if (cmd === "ssh" && args.at(-1)!.startsWith("ls")) console.log(res.stdout);
  }
  console.log(`Модуль загружен в ${target}. Foundry увидит его после следующего перезапуска сервера; затем включите его в мире.`);
  return 0;
}

export function moduleExists(root: string) {
  return existsSync(join(moduleDir(root), "module.json"));
}
