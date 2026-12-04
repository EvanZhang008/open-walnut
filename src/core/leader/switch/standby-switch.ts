/**
 * A switch that stopped after this home's server stopped for it, as the standby of the home shows it (handed-over.ts),
 * behind the experiment switchable_leader (off: nothing of this is read, and the standby is as before). The Settings
 * window that started the switch talks to a server that is gone from the switch stop on; the standby that holds the
 * port then says where the switch stands and offers the keys the window would (switch-facts.ts, switch-model.ts):
 *
 *   the job runs (its lock is held)                 its step; no key, the command that shows it (`--status`)
 *   a key's command runs, before its job's lock      "asked"; no key while it lives (past 30 s, `--status` too)
 *   the record does not read                         the command only (`walnut leader switch --status`)
 *   the marker says handed over (the hand-off ran)   the command only: it only goes forward, and the standby refuses both keys
 *   stopped while rolling back                       the command only
 *   committed (the record, or the witnesses read)    "Finish the switch"
 *   the witnesses do not answer as a majority        "Can't verify the leader"; "Recheck and resume" past the gate below
 *   stopped before the commit                        "Recheck and resume" past the gate below; "Request cancellation"
 *                                                    only while a cancel still rolls it back for sure (the handover)
 *
 * The gate of a resume before the commit is the start's one-way gate: the readiness check the switch started on found
 * the way back (check-verdict.ts verdictRefusal: this Walnut's, of the switch's target, finished within the start's
 * freshness before the switch started). Where it is closed the page gives the command and this machine to run it on.
 *
 * A key starts the command itself, `walnut leader switch --resume` or `--cancel` on this home, as the person would type
 * it, on the env a clean start gets (side.ts cleanStartEnv: no session identity, nothing of this process). That command
 * writes what it writes (a cancel's request in the home, the job's lines); this process writes nothing: it reads the
 * home's files and spawns. Only the person at this machine presses one (this-machine.ts isPersonAtThisMachine).
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { committedRecord } from './flow.js'
import type { HandedOverMarker, RecordSummary } from './records.js'

/** The forward steps of the old leader's job, in order (flow.ts; switch-model.ts SWITCH_STEPS is the window's twin). */
const SWITCH_STEPS = ['preflight', 'handover', 'stop-source', 'wait-target', 'hand-off'] as const
const ROLLING_BACK = new Set(['cancel', 'restore', 'start-source'])
const HERE = 'this computer'

/** The window's step titles (switch-model.ts stepTitle), with this machine named as the standby can name it. */
function stepTitle(step: (typeof SWITCH_STEPS)[number], target: string): string {
  switch (step) {
    case 'preflight': return `Checks ${target} and the witnesses again`
    case 'handover': return `Hands the write permission over to ${target}`
    case 'stop-source': return `Stops Walnut on ${HERE} and sends the last changes`
    case 'wait-target': return `${target} takes over`
    case 'hand-off': return 'This computer turns into a standby'
  }
}

export type RecoveryPhase = 'running' | 'asked' | 'unread' | 'handed-over' | 'rolling-back' | 'stopped-committed' | 'cant-verify' | 'stopped'
export type RecoveryKey = 'resume' | 'finish' | 'cancel'

export interface StandbyRecovery {
  switchId: string
  to: string
  /** The host row of the machine it goes to (its name on the page). */
  host: string
  phase: RecoveryPhase
  word: string
  title: string
  text: string | null
  help: string | null
  /** The help for a caller who gets no key (off this machine): `help` without the keys it names; absent: `help`. */
  helpElsewhere?: string | null
  steps: Array<{ key: string; title: string; state: 'done' | 'now' | 'next' }>
  /** What the facts allow; the page shows them to the person at this machine only, and the routes check them again. */
  keys: RecoveryKey[]
  command: string | null
  /** When the witnesses were read for this (ms), or null. */
  readAt: number | null
  /** When this home's server stopped for the switch (ms): Walnut is down since then. Null before the stop or unknown. */
  downSince: number | null
  /** Past the commit (accepted, or handed over): the new leader may run, so the page says only since when this computer stopped. */
  downCommitted: boolean
  /** The last line of the command a key started, once it ended without going through. */
  ended: string | null
  /** Phase, step and keys: the page loads again when it changes. */
  key: string
}

/** One read of the witnesses: the record standing, and whether a majority answered at all (`known`). */
export interface LiveRead { record: RecordSummary | null; known: boolean; at: number }

