/**
 * The automatic takeover (docs/reference/leader-switch.md, "Automatic takeover"): the leader of a Walnut is gone, and
 * the machine that holds its standby copy takes the lead with that copy. Off unless `leader_switch.takeover.enabled`.
 *
 * Who decides: the witnesses. A takeover is a grant over the gone machine's record (runtime.ts wantFor, commit kind
 * 'takeover'), and a witness takes a grant only once the record it holds ran out on its own clock; a majority of the
 * fixed list must take it. So the old leader and its successor never act at once, whatever this module believes; what
 * this module adds is WHEN a standby asks (judgeTakeover):
 *   - a majority of the witnesses holds one record of another machine (never a handover: a switch is settling), and
 *     that record ran out at a majority (permit/takeover-rule.ts oldPermissionRanOut);
 *   - it has been so for `after_s` in a row, as this machine counts (takeover-watch.ts);
 *   - its standby copy is provably no further behind than `max_behind_s` (mayAskForTakeover, with the progress stamps
 *     of progress.ts); a person may take over past that by hand (`walnut leader takeover --accept-behind`).
 * Then the switch's own target job runs on this machine with a takeover ticket (target-job.ts): the promotion, the
 * trial, the commit (that grant), the service role, the real start. Its first step checks all of it again.
 *
 * Here: one read of the witnesses as a standby makes it (no leader link), the judgement (pure), the ticket.
 */
import path from 'node:path'
import { getVersion } from '../../version.js'
import { gatedVersion } from './flow.js'
import { mayAskForTakeover, oldPermissionRanOut } from '../permit/takeover-rule.js'
import { witnessHoldMs } from '../permit/rules.js'
import type { PermitRecord, PermitReply } from '../permit/types.js'
import { instanceIdAt } from '../../device-store.js'
import { openPermitClient, READ_WAIT_MS, readStanding, thisMachine, type ReadEnd } from './permit-ops.js'
import { permitWays, waysOf } from './witness-transport.js'
import { isRemoteWitness, machineById, type HomeSwitchConfig, type LeaderSwitchSettings, type MachinePlace } from './settings.js'
import type { ProgressStamp } from './progress.js'
import type { SwitchTicket } from './ticket.js'

/** What a takeover ticket (and the target job's state) carries beside a switch's. */
export interface TakeoverInfo {
  /** The gone machine's record the grant goes over. */
  record: number
  /** The gone machine. */
  from: string
  /** How far behind the copy may be, as the rule proved it (ms); absent when a person took over past the proof. */
  behindAtMostMs?: number
  /** The copy's batch and its moment (the old leader's clock) when the takeover began. */
  batch: number | null
  takenAt: string | null
  /** How long the old permission had stood run out, as this machine counted it, when the takeover began. */
  goneForMs: number
  /** Who began it: the standby's watch, or a person (`walnut leader takeover`). */
  by: 'watch' | 'cli'
  /** A person took over past the behind limit, or without a proof of it. */
  acceptedBehind?: true
  /** And from a leader whose record carries no stamp of its own, said gone for good (`--gone-for-good`). */
  acceptedNoStamp?: true
  /** When this machine wrote the ticket, on its own clock (the bound of takeoverTooLate). */
  begunAt?: string
}

export { TAKEOVER_ID_PREFIX } from './ticket.js'

export interface TakeoverReading {
  /** The record a majority holds; undefined: none has a majority among the answers. */
  standing: PermitRecord | null | undefined
  replies: PermitReply[]
  config: { list: string[]; joint: string[] | null; cfg: string }
  answered: number
  of: number
  /** How the read ended, and the wait it held (readStanding): a reading that says nothing of it is a test's own. */
  ended?: ReadEnd
}

/** How a takeover reads the witnesses (readForTakeover; tests pass their own). */
export type TakeoverRead = (s: LeaderSwitchSettings, me: string, walnutId?: string | null) => Promise<TakeoverReading>

/**
 * How long a takeover's read waits at most for the witnesses it has a way to. Past READ_WAIT_MS it asks again those
 * that have not answered, each on its next way (permit-ops.ts readStanding; witness-transport.ts turn), so a witness
 * whose first way is out of reach answers on its next: in the Mac shape the Mac reaches the dev box's witness only
 * through the companion's relay, its direct door being one nobody reaches (the switch's probe reads the same way,
 * witness-reach.ts). It ends once every witness it has a way to answered.
 */
