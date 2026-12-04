// Собственные типы поведения регионов: rpg-maker-bridge.plate, search, trap, trapAlert, portal, mechanism, hazard.
// В сцене — только данные (поля ниже); код живёт здесь, а не в executeScript. Модуль выключен — Foundry не знает
// типов и не примет такие поведения: импорт макросом их отбрасывает (см. bridge.mjs).
import { BRIDGE_FIELDS } from "./fields.mjs";
import { MODULE_ID } from "./store.mjs";
import { onHazard, onMechanismStep, onPlate, onSearch, onTrap, onTrapAlert } from "./game.mjs";
import { onPortal } from "./portals.mjs";

export const BEHAVIOR_ICONS = {
  plate: "fa-solid fa-square-caret-down",
  search: "fa-solid fa-magnifying-glass",
  trap: "fa-solid fa-skull-crossbones",
  trapAlert: "fa-solid fa-triangle-exclamation",
  portal: "fa-solid fa-door-open",
  mechanism: "fa-solid fa-gear",
  hazard: "fa-solid fa-fire"
};

/** Схемы полей: строки пустые по умолчанию, объекты — свободные (точки и прямоугольники в px, урон, замок). */
function schemaOf(name, fields) {
  const str = (initial = "") => new fields.StringField({ required: true, blank: true, initial });
  const num = (initial = 0) => new fields.NumberField({ required: true, nullable: false, initial });
  const bool = (initial = false) => new fields.BooleanField({ initial });
  const obj = () => new fields.ObjectField({ required: false, nullable: true, initial: null });
  const strings = () => new fields.ArrayField(new fields.StringField({ required: true, blank: false }));
  const S = {
    plate: { puzzle: str(), plate: str(), label: str(), use: str("step") },
    search: { puzzle: str(), dc: num(10), skill: str(), walls: strings() },
    trap: {
      trap: str(), name: str(), text: str(), mode: str("save"), ability: str("dex"), dc: num(10), bonus: num(0), damage: str(), half: bool(true),
      status: strings(), once: bool(), push: num(0), severity: str(), preset: str(), fx: obj(), from: obj(), pushFrom: obj(), plate: obj(), area: obj(),
      wide: bool(), drop: str()
    },
    trapAlert: { trap: str(), region: str(), name: str(), detect: num(0), disarmDc: num(0), clue: str() },
    portal: { portal: str(), kind: str("door"), mode: str("party"), ask: bool(true), oneWay: bool(), lock: obj(), destination: str(), link: str(), scene: str() },
    mechanism: { mechanism: str(), kind: str("lever"), use: str("click"), item: str(), states: strings(), initial: str(), cycle: bool(true), reach: num(1), label: str(), check: obj() },
    hazard: { hazard: str(), preset: str("fire"), severity: str("dangerous"), once: bool(), text: str() }
  }[name];
  // Схема и общий список полей (сборка проверяет сцену по нему) не должны расходиться.
  const want = BRIDGE_FIELDS[name];
  if (want.join() !== Object.keys(S).join()) throw new Error(`${MODULE_ID}: поля ${name} расходятся со списком fields.mjs`);
  return S;
}

const HANDLERS = {
  plate: { tokenMoveIn: onPlate },
  search: { tokenMoveIn: onSearch },
  trap: { tokenMoveIn: onTrap },
  trapAlert: { tokenMoveIn: onTrapAlert },
  portal: { tokenMoveIn: onPortal },
  mechanism: { tokenMoveIn: onMechanismStep },
  hazard: { tokenMoveIn: onHazard, tokenTurnStart: onHazard }
};

/** Классы моделей данных — только в Foundry (нужны его базовые классы). */
export function defineBehaviors(foundryApi = globalThis.foundry) {
  const Base = foundryApi.data.regionBehaviors.RegionBehaviorType;
  const fields = foundryApi.data.fields;
  const out = {};
  for (const name of Object.keys(BRIDGE_FIELDS)) {
    const handlers = HANDLERS[name];
    const events = Object.fromEntries(Object.entries(handlers).map(([event, fn]) => [event, async function (event) {
      try {
        await fn(this, { scene: this.scene, region: this.region, behavior: this.behavior, event });
      } catch (error) {
        console.error(`${MODULE_ID} | ${name} в регионе «${this.region?.name}»`, error);
      }
    }]));
    out[`${MODULE_ID}.${name}`] = class extends Base {
      static LOCALIZATION_PREFIXES = [`RPGM.BEHAVIOR.${name}`];
      static defineSchema() { return schemaOf(name, fields); }
      static events = events;
    };
  }
  return out;
}

export function registerBehaviors() {
  const models = defineBehaviors();
  Object.assign(CONFIG.RegionBehavior.dataModels, models);
  for (const [name, icon] of Object.entries(BEHAVIOR_ICONS)) CONFIG.RegionBehavior.typeIcons[`${MODULE_ID}.${name}`] = icon;
  return models;
}
