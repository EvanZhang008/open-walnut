/**
 * The manual leader switch (docs/reference/leader-switch.md): two jobs, one per machine, and the
 * witnesses between them. A stop, not a live freeze.
 *
 *   source job (the old leader's machine, source-job.ts; state in its home's local/leader-switch/)
 *     preflight     refuse with the reason, nothing changed (the candidate's own check included)
 *     handover      the marker, then the old leader's server writes the handover record, the ticket,
 *                   and starts the target job over its copy link (peer.ts)
 *     stop-source   the switch stop: the server closes its doors and stores, sends its final batch
 *                   until one finds nothing changed, writes the final mark, closes its links, exits
 *     wait-target   until the witnesses show the new leader's commit (or it gave up, or the deadline)
 *     hand-off      the marker says handed over; the service role turns replica
 *   target job (the new leader's machine, target-job.ts; state in its standby_dir/switch/)
 *     wait-mark     until the final mark (never promotes without it)
 *     promote       the copy becomes the new home (promote.ts)
 *     trial         the new leader starts with every outward door closed and checks itself
 *     commit        the new leader starts for real, told the handover's number: its own record on top
 *                   of the handover reaches a majority. From here there is no way back but a switch
 *     role          the service role turns leader
 *     start-target  the new leader opens its doors
 * Each job writes its step before it runs it and takes `--resume`. Before the commit any failure
 * rolls back, each side on its own: the target job demotes and leaves a `gave-up` note; the source
 * job takes the handover back while the old server runs, else starts it again (it leads once its
 * handover ran out). The witnesses' record decides; a note only says it sooner. Once the commit's
 * server started, the target job demotes only on a read that shows its commit never stood
 * (commitOutcome): a commit its own server saw stand goes forward, and one nobody can read stays put.
 *
 * This file: what both jobs and the command share. The command: switch-command.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database from '../../../lib/sqlite.js'
import { log } from '../../../logging/index.js'
import type { PermitRecord } from '../permit/types.js'
import { switchDir } from './records.js'
import { readSwitchFile, targetStateName } from './ticket.js'
import type { LeaderSwitchSettings } from './settings.js'
import type { SwitchSide } from './side.js'

export type SourceStep = 'preflight' | 'handover' | 'stop-source' | 'wait-target' | 'hand-off' | 'done' | 'cancel' | 'restore' | 'start-source' | 'rolled-back'
export type TargetStep = 'wait-mark' | 'promote' | 'trial' | 'commit' | 'role' | 'start-target' | 'done' | 'cancel' | 'restore' | 'rolled-back'
export type SwitchStep = SourceStep | TargetStep

export interface StepLog { step: SwitchStep; at: string; note?: string }

/**
 * Who asked for a switch, on which machine (the begin route records it: console and Walnut Health). A label only: no
 * check reads it (`window`: Settings > Remote Hosts, window-switch.ts).
 */
export interface StartedBy { machine: string; via: 'cli' | 'forwarded' | 'window' }

/** A service role the job asked for and whether it was set: recorded before the mode (service-role.ts). */
export interface RoleStep { role: 'leader' | 'replica'; home: string; walnutId: string; at: string; set?: boolean; why?: string }

/**
 * How the preflight's wait for witnesses behind the old leader ended: 'caught-up' (each took its records), 'still-behind'
 * (past the bound, `witnesses` still behind), 'stopped-leading' (the old leader no longer led, so who is behind was no
 * longer known).
 */
export interface WitnessesBehindWait {
  outcome: 'caught-up' | 'still-behind' | 'stopped-leading'
  /** Behind at the first read. */
  first: string[]
  /** Behind when the wait ended (the last known). */
  witnesses: string[]
  waitedMs: number
}

