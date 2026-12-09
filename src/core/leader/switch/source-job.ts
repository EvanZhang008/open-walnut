/**
 * The source job: the old leader's half of a switch, run on its machine (flow.ts has the whole
 * shape). It talks only to its own server (loopback) and reads the witnesses; everything that
 * crosses to the new leader's machine goes over that server's copy link (peer.ts), until the
 * server's switch stop ends it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { getVersion } from '../../version.js'
import Database from '../../../lib/sqlite.js'
import { SPLIT_PROMPT_ROWS_SQL } from '../../session-prompts.js'
import { majorityOf, type PermitRecord } from '../permit/types.js'
import { witnessHoldMs } from '../permit/rules.js'
import { JobLockHeld, readFinalStopResult, readHistory, readJobLock, readMarker, removeMarker, summarize, switchLockFile, takeSwitchLock, updateSwitchLock, writeDurableJson, writeMarker, type SwitchLockInfo } from './records.js'
import { olderVersion } from './self-check.js'
import { LocalSide, type SwitchSide } from './side.js'
import { isRemoteWitness, machineByHome, machineById, readHomeSwitchConfig, type LeaderSwitchSettings } from './settings.js'
import { majorityAnswered, makeWitnessReader, type WitnessReading } from './witness-reader.js'
import { READ_WAIT_MS } from './permit-ops.js'
import { alive, processStartMark, sameProcess } from '../../trial-start/process.js'
import {
  SOURCE_FINAL, StepFailed, SwitchRefused, committedRecord, handoverStanding, gatedKnob, gatedVersion, killPoint, lateCancelWords, readSwitchState, sourceCancelFile, stepLogger, switchStateFile, takeBackMs, waitDoorsOpen,
  type SourceStep, type StartedBy, type SwitchState, type TargetState, type WitnessesBehindWait,
} from './flow.js'
import { notesAccessOf, readSwitchNotes, writeSwitchNote, type NotesAccess } from './switch-notes.js'
import { applyServiceRole, writeSwitchPointer, type SetServiceRole } from './service-role.js'
import { instanceIdAt } from '../../device-store.js'
import { isSwitchId, newSwitchId, type CheckReport } from './ticket.js'
import { catchUpBudgetMs } from './catch-up.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface SourceJobOptions {
  home: string
  to?: string
  back?: boolean
  resume?: boolean
  env?: NodeJS.ProcessEnv
  out?: (line: string) => void
  startedBy?: StartedBy
  /** The switch's id, when the command made it on the new leader's machine (a forwarded begin); default a new one. */
  switchId?: string
  /** This machine (default LocalSide of the home's machine). */
  side?: SwitchSide
  /** Tests: the witnesses, the notes, the service role, where it dies (a test kill point), how long the new leader may take to say it saw the handover. */
  readWitnesses?: (waitMs?: number) => Promise<WitnessReading>
  notes?: NotesAccess | null
  setServiceRole?: SetServiceRole
  diesAt?: (name: string) => void
  targetReadyMs?: number
}

const PRE_COMMIT = new Set<SourceStep>(['preflight', 'handover', 'stop-source', 'wait-target'])

/** How long past the commit deadline a stopping server may still run its stop (its bail is the commit window and a minute). */
const STOP_OUTLIVES_MS = 2 * 60_000

/**
 * Whether the server asked for the switch stop is still that process: the same pid with the same start
 * (processStartMark). Its start could not be read when it was asked (no /proc, no ps): its pid alone, and only
 * while a stop could still run (the commit deadline and STOP_OUTLIVES_MS).
 */
export async function stopStillRunning(p: { pid: number; start: string | null }, o: { now: number; commitDeadline?: string }): Promise<boolean> {
  if (p.start !== null) return sameProcess(p)
  const until = o.commitDeadline ? Date.parse(o.commitDeadline) + STOP_OUTLIVES_MS : NaN
  return Number.isFinite(until) && o.now < until && alive(p.pid)
}

/**
 * Why the switch starts the old home again as the standby after its stop, in words for its log: the old
 * machine keeps a witness of the list (the standby keeps that witness's door up), and/or its server ran the
 * machine's session daemon in its own process (the standby holds that runtime again: its sessions are
 * adopted, the new leader reaches the machine as a host). Null when neither: nothing of the old machine
 * waits on the standby (a daemon program of its own outlived the server). Null too for a host's one Walnut
 * service: its launcher starts the service again, which boots as the standby and holds both the runtime and
 * the witness door; a second process the switch started beside it would race it for the home and the dir.
 */
export function oldMachineStandbyReasons(witnesses: LeaderSwitchSettings['witnesses'], st: Pick<SwitchState, 'from' | 'sourceDaemonShape'>): { kept: string; lost: string } | null {
  if (st.sourceDaemonShape === 'service') return null
  const witness = witnesses.some((w) => isRemoteWitness(w) && w.machine === st.from)
  const daemon = st.sourceDaemonShape === 'in-process'
  if (!witness && !daemon) return null
  return {
    kept: [...(witness ? ['its witness door up'] : []), ...(daemon ? ['its sessions\' Walnut server kept'] : [])].join(', '),
    lost: [...(witness ? ['its witness is not reached'] : []), ...(daemon ? ['its sessions have no Walnut server'] : [])].join(' and '),
  }
}

/**
 * Who starts the old leader again on a rollback (start-source): the job, or, for a host's one Walnut
 * service, its launcher. A service's standby ends once the job removes the marker (its home leads again),
 * says it is leaving, and its launcher starts it again at once, now as the leader. A plain leader the job
 * spawned beside it would race it for the instance lock and the daemon dir, so the job only waits for it.
 */
export function oldLeaderRestartedBy(st: Pick<SwitchState, 'sourceDaemonShape'>): 'job' | 'launcher' {
  return st.sourceDaemonShape === 'service' ? 'launcher' : 'job'
}
/** How long a rollback waits beyond the take-back time for a launcher's service to be up again (its standby's stop, its next start). */
const LAUNCHER_RESTART_MS = 90_000

