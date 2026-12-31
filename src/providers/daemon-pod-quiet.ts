/**
 * Is this pod idle, judged in the pod itself, so that it can go to sleep while the leader's computer is
 * away (src/pods/quiet.ts says how the controller reads it). It is the leader's own rule
 * (core/pods/manager.ts busyReason), with one difference: a session that rests between turns with nothing
 * of its own under way is idle here, since the leader, who would end its process first, is not there.
 *
 * A sleep ends every program of the pod on one backend, so not knowing is "at work": a session that said
 * nothing yet, a list of programs that could not be read, a look that is overdue.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts); it does nothing on a machine
 * that is no pod.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { DaemonEnv, DaemonLog } from './daemon-module-deps.js'
import type { SessionData } from './daemon-session-types.js'
import type { SessionSnapshot } from './daemon-fold.js'
import type { SessionProtection } from './daemon-idle-scan.js'
import { isClaudeLine, WHAT_RUNS } from './pod-what-runs.js'
import { ACTOR_ADDRESS, QUIET_FILE, QUIET_PORT, type QuietAnswer } from '../pods/quiet.js'

export const LOOK_MS = 5_000
/**
 * The list of programs is read again this often. A turn or a command that starts one is seen at the next look;
 * one typed in a terminal shows only here, and a sleep that came first would end it.
 */
export const PROGRAMS_MS = 15_000
/** No look for this long: the pod slept (its clock jumped over that time) or stood still. Its quiet starts anew. */
export const GAP_MS = 60_000
/** A changed reason for being at work is logged at most this often. */
const SAY_MS = 60_000

export interface DaemonPodQuietDeps<W extends object> {
  daemonEnv: DaemonEnv
  HOME_DIR: string
  sessions: Map<string, SessionData<W>>
  assembleSessionSnapshot: (session: SessionData<W>) => SessionSnapshot
  deriveSessionProtection: (session: SessionData<W>, sid: string, now: number) => SessionProtection
  /** Commands run here for another machine (host_exec), now. */
  commandsRunning: () => number
  /** Sessions of the other engines whose program runs, now. */
  acpRunning: () => number
  /** WHAT_RUNS, run: its output, or null when it could not be read. */
  readPrograms: (script: string) => Promise<string | null>
  setInterval: typeof globalThis.setInterval
  logMsg: DaemonLog
  now?: () => number
  quietFile?: string
  /** The disk-write ledger of the server this runtime is in; a program of its own keeps none. */
  noteDiskWrite?: (file: string, bytes: number) => void
}

/** Why this session is at work, or null: it rests. */
export function sessionWork(s: SessionSnapshot, now: number): string | null {
  if (!(s.v > 0)) return 'a session said nothing yet'
  if (s.turnActive || s.gatingBgCount > 0) return 'a session is in a turn'
  if (s.pendingPermission) return 'a session waits for a permission'
  if ((s.detachedBgCount ?? 0) > 0) return 'a background command or subagent runs'
  if (s.teamActive) return 'an agent team runs'
  if (typeof s.wakeupAt === 'number' && s.wakeupAt > now) return 'a wakeup is due'
  if (s.cronActive) return 'a /loop is armed'
  return null
}

