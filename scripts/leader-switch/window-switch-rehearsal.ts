/**
 * A leader switch started from Settings > Remote Hosts (routes/leader-hosts-switch.ts, core/leader/switch/window-switch.ts)
 * with real servers, on the leader of the moment about the other machine, in the world where the way back is there
 * (the readiness check says ready):
 *
 *   1. the door: a session on the leader and a caller off it are refused (403), and no switch begins;
 *   2. a start, then Request cancellation: the window's job runs on the server's env cleaned (side.ts cleanStartEnv:
 *      every key it has is the clean start's or the machine's; no session identity), its begin is labelled `window`,
 *      and the cancel rolls it back with the leader leading on; with a browser, once more by clicks;
 *   3. a start that goes through, a switch command started beside it starting no second switch: the other machine
 *      leads, the begin labelled `window`; the roles turn round.
 *
 * With LEADER_HOSTS_BROWSER=<dir> the cancel is made once more, and the switch that goes through, by clicks in a browser
 * at the Mac app's window size (window-switch-browser.ts, its first engine), recorded into <dir>/<label>/.
 */
import fs from 'node:fs'
import { cleanStartEnv } from '../../src/core/leader/switch/side.js'
import { switchLockFile } from '../../src/core/leader/switch/records.js'
import type { SwitchState } from '../../src/core/leader/switch/flow.js'
import { NOT_CAUGHT_UP } from './rehearsal.js'
import type { HostsViewKit } from './hosts-view-rehearsal.js'
import type { Machine } from './world.js'

export interface WindowSwitchKit extends HostsViewKit {
  /** The live server on a machine's home that may lead, its pid there. */
  serverPid(m: Machine): Promise<number | null>
  /** A process's environment on its machine. */
  envOfPid(m: Machine, pid: number): Promise<Record<string, string> | null>
  alive(m: Machine, pid: number): Promise<boolean>
  /** Writes the next switch carries, then the standby caught up (each switch waits for its standby first). */
  caughtUp(label: string): Promise<void>
  /** `walnut leader switch --to <other>` on the leader, as a person types it. */
  switchCmd(args: string[]): Promise<{ code: number | null; out: string }>
  oneLeader(label: string, m: Machine): Promise<boolean>
  /** After a switch that went through: the roles turn round. */
  switched(): void
}

const ELSEWHERE = { 'x-walnut-origin': 'remote-http' }
const SESSION = { 'x-walnut-caller-sid': 'rehearsal-session' }
/** The session identity an agent's shell carries (remote-rehearsal.ts JOB_SESSION_ENV): never in a job a server starts. */
const IDENTITY = ['WALNUT_SESSION_ID', 'WALNUT_TASK_DIR', 'CLAUDECODE']

/** The pid the switch job's lock names on a machine's home, while it lives there. */
async function lockPid(k: WindowSwitchKit, m: Machine): Promise<number | null> {
  try {
    const pid = Number(JSON.parse(fs.readFileSync(switchLockFile(m.home), 'utf8')).pid)
    return pid > 1 && await k.alive(m, pid) ? pid : null
  } catch { return null }
}

/** A readiness check of the other machine's row, to its end: the start's gate reads it (ready, from the last 10 minutes). */
async function freshCheck(k: WindowSwitchKit, label: string): Promise<string | undefined> {
  const start = await k.api(k.leader, 'POST', '/api/leader-hosts/check', { host: k.otherHost })
  const id = start.json?.check?.id as string | undefined
  const ch = await k.waitFor(`${label}: the readiness check to finish`, async () => {
    const g = await k.api(k.leader, 'GET', '/api/leader-hosts/check')
    return g.json?.check?.id === id && g.json.check.finishedAt ? g.json.check : null
  }, 300_000, 1_000).catch(() => null) as { verdict?: string; rows?: Array<{ key: string; state: string; why?: string }> } | null
  k.log(`${label}: readiness check ${start.status} ${ch?.verdict}: ${JSON.stringify(ch?.rows?.filter((r) => r.state !== 'ready') ?? start.json)}`)
  return ch?.verdict
}

async function stateOf(k: WindowSwitchKit, home: string, id: string): Promise<SwitchState | null> {
  const s = await k.switchState(home) as SwitchState | null
  return s?.id === id ? s : null
}

/** The window's job on the leader: its env against the server's as the clean start makes it, and the machine's own. */
async function jobEnvCheck(k: WindowSwitchKit, label: string, jobPid: number): Promise<void> {
  const L = k.leader
  const [jobEnv, serverEnv] = await Promise.all([k.envOfPid(L, jobPid), k.serverPid(L).then((p) => (p ? k.envOfPid(L, p) : null))])
  const allowed = new Set([...Object.keys(cleanStartEnv(serverEnv ?? {})), ...Object.keys(L.env ?? {})])
  const extra = jobEnv ? Object.keys(jobEnv).filter((x) => !allowed.has(x)) : []
  const dropped = serverEnv && jobEnv ? Object.keys(serverEnv).filter((x) => !(x in jobEnv)) : []
  const identity = jobEnv ? IDENTITY.filter((x) => x in jobEnv) : []
  k.c.add(`${label}: the job the window started runs on the server's env cleaned (each key the clean start's or the machine's, no session identity, the server's own left behind)`,
    !!jobEnv && !!serverEnv && extra.length === 0 && identity.length === 0 && dropped.length > 0,
    `job ${jobPid}: ${jobEnv ? Object.keys(jobEnv).length : 'no'} keys; beyond the clean start and the machine's: [${extra.join(', ')}]; identity: [${identity.join(', ')}]; the server's left behind: ${dropped.length} (${dropped.slice(0, 6).join(', ')})`)
}

