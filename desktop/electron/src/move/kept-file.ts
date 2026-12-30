/**
 * When `words-back/export.jsonl` is written and with what (no Electron: keep-words.ts asks the pages, and
 * tests/desktop/electron-both-ways-world.ts runs it under made-up histories).
 *
 * The file has the entries of every address a console of this app ran at, and its first line says of each what
 * they hash to and how long the record of what this app took in (record.ts) was as they were read. The two
 * belong together: entries older than the record beside them would read as sent. So an address that
 * cannot be read keeps its entries and its place in the record, and one that is as it was is still written again
 * once the record is longer: what came in since, and was sent before anyone looked, is only in there. A
 * database, or one entry of it, that cannot be read keeps what the last file had of it as well: that may be the only copy.
 */
import fs from 'node:fs'
import { backFolder, exportFile, exportText, folder, readExport, writePrivate, type Address } from './file'
import type { Kept } from './page'
import { recordSize } from './record'

/** What the last file says of each address, from its first line. */
export function addressesOf(file: string): Record<string, Address> {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const bytes = Buffer.alloc(65_536)
      const text = bytes.toString('latin1', 0, fs.readSync(fd, bytes, 0, bytes.length, 0))
      return (JSON.parse(text.slice(0, text.indexOf('\n'))) as { addresses?: Record<string, Address> }).addresses ?? {}
    } finally { fs.closeSync(fd) }
  } catch { return {} }
}

function linesOf(file: string): Map<string, string[]> | null {
  const out = new Map<string, string[]>()
  try {
    for (const l of readExport(file).lines) { const { at } = JSON.parse(l) as { at: string }; const its = out.get(at); if (its) its.push(l); else out.set(at, [l]) }
    return out
  } catch { return null }
}

export interface Keeping {
  userData: string
  /** The address of the console, asked first; null: no console ran since the start. */
  here: string | null
  /** By itself, while the person works: only for words, and only where a console ran since. Else every address is asked. */
  calm: boolean
  /** Other addresses a console ran at since they were last read. One that is read is taken out. */
  left: Set<string>
  /** More addresses to ask, of which the file may not know. */
  also?: string[]
  ask(origin: string, last: Address): Promise<Kept | null>
  /** Another save took this one's place: nothing more is written. */
  over?(): boolean
}
interface Outcome { wrote: { entries: number; bytes: number } | null; /** The addresses that did not answer, and why. */ unread: Array<[string, Error]> }

interface Row { kind: string; name?: string; store?: string; key?: unknown }
/** With what `last` has of all that `now` says could not be read. That it was not read stays in it: nothing missing there counts as gone. */
function withUnread(now: string[], last: string[]): string[] {
  const rows = now.map((l) => JSON.parse(l) as Row)
  const unread = rows.filter((l) => l.kind === 'unreadable')
  if (unread.length === 0) return now
  const place = (l: Row): string => JSON.stringify([l.kind, l.name, l.store, l.key])
  const have = new Set(rows.map((l) => (l.kind === 'database' ? place({ kind: l.kind, name: l.name }) : place(l))))
  return [...last.filter((text) => {
    const l = JSON.parse(text) as Row
    if (l.kind === 'database') return unread.some((u) => u.name === l.name) && !have.has(place({ kind: l.kind, name: l.name }))
    return l.kind === 'record' && !have.has(place(l)) && unread.some((u) => u.name === l.name && (u.key === undefined || (u.store === l.store && JSON.stringify(u.key) === JSON.stringify(l.key))))
  }), ...now]
}

/** Whole and on the disk when it resolves. `wrote` is null when nothing changed. */
export async function keepFile(k: Keeping): Promise<Outcome> {
  const file = exportFile(backFolder(k.userData))
  const addresses = addressesOf(file)
  const now = k.here === null ? [] : [k.here]
  for (const o of [...now, ...k.left, ...k.also ?? []]) addresses[o] ??= {}
  const asked = new Set([...now, ...(k.calm ? k.left : Object.keys(addresses))])
  let lines: Map<string, string[]> | null = null
  const out: Outcome = { wrote: null, unread: [] }
  for (const origin of asked) {
    const record = recordSize(folder(k.userData))
    const last = addresses[origin]!
    let kept: Kept | null = null
    try { kept = await k.ask(origin, last.record === record ? last : {}) } catch (err) { out.unread.push([origin, err as Error]) }
    if (k.over?.()) return out
    if (!kept) continue
    k.left.delete(origin)
    if (!kept.lines) continue
    if (!lines) {
      const read = Object.keys(addresses).filter((o) => addresses[o]!.record !== undefined)
      const need = read.some((o) => o !== origin) || kept.lines.some((l) => l.includes('"unreadable"'))
      lines = need && read.length > 0 ? linesOf(file) : new Map()
      // Not whole: every address is read again.
      if (!lines) { lines = new Map(); for (const o of read) if (o !== origin) { addresses[o] = {}; asked.delete(o); asked.add(o) } }
    }
    lines.set(origin, withUnread(kept.lines, lines.get(origin) ?? []))
    addresses[origin] = { words: kept.words, all: kept.all, record }
    const all = [...lines.values()].flat()
    const text = exportText({ from: 'chromium', addresses }, all)
    writePrivate(file, text)
    out.wrote = { entries: all.length, bytes: text.length }
  }
  return out
}
