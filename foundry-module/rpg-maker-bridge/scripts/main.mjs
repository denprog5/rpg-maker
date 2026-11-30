import { checkRoute, findScene, importJournal, importMap, listMaps, openMapBrowser } from "./bridge.mjs";
import { registerChecks } from "./checks.mjs";
import { computeCover, registerCover } from "./cover.mjs";
import { rpgmPushToken } from "./trap-fx.mjs";
import { registerTraps } from "./traps.mjs";

const MODULE_ID = "rpg-maker-bridge";

Hooks.once("init", () => {
  const module = game.modules.get(MODULE_ID);
  if (module) module.api = { listMaps, importMap, importJournal, findScene, checkRoute, openMapBrowser, computeCover, pushToken: rpgmPushToken };
  registerCover();
  registerChecks();
  registerTraps();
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