export async function runSourceJob(o: SourceJobOptions): Promise<SwitchState> {
  const env = o.env ?? process.env
  const out = o.out ?? (() => {})
  const home = path.resolve(o.home)
  const cfg = readHomeSwitchConfig(home)
  if (!cfg.flag) throw new SwitchRefused('the experiment switchable_leader is off in this Walnut (Settings > Experimental)')
  if (!cfg.settings) throw new SwitchRefused(cfg.problem ?? 'config.yaml has no leader_switch section')
  // The switch's id before the lock, so the lock names it (a command refused by it names the switch that runs).
  if (o.switchId !== undefined && !isSwitchId(o.switchId)) throw new SwitchRefused(`not a switch id: ${o.switchId}`)
  const before = o.resume ? readSwitchState(home) : null
  const switchId = o.resume ? before?.id : (o.switchId ?? newSwitchId())
  const info: SwitchLockInfo = { ...(switchId ? { switchId } : {}), ...(o.resume ? (before ? { to: before.to } : {}) : (o.to ? { to: o.to } : {})), ...((before?.startedBy ?? o.startedBy) ? { startedBy: before?.startedBy ?? o.startedBy } : {}) }
  let release: () => void
  try { release = takeSwitchLock(home, info) } catch (err) { throw new SwitchRefused(lockRefusal(home, err as Error)) }
  try {
    return await runLocked({ ...o, ...(!o.resume && switchId ? { switchId } : {}) }, env, out, home, cfg.settings)
  } finally {
    // A forwarded begin kept for this job's own begin (leader-relay-door.ts) goes once the switch ended or never began.
    // Never in the way of the release: a file left here goes at the next boot.
    try {
      const st = readSwitchState(home)
      ;(await import('./leader-relay-door.js')).dropForwardedBegins(home, st ? { id: st.id, ended: SOURCE_FINAL.has(st.step) } : null)
    } catch (err) { out(`kept forwarded begin not removed: ${(err as Error).message}`) }
    release()
  }
}

/** Who began a switch, in words (final-stop.ts beganLine says the same of each way). */
function startedByWords(by: { machine: string; via: string } | undefined): string {
  if (!by) return 'someone not known yet (its checks run)'
  return by.via === 'cli' ? `the switch command on ${by.machine}` : by.via === 'forwarded' ? `${by.machine}, forwarded by its replica` : `${by.machine} (${by.via})`
}

/**
 * The refusal of a job whose home's lock another switch job holds: which switch runs (its id and target from the
 * lock, else its record), who started it, and how to follow it. This job started nothing.
 */
export function lockRefusal(home: string, err: Error): string {
  const lock = (err instanceof JobLockHeld ? err.holder : null) ?? readJobLock(switchLockFile(home))
  if (!lock) return err.message
  const head = `another \`walnut leader switch\` runs on this home (pid ${lock.pid})`
  const st = readSwitchState(home)
  const id = lock.switchId ?? (st && !SOURCE_FINAL.has(st.step) ? st.id : undefined)
  if (!id) return `${head}; this one started no switch: \`walnut leader switch --status\` shows the one that runs`
  const ofIt = st?.id === id ? st : null
  const to = lock.to ?? ofIt?.to
  const by = lock.startedBy ?? ofIt?.startedBy
  return `${head}: switch ${id}${to ? ` to ${to}` : ''}, started by ${startedByWords(by)}${ofIt ? ` (step ${ofIt.step})` : ''}; this one started no switch: follow that one with \`walnut leader switch --status\``
}

function newState(home: string, settings: LeaderSwitchSettings, o: SourceJobOptions, env: NodeJS.ProcessEnv): SwitchState {
  const source = machineByHome(settings, home)
  if (!source) throw new SwitchRefused(`this home (${home}) is not the home of any machine in leader_switch.machines`)
  let to = o.to
  if (o.back) {
    const last = readHistory(home).at(-1)
    if (!last) throw new SwitchRefused('this Walnut has not been switched here: there is nothing to switch back to')
    if (Date.now() - Date.parse(last.committedAt) > settings.backWindowHours * 3_600_000) {
      throw new SwitchRefused(`the switch here was ${Math.round((Date.now() - Date.parse(last.committedAt)) / 3_600_000)} h ago, past back_window_hours (${settings.backWindowHours}); use --to ${last.from}`)
    }
    to = last.from
  }
  if (!to) throw new SwitchRefused('name the machine: --to <machine id>, or --back')
  const target = machineById(settings, to)
  if (!target) throw new SwitchRefused(`machine ${to} is not in leader_switch.machines (${settings.machines.map((m) => m.id).join(', ')})`)
  if (target.id === source.id) throw new SwitchRefused(`${to} leads already`)
  return {
    id: o.switchId ?? newSwitchId(),
    from: source.id, to: target.id, sourceHome: source.home, targetHome: target.home,
    ...(source.accountHome ? { sourceAccountHome: source.accountHome } : {}),
    ...(target.accountHome ? { targetAccountHome: target.accountHome } : {}),
    standbyDir: target.standbyDir, reverseStandbyDir: source.standbyDir,
    sourceVersion: gatedVersion(env, 'WALNUT_LEADER_SWITCH_SOURCE_VERSION') || getVersion(),
    sourceWasRunning: false, step: 'preflight', log: [], startedAt: new Date().toISOString(),
    ...(o.startedBy ? { startedBy: o.startedBy } : {}),
  }
}

