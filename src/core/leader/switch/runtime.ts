/**
 * The leader server's side of the write permission (experiment `switchable_leader` with a
 * `leader_switch` section; docs/reference/leader-switch.md "Role at boot").
 *
 * The witnesses take a renew, a handover or a cancel only from the process (incarnation) that
 * wrote the record they hold, so every record of a switch is written by a server, never by the
 * switch command: the old leader's server writes the handover and the cancel (asked through
 * POST /api/leader/handover and /cancel), the new leader's server writes the commit (its renew on
 * top of the handover) when the switch starts it with WALNUT_LEADER_SWITCH_COMMIT=<handover number>.
 *
 * At boot it decides whether this server may lead:
 *   - the home's marker says it was (or is being) handed over: refuse, online or not;
 *   - another server of this machine holds the instance lock: refuse;
 *   - a majority of the witnesses names another machine, or a handover to this machine that
 *     the switch did not ask it to commit: refuse;
 *   - its own live record (this process's), or none at all (the very first leader): lead;
 *   - a record an earlier process of this machine wrote (a restart, or a handover this machine
 *     wrote before a switch rolled back after its server stopped): wait with every outward door
 *     closed until that record runs out at the witnesses, then grant itself and lead;
 *   - no majority answers: the same wait. Such a home was never handed over (the marker is
 *     written before any handover record), so its data is the newest there is; refusing would
 *     only take Walnut down whenever two witnesses are unreachable.
 * A trial server (the switch's test start of the new leader, WALNUT_LEADER_TRIAL=1) never asks
 * for the permission and takes no instance lock: every door stays closed.
 * A refusal that names the machine that leads now (`leader`) makes the server a standby
 * (handed-over.ts) instead of an exit.
 *
 * While it leads it renews every `renewEveryMs`; an answer that names another holder ends its
 * permission at once (the client drops the lease). A lease that ran out without a renew
 * standing goes back to waiting (doors closed) and asks again.
 */
import fs from 'node:fs'
import path from 'node:path'
import { appendMayAct, markerRefusal, noteLedRun, readLedRuns, readMarker, readOpOutcomes, recordOpOutcomes, summarize, writeUnresolvedOps } from './records.js'
import { changeListAndWait, openPermitClient, proposeAndWait, readStanding, PROPOSE_WAIT_MS, READ_WAIT_MS, type PermitHandle } from './permit-ops.js'
import { sightingsOf, type WitnessSighting } from './witness-setup.js'
import { permitWays } from './witness-transport.js'
import { DEFERRED_DOOR_WORK_FILE, notifyOutwardDoorsOpened, setOutwardDoorChecker, setOutwardSender, type OutwardDoorKind } from './doors.js'
import type { LeaderSwitchSettings, WitnessPlace } from './settings.js'
import { majorityOf, type PermitParams, type PermitRecord, type PermitReply } from '../permit/types.js'
import { PermitNotHeld } from '../permit/client.js'
import { generationToJoin } from '../permit/store.js'
import { witnessHoldMs } from '../permit/rules.js'
import { acquireInstanceLock, type InstanceLock } from '../permit/instance-lock.js'
import type { PermitClient } from '../permit/client.js'
import type { OpEntry } from '../permit/types.js'
import type { OpStatus } from '../permit/ops.js'
import type { PermitProgress } from '../permit/types.js'
import { progressKeeper, type ProgressKeeper } from './progress.js'

export type BootDecision =
  | { kind: 'lead'; record: PermitRecord }
  | { kind: 'trial' }
  | { kind: 'waiting'; why: string }
  /** `leader`: another machine leads now (the server then runs as a standby, handed-over.ts). */
  | { kind: 'refuse'; why: string; leader?: string; record?: PermitRecord }

export type RuntimeState = 'leading' | 'trial' | 'waiting' | 'handing-over' | 'handed-over' | 'lost' | 'stopped'

export interface PermitRuntime {
  decision: BootDecision
  mayAct(): boolean
  /** What Settings and the switch read: the state, the record held, the time left. */
  status(): { state: RuntimeState; mayAct: boolean; remainingMs: number; record: ReturnType<typeof summarize>; why?: string; handover?: number; lostTo?: string; renewRtt?: ReturnType<PermitClient['renewTimings']> }
  /**
   * The witnesses' record as THIS process reads it over its own links (read only, proposes nothing):
   * the one way a command reads remote witnesses (witness-reader.ts). `standing` is the record a majority
   * holds (null: none ever), `agreed` false when no record has a majority among the answers.
   */
  /**
   * `waitMs`: how long to wait for the witnesses that have not answered (the read ends once each answered or said it holds
   * nothing). `leading`: whether this process led when the read ended. `behind`, only then: the witnesses that answered
   * holding no record of this process (one that missed its records while out of reach, and keeps an older record until
   * it runs out there). The permission stands on the others; a switch started now would stand on them alone
   * (source-job.ts preflight waits for them). The read takes its turn with the permission's own steps (`serial`): the
   * client's reads table is one, and a read begun beside a renew's would clear the answers that renew counts on.
   */
  readWitnesses(waitMs?: number): Promise<{ standing: PermitRecord | null; agreed: boolean; answered: number; of: number; sightings: WitnessSighting[]; leading: boolean; behind?: string[] }>
  /** New ways to the same fixed list (keys `walnut leader witnesses init` minted): false when the list itself differs. */
  setWitnessPlaces(places: WitnessPlace[]): boolean
  /** Whether this server has held the permission at least once (its daemon links may open from then on). */
  hasLed(): boolean
  /** The witness list the permission runs on now (it differs from the config's only in the middle of adding a witness). */
  witnessList(): string[]
  /** Change that list as the holder (both steps), only while leading: how a missing witness is added back (witness-setup.ts). */
  changeWitnessList(next: string[]): Promise<{ ok: true } | { ok: false; why: string }>
  /** The generation a joining witness starts from, read from the witnesses now (permit/store.ts generationToJoin). */
  joinGeneration(): Promise<number | null>
  /** The switch's handover, written by this process (the only one the witnesses take it from). */
  handover(to: string): Promise<{ ok: boolean; record?: PermitRecord; why?: string }>
  /** Take back a handover this process wrote (the switch rolled back while this server runs). */
  cancel(): Promise<{ ok: boolean; why?: string; standing?: ReturnType<typeof summarize> }>
  /**
   * Before an outward send (docs/reference/leader-write-permission.md "Outward sends"): the op
   * id registered with a majority of the witnesses, then marked begun by this process. Throws
   * PermitNotHeld when it may not go out: no permission, an id an earlier holder registered
   * (outcome unknown: never sent again), one the data or the witnesses know as sent.
   */
  beginSend(kind: OutwardDoorKind, opId: string, meta?: { pluginId?: string; host?: string }): Promise<void>
  /** After the send: 'sent', 'not-sent' (surely never left), or 'unknown' (left as it is, listed). */
  reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown'): void
  /**
   * An op an earlier holder registered and never reported ('unknown'), settled by what that holder's own data shows
   * (an automatic takeover's tail, takeover-tail.ts): the outcome rides the next renew. False, and nothing changes,
   * for an op in any other state: never an outcome over one the witnesses or this process know.
   */
  settleUnknownOp(opId: string, sent: boolean): boolean
  /** The person checked a solo send ledger this runtime could not read back (local-sends.ts): counted begins pass again ('kept': what the file held stands, 'cleared': it was damaged to the end). 'none' when it was not blocked. */
  resetSoloLedger(by: string): Promise<'kept' | 'cleared' | 'none'>
  /**
   * Where one op stands now, read only: its outcome in the data first, then what the witnesses and this process know
   * ('free' never registered, 'pending', 'registered' not begun, 'sending' begun with no report, 'sent', 'not-sent',
   * 'unknown'). A host replica that lost a begin's answer asks it before it sends again (backend-leader-sends.ts).
   */
  sendStatus(opId: string): OpStatus
  /**
   * A planned stop: the doors close at once, then the permission goes back to the witnesses
   * (a release, at most RELEASE_CAP_MS) so the next process of this machine holds at once.
   * Resolves when that is done or the cap passed; a crash skips it and the next one waits.
   */
  stop(): Promise<void>
  /**
   * The automatic takeover turned off here (the experiment off): from now on no record of this process carries a
   * progress stamp, and this resolves once a majority of the witnesses took one of this machine's records with none
   * (takeover.ts judgeTakeover: a standby never takes over from it). The doors stay as the permit has them meanwhile:
   * open while this process leads, closed while it waits for the witnesses. `superseded`: another machine took the
   * lead first (onSuperseded was told). Called again, the same answer.
   */
  standDown(): Promise<StandDownResult>
  /** The witnesses that answer this process but refuse it by the experiment-off rule (permit/client.ts holderOnlyRefusals). */
  holderOnlyRefusals(): Array<{ witness: string; onlyFor: string[] }>
}

