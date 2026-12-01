/**
 * The solo send ledger's file (local-sends.ts): how it is read, kept and written, so that no damage to it ever
 * frees an op that was counted.
 *
 *   cache/solo-send-ledger.json        the ledger
 *   cache/solo-send-ledger.json.bak    the last good copy, kept before each write (a copy the writer knows it wrote whole; `.bak` is a name the home manifest already classes like its original)
 *   cache/solo-send-ledger.json.corrupt-<time>   a file that could not be read, moved aside for a look
 *
 * A file that is empty, does not parse, or has no op list is damage (the writer never makes one: a copy or a restore
 * cut short, a disk fault). It is read back in this order, and nothing is ever left free by it:
 *   1. the `.bak` copy, when that reads;
 *   2. every op id found in the raw text of the damaged file (and of a damaged `.bak`), each as `unknown`: never sent
 *      again, whatever state it had;
 *   3. nothing found at all: the ledger is `blocked`: every begin is refused until the person says they checked
 *      (resetSoloLedger), because an empty start would send everything it held again.
 * A file that cannot be read for any other reason (EACCES, EIO) is `blocked` too, and is not moved. An entry whose
 * state this version does not know (a newer version wrote it) is kept as `unknown`.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../../logging/index.js'

export type SoloOpState = 'sending' | 'sent' | 'not-sent' | 'unknown'

export interface SoloOp {
  id: string
  state: SoloOpState
  /** When it last changed (ISO). */
  at: string
  /** The plugin and the machine it sent from, for the words that tell the person (never needed to count). */
  plugin?: string
  host?: string
}

/** A person's "I checked, start again" on a blocked ledger, kept in the file. */
export interface SoloReset { by: string; at: string }

export interface SoloFile { version: 1; ops: SoloOp[]; resets?: SoloReset[] }

export type SoloLoad =
  | { kind: 'ok'; ops: SoloOp[]; resets: SoloReset[] }
  | { kind: 'recovered'; ops: SoloOp[]; resets: SoloReset[]; fromPrev: boolean; scraped: number; aside: string | null }
  | { kind: 'blocked'; why: string; resets: SoloReset[]; aside: string | null }

/** The ledger's file, in the leader's data (home-nested-entries.ts `cache.solo-send-ledger`). */
export function soloLedgerFile(home: string): string {
  return path.join(home, 'cache', 'solo-send-ledger.json')
}
const backupFile = (home: string): string => `${soloLedgerFile(home)}.bak`

const STATES: ReadonlySet<string> = new Set<SoloOpState>(['sending', 'sent', 'not-sent', 'unknown'])
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined)

/** One entry as far as it is understood: an id is always kept, a state this version does not know reads `unknown`. */
function entryOf(o: unknown, now: string): SoloOp | null {
  const e = o as Partial<SoloOp> | null
  if (!e || typeof e !== 'object' || !str(e.id)) return null
  return {
    id: e.id!,
    state: STATES.has(e.state as string) ? e.state as SoloOpState : 'unknown',
    at: str(e.at) ?? now,
    ...(str(e.plugin) ? { plugin: e.plugin } : {}),
    ...(str(e.host) ? { host: e.host } : {}),
  }
}

/** The ops of a file's text, or null when it is not a ledger (empty, torn, no op list). */
function parseLedger(text: string, now: string): { ops: SoloOp[]; resets: SoloReset[] } | null {
  if (!text.trim()) return null
  try {
    const f = JSON.parse(text) as Partial<SoloFile> | null
    if (!f || typeof f !== 'object' || !Array.isArray(f.ops)) return null
    const ops = f.ops.map((o) => entryOf(o, now)).filter((o): o is SoloOp => o !== null)
    const resets = Array.isArray(f.resets) ? f.resets.filter((r) => str(r?.by) && str(r?.at)).map((r) => ({ by: r.by, at: r.at })) : []
    return { ops, resets }
  } catch {
    return null
  }
}

/**
 * Every op id the raw text names: the `"id"` fields of the ledger's own shape, and any `plugin-backend:...` or `mail:...`
 * token (a text torn inside a field still names its ids). An id cut short by the tear is a prefix of its real one: it
 * cannot free that one, but it cannot block it either, so a torn last id is the one thing this cannot hold.
 */
