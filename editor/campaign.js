// Вид кампании в редакторе: граф мест (тот же, что rpgm campaign graph), проверки L/K/Q/W/S3, карты со ссылками в
// редактор и заготовки заданий с адресами и точками меток. Данные — /api/campaign/<id>; сборка — фоновая задача.
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);
const status = (text, kind = "") => { const el = $("#status"); el.textContent = text; el.style.color = kind === "err" ? "var(--err)" : kind === "ok" ? "var(--ok)" : ""; };

async function api(method, url) {
  const write = method !== "GET";
  const res = await fetch(url, { method, headers: write ? { "content-type": "application/json" } : {}, body: write ? "{}" : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const GOAL = { reach: "добраться", get: "добыть", defeat: "победить", talk: "поговорить", use: "использовать", deliver: "доставить", escort: "сопроводить", defend: "защитить" };
const KIND = { main: "главное", side: "дополнительное", personal: "личное" };
let current = null;

/** Адрес места со ссылкой в редактор карты и пометками «тайное» и «место не открыто». */
function place(p) {
  if (!p) return "";
  if (p.missing) return `<code>${esc(p.addr)}</code> <span class="hidden-mark">нет в кампании</span>`;
  const link = p.map ? `<a href="./#${encodeURIComponent(p.map)}" title="Открыть карту ${esc(p.map)}">${esc(p.addr)}</a>` : esc(p.addr);
  const pin = p.pin ? ` <span class="tag">метка ${p.pin.join(", ")}</span>` : "";
  const hidden = p.concealed
    ? ` <span class="hidden-mark" title="Метка выдала бы тайную комнату: до находки входа (${esc(p.concealed.until.join(", "))}) — ${p.concealed.fallback ? `у ${esc(p.concealed.fallback.room)}` : "не показывать"}">тайное</span>`
    : p.hiddenSite ? ` <span class="hidden-mark" title="Место ещё не открыто на глобальной карте">не открыто</span>` : "";
  return `<code>${link}</code>${pin}${hidden}`;
}

function render(data) {
  const { spec, issues, maps, missing, quests, cast = [], build } = data;
  const shown = issues.filter((i) => i.severity !== "info");
  $("#issues").innerHTML = shown.length
    ? shown.map((i) => `<div class="issue ${i.severity}"><b>${esc(i.rule)}</b> ${esc(i.message)}</div>`).join("")
    : `<div class="issue info">Ошибок и предупреждений нет${issues.length ? ` (заметок ${issues.length})` : ""}.</div>`;
  const siteOf = (mapId) => spec.sites.find((s) => s.map === mapId);
  const tpl = (mapId) => spec.templates.find((t) => t.map === mapId);
  $("#maps").innerHTML = `<tr><th>Карта</th><th>Место</th><th>Масштаб</th><th>Проверка</th></tr>` + maps.map((m) => {
    const site = siteOf(m.id);
    const role = site ? `${esc(site.name ?? site.id)}${site.discovered === false ? ' <span class="hidden-mark">не открыто</span>' : ""}` : tpl(m.id) ? `шаблон ${esc(tpl(m.id).id)}` : "—";
    const check = m.errors ? `<span style="color:var(--err)">ошибок ${m.errors}</span>` : `<span style="color:var(--ok)">0</span>${m.warnings ? ` · ▲${m.warnings}` : ""}`;
    return `<tr><td><a href="./#${encodeURIComponent(m.id)}">${esc(m.name)}</a><br><span class="tag">${esc(m.id)} · ${esc(m.approval)}</span></td><td>${role}</td><td>${esc(m.scale)}</td><td>${check}</td></tr>`;
  }).join("") + missing.map((id) => `<tr><td colspan="4"><span style="color:var(--err)">нет карты ${esc(id)}</span></td></tr>`).join("");
  const markers = build?.markers ?? [];
  const icon = (kind) => { const f = markers.find((x) => x.endsWith(`quest-${kind}.webp`)); return f ? `<img src="/out/campaigns/${encodeURIComponent(spec.id)}/${encodeURIComponent(f)}" alt="">` : ""; };
  $("#quests").innerHTML = quests.length ? quests.map((q) => `<div class="q">
      <h3>${icon(q.kind)}${esc(q.title)} <span class="tag">${esc(KIND[q.kind] ?? q.kind)} · ${esc(q.mode)} · награда ${esc(q.reward)}</span></h3>
      ${q.giver ? `<div>Выдаёт: ${place(q.giver)}</div>` : ""}
      ${q.turnIn && q.turnIn.addr !== q.giver?.addr ? `<div>Сдать: ${place(q.turnIn)}</div>` : ""}
      ${q.after.length ? `<div class="tag">после: ${esc(q.after.join(", "))}</div>` : ""}
      <ul>${q.goals.map((g) => `<li>${esc(GOAL[g.do] ?? g.do)}${g.optional ? " <span class=\"tag\">необязательно</span>" : ""}: ${[g.who && `кто ${place(g.who)}`, g.what && `что ${place(g.what)}`, g.at && `где ${place(g.at)}`, g.to && `куда ${place(g.to)}`].filter(Boolean).join("; ")}${g.text ? ` — ${esc(g.text)}` : ""}</li>`).join("") || "<li class=\"empty\">цели придумывает мастер</li>"}</ul>
    </div>`).join("") : `<div class="empty">Заготовок заданий нет: hooks.quests в campaign.yaml.</div>`;
  // Облик ролей: фишка из сборки кампании (если собрана), описание для портрета и слоты, которым он назначен.
  const castFiles = build?.cast ?? [];
  const slotLink = (addr) => `<code><a href="./#${encodeURIComponent(addr.split("/")[0])}">${esc(addr)}</a></code>`;
  $("#cast").innerHTML = cast.length ? cast.map((m) => {
    const token = castFiles.find((f) => f.endsWith(`cast-${m.id}-token.webp`));
    const img = token ? `<img src="/out/campaigns/${encodeURIComponent(spec.id)}/${encodeURIComponent(token)}" alt="Фишка: ${esc(m.name)}">`
      : `<div class="noimg">${m.portrait ? "не собрано" : "нет портрета"}</div>`;
    const state = m.portrait ? "" : ` <span class="hidden-mark" title="Положите cast/${esc(m.id)}.webp или сделайте: rpgm campaign cast ${esc(spec.id)}">нет портрета</span>`;
    return `<div class="q cast">${img}<div><h3>${esc(m.name)} <span class="tag">${esc(m.id)}</span>${state}</h3>
      <p>${esc(m.look)}</p><p class="tag">слоты: ${m.for.length ? m.for.map(slotLink).join(", ") : "не назначен — for в campaign.yaml или signature.look: cast/" + esc(m.id)}</p></div></div>`;
  }).join("") : `<div class="empty">Ролей с обликом нет: cast в campaign.yaml.</div>`;
  $("#buildInfo").innerHTML = build
    ? `<div>Собрано ${esc(new Date(build.builtAt).toLocaleString("ru-RU"))}: карт ${Object.keys(build.maps ?? {}).length}${build.journal ? ", журнал заданий" : ""}${markers.length ? `, значков ${markers.length}` : ""}${castFiles.length ? `, обликов ${castFiles.length / 2}` : ""}.</div>`
    : `<div class="empty">Кампания ещё не собиралась.</div>`;
}

async function load(id) {
  if (!id) return;
  location.hash = id;
  $("#campaignSelect").value = id;
  status("проверка…");
  try {
    current = await api("GET", `/api/campaign/${encodeURIComponent(id)}`);
    render(current);
    $("#graph").src = `/api/campaign/${encodeURIComponent(id)}/graph?t=${Date.now()}`;
    const errors = current.issues.filter((i) => i.severity === "error").length;
    status(errors ? `ошибок ${errors}` : "проверки пройдены", errors ? "err" : "ok");
  } catch (e) { status(e.message, "err"); }
}

async function watchBuild(jobId) {
  const jobs = await api("GET", "/api/jobs").catch(() => []);
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return;
  $("#buildInfo").innerHTML = `<div>Сборка: ${job.status === "running" ? "идёт…" : job.status === "done" ? "готово" : "ошибка"}</div><pre class="jobline">${esc(job.log.split("\n").slice(-8).join("\n"))}</pre>`;
  if (job.status === "running") { setTimeout(() => watchBuild(jobId), 1500); return; }
  status(job.status === "done" ? "кампания собрана" : "сборка с ошибкой", job.status === "done" ? "ok" : "err");
  if (job.status === "done") load(current.spec.id);
}

$("#campaignSelect").addEventListener("change", (e) => load(e.target.value));
$("#recheck").addEventListener("click", () => current && load(current.spec.id));
$("#buildCampaign").addEventListener("click", async () => {
  if (!current) return;
  try {
    const job = await api("POST", `/api/campaign/${encodeURIComponent(current.spec.id)}/build`);
    status("сборка кампании…");
    watchBuild(job.id);
  } catch (e) { status(e.message, "err"); }
});

const { campaigns } = await api("GET", "/api/campaigns");
$("#campaignSelect").innerHTML = campaigns.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(c.id)})</option>`).join("");
if (!campaigns.length) status("кампаний нет: rpgm campaign new <id>");
else load(decodeURIComponent(location.hash.slice(1)) || campaigns[0].id);