async function runLocked(o: SourceJobOptions, env: NodeJS.ProcessEnv, out: (line: string) => void, home: string, settings: LeaderSwitchSettings): Promise<SwitchState> {
  let st = readSwitchState(home)
  const open = st && !SOURCE_FINAL.has(st.step)
  if (o.resume) {
    if (!st || !open) throw new SwitchRefused('no switch from this home is under way')
    out(`resuming switch ${st.id} at ${st.step}`)
  } else {
    if (open) throw new SwitchRefused(`switch ${st!.id} to ${st!.to} is under way (step ${st!.step}): finish it with --resume, or --cancel it`)
    st = newState(home, settings, o, env)
    try { fs.unlinkSync(sourceCancelFile(home)) } catch { /* none */ }
  }
  const s = st!
  updateSwitchLock(home, { switchId: s.id, to: s.to, ...(s.startedBy ? { startedBy: s.startedBy } : {}) })
  const self = machineById(settings, s.from)
  const target = machineById(settings, s.to)
  if (!self || !target) throw new SwitchRefused(`machine ${!self ? s.from : s.to} is not in leader_switch.machines`)
  const side = o.side ?? new LocalSide(self)
  // Tests only, and only with WALNUT_LEADER_SWITCH_TEST_KNOBS=1 in this job's env: where a job or server dies, the
  // ledger control, a pause in the final batch (a writer lands in it). Without it each knob is ignored, with a log line.
  const killAt = gatedKnob(env, 'WALNUT_LEADER_SWITCH_KILL_AT', env.WALNUT_LEADER_SWITCH_KILL_AT || undefined, out)
  const pauseRaw = Number(env.WALNUT_LEADER_SWITCH_PAUSE_AFTER_FIRST_BATCH_MS)
  const pause = gatedKnob(env, 'WALNUT_LEADER_SWITCH_PAUSE_AFTER_FIRST_BATCH_MS', pauseRaw > 0 ? pauseRaw : undefined, out) ?? 0
  const skipLedger = gatedKnob(env, 'WALNUT_LEADER_SWITCH_SKIP_LEDGER_REWRITE', env.WALNUT_LEADER_SWITCH_SKIP_LEDGER_REWRITE === '1' ? true : undefined, out)
  const handoverTest = { ...(killAt ? { killAt } : {}), ...(skipLedger ? { skipLedgerRewrite: true } : {}) }
  const stopTest = { ...(killAt ? { killAt } : {}), ...(pause > 0 ? { pauseAfterFirstBatchMs: pause } : {}) }
  const diesAt = o.diesAt ?? ((name: string) => killPoint(killAt, name))
  // A new switch writes nothing until its preflight passed: a refusal changes nothing on disk.
  let persisted = !!o.resume
  const save = stepLogger(s, (x) => { if (persisted || x.step !== 'preflight') { persisted = true; writeDurableJson(switchStateFile(home), x) } }, out)
  const notes = o.notes !== undefined ? o.notes : await notesAccessOf(home, env).catch(() => null)
  const note = (step: string, why?: string) => notes ? writeSwitchNote(notes, { switchId: s.id, machine: s.from, step, ...(why ? { why } : {}) }).catch(() => 0) : Promise.resolve(0)
  const theirs = async () => notes ? (await readSwitchNotes(notes, s.id).catch(() => new Map())).get(s.to) ?? null : null
  // The witnesses: through this machine's server while it runs (its links), else by this machine's own ways a and b.
  const read = o.readWitnesses ?? makeWitnessReader(`${s.from}-source-job`, settings, () => (side.runningServer() ? [{ api: (m: string, p: string, t?: number) => side.api(m, p, undefined, t) }] : []), async () => {
    const r = await side.reachWitnesses(home).catch(() => null)
    return r?.majority ? { standing: r.standing, answered: r.answered } : null
  })
  const readStanding = async (): Promise<PermitRecord | null | undefined> => (await read().catch(() => ({ standing: undefined, answered: 0 }))).standing
  const fail = (why: string): never => { throw new StepFailed(why) }
  /**
   * The server asked for the stop, still in it with its lock gone (its final batch): until it ends, its result is not
   * known. Once it is seen ended (or its pid is another process now), it is forgotten, so a reused pid never holds a
   * resume back.
   */
  const stopping = async () => {
    if (!s.stopServer || side.runningServer()) return false
    if (await stopStillRunning(s.stopServer, { now: Date.now(), ...(s.commitDeadline ? { commitDeadline: s.commitDeadline } : {}) })) return true
    s.stopServer = undefined
    writeDurableJson(switchStateFile(home), s)
    return false
  }
  /** Waits for that stop to end, as long as the stop-source step would (the commit window and a minute). */
  const stopEnded = async () => {
    const until = Date.parse(s.commitDeadline ?? new Date(Date.now() + settings.commitWindowMs).toISOString()) + 60_000
    if (await stopping()) out('the old leader\'s server is in its switch stop; waiting for it to end')
    while (await stopping() && Date.now() < until) await sleep(200)
    return !(await stopping())
  }
  // Read between steps and in the job's waits: fs/promises, so no wait holds the event loop on a read.
  const cancelRequest = async (): Promise<{ switchId?: string; at?: string } | null> => {
    try { return JSON.parse(await fs.promises.readFile(sourceCancelFile(home), 'utf8')) as { switchId?: string; at?: string } } catch { return null }
  }
  const cancelAsked = async () => (await cancelRequest())?.switchId === s.id
  const dropCancel = () => fs.promises.unlink(sourceCancelFile(home)).catch(() => { /* none */ })
  /**
   * The old leader's switch stop ended with its final mark: from here a cancel no longer rolls back on its own word.
   * The new leader may be promoting on that mark (on another machine its job never sees this cancel, and the old
   * leader's server, whose copy link reached it, is stopped), so what decides is the witnesses' record, as in
   * wait-target: forward once its commit stands, a rollback only when it gave up, or its window and the take-back time
   * ended with no commit.
   */
  const pastFinalMark = () => !!readFinalStopResult(s.sourceHome, s.id)?.ok && !side.runningServer()
  /**
   * A cancel that came after the final mark: said once, never a rollback by itself; kept in the record (when it was
   * asked) for a switch that went forward (lateCancelWords). On one computer the new leader's job reads the cancel too
   * and may give up before its commit: then the switch rolls back by that, and the record says so instead.
   */
  const tooLate = async () => {
    const asked = await cancelRequest()
    if (s.cancelTooLate || asked?.switchId !== s.id) return
    s.cancelTooLate = typeof asked.at === 'string' && Number.isFinite(Date.parse(asked.at)) ? asked.at : new Date().toISOString()
    writeDurableJson(switchStateFile(home), s)
    out(`cancel: too late for ${s.from} to roll back on its own: its final mark is out and ${s.to} may be committing on it, so ${s.to}'s job decides by the witnesses (its commit, or its giving up); following the switch to its end`)
  }
  /**
   * The old home runs again as the handed-over standby, as its launcher would start it, when the old
   * machine keeps a witness of the list (the standby keeps that witness's door up) or when its server
   * ran the machine's session daemon in its own process (the standby holds that runtime again: its
   * sessions are adopted and the new leader reaches the machine as a host; web/standby-service.ts).
   */
  const keepOldMachine = async (): Promise<string> => {
    const why = oldMachineStandbyReasons(settings.witnesses, s)
    if (!why) return ''
    const r = await side.startStandby()
    if (r.ok) return `; its home runs as the standby, ${why.kept}`
    out(`the old home did not start as the standby (${r.why}): ${why.lost} until it does`)
    return `; its standby did not start (${r.why})`
  }
  /**
   * What the job keeps of the old leader's stop once its final mark is out: its final batch, when it stopped, and the
   * old home run as the standby (keepOldMachine). Every way on from the mark runs it: the stop-source step, and the
   * wait-target and hand-off steps, which a resume or a cancel may reach without that step's end (a kill in the final
   * batch whose resume was refused, a commit that stood before the cancel). Idempotent: a standby that runs is kept.
   */
  const afterFinalMark = async (): Promise<string> => {
    const fin = readFinalStopResult(s.sourceHome, s.id)
    if (!fin?.ok) return ''
    s.finalBatch = fin.batch
    s.stoppedAt ??= fin.stoppedAt
    const door = await keepOldMachine()
    writeDurableJson(switchStateFile(home), s)
    return door
  }
  if (!o.resume) save('preflight')

  for (;;) {
    try {
      // A cancel by hand rolls back only before the old leader's switch stop: once its server is in that stop (its
      // lock gone), the stop's end decides (its final mark: too late; its giving up: a rollback by its reason).
      if (PRE_COMMIT.has(s.step) && s.step !== 'preflight' && await cancelAsked()) {
        if (pastFinalMark()) await tooLate()
        else if (!(s.step === 'stop-source' && await stopping())) { s.rollbackWhy ??= 'cancelled by hand'; save('cancel', 'cancelled by hand'); continue }
      }
      switch (s.step) {
        case 'preflight': {
          await preflight(s, settings, side, read, out)
          if (s.startedBy) updateSwitchLock(home, { startedBy: s.startedBy })
          save('handover', `checks passed; handing over to ${s.to}${s.homeSessions ? `; ${s.homeSessions}` : ''}${s.oldMachineReach ? `; ${s.oldMachineReach}` : ''}`)
          break
        }
        case 'handover': {
          writeMarker(s.sourceHome, { switchId: s.id, to: s.to, state: 'switching', at: new Date().toISOString(), ...(s.handover ? { handover: s.handover } : {}) })
          // An unknown outcome (no majority of answers in one read: a busy machine, a slow door) is read again; only
          // what a majority says stops the handover.
          let standing = await readStanding()
          for (const until = Date.now() + 20_000; standing === undefined && Date.now() < until;) { await sleep(500); standing = await readStanding() }
          if (committedRecord(standing, s) && s.handover) { save('hand-off', `already committed (record ${standing!.number})`); break }
          if (!standing || !(handoverStanding(standing, s) || standing.holder === s.from)) fail(`the witnesses do not name ${s.from} as the holder (${JSON.stringify(summarize(standing))})`)
          if (!side.runningServer()) fail('the old leader\'s server is not running: only the process that holds the permission can hand it over')
          // The server writes the handover record, then the ticket and the start of the target job over its copy link.
          const r = await side.api('POST', '/api/leader/handover', {
            to: s.to, switchId: s.id,
            ...(Object.keys(handoverTest).length ? { test: handoverTest } : {}),
            // The route's host steps, the record, the retell (a minute at most) and the target side over the copy link.
          }, 150_000).catch((err) => ({ status: 0, json: { why: (err as Error).message } }))
          const j = r.json as { ok?: boolean; record?: number; commitDeadline?: string; why?: string } | null
          if (!j?.ok || !j.record) fail(`the old leader did not hand over: ${j?.why ?? `status ${r.status}`}`)
          s.handover = j!.record!
          s.commitDeadline = j!.commitDeadline
          writeMarker(s.sourceHome, { switchId: s.id, to: s.to, state: 'switching', handover: s.handover, at: new Date().toISOString() })
          await note('handed-over')
          // The new leader's job says it sees the handover at a majority it reaches, before this server stops.
          const until = Date.now() + (o.targetReadyMs ?? 30_000)
          for (;;) {
            const t = await side.api('GET', `/api/leader/switch/target?switchId=${encodeURIComponent(s.id)}`).catch(() => null)
            const ts = (t?.json as { state?: TargetState | null } | null)?.state
            // A target that gave up after it saw the handover is not ready: its giving up is read first.
            if (ts?.step === 'rolled-back' || ts?.step === 'cancel' || ts?.step === 'restore') fail(`${s.to} gave up: ${ts.rollbackWhy ?? ts.step}`)
            const n = await theirs()
            if (n?.step === 'gave-up') fail(`${s.to} gave up: ${n.why ?? 'no reason given'}`)
            if (ts?.handoverSeen) break
            if (n?.step === 'waiting-mark') break
            if (Date.now() > until) fail(`${s.to}'s switch job did not say it sees the handover within ${Math.round((o.targetReadyMs ?? 30_000) / 1000)} s`)
            await sleep(300)
          }
          save('stop-source', `handover record ${s.handover} at a majority; ${s.to} waits for the final batch`)
          diesAt('after-handover')
          break
        }
        case 'stop-source': {
          // The server by its lock, or the one asked for the stop before (in its final batch its lock is gone already).
          const running = side.runningServer() ?? (await stopping() ? { pid: s.stopServer!.pid, port: null } : null)
          // A stop the server gave up before (it leads on) is asked again: what stopped it may be gone on a resume.
          const before = readFinalStopResult(s.sourceHome, s.id)
          if (running && (!before || before.abandoned)) {
            if (s.stopServer?.pid !== running.pid) { s.stopServer = { pid: running.pid, start: await processStartMark(running.pid) }; writeDurableJson(switchStateFile(home), s) }
            // The server's last look first (up to one catch-up budget), then its answer.
            const r = await side.api('POST', '/api/leader/switch/final-stop', { switchId: s.id, ...(Object.keys(stopTest).length ? { test: stopTest } : {}) }, catchUpBudgetMs(settings.commitWindowMs) + 60_000).catch((err) => ({ status: 0, json: { why: (err as Error).message } }))
            const j = r.json as { ok?: boolean; why?: string } | null
            // A resume while the server is in its stop already (it answers so, or its HTTP is closed): wait for it.
            const inStop = j?.why === 'this server is in its switch stop already' || (r.status === 0 && alive(running.pid))
            if (!j?.ok && !inStop) fail(`the old leader's server did not take the switch stop: ${j?.why ?? `status ${r.status}`}`)
            if (inStop) out('the old leader\'s server is in its switch stop already; waiting for it to end')
            diesAt('during-final-batch')
          }
          if (running) {
            const until = Date.parse(s.commitDeadline ?? new Date(Date.now() + settings.commitWindowMs).toISOString()) + 60_000
            // The server gives up a stop it took (a session in the data home that does not stop, no copy link) and leads
            // on: its result says so at once (final-stop.ts abandonSwitchStop), so the switch rolls back with its reason.
            const gaveUp = () => { const r = readFinalStopResult(s.sourceHome, s.id); return r?.abandoned ? r : null }
            while (alive(running.pid) && !gaveUp() && Date.now() < until) await sleep(200)
            const given = gaveUp()
            if (given) fail(`the old leader's server gave up its switch stop and leads on: ${given.why ?? 'no reason given'}`)
            if (alive(running.pid)) fail('the old leader\'s server did not end its switch stop before the commit window ended')
          }
          const res = readFinalStopResult(s.sourceHome, s.id)
          if (!res) fail('the old leader died before its final batch')
          if (!res!.ok) fail(`the old leader's final batch: ${res!.why ?? 'failed'}`)
          const door = await afterFinalMark()
          save('wait-target', `the old leader stopped after its final batch ${res!.batch} (unchanged)${door}`)
          await note('stopped')
          break
        }
        case 'wait-target': {
          await afterFinalMark()
          const until = Date.parse(s.commitDeadline ?? s.stoppedAt ?? s.startedAt) + takeBackMs(settings)
          let told = ''
          for (;;) {
            const standing = await readStanding()
            if (committedRecord(standing, s)) { s.commit = standing!.number; break }
            if (standing && !handoverStanding(standing, s)) fail(`the handover is not standing at the witnesses any more (${JSON.stringify(summarize(standing))})`)
            // Its server stopped, its standby up, no commit seen yet: a job that dies here leaves a switch stopped before its commit.
            diesAt('in-wait-target')
            const n = await theirs()
            if (n?.step === 'gave-up') fail(`${s.to} gave up: ${n.why ?? 'no reason given'}`)
            const line = n ? `waiting for ${s.to} (its last note: ${n.step}, ${Math.round((Date.now() - Date.parse(n.at)) / 1000)} s ago)` : `waiting for ${s.to}`
            if (n?.step !== told) { out(line); told = n?.step ?? '' }
            await tooLate()
            if (Date.now() > until) fail(`${s.to} did not commit before its deadline (${s.commitDeadline}) and the take-back time`)
            await sleep(500)
          }
          diesAt('after-commit-seen')
          save('hand-off', `record ${s.commit}: ${s.to} leads`)
          break
        }
        case 'hand-off': {
          // A hand-off from the cancel step (the commit stood first) did not pass wait-target, which keeps the number.
          const c = s.commit ?? (await readStanding())?.number
          if (s.commit === undefined && c !== undefined) s.commit = c
          writeMarker(s.sourceHome, { switchId: s.id, to: s.to, state: 'handed-over', handover: s.handover, ...(c ? { commit: c } : {}), ...(target.doors?.length ? { leaderDoors: target.doors } : {}), at: new Date().toISOString() })
          // After the marker: the old home boots as the handed-over standby, never as a server that may lead.
          await afterFinalMark()
          // Records first (the marker), mode second: this machine's service follows the new leader as
          // its replica (the mode's home: the Walnut it follows, the new leader's data dir). The pointer
          // lets the service's start hook find this record when a kill fell between the two.
          await tooLate()
          writeSwitchPointer({ switchId: s.id, side: 'source', stateFile: switchStateFile(home) }, env)
          const walnutId = await instanceIdAt(s.sourceHome).catch(() => null) ?? ''
          const r = await applyServiceRole({ want: { role: 'replica', home: s.targetHome, walnutId }, switchId: s.id, current: s.serviceRole, set: o.setServiceRole, record: (x) => { s.serviceRole = x; writeDurableJson(switchStateFile(home), s) } })
          await dropCancel()
          save('done', `${s.to} leads; this home is handed over${r.set ? '; service role: replica' : `; service role not set (${r.why})`}${s.cancelTooLate ? `; ${lateCancelWords(s)}` : ''}`)
          await note('handed-off')
          return s
        }
        case 'cancel': {
          // A server still in its switch stop decides by its result: never cancel or start around it.
          if (!(await stopEnded())) throw new SwitchRefused('the old leader\'s server did not end its switch stop before the commit window ended: this side stays as it is; rerun with --resume')
          const standingNow = await readStanding()
          if (committedRecord(standingNow, s)) { out('cancel: the commit stood first; finishing the switch instead'); save('hand-off', 'committed before the cancel'); break }
          // The old leader ended with its final mark: the new leader may be promoting on it now. Rolling back
          // here would start the old home beside it, so unless the new leader gave up, or the window and the
          // take-back time passed, wait for its commit instead. A cancel by hand does not count here (tooLate):
          // the new leader decides by the witnesses, and on another machine it never sees this cancel. A read with no
          // majority waits as well (wait-target reads again; past the window it comes back here and stays stopped).
          const fin = readFinalStopResult(s.sourceHome, s.id)
          const until = Date.parse(s.commitDeadline ?? '') + takeBackMs(settings)
          if (fin?.ok && !side.runningServer() && (standingNow === undefined || handoverStanding(standingNow, s)) && (await theirs())?.step !== 'gave-up' && Date.now() < until) {
            out(`cancel: the old leader ended with its final mark and ${standingNow === undefined ? 'no record stands at a majority now' : 'the handover stands'}; waiting for the new leader instead`)
            await tooLate()
            s.rollbackWhy = undefined
            const door = await afterFinalMark()
            save('wait-target', `the final mark is out: the new leader decides (the old leader stopped after its final batch ${fin.batch})${door}`)
            await note('stopped')
            break
          }
          if (side.runningServer()) {
            // The old leader still runs: its own process takes the handover back and leads at once.
            const r = await side.api('POST', '/api/leader/cancel').catch((err) => ({ status: 0, json: { why: (err as Error).message } }))
            const j = r.json as { ok?: boolean; why?: string } | null
            if (!j?.ok && j?.why === 'committed before the cancel') { save('hand-off', 'committed before the cancel'); break }
            if (!j?.ok) throw new SwitchRefused(`the old leader could not cancel the handover (${j?.why ?? `status ${r.status}`}): rerun with --cancel (no witness majority, no leader)`)
            save('restore', 'the old leader cancelled the handover and leads again')
            break
          }
          const now = await read().catch(() => ({ standing: undefined, answered: 0 }))
          const standing = now.standing
          if (standing === undefined) {
            // A majority answering with no one record among them: the new leader's commit may have stood and its renews
            // stopped part way (its records on some, the handover on others). The old leader never leads over it.
            if (majorityAnswered(settings, now.answered)) throw new SwitchRefused(`the witnesses answer (${now.answered} of ${settings.witnesses.length}) but no record stands at a majority of them, so it is not known whether ${s.to} committed: this side stays stopped and does not lead over it. On ${s.to}, \`walnut leader switch --status\` shows its job, and \`--resume\` there finishes a commit that stood (no witness majority, no leader)`)
            throw new SwitchRefused('no majority of the witnesses answers, so it is not known whether the new leader committed: this side stays stopped; rerun with --cancel (no witness majority, no leader)')
          }
          save('restore', handoverStanding(standing, s)
            ? `the old leader's server stopped, so nobody can cancel its handover (record ${standing!.number}): the old leader takes the permission back once it runs out at the witnesses`
            : 'no handover stands')
          break
        }
        case 'restore': {
          if (readMarker(s.sourceHome)?.switchId === s.id) removeMarker(s.sourceHome)
          save('start-source', 'the marker is removed')
          break
        }
        case 'start-source': {
          if (!(await stopEnded())) throw new SwitchRefused('the old leader\'s server did not end its switch stop before the commit window ended: it is not started beside it; rerun with --resume')
          const byLauncher = oldLeaderRestartedBy(s) === 'launcher'
          if (s.sourceWasRunning && !side.runningServer() && byLauncher) {
            out(`the old leader is this machine's Walnut service: its launcher starts it again as the leader once its standby ends (this job starts no second process)`)
          } else if (s.sourceWasRunning && !side.runningServer()) {
            const started = await side.startServer('leader')
            if (!started.ok) {
              // It came up as a standby: the new leader committed after all (its record is the truth).
              if (committedRecord(await readStanding(), s)) { out('the new leader committed after all; finishing the switch'); save('hand-off', 'committed while this side rolled back'); break }
              throw new SwitchRefused(`rolled back, but the old leader did not start again: ${started.why}\n${started.logTail ?? ''}`)
            }
          }
          // A restarted old leader holds again only once its handover ran out (up to a minute).
          const leads = s.sourceWasRunning ? await waitDoorsOpen(side, takeBackMs(settings) + (byLauncher ? LAUNCHER_RESTART_MS : 0)) : true
          await dropCancel()
          s.cancelTooLate = undefined
          save('rolled-back', `${s.rollbackWhy ?? ''}${leads ? '' : ` (${s.from} has not taken the permission back yet; it keeps asking)`}`)
          await note('rolled-back', s.rollbackWhy)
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
      const why = caught instanceof StepFailed ? caught.message : `${s.step}: ${(caught as Error)?.message ?? String(caught)}`
      if (s.step === 'preflight') {
        s.rollbackWhy = why
        if (persisted) save('rolled-back', `refused: ${why}`)
        else out(`refused: ${why}`)
        throw new SwitchRefused(why)
      }
      s.rollbackWhy = why
      save('cancel', why)
    }
  }
}

/**
 * Rows of the home's session store whose prompts only the prompt table holds (0: none, or no store).
 * Read only. A store it cannot read counts as having some: the candidate must read them to pass.
 */
export function splitPromptRowsIn(home: string): number {
  const file = path.join(home, 'sessions.sqlite')
  if (!fs.existsSync(file)) return 0
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true })
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()) return 0
      return Number((db.prepare(SPLIT_PROMPT_ROWS_SQL).get() as { n: number }).n) || 0
    } finally { db.close() }
  } catch {
    return 1
  }
}

