// Заготовка campaigns/<id>/campaign.yaml: одно место-старт, дальше автор (или агент по навыку rpgm-campaign) дописывает.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function scaffoldCampaign(root: string, id: string, { name }: { name?: string } = {}): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("id кампании — латиница в нижнем регистре, цифры и дефис");
  const path = join(root, "campaigns", id, "campaign.yaml");
  if (existsSync(path)) throw new Error(`Кампания уже существует: ${path}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `# Кампания rpg-maker 2. Схема: schemas/campaign.schema.json; правила — docs/map-standard.md, раздел «Версия 2: карты в кампании», навык rpgm-campaign.
# yaml-language-server: $schema=../../schemas/campaign.schema.json
id: ${id}
name: ${JSON.stringify(name ?? id)}
version: 1
genre: [fantasy, adventure]
party: { size: [3, 5], levels: [1, 3] }
style: dark-dungeon
start: { site: start }

sites:
  - id: start
    name: Начало
    kind: dungeon
    # map: <id карты из maps/>

links: []      # - { id: door, a: { map: a, portal: exit }, b: { map: b, portal: entry }, mode: party }
routes: []     # - { id: road, from: a, to: b, miles: 6, terrain: forest, danger: 1 }
keys: []       # - { id: key, opens: [b/main/gate], placed: { mode: fixed, at: a/main/chest } }
templates: []  # - { id: house, map: tpl-house, for: [village/house-1] }
cast: []       # - { id: ogre, name: "Грых", look: "огр в фартуке мельника", for: [cave/main/boss] }  → rpgm campaign cast <id>
hooks:
  premise: ""
  truths: []
`);
  return path;
}
