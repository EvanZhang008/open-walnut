/**
 * The target job's steps that differ for an automatic takeover (target-job.ts runs the rest: the promotion, the trial,
 * the commit, the service role, the real start, the rollback):
 *
 *   - in place of the wait for the old leader's final mark (there is none: it is gone), everything the watch decided
 *     is checked again, now: the witnesses still hold the same record of the gone machine, run out at a majority, and
 *     the copy is still close enough (takeover.ts judgeTakeover); the copy verifies (a file changed in it is put back
 *     from its chunks, standby/verify.ts). Then its current batch is what becomes the home.
 *   - once the copy is the home, the takeover's record goes into it, leader data under `cache/leader-takeover/<id>/`:
 *     `takeover.json` (who, which record, which batch and its moment, how far behind it may be) and `base.json.gz`,
 *     the batch's file list. They ride the new leader's standby batches back to the old machine, whose standby finds
 *     there what its home wrote after that batch (takeover-tail.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { StandbyTarget, standbyStatus, verifyStandby } from '../../standby/index.js'
import { writeFence } from '../../standby/fence.js'
import { takeoverCarry } from './takeover-carry.js'
import { StepFailed, type TargetState } from './flow.js'
import { copyProgress } from './progress.js'
import { copyWalnutId, judgeTakeoverWaiting, type TakeoverRead } from './takeover.js'
import { writeDurableJson } from './records.js'
import { holderLeaseMs } from '../permit/rules.js'
import type { LeaderSwitchSettings } from './settings.js'

export const TAKEOVER_DIR_REL = 'cache/leader-takeover'

export interface TakeoverRecord {
  v: 1
  id: string
  from: string
  to: string
  /** The gone machine's record the grant went over, and the grant (once it stood). */
  record: number
  commit?: number
  /** The copy's batch that became the home, and its moment (the old leader's clock). */
  batch: number
  takenAt: string
  behindAtMostMs?: number
  acceptedBehind?: true
  acceptedNoStamp?: true
  goneForMs: number
  by: 'watch' | 'cli'
  promotedAt: string
  ledAt?: string
  /** The standby folder the takeover ran on (and fenced), on this machine: its carry's fence is dropped there. */
  standbyDir?: string
}

export function takeoverDir(home: string, id: string): string {
  return path.join(home, ...TAKEOVER_DIR_REL.split('/'), id)
}

/** Every takeover a home (or a standby copy of one) records, oldest first. */
export function readTakeovers(home: string): TakeoverRecord[] {
  const root = path.join(home, ...TAKEOVER_DIR_REL.split('/'))
  const out: TakeoverRecord[] = []
  for (const id of (() => { try { return fs.readdirSync(root) } catch { return [] as string[] } })()) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(root, id, 'takeover.json'), 'utf8')) as TakeoverRecord
      if (r?.v === 1 && r.id === id) out.push(r)
    } catch { /* not complete yet */ }
  }
  return out.sort((a, b) => a.promotedAt.localeCompare(b.promotedAt))
}

/** The batch list a takeover started from (`base.json.gz`), or null. */
export function readTakeoverBase(home: string, id: string): { batch: number; takenAt: string; files: Array<{ p: string; size: number; h: string; db?: 1; src: { s: number; m: number; c: number; i: number; w?: string } }> } | null {
  try {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(takeoverDir(home, id), 'base.json.gz'))).toString('utf8'))
  } catch { return null }
}

/**
 * The takeover's first step, checked again now (its watch decided a moment ago, or a person typed it): throws
 * StepFailed with the reason, which rolls the job back before anything changed. Returns the batch that becomes the home.
 */
export async function checkTakeoverAgain(o: { st: TargetState; settings: LeaderSwitchSettings; standbyDir: string; read?: TakeoverRead; waitMs?: number }): Promise<{ batch: number; takenAt: string; why: string }> {
  const t = o.st.takeover!
  // This job's own first read: the gone record may read live to it for one witness hold (judgeTakeoverWaiting).
  const v = await judgeTakeoverWaiting({ me: o.st.to, settings: o.settings, maxBehindMs: o.settings.takeover?.maxBehindMs ?? 0, copy: copyProgress(o.standbyDir), acceptBehind: !!t.acceptedBehind, acceptNoStamp: !!t.acceptedNoStamp, record: o.st.handover, walnutId: await copyWalnutId(o.standbyDir), ...(o.read ? { read: o.read } : {}), ...(o.waitMs !== undefined ? { waitMs: o.waitMs } : {}) })
  if (!v.ok) throw new StepFailed(`no takeover: ${v.why}`, 'not-now')
  if (v.record.number !== o.st.handover) throw new StepFailed(`no takeover: the witnesses hold record ${v.record.number} now, not record ${o.st.handover} that the takeover began on`, 'not-now')
  if (!o.settings.takeover && !t.acceptedBehind) throw new StepFailed('no takeover: leader_switch.takeover is off in the copy\'s config', 'not-now')
  // Final: past the witnesses' hour nothing gets better by waiting (checked again right before the commit).
  const late = takeoverTooLate(o.st, o.settings)
  if (late) throw new StepFailed(`no takeover: ${late}`)
  const verified = await verifyStandby(o.standbyDir)
  const st = await standbyStatus(o.standbyDir)
  if (st.batch === null || st.takenAt === null) throw new StepFailed(`no takeover: the standby copy ${o.standbyDir} holds no complete batch`, 'not-now')
  return { batch: st.batch, takenAt: st.takenAt, why: `${v.why}; copy batch ${st.batch} of ${st.takenAt}${verified.drift.length ? ` (${verified.drift.length} changed file(s) in it put back first)` : ''}` }
}

