// Сборка, выгрузка и пакет кампании. Карты пересобираются, только если изменились их map.yaml или стиль-пак.
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildMap } from "../build.ts";
import { deployConfig, deployMap, uploadFolder, type JournalMode } from "../deploy/deploy.ts";
import { zipDirectory } from "../deploy/zip.ts";
import { campaignBrief, campaignFolder, campaignGraphHtml, campaignSecrets, checkCampaign, loadCampaign, questJournal, type Campaign } from "./campaign.ts";
import { packChain } from "../library/pack.ts";
import { writeCast } from "./cast.ts";
import { writeQuestMarkers } from "./markers.ts";

export interface CampaignBuild {
  campaign: Campaign;
  outDir: string;
  built: string[];
  skipped: string[];
  errors: number;
  warnings: number;
  builds: Record<string, string>;
}

/**
 * Отпечаток исходников карты: map.yaml, остальные файлы папки карты (картинка-основа глобальной карты, иллюстрация)
 * и файлы стиль-пака вместе с родителями по extends (pack.yaml и картинки по размеру и времени).
 */
export function sourceHash(specPath: string, packDir: string): string {
  const h = createHash("sha256").update(readFileSync(specPath));
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      if (name === "_raw" || name.endsWith(".bak")) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else h.update(`${p}|${st.size}|${Math.round(st.mtimeMs)}`);
    }
  };
  walk(dirname(specPath));
  for (const dir of packChain(packDir)) walk(dir);
  return h.digest("hex").slice(0, 16);
}

export async function buildCampaign(target: string, { root, force = false, render = true }: { root: string; force?: boolean; render?: boolean }): Promise<CampaignBuild> {
  const campaign = loadCampaign(target, root);
  checkCampaign(campaign);
  const id = campaign.spec.id;
  const outDir = join(root, "out", "campaigns", id);
  mkdirSync(outDir, { recursive: true });
  const cacheFile = join(outDir, "sources.json");
  let cache: Record<string, { source: string; build: string }> = {};
  try { cache = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { cache = {}; }
  const built: string[] = [];
  const skipped: string[] = [];
  const builds: Record<string, string> = {};
  if (render) {
    for (const [mapId, cm] of campaign.maps) {
      if (cm.report.errors) continue;
      const source = sourceHash(cm.path, cm.map.pack.dir);
      const manifestPath = join(root, "out", mapId, "manifest.json");
      if (!force && cache[mapId]?.source === source && existsSync(manifestPath)) {
        skipped.push(mapId);
        builds[mapId] = cache[mapId].build;
        continue;
      }
      const result = await buildMap(cm.path, { root });
      built.push(mapId);
      builds[mapId] = result.buildHash;
      cache[mapId] = { source, build: result.buildHash };
      if (result.report.errors) campaign.issues.error("C2", `Карта ${mapId} собралась с ошибками: ${result.report.errors} (out/${mapId}/report.md)`);
    }
  }
  writeFileSync(cacheFile, JSON.stringify(cache, null, 2));
  // Значки меток заданий: тушь — из пака первой карты, чтобы метки выглядели частью карт кампании.
  const ink = [...campaign.maps.values()][0]?.map.pack.spec.ink?.color;
  const markers = render ? await writeQuestMarkers(outDir, `${campaignFolder(id)}-`, ink) : undefined;
  // Облик ролей: портрет и фишка из cast/ кампании — в тайную папку (по ним видно, кто встретится).
  const cast = render ? await writeCast(campaign.dir, campaign.spec.cast, outDir, `${campaignFolder(id)}-`, ink) : {};
  const brief = campaignBrief(campaign, builds, markers, cast);
  const journal = questJournal(campaign);
  if (journal) writeFileSync(join(outDir, "campaign-journal.json"), JSON.stringify(journal, null, 2) + "\n");
  else rmSync(join(outDir, "campaign-journal.json"), { force: true });
  const openText = JSON.stringify(brief.open, null, 2) + "\n";
  // T2 для кампании: заготовки сюжета и заметки мест — только в тайной части.
  for (const s of campaignSecrets(campaign)) if (openText.toLowerCase().includes(s.toLowerCase())) campaign.issues.error("T2", `Тайное попало в campaign-brief.json: «${s.slice(0, 60)}»`);
  writeFileSync(join(outDir, "campaign-brief.json"), openText);
  writeFileSync(join(outDir, "campaign-brief.secret.json"), JSON.stringify(brief.secret, null, 2) + "\n");
  writeFileSync(join(outDir, "graph.html"), campaignGraphHtml(campaign));
  const errors = campaign.issues.errors.length;
  const warnings = campaign.issues.items.filter((i) => i.severity === "warn").length;
  const report = [
    `# ${campaign.spec.name} (${id})`, "",
    `Карт: ${campaign.maps.size}, собрано ${built.length}, без изменений ${skipped.length}. Ошибок ${errors}, предупреждений ${warnings}.`, "",
    ...campaign.issues.items.map((i) => `- ${i.severity === "error" ? "✖" : i.severity === "warn" ? "▲" : "·"} ${i.rule} ${i.message}`)
  ].join("\n");
  writeFileSync(join(outDir, "report.md"), report + "\n");
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify({
    id, folder: campaignFolder(id), name: campaign.spec.name, version: campaign.spec.version, maps: builds,
    brief: "campaign-brief.json", briefSecret: "campaign-brief.secret.json", journal: journal ? "campaign-journal.json" : null,
    markers: Object.values(markers ?? {}), cast: Object.values(cast).flatMap((f) => [f.portrait, f.token]), builtAt: new Date().toISOString()
  }, null, 2));
  return { campaign, outDir, built, skipped, errors, warnings, builds };
}