export const TAKEOVER_READ_WAIT_MS = 5_000

/**
 * Reads of the witnesses as this machine reaches them with no leader link (read only: it proposes nothing), for the
 * Walnut `walnutId` (copyWalnutId: the copy's). A witness kept by a machine or behind a door files its records under the
 * Walnut's id; without one the read asks as this process's own home, which on a machine with no home of this Walnut
 * (the watch's usual place) is no home of it at all: its id would be minted there and no witness would know it.
 *
 * Its client stays open between reads while what it reads is the same (the witnesses, their keys and ways, this
 * machine, the Walnut): a way that answered a witness is asked first next time, and one that timed out (a door that
 * holds a connection, say, which a single read never waits out) is not asked first again. `close` ends it.
 */
export function keptTakeoverReader(): { readForTakeover: TakeoverRead; close(): void } {
  let kept: { key: string; h: ReturnType<typeof openPermitClient>; expected: number } | null = null
  let closed = false
  const drop = (): void => { kept?.h.client.stop('the takeover reader closed'); kept = null }
  // A read that began before close (a watch stopped mid-round) ends with its client closed; one after it reads once.
  const close = (): void => { closed = true; drop() }
  const readFor: TakeoverRead = async (settings, me, walnutId) => {
    const key = JSON.stringify([me, walnutId ?? null, settings.witnesses, settings.params, settings.relayCommit])
    if (kept?.key !== key) {
      drop()
      // The same ways a lead of this machine would take (the relay only with relay_commit), never a host link.
      const ways = permitWays(settings.relayCommit)
      const here = walnutId ? thisMachine(process.env, walnutId) : undefined
      const h = openPermitClient(`${me}-takeover-reader`, settings.witnesses, settings.params, undefined, { ways, ...(walnutId ? { walnutId, here } : {}) })
      // Wait for the witnesses it has a way to, never for one it has none to, counted as witness-reach.ts counts them:
      // ways a and b and the relay (a host link answers a reader only where a reach is registered, never in a watch).
      const machine = here ?? thisMachine(process.env)
      const expected = settings.witnesses.filter((p) => !isRemoteWitness(p) || waysOf(p, { here: machine, direct: () => {}, ways }).length > 0).length
      kept = { key, h, expected }
    }
    const mine = kept
    try {
      const r = await readStanding(mine.h, TAKEOVER_READ_WAIT_MS, mine.expected)
      const c = mine.h.client.config()
      return { standing: r.standing, replies: r.replies, config: { list: c.list, joint: c.joint, cfg: c.cfg }, answered: r.answered, of: mine.h.places.length, ended: r.ended }
    } finally {
      if (closed && kept === mine) drop()
    }
  }
  return { readForTakeover: readFor, close }
}

/** One read (keptTakeoverReader), its client closed after it. */
export async function readForTakeover(settings: LeaderSwitchSettings, me: string, walnutId?: string | null): Promise<TakeoverReading> {
  const once = keptTakeoverReader()
  try {
    return await once.readForTakeover(settings, me, walnutId)
  } finally {
    once.close()
  }
}

export type TakeoverVerdict =
  /** `gone`: the record of another machine ran out at a majority (the watch counts how long); `ok`: take over now. */
  | { ok: true; gone: true; record: PermitRecord; from: string; behindAtMostMs?: number; why: string }
  /**
   * `unread`: no record had a majority among the answers (a witness out of reach for a moment): read again.
   * `stoodDown`: the holder stood down from the takeover (stand-down.ts): it runs on with no permit, never taken over.
   */
  | { ok: false; gone: boolean; record?: PermitRecord; from?: string; unread?: true; stoodDown?: true; why: string }

/** The holder a record names (a release's writer gave it back, and still is the one to take over from). */
export function holderOf(r: PermitRecord): string {
  return r.kind === 'release' ? r.by : r.holder
}

/** The machine of the highest progress stamp any answer carries (a witness keeps the highest it ever took), or null. */
function stampedBy(replies: readonly PermitReply[]): string | null {
  let top: { seq: number; by?: string } | null = null
  for (const r of replies) for (const p of [r.progress, r.held?.progress]) if (p && (!top || p.seq > top.seq)) top = p
  return top?.by ?? null
}

