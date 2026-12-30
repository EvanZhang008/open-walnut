/**
 * A copy of a node's threads on the disk (org/threads-before-wip/, cache/threads-before-wip-here/ and the `made/` in
 * each), packed or not: every read and write of one goes through here.
 *
 * Why (2026-12-30): each run of the one change of threads keeps every node it changes as it was, and nothing may remove
 * a copy, for it is the only way back. In a week that was 980 MB of JSON on the maintainer's disk. Packed with gzip,
 * nothing is lost: what a copy holds, and the hash it is known by, are those of its text, never of the packed bytes.
 *
 * A copy is named `<name>.json` everywhere, as before, and lies as `<name>.json.gz` (new ones) or `<name>.json` (older
 * ones, until packCopies comes by). Both with one text: packing was cut short, and either serves. Both with two texts:
 * an older Walnut wrote its own beside a packed one; nobody can say which is meant, so the read stops and names it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { writeTextFile } from '../../utils/fs.js';
import { gated } from '../../utils/write-gate.js';
import { noteDiskWrite } from '../observability/disk-writes.js';

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
export const packedOf = (file: string): string => `${file}.gz`;
const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
/** Null for no such file; any other failure is thrown, for a copy that cannot be read just now is still a copy. */
const orNone = async <T>(p: Promise<T>): Promise<T | null> => p.catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return null; throw err; });

/** The bytes of a copy's text; null when there is no such copy. */
export async function readCopy(file: string): Promise<Buffer | null> {
  const [plain, packed] = [await orNone(fs.readFile(file)), await orNone(fs.readFile(packedOf(file)))];
  if (!packed) return plain;
  const text = await gunzip(packed).catch((err: Error) => { throw new Error(`${packedOf(file)} cannot be unpacked: ${err.message}`); });
  if (plain && !plain.equals(text)) throw new Error(`${file} and its packed twin hold two texts.`);
  return text;
}

/** How long a copy's text is, told by the file alone (a gzip file ends with it, modulo 4 GiB); null for no such file. */
async function textLength(file: string): Promise<number | null> {
  const plain = await orNone(fs.stat(file));
  if (plain) { if (!plain.isFile()) throw new Error(`${file} is no file.`); return plain.size; }
  const fh = await orNone(fs.open(packedOf(file), 'r'));
  if (!fh) return null;
  try {
    const { size } = await fh.stat(), end = Buffer.alloc(4);
    if (size < 18 || (await fh.read(end, 0, 4, size - 4)).bytesRead !== 4) throw new Error(`${packedOf(file)} is cut short.`);
    return end.readUInt32LE(0);
  } finally { await fh.close(); }
}

/** The hash of a copy's text: null at another length (`bytes`, when told; the text is not read then), undefined for no such copy. Never parsed. */
export async function copyHash(file: string, bytes?: number): Promise<string | null | undefined> {
  const long = await textLength(file);
  if (long === null) return undefined;
  if (bytes !== undefined && long !== bytes) return null;
  const text = await readCopy(file);
  return text ? sha(text) : undefined;
}

/** The packed bytes on the disk under a name of their own, read back and compared, then in their place. */
async function putPacked(file: string, text: Buffer, times?: { atime: Date; mtime: Date }): Promise<number> {
  const to = packedOf(file), tmp = path.join(path.dirname(file), `.open-walnut-${crypto.randomBytes(8).toString('hex')}.tmp`);
  const packed = await gzip(text);
  try {
    const fh = await fs.open(tmp, 'wx');
    try { await fh.writeFile(packed); await fh.sync(); } finally { await fh.close(); }
    if (!(await gunzip(await fs.readFile(tmp))).equals(text)) throw new Error(`${to} does not read back as it was.`);
    if (times) await fs.utimes(tmp, times.atime, times.mtime);
    await gated(() => fs.rename(tmp, to));
    noteDiskWrite(to, packed.length);
  } catch (err) { await fs.rm(tmp, { force: true }).catch(() => {}); throw err; }
  const dir = await fs.open(path.dirname(file), 'r');
  try { await dir.sync(); } catch { /* a file system that refuses a directory fsync */ } finally { await dir.close(); }
  return packed.length;
}

/** Write a copy's text and read it back. New ones are packed. One that lies unpacked is written over as it lies, and one that lies both ways (packing cut short: one text) loses the unpacked file first, so there are never two texts of one name. */
export async function writeCopy(file: string, text: string): Promise<void> {
  const bytes = Buffer.from(text, 'utf8');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const plain = await orNone(fs.stat(file)), packed = await orNone(fs.stat(packedOf(file)));
  if (plain && packed) { await readCopy(file); await gated(() => fs.unlink(file)); }
  if (plain && !packed) await writeTextFile(file, text, { durable: true });
  else await putPacked(file, bytes);
  if (!(await readCopy(file))?.equals(bytes)) throw new Error(`${file} does not read back as it was written.`);
}

export interface Packed { packed: number; from_bytes: number; to_bytes: number; /** Copies still unpacked. */ left: number; /** Names of those that could not be packed: they stay as they are. */ failed: string[] }

/** `<node>.json`, `<node>.<n>.json`: not the run's own notes, nor a list a run found or was given (it has a time in its name). */
const isCopy = (name: string): boolean => name.endsWith('.json') && name !== 'run.json' && name !== 'under-way.json' && !/\d{4}-\d\d-\d\dT/.test(name);

/** What a write that was cut short left under its own name, once it is too old to be one still going on. */
const LEFT = /^\.open-walnut-[0-9a-f]{16}\.tmp$/, LEFT_MS = 60 * 60_000;

/** Pack the copies in `dir` and its `made/`, the oldest first, until `maxBytes` of text were read. Bytes alone: nothing of them is parsed or told. */
export async function packCopies(dir: string, maxBytes: number, stopping: () => boolean = () => false): Promise<Packed> {
  const out: Packed = { packed: 0, from_bytes: 0, to_bytes: 0, left: 0, failed: [] }, all: Array<{ file: string; at: number }> = [];
  for (const d of [dir, path.join(dir, 'made')]) for (const name of (await orNone(fs.readdir(d))) ?? []) {
    if (LEFT.test(name)) {
      const at = (await orNone(fs.lstat(path.join(d, name))))?.mtimeMs;
      if (at !== undefined && Date.now() - at > LEFT_MS) await fs.rm(path.join(d, name), { force: true });
    }
    if (!isCopy(name)) continue;
    const is = await orNone(fs.lstat(path.join(d, name)));
    if (is?.isFile()) all.push({ file: path.join(d, name), at: is.mtimeMs });
  }
  all.sort((a, b) => a.at - b.at || (a.file < b.file ? -1 : 1));
  out.left = all.length;
  for (const { file } of all) {
    if (out.from_bytes >= maxBytes || stopping()) break;
    try {
      const was = await fs.stat(file), text = await fs.readFile(file), twin = await orNone(fs.readFile(packedOf(file)));
      out.from_bytes += text.length;
      // A twin is there when packing was cut short before: the same text, or it is not ours to settle.
      if (twin && !(await gunzip(twin)).equals(text)) throw new Error('two texts');
      const size = twin ? twin.length : await putPacked(file, text, was), now = await fs.stat(file);
      if (now.size !== was.size || now.mtimeMs !== was.mtimeMs || now.ino !== was.ino) throw new Error('it changed');
      await gated(() => fs.unlink(file));
      out.packed++; out.to_bytes += size; out.left--;
    } catch { out.failed.push(path.relative(dir, file)); }
  }
  return out;
}
