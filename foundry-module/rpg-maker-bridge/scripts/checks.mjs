// Активные проверки в зонах карт rpg-maker. Бросок Восприятия, Расследования, Ловкости рук или воровских
// инструментов персонажа, чей токен стоит в зоне поиска или в полосе у ловушки, передаётся скрипту этой зоны —
// тому же, что ловит пассивное Восприятие. Решает только активный ГМ: сообщение броска он видит всегда, даже скрытое.

const MODULE_ID = "rpg-maker-bridge";
const SKILLS = new Set(["prc", "inv", "slt"]);
const TOOLS = new Set(["thief"]);
const AsyncFunction = foundry.utils.AsyncFunction ?? (async function () {}).constructor;

/** Навык или инструмент броска dnd5e 6 (system сообщения) или старых версий (flags.dnd5e.roll). */
function checkOf(message) {
  const roll = message.rolls?.[0];
  if (!roll || !Number.isFinite(roll.total)) return null;
  const legacy = message.flags?.dnd5e?.roll ?? {};
  const skill = message.system?.skill ?? legacy.skillId;
  const tool = message.system?.tool ?? legacy.toolId;
  if (!SKILLS.has(skill) && !TOOLS.has(tool)) return null;
  return { skill: skill ?? null, tool: tool ?? null, total: roll.total };
}

/** Токены бросившего на сцене сообщения: токен говорящего или все токены актёра. */
function tokensOf(message) {
  const { scene: sceneId, token: tokenId, actor: actorId } = message.speaker ?? {};
  const scene = game.scenes.get(sceneId) ?? canvas.scene;
  if (!scene) return [];
  if (tokenId) return [scene.tokens.get(tokenId)].filter(Boolean);
  return scene.tokens.filter((t) => t.actorId === actorId);
}

async function onMessage(message) {
  if (!game.users.activeGM?.isSelf) return;
  const check = checkOf(message);
  if (!check) return;
  for (const token of tokensOf(message)) {
    for (const region of token.regions ?? []) {
      for (const behavior of region.behaviors) {
        if (behavior.disabled || behavior.type !== "executeScript" || !behavior.getFlag(MODULE_ID, "check")) continue;
        const event = { name: "rpgmCheck", user: message.author, region, data: { token, rpgmCheck: check } };
        try {
          const fn = new AsyncFunction("scene", "region", "behavior", "event", `{${behavior.system.source}\n}`);
          await fn.call(globalThis, region.parent, region, behavior, event);
        } catch (err) {
          console.error(`${MODULE_ID} | зона «${region.name}»`, err);
        }
      }
    }
  }
}

export function registerChecks() {
  game.settings.register(MODULE_ID, "zoneChecks", {
    name: "Броски в зонах поиска и ловушек",
    hint: "Бросок Восприятия, Расследования, Ловкости рук или воровских инструментов персонажа в зоне карты rpg-maker находит тайник, замечает или обезвреживает ловушку.",
    scope: "world", config: true, type: Boolean, default: true
  });
  Hooks.on("createChatMessage", (message) => {
    let on = true;
    try { on = game.settings.get(MODULE_ID, "zoneChecks"); } catch { /* настройка ещё не зарегистрирована */ }
    if (on) onMessage(message);
  });
}