/** The command a key started, in this process's memory only. */
export interface StandbyCommand {
  kind: 'resume' | 'cancel'
  at: number
  pid: number | null
  /** How it ended, and when (ms). */
  exit: { code: number | null; signal: string | null; error?: string; at: number } | null
  /** Its last line, read once at its exit. */
  last: string | null
}

/** How long a key's command runs before its job holds the lock until the page also gives the command that shows it. */
const ASKED_MS = 30_000
const STATUS_COMMAND = 'walnut leader switch --status'

export interface RecoveryInput {
  marker: HandedOverMarker
  /** The switch as its record reads (switch-facts.ts factsOf; null: no record of this switch reads). */
  facts: import('./switch-facts.js').WindowSwitchFacts | null
  live: LiveRead | null
  /** Why a resume before the commit is not offered, or null (check-verdict.ts verdictRefusal). */
  gate: { code: string; why: string } | null
  host: string
  command: StandbyCommand | null
  now: number
}

const reason = (s: string) => `${s.trim().replace(/[.]+$/, '')}.`

/** The view of the stopped switch, or null when this standby has none to show (a switch that ended, a takeover). */
export function recoveryOf(i: RecoveryInput): StandbyRecovery | null {
  const { marker, facts: f, host: t } = i
  if (marker.torn || marker.takeover) return null
  const of = SWITCH_STEPS.length
  // The switch stop's moment, as the record has it (flow.ts SwitchState.stoppedAt): the downtime runs from it.
  const stopped = f?.id === marker.switchId && f.stoppedAt ? Date.parse(f.stoppedAt) : NaN
  const base = { switchId: marker.switchId, to: marker.to, host: t, readAt: i.live?.at ?? null, ended: null as string | null, downSince: Number.isFinite(stopped) ? stopped : null }
  // Past the commit (the record, or the witnesses' record), handed over, or the leader unknown: the new leader may run,
  // whatever runs here now (a Finish under way included), so the page never says Walnut is down then.
  let past = false
  const view = (v: Omit<StandbyRecovery, 'switchId' | 'to' | 'host' | 'readAt' | 'ended' | 'key' | 'downSince' | 'downCommitted'> & { ended?: string | null }): StandbyRecovery => {
    const out = { ...base, ...v, ended: v.ended ?? null, downCommitted: past || v.phase === 'handed-over' || v.phase === 'stopped-committed' || v.phase === 'cant-verify' }
    return { ...out, key: [out.phase, f?.step ?? '', out.keys.join('+'), out.ended ? 'ended' : '', out.command ?? '', i.command && !i.command.exit ? 'asked' : ''].join('|') }
  }
  if (!f || f.id !== marker.switchId) {
    return view({
      phase: 'unread', word: 'Waits for you', title: 'This computer can\'t read the switch\'s record.',
      text: `It marks a switch to ${t} (switch ${marker.switchId}) under way.`, help: 'On this computer, run the command: it says where the switch stands.',
      steps: [], keys: [], command: STATUS_COMMAND,
    })
  }
  if (f.step === 'done' || f.step === 'rolled-back') return null
  past = !!f.committed || (!!i.live?.known && committedRecord(i.live.record, { handover: f.handover ?? undefined, to: f.to }))
  const index = SWITCH_STEPS.indexOf(f.step as (typeof SWITCH_STEPS)[number]) + 1
  const rows = index > 0 ? SWITCH_STEPS.map((k, n) => ({ key: k, title: stepTitle(k, t), state: (n + 1 < index ? 'done' : n + 1 === index ? 'now' : 'next') as 'done' | 'now' | 'next' })) : []
  // In their order, as the window shows them: the title says "step N of 5", so the Nth row is that step.
  const steps = rows
  const rollingBack = ROLLING_BACK.has(f.step)
  const quiet = 'No action needed: this page updates by itself.'
  if (f.running) {
    return rollingBack
      ? view({ phase: 'running', word: 'Switching', title: `Rolling the switch to ${t} back: nothing moves.`, text: null, help: quiet, steps: [], keys: [], command: STATUS_COMMAND })
      : view({
        phase: 'running', word: 'Switching', title: `Moving your main Walnut to ${t}: step ${index} of ${of}.`, text: null,
        help: `${quiet} Walnut on ${HERE} stopped for the switch; ${t} serves your main Walnut once it takes over.`, steps, keys: [], command: STATUS_COMMAND,
      })
  }
  // A key's command, while it lives: one at a time, and no key until it ends (or its job takes the lock above).
  const c = i.command
  if (c && !c.exit) {
    const late = i.now - c.at >= ASKED_MS
    const said = c.kind === 'cancel' ? 'The command runs on this computer: the switch rolls back if it still can.' : 'The command runs on this computer: it checks again and goes on only if it is safe.'
    return view({
      phase: 'asked', word: 'Switching', steps, keys: [], text: null, command: late ? STATUS_COMMAND : null,
      title: c.kind === 'cancel' ? `Requesting cancellation of the switch to ${t}.` : f.committed ? `Finishing the switch to ${t}.` : `Resuming the switch to ${t}.`,
      help: late ? `${said} It has not reached the switch job yet.` : said,
    })
  }
  // How the last key's command ended, until the record moves on after it (another resume, from the command line).
  const movedOn = !!(c?.exit && f.last && Date.parse(f.last.at) > c.exit.at)
  const ended = !c?.exit || movedOn ? null
    : c.exit.error ? `The command could not start: ${reason(c.exit.error)}`
    : c.exit.code !== 0 && c.last ? `The last command ended: ${reason(c.last)}` : null
  if (marker.state === 'handed-over') {
    return view({
      phase: 'handed-over', word: 'Waits for you', title: `The witnesses accepted ${t}; the switch stopped at step ${index || of} of ${of}.`,
      text: 'This computer was handed over, so this page offers no key: it only goes forward.', help: 'On this computer, run the command to finish it.',
      steps, keys: [], command: 'walnut leader switch --resume', ended,
    })
  }
  if (rollingBack) {
    return view({
      phase: 'rolling-back', word: 'Waits for you', title: `Rolling the switch to ${t} back stopped.`, text: null,
      help: 'On this computer, run the command to finish it.', steps: [], keys: [], command: 'walnut leader switch --resume', ended,
    })
  }
  const known = !!i.live?.known
  const committed = f.committed || (known && committedRecord(i.live!.record, { handover: f.handover ?? undefined, to: f.to }))
  if (committed) {
    return view({
      phase: 'stopped-committed', word: 'Waits for you', title: `The witnesses accepted ${t}, but the switch stopped at step ${index} of ${of}.`,
      text: null, help: `${t} may run your main Walnut now; the switch still has to finish here, and it can no longer be cancelled. Finish the switch completes it.`,
      helpElsewhere: `${t} may run your main Walnut now; the switch still has to finish here, and it can no longer be cancelled.`,
      steps, keys: ['finish'], command: null, ended,
    })
  }
  const open = i.gate === null
  const closedWhy = i.gate ? `Resuming is not offered here: ${reason(i.gate.why)}` : ''
  if (!known) {
    return view({
      phase: 'cant-verify', word: 'Can\'t verify the leader', title: 'Can\'t verify the leader',
      text: `We can't confirm which machine holds permission: the switch to ${t} stopped at step ${index} of ${of}. Cancel isn't available.`,
      help: open ? 'Select Recheck and resume to check again and continue if it is safe. This stopped job does not resume on its own.' : `${closedWhy} On this computer, run the command.`,
      helpElsewhere: open ? 'This stopped job does not resume on its own.' : undefined,
      steps, keys: open ? ['resume'] : [], command: open ? null : 'walnut leader switch --resume', ended,
    })
  }
  const cancel = f.cancellable
  const keys: RecoveryKey[] = [...(open ? ['resume' as const] : []), ...(cancel ? ['cancel' as const] : [])]
  return view({
    phase: 'stopped', word: 'Waits for you', title: `The switch to ${t} stopped at step ${index} of ${of}.`,
    text: cancel ? `It is not committed: the witnesses have not accepted ${t}.` : `Walnut stopped here, and ${t} has not taken over yet.`,
    help: open
      ? (cancel ? 'Recheck and resume goes on only if it is safe; Request cancellation rolls it back. Neither loses anything.'
        : `Recheck and resume goes on only if it is safe. Cancelling is no longer offered: once Walnut stopped here, ${t} may take over at any moment.`)
      : (cancel ? `${closedWhy} Request cancellation rolls it back, or run the command on this computer.` : `${closedWhy} On this computer, run the command.`),
    helpElsewhere: open
      ? (cancel ? null : `Cancelling is no longer offered: once Walnut stopped here, ${t} may take over at any moment.`)
      : closedWhy,
    steps, keys, command: open ? null : 'walnut leader switch --resume', ended,
  })
}