/**
 * Whether this machine may take over now, by one reading (pure). `acceptBehind`: a person's takeover, which needs the
 * old permission run out at a majority and nothing about the copy.
 */
export function judgeTakeover(o: { reading: TakeoverReading; me: string; settings: LeaderSwitchSettings; maxBehindMs: number; copy: ProgressStamp | null; acceptBehind?: boolean; acceptNoStamp?: boolean }): TakeoverVerdict {
  const s = o.reading.standing
  if (s === undefined) return { ok: false, gone: false, unread: true, why: `no record has a majority among the witnesses that answered (${o.reading.answered} of ${o.reading.of})` }
  if (s === null) return { ok: false, gone: false, why: 'no machine ever held the write permission: there is no leader to take over from' }
  if (s.kind === 'handover') return { ok: false, gone: false, record: s, why: `the witnesses hold a handover from ${s.from} to ${s.to} (record ${s.number}): a switch is settling, never taken over` }
  const from = holderOf(s)
  if (from === o.me) return { ok: false, gone: false, record: s, from, why: `the witnesses name this machine (record ${s.number})` }
  // Its record carries no stamp of its own, but the witnesses took stamps of it before: it ran with the takeover and
  // stood down when the experiment went off there (stand-down.ts). It runs on with no permit: never taken over, nor
  // counted as gone. Said before whether its permission ran out: a witness kept by a service with the experiment off
  // answers only its record's machine (onlyFor), so in the Mac shape that count never reaches a majority after a
  // stand-down.
  if (s.progress?.by !== from && stampedBy(o.reading.replies) === from && !(o.acceptBehind && o.acceptNoStamp)) {
    return { ok: false, gone: false, stoodDown: true, record: s, from, why: `machine ${from} stood down from the automatic takeover (its record ${s.number} carries no progress stamp, its earlier ones did): the takeover is off there (the experiment switchable_leader, which then runs it with no permit, or leader_switch.takeover), so it is never taken over automatically; turn it on there again, switch by hand, or, if that machine is gone for good, \`walnut leader takeover --accept-behind --gone-for-good\` (never start Walnut on its home again)` }
  }
  const ran = oldPermissionRanOut({ list: o.reading.config.list, cfg: o.reading.config.cfg, joint: o.reading.config.joint, reads: o.reading.replies, me: o.me })
  if (!ran.ok) return { ok: false, gone: false, record: s, from, why: `machine ${from} still holds the write permission: ${ran.reason}` }
  // The gone record must carry its holder's own stamp: its process ran the takeover's machinery (the stamps, the
  // registered slots, the stand-down when it is back). A witness keeps the highest stamp it ever took, so without this
  // a stamp from an earlier run of the leader would "prove" a copy days old one lease behind. A person's takeover too:
  // a leader without that machinery would lead on when it comes back.
  if (s.progress?.by !== from && !(o.acceptBehind && o.acceptNoStamp)) {
    return { ok: false, gone: true, record: s, from, why: `machine ${from}'s record ${s.number} carries no progress stamp of its own: it did not run with leader_switch.takeover on, so neither how far behind the copy is nor that it stands down when it is back is proven; switch by hand once it is back, or, if it is gone for good, \`walnut leader takeover --accept-behind --gone-for-good\` (never start Walnut on its home again: it would not know it was taken over)` }
  }
  if (o.acceptBehind) return { ok: true, gone: true, record: s, from, why: `machine ${from}'s record ${s.number} ran out at a majority; taken over by hand, past the copy's proof` }
  const rule = mayAskForTakeover({
    list: o.reading.config.list, cfg: o.reading.config.cfg, joint: o.reading.config.joint, reads: o.reading.replies, me: o.me,
    standby: o.copy ? { seq: o.copy.seq, writtenAt: o.copy.writtenAt, writtenBy: o.copy.by } : { seq: 0 },
    params: o.settings.params, maxBehindMs: o.maxBehindMs,
  })
  if (!rule.ok) return { ok: false, gone: true, record: s, from, why: rule.reason }
  return { ok: true, gone: true, record: s, from, behindAtMostMs: rule.behindAtMostMs, why: `machine ${from}'s record ${s.number} ran out at a majority; the copy is at most ${Math.round(rule.behindAtMostMs / 1000)} s behind` }
}