export type StandDownResult = { ok: true; record: number } | { ok: false; why: string; superseded?: true }

/** How long a planned stop waits for its release to stand; past it the next process waits as after a crash. */
export const RELEASE_CAP_MS = 3_000

/**
 * How long a stop waits for its requests to a witness of this machine to end (a serve waits at most 2 s for a lock), and
 * never past RELEASE_CAP_MS from the stop's start: the release and this wait share that cap.
 */
export const STOP_SETTLE_CAP_MS = 2_500

/** The longest pause between two rounds of a runtime that does not lead (shorter with a short renewEveryMs). */
export const WAITING_ROUND_MS = 5_000
const waitingRoundMs = (p: PermitParams) => Math.min(WAITING_ROUND_MS, p.renewEveryMs)

/**
 * How long, at most, a runtime that waits for the permission takes to hold it once it may: every record a majority
 * of the witnesses it reaches holds for another process (an earlier process of this machine included, its handover
 * too) ran out there, and every answer leaves the permission to this machine (wantFor, splitOwnRecords). Counted from
 * a round as it really runs (acquire), each read waiting READ_WAIT_MS for a witness that never answers and each
 * proposal PROPOSE_WAIT_MS when one witness refuses and another never answers: the proposal wait of the round under
 * way (its grant left just before), the pause, the first read, a renew when it decides one (its read and its wait),
 * the back-off (backoffMaxMs at most), the read again, and the grant's own read. That grant is taken at once (rules.ts
 * judge: a witness that holds a live record of this very process takes it as it takes a renew). With the defaults:
 * 3 + 5 + 4 x 1.5 + 3 + 30 + 3 (allowance for the grant's answers) = 50 s.
 */
export function retakeWithinMs(p: PermitParams): number {
  return waitingRoundMs(p) + 4 * READ_WAIT_MS + 3 * PROPOSE_WAIT_MS + p.backoffMaxMs
}

/**
 * How long, at most, a restarted server of the machine that held the permission takes to hold it again from its boot
 * (its first read of the witnesses, before it listens), when what they hold is only its machine's (its handover after
 * a switch that rolled back once its server stopped, or an earlier process's record), a majority of them answers, and
 * nobody else asks: every such record runs out within one witness hold of that read (a witness it keeps itself counts
 * the record from this server's first read; one elsewhere took it before), the hold measured on witness clocks that
 * may run slow by maxDriftRate; then retakeWithinMs. With the defaults: 63.3 + 50 = 113.3 s.
 */
export function retakeAfterRestartMs(p: PermitParams): number {
  return Math.ceil(witnessHoldMs(p) / (1 - p.maxDriftRate)) + retakeWithinMs(p)
}

export interface RuntimeOptions {
  home: string
  holderId: string
  settings: LeaderSwitchSettings
  trial: boolean
  /** The instance lock of this machine (one leader process per machine id); none in tests that run one. */
  lockPath?: string
  /** The switch asks this server to commit: the number of the handover to it that it may renew on. */
  commitHandover?: number
  /**
   * 'takeover': `commitHandover` is the number of another machine's record this server takes over by a grant (an automatic
   * takeover, takeover-job.ts): the witnesses take that grant only where the record ran out. 'forward': a switch's commit
   * that its job could not read, started again by `--resume` after the final mark (target-job.ts): on the handover
   * `commitHandover` as a commit, and over a split of the witnesses whose every record is this switch's handover, this
   * machine's own, or below the handover (splitOwnRecords `forwardOver`). Default 'handover'.
   */
  commitKind?: 'handover' | 'takeover' | 'forward'
  /**
   * The witnesses name another machine while this server's home is the data home (it led here, or it waited to lead
   * here): an automatic takeover superseded it. Called once, never for a switch's trial or commit start. boot.ts marks
   * the home and the server restarts as the standby (server.ts).
   */
  /** `record`: the standing record that named the other machine. */
  onSuperseded?: (o: { leader: string; why: string; record?: number }) => void
  /** Wall-clock ms: after it the handover is no longer renewed on (the commit window ended; the old leader takes it back). */
  commitUntil?: number
  /** Tests: how remote witnesses are reached (witness-transport.ts), in place of the host links. */
  net?: Partial<import('./witness-transport.js').WitnessTransportOptions>
  /**
   * Once, the first time this process leads (at boot, or later from waiting): what a switch left
   * behind is taken back then (boot.ts). Called on a later tick, never awaited, never twice.
   */
  onFirstLead?: () => void
  log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
  /** Where a witness that takes none of this leader's renewals is told (default: Walnut Health, home-busy-health.ts). */
  witnessHealth?: WitnessHealth
  /** Standing down from the start (boot.ts, the experiment off on a home that ran the takeover): no record is stamped. */
  standDown?: boolean
}

/**
 * A witness that took none of the leader's renewals for a lease (`behind`); the same one taking them again, or gone from
 * the list (`back`); and, at every lead of this process, every such item still open (`stale`: one left by an earlier
 * process of this home, by the old leader whose home this is a copy of (the items are lead data and travel with the
 * home), or by this process before it stopped leading). A server that stops leading writes nothing for them: a
 * handed-over home stays as it was.
 */
export interface WitnessHealth {
  behind(witness: string, forMs: number, why: string): void
  back(witness: string): void
  stale(): void
}

const healthOfWitnesses: WitnessHealth = {
  behind: (witness, forMs, why) => { void import('../home-busy-health.js').then((m) => m.noteWitnessBehind(witness, forMs, why)).catch(() => {}) },
  back: (witness) => { void import('../home-busy-health.js').then((m) => m.noteWitnessBack(witness)).catch(() => {}) },
  stale: () => { void import('../home-busy-health.js').then((m) => m.recoverStaleWitnessItems()).catch(() => {}) },
}

/**
 * How long a witness may take none of the leader's renewals before the leader says so: a lease (validMs), counted on
 * the clock from the first renewal it missed (not in rounds: a renew that did not stand is tried again 1.5 s later),
 * so a witness that misses a round or two (a slow link, a restart) is never reported.
 */
export const lagWindowMsOf = (p: PermitParams): number => p.validMs

type Want = 'renew' | 'grant' | 'none'

/**
 * What this process should send, given what a majority holds. `refuse` marks an answer that
 * will not change by waiting (another machine leads, or a switch to here nobody committed).
 */
