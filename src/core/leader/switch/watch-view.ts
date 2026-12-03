/**
 * What Settings > Remote Hosts shows on a server where the leader is away (docs/reference/leader-switch-hosts.md, "On a
 * phone, with the leader away"): the cloud companion a phone reaches keeps a witness of this Walnut, and the standby
 * machines' automatic takeover watch leaves its verdict beside it (watch-note.ts). This reads those notes from this
 * machine's own state dir, read only, within READ_WAIT_MS: no link, no key, no config of the leader (a replica holds
 * none of `leader_switch`). Never trusted for who leads: the page says it as the watch's reading, with its time, and
 * says it cannot verify the leader when no note reads or the newest is stale.
 */
import fs from 'node:fs'
import path from 'node:path'
import { WITNESS_NOTES_FILE, WITNESS_RECORD_FILE } from '../../../lib/witness-record-files.js'
import { WATCH_NOTE_EVERY_MS } from './watch-note.js'
import { parseSwitchNote, WATCH_NOTE_ID, type SwitchNote } from './witness-wire.js'

/**
 * Past this age the newest note no longer counts as the watch's reading: two of its unchanged turns, a round of the
 * takeover-off watch (60 s), and two minutes for the two machines' clocks (the note's time is the standby's, the age is
 * counted on this machine's clock; WATCH_NOTE_AHEAD_MS below bounds the other way).
 */
export const WATCH_NOTE_STALE_MS = 2 * WATCH_NOTE_EVERY_MS + 60_000 + 2 * 60_000

/** How long the read may take before the page answers without it. */
const READ_WAIT_MS = 2_000

/**
 * The two machines' clocks may differ by this much (the stale bound allows it): a note dated further ahead of this
 * machine's clock is from a clock that is wrong, never fresh, and never the newest while a note on a right clock is there.
 */
export const WATCH_NOTE_AHEAD_MS = 2 * 60_000

/** The newest watch note of one standby machine, as this server read it. */
export interface AwayWatch {
  machine: string
  state: string
  at: number
  why?: string
  leader?: string
  gone?: boolean
  goneForMs?: number
  answered?: number
  of?: number
  needed?: number
}

/** What the page gets where the leader is away: the newest watch note, its age as stale or not, and whether this server keeps a witness at all. */
export interface AwayFacts {
  readAt: number
  /** This server keeps a witness of this Walnut (else no note can reach it). */
  keeps: boolean
  watch: AwayWatch | null
  stale: boolean
  /** Why nothing could be read (a timeout, a file that does not read), else absent. */
  unread?: string
}

function toAway(n: SwitchNote): AwayWatch | null {
  const at = Date.parse(n.at)
  if (!Number.isFinite(at)) return null
  const { switchId: _id, step, at: _at, ...rest } = n
  return { ...rest, state: step, at }
}

/** The witness dirs of one Walnut under `root` that hold a record (a dir with none was never set up, or was forgotten). */
async function keptWitnesses(root: string, walnutId: string): Promise<string[]> {
  const ids = await fs.promises.readdir(path.join(root, walnutId)).catch(() => [] as string[])
  const dirs = ids.filter((n) => !n.startsWith('.')).map((id) => path.join(root, walnutId, id))
  const held = await Promise.all(dirs.map((d) => fs.promises.stat(path.join(d, WITNESS_RECORD_FILE)).then(() => true, () => false)))
  return dirs.filter((_, i) => held[i])
}

/**
 * The newest watch note under `root` for the Walnut `walnutId`, and whether a witness of it is kept here. Null: the
 * Walnut whose witnesses this machine keeps, only when it keeps one Walnut's; of several, it cannot tell which is the
 * reader's and reads none (`walnuts` says how many), never another Walnut's note.
 */
export async function readWatchNotes(root: string, walnutId: string | null, now: number = Date.now()): Promise<{ keeps: boolean; watch: AwayWatch | null; walnuts?: number }> {
  let dirs: string[]
  if (walnutId) dirs = await keptWitnesses(root, walnutId)
  else {
    const ids = (await fs.promises.readdir(root).catch(() => [] as string[])).filter((n) => !n.startsWith('.'))
    const kept = (await Promise.all(ids.map((id) => keptWitnesses(root, id)))).filter((d) => d.length > 0)
    if (kept.length > 1) return { keeps: true, watch: null, walnuts: kept.length }
    dirs = kept[0] ?? []
  }
  // The newest on a clock within WATCH_NOTE_AHEAD_MS of this one; one dated further ahead only when there is no other.
  let newest: AwayWatch | null = null
  let ahead: AwayWatch | null = null
  for (const dir of dirs) {
    const raw = await fs.promises.readFile(path.join(dir, WITNESS_NOTES_FILE), 'utf8').catch(() => '')
    let notes: unknown[] = []
    try { notes = (JSON.parse(raw) as { notes?: unknown[] }).notes ?? [] } catch { /* none yet, or torn: none */ }
    for (const x of Array.isArray(notes) ? notes : []) {
      const n = parseSwitchNote(x)
      const a = n && n.switchId === WATCH_NOTE_ID ? toAway(n) : null
      if (!a) continue
      if (a.at - now > WATCH_NOTE_AHEAD_MS) { if (!ahead || a.at > ahead.at) ahead = a; continue }
      if (!newest || a.at > newest.at) newest = a
    }
  }
  return { keeps: dirs.length > 0, watch: newest ?? ahead }
}

/** The away facts of this server now: its witness root, its Walnut (null: any kept here), read within READ_WAIT_MS. */
export async function awayFacts(o: { root: string; walnutId: string | null; now?: () => number; read?: typeof readWatchNotes }): Promise<AwayFacts> {
  const now = o.now ?? Date.now
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), READ_WAIT_MS); timer.unref?.() })
  try {
    const got = await Promise.race([(o.read ?? readWatchNotes)(o.root, o.walnutId, now()).catch((err: unknown) => ({ failed: err instanceof Error ? err.message : String(err) })), late])
    const readAt = now()
    if (got === 'late') return { readAt, keeps: false, watch: null, stale: true, unread: `the witness notes here did not read within ${READ_WAIT_MS / 1000} s` }
    if ('failed' in got) return { readAt, keeps: false, watch: null, stale: true, unread: got.failed }
    if (got.walnuts) return { readAt, keeps: true, watch: null, stale: true, unread: `it keeps witnesses of ${got.walnuts} Walnuts and cannot tell which one is yours` }
    const w = got.watch
    return { readAt, keeps: got.keeps, watch: w, stale: !w || readAt - w.at > WATCH_NOTE_STALE_MS || w.at - readAt > WATCH_NOTE_AHEAD_MS }
  } finally { clearTimeout(timer) }
}
