/**
 * Whether this companion ever started a session on its own machine that may still be there: one small file
 * beside its journal (`cache/journal/starts-made.json`), written before the first start goes out and taken
 * back once that machine's process manager lists none (own-started.ts). So a companion that restarted with the
 * switch off still asks for what it started, and one that never started any asks nobody anything.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { writeJsonFile } from '../../utils/fs.js'
import { companionJournalDir } from '../companion-journal.js'

const markFile = (): string => path.join(companionJournalDir(), 'starts-made.json')

/** As the file says; null: not read by this process yet. */
let made: boolean | null = null
/** One change of the file at a time, in the order asked. */
let tail: Promise<unknown> = Promise.resolve()
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const next = tail.then(change, change)
  tail = next.catch(() => {})
  return next
}

export async function startsMade(): Promise<boolean> {
  if (made !== null) return made
  // A file that is there and cannot be read says a start was made; only its absence says none was.
  const there = await fs.access(markFile()).then(() => true, (err: NodeJS.ErrnoException) => err.code !== 'ENOENT')
  return made ??= there
}

/** Before a start goes out. Throws when it cannot be written: the start then does not go out. */
export function noteStartsMade(): Promise<void> {
  return inTurn(async () => {
    if (made === true) return
    await writeJsonFile(markFile(), { v: 1, at: Date.now() }, { mode: 0o600, durable: true })
    made = true
  })
}

/** Nothing is there any more. `still`: read when the file's turn comes, so a start on its way out keeps it. */
export function forgetStartsMade(still: () => boolean): Promise<void> {
  return inTurn(async () => {
    if (!still()) return
    await fs.rm(markFile(), { force: true })
    made = false
  })
}

/** Tests only: as a new process, which reads the file again. */
export function _resetStartsMarkForTesting(): void {
  made = null
}