/** A takeover's commit window (target-job.ts): long, since takeoverTooLate bounds it. */
export const TAKEOVER_COMMIT_WINDOW_MS = 20 * 60_000
/** Kept from the witnesses' hour for the clocks and the commit itself. */
const TOO_LATE_MARGIN_MS = 5 * 60_000

/**
 * Why a takeover must not lead now, or null: the witnesses keep a settled op `opRetainMs` (an hour), and a routine slot
 * the old leader ran after the copy is set aside by the new leader only while they still hold it. Since the copy's
 * moment, at most: how far behind it was proven (behindAtMostMs), the lease, how long the record had been gone when
 * the ticket was written (goneForMs), and the time since then on this machine's clock (retries, resumes, a slow trial).
 * Past the hour less a margin a person decides (`walnut leader takeover --accept-behind`, which is told so). A person's
 * takeover past the proof has no bound to keep.
 */
export function takeoverTooLate(st: TargetState, settings: LeaderSwitchSettings, now = Date.now()): string | null {
  const t = st.takeover
  if (!t || t.acceptedBehind || !t.begunAt) return null
  const p = settings.params
  const since = (t.behindAtMostMs ?? 0) + holderLeaseMs(p) + t.goneForMs + Math.max(0, now - Date.parse(t.begunAt))
  const limit = p.opRetainMs * (1 - p.maxDriftRate) - TOO_LATE_MARGIN_MS
  if (since <= limit) return null
  return `the takeover would lead about ${Math.round(since / 60_000)} min after the copy's moment, past the ${Math.round(limit / 60_000)} min the witnesses keep a routine slot the old leader ran: a slot could run twice; a person decides (walnut leader takeover --accept-behind)`
}

/**
 * A takeover's promotion of the copy (fence.ts): the old leader is not cooperative (one started again after a crash,
 * a batch in flight from before its lease ran out, an older build), so no batch commits into the copy from here on,
 * and the promotion holds the target's lock: one already committing ends first, and the batch promoted is the one the
 * state names (a batch that committed since the check: the copy is that one now, only fresher).
 */
export async function promoteFenced<T>(o: { st: TargetState; standbyDir: string; save: () => void }, promote: () => Promise<T>): Promise<T> {
  writeFence(o.standbyDir, { id: o.st.id, from: o.st.from, why: 'automatic takeover' })
  // The sessions in the data home come with the carry as it stands behind the fence (takeover-carry.ts).
  const carry = await takeoverCarry(o.standbyDir, o.st)
  if (carry && !o.st.carry) { o.st.carry = carry; o.save() }
  const target = new StandbyTarget(o.standbyDir)
  return target.locked(async () => {
    const at = (await target.state()).current
    if (at && at.batch !== o.st.finalBatch) {
      o.st.finalBatch = at.batch
      if (o.st.takeover) Object.assign(o.st.takeover, { batch: at.batch, takenAt: at.takenAt })
      o.save()
    }
    return promote()
  })
}

/** The takeover's record (and, once, the batch list it started from) in the new home. Durable when it returns. */
export async function recordTakeover(o: { home: string; st: TargetState; standbyDir: string; led?: { commit: number } }): Promise<void> {
  const t = o.st.takeover!
  const dir = takeoverDir(o.home, o.st.id)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const base = path.join(dir, 'base.json.gz')
  if (!fs.existsSync(base)) {
    const { state, files } = await new StandbyTarget(o.standbyDir).current()
    const body = JSON.stringify({ batch: state.current?.batch ?? null, takenAt: state.current?.takenAt ?? null, files: files.map((f) => ({ p: f.p, size: f.size, h: f.h, ...(f.db ? { db: 1 } : {}), src: f.src })) })
    const tmp = `${base}.${process.pid}.tmp`
    fs.writeFileSync(tmp, zlib.gzipSync(body), { mode: 0o600 })
    const fd = fs.openSync(tmp, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, base)
  }
  const file = path.join(dir, 'takeover.json')
  const had = (() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as TakeoverRecord } catch { return null } })()
  const r: TakeoverRecord = {
    v: 1, id: o.st.id, from: o.st.from, to: o.st.to, record: o.st.handover,
    batch: o.st.finalBatch ?? t.batch ?? 0, takenAt: t.takenAt ?? '',
    ...(t.behindAtMostMs !== undefined ? { behindAtMostMs: t.behindAtMostMs } : {}), ...(t.acceptedBehind ? { acceptedBehind: true as const } : {}), ...(t.acceptedNoStamp ? { acceptedNoStamp: true as const } : {}),
    goneForMs: t.goneForMs, by: t.by, promotedAt: had?.promotedAt ?? new Date().toISOString(), standbyDir: path.resolve(o.standbyDir),
    ...(o.led ? { commit: o.led.commit, ledAt: new Date().toISOString() } : had?.commit ? { commit: had.commit, ledAt: had.ledAt } : {}),
  }
  writeDurableJson(file, r)
}
