// rpgm lib …: импорт сторонних наборов ассетов, обзор тегов и лист-превью выборки.
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assetSheet } from "../assets/sheet.ts";
import { importLibrary } from "./import.ts";
import { compositeNote } from "./composite.ts";
import { type AssetMeta, libraryDir, libraryRoot, readLibraryAssets } from "./pack.ts";

function readLibrary(root: string, id: string) {
  const dir = libraryDir(libraryRoot(root), id);
  if (!dir) throw new Error(`Библиотека ${id} не найдена. Импорт: rpgm lib import <источник> ${id}`);
  const lib = readLibraryAssets(dir);
  if (lib.spec.root && !existsSync(lib.spec.root)) console.warn(`Папка с картинками библиотеки недоступна: ${lib.spec.root}`);
  return lib;
}

function select(metas: AssetMeta[], values: Record<string, unknown>) {
  const tags = String(values.tag ?? "").split(/[+,]/).map((t) => t.trim().toLowerCase()).filter(Boolean);
  const size = values.size ? String(values.size).split("x").map(Number) : undefined;
  return metas.filter((m) => (!values.kind || m.kind === values.kind) && tags.every((t) => m.tags.includes(t) || m.id === t) &&
    (!size || (m.footprint?.[0] === size[0] && m.footprint?.[1] === size[1])));
}

export async function libCommand(root: string, positionals: string[], values: Record<string, unknown>): Promise<number> {
  const [sub, a, b] = positionals;
  switch (sub) {
    case "import": {
      if (!a || !b) throw new Error("Использование: rpgm lib import <папка|.zip|.dungeondraft_pack> <lib> [--link] [--ppc 200] [--license \"…\"]");
      const started = Date.now();
      const result = await importLibrary(resolve(a), b, libraryRoot(root), {
        ppc: values.ppc ? Number(values.ppc) : undefined,
        maxPpc: values["max-ppc"] ? Number(values["max-ppc"]) : undefined,
        license: values.license as string | undefined,
        filter: values.filter ? new RegExp(String(values.filter), "i") : undefined,
        limit: values.limit ? Number(values.limit) : undefined,
        dryRun: Boolean(values["dry-run"]),
        link: Boolean(values.link),
        log: (s) => console.log(s)
      });
      console.log(`${values["dry-run"] ? "Пробный разбор" : "Импортировано"}: ${result.imported} за ${((Date.now() - started) / 1000).toFixed(0)} с → ${result.dir}`);
      console.log(`  по видам: ${Object.entries(result.byKind).map(([k, n]) => `${k} ${n}`).join(", ") || "—"}`);
      const skipped = Object.entries(result.skipped);
      if (skipped.length) console.log(`  пропущено: ${skipped.map(([k, n]) => `${k} — ${n}`).join("; ")}`);
      console.log(`  частые теги: ${result.tags.slice(0, 30).map(([t, n]) => `${t} ${n}`).join(", ")}`);
      if (!values["dry-run"]) console.log(`Дальше: добавьте «libraries: [${b}]» в pack.yaml и смотрите выборки: rpgm lib sheet ${b} --tag table`);
      return 0;
    }
    case "list": {
      if (!a) throw new Error("Использование: rpgm lib list <lib> [--tag t] [--kind prop]");
      const { metas } = readLibrary(root, a);
      const chosen = select(metas, values);
      const counts = new Map<string, number>();
      for (const m of chosen) for (const t of m.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
      console.log(`${a}: ${chosen.length} из ${metas.length}`);
      console.log(`  теги: ${[...counts].sort((x, y) => y[1] - x[1]).slice(0, 60).map(([t, n]) => `${t} ${n}`).join(", ")}`);
      const limit = Number(values.limit ?? 40);
      for (const m of chosen.slice(0, limit)) console.log(`  ${m.kind.padEnd(7)} ${m.id.padEnd(48)} ${m.footprint?.join("×") ?? ""} ${m.profile ?? ""}${m.light ? ` · ${m.light}` : ""}${compositeNote(m.id) ? ` · ${compositeNote(m.id)}` : ""}`);
      if (chosen.length > limit) console.log(`  … ещё ${chosen.length - limit} (--limit N)`);
      return 0;
    }
    case "sheet": {
      if (!a) throw new Error("Использование: rpgm lib sheet <lib> [id …] [--tag t] [--kind prop] [--size 2x1] [--limit 96]");
      const { dir, metas, pathOf } = readLibrary(root, a);
      // Явный список id — чтобы одним листом сверить выбранные ассеты (например, замены aliases).
      const ids = positionals.slice(2);
      const byId = new Map(metas.map((m) => [m.id, m]));
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length) console.warn(`Нет в библиотеке: ${missing.join(", ")}`);
      const chosen = ids.length ? ids.map((id) => byId.get(id)).filter((m) => m !== undefined) : select(metas, values);
      const suffix = ids.length ? "ids" : [values.kind, values.tag, values.size].filter(Boolean).join("-").replace(/[^a-z0-9-]+/gi, "_") || "all";
      const out = join(dir, `sheet-${suffix}.webp`);
      writeFileSync(out, await assetSheet(chosen, pathOf, { title: `${a} ${suffix}`, limit: Number(values.limit ?? 96), cellPx: 150, perRow: ids.length ? 8 : 12 }));
      console.log(`Лист: ${out} (${Math.min(chosen.length, Number(values.limit ?? 96))} из ${chosen.length})`);
      return 0;
    }
    default:
      throw new Error("Использование: rpgm lib import|list|sheet …");
  }
}
