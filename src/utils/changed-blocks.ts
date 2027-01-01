/**
 * A file's new content written as its changed blocks alone: the temp file of an atomic write starts
 * as a clone of the file (APFS shares its blocks, no data is written), and only the blocks that
 * differ are written into it. The rename after it is the caller's, as for any temp file, so a reader
 * sees the old file or the new one, whole, and an older Walnut reads the same format.
 *
 * Why (2026-12-31): the live server's JSON stores of 0.1 to 7 MB were written whole for a change of
 * one row, about 6 GB of the 35 GB it wrote in a day. Measured with a made-up store of 400 KB: a row
 * that grows near the end, a row added at the end and a row that keeps its length write 10 to 25 KB
 * a time, not 400. Rows that all move (the first one dropped) are written as before.
 *
 * Only where the system clones: macOS on APFS. Elsewhere, and whenever a step fails, the answer is
 * false and the caller writes the whole file.
 */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { noteDiskBytesSkipped, noteDiskWrite } from '../core/observability/disk-writes.js';

/** Under this a whole write costs a few blocks anyway. */
const MIN_BYTES = 64 * 1024;
/** The page a write dirties on Apple silicon: a smaller piece costs as much. */
const BLOCK = 16 * 1024;
/** What a file made without a mode gets. Read once: no write here changes the process's umask. */
const DEFAULT_MODE = 0o666 & ~process.umask();

type Clone = (from: string, to: string) => Promise<void>;
/** Null where the system makes no clone: every file is written whole. */
const systemClone: Clone | null = process.platform === 'darwin' ? (from, to) => fs.copyFile(from, to, constants.COPYFILE_FICLONE_FORCE) : null;
let clone = systemClone;
/** Tests only: how the clone is made (undefined: the system's own way). */
export function _setBlockCloneForTesting(fn?: Clone | null): void { clone = fn === undefined ? systemClone : fn; }

/**
 * `text` (`bytes` long) at `tmp` (no file there yet), made from `file`; true, or false when `tmp` was
 * not made and nothing is left of it.
 */
export async function writeChangedBlocks(
  file: string,
  tmp: string,
  text: string,
  bytes: number,
  options: { mode?: number; durable?: boolean } = {},
): Promise<boolean> {
  if (!clone || bytes < MIN_BYTES) return false;
  try {
    const next = Buffer.from(text);
    // A locked file's clone is locked too, and could not be removed; one that is not writable is written whole.
    await fs.access(file, constants.W_OK);
    await clone(file, tmp);
    // A clone keeps the file's times, and a sweep of left-over temp files goes by them (core/tmp-sweep.ts).
    await fs.utimes(tmp, new Date(), new Date());
    const handle = await fs.open(tmp, 'r+');
    try {
      await handle.chmod(options.mode ?? DEFAULT_MODE);
      // Read from the clone, not from the file: another writer may have replaced that one since.
      const old = await handle.readFile();
      let wrote = 0;
      let from = -1;
      for (let at = 0; at < next.length + BLOCK; at += BLOCK) {
        const end = Math.min(at + BLOCK, next.length);
        const same = at >= next.length || (end <= old.length && next.compare(old, at, end, at, end) === 0);
        if (!same && from < 0) from = at;
        if (same && from >= 0) {
          const to = Math.min(at, next.length);
          for (let done = from; done < to;) done += (await handle.write(next, done, to - done, done)).bytesWritten;
          wrote += to - from;
          from = -1;
        }
      }
      if (old.length > next.length) await handle.truncate(next.length);
      // The time of the write, whether or not a block changed.
      const now = new Date();
      await handle.utimes(now, now);
      if (options.durable) await handle.sync();
      // A sweep took it between the clone and its new time: the caller writes the whole file.
      if (!await fs.stat(tmp).catch(() => null)) return false;
      noteDiskWrite(file, wrote);
      noteDiskBytesSkipped(bytes - wrote);
      return true;
    } finally { await handle.close(); }
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => {});
    return false;
  }
}