/**
 * Sessions whose prompts live only in the prompt table (session-prompts.ts): a new leader whose
 * build cannot read them would resume them without. Its check reports the store formats it reads.
 */
export function promptSplitProblem(home: string, report: Pick<CheckReport, 'storeFormats'>): string | null {
  if (Number(report.storeFormats?.sessionsPromptSplit) >= 1 || splitPromptRowsIn(home) === 0) return null
  return "the new leader's build cannot read the session prompts kept outside their rows (sessions.sqlite): update it, or run `walnut sessions-prompts unsplit` here first"
}

/**
 * How long the preflight gives a witness behind (waitForWitnessesBehind): the longest a witness keeps a record it took
 * (from its own start, after a restart), one renewal of the leader after it, and a margin.
 */
export function behindWaitMs(settings: Pick<LeaderSwitchSettings, 'params'>): number {
  return witnessHoldMs(settings.params) + settings.params.renewEveryMs + 5_000
}

/**
 * Wait, up to `boundMs`, until no witness that answers the leader is behind it (WitnessReading.behind: it holds none
 * of the leader's records). The leader's renewals catch such a witness up by themselves once its old record ran out
 * there (permit/client.ts renew: a grant to the witnesses behind). Says what it waits for and how it ended. Refuses
 * nothing itself: past the bound the switch goes on, on the witnesses that hold the leader's records (a majority, or the
 * preflight's reading would have refused it), and the line says what that leaves; a leader that stopped leading ends
 * the wait at once (who is behind is no longer known), and the preflight refuses on that.
 */