/** Tests: the split-records rule alone. */
export const splitOwnRecordsForTest = (h: PermitHandle, read: { standing: PermitRecord | null | undefined; replies: PermitReply[] }, me: string, forwardOver?: number) => splitOwnRecords(h, read, me, forwardOver)

export function wantFor(standing: PermitRecord | null | undefined, me: string, nonce: string, commitHandover?: number, takeover = false): { want: Want; why?: string; refuse?: boolean; released?: boolean; leader?: string } {
  if (standing === undefined) return { want: 'none', why: 'no majority of the witnesses answered' }
  if (standing === null) return { want: 'grant' }
  // An automatic takeover of exactly the record its job read (any later record: the old leader came back, or another
  // machine took it): a grant, which a witness takes only once that record ran out there. Never over a handover, whose
  // switch the two machines settle themselves.
  if (takeover && commitHandover !== undefined && standing.number === commitHandover) {
    const of = standing.kind === 'release' ? standing.by : standing.holder
    if (standing.kind === 'handover') return { want: 'none', refuse: true, leader: standing.to, why: `record ${standing.number} is a handover from ${standing.from} to ${standing.to}: a switch settles it, never a takeover` }
    if (of !== me) return { want: 'grant', why: `taking over from machine ${of}: its record ${standing.number} ran out` }
  }
  if (standing.kind === 'handover') {
    if (standing.to === me) {
      if (commitHandover === standing.number) return { want: 'renew' }
      return { want: 'none', refuse: true, why: `a switch to this machine (record ${standing.number}) is not committed: \`walnut leader switch --resume\` finishes it` }
    }
    if (standing.from === me) {
      if (standing.nonce === nonce) return { want: 'none', why: `this server handed the permission over (record ${standing.number})` }
      // Written by an earlier process of this machine, and the switch rolled back after it
      // stopped (the marker is gone): nobody can cancel it any more, so it runs out first.
      return { want: 'grant', why: `waiting for this machine's earlier handover (record ${standing.number}) to run out at the witnesses` }
    }
    return { want: 'none', refuse: true, leader: standing.to, why: `the witnesses hold a handover from machine ${standing.from} to ${standing.to} (record ${standing.number})` }
  }
  if (standing.kind === 'release') {
    // Given back by a planned stop: free at once, for the machine that gave it back only
    // (another machine takes over a lead only through a switch).
    if (standing.by === me) return { want: 'grant', why: `this machine released record ${standing.number}`, released: true }
    return { want: 'none', refuse: true, leader: standing.by, why: `machine ${standing.by} released the permission for its own restart (record ${standing.number})` }
  }
  if (standing.holder !== me) return { want: 'none', refuse: true, leader: standing.holder, why: `the witnesses name machine ${standing.holder} as the holder (record ${standing.number})` }
  if (standing.nonce === nonce) return { want: 'renew' }
  return { want: 'grant', why: `waiting for the record of an earlier process of this machine (record ${standing.number}) to run out at the witnesses` }
}

const tick = (ms: number) => new Promise((r) => { setTimeout(r, ms).unref?.() })

/**
 * A majority answered but holds no one record, and nobody can end that by waiting: no new record stands while
 * none has a majority (a renew cut off part way leaves the witnesses on different records; a switch's handover or
 * its commit reached only some of them before a cut that outlasted every lease). A grant ends it, and asking for one
 * is safe: each witness takes it only once the record it holds ran out there. It is asked only by the machine every
 * answer leaves the permission to, so it is never a takeover:
 *
 *   - a record this machine leads on (a renew or grant it holds, its cancel of its own handover), its release;
 *   - a handover FROM this machine: had the switch committed, the new machine's renews would show (below);
 *   - a handover TO this machine with one of its own records above it (it committed that switch);
 *   - a record of another machine that never stood: more witnesses than a minority hold a lower number (numbers only
 *     grow at a witness, and a witness drops another machine's record only for that machine's own later one, or once
 *     it ran out for a grant this rule allowed), so no majority ever held it and that machine never led on it.
 *
 * Any record of another machine that may have stood (a committed switch, its renews), or a handover to this machine
 * it never led on: null, as before (a switch's to settle). `forwardOver` (a switch's commit started again after its
 * final mark, runtime commitKind 'forward'): that switch's handover to this machine stood, so also every record below
 * it (its old leader's before the handover, whose leases ended there; the old leader's server stopped at its final
 * mark, and its job never leads over an unread commit) and the handover itself. Any record above it of another
 * machine (the old leader's cancel or grant after a rollback) still answers null. A witness that answered with its list and holds nothing
 * holds nothing for anyone, as after a release. tests/core/leader/switch/split-records-model.test.ts walks every short
 * history of two machines and three witnesses with the witnesses' own rules, and every schedule of a restarted old
 * leader after a failed trial with one witness out of reach (its grant is taken at once where a witness holds this
 * process's own live record: rules.ts judge).
 */
function splitOwnRecords(h: PermitHandle, read: { standing: PermitRecord | null | undefined; replies: PermitReply[] }, me: string, forwardOver?: number): ReturnType<typeof wantFor> | null {
  if (read.standing !== undefined) return null
  const list = h.client.witnessList()
  const answers = read.replies.filter((r) => list.includes(r.witness) && r.list)
  if (answers.length < majorityOf(list)) return null
  // A record this machine leads on: its grant or renew, its cancel of its own handover, and its witness list change (a
  // members record is its writer's permission record as a grant is: rules.ts mayRewrite, ownLive).
  const leadsOn = (r: PermitRecord | null | undefined) => !!r && (r.kind === 'renew' || r.kind === 'grant' || r.kind === 'cancel' || r.kind === 'members') && r.holder === me
  const mineAbove = (n: number) => answers.some((a) => leadsOn(a.held) && a.held!.number > n)
  // More than a minority of the witnesses never held record `n` of another machine while it stood: those that hold a
  // lower number, and those that hold a record of this machine above it (this machine never lands a record on another
  // machine's record that stood: a grant only through this rule, or while it leads on a record that ran out at that
  // witness (client.ts renew, a witness behind), so a majority holds this machine's own; everything else only on its
  // own records).
  const neverStood = (n: number) => answers.filter((a) => (a.held?.number ?? 0) < n || (a.held!.number > n && a.held!.by === me && a.held!.kind !== 'handover')).length > list.length - majorityOf(list)
  const own = (r: PermitReply) => {
    const x = r.held
    // A witness that answers with its list and no record never took one: nothing of another machine stood there,
    // and a grant there is judged by the witness itself (it takes one only once what it holds ran out).
    if (!x) return true
    if (leadsOn(x) || (x.kind === 'release' && x.by === me) || (x.kind === 'handover' && x.from === me)) return true
    if (forwardOver !== undefined && (x.number < forwardOver || (x.kind === 'handover' && x.to === me && x.number === forwardOver))) return true
    if (x.kind === 'handover' && x.to === me) return mineAbove(x.number)
    return neverStood(x.number)
  }
  if (!answers.every(own)) return null
  const numbers = answers.map((r) => r.held?.number ?? 0)
  return { want: 'grant', why: `the witnesses hold different records (${numbers.join(', ')}), every one this machine's or one that never stood: asking for a grant, which stands where each ran out` }
}

/**
 * An automatic takeover's own split: a majority answered, and each answer holds either the record the takeover goes
 * over (number `commitHandover`, of the machine taken over, never a handover) or a grant or renew of this machine above
 * it. The takeover's grant stood at some witnesses only: each takes it once that record ran out there, and one may run
 * out later than another (a witness this process opens itself counts the record it loads as live for one hold:
 * local-witnesses.ts). wantFor asks for that grant only while a majority still holds the record, so with the other
 * witness out of reach (the old leader's own, gone with it) nothing would ask again and the takeover would wait out its
 * window. The same grant is asked for again: each witness still judges it against what it holds.
 */
