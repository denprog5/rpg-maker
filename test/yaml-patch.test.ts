import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse, parseDocument } from "yaml";
import { splitScalars } from "../src/spec/resolve.ts";
import { patchDocument, stringifyLike } from "../src/spec/yaml-patch.ts";

const comments = (text: string) => text.split(/\r?\n/).map((l) => /(?:^|\s)# .*$/.exec(l)?.[0].trim()).filter(Boolean);

describe("сохранение map.yaml с комментариями", () => {
  it("без изменений карта сохраняет данные, все комментарии и стиль скобок", () => {
    const text = readFileSync("maps/last-barrel-customs/map.yaml", "utf8");
    const out = stringifyLike(patchDocument(parseDocument(text), parse(text)), text);
    expect(parse(out)).toEqual(parse(text));
    expect(comments(out)).toEqual(comments(text));
    expect(out).not.toMatch(/\[ \d/);
  });

  it("сдвиг предмета и удаление другого не трогают комментарии и порядок", () => {
    const text = [
      "# шапка",
      "levels:",
      "  - id: main",
      "    props:",
      "      # мебель спальни",
      "      - { id: bed, asset: bed, at: [1, 1] }",
      "      - { id: chair, asset: chair, at: [3, 1] } # стул у окна",
      "      - { id: lamp, asset: lamp, at: [5, 1] }",
      ""
    ].join("\n");
    const value = parse(text);
    value.levels[0].props[0].at = [2, 1];
    value.levels[0].props.splice(2, 1);
    value.levels[0].props.push({ id: "rug", asset: "rug", at: [0, 0] });
    const out = stringifyLike(patchDocument(parseDocument(text), value), text);
    expect(comments(out)).toEqual(["# шапка", "# мебель спальни", "# стул у окна"]);
    expect(out).toContain("{ id: bed, asset: bed, at: [2, 1] }");
    expect(out).not.toContain("lamp");
    expect(out).toContain("{ id: rug, asset: rug, at: [0, 0] }");
  });

  it("находит текст, разрезанный запятой без кавычек", () => {
    const raw = parse("props:\n  - { id: s, label: Батон, колбаса, водка }\n  - { id: t, label: \"Батон, колбаса\" }\n");
    expect(splitScalars(raw)).toEqual(["props[0]: «колбаса»", "props[0]: «водка»"]);
  });
});