/**
 * Выгрузка кампании: каждая карта — как `rpgm deploy`, затем папка assets/maps/campaign--<id>/ с открытой сводкой
 * и тайной в папке ГМа. Связи проставляет мост в мире: «rpg-maker» → кампания → «Импортировать и связать».
 */
export async function deployCampaign(target: string, options: { root: string; dryRun?: boolean; host?: string; remote?: string; journal?: JournalMode }): Promise<number> {
  const { root, dryRun = false } = options;
  const result = await buildCampaign(target, { root });
  if (result.errors) {
    console.error(`Кампания с ошибками (${result.errors}) — загрузка отменена. Смотрите ${join(result.outDir, "report.md")}`);
    return 1;
  }
  for (const [mapId, cm] of result.campaign.maps) {
    console.log(`— карта ${mapId}`);
    // Карта только что собрана (или не менялась) сборкой кампании: второй раз не собираем.
    const prebuilt = result.builds[mapId] ? { id: mapId, outDir: join(root, "out", mapId), buildHash: result.builds[mapId] } : undefined;
    const code = await deployMap(cm.path, { root, dryRun, host: options.host, remote: options.remote, journal: options.journal, prebuilt });
    if (code) return code;
  }
  const cfg = deployConfig(root, options);
  const id = result.campaign.spec.id;
  const folder = campaignFolder(id);
  const manifest = JSON.parse(readFileSync(join(result.outDir, "manifest.json"), "utf8"));
  const withJournal = manifest.journal && options.journal !== "none";
  const up = uploadFolder(cfg, {
    folder, from: result.outDir, publicFiles: ["campaign-brief.json", ...(manifest.markers ?? [])],
    gmFiles: ["campaign-brief.secret.json", ...(withJournal ? [manifest.journal] : []), ...(manifest.cast ?? [])], prefix: `${folder}-`,
    publicManifest: { id, campaign: true, name: manifest.name, version: manifest.version, brief: "campaign-brief.json", private: true },
    gmManifest: { ...manifest, campaign: true, journal: withJournal ? manifest.journal : null }
  }, dryRun);
  if (!up.ok) return 1;
  console.log(`Кампания ${id}: карт ${result.campaign.maps.size}, сводка в ${folder}/, тайное в ${folder}/${up.gmDir}/.`);
  console.log("В Foundry: каталог сцен → «rpg-maker» → кампания → «Импортировать и связать».");
  return 0;
}

