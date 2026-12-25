/**
 * The cross-machine rehearsals (docs/reference/leader-switch.md, "Rehearsal (a)" and "(b)"): the switch between
 * two machines of a RemoteWorld, every process real (servers, daemons, the companion, a host replica), only the
 * Claude CLI mocked. The switch command runs on the machine that leads; the new leader's job runs on its machine,
 * started over the copy link (A's link to B's daemon); every check reads what each machine has on its own disk,
 * on that machine (machine-io.ts: in this process for a machine here, through the agent for B in rehearsal (b)).
 * (a) and (b) run these same scenarios: only the world differs (remote-world.ts, real-world.ts). One world for
 * the whole run: each scenario starts from "one machine leads, the other holds its standby copy", and each switch
 * that completes turns the roles round for the next.
 *
 * Printed per scenario: one line per check (PASS/FAIL, its evidence in brackets), and the measured times.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import YAML from 'yaml'
import { compareKept, describeKept, type HomeSnapshot } from '../../src/core/home-manifest/home-kept.js'
import type { MayActLine } from '../../src/core/leader/switch/records.js'
import type { SwitchState, TargetState } from '../../src/core/leader/switch/flow.js'
import { witnessDir } from '../../src/core/leader/switch/witness-route.js'
import { WITNESS_DOOR_CHALLENGE, WITNESS_DOOR_PATH, WITNESS_RELAY_SUB } from '../../src/core/leader/switch/witness-wire.js'
import { Checks, KILL_POINTS, NOT_CAUGHT_UP, PreflightRefusedCaughtUp, StandbyNotCaughtUp, catchUpBoundMs, slowCopyBackCapMs, SLOW_COPY_BACK_STALL_MS, SLOW_COPY_BYTES_PER_SEC, untilFirstBatchLanded, caughtUpBeforeSwitch, caughtUpSaid, switchOnCaughtUp, type CaughtUp, actsByItsLog, checkCarried, checkOneLeader, checkNoOldPaths, checkNoOverlap, cronDoorCalls, seed, serverLog, startLoad, status, untilCaughtUp, waitFor, waitForBatch, writeFiller, type Check, type LogLine, type FillerPlace, type Seeded } from './rehearsal.js'
import { inProcessDaemonLabel, makeRemoteWorld, type InProcessDaemonSetting, type RemoteWorld, type WorldOptions } from './remote-world.js'
import { REPO, type Machine } from './world.js'
import { parseSwitchSettings } from '../../src/core/leader/switch/settings.js'
import { handOffLine } from '../../src/core/leader/switch/candidate-command.js'
import { machineIdFile } from '../../src/core/machine-id.js'
import { RELAY_BEGIN_PATH, RELAY_JOB_PATH, leaderRelaySocketPath } from '../../src/core/leader/switch/leader-relay.js'
import { RELAY_SOCKET_MAX_BYTES } from '../../src/lib/leader-relay-names.js'
import { MAC_WORLD_DIR } from './socket-room.js'
import { checkReportName, newSwitchId, switchFolder, type CheckReport } from '../../src/core/leader/switch/ticket.js'
import { retakeAfterRestartMs } from '../../src/core/leader/switch/runtime.js'
import { DEFAULT_PERMIT_PARAMS, type PermitParams } from '../../src/core/leader/permit/types.js'
import { witnessHoldMs } from '../../src/core/leader/permit/rules.js'
import { computeExpectedDaemonVersion } from '../../src/providers/daemon-version-check.js'
import { ioAt } from './machine-io.js'
import { waitOldHomeClosed, type OldHomeClosed } from './old-home-closed.js'
import { clockGap, clockReport } from './clocks.js'
import { commitAfterServerGone, mintAfterOwnCommit } from './own-commit.js'
import { orgNodes, type OrgKit } from './org-follow-rehearsal.js'
import { orgNodesFaults } from './org-follow-faults.js'
import { rehearseDoorHost, type DoorKit } from './door-host-rehearsal.js'
import { forwardedPrepSwitches, type HostRows } from './forwarded-prep.js'
import { oldMachineService, type ServiceKit } from './old-machine-service-rehearsal.js'
import { hostsView, type HostsViewKit } from './hosts-view-rehearsal.js'
import { windowSwitch, type WindowSwitchKit } from './window-switch-rehearsal.js'
import { standbyRecoveryScenario, type StandbyRecoveryKit } from './standby-recovery-rehearsal.js'
import { switchHoldScenario } from './switch-hold-rehearsal.js'
import { standbyStopScenario, type StandbyStopKit } from './standby-stop-rehearsal.js'
import type { TourKit } from './tour-rehearsal.js'
import { CutWatch, type RenewRow } from './cut-guard.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const last = (out: string, n = 3) => out.trim().split('\n').slice(-n).join(' | ')

// ---- a machine's files and records, read on that machine (the path names it: machine-io.ts ioAt) ----
const text = (p: string) => ioAt(p).op('text', p)
const exists = (p: string) => ioAt(p).op('exists', p)
const ls = (p: string) => ioAt(p).op('ls', p)
const write = (p: string, content: string) => ioAt(p).op('write', p, content)
const mayAct = (home: string) => ioAt(home).op('readMayAct', home)
const marker = (home: string) => ioAt(home).op('readMarker', home)
const switchState = (home: string) => ioAt(home).op('readSwitchState', home)
/** The Walnut id a home holds, read where the home is (B's home in rehearsal (b) is on the other machine). */
const instanceIdAt = (home: string): Promise<string | null> => ioAt(home).op('instanceIdAt', home)
const targetState = (dir: string, id: string) => ioAt(dir).op('readTargetState', dir, id)
const snapshot = async (home: string): Promise<HomeSnapshot> => new Map(await ioAt(home).op('snapshotHome', home))
const cliPidOf = (daemonDir: string, sid: string) => ioAt(daemonDir).op('cliPidOf', daemonDir, sid)
/** Is pid `pid` of machine `m` alive there. */
const pidAlive = async (m: Machine, pid: number | null) => !!pid && pid > 1 && await ioAt(m.dir).op('alive', pid)

export type Held = { number: number; holder: string; kind: string; to?: string; by?: string; nonce?: string; progress?: { seq: number; by?: string } } | null
export async function recordAt(root: string, walnutId: string, id: string): Promise<Held> {
  try { return (JSON.parse((await text(path.join(witnessDir(root, walnutId, id), 'permit-record.json'))) ?? 'null') as { held: Held } | null)?.held ?? null } catch { return null }
}

/** Who leads now and who holds its standby copy. */
export interface Roles { leader: Machine; other: Machine }

/** `notes`: what the run says of itself beside its checks (rehearsal (b): no way c link of its own; the data it was cut to). */
export interface RemoteResult { checks: Checks; times: Record<string, string>; inProcessDaemon: string; notes: string[] }

/**
 * The session identity a switch command carries when an agent runs it (an agent session's id and task dir,
 * CLAUDECODE): the main switch runs with it, and no process the jobs start may inherit it (side.ts cleanStartEnv).
 */
const JOB_SESSION_ENV = { WALNUT_SESSION_ID: 'rehearsal-job-session', WALNUT_TASK_DIR: '/rehearsal/job-task-dir', CLAUDECODE: '1' }
/** The job's session identity found in a process's env: the names, none when clean. */
const jobIdentityIn = (env: Record<string, string>): string[] => Object.keys(JOB_SESSION_ENV).filter((k) => k in env)

/** The switch command on the machine that leads: its own process, with that machine's environment. */
async function switchCmd(w: RemoteWorld, from: Machine, args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; state: SwitchState | null; target: TargetState | null }> {
  const r = await w.cli(from, ['leader', 'switch', ...args], { ...from.env, ...env })
  const state = await switchState(from.home)
  // The target's state, read on its own machine's disk (an observer's read: no process of the old machine reads it).
  const target = state ? await targetState(state.standbyDir, state.id) : null
  return { code: r.code, out: r.out, state, target }
}

/** A machine's `--status`, run there. */
async function statusOn(w: RemoteWorld, m: Machine): Promise<Record<string, any> | null> {
  const r = await w.cli(m, ['leader', 'switch', '--status'], m.env)
  try { return JSON.parse(r.out.slice(r.out.indexOf('{'))) } catch { return null }
}

/** The target job's end state, as its machine has it (the command on the old machine returns once it reads the commit). */
async function targetDone(st: SwitchState | null): Promise<TargetState | null> {
  if (!st) return null
  return waitFor('the target job to end', async () => { const t = await targetState(st.standbyDir, st.id); return t && (t.step === 'done' || t.step === 'rolled-back') ? t : null }, 240_000, 500).catch(() => targetState(st.standbyDir, st.id))
}

/** Every daemon link the new leader holds: its hosts (H, the old machine) connected, as its /api/hosts/status says. */
async function hostsConnected(w: RemoteWorld, m: Machine, hosts: string[]): Promise<boolean> {
  const r = await w.api(m, 'GET', '/api/hosts/status').catch(() => null)
  const list = (r?.json?.hosts ?? []) as Array<{ host?: string; alias?: string; key?: string; connected?: boolean; state?: string; phase?: string }>
  return hosts.every((h) => list.some((x) => (x.host ?? x.alias ?? x.key) === h && (x.connected === true || x.state === 'connected' || x.phase === 'connected')))
}

const iso = (t: number) => (Number.isFinite(t) ? new Date(t).toISOString() : 'open')

/** A machine's home started by hand after its handover: a standby naming the leader, acting on nothing, its home unchanged. */
/**
 * `m`'s standby as it answers at m's address, every second until stop(): its last answer as the standby and its pid
 * (its answer says it), and since when m's console holds the address instead (rehearsal.ts
 * status: an answer naming the leader), after which the standby, still running, answers there no more.
 */
type StandbyAnswer = { standby?: boolean; pid?: number; sessionRuntime?: { held?: string | false; why?: string } | null }
function watchStandby(w: RemoteWorld, m: Machine): { stop(): Promise<{ answer: StandbyAnswer | null; pid: number | null; consoleSince: number | null }> } {
  const got = { answer: null as StandbyAnswer | null, pid: null as number | null, consoleSince: null as number | null }
  let on = true
  const loop = (async () => {
    while (on) {
      const j = (await w.api(m, 'GET', '/api/leader/status').catch(() => null))?.json as (StandbyAnswer & { machine?: string | null }) | null
      if (j?.standby === true && (!j.machine || j.machine === m.id)) {
        got.answer = j
        // Its own pid, as its answer says it (handed-over.ts: what the switch's side checks before a signal).
        got.pid = typeof j.pid === 'number' ? j.pid : got.pid
      } else if (j?.machine && j.machine !== m.id && got.consoleSince === null) got.consoleSince = Date.now()
      await sleep(1_000)
    }
  })()
  return { stop: async () => { on = false; await loop; if (!got.answer) got.answer = (await w.api(m, 'GET', '/api/leader/status').catch(() => null))?.json ?? null; return got } }
}

async function checkHandedOverByHand(c: Checks, w: RemoteWorld, m: Machine, leader: string, label: string, offline: boolean): Promise<void> {
  // The witnesses out of reach: every door, and this machine's own (its state dir moved away).
  const own = m === w.a ? w.witnessRoot['w-a'] : w.witnessRoot['w-b']
  const io = w.io(m)
  if (offline) { await Promise.all((['w-a', 'w-b', 'w-k'] as const).map((id) => w.witnessDown(id, true))); await io.op('rename', own, `${own}.off`) }
  const before = await snapshot(m.home)
  const t0 = Date.now()
  try {
    // A standby the switch started may run there: stop it, as a person restarting the app would.
    await w.side(m).stopServer(10_000)
    const s = await w.byHand(m, label.replace(/[^a-z0-9]+/gi, '-').toLowerCase())
    try {
      const st = s.ok ? await w.api(m, 'GET', '/api/leader/status').catch(() => null) : null
      const j = st?.json
      if (s.ok && j?.machine === leader && leader !== m.id) {
        // m's console holds its address (its host service of the leader, leader-switch-console.md): a start by hand
        // says so and stays, holding nothing (as console-rehearsal.ts byHandBesideConsole), and a write there goes to
        // the leader through the console, never into this home (its home is checked below).
        const said = await waitFor('the console line', async () => new RegExp(`served by this machine's replica of ${leader}`).test(await s.logText()) || null, 30_000, 500).then(() => true).catch(() => false)
        c.add(`${label}: starts and stays up beside ${leader}'s console on its address, saying so`, said && await pidAlive(m, s.pid ?? null),
          `${said ? 'the console line' : 'no console line'}; ${(await s.logText()).split('\n').filter((l) => /listening on|console|standby/.test(l)).slice(-1)[0] ?? ''}`)
        const write = await w.api(m, 'POST', '/api/tasks', { title: 'written beside the console', project: 'Rehearsal' }).catch(() => null)
        const on = m === w.a ? w.b : w.a
        const there = write?.json?.task?.id ? (await w.api(on, 'GET', `/api/tasks/${write.json.task.id}`).catch(() => null))?.status : null
        c.add(`${label}: a write at its address is ${leader}'s (through the console), never this home's`, !!write && write.status < 300 && there === 200, `write ${write?.status}; on ${on.id} ${there}`)
      } else {
        c.add(`${label}: starts and stays up as a standby naming ${leader}`, s.ok && st?.status === 200 && j?.standby === true && j?.leader === leader && j?.permit?.mayAct === false,
          s.ok ? JSON.stringify({ leader: j?.leader, state: j?.permit?.state, message: j?.message }) : (await s.logText()).split('\n').slice(-4).join(' | '))
        const write = s.ok ? await w.api(m, 'POST', '/api/tasks', { title: 'written on a standby', project: 'Rehearsal' }).catch(() => null) : null
        c.add(`${label}: a write is answered handed_over`, write?.status === 409 && write.json?.code === 'handed_over', `write ${write?.status} ${JSON.stringify(write?.json)?.slice(0, 160)}`)
      }
      await sleep(16_000)
      const doors = (await mayAct(m.home)).filter((l) => l.t >= t0)
      c.add(`${label}: it reaches no outward door and fires nothing (no line in its door log for a routine period)`, s.ok && doors.length === 0, `${doors.length} line(s) since its start`)
    } finally {
      await s.stop()
    }
  } finally {
    if (offline) { await io.op('rename', `${own}.off`, own); await Promise.all((['w-a', 'w-b', 'w-k'] as const).map((id) => w.witnessDown(id, false))) }
  }
  const kept = compareKept(before, await snapshot(m.home))
  c.add(`${label}: its home is as before (leader data and machine data, by the manifest's classes)`, kept.ok, describeKept(kept, 8, m.home))
}

/** A turn of a session: started on `on` (default the third host H; `local`: the leader's own daemon), or a message to it. */
export async function sessionTurn(w: RemoteWorld, m: Machine, o: { taskId: string; sid?: string; message: string; on?: 'h' | 'local'; cwd?: string }): Promise<{ sid: string; ok: boolean; why?: string }> {
  if (!o.sid) {
    const where = o.cwd ? { cwd: o.cwd } : o.on === 'local' ? { cwd: path.join(m.dir, 'work') } : { host: w.h.id, cwd: path.join(w.h.dir, 'work') }
    const r = await w.api(m, 'POST', `/api/v1/tasks/${o.taskId}/start`, { ...where, mode: 'bypass', message: o.message })
    if (r.status !== 202) return { sid: '', ok: false, why: `start ${r.status} ${JSON.stringify(r.json)?.slice(0, 200)}` }
    return { sid: r.json.sessionId as string, ok: true }
  }
  const r = await w.api(m, 'POST', `/api/v1/sessions/${o.sid}/messages`, { message: o.message, text: o.message })
  return { sid: o.sid, ok: r.status < 300, ...(r.status < 300 ? {} : { why: `send ${r.status} ${JSON.stringify(r.json)?.slice(0, 200)}` }) }
}

/** Does the CLI transcript of session `sid` on machine `m` (under its HOME's .claude/projects) hold `text`? Read there. */
const transcriptHas = (m: Machine, sid: string, t: string) => ioAt(m.dir).op('transcriptHas', m.dir, sid, t)

/** How many times each answer of the mock CLI ("echo: <message>") shows in the session's history on `m`. */
export async function answersOn(w: RemoteWorld, m: Machine, sid: string): Promise<Map<string, number>> {
  const r = await w.api(m, 'GET', `/api/v1/sessions/${sid}/history`).catch(() => null)
  const counts = new Map<string, number>()
  const walk = (x: unknown): void => {
    if (typeof x === 'string') { for (const hit of x.match(/echo: [A-Za-z0-9 -]+/g) ?? []) counts.set(hit.trim(), (counts.get(hit.trim()) ?? 0) + 1); return }
    if (Array.isArray(x)) { for (const y of x) walk(y); return }
    if (x && typeof x === 'object') for (const v of Object.values(x)) walk(v)
  }
  const msgs = (r?.json?.messages ?? r?.json?.history ?? r?.json ?? []) as unknown[]
  for (const msg of Array.isArray(msgs) ? msgs : []) {
    const m2 = msg as { role?: string; type?: string; content?: unknown; text?: unknown }
    if (m2.role === 'user' || m2.type === 'user') continue
    walk(m2.content ?? m2.text)
  }
  return counts
}

/** The built daemon every machine here runs (remote-world.ts startHostDaemon 'standalone', built) against its source's hash. */
function builtDaemon(): { ok: boolean; why: string } {
  const file = path.join(REPO, 'dist', 'daemon-binaries', `daemon-${process.platform}-${process.arch}.version`)
  const built = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null
  const source = computeExpectedDaemonVersion()
  return { ok: !!built && built === source, why: `built ${built ?? 'none'}, source ${source ?? 'unknown'}${built !== source ? ' (bash scripts/build-daemon.sh)' : ''}` }
}

/** Which world a run builds: rehearsal (a)'s (makeRemoteWorld) unless another is given (real-world.ts, rehearsal (b)). */
export type MakeWorld = (root: string, opts: WorldOptions) => Promise<RemoteWorld>

export async function rehearseRemote(root: string, print: (c: Check) => void, opts: { portA: number; portB: number; fillerGb?: number; filler?: FillerPlace; log?: (s: string) => void; only?: string[]; slowCopyBack?: boolean; inProcessDaemon?: InProcessDaemonSetting; world?: MakeWorld; onWorld?: (w: RemoteWorld) => void; gitWatch?: string }): Promise<RemoteResult> {
  const log = opts.log ?? (() => {})
  const c = new Checks(print)
  const times: Record<string, string> = {}
  const notes: string[] = []
  const setting = opts.inProcessDaemon ?? 'default'
  const inProcessDaemon = inProcessDaemonLabel(setting)
  // A daemon built from older source would rehearse that one: nothing runs on a stale build.
  const daemon = builtDaemon()
  if (!c.add('boot: the built daemon every machine runs is built from this source', daemon.ok, daemon.why)) return { checks: c, times, inProcessDaemon, notes }
  // `takeover` names its three faults.
  const only = opts.only?.flatMap((n) => (n === 'takeover' ? Object.keys(TAKEOVER_SCENARIOS) : n === 'stand-down' ? [...Object.keys(STAND_DOWN_SCENARIOS), 'mac-stand-down'] : [n]))
  const want = (name: string) => !only?.length || only.includes(name)
  // The worlds of their own, after the shared one: mac-shaped (rehearsal (a) only: its B keeps no witness), the door
  // world (rehearsal (a) only: its H runs under a service launcher), and each takeover fault (the takeover on: the
  // shared world keeps it off). In rehearsal (b) a takeover runs only when named: each fault then makes a world of its own there.
  const ownWorlds = async () => {
    // With another machine's B (rehearsal (b)) it runs only when named, and alone: it is a world of its own, and a run makes one there.
    if (want('mac-shaped') && (!opts.world || only?.includes('mac-shaped'))) await rehearseMacShaped(root, c, { ...opts, inProcessDaemon: setting }, times, notes, log)
    // The experiment turned off on the Mac-shaped leader after a switch to it (mac-stand-down.ts): its witnesses are
    // kept by host services with the leader's config copy, and w-k.
    if (want('mac-stand-down') && !opts.world) {
      const { MAC_STAND_DOWN_WORLD, macStandDownAfterSwitch } = await import('./mac-stand-down.js')
      await rehearseMacShaped(root, c, { ...opts, inProcessDaemon: setting }, times, notes, log, { ...MAC_STAND_DOWN_WORLD, then: macStandDownAfterSwitch })
    }
    if (want('door-host') && !opts.world) await rehearseDoorHost(root, c, { ...opts, inProcessDaemon: setting }, log, (w) => doorKit(c, w, { log, times, notes }))
    // The switch set up from Settings > Remote Hosts on a Walnut with none (setup-rehearsal.ts): the door world before any setup.
    if (want('setup-from-nothing') && !opts.world) {
      const { rehearseSetup } = await import('./setup-rehearsal.js')
      await rehearseSetup(root, c, { ...opts, inProcessDaemon: setting }, log, (w) => shortEnough(c, w))
    }
    for (const [i, [name, fault]] of Object.entries(TAKEOVER_SCENARIOS).entries()) {
      if (!want(name) || (opts.world && !only?.includes(name))) continue
      const { rehearseRemoteTakeover } = await import('./remote-takeover.js')
      // A short folder: the leader relay's socket path under it is capped (shortEnough).
      await rehearseRemoteTakeover(path.join(root, fault), c, fault, { portA: opts.portA + 30 + 2 * i, portB: opts.portB + 30 + 2 * i, inProcessDaemon: setting, log, ...(opts.world ? { world: opts.world } : {}) }, times, notes)
    }
    // The experiment turned off on the leader, each way in a world of its own (stand-down-rehearsal.ts).
    for (const [i, [name, way]] of Object.entries(STAND_DOWN_SCENARIOS).entries()) {
      if (!want(name) || (opts.world && !only?.includes(name))) continue
      if (way === 'host-off' && opts.world) { notes.push('stand-down (host-off) runs in rehearsal (a) only: it needs the way c link to w-b\'s service'); continue }
      const { rehearseRemoteStandDown } = await import('./remote-takeover.js')
      await rehearseRemoteStandDown(path.join(root, `sd-${i}`), c, way, { portA: opts.portA + 50 + 2 * i, portB: opts.portB + 50 + 2 * i, inProcessDaemon: setting, log, ...(opts.world ? { world: opts.world } : {}) }, times, notes)
    }
  }
  if (opts.world && only?.includes('mac-shaped') && only.length > 1) {
    c.add('mac-shaped with another machine\'s B runs alone (--only mac-shaped): it is a world of its own and a real run makes one world', false, `--only ${only.join(',')}`)
    return { checks: c, times, inProcessDaemon, notes }
  }
  // `--only` of worlds of their own (mac-shaped, door-host, the takeovers): those alone. With another machine's B, only mac-shaped is one.
  if (only?.length && only.every((n) => OWN_WORLDS.includes(n) || n in TAKEOVER_SCENARIOS || n in STAND_DOWN_SCENARIOS) && (!opts.world || !only.some((n) => OWN_WORLDS.includes(n) && n !== 'mac-shaped'))) {
    await ownWorlds()
    return { checks: c, times, inProcessDaemon, notes }
  }
  let w: RemoteWorld
  try {
    w = await (opts.world ?? makeRemoteWorld)(root, { portA: opts.portA, portB: opts.portB, log, inProcessDaemon: setting, ...(opts.gitWatch ? { gitWatch: opts.gitWatch } : {}) })
  } catch (err) {
    // A world that did not start stopped what it had started (remote-world.ts, real-world.ts): a check of its own.
    c.add('boot: the world starts (every machine, daemon and link)', false, err instanceof Error ? err.message : String(err))
    return { checks: c, times, inProcessDaemon, notes }
  }
  opts.onWorld?.(w)
  Object.assign(times, w.times)
  // The other machine's disk allows no large home (real-world.ts judgeFacts): the small-data scenarios only.
  const fillerGb = w.noFiller ? 0 : opts.fillerGb
  if (w.noFiller) notes.push(`no --gb ${opts.fillerGb} filler: ${w.noFiller}`)
  const roles: Roles = { leader: w.a, other: w.b }
  try {
    // A work dir too deep for the leader relay's unix socket: every machine's service refuses to serve the relay (its
    // `.sock.why` says so), and the forwarded scenario fails for that alone (the lead's 2026-11-26 run, 177 bytes).
    if (!shortEnough(c, w)) return { checks: c, times, inProcessDaemon, notes }
    if (want('flag-off')) await flagOff(c, w)
    const booted = await bootWorld(c, w, { fillerGb, filler: opts.filler, log, times, notes })
    if (!booted) return { checks: c, times, inProcessDaemon, notes }
    const { walnutId, s } = booted
    const catchUpMs = catchUpBoundMs(fillerGb)
    const ctx: Ctx = { c, w, roles, carried: { tasks: [...s.tasks], notes: [...s.notes], pluginFiles: [...s.pluginFiles] }, times, log, catchUpMs, seen: null, inProcess: setting !== 'off', ...(opts.slowCopyBack ? { slowCopyBack: { stallMs: SLOW_COPY_BACK_STALL_MS } } : {}) }
    // The command run on B while B is no host of A yet (no host service of this Walnut there): refused, naming A.
    if (want('forwarded')) await forwardNoLink(ctx)
    if (want('main')) {
      await mainScenario(c, w, roles, s, times, log, setting, catchUpMs)
      await everyWitnessHoldsLeader(ctx, 'main', walnutId)
      await renewTimeLines(ctx, 'after main')
    }
    for (const [name, run] of SCENARIOS) {
      if (!want(name) || (NAMED_ONLY.has(name) && !only?.includes(name))) continue
      log(`--- ${name}: ${roles.leader.id} leads, ${roles.other.id} holds its copy`)
      // A standby that did not catch up before a switch is its own failure, never a failed switch: no switch was tried.
      await run(ctx).catch((err: unknown) => {
        if (err instanceof StandbyNotCaughtUp) c.add(`${name}: the standby caught up before its switch (no switch was tried)`, false, err.message)
        else if (err instanceof PreflightRefusedCaughtUp) c.add(`${name}: the switch's preflight takes the standby the rehearsal saw caught up`, false, err.message)
        else c.add(`${name}: ran to its end`, false, err instanceof Error ? err.stack ?? err.message : String(err))
      })
      await everyWitnessHoldsLeader(ctx, name, walnutId)
      if (name === 'measure') await renewTimeLines(ctx, 'after measure')
    }
  } catch (err) {
    c.add('the rehearsal ran to its end', false, err instanceof Error ? err.stack ?? err.message : String(err))
    return { checks: c, times, inProcessDaemon, notes }
  } finally {
    // The other machine's clock at the run's end, against its start reading (clocks.ts), before its agent goes.
    Object.assign(times, await clockReport().catch(() => ({})))
    await w.stop().catch(() => {})
  }
  await ownWorlds()
  return { checks: c, times, inProcessDaemon, notes }
}