export interface SwitchState {
  id: string
  from: string
  to: string
  sourceHome: string
  targetHome: string
  /** Where the batches of the old leader land (the target machine's standby_dir). */
  standbyDir: string
  /** Where the new leader's batches go (the old machine's standby_dir). */
  reverseStandbyDir: string
  sourceAccountHome?: string
  targetAccountHome?: string
  sourceVersion: string
  sourceWasRunning: boolean
  /**
   * Who held the old machine's session runtime when the switch began (web/standby-service.ts daemonShapeNow):
   * 'in-process' (a plain server running it in its own process: its switch stop stops it, so the switch starts
   * the old home again as the standby, which holds it), 'service' (a host's one Walnut service: its launcher
   * starts the service again as the standby, and the switch starts no second process), or 'program'.
   */
  sourceDaemonShape?: 'service' | 'in-process' | 'program'
  /** The preflight's wait for witnesses behind the old leader (source-job.ts waitForWitnessesBehind), when it waited. */
  witnessesBehind?: WitnessesBehindWait
  step: SourceStep
  log: StepLog[]
  handover?: number
  commit?: number
  finalBatch?: number
  startedAt: string
  startedBy?: StartedBy
  /** The handover's deadline: the new leader starts no commit after it (commit_window_s). */
  commitDeadline?: string
  /** The old leader's server began its switch stop: the downtime starts. */
  stoppedAt?: string
  /**
   * The server asked for the switch stop: its pid and its start (trial-start/process.ts processStartMark). Its
   * instance lock goes before its final batch runs (server.ts stopServer), so a job resumed during that batch finds
   * the stopping server by this, not by the lock; a pid that is another process now does not count, and the record
   * goes once the server is seen ended.
   */
  stopServer?: { pid: number; start: string | null }
  rollbackWhy?: string
  /**
   * When a cancel by hand that came after the old leader's final mark was asked: too late to roll back on its own word
   * (the new leader may be promoting on that mark, and on another machine its job never sees this cancel), so the
   * switch went forward on the new leader's commit (source-job.ts). Kept only on a switch that went forward: a
   * rollback's record names its own reason.
   */
  cancelTooLate?: string
  sourceHomeOnHosts?: { home: string; formerHomes: string[] }
  serviceRole?: RoleStep
  /** What the switch does with the sessions in the data home, as the old leader said at the preflight (home-sessions.ts planLine). */
  homeSessions?: string
  /** The old machine becomes a host nothing reaches, as the old leader said at the preflight (old-machine-reach.ts). */
  oldMachineReach?: string
}

export interface TargetState {
  id: string
  from: string
  to: string
  standbyDir: string
  sourceHome: string
  targetHome: string
  reverseStandbyDir: string
  reverseStandbyHost?: string
  targetHostKey?: string
  /** The old machine's host-network id (the ticket's): its host row on this leader (machine-facts.ts). */
  sourceNetEndpoint?: string
  /** The host service the old leader set up on its machine (the ticket's): this leader's record of it (switch-held.ts). */
  oldMachineService?: import('../../host-server/switch-held.js').SwitchServiceRun
  sourceAccountHome?: string
  targetAccountHome?: string
  sourceVersion: string
  sourceHomeOnHosts?: { home: string; formerHomes: string[] }
  handover: number
  commitDeadline: string
  step: TargetStep
  log: StepLog[]
  /** The handover stood at a majority this machine reaches by its own ways (the old leader then stops). */
  handoverSeen?: boolean
  finalBatch?: number
  /** What the final mark names of the carried records of the sessions in the data home (session-carry.ts). */
  carry?: { batch: number; homeFolder: string }
  commit?: number
  stoppedAt?: string
  readyAt?: string
  downtimeMs?: number
  rollbackWhy?: string
  /** When the commit's server was first started: from then on this machine may have held the permission and acted. */
  commitStartedAt?: string
  /**
   * The commit the cancel step found standing (commitOutcome 'forward'): at the witnesses, or by this machine's own
   * server (its lease in the home's may-act.jsonl) when the job's read missed it. The commit step goes on from it.
   */
  commitSeen?: { record: number; at: string }
  /**
   * The job stopped with the promoted home in place instead of rolling back (commitOutcome 'hold'): whether the commit
   * stood is not known, or this machine acted under a record the witnesses no longer show. `--resume` decides again.
   */
  held?: { at: string; why: string }
  /** A --resume going forward over a split of the witnesses nobody can read (commitOutcome 'unknown'): its commit start has no window. */
  forward?: { at: string }
  /** This state's build records commitStartedAt (an older one did not: its commit step's log time stands for it). */
  recordsCommitStart?: true
  /** A takeover rolled back on something that may pass (its re-check, a witness out of reach): the watch tries again. */
  rollbackKind?: 'not-now'
  /** A takeover's job started again after it ended part way (takeover-watch.ts takeoverUnderWay): how often, the last when. */
  resumes?: { n: number; at: string }
  offlineChecked?: boolean
  /** What the copy held as it became the home (self-check.ts readCopyFacts): the trial compares with it, never with the old home. */
  copyFacts?: import('./self-check.js').CopyFacts
  outcomeUnknown?: string[]
  serviceRole?: RoleStep
  /** Tests only, from the ticket. */
  test?: { killAt?: string; skipLedgerRewrite?: boolean }
  /** An automatic takeover, not a switch (takeover.ts): `handover` is then the gone machine's record its grant goes over. */
  takeover?: import('./takeover.js').TakeoverInfo
}

