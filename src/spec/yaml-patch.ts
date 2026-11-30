// Сохранение map.yaml с комментариями: новое значение накладывается на разобранный документ узел за узлом,
// поэтому комментарии, порядок ключей и стиль ({ … } в строку) у неизменённых частей остаются как были.
import { type Document, isMap, isScalar, isSeq, type Node, visit } from "yaml";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Записи с одинаковым стилем, как у файлов от writeSpecFile: короткие списки и простые объекты — в одну строку. */
function styled(doc: Document, value: unknown): Node {
  const node = doc.createNode(value) as Node;
  visit(node, {
    Seq(_, n) { if (n.items.every((i) => isScalar(i))) n.flow = true; },
    Map(_, n) {
      const simple = n.items.every((pair) => isScalar(pair.value) || (isSeq(pair.value) && pair.value.items.every((i) => isScalar(i) || (isSeq(i) && i.items.every(isScalar)))));
      if (simple && n.items.length <= 12) n.flow = true;
    }
  });
  return node;
}

const idOf = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>).id : undefined);
const keyOf = (k: unknown) => String(isScalar(k) ? k.value : k);

function patch(doc: Document, node: unknown, value: Json): Node {
  if (value === null || typeof value !== "object") {
    if (value === null && (node === null || node === undefined)) return node as unknown as Node;
    if (isScalar(node)) {
      if (node.value !== value) node.value = value;
      return node;
    }
    return styled(doc, value);
  }
  if (Array.isArray(value)) {
    if (!isSeq(node)) return styled(doc, value);
    // Объекты с id сопоставляются по id (перестановка и удаление не сдвигают комментарии), остальное — по позиции.
    const byId = new Map<unknown, unknown>();
    for (const item of node.items) if (isMap(item) && item.has("id")) byId.set(item.get("id"), item);
    node.items = value.map((v, i) => {
      const id = idOf(v);
      const old = id !== undefined ? byId.get(id) : node.items[i];
      return old !== undefined ? patch(doc, old, v) : styled(doc, v);
    });
    return node;
  }
  if (!isMap(node)) return styled(doc, value);
  const keys = Object.keys(value).filter((k) => value[k] !== undefined);
  node.items = node.items.filter((pair) => keys.includes(keyOf(pair.key)));
  for (const k of keys) {
    const pair = node.items.find((p) => keyOf(p.key) === k);
    if (pair) pair.value = patch(doc, pair.value, value[k]);
    else node.items.push(doc.createPair(k, styled(doc, value[k])));
  }
  return node;
}

/**
 * Текст документа в стиле исходного файла. Рукописные карты пишут `{ id: x, at: [1, 2] }`: фигурные скобки с пробелами,
 * квадратные без. Библиотека yaml умеет только одинаково для обоих, поэтому короткие списки без пробелов в элементах сжимаем.
 */
export function stringifyLike(doc: Document, source: string): string {
  const out = doc.toString({ lineWidth: 0, flowCollectionPadding: true });
  if (/\[ \S/.test(source)) return out;
  return out.replace(/\[ ((?:"[^"\]]*"|[^[\]\s,"']+)(?:, (?:"[^"\]]*"|[^[\]\s,"']+))*) \]/g, "[$1]");
}

/** Накладывает значение на документ на месте и возвращает его же. */
export function patchDocument(doc: Document, value: unknown): Document {
  doc.contents = patch(doc, doc.contents, JSON.parse(JSON.stringify(value)) as Json) as Document["contents"];
  return doc;
}