export async function waitForWitnessesBehind(first: WitnessReading, read: () => Promise<WitnessReading>, o: { boundMs: number; from: string; out: (line: string) => void; pollMs?: number }): Promise<WitnessesBehindWait | null> {
  const t0 = Date.now()
  const first0 = first.behind ?? []
  if (!first0.length) return null
  let behind = first0
  const names = (l: string[]) => l.join(', ')
  const verb = (l: string[], one: string, many: string) => (l.length === 1 ? one : many)
  o.out(`waiting for ${names(behind)} to take ${o.from}'s records: ${verb(behind, 'it answers', 'they answer')} but ${verb(behind, 'holds', 'hold')} an older record (missed while out of reach), kept at most ${Math.round(o.boundMs / 1000)} s; a handover now would stand on the other witnesses alone`)
  let stopped = false
  while (behind.length && Date.now() - t0 < o.boundMs) {
    await sleep(o.pollMs ?? 2_000)
    const r = await read().catch(() => null)
    if (r?.leading === false) { stopped = true; break }
    // Off the list only by an answer of this read that holds the leader's records: a witness behind that gave no answer
    // (in no `behind` list, as it sent no reply) stays on, and so does every one when the server does not say who answered
    // (`heard`: an older server). Not known at all (no answer, no leading server): asked again, never taken as caught up.
    if (r?.behind) {
      const now = r.behind
      const heard = new Set(r.heard ?? [])
      behind = [...new Set([...now, ...behind.filter((w) => !heard.has(w))])].sort()
    }
  }
  const waitedMs = Date.now() - t0
  const s = Math.round(waitedMs / 1000)
  const outcome: WitnessesBehindWait['outcome'] = stopped ? 'stopped-leading' : behind.length ? 'still-behind' : 'caught-up'
  if (outcome === 'stopped-leading') o.out(`${o.from} no longer leads after ${s} s of waiting for ${names(behind)}: whether ${verb(behind, 'it', 'they')} took its records is not known`)
  else if (outcome === 'caught-up') o.out(`${names(first0)} took ${o.from}'s records after ${s} s`)
  else o.out(`${names(behind)} still ${verb(behind, 'holds', 'hold')} no record of ${o.from} after ${s} s: the handover stands on the other witnesses alone, and one of them lost during the switch leaves the new leader no majority for its commit`)
  return { outcome, first: first0, witnesses: behind, waitedMs }
}