/** Why the standby takes no `kind` key for this view, or null: the key is one the view offers. */
export function keyRefusal(kind: 'resume' | 'cancel', r: StandbyRecovery | null): { code: string; why: string } | null {
  if (!r) return { code: 'no_switch', why: 'no stopped switch from this home waits here' }
  if (kind === 'resume' ? r.keys.includes('resume') || r.keys.includes('finish') : r.keys.includes('cancel')) return null
  const id = r.switchId
  switch (r.phase) {
    case 'running': return { code: 'switch_running', why: `the job of switch ${id} runs: it goes on by itself` }
    case 'asked': return { code: 'busy', why: 'a command from this page is being handed to the switch job' }
    case 'unread': return { code: 'unsure', why: 'this computer can\'t read the switch\'s record' }
    case 'handed-over': return { code: 'handed_over', why: `switch ${id} was handed over: it only goes forward; run walnut leader switch --resume on this computer to finish it` }
    case 'rolling-back': return { code: 'rolling_back', why: `switch ${id} was rolling back: run walnut leader switch --resume on this computer to finish it` }
    case 'stopped-committed': return { code: 'committed', why: `switch ${id} was committed: it only goes forward now` }
    case 'cant-verify':
      return kind === 'cancel' ? { code: 'unsure', why: 'which machine holds the permission is not known, so a cancel is not taken here' } : { code: 'not_ready', why: r.help ?? 'the way back is not known' }
    case 'stopped':
      return kind === 'cancel'
        ? { code: 'not_cancellable', why: `switch ${id} is past its handover: once Walnut stopped here, ${r.host} may take over at any moment, so a cancel is not taken here` }
        : { code: 'not_ready', why: r.help ?? 'the way back is not known' }
  }
}

