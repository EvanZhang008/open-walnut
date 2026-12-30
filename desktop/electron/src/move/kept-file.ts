/**
 * When `words-back/export.jsonl` is written and with what (no Electron: keep-words.ts asks the pages, and
 * tests/desktop/electron-both-ways-world.ts runs it under made-up histories).
 *
 * The file has the entries of every address a console of this app ran at, and its first line says of each what
 * they hash to and how long the record of what this app took in (record.ts) was as they were read. The two
 * belong together: entries older than the record beside them would read as sent. So an address that
 * cannot be read keeps its entries and its place in the record, and one that is as it was is still written again
 * once the record is longer: what came in since, and was sent before anyone looked, is only in there.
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
  /** The address of the console, written first; it has to answer. */
  here: string
  /** By itself, while the person works: only for words, and only where a console ran since. Else every address is asked. */
  calm: boolean
  /** Other addresses a console ran at since they were last read. One that is read is taken out. */
  left: Set<string>
  ask(origin: string, last: Address): Promise<Kept | null>
  /** Another save took this one's place: nothing more is written. */
  over?(): boolean
  failed?(err: Error): void
}

/** Whole and on the disk when it resolves. Null: nothing changed, and nothing was written. */
export async function keepFile(k: Keeping): Promise<{ entries: number; bytes: number } | null> {
  const file = exportFile(backFolder(k.userData))
  const addresses = addressesOf(file)
  for (const o of [k.here, ...k.left]) addresses[o] ??= {}
  const asked = new Set([k.here, ...(k.calm ? k.left : Object.keys(addresses))])
  let lines: Map<string, string[]> | null = null
  let wrote: { entries: number; bytes: number } | null = null
  for (const origin of asked) {
    const record = recordSize(folder(k.userData))
    const last = addresses[origin]!
    let kept: Kept | null = null
    try { kept = await k.ask(origin, last.record === record ? last : {}) } catch (err) {
      if (origin === k.here) throw err
      k.failed?.(err as Error)
    }
    if (k.over?.()) return wrote
    if (!kept) continue
    k.left.delete(origin)
    if (!kept.lines) continue
    if (!lines) {
      const others = Object.keys(addresses).filter((o) => o !== k.here && addresses[o]!.record !== undefined)
      lines = others.length > 0 ? linesOf(file) : new Map()
      // Not whole: every address is read again.
      if (!lines) { lines = new Map(); for (const o of others) { addresses[o] = {}; asked.add(o) } }
    }
    lines.set(origin, kept.lines)
    addresses[origin] = { words: kept.words, all: kept.all, record }
    const all = [...lines.values()].flat()
    const text = exportText({ from: 'chromium', addresses }, all)
    writePrivate(file, text)
    wrote = { entries: all.length, bytes: text.length }
  }
  return wrote
}