/**
 * Read and judge until the takeover may go, or `waitMs` passed: a process that reads the witnesses for the first time
 * may still see the gone record live (a witness in a directory counts a record it loads as taken at that load, so a
 * fresh reader waits one hold, local-witnesses.ts). Only that verdict is read again (the record `record`, or any when
 * none is named, held at a majority and not run out yet), and a reading where no record had a majority (a witness out
 * of reach for a moment); any other answer, ok or not, returns at once.
 */
export async function judgeTakeoverWaiting(o: Omit<Parameters<typeof judgeTakeover>[0], 'reading'> & { record?: number; waitMs?: number; read?: TakeoverRead; walnutId?: string | null; copyNow?: () => ProgressStamp | null }): Promise<TakeoverVerdict> {
  const p = o.settings.params
  const until = Date.now() + (o.waitMs ?? Math.ceil(witnessHoldMs(p) / (1 - p.maxDriftRate)) + 2 * READ_WAIT_MS)
  // One client for the reads of this wait: a way out of reach is waited out once, and the next read asks the next way.
  const kept = o.read ? null : keptTakeoverReader()
  try {
    for (;;) {
      const v = judgeTakeover({ ...o, reading: await (o.read ?? kept!.readForTakeover)(o.settings, o.me, o.walnutId), copy: o.copyNow ? o.copyNow() : o.copy })
      const stillLive = !v.ok && !v.gone && !v.stoodDown && !!v.record && v.record.kind !== 'handover' && v.from !== o.me && (o.record === undefined || v.record.number === o.record)
      if (!(stillLive || (!v.ok && v.unread)) || Date.now() >= until) return v
      await new Promise((r) => setTimeout(r, Math.min(1_000, Math.max(100, Math.floor(p.renewEveryMs / 2)))))
    }
  } finally {
    kept?.close()
  }
}

/**
 * The ticket the target job of a takeover runs on, written by this machine for itself: the old machine is gone, so it
 * names what that machine's switch would have (its home, its standby folder, how the copy came: over a daemon link
 * when the copy's config has `standby.host`, and then the new leader's batches go back over it).
 */
export function takeoverTicket(o: { switchId: string; settings: LeaderSwitchSettings; copyConfig: HomeSwitchConfig; me: MachinePlace; info: TakeoverInfo; now?: number }): SwitchTicket & { takeover: TakeoverInfo } {
  const old = machineById(o.settings, o.info.from)
  if (!old) throw new Error(`machine ${o.info.from} is not in leader_switch.machines: there is no home to take over from`)
  const now = o.now ?? Date.now()
  const daemon = !!o.copyConfig.standbyHost
  return {
    v: 1, switchId: o.switchId, from: old.id, to: o.me.id, handover: o.info.record,
    sourceHome: old.home, targetHome: o.me.home, reverseStandbyDir: old.standbyDir,
    ...(daemon && old.hostKey ? { reverseStandbyHost: old.hostKey, ...((o.me.hostKey ?? o.copyConfig.standbyHost) ? { targetHostKey: o.me.hostKey ?? o.copyConfig.standbyHost } : {}) } : {}),
    ...(old.accountHome ? { sourceAccountHome: old.accountHome } : {}), ...(o.me.accountHome ? { targetAccountHome: o.me.accountHome } : {}),
    // The program that wrote the data cannot be asked: it is gone. This machine's own version stands for it.
    sourceVersion: gatedVersion(process.env, 'WALNUT_LEADER_SWITCH_FAKE_VERSION') || getVersion(),
    commitDeadline: new Date(now + o.settings.commitWindowMs).toISOString(), issuedAt: new Date(now).toISOString(),
    takeover: { ...o.info, begunAt: new Date(now).toISOString() },
  }
}

/** The copy the takeover promotes, where the standby folder keeps it. */
export const copyHomeOf = (standbyDir: string) => path.join(standbyDir, 'copy')

/** The Walnut id the standby folder's copy holds (the leader's), or null: what a takeover reads the witnesses as. */
export async function copyWalnutId(standbyDir: string): Promise<string | null> {
  return instanceIdAt(copyHomeOf(standbyDir)).catch(() => null)
}
