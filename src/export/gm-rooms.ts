// Описание комнат для ГМа: что игроки видят при входе, выходы, сюжетные предметы и отсылки, механики,
// ловушки, головоломки и тайники. Одни и те же страницы идут в журнал Foundry и в файл gm-guide.html.
import { parseEdge } from "../geometry/grid.ts";
import type { ResolvedArea, ResolvedLevel, ResolvedMap } from "../spec/resolve.ts";
import { COVER_LABEL, COVER_RANK } from "../spec/resolve.ts";
import { isCombatArea } from "../validate/validate.ts";

export const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]!);
const list = (items: string[]) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "");

/** Ссылка на страницу журнала: в Foundry — @UUID, в HTML-файле — якорь (см. gmGuideHtml). */
export type PageLink = (key: string[], label: string) => string;

const areaAt = (level: ResolvedLevel, x: number, y: number) => {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= level.cols || cy >= level.rows) return -1;
  return level.areaAt[cy * level.cols + cx];
};
const inArea = (level: ResolvedLevel, area: ResolvedArea, x: number, y: number) => areaAt(level, x, y) === area.index;
const roomName = (a: ResolvedArea | undefined) => (a ? esc(a.spec.name ?? a.spec.id) : "наружу");
const SIDE: Record<string, string> = { С: "северной", Ю: "южной", З: "западной", В: "восточной" };

/** Выходы комнаты: куда ведёт проём, какой он и где. */
function exits(level: ResolvedLevel, area: ResolvedArea, map: ResolvedMap) {
  const out: string[] = [];
  for (const o of level.openings) {
    for (const key of o.edges.slice(0, 1)) {
      const { o: orient, x, y } = parseEdge(key);
      const before = orient === "h" ? areaAt(level, x + 0.5, y - 0.5) : areaAt(level, x - 0.5, y + 0.5);
      const after = areaAt(level, x + 0.5, y + 0.5);
      const side = after === area.index ? (orient === "h" ? "С" : "З") : before === area.index ? (orient === "h" ? "Ю" : "В") : undefined;
      if (!side) continue;
      const other = level.areas[after === area.index ? before : after];
      const kind = o.spec.kind === "secret" ? "<strong>потайная дверь</strong>"
        : o.spec.kind === "door" ? (o.spec.state === "locked" ? "запертая дверь" : "дверь")
          : o.spec.kind === "window" ? "окно" : "проход";
      const hidden = other?.spec.secret ? " <em>(тайная комната)</em>" : "";
      // Подпись проёма часто кончается названием комнаты («… — Крипта»): второй раз его не пишем.
      const tail = [other?.spec.name ?? other?.spec.id, area.spec.name ?? area.spec.id].find((n) => n && o.spec.label?.endsWith(` — ${n}`));
      const label = tail ? o.spec.label!.slice(0, -tail.length - 3) : o.spec.label;
      out.push(`${kind} в ${SIDE[side]} стене → ${roomName(other)}${hidden}${label ? ` — ${esc(label)}` : ""}`);
    }
  }
  const entrance = (spec: { a: number[]; b: number[] } | undefined, what: string) => {
    if (!spec) return;
    const mx = (spec.a[0] + spec.b[0]) / 2;
    const my = (spec.a[1] + spec.b[1]) / 2;
    const near = [[mx + 0.5, my + 0.5], [mx - 0.5, my - 0.5], [mx + 0.5, my - 0.5], [mx - 0.5, my + 0.5]];
    if (near.some(([px, py]) => inArea(level, area, px, py))) out.push(`<strong>${what}</strong> карты`);
  };
  if (level.index === 0) { entrance(map.spec.entrance, "вход"); entrance(map.spec.exit, "выход"); }
  return out;
}