export class SwitchRefused extends Error {
  constructor(message: string) { super(message); this.name = 'SwitchRefused' }
}

/**
 * The target job stopped with its promoted home in place (TargetState.held): not a rollback, and not a failure a
 * step's catch turns into one. The job ends; `--resume` decides again.
 */
export class StayPut extends SwitchRefused {
  constructor(message: string) { super(message); this.name = 'StayPut' }
}

/**
 * A step that failed: before the commit the job rolls back, after it it stops and says how to go on. `not-now`: a
 * takeover's rollback that may pass, which its watch tries again (takeover-watch.ts).
 */
export class StepFailed extends Error {
  constructor(message: string, readonly kind?: 'not-now') { super(message); this.name = 'StepFailed' }
}

export function switchStateFile(home: string): string {
  return path.join(switchDir(home), 'switch-state.json')
}

/** The source job's state in the old leader's home. */
export function readSwitchState(home: string): SwitchState | null {
  try { return JSON.parse(fs.readFileSync(switchStateFile(home), 'utf8')) as SwitchState } catch { return null }
}

/** The target job's state in the new leader's standby folder. */
export function readTargetState(standbyDir: string, switchId: string): TargetState | null {
  return readSwitchFile<TargetState>(standbyDir, targetStateName(switchId))
}

export const SOURCE_FINAL = new Set<SourceStep>(['done', 'rolled-back'])
export const TARGET_FINAL = new Set<TargetStep>(['done', 'rolled-back'])

/** The env word that opens the test knobs of a switch (where a job dies, the ledger control, a pause): set only by a rehearsal's launchers and a test. */
export const TEST_KNOBS_ENV = 'WALNUT_LEADER_SWITCH_TEST_KNOBS'

/** The env words of a rehearsal that change a switch's control flow or the version it claims, each read through gatedKnob or gatedVersion: a rehearsal sets TEST_KNOBS_ENV beside any of them (scripts/leader-switch/world.ts withTestKnobs). */
export const SWITCH_JOB_KNOB_VARS = [
  'WALNUT_LEADER_SWITCH_KILL_AT', 'WALNUT_LEADER_SWITCH_SKIP_LEDGER_REWRITE', 'WALNUT_LEADER_SWITCH_PAUSE_AFTER_FIRST_BATCH_MS',
  'WALNUT_LEADER_SWITCH_FAKE_VERSION', 'WALNUT_LEADER_SWITCH_SOURCE_VERSION',
] as const

/**
 * A test knob's value, when the test gate is open in `env` (WALNUT_LEADER_SWITCH_TEST_KNOBS=1); otherwise nothing, and
 * one warning line naming the knob: a machine whose env carries a knob by accident (a job started from a rehearsal's
 * shell) runs its switch on, never kills it part way.
 */
