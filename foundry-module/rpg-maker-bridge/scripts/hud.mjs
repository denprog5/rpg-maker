// Кнопка «Использовать» на панели токена: механизмы и рычаги рядом с токеном. Игрок просит, решает активный ГМ
// (запрос по сокету модуля). Без DAS это единственный способ дёрнуть рычаг; с DAS работает и щелчок по региону.
import { escapeHtml, flagOf, isActiveGM, MODULE_ID } from "./store.mjs";
import { pressPlate, useMechanism } from "./game.mjs";

const SOCKET = `module.${MODULE_ID}`;

/** Что можно использовать рядом с токеном: регионы механизмов (не шаговых) и рычагов в пределах reach клеток. */
export function usablesNear(scene, token) {
  const g = scene.grid.size;
  const cx = token.x + (token.width * g) / 2, cy = token.y + (token.height * g) / 2;
  const out = [];
  for (const region of scene.regions) {
    const mech = flagOf(region, "mechanism");
    const puzzle = flagOf(region, "puzzle");
    const plate = flagOf(region, "plate");
    const use = flagOf(region, "use");
    if (!mech && !(puzzle && plate && use === "click")) continue;
    const b = region.behaviors?.find?.((x) => x.type === `${MODULE_ID}.mechanism` || x.type === `${MODULE_ID}.plate`);
    if (!b || b.disabled) continue;
    if (mech && b.system?.use === "step") continue;
    if (token.level && region.levels?.size && !region.levels.has(token.level)) continue;
    const reach = (b.system?.reach ?? 1) + 0.5;
    const box = bounds(region);
    if (!box) continue;
    const dx = Math.max(box.x - cx, 0, cx - (box.x + box.width)) / g;
    const dy = Math.max(box.y - cy, 0, cy - (box.y + box.height)) / g;
    if (Math.max(dx, dy) > reach) continue;
    out.push({ region: region.id, label: b.system?.label || region.name, mechanism: mech ?? null, puzzle: puzzle ?? null, plate: plate ?? null });
  }
  return out;
}

function bounds(region) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of region.shapes ?? []) {
    if (s.hole || s.type !== "rectangle") continue;
    x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x + s.width); y1 = Math.max(y1, s.y + s.height);
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** Выполнить «использовать» у ГМа. */
export async function performUse({ sceneId, tokenId, region: regionId, userId }) {
  const scene = game.scenes.get(sceneId);
  const token = scene?.tokens.get(tokenId);
  const region = scene?.regions.get(regionId);
  if (!scene || !token || !region) return;
  const user = game.users.get(userId);
  if (!user) return;
  if (!user.isGM && !token.testUserPermission?.(user, "OWNER")) return;
  // Повторная проверка расстояния у ГМа: игрок мог прислать чужой регион.
  if (!usablesNear(scene, token).some((u) => u.region === regionId)) return;
  const mech = flagOf(region, "mechanism");
  if (mech) return useMechanism(scene, mech, { token, user });
  return pressPlate(scene, flagOf(region, "puzzle"), flagOf(region, "plate"), { region });
}

export async function requestUse(token, regionId) {
  const data = { action: "use", sceneId: token.parent.id, tokenId: token.id, region: regionId, userId: game.user.id };
  if (isActiveGM()) return performUse(data);
  if (!game.users.activeGM) return ui.notifications.warn("rpg-maker: нет ГМа в игре — механизм некому переключить");
  game.socket.emit(SOCKET, data);
}

export function registerSocket() {
  // Кто просит — берём у сервера (второй аргумент сокета), а не из присланных данных: их игрок мог подделать.
  game.socket?.on(SOCKET, (data, senderId) => {
    if (!isActiveGM() || data?.action !== "use") return;
    const userId = typeof senderId === "string" && game.users.get(senderId) ? senderId : data.userId;
    performUse({ ...data, userId }).catch((error) => console.error(`${MODULE_ID} | использовать`, error));
  });
}

export function registerHud() {
  Hooks.on("renderTokenHUD", (hud, html) => {
    const token = hud.object?.document;
    const scene = token?.parent;
    if (!token || !scene) return;
    const list = usablesNear(scene, token);
    if (!list.length) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const col = root?.querySelector(".col.right") ?? root?.querySelector(".right");
    if (!col || col.querySelector(".rpgm-use")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "control-icon rpgm-use";
    button.dataset.tooltip = list.length === 1 ? `Использовать: ${list[0].label}` : "Использовать…";
    button.innerHTML = `<i class="fa-solid fa-hand-pointer" inert></i>`;
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      let pick = list[0];
      if (list.length > 1) {
        const DialogV2 = foundry.applications.api.DialogV2;
        const id = await DialogV2.wait({
          window: { title: "Использовать" },
          content: `<p>Что использовать?</p>`,
          buttons: list.map((u) => ({ action: u.region, label: escapeHtml(u.label) })),
          rejectClose: false
        });
        pick = list.find((u) => u.region === id);
      }
      if (pick) await requestUse(token, pick.region);
    });
    col.append(button);
  });
}