/** The scenarios that build a world of their own (rehearsal (a) only): rehearseMacShaped (twice: mac-stand-down), rehearseDoorHost. */
const OWN_WORLDS = ['mac-shaped', 'mac-stand-down', 'door-host', 'setup-from-nothing']

/** The takeover's faults between machines (remote-takeover.ts), each a world of its own; `--only takeover` names all three. */
const TAKEOVER_SCENARIOS = { 'takeover-kill': 'kill', 'takeover-cut': 'cut', 'takeover-sleep': 'sleep' } as const
const STAND_DOWN_SCENARIOS = { 'stand-down-reachable': 'reachable', 'stand-down-standby-cut': 'standby-cut', 'stand-down-leader-cut': 'leader-cut', 'stand-down-host-off': 'host-off' } as const

/** The work dir is short enough for every machine's leader relay socket (a check of its own). */
export function shortEnough(c: Checks, w: RemoteWorld): boolean {
  const deep = (['a', 'b', 'h'] as const).map((k) => leaderRelaySocketPath(w.daemons[k].dir, 'any')).filter((p) => Buffer.byteLength(p) > RELAY_SOCKET_MAX_BYTES)
  return c.add(`boot: the work dir is short enough for the leader relay's socket (${RELAY_SOCKET_MAX_BYTES} bytes at most)${w.shape === 'mac' ? ' (the Mac-shaped world)' : w.doorHost ? ' (the door world)' : ''}`, deep.length === 0,
    deep.length ? `${Buffer.byteLength(deep[0]!)} bytes: ${deep[0]}; use a shorter work dir` : '')
}

/**
 * The boot every world takes: A leads on the three witnesses (init sets them up as an operator runs it), a seed on A,
 * and A's first batch at B's standby folder. Null when a boot check failed (the run stops there).
 */
export async function bootWorld(c: Checks, w: RemoteWorld, o: { fillerGb?: number; filler?: FillerPlace; log: (s: string) => void; times: Record<string, string>; notes: string[]; prefix?: string }): Promise<{ walnutId: string; s: Seeded } | null> {
  const { log, times, notes, fillerGb } = o
  // A world of its own may name its boot checks apart (the door world's); the shared and Mac-shaped worlds' read "boot: ...".
  const boot = o.prefix ? `${o.prefix}: boot` : 'boot'
  const [, third] = w.witnessIds as [string, string, string]
  const started = await w.side(w.a).startServer('leader', 300_000)
  if (!c.add(`${boot}: A starts (non-ephemeral, its own daemon, its links to B and H through proxies)`, started.ok, started.why ?? '')) return null
  const walnutId = (await instanceIdAt(w.a.home))!
  await w.startWitnessServices(walnutId)
  const init1 = await w.cli(w.a, ['leader', 'witnesses', 'init'], w.a.env)
  log(init1.out)
  const leads = await waitFor('A to lead', async () => (await status(w, w.a))?.mayAct, 120_000).catch(() => false)
  const init2 = await w.cli(w.a, ['leader', 'witnesses', 'init'], w.a.env)
  log(init2.out)
  const allThree = await waitFor('the three witnesses to hold A', async () => (await Promise.all(w.witnessIds.map((id) => recordAt(w.witnessRoot[id]!, walnutId, id)))).every((r) => r?.holder === w.a.id), 120_000).then(() => true).catch(() => false)
  // A host replica's witness is set up only over a link to its service: in rehearsal (a) way c's, in (b) a
  // setup-only link, closed now; from here on (b)'s A reaches w-b by its door, and once B has led over its daemon link to B's host replica (way c's own link is (a)'s). The Mac
  // shape: w-h's door answered init's reads only and closes now (nobody reaches a dev box's door from the Mac).
  const setupClosed = w.wayC && w.shape !== 'mac' ? true : await w.endSetupLink().catch(() => false)
  if (!w.wayC && w.shape !== 'mac' && setupClosed) notes.push(`${w.kind === 'two-machines' ? '(b)' : 'this run'} has no way c link of its own: after the one-time setup of w-b (over a setup-only link to its machine, closed right after init), A reaches w-b by its door (w-b's host replica on ${w.label}) and, once B has led, also over its daemon link to B's host replica (the 'link' way); every cut of w-b severs both (world.witnessDown, cutAllWays), and each cut is checked to leave no way open`)
  if (!c.add(`${boot}: init sets up w-a and w-k from nothing, A leads, init again adds ${third} ${w.shape === 'mac' ? 'over A\'s link to H\'s service (way c), and w-h\'s door closes for good' : w.wayC ? 'over A\'s link to B\'s service' : 'over a setup-only link to its machine, closed after it (no way c from here on)'}; all three hold A`, leads === true && init2.code === 0 && allThree && setupClosed,
    `init 1 exit ${init1.code}, A leads ${leads === true}, init 2 exit ${init2.code}, setup link closed ${setupClosed}: ${last(init2.out, 4)}${init2.code === 0 ? '' : ` (init 1: ${last(init1.out, 4)})`}`)) return null
  if (fillerGb) await writeFiller(w.a.home, fillerGb, log, o.filler)
  const s = await seed(w, w.a, 8)
  c.add(`${boot}: seed on A (tasks, notes, a plugin file, a routine)`, s.tasks.length === 8 && !!s.cronId)
  const t0 = Date.now()
  const b1 = await waitForBatch(w.b.standbyDir, t0, fillerGb ? 7_200_000 : 180_000).catch(() => 0)
  times[o.prefix ? `${o.prefix}: first standby batch over the copy link` : 'first standby batch over the copy link'] = `${((Date.now() - t0) / 1000).toFixed(1)} s`
  c.add(`${boot}: A's standby batches reach B's standby folder over A's link to B's daemon (standby.host)`, b1 > 0, `batch ${b1}; ${w.links.copy.accepted()} connection(s) through the copy link`)
  return { walnutId, s }
}

/** A to B under load, every B2a check with the witnesses and the other side remote, the third host's session, and back. */
async function mainScenario(c: Checks, w: RemoteWorld, roles: Roles, s: Seeded, times: Record<string, string>, log: (s: string) => void, setting: InProcessDaemonSetting, catchUpMs: number): Promise<void> {
  const inProcess = setting !== 'off'
  const A = roles.leader
  const B = roles.other
  // A session on H, started through A: its first answer.
  const task = await w.api(A, 'POST', '/api/tasks', { title: 'Session on the third host', project: 'Rehearsal' })
  const first = await sessionTurn(w, A, { taskId: task.json?.task?.id, message: 'ROUND one on A' })
  const answeredA = first.ok ? await waitFor('the first answer through A', async () => ((await answersOn(w, A, first.sid)).get('echo: ROUND one on A') ?? 0) > 0, 120_000).then(() => true).catch(() => false) : false
  c.add('main: a session on H started through A answers', answeredA, first.why ?? first.sid)
  // A session on A's own daemon: after the switch A is a host of B, and the session is B's on host machine-a.
  const localTask = await w.api(A, 'POST', '/api/tasks', { title: 'Session on the old leader\'s own daemon', project: 'Rehearsal' })
  const own = await sessionTurn(w, A, { taskId: localTask.json?.task?.id, message: 'ROUND own on A', on: 'local' })
  const answeredOwn = own.ok ? await waitFor('the own-daemon answer through A', async () => ((await answersOn(w, A, own.sid)).get('echo: ROUND own on A') ?? 0) > 0, 120_000).then(() => true).catch(() => false) : false
  c.add('main: a session on A\'s own daemon answers', answeredOwn, own.why ?? own.sid)
  // Its CLI, by the registry of A's daemon: the switch stop must neither kill it nor leave it with nobody watching.
  const ownPid = await cliPidOf(w.daemons.a.dir, own.sid)
  const leaderStatus = (await w.api(A, 'GET', '/api/leader/status').catch(() => null))?.json as { daemonInProcess?: boolean } | null
  c.add(`main: A's server runs its machine's daemon ${inProcess ? 'in its own process' : 'as a program of its own'}`, leaderStatus?.daemonInProcess === inProcess && !!ownPid,
    `daemonInProcess ${leaderStatus?.daemonInProcess}; the own-daemon session's CLI pid ${ownPid}`)
  const late = { rel: 'plugins/rehearsal-plugin/data/late.json', content: JSON.stringify({ late: randomBytes(4).toString('hex') }) }
  await write(path.join(A.home, late.rel), late.content)
  if (!await caughtUpBeforeSwitch(c, 'main: switch A -> B', A, B.standbyDir, { boundMs: catchUpMs })) return
  // The routine fires on A before the switch (each slot once in total is checked across it, below).
  const firedA = await waitFor('a routine slot on A', async () => (await cronDoorCalls(A.home)).some((l) => l.mayAct), 90_000, 500).then(() => true).catch(() => false)
  c.add('main: the routine fires on A before the switch', firedA)
  // A trigger A set on B as a host, as it stood before any switch: after the switch it is on B's own row.
  const legacy = await legacyOwnRowTrigger(c, w, A, B)
  // A check A runs on its own daemon: after the switch it is A's row on B (the old machine's daemon holds the script), after the switch back local.
  const swapCheck = await localCheckBeforeSwitch(c, w, A)
  const load = startLoad(w, A)
  await waitFor('the load acknowledged on A', async () => load.acked.length > 0, 60_000, 100).catch(() => {})
  // A's standby as it answers at A's address, from the switch on: once A's console stands (its host service of B,
  // leader-switch-console.md) it holds that port, and the standby, still running, answers there no more.
  const standbySeen = watchStandby(w, A)
  const sw = await switchCmd(w, A, ['--to', B.id], JOB_SESSION_ENV)
  const acked = await load.stop()
  log(sw.out)
  if (sw.code === 1 && NOT_CAUGHT_UP.test(sw.out)) { c.add('main: switch A -> B: its preflight takes the standby the rehearsal saw caught up', false, last(sw.out, 2)); return }
  const tgt = await targetDone(sw.state)
  // From here B leads: A opens no new connection to B's daemon (the copy link) or to H's (B drives H now).
  const fromA = { copy: w.links.copy.accepted(), aToH: w.links.aToH.accepted() }
  if (!c.add('main: switch A -> B completes (the command on A, the target job on B over the copy link)', sw.code === 0 && sw.state?.step === 'done' && tgt?.step === 'done', `exit ${sw.code}; target ${tgt?.step}; ${last(sw.out, 4)}`)) return
  times['downtime A -> B, copy link unslowed'] = `${((tgt?.downtimeMs ?? NaN) / 1000).toFixed(1)} s`
  c.add('main: B leads with the write permission', !!(await status(w, B))?.mayAct)
  c.add('main: the target job ran on B (its state and log in B\'s standby folder, started by B\'s daemon)', !!tgt && await exists(path.join(B.standbyDir, 'switch', `${tgt.id}.state.json`)))
  await checkCarried(c, w, B, A, { tasks: [...s.tasks, ...acked], notes: [...s.notes, ...load.notes], pluginFiles: [...s.pluginFiles, late] }, 'main A -> B')
  c.add('main: load ran across the switch', acked.length > 0, `${acked.length} tasks acknowledged by A during the switch`)
  await checkNoOldPaths(c, B, A, 'main A -> B')
  // Nothing sent twice: A's last ops replayed on B apply none twice; no one-operation door on both machines.
  const before = (await w.api(B, 'GET', '/api/tasks?project=Rehearsal%20load')).json?.tasks?.length ?? -1
  let replayed = 0
  for (const t of acked.slice(-5)) {
    const r = await w.api(B, 'POST', '/api/tasks', { title: t.title, project: 'Rehearsal load' }, t.opId)
    if (r.headers.get('x-walnut-op-replayed') === '1' && r.json?.task?.id === t.id) replayed++
  }
  const after = (await w.api(B, 'GET', '/api/tasks?project=Rehearsal%20load')).json?.tasks?.length ?? -2
  c.add('main: nothing sent twice (A\'s last accepted ops replayed on B apply none twice)', replayed === Math.min(5, acked.length) && before === after, `${replayed} replays; tasks ${before} -> ${after}`)
  await checkOneLeader(c, 'main A -> B', A, B, { stoppedAt: tgt?.stoppedAt, startedAt: sw.state?.startedAt })
  // Hosts follow: H and the old machine A connected to B.
  const tHosts = Date.now()
  const followed = await waitFor('every host connected to B', async () => hostsConnected(w, B, [w.h.id, A.id]), 180_000, 1_000).then(() => true).catch(() => false)
  const sinceDone = tgt?.readyAt ? Date.now() - Date.parse(tgt.readyAt) : NaN
  times['every host connected to the new leader after done'] = followed ? `${(sinceDone / 1000).toFixed(1)} s (waited ${((Date.now() - tHosts) / 1000).toFixed(1)} s after the command returned)` : 'not within 180 s'
  c.add('main: every host (H, and the old machine A) is connected to B', followed, JSON.stringify((await w.api(B, 'GET', '/api/hosts/status').catch(() => null))?.json?.hosts?.map((x: any) => ({ h: x.host ?? x.alias ?? x.key, c: x.connected ?? x.state ?? x.phase })) ?? null))
  // A's sessions across the switch stop: the standby of A's home holds the machine's runtime again when A's server
  // held it in process (web/standby-service.ts), so the CLI is the same process and is watched again.
  const seen = await standbySeen.stop()
  const standbyA = seen.answer
  c.add(`main: A's standby ${inProcess ? 'holds A\'s session runtime in its own process' : 'holds no runtime (A\'s daemon program outlived the server)'}`,
    standbyA?.standby === true && (inProcess ? standbyA.sessionRuntime?.held === 'in-process' : standbyA.sessionRuntime?.held === false), `${JSON.stringify(standbyA?.sessionRuntime ?? null)}${seen.consoleSince ? '; A\'s console stood since, its last answer as the standby is read' : ''}`)
  // The standby A's source job started booted with a clean env: the switch command carried an agent's session
  // identity, which the standby's runtime and every CLI it starts must not inherit.
  if (process.platform === 'linux') {
    const sbPid = seen.pid ?? await w.side(A).standbyPid()
    const sbEnv = await w.io(A).op('envOfPid', sbPid)
    c.add('main: the standby A\'s source job started boots on a clean env (the switch command\'s session identity is not in it; the machine\'s env is)',
      standbyA?.standby === true && !!sbEnv && jobIdentityIn(sbEnv).length === 0 && sbEnv.WALNUT_DAEMON_DIR === w.daemons.a.dir && sbEnv.WALNUT_CAPABILITIES === A.env?.WALNUT_CAPABILITIES,
      `pid ${sbPid}; ${sbEnv ? `job identity found: [${jobIdentityIn(sbEnv).join(', ')}]; WALNUT_DAEMON_DIR ${sbEnv.WALNUT_DAEMON_DIR}` : 'no env read'}`)
  }
  const ownAlive = await pidAlive(A, ownPid)
  const ownNamed = await cliPidOf(w.daemons.a.dir, own.sid)
  c.add('main: the switch stop did not kill the CLI of the session on A\'s own daemon (the same process, named by A\'s daemon again)',
    ownAlive && ownNamed === ownPid, `pid ${ownPid} alive ${ownAlive}; the registry names ${ownNamed}`)
  // The session on H: its facts on B with no loss and no doubling, and a message right after the switch answered once.
  const onB = await answersOn(w, B, first.sid)
  c.add('main: the session\'s turns made through A are on B once each (no loss, no doubling)', onB.get('echo: ROUND one on A') === 1, JSON.stringify([...onB]))
  const second = await sessionTurn(w, B, { taskId: task.json?.task?.id, sid: first.sid, message: 'ROUND two on B' })
  const answeredB = second.ok ? await waitFor('the answer through B', async () => ((await answersOn(w, B, first.sid)).get('echo: ROUND two on B') ?? 0) > 0, 120_000).then(() => true).catch(() => false) : false
  await sleep(5_000)
  const afterSend = await answersOn(w, B, first.sid)
  c.add('main: a message sent through B right after the switch arrives once', answeredB && afterSend.get('echo: ROUND two on B') === 1 && afterSend.get('echo: ROUND one on A') === 1, `${second.why ?? ''} ${JSON.stringify([...afterSend])}`)
  // The old machine as B's host: the handover's host steps ran on A (its credential, its host service on its own
  // daemon, its daemon's duties dropped), and the session on A's own daemon is B's now, on host machine-a.
  const hostService = await (async () => { try { return JSON.parse((await text(path.join(A.home, 'local', 'leader-switch', 'host-service.json'))) ?? 'null') as { port?: number; hostKey?: string } | null } catch { return null } })()
  c.add('main: the handover set A up as B\'s host (the host service on A\'s own daemon, recorded beside its home)', !!hostService && hostService.hostKey === A.id && Number.isInteger(hostService.port), JSON.stringify(hostService))
  const adopted = await waitFor('the own-daemon session on B', async () => {
    const r = await w.api(B, 'GET', `/api/v1/sessions/${own.sid}`).catch(() => null)
    const s2 = (r?.json?.session ?? r?.json) as { host?: string | null } | null
    return r?.status === 200 && s2?.host === A.id ? s2 : null
  }, 120_000, 1_000).then(() => true).catch(() => false)
  const ownOnB = await answersOn(w, B, own.sid)
  c.add('main: the session on A\'s own daemon is B\'s now, on host machine-a, its turn there once', adopted && ownOnB.get('echo: ROUND own on A') === 1, JSON.stringify([...ownOnB]))
  const ownSecond = await sessionTurn(w, B, { taskId: localTask.json?.task?.id, sid: own.sid, message: 'ROUND own two on B' })
  const ownAnswered = ownSecond.ok ? await waitFor('the own-daemon answer through B', async () => ((await answersOn(w, B, own.sid)).get('echo: ROUND own two on B') ?? 0) > 0, 120_000).then(() => true).catch(() => false) : false
  await sleep(5_000)
  const ownAfter = await answersOn(w, B, own.sid)
  // Where it ran: the CLI writes the turn into its transcript under its machine's HOME (A's for A's daemon, B's for B's).
  const ran = { a: await transcriptHas(A, own.sid, 'ROUND own two on B'), b: await transcriptHas(B, own.sid, 'ROUND own two on B') }
  c.add('main: a message to it through B runs on the old machine and arrives once', ownAnswered && ownAfter.get('echo: ROUND own two on B') === 1 && ownAfter.get('echo: ROUND own on A') === 1 && ran.a && !ran.b,
    `${ownSecond.why ?? ''} ${JSON.stringify([...ownAfter])}; the turn in the CLI transcript on machine-a: ${ran.a}, on machine-b: ${ran.b}`)
  // Triggers once: every routine slot through a door on one machine, once.
  await waitFor('a routine slot on B', async () => (await cronDoorCalls(B.home)).some((l) => l.mayAct), 90_000, 500).catch(() => {})
  const slotsA = (await cronDoorCalls(A.home)).filter((l) => l.mayAct).map((l) => l.opId)
  const slotsB = (await cronDoorCalls(B.home)).filter((l) => l.mayAct).map((l) => l.opId)
  const both = slotsA.filter((x) => slotsB.includes(x))
  const dup = [...slotsA, ...slotsB].filter((x, i, all) => all.indexOf(x) !== i)
  c.add('main: the routine fired each slot once in total across the switch', both.length === 0 && dup.length === 0 && slotsA.length > 0 && slotsB.length > 0, `${new Set(slotsA).size} on A, ${new Set(slotsB).size} on B, ${both.length} on both, ${dup.length} repeats`)
  // The companion keeps one primary (`__local__`), for two minutes, held by B's daemon.
  const primaries: string[] = []
  for (let i = 0; i < 24; i++) {
    const r = await fetch(`http://127.0.0.1:${w.companion.port}/api/v1/status`, { headers: { authorization: `Bearer ${w.companion.tokens.mac}` } }).then((x) => x.json()).catch(() => null) as { bridgeHosts?: Array<{ hostAlias: string; since: number }> } | null
    const locals = (r?.bridgeHosts ?? []).filter((x) => x.hostAlias === '__local__')
    primaries.push(locals.map((x) => String(x.since)).join('+') || 'none')
    await sleep(5_000)
  }
  const distinct = [...new Set(primaries)]
  c.add('main: the companion keeps one primary bridge for two minutes after the switch (one __local__, never replaced)', distinct.length === 1 && distinct[0] !== 'none' && !distinct[0]!.includes('+'), `samples of __local__ since: ${distinct.join(', ')}`)
  // The old home started by hand never leads: online, and with every witness out of reach.
  await checkHandedOverByHand(c, w, A, B.id, 'main: A started again by hand after the commit (witnesses online)', false)
  await checkHandedOverByHand(c, w, A, B.id, 'main: A started again by hand with every witness out of reach', true)
  // The switch back carries B's writes: B's copy goes to A over B's link to A's daemon.
  await checkIgnoresKept(c, 'main A -> B', B)
  const cfgB = YAML.parse((await text(path.join(B.home, 'config.yaml'))) ?? '') as { standby?: { dir?: string; host?: string } }
  c.add('main: B\'s standby now goes to A\'s standby folder on A as a host', cfgB.standby?.dir === A.standbyDir && cfgB.standby?.host === A.id, JSON.stringify(cfgB.standby))
  // B's own row stays in its config for the switch back, and B does not treat it as a remote host.
  c.add('main: B keeps its own host row in config.yaml (the switch back needs it), and the experiment is on', !!(YAML.parse((await text(path.join(B.home, 'config.yaml'))) ?? '') as { hosts?: Record<string, unknown> }).hosts?.[B.id], B.id)
  const onBWrites: Seeded['tasks'] = []
  for (let i = 0; i < 5; i++) {
    const title = `written on B ${i} ${randomBytes(3).toString('hex')}`
    const opId = `b-${i}-${randomBytes(4).toString('hex')}`
    const r = await w.api(B, 'POST', '/api/tasks', { title, project: 'Rehearsal' }, opId)
    if (r.status < 300) onBWrites.push({ id: r.json.task.id, title, opId })
  }
  const fromANow = { copy: w.links.copy.accepted(), aToH: w.links.aToH.accepted() }
  c.add('main: once B leads, A opens no new connection to B\'s daemon (the copy link) or to H\'s', fromANow.copy === fromA.copy && fromANow.aToH === fromA.aToH,
    `copy link ${fromA.copy} -> ${fromANow.copy}, A to H ${fromA.aToH} -> ${fromANow.aToH} (from B ready to the switch back)`)
  await w.side(A).startStandby().catch(() => null)
  // The copy the other way: its first batch is the whole home. The switch back waits until it caught up.
  const backUp = await untilCaughtUp(B, A.standbyDir, { boundMs: catchUpMs })
  if (!c.add('main: B\'s batches reach A\'s standby folder over B\'s link to A\'s daemon, caught up before the switch back', backUp.ok,
    backUp.ok ? `batch ${backUp.batch} (${(backUp.batchMs / 1000).toFixed(1)} s) after ${(backUp.waitedMs / 1000).toFixed(1)} s` : `${backUp.why} (no switch back was tried)`)) return
  await checkOwnRowQuiet(c, w, B, 'main A -> B', Date.parse(String(sw.state?.startedAt)) || Date.now() - 600_000)
  const keptTrigger = await checkOwnRowTrigger(c, w, B, 'main A -> B', legacy)
  await checkRunsOn(c, w, B, A, B, swapCheck, { label: 'main A -> B', go: swapCheck?.goSwitched ?? '', host: A.id })
  const back = await switchCmd(w, B, ['--back'])
  log(back.out)
  const tb = await targetDone(back.state)
  if (!c.add('main: switch back B -> A completes', back.code === 0 && back.state?.step === 'done' && tb?.step === 'done', `exit ${back.code}; target ${tb?.step}; ${last(back.out, 4)}`)) return
  times['downtime B -> A (switch back), copy link unslowed'] = `${((tb?.downtimeMs ?? NaN) / 1000).toFixed(1)} s`
  c.add('main: A leads again', !!(await status(w, A))?.mayAct)
  await checkIgnoresKept(c, 'main B -> A', A)
  await checkOwnRowQuiet(c, w, A, 'main B -> A', Date.parse(String(back.state?.startedAt)) || Date.now() - 600_000)
  await checkOwnRowTriggerAfterBack(c, w, A, B, keptTrigger)
  await checkRunsOn(c, w, A, A, B, swapCheck, { label: 'main B -> A', go: swapCheck?.goBack ?? '', host: '__local__' })
  await removeHostSwapCheck(c, w, A, swapCheck)
  const leaderAgain = (await w.api(A, 'GET', '/api/leader/status').catch(() => null))?.json as { daemonInProcess?: boolean } | null
  const againAlive = await pidAlive(A, ownPid)
  const againNamed = await cliPidOf(w.daemons.a.dir, own.sid)
  c.add(`main: after the switch back A's server runs the daemon ${inProcess ? 'in its own process again' : 'as a program of its own still'}, and the session's CLI is the same process`,
    leaderAgain?.daemonInProcess === inProcess && againAlive && againNamed === ownPid, `daemonInProcess ${leaderAgain?.daemonInProcess}; pid ${ownPid} alive ${againAlive}; the registry names ${againNamed}`)
  await checkCarried(c, w, A, B, { tasks: [...s.tasks, ...acked, ...onBWrites], notes: s.notes, pluginFiles: [...s.pluginFiles, late] }, 'main B -> A')
  await checkOneLeader(c, 'main B -> A', B, A, { stoppedAt: tb?.stoppedAt, startedAt: back.state?.startedAt })
  // What each machine's servers really ran (the target's servers are started by its daemon's job with the
  // machine's env, and read the setting from the home they boot on): the setting of this run, on both machines.
  const shapes = { a: await w.io(A).op('daemonShapes', w.daemons.a.dir), b: await w.io(B).op('daemonShapes', w.daemons.b.dir) }
  c.add(`main: every server of A and of B ran the daemon ${inProcess ? 'in its own process' : 'as a program of its own'} (their logs)`,
    inProcess ? shapes.a.inProcess > 0 && shapes.b.inProcess > 0 && shapes.a.program === 0 && shapes.b.program === 0
      : shapes.a.inProcess === 0 && shapes.b.inProcess === 0 && shapes.a.program > 0 && shapes.b.program > 0, JSON.stringify(shapes))
  const keptHome = `${A.home}.before-${back.state!.id}`
  c.add('main: A\'s handed-over home is kept beside the new one', await exists(keptHome) && (await marker(keptHome))?.state === 'handed-over')
}

