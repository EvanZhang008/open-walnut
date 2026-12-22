/**
 * What a SQLite store's writes cost the disk, read from its WAL: the page number of every frame
 * (sqlite.org/fileformat2.html section 4), never what a page holds.
 *
 *  - `frames`: pages appended to the WAL;
 *  - `groups`: the 16 KB memory pages a checkpoint of them copies into the database file (four 4 KB
 *    pages lie in one; on Apple silicon each costs the disk whole, sqlite-wal-checkpoint.ts);
 *  - `bytes`: the two together.
 *
 * Deterministic: the same statements write the same pages on every machine.
 */
import fs from 'node:fs'
import { setWalCheckpointsOffLoop, type Database } from '../../src/lib/sqlite.js'

export interface WalCost { frames: number; groups: number; bytes: number }

const FRAME_HEADER = 24
const GROUP_BYTES = 16_384

/**
 * Copy everything into the database file and empty the WAL, so the next walCost counts from here.
 * SQLite's own checkpoint goes off on every connection of this process, as on the server: one at 1,000
 * pages would start the WAL again, and the frames before it would not be counted.
 */
export function walReset(db: Database): void {
  setWalCheckpointsOffLoop(true)
  db.pragma('wal_checkpoint(TRUNCATE)')
}

/** The cost of what was written since walReset (at most a checkpoint's worth: call it per interval), and reset. */
export function walCost(db: Database): WalCost {
  let wal: Buffer
  try { wal = fs.readFileSync(`${db.name}-wal`) } catch { return { frames: 0, groups: 0, bytes: 0 } }
  if (wal.length < 32) return { frames: 0, groups: 0, bytes: 0 }
  const pageSize = wal.readUInt32BE(8)
  const salts = wal.subarray(16, 24)
  const groups = new Set<number>()
  let frames = 0
  for (let at = 32; at + FRAME_HEADER + pageSize <= wal.length; at += FRAME_HEADER + pageSize) {
    if (!wal.subarray(at + 8, at + 16).equals(salts)) break
    frames++
    groups.add(Math.floor(((wal.readUInt32BE(at) - 1) * pageSize) / GROUP_BYTES))
  }
  walReset(db)
  return { frames, groups: groups.size, bytes: frames * (pageSize + FRAME_HEADER) + groups.size * GROUP_BYTES }
}
