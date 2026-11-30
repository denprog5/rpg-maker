// Чтение наборов ассетов без распаковки на диск: папка, ZIP (в том числе ZIP64) и пак Dungeondraft
// (.dungeondraft_pack — это Godot PCK). Большие архивы читаются кусками, целиком в память не грузятся.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { inflateRawSync } from "node:zlib";

export interface SourceEntry {
  /** Путь внутри набора через «/». */
  path: string;
  size: number;
  /** Абсолютный путь файла, если источник — папка: по нему библиотека может ссылаться на картинку, не копируя её. */
  file?: string;
  read(): Buffer;
}

export interface SourceSet {
  kind: "folder" | "zip" | "pck";
  entries: SourceEntry[];
  close(): void;
}

function readAt(fd: number, offset: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, offset + done);
    if (n <= 0) throw new Error(`Файл обрывается на смещении ${offset + done}`);
    done += n;
  }
  return buf;
}

const u64 = (b: Buffer, o: number) => Number(b.readBigUInt64LE(o));

export function openSource(path: string): SourceSet {
  const st = statSync(path);
  if (st.isDirectory()) return openFolder(path);
  const fd = openSync(path, "r");
  try {
    const magic = readAt(fd, 0, 4);
    if (magic.toString("latin1") === "GDPC") return openPck(fd);
    if (magic.readUInt32LE(0) === 0x04034b50 || /\.zip$/i.test(path)) return openZip(fd, st.size);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  closeSync(fd);
  throw new Error(`Не знаю формат ${path}: нужна папка, .zip или .dungeondraft_pack`);
}

function openFolder(dir: string): SourceSet {
  const entries: SourceEntry[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else entries.push({ path: relative(dir, p).split(sep).join("/"), size: st.size, file: p, read: () => readFileSync(p) });
    }
  };
  walk(dir);
  return { kind: "folder", entries, close: () => {} };
}

function openZip(fd: number, size: number): SourceSet {
  // Конец центрального каталога ищем в последних 64 КБ (там же может быть комментарий архива).
  const tailLen = Math.min(size, 65_557);
  const tail = readAt(fd, size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("ZIP: не найден конец центрального каталога");
  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw new Error("ZIP64: не найден локатор");
    const rec = readAt(fd, u64(tail, loc + 8), 56);
    count = u64(rec, 32);
    cdSize = u64(rec, 40);
    cdOffset = u64(rec, 48);
  }
  const cd = readAt(fd, cdOffset, cdSize);
  const entries: SourceEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.length; n++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("ZIP: повреждён центральный каталог");
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    let csize = cd.readUInt32LE(p + 20);
    let usize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let local = cd.readUInt32LE(p + 42);
    const name = cd.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? "utf8" : "latin1");
    // ZIP64: настоящие размеры и смещение лежат в дополнительном поле 0x0001 в этом порядке.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = cd.readUInt16LE(e);
      const len = cd.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (usize === 0xffffffff) { usize = u64(cd, q); q += 8; }
        if (csize === 0xffffffff) { csize = u64(cd, q); q += 8; }
        if (local === 0xffffffff) { local = u64(cd, q); q += 8; }
      }
      e += 4 + len;
    }
    p = extraEnd + commentLen;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new Error(`ZIP: файл ${name} зашифрован`);
    if (method !== 0 && method !== 8) continue;
    const at = local;
    const compressed = csize;
    entries.push({
      path: name,
      size: usize,
      read: () => {
        const head = readAt(fd, at, 30);
        const start = at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
        const data = readAt(fd, start, compressed);
        return method === 8 ? inflateRawSync(data) : data;
      }
    });
  }
  return { kind: "zip", entries, close: () => closeSync(fd) };
}

/** Godot PCK: версия 1 (Godot 3, Dungeondraft) и 2 (Godot 4). Файлы внутри лежат как есть. */
function openPck(fd: number): SourceSet {
  const head = readAt(fd, 0, 4 + 4 * 4);
  const version = head.readUInt32LE(4);
  if (version !== 1 && version !== 2) throw new Error(`PCK версии ${version} не поддерживается`);
  let pos = 20;
  let base = 0;
  if (version === 2) {
    const v2 = readAt(fd, pos, 12);
    const flags = v2.readUInt32LE(0);
    if (flags & 1) throw new Error("PCK зашифрован");
    base = u64(v2, 4);
    pos += 12;
  }
  pos += 16 * 4;
  const count = readAt(fd, pos, 4).readUInt32LE(0);
  pos += 4;
  const entries: SourceEntry[] = [];
  for (let i = 0; i < count; i++) {
    const len = readAt(fd, pos, 4).readUInt32LE(0);
    pos += 4;
    const name = readAt(fd, pos, len).toString("utf8").replace(/\0+$/, "");
    pos += len;
    const meta = readAt(fd, pos, 16 + 16 + (version === 2 ? 4 : 0));
    const offset = base + u64(meta, 0);
    const size = u64(meta, 8);
    pos += meta.length;
    entries.push({ path: name.replace(/^res:\/\//, ""), size, read: () => readAt(fd, offset, size) });
  }
  return { kind: "pck", entries, close: () => closeSync(fd) };
}
