/**
 * The old leader's tail after an automatic takeover (docs/reference/leader-switch.md, "When the old leader comes
 * back"): what its home wrote after the standby batch the new leader started from. Its home is kept as it was (the
 * takeover marker: it never leads again); here, on the old machine, its standby captures the tail once:
 *
 *   - which batch: the takeover's record and its batch list (`cache/leader-takeover/<id>/base.json.gz`, takeover-job.ts)
 *     ride the new leader's batches into this machine's standby copy, so the capture waits until they are there;
 *   - what changed: this home's leader files (the standby's own walk, scan.ts) against that list: added, changed (stat
 *     first, then the content's hash; a database by its stat and its -wal head, as a batch reads it), deleted;
 *   - a copy of each added or changed file (a database with its -wal), saved apart in this machine's standby folder,
 *     `switch/<id>.tail/files/`, up to TAIL_COPY_MAX_BYTES (past it the rest is listed, and the home still has them);
 *   - which outward sends this home saw end: the outcomes in its data (cache/leader-op-outcomes.json), the mail sends
 *     its mail rows say left (`mail:<key>` sent), and the sends it began after the batch and never saw end;
 *   - all of it in `switch/<id>.tail.json`, which the new leader reads over its copy link (takeover-settle.ts).
 * It reads the home and never writes it: a person compares, and nothing here is merged into the new leader's data,
 * which is newer. The new leader settles only the sends this proves, by their op ids.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { scanHome, sameStat } from '../../standby/scan.js'
import { databaseStat } from '../../standby/batch-run.js'
import { mailSendRows } from './flow.js'
import { readMayAct, readOpOutcomes } from './records.js'
import { readSwitchFile, switchFolder, writeSwitchFile } from './ticket.js'
import { readTakeoverBase, readTakeovers } from './takeover-job.js'
import { copyHomeOf } from './takeover.js'

/** How far before the copy's moment the tail looks for the old leader's sends (the witnesses' op retention). */
export const TAIL_OPS_BEFORE_MS = 3_600_000

/** The most bytes of the tail saved apart (the rest is listed: the home still holds it). */
export const TAIL_COPY_MAX_BYTES = 512 * 1024 * 1024

export const tailName = (id: string) => `${id}.tail.json`
export const tailCopyDir = (standbyDir: string, id: string) => path.join(switchFolder(standbyDir), `${id}.tail`, 'files')

export interface TailFile {
  p: string
  how: 'added' | 'changed' | 'deleted'
  size: number
  db?: 1
  /** Saved apart (its path under the tail's files folder); absent: past the cap, or deleted. */
  saved?: true
}

export interface TakeoverTail {
  v: 1
  id: string
  /** This machine (the old leader) and the one that took over. */
  from: string
  to: string
  record: number
  base: { batch: number; takenAt: string }
  capturedAt: string
  /** The home as it is kept here, and where its tail's copies are. */
  home: string
  savedIn: string
  files: TailFile[]
  /** Files listed but not saved apart (the cap): the home still holds them. */
  notSaved?: { files: number; bytes: number }
  /** Paths the walk could not read: not compared. */
  unreadable: string[]
  ops: {
    /** Op ids this home's data shows left (outcome file, mail rows): the new leader settles these. */
    sent: string[]
    /** Op ids the witnesses told this home surely did not leave. */
    notSent: string[]
    /** Sends this home began after the batch with no outcome in its data: unknown, listed, never sent again. */
    begun: string[]
  }
}

async function sha256(abs: string): Promise<string> {
  const h = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(abs)) h.update(chunk as Buffer)
  return h.digest('hex')
}