export function createDaemonPodQuiet<W extends object>(deps: DaemonPodQuietDeps<W>) {
  const { daemonEnv, HOME_DIR, sessions, assembleSessionSnapshot, deriveSessionProtection, commandsRunning, acpRunning, readPrograms, setInterval, logMsg } = deps
  const now = deps.now ?? Date.now
  const quietFile = deps.quietFile ?? QUIET_FILE
  let quietSince: number | null = null
  let lookedAt = 0
  /** The newest list of programs, and when it was asked for; `seen` null: it could not be read. */
  let programs: { at: number; seen: string | null } | null = null
  let reading: Promise<void> | null = null
  /** How far each session's stream had come: a turn shorter than a look still shows. */
  let moved = ''
  let said = ''
  let saidAt = 0

  /** Work this process knows of itself, without asking the machine. */
  function known(at: number): string | null {
    if (commandsRunning() > 0) return 'a command of another machine runs'
    if (acpRunning() > 0) return 'a session of another engine is open'
    for (const [sid, s] of sessions) {
      if (s.state !== 'running') continue
      if (s.pendingCtrl) return 'a session waits for a permission'
      if (s.ttftSendTs != null) return 'a message waits for its answer'
      const why = sessionWork(assembleSessionSnapshot(s), at)
      if (why) return why
      const kept = deriveSessionProtection(s, sid, at).source
      if (kept) return `a session is kept for its ${kept}`
    }
    return null
  }

  /**
   * The program of a line, or '' for the Claude Code of a session held here, whose work `known` reads. Any
   * other Claude Code (one typed in a terminal, one a command left running) is a program like the rest.
   */
  function otherProgram(line: string): string {
    const m = /^\s*(\d+) (\d+) (.*)$/.exec(line)
    if (!m) return line.trim()
    const own = isClaudeLine(m[3]) && [...sessions.values()].some((s) => s.state === 'running' && s.pid != null && (s.pid === Number(m[1]) || s.pid === Number(m[2])))
    return own ? '' : m[3]
  }

  function readNow(at: number): Promise<void> {
    reading ??= readPrograms(`WALNUT_IDS=1\n${WHAT_RUNS}`).catch(() => null).then((out) => {
      programs = { at, seen: out === null ? null : out.split('\n').map(otherProgram).find(Boolean) ?? '' }
    }).finally(() => { reading = null })
    return reading
  }

  function busy(why: string): void {
    quietSince = null
    try { fs.rmSync(quietFile, { force: true }) } catch { /* old in a moment, and then it says nothing */ }
    // Why it stays awake changes while it does, and the newest reason is the one that holds it.
    if (said === why || (said && said !== 'quiet' && now() - saidAt < SAY_MS)) return
    said = why; saidAt = now()
    logMsg('info', 'pod quiet: at work', { why })
  }

  /** One look. Idle only on a list of programs asked for after the last work this process knew of. */
  async function look(): Promise<void> {
    const at = now()
    if (at - lookedAt > GAP_MS || at < lookedAt) { quietSince = null; programs = null }
    lookedAt = at
    let why: string | null
    try { why = known(at) } catch (err) { why = `it could not be told: ${(err as Error).message}` }
    const streams = [...sessions].map(([sid, s]) => `${sid} ${s.state} ${s.foldState?.v}`).join('\n')
    if (streams !== moved) { moved = streams; why ??= 'a session wrote something' }
    if (why) { programs = null; busy(why); return }
    if (!programs || at - programs.at >= PROGRAMS_MS) await readNow(at)
    // Work may have come while the list was read; the next look reads both again.
    if (!programs || known(now())) { programs = null; busy('work came'); return }
    if (programs.seen === null) { programs = null; busy('its programs could not be listed'); return }
    if (programs.seen) { busy(programs.seen); return }
    quietSince ??= at
    const since = `${new Date(quietSince).toISOString()}\n`
    try {
      fs.writeFileSync(quietFile, since, { mode: 0o644 })
      deps.noteDiskWrite?.(quietFile, since.length)
    } catch { /* unsaid is at work */ }
    if (said !== 'quiet') { said = 'quiet'; logMsg('info', 'pod quiet: nothing runs', {}) }
  }

  let looking: Promise<void> | null = null
  const lookOnce = (): Promise<void> => (looking ??= look().finally(() => { looking = null }))

  /** Asked by the controller right before a sleep, so it looks now and lists the programs anew. */
  async function answer(): Promise<QuietAnswer> {
    await looking
    if (quietSince !== null) programs = null
    await lookOnce()
    return { quietMs: quietSince === null ? 0 : Math.max(0, now() - quietSince) }
  }

  /** A pod's home has the folder its main process makes (infra/kubernetes/entrypoint.sh). */
  function isPod(): boolean {
    return daemonEnv.WALNUT_POD_QUIET === '1' || (process.platform === 'linux' && fs.existsSync(path.join(HOME_DIR, '.walnut-pod')))
  }

  function start(): void {
    if (!isPod()) return
    setInterval(() => { void lookOnce() }, LOOK_MS).unref?.()
    void lookOnce()
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' || req.url !== '/quiet') { res.writeHead(404).end(); return }
      void answer().then((a) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(a)) }, () => { res.writeHead(500).end() })
    })
    // Only a Substrate actor has the address; everywhere else nothing listens.
    server.on('error', () => {})
    server.listen(QUIET_PORT, ACTOR_ADDRESS)
    server.unref()
  }

  return { start, look: lookOnce, answer }
}
