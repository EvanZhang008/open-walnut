/**
 * The one record of what was moved: `moved.log`, only ever added to, kept across exports and app
 * switches. An entry whose version (the hash of its line in an export) is in it is never moved
 * again, so words sent or cleared since stay gone; a version that is not in it is moved.
 *
 *   moved <version> <batch> <address>   written right after the write itself
 *   checked <batch>                     a later start looked for the batch's mark in the store
 *   lost <version>                      it is not in the store after all: it may move again
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface MoveRecord {
  moved: Set<string>
  /** Batches not seen on the disk yet: Chromium puts localStorage there some seconds late. */
  pending: Map<string, { origin: string; versions: string[] }>
}

export const versionOf = (line: string): string => createHash('sha256').update(line, 'latin1').digest('hex')
const file = (dir: string): string => path.join(dir, 'moved.log')

function take(r: MoveRecord, line: string): void {
  const [what, a, batch, origin] = line.split(' ')
  if (what === 'moved' && a?.length === 64 && batch && origin) {
    r.moved.add(a)
    const p = r.pending.get(batch) ?? { origin, versions: [] }
    p.versions.push(a)
    r.pending.set(batch, p)
  } else if (what === 'checked' && a) r.pending.delete(a)
  else if (what === 'lost' && a) r.moved.delete(a)
}

/** A line cut short by a crash says nothing; its entry is looked at again and found in place. */
export function readRecord(dir: string): MoveRecord {
  const r: MoveRecord = { moved: new Set(), pending: new Map() }
  let text = ''
  try { text = fs.readFileSync(file(dir), 'latin1') } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
  for (const line of text.split('\n')) take(r, line)
  return r
}

/** On the disk when it returns. */
export function addToRecord(dir: string, r: MoveRecord, lines: string[]): void {
  if (lines.length === 0) return
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const fd = fs.openSync(file(dir), 'a', 0o600)
  // Starts on a line of its own, whatever a crash left before it.
  try { fs.writeFileSync(fd, `\n${lines.join('\n')}\n`); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  for (const line of lines) take(r, line)
}
