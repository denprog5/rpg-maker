import { describe, expect, it } from "vitest";
import { edgeKey, mergeEdges, segmentEdges } from "../src/geometry/grid.ts";
import { resolveMap } from "../src/spec/resolve.ts";
import { validateMap } from "../src/validate/validate.ts";
import { testPack, twoRooms } from "./helpers.ts";

const rules = (map: ReturnType<typeof resolveMap>, severity?: string) =>
  map.issues.items.filter((i) => !severity || i.severity === severity).map((i) => i.rule);

describe("сетка", () => {
  it("режет отрезок на рёбра и склеивает их обратно", () => {
    const keys = segmentEdges([2, 1], [2, 4]);
    expect(keys).toEqual([edgeKey("v", 2, 1), edgeKey("v", 2, 2), edgeKey("v", 2, 3)]);
    const merged = mergeEdges(keys, () => "wall", (g) => g);
    expect(merged).toHaveLength(1);
    expect(merged[0].a).toEqual([2, 1]);
    expect(merged[0].b).toEqual([2, 4]);
  });
  it("не принимает диагональ", () => {
    expect(() => segmentEdges([0, 0], [2, 2])).toThrow();
  });
});

describe("разрешение и проверка", () => {
  const pack = testPack();

  it("строит стены по границам и находит маршрут шириной 3", () => {
    const map = resolveMap(twoRooms(), pack);
    const report = validateMap(map);
    expect(report.errors).toBe(0);
    const lane = report.levels[0].lane!;
    expect(lane.found).toBe(true);
    expect(lane.routeDoors).toHaveLength(1);
    const level = map.levels[0];
    // Стык коридора с west открыт (openTo), с east — стена с дверью.
    expect(level.edges.get(edgeKey("v", 8, 4))).toBeUndefined();
    expect(level.edges.get(edgeKey("v", 14, 4))?.kind).toBe("door");
    expect(level.edges.get(edgeKey("h", 2, 2))?.role).toBe("perimeter");
    expect(level.edges.get(edgeKey("v", 0, 4))?.kind).toBe("border");
  });

  it("ловит предмет, перекрывший маршрут (P1)", () => {
    const map = resolveMap(twoRooms((s) => { s.levels[0].props = [{ id: "block", asset: "crate", at: [10, 4] }]; }), pack);
    const report = validateMap(map);
    expect(report.errors).toBeGreaterThan(0);
    expect(rules(map, "error")).toContain("P1");
    // Ящик посреди коридора в 3 клетки оставляет два прохода по одной клетке.
    expect(report.levels[0].lane!.maxWidth).toBe(1);
  });

  it("проходимые предметы (ковёр) не мешают маршруту", () => {
    const map = resolveMap(twoRooms((s) => { s.levels[0].props = [{ asset: "rug", at: [9, 3] }]; }), pack);
    expect(validateMap(map).errors).toBe(0);
  });

  it("предмет поперёк стены — ошибка G5", () => {
    const map = resolveMap(twoRooms((s) => { s.levels[0].props = [{ id: "bad", asset: "table", at: [7, 1.5] }]; }), pack);
    validateMap(map);
    expect(rules(map, "error")).toContain("G5");
  });

  it("узкая дверь на маршруте — ошибка P2, проём вне стены — ошибка", () => {
    const narrow = resolveMap(twoRooms((s) => { s.levels[0].openings[0].b = [14, 5]; }), pack);
    validateMap(narrow);
    expect(rules(narrow, "error")).toContain("P1");
    const floating = resolveMap(twoRooms((s) => { s.levels[0].openings.push({ a: [4, 3], b: [4, 6] }); }), pack);
    expect(rules(floating, "error")).toContain("P2");
  });

  it("комната без света — предупреждение F2, свет предмета учитывается", () => {
    const dark = resolveMap(twoRooms((s) => { s.levels[0].lights = [{ at: [2, 3], preset: "torch" }]; }), pack);
    validateMap(dark);
    expect(rules(dark, "warn")).toContain("F2");
    const lit = resolveMap(twoRooms((s) => {
      s.levels[0].lights = [{ at: [2, 3], preset: "torch" }];
      s.levels[0].props = [{ asset: "barrel", at: [20, 6] }];
    }), pack);
    validateMap(lit);
    expect(lit.levels[0].lights.some((l) => l.source === "prop")).toBe(true);
    expect(rules(lit, "warn")).not.toContain("F2");
  });

  it("согласованное отклонение снижает ошибку до сведений", () => {
    const map = resolveMap(twoRooms((s) => {
      s.levels[0].props = [{ asset: "crate", at: [10, 4] }];
      s.waivers = { P1: "проверка" };
    }), pack);
    const report = validateMap(map);
    expect(report.errors).toBe(0);
    expect(map.issues.items.find((i) => i.rule === "P1" && i.message.includes("согласовано"))).toBeTruthy();
  });

  it("закрытая запертая дверь отсекает дальнюю комнату (P4 info)", () => {
    const map = resolveMap(twoRooms((s) => { s.levels[0].openings[0].state = "locked"; }), pack);
    validateMap(map);
    expect(map.issues.items.some((i) => i.rule === "P4" && i.message.includes("Запертая"))).toBe(true);
  });
});