// ---- the matrix: each scenario from "roles.leader leads, roles.other holds its copy" ----

interface Ctx {
  c: Checks; w: RemoteWorld; roles: Roles; carried: { tasks: Seeded['tasks']; notes: Seeded['notes']; pluginFiles: Seeded['pluginFiles'] }; times: Record<string, string>; log: (s: string) => void
  /** How long a standby may take to catch up before a switch (rehearsal.ts catchUpBoundMs, by the home's size). */
  catchUpMs: number
  /** The last caught-up standby the rehearsal saw before a switch: a preflight that refuses it is the switch's failure. */
  seen: Extract<CaughtUp, { ok: true }> | null
  /** Whether each machine's servers run its session daemon in their own process (experiment in_process_daemon). */
  inProcess: boolean
  /** `--slow-copy-back`: the copy link back is slowed before the switch that starts it; how long it may go without progress. */
  slowCopyBack?: { stallMs: number }
}

/** The kill points in the target job (on the new leader's machine): resumed there by hand; the rest in the source job, resumed with --resume. */
const TARGET_KILLS = new Set<string>(['during-wait-mark', 'during-promote', 'after-promote', 'during-trial', 'after-commit-majority', 'after-commit'])
/** The step each kill point dies in: the target job's state (target-job.ts), or the source job's (source-job.ts). */
const KILL_STEP: Record<typeof KILL_POINTS[number], string> = {
  'during-wait-mark': 'wait-mark', 'after-handover': 'stop-source', 'during-final-batch': 'stop-source', 'during-promote': 'promote',
  'after-promote': 'trial', 'during-trial': 'trial', 'after-commit-majority': 'commit', 'after-commit-seen': 'wait-target', 'after-commit': 'start-target',
}

/** The machine's key in the world, for its links. */
const keyOf = (w: RemoteWorld, m: Machine): 'a' | 'b' => (m === w.a ? 'a' : 'b')
const ownWitness = (w: RemoteWorld, m: Machine): 'w-a' | 'w-b' => (m === w.a ? 'w-a' : 'w-b')
const otherWitness = (w: RemoteWorld, m: Machine): 'w-a' | 'w-b' => (m === w.a ? 'w-b' : 'w-a')

/**
 * A few writes on the leader the next switch must carry; then the standby at the other machine caught up (a batch
 * begun after them that fits the switch's budget, rehearsal.ts untilCaughtUp), within the run's bound. Its end is
 * StandbyNotCaughtUp: the scenario stops before its switch and says so, never as a failed switch.
 */
async function writeAndBatch(x: Ctx, label: string): Promise<void> {
  const { w, roles } = x
  for (let i = 0; i < 3; i++) {
    const title = `${label} ${i} ${randomBytes(3).toString('hex')}`
    const opId = `${label}-${i}-${randomBytes(4).toString('hex')}`.replace(/[^A-Za-z0-9-]/g, '-')
    const r = await w.api(roles.leader, 'POST', '/api/tasks', { title, project: 'Rehearsal' }, opId)
    if (r.status < 300) x.carried.tasks.push({ id: r.json.task.id, title, opId })
  }
  const cu = await untilCaughtUp(roles.leader, roles.other.standbyDir, { boundMs: x.catchUpMs })
  if (!cu.ok) throw new StandbyNotCaughtUp(cu.why)
  x.seen = cu
}

/** The resume a person runs on the new leader's machine for a target job that died there: its own job, its own env. */
async function resumeTargetOn(w: RemoteWorld, m: Machine, st: SwitchState): Promise<{ code: number | null; out: string }> {
  return w.cli(m, ['leader', 'switch', '--job', 'target', '--switch', st.id, '--standby-dir', st.standbyDir], m.env)
}

/** A target job that died on its machine (its state there, no job holding its lock), or null within `ms`. */
async function deadTarget(w: RemoteWorld, from: Machine, ms: number): Promise<SwitchState | null> {
  return waitFor('the target job to die', async () => {
    const st = await switchState(from.home)
    if (!st) return null
    const t = await targetState(st.standbyDir, st.id)
    // Its lock, read on its machine (target-job.ts targetJobRunning).
    return t && t.step !== 'done' && t.step !== 'rolled-back' && !(await ioAt(st.standbyDir).op('targetJobRunning', st.standbyDir, st.id)) ? st : null
  }, ms, 500).catch(() => null)
}

/** Exactly one machine may act (waiting up to `ms` for the expected one), and their mayAct logs never overlapped. */
async function oneLeader(x: Ctx, label: string, expected: Machine, ms = 150_000): Promise<boolean> {
  const { c, w } = x
  const ok = await waitFor(`${expected.id} to act`, async () => (await status(w, expected))?.mayAct, ms).then(() => true).catch(() => false)
  const sa = await status(w, w.a)
  const sb = await status(w, w.b)
  // A machine whose address answers as a console: whether it acts, by its own may-act log.
  const acts = async (m: Machine, s: Awaited<ReturnType<typeof status>>) => (s?.console ? actsByItsLog(m) : !!s?.mayAct)
  const leaders = [await acts(w.a, sa) ? w.a.id : null, await acts(w.b, sb) ? w.b.id : null].filter(Boolean)
  c.add(`${label}: exactly one leader, ${expected.id}`, ok && leaders.length === 1 && leaders[0] === expected.id, `A ${JSON.stringify(sa)}, B ${JSON.stringify(sb)}`)
  await checkNoOverlap(c, label, w.a, w.b)
  return ok
}

/**
 * The switch leader -> other: the command on the leader; `during` runs while it runs; roles turn round when it
 * completed. Refused by its preflight as not caught up after the rehearsal saw the standby caught up:
 * PreflightRefusedCaughtUp, the switch's failure; unless `notCaughtUp: 'return'` (the caller waits and tries again).
 */
async function runSwitch(x: Ctx, label: string, o: { env?: Record<string, string>; during?: (from: Machine, to: Machine) => Promise<void>; notCaughtUp?: 'throw' | 'return' } = {}): Promise<{ code: number | null; out: string; state: SwitchState | null; target: TargetState | null }> {
  const { w, roles } = x
  const from = roles.leader
  const to = roles.other
  const run = switchCmd(w, from, ['--to', to.id], o.env)
  if (o.during) await o.during(from, to)
  const r = await run
  x.log(`${label}:\n${r.out}`)
  // Every scenario waits for its standby first (writeAndBatch): the switch's own refusal after it is the switch's failure.
  if (r.code === 1 && NOT_CAUGHT_UP.test(r.out) && o.notCaughtUp !== 'return') {
    throw x.seen
      ? new PreflightRefusedCaughtUp(`the rehearsal saw the standby caught up (${caughtUpSaid(x.seen)}) and the switch's preflight refused it as not caught up: ${last(r.out, 1)}`)
      : new StandbyNotCaughtUp(`the switch's preflight refused it, and the rehearsal had not seen the standby caught up: ${last(r.out, 1)}`)
  }
  // A source job that died (exit 4) is resumed by the caller at once: waiting for the target job first would
  // outlast the old leader's stop wait, and its server would take the handover back before the resume.
  if (r.code === 4 && !o.during) return r
  const t = await targetDone(r.state)
  r.target = t
  if (r.state?.step === 'done' && t?.step === 'done') { roles.leader = to; roles.other = from }
  return r
}

// ---- the command on the machine that will lead (candidate-command.ts, leader-relay.ts) ----

/** That machine's leader relay socket: its host service of this Walnut listens there (replica/leader-relay-entry.ts). */
const relaySocketOf = (w: RemoteWorld, m: Machine): string => leaderRelaySocketPath(w.daemons[keyOf(w, m)].dir, w.walnutId)

/** The command on the machine that does not lead: `--to` itself, its standby folder, its own environment. */
function candidateCmd(w: RemoteWorld, m: Machine): ReturnType<RemoteWorld['cli']> {
  return w.cli(m, ['leader', 'switch', '--to', m.id, '--standby-dir', m.standbyDir], m.env)
}

/** Run on the other machine while it is no host of the leader: refused by name, nothing changes on either machine. */
async function forwardNoLink(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  const L = roles.leader
  const O = roles.other
  const before = (await switchState(L.home))?.id ?? null
  const r = await candidateCmd(w, O)
  x.log(`forwarded, no link:\n${r.out}`)
  c.add(`forwarded: the command run on ${O.id} with no link to the leader refuses, naming the machine to run it on`,
    r.code === 1 && r.out.includes(`no link to the leader ${L.id}`) && r.out.includes(`run \`walnut leader switch --to ${O.id}\` on ${L.id}`), `exit ${r.code}: ${last(r.out, 2)}`)
  c.add('forwarded: and changes nothing (no switch on the leader, no marker, the leader still leads)',
    ((await switchState(L.home))?.id ?? null) === before && !(await marker(L.home)) && !!(await status(w, L))?.mayAct && !(await exists(relaySocketOf(w, O))))
}

/** The command run on the machine that will lead: refused forwards over its host link, then the switch it begins there. */
async function forwarded(x: Ctx): Promise<void> {
  const { c, w } = x
  // That machine is a host of the leader once it was the old machine of a switch (its host service follows the new
  // leader), and stays one only where the leader's config lets its server run (forwarded-prep.ts): under --only, the
  // world main leaves (A leads, B its host) takes two switches.
  const hosts = (YAML.parse((await text(path.join(x.roles.leader.home, 'config.yaml'))) ?? '') as { hosts?: HostRows } | null)?.hosts
  const prep = forwardedPrepSwitches({ hosts, leader: x.roles.leader.id, other: x.roles.other.id, otherServesRelay: await exists(relaySocketOf(w, x.roles.other)) })
  if (!c.add('forwarded: one of the two machines may keep a host service of this Walnut (its host row does not turn its server off)', prep !== null, JSON.stringify(hosts ?? null))) return
  for (let n = 1; n <= prep; n++) {
    await writeAndBatch(x, `fwd-prep-${n}`)
    const r = await runSwitch(x, `forwarded: a switch first (${n} of ${prep})`)
    const host = n === prep ? `, so ${x.roles.other.id} is the new leader's host` : ''
    if (!c.add(`forwarded: a switch first (${n} of ${prep})${host}`, r.code === 0 && r.target?.step === 'done', `exit ${r.code}: ${last(r.out, 3)}`)) return
  }
  const L = x.roles.leader
  const O = x.roles.other
  const sock = relaySocketOf(w, O)
  // A request over that machine's relay socket is made on that machine, as a command there makes it (machine-ops.ts relay).
  const relay = (method: string, route: string, body: unknown, ms: number) => ioAt(sock).op('relay', sock, method, route, body, ms)
  // The socket is there once the host service follows; it carries a request once the leader's server has linked to
  // that machine's daemon. The relay door's own answers tell it from any other door: its whoami names the leader, and
  // an unknown switch's job is its own 404 (the tunnel port's web server knows neither).
  const up = await waitFor(`${O.id}'s leader relay`, async () => await exists(sock) && (await ioAt(sock).op('relayMachine', sock)) === L.id, 120_000, 1_000).then(() => true).catch(() => false)
  const job404 = up ? await relay('GET', `${RELAY_JOB_PATH}?switchId=none&from=0`, undefined, 5_000).catch(() => null) : null
  const sockMode = (await ioAt(sock).op('mode', sock)) ?? 0
  if (!c.add(`forwarded: ${O.id}'s host service of this Walnut serves the leader relay (its socket, 0600), and what answers over it is ${L.id}'s relay door`,
    up && (sockMode & 0o777) === 0o600 && job404?.status === 404 && /began no switch none for another machine/.test(String((job404.json as { why?: string } | null)?.why)), `${sock}; whoami ${up ? L.id : 'none'}; job ${job404?.status} ${JSON.stringify(job404?.json ?? null)}`)) return
  // Refused forwards over that very link: nothing changes.
  const before = (await switchState(L.home))?.id ?? null
  const notListed = await relay('POST', RELAY_BEGIN_PATH, { to: w.h.id, switchId: newSwitchId() }, 60_000)
  const toLeader = await relay('POST', RELAY_BEGIN_PATH, { to: L.id, switchId: newSwitchId() }, 60_000)
  const why = (r: { json: unknown }) => String((r.json as { why?: string } | null)?.why ?? '')
  c.add(`forwarded: ${L.id} refuses a begin over ${O.id}'s link for a machine not in leader_switch.machines`, notListed.status === 403 && /not in leader_switch.machines/.test(why(notListed)), `${notListed.status} ${why(notListed)}`)
  c.add(`forwarded: ${L.id} refuses a begin over ${O.id}'s link to itself (it leads already)`, toLeader.status === 403 && /leads already/.test(why(toLeader)), `${toLeader.status} ${why(toLeader)}`)
  // The trust rule on the real link: the leader's config made to name another host as ${O.id}'s (its host_key), so this
  // link is ${O.id}'s by neither name: not by this leader's key of it, not by the machine id its daemon said in its
  // hello (that account's own id, not the permit's readable name here). A body that claims to be ${O.id} counts for nothing.
  const cfgFile = path.join(L.home, 'config.yaml')
  const saved = (await text(cfgFile)) ?? ''
  const cfg = YAML.parse(saved) as { leader_switch: { machines: Array<{ id: string; host_key?: string }> } }
  for (const m of cfg.leader_switch.machines) if (m.id === O.id) m.host_key = `not-${O.id}`
  await write(cfgFile, YAML.stringify(cfg))
  const notTheirs = await relay('POST', RELAY_BEGIN_PATH, { to: O.id, switchId: newSwitchId(), from: O.id, machineId: O.id, hostKey: O.id, startedBy: { machine: O.id, via: 'forwarded' } }, 60_000)
    .finally(() => write(cfgFile, saved))
  const helloId = ((await text(machineIdFile(O.dir))) ?? '?').trim()
  c.add(`forwarded: ${L.id} refuses a begin for ${O.id} over a link that is not ${O.id}'s (its key and its hello's machine id, read off the link itself)`,
    notTheirs.status === 403 && why(notTheirs) === `a switch begun from another machine is taken only from the machine it goes to (${O.id}), not from ${helloId} (host ${O.id})`, `${notTheirs.status} ${why(notTheirs)} (hello id ${helloId})`)
  c.add('forwarded: a refused forward changes nothing (no switch on the leader, no marker, it still leads)',
    ((await switchState(L.home))?.id ?? null) === before && !(await marker(L.home)) && !!(await status(w, L))?.mayAct)
  await writeAndBatch(x, 'forwarded')
  const r = await candidateCmd(w, O)
  x.log(`forwarded:\n${r.out}`)
  // The command ends with its own target job; the source job on the old leader's machine ends its hand-off on its own
  // (nothing on this machine follows it once that machine's server stopped): wait for it as the command there would.
  const began = await switchState(L.home)
  const st = began && began.id !== before
    ? await waitFor(`the source job on ${L.id}`, async () => { const s = await switchState(L.home); return s && (s.step === 'done' || s.step === 'rolled-back') ? s : null }, 120_000, 500).catch(() => switchState(L.home))
    : began
  const t = st && st.id !== before ? await targetDone(st) : null
  const done = r.code === 0 && st?.step === 'done' && t?.step === 'done'
  c.add(`forwarded: the command run on ${O.id} switches to it (its check there, the begin over its host link, the source job started on ${L.id} by its server)`, done, `exit ${r.code}; source ${st?.step}; target ${t?.step}; ${last(r.out, 4)}`)
  c.add(`forwarded: ${L.id} recorded who began it: ${O.id}, forwarded`, st?.startedBy?.machine === O.id && st.startedBy.via === 'forwarded', JSON.stringify(st?.startedBy ?? null))
  const lastLine = r.out.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? ''
  c.add(`forwarded: the command's last line on ${O.id} says ${L.id} still has its hand-off step, and to check it there with --status`, lastLine === handOffLine(L.id), lastLine)
  c.add(`forwarded: the command on ${O.id} printed the source job's lines from ${L.id} while it ran`, r.out.includes(`[on ${L.id}] `), last(r.out.split('\n').filter((l) => l.includes(`[on ${L.id}]`)).join('\n'), 2))
  if (!done) return
  x.roles.leader = O
  x.roles.other = L
  await checkCarried(c, w, O, L, x.carried, `forwarded ${L.id} -> ${O.id}`)
  await oneLeader(x, 'forwarded', O)
}

async function flagOff(c: Checks, w: RemoteWorld): Promise<void> {
  const cfgFile = path.join(w.a.home, 'config.yaml')
  const saved = (await text(cfgFile)) ?? ''
  const run = async (label: string, edit: (cfg: any) => void, refusal: RegExp) => {
    const cfg = YAML.parse(saved)
    edit(cfg)
    await write(cfgFile, YAML.stringify(cfg))
    const s = await w.byHand(w.a, label.replace(/[^a-z0-9]+/gi, '-'))
    try {
      const st = s.ok ? await w.api(w.a, 'GET', '/api/leader/status').catch(() => null) : null
      c.add(`${label}: A boots as before (a real server with its daemon), no leader status route`, s.ok && st?.status === 404, `status ${st?.status}`)
      const t = s.ok ? await w.api(w.a, 'POST', '/api/tasks', { title: `${label} task`, project: 'Rehearsal' }).catch(() => null) : null
      c.add(`${label}: a task is created as before`, (t?.status ?? 500) < 300, `status ${t?.status}`)
      const witnessCall = await w.api(w.a, 'POST', '/host-api/witness/request', { v: 1, walnutId: 'x', witness: 'w-a', request: { type: 'read' } }).catch(() => null)
      const neverHad = await w.api(w.a, 'POST', '/host-api/never-had-this', {}).catch(() => null)
      c.add(`${label}: no witness route answers, as for a path it never had`, !!witnessCall && witnessCall.status === neverHad?.status && witnessCall.status !== 200, `witness ${witnessCall?.status}, never had ${neverHad?.status}`)
      const sw = await switchCmd(w, w.a, ['--to', w.b.id])
      c.add(`${label}: the switch command refuses and changes nothing on either machine`, sw.code === 1 && refusal.test(sw.out) && !(await exists(w.b.home)) && !(await exists(path.join(w.b.standbyDir, 'switch'))), last(sw.out, 1))
      await sleep(7_000)
      const written: string[] = []
      for (const f of ['may-act.jsonl', 'switch-state.json', 'handed-over.json', 'history.json']) if (await exists(path.join(w.a.home, 'local', 'leader-switch', f))) written.push(f)
      c.add(`${label}: nothing of the permit or the switch in A's home`, written.length === 0, written.join(', ') || 'none')
    } finally {
      await s.stop()
    }
  }
  await run('flag off', (cfg) => { cfg.experimental.switchable_leader = false }, /switchable_leader is off/)
  await run('flag on, no witnesses', (cfg) => { delete cfg.leader_switch; delete cfg.standby }, /leader_switch/)
  await write(cfgFile, saved)
}

/** A net host that misses the member lists after the handover record: the switch waits, then takes its handover back; nothing stopped. */
async function netMiss(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  const L = roles.leader
  const O = roles.other
  await writeAndBatch(x, 'net-miss')
  const missFile = path.join(L.dir, 'rehearsal-retell-miss')
  const pidBefore = await w.side(L).runningPid()
  const stopFile = path.join(L.home, 'local', 'leader-switch', 'final-stop.json')
  const stopBefore = await text(stopFile)
  await write(missFile, 'box-net-only')
  let r: Awaited<ReturnType<typeof switchCmd>>
  const t0 = Date.now()
  try {
    r = await switchCmd(w, L, ['--to', O.id])
  } finally {
    await ioAt(missFile).op('rm', missFile)
  }
  const took = Date.now() - t0
  x.times['a net host that misses the lists: the switch waited before it rolled back'] = `${(took / 1000).toFixed(1)} s`
  c.add('a net host misses the lists: the switch waits, then rolls back naming the host', r.code === 3 && r.state?.step === 'rolled-back' && /box-net-only/.test(`${r.state?.rollbackWhy ?? ''} ${r.out}`) && took >= 30_000, `exit ${r.code}; ${(took / 1000).toFixed(0)} s; ${r.state?.rollbackWhy?.slice(0, 200)}`)
  const stopAfter = await text(stopFile)
  const pidAfter = await w.side(L).runningPid()
  const ticket = !!r.state && await exists(path.join(O.standbyDir, 'switch', `${r.state.id}.json`))
  c.add(`a net host misses the lists: nothing was stopped (${L.id}'s server is the same process, no switch stop ran, no ticket at ${O.id})`, !!pidBefore && pidAfter === pidBefore && stopAfter === stopBefore && !ticket, `pid ${pidBefore} -> ${pidAfter}`)
  await oneLeader(x, 'a net host misses the lists', L)
  await checkCarried(c, w, L, L, x.carried, 'a net host misses the lists')
}