/**
 * Пакет кампании для другого мира: архив, который распаковывается в Data/assets/maps/ — те же папки, что делает
 * выгрузка (открытое рядом с manifest.json, тайное в gm-<случайное имя>/). Ставится без rpg-maker и без сервера сборки.
 */
export async function packCampaign(target: string, { root, journal = "world" }: { root: string; journal?: JournalMode }): Promise<string> {
  const result = await buildCampaign(target, { root });
  if (result.errors) throw new Error(`Кампания с ошибками (${result.errors}): ${join(result.outDir, "report.md")}`);
  const id = result.campaign.spec.id;
  const stage = join(root, "out", "campaigns", `${id}-pack`);
  rmSync(stage, { recursive: true, force: true });
  const put = (folder: string, from: string, publicFiles: string[], gmFiles: string[], publicManifest: unknown, gmManifest: Record<string, unknown>) => {
    const dir = join(stage, folder);
    const gm = `gm-${randomBytes(12).toString("hex")}`;
    mkdirSync(join(dir, gm), { recursive: true });
    for (const f of publicFiles) copyFileSync(join(from, f), join(dir, f));
    for (const f of gmFiles) copyFileSync(join(from, f), join(dir, gm, f));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(publicManifest, null, 2));
    writeFileSync(join(dir, gm, "manifest.json"), JSON.stringify({ ...gmManifest, gm }, null, 2));
  };
  for (const mapId of result.campaign.maps.keys()) {
    const out = join(root, "out", mapId);
    const m = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    const publicFiles = [...(m.files as string[]).filter((f) => f.startsWith(`${mapId}-`) && f.endsWith(".webp")), m.brief].filter(Boolean);
    const gmFiles = [m.scene, journal === "none" ? null : m.journal, m.traps, m.briefSecret].filter(Boolean) as string[];
    put(mapId, out, publicFiles, gmFiles, { id: mapId, name: m.name, version: m.version, buildHash: m.buildHash, brief: m.brief, private: true },
      { ...m, files: undefined, journal: journal === "none" ? null : m.journal });
  }
  const cm = JSON.parse(readFileSync(join(result.outDir, "manifest.json"), "utf8"));
  const campaignJournal = journal === "none" ? null : cm.journal;
  put(campaignFolder(id), result.outDir, ["campaign-brief.json", ...(cm.markers ?? [])], ["campaign-brief.secret.json", ...(campaignJournal ? [campaignJournal] : []), ...(cm.cast ?? [])],
    { id, campaign: true, name: cm.name, version: cm.version, brief: "campaign-brief.json", private: true }, { ...cm, campaign: true, journal: campaignJournal });
  writeFileSync(join(stage, "README.txt"), [
    `${result.campaign.spec.name} — кампания rpg-maker (${id} v${result.campaign.spec.version}).`, "",
    "Распакуйте папку maps/ архива в Data/assets/maps/ сервера Foundry 14.",
    "Включите модуль rpg-maker bridge 2.x. В каталоге сцен нажмите «rpg-maker», выберите кампанию и «Импортировать и связать».",
    "Картинки и сводки — из сборки rpg-maker; ассеты сторонних наборов проверьте по лицензиям из report.md каждой карты."
  ].join("\n"));
  const zip = join(root, "out", `${id}-campaign.zip`);
  rmSync(zip, { force: true });
  // Внутри архива: maps/<папка>/… — распаковывается прямо в Data/assets/.
  zipDirectory(stage, zip, "maps");
  return zip;
}
