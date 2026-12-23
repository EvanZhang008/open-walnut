/**
 * One machine of a switch, as its own job sees it (source-job.ts, target-job.ts): its server
 * (running or not, stop, start) and its API. Each job drives only its own machine, so this is
 * always local: a server is found by its home's single-instance lock (server.lock.json: pid and
 * port) and started as a detached child process. What crosses machines is the old leader's copy
 * link (peer.ts) and the witnesses, never a side.
 *
 * A home that handed the leader over may run a standby instead (handed-over.ts): it holds the
 * server's port but no lock in the home, so `runningServer()` (a server that may lead) does not
 * count it. `stopServer()` stops it too, and `startServer()` stops it first: a switch back
 * starts the leader on that port.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { MachinePlace } from './settings.js'
import { switchDir } from './records.js'
import { confirmStandby, readStandbyServer, SERVED_LINE, type StandbyServer } from './handed-over.js'
import { standbyServerFile } from './machine-id.js'
import { alive, serverCommand, stopPid, tail } from '../../trial-start/process.js'
import { waitForConsolePort } from './console-port.js'
import { SESSION_IDENTITY_KEYS } from '../../../providers/session-env.js'
import { consoleDir, consoleDirOfAccount } from '../../handed-over-console.js'
import type { WitnessReachReport } from './witness-reach.js'
import { callerHeaders } from '../../../lib/caller-name.js'
import { instanceLockHolderGone, readInstanceLockAt } from '../../instance-lock.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** End a server this side spawned itself that did not answer in time. */
function killSpawned(child: { pid?: number }): void {
  try { if (child.pid) process.kill(child.pid, 'SIGKILL') } catch { /* gone */ }
}

/** What a clean start keeps of the env it is started from: the account and the shell basics, as a launcher or a daemon stand-in gives (`env -i HOME USER ...`). */
const CLEAN_START_KEEP = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'USERPROFILE', 'WALNUT_IN_PROCESS_DAEMON']
/**
 * And by prefix: the machine's placement (where its daemon lives, `WALNUT_DAEMON_DIR`, its install root; the
 * desktop session's dirs) and the permission's clock (`WALNUT_LEADER_PERMIT_*`: the job and the servers it
 * starts must count the same permit).
 */
const CLEAN_START_KEEP_PREFIXES = ['WALNUT_DAEMON_', 'XDG_', 'WALNUT_LEADER_PERMIT_']
/**
 * Set by the test setup (tests/setup/exec-guard.ts), never on a real machine: this env is a test run's
 * isolation (its fake HOME, its exec guard, its knobs that keep servers off the real world), which every
 * server the test's switch starts must keep. Only the session identity is taken out then.
 */
export const TEST_ENV_PASSES_ON = 'WALNUT_TEST_ENV_PASSES_ON'

/**
 * The env every server the switch starts (a trial, the new leader, the old leader again, the old home's
 * standby, which may hold this machine's session runtime for days) gets from the job's own: only the
 * account's basics and the machine's daemon placement. The machine's `env` from leader_switch.machines is
 * laid over it by the caller; nothing else of the process that ran the switch (an agent session's
 * WALNUT_SESSION_ID and WALNUT_TASK_DIR, CLAUDECODE, a test's VITEST) reaches the servers, their runtime
 * and the CLIs it starts. So what a machine's server needs beyond that (WALNUT_CAPABILITIES,
 * WALNUT_BIND_ADDRESS, NODE_EXTRA_CA_CERTS, HTTPS_PROXY and NO_PROXY) goes in that `env`.
 */
export function cleanStartEnv(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  if (from[TEST_ENV_PASSES_ON] === '1') {
    for (const [k, v] of Object.entries(from)) if (typeof v === 'string' && !SESSION_IDENTITY_KEYS.includes(k)) env[k] = v
    return env
  }
  for (const [k, v] of Object.entries(from)) {
    if (typeof v === 'string' && (CLEAN_START_KEEP.includes(k) || CLEAN_START_KEEP_PREFIXES.some((p) => k.startsWith(p)))) env[k] = v
  }
  return env
}

