/**
 * A switch that stopped after the old leader's server stopped for it, recovered from the old home's standby page
 * (core/leader/switch/standby-switch.ts, standby-page.ts), with real servers, on the leader of the moment:
 *
 *   1. before the commit: the readiness check says ready (the verdict the server keeps for a resume), the switch
 *      command's target job dies after its promotion and its source job in the wait for the commit (kill points
 *      `after-promote,in-wait-target`). The standby page reads "stopped at step 4 of 5, not committed" with Recheck and
 *      resume and no cancel; a session, a caller off the machine and a cancel are refused, nothing runs. The person's
 *      key starts `walnut leader switch --resume` there on a clean start's env (its env and its job's checked: no
 *      session identity), the target is resumed on its own machine as a person would, and the switch goes through;
 *   2. after the commit: the next switch's source job dies once it saw the commit (`after-commit-seen`): the standby
 *      page reads it accepted, only "Finish the switch"; a cancel is refused; the key finishes it.
 *
 * In 1, the standby is stopped while its command runs: the command and its job run on (their own process group).
 * The kit's leader and other follow the roles as they turn (its getters). The env checks run on the first key only:
 * the second's job ends within a second of its start (it only hands off), the same code path.
 *
 * With LEADER_HOSTS_BROWSER=<dir> each key is pressed by a click in a browser at the Mac app's window size, recorded
 * into <dir>/<label>/ (standby-recovery-browser.ts, its first engine).
 */
import { cleanStartEnv } from '../../src/core/leader/switch/side.js'
import type { SwitchState, TargetState } from '../../src/core/leader/switch/flow.js'
import type { WindowSwitchKit } from './window-switch-rehearsal.js'
import type { Machine } from './world.js'

export interface StandbyRecoveryKit extends WindowSwitchKit {
  /** The switch command on the leader with more env (its kill points). */
  switchCmdWith(args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string; state: SwitchState | null }>
  /** A target job that died on its machine, or null within `ms`. */
  deadTarget(ms: number): Promise<SwitchState | null>
  /** The target job resumed on its own machine, as a person there runs it. */
  resumeTarget(m: Machine, st: SwitchState): Promise<{ code: number | null; out: string }>
  targetDone(st: SwitchState | null): Promise<TargetState | null>
  /** The standby of a machine's handed-over home: its pid, and a planned stop of it (as a service's standby ends when its mode moves). */
  standbyPid(m: Machine): Promise<number | null>
  stopStandby(m: Machine): Promise<void>
}

const SESSION = { 'x-walnut-caller-sid': 'rehearsal-session' }
const ELSEWHERE = { 'x-walnut-origin': 'remote-http' }
/** The session identity an agent's shell carries (remote-rehearsal.ts JOB_SESSION_ENV): never in what a standby starts. */
const IDENTITY = ['WALNUT_SESSION_ID', 'WALNUT_TASK_DIR', 'CLAUDECODE']

interface Recovery { phase: string; keys: string[]; title: string; switchId: string; command: string | null }

async function standbyRecovery(k: StandbyRecoveryKit, m: Machine): Promise<{ pid: number | null; recovery: Recovery | null } | null> {
  const r = await k.api(m, 'GET', '/api/leader/status').catch(() => null)
  return r?.json?.standby === true ? { pid: typeof r.json.pid === 'number' ? r.json.pid : null, recovery: (r.json.recovery ?? null) as Recovery | null } : null
}

/** What the standby started for the person, and the job it started: each key the clean start's or the machine's, no session identity. */
async function startedEnvCheck(k: StandbyRecoveryKit, label: string, m: Machine, standbyPid: number | null, cmdPid: number | null): Promise<void> {
  const [standbyEnv, cmdEnv] = await Promise.all([standbyPid ? k.envOfPid(m, standbyPid) : null, cmdPid ? k.envOfPid(m, cmdPid) : null])
  const allowed = new Set([...Object.keys(cleanStartEnv(standbyEnv ?? {})), 'OPEN_WALNUT_HOME'])
  const extra = cmdEnv ? Object.keys(cmdEnv).filter((x) => !allowed.has(x)) : []
  const identity = cmdEnv ? IDENTITY.filter((x) => x in cmdEnv) : []
  k.c.add(`${label}: the command the standby started runs on its env cleaned (each key the clean start's or its home, no session identity)`,
    !!standbyEnv && !!cmdEnv && extra.length === 0 && identity.length === 0,
    `command ${cmdPid}: ${cmdEnv ? Object.keys(cmdEnv).length : 'no'} keys; beyond the clean start: [${extra.join(', ')}]; identity: [${identity.join(', ')}]`)
  const jobPid = await k.waitFor(`${label}: the resumed job to hold its lock`, () => lockPidOf(k, m), 60_000, 100).catch(() => null)
  const jobEnv = jobPid ? await k.envOfPid(m, jobPid) : null
  const jobAllowed = new Set([...allowed, ...Object.keys(m.env ?? {})])
  const jobExtra = jobEnv ? Object.keys(jobEnv).filter((x) => !jobAllowed.has(x)) : []
  const jobIdentity = jobEnv ? IDENTITY.filter((x) => x in jobEnv) : []
  k.c.add(`${label}: the job that command started runs on the clean start's env and the machine's, no session identity`,
    !!jobEnv && jobExtra.length === 0 && jobIdentity.length === 0,
    `job ${jobPid}: beyond the clean start and the machine's: [${jobExtra.join(', ')}]; identity: [${jobIdentity.join(', ')}]`)
}