async function saveCopy(home: string, rel: string, to: string, db: boolean): Promise<number> {
  const dst = path.join(to, ...rel.split('/'))
  await fsp.mkdir(path.dirname(dst), { recursive: true, mode: 0o700 })
  let bytes = 0
  for (const side of db ? ['', '-wal'] : ['']) {
    const src = path.join(home, ...rel.split('/')) + side
    try {
      await fsp.copyFile(src, dst + side)
      bytes += (await fsp.stat(dst + side)).size
    } catch (err) {
      if (side && (err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw err
    }
  }
  return bytes
}

/** The tail of this home after takeover `id`'s batch, saved apart and listed. Reads the home only. */
export async function captureTail(o: { home: string; standbyDir: string; me: string; id: string; maxBytes?: number }): Promise<TakeoverTail | null> {
  const copy = copyHomeOf(o.standbyDir)
  const rec = readTakeovers(copy).find((r) => r.id === o.id)
  const base = rec ? readTakeoverBase(copy, o.id) : null
  if (!rec || !base || rec.from !== o.me) return null
  const max = o.maxBytes ?? TAIL_COPY_MAX_BYTES
  const scan = await scanHome(o.home)
  const was = new Map(base.files.map((f) => [f.p, f]))
  const files: TailFile[] = []
  for (const [p, e] of scan.files) {
    const b = was.get(p)
    const abs = path.join(o.home, ...p.split('/'))
    if (!b) { files.push({ p, how: 'added', size: e.st.s, ...(e.db ? { db: 1 as const } : {}) }); continue }
    const st = e.db ? await databaseStat(abs).catch(() => e.st) : e.st
    if (sameStat(b.src, st)) continue
    // A database is compared by its stat as a batch reads it (its content is a snapshot, not these bytes).
    if (!e.db && b.size === e.st.s && await sha256(abs).catch(() => '') === b.h) continue
    files.push({ p, how: 'changed', size: st.s, ...(e.db ? { db: 1 as const } : {}) })
  }
  const unreadable = new Set(scan.unreadable)
  for (const p of was.keys()) if (!scan.files.has(p) && !unreadable.has(p)) files.push({ p, how: 'deleted', size: was.get(p)!.size })
  files.sort((a, b) => (a.p < b.p ? -1 : 1))
  const savedIn = tailCopyDir(o.standbyDir, o.id)
  let bytes = 0
  const notSaved = { files: 0, bytes: 0 }
  for (const f of files) {
    if (f.how === 'deleted') continue
    if (bytes + f.size > max) { notSaved.files++; notSaved.bytes += f.size; continue }
    try {
      bytes += await saveCopy(o.home, f.p, savedIn, !!f.db)
      f.saved = true
    } catch { notSaved.files++; notSaved.bytes += f.size }
  }
  // Ops the old leader began from an hour before the copy (its door lines): a send begun before the copy may have ended
  // after it, unknown at the witnesses; one older than the witnesses keep a settled op is settled or kept unknown there.
  const since = Date.parse(base.takenAt) - TAIL_OPS_BEFORE_MS
  const after = new Set<string>()
  for (const l of readMayAct(o.home)) if (l.event === 'door' && l.why === 'send' && l.opId && l.t >= since) after.add(l.opId)
  const sent = new Set<string>()
  const notSent = new Set<string>()
  for (const [id, x] of readOpOutcomes(o.home)) if (after.has(id)) (x.state === 'sent' ? sent : x.state === 'not-sent' ? notSent : null)?.add(id)
  for (const r of mailSendRows(o.home, ['sent'])) if (after.has(`mail:${r.key}`)) { sent.add(`mail:${r.key}`); notSent.delete(`mail:${r.key}`) }
  const begun = [...after].filter((id) => !sent.has(id) && !notSent.has(id))
  const tail: TakeoverTail = {
    v: 1, id: o.id, from: o.me, to: rec.to, record: rec.record, base: { batch: base.batch, takenAt: base.takenAt },
    capturedAt: new Date().toISOString(), home: o.home, savedIn, files,
    ...(notSaved.files ? { notSaved } : {}), unreadable: [...unreadable].sort(),
    ops: { sent: [...sent].sort(), notSent: [...notSent].sort(), begun: begun.sort() },
  }
  writeSwitchFile(o.standbyDir, tailName(o.id), tail)
  return tail
}

/**
 * Every takeover from this machine whose record reached its standby copy and whose tail is not captured yet,
 * captured now (the standby's watch calls it each round). Only for a home a takeover marked.
 */
export async function captureTails(o: { home: string; standbyDir: string; me: string; log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void; /** False once the caller (the watch) stopped: no further record is captured. */ live?: () => boolean }): Promise<TakeoverTail[]> {
  const out: TakeoverTail[] = []
  for (const r of readTakeovers(copyHomeOf(o.standbyDir))) {
    if (o.live && !o.live()) break
    if (r.from !== o.me || readSwitchFile(o.standbyDir, tailName(r.id))) continue
    try {
      const t = await captureTail({ ...o, id: r.id })
      if (!t) continue
      out.push(t)
      o.log?.('warn', 'leader takeover: what this home wrote after the copy the new leader started from is saved apart', {
        id: r.id, leader: r.to, files: t.files.length, saved: t.files.filter((f) => f.saved).length, savedIn: t.savedIn,
        sent: t.ops.sent.length, begun: t.ops.begun.length,
      })
    } catch (err) {
      o.log?.('warn', 'leader takeover: the old home\'s tail could not be captured; tried again next round', { id: r.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}
