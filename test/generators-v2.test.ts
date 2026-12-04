// Генераторы версии 2: здание по контуру, ярусы подземелья, поселение, встречи в пути. Карты проходят проверку без ошибок.
import { describe, expect, it } from "vitest";
import { generateBuilding, partition } from "../src/generate/building.ts";
import { ENCOUNTER_KINDS, generateEncounter } from "../src/generate/encounter.ts";
import { addEncounterSlots } from "../src/generate/index.ts";
import { PURPOSES } from "../src/generate/purpose.ts";
import { generateSettlement } from "../src/generate/settlement.ts";
import { generateTiers } from "../src/generate/tiers.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { MapSpec } from "../src/spec/schema.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack } from "./helpers.ts";

const pack = testPack();
function check(raw: unknown) {
  const spec = MapSpec.parse(raw);
  const map = resolveMap(spec, pack);
  const report = validateMap(map);
  const errors = map.issues.errors.map((i) => `${i.rule} ${i.level ?? ""} ${i.message}`);
  return { spec, map, report, errors };
}

describe("здание по контуру", () => {
  for (const purpose of Object.keys(PURPOSES)) {
    it(`${purpose}: без ошибок, этажи достижимы по лестнице`, () => {
      const { map, report, errors } = check(generateBuilding({ id: `b-${purpose}`, style: "test", purpose, seed: 1, pack }));
      expect(errors).toEqual([]);
      for (const l of report.levels) expect(l.reachableCells, `${purpose}/${l.level}`).toBe(l.walkableCells);
      if (map.levels.length > 1) {
        expect(map.stairs).toHaveLength(1);
        expect(map.stairs[0].levels).toEqual(map.levels.map((l) => l.id));
      }
      expect(map.levels[0].roofs).toHaveLength(1);
      // Выход на улицу есть у каждого здания: без него дом по шаблону не связать с дверью в поселении.
      expect(map.levels[0].portals.map((p) => [p.id, p.mode])).toEqual([["street", "token"]]);
    });
  }

  it("несущие стены совпадают: одно разбиение на все этажи", () => {
    const { map } = check(generateBuilding({ id: "tav", style: "test", purpose: "tavern", seed: 1, pack }));
    const rects = (id: string) => map.levels.find((l) => l.id === id)!.areas.filter((a) => a.spec.id.startsWith("b-")).map((a) => a.spec.rect);
    expect(rects("upper")).toEqual(rects("ground"));
    expect(rects("cellar")).toEqual(rects("ground"));
  });

  it("слоты назначения: в таверне хозяин, ночлег и слухи", () => {
    const { spec } = check(generateBuilding({ id: "tav", style: "test", purpose: "tavern", seed: 1, pack }));
    const kinds = spec.levels[0].slots.map((s) => `${s.kind}:${s.role ?? s.type ?? ""}`);
    expect(kinds).toEqual(expect.arrayContaining(["inhabitant:innkeeper", "service:inn", "rest:", "clue:"]));
  });

  it("разбиение не делает комнат уже 4 клеток", () => {
    for (const rect of [[0, 0, 16, 12], [0, 0, 8, 14], [0, 0, 20, 9]] as [number, number, number, number][]) {
      for (const front of ["s", "n", "w", "e"] as const) {
        const cells = partition(rect, front, 4);
        for (const c of cells) expect(Math.min(c[2], c[3])).toBeGreaterThanOrEqual(4);
        expect(cells.reduce((n, c) => n + c[2] * c[3], 0)).toBe(rect[2] * rect[3]);
      }
    }
  });
});

describe("ярусы подземелья", () => {
  it("три яруса: лестницы в общем полу, ямы падают ниже", () => {
    const raw = generateTiers({ id: "deep", style: "test", cols: 48, rows: 36, rooms: 6, tiers: 3, seed: 5, pits: 2, pack });
    const { map, report, errors } = check(raw);
    expect(errors).toEqual([]);
    expect(map.levels.map((l) => l.id)).toEqual(["tier-1", "tier-2", "tier-3"]);
    expect(map.stairs.map((s) => s.levels)).toEqual([["tier-1", "tier-2"], ["tier-2", "tier-3"]]);
    for (const l of report.levels) expect(l.reachableCells, l.level).toBe(l.walkableCells);
    const pits = map.levels.flatMap((l) => l.traps.filter((t) => t.drop).map((t) => [l.id, t.drop!.to]));
    expect(pits.length).toBeGreaterThan(0);
    for (const [from, to] of pits) expect(Number(to.slice(5))).toBe(Number(from.slice(5)) + 1);
  });

  it("боевым комнатам — слот encounter в режиме open", () => {
    const raw = generateTiers({ id: "deep", style: "test", cols: 48, rows: 36, rooms: 6, tiers: 2, seed: 5, pack }) as Record<string, any>;
    addEncounterSlots(raw, pack);
    const { map } = check(raw);
    expect(map.issues.items.filter((i) => i.rule === "S2")).toEqual([]);
  });
});

describe("поселение", () => {
  for (const size of ["hamlet", "village", "town"] as const) {
    it(`${size}: без ошибок, есть ночлег и лавка, день и ночь`, () => {
      const g = generateSettlement({ id: `s-${size}`, style: "test", size, seed: 2, river: size !== "hamlet", wall: size === "town", pack });
      const { map, errors } = check(g.spec);
      expect(errors).toEqual([]);
      expect(map.issues.items.filter((i) => i.rule === "S3")).toEqual([]);
      expect(map.states.map((s) => s.id)).toEqual(expect.arrayContaining(["day", "night"]));
      expect(Math.max(map.widthPx, map.heightPx)).toBeLessThanOrEqual(8192);
      expect(g.buildings.length).toBeGreaterThanOrEqual(size === "hamlet" ? 5 : 10);
    });
  }

  it("четыре вида интерьера: inline, levels, linked и abstract с переходом и шаблоном", () => {
    const g = generateSettlement({ id: "town", style: "test", size: "town", seed: 2, pack });
    const { map } = check(g.spec);
    const street = map.levels.find((l) => l.id === "street")!;
    const kinds = new Set(street.buildings.map((b) => b.interior));
    expect([...kinds].sort()).toEqual(["abstract", "inline", "levels", "linked"]);
    for (const b of street.buildings.filter((x) => x.interior === "abstract" || x.interior === "linked")) {
      expect(street.portals.some((p) => p.id === b.portal)).toBe(true);
    }
    expect(street.buildings.filter((b) => b.interior === "abstract").every((b) => b.template)).toBe(true);
    expect(map.levels.map((l) => l.id)).toEqual(["street", "upper", "cellar"]);
  });

  it("без уличного пака — список нужных ассетов, а не ошибки", () => {
    const g = generateSettlement({ id: "v", style: "test", size: "village", seed: 1, pack });
    expect(g.needs).toEqual(expect.arrayContaining(["tree", "well"]));
  });
});

describe("встречи в пути", () => {
  for (const kind of ENCOUNTER_KINDS) {
    it(`${kind}: без ошибок, слот боя и две волны`, () => {
      const g = generateEncounter({ id: `e-${kind}`, kind, style: "test", seed: 1, pack });
      const { spec, errors } = check(g.spec);
      expect(errors).toEqual([]);
      expect(spec.genre).toContain("encounter");
      const slots = spec.levels[0].slots;
      expect(slots.filter((s) => s.kind === "encounter")).toHaveLength(1);
      expect(slots.filter((s) => s.kind === "entry").map((s) => s.wave)).toEqual([1, 2]);
    });
  }
});
