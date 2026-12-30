/**
 * The one record of what was moved: `moved.log`, only ever added to, kept across exports and app
 * switches. A version (entries.ts) that is in it is never moved again, so words sent or cleared
 * since stay gone; one that is not in it is moved.
 *
 *   trying <version>                    written right before the write: the other app had it, and it may be here
 *   moved <address> <batch> <version>   written right after the write itself
 *   had <version>                       it was here before it was in any export: nothing is written for it
 *   lost <version>                      it is not in the store after all: it may move again
 *   checked <batch>                     a later start looked for the batch's mark in the store
 *
 * What a line is about comes last, so one cut short by a crash is no line of a real version.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface MoveRecord {
  moved: Set<string>
  /** Of the other app. A start that ended right after its writes says no more than this. */
  tried: Set<string>
  /** Was here, and is not: a power cut took it back. */
  lost: Set<string>
  /** The addresses anything was moved to. */
  origins: Set<string>
  /** Batches not seen on the disk yet: Chromium puts localStorage there some seconds late. */
  pending: Map<string, { origin: string; versions: string[] }>
}

const file = (dir: string): string => path.join(dir, 'moved.log')

function take(r: MoveRecord, line: string): void {
  const [what, a, batch, version] = line.split(' ')
  if (what === 'moved' && a && batch && version?.length === 64) {
    r.moved.add(version)
    r.origins.add(a)
    r.lost.delete(version)
    const p = r.pending.get(batch) ?? { origin: a, versions: [] }
    p.versions.push(version)
    r.pending.set(batch, p)
  } else if (what === 'had' && a?.length === 64) { r.moved.add(a); r.lost.delete(a) }
  else if (what === 'trying' && a?.length === 64) r.tried.add(a)
  else if (what === 'checked' && a) r.pending.delete(a)
  else if (what === 'lost' && a) { r.moved.delete(a); r.lost.add(a) }
}

/** How long the record is now: an export says so, for what it holds is what was true then (keep-words.ts). */
export const recordSize = (dir: string): number => { try { return fs.statSync(file(dir)).size } catch { return 0 } }

/** A line cut short says nothing; its entry is looked at again and found in place. `size`: as it was when it was that long. */
export function readRecord(dir: string, size?: number): MoveRecord {
  const r: MoveRecord = { moved: new Set(), tried: new Set(), lost: new Set(), origins: new Set(), pending: new Map() }
  let text = ''
  try { text = fs.readFileSync(file(dir), 'latin1') } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
  for (const line of text.slice(0, size).split('\n')) take(r, line)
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