function regionText(r: ResolvedLevel["spec"]["regions"][number]): string {
  const bits: string[] = [];
  if (r.text !== undefined) {
    const t = typeof r.text === "string" ? { text: r.text, gm: false } : r.text;
    bits.push(`надпись при входе ${t.gm ? "(видит только ГМ)" : ""}: «${esc(t.text)}»`);
  }
  if (r.darkness !== undefined) bits.push(`темнота ${Math.round(r.darkness * 100)}%`);
  if (r.difficult) bits.push(typeof r.difficult === "object" && r.difficult.magical ? "магическая трудная местность" : "трудная местность");
  if (r.movement) bits.push(`цена движения: ${Object.entries(r.movement).map(([k, v]) => `${k} ×${v}`).join(", ")}`);
  if (r.antimagic) bits.push("поле антимагии");
  if (r.noWeather) bits.push("без погоды");
  if (r.pause) bits.push("игра встаёт на паузу при входе");
  if (r.behaviors.length) bits.push(`поведения Foundry: ${r.behaviors.map((b) => esc(String((b as { type?: string }).type ?? "?"))).join(", ")}`);
  return `<strong>${esc(r.name)}</strong> — ${bits.join("; ") || "зона"}`;
}

/** Страница одной комнаты. */
export function roomPage(map: ResolvedMap, level: ResolvedLevel, area: ResolvedArea, link: PageLink): string {
  const s = area.spec;
  const tags = [s.secret ? "тайная комната" : "", isCombatArea(area) ? "боевая" : "", s.mood ? `настроение: ${esc(s.mood.toLowerCase())}` : ""].filter(Boolean);
  const [, , w, h] = area.bbox;
  const props = level.props.filter((p) => inArea(level, area, p.center[0], p.center[1]));
  const refs = map.spec.references.filter((r) => r.prop && props.some((p) => p.id === r.prop));
  const refProps = new Set(refs.map((r) => r.prop));
  const story = props.filter((p) => p.spec.label && !refProps.has(p.id)).map((p) => esc(p.spec.label!));
  const regions = level.spec.regions.filter((r) => inArea(level, area, r.rect[0] + r.rect[2] / 2, r.rect[1] + r.rect[3] / 2));
  const traps = level.traps.filter((t) => inArea(level, area, t.rect[0] + t.rect[2] / 2, t.rect[1] + t.rect[3] / 2));
  const puzzles = level.puzzles.filter((p) => p.plates.some((pl) => inArea(level, area, pl.rect[0] + pl.rect[2] / 2, pl.rect[1] + pl.rect[3] / 2))
    || (p.note && inArea(level, area, p.note[0], p.note[1])));
  const loot = level.loot.filter((l) => inArea(level, area, l.at[0], l.at[1]));
  const lights = level.lights.filter((l) => inArea(level, area, l.at[0], l.at[1]));
  // Головоломки, которые открывают дверь этой комнаты, даже если их плиты в соседней.
  const touches = (openingId: string) => level.openings.find((o) => o.id === openingId)?.edges.some((k) => {
    const { o, x, y } = parseEdge(k);
    const before = o === "h" ? areaAt(level, x + 0.5, y - 0.5) : areaAt(level, x - 0.5, y + 0.5);
    return before === area.index || areaAt(level, x + 0.5, y + 0.5) === area.index;
  }) ?? false;
  const doorsOpened = level.puzzles.filter((p) => p.opens.some(touches));

  const cover = isCombatArea(area)
    ? [1, 2, 3].map((r) => [r, props.filter((p) => COVER_RANK[p.cover] === r).length] as const).filter(([, n]) => n)
      .map(([r, n]) => `${COVER_LABEL[(["none", "half", "threeQuarters", "total"] as const)[r]]}: ${n}`)
    : [];
  const difficult = props.filter((p) => p.difficult).length;
  return [
    `<p><em>${[`${w} × ${h} клеток`, ...tags].join(" · ")}</em></p>`,
    s.read ? `<h3>Что видят игроки</h3><blockquote>${esc(s.read)}</blockquote>` : "",
    s.notes ? `<h3>Для ГМа</h3><p>${esc(s.notes)}</p>` : "",
    `<h3>Выходы</h3>${list(exits(level, area, map)) || "<p>нет</p>"}`,
    refs.length ? `<h3>Отсылки</h3>${list(refs.map((r) => `<strong>${esc(r.title)}</strong>${r.note ? ` — ${esc(r.note)}` : ""}`))}` : "",
    story.length ? `<h3>Сюжетные предметы</h3>${list(story)}` : "",
    puzzles.length || doorsOpened.length ? `<h3>Головоломки</h3>${list([...new Set([...puzzles, ...doorsOpened])].map((p) => link(["puzzle", p.id], esc(p.name))))}` : "",
    traps.length ? `<h3>Ловушки</h3>${list(traps.map((t) => `${link(["trap", t.id], esc(t.name))} — ${t.attack ? `атака +${t.attack.bonus}` : `спасбросок DC ${t.save?.dc}`}${t.detect ? `, заметить DC ${t.detect}` : ""}`))}` : "",
    loot.length ? `<h3>Тайники</h3>${list(loot.map((l) => link(["loot", l.id], esc(l.name))))}` : "",
    regions.length ? `<h3>Зоны</h3>${list(regions.map(regionText))}` : "",
    cover.length || difficult ? `<h3>Бой</h3><p>Укрытия — ${cover.join(", ") || "нет"}${difficult ? `; трудная местность: ${difficult}` : ""}.</p>` : "",
    `<p><small>Свет: ${lights.length ? `${lights.length} ${lights.length === 1 ? "источник" : "источника"} (${[...new Set(lights.map((l) => l.preset))].join(", ")})` : "нет своих источников"}.</small></p>`
  ].join("");
}