/** The pid the switch job's lock names on a machine's home, while it lives. */
async function lockPidOf(k: StandbyRecoveryKit, m: Machine): Promise<number | null> {
  const { readJobLock, switchLockFile } = await import('../../src/core/leader/switch/records.js')
  const pid = readJobLock(switchLockFile(m.home))?.pid ?? null
  return pid && await k.alive(m, pid) ? pid : null
}

/** A readiness check of the other machine's row, to its end: the server keeps its verdict for the standby's gate. */
async function freshCheck(k: StandbyRecoveryKit, label: string): Promise<string | undefined> {
  const start = await k.api(k.leader, 'POST', '/api/leader-hosts/check', { host: k.otherHost })
  const id = start.json?.check?.id as string | undefined
  const ch = await k.waitFor(`${label}: the readiness check to finish`, async () => {
    const g = await k.api(k.leader, 'GET', '/api/leader-hosts/check')
    return g.json?.check?.id === id && g.json.check.finishedAt ? g.json.check : null
  }, 300_000, 1_000).catch(() => null) as { verdict?: string } | null
  return ch?.verdict
}

/** The refusals before a key: a session, a caller off the machine, a cancel the view does not offer. Nothing runs. */
async function refusals(k: StandbyRecoveryKit, label: string, m: Machine, cancelCode: string): Promise<void> {
  const asSession = await k.api(m, 'POST', '/api/leader-hosts/switch/resume', {}, undefined, SESSION)
  const asPhone = await k.api(m, 'POST', '/api/leader-hosts/switch/resume', {}, undefined, ELSEWHERE)
  const cancel = await k.api(m, 'POST', '/api/leader-hosts/switch/cancel', {})
  const after = await standbyRecovery(k, m)
  k.c.add(`${label}: a session and a caller off ${m.id} may not press a key (403 each), the cancel is refused (${cancelCode}), and nothing runs`,
    asSession.status === 403 && asSession.json?.code === 'person_at_this_machine' && asPhone.status === 403 && asPhone.json?.code === 'person_at_this_machine'
      && cancel.status === 409 && cancel.json?.code === cancelCode && !(await lockPidOf(k, m)) && after?.recovery?.phase !== 'asked',
    `session ${asSession.status} ${asSession.json?.code}; phone ${asPhone.status} ${asPhone.json?.code}; cancel ${cancel.status} ${cancel.json?.code}: ${cancel.json?.error}`)
}

/** The key, by a click (with a browser) or its route; then what happens beside it (`then`, given the command's pid). */
async function press(k: StandbyRecoveryKit, label: string, m: Machine, key: 'Recheck and resume' | 'Finish the switch', title: RegExp, then: (pid: number | null) => Promise<void>): Promise<void> {
  const out = process.env.LEADER_HOSTS_BROWSER
  if (out) {
    const walk = await import('./standby-recovery-browser.js')
    let beside: Promise<void> = Promise.resolve()
    await walk.standbyKeyByClicks({ c: k.c, url: `http://127.0.0.1:${m.port}/`, out, label, key, title, log: k.log, onPressed: async (pid) => { beside = then(pid) } })
    await beside
    return
  }
  const r = await k.api(m, 'POST', '/api/leader-hosts/switch/resume', {})
  k.c.add(`${label}: "${key}" is taken (202, the command's pid)`, r.status === 202 && r.json?.started === true, JSON.stringify(r.json))
  await then(typeof r.json?.pid === 'number' ? r.json.pid : null)
}