/** The copy link cut right after the handover (the source job stopped there by its kill point): the final batch cannot reach the other machine. */
async function splitAfterHandover(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  const L = roles.leader
  const O = roles.other
  const copy = L === w.a ? w.links.copy : w.links.bToA
  await writeAndBatch(x, 'split-handover')
  const before = await exists(O.home) ? await snapshot(O.home) : null
  const first = await switchCmd(w, L, ['--to', O.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-handover' })
  c.add('split after the handover: the source job stopped right after the handover', first.code === 4, `exit ${first.code}; ${last(first.out, 1)}`)
  copy.setMode('drop-hold')
  try {
    const resumed = await switchCmd(w, L, ['--resume'])
    const t = await targetDone(resumed.state)
    c.add('split after the handover: the switch rolls back on both machines (no final mark reached the new one)', resumed.state?.step === 'rolled-back' && t?.step !== 'done', `source ${resumed.state?.step} (${resumed.state?.rollbackWhy?.slice(0, 160)}); target ${t?.step} (${t?.rollbackWhy?.slice(0, 160)})`)
  } finally {
    copy.setMode('pass')
  }
  await oneLeader(x, 'split after the handover', L)
  const homeNow = await exists(O.home)
  const after = homeNow ? await snapshot(O.home) : null
  const kept = before && after ? compareKept(before, after) : null
  c.add(`split after the handover: ${O.id} changed nothing (its home as before)`, before ? !!kept?.ok : !homeNow, kept ? describeKept(kept, 8, O.home) : (homeNow ? 'a home appeared' : 'no home made'))
  await checkCarried(c, w, L, L, x.carried, 'split after the handover')
}

/** Cut after the stop: the final mark is on the new machine; the copy link, and the old machine's way to the new one's witness, go. */
async function splitAfterStop(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  await writeAndBatch(x, 'split-stop')
  const L = roles.leader
  let cutAt = ''
  const cut = () => {
    if (L === w.a) { w.links.copy.setMode('severed'); w.links.doorB.setMode('drop-hold'); w.links.aToBService?.setMode('drop-hold') } else { w.links.bToA.setMode('severed'); w.links.doorA.setMode('drop-hold') }
  }
  const mend = () => { for (const p of [w.links.copy, w.links.bToA, w.links.doorA, w.links.doorB, w.links.aToBService]) p?.setMode('pass') }
  try {
    const r = await runSwitch(x, 'split after the stop', {
      during: async (from) => {
        const st = await waitFor('the old leader\'s stop', async () => { const s = await switchState(from.home); return s && ['wait-target', 'hand-off', 'done'].includes(s.step) ? s : null }, 300_000, 50).catch(() => null)
        if (st) { cut(); cutAt = st.step }
      },
    })
    c.add('split after the stop: the new leader commits on its own ways, the old machine reads the commit and hands off', r.state?.step === 'done' && r.target?.step === 'done', `cut at ${cutAt || 'never'}; source ${r.state?.step}; target ${r.target?.step} ${r.target?.rollbackWhy ?? ''}`)
  } finally {
    mend()
  }
  await oneLeader(x, 'split after the stop', roles.leader)
  await checkCarried(c, w, roles.leader, roles.other, x.carried, 'split after the stop')
}

/** Between the majority and the role swap: the new leader's job dies there, then every link of that machine goes. */
async function splitBeforeRole(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  await writeAndBatch(x, 'split-role')
  const L = roles.leader
  const O = roles.other
  const params = await readCfgParams(L)
  let window = { from: 0, to: 0, mayActFalseAfterMs: NaN, leaderSeen: '' }
  const doors = [w.links.doorA, w.links.doorB, w.links.doorK, ...(w.links.aToBService ? [w.links.aToBService] : [])]
  const r = await runSwitch(x, 'split between the majority and the role swap', {
    env: { WALNUT_LEADER_SWITCH_KILL_AT: 'after-commit-majority' },
    during: async (from, to) => {
      const st = await deadTarget(w, from, 300_000)
      if (!st) return
      // Every link of the new leader's machine, and so every door (a door is one proxy for every machine): no majority anywhere.
      let guardSplit: { end(): Promise<void> } | null = null
      try {
        w.cutMachine(keyOf(w, to), 'drop-hold')
        await w.cutAllWays(keyOf(w, to), true)
        for (const p of doors) p.setMode('drop-hold')
        guardSplit = guardCut(x, 'split between the majority and the role swap', w.witnessIds.filter((id) => w.keeps(id) !== to))
        window.from = Date.now()
        const lost = await waitFor(`${to.id} to stop acting`, async () => (await status(w, to))?.mayAct === false, params.validMs + 30_000, 250).then(() => true).catch(() => false)
        window.mayActFalseAfterMs = lost ? Date.now() - window.from : NaN
        // A while with nobody holding a majority: neither acts.
        for (let i = 0; i < 10; i++) { const sf = await status(w, from); const st2 = await status(w, to); if (sf?.mayAct || st2?.mayAct) window.leaderSeen += `${sf?.mayAct ? from.id : ''}${st2?.mayAct ? to.id : ''};`; await sleep(1_000) }
        window.to = Date.now()
      } finally {
        await (guardSplit as { end(): Promise<void> } | null)?.end()
        await w.cutAllWays(keyOf(w, to), false)
        w.cutMachine(keyOf(w, to), 'pass')
        for (const p of doors) p.setMode('pass')
      }
      await resumeTargetOn(w, to, st)
    },
  })
  const acts = (await mayAct(O.home)).filter((l) => l.event === 'door' && l.mayAct && l.t >= window.from + Math.max(window.mayActFalseAfterMs || 0, 0) && l.t <= window.to)
  c.add(`split between the majority and the role swap: ${O.id} stops acting within the lease once it lost its majority (lease ${params.validMs} ms)`, Number.isFinite(window.mayActFalseAfterMs) && window.mayActFalseAfterMs <= params.validMs + 5_000, `mayAct false ${window.mayActFalseAfterMs} ms after the cut`)
  c.add('split between the majority and the role swap: nobody acts while no side has a majority, nothing through a door', window.leaderSeen === '' && acts.length === 0, `${window.leaderSeen || 'no machine acted'}; ${acts.length} door line(s)`)
  c.add('split between the majority and the role swap: after the links return the switch finishes (the target job resumed on its machine)', r.state?.step === 'done' && r.target?.step === 'done', `source ${r.state?.step}; target ${r.target?.step} ${r.target?.rollbackWhy ?? ''}`)
  c.add(`split between the majority and the role swap: ${L.id} never led again (its marker held it)`, !((await mayAct(L.home)).some((l) => l.mayAct && l.t > (r.state?.stoppedAt ? Date.parse(r.state.stoppedAt) : Infinity))), (await marker(L.home))?.state ?? 'no marker')
  await oneLeader(x, 'split between the majority and the role swap', roles.leader)
  await checkCarried(c, w, roles.leader, roles.other, x.carried, 'split between the majority and the role swap')
}

async function readCfgParams(m: Machine): Promise<{ validMs: number }> {
  const cfg = YAML.parse((await text(path.join(m.home, 'config.yaml'))) ?? '') as { leader_switch?: unknown }
  return { validMs: (parseCfg(cfg.leader_switch)?.params.validMs) ?? 15_000 }
}
const parseCfg = (raw: unknown) => parseSwitchSettings(raw).settings
/** The permit clocks a machine's server runs on, read as it reads them (remote witnesses: the default ones). */
export async function readPermitParams(m: Machine): Promise<PermitParams> {
  const cfg = YAML.parse((await text(path.join(m.home, 'config.yaml'))) ?? '') as { leader_switch?: unknown }
  return parseCfg(cfg.leader_switch)?.params ?? DEFAULT_PERMIT_PARAMS
}

/**
 * How long a cut is given to take hold before the guard looks (a request already in flight when the cut came may still be
 * answered; after this it cannot).
 */
const CUT_SETTLE_MS = 5_000

/** A machine's permit client's answered renews, per witness, as its leader status says: undefined when unreadable, null when it has no client (or the address is another machine's console). */
async function renewRows(w: RemoteWorld, m: Machine): Promise<RenewRow[] | null | undefined> {
  const r = await w.api(m, 'GET', '/api/leader/status').catch(() => null)
  const j = r?.status === 200 ? (r.json as { machine?: string | null; permit?: { renewRtt?: RenewRow[] } } | null) : null
  if (!j) return undefined
  if (j.machine && j.machine !== m.id) return null
  return j.permit?.renewRtt ?? []
}

/**
 * The guard of a cut (cut-guard.ts): from the moment the cut holds until `end()` (call it BEFORE mending), a machine's
 * permit client must get no renew answered by any of the witnesses `ids` it does not keep itself, by any way. One that
 * does fails the check naming the way: the cut left it open, a fault of this rehearsal's cut, not a product result.
 */
function guardCut(x: { c: Checks; w: RemoteWorld; log: (s: string) => void }, label: string, ids: readonly string[], o: { mustLook?: boolean } = {}): { end(): Promise<void> } {
  const { c, w } = x
  const watch = new CutWatch(ids, (id) => w.keeps(id)?.id ?? null)
  const startedAt = Date.now()
  let looked = 0
  let baselined = false
  let done = false
  let wake = () => {}
  const stopped = new Promise<void>((r) => { wake = r })
  const sample = async (baseline: boolean) => {
    for (const m of [w.a, w.b]) {
      const rows = await renewRows(w, m)
      if (rows && rows.length) looked++
      watch.see(m.id, rows, baseline)
    }
  }
  const loop = (async () => {
    await Promise.race([sleep(CUT_SETTLE_MS), stopped])
    if (done) return
    await sample(true)
    baselined = true
    while (!done) {
      await Promise.race([sleep(1_000), stopped])
      if (!done) await sample(false)
    }
  })().catch((err: unknown) => x.log(`cut guard (${label}): ${err instanceof Error ? err.message : String(err)}`))
  return {
    async end() {
      if (done) return
      done = true
      wake()
      await loop
      if (baselined) await sample(false).catch(() => {})
      const held = ((Date.now() - startedAt) / 1000).toFixed(0)
      const name = `${label}: no way to ${ids.join(', ')} answered a renew while it was cut (a way left open is a fault of this rehearsal's cut, not a product result)`
      if (!baselined) c.add(name, !o.mustLook, `the cut held ${held} s, less than the ${CUT_SETTLE_MS / 1000} s it needs to take hold: nothing was judged`)
      // A leader that keeps renewing must show renews to look at: none seen means the guard saw nothing, not that the cut held.
      else c.add(name, watch.open().length === 0 && (!o.mustLook || looked > 0), `${watch.describe()}; held ${held} s, ${looked} look(s) at a permit client with answered renews${o.mustLook && looked === 0 ? ' (none: the guard saw no permit client to judge)' : ''}`)
    },
  }
}

/** One witness down before the switch (the old leader's own door: the candidate reaches its own and the companion), and one during it (the companion). */
async function witnessDown(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  await writeAndBatch(x, 'witness-before')
  const before = ownWitness(w, roles.leader)
  let guardBefore: { end(): Promise<void> } | null = null
  try {
    await w.witnessDown(before, true)
    guardBefore = guardCut(x, 'one witness down before the switch', [before])
    const r = await runSwitch(x, 'one witness down before the switch')
    c.add(`one witness down before the switch (${before}): the switch completes on the other two`, r.state?.step === 'done' && r.target?.step === 'done', `source ${r.state?.step}; target ${r.target?.step}; ${last(r.out, 2)}`)
  } finally {
    await (guardBefore as { end(): Promise<void> } | null)?.end()
    await w.witnessDown(before, false)
  }
  await oneLeader(x, `one witness down before the switch (${before})`, roles.leader)
  await checkCarried(c, w, roles.leader, roles.other, x.carried, 'one witness down before the switch')
  await writeAndBatch(x, 'witness-during')
  let downAt = ''
  let guardDuring: { end(): Promise<void> } | null = null
  try {
    const r = await runSwitch(x, 'one witness down during the switch', {
      during: async (from) => {
        const st = await waitFor('the handover', async () => { const s = await switchState(from.home); return s && s.step !== 'preflight' && s.step !== 'handover' ? s : null }, 120_000, 50).catch(() => null)
        if (st) { await w.witnessDown('w-k', true); guardDuring = guardCut(x, 'one witness down during the switch', ['w-k']); downAt = st.step }
      },
    })
    c.add('one witness down during the switch (w-k, the companion, after the handover): the switch completes on the other two', r.state?.step === 'done' && r.target?.step === 'done', `down at ${downAt || 'never'}; source ${r.state?.step}; target ${r.target?.step} ${r.target?.rollbackWhy ?? ''}`)
  } finally {
    await (guardDuring as { end(): Promise<void> } | null)?.end()
    await w.witnessDown('w-k', false)
  }
  await oneLeader(x, 'one witness down during the switch', roles.leader)
  await checkCarried(c, w, roles.leader, roles.other, x.carried, 'one witness down during the switch')
}

/**
 * Two witnesses down: the preflight refuses, and nothing changes on either machine. Each home is compared by
 * the manifest's classes (home-kept) over the refused switch, less what it changed by itself over a control
 * interval just before (the leader's routine slot; on the other machine, a session it started while it led,
 * still running in its old home on its own daemon) and the files a running server always writes.
 */
async function twoDown(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  const L = roles.leader
  const O = roles.other
  const cu = await untilCaughtUp(L, O.standbyDir, { boundMs: x.catchUpMs })
  if (!cu.ok) throw new StandbyNotCaughtUp(cu.why)
  x.seen = cu
  const down = ['w-k', otherWitness(w, L)] as const
  const homes = [L, ...(await exists(O.home) ? [O] : [])]
  const switchFiles = async () => ((await ls(path.join(O.standbyDir, 'switch'))) ?? []).sort()
  const filesBefore = await switchFiles()
  const stateBefore = (await switchState(L.home))?.id ?? null
  const snap = async () => Promise.all(homes.map((m) => snapshot(m.home)))
  const paths = (a: HomeSnapshot, b: HomeSnapshot) => new Set(compareKept(a, b).changed.map((ch) => ch.path))
  const s0 = await snap()
  let guardTwo: { end(): Promise<void> } | null = null
  let sw: Awaited<ReturnType<typeof switchCmd>> | null = null
  let control: Set<string>[] = []
  let changed: Set<string>[] = []
  try {
    await Promise.all(down.map((id) => w.witnessDown(id, true)))
    guardTwo = guardCut(x, `two witnesses down (${down.join(', ')})`, down, { mustLook: true })
    // The control interval first, over more than a routine's minute (its slot writes the cron state, the Main
    // task's message queue and a notification).
    await sleep(75_000)
    const s1 = await snap()
    control = s0.map((a, i) => paths(a, s1[i]!))
    sw = await switchCmd(w, L, ['--to', O.id])
    const s2 = await snap()
    changed = s1.map((a, i) => paths(a, s2[i]!))
  } finally {
    await (guardTwo as { end(): Promise<void> } | null)?.end()
    await Promise.all(down.map((id) => w.witnessDown(id, false)))
  }
  c.add(`two witnesses down (${down.join(', ')}): the preflight refuses, naming what it lacks`, sw?.code === 1 && /witnesses answered|majority/.test(sw.out), last(sw?.out ?? '', 2))
  // What a running server writes by itself whether or not a switch was asked (the same list as the no-link e2e's).
  const live = /^(local\/leader-switch\/(may-act|server-leader\.log)|local\/health-monitor\/|logs\/|cache\/|tmp\/|sync\/|\.git\/|.*\.(sqlite|db)-(wal|shm)$|.*\.log$)/
  const bySwitch = (i: number) => [...(changed[i] ?? [])].filter((p) => !control[i]!.has(p) && !live.test(p))
  const alone = (i: number) => [...(control[i] ?? [])].slice(0, 5).join(', ') || 'none'
  c.add(`two witnesses down: nothing changed on ${L.id} (no switch state, no marker, its home by the manifest's classes)`, ((await switchState(L.home))?.id ?? null) === stateBefore && !(await marker(L.home)) && bySwitch(0).length === 0, `changed by the refused switch: ${bySwitch(0).slice(0, 8).join(', ') || 'none'}; by the leader alone: ${alone(0)}`)
  const onO = homes.length > 1 ? bySwitch(1) : []
  const filesAfter = await switchFiles()
  const homeMade = homes.length === 1 && await exists(O.home)
  c.add(`two witnesses down: nothing changed on ${O.id} (no switch file, its home by the manifest's classes)`, JSON.stringify(filesAfter) === JSON.stringify(filesBefore) && onO.length === 0 && !homeMade, `${homes.length > 1 ? `changed by the refused switch: ${onO.slice(0, 8).join(', ') || 'none'}; by itself: ${alone(1)}` : 'no home, none made'}; switch files ${filesAfter.length - filesBefore.length} new`)
  // The leader keeps leading once a majority answers again.
  await oneLeader(x, 'two witnesses down, after they return', L)
}

/** The new leader cut from every other witness after the commit: its mayAct goes false within the lease, then comes back; nothing sent meanwhile. */
async function cutAfterCommit(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  const N = roles.leader
  const params = await readCfgParams(N)
  // Every way N has to the other witnesses: its daemon links (with the witness route on each), every door, the companion's.
  const cutIds = w.witnessIds.filter((id) => w.keeps(id) !== N)
  let t0 = Date.now()
  let guardCommit: { end(): Promise<void> } | null = null
  let falseAfter = NaN
  let trueAfter = NaN
  try {
    await w.cutAllWays(keyOf(w, N), true)
    // From the cut's effect (the write to the other machine is part of the cut).
    t0 = Date.now()
    guardCommit = guardCut(x, `cut after the commit (${N.id})`, cutIds, { mustLook: true })
    falseAfter = await waitFor('the leader to stop acting', async () => ((await status(w, N))?.mayAct === false ? Date.now() - t0 : null), params.validMs + 30_000, 200).catch(() => NaN)
    await sleep(10_000)
  } finally {
    await (guardCommit as { end(): Promise<void> } | null)?.end()
    await w.cutAllWays(keyOf(w, N), false)
  }
  const t1 = Date.now()
  // What the permit says meanwhile (its state and why, each change), the evidence when it does not come back.
  const seen: string[] = []
  const permitNow = async () => ((await w.api(N, 'GET', '/api/leader/status').catch(() => null))?.json as { permit?: { mayAct?: boolean; state?: string; why?: string } } | null)?.permit ?? null
  trueAfter = await waitFor('the leader to act again', async () => {
    const p = await permitNow()
    const line = `${p?.state}: ${p?.why ?? ''}`
    if (seen[seen.length - 1]?.endsWith(line) !== true) seen.push(`+${((Date.now() - t1) / 1000).toFixed(0)}s ${line}`)
    return p?.mayAct === true ? Date.now() - t1 : null
  }, 300_000, 500).catch(() => NaN)
  x.log(`cut after the commit, the permit after the links returned: ${seen.join(' | ')}`)
  const doors = (await mayAct(N.home)).filter((l) => l.event === 'door' && l.mayAct && l.t > t0 + (falseAfter || 0) && l.t < t1)
  x.times['new leader cut from the other witnesses: mayAct false after'] = `${falseAfter} ms (lease ${params.validMs} ms)`
  x.times['and true again after the links returned'] = `${trueAfter} ms`
  c.add(`cut after the commit: ${N.id}'s mayAct goes false within the lease (${params.validMs} ms) once it reaches only its own witness`, Number.isFinite(falseAfter) && falseAfter <= params.validMs + 5_000, `${falseAfter} ms`)
  c.add(`cut after the commit: it comes back once the witnesses answer, and nothing went through a door meanwhile`, Number.isFinite(trueAfter) && doors.length === 0, `true again after ${trueAfter} ms; ${doors.length} door line(s) while it could not act; ${seen.slice(-4).join(' | ')}`)
}

/** A kill at each step of either job, resumed (on the machine whose job died): one leader, everything carried. */
async function kills(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  for (const point of KILL_POINTS) {
    await writeAndBatch(x, `kill-${point}`)
    const L = roles.leader
    const target = TARGET_KILLS.has(point)
    let resumedOn = ''
    let diedAt = ''
    const r = await runSwitch(x, `kill ${point}`, {
      env: { WALNUT_LEADER_SWITCH_KILL_AT: point },
      during: target ? async (from, to) => {
        const st = await deadTarget(w, from, 300_000)
        if (!st) return
        diedAt = (await targetState(st.standbyDir, st.id))?.step ?? ''
        const res = await resumeTargetOn(w, to, st)
        resumedOn = `${to.id} (exit ${res.code})`
      } : undefined,
    })
    let final = r
    if (!target && r.code === 4) {
      final = await switchCmd(w, L, ['--resume'])
      final.target = await targetDone(final.state)
      resumedOn = `${L.id} (exit ${final.code})`
      if (final.state?.step === 'done' && final.target?.step === 'done') { roles.leader = roles.other; roles.other = L }
    }
    // The kill happened where it was asked: the source job died in that step (exit 4, the command naming it), or the
    // target job was found dead in it and resumed.
    if (!target) diedAt = /died at step (\S+)/.exec(r.out)?.[1] ?? ''
    const killed = (target ? resumedOn !== '' : r.code === 4) && diedAt === KILL_STEP[point]
    c.add(`kill ${point}: the ${target ? 'target' : 'source'} job died in its step ${KILL_STEP[point]}`, killed, `first exit ${r.code}; died at ${diedAt || 'no step'}; ${last(r.out, 1)}`)
    // Resumed at once, every kill point finishes the switch (as on one machine, rehearsal.ts rehearseKill):
    // a roll back here is a bug of the resume, never an allowed answer.
    const done = final.state?.step === 'done' && final.target?.step === 'done'
    c.add(`kill ${point}: the resumed switch finishes, both jobs done, no roll back`, done && !final.state?.rollbackWhy && !final.target?.rollbackWhy, `first exit ${r.code}; resumed on ${resumedOn || 'none'}; source ${final.state?.step}; target ${final.target?.step}; ${(final.state?.rollbackWhy ?? final.target?.rollbackWhy)?.slice(0, 160) ?? 'no roll back'}`)
    await oneLeader(x, `kill ${point}`, roles.leader)
    // The stricter check too (the old leader acted only before it stopped, the new one only after): the switch finished.
    if (done) await checkOneLeader(c, `kill ${point}`, L, roles.leader, { stoppedAt: final.state?.stoppedAt, startedAt: final.state?.startedAt })
    await checkCarried(c, w, roles.leader, L, x.carried, `kill ${point}`)
  }
}

/**
 * `--cancel` while the old leader's switch stop runs (its final batch held open by the rehearsal's pause): too late,
 * since the new leader may be committing on its final mark and its job, on the other machine, never sees this
 * cancel. The switch goes forward; the record says so (cancelTooLate, never "cancelled by hand") and so do both
 * commands' last lines. Before this (the window rehearsal of 2026-12-02) the source job rolled back "cancelled by
 * hand" and started the old leader again while the new leader committed.
 */
async function lateCancel(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  await writeAndBatch(x, 'late-cancel')
  const L = roles.leader
  let cancel: { code: number | null; out: string } | null = null
  let askedAt = ''
  const r = await runSwitch(x, 'late cancel', {
    env: { WALNUT_LEADER_SWITCH_PAUSE_AFTER_FIRST_BATCH_MS: '8000' },
    during: async (from) => {
      // The stop asked (its server's pid recorded), its final batch paused: the cancel lands inside the stop.
      const st = await waitFor('the old leader\'s switch stop', async () => { const s = await switchState(from.home); return s?.step === 'stop-source' && s.stopServer ? s : null }, 300_000, 50).catch(() => null)
      if (!st) return
      await new Promise((res) => setTimeout(res, 1_500))
      askedAt = (await switchState(from.home))?.step ?? ''
      cancel = await w.cli(from, ['leader', 'switch', '--cancel'], from.env)
    },
  })
  const st = r.state
  const byHand = !!st && (st.rollbackWhy === 'cancelled by hand' || st.log.some((l) => /cancelled by hand/.test(l.note ?? '')))
  const said = (out: string) => /Not cancelled: the cancel asked at \S+ came too late/.exec(out)?.[0] ?? null
  const cx = cancel as { code: number | null; out: string } | null
  // Inside the stop: the cancel's own time (its request's, kept in the record) between the job's stop-source step (the
  // stop asked: the server's last look, then its stop) and its wait-target (the stop's end, its final mark out).
  const asked = Date.parse(st?.cancelTooLate ?? '')
  const stopAsked = Date.parse(st?.log.find((l) => l.step === 'stop-source')?.at ?? '')
  const stopEnd = Date.parse(st?.log.find((l) => l.step === 'wait-target')?.at ?? '')
  const inStop = askedAt === 'stop-source' && stopAsked <= asked && asked <= stopEnd
  c.add('late cancel: --cancel was asked inside the old leader\'s switch stop', inStop, `asked at ${st?.cancelTooLate ?? 'unknown'} (step ${askedAt || 'never'}); stop asked ${Number.isFinite(stopAsked) ? new Date(stopAsked).toISOString() : '?'}, server stopped ${st?.stoppedAt ?? '?'}, its end (wait-target) ${Number.isFinite(stopEnd) ? new Date(stopEnd).toISOString() : '?'}`)
  c.add('late cancel: the switch goes forward (both jobs done), the record says the cancel came too late and never "cancelled by hand"',
    st?.step === 'done' && r.target?.step === 'done' && !!st.cancelTooLate && !byHand && !st.rollbackWhy,
    `source ${st?.step} (cancelTooLate ${st?.cancelTooLate ?? 'none'}; rollbackWhy ${st?.rollbackWhy ?? 'none'}; last ${st?.log.at(-1)?.note?.slice(0, 200)}); target ${r.target?.step}`)
  c.add('late cancel: the --cancel command and the switch command both say "Switched" and "Not cancelled: ... too late", exit 0',
    cx?.code === 0 && r.code === 0 && !!said(cx.out) && !!said(r.out) && /^Switched: /m.test(cx.out) && /^Switched: /m.test(r.out) && !/Rolled back/.test(`${cx.out}${r.out}`),
    `--cancel exit ${cx?.code}: ${cx ? said(cx.out) ?? last(cx.out, 3) : 'not run'} | switch exit ${r.code}: ${said(r.out) ?? last(r.out, 3)}`)
  await oneLeader(x, 'late cancel', roles.leader)
  if (st?.step === 'done') await checkOneLeader(c, 'late cancel', L, roles.leader, { stoppedAt: st.stoppedAt, startedAt: st.startedAt })
  await checkCarried(c, w, roles.leader, L, x.carried, 'late cancel')
}

/** The trial finds a broken copy on the new machine (a database corrupted after the promotion): both sides roll back, the old leader leads with everything. */
async function trialFails(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  await writeAndBatch(x, 'trial-fails')
  const L = roles.leader
  const O = roles.other
  const r = await runSwitch(x, 'failed trial', {
    env: { WALNUT_LEADER_SWITCH_KILL_AT: 'after-promote' },
    during: async (from, to) => {
      const st = await deadTarget(w, from, 300_000)
      if (!st) return
      const db = path.join(to.home, 'tasks', 'tasks.sqlite')
      await w.io(to).op('chmod', db, 0o600)
      await w.io(to).op('corrupt', db, 4096, 8192)
      await resumeTargetOn(w, to, st)
    },
  })
  c.add('failed trial: both sides roll back (the new machine demotes, the old leader takes the lead back)', r.state?.step === 'rolled-back' && r.target?.step === 'rolled-back', `source ${r.state?.step} (${r.state?.rollbackWhy?.slice(0, 140)}); target ${r.target?.step} (${r.target?.rollbackWhy?.slice(0, 140)})`)
  await oneLeader(x, 'failed trial', L)
  // The old leader leads again within its bound (runtime.ts retakeAfterRestartMs), counted from its restarted server's
  // boot: its handover runs out at the two witnesses it reaches (its own counts it from that boot; the failed machine's
  // is out of reach when its door closed with its server), then one round. Before the grant rule took a grant on its own
  // process's live record, the two could stay on two grants of that process for many minutes (review round 3, B2b step 4).
  // A boot that leads at once counts too (0 s): the failed machine's witness door is up when its console's host service
  // serves it (replica-run.ts withMachineWitnessDoor), and the boot then takes a grant on its first round.
  const startedAt = Date.parse(r.state?.log.find((l) => l.step === 'start-source')?.at ?? '')
  const lines = (await mayAct(L.home)).filter((l) => l.t >= startedAt)
  const boot = lines.find((l) => l.event === 'boot')
  const led = boot?.mayAct ? boot : boot ? lines.find((l) => l.event === 'lease' && l.mayAct && l.t >= boot.t) : undefined
  const bound = retakeAfterRestartMs(await readPermitParams(L))
  const took = boot && led ? led.t - boot.t : NaN
  x.times['failed trial: the old leader leads again after its server booted'] = Number.isFinite(took) ? `${(took / 1000).toFixed(1)} s (bound ${(bound / 1000).toFixed(1)} s)` : `not seen (boot ${boot?.at ?? 'none'})`
  c.add(`failed trial: ${L.id} leads again within ${(bound / 1000).toFixed(1)} s of its server's boot (its handover's hold, then one round)`, took <= bound, `${Number.isFinite(took) ? `${(took / 1000).toFixed(1)} s` : 'no lead seen'}; boot ${boot?.at ?? 'none'} (${boot?.why ?? ''}); lead ${led?.at ?? 'none'}`)
  const triedKept = ((await ls(path.dirname(O.home))) ?? []).some((n) => n.startsWith(`${path.basename(O.home)}.trial-failed-`))
  c.add(`failed trial: ${O.id} runs no leader and its tried home is kept aside`, !(await w.side(O).runningPid()) && triedKept)
  await checkCarried(c, w, L, L, x.carried, 'failed trial')
}

/**
 * The 2026-11-24 bug: after "the switch stop begins" the old leader's own git still committed (a tick, its large-file
 * lane), so its final batch found the home changing. Its log from that line to the final batch's end has no git line
 * that writes the data repo.
 */
async function checkNoOwnWritesInStop(c: Checks, label: string, m: Machine, switchId: string | undefined): Promise<void> {
  const lines = await serverLog(m)
  const from = lines.findIndex((l) => l.switchId === switchId && /the switch stop begins/.test(String(l.message)))
  const to = lines.findIndex((l, i) => i > from && l.switchId === switchId && /final batch sent and marked|no final mark/.test(String(l.message)))
  const inStop = from >= 0 ? lines.slice(from, to >= 0 ? to + 1 : undefined) : []
  const writes = inStop.filter((l) => l.subsystem === 'git' && /commit|large files|lane|gc|repack|compaction/i.test(String(l.message)) && !/ended for the final batch/.test(String(l.message)))
  const settled = inStop.find((l) => /writers of the home are stopped for the final batch/.test(String(l.message)))
  c.add(`${label}: no git of the old leader writes the data repo once its switch stop began; its writers are stopped before the final batch`, from >= 0 && writes.length === 0 && !!settled,
    from < 0 ? 'no switch stop line' : `${writes.length} git line(s) in the stop${writes.length ? `: ${writes.slice(0, 2).map((l) => `${l.time} ${l.message}`).join('; ')}` : ''}; settle: ${settled ? JSON.stringify({ late: settled.late, ms: settled.ms }) : 'none'}`)
}

/**
 * The leading machine's own host row (`hosts.<its id>`, the row the next switch back needs: final-stop.ts beginRefusal) is this
 * machine, never a remote host (src/core/hosts/this-machine-row.ts): its server does not dial, warm up or redial it, and the
 * health gauge `host.down` has no series for it, which after 30 minutes would have started a reconnect and a fix task.
 * Read from the server log since `since` (the lead began), with the other hosts' own lines as the control (a log with no
 * host line at all would say nothing), and from the health monitor's alarm rows.
 */
/**
 * The trigger of a machine that is not the leader yet: A sets a check on host B (B's daemon runs it, A's link to it), as any
 * trigger on a host. It stays quiet until B's `go` file exists. After the switch the row `hosts.<B>` is B's own row: the
 * promotion moved the check to `__local__` (check-hosts.ts), and B's own daemon arms it (checkOwnRowTrigger).
 */
async function legacyOwnRowTrigger(c: Checks, w: RemoteWorld, A: Machine, B: Machine): Promise<{ id: string; go: string } | null> {
  const go = path.join(B.home, 'own-row-legacy-go')
  const what = `main: before the switch, A sets a trigger on host ${B.id} (the row B will find as its own)`
  try {
    const task = await w.api(A, 'POST', '/api/tasks', { title: 'Own row legacy trigger target', project: 'Rehearsal own row' })
    const taskId = task.json?.task?.id as string | undefined
    if (!taskId) { c.add(what, false, `the task was not made: ${task.status}`); return null }
    const made = await w.api(A, 'POST', '/api/v1/routines/trigger', {
      name: 'Own row legacy trigger', host: B.id, session: taskId, every: '10s', prompt: 'Read the item.', description: 'Rehearsal: a check on a host that is the new leader after the switch; it fires once its go file exists.',
      run: `if [ -e '${go}' ]; then printf '%s\\n' '{"fire":true,"items":[{"id":"own-row-legacy-1","title":"legacy item"}]}'; else printf '%s\\n' '{"fire":false}'; fi`,
    })
    const id = made.json?.job?.id as string | undefined
    c.add(what, made.status < 300 && !!id, made.status < 300 ? `job ${id}` : `${made.status} ${JSON.stringify(made.json).slice(0, 200)}`)
    return id ? { id, go } : null
  } catch (err) {
    c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
    return null
  }
}

/**
 * The checks stored on the leader's own host row after a switch fire: the row never connects, so only the push for `__local__`
 * arms them (trigger-push.ts checkHosts). (1) The trigger A set on B as a host before the switch, moved to `__local__` by the promotion;
 * (2) a trigger B sets on its own row now, stored with the row's name (never rewritten to `__local__`: after the switch back the
 * row is B as A's host, and the trigger must stay on B's daemon). It is kept for the switch back (checkOwnRowTriggerAfterBack).
 */
async function checkOwnRowTrigger(c: Checks, w: RemoteWorld, m: Machine, label: string, legacy: { id: string; go: string } | null): Promise<{ id: string; go: string; log: string } | null> {
  const own = m.id
  const fires = async (id: string) => ((await w.api(m, 'GET', `/api/routines/${id}`).catch(() => null))?.json as { job?: { state?: { fireCount?: number }; check?: { host?: string } } } | null)?.job
  if (legacy) {
    const what = `${label}: the trigger A set on host ${own} before the switch is its own daemon's now (stored __local__, as check-hosts.ts moves it), armed on B's daemon, and fires`
    try {
      await write(legacy.go, 'go\n')
      const stored = (await fires(legacy.id))?.check?.host
      const fired = await waitFor(`the legacy trigger ${legacy.id} to fire`, async () => (((await fires(legacy.id))?.state?.fireCount ?? 0) >= 1 ? true : null), 150_000, 2_000).then(() => true).catch(() => false)
      const local = !stored || stored === '__local__'
      c.add(what, fired && local, fired ? `fired; stored on ${stored ?? '(local)'}` : `it never fired in 150 s; stored on ${stored ?? '(local)'}`)
      await w.api(m, 'DELETE', `/api/routines/${legacy.id}`).catch(() => null)
    } catch (err) {
      c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
    }
  }
  const what = `${label}: a trigger ${own} sets on its own row hosts.${own} is stored with the row's name, armed on its own daemon, and fires`
  try {
    const task = await w.api(m, 'POST', '/api/tasks', { title: 'Own row trigger target', project: 'Rehearsal own row' })
    const taskId = task.json?.task?.id as string | undefined
    if (!taskId) { c.add(what, false, `the task was not made: ${task.status}`); return null }
    // Beside the machine's daemon, not in its home: the switch back rewrites the old leader's home.
    const go = path.join(w.daemons.b.dir, 'own-row-back-go')
    const log = path.join(w.daemons.b.dir, 'own-row-runs.log')
    // Every run says which daemon ran it (its dir) in the log; the first item fires at once, the second once `go` exists (after the switch back).
    const run = `echo "$WALNUT_DAEMON_DIR $(date +%s)" >> '${log}'; if [ -e '${go}' ]; then printf '%s\\n' '{"fire":true,"items":[{"id":"own-row-1","title":"own row item"},{"id":"own-row-back-1","title":"after the switch back"}]}'; else printf '%s\\n' '{"fire":true,"items":[{"id":"own-row-1","title":"own row item"}]}'; fi`
    const made = await w.api(m, 'POST', '/api/v1/routines/trigger', {
      name: 'Own row trigger', host: own, session: taskId, every: '10s', prompt: 'Read the item.', description: 'Rehearsal: fires for each new item on the leader\'s own host row.', run,
    })
    const job = made.json?.job as { id?: string; check?: { host?: string } } | undefined
    if (made.status >= 300 || !job?.id) { c.add(what, false, `not created: ${made.status} ${JSON.stringify(made.json).slice(0, 200)}`); return null }
    const fired = await waitFor(`the trigger ${job.id} to fire`, async () => (((await fires(job.id!))?.state?.fireCount ?? 0) >= 1 ? true : null), 120_000, 2_000).then(() => true).catch(() => false)
    const stored = (await fires(job.id))?.check?.host
    c.add(what, fired && stored === own, fired ? `fired; stored on ${stored ?? '(local)'}` : `it never fired in 120 s; stored on ${stored ?? '(local)'}`)
    return { id: job.id, go, log }
  } catch (err) {
    c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
    return null
  }
}

/**
 * The trigger B set on its own row stays on B's daemon after the switch back: B is A's host now, A's push arms it there, it
 * fires for a new item, and every run since the switch back was run by B's daemon, none by A's.
 */
async function checkOwnRowTriggerAfterBack(c: Checks, w: RemoteWorld, A: Machine, B: Machine, kept: { id: string; go: string; log: string } | null): Promise<void> {
  const what = `main B -> A: the trigger ${B.id} set on its own row stays armed on ${B.id}'s daemon after the switch back and fires there; ${A.id} runs none of it`
  if (!kept) { c.add(what, false, 'the trigger was not made before the switch back'); return }
  try {
    const job = async () => ((await w.api(A, 'GET', `/api/routines/${kept.id}`).catch(() => null))?.json as { job?: { state?: { fireCount?: number }; check?: { host?: string } } } | null)?.job
    const before = (await job())?.state?.fireCount ?? 0
    const lines = async () => ((await text(kept.log)) ?? '').split('\n').filter(Boolean)
    const seenBefore = (await lines()).length
    const goAt = Date.now()
    await write(kept.go, 'go\n')
    const fired = await waitFor('the trigger to fire for the new item after the switch back', async () => (((await job())?.state?.fireCount ?? 0) > before ? true : null), 150_000, 2_000).then(() => true).catch(() => false)
    const runs = (await lines()).slice(seenBefore).map((l) => l.split(' ')[0] ?? '')
    const onB = runs.filter((d) => d === w.daemons.b.dir).length
    const onA = runs.filter((d) => d === w.daemons.a.dir).length
    const stored = (await job())?.check?.host
    c.add(what, fired && stored === B.id && onB > 0 && onA === 0, `${fired ? 'fired' : 'never fired in 150 s'}; stored on ${stored}; ${runs.length} run(s) since: ${onB} by ${B.id}'s daemon, ${onA} by ${A.id}'s${runs.length && onB + onA === 0 ? ` (daemon dirs seen: ${[...new Set(runs)].join(', ')}; B's is ${w.daemons.b.dir}, A's ${w.daemons.a.dir})` : ''}${fired && onB + onA === 0 ? '' : `; go written at ${new Date(goAt).toISOString()}; the run log: ${(await lines()).map((l) => `${l.split(' ')[0]!.split('/').slice(-2).join('/')}@${new Date(Number(l.split(' ')[1]) * 1000).toISOString().slice(11, 19)}`).join(', ')}; state ${JSON.stringify((await job())?.state ?? null).slice(0, 700)}`}`)
    await w.api(A, 'DELETE', `/api/routines/${kept.id}`).catch(() => null)
  } catch (err) {
    c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
  }
}

async function checkOwnRowQuiet(c: Checks, w: RemoteWorld, m: Machine, label: string, since: number): Promise<void> {
  const own = m.id
  const dials = /host warmup|dialing again|connect failed|ControlMaster|capability handshake|reconnecting|host unreachable/i
  const lines = async () => (await serverLog(m)).filter((l) => Date.parse(l.time) >= since && dials.test(String(l.message)))
  const aboutOwn = (l: LogLine) => String(l.host) === own || new RegExp(`\\bssh ${own}\\b`).test(String(l.message))
  const aboutOthers = (l: LogLine) => typeof l.host === 'string' && l.host !== own && l.host !== '__local__'
  // The control: the server really dialled its other hosts in this time (the check waits for it a while after a boot).
  const seen = await waitFor(`${m.id}'s server to dial another host`, async () => (await lines()).some(aboutOthers), 150_000, 2_000).then(() => true).catch(() => false)
  const all = await lines()
  const mine = all.filter(aboutOwn)
  c.add(`${label}: ${m.id}'s server dials, warms up and redials nothing of its own row hosts.${own} (the log; its other hosts are dialled: ${all.filter(aboutOthers).length} lines)`,
    seen && mine.length === 0, !seen ? 'no line of any other host since it led: the check could not tell' : mine.length ? `${mine.length} line(s): ${mine.slice(0, 3).map((l) => `${l.time} ${l.message}`).join(' | ')}` : 'none')
  // Its host server view says this computer (or off), never "waits for the host" (manager.ts, ownRows): no connect ever comes.
  const viewOf = async () => ((await w.api(m, 'GET', '/api/host-servers').catch(() => null))?.json as { hosts?: Array<{ hostKey: string; view?: { phase?: string; gate?: { reason?: string } } | null }> } | null)?.hosts?.find((h) => h.hostKey === own)?.view ?? null
  const view = await waitFor(`${m.id}'s host server view of its own row`, async () => { const v = await viewOf(); return v && v.phase !== 'waiting-for-host' ? v : null }, 120_000, 2_000).catch(() => viewOf())
  c.add(`${label}: ${m.id}'s Walnut servers list reads its own row as this computer (never "waiting for the host")`, view?.phase === 'off' || (view?.phase === 'not-eligible' && view.gate?.reason === 'this-computer'), JSON.stringify(view))
  const health = (await w.api(m, 'GET', '/api/v1/health-monitor').catch(() => null))?.json as { alarms?: Array<{ defId?: string; labels?: Record<string, string>; value?: number | null }> } | null
  // The monitor runs in every world of this rehearsal: an answer without alarms is a failed read, never a pass.
  if (!health?.alarms) { c.add(`${label}: ${m.id}'s health monitor has no host.down series for its own row`, false, 'the monitor answered nothing: the check could not read it'); return }
  const rows = health.alarms.filter((a) => a.defId === 'host.down')
  const down = rows.filter((a) => a.labels?.host === own)
  c.add(`${label}: ${m.id}'s health monitor has no host.down series for its own row`, down.length === 0,
    down.length ? JSON.stringify(down.map((a) => ({ host: a.labels?.host, value: a.value }))) : `host.down series: ${rows.map((a) => a.labels?.host).join(', ') || 'none yet'}`)
}

/**
 * The 2026-11-24 bug: the standby leaves the .gitignore out (rebuildable) and copies `.git`, so the promoted home
 * booted an existing repo with no ignore list, and its auto-commit took in tmp/ (the standby's own spool) and
 * /voice-archive/. The new leader has its .gitignore as committed, and git tracks nothing under either.
 */
async function checkIgnoresKept(c: Checks, label: string, m: Machine): Promise<void> {
  const label2 = `${label}: the new leader ${m.id} has its .gitignore as committed, and git tracks nothing of tmp/ or voice-archive/`
  try {
    // No optional locks: a status of the live leader's repo must not take its index lock from its auto-commit. Run on its machine.
    const g = async (...args: string[]) => (await ioAt(m.home).op('git', m.home, ['--no-optional-locks', ...args])).trim()
    const has = await exists(path.join(m.home, '.gitignore'))
    const changed = has ? await g('status', '--porcelain', '--', '.gitignore') : 'missing'
    const tracked = (await g('ls-files', '--', 'tmp', 'voice-archive')).split('\n').filter(Boolean)
    c.add(label2, has && changed === '' && tracked.length === 0,
      `.gitignore ${has ? (changed ? `changed (${changed})` : 'as committed') : 'missing'}; ${tracked.length} tracked under tmp/ or voice-archive/${tracked.length ? ` (${tracked.slice(0, 2).join(', ')})` : ''}`)
  } catch (err) {
    c.add(label2, false, `git failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`)
  }
}

/** The leader's catch-up lines (routes/leader-switch.ts /switch/catch-up) since `since`: each attempt's batches. */
async function catchUps(m: Machine, since: number): Promise<string[]> {
  const re = /leader switch: the standby (caught up|did not catch up)/
  return (await serverLog(m, re)).filter((l) => Date.parse(l.time) >= since && re.test(String(l.message)))
    .map((l) => `${String(l.message).replace('leader switch: the standby ', '')} in ${((Number(l.ms) || 0) / 1000).toFixed(1)} s (${(l.batches as Array<{ ok: boolean; ms: number; sentBytes: number }> | undefined)?.map((b) => `${(b.ms / 1000).toFixed(1)} s/${(b.sentBytes / 1_048_576).toFixed(1)} MB${b.ok ? '' : ' void'}`).join(', ') ?? ''})`)
}

/** The measured switch, on the standby the rehearsal saw caught up (rehearsal.ts switchOnCaughtUp: who failed, the standby or the switch). */
function switchWhenCaughtUp(x: Ctx, label: string, seen: Extract<CaughtUp, { ok: true }>) {
  const from = x.roles.leader
  const to = x.roles.other
  return switchOnCaughtUp({
    seen,
    trySwitch: () => runSwitch(x, label, { notCaughtUp: 'return' }),
    waitAgain: (boundMs) => { x.log(`${label}: refused (not caught up), waiting for the standby again`); return untilCaughtUp(from, to.standbyDir, { boundMs }) },
    boundMs: x.catchUpMs,
  })
}

/**
 * After a scenario, every witness holds the leader's own record again (one record number, give or take one, of one
 * process of the leader, no handover) within a record's hold and two renew periods. A witness the leader's records
 * missed (it refused the grant while it still held a live record, as the old leader's own witness does after a failed
 * trial: it restarts with the server and counts the handover's hold from then; or it was out of reach) takes no renew
 * once that record ran out, only the holder's grant (client.ts `behind`). Without that grant the leader ran on two
 * witnesses of three from then on: the 2026-11-26 standby-behind red, caused by trial-fails and seen only in
 * standby-behind, three scenarios later. Checked here, the scenario that leaves a witness behind is the one that fails.
 * Each witness's record must also be newer than the one it held when the scenario ended (record numbers only grow,
 * permit/client.ts): the leader still renews. A record from before (2026-12-05: machine-b's server died of SIGBUS
 * right after its switch, and its boot record #9 stayed on every witness through three more scenarios) is no proof
 * the leader runs.
 */
export async function everyWitnessHoldsLeader(x: { c: Checks; w: Pick<RemoteWorld, 'witnessIds' | 'witnessRoot'>; roles: Roles }, scenario: string, walnutId: string, o: { withinMs?: number } = {}): Promise<void> {
  const { c, w, roles } = x
  const L = roles.leader
  const ids = w.witnessIds
  const read = () => Promise.all(ids.map((id) => recordAt(w.witnessRoot[id]!, walnutId, id)))
  // What each witness held when the scenario ended: the record that proves the leader runs on comes after it.
  const atEnd = await read()
  const renewed = (held: Held[]) => held.every((h, i) => !!h && h.number > (atEnd[i]?.number ?? -1))
  const same = (held: Held[]) => held.every((h) => h?.holder === L.id && h.kind !== 'handover' && h.nonce === held[0]?.nonce)
    && Math.max(...held.map((h) => h!.number)) - Math.min(...held.map((h) => h!.number)) <= 1 && renewed(held)
  // A witness back with a live record of another process of the leader (a restart, a failed trial) takes the grant only
  // once that record ran out there: up to its hold, then a renew round or two.
  const params = await readPermitParams(L)
  const within = o.withinMs ?? witnessHoldMs(params) + 2 * params.renewEveryMs + 10_000
  const ok = await waitFor(`every witness to hold ${L.id}`, async () => same(await read()), within, 1_000).then(() => true).catch(() => false)
  const held = await read()
  c.add(`${scenario}: afterwards every witness holds ${L.id}'s own record, renewed after the scenario's end (one process, within ${(within / 1000).toFixed(0)} s)`, ok,
    held.map((h, i) => `${ids[i]} #${h?.number} ${h?.kind} of ${h?.holder} by ${h?.by}/${h?.nonce} (#${atEnd[i]?.number ?? 'none'} at the end)`).join('; '))
}

/**
 * The downtime over the copy link unslowed and at 20 Mbit/s (`slow {bytesPerSec: 2_500_000}`), and the time until
 * every host is connected. Each leg starts from a standby that caught up: after a switch the copy goes the other
 * way and its first batch there is the whole home, so it is waited for unslowed first; the 20 Mbit/s leg then waits
 * again with the link slowed, so the switch measures the final batch over that link, not the backlog. A standby
 * that does not catch up within the run's bound fails as "not caught up", and no switch is tried.
 */
async function measure(x: Ctx): Promise<void> {
  const { c, w, roles, times } = x
  /** `--slow-copy-back`: when the first leg began (the first batch back is the first batch of the new leader after it). */
  let firstLegAt = 0
  /** `--slow-copy-back`: the link the copy goes back by, slowed before the first switch and let go at the end. */
  let reverse: typeof w.links.copy | null = null
  /** What the slowed link had carried when it was slowed (its counters), to say what the first batch cost on the wire. */
  let wireAtStart: { up: number; down: number } | null = null
  try {
    for (const slow of [false, true]) {
      const from = roles.leader
      const to = roles.other
      const how = slow ? 'at 20 Mbit/s' : 'unslowed'
      const copy = from === w.a ? w.links.copy : w.links.bToA
      if (x.slowCopyBack && !slow) {
        // The switch of this leg starts the copy back: its first batch there is the whole home, over the slowed link.
        reverse = from === w.a ? w.links.bToA : w.links.copy
        reverse.setMode('slow', { delayMs: 0, bytesPerSec: SLOW_COPY_BYTES_PER_SEC })
        firstLegAt = Date.now()
        wireAtStart = reverse.carried?.() ?? null
      }
      const label = `${from.id} -> ${to.id}, copy link ${how}`
      const t0 = Date.now()
      let sw: Awaited<ReturnType<typeof switchWhenCaughtUp>>
      try {
        if (slow && x.slowCopyBack) await firstBatchBack(x, from, to, firstLegAt, reverse, wireAtStart)
        await writeAndBatch(x, slow ? 'measure-slow' : 'measure')
        if (slow) {
          copy.setMode('slow', { delayMs: 0, bytesPerSec: SLOW_COPY_BYTES_PER_SEC })
          const cu = await untilCaughtUp(from, to.standbyDir, { boundMs: x.catchUpMs })
          if (!cu.ok) throw new StandbyNotCaughtUp(`with the copy link at 20 Mbit/s: ${cu.why}`)
          x.seen = cu
        }
        times[`standby caught up before ${label}`] = `after ${((Date.now() - t0) / 1000).toFixed(1)} s (bound ${(x.catchUpMs / 1000).toFixed(0)} s)`
        // The leader's own permit client has renewed all through the wait: its answer times, before the switch ends its process.
        await renewTimeLines(x, `before the switch ${label}`)
        sw = await switchWhenCaughtUp(x, `measure ${how}`, x.seen!)
      } catch (err) {
        if (!(err instanceof StandbyNotCaughtUp)) throw err
        sw = { kind: 'not-caught-up', why: err.message, refused: 0 }
      } finally {
        copy.setMode('pass')
      }
      if (sw.kind === 'not-caught-up') {
        times[`standby caught up before ${label}`] = `not within ${(x.catchUpMs / 1000).toFixed(0)} s`
        c.add(`measure ${label}: the standby caught up before the switch (no switch was tried, or refused and never caught up again)`, false, sw.why)
        continue
      }
      if (sw.kind === 'refused-after-caught-up') {
        c.add(`measure: switch ${label} completes (its preflight takes the standby the rehearsal saw caught up)`, false, sw.why)
        continue
      }
      const { r, refused } = sw
      const done = `${from.id} -> ${r.state?.to ?? to.id}, copy link ${how}`
      c.add(`measure: switch ${done} completes`, r.state?.step === 'done' && r.target?.step === 'done', `source ${r.state?.step}; target ${r.target?.step}; ${refused} refusal(s) before (not caught up); ${(r.state?.rollbackWhy ?? '').slice(0, 300)}`)
      times[`downtime ${done}`] = `${((r.target?.downtimeMs ?? NaN) / 1000).toFixed(1)} s`
      times[`catch-up before ${done}`] = (await catchUps(from, t0)).join(' | ') || 'none logged'
      await checkNoOwnWritesInStop(c, `measure ${done}`, from, r.state?.id)
      const N = roles.leader
      const t1 = Date.now()
      const followed = await waitFor('every host connected', async () => hostsConnected(w, N, [w.h.id, roles.other.id]), 180_000, 500).then(() => true).catch(() => false)
      const since = r.target?.readyAt ? Date.now() - Date.parse(r.target.readyAt) : NaN
      times[`every host connected to the new leader after done (${done})`] = followed ? `${(since / 1000).toFixed(1)} s` : `not within ${((Date.now() - t1) / 1000).toFixed(0)} s`
      await checkIgnoresKept(c, `measure ${done}`, N)
    }
  } finally {
    reverse?.setMode('pass')
  }
}

/**
 * `--slow-copy-back`: the first batch the new leader `from` sent back to `to` after the switch (the whole home), over the
 * copy link at 20 Mbit/s. The wait rests on no estimate: it goes on while the copy grows and ends on a stall of
 * `stallMs` with no progress, or past a cap of 3 times what the home's real size (measured now, where the new leader's
 * home is) needs (rehearsal.ts untilFirstBatchLanded). The TIME line says, whatever the end: the duration, the
 * payload bytes (landed so far on a failure), payload MB/s, the wire bytes the link carried and its MB/s, and the
 * overhead factor (wire per payload byte). A batch that does not land is the standby not catching up (no switch back).
 */
async function firstBatchBack(x: Ctx, from: Machine, to: Machine, since: number, link: { carried?: () => { up: number; down: number } } | null, wireAtStart: { up: number; down: number } | null): Promise<void> {
  const homeBytes = await ioAt(from.home).op('treeBytes', from.home)
  const cap = slowCopyBackCapMs(homeBytes)
  const started = Date.now()
  const fb = await untilFirstBatchLanded(from, to.standbyDir, { since, stallMs: x.slowCopyBack!.stallMs, capMs: cap })
  const key = `whole home copied back ${from.id} -> ${to.id} at 20 Mbit/s (first batch after the switch)`
  const took = (Date.now() - started) / 1000
  const carried = link?.carried?.()
  // The link's bytes up (toward the standby: the parts) over the wait, with the replies down apart.
  const wireUp = carried && wireAtStart ? carried.up - wireAtStart.up : null
  const wireDown = carried && wireAtStart ? carried.down - wireAtStart.down : null
  const payload = fb.ok ? fb.sentBytes : fb.bytesSoFar
  const seconds = fb.ok ? fb.batchMs / 1000 : took
  const mbps = (b: number, s: number) => (s > 0 ? (b / 1e6 / s).toFixed(2) : 'n/a')
  const wire = wireUp === null ? 'wire bytes not counted on this link' : `${(wireUp / 1e6).toFixed(0)} MB up and ${(wireDown! / 1e6).toFixed(0)} MB back on the link since it was slowed (the switch's own traffic included) = ${mbps(wireUp, (Date.now() - since) / 1000)} MB/s up (the link allows ${(SLOW_COPY_BYTES_PER_SEC / 1e6).toFixed(1)} MB/s), overhead ${payload > 0 ? (wireUp / payload).toFixed(2) : 'n/a'} wire bytes per payload byte (parts as base64 text alone are 1.33, as binary frames about 1.00: fs-write-part-raw-v1)`
  const sizing = `the home measured ${(homeBytes / 1e9).toFixed(2)} GB, cap ${(cap / 1000).toFixed(0)} s, stall bound ${(x.slowCopyBack!.stallMs / 1000).toFixed(0)} s`
  x.times[key] = `${fb.ok ? 'landed' : `NOT landed (${fb.kind})`}: ${seconds.toFixed(1)} s for ${fb.ok ? 'the batch' : 'the wait'} (${(seconds / 3600).toFixed(2)} h), ${(payload / 1e6).toFixed(0)} MB payload${fb.ok ? '' : ' so far'}, ${mbps(payload, seconds)} MB/s payload; ${wire}; ${sizing}`
  if (!fb.ok) throw new StandbyNotCaughtUp(`the whole home back at 20 Mbit/s: ${fb.why}`)
}

/**
 * How long each witness took to answer the renews of the machines' permit clients (permit/rtt-stats.ts, in the leader
 * status): per machine that renewed, per witness, and the way the answer came by (here, host-link, direct = the door,
 * link, relay). Read where each machine's server runs: a machine with no permit runtime or no answered renew prints nothing.
 */
async function renewTimeLines(x: { w: RemoteWorld; times: Record<string, string> }, when: string): Promise<void> {
  for (const m of [x.w.a, x.w.b]) {
    const j = (await x.w.api(m, 'GET', '/api/leader/status').catch(() => null))?.json as { machine?: string | null; permit?: { renewRtt?: Array<{ witness: string; way?: string; last: number; count: number; median: number; p95: number; max: number }> } } | null
    if (j?.machine && j.machine !== m.id) continue
    for (const r of j?.permit?.renewRtt ?? []) {
      x.times[`witness renew round trip ${when}: ${m.id} -> ${r.witness} (${r.way ?? 'local dir'})`] = `last ${r.last} ms, median ${r.median} ms, p95 ${r.p95} ms, max ${r.max} ms over the last ${Math.min(r.count, 64)} of ${r.count} renews`
    }
  }
}

/**
 * A standby behind (the 2026-11-24 rehearsal: 1.35 GB in the batch before a handover over a 20 Mbit/s link): about
 * 1.2 GB of new leader data just before the switch, the copy link at 20 Mbit/s (about 2.5 MB/s, so about 8 min for
 * it). The catch-up refuses at the preflight, before any handover: the old leader never stops (its permission sampled
 * every second, its mayAct log, its doors, its server process, the witnesses' record).
 */
async function standbyBehind(x: Ctx): Promise<void> {
  const { c, w, roles, times } = x
  await writeAndBatch(x, 'standby-behind')
  const L = roles.leader
  const O = roles.other
  const copy = L === w.a ? w.links.copy : w.links.bToA
  const dir = path.join(L.home, 'voice-archive', 'rehearsal-behind')
  await w.io(L).op('mkdir', dir)
  copy.setMode('slow', { delayMs: 0, bytesPerSec: 2_500_000 })
  const pid = await w.side(L).runningPid()
  const t0 = Date.now()
  const samples: boolean[] = []
  let sampling = true
  const sampler = (async () => { while (sampling) { samples.push(!!(await status(w, L).catch(() => null))?.mayAct); await sleep(1_000) } })()
  let r: Awaited<ReturnType<typeof switchCmd>>
  try {
    // Leader data git does not take (no commit of it adds to the backlog), every MiB different: made on the leader's machine.
    await w.io(L).op('randomFiles', dir, 12, 100 * 1_048_576, 'recording')
    // The standby's periodic batch takes it on at once (every 5 s here): the catch-up finds it under way.
    await sleep(8_000)
    r = await switchCmd(w, L, ['--to', O.id])
  } finally {
    sampling = false
    await sampler
    copy.setMode('pass')
  }
  const t1 = Date.now()
  x.log(`standby behind:\n${r.out}`)
  c.add('standby behind: refused at its preflight because the standby is not caught up (the final batch would not fit in the commit window)', r.code === 1 && /not caught up/.test(r.out), `exit ${r.code}; ${last(r.out, 2).slice(0, 400)}`)
  const lines = (await mayAct(L.home)).filter((l) => l.t >= t0 && l.t <= t1)
  const off = lines.filter((l) => !l.mayAct)
  const doors = lines.filter((l) => l.event === 'door')
  const pidNow = await w.side(L).runningPid()
  c.add(`standby behind: ${L.id} never stopped acting (its permission true at each of ${samples.length} samples a second apart, no "may not act" line, its server the same process)`,
    samples.length >= 30 && samples.every(Boolean) && off.length === 0 && pidNow === pid,
    `${samples.filter((s) => !s).length} false sample(s); ${off.length} false line(s); pid ${pid} -> ${pidNow}`)
  c.add(`standby behind: ${L.id}'s doors stayed open through it (every door line allowed, its routine fired)`, doors.length > 0 && doors.every((l) => l.mayAct), `${doors.length} door line(s), ${doors.filter((l) => !l.mayAct).length} refused`)
  const walnutId = (await instanceIdAt(L.home))!
  const held = await Promise.all((['w-a', 'w-b', 'w-k'] as const).map((id) => recordAt(w.witnessRoot[id], walnutId, id)))
  c.add(`standby behind: no handover record: every witness still holds ${L.id}`, held.every((h) => h?.holder === L.id && h.kind !== 'handover'), JSON.stringify(held))
  // The leader's catch-up line, once its log is written out (it is written as the route answers).
  const caught = await waitFor('the catch-up line', async () => (await catchUps(L, t0)).join(' | ') || null, 15_000, 500).catch(() => 'no catch-up logged')
  times['standby behind: the refusal came after'] = `${((t1 - t0) / 1000).toFixed(1)} s (${caught})`
  // The backlog goes once the link is fast again; then it is removed, and the standby holds the home as it is.
  await waitForBatch(O.standbyDir, Date.now(), 600_000).catch(() => 0)
  await w.io(L).op('rm', dir)
  await waitForBatch(O.standbyDir, Date.now(), 600_000).catch(() => 0)
}

// ---- step 5's accept test: a Mac-shaped candidate commits with the old leader's server stopped ----

/**
 * A world of the Mac shape (remote-world.ts): B keeps no witness and nobody dials it but A's server (the copy link,
 * which ends at A's stop); w-a's door is out of its reach; H's one service keeps w-h, relayed by the companion's door
 * (docs/reference/leader-switch.md, "The witness relay"). Its own boot, then macShaped.
 */
/**
 * A variant of the Mac-shaped world: its folder and ports, what the world adds (the takeover on, a cut file per machine),
 * the prefix its checks take in place of `mac-shaped`, and what runs once B leads after the switch (in place of the
 * switch back to A).
 */
export interface MacShapedVariant {
  dir: string
  portOffset: number
  world: Pick<WorldOptions, 'takeover' | 'machineEnv'>
  prefix: string
  then: (x: { c: Checks; w: RemoteWorld; times: Record<string, string>; log: (s: string) => void }, walnutId: string) => Promise<void>
}

async function rehearseMacShaped(root: string, c0: Checks, opts: { portA: number; portB: number; inProcessDaemon: InProcessDaemonSetting; world?: MakeWorld }, times: Record<string, string>, notes: string[], log: (s: string) => void, variant?: MacShapedVariant): Promise<void> {
  // A variant's checks go to the same list, under its own prefix.
  const c: Checks = variant ? Object.assign(Object.create(c0) as Checks, { add: (n: string, ok: boolean, d?: string) => c0.add(n.replace(/^mac-shaped/, () => variant.prefix), ok, d) }) : c0
  const off = variant?.portOffset ?? 20
  let w: RemoteWorld
  try {
    w = await (opts.world ?? makeRemoteWorld)(path.join(root, variant?.dir ?? MAC_WORLD_DIR), { portA: opts.portA + off, portB: opts.portB + off, log, inProcessDaemon: opts.inProcessDaemon, shape: 'mac', ...(variant?.world ?? {}) })
  } catch (err) {
    c.add('mac-shaped: the world starts (B keeps no witness, H\'s service keeps w-h)', false, err instanceof Error ? err.message : String(err))
    return
  }
  try {
    log('--- mac-shaped: a world of its own')
    if (!shortEnough(c, w)) return
    const booted = await bootWorld(c, w, { log, times, notes })
    if (!booted) return
    const x: Ctx = { c, w, roles: { leader: w.a, other: w.b }, carried: { tasks: [...booted.s.tasks], notes: [...booted.s.notes], pluginFiles: [...booted.s.pluginFiles] }, times, log, catchUpMs: catchUpBoundMs(0), seen: null, inProcess: opts.inProcessDaemon !== 'off' }
    await macShaped(x, booted.walnutId, variant?.then).catch((err: unknown) => {
      if (err instanceof StandbyNotCaughtUp) c.add('mac-shaped: the standby caught up before its switch (no switch was tried)', false, err.message)
      else c.add('mac-shaped: ran to its end', false, err instanceof Error ? err.stack ?? err.message : String(err))
    })
    // A variant's leader ends with no permit (its stand-down): no witness holds a live record of it.
    if (!variant) await everyWitnessHoldsLeader(x, 'mac-shaped', booted.walnutId)
  } finally {
    await w.stop().catch(() => {})
  }
}

/**
 * The switch A -> B (B Mac-shaped), three times, then back:
 *   1. relay_commit off (the default): the preflight refuses it, as this phase wants, and nothing changes;
 *   2. the red control: relay_commit on, w-h's `relay` taken out of the config: the preflight refuses it, 1 of 3;
 *   3. both on: A's server stops, B commits by w-k's door and w-h through the companion's relay (2 of 3), B leads;
 *   4. back to A, a dev box with its own witness.
 */
async function macShaped(x: Ctx, walnutId: string, then?: MacShapedVariant['then']): Promise<void> {
  const { c, w } = x
  const A = w.a
  const B = w.b
  const cfgFile = path.join(A.home, 'config.yaml')
  const editSwitch = async (edit: (ls: { witnesses: Array<Record<string, unknown>>; relay_commit?: boolean }) => void): Promise<void> => {
    const cfg = YAML.parse((await text(cfgFile)) ?? '') as { leader_switch: { witnesses: Array<Record<string, unknown>>; relay_commit?: boolean } }
    edit(cfg.leader_switch)
    await write(cfgFile, YAML.stringify(cfg))
  }
  const unchanged = async (label: string, before: string | null) => {
    c.add(`mac-shaped: ${label} changes nothing (no switch on A, no marker, A still leads)`,
      ((await switchState(A.home))?.id ?? null) === before && !(await marker(A.home)) && !!(await status(w, A))?.mayAct)
  }

  // 0. H's service parks w-h's relay at the companion: a call there for w-h reaches w-h's own door on H (any answer
  // of that door, a challenge here), not the relay's own 503 no_relay. Whether B reaches it is B's check's (1, 3).
  // It waits for H's bridge: A's first push of H's bridge setting came before A held the permission (refused: no
  // machine token); since 044e483e5c it is pushed again as soon as the leader's doors open (the first run on olddev
  // answered at 0.0 s), so the wait is a bound of 120 s, not the 5-minute re-push it once was. A fresh world only: on a
  // running Walnut the dev box's bridge stands long before any switch.
  const relayAnswer = async (): Promise<{ status: number; error?: string } | null> => {
    const res = await fetch(`http://127.0.0.1:${w.links.doorK.port}${WITNESS_DOOR_PATH}${WITNESS_RELAY_SUB}${WITNESS_DOOR_CHALLENGE}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, walnutId, witness: 'w-h', digest: 'a'.repeat(64), cnonce: 'b'.repeat(64) }), signal: AbortSignal.timeout(15_000),
    }).catch(() => null)
    if (!res) return null
    return { status: res.status, ...((await res.json().catch(() => ({}))) as { error?: string }) }
  }
  const parkWait = Date.now()
  const parked = await waitFor('the companion\'s relay to answer for w-h', async () => {
    const r = await relayAnswer()
    return r && r.status === 200 ? r : null
  }, 120_000, 5_000).catch(async () => relayAnswer())
  x.times['mac-shaped: the relay answered for w-h, after the boot'] = `${((Date.now() - parkWait) / 1000).toFixed(1)} s (H's bridge is pushed again when the leader's doors open, since 044e483e5c; it once waited for the 5-minute re-push)`
  c.add('mac-shaped: the companion\'s relay answers for w-h with w-h\'s own door (H\'s service, a real follower of A on H\'s daemon, parked its streams at the companion over H\'s bridge)',
    parked?.status === 200, JSON.stringify(parked))

  // B on another machine (rehearsal (b)): what B's processes listen on answers nobody, before anything switches.
  await w.isolation?.probe('after the setup')

  // Settings > Remote Hosts on A: B's check refused, as the command's preflight below (its commit needs the relay).
  await writeAndBatch(x, 'mac-0')
  await hostsView(hostsViewKit(x, A, B), 'mac-shaped hosts-view (A leads)', 'refused')

  // 1. The refusal of this phase: relay_commit is off.
  await writeAndBatch(x, 'mac-1')
  let before = (await switchState(A.home))?.id ?? null
  const r1 = await runSwitch(x, 'mac-shaped: relay_commit off', { notCaughtUp: 'return' })
  c.add('mac-shaped: with relay_commit off (the default) the preflight refuses the switch to B: its commit majority needs the relay (refused in this phase)',
    r1.code === 1 && /commit majority needs a relay \(w-h through w-k\): without it 1 of 3 answer \(2 needed\)\. A switch to a machine that reaches a majority only through a relay is refused in this phase/.test(r1.out), `exit ${r1.code}: ${last(r1.out, 2)}`)
  await unchanged('the refused switch', before)

  // 2. The red control: without the relay (the segment), B reaches 1 of 3 at its commit.
  await editSwitch((ls) => { ls.relay_commit = true; for (const e of ls.witnesses) if (e.id === 'w-h') delete e.relay })
  await writeAndBatch(x, 'mac-2')
  before = (await switchState(A.home))?.id ?? null
  const r2 = await runSwitch(x, 'mac-shaped: no relay (red control)', { notCaughtUp: 'return' })
  c.add('mac-shaped (red control): with relay_commit on but no relay for w-h, B reaches 1 of 3 without a leader link and the preflight refuses',
    r2.code === 1 && /machine-b reaches 1 of 3 witnesses without a leader link \(w-k \(its direct door\)\)/.test(r2.out), `exit ${r2.code}: ${last(r2.out, 2)}`)
  await unchanged('the red control', before)

  // 3. The accept test: A's server stops, B commits by 2 of 3, nobody dials B.
  await editSwitch((ls) => { for (const e of ls.witnesses) if (e.id === 'w-h') e.relay = 'w-k' })
  // 2b. Rehearsal (b), the red control on the real tunnel: the relay is on and relay_commit is on, but B's one way to the
  // companion's door and bridge (its -R for the companion's TLS front) is cut: B reaches 0 of 3 and the preflight refuses.
  // With no real tunnel (the fake transport) the companion's door proxy stands in, and the check names which it was.
  if (w.isolation) {
    await writeAndBatch(x, 'mac-2b')
    before = (await switchState(A.home))?.id ?? null
    const kind = await w.isolation.cut()
    // Put back whatever the switch does, and a failure to put it back is a failed check of its own, never the switch's answer.
    const r2b = await runSwitch(x, 'mac-shaped: B cut off from the companion (red control)', { notCaughtUp: 'return' }).finally(() => w.isolation!.restore().catch((err: unknown) => { c.add('mac-shaped: the cut was put back (B\'s machine connects to its door of the companion again)', false, err instanceof Error ? err.message : String(err)) }))
    c.add(`mac-shaped (red control, ${kind === 'tunnel' ? 'the real tunnel cancelled' : 'the companion\'s door proxy: this transport has no tunnel'}): relay on, relay_commit on, B's way to the companion's door cut: B reaches 0 of 3 and the preflight refuses`,
      r2b.code === 1 && /machine-b reaches 0 of 3 witnesses without a leader link/.test(r2b.out), `exit ${r2b.code}: ${last(r2b.out, 2)}`)
    await unchanged('the cut-off red control', before)
    // Put back: the relay stands as it did before the cut (a cut of the companion's proxy, the stand-in, drops H's parked
    // streams, which H's service parks again after its backoff; B's tunnel is no part of H's path, so there it is at once).
    const backAt = Date.now()
    const back = await waitFor('the companion\'s relay to answer for w-h again', async () => { const r = await relayAnswer(); return r && r.status === 200 ? r : null }, 120_000, 2_000).catch(() => null)
    x.times['mac-shaped: the relay answered for w-h again, after the cut was put back'] = back ? `${((Date.now() - backAt) / 1000).toFixed(1)} s` : 'not within 120 s'
    c.add('mac-shaped: with the cut put back the companion\'s relay answers for w-h again (the next switch starts from the world it had)', !!back, JSON.stringify(back))
  }
  // The token cache B gets has no token for H (as A's did on 2026-11-29: two mints at once, one dropped the other's
  // token, the race a4ff87a94b fixed): B's first push to H mints, the companion answers "already exists", and the mint
  // deletes and re-creates H's device, which revokes the credential H dials with (and w-h's relay rides H's bridge).
  // That mint waits for B's commit (doors.ts SwitchCommitGate); measured below: how long H's bridge is cut after it,
  // and whether B missed a renewal. The cache is leader data: the standby copy carries A's file to B.
  const tokenCache = path.join(A.home, 'sync', 'bridge-tokens.json')
  const hDevice = `bridge-${w.h.id}`
  const tokens = JSON.parse((await text(tokenCache)) ?? '{}') as Record<string, string>
  const hadH = typeof tokens[hDevice] === 'string'
  delete tokens[hDevice]
  await write(tokenCache, `${JSON.stringify(tokens, null, 2)}\n`)
  const cacheCutAt = Date.now()
  await writeAndBatch(x, 'mac-3')
  const switchAt = Date.now()
  let aStoppedAt = 0
  let dialsAtStop = -1
  // A's server process, by the pid it runs under now: its lock goes in its final batch, before the process ends.
  const aPid = await w.side(A).runningPid()
  const r3 = await runSwitch(x, 'mac-shaped: the switch', {
    during: async () => {
      // When A's server process is gone, and what had come in to B by then (the copy link is the only way in).
      const gone = await waitFor('A\'s server process to end', async () => (await pidAlive(A, aPid) ? null : true), 300_000, 50).then(() => true).catch(() => false)
      if (gone) { aStoppedAt = Date.now(); dialsAtStop = w.links.copy.accepted() }
    },
  })
  const t = r3.target
  const done = r3.code === 0 && r3.state?.step === 'done' && t?.step === 'done'
  c.add('mac-shaped: the switch to the Mac-shaped B completes (relay_commit on, w-h relayed by w-k)', done, `exit ${r3.code}; source ${r3.state?.step}; target ${t?.step}; ${last(r3.out, 3)}`)
  // B's own commit (own-commit.ts: its may-act line of a record above the handover), against A's process end, one clock.
  // A's server is on this computer; B's may be on another machine: its commit is ordered against the end by the measured clock gap and its bound.
  const gap = await clockGap(A.home, B.home)
  const afterGone = commitAfterServerGone({ machine: B.id, handover: t?.handover ?? NaN, mayAct: await mayAct(B.home), goneSeenAt: aStoppedAt || null, oneClock: gap.clocks === 1, clock: gap })
  c.add('mac-shaped: B\'s commit stood after A\'s server process had ended (B\'s own commit line, A\'s pid seen gone)', afterGone.ok,
    `A's server pid ${aPid ?? 'none'}; ${afterGone.why}`)
  const report = r3.state ? JSON.parse((await text(path.join(switchFolder(B.standbyDir), checkReportName(r3.state.id)))) ?? 'null') as CheckReport | null : null
  const by = Object.fromEntries((report?.reach ?? []).map((r) => [r.id, r.answered ? `${r.way}${r.via ? `:${r.via}` : ''}` : 'no']))
  c.add('mac-shaped: B\'s check reached w-k by its door and w-h through w-k\'s relay, and not w-a (no witness of its own, no door of a dev box)',
    by['w-k'] === 'direct' && by['w-h'] === 'relay:w-k' && by['w-a'] === 'no', JSON.stringify(by))
  c.add('mac-shaped: the check said the commit goes through the companion alone (one path for two votes)',
    /goes through w-k's door alone/.test(r3.out) || (report?.notes ?? []).some((n) => /goes through w-k's door alone/.test(n)), (report?.notes ?? []).join(' | '))
  const held = await Promise.all(['w-h', 'w-k'].map((id) => recordAt(w.witnessRoot[id]!, walnutId, id)))
  c.add('mac-shaped: w-h and w-k hold B\'s record (B\'s own commit, through the relay and the door)', held.every((h) => h?.holder === B.id), held.map((h) => `${h?.kind} ${h?.number} of ${h?.holder}`).join('; '))
  c.add('mac-shaped: nobody dialed B after A\'s stop (the copy link, A\'s server\'s, is its only way in)', dialsAtStop >= 0 && w.links.copy.accepted() === dialsAtStop, `copy link connections: ${dialsAtStop} at A's stop, ${w.links.copy.accepted()} now`)
  if (!done) return
  await tokenCut(x, { hadH, hDevice, cacheCutAt, switchAt, handover: t?.handover ?? NaN })
  x.roles.leader = B
  x.roles.other = A
  await checkCarried(c, w, B, A, x.carried, 'mac-shaped A -> B')
  await oneLeader(x, 'mac-shaped', B)
  await w.isolation?.probe('B leads')
  // B names no door (a Mac behind a NAT names none), so the handover leaves no door credential and tells no door. A is still a
  // host of B's: the host service the handover left on A (its witness door, the leader relay) is B's to keep, and B reaches w-a
  // through it over its own link to A's daemon, the `link` way, now that B has led. Without it w-a keeps A's old record and
  // B's lease would stand on w-k and w-h alone (2 of 3, no spare). 2026-12-04 (the first olddev run): "w-a unconfirmed".
  if (w.isolation) {
    const hostServiceFile = path.join(A.home, 'local', 'leader-switch', 'host-service.json')
    const hostService = await text(hostServiceFile).catch((err: unknown) => `unreadable: ${err instanceof Error ? err.message : String(err)}`)
    const left = (() => { try { return hostService !== null && !hostService.startsWith('unreadable:') ? JSON.parse(hostService) as { switchId?: string; hostKey?: string; port?: number } : null } catch { return null } })()
    c.add('mac-shaped (B names no door, as a Mac): the handover left the host service on A, under A\'s host key (the new leader keeps it: it holds A\'s witness door)',
      left !== null && left.hostKey === A.id && typeof left.port === 'number', hostService === null ? 'no host-service.json beside A\'s home' : (hostService ?? '').slice(0, 200))
    const heldA = await waitFor('w-a to hold B\'s record through A\'s host service', async () => {
      const h = await recordAt(w.witnessRoot['w-a']!, walnutId, 'w-a')
      // The handover record A wrote already names B as holder: only a record B wrote itself (a renew or a grant) shows w-a answered B.
      return h?.holder === B.id && h.kind !== 'handover' ? h : null
    }, 120_000, 2_000).catch(() => null)
    const nowA = heldA ?? await recordAt(w.witnessRoot['w-a']!, walnutId, 'w-a')
    c.add('mac-shaped: w-a, kept by A, holds a record B wrote itself after B led (B renewed it over its link to A\'s daemon and the host service there, not over any door of B\'s or A\'s server)',
      heldA !== null, `w-a ${nowA?.kind} ${nowA?.number} of ${nowA?.holder} (B is ${B.id})`)
  }
  // A variant goes on from B leading (mac-stand-down.ts), in place of the switch back.
  if (then) { await then(x, walnutId); return }

  // Settings > Remote Hosts on B, the Mac-shaped leader, as today's Mac reads it (relay_commit off): A could take over,
  // but B could not come back (its majority needs the relay), so the window offers no move. Then relay_commit as it was.
  const bCfgFile = path.join(B.home, 'config.yaml')
  const bCfg = (await text(bCfgFile)) ?? ''
  const offCfg = YAML.parse(bCfg) as { leader_switch: { relay_commit?: boolean } }
  offCfg.leader_switch.relay_commit = false
  await write(bCfgFile, YAML.stringify(offCfg))
  await writeAndBatch(x, 'mac-view')
  // With B on another machine it names no door, but the host service the handover left on A holds A's witness door: B reaches w-a
  // through it, and its page counts all three witnesses holding B's record.
  await hostsView(hostsViewKit(x, B, A), 'mac-shaped hosts-view (the Mac-shaped B leads, relay_commit off)', 'one-way')
  await write(bCfgFile, bCfg)

  // 4. Back to A: a dev box with its own witness (here, and the companion's door).
  await writeAndBatch(x, 'mac-back')
  // A process of nobody's session works in B's home, as a person's shell may: the stop finds it, asks its command line, names it and
  // goes on. On the Mac shape that is lsof (which exits 1 on the stand-in: fake-mac/prepare.sh), then ps through the broker.
  const idle = await w.io(B).op('startIdleIn', B.home, 900)
  const seen = (await w.io(B).op('processesIn', [B.home])).find((p) => p.pid === idle)
  // The fake Mac's lsof writes down what it was asked: without it, B's server on Linux could have read /proc and named the same process.
  const asked = async () => /\(fake/.test(w.io(B).where) ? ((await w.io(B).op('text', path.join(B.home, '../../tmp/lsof-asked'))) ?? '').split('\n').filter((l) => /-d cwd -u/.test(l)).length : null
  const askedBefore = await asked()
  const r4 = await runSwitch(x, 'mac-shaped: back to A')
  c.add('mac-shaped: back to A (its own witness and the companion\'s door)', r4.code === 0 && r4.target?.step === 'done', `exit ${r4.code}: ${last(r4.out, 3)}`)
  const told = (await serverLog(B, /processes that are no Walnut session still work in the data home/)).some((l) => JSON.stringify(l).includes(`"pid":${idle},`))
  c.add('mac-shaped: back to A: a process at work in B\'s home that is no session is found with its command line, named by B\'s server, and does not stop the switch', /sleep 900/.test(seen?.args ?? '') && told && (askedBefore === null || (await asked())! > askedBefore), `pid ${idle}: ${seen ? `args "${seen.args}"` : 'not listed'}; ${told ? 'named' : 'not named'} in B's log; ${askedBefore === null ? 'no lsof stand-in here' : `B's server asked lsof ${(await asked())! - askedBefore} time(s), each exits 1`}`)
  await w.io(B).op('stopPid', idle, 2_000)
  if (r4.code === 0) await oneLeader(x, 'mac-shaped back', A)
  await w.isolation?.probe('the end')
}

/** H's daemon's bridge lines (its daemon-*.log files, JSON lines), oldest first. H's daemon runs on this computer. */
function hBridgeLines(w: RemoteWorld): Array<{ t: number; msg: string; code?: number }> {
  const dir = w.daemons.h.dir
  const out: Array<{ t: number; msg: string; code?: number }> = []
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^daemon-.*\.log$/.test(n)) : []) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!line.includes('bridge')) continue
      try {
        const o = JSON.parse(line) as { ts?: string; msg?: string; code?: number }
        if (o.ts && (o.msg === 'bridge-conn-close' || o.msg === 'bridge: connected')) out.push({ t: Date.parse(o.ts), msg: o.msg, code: o.code })
      } catch { /* a line cut short */ }
    }
  }
  return out.sort((p, q) => p.t - q.t)
}

