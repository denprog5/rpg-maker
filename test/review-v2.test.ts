// Правки ревью второй версии: тайная комната в сводке, один адрес на этаже, отпечаток исходников с родителями пака,
// выгрузка только проверенной сборки, картинка-основа глобальной карты.
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { buildBrief, secretStrings } from "../src/brief/brief.ts";
import { checkMap } from "../src/build.ts";
import { sourceHash } from "../src/campaign/build.ts";
import { deployMap } from "../src/deploy/deploy.ts";
import { generateOverland } from "../src/overland/generate.ts";
import { packChain } from "../src/library/pack.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack, twoRooms } from "./helpers.ts";

const pack = testPack();

describe("тайная комната в сводке", () => {
  // Восточная комната — тайная, за потайной дверью: в ней переход, рычаг, зона и свет.
  const map = resolveMap(twoRooms((s) => {
    s.levels[0].areas[2].secret = true;
    s.levels[0].openings = [{ id: "door", a: [14, 3], b: [14, 6], kind: "secret", label: "Плита за гобеленом" }];
    delete s.exit;
    s.levels[0].portals = [
      { id: "gate", name: "Ворота", enter: [0, 3, 1, 3], arrive: [1, 3, 3, 3] },
      { id: "burrow", name: "Лаз контрабандистов", enter: [20, 3, 1, 3], arrive: [16, 3, 3, 3], condition: "Открывается только ночью" }
    ];
    s.levels[0].mechanisms = [
      { id: "bell", name: "Колокол", kind: "bell", at: [3.5, 4.5], effects: { on: [{ say: "Звон слышен в деревне", gm: true }] } },
      { id: "vault-lever", name: "Рычаг хранилища", kind: "lever", at: [18.5, 6.5] }
    ];
    s.levels[0].hazards = [{ id: "gas", preset: "gas", rect: [16, 5, 2, 2] }];
  }), pack);
  const brief = buildBrief(map, "x");
  type Row = { id: string; at: number[] };
  const open = brief.open as unknown as Record<string, Row[]>, secret = brief.secret as unknown as Record<string, Row[]>;
  const openText = JSON.stringify(open);

  it("переход, механизм, зона и свет тайной комнаты — только в тайной части", () => {
    expect(open.portals.map((p) => p.id)).toEqual(["gate"]);
    expect(secret.portals.map((p) => p.id)).toEqual(["burrow"]);
    expect(open.mechanisms.map((m) => m.id)).toEqual(["bell"]);
    expect(secret.hiddenMechanisms.map((m) => m.id)).toEqual(["vault-lever"]);
    expect(open.hazards).toEqual([]);
    expect(secret.hazards.map((h) => h.id)).toEqual(["gas"]);
    // Факел восточной комнаты (18, 3) — в тайной части, западной — в открытой.
    expect(open.lights.every((l) => l.at[0] < 14)).toBe(true);
    expect(secret.lights.some((l) => l.at[0] > 14)).toBe(true);
  });

  it("в открытой части нет имён и условий скрытого", () => {
    for (const leak of ["burrow", "Лаз контрабандистов", "vault-lever", "Рычаг хранилища", "Открывается только ночью", "Плита за гобеленом", "Звон слышен"]) {
      expect(openText.includes(leak), leak).toBe(false);
    }
  });

  it("тайные строки карты включают условие перехода, подпись двери и реплику мастеру", () => {
    const strings = secretStrings(map);
    for (const s of ["Открывается только ночью", "Плита за гобеленом", "Звон слышен в деревне"]) expect(strings).toContain(s);
  });
});

describe("один адрес на этаже", () => {
  it("слот, переход, механизм и зона не занимают id комнаты, предмета и друг друга", () => {
    const map = resolveMap(twoRooms((s) => {
      s.levels[0].props = [{ id: "desk", asset: "table", at: [3, 4] }];
      s.levels[0].slots = [{ id: "west", kind: "inhabitant", at: [5.5, 6.5] }];
      s.levels[0].portals = [{ id: "desk", name: "Люк", enter: [0, 3, 1, 3], arrive: [1, 3, 3, 3] }];
      s.levels[0].mechanisms = [{ id: "lever", name: "Рычаг", kind: "lever", at: [18.5, 6.5] }];
      s.levels[0].hazards = [{ id: "lever", preset: "gas", rect: [16, 5, 2, 2] }];
    }), pack);
    validateMap(map);
    const taken = map.issues.errors.filter((i) => i.message.includes("уже занят")).map((i) => i.message);
    expect(taken.some((m) => m.includes("«west»") && m.includes("комнаты"))).toBe(true);
    expect(taken.some((m) => m.includes("«desk»") && m.includes("предмета"))).toBe(true);
    expect(taken.some((m) => m.includes("«lever»"))).toBe(true);
  });

  it("разные id — без ошибок адреса", () => {
    const map = resolveMap(twoRooms((s) => {
      s.levels[0].slots = [{ id: "guard", kind: "inhabitant", at: [5.5, 6.5] }];
      s.levels[0].mechanisms = [{ id: "lever", name: "Рычаг", kind: "lever", at: [18.5, 6.5] }];
    }), pack);
    validateMap(map);
    expect(map.issues.errors.filter((i) => i.message.includes("уже занят"))).toEqual([]);
  });
});