export async function standbyRecoveryScenario(k: StandbyRecoveryKit, label: string): Promise<void> {
  const L = k.leader
  const O = k.other
  // 1. Stopped before the commit.
  await k.caughtUp(`${label} before the commit`)
  const verdict = await freshCheck(k, `${label} (before the commit)`)
  if (!k.c.add(`${label}: the readiness check before the switch says ready (kept for the standby's gate)`, verdict === 'ready', `verdict ${verdict}`)) return
  const first = await k.switchCmdWith(['--to', O.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-promote,in-wait-target' })
  k.log(`${label}: the switch, its jobs killed:\n${first.out}`)
  if (!k.c.add(`${label}: the source job died waiting for the commit (exit 4), its server stopped for the switch`, first.code === 4 && /died at step wait-target/.test(first.out), `exit ${first.code}: ${first.out.trim().split('\n').at(-1)}`)) return
  const dead = await k.deadTarget(120_000)
  k.c.add(`${label}: the target job died after its promotion (no commit)`, !!dead, dead ? `switch ${dead.id}` : 'not seen')
  const seen = await k.waitFor(`${label}: the standby to read the stopped switch`, async () => {
    const r = await standbyRecovery(k, L)
    return r?.recovery && r.recovery.phase !== 'asked' && r.recovery.phase !== 'running' ? r : null
  }, 120_000, 500).catch(() => null)
  const rec = seen?.recovery
  if (!k.c.add(`${label}: the standby page reads it stopped at step 4 of 5, not committed: Recheck and resume, no cancel`,
    rec?.phase === 'stopped' && rec.switchId === first.state?.id && JSON.stringify(rec.keys) === '["resume"]' && /stopped at step 4 of 5/.test(rec.title),
    JSON.stringify(rec ?? null).slice(0, 400))) return
  await refusals(k, label, L, 'not_cancellable')
  await press(k, label, L, 'Recheck and resume', /^The switch to .+ stopped at step 4 of 5\.$/, async (cmdPid) => {
    await startedEnvCheck(k, label, L, seen!.pid, cmdPid)
    // The standby ends while its command runs (a service's standby ends so once its mode moves): the command and the
    // job it started run on, in their own process group; the hand-off starts the standby again.
    const sb = await k.standbyPid(L)
    await k.stopStandby(L)
    const sbAfter = await k.standbyPid(L)
    const cmdAlive = cmdPid ? await k.alive(L, cmdPid) : false
    const job = await lockPidOf(k, L)
    k.c.add(`${label}: the standby ended while its command ran: the command and its job run on`, !!sb && !sbAfter && cmdAlive && !!job,
      `standby ${sb} -> ${sbAfter}; command ${cmdPid} alive ${cmdAlive}; job ${job}`)
    // The target job, resumed on its machine as a person there would: the commit, then the hand-off here.
    const r = await k.resumeTarget(O, dead ?? first.state!)
    k.log(`${label}: the target resumed on ${O.id} (exit ${r.code}):\n${r.out}`)
  })
  const done = await k.waitFor(`${label}: the switch to end`, async () => {
    const s = await k.switchState(L.home) as SwitchState | null
    return s && s.id === first.state?.id && (s.step === 'done' || s.step === 'rolled-back') ? s : null
  }, 600_000, 1_000).catch(() => null)
  const t = await k.targetDone(done)
  if (!k.c.add(`${label}: resumed from the standby page, the switch goes through to ${O.id} (both jobs done, no roll back)`,
    done?.step === 'done' && t?.step === 'done' && !done.rollbackWhy, JSON.stringify({ source: done?.step, why: done?.rollbackWhy, target: t?.step, last: done?.log.at(-1) }))) return
  if (!await k.oneLeader(`${label} before the commit`, O)) return
  k.switched()

  // 2. Stopped after the commit, on the machine that leads now.
  const L2 = k.leader
  const O2 = k.other
  await k.caughtUp(`${label} after the commit`)
  const second = await k.switchCmdWith(['--to', O2.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-commit-seen' })
  k.log(`${label}: the switch back, its source job killed after the commit:\n${second.out}`)
  if (!k.c.add(`${label}: the next switch's source job died once it saw the commit (exit 4)`, second.code === 4 && /died at step wait-target/.test(second.out), `exit ${second.code}: ${second.out.trim().split('\n').at(-1)}`)) return
  const seen2 = await k.waitFor(`${label}: the standby to read the committed switch`, async () => {
    const r = await standbyRecovery(k, L2)
    return r?.recovery?.phase === 'stopped-committed' ? r : null
  }, 120_000, 500).catch(() => null)
  if (!k.c.add(`${label}: the standby page reads it accepted: only Finish the switch`, JSON.stringify(seen2?.recovery?.keys) === '["finish"]', JSON.stringify(seen2?.recovery ?? null).slice(0, 400))) return
  await refusals(k, `${label} after the commit`, L2, 'committed')
  await press(k, `${label}-finish`, L2, 'Finish the switch', /^The witnesses accepted .+, but the switch stopped at step 4 of 5\.$/, async () => {})
  const done2 = await k.waitFor(`${label}: the switch back to end`, async () => {
    const s = await k.switchState(L2.home) as SwitchState | null
    return s && s.id === second.state?.id && (s.step === 'done' || s.step === 'rolled-back') ? s : null
  }, 600_000, 1_000).catch(() => null)
  const t2 = await k.targetDone(done2)
  if (!k.c.add(`${label}: Finish the switch completes it on ${O2.id} (both jobs done)`, done2?.step === 'done' && t2?.step === 'done', JSON.stringify({ source: done2?.step, target: t2?.step, last: done2?.log.at(-1) }))) return
  if (await k.oneLeader(`${label} after the commit`, O2)) k.switched()
}