export function scrapeOpIds(text: string): string[] {
  const ids = new Set<string>()
  for (const m of text.matchAll(/"id"\s*:\s*("(?:[^"\\\r\n]|\\.)*")/g)) {
    try { const id = JSON.parse(m[1]!) as unknown; if (str(id)) ids.add(id as string) } catch { /* a torn string */ }
  }
  for (const m of text.matchAll(/\b(?:plugin-backend|mail):[^\s"',\\\]}]+/g)) ids.add(m[0])
  return [...ids]
}

async function readText(file: string): Promise<{ text: string } | { missing: true } | { error: string }> {
  try {
    return { text: await fsp.readFile(file, 'utf8') }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' ? { missing: true } : { error: `${code ?? 'read error'}: ${(err as Error).message}` }
  }
}

/** Read the ledger as the rules at the top say. Never throws: what cannot be read is `blocked`. */
export async function loadSoloLedger(home: string, now = new Date().toISOString()): Promise<SoloLoad> {
  const file = soloLedgerFile(home)
  const cur = await readText(file)
  if ('error' in cur) return { kind: 'blocked', why: `its file cannot be read (${cur.error})`, resets: [], aside: null }
  if ('text' in cur) {
    const ok = parseLedger(cur.text, now)
    if (ok) return { kind: 'ok', ...ok }
  }
  const damagedText = 'text' in cur ? cur.text : ''
  // No file at all, and no copy beside it: a ledger nothing has been counted in.
  if ('missing' in cur && 'missing' in await readText(backupFile(home))) return { kind: 'ok', ops: [], resets: [] }
  // The current file is gone or damaged: the last good copy, then whatever the damaged text still names.
  let aside: string | null = null
  if ('text' in cur) {
    aside = `${file}.corrupt-${Date.now()}`
    try {
      await fsp.rename(file, aside)
      log.web.warn('solo send ledger: the file did not read, moved aside', { file: aside, empty: !cur.text.trim() })
    } catch (err) {
      return { kind: 'blocked', why: `its damaged file could not be moved aside (${(err as Error).message})`, resets: [], aside: null }
    }
  }
  const prevRead = await readText(backupFile(home))
  const prevText = 'text' in prevRead ? prevRead.text : ''
  const prev = prevText ? parseLedger(prevText, now) : null
  const ops = new Map<string, SoloOp>((prev?.ops ?? []).map((o) => [o.id, o]))
  let scraped = 0
  for (const id of [...scrapeOpIds(damagedText), ...(prev ? [] : scrapeOpIds(prevText))]) {
    if (ops.has(id)) continue
    ops.set(id, { id, state: 'unknown', at: now })
    scraped++
  }
  if (ops.size === 0) return { kind: 'blocked', why: 'its file was damaged and no op could be read from it or from the copy before it', resets: [], aside }
  return { kind: 'recovered', ops: [...ops.values()], resets: prev?.resets ?? [], fromPrev: !!prev, scraped, aside }
}

/**
 * Write the ledger durably (temp file, fsync, rename, directory fsync: utils/fs.ts), after keeping the file now on disk as
 * `.bak`. `diskGood`: this process knows that file reads whole (it read it, or wrote it), so a damaged one never replaces
 * the last good copy.
 */
export async function writeSoloLedger(home: string, file: SoloFile, diskGood: boolean): Promise<void> {
  const { writeJsonFile } = await import('../../../utils/fs.js')
  const target = soloLedgerFile(home)
  if (diskGood) {
    const tmp = `${backupFile(home)}.tmp`
    try {
      await fsp.copyFile(target, tmp)
      await fsp.rename(tmp, backupFile(home))
    } catch (err) {
      // No file yet (the first write) has nothing to keep; any other failure is said, and the write goes on: the file itself is what counts.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.web.warn('solo send ledger: the last good copy could not be kept', { error: (err as Error).message })
    }
  }
  await writeJsonFile(target, file, { durable: true, mode: 0o600 })
}