describe("отпечаток исходников и выгрузка", () => {
  const tree = () => {
    const root = mkdtempSync(join(tmpdir(), "rpgm-review-"));
    for (const d of ["library/base/assets", "library/genre/assets", "maps/m"]) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, "library/base/pack.yaml"), "id: base\nname: База\n");
    writeFileSync(join(root, "library/genre/pack.yaml"), "id: genre\nname: Жанр\nextends: base\n");
    writeFileSync(join(root, "library/base/assets/crate.webp"), "x");
    writeFileSync(join(root, "maps/m/map.yaml"), "id: m\n");
    return root;
  };

  it("packChain: сам пак и родители по extends, цикл не зацикливает", () => {
    const root = tree();
    const genre = join(root, "library", "genre"), base = join(root, "library", "base");
    expect(packChain(genre)).toEqual([genre, base]);
    writeFileSync(join(base, "pack.yaml"), "id: base\nname: База\nextends: genre\n");
    expect(packChain(genre)).toEqual([genre, base]);
  });

  it("sourceHash меняется от правки ассета родителя пака и файла в папке карты", () => {
    const root = tree();
    const spec = join(root, "maps/m/map.yaml"), genre = join(root, "library", "genre");
    const before = sourceHash(spec, genre);
    expect(sourceHash(spec, genre)).toBe(before);
    writeFileSync(join(root, "library/base/assets/crate.webp"), "xyz");
    const afterAsset = sourceHash(spec, genre);
    expect(afterAsset).not.toBe(before);
    writeFileSync(join(root, "maps/m/overland.webp"), "картинка");
    expect(sourceHash(spec, genre)).not.toBe(afterAsset);
    // Черновики генерации и резервные копии сборку не трогают.
    const stable = sourceHash(spec, genre);
    mkdirSync(join(genre, "_raw"));
    writeFileSync(join(genre, "_raw", "draft.png"), "x");
    writeFileSync(join(root, "maps/m/map.yaml.bak"), "old");
    expect(sourceHash(spec, genre)).toBe(stable);
    // То же содержимое, другое время — отпечаток другой (картинки сверяются по размеру и времени).
    utimesSync(join(root, "library/base/assets/crate.webp"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    expect(sourceHash(spec, genre)).not.toBe(stable);
  });

  it("deployMap не выгружает сборку, которая отличается от проверенной", async () => {
    const root = mkdtempSync(join(tmpdir(), "rpgm-deploy-"));
    const outDir = join(root, "out", "m");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "manifest.json"), JSON.stringify({ id: "m", name: "М", buildHash: "old-hash", files: [], scene: "m-scene.json" }));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await deployMap(join(root, "maps/m/map.yaml"), { root, dryRun: true, host: "nobody@invalid", remote: "/tmp/none", prebuilt: { id: "m", outDir, buildHash: "new-hash" } });
    expect(code).toBe(1);
    expect(err.mock.calls.flat().join(" ")).toMatch(/не та, что проверена/);
    expect(log).not.toHaveBeenCalled();
    err.mockRestore(); log.mockRestore();
  });
});

describe("картинка-основа глобальной карты", () => {
  it("checkMap: нет файла overland.image — ошибка W2, файл на месте — нет", () => {
    const root = mkdtempSync(join(tmpdir(), "rpgm-image-"));
    mkdirSync(join(root, "library", "test"), { recursive: true });
    mkdirSync(join(root, "maps", "vale"), { recursive: true });
    writeFileSync(join(root, "library", "test", "pack.yaml"), stringifyYaml(pack.spec));
    const spec = generateOverland({ id: "vale", style: "test", cols: 12, rows: 9, seed: 3 }) as Record<string, any>;
    spec.overland.image = "vale.webp";
    const file = join(root, "maps", "vale", "map.yaml");
    writeFileSync(file, stringifyYaml(spec));
    const missing = checkMap(file, root);
    expect(missing.map.issues.errors.some((i) => i.rule === "W2" && i.message.includes("vale.webp"))).toBe(true);
    writeFileSync(join(root, "maps", "vale", "vale.webp"), "x");
    const present = checkMap(file, root);
    expect(present.map.issues.errors.filter((i) => i.message.includes("vale.webp"))).toEqual([]);
  });
});
