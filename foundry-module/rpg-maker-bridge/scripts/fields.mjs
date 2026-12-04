// Поля системных данных типов поведения регионов модуля-моста. Общий список для сборки (проверка сцены
// в src/export/foundry-validate.ts) и модуля (схемы в behaviors.mjs): поле, которого нет в схеме, Foundry отбросит молча.
export const BRIDGE_FIELDS = {
  plate: ["puzzle", "plate", "label", "use"],
  search: ["puzzle", "dc", "skill", "walls"],
  trap: ["trap", "name", "text", "mode", "ability", "dc", "bonus", "damage", "half", "status", "once", "push", "severity", "preset",
    "fx", "from", "pushFrom", "plate", "area", "wide", "drop"],
  trapAlert: ["trap", "region", "name", "detect", "disarmDc", "clue"],
  portal: ["portal", "kind", "mode", "ask", "oneWay", "lock", "destination", "link", "scene"],
  mechanism: ["mechanism", "kind", "use", "item", "states", "initial", "cycle", "reach", "label", "check"],
  hazard: ["hazard", "preset", "severity", "once", "text"]
};
export const BRIDGE_TYPES = Object.keys(BRIDGE_FIELDS);