export type ServerMode = 'leader' | 'trial'

export interface StartResult { ok: boolean; pid?: number; why?: string; logTail?: string }

export interface SwitchSide {
  readonly machine: MachinePlace
  /** The live server on this side's home that may lead (a standby is not one), if any. */
  runningServer(): { pid: number; port: number | null } | null
  /** The standby of a handed-over home running on this side, if any. */
  standbyServer(): StandbyServer | null
  /** A planned stop of the server and of a standby (SIGTERM, then SIGKILL after `graceMs`); resolves once both are gone. `wasRunning`: the server was. */
  stopServer(graceMs?: number): Promise<{ wasRunning: boolean }>
  /**
   * Start the server on this side's home and wait until it answers, or fails to.
   * `commitHandover`: the new leader's start after the trial, told it may commit (renew on) that handover.
   * `switchId`: a start the switch makes on the home it is making (its claim, promotion-wait.ts, lets only these boot).
   */
  /** `commitKind` 'takeover': the commit start grants over the record `commitHandover` names (runtime.ts), an automatic takeover's. */
  startServer(mode: ServerMode, timeoutMs?: number, commitHandover?: number, switchId?: string, commitUntil?: number, commitKind?: 'takeover' | 'forward'): Promise<StartResult>
  /**
   * Start this side's home again after its handover, as its launcher would: it boots as the handed-over standby
   * (handed-over.ts), which keeps this machine's witness door up. ok once the standby answers.
   */
  startStandby(timeoutMs?: number): Promise<StartResult>
  /** One request to this side's server. */
  /** A call to this machine's server: 10 s for a GET, 60 s for anything else, or `timeoutMs` (a route with a longer deadline of its own). */
  api(method: string, urlPath: string, body?: unknown, timeoutMs?: number): Promise<{ status: number; json: unknown }>
  /**
   * What THIS machine reaches of the witnesses with no leader link (ways a and b, witness-reach.ts),
   * as it would on its own: its machine identity, and the config and Walnut id of `copyHome`, its
   * own copy of the leader data (the standby copy, which carries every witness key).
   */
  reachWitnesses(copyHome: string): Promise<WitnessReachReport>
}

export class LocalSide implements SwitchSide {
  constructor(readonly machine: MachinePlace) {}

  runningServer(): { pid: number; port: number | null } | null {
    // Not a lock left by another boot or by a process whose pid another one has now: stopServer signals this pid.
    const lock = readInstanceLockAt(this.machine.home)
    return lock && alive(lock.pid) && !instanceLockHolderGone(lock) ? { pid: lock.pid, port: lock.port ?? null } : null
  }

  standbyServer(): StandbyServer | null {
    return readStandbyServer(this.machine.home, { ...process.env, ...this.machine.env })
  }

  /** Stops this home's standby, once its port confirmed the pid its file names (a pid is used again). */
  private async stopStandby(graceMs: number): Promise<void> {
    const standby = this.standbyServer()
    if (standby && await confirmStandby(standby)) await stopPid(standby.pid, graceMs)
  }

  async stopServer(graceMs = 30_000): Promise<{ wasRunning: boolean }> {
    await this.stopStandby(graceMs)
    const s = this.runningServer()
    if (!s) return { wasRunning: false }
    await stopPid(s.pid, graceMs)
    return { wasRunning: true }
  }