export async function windowSwitch(k: WindowSwitchKit, label: string): Promise<void> {
  const { c, leader: L, other: O } = k
  const host = k.otherHost
  // 1. The door.
  const before = (await k.switchState(L.home))?.id ?? null
  const asSession = await k.api(L, 'POST', '/api/leader-hosts/switch', { host }, undefined, SESSION)
  const asPhone = await k.api(L, 'POST', '/api/leader-hosts/switch', { host }, undefined, ELSEWHERE)
  c.add(`${label}: a session on ${L.id} and a caller off it may not start a switch (403 each), and none begins`,
    asSession.status === 403 && asSession.json?.code === 'person_at_this_machine' && asPhone.status === 403 && asPhone.json?.code === 'not_on_this_machine'
      && ((await k.switchState(L.home))?.id ?? null) === before && !(await lockPid(k, L)),
    `session ${asSession.status} ${asSession.json?.code}; phone ${asPhone.status} ${asPhone.json?.code}`)

  const browserOut = process.env.LEADER_HOSTS_BROWSER
  const walk = browserOut ? await import('./window-switch-browser.js') : null
  const url = (m: Machine) => `http://127.0.0.1:${m.port}/`

  // 2. Start, then Request cancellation.
  await k.caughtUp(`${label} cancel`)
  const v1 = await freshCheck(k, `${label} (cancel)`)
  if (!c.add(`${label}: the readiness check before the start says ready`, v1 === 'ready', `verdict ${v1}`)) return
  // By the routes: its env, then the cancel as soon as its record is written (from its handover on a cancel can roll it
  // back; the record is first written there). A preflight that finds the standby fallen behind again refuses it, as
  // the page then says: the rehearsal waits for the standby and starts again (twice at most), never the window.
  let id1 = ''
  let atCancel: SwitchState | null = null
  for (let attempt = 1; ; attempt++) {
    const r = await k.api(L, 'POST', '/api/leader-hosts/switch', { host })
    if (!c.add(`${label}: the window's start is taken (202, its switch id)${attempt > 1 ? `, try ${attempt}` : ''}`, r.status === 202 && typeof r.json?.switchId === 'string', JSON.stringify(r.json))) return
    id1 = r.json.switchId as string
    const pid = await k.waitFor(`${label}: the window's job to hold its lock`, () => lockPid(k, L), 60_000, 50).catch(() => null)
    const recorded = k.waitFor<{ st: SwitchState } | { refused: string }>(`${label}: the window's switch to write its record, or its job to refuse`, async () => {
      const st = await stateOf(k, L.home, id1)
      if (st) return { st }
      const sw = (await k.api(L, 'GET', '/api/leader-hosts')).json?.switch
      return sw?.id === id1 && typeof sw.refused === 'string' ? { refused: sw.refused as string } : null
    }, 120_000, 50).catch(() => null)
    if (pid && attempt === 1) await jobEnvCheck(k, label, pid)
    else if (!pid && attempt === 1) c.add(`${label}: the job the window started runs on the server's env cleaned`, false, 'its lock was never held')
    const got = await recorded
    if (got && 'refused' in got && NOT_CAUGHT_UP.test(got.refused) && attempt < 3) {
      k.log(`${label}: the window's switch was refused (${got.refused}); the page says so: waiting for the standby, then again`)
      await k.caughtUp(`${label} cancel again ${attempt}`)
      if (await freshCheck(k, `${label} (cancel, again)`) !== 'ready') return void c.add(`${label}: the readiness check before the start again says ready`, false)
      continue
    }
    atCancel = got && 'st' in got ? got.st : null
    if (!atCancel) return void c.add(`${label}: the window's switch writes its record`, false, JSON.stringify(got))
    break
  }
  const cancel = await k.api(L, 'POST', '/api/leader-hosts/switch/cancel', {})
  c.add(`${label}: Request cancellation is taken (202) while the record reads cancellable`, cancel.status === 202, `at step ${atCancel?.step}: ${cancel.status} ${JSON.stringify(cancel.json)}`)
  const rolledBack = (id: string) => k.waitFor(`${label}: the window's switch to end`, async () => {
    const s = await stateOf(k, L.home, id)
    return s && (s.step === 'rolled-back' || s.step === 'done') ? s : null
  }, 300_000, 500).catch(() => null)
  const ended = await rolledBack(id1)
  c.add(`${label}: Request cancellation rolls the window's switch back (cancelled by hand), its begin labelled window`,
    ended?.step === 'rolled-back' && ended.rollbackWhy === 'cancelled by hand' && ended.startedBy?.via === 'window',
    JSON.stringify({ step: ended?.step, why: ended?.rollbackWhy, startedBy: ended?.startedBy, last: ended?.log.at(-1) }))
  // A cancel that came after the commit: the switch went through; the rest runs on the new leader.
  if (ended?.step === 'done') { if (await k.oneLeader(`${label} (went through)`, O)) k.switched(); return }
  await k.oneLeader(`${label} cancel`, L)
  const seen = (await k.api(L, 'GET', '/api/leader-hosts')).json?.switch
  c.add(`${label}: the page reads it rolled back by hand, and offers a start again`,
    seen?.id === id1 && seen?.step === 'rolled-back' && seen?.rollbackWhy === 'cancelled by hand' && !seen?.running,
    JSON.stringify(seen).slice(0, 400))

  // 2b. Started by clicks (Switch to..., the confirm), the cancel asked through its route as soon as the record is
  // written, the window reading Cancelled.
  if (walk) {
    await k.caughtUp(`${label} cancel by clicks`)
    let asked: Promise<unknown> = Promise.resolve()
    const onStarted = (sid: string) => {
      asked = (async () => {
        const st = await k.waitFor(`${label}: the clicked switch to write its record`, () => stateOf(k, L.home, sid), 120_000, 50).catch(() => null)
        const r = st ? await k.api(L, 'POST', '/api/leader-hosts/switch/cancel', {}) : null
        c.add(`${label}: the cancel of the clicked switch is taken (202) at its handover`, r?.status === 202, `at ${st?.step}: ${r?.status} ${JSON.stringify(r?.json)}`)
      })()
    }
    const id = await walk.cancelByClicks({ c, url: url(L), out: browserOut!, label, otherHost: host, log: k.log, onStarted })
    await asked
    const e = id ? await rolledBack(id) : null
    if (e) k.log(`${label}: the switch cancelled by clicks, its record: ${JSON.stringify(e.log)}`)
    c.add(`${label}: by clicks too, Request cancellation rolls it back (cancelled by hand)`, e?.step === 'rolled-back' && e.rollbackWhy === 'cancelled by hand' && e.startedBy?.via === 'window',
      JSON.stringify({ id, step: e?.step, why: e?.rollbackWhy }))
    if (e?.step === 'done') { if (await k.oneLeader(`${label} (went through)`, O)) k.switched(); return }
    await k.oneLeader(`${label} cancel by clicks`, L)
  }

  // 3. A start that goes through.
  await k.caughtUp(`${label} through`)
  const v2 = await freshCheck(k, `${label} (through)`)
  if (!c.add(`${label}: the readiness check before the second start says ready`, v2 === 'ready', `verdict ${v2}`)) return
  let id2: string | null = null
  // The switch command beside it, once the window's switch has its record: it must start no second switch (its own
  // job's lock refuses it, or it refuses the switch under way). After the commit a second switch could not lead anyway.
  let beside: Promise<{ code: number | null; out: string } | null> = Promise.resolve(null)
  const onStarted = (id: string) => {
    beside = (async () => {
      const st = await k.waitFor(`${label}: the second switch to write its record`, () => stateOf(k, L.home, id), 120_000, 50).catch(() => null)
      return st ? k.switchCmd(['--to', O.id]) : null
    })()
  }
  if (walk) {
    id2 = await walk.switchByClicks({ c, url: url(L), out: browserOut!, label, otherHost: host, log: k.log, onStarted })
  } else {
    const r = await k.api(L, 'POST', '/api/leader-hosts/switch', { host })
    if (!c.add(`${label}: the second start is taken (202)`, r.status === 202, JSON.stringify(r.json))) return
    id2 = r.json.switchId
    onStarted(id2!)
  }
  const done = id2 ? await k.waitFor(`${label}: the window's switch to end`, async () => {
    const s = await stateOf(k, L.home, id2!)
    return s && (s.step === 'done' || s.step === 'rolled-back') ? s : null
  }, 600_000, 1_000).catch(() => null) : null
  const tried = await beside
  if (tried) k.log(`${label}: the switch command beside the window's switch (exit ${tried.code}):\n${tried.out}`)
  const after = (await k.switchState(L.home))?.id ?? null
  c.add(`${label}: a switch command started beside the window's starts no second switch (refused by its lock, or the switch under way)`,
    !!tried && after === id2,
    tried ? `exit ${tried.code}; the home's switch ${after}; its last lines: ${tried.out.trim().split('\n').slice(-3).join(' | ')}` : 'not run')
  const through = c.add(`${label}: the switch started from the window goes through to ${O.id}, its begin labelled window`,
    done?.step === 'done' && done.startedBy?.via === 'window', JSON.stringify({ step: done?.step, why: done?.rollbackWhy, startedBy: done?.startedBy, last: done?.log.at(-1) }))
  if (!through || !await k.oneLeader(`${label} through`, O)) return
  if (walk) await walk.newLeaderPage({ c, url: url(O), out: browserOut!, label, otherHost: host, log: k.log })
  k.switched()
}