export function gatedKnob<T>(env: NodeJS.ProcessEnv, knob: string, value: T | undefined, warn: (line: string) => void): T | undefined {
  if (value === undefined) return undefined
  if (env[TEST_KNOBS_ENV] === '1') return value
  warn(`ignoring the test knob ${knob}: it takes effect only with ${TEST_KNOBS_ENV}=1 in this process's env`)
  return undefined
}

const warnedVersionKnobs = new Set<string>()

/** Tests: forget which version words were logged. */
export function resetGatedVersionWarnings(): void { warnedVersionKnobs.clear() }

/**
 * The version a rehearsal makes a server or job claim (WALNUT_LEADER_SWITCH_FAKE_VERSION for a server's answers and
 * the tickets it writes, WALNUT_LEADER_SWITCH_SOURCE_VERSION for the source job's record): only with the test gate
 * open in `env`, else nothing and the caller's own version stands (gatedKnob). The version check compares these, so a
 * stray value must never let a real switch pass a program that does not fit. Callers that run per request give no
 * `warn`: the line then goes to the log once per process.
 */
export function gatedVersion(env: NodeJS.ProcessEnv, name: 'WALNUT_LEADER_SWITCH_FAKE_VERSION' | 'WALNUT_LEADER_SWITCH_SOURCE_VERSION', warn?: (line: string) => void): string | undefined {
  return gatedKnob(env, name, env[name] || undefined, (line) => {
    if (warn) { warn(line); return }
    if (warnedVersionKnobs.has(name)) return
    warnedVersionKnobs.add(name)
    log.web.warn(line)
  })
}

/** Tests only: the job dies here as a crash would (SIGKILL: no cleanup runs). `killAt` may name several, comma-separated (one per job). */
export function killPoint(killAt: string | undefined, name: string): void {
  if (killAt !== undefined && killAt.split(',').includes(name)) process.kill(process.pid, 'SIGKILL')
}

/**
 * A record of the new holder above this switch's handover: the switch committed. Its renew or
 * grant names it the holder; its release (a planned stop of the new leader) names no holder,
 * but only a holder releases, so it committed too.
 */
export function committedRecord(standing: Pick<PermitRecord, 'number' | 'kind' | 'holder' | 'by'> | null | undefined, st: { handover?: number; to: string }): boolean {
  if (!standing || standing.number <= (st.handover ?? 0)) return false
  if (standing.kind === 'release') return standing.by === st.to
  return standing.holder === st.to && standing.kind !== 'handover'
}

/**
 * What the target job does when it would give up on its commit once the commit's server started (that server stopped
 * first, so what the witnesses hold next is final). Rolling back moves the promoted home aside: whatever this machine
 * wrote and sent under its commit would then exist only in the moved-aside folder, while every witness that took its
 * record keeps the old leader from leading again. So:
 *
 *   the read shows its commit (committedRecord)                    forward
 *   its own server held a record at a majority (`acted`, its       forward on that record when no record stands at a
 *   lease in the home's may-act.jsonl) and the read shows none     majority now (a renew cut off part way leaves the
 *                                                                  witnesses on different records)
 *   it acted, but the read shows another record at a majority      hold: a person decides
 *   or acted with no record number (a door line, no lease line)
 *   nothing stands at a majority, or no majority answers, and the   hold: whether it committed is not known
 *   commit's server ran
 *   otherwise (a read that shows the handover, or another record,  roll back: its commit never stood (numbers only grow
 *   and it never acted; or no commit server ran)                   at a witness, so a record of this machine that stood
 *                                                                  at a majority is above anything a majority shows)
 *
 * tests/core/leader/switch/commit-unseen.test.ts walks every history of the commit's records over three witnesses and
 * checks that neither this rule nor the old leader's cancel ever gives up a commit that stood.
 */
