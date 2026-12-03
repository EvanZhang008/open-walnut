/**
 * The target job: the new leader's half of a switch, run on its machine (flow.ts has the whole
 * shape). Started by the old leader's server over its copy link (peer.ts) once the handover stands,
 * or with `--resume` by a person on this machine. Its only input is the ticket under this machine's
 * standby folder; its state is beside it (ticket.ts), never in a home.
 *
 * It never promotes without the final mark, starts no commit after the ticket's deadline, and from
 * the commit on only goes forward. Check mode (`--check`) is the candidate's preflight: it reads,
 * writes its report, and changes nothing.
 */
import fs from 'node:fs'
import path from 'node:path'
import { getVersion } from '../../version.js'
import { APPLY_MAX_MS, batchUnderWay, verifyStandby, StandbyTarget, standbyStatus, type BatchUnderWay } from '../../standby/index.js'
import { majorityOf, type PermitRecord } from '../permit/types.js'
import { actedSince, appendHistory, lockHolder, promotedFile, readMarker, readPromoted, summarize, takeJobLock, writePromoted } from './records.js'
import { demoteTrialHome, moveRoots, promoteCopy } from './promote.js'
import { dropFence } from '../../standby/fence.js'
import { SESSION_HOSTS_FILE, SESSION_HOSTS_MARK_TABLE, sessionHostsMarked } from './session-hosts.js'
import { machineFactsFiles } from './machine-facts.js'
import { carryTargetDir } from '../../standby/target-files.js'
import { homePathRules } from './home-path-rules.js'
import { offlineCheck, onlineCheck, readCopyFacts } from './self-check.js'
import { LocalSide, type SwitchSide } from './side.js'
import { isRemoteWitness, machineById, readCopySwitchConfig, readHomeSwitchConfig, type LeaderSwitchSettings } from './settings.js'
import { makeWitnessReader, type WitnessReading } from './witness-reader.js'
import { commitReach, reachedHolding, reachSentence, relayNeed } from './witness-reach.js'
import { permitHolderId } from './machine-id.js'
import {
  checkReportName, finalMarkName, readSwitchFile, removeSwitchClaim, switchFolder, ticketName, targetStateName, validFinalMark, validTicket, writeSwitchClaim, writeSwitchFile,
  type CheckReport, type CheckParts, type FinalMark, type SwitchTicket,
} from './ticket.js'
import {
  StayPut, StepFailed, SwitchRefused, TARGET_FINAL, accountHomes, commitOutcome, committedRecord, freeBytes, gatedKnob, gatedVersion, handoverStanding, heldMessage, killPoint, listUnsettledSends, readTargetState, stepLogger, takeBackMs, targetCancelName, waitDoorsOpen,
  type TargetState, type TargetStep,
} from './flow.js'
import { notesAccessOf, writeSwitchNote, type NotesAccess } from './switch-notes.js'
import { applyServiceRole, serviceLeadRefusalHere, writeSwitchPointer, type SetServiceRole } from './service-role.js'
import { instanceIdAt } from '../../device-store.js'
import { clause } from '../../../utils/format.js'
import { serviceInstallRoot } from '../../server-role.js'
import { SESSION_STORE_FORMATS } from '../../session-prompts.js'
import { checkTakeoverAgain, promoteFenced, recordTakeover, takeoverTooLate, TAKEOVER_COMMIT_WINDOW_MS } from './takeover-job.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * A rolled-back target's handed-over home runs as its standby again, started by this job: only when it is
 * handed over (its marker back in place) and no host's one Walnut service runs this machine. A service
 * (this job's env names its install root, as the service-role step reads it) is started again by its
 * launcher, boots as the standby and holds the runtime itself; a second process the job started beside it
 * would race it for the home and the daemon dir.
 */
export function standbyAfterRollback(home: string, installRoot: () => string | null = serviceInstallRoot): boolean {
  return readMarker(home)?.state === 'handed-over' && !installRoot()
}
/** The candidate's copy must hold a batch at most this old (its moment by the old leader's clock). */
const RECENT_BATCH_S = 5 * 60
/**
 * Seconds since the copy's last batch landed: whether its batches still come. From when the target made it
 * current, not from the batch's moment: a whole-home batch after a switch takes minutes, and its moment is that
 * long before it lands (the 2026-11-24 rehearsal: a 20 GB batch landed 490 s after its moment, and the switch
 * right after it was refused as "is the standby running?"). An older state without the time: the moment.
 */
export function sinceLanded(s: { ageSeconds: number | null; committedAt: string | null }, now = Date.now()): number {
  if (s.committedAt) return Math.max(0, Math.round((now - Date.parse(s.committedAt)) / 1000))
  return s.ageSeconds ?? Infinity
}

/** A batch under way at the copy that moved this recently is running, however long it has taken. */
export const UNDER_WAY_MOVED_S = 120

const secsSince = (iso: string, now: number) => Math.max(0, Math.round((now - Date.parse(iso)) / 1000))

/**
 * The copy's batches stopped coming, or one is still on its way: what the candidate's check says when the last
 * batch landed more than RECENT_BATCH_S ago, or null when it is recent. The copy's own disk tells them apart
 * (standby/under-way.ts), by progress only (chunks arriving, a running apply), never by a batch's start alone:
 *
 *   progress within UNDER_WAY_MOVED_S   "not caught up yet, but its standby runs": wait (a slow link, the batch
 *                                       after a batch of the whole home; the 2026-11-25 rehearsal: a 20 Mbit/s
 *                                       batch ran past 300 s, and the check called it not running)
 *   batches begin, nothing arrives      every remote batch writes its init's export first, a void one too: a
 *                                       runner whose batches all void and bring no chunk reads so, not as "wait"
 *   no trace at all, or none lately     "is the standby running?"
 *
 * Two kinds are told to wait and may never land: an apply stuck with a live process and heartbeat (its run time is
 * in the message; the daemon ends it at APPLY_MAX_MS, 2 h, and then it is no progress), and batches that bring
 * chunks but void each time.
 *
 * `underWay` 'unknown': an older copy state with no landing time (committedAt), where the batch's own moment, by
 * the leader's clock, would count that batch's own chunks as under way: not looked for.
 */
export function staleCopyProblem(status: { ageSeconds: number | null; committedAt: string | null }, underWay: BatchUnderWay | null | 'unknown', now = Date.now()): string | null {
  const landed = sinceLanded(status, now)
  if (landed <= RECENT_BATCH_S) return null
  const head = `the standby copy's last batch landed ${landed} s ago (more than ${RECENT_BATCH_S} s)`
  if (underWay === 'unknown') return `${head}: is the standby running on the leader? (this copy's state does not say when its batch landed, so a batch under way here is not looked for)`
  if (!underWay) return `${head}, and no batch is under way here (nothing received since it landed): is the standby running on the leader?`
  const got = `${underWay.chunks} chunk(s), ${(underWay.bytes / 1_048_576).toFixed(1)} MB received${underWay.applyingSince ? `, its apply running for ${secsSince(underWay.applyingSince, now)} s (the daemon ends one at ${APPLY_MAX_MS / 3_600_000} h)` : ''}`
  const moved = underWay.progressAt ? secsSince(underWay.progressAt, now) : null
  if (moved !== null && moved <= UNDER_WAY_MOVED_S) return `${head}, so the copy is not caught up yet, but its standby runs: a batch has been under way here for ${secsSince(underWay.since, now)} s (since ${underWay.since}; ${got}, the last ${moved} s ago). A batch over a slow link, or the one after a batch of the whole home, takes this long: wait for it to land, then try again`
  const begun = secsSince(underWay.lastAt, now)
  if (begun <= UNDER_WAY_MOVED_S) return `${head}, and batches still begin here (the last ${begun} s ago) but bring nothing: ${moved === null ? 'no chunk arrived' : `no chunk arrived and no apply ran for ${moved} s`} since ${underWay.since} (${got}). The leader's batches may all be void: see its Walnut Health and its log ("standby: batch void")`
  return `${head}, and the batch that began here at ${underWay.since} has not moved for ${moved ?? begun} s (${got}): is the standby running on the leader, and does its link to this machine carry?`
}

export function targetLockFile(standbyDir: string, switchId: string): string {
  return path.join(switchFolder(standbyDir), `${switchId}.lock`)
}

/** The pid of the target job of `switchId` while it runs. */
export function targetJobRunning(standbyDir: string, switchId: string): number | null {
  return lockHolder(targetLockFile(standbyDir, switchId))
}

export interface TargetJobOptions {
  standbyDir: string
  switchId: string
  /** The candidate's check only: read, report, change nothing. */
  check?: boolean
  env?: NodeJS.ProcessEnv
  out?: (line: string) => void
  /** This machine (default: LocalSide of the machine the copy's config names for this machine's id). */
  side?: SwitchSide
  /** Tests: the witnesses as this machine reads them, the notes, the service role, where it dies (a test kill point). */
  readWitnesses?: () => Promise<WitnessReading>
  notes?: NotesAccess | null
  setServiceRole?: SetServiceRole
  /** Tests: whether this machine's service can lead (default: its launcher's good version, asked). */
  serviceLeadRefusal?: () => Promise<string | null>
  diesAt?: (name: string) => void
  /** How long the handover may take to show at this machine's majority (default 10 s). */
  handoverSeenMs?: number
}

/** The new leader's settings: from the copy while it is one, from the promoted home after. */
function settingsAt(standbyDir: string, targetHome: string): LeaderSwitchSettings {
  for (const home of [path.join(standbyDir, 'copy'), targetHome]) {
    const cfg = readHomeSwitchConfig(home)
    if (cfg.settings) return cfg.settings
  }
  throw new SwitchRefused(`neither the standby copy nor ${targetHome} has a leader_switch section the new leader would read`)
}

function configHome(standbyDir: string, targetHome: string): string {
  const copy = path.join(standbyDir, 'copy')
  return fs.existsSync(path.join(copy, 'config.yaml')) ? copy : targetHome
}

export async function runTargetJob(o: TargetJobOptions): Promise<TargetState | CheckReport> {
  const env = o.env ?? process.env
  const out = o.out ?? (() => {})
  if (o.check) return runCheck(o, env, out)
  let release: () => void
  try { release = takeJobLock(targetLockFile(o.standbyDir, o.switchId), `the target job of switch ${o.switchId} runs`) } catch (err) { throw new SwitchRefused((err as Error).message) }
  try {
    return await runLocked(o, env, out)
  } finally {
    release()
  }
}

/** The candidate's own preflight (docs/reference/leader-switch.md, "The preflight from the candidate's side"). */
async function runCheck(o: TargetJobOptions, env: NodeJS.ProcessEnv, out: (line: string) => void): Promise<CheckReport> {
  const problems: string[] = []
  const copy = path.join(o.standbyDir, 'copy')
  const me = permitHolderId(env)
  const report: CheckReport = { switchId: o.switchId, machine: me, ok: false, problems, version: gatedVersion(env, 'WALNUT_LEADER_SWITCH_FAKE_VERSION', out) || getVersion(), storeFormats: { ...SESSION_STORE_FORMATS }, at: '' }
  // Each part apart too (CheckReport.checks), for the window's readiness rows; `problems` stays the whole answer.
  const checks: CheckParts = {}
  const read: NonNullable<CheckReport['read']> = {}
  report.checks = checks
  report.read = read
  const fail = (part: keyof CheckParts, why: string) => { problems.push(why); checks[part] ??= why }
  // The part being checked: an error thrown in it refuses that part, so no part it never reached reads as passed.
  let at: keyof CheckParts = 'setup'
  try {
    const cfg = await readCopySwitchConfig(copy)
    if (!cfg.flag || !cfg.settings) { checks.setup = 'the standby copy\'s config.yaml does not have the experiment and leader_switch set: the new leader would not hold the permission'; throw new Error(checks.setup) }
    const self = machineById(cfg.settings, me ?? '')
    if (!self) { checks.setup = `this machine (${me ?? 'no id'}) is not one of leader_switch.machines`; throw new Error(checks.setup) }
    checks.setup = null
    const side = o.side ?? new LocalSide(self)
    at = 'server'
    checks.server = null
    if (side.runningServer()) fail('server', `a server already runs on the new leader's home ${self.home}`)
    // The copy: complete and recent (its batches still come). The old leader's server verified it just before.
    at = 'copy'
    const status = await standbyStatus(o.standbyDir)
    checks.copy = null
    read.copy = { batch: status.batch, takenAt: status.takenAt, landedAgoS: status.batch === null ? null : sinceLanded(status), bytes: status.bytes }
    if (status.batch === null) fail('copy', `the standby copy ${o.standbyDir} holds no complete batch yet`)
    else {
      const stale = staleCopyProblem(status, sinceLanded(status) <= RECENT_BATCH_S ? null : status.committedAt ? await batchUnderWay(o.standbyDir, status.committedAt) : 'unknown')
      if (stale) fail('copy', stale)
    }
    at = 'disk'
    const free = freeBytes(self.home)
    const need = Math.max(1024 ** 3, status.bytes * 0.2)
    checks.disk = null
    read.disk = { freeBytes: free, needBytes: need }
    if (free !== null && free < need) fail('disk', `only ${(free / 1024 ** 3).toFixed(1)} GB free where the new home goes; ${(need / 1024 ** 3).toFixed(1)} GB needed`)
    at = 'reach'
    const reach = await side.reachWitnesses(copy)
    const need2 = majorityOf(cfg.settings.witnesses.map((w) => w.id))
    checks.reach = null
    read.reach = { answered: reach.witnesses.filter((w) => w.answered).length, alone: commitReach(reach), need: need2, of: cfg.settings.witnesses.length }
    if (!reach.majority) fail('reach', `the new leader cannot reach a majority of the witnesses on its own: ${reachSentence(reach, cfg.settings.witnesses.length)} (${need2} needed)`)
    // The host link to the leader (leader-relay.ts) closes at the old leader's switch stop, before this machine's
    // commit: the commit needs a majority without it (docs/reference/leader-switch.md, "The leader relay ends at the stop").
    else if (commitReach(reach) < need2) {
      const via = reach.witnesses.filter((w) => w.answered && w.way === 'host-link').map((w) => w.id)
      fail('reach', `the new leader reaches a majority of the witnesses only through its host link to the leader (${via.join(', ')}), which closes at the old leader's stop, before the commit: without it ${commitReach(reach)} of ${cfg.settings.witnesses.length} answer (${need2} needed). This machine needs a witness of its own, or direct doors to a majority: ${reachSentence(reach, cfg.settings.witnesses.length)}`)
    } else {
      // A relay (witness-relay.ts) stands after the old leader's stop, so the commit can count it. This phase a switch
      // whose commit needs one (a machine with no witness of its own, the Mac) stays refused unless relay_commit lifts it.
      const rn = relayNeed(reach, need2)
      const relayed = reach.witnesses.filter((w) => w.answered && w.way === 'relay').map((w) => `${w.id} through ${w.via}`)
      if (rn.needsRelay && !cfg.settings.relayCommit) {
        fail('reach', `the new leader's commit majority needs a relay (${relayed.join(', ')}): without it ${rn.without} of ${cfg.settings.witnesses.length} answer (${need2} needed). A switch to a machine that reaches a majority only through a relay is refused in this phase (leader_switch.relay_commit is off): ${reachSentence(reach, cfg.settings.witnesses.length)}`)
      }
      if (rn.onePath) {
        const v = rn.onePath.via
        report.notes = [`the commit majority goes through ${v}'s door alone (${v} itself, and ${relayed.join(', ')}): with ${v} down this machine reaches only the witnesses it dials itself, ${rn.onePath.left} of ${cfg.settings.witnesses.length} (${need2} needed)`]
      }
    }
    report.reach = reach.witnesses.map((w) => ({ id: w.id, answered: w.answered, way: w.way, ...(w.via ? { via: w.via } : {}), held: summarize(w.held ?? null), why: w.why }))
  } catch (err) {
    // Over a part marked passed before the throw too (the copy's batchUnderWay after checks.copy = null).
    const why = (err as Error).message
    problems.push(why)
    if (!checks[at]) checks[at] = why
  }
  report.ok = problems.length === 0
  report.at = new Date().toISOString()
  writeSwitchFile(o.standbyDir, checkReportName(o.switchId), report)
  out(`check: ${report.ok ? 'ok' : problems.join('; ')}`)
  for (const n of report.notes ?? []) out(`check note: ${n}`)
  return report
}

function newTargetState(standbyDir: string, t: SwitchTicket): TargetState {
  return {
    id: t.switchId, from: t.from, to: t.to, standbyDir, sourceHome: t.sourceHome, targetHome: t.targetHome, reverseStandbyDir: t.reverseStandbyDir,
    ...(t.reverseStandbyHost ? { reverseStandbyHost: t.reverseStandbyHost } : {}), ...(t.targetHostKey ? { targetHostKey: t.targetHostKey } : {}),
    ...(t.sourceNetEndpoint ? { sourceNetEndpoint: t.sourceNetEndpoint } : {}), ...(t.oldMachineService ? { oldMachineService: t.oldMachineService } : {}),
    ...(t.sourceAccountHome ? { sourceAccountHome: t.sourceAccountHome } : {}), ...(t.targetAccountHome ? { targetAccountHome: t.targetAccountHome } : {}),
    sourceVersion: t.sourceVersion, ...(t.sourceHomeOnHosts ? { sourceHomeOnHosts: t.sourceHomeOnHosts } : {}),
    handover: t.handover, commitDeadline: t.commitDeadline, step: 'wait-mark', log: [], recordsCommitStart: true, ...(t.test ? { test: t.test } : {}),
    ...(t.takeover ? { takeover: t.takeover } : {}),
  }
}

const PRE_COMMIT = new Set<TargetStep>(['wait-mark', 'promote', 'trial', 'commit'])
/** How far before the commit's start a line of this machine's may-act log still counts (a wall clock stepped back). */
const ACTED_SLACK_MS = 5_000
/** How long past the commit window a commit start already running may take to reach its majority. */
const COMMIT_GRACE_MS = 30_000

async function runLocked(o: TargetJobOptions, env: NodeJS.ProcessEnv, out: (line: string) => void): Promise<TargetState> {
  let st = readTargetState(o.standbyDir, o.switchId)
  if (!st) {
    const t = readSwitchFile<SwitchTicket>(o.standbyDir, ticketName(o.switchId))
    if (!validTicket(t, o.switchId)) throw new SwitchRefused(`no ticket for switch ${o.switchId} in ${switchFolder(o.standbyDir)}: only the old leader's server writes one, at its handover`)
    st = newTargetState(o.standbyDir, t)
  } else if (TARGET_FINAL.has(st.step)) {
    return st
  } else {
    out(`resuming the target job of switch ${st.id} at ${st.step}${st.held ? ` (it stopped with its home in place: ${st.held.why})` : ''}`)
    // Tests: a kill point dies once, at the first run (a resume runs on past it).
    if (st.test?.killAt) delete st.test.killAt
  }
  // A held job's --resume decides again from what the witnesses hold now (the cancel step), and may go forward over
  // a split nobody can read (commitOutcome 'unknown', once a run). Held again if not.
  const heldAtStart = !!st.held
  delete st.held
  let forwardTried = false
  const s = st
  const settings = settingsAt(o.standbyDir, s.targetHome)
  const self = machineById(settings, s.to)
  if (!self) throw new SwitchRefused(`machine ${s.to} is not in leader_switch.machines`)
  const side = o.side ?? new LocalSide(self)
  // The trial server a hold left serving this machine's witness door: stopped before the job goes on.
  if (heldAtStart) await side.stopServer()
  // Tests only: the ticket's knobs count only with WALNUT_LEADER_SWITCH_TEST_KNOBS=1 in this job's env (else a log line).
  const killAt = gatedKnob(env, 'the ticket test.killAt', s.test?.killAt, out)
  const skipLedger = gatedKnob(env, 'the ticket test.skipLedgerRewrite', s.test?.skipLedgerRewrite === true ? true : undefined, out) === true
  const diesAt = o.diesAt ?? ((name: string) => killPoint(killAt, name))
  const save = stepLogger(s, (x) => writeSwitchFile(o.standbyDir, targetStateName(x.id), x), out)
  const notes = o.notes !== undefined ? o.notes : await notesAccessOf(configHome(o.standbyDir, s.targetHome), env).catch(() => null)
  const note = (step: string, why?: string) => notes ? writeSwitchNote(notes, { switchId: s.id, machine: s.to, step, ...(why ? { why } : {}) }).catch(() => 0) : Promise.resolve(0)
  // The service's start hook finds this switch's record through it (service-role.ts).
  writeSwitchPointer({ switchId: s.id, side: 'target', stateFile: path.join(switchFolder(o.standbyDir), targetStateName(s.id)) }, env)
  // Its own ways (a and b, and while the old leader runs its host link): this machine has no leader link, and the
  // old leader may be gone. The check made sure a majority stands without the host link (commitReach).
  const read = o.readWitnesses ?? makeWitnessReader(`${s.to}-target-job`, settings, () => (side.runningServer() ? [{ api: (m: string, p: string) => side.api(m, p) }] : []), async () => {
    const r = await side.reachWitnesses(configHome(o.standbyDir, s.targetHome)).catch(() => null)
    return r?.majority ? { standing: r.standing, answered: r.answered } : null
  })
  const readStanding = async (): Promise<PermitRecord | null | undefined> => (await read().catch(() => ({ standing: undefined, answered: 0 }))).standing
  const fail = (why: string): never => { throw new StepFailed(why) }
  const notNow = (why: string): never => { throw new StepFailed(why, 'not-now') }
  const cancelAsked = () => !!readSwitchFile(o.standbyDir, targetCancelName(s.id))
  // Whether this machine's server held the permission since the commit's server first started (its may-act log, in
  // the promoted home): from then on whatever it wrote and sent is only in this home.
  // When the commit's server first started. A state an older build wrote does not record it: from the commit step's
  // first log line (the trial's server, stopped before it, never held the permission).
  const commitSince = (): string | undefined => s.commitStartedAt ?? (s.recordsCommitStart ? undefined : s.log.find((l) => l.step === 'commit')?.at)
  // A few seconds of slack for a wall clock that stepped back.
  const acted = () => {
    const since = commitSince()
    return since ? actedSince(s.targetHome, s.to, Date.parse(since) - ACTED_SLACK_MS) : null
  }
  // The job ends with the promoted home in place, saying why (commitOutcome 'hold'): no rollback, a note, and --resume.
  const stayPut = async (why: string): Promise<never> => {
    // This machine's witness stays reachable while it is held: its door is served by a Walnut server, so the switch's
    // own trial server (every outward door closed, it never leads) runs on the held home. Without it a held machine
    // takes one witness of the list away from both sides until a --resume.
    let door = ''
    if (settings.witnesses.some((w) => isRemoteWitness(w) && w.machine === s.to) && !side.runningServer()) {
      const r = await side.startServer('trial', 120_000, undefined, s.id).catch((err: Error) => ({ ok: false, why: err.message }))
      door = r.ok ? '; this machine\'s witness door stays up (a trial server, which never leads)' : `; this machine's witness door is down: its trial server did not start (${r.why})`
    }
    s.held = { at: new Date().toISOString(), why: `${why}${door}` }
    writeSwitchFile(o.standbyDir, targetStateName(s.id), s)
    out(`held: ${s.held.why}`)
    await note('held', why)
    throw new StayPut(heldMessage(s))
  }
  // A takeover's window protects nothing (no old leader waits to take the lead back; the witnesses decide the grant):
  // a long one, fresh at each start of its job before the commit, so a reboot or a large home's trial does not end it.
  // What bounds a takeover is the witnesses' hour for the old leader's slots (takeoverTooLate, before the commit).
  if (s.takeover && PRE_COMMIT.has(s.step)) s.commitDeadline = new Date(Date.now() + Math.max(settings.commitWindowMs, TAKEOVER_COMMIT_WINDOW_MS)).toISOString()
  const deadline = Date.parse(s.commitDeadline)
  if (!readTargetState(o.standbyDir, s.id)) save('wait-mark', s.takeover ? `takeover from ${s.from}: its record ${s.handover} ran out, commit before ${s.commitDeadline}` : `ticket of ${s.from}: handover ${s.handover}, commit before ${s.commitDeadline}`)
  // An automatic takeover: the record it goes over still stands (no later record of anyone); a switch: its handover.
  const ours = (standing: PermitRecord | null | undefined) => (s.takeover ? !!standing && standing.number === s.handover : handoverStanding(standing, s))

  for (;;) {
    try {
      if (cancelAsked() && PRE_COMMIT.has(s.step) && s.step !== 'commit') { s.rollbackWhy ??= 'cancelled by hand'; save('cancel', 'cancelled by hand'); continue }
      switch (s.step) {
        case 'wait-mark': {
          if (s.takeover) {
            // No final mark comes from a machine that is gone: what the watch decided is checked again, now.
            // What fails here may pass (a verdict, a witness out of reach, the copy's verify): tried again; what the
            // re-check says is final (past the witnesses' hour) stays final.
            const c = await checkTakeoverAgain({ st: s, settings, standbyDir: o.standbyDir })
              .catch((err: unknown) => { if (err instanceof StepFailed && !err.kind) throw err; return notNow(err instanceof StepFailed ? err.message : `no takeover: the re-check failed: ${(err as Error)?.message ?? String(err)}`) })
            s.finalBatch = c.batch
            save('promote', c.why)
            await note('promote')
            break
          }
          if (!s.handoverSeen) {
            // The new leader commits only at witnesses that hold the handover, by its own ways: it must stand at a
            // majority THIS machine reaches (a witness out of reach a moment ago may have missed it).
            const need = majorityOf(settings.witnesses.map((w) => w.id))
            const until = Date.now() + (o.handoverSeenMs ?? 10_000)
            for (;;) {
              const reach = await side.reachWitnesses(configHome(o.standbyDir, s.targetHome)).catch((err: Error) => err)
              if (!(reach instanceof Error) && reachedHolding(reach, (x) => x.kind === 'handover' && x.number === s.handover && x.to === s.to) >= need) break
              if (Date.now() > until) fail(`the handover (record ${s.handover}) does not stand at a majority of the witnesses the new leader reaches on its own: ${reach instanceof Error ? reach.message : reachSentence(reach, settings.witnesses.length)}`)
              await sleep(500)
            }
            s.handoverSeen = true
            save('wait-mark', `handover ${s.handover} stands at a majority this machine reaches; waiting for ${s.from}'s final batch`)
            await note('waiting-mark')
          }
          diesAt('during-wait-mark')
          let mark: FinalMark | null = null
          let lastLook = 0
          while (!mark) {
            const m = readSwitchFile<FinalMark>(o.standbyDir, finalMarkName(s.id))
            if (validFinalMark(m, s.id)) {
              if (Date.parse(m!.at) > deadline) fail(`the final mark came after the commit window (${m!.at} > ${s.commitDeadline})`)
              mark = m; break
            }
            if (Date.now() > deadline) fail(`no final mark from ${s.from} before the deadline ${s.commitDeadline}: its final batch did not reach this machine`)
            if (cancelAsked()) fail('cancelled by hand')
            if (Date.now() - lastLook > 2_000) {
              lastLook = Date.now()
              const standing = await readStanding()
              // The old leader took the handover back (its cancel, its own after the stop wait): nothing to wait for.
              if (standing && !ours(standing) && !committedRecord(standing, s)) fail(`${s.from} took the lead back (${JSON.stringify(summarize(standing))})`)
            }
            await sleep(250)
          }
          s.finalBatch = mark.batch
          if (mark.carry) s.carry = mark.carry
          s.stoppedAt = mark.stoppedAt
          save('promote', `final mark: batch ${mark.batch}, unchanged; ${s.from} stopped at ${mark.stoppedAt}`)
          await note('promote')
          break
        }
        case 'promote': {
          // The records of the sessions in the data home came beside the copy (session-carry.ts): the promotion moves
          // those sessions here only when the carry holds what the mark names, else it refuses (nothing promoted yet).
          // A takeover has no mark: its carry is the last periodic one, read behind the fence (promoteFenced,
          // takeover-carry.ts); with none, the sessions in the data home stay where the old leader ran them.
          const carryWhy = s.takeover ? null : await carryRefusal(o.standbyDir, s.carry)
          if (carryWhy) fail(carryWhy)
          // From here no server but the switch's own may start on this home (promotion-wait.ts).
          writeSwitchClaim(s.targetHome, s.id, env)
          // A switch back: the old home's standby (handed-over.ts) may still run there; it ends by itself once
          // the claim stands, and is stopped here if it has not yet.
          await side.stopServer()
          const promote = (): ReturnType<typeof promoteCopy> => promoteCopy({
            switchId: s.id, standbyDir: o.standbyDir, home: s.targetHome, previousHome: s.sourceHome, reverseStandbyDir: s.reverseStandbyDir,
            ...(s.reverseStandbyHost ? { reverseStandbyHost: s.reverseStandbyHost } : {}), ...(s.targetHostKey ? { ownHostKey: s.targetHostKey } : {}),
            ...(s.sourceNetEndpoint ? { oldNetEndpoint: s.sourceNetEndpoint } : {}), ...(s.oldMachineService ? { oldMachineService: s.oldMachineService } : {}),
            ...accountHomes(s), skipLedgerRewrite: skipLedger, afterRename: () => diesAt('during-promote'),
            ...(s.carry ? { homeSessions: { fromMachine: s.from, toMachine: s.to, homeFolder: s.carry.homeFolder, batch: s.carry.batch } } : {}),
            // What the copy held, read on this machine before any rewrite: the trial compares with it (never the old home).
            beforeRewrite: async (home) => {
              if (s.copyFacts) return
              s.copyFacts = await readCopyFacts(home, (await new StandbyTarget(o.standbyDir).current()).files)
              writeSwitchFile(o.standbyDir, targetStateName(s.id), s)
            },
          })
          // A takeover's old leader may still send: its promotion runs behind the receiving side's fence.
          const r = s.takeover ? await promoteFenced({ st: s, standbyDir: o.standbyDir, save: () => writeSwitchFile(o.standbyDir, targetStateName(s.id), s) }, promote) : await promote()
          if (s.takeover) await recordTakeover({ home: s.targetHome, st: s, standbyDir: o.standbyDir })
          s.outcomeUnknown = listUnsettledSends(s.targetHome)
          const moved = r.rewritten.reduce((n, d) => n + d.values, 0)
          save('trial', `copy is the new home${r.movedAside ? ` (what was there is kept at ${r.movedAside})` : ''}; ${r.ledgerRows} ledger rows moved to it; ${moved} old-machine paths rewritten in ${r.rewritten.length} files${r.sessionHosts && !r.sessionHosts.alreadyDone ? `; ${r.sessionHosts.toOldMachine} session(s) of the old leader's own daemon now on host ${s.reverseStandbyHost}, ${r.sessionHosts.toOwnDaemon} of this machine's now on its own daemon` : ''}`)
          diesAt('after-promote')
          break
        }
        case 'trial': {
          await side.stopServer()
          const files = (await new StandbyTarget(o.standbyDir).current()).files
          // A state from before the facts were kept: read them now (a rewritten database's rows are not compared).
          const factsAfterRewrite = !s.copyFacts
          s.copyFacts ??= await readCopyFacts(s.targetHome, files)
          const off = await offlineCheck({
            facts: s.copyFacts, home: s.targetHome, files, sizesAndRows: !s.offlineChecked,
            roots: moveRoots({ previousHome: s.sourceHome, home: s.targetHome, ...accountHomes(s) }),
            rules: homePathRules({ skipLedgerRewrite: skipLedger }),
            // The promotion moved where sessions run (between machines; the sessions in the data home on one machine
            // too) and marked the switch there. This switch's mark there is the one row it added (none to allow for
            // when the facts were read after it).
            // The machines' descriptions moved too (machine-facts.ts): those profiles are there, of another size.
            changed: {
              [SESSION_HOSTS_FILE]: { table: SESSION_HOSTS_MARK_TABLE, addedRows: !factsAfterRewrite && sessionHostsMarked(s.targetHome, s.id) ? 1 : 0 },
              ...Object.fromEntries(machineFactsFiles(s.targetHome, s.id).map((f) => [f, {}])),
            },
          })
          if (!off.ok) fail(`self-check of the new home: ${off.problems.join('; ')}`)
          if (!s.offlineChecked) {
            s.offlineChecked = true
            const p = off.detail.paths as { files: number; ms: number; kept: number }
            save('trial', `offline self-check passed (old-machine paths scanned: ${p.files} files in ${p.ms} ms, ${p.kept} kept on purpose, none left)`)
          }
          await note('trial')
          const started = await side.startServer('trial', 120_000, undefined, s.id)
          if (!started.ok) fail(`the trial start failed: ${started.why}${started.logTail ? `\n${started.logTail.split('\n').slice(-8).join('\n')}` : ''}`)
          diesAt('during-trial')
          const on = await onlineCheck({ side, sourceVersion: s.sourceVersion, facts: s.copyFacts })
          await side.stopServer()
          if (!on.ok) fail(`the trial server's self-check: ${on.problems.join('; ')}`)
          save('commit', 'the trial passed')
          break
        }
        case 'commit': {
          const onHosts = { to: s.to, handover: s.handover, ...(s.sourceHomeOnHosts ? { fromHomeOnHosts: s.sourceHomeOnHosts.home, fromFormerHomes: s.sourceHomeOnHosts.formerHomes } : {}) }
          let committed: number | null = null
          const first = await readStanding()
          if (committedRecord(first, s)) committed = first!.number
          // The commit stood as this machine's own server saw it, though no read of the job showed it (the cancel step).
          // Only while no record stands at a majority: another record there now is the cancel step's to decide again.
          else if (s.commitSeen && first === undefined) committed = s.commitSeen.record
          else if (s.commitSeen && first) fail(`the witnesses now show ${JSON.stringify(summarize(first))} at a majority, not the commit ${s.commitSeen.record} this machine's server held`)
          // No commit starts after the deadline: the old machine takes the lead back after it. A commit start
          // left running past it (a resume) stops first, so what the witnesses hold next is final.
          // A forward start (--resume over a split nobody read, after the final mark) has no window: nobody takes the lead back.
          if (!committed && Date.now() > deadline && !s.forward) {
            if (side.runningServer()) await side.stopServer()
            const after = await readStanding()
            if (committedRecord(after, s)) committed = after!.number
            else fail(`the commit window ended at ${s.commitDeadline} before the new leader committed`)
          }
          if (!committed && cancelAsked()) {
            // A cancel by hand: the commit start stops first, so what the witnesses hold next is final.
            await side.stopServer()
            const after = await readStanding()
            if (committedRecord(after, s)) committed = after!.number
            else fail('cancelled by hand')
          }
          // A takeover leads only while the witnesses still hold every slot the old leader may have run after the copy.
          if (!committed && s.takeover) { const late = takeoverTooLate(s, settings); if (late) fail(late) }
          // Again right before the commit (the preflight asked it first): a Walnut service here must be able to lead.
          if (!committed) {
            const refusal = await (o.serviceLeadRefusal ?? serviceLeadRefusalHere)()
            if (refusal) fail(refusal)
          }
          if (readPromoted(s.targetHome)?.state !== 'led') writePromoted(s.targetHome, { switchId: s.id, state: 'promoted', from: s.sourceHome, ...onHosts, ...(s.reverseStandbyHost ? { oldMachineHost: s.reverseStandbyHost } : {}), at: new Date().toISOString() })
          // A commit start began inside the window may take a little past it to reach its majority; none starts after it.
          const until = s.forward ? Date.now() + takeBackMs(settings) : Math.min(Date.now() + takeBackMs(settings), deadline + COMMIT_GRACE_MS)
          while (!committed && Date.now() < until) {
            const standing = await readStanding()
            if (committedRecord(standing, s)) { committed = standing!.number; break }
            if (standing && !ours(standing)) fail(`${s.takeover ? `the record ${s.handover} the takeover goes over` : 'the handover'} is not standing at the witnesses any more (${JSON.stringify(summarize(standing))})`)
            if (!side.runningServer()) {
              if (Date.now() > deadline && !s.forward) break
              // From this start on, this machine may hold the permission and act (the rollback rule reads it: commitOutcome).
              if (!s.commitStartedAt) { s.commitStartedAt = new Date().toISOString(); writeSwitchFile(o.standbyDir, targetStateName(s.id), s) }
              const started = s.forward
                ? await side.startServer('leader', 120_000, s.handover, s.id, undefined, 'forward')
                : await side.startServer('leader', 120_000, s.handover, s.id, deadline, s.takeover ? 'takeover' : undefined)
              if (!started.ok) fail(`the new leader did not start to commit: ${started.why}${started.logTail ? `\n${started.logTail.split('\n').slice(-8).join('\n')}` : ''}`)
            }
            await sleep(250)
          }
          if (!committed) {
            // Stopped first, so a late renew cannot stand after this job gave up.
            if (side.runningServer()) await side.stopServer()
            const after = await readStanding()
            if (committedRecord(after, s)) committed = after!.number
            else fail('the new leader\'s commit did not reach a majority of the witnesses inside the commit window')
          }
          s.commit = committed!
          diesAt('after-commit-majority')
          if (s.takeover) await recordTakeover({ home: s.targetHome, st: s, standbyDir: o.standbyDir, led: { commit: s.commit } })
          writePromoted(s.targetHome, { switchId: s.id, state: 'led', from: s.sourceHome, ...onHosts, ...(s.reverseStandbyHost ? { oldMachineHost: s.reverseStandbyHost } : {}), at: new Date().toISOString() })
          appendHistory(s.targetHome, { switchId: s.id, from: s.from, to: s.to, committedAt: new Date().toISOString(), record: s.commit })
          save('role', `record ${s.commit} at a majority: ${s.to} holds the write permission, ${s.from} never acts again`)
          await note('committed')
          break
        }
        case 'role': {
          // Records first (the commit above, then the wanted role in this state), mode second.
          const walnutId = await instanceIdAt(s.targetHome).catch(() => null) ?? ''
          const r = await applyServiceRole({ want: { role: 'leader', home: s.targetHome, walnutId }, switchId: s.id, current: s.serviceRole, set: o.setServiceRole, record: (x) => { s.serviceRole = x; writeSwitchFile(o.standbyDir, targetStateName(s.id), s) } })
          save('start-target', r.set ? `service role: leader on ${s.targetHome}` : `service role not set (${r.why})`)
          break
        }
        case 'start-target': {
          if (!side.runningServer()) {
            // Its commit's process is gone (a crash): a new one waits until that record runs out, then grants.
            const started = await side.startServer('leader', 120_000, undefined, s.id)
            if (!started.ok) throw new SwitchRefused(`committed, but the new leader did not start: ${clause(started.why)}. Rerun with --resume; the old home stays handed over.\n${started.logTail ?? ''}`)
          }
          const ready = await waitDoorsOpen(side, takeBackMs(settings))
          if (!ready) throw new SwitchRefused('committed, but the new leader has not opened its doors (its permission); rerun with --resume')
          s.readyAt ??= new Date().toISOString()
          if (s.stoppedAt) s.downtimeMs = Date.parse(s.readyAt) - Date.parse(s.stoppedAt)
          diesAt('after-commit')
          removeSwitchClaim(s.targetHome, s.id, env)
          // The carry stays fenced while the data home's sessions wait for their records from it (takeover-settle.ts).
          dropFence(o.standbyDir, s.id, s.takeover && s.carry ? 'copy' : 'all')
          save('done', `${s.to} leads${s.downtimeMs !== undefined ? `; downtime ${(s.downtimeMs / 1000).toFixed(1)} s` : ''}`)
          await note('done')
          return s
        }
        case 'cancel': {
          // A commit that stood first sends the switch forward, whatever asked for the cancel.
          if (committedRecord(await readStanding(), s)) { out('cancel: the commit stood first; finishing the switch instead'); save('commit', 'committed before the cancel'); break }
          await side.stopServer()
          // Stopped: what the witnesses hold next is final, and so is the server's own log of what it held.
          const d = commitOutcome({ standing: await readStanding(), st: s, acted: acted(), commitStarted: !!commitSince() })
          if (d.decision === 'forward') {
            // The commit step goes on from it, whatever its own read shows then.
            s.commitSeen = { record: d.record, at: new Date().toISOString() }
            out(`cancel: the commit stood first; finishing the switch instead (${d.why})`)
            save('commit', `committed before the cancel: ${d.why}`)
            break
          }
          // A person's --resume of a switch held on a split nobody reads: forward over it, once a run. The final mark is
          // here (this home holds all the old leader wrote), the handover stood, and the old leader never leads over an
          // unread commit (source-job.ts): the grant stands only where each record ran out (runtime.ts forwardOver).
          if (d.decision === 'hold' && d.kind === 'unknown' && heldAtStart && !forwardTried && !s.takeover && s.handoverSeen && s.finalBatch !== undefined) {
            forwardTried = true
            s.forward = { at: new Date().toISOString() }
            save('commit', `forward over a split the witnesses hold (${d.why}): this machine commits again, by a grant where each record ran out`)
            break
          }
          if (d.decision === 'hold') await stayPut(d.why)
          save('restore', s.rollbackWhy ?? 'rolled back')
          break
        }
        case 'restore': {
          await side.stopServer()
          // Never moved aside once this machine acted under its commit (a state an older build decided): the cancel
          // step decides again, from the witnesses and that log (forward or held, never back here).
          if (acted()) { save('cancel', 'this machine\'s server held the write permission: decided again, never moved aside'); break }
          const d = await demoteTrialHome({ switchId: s.id, home: s.targetHome })
          // A kill just before the copy's rename left the promotion mark in the copy itself: the switch's own, not drift.
          dropPromotionMark(path.join(o.standbyDir, 'copy'), s.id)
          if (fs.existsSync(o.standbyDir)) await verifyStandby(o.standbyDir).catch(() => null)
          // The copy is built again: the old leader's batches may come again (it leads on).
          dropFence(o.standbyDir, s.id)
          removeSwitchClaim(s.targetHome, s.id, env)
          // This machine's home handed the leader over before (a switch back that rolled back): it runs as its
          // standby again, as its launcher would start it. The stop above stopped that standby, and with it what
          // it held: this machine's witness door, and its session runtime when its server ran the daemon in its
          // own process (web/standby-service.ts). Without it the old leader's copy link and this machine's
          // sessions would have no daemon here.
          const standby = standbyAfterRollback(s.targetHome) ? await side.startStandby().catch((err: Error) => ({ ok: false, why: err.message })) : null
          if (standby && !standby.ok) out(`the handed-over home here did not start again as the standby (${standby.why}): its witness door and its sessions' daemon are down until it does`)
          save('rolled-back', `${s.rollbackWhy ?? ''}${d.keptAt ? `; the tried home is kept at ${d.keptAt}` : ''}${standby ? (standby.ok ? '; the handed-over home here runs as the standby again' : `; its standby did not start (${standby.why})`) : ''}`)
          await note('gave-up', s.rollbackWhy)
          return s
        }
        case 'done':
        case 'rolled-back':
          return s
      }
    } catch (caught) {
      const preCommit = PRE_COMMIT.has(s.step)
      if (!(caught instanceof StepFailed) && !preCommit) throw caught
      if (!preCommit) throw new SwitchRefused(`${s.step}: ${(caught as Error).message}; rerun with --resume`)
      s.rollbackWhy = caught instanceof StepFailed ? caught.message : `${s.step}: ${(caught as Error)?.message ?? String(caught)}`
      if (caught instanceof StepFailed && caught.kind) s.rollbackKind = caught.kind
      else delete s.rollbackKind
      save('cancel', s.rollbackWhy)
    }
  }
}

function dropPromotionMark(copy: string, switchId: string): void {
  const file = promotedFile(copy)
  if (readPromoted(copy)?.switchId !== switchId) return
  try { fs.chmodSync(path.dirname(file), 0o700); fs.unlinkSync(file) } catch { /* gone */ }
}

/**
 * Why the promotion must not run for the carried records of the sessions in the data home, or null: the final mark
 * names the batch its carry ended at (final-stop.ts), and this machine's carry (`<standby dir>/carry`) must be at
 * that batch. A mark that names none, or a carry at another batch, is refused before anything is promoted.
 */
export async function carryRefusal(standbyDir: string, carry: TargetState['carry']): Promise<string | null> {
  if (!carry) return 'the final mark names no batch of the sessions\' records (the old leader runs an older build), so the sessions in its data home could not come with it: switch again once both machines run the same build'
  const at = await new StandbyTarget(carryTargetDir(standbyDir)).current().then((c) => c.state.current?.batch ?? null, () => null)
  if (at === null) return `the final mark names batch ${carry.batch} of the sessions' records, but this machine holds no records batch (${carryTargetDir(standbyDir)})`
  if (at !== carry.batch) return `the final mark names batch ${carry.batch} of the sessions' records, but this machine's last one is batch ${at}`
  return null
}