/**
 * Step 3 of the mac-shaped scenario with no token for H in the cache B got: B's mint for H, whose "already exists"
 * path revokes H's credential, waits for B's commit (doors.ts SwitchCommitGate); then H's bridge is cut until B
 * pushes H the new token. Checked: the cut comes after the commit and nothing of H's bridge closed before it.
 * Measured: how long the cut lasts (H's daemon: its bridge's close after B's mint, to its next connect), and B's
 * renewals across it (B's may-act log: a gap longer than one renewal round is a missed renewal; w-h is one of the two
 * witnesses B reaches, the relay on H's bridge).
 */
async function tokenCut(x: Ctx, o: { hadH: boolean; hDevice: string; cacheCutAt: number; switchAt: number; handover: number }): Promise<void> {
  const { c, w } = x
  const A = w.a
  const B = w.b
  const h = w.h.id
  const at = (l: LogLine) => Date.parse(l.time)
  const forH = (l: LogLine) => l.hostAlias === h || (Array.isArray(l.hosts) && (l.hosts as unknown[]).includes(h))
  // A minted H's token again before the copy (its 5-minute re-push): B then got a cache with H and this step shows nothing.
  const aMinted = (await serverLog(A, /bridge: machine token minted/)).filter((l) => forH(l) && at(l) >= o.cacheCutAt)
  if (!o.hadH || aMinted.length) {
    x.times['mac-shaped: H cut by the token mint'] = !o.hadH ? 'not measured: A\'s cache had no token for H before the step' : 'not measured: A minted H\'s token again before the copy'
    return
  }
  // The mint comes a moment after the commit (the gate's next look, up to 5 s): wait for it, 60 s at most.
  // The gate's lines and every host's, in B's order: the gate's release names only the hosts it held, and a host pushed
  // after the gate opened is minted under the same open gate with no release line of its own (own-commit.ts).
  const bridgeLines = async () => (await serverLog(B, /bridge: (machine token minted|no machine token minted until|the leader switch's commit is confirmed)|leader switch: the commit gate is open/)).filter((l) => at(l) >= o.switchAt)
  await waitFor('B\'s mint of H\'s token', async () => (await bridgeLines()).some((l) => forH(l) && /^bridge: machine token minted$/.test(String(l.message))), 60_000, 1_000).catch(() => {})
  const after = await bridgeLines()
  const heldLine = after.find((l) => forH(l) && /no machine token minted until/.test(String(l.message)))
  // B's own order, one process and one clock (own-commit.ts): its may-act line of its commit, the gate's release, the mint.
  const order = mintAfterOwnCommit({ machine: B.id, host: h, handover: o.handover, mayAct: await mayAct(B.home), log: after })
  c.add('mac-shaped (no token for H in B\'s cache): B minted H\'s token only after its commit stood (B\'s own may-act and server log)',
    order.ok, `held ${heldLine?.time ?? 'never (the push to H waited)'}; ${order.why}`)
  if (order.mintAt === undefined) return
  const mintAt = order.mintAt
  const commitAt = order.commitAt ?? mintAt
  // H's bridge back after the mint (B pushes H its new token), within 2 min.
  const back = await waitFor('H\'s bridge to connect after B\'s mint', async () => {
    const lines = hBridgeLines(w)
    const close = lines.find((l) => l.msg === 'bridge-conn-close' && l.t >= mintAt - 2_000)
    if (!close) return lines.some((l) => l.msg === 'bridge: connected' && l.t >= mintAt) ? { close: null, open: null } : null
    const open = lines.find((l) => l.msg === 'bridge: connected' && l.t > close.t)
    return open ? { close, open } : null
  }, 120_000, 1_000).catch(() => null)
  const lines = hBridgeLines(w)
  const early = lines.filter((l) => l.msg === 'bridge-conn-close' && l.t >= o.switchAt && l.t < mintAt - 2_000)
  c.add('mac-shaped (no token for H in B\'s cache): H\'s bridge did not close between the switch\'s start and B\'s mint (the relayed witness stood through the commit)',
    early.length === 0, early.map((l) => `${new Date(l.t).toISOString()} code ${l.code}`).join('; ') || 'no close')
  const cutMs = back?.close && back.open ? back.open.t - back.close.t : null
  c.add('mac-shaped (no token for H in B\'s cache): H\'s bridge is back after the mint', !!back, back ? (cutMs === null ? 'no close after the mint' : `closed (code ${back.close!.code}) then connected`) : 'not back within 2 min')
  x.times['mac-shaped: H\'s bridge cut by B\'s mint after the commit'] = back
    ? (cutMs === null ? 'no cut (H\'s bridge never closed)' : `${(cutMs / 1000).toFixed(1)} s (close code ${back.close!.code}, ${((mintAt - back.close!.t) / 1000).toFixed(1)} s before B logged the mint)`)
    : 'not back within 2 min'
  // B's renewals across the cut: wait for two rounds after H is back, then read the gaps.
  const params = await readPermitParams(B)
  const until = (back?.open?.t ?? Date.now()) + 2 * params.renewEveryMs + 5_000
  while (Date.now() < until) await new Promise((r) => setTimeout(r, 1_000))
  const lease = (await mayAct(B.home)).filter((l) => l.machine === B.id && l.t >= commitAt && l.t <= until)
  const leases = lease.filter((l) => l.event === 'lease' && l.mayAct).map((l) => l.t)
  let gap = 0
  for (let i = 1; i < leases.length; i++) gap = Math.max(gap, leases[i]! - leases[i - 1]!)
  const lost = lease.filter((l) => !l.mayAct)
  const lag = await serverLog(B, /a witness took none of this leader's renewals|another machine holds the permission/)
  const lagged = lag.filter((l) => at(l) >= commitAt)
  c.add('mac-shaped (no token for H in B\'s cache): B acted throughout the cut (mayAct never false, no lost permission)',
    lost.length === 0 && !lagged.some((l) => /another machine/.test(String(l.message))), lost.map((l) => `${l.at} ${l.event}`).concat(lagged.map((l) => `${l.time} ${l.message}`)).join('; ') || `${leases.length} renewals`)
  x.times['mac-shaped: B\'s renewals across the cut'] = `${leases.length} chosen, longest gap ${(gap / 1000).toFixed(1)} s (one round ${params.renewEveryMs / 1000} s: ${gap > params.renewEveryMs + 5_000 ? 'a renewal missed its majority' : 'none missed'}); lag alarm ${lagged.length ? 'raised' : 'not raised'}`
}

// ---- sessions working in the data home (core/leader/switch/home-sessions.ts) ----

/** A session's record as a machine's server has it (GET /api/v1/sessions/:id), or null. */
export async function sessionOn(w: RemoteWorld, m: Machine, sid: string): Promise<Record<string, any> | null> {
  const r = await w.api(m, 'GET', `/api/v1/sessions/${sid}`).catch(() => null)
  return r?.status === 200 ? (r.json?.session ?? r.json) as Record<string, any> : null
}

/**
 * The mock CLI's answers in a session's history on `m` that hold `words` ("echo: <what it read>", the notices Walnut
 * put in front of the words included: a restart notice, the notice of a moved folder).
 */
async function echoesWith(w: RemoteWorld, m: Machine, sid: string, words: string): Promise<string[]> {
  const r = await w.api(m, 'GET', `/api/v1/sessions/${sid}/history`).catch(() => null)
  const out = new Set<string>()
  const walk = (x: unknown): void => {
    if (typeof x === 'string') { if (x.startsWith('echo: ') && x.includes(words)) out.add(x); return }
    if (Array.isArray(x)) { for (const y of x) walk(y); return }
    if (x && typeof x === 'object') for (const v of Object.values(x)) walk(v)
  }
  walk(r?.json)
  return [...out]
}

/** A message to a session on `m` answered there once (an echo that holds it), within 2 min; the answer's text. */
export async function turnAnswered(w: RemoteWorld, m: Machine, taskId: string, sid: string, message: string): Promise<{ ok: boolean; why: string; echo: string }> {
  const t = await sessionTurn(w, m, { taskId, sid, message })
  if (!t.ok) return { ok: false, why: t.why ?? 'not sent', echo: '' }
  const ok = await waitFor(`the answer to "${message}" on ${m.id}`, async () => (await echoesWith(w, m, sid, message)).length > 0, 120_000).then(() => true).catch(() => false)
  const echoes = await echoesWith(w, m, sid, message)
  return { ok: ok && echoes.length === 1, why: `answered ${echoes.length} time(s)`, echo: echoes[0] ?? '' }
}

/** The transcript of `sid` in machine `m`'s Claude Code dir, in the folder Claude Code names for `cwd`. */
export const transcriptIn = (m: Machine, cwd: string, sid: string) => path.join(m.dir, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${sid}.jsonl`)

/** The lines of the old leader's log about its sessions in the data home, for one switch. */
async function homeStopLines(m: Machine, switchId: string | undefined): Promise<{ stop?: Record<string, any>; carry?: Record<string, any> }> {
  const lines = await serverLog(m)
  const mine = lines.filter((l) => l.switchId === switchId)
  return {
    stop: mine.find((l) => /the sessions in the data home are stopped for the switch/.test(String(l.message))),
    carry: mine.find((l) => /the sessions' records sent/.test(String(l.message))),
  }
}

/**
 * Sessions whose folder is the leader's data home (Main, Ask Walnut and the routines run there): an idle one and one
 * mid-turn. A switch that rolls back after the stop: both go on in place, same id. A switch started by a command
 * that a session in the home runs (its CLI is ended in the stop, the switch job is not): both move with the leader,
 * their history with them, and go on there with the same id; nothing of them stays in the old home. Then back.
 */
async function homeSessions(x: Ctx): Promise<void> {
  const { c, w, roles } = x
  const L = roles.leader
  const O = roles.other
  const label = 'home sessions'
  const task = async (title: string) => (await w.api(L, 'POST', '/api/tasks', { title, project: 'Rehearsal' })).json?.task?.id as string
  const tIdle = await task('An idle session in the data home')
  const tTurn = await task('A session mid-turn in the data home')
  const tCmd = await task('The session that runs the switch')
  const idle = await sessionTurn(w, L, { taskId: tIdle, message: 'ROUND home idle on A', cwd: L.home })
  const idleOk = idle.ok && await waitFor('the idle home session to answer', async () => ((await answersOn(w, L, idle.sid)).get('echo: ROUND home idle on A') ?? 0) > 0, 120_000).then(() => true).catch(() => false)
  if (!c.add(`${label}: a session in ${L.id}'s data home answers there`, idleOk, idle.why ?? idle.sid)) return
  // A held turn; `writing`: it appends to that file in its folder while held (a tool at work in the data home). Its
  // gate is `~/gate-<x>`, under the HOME of the CLI that runs it (the mock CLI): the turn may go on on the other
  // machine, so the gate opens there, inside that machine's own folder (`open(m)`), never at a path of the first one.
  const heldTurn = async (m: Machine, sid: string | undefined, taskId: string, writing?: string) => {
    const name = `gate-${randomBytes(3).toString('hex')}`
    const gate = `~/${name}`
    const t = await sessionTurn(w, m, { taskId, ...(sid ? { sid } : { cwd: m.home }), message: `please hold until ${gate}${writing ? ` writing ${writing}` : ''}` })
    const running = t.ok && await waitFor('the held turn to run', async () => (await sessionOn(w, m, t.sid))?.process_status === 'running', 90_000, 500).then(() => true).catch(() => false)
    return { sid: t.sid, running, why: t.why ?? '', gate, open: (on: Machine) => w.io(on).op('write', path.join(on.dir, name), 'go') }
  }
  const turn = await heldTurn(L, undefined, tTurn)
  if (!c.add(`${label}: a second session in the data home is mid-turn`, turn.running, turn.why || turn.sid)) return

  // ---- 1. a switch that rolls back after the stop (its trial fails): both go on in place ----
  await writeAndBatch(x, 'home-sessions')
  const back = await runSwitch(x, `${label}: rolled back`, {
    env: { WALNUT_LEADER_SWITCH_KILL_AT: 'after-promote' },
    during: async (from, to) => {
      const st = await deadTarget(w, from, 300_000)
      if (!st) return
      const db = path.join(to.home, 'tasks', 'tasks.sqlite')
      await w.io(to).op('chmod', db, 0o600)
      await w.io(to).op('corrupt', db, 4096, 8192)
      await resumeTargetOn(w, to, st)
    },
  })
  c.add(`${label}: a switch whose trial fails after the stop rolls back`, back.state?.step === 'rolled-back', `${back.state?.step} (${back.state?.rollbackWhy?.slice(0, 160)})`)
  await oneLeader(x, `${label}: after the rollback`, L)
  const stopRb = await homeStopLines(L, back.state?.id)
  c.add(`${label}: the rolled-back switch's stop ended both sessions' CLIs in the data home first (a turn and an idle one)`, (stopRb.stop?.stopped?.turn ?? 0) >= 1 && (stopRb.stop?.stopped?.idle ?? 0) >= 1, JSON.stringify(stopRb.stop ?? null)?.slice(0, 300))
  // The turn the stop interrupted goes on as after a restart: its line goes out once more, or a restart note rides
  // the next message. Its gate opens now, so a line sent again ends instead of holding the session.
  await turn.open(L)
  for (const [sid, taskId, name] of [[idle.sid, tIdle, 'the idle one'], [turn.sid, tTurn, 'the one mid-turn']] as const) {
    const a = await turnAnswered(w, L, taskId, sid, `ROUND home after rollback ${name === 'the idle one' ? 'idle' : 'turn'}`)
    const row = await sessionOn(w, L, sid)
    c.add(`${label}: after the rollback ${name} goes on in place on ${L.id}, the same id, in its folder`, a.ok && row?.cwd === L.home && (!row?.host || row.host === '__local__'),
      `${a.why}; cwd ${row?.cwd}; host ${row?.host ?? null}; rolled back ${row?.leaderSwitch?.rolledBack ?? 'no stamp'}`)
  }

  // ---- 2. the switch, started by a command a session in the home runs ----
  const again = await heldTurn(L, turn.sid, tTurn, 'notes/rehearsal-turn-writes.md')
  c.add(`${label}: the second session is mid-turn again`, again.running, again.why)
  await writeAndBatch(x, 'home-sessions-2')
  const before = await switchState(L.home)
  const script = path.join(L.dir, 'switch-from-session.sh')
  const outFile = path.join(L.dir, 'switch-from-session.out.json')
  const env = { ...L.env, OPEN_WALNUT_HOME: L.home, ...JOB_SESSION_ENV }
  const { bun, repo } = await w.io(L).op('runtime')
  await write(script, `#!/bin/sh\n${Object.entries(env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}`).join('\n')}\nexec ${JSON.stringify(bun)} ${JSON.stringify(path.join(repo, 'src', 'cli.ts'))} leader switch --to ${O.id}\n`)
  const gate = path.join(L.dir, `gate-cmd-${randomBytes(3).toString('hex')}`)
  await write(gate, 'go')
  const t0 = Date.now()
  // The old home as it stands at the final mark (the mark's file appearing in the new machine's standby folder): from
  // then on nothing may change in it, whatever runs after (a CLI the stop did not end would go on writing there).
  const markDir = path.join(O.standbyDir, 'switch')
  const marksBefore = new Set((await w.io(O).op('ls', markDir)) ?? [])
  let atMark: HomeSnapshot | null = null
  let markSeenAt = ''
  let snapshotDoneAt = ''
  let homeClosed: OldHomeClosed | null = null
  let watching = true
  const watcher = (async () => {
    while (watching && !atMark) {
      const now = (await w.io(O).op('ls', markDir).catch(() => null)) ?? []
      if (now.some((n) => n.endsWith('.final.json') && !marksBefore.has(n))) {
        markSeenAt = new Date().toISOString()
        // The old server closes its stores within 200 ms of the mark and that rewrites files of the old home
        // (old-home-closed.ts): the read of "the old home at the mark" waits for their -wal files to be gone.
        homeClosed = await waitOldHomeClosed(async () => [...(await snapshot(L.home)).keys()])
        // A file a stopping process removes while the walk reads (a database's -wal): read it again.
        for (let i = 0; i < 5 && !atMark; i++) atMark = await snapshot(L.home).catch(() => null)
        snapshotDoneAt = new Date().toISOString()
        break
      }
      await sleep(100)
    }
  })()
  const cmd = await sessionTurn(w, L, { taskId: tCmd, cwd: L.home, message: `please hold until ${gate} then exec ${script} into ${outFile}` })
  const st = await waitFor('the switch started from a session in the home to end', async () => {
    const s2 = await switchState(L.home)
    return s2 && s2.id !== before?.id && (s2.step === 'done' || s2.step === 'rolled-back') ? s2 : null
  }, 900_000, 2_000).catch(() => null)
  watching = false
  await watcher
  const tgt = st ? await targetDone(st) : null
  const done = st?.step === 'done' && tgt?.step === 'done'
  if (done) { roles.leader = O; roles.other = L }
  const cmdRow = cmd.ok ? await sessionOn(w, O, cmd.sid) : null
  c.add(`${label}: a switch started by a command inside a session in the data home completes (the job outlives that session's CLI, ended in the stop)`, done,
    `session ${cmd.sid} ${cmd.why ?? ''}; source ${st?.step ?? 'none'} (${st?.rollbackWhy?.slice(0, 160) ?? ''}); target ${tgt?.step ?? 'none'}; the command's own result ${(await text(outFile))?.slice(0, 200) ?? 'none (its CLI ended first)'}; in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
  if (!done) return
  await oneLeader(x, `${label}: after the switch`, O)
  const lines = await homeStopLines(L, st!.id)
  x.times[`${label}: the stop of the sessions in the data home (old leader)`] = lines.stop ? `${lines.stop.ms} ms for ${JSON.stringify(lines.stop.stopped)} of ${lines.stop.rows} row(s)` : 'no line'
  x.times[`${label}: the final batch of their records`] = lines.carry ? `${lines.carry.ms} ms (batch ${lines.carry.batch}, ${lines.carry.batches} batch(es))` : 'no line'
  c.add(`${label}: the old leader stopped its sessions in the data home (the turn, the idle ones, the switch's own) and sent their records before its mark`, !!lines.stop && (lines.stop.stopped?.turn ?? 0) >= 2 && !!lines.carry, JSON.stringify(lines).slice(0, 400))
  const left = await w.io(L).op('processesIn', [L.home])
  c.add(`${label}: no process works in ${L.id}'s old home after the switch (not even the switch's own job, which the session's command started there)`, left.length === 0 && (lines.stop?.others ?? []).length === 0,
    `now ${JSON.stringify(left.slice(0, 5))}; at the stop ${JSON.stringify(lines.stop?.others ?? null)}`)
  c.add(`${label}: the old home was read at the final mark (the mark reached ${O.id})`, atMark !== null)
  const kept0 = await snapshot(L.home)
  // The turn the stop interrupted goes on as after a restart (its line once more, or a restart note): its gate, on
  // that machine, opens now, so a line sent again ends there instead of holding the session.
  await again.open(O)
  const resentB = await waitFor(`the interrupted turn's line on ${O.id}`, async () => (await echoesWith(w, O, turn.sid, `released ${again.gate}`)).length > 0, 60_000).then(() => true).catch(() => false)
  x.times[`${label}: the turn the switch stop interrupted, on ${O.id}`] = resentB ? 'its line went out once more and ended' : 'its line did not go out again (a restart note rides the next message)'
  await sleep(3_000)
  const ranB = (await echoesWith(w, O, turn.sid, `released ${again.gate}`)).length
  // On the old machine by its own disk (the CLI's transcript under its HOME): its address answers as the new leader's
  // console once that stands, with the new leader's answers.
  const ranA = await transcriptHas(L, turn.sid, `released ${again.gate}`) ? 1 : 0
  c.add(`${label}: the turn the switch stop interrupted ran at most once after it, on ${O.id} only`, ranB <= 1 && ranA === 0, `${ranB} time(s) on ${O.id}, ${ranA} on ${L.id}`)
  for (const [sid, taskId, name, said] of [[idle.sid, tIdle, 'idle', 'ROUND home idle on A'], [turn.sid, tTurn, 'turn', 'ROUND home after rollback turn'], [cmd.sid, tCmd, 'cmd', 'please hold until']] as const) {
    const row = await waitFor(`the ${name} session on ${O.id}`, async () => {
      const r = await sessionOn(w, O, sid)
      return r?.cwd === O.home && r?.leaderSwitch?.moved?.records === 'placed' ? r : null
    }, 120_000, 1_000).catch(() => null)
    const file = transcriptIn(O, O.home, sid)
    const size = await w.io(O).op('size', file)
    x.times[`${label}: bytes moved for the ${name} session`] = size === null ? 'none' : `${size} B (its transcript; ${O.id}:${file})`
    c.add(`${label}: the ${name} session moved to ${O.id}: its folder the same place in the new home, its own daemon, its history in the folder Claude Code names for it there`,
      !!row && (!row.host || row.host === '__local__') && (await text(file))?.includes(said) === true,
      `cwd ${row?.cwd ?? (await sessionOn(w, O, sid))?.cwd}; host ${row?.host ?? null}; records ${(await sessionOn(w, O, sid))?.leaderSwitch?.moved?.records}; transcript ${size ?? 'missing'} B`)
    if (name === 'cmd') continue
    const a = await turnAnswered(w, O, taskId, sid, `ROUND home on B ${name}`)
    const onOld = await w.io(L).op('exists', transcriptIn(L, L.home, sid)) ? (await text(transcriptIn(L, L.home, sid)))?.includes(`ROUND home on B ${name}`) : false
    c.add(`${label}: the ${name} session goes on on ${O.id}, the same id, its earlier turns in its history`, a.ok && (await text(file))?.includes(`ROUND home on B ${name}`) === true && (await text(file))?.includes(said) === true && !onOld,
      `${a.why}; on the old machine's transcript too: ${onOld}`)
    // Its first message there says once where its folder went (folder-gone.ts, kind leader-switch).
    const told = a.echo.includes(`moved from ${L.id} to ${O.id}`) && a.echo.includes(`${L.home} on ${L.id} is now ${O.home} on ${O.id}`)
    c.add(`${label}: the ${name} session's first message on ${O.id} tells it its folder moved from ${L.id}'s ${L.home} to ${O.id}'s ${O.home}`, told, a.echo.slice(0, 400))
  }
  const keptEnd = await snapshot(L.home)
  const kept = compareKept(kept0, keptEnd)
  c.add(`${label}: the old home stays as it was while the moved sessions work on ${O.id}`, kept.ok, describeKept(kept, 8, L.home))
  // From the final mark on: nothing but the switch's own records (its marker, state and lock in local/leader-switch,
  // which the switch job writes as it ends) may change. A CLI the stop did not end would show here (it writes on).
  if (atMark) {
    const fromMark = compareKept(atMark, keptEnd)
    const own = (p: string) => p.startsWith('local/leader-switch/')
    const other = fromMark.changed.filter((ch) => !own(ch.path))
    c.add(`${label}: from the final mark on, the old home changed only in the switch's own records`, other.length === 0,
      other.length ? `${describeKept({ ...fromMark, ok: false, changed: other }, 8, L.home)}; the final mark was seen at ${markSeenAt}, the old home's stores were ${homeClosed ? (homeClosed.closed ? `closed after ${homeClosed.waitedMs} ms` : `still open after ${homeClosed.waitedMs} ms: ${homeClosed.open.join(', ')}`) : 'not waited for'}, the old home read by ${snapshotDoneAt}` : `the switch's own: ${fromMark.changed.map((ch) => ch.path).join(', ') || 'none'} (the final mark was seen at ${markSeenAt}, the old home's stores were ${homeClosed ? (homeClosed.closed ? `closed after ${homeClosed.waitedMs} ms` : `still open after ${homeClosed.waitedMs} ms: ${homeClosed.open.join(', ')}`) : 'not waited for'}, the old home read by ${snapshotDoneAt})`)
  }

  // ---- 3. back: they move again, and go on where they started ----
  await writeAndBatch(x, 'home-sessions-back')
  const sb = await runSwitch(x, `${label}: back`)
  if (!c.add(`${label}: the switch back completes`, sb.state?.step === 'done' && sb.target?.step === 'done', `${sb.state?.step}; ${last(sb.out, 3)}`)) return
  for (const [sid, taskId, name] of [[idle.sid, tIdle, 'idle'], [turn.sid, tTurn, 'turn']] as const) {
    const row = await waitFor(`the ${name} session back on ${L.id}`, async () => {
      const r = await sessionOn(w, L, sid)
      return r?.cwd === L.home && r?.leaderSwitch?.moved?.records === 'placed' ? r : null
    }, 120_000, 1_000).catch(() => null)
    const a = await turnAnswered(w, L, taskId, sid, `ROUND home back on A ${name}`)
    const file = transcriptIn(L, L.home, sid)
    c.add(`${label}: after the switch back the ${name} session goes on on ${L.id}, the same id, with every turn of both machines`, !!row && a.ok && (await text(file))?.includes(`ROUND home on B ${name}`) === true,
      `${a.why}; cwd ${row?.cwd}; ${file}`)
  }
}

/** The door-host scenario's helpers (door-host-rehearsal.ts) over its world: this file's own, passed in. */
function doorKit(c: Checks, w: RemoteWorld, o: { log: (s: string) => void; times: Record<string, string>; notes: string[] }): DoorKit {
  let x: Ctx | null = null
  const ctx = (): Ctx => { if (!x) throw new Error('the door world is not booted'); return x }
  return {
    shortEnough: () => shortEnough(c, w),
    boot: async (label) => {
      const b = await bootWorld(c, w, { ...o, prefix: label })
      if (!b) return null
      x = { c, w, roles: { leader: w.a, other: w.b }, carried: { tasks: [...b.s.tasks], notes: [...b.s.notes], pluginFiles: [...b.s.pluginFiles] }, times: o.times, log: o.log, catchUpMs: catchUpBoundMs(0), seen: null }
      return { walnutId: b.walnutId, roles: x.roles }
    },
    sessionTurn: (m, t) => sessionTurn(w, m, t),
    answersOn: (m, sid) => answersOn(w, m, sid),
    hostsConnected: (m, hosts) => hostsConnected(w, m, hosts),
    writeAndBatch: (label) => writeAndBatch(ctx(), label),
    runSwitch: (label, env) => runSwitch(ctx(), label, { env }),
    resume: async (m) => { const r = await switchCmd(w, m, ['--resume']); return { ...r, target: await targetDone(r.state) } },
    oneLeader: (label, m) => oneLeader(ctx(), label, m),
    everyWitnessHoldsLeader: (label, walnutId) => everyWitnessHoldsLeader(ctx(), label, walnutId),
  }
}

/** The org-node scenario's helpers (org-follow-rehearsal.ts): this file's own, passed in. */
function orgKit(x: Ctx): OrgKit {
  return {
    c: x.c, w: x.w, roles: x.roles, waitFor, sessionOn: (m, sid) => sessionOn(x.w, m, sid),
    turnAnswered: (m, taskId, sid, message) => turnAnswered(x.w, m, taskId, sid, message),
    echoes: (m, sid, words) => echoesWith(x.w, m, sid, words),
    writeAndBatch: (label) => writeAndBatch(x, label), runSwitch: (label, during) => runSwitch(x, label, during ? { during } : {}),
    daemonDir: (m) => x.w.daemons[keyOf(x.w, m)].dir, text, exists, write, ls, cliPidOf, pidAlive, transcriptHas,
    status: (m) => statusOn(x.w, m), inProcess: x.inProcess, times: x.times,
  }
}

/** The old machine's host service scenario's helpers (old-machine-service-rehearsal.ts): this file's own, passed in. */
function serviceKit(x: Ctx): ServiceKit {
  return {
    c: x.c, w: x.w, roles: x.roles, switchCmd: (from, args) => switchCmd(x.w, from, args),
    writeAndBatch: (label) => writeAndBatch(x, label), runSwitch: (label) => runSwitch(x, label),
    text, write, ls, exists, marker, switchState,
    daemonDir: (m) => x.w.daemons[keyOf(x.w, m)].dir, relaySocket: (m) => relaySocketOf(x.w, m), oneLeader: (label, m) => oneLeader(x, label, m),
  }
}

/** Settings > Remote Hosts' part of the switch (hosts-view-rehearsal.ts) on the leader of the moment, about the other machine. */
function hostsViewKit(x: Ctx, leader = x.roles.leader, other = x.roles.other): HostsViewKit {
  return { c: x.c, api: (m, method, urlPath, body, opId, headers) => x.w.api(m, method, urlPath, body, opId, headers), leader, other, otherHost: other.id, marker, switchState, waitFor, log: x.log, caughtUp: (label) => writeAndBatch(x, label) }
}

/** The standby stop (standby-stop-rehearsal.ts): the other machine's watch is the rehearsal's (machine-ops.ts startWatch), as a service runs it. */
function standbyStopKit(x: Ctx): StandbyStopKit {
  return {
    ...hostsViewKit(x),
    startWatch: async () => {
      const O = x.roles.other
      const io = x.w.io(O)
      const w = await io.op('startWatch', { dir: O.dir, standbyDir: O.standbyDir, env: O.env ?? {} })
      return { text: async () => (await io.op('text', w.log)) ?? '', end: async () => { await io.op('stopKept', w.handle).catch(() => {}) } }
    },
  }
}

/** The recorded walk (tour-rehearsal.ts): the recovery kit's command and roles, a watch on any machine, its files. */
function tourKit(x: Ctx): TourKit {
  return Object.assign(standbyRecoveryKit(x), {
    startWatchOn: async (m: Machine) => {
      const io = x.w.io(m)
      const w = await io.op('startWatch', { dir: m.dir, standbyDir: m.standbyDir, env: m.env ?? {} })
      return { text: async () => (await io.op('text', w.log)) ?? '', end: async () => { await io.op('stopKept', w.handle).catch(() => {}) } }
    },
    readText: async (m: Machine, file: string) => ((await x.w.io(m).op('text', file)) as string | null) ?? null,
    third: x.w.h.id,
    sessionOnThird: async (m: Machine, taskId: string, message: string) => {
      const s = await sessionTurn(x.w, m, { taskId, message })
      if (!s.ok) return s
      const answered = await waitFor('the session on the third host to answer', async () => ((await answersOn(x.w, m, s.sid)).get(`echo: ${message}`) ?? 0) > 0 || null, 120_000, 1_000).catch(() => null)
      return answered ? s : { ...s, ok: false, why: 'no answer in 120 s' }
    },
  })
}

/** A switch from Settings > Remote Hosts (window-switch-rehearsal.ts): the leader of the moment's page, its routes, its job. */
function windowSwitchKit(x: Ctx): WindowSwitchKit {
  return {
    ...hostsViewKit(x),
    serverPid: (m) => x.w.side(m).runningPid(),
    envOfPid: (m, pid) => x.w.io(m).op('envOfPid', pid),
    alive: (m, pid) => x.w.io(m).op('alive', pid),
    caughtUp: (label) => writeAndBatch(x, label),
    switchCmd: (args) => switchCmd(x.w, x.roles.leader, args),
    oneLeader: (label, m) => oneLeader(x, label, m),
    switched: () => { const l = x.roles.leader; x.roles.leader = x.roles.other; x.roles.other = l },
  }
}

/** A switch stopped after the stop, recovered from the old home's standby page (standby-recovery-rehearsal.ts): the roles read live. */
function standbyRecoveryKit(x: Ctx): StandbyRecoveryKit {
  const kit: Omit<StandbyRecoveryKit, 'leader' | 'other' | 'otherHost'> = {
    ...windowSwitchKit(x),
    switchCmdWith: (args, env) => switchCmd(x.w, x.roles.leader, args, env),
    deadTarget: (ms) => deadTarget(x.w, x.roles.leader, ms),
    resumeTarget: (m, st) => resumeTargetOn(x.w, m, st),
    targetDone: (st) => targetDone(st),
    standbyPid: (m) => x.w.side(m).standbyPid(),
    stopStandby: async (m) => { await x.w.side(m).stopServer(10_000) },
  }
  return Object.defineProperties(kit, {
    leader: { get: () => x.roles.leader, enumerable: true },
    other: { get: () => x.roles.other, enumerable: true },
    otherHost: { get: () => x.roles.other.id, enumerable: true },
  }) as StandbyRecoveryKit
}

const SCENARIOS: Array<[string, (x: Ctx) => Promise<void>]> = [
  // First: it reads the world as the boot and main left it, and changes nothing.
  ['hosts-view', (x) => hostsView(hostsViewKit(x), 'hosts-view', 'ready')],
  // Then a switch the window starts: cancelled, then one that goes through (the roles turn round).
  ['window-switch', (x) => windowSwitch(windowSwitchKit(x), 'window-switch')],
  ['forwarded', forwarded],
  ['net-miss', netMiss],
  ['split-after-handover', splitAfterHandover],
  ['split-after-stop', splitAfterStop],
  ['split-before-role', splitBeforeRole],
  ['witness-down', witnessDown],
  ['two-down', twoDown],
  ['cut-after-commit', cutAfterCommit],
  ['trial-fails', trialFails],
  ['kills', kills],
  ['late-cancel', lateCancel],
  // Two switches, each stopped after the stop and recovered from the old home's standby page (the roles turn twice).
  ['standby-recovery', (x) => standbyRecoveryScenario(standbyRecoveryKit(x), 'standby-recovery')],
  // A switch stopped after its handover: the host rows it needs keep their links until it is cancelled.
  ['switch-hold', (x) => switchHoldScenario(standbyRecoveryKit(x), 'switch-hold')],
  ['home-sessions', homeSessions],
  ['org-nodes', (x) => orgNodes(orgKit(x))],
  ['org-nodes-resume', (x) => orgNodes(orgKit(x), { resume: true })],
  ['org-nodes-faults', (x) => orgNodesFaults(orgKit(x))],
  ['standby-behind', standbyBehind],
  ['plugin-backend-remote', async (x) => (await import('./plugin-backend-remote.js')).pluginBackendRemote(x)],
  ['measure', measure],
  // Then: it turns the host-runs-sessions switch on for the leader's own row while it runs.
  ['old-machine-service', (x) => oldMachineService(serviceKit(x))],
  // After every other: it stops the standby copy they need.
  ['standby-stop', (x) => standbyStopScenario(standbyStopKit(x), 'standby-stop')],
  // Only when named (NAMED_ONLY), with LEADER_HOSTS_BROWSER: one recorded walk for a person to watch; it stops the copy.
  ['tour', async (x) => (await import('./tour-rehearsal.js')).tour(tourKit(x), 'tour')],
]
/** Scenarios that run only when `--only` names them. */
const NAMED_ONLY = new Set(['tour'])

/**
 * A check the leader runs on its own daemon follows the switch (src/core/leader/switch/check-hosts.ts): it is stored on the
 * old leader's host row once the other machine leads (the old machine's daemon still holds the script), fires there, and is on
 * its own daemon again after the switch back. Its script and log are beside A's daemon, not in the data home the switches move.
 * Before the switch the check is quiet; each phase's `go` file makes it fire for one new item.
 */
interface HostSwapCheck { id: string; taskId: string; homeId?: string; homeScript?: string; script: string; goSwitched: string; goBack: string; log: string }

async function localCheckBeforeSwitch(c: Checks, w: RemoteWorld, A: Machine): Promise<HostSwapCheck | null> {
  const what = `main: before the switch, ${A.id} (the leader) sets a check on its own daemon (stored local)`
  try {
    const dir = w.daemons.a.dir
    const goSwitched = path.join(dir, 'check-host-swap-go-switched')
    const goBack = path.join(dir, 'check-host-swap-go-back')
    const log = path.join(dir, 'check-host-swap-runs.log')
    const script = path.join(dir, 'check-host-swap.sh')
    await write(script, [
      '#!/bin/sh',
      `echo "$WALNUT_DAEMON_DIR $(date +%s)" >> '${log}'`,
      'items=""',
      `if [ -e '${goSwitched}' ]; then items='{"id":"swap-1","title":"after the switch"}'; fi`,
      `if [ -e '${goBack}' ]; then items="\${items:+$items,}{\\"id\\":\\"swap-2\\",\\"title\\":\\"after the switch back\\"}"; fi`,
      'if [ -n "$items" ]; then printf \'%s\\n\' "{\\"fire\\":true,\\"items\\":[$items]}"; else printf \'%s\\n\' \'{"fire":false}\'; fi',
      '',
    ].join('\n'))
    const task = await w.api(A, 'POST', '/api/tasks', { title: 'Check host swap target', project: 'Rehearsal check host swap' })
    const taskId = task.json?.task?.id as string | undefined
    if (!taskId) { c.add(what, false, `the task was not made: ${task.status}`); return null }
    const made = await w.api(A, 'POST', '/api/v1/routines/trigger', {
      name: 'Check host swap', session: taskId, every: '10s', prompt: 'Read the item.', description: 'Rehearsal: a check the leader runs on its own daemon follows the switch.', run: `sh '${script}'`,
    })
    const job = made.json?.job as { id?: string; check?: { host?: string } } | undefined
    const stored = job?.check?.host
    c.add(what, made.status < 300 && !!job?.id && (!stored || stored === '__local__'), made.status < 300 ? `job ${job?.id}; stored on ${stored ?? '(local)'}` : `${made.status} ${JSON.stringify(made.json).slice(0, 200)}`)
    // A second check, its script in A's data home: it follows the leader (stays local, its path is the new home's), never the old machine.
    const homeScript = path.join(A.home, 'check-in-data-home.sh')
    await write(homeScript, '#!/bin/sh\nprintf \'%s\\n\' \'{"fire":false}\'\n')
    const inHome = await w.api(A, 'POST', '/api/v1/routines/trigger', {
      name: 'Check in data home', session: taskId, every: '10s', prompt: 'Read the item.', description: 'Rehearsal: a check whose script is in the data home follows the leader.', run: `sh '${homeScript}'`,
    })
    const homeJob = inHome.json?.job as { id?: string } | undefined
    c.add(`main: before the switch, ${A.id} sets a check whose script is in its data home`, inHome.status < 300 && !!homeJob?.id, inHome.status < 300 ? `job ${homeJob?.id}` : `${inHome.status} ${JSON.stringify(inHome.json).slice(0, 200)}`)
    return job?.id ? { id: job.id, taskId, script, goSwitched, goBack, log, ...(homeJob?.id ? { homeId: homeJob.id, homeScript } : {}) } : null
  } catch (err) {
    c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
    return null
  }
}

/** One phase of the check: it is stored on `host`, fires for the phase's new item, and every run since was by A's daemon (B's ran none). */
async function checkRunsOn(c: Checks, w: RemoteWorld, leader: Machine, A: Machine, B: Machine, kept: HostSwapCheck | null, phase: { label: string; go: string; host: string }): Promise<void> {
  const what = `${phase.label}: the check is stored on ${phase.host === '__local__' ? 'the leader\'s own daemon (local)' : `host ${phase.host}`}, fires on ${A.id}'s daemon, and ${B.id}'s daemon does not run it`
  if (!kept) { c.add(what, false, 'the check was not made before the switch'); return }
  try {
    const job = async () => ((await w.api(leader, 'GET', `/api/routines/${kept.id}`).catch(() => null))?.json as { job?: { state?: { fireCount?: number }; check?: { host?: string } } } | null)?.job
    const before = (await job())?.state?.fireCount ?? 0
    const lines = async () => ((await text(kept.log)) ?? '').split('\n').filter(Boolean)
    const seenBefore = (await lines()).length
    await write(phase.go, 'go\n')
    const fired = await waitFor(`the check to fire (${phase.label})`, async () => (((await job())?.state?.fireCount ?? 0) > before ? true : null), 150_000, 2_000).then(() => true).catch(() => false)
    const runs = (await lines()).slice(seenBefore).map((l) => l.split(' ')[0] ?? '')
    const byA = runs.filter((d) => d === w.daemons.a.dir).length
    const byB = runs.filter((d) => d === w.daemons.b.dir).length
    const stored = (await job())?.check?.host ?? '__local__'
    if (kept.homeId && phase.host !== '__local__') await checkHomeCheckFollowed(c, w, leader, kept, phase.label)
    const hostOk = phase.host === '__local__' ? (stored === '__local__' || stored === '') : stored === phase.host
    // The script runs on A's daemon in both phases: on the old leader's row after the switch, on its own daemon after the switch back.
    c.add(what, fired && hostOk && byA > 0 && byB === 0, `${fired ? 'fired' : 'never fired in 150 s'}; stored on ${stored}; ${runs.length} run(s) since: ${byA} by A's daemon, ${byB} by B's`)
  } catch (err) {
    c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
  }
}

/** The check, its task and its files go at the end of the scenario, as the legacy trigger does, and nothing of it is left to fire. */
async function removeHostSwapCheck(c: Checks, w: RemoteWorld, leader: Machine, kept: HostSwapCheck | null): Promise<void> {
  if (!kept) return
  const what = 'main: the check that followed the switch, its task and its go and script files are removed at the end'
  try {
    const gone = await w.api(leader, 'DELETE', `/api/routines/${kept.id}`).catch(() => null)
    if (kept.homeId) await w.api(leader, 'DELETE', `/api/routines/${kept.homeId}`).catch(() => null)
    // force: the check fired, so the task holds the session it started.
    const task = await w.api(leader, 'DELETE', `/api/tasks/${kept.taskId}?force=true`).catch(() => null)
    for (const f of [kept.goSwitched, kept.goBack, kept.script, kept.log]) await fs.promises.rm(f, { force: true })
    const still = (await w.api(leader, 'GET', `/api/routines/${kept.id}`).catch(() => null))?.status
    c.add(what, (gone?.status ?? 500) < 300 && (task?.status ?? 500) < 300 && still === 404 && !fs.existsSync(kept.goSwitched) && !fs.existsSync(kept.script), `routine delete ${gone?.status}, task delete ${task?.status}, routine read after: ${still}`)
  } catch (err) {
    c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
  }
}

/** The check whose script is in the data home stays local on the new leader and runs the script at the new home's path. */
async function checkHomeCheckFollowed(c: Checks, w: RemoteWorld, leader: Machine, kept: HostSwapCheck, label: string): Promise<void> {
  const what = `${label}: the check whose script was in the data home is local on ${leader.id} and runs the script at the new home's path`
  try {
    const job = ((await w.api(leader, 'GET', `/api/routines/${kept.homeId}`).catch(() => null))?.json as { job?: { check?: { host?: string; run?: string } } } | null)?.job
    const host = job?.check?.host ?? '__local__'
    const run = job?.check?.run ?? ''
    c.add(what, host === '__local__' && run.includes(path.join(leader.home, 'check-in-data-home.sh')) && !run.includes(kept.homeScript ?? '?'), `stored on ${host}; run ${run.slice(0, 200)}`)
  } catch (err) {
    c.add(what, false, err instanceof Error ? err.message.slice(0, 200) : String(err))
  }
}