export function commitOutcome(o: {
  standing: PermitRecord | null | undefined
  st: { handover?: number; from: string; to: string }
  acted: { record?: number; at: string } | null
  commitStarted: boolean
}): { decision: 'forward'; record: number; why: string } | { decision: 'hold'; kind: 'acted' | 'unknown'; why: string } | { decision: 'roll-back'; why: string } {
  const { standing, st, acted } = o
  if (committedRecord(standing, st)) return { decision: 'forward', record: standing!.number, why: `record ${standing!.number} of ${st.to} stands at a majority` }
  const shown = standing === undefined ? 'no record at a majority of the witnesses' : standing === null ? 'no record at all' : `record ${standing.number} (${standing.kind} by ${standing.by}) at a majority`
  if (acted) {
    if (acted.record !== undefined && standing === undefined) {
      return { decision: 'forward', record: acted.record, why: `${st.to}'s server held record ${acted.record} at a majority of the witnesses from ${acted.at} (its outward doors opened), so the commit stood; the witnesses now show ${shown}` }
    }
    return { decision: 'hold', kind: 'acted', why: `${st.to}'s server held the write permission from ${acted.at}${acted.record !== undefined ? ` (record ${acted.record})` : ''} and its outward doors opened, but the witnesses now show ${shown}: what it wrote is only in its home, so the home stays in place and a person decides` }
  }
  if (o.commitStarted && standing === undefined) return { decision: 'hold', kind: 'unknown', why: `the commit's server ran and the witnesses show ${shown}, so it is not known whether ${st.to} committed: the home stays in place, and \`walnut leader switch --resume\` on ${st.to} goes forward over it once its records ran out (this home holds all the old leader wrote before its final mark)` }
  return { decision: 'roll-back', why: shown }
}

/**
 * What a target job that stopped with its home in place says (the command's last line, `--status`).
 */
export function heldMessage(t: Pick<TargetState, 'to' | 'targetHome' | 'held'>): string {
  return `${t.to} stopped with its new home in place (${t.targetHome}), not rolled back: ${t.held?.why ?? 'its commit is not known'}. \`walnut leader switch --resume\` on ${t.to} decides again from what the witnesses hold then: forward once they show its commit, rolled back only once they show it never stood (the old leader takes the lead back only once they show its handover)`
}

/** The handover of this switch is what the witnesses hold. */
export function handoverStanding(standing: PermitRecord | null | undefined, st: { from: string; to: string; handover?: number }): boolean {
  return !!standing && standing.kind === 'handover' && standing.from === st.from && standing.to === st.to && (st.handover === undefined || standing.number === st.handover)
}

/**
 * How long a server may take to hold the permission when the record standing was written by a
 * process that is gone: the witness's hold of it, the grant's back-off, and some room.
 */
export function takeBackMs(settings: LeaderSwitchSettings): number {
  const p = settings.params
  return p.validMs + p.witnessMarginMs + p.backoffMaxMs + 30_000
}

export function accountHomes(st: { sourceAccountHome?: string; targetAccountHome?: string }): { previousAccountHome?: string; accountHome?: string } {
  return { ...(st.sourceAccountHome ? { previousAccountHome: st.sourceAccountHome } : {}), ...(st.targetAccountHome ? { accountHome: st.targetAccountHome } : {}) }
}

export function freeBytes(dir: string): number | null {
  try {
    let d = dir
    while (!fs.existsSync(d)) d = path.dirname(d)
    const s = fs.statfsSync(d)
    return Number(s.bavail) * Number(s.bsize)
  } catch { return null }
}

export async function waitDoorsOpen(side: SwitchSide, timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const r = await side.api('GET', '/api/leader/status').catch(() => null)
    if ((r?.json as { permit?: { mayAct?: boolean } } | null)?.permit?.mayAct) return true
    await new Promise((res) => setTimeout(res, 250))
  }
  return false
}

