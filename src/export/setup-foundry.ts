// Распаковка кода Foundry из лицензионного архива в vendor/foundry (вне Git) для проверки схемы сцен.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { foundryVendorPath, validateWithFoundry } from "./foundry-validate.ts";

function findZip(root: string): string | undefined {
  const dirs = [root, resolve(root, "../rpg"), resolve(root, "vendor")];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const hit = readdirSync(dir).filter((n) => /^FoundryVTT-Node-.*\.zip$/i.test(n)).sort().at(-1);
    if (hit) return join(dir, hit);
  }
  return undefined;
}

export async function setupFoundry(root: string, zipArg?: string): Promise<number> {
  const target = join(root, "vendor", "foundry");
  if (existsSync(foundryVendorPath(root)) && !zipArg) {
    console.log(`Код Foundry уже распакован: ${target}`);
  } else {
    const zip = zipArg ? resolve(zipArg) : findZip(root);
    if (!zip || !existsSync(zip)) {
      console.error("Архив FoundryVTT-Node-*.zip не найден. Укажите путь: rpgm setup-foundry <архив>");
      return 1;
    }
    mkdirSync(target, { recursive: true });
    console.log(`Распаковка common/ из ${zip} …`);
    // Для проверки схемы достаточно common/; bsdtar (Windows) и GNU tar с zip-поддержкой понимают архив.
    let res = spawnSync("tar", ["-xf", zip, "-C", target, "common"], { encoding: "utf8" });
    if (res.status !== 0 || !existsSync(foundryVendorPath(root))) {
      res = spawnSync("unzip", ["-q", "-o", zip, "common/*", "-d", target], { encoding: "utf8" });
    }
    if (!existsSync(foundryVendorPath(root))) {
      console.error(`Не удалось распаковать: ${res.stderr || res.stdout}`);
      return 1;
    }
  }
  const probe = await validateWithFoundry({ name: "probe", width: 1000, height: 1000, grid: { size: 100 } }, root);
  console.log(probe.ok ? `Проверка схемы работает: ${probe.message}` : `Схема загрузилась, но пробная сцена не прошла: ${probe.message}`);
  return probe.ok ? 0 : 1;
}
