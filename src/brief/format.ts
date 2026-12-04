// Сводка карты текстом для человека: `rpgm brief <карта>`. Пробелы — что мастеру придётся выдумывать самому.
import type { ResolvedMap } from "../spec/resolve.ts";

type Brief = Record<string, any>;

/** Пробелы сводки: боевые комнаты без слота, слоты без пожеланий, механизмы без эффектов, переходы без связей. */
export function briefGaps(open: Brief, secret: Brief): string[] {
  const gaps: string[] = [];
  const slots: Brief[] = secret.slots ?? [];
  for (const room of open.rooms ?? []) {
    if (!room.combat || room.quiet) continue;
    if (!slots.some((s) => s.kind === "encounter" && s.room === room.addr)) gaps.push(`боевая комната ${room.addr} без слота encounter`);
  }
  for (const s of slots) {
    if (s.mode === "hint" && !s.hint && !s.signature) gaps.push(`слот ${s.addr} (hint) без пожелания`);
    if (s.kind === "encounter" && !s.threat) gaps.push(`слот ${s.addr} без угрозы threat`);
  }
  for (const [addr, m] of Object.entries<Brief>(secret.mechanisms ?? {})) {
    if (!Object.values<unknown[]>(m.effects ?? {}).some((l) => l.length)) gaps.push(`механизм ${addr} ничего не делает`);
  }
  for (const p of open.portals ?? []) if (!p.name) gaps.push(`переход ${p.addr} без названия`);
  if (!(open.rooms ?? []).some((r: Brief) => r.read)) gaps.push("ни у одной комнаты нет текста для чтения вслух (read)");
  return gaps;
}

export function formatBrief(map: ResolvedMap, open: Brief, secret: Brief, withSecret = false): string {
  const out: string[] = [];
  out.push(`${open.name} (${open.map}) · масштаб ${open.scale} · группа ${open.party} чел.${open.partyLevel ? `, уровни ${open.partyLevel.join("–")}` : ""}`);
  for (const level of open.levels ?? []) out.push(`  этаж ${level.addr} «${level.name ?? level.id}»`);
  out.push("");
  out.push("Комнаты:");
  for (const r of open.rooms ?? []) {
    const exits = (r.exits ?? []).map((e: Brief) => `${e.side}:${e.via}${e.state && e.state !== "open" ? `(${e.state})` : ""}→${e.to ?? "наружу"}`).join(", ");
    out.push(`  ${r.addr} — ${r.name ?? r.kind}${r.function?.length ? ` [${r.function.join(", ")}]` : ""}, ${r.light}${r.combat ? ", бой" : ""}; выходы: ${exits || "нет"}`);
  }
  const list = (title: string, items: Brief[], fmt: (x: Brief) => string) => {
    if (!items?.length) return;
    out.push("", `${title}:`);
    for (const x of items) out.push(`  ${fmt(x)}`);
  };
  list("Переходы", open.portals, (p) => `${p.addr} — ${p.name ?? p.kind} (${p.mode ?? "party"}${p.lock ? ", заперт" : ""})`);
  list("Лестницы", open.stairs, (s) => `${s.addr} — ${s.kind}: ${s.levels.join(" ↔ ")}`);
  list("Механизмы", open.mechanisms, (m) => `${m.addr} — ${m.name} (${m.kind}, ${m.use}): ${m.states.join(" → ")}`);
  list("Опасные зоны", open.hazards, (h) => `${h.addr} — ${h.name} (${h.severity})`);
  list("Тайники", open.caches, (c) => `${c.addr} — ${c.name}`);
  list("Здания", open.buildings, (b) => `${b.addr} — ${b.name ?? b.purpose} (${b.interior})`);
  list("Состояния карты", open.states, (s) => `${s.id} — ${s.name}${s.group ? ` [${s.group}]` : ""}${s.initial ? ", с начала" : ""}`);
  if (withSecret) {
    out.push("", "── Тайное ──");
    if (secret.gm?.summary) out.push(`Суть: ${secret.gm.summary}`);
    list("Слоты", secret.slots, (s) => `${s.addr} — ${s.kind}/${s.mode}${s.threat ? `, ${s.threat}` : ""}${s.role ? `, ${s.role}` : ""}${s.hint ? `: ${s.hint}` : ""}${s.fixed ? ` = ${typeof s.fixed === "string" ? s.fixed : s.fixed.name ?? s.fixed.uuid}` : ""}`);
    list("Головоломки", secret.puzzles, (p) => `${p.addr} — ${p.name} (${p.kind}): ${p.solution}`);
    list("Ловушки", secret.traps, (t) => `${t.addr} — ${t.name}${t.severity ? ` (${t.severity})` : ""}${t.save ? `, спас ${t.save.ability} ${t.save.dc}` : ""}${t.damage ? `, ${t.damage}` : ""}`);
    list("Скрытые механизмы", secret.hiddenMechanisms, (m) => `${m.addr} — ${m.name}`);
    list("Потайные двери", secret.doors, (d) => `${d.addr}${d.label ? ` — ${d.label}` : ""}`);
    list("Скрытые переходы", secret.portals, (p) => `${p.addr} — ${p.name ?? p.kind}${p.condition ? `: ${p.condition}` : ""}`);
  }
  const gaps = briefGaps(open, secret);
  if (gaps.length) {
    out.push("", "Пробелы (мастеру придётся выдумывать):");
    for (const g of gaps) out.push(`  ▲ ${g}`);
  }
  void map;
  return out.join("\n");
}