/** Комнаты для страниц: всё, кроме коридоров, в порядке map.yaml. */
export const describedAreas = (map: ResolvedMap) =>
  map.levels.flatMap((level) => level.areas.filter((a) => a.spec.kind !== "corridor").map((area) => ({ level, area })));

/**
 * Файл для ГМа без Foundry: все страницы журнала, оглавление и карта. Ссылки @UUID становятся якорями.
 * mapImages — data:URI превью этажей с сеткой (необязательно).
 */
export function gmGuideHtml(entry: { name: string; pages: Record<string, unknown>[] }, mapImages: string[] = []): string {
  const journal = entry as { name: string; pages: { _id: string; name: string; text: { content: string } }[] };
  const anchors = (html: string) => html.replace(/@UUID\[JournalEntry\.[^.\]]+\.JournalEntryPage\.([^\]]+)\]\{([^}]*)\}/g, "<a href=\"#$1\">$2</a>");
  const toc = journal.pages.map((p) => `<li><a href="#${p._id}">${esc(p.name)}</a></li>`).join("");
  const body = journal.pages.map((p) => `<section id="${p._id}"><h2>${esc(p.name)}</h2>${anchors(p.text.content)}</section>`).join("\n");
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><title>${esc(journal.name)}</title>
<style>
  body { font: 16px/1.55 Georgia, "PT Serif", serif; color: #1d1a16; background: #f6f1e7; max-width: 920px; margin: 0 auto; padding: 32px 24px 80px; }
  h1 { font-size: 30px; margin: 0 0 8px; } h2 { font-size: 22px; border-bottom: 1px solid #c9b994; padding-bottom: 4px; margin-top: 40px; }
  h3 { font-size: 16px; margin: 18px 0 4px; color: #6b3d1f; }
  blockquote { margin: 8px 0; padding: 10px 14px; background: #fffaf0; border-left: 4px solid #a8752e; font-style: italic; }
  code { font-size: 13px; background: #efe6d2; padding: 1px 4px; } a { color: #7a3a12; }
  img.map { width: 100%; border: 1px solid #c9b994; margin: 12px 0; }
  nav ol { columns: 2; padding-left: 20px; } small { color: #6d6457; }
  @media print { body { background: #fff; max-width: none; } section { break-inside: avoid-page; } nav { break-after: page; } }
</style></head><body>
<h1>${esc(journal.name)}</h1>
<p><small>Только для ГМа: решения головоломок, ловушки и тайники. Игрокам не показывать.</small></p>
${mapImages.map((src) => `<img class="map" src="${src}" alt="Карта с сеткой">`).join("")}
<nav><h2>Содержание</h2><ol>${toc}</ol></nav>
${body}
</body></html>
`;
}