/**
 * The preflight's read of the witnesses through the old leader's server: three asks (at 0, READ_WAIT_MS and twice that), each
 * on a witness's next way when the last did not answer. A witness whose current way stopped answering at once (its door
 * down, its link up) is read over the other within this one read: the old leader still reaches it, and a one-ask read would
 * refuse the switch for a reach the old leader has (the no-link e2e's red control, where only A's link reaches w-c).
 * The job's later reads stay one ask: by then this read moved such a witness's turn to the way that answers, and a
 * witness down for the whole switch would make each of them three times as long.
 */
export const PREFLIGHT_READ_WAIT_MS = 3 * READ_WAIT_MS

async function preflight(st: SwitchState, settings: LeaderSwitchSettings, src: SwitchSide, read: (waitMs?: number) => Promise<WitnessReading>, out: (line: string) => void = () => {}): Promise<void> {
  const problems: string[] = []
  const running = src.runningServer()
  st.sourceWasRunning = !!running
  if (!running) problems.push(`the old leader's server is not running on ${st.sourceHome}: start it first (only the process that holds the permission can hand it over)`)
  else {
    const s = await src.api('GET', '/api/leader/status').catch(() => null)
    const j = s?.json as { version?: string; permit?: { mayAct?: boolean; state?: string }; homeOnHosts?: SwitchState['sourceHomeOnHosts']; daemonShape?: SwitchState['sourceDaemonShape'] } | null
    st.sourceDaemonShape = j?.daemonShape === 'service' || j?.daemonShape === 'in-process' ? j.daemonShape : 'program'
    if (typeof j?.homeOnHosts?.home === 'string' && j.homeOnHosts.home) st.sourceHomeOnHosts = { home: j.homeOnHosts.home, formerHomes: Array.isArray(j.homeOnHosts.formerHomes) ? j.homeOnHosts.formerHomes : [] }
    else if (j?.permit) problems.push('the old leader does not say which data dir its hosts know it by (a program older than this switch): its hosts could not follow the new leader')
    if (!j?.permit) problems.push('the old leader runs without the write permission wired (start it with the experiment on and leader_switch set)')
    else if (!j.permit.mayAct) problems.push(`the old leader may not act now (${j.permit.state})`)
    if (j?.version) st.sourceVersion = j.version
  }
  const reading: WitnessReading = await read(PREFLIGHT_READ_WAIT_MS).catch((err: Error) => { problems.push(err.message); return { standing: undefined, answered: 0 } })
  const { standing, answered } = reading
  if (answered < majorityOf(settings.witnesses.map((w) => w.id))) problems.push(`only ${answered} of ${settings.witnesses.length} witnesses answered`)
  else if (!standing) problems.push(standing === null ? 'the witnesses hold no record yet: start the leader once with the permission' : 'the witnesses do not agree on a record')
  else if (standing.holder !== st.from || standing.kind === 'handover') problems.push(standing.kind === 'release'
    ? `the permission was released by ${standing.by} (record ${standing.number}) and nobody holds it yet: start the old leader first`
    : `the witnesses name ${standing.holder} (${standing.kind} ${standing.number}), not ${st.from}`)
  // A witness that answers the leader but holds none of its records (it missed them while out of reach, and keeps the
  // record it had until that runs out there, counted from its own start when it restarted) is given that time to take
  // them first: a handover now would stand on the other witnesses alone, and one of those lost during the switch would
  // leave the new leader no majority for its commit (the remote rehearsal's witness-down, 2026-11-30).
  // A home that carries a marker is refused at once, never after that wait.
  if (readMarker(st.sourceHome)) problems.push('this home carries a leader-switch marker already')
  if (running && !problems.length && reading.behind?.length) {
    const waited = await waitForWitnessesBehind(reading, read, { boundMs: behindWaitMs(settings), from: st.from, out })
    if (waited) st.witnessesBehind = waited
    if (waited?.outcome === 'stopped-leading') problems.push(`the old leader stopped leading while the preflight waited for ${waited.witnesses.join(', ')} to take its records`)
  }
  // Who started it, recorded by the leader (console and Walnut Health), and the trust rule for a begin.
  if (running && !problems.length) {
    const b = await src.api('POST', '/api/leader/switch/begin', { to: st.to, switchId: st.id }).catch(() => null)
    const bj = b?.json as { ok?: boolean; why?: string; startedBy?: StartedBy; homeSessions?: string; oldMachine?: string } | null
    if (!bj?.ok) problems.push(`the old leader refused the switch: ${bj?.why ?? `status ${b?.status ?? 0}`}`)
    else {
      if (bj.startedBy) st.startedBy = bj.startedBy
      if (typeof bj.homeSessions === 'string') st.homeSessions = bj.homeSessions
      if (typeof bj.oldMachine === 'string') { st.oldMachineReach = bj.oldMachine; out(bj.oldMachine) }
    }
  }
  // The new leader's own check, on its machine, started by the old leader's server over its copy link:
  // IT reaches a majority of the witnesses with no leader link, holding the old leader's record.
  if (running && !problems.length) {
    // Past the route's own deadline (150 s in all, routes/leader-switch.ts), so its answer, a timeout included, is what is read.
    const c = await src.api('POST', '/api/leader/switch/check', { to: st.to, switchId: st.id }, 180_000).catch((err) => ({ status: 0, json: { why: (err as Error).message } }))
    const r = (c.json as { report?: CheckReport; verify?: { drift?: number; error?: string }; why?: string } | null)
    const report = r?.report
    if (!report) problems.push(`the new leader's check did not report: ${r?.why ?? `status ${c.status}`}`)
    else {
      // The copy there, verified by the old leader's server over its copy link before the check read it.
      if (r?.verify?.error) problems.push(`the standby copy on ${st.to} did not verify: ${r.verify.error}`)
      else if (r?.verify?.drift) problems.push(`the standby copy on ${st.to} had ${r.verify.drift} path(s) changed in it directly (repaired, saved under drift/): check them first`)
      problems.push(...report.problems)
      for (const n of report.notes ?? []) out(`the new leader's check: ${n}`)
      const holding = (report.reach ?? []).filter((w) => w.answered && w.held && w.held.holder === st.from && w.held.kind !== 'handover' && w.held.kind !== 'release').length
      if (report.ok && holding < majorityOf(settings.witnesses.map((w) => w.id))) problems.push(`the witnesses the new leader reaches do not name ${st.from} as the holder (${JSON.stringify(report.reach)})`)
      if (olderVersion(report.version, st.sourceVersion)) problems.push(`the new leader runs ${report.version}, older than ${st.sourceVersion} that wrote the data`)
      const split = promptSplitProblem(st.sourceHome, report)
      if (split) problems.push(split)
    }
  }
  // Last, closest to the handover: the standby caught up while the old leader still serves (catch-up.ts), so the final
  // batch fits in the commit window. Its route takes one commit window at most; its answer, a refusal included, is read.
  if (running && !problems.length) {
    const u = await src.api('POST', '/api/leader/switch/catch-up', { to: st.to, switchId: st.id }, settings.commitWindowMs + 60_000).catch((err) => ({ status: 0, json: { why: (err as Error).message } }))
    const j = u.json as { ok?: boolean; why?: string } | null
    if (!j?.ok) problems.push(`the standby on ${st.to} is not caught up, so the final batch would not fit in the commit window: ${j?.why ?? `status ${u.status}`}`)
  }
  if (problems.length) throw new StepFailed(problems.join('; '))
}