function takeoverSplit(h: PermitHandle, read: { standing: PermitRecord | null | undefined; replies: PermitReply[] }, me: string, commitHandover: number | undefined): ReturnType<typeof wantFor> | null {
  if (read.standing !== undefined || commitHandover === undefined) return null
  const list = h.client.witnessList()
  const answers = read.replies.filter((r) => list.includes(r.witness) && r.list && r.held)
  if (answers.length < majorityOf(list)) return null
  const taken = (x: PermitRecord) => x.number === commitHandover && x.kind !== 'handover' && (x.kind === 'release' ? x.by : x.holder) !== me
  const mine = (x: PermitRecord) => (x.kind === 'grant' || x.kind === 'renew') && x.holder === me && x.number > commitHandover
  if (!answers.every((r) => taken(r.held!) || mine(r.held!)) || !answers.some((r) => taken(r.held!))) return null
  return { want: 'grant', why: `the takeover's grant stands at some witnesses only (records ${answers.map((r) => r.held!.number).join(', ')}): asked again, each takes it once record ${commitHandover} ran out there` }
}

type Acquired = { ok: boolean; record?: PermitRecord; why?: string; refused?: boolean; leader?: string; standing?: PermitRecord }

/**
 * A proposal stamped with the next progress stamp when the keeper runs (progress.ts), the stamp kept once it went out.
 * The keeper is read when the proposal is made, after its round's read: a stand-down begun meanwhile stamps nothing.
 */
function stamped(keeperNow: () => ProgressKeeper | null, make: (c: PermitClient, p?: PermitProgress) => PermitRecord | null): (c: PermitClient) => PermitRecord | null {
  return (c) => {
    const keeper = keeperNow()
    const p = keeper?.next(c.readBack())
    const r = make(c, p)
    if (r && p && r.progress) keeper!.sent(p)
    return r
  }
}

async function acquire(h: PermitHandle, me: string, commitHandover?: number, o: { takeover?: boolean; keeper?: () => ProgressKeeper | null; forwardOver?: number } = {}): Promise<Acquired> {
  const keeper = o.keeper ?? (() => null)
  const refusal = (w: ReturnType<typeof wantFor>, standing: PermitRecord | null | undefined): Acquired =>
    ({ ok: false, why: w.why, refused: !!w.refuse, ...(w.leader ? { leader: w.leader } : {}), ...(standing ? { standing } : {}) })
  const read = await readStanding(h)
  const w = splitOwnRecords(h, read, me, o.forwardOver) ?? (o.takeover ? takeoverSplit(h, read, me, commitHandover) : null) ?? wantFor(read.standing, me, h.client.incarnation(), commitHandover, o.takeover)
  if (w.want === 'none') return refusal(w, read.standing)
  if (w.want === 'renew') {
    const r = await proposeAndWait(h, stamped(keeper, (c, p) => c.renew(p)))
    if (r?.outcome === 'chosen') return { ok: true, record: r.record }
    // Not taken: this process's own record, or the handover to it, ran out at the witnesses (a
    // renew is refused then). Asked for again as a grant, which stands only once it ran out.
  }
  // Free, or held by a record no live process will renew: a grant, after the core's back-off
  // (several candidates that see it free at once ask one after the other). A release of this
  // machine's own has no other candidate: asked at once.
  if (!w.released) await tick(h.client.grantDelayMs())
  const again = await readStanding(h)
  const w2 = splitOwnRecords(h, again, me, o.forwardOver) ?? (o.takeover ? takeoverSplit(h, again, me, commitHandover) : null) ?? wantFor(again.standing, me, h.client.incarnation(), commitHandover, o.takeover)
  if (w2.want === 'none') return refusal(w2, again.standing)
  const g = await proposeAndWait(h, stamped(keeper, (c, p) => c.requestGrant(p)))
  if (g?.outcome === 'chosen') return { ok: true, record: g.record }
  return { ok: false, why: w.why ?? `the witnesses did not take this machine's grant (${g?.outcome ?? 'no record'})` }
}

