/**
 * A restore of an archived session, as a caller about to change its files asks for it
 * (restoreArchivedAt: a move, a line added). Tests of the archive's own mechanics use it to
 * bring a session back; a read never restores (src/providers/transcript-read-through.ts).
 */
import fs from 'node:fs'
import { archivedSessionOf, restoreArchivedAt } from '../../src/providers/transcript-archive.js'

/** Restore the archived session `p` belongs to, if any. True when `p` is there afterwards. */
export async function restorePlain(p: string): Promise<boolean> {
  const at = await archivedSessionOf(p)
  if (at) await restoreArchivedAt(at.dir, at.sid)
  return fs.existsSync(p)
}
