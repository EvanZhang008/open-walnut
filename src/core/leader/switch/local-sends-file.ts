/**
 * The solo send ledger's file (local-sends.ts): how it is read, kept and written, so that no damage to it ever
 * frees an op that was counted.
 *
 *   cache/solo-send-ledger.json        the ledger
 *   cache/solo-send-ledger.json.bak    the same content, written right after the ledger each time: at any moment one of the two is whole and current
 *   cache/solo-send-ledger.json.corrupt-<time>   a copy of a file that could not be read, kept for a look (the damaged file itself stays where it is)
 *   cache/solo-send-ledger.json[.bak].adopted-<time>   the ledger and its copy after the leader switch took every op of it into its witnesses' record (solo-adopt.ts)
 *
 * A file that is empty, does not parse, or has no op list is damage (the writer never makes one: a copy or a restore
 * cut short, a disk fault). It is read back in this order, and nothing is ever left free by it:
 *   1. the `.bak` copy, when that reads;
 *   2. every op id found in the raw text of the damaged file (and of a damaged `.bak`), each as `unknown`: never sent
 *      again, whatever state it had;
 *   3. nothing found at all: the ledger is `blocked` (kind `damaged`): every counted begin is refused until the person
 *      says they checked, because an empty start would send everything it held again. The damaged file stays where it
 *      is, so every start reads it as damaged again until then.
 * A file that cannot be read for any other reason (EACCES, EIO, EMFILE: a passing trouble) is `blocked` with kind
 * `error`: it is not damage, nothing is moved, and the next ask reads it again (never kept as the answer). An entry
 * whose state this version does not know (a newer version wrote it) is kept as `unknown`.
 */
import { constants } from 'node:fs'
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

/** A reset asked while the file cannot be read at all just now: nothing is changed, the person tries again. */
export class SoloLedgerUnreadable extends Error {
  readonly status = 409
  readonly code = 'send_ledger_unreadable'
  constructor(why: string) { super(`the send ledger cannot be read just now (${why}): nothing was changed, try again in a moment`) }
}

export interface SoloFile { version: 1; ops: SoloOp[]; resets?: SoloReset[] }

export type SoloLoad =
  | { kind: 'ok'; ops: SoloOp[]; resets: SoloReset[] }
  | { kind: 'recovered'; ops: SoloOp[]; resets: SoloReset[]; fromPrev: boolean; scraped: number; aside: string | null }
  /** `damaged`: nothing can be read from it (the person checks, then starts again); `error`: it could not be read now (read again next time). */
  | { kind: 'blocked'; why: string; resets: SoloReset[]; aside: string | null; cause: 'damaged' | 'error' }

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

/** Whether the ledger or its last good copy exists at all (the leader switch's takeover looks only then). */
export async function soloLedgerExists(home: string): Promise<boolean> {
  const exists = (f: string) => fsp.access(f).then(() => true, (err: NodeJS.ErrnoException) => err.code !== 'ENOENT')
  return (await exists(soloLedgerFile(home))) || (await exists(backupFile(home)))
}

/** A copy of a damaged file beside it, once (named by the damaged file's own time): the file itself is never moved, so every start reads it as damaged again. */
async function copyAside(file: string): Promise<string | null> {
  try {
    const aside = `${file}.corrupt-${Math.floor((await fsp.stat(file)).mtimeMs)}`
    await fsp.copyFile(file, aside, constants.COPYFILE_EXCL).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err })
    return aside
  } catch (err) {
    log.web.warn('solo send ledger: a copy of the damaged file could not be kept', { error: (err as Error).message })
    return null
  }
}

/**
 * Read the ledger as the rules at the top say. Never throws: what cannot be read is `blocked`. `readOnly`: nothing is
 * written or copied (the leader switch's takeover reads the file only: solo-adopt.ts).
 */
export async function loadSoloLedger(home: string, now = new Date().toISOString(), o: { readOnly?: boolean } = {}): Promise<SoloLoad> {
  const file = soloLedgerFile(home)
  const cur = await readText(file)
  if ('error' in cur) return { kind: 'blocked', why: `its file cannot be read (${cur.error})`, resets: [], aside: null, cause: 'error' }
  if ('text' in cur) {
    const ok = parseLedger(cur.text, now)
    if (ok) return { kind: 'ok', ...ok }
  }
  const damagedText = 'text' in cur ? cur.text : ''
  const prevRead = await readText(backupFile(home))
  // No file at all, and no copy beside it: a ledger nothing has been counted in.
  if ('missing' in cur && 'missing' in prevRead) return { kind: 'ok', ops: [], resets: [] }
  if ('error' in prevRead) return { kind: 'blocked', why: `its last good copy cannot be read (${prevRead.error})`, resets: [], aside: null, cause: 'error' }
  // The current file is gone or damaged: the last good copy, then whatever the damaged text still names.
  const aside = 'text' in cur && !o.readOnly ? await copyAside(file) : null
  if ('text' in cur) log.web.warn('solo send ledger: the file did not read', { empty: !cur.text.trim(), copy: aside })
  const prevText = 'text' in prevRead ? prevRead.text : ''
  const prev = prevText ? parseLedger(prevText, now) : null
  const ops = new Map<string, SoloOp>((prev?.ops ?? []).map((o2) => [o2.id, o2]))
  let scraped = 0
  for (const id of [...scrapeOpIds(damagedText), ...(prev ? [] : scrapeOpIds(prevText))]) {
    if (ops.has(id)) continue
    ops.set(id, { id, state: 'unknown', at: now })
    scraped++
  }
  if (ops.size === 0) return { kind: 'blocked', why: 'its file was damaged and no op could be read from it or from the copy before it', resets: [], aside, cause: 'damaged' }
  return { kind: 'recovered', ops: [...ops.values()], resets: prev?.resets ?? [], fromPrev: !!prev, scraped, aside }
}

/**
 * Write the ledger durably (temp file, fsync, rename, directory fsync: utils/fs.ts), then its last good copy with the same
 * content: at any moment one of the two files is whole and current (a copy made before the write would be one change behind,
 * which is the begin of the send in flight).
 */
export async function writeSoloLedger(home: string, file: SoloFile): Promise<void> {
  const { writeJsonFile } = await import('../../../utils/fs.js')
  await writeJsonFile(soloLedgerFile(home), file, { durable: true, mode: 0o600 })
  await writeJsonFile(backupFile(home), file, { durable: true, mode: 0o600 })
}

/**
 * The leader switch took every op of the ledger into its witnesses' record: the ledger and its copy are renamed to
 * `.adopted-<time>`, so no later start registers them again (they stay for a look; the data's outcomes and the record hold
 * what they said). A rename that fails leaves them (the copy is renamed first, so only the main file ever stays alone), and the next start takes the same ops in again, harmlessly.
 */
export async function retireSoloLedger(home: string, at = Date.now()): Promise<void> {
  // The copy goes first: a failure between the two leaves the main file alone (a plain ledger, read as ok and taken in again),
  // never the copy alone, which the next start would read as a damaged ledger it recovered.
  for (const f of [backupFile(home), soloLedgerFile(home)]) {
    try {
      await fsp.rename(f, `${f}.adopted-${at}`)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      log.web.warn('solo send ledger: the adopted ledger could not be set aside', { file: f, error: (err as Error).message })
      return
    }
  }
}