export async function startPermitRuntime(opts: RuntimeOptions): Promise<PermitRuntime> {
  /** The handover this start may commit on, while the commit window lasts. */
  const commitOn = (): number | undefined => (opts.commitUntil !== undefined && Date.now() > opts.commitUntil ? undefined : opts.commitHandover)
  const { home, holderId: me, settings } = opts
  const log = opts.log ?? (() => {})
  const takeover = opts.commitKind === 'takeover'
  const forwardOver = opts.commitKind === 'forward' ? opts.commitHandover : undefined
  // Progress stamps ride every proposal only while the automatic takeover is on (progress.ts); a trial proposes nothing,
  // and a stand-down stamps nothing from its start (standDown below).
  let keeper = settings.takeover && !opts.trial && !opts.standDown ? progressKeeper(home, me, log) : null
  /** A switch's trial or commit start (or a takeover's): its home is not the data home until it leads. */
  const switchStart = opts.trial || opts.commitHandover !== undefined
  let supersededSaid = false
  /** A stand-down under way (standDown): settled by the first record of this machine with no stamp a majority took. */
  let stand: { done: Promise<StandDownResult>; settle: (r: StandDownResult) => void } | null = null
  const stoodOn = (record: PermitRecord) => { if (stand && !record.progress) stand.settle({ ok: true, record: record.number }) }
  /** Another machine the witnesses named as leading, once: a stand-down asked later settles superseded too. */
  let lostTo: { leader: string; why: string } | null = null
  const superseded = (leader: string | undefined, why: string | undefined, standing: PermitRecord | null | undefined) => {
    if (leader && leader !== me) {
      lostTo ??= { leader, why: why ?? `machine ${leader} leads` }
      stand?.settle({ ok: false, superseded: true, why: lostTo.why })
    }
    if (!leader || leader === me || switchStart || supersededSaid || !opts.onSuperseded) return
    supersededSaid = true
    try { opts.onSuperseded({ leader, why: why ?? `machine ${leader} leads`, ...(standing ? { record: standing.number } : {}) }) } catch (err) { log('warn', 'leader permit: the step after another machine took over failed', { error: (err as Error).message }) }
  }
  let lock: InstanceLock | null = null
  let state: RuntimeState = 'waiting'
  // The leader server reaches remote witnesses over its host links, but only once it has LED: a link is a full daemon
  // connection that describes this Walnut to the host as its leader (slice, leader.configure, the offline drain), which a
  // server that does not yet hold the permission, or is refused it, must never do. Before that it reaches the witnesses
  // that need no such link (a registered reach); a list that is all remote cannot be read until a reach exists.
  // After it led, the link stays allowed for what only a leader writes (renew, handover, cancel, the release at a stop).
  let everLed = false
  // A witness that did not answer, said once a minute per witness and reason: the evidence when no majority answers.
  const dropSaid = new Map<string, number>()
  const onDrop: NonNullable<import('./witness-transport.js').WitnessTransportOptions['onDrop']> = (dropWhy, d) => {
    opts.net?.onDrop?.(dropWhy, d)
    const key = `${d.witness}:${d.way ?? ''}:${dropWhy}`
    if (Date.now() - (dropSaid.get(key) ?? 0) < 60_000) return
    dropSaid.set(key, Date.now())
    log('info', 'leader permit: a witness did not answer', { witness: d.witness, way: d.way, why: dropWhy, ...(d.status ? { status: d.status } : {}), ...(d.error ? { error: d.error } : {}) })
  }
  // The relay is a way of this permit only with leader_switch.relay_commit on (witness-transport.ts permitWays): off, no
  // grant, renew or commit of this server ever counts a relayed witness, so a machine that reaches a majority only
  // through a relay (the Mac with no witness of its own) cannot lead in this phase, whatever started its runtime.
  const h = openPermitClient(me, settings.witnesses, settings.params, () => !lock || lock.held(), { ways: permitWays(settings.relayCommit), daemonLink: () => !opts.trial && everLed, ...opts.net, onDrop })
  let why: string | undefined
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let lastMayAct = false
  /** The doors read open (a send would pass: minSendRemainingMs left), as last noted. */
  let lastOpen = false
  /** A handover or a stop is under way: no new send begins (its outcome could not ride a renew any more). */
  let closing = false
  /** A handover this process wrote stood nowhere and its cancel did not stand either: the loop retries the cancel. */
  let cancelOwed = false
  let lastRecord: PermitRecord | null = null
  let handoverRecord: PermitRecord | null = null
  let busy: Promise<unknown> = Promise.resolve()
  let unresolvedSig = ''
  /** Sends begun and not reported yet: a planned stop lets them end before its release carries their outcomes. */
  const inflight = new Set<string>()
  /** Sends of this process reported 'unknown': never sent again, and listed for a person now, not only after a restart. */
  const reportedUnknown = new Map<string, OpEntry>()
  /** What a leader with no switch counted before this one was set up (solo-adopt.ts), taken into the record once this runtime leads. */
  let solo: import('./solo-adopt.js').SoloAdoption | null = null
  /** What the witnesses told of outward ops: outcomes into the data, the unknown ones listed. */
  const learn = () => {
    solo?.kick()
    try {
      recordOpOutcomes(home, h.client.learnedOutcomes())
      const settled = reportedUnknown.size ? readOpOutcomes(home) : null
      const un = [...h.client.unresolvedOps(), ...[...reportedUnknown.values()].filter((e) => !settled?.has(e.id))]
      const sig = un.map((e) => e.id).sort().join('\n')
      if (sig !== unresolvedSig) {
        unresolvedSig = sig
        writeUnresolvedOps(home, un)
        if (un.length) log('warn', 'leader permit: outward ops of an earlier holder have no known outcome; none is sent again under its id, and a trigger fire\'s goes again by its message id (walnut leader status lists them)', { ops: un.length })
      }
    } catch (err) {
      log('warn', 'leader permit: could not write what the witnesses reported of outward ops', { error: (err as Error).message })
    }
  }

  const isOpen = () => !closing && h.client.remainingMs() >= settings.params.minSendRemainingMs
  /** Work held back behind closed doors goes on the rising edge of "open", not of mayAct (a lease in its last seconds is closed too). */
  const openEdge = () => {
    const open = isOpen()
    const rising = open && !lastOpen
    lastOpen = open
    if (rising) notifyOutwardDoorsOpened()
  }
  // An op an earlier process of this machine registered was begun from this data only if no other machine led it since
  // (records.ts noteLedRun): a takeover and a switch back bring another machine's data here.
  let ledRunNoted = false
  const earlierRunOfThisData = (opId: string): boolean => {
    const runs = readLedRuns(home)
    return runs?.by === me && h.client.opOfEarlierRun(opId, new Set(runs.nonces))
  }
  const noteLeading = () => {
    if (ledRunNoted || !h.client.mayAct()) return
    try { noteLedRun(home, me, h.client.incarnation()); ledRunNoted = true } catch (err) { log('warn', 'leader permit: could not note this process as leading its data; no send begins until it can', { error: (err as Error).message }) }
  }
  const note = (event: 'lease' | 'lost' | 'boot', extra: { why?: string; record?: number } = {}) => {
    const held = h.client.readBack().find((r) => r.held)?.held
    if (held && (!lastRecord || held.number > lastRecord.number)) lastRecord = held
    const mayAct = h.client.mayAct()
    noteLeading()
    appendMayAct(home, { machine: me, event, mayAct, until: mayAct ? Date.now() + h.client.remainingMs() : undefined, ...extra })
    lastMayAct = mayAct
    openEdge()
  }
  const observe = () => {
    if (h.client.mayAct() !== lastMayAct) note(h.client.mayAct() ? 'lease' : 'lost', { why: 'time' })
    else openEdge()
  }
  /** One proposal at a time: the renew loop and a handover or cancel never interleave. */
  const serial = <T>(fn: () => Promise<T>, label: string): Promise<T> => {
    // A step that holds the queue for a minute holds every round behind it: said, so a stalled permit names its cause.
    const timed = async (): Promise<T> => {
      const slow = setTimeout(() => log('warn', 'leader permit: a step still holds the permission\'s queue after 60 s', { step: label, state }), 60_000)
      slow.unref?.()
      try { return await fn() } finally { clearTimeout(slow) }
    }
    const run = busy.then(timed, timed)
    busy = run.catch(() => {})
    return run
  }

  const beginSend = (kind: OutwardDoorKind, opId: string, meta?: { pluginId?: string; host?: string }) => serial(async (): Promise<void> => {
    /**
     * `opState`: the op is known already, never sent again (doors.ts knownOpState):
     * 'unknown' (an earlier holder registered it and never reported), 'sent', 'not-sent', or
     * 'sending' (this process began it).
     */
    const refuse = (reason: string, opState?: string, earlierRun?: boolean, opBy?: string): never => {
      appendMayAct(home, { machine: me, event: 'door', mayAct: false, kind, opId, why: reason })
      const err = new PermitNotHeld(opId, reason)
      if (opState) Object.assign(err, { opKnown: true, opState }, earlierRun ? { opEarlierRun: true } : {}, opBy ? { opBy, ...(opBy === me ? { opBySelf: true } : {}) } : {})
      throw err
    }
    observe()
    if (closing) refuse('a handover or a stop is under way: no new send begins')
    try { h.client.assertMayAct(opId) } catch (err) { refuse((err as Error).message) }
    // Fail closed: an op begun before this process noted that it leads this data could pass, after a switch back, as
    // an earlier run of the machine that led it before (earlierRunOfThisData).
    noteLeading()
    if (!ledRunNoted) refuse('this server could not note in its data that it leads it (cache/leader-op-runs.json): no send begins until it can')
    // Ops of the solo ledger not yet in the record go in first (a step that waits for no one), then the ledger's word on this one.
    await solo!.step()
    const soloSays = solo!.refusal(opId, { counted: !!meta?.host })
    if (soloSays) refuse(soloSays.why, soloSays.state)
    const known = readOpOutcomes(home).get(opId)
    if (known) refuse(`op ${opId} is ${known.state} already (the data says so): never sent again`, known.state)
    const st = h.client.opStatus(opId)
    // Who registered it (a machine id), for the person's line when the sender delivers it again by an id it keeps once (doors.ts knownOpBy).
    if (st === 'unknown') refuse(`op ${opId} was registered by an earlier holder and never reported: never sent again (walnut leader status lists it)`, 'unknown', earlierRunOfThisData(opId), h.client.unresolvedOps().find((e) => e.id === opId)?.by)
    if (st === 'sent' || st === 'not-sent' || st === 'sending') refuse(`op ${opId} is ${st} already at the witnesses: never sent again`, st === 'sending' && reportedUnknown.has(opId) ? 'unknown' : st)
    if (st === 'free' || st === 'pending') {
      let refused: { id: string; status: string }[] = []
      const r = await proposeAndWait(h, (c) => { const x = c.registerOps([opId]); refused = x.refused; return x.record }, 5_000)
      if (refused.length) refuse(`op ${opId} is ${refused[0]!.status} at the witnesses: never sent again`, refused[0]!.status)
      if (r?.outcome === 'chosen') learn()
    }
    try { h.client.beginSend(opId) } catch (err) { refuse((err as Error).message) }
    inflight.add(opId)
    appendMayAct(home, { machine: me, event: 'door', mayAct: true, kind, opId, why: 'send' })
  }, `send ${kind}`)

  const reportSend = (opId: string, outcome: 'sent' | 'not-sent' | 'unknown') => {
    inflight.delete(opId)
    // Unknown stays as it is: registered with no outcome, never sent again, listed for a person.
    if (outcome !== 'unknown') { h.client.reportOutcome(opId, outcome === 'sent'); return }
    if (h.client.opStatus(opId) !== 'sending' || reportedUnknown.has(opId)) return
    reportedUnknown.set(opId, { id: opId, state: 'registered', by: me, nonce: '' })
    log('warn', 'leader permit: a send ended with no known outcome; it is never sent again (walnut leader status lists it)', { opId })
    learn()
  }


  const settleUnknownOp = (opId: string, sent: boolean): boolean => {
    if (h.client.opStatus(opId) !== 'unknown') return false
    h.client.reportOutcome(opId, sent)
    return true
  }

  // What a leader with no switch counted before this one was set up (local-sends.ts) is read before the checker and the sender are
  // registered, so no door passes while the book lacks it; it goes into the witnesses' record once this runtime leads (solo-adopt.ts).
  // A ledger that cannot be read back refuses every counted begin until the person checks.
  solo = (await import('./solo-adopt.js')).soloAdoption({
    home, handle: h, log,
    leading: () => state === 'leading' && h.client.mayAct(),
    serial,
    listUnknown: (e) => { if (!reportedUnknown.has(e.id)) reportedUnknown.set(e.id, { ...e, by: me, nonce: '' }) },
    settleUnknown: (opId, sent) => settleUnknownOp(opId, sent),
  })
  await solo.load()
  learn()

  setOutwardDoorChecker((kind: OutwardDoorKind, opId: string) => {
    observe()
    try {
      h.client.assertMayAct(opId)
    } catch (err) {
      appendMayAct(home, { machine: me, event: 'door', mayAct: false, kind, opId, why: (err as Error).message })
      throw err
    }
    appendMayAct(home, { machine: me, event: 'door', mayAct: true, kind, opId })
    // Open means a send would pass: assertMayAct also wants minSendRemainingMs left, so a lease
    // in its last seconds reads closed here too (a timer would otherwise take a slot and give it back).
  }, () => { observe(); return isOpen() })
  // Registered with the checker: a send never passes a door that has a permit but no op ids.
  setOutwardSender({ begin: beginSend, report: reportSend })
  // Work a closed door held on disk before this process (a list rename, a moved copy, a remote
  // delete, an unsubscribe answer) is done at the first opening (src/core/deferred-door-work.ts).
  // No file, nothing held: that module is not loaded here (a hold made later subscribes itself).
  if (!opts.trial && fs.existsSync(path.join(home, ...DEFERRED_DOOR_WORK_FILE.split('/')))) {
    void import('../../deferred-door-work.js').then((m) => m.armDeferredDoorWork(home)).catch(() => {})
  }

  let decision: BootDecision
  const marker = readMarker(home)
  if (marker) {
    decision = { kind: 'refuse', why: markerRefusal(marker) }
  } else if (opts.trial) {
    decision = { kind: 'trial' }
    state = 'trial'
  } else {
    const taken = opts.lockPath
      ? await acquireInstanceLock({
        path: opts.lockPath,
        onLost: (by) => {
          h.client.stop('another server of this machine took its instance lock')
          state = 'lost'
          why = `another server of this machine (pid ${by?.pid ?? '?'}) took the instance lock`
          note('lost', { why })
          log('warn', 'leader permit: the instance lock was taken over; this server no longer acts as the leader', { why })
        },
      }).catch((err) => ({ ok: false as const, owner: null, reason: (err as Error).message }))
      : null
    if (taken && !taken.ok) {
      decision = { kind: 'refuse', why: `another Walnut server of this machine holds its instance lock (${taken.reason}): one leader process per machine` }
    } else {
      if (taken?.ok) { lock = taken.lock; lock.start() }
      const got = await acquire(h, me, commitOn(), { takeover, keeper: () => keeper, forwardOver })
      if (got.ok) decision = { kind: 'lead', record: got.record! }
      else if (got.refused) decision = { kind: 'refuse', why: got.why!, ...(got.leader ? { leader: got.leader } : {}), ...(got.standing ? { record: got.standing } : {}) }
      else decision = { kind: 'waiting', why: got.why ?? 'no majority of the witnesses answered' }
    }
  }
  note('boot', { why: decision.kind === 'lead' ? 'lead' : `${decision.kind}${'why' in decision ? `: ${decision.why}` : ''}`, ...(decision.kind === 'lead' ? { record: decision.record.number } : {}) })

  const schedule = (ms: number) => {
    if (stopped) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { void serial(round, 'round') }, ms)
    timer.unref?.()
  }
  const lagWindowMs = lagWindowMsOf(settings.params)
  const lagging = new Set<string>()
  const witnessHealth = opts.witnessHealth ?? healthOfWitnesses
  // Every lead (at boot, from waiting, after a handover that did not stand) starts with no witness counted behind and
  // recovers every open witness-behind item (its own from before included): a witness still behind is said again a lease
  // later. The first lead of this process also tells onFirstLead, once.
  const ledNow = () => {
    forgetLag()
    witnessHealth.stale()
    if (everLed) return
    everLed = true
    if (opts.onFirstLead) setImmediate(() => { try { opts.onFirstLead!() } catch (err) { log('warn', 'leader permit: the first lead\'s step failed', { error: (err as Error).message }) } })
  }
  const lead = (record: PermitRecord, msg: string) => {
    ledNow()
    state = 'leading'
    why = undefined
    learn()
    note('lease', { record: record.number })
    log('info', msg, { record: record.number })
    stoodOn(record)
  }
  /** One round of the loop; a round that throws is logged and the loop goes on (a dead loop never takes the permission again). */
  const round = async () => {
    try {
      await loop()
    } catch (err) {
      if (stopped) return
      log('warn', 'leader permit: a round failed; the next one runs in a moment', { state, error: err instanceof Error ? err.stack ?? err.message : String(err) })
      schedule(waitingRoundMs(settings.params))
    }
  }
  // Witnesses that took none of this leader's renewals for a lease: said once each (a log line and a Health item)
  // until one takes them again. The permission stands on the others; one more of them lost and nobody leads.
  const checkLag = () => {
    const now = new Map(h.client.witnessesLagging(lagWindowMs).map((l) => [l.witness, l.why]))
    for (const [witness, lagWhy] of now) {
      if (lagging.has(witness)) continue
      lagging.add(witness)
      log('warn', 'leader permit: a witness took none of this leader\'s renewals for a lease; the permission stands on the other witnesses alone', { witness, forMs: lagWindowMs, answer: lagWhy })
      witnessHealth.behind(witness, lagWindowMs, lagWhy)
    }
    const members = new Set([...h.client.witnessList(), ...(h.client.jointList() ?? [])])
    for (const witness of [...lagging]) {
      if (now.has(witness)) continue
      lagging.delete(witness)
      log('info', members.has(witness) ? 'leader permit: the witness takes this leader\'s renewals again' : 'leader permit: the witness left the witness list', { witness })
      witnessHealth.back(witness)
    }
  }
  /**
   * This server no longer leads (a handover, another holder, a lease that ran out, its stop): it forgets which
   * witnesses lagged and writes nothing (its home may be handed over by now). The next lead with this home's data (this
   * process again, or the next one) recovers the items (WitnessHealth.stale).
   */
  const forgetLag = () => { lagging.clear() }
  const loop = async () => {
    if (stopped) return
    observe()
    if (h.client.stoppedReason()) { state = 'lost'; forgetLag(); return }
    if (state === 'leading') {
      const r = await proposeAndWait(h, stamped(() => keeper, (c, p) => c.renew(p)), Math.min(5_000, settings.params.renewEveryMs))
      if (stopped || state !== 'leading') return
      checkLag()
      if (r?.outcome === 'chosen') { learn(); note('lease', { record: r.record.number }); stoodOn(r.record) }
      else {
        const read = await readStanding(h)
        const w = wantFor(read.standing, me, h.client.incarnation(), commitOn(), takeover)
        if (w.refuse) {
          state = 'lost'
          forgetLag()
          why = w.why
          note('lost', { why: w.why })
          log('warn', 'leader permit: another machine holds the permission; this server no longer acts as the leader', { why: w.why })
          superseded(w.leader, w.why, read.standing)
          return
        }
        observe()
        if (!h.client.mayAct()) {
          // The lease ran out without a renew standing: ask again as at boot, doors closed.
          state = 'waiting'
          forgetLag()
          why = 'the permission ran out before a renew stood'
          note('lost', { why })
          schedule(1_000)
          return
        }
        // Still acting on the last renew: try again soon, not a whole period later.
        schedule(1_500)
        return
      }
      schedule(settings.params.renewEveryMs)
      return
    }
    if (state === 'waiting') {
      const got = await acquire(h, me, commitOn(), { takeover, keeper: () => keeper, forwardOver })
      if (stopped || state !== 'waiting') return
      if (got.ok) {
        lead(got.record!, 'leader permit: taken; the outward doors are open')
        schedule(settings.params.renewEveryMs)
        return
      }
      if (got.refused) {
        state = 'lost'
        why = got.why
        note('lost', { why: got.why })
        superseded(got.leader, got.why, got.standing)
        return
      }
      why = got.why
      schedule(waitingRoundMs(settings.params))
      return
    }
    if (state === 'lost' && cancelOwed) {
      // Our handover did not stand and its cancel did not either. A cancel stands only on the handover or on this
      // machine's live record: once its records ran out at the others it never can, and a cancel that lands on some
      // witnesses only hides what they held. So a full read decides first: where every answer leaves the permission to
      // this machine (splitOwnRecords: the handover from here, and what never stood), a grant takes it back where
      // each record ran out; otherwise the cancel is sent again.
      const got = await acquire(h, me, undefined, { keeper: () => keeper })
      if (stopped || state !== 'lost') return
      if (got.ok) { cancelOwed = false; lead(got.record!, 'leader permit: the handover did not stand; this server took the permission again'); schedule(settings.params.renewEveryMs); return }
      const c = await proposeAndWait(h, (cl) => cl.cancelHandover(), 8_000)
      if (stopped) return
      if (c?.outcome === 'chosen') { cancelOwed = false; lead(c.record, 'leader permit: the handover is cancelled; this server leads again'); schedule(settings.params.renewEveryMs); return }
      schedule(settings.params.renewEveryMs)
      return
    }
    // handing-over, handed-over, lost: nothing to send; a cancel (below) brings it back.
  }

  if (decision.kind === 'lead') { ledNow(); state = 'leading'; learn(); schedule(settings.params.renewEveryMs) }
  const startStandDown = (): Promise<StandDownResult> => {
    if (stand) return stand.done
    let settle!: (r: StandDownResult) => void
    const done = new Promise<StandDownResult>((r) => { settle = r })
    let settled = false
    stand = { done, settle: (r) => { if (settled) return; settled = true; log(r.ok ? 'info' : 'warn', r.ok ? 'leader permit: stood down: a majority of the witnesses holds this machine\'s record with no progress stamp' : 'leader permit: the stand-down ended without standing', { ...(r.ok ? { record: r.record } : { why: r.why }) }); settle(r) } }
    keeper = null
    h.client.stopStamping()
    if (stopped) stand.settle({ ok: false, why: 'the server stopped' })
    else if (state === 'lost' && !cancelOwed) stand.settle({ ok: false, why: why ?? 'this server does not lead', ...(lostTo || (decision.kind === 'refuse' && decision.leader) ? { superseded: true as const } : {}) })
    else if (state === 'leading') {
      // At once while it leads: one renew with no stamp. Else the loop's next grant or renew carries none.
      void serial(async () => {
        if (stopped || state !== 'leading') return
        const r = await proposeAndWait(h, (c) => c.renew(), Math.min(5_000, settings.params.renewEveryMs))
        if (r?.outcome === 'chosen') { learn(); note('lease', { record: r.record.number }); stoodOn(r.record) }
      }, 'stand-down')
    }
    return done
  }
  if (opts.standDown) {
    void startStandDown()
    if (decision.kind === 'lead') stoodOn(decision.record)
  }
  if (decision.kind === 'waiting') { why = decision.why; schedule(waitingRoundMs(settings.params)) }
  if (decision.kind === 'refuse') { state = 'lost'; why = decision.why }
  /** The machine the witnesses named when this server lost the permission (a later read, or the boot's), for the page. */
  const lostLeader = (): string | undefined => state !== 'lost' ? undefined : lostTo?.leader ?? (decision.kind === 'refuse' && decision.leader && decision.leader !== me ? decision.leader : undefined)

  /** The renews a handover makes at most to carry its outcomes first: 5 records (up to 1000 outcomes), none begun after 6 s. */
  const HANDOVER_OUTCOME_ROUNDS = 5
  const HANDOVER_OUTCOME_MS = 6_000
  const handover = (to: string) => serial(async (): Promise<{ ok: boolean; record?: PermitRecord; why?: string }> => {
    if (handoverRecord && handoverRecord.to === to) return { ok: true, record: handoverRecord }
    if (state !== 'leading' || !h.client.mayAct()) return { ok: false, why: `this server does not lead now (${state}${why ? `: ${why}` : ''})` }
    state = 'handing-over'
    forgetLag()
    why = `handing over to ${to}`
    // No new send begins, and those on their way end first (up to a second): their outcomes ride the renew below.
    closing = true
    openEdge()
    for (const end = Date.now() + 1_000; inflight.size && Date.now() < end;) await tick(50)
    // One renew first: it carries the outcomes of sends that ended since the last one (a
    // frozen holder renews no more, so they would stay unknown at the new leader). A record carries
    // at most MAX_OPS_PER_RECORD of them (permit ops.ts changes): a few more renews take a backlog over it.
    const carryUntil = Date.now() + HANDOVER_OUTCOME_MS
    for (let round = 0; round < HANDOVER_OUTCOME_ROUNDS; round++) {
      const carried = await proposeAndWait(h, stamped(() => keeper, (c, p) => c.renew(p, { carryOutcomes: true })), 3_000)
      if (carried?.outcome !== 'chosen' || !h.client.opsWaiting() || Date.now() >= carryUntil) break
    }
    const r = await proposeAndWait(h, (c) => c.handover(to), 8_000)
    if (r?.outcome === 'chosen') {
      handoverRecord = r.record
      state = 'handed-over'
      why = `handed over to ${to} (record ${r.record.number})`
      note('lost', { why, record: r.record.number })
      log('info', 'leader permit: handed over; this server no longer acts as the leader', { to, record: r.record.number })
      return { ok: true, record: r.record }
    }
    // Not at a majority: take back whatever part of it the witnesses hold, and lead on.
    const c = await proposeAndWait(h, (cl) => cl.cancelHandover(), 8_000)
    closing = false
    if (c?.outcome === 'chosen') lead(c.record, 'leader permit: the handover did not stand; this server leads again')
    else { state = 'lost'; cancelOwed = true; why = 'a handover that did not stand and could not be cancelled yet: the cancel is tried again' }
    schedule(settings.params.renewEveryMs)
    return { ok: false, why: `the handover record did not reach a majority of the witnesses (${r?.outcome ?? 'no record'})` }
  }, 'handover')

  const cancel = () => serial(async (): Promise<{ ok: boolean; why?: string; standing?: ReturnType<typeof summarize> }> => {
    if (state === 'leading' && h.client.mayAct()) return { ok: true }
    for (let i = 0; i < 3; i++) {
      const c = await proposeAndWait(h, (cl) => cl.cancelHandover(), 8_000)
      if (c?.outcome === 'chosen') {
        handoverRecord = null
        closing = false
        cancelOwed = false
        lead(c.record, 'leader permit: the switch was cancelled; this server leads again')
        schedule(settings.params.renewEveryMs)
        return { ok: true }
      }
      const read = await readStanding(h)
      // The new leader's record stood first: the switch can only go forward. As flow.ts
      // committedRecord: above the handover, a grant or renew of the target, or a release by it
      // (it committed, led, and stopped as planned).
      const s = read.standing
      const to = handoverRecord?.to
      const committed = !!s && s.number > (handoverRecord?.number ?? 0) && (s.kind === 'release'
        ? s.by !== me && (to === undefined || s.by === to)
        : s.holder !== me && s.kind !== 'handover' && (to === undefined || s.holder === to))
      if (committed) return { ok: false, why: 'committed before the cancel', standing: summarize(s) }
      // No record stands and every answer leaves the permission here (splitOwnRecords: the cancel can no longer stand
      // where this machine's records ran out): a grant takes it back instead.
      if (s === undefined && splitOwnRecords(h, read, me)) {
        const got = await acquire(h, me, undefined, { keeper: () => keeper })
        if (got.ok) {
          handoverRecord = null
          closing = false
          cancelOwed = false
          lead(got.record!, 'leader permit: the switch was taken back by a grant; this server leads again')
          schedule(settings.params.renewEveryMs)
          return { ok: true }
        }
      }
    }
    return { ok: false, why: 'the cancel record did not reach a majority of the witnesses' }
  }, 'cancel')


  // The witnesses' answer times (permit/rtt-stats.ts), once a renew was answered: a measurement the rehearsals print.
  const withRtt = <T extends object>(st: T): T & { renewRtt?: ReturnType<PermitClient['renewTimings']> } => {
    const renewRtt = h.client.renewTimings()
    return renewRtt.length ? { ...st, renewRtt } : st
  }
  return {
    decision,
    beginSend,
    reportSend,
    sendStatus: (opId) => {
      const soloSays = solo?.statusOf(opId)
      if (soloSays) return soloSays
      const known = readOpOutcomes(home).get(opId)?.state
      if (known === 'sent' || known === 'not-sent') return known
      // Begun here with no outcome (its send ended with none known, or it came from the solo ledger): never sent again, listed.
      const st = h.client.opStatus(opId)
      return st === 'sending' && reportedUnknown.has(opId) ? 'unknown' : st
    },
    resetSoloLedger: async (by) => (await solo?.reset(by)) ?? 'none',
    settleUnknownOp,
    mayAct: () => h.client.mayAct(),
    holderOnlyRefusals: () => h.client.holderOnlyRefusals(),
    status: () => withRtt({ state, mayAct: h.client.mayAct(), remainingMs: h.client.remainingMs(), record: summarize(lastRecord), ...(why ? { why } : {}), ...(handoverRecord ? { handover: handoverRecord.number } : {}), ...(lostLeader() ? { lostTo: lostLeader() } : {}) }),
    handover,
    cancel,
    readWitnesses: (waitMs) => serial(async () => {
      const r = await readStanding(h, waitMs)
      const mine = (x: PermitRecord | null | undefined) => !!x && x.by === me && x.nonce === h.client.incarnation() && x.kind !== 'handover' && x.kind !== 'release'
      const leading = state === 'leading'
      const behind = leading ? { behind: r.replies.filter((x) => !mine(x.held)).map((x) => x.witness).sort() } : {}
      return { standing: r.standing ?? null, agreed: r.standing !== undefined, answered: r.answered, of: h.places.length, sightings: sightingsOf(r.replies, r.absent), leading, ...behind }
    }, 'read'),
    setWitnessPlaces: (places) => h.setPlaces(places),
    hasLed: () => everLed,
    witnessList: () => h.client.witnessList(),
    changeWitnessList: (next) => serial(async () => {
      if (state !== 'leading' || !h.client.mayAct()) return { ok: false as const, why: 'this server does not hold the permission' }
      const r = await changeListAndWait(h, next)
      log(r.ok ? 'info' : 'warn', r.ok ? 'leader permit: the witness list changed' : 'leader permit: a witness list change did not stand', { list: next, ...(r.ok ? {} : { why: r.why }) })
      return r
    }, 'witness list change'),
    joinGeneration: async () => generationToJoin((await readStanding(h)).replies, h.client.config().epoch),
    standDown: startStandDown,
    stop: async () => {
      if (stopped) return
      const wasLeading = state === 'leading' && h.client.mayAct()
      // The whole stop, release and settle, within RELEASE_CAP_MS: the server's shutdown step gives it 3.5 s (server.ts).
      const deadline = Date.now() + RELEASE_CAP_MS
      stopped = true
      stand?.settle({ ok: false, why: 'the server stopped' })
      state = 'stopped'
      forgetLag()
      if (timer) clearTimeout(timer)
      // Closed, not removed: a door reached while the server stops must not pass unchecked.
      setOutwardDoorChecker((_kind, opId) => { throw new PermitNotHeld(opId, 'the server is stopping') }, () => false)
      // Sends on their way still report: the release below carries their outcomes.
      closing = true
      setOutwardSender({ begin: async (_kind, opId) => { throw new PermitNotHeld(opId, 'the server is stopping') }, report: reportSend })
      if (wasLeading) {
        // Sends already on their way end first (up to a second), so the release carries their outcomes.
        while (inflight.size && Date.now() < deadline - 2_000) await tick(50)
        // A send still on its way has no outcome to carry: it is listed, so a leader that runs with no switch later (local-sends.ts) never sends it again.
        for (const id of inflight) if (!reportedUnknown.has(id)) reportedUnknown.set(id, { id, state: 'registered', by: me, nonce: '' })
        if (inflight.size) learn()
        // The client stops acting before it sends the release (permit core); sent again every 300 ms until it stood.
        let released = false
        try {
          if (h.client.release()) {
            let last = Date.now()
            while (Date.now() < deadline) {
              if (h.client.released() === 'stood') { released = true; break }
              await tick(20)
              if (Date.now() - last > 300) { h.client.release(); last = Date.now() }
            }
          }
        } catch { /* the next process waits for the record to run out, as after a crash */ }
        appendMayAct(home, { machine: me, event: 'lost', mayAct: false, why: released ? 'released (planned stop)' : 'stopped; the release did not stand within its cap: the next process waits for the record to run out' })
      }
      h.client.stop('the server is stopping')
      // A request still on its way to a witness of this machine (a release sent again) ends before the stop does: once
      // it resolved, nothing of this server takes a witness's lock (witness-transport.ts settled). Bounded: a serve
      // waits at most 2 s for a lock, and the release's cap holds for both.
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.max(0, Math.min(STOP_SETTLE_CAP_MS, deadline - Date.now())))
        t.unref?.()
        void h.settled().finally(() => { clearTimeout(t); resolve() })
      })
      if (lock) await lock.release().catch(() => {})
    },
  }
}