  async startServer(mode: ServerMode, timeoutMs = 120_000, commitHandover?: number, switchId?: string, commitUntil?: number, commitKind?: 'takeover' | 'forward'): Promise<StartResult> {
    const m = this.machine
    // A standby of this home holds the port the server is to listen on.
    await this.stopStandby(30_000)
    // So may this machine's console replica, until it sees the home it served is gone (a switch back).
    // Its console files are its account's (its HOME), which need not be this process's.
    const port = await waitForConsolePort(m.home, m.port, 30_000, m.env?.HOME ? consoleDirOfAccount(m.env.HOME) : consoleDir())
    if (!port.ok) return { ok: false, why: port.why }
    const { exited, logFile, child } = this.spawnServer(mode, commitHandover, undefined, switchId, commitUntil, commitKind)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (exited() !== null) {
        // Another process took the home first (its launcher, the app): a leader that runs there is the start asked for.
        const other = mode === 'leader' && !commitHandover ? this.runningServer() : null
        if (other && other.pid !== child.pid && (await this.api('GET', '/api/health').catch(() => null))) return { ok: true, pid: other.pid }
        return { ok: false, why: `the server exited during its start (code ${exited()})`, logTail: tail(logFile) }
      }
      // It came up as a standby (its home handed over, or another machine leads): no start.
      const standby = this.standbyServer()
      if (standby && await confirmStandby(standby)) {
        const st = await this.api('GET', '/api/leader/status').catch(() => null)
        await stopPid(standby.pid, 10_000)
        return { ok: false, why: `it runs as a standby: ${(st?.json as { message?: string } | null)?.message ?? 'another machine leads'}`, logTail: tail(logFile) }
      }
      const r = await this.api('GET', '/api/health').catch(() => null)
      const running = this.runningServer()
      if (r && r.status < 500 && running) return { ok: true, pid: running.pid }
      await sleep(250)
    }
    killSpawned(child)
    return { ok: false, why: `the server did not answer within ${Math.round(timeoutMs / 1000)} s`, logTail: tail(logFile) }
  }

  async startStandby(timeoutMs = 60_000): Promise<StartResult> {
    const running = this.standbyServer()
    if (running && await confirmStandby(running)) return { ok: true, pid: running.pid }
    // Its output goes beside its pid file, outside the home: a handed-over home stays as its final batch left it.
    const env = { ...process.env, ...this.machine.env }
    const out = standbyServerFile(this.machine.home, env).replace(/\.json$/, '.log')
    const from = await sizeOf(out)
    const { exited, logFile, child } = this.spawnServer('leader', undefined, out)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (exited() !== null) return { ok: false, why: `it exited during its start (code ${exited()})`, logTail: tail(logFile) }
      const standby = this.standbyServer()
      if (standby && await confirmStandby(standby)) return { ok: true, pid: standby.pid }
      // It found this machine's console on its port (handed-over.ts): it stays the standby, holding the machine's
      // session runtime, with the port and no pid file left to the console. 2026-11-30: a rollback's start waited for a
      // pid file, then killed it, and the machine's daemon went with it.
      if (child.pid && SERVED_LINE.test(await readFrom(logFile, from))) return { ok: true, pid: child.pid }
      // A server that would lead here is no standby: this home is not handed over.
      if (this.runningServer()) {
        await stopPid(this.runningServer()!.pid, 10_000)
        return { ok: false, why: 'it started as a server that may lead, not as a standby (the home is not handed over)', logTail: tail(logFile) }
      }
      await sleep(250)
    }
    killSpawned(child)
    return { ok: false, why: `the standby did not answer within ${Math.round(timeoutMs / 1000)} s`, logTail: tail(logFile) }
  }

  /** Spawn this home's server command, detached, its output to `logFile` (default the switch's log of `mode`). */
  private spawnServer(mode: ServerMode, commitHandover?: number, logTo?: string, switchId?: string, commitUntil?: number, commitKind?: 'takeover' | 'forward'): { child: ReturnType<typeof spawn>; logFile: string; exited: () => number | null } {
    const m = this.machine
    const cmd = m.start ?? serverCommand(['web', '--port', String(m.port)])
    const logFile = logTo ?? path.join(switchDir(m.home), `server-${mode}.log`)
    fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 })
    const out = fs.openSync(logFile, 'a', 0o600)
    const env: NodeJS.ProcessEnv = { ...cleanStartEnv(process.env), ...m.env, OPEN_WALNUT_HOME: m.home }
    if (mode === 'trial') env.WALNUT_LEADER_TRIAL = '1'
    else delete env.WALNUT_LEADER_TRIAL
    if (mode === 'leader' && commitHandover) env.WALNUT_LEADER_SWITCH_COMMIT = String(commitHandover)
    else delete env.WALNUT_LEADER_SWITCH_COMMIT
    // The commit window's end: after it this start no longer renews on the handover (runtime.ts).
    if (mode === 'leader' && commitHandover && commitUntil) env.WALNUT_LEADER_SWITCH_COMMIT_UNTIL = String(commitUntil)
    else delete env.WALNUT_LEADER_SWITCH_COMMIT_UNTIL
    if (mode === 'leader' && commitHandover && commitKind) env.WALNUT_LEADER_SWITCH_COMMIT_KIND = commitKind
    else delete env.WALNUT_LEADER_SWITCH_COMMIT_KIND
    if (switchId) env.WALNUT_LEADER_SWITCH_START = switchId
    else delete env.WALNUT_LEADER_SWITCH_START
    // A job's own test knob never reaches a server it starts.
    delete env.WALNUT_LEADER_SWITCH_KILL_AT
    const child = spawn(cmd[0], cmd.slice(1), { env, detached: true, stdio: ['ignore', out, out] })
    fs.closeSync(out)
    let exited: number | null = null
    child.on('exit', (code, signal) => { exited = code ?? (signal ? 128 : 1) })
    child.unref()
    return { child, logFile, exited: () => exited }
  }

  /**
   * On this computer, in this process with the other machine's identity (its machine-id file and
   * witness root from its env): the same function a side on another machine runs there.
   */
  async reachWitnesses(copyHome: string): Promise<WitnessReachReport> {
    const [{ readHomeSwitchConfig }, { instanceIdAt }, { thisMachine }, { probeWitnessReach }] = await Promise.all([
      import('./settings.js'), import('../../device-store.js'), import('./permit-ops.js'), import('./witness-reach.js'),
    ])
    const cfg = readHomeSwitchConfig(copyHome)
    if (!cfg.settings) throw new Error(`${copyHome} has no leader_switch section the new leader would read`)
    const walnutId = await instanceIdAt(copyHome)
    if (!walnutId) throw new Error(`${copyHome} holds no Walnut id`)
    const env = { ...process.env, ...this.machine.env }
    // A host of the leader also reaches the leader's machine's witness over its own host link (leader-relay.ts).
    const hostLink = await (await import('./leader-relay.js')).hostLinkCallHere(walnutId, env).catch(() => null)
    return probeWitnessReach({ places: cfg.settings.witnesses, params: cfg.settings.params, here: thisMachine(env, walnutId), walnutId, ...(hostLink ? { hostLink } : {}) })
  }

  async api(method: string, urlPath: string, body?: unknown, timeoutMs?: number): Promise<{ status: number; json: unknown }> {
    const res = await fetch(`http://127.0.0.1:${this.machine.port}${urlPath}`, {
      method,
      headers: { 'content-type': 'application/json', ...callerHeaders({ detail: 'leader-switch' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A handover or cancel waits on the witnesses (seconds, more when some do not answer).
      signal: AbortSignal.timeout(timeoutMs ?? (method === 'GET' ? 10_000 : 60_000)),
    })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
}

/** A file's size now (0: none). */
async function sizeOf(file: string): Promise<number> {
  return (await fs.promises.stat(file).catch(() => null))?.size ?? 0
}

/** What `file` holds from byte `from` on, at most 64 KB of it ('' when it cannot be read). */
async function readFrom(file: string, from: number): Promise<string> {
  const fh = await fs.promises.open(file, 'r').catch(() => null)
  if (!fh) return ''
  try {
    const buf = Buffer.alloc(Math.max(0, Math.min(64 * 1024, (await fh.stat()).size - from)))
    await fh.read(buf, 0, buf.length, from)
    return buf.toString('utf8')
  } catch { return '' } finally { await fh.close().catch(() => {}) }
}