/**
 * Read the view of the stopped switch of `home`, read only: `on` false with the experiment off (nothing else is read
 * then), else the view or null (no marker of a switch, none to show).
 */
export async function standbyRecovery(o: { home: string; marker: HandedOverMarker | null; live: () => Promise<LiveRead>; command: StandbyCommand | null; env?: NodeJS.ProcessEnv; now?: number }): Promise<{ on: false } | { on: true; recovery: StandbyRecovery | null }> {
  const env = o.env ?? process.env
  const { readHomeSwitchConfig } = await import('./settings.js')
  const cfg = readHomeSwitchConfig(o.home)
  if (!cfg.flag) return { on: false }
  if (!o.marker || o.marker.torn || o.marker.takeover) return { on: true, recovery: null }
  // The record's facts as the window reads them (switch-facts.ts), not window-switch.ts: that module starts jobs.
  const [{ factsOf, readSwitchRecord, hostOfMachine }, { readCheckVerdict, verdictRefusal }, { instanceIdAt }] = await Promise.all([
    import('./switch-facts.js'), import('./check-verdict.js'), import('../../device-store.js'),
  ])
  const { st, holder } = await readSwitchRecord(o.home)
  const facts = await factsOf(o.home, st, holder)
  const [verdict, walnutId, live] = await Promise.all([readCheckVerdict(o.home, env), instanceIdAt(o.home).catch(() => null), o.live()])
  const gate = facts ? verdictRefusal({ verdict, walnutId, sw: { to: facts.to, startedAt: facts.startedAt } }) : { code: 'unread', why: 'the switch\'s record does not read' }
  return { on: true, recovery: recoveryOf({ marker: o.marker, facts, live, gate, host: hostOfMachine(cfg.settings, o.marker.to), command: o.command, now: o.now ?? Date.now() }) }
}

/**
 * The standby's part of a stopped switch (handed-over.ts): its view for the status and the page, and its keys. One
 * command at a time: a press is refused while another is being read or started, or while the command a key started
 * lives. Each key is checked again against the view read at the press, and only the person at this machine presses one.
 * `view` answers `on: false`, and `press` null, with the experiment off and whenever the home's config does not read:
 * the standby then answers and refuses as it always did.
 */
