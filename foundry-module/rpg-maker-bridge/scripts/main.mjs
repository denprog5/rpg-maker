import { checkRoute, findScene, importJournal, importMap, listMaps, openMapBrowser, resetState } from "./bridge.mjs";
import { registerBehaviors } from "./behaviors.mjs";
import { registerChecks } from "./checks.mjs";
import { computeCover, registerCover } from "./cover.mjs";
import { reapplyGame } from "./effects.mjs";
import { onDasMechanism } from "./game.mjs";
import { registerHud, registerSocket } from "./hud.mjs";
import { buildApi, importingCampaign, linkCampaign } from "./api.mjs";
import { registerPortalQuery } from "./portals.mjs";
import { briefIdOf, cacheSecret, flagOf, isActiveGM, MODULE_ID, saveGame, secretBrief } from "./store.mjs";
import { rpgmPushToken } from "./trap-fx.mjs";
import { registerTraps } from "./traps.mjs";

function registerSettings() {
  game.settings.register(MODULE_ID, "partyLevel", {
    name: "Уровень группы для ловушек и опасных зон",
    hint: "Тяжесть (неудобство, опасно, смертельно) пересчитывается в DC и урон под этот уровень. 0 — средний уровень персонажей игроков.",
    scope: "world", config: true, type: Number, default: 0, range: { min: 0, max: 20, step: 1 }
  });
  game.settings.register(MODULE_ID, "journal", {
    name: "Журнал ГМа",
    hint: "«В мире» — журнал с решениями и булавки на сцене (v1). «Нет» — тайное только в сводке карты: для ИИ-мастера, который ведёт игру сам.",
    scope: "world", config: true, type: String, default: "world", choices: { world: "В мире", none: "Нет" }
  });
  game.settings.register(MODULE_ID, "campaign", {
    name: "Кампания", hint: "Id кампании rpg-maker (папка campaign--<id>), чьи переходы связаны в этом мире.",
    scope: "world", config: false, type: String, default: ""
  });
}

Hooks.once("init", () => {
  registerSettings();
  registerBehaviors();
  registerPortalQuery();
  const module = game.modules.get(MODULE_ID);
  if (module) {
    module.api = buildApi({ listMaps, importMap, importJournal, findScene, checkRoute, openMapBrowser, computeCover, pushToken: rpgmPushToken, resetGame: resetState });
  }
  registerCover();
  registerChecks();
  registerTraps();
  registerHud();
  // DAS «механизм по щелчку»: рычаги головоломок и механизмы карты с щелчком по региону.
  Hooks.on("darsh-loot.mechanismActuated", (data) => { onDasMechanism(data).catch((e) => console.error(`${MODULE_ID} | механизм DAS`, e)); });
});

Hooks.once("ready", () => {
  registerSocket();
});

// После импорта или обновления карты: свежая тайная сводка и повторное применение игры к новым регионам.
Hooks.on("rpgMakerBridge.imported", async ({ scene, created }) => {
  if (!isActiveGM()) return;
  try {
    cacheSecret(briefIdOf(scene), null);
    if (!created) {
      const secret = await secretBrief(scene);
      const g = await reapplyGame(scene, secret);
      await saveGame(scene, g);
    }
  } catch (error) {
    console.error(`${MODULE_ID} | восстановление игры после обновления`, error);
  }
  // Регионы карты пересозданы или созданы впервые: её переходы и переходы соседних карт к ней связываются заново.
  // Импорт кампании целиком связывает всё сам, в конце.
  try {
    if (!importingCampaign() && game.settings.get(MODULE_ID, "campaign")) await linkCampaign(undefined, { only: flagOf(scene, "mapId"), quiet: true });
  } catch (error) {
    console.warn(`${MODULE_ID} | связи кампании после импорта карты`, error);
  }
});

Hooks.on("renderSceneDirectory", (app, html) => {
  if (!game.user.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const actions = root?.querySelector(".header-actions");
  if (!actions || actions.querySelector(".rpgm-open")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "rpgm-open";
  button.innerHTML = `<i class="fa-solid fa-map" inert></i><span>rpg-maker</span>`;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    openMapBrowser();
  });
  actions.append(button);
});
