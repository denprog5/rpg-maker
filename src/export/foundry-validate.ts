// Проверка сцены настоящей моделью данных Foundry из лицензионного дистрибутива.
// Код Foundry лежит только локально в vendor/foundry (см. `rpgm setup-foundry`) и не попадает в Git.
import { existsSync } from "node:fs";
import { BRIDGE_FIELDS } from "../../foundry-module/rpg-maker-bridge/scripts/fields.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

let foundryModule: any;

export function foundryVendorPath(root = process.cwd()) {
  return resolve(root, "vendor/foundry/common/server.mjs");
}

async function loadFoundry(root: string) {
  if (foundryModule) return foundryModule;
  const entry = foundryVendorPath(root);
  if (!existsSync(entry)) return undefined;
  const g = globalThis as any;
  g.CONFIG ??= {};
  g.game ??= {
    release: { version: "14.370", generation: 14 },
    system: { id: "dnd5e", version: "6.1.1", grid: { type: 1, distance: 1.5, units: "m", diagonals: 0 } },
    documentTypes: {}
  };
  foundryModule = await import(pathToFileURL(entry).href);
  g.foundry ??= foundryModule;
  g.CONST ??= foundryModule.CONST;
  return foundryModule;
}

export interface SchemaResult {
  checked: boolean;
  ok: boolean;
  message: string;
}

/**
 * Поля поведений регионов Foundry 14.370 и dnd5e 6.1.1 (client/data/region-behaviors, dnd5e module/data/region-behavior).
 * Модель сцены без клиента поведения не проверяет, поэтому сверяем тип, поля и события сами.
 */
export const BEHAVIOR_FIELDS: Record<string, string[]> = {
  adjustDarknessLevel: ["mode", "modifier"],
  applyActiveEffect: ["effects"],
  changeLevel: ["movementActions"],
  defineSurface: ["placement", "light", "move", "sight", "sound", "occlusion", "exposure", "culling"],
  displayScrollingText: ["events", "text", "color", "visibility", "once"],
  executeMacro: ["events", "uuid", "everyone"],
  executeScript: ["events", "source"],
  modifyMovementCost: ["difficulties"],
  pauseGame: ["once"],
  suppressWeather: [],
  teleportToken: ["destinations", "placement", "snap", "choice", "revealed", "dialog", "transition"],
  toggleBehavior: ["events", "enable", "disable"],
  "dnd5e.antimagic": [],
  "dnd5e.applyActiveEffect": ["effects", "dispositions", "sizes", "types"],
  "dnd5e.difficultTerrain": ["magical", "types", "ignoredDispositions"],
  "dnd5e.rotateArea": ["time", "tiles", "walls", "lights", "regions", "sounds", "directionMode", "positions", "status"],
  // DAS · Loot & Trade 0.23 (darsh-loot): adapter/container-behavior.mjs, adapter/trap-behavior.mjs, adapter/zone-behaviors.mjs.
  "darsh-loot.container": ["label", "actor", "table", "draws", "hoard", "theme", "rolled", "locked", "dc", "key", "sound", "owner", "hidden", "trap"],
  "darsh-loot.trap": ["label", "actor", "activity", "triggerRegion", "activation", "minSize", "height", "source", "initiative", "effectRegion",
    "armed", "rearm", "delay", "triggeredAt", "disarmDc", "failure", "disarmed", "hidden"],
  "darsh-loot.trapTrigger": ["trap"],
  "darsh-loot.mechanism": ["label", "reach", "hidden", "activation", "minSize", "mode", "active", "used", "tile", "imageOff", "imageOn", "sound", "actions"],
  // Собственные типы модуля-моста (rpg-maker 2): данные без кода, логика в модуле.
  ...Object.fromEntries(Object.entries(BRIDGE_FIELDS).map(([name, fields]) => [`rpg-maker-bridge.${name}`, fields]))
};
export const REGION_EVENTS = [
  "tokenEnter", "tokenExit", "tokenMoveIn", "tokenMoveOut", "tokenMoveWithin", "tokenAnimateIn", "tokenAnimateOut",
  "tokenTurnStart", "tokenTurnEnd", "tokenRoundStart", "tokenRoundEnd",
  "regionBoundary", "regionAnimation", "behaviorActivated", "behaviorDeactivated", "behaviorViewed", "behaviorUnviewed"
];

/** Ошибки поведений регионов: неизвестный тип, лишнее поле, неизвестное событие, пустой скрипт. */
export function checkBehaviors(scene: Record<string, any>): string[] {
  const out: string[] = [];
  for (const region of scene.regions ?? []) {
    for (const b of region.behaviors ?? []) {
      const where = `регион «${region.name}», поведение ${b.type}`;
      const fields = BEHAVIOR_FIELDS[b.type];
      if (!fields) { out.push(`${where}: неизвестный тип`); continue; }
      for (const key of Object.keys(b.system ?? {})) if (!fields.includes(key)) out.push(`${where}: лишнее поле system.${key}`);
      for (const ev of b.system?.events ?? []) if (!REGION_EVENTS.includes(ev)) out.push(`${where}: неизвестное событие ${ev}`);
      if (b.type === "executeScript" && !String(b.system?.source ?? "").trim()) out.push(`${where}: пустой скрипт`);
      if (b.type === "teleportToken" && !(b.system?.destinations ?? []).length) out.push(`${where}: нет точки назначения`);
    }
  }
  return out;
}

export async function validateWithFoundry(scene: Record<string, any>, root = process.cwd()): Promise<SchemaResult> {
  const behaviorErrors = checkBehaviors(scene);
  if (behaviorErrors.length) return { checked: true, ok: false, message: `Поведения регионов: ${behaviorErrors.slice(0, 12).join("; ")}` };
  const foundry = await loadFoundry(root);
  if (!foundry) return { checked: false, ok: true, message: "Код Foundry не найден в vendor/foundry: выполните `rpgm setup-foundry`" };
  // Типы поведений регионов регистрирует клиент; модель без клиента их не знает, поэтому сверяем регионы без поведений.
  const data = structuredClone(scene);
  for (const region of data.regions ?? []) region.behaviors = [];
  try {
    const doc = new foundry.documents.BaseScene(data, { strict: true });
    return { checked: true, ok: true, message: `Схема Foundry 14.370: стен ${doc.walls.size}, света ${doc.lights.size}, этажей ${doc.levels.size}, регионов ${doc.regions.size}` };
  } catch (error) {
    return { checked: true, ok: false, message: String((error as Error).message).slice(0, 4000) };
  }
}