/** One step of a job's state: written durably before the step runs, its line printed. */
export function stepLogger<S extends { step: string; log: StepLog[] }>(st: S, write: (st: S) => void, out: (line: string) => void): (step: S['step'], note?: string) => void {
  return (step, note) => {
    st.step = step
    st.log.push({ step: step as SwitchStep, at: new Date().toISOString(), ...(note ? { note } : {}) })
    write(st)
    out(`${step}${note ? `: ${note}` : ''}`)
  }
}

/**
 * Mail sends the old leader claimed (`sending`) or could not settle (`unknown`): the new
 * leader's ledger has them as they were, its reaper makes `sending` into `unknown`, and none
 * is ever sent again. Listed for a person to check.
 */
export function listUnsettledSends(home: string): string[] {
  return mailSendRows(home, ['sending', 'unknown']).map((r) => `mail ${r.key} (${r.state})`)
}

/**
 * The mail send rows of a home in these states, from every mail database under its plugins (read only): their
 * idempotency key is the op id's tail (`mail:<key>`, doors.ts mail-send). Also how an automatic takeover's tail
 * tells which sends the old leader saw leave (takeover-tail.ts).
 */
export function mailSendRows(home: string, states: readonly string[]): Array<{ key: string; state: string; file: string }> {
  const out: Array<{ key: string; state: string; file: string }> = []
  const root = path.join(home, 'plugins')
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (e.isFile() && e.name.endsWith('.sqlite')) out.push(...sendRowsIn(p, states))
    }
  }
  walk(root, 0)
  return out
}

function sendRowsIn(file: string, states: readonly string[]): Array<{ key: string; state: string; file: string }> {
  if (!states.length) return []
  try {
    const db = new Database(file, { readonly: true })
    try {
      const cols = (db.prepare("SELECT name FROM pragma_table_info('sends')").all() as { name: string }[]).map((c) => c.name)
      if (!cols.includes('idempotency_key') || !cols.includes('state')) return []
      const rows = db.prepare(`SELECT idempotency_key AS k, state FROM sends WHERE state IN (${states.map(() => '?').join(', ')})`).all(...states) as { k: string; state: string }[]
      return rows.map((r) => ({ key: r.k, state: r.state, file }))
    } finally { db.close() }
  } catch { return [] }
}

/** A cancel asked for by hand (`--cancel`): each job looks for it between its steps. */
export function sourceCancelFile(home: string): string {
  return path.join(switchDir(home), 'cancel-request.json')
}
export const targetCancelName = (id: string) => `${id}.cancel.json`

/** What the record and the command say of a cancel that came after the final mark (SwitchState.cancelTooLate); '' when none did. */
export function lateCancelWords(st: Pick<SwitchState, 'from' | 'to' | 'cancelTooLate'>): string {
  return st.cancelTooLate ? `the cancel asked at ${st.cancelTooLate} came too late: ${st.from}'s final mark was out and ${st.to}'s commit stood` : ''
}

/**
 * Both jobs' states of the switch from `home`, as one, when the target's standby folder is on this
 * computer (one machine; elsewhere `target` is null): the step is the source's, or the target's while it
 * is not done after the source is; the downtime and the sends of unknown outcome are the target's.
 */
export interface SwitchOutcomeView extends Omit<SwitchState, 'step'> {
  step: SwitchStep
  target: TargetState | null
  downtimeMs?: number
  outcomeUnknown?: string[]
}

export function readSwitchOutcome(home: string): SwitchOutcomeView | null {
  const src = readSwitchState(home)
  if (!src) return null
  const tgt = readTargetState(src.standbyDir, src.id)
  const step: SwitchStep = src.step === 'done' && tgt && tgt.step !== 'done' ? tgt.step : src.step
  const log = [...src.log, ...(tgt?.log ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return { ...src, step, log, target: tgt, ...(tgt?.downtimeMs !== undefined ? { downtimeMs: tgt.downtimeMs } : {}), ...(tgt?.outcomeUnknown ? { outcomeUnknown: tgt.outcomeUnknown } : {}) }
}