export function standbySwitchDoor(o: { home: string; env: NodeJS.ProcessEnv; liveRead: () => Promise<LiveRead> }) {
  let command: StandbyCommand | null = null
  let pressing = false
  const read = async () => {
    const { readMarker } = await import('./records.js')
    return standbyRecovery({ home: o.home, marker: readMarker(o.home), live: o.liveRead, command, env: o.env })
  }
  const view = (): Promise<Awaited<ReturnType<typeof read>>> => read().catch(() => ({ on: false as const }))
  const flagOn = async () => { try { return (await import('./settings.js')).readHomeSwitchConfig(o.home).flag } catch { return false } }
  const person = async (req: CallerLike) => (await import('../../../web/middleware/this-machine.js')).isPersonAtThisMachine(req)
  const busy = { status: 409, body: { error: 'a command from this page is being handed to the switch job', code: 'busy' } }
  return {
    view,
    /** What the page draws: undefined with the experiment off (the page as it always was). */
    async page(req: CallerLike): Promise<{ on: true; recovery: StandbyRecovery | null; person: boolean } | undefined> {
      const sw = await view()
      return sw.on ? { ...sw, person: await person(req) } : undefined
    },
    async press(kind: 'resume' | 'cancel', req: CallerLike): Promise<{ status: number; body: unknown } | null> {
      if (!(await flagOn())) return null
      if (!(await person(req))) return { status: 403, body: { error: 'Only you, at this computer, can resume or cancel the switch.', code: 'person_at_this_machine' } }
      // Taken with no wait between the look and the claim, so two presses at once start one command.
      if (pressing || (command && !command.exit)) return busy
      pressing = true
      try {
        const sw = await view()
        if (!sw.on) return null
        const why = keyRefusal(kind, sw.recovery)
        if (why) return { status: 409, body: { error: why.why, code: why.code } }
        command = await startStandbyCommand({ home: o.home, kind, env: o.env })
        return { status: 202, body: { started: true, kind, pid: command.pid } }
      } catch (err) {
        return { status: 500, body: { error: `the switch command could not start: ${err instanceof Error ? err.message : String(err)}`, code: 'command_not_started' } }
      } finally { pressing = false }
    },
  }
}

type CallerLike = Parameters<typeof import('../../../web/middleware/this-machine.js').isPersonAtThisMachine>[0]

/** Past this size the command log starts over, its last run kept beside it as `<log>.1`. */
const COMMAND_LOG_MAX = 1024 * 1024

/**
 * Start `walnut leader switch --resume` (or `--cancel`) on `home` for the person at this machine: detached, on a clean
 * start's env with this home named, its lines in the standby's command log (machine-id.ts standbyCommandLog, outside the
 * home). `onExit` gets how it ended and its last line.
 */
export async function startStandbyCommand(o: { home: string; kind: 'resume' | 'cancel'; env?: NodeJS.ProcessEnv; onExit?: (exit: StandbyCommand['exit'], last: string | null) => void }): Promise<StandbyCommand> {
  const [{ cleanStartEnv }, { serverCommand }, { standbyCommandLog }] = await Promise.all([import('./side.js'), import('../../trial-start/process.js'), import('./machine-id.js')])
  const env = o.env ?? process.env
  const home = path.resolve(o.home)
  const log = standbyCommandLog(home, env)
  await fs.promises.mkdir(path.dirname(log), { recursive: true, mode: 0o700 })
  if (((await fs.promises.stat(log).catch(() => null))?.size ?? 0) > COMMAND_LOG_MAX) await fs.promises.rename(log, `${log}.1`).catch(() => undefined)
  const fh = await fs.promises.open(log, 'a', 0o600)
  const from = (await fh.stat()).size
  const cmd = serverCommand(['leader', 'switch', o.kind === 'cancel' ? '--cancel' : '--resume', '--home', home])
  const c: StandbyCommand = { kind: o.kind, at: Date.now(), pid: null, exit: null, last: null }
  try {
    const child = spawn(cmd[0]!, cmd.slice(1), { env: { ...cleanStartEnv(env), OPEN_WALNUT_HOME: home }, detached: true, stdio: ['ignore', fh.fd, fh.fd], cwd: path.dirname(log) })
    c.pid = child.pid ?? null
    // One end only: a spawn that fails emits 'error' and may emit 'exit' too.
    let over = false
    const done = (exit: Omit<NonNullable<StandbyCommand['exit']>, 'at'>) => {
      if (over) return
      over = true
      void lastLine(log, from).then((last) => { c.last = last; c.exit = { ...exit, at: Date.now() }; o.onExit?.(c.exit, last) })
    }
    child.once('exit', (code, signal) => done({ code, signal }))
    child.once('error', (err) => done({ code: null, signal: null, error: err.message }))
    child.unref()
  } finally {
    await fh.close()
  }
  return c
}

/** The last line a command wrote in `log` since `from`. */
async function lastLine(log: string, from: number): Promise<string | null> {
  try {
    const fh = await fs.promises.open(log, 'r')
    try {
      const size = (await fh.stat()).size
      const start = Math.max(from, size - 16 * 1024)
      const buf = Buffer.alloc(Math.max(0, size - start))
      await fh.read(buf, 0, buf.length, start)
      return buf.toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? null
    } finally { await fh.close() }
  } catch { return null }
}
