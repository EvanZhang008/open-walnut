/**
 * Rehearsal (a)'s door-host scenario (`--remote --only door-host`; docs/reference/leader-switch.md "Daemon commands
 * through the door"), a world of its own (remote-world.ts WorldOptions.doorHost): H's daemon runs under a service
 * launcher (launcher-ops.ts), A's host-server manager sets H's follower up, and H is switched to its one Walnut service,
 * which holds H's runtime and dials A's door for hosts. With A's daemon link to H cut, an agent session's host_exec
 * from A reaches H's daemon only through that door: the experiment `door_daemon_calls` on, off, and during a handover.
 * Every check reads the machine that holds what it checks (machine-io.ts).
 */
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { SwitchState, TargetState } from '../../src/core/leader/switch/flow.js'
import { StandbyNotCaughtUp, serverLog, status, waitFor, type Checks } from './rehearsal.js'
import { makeRemoteWorld, type InProcessDaemonSetting, type RemoteWorld } from './remote-world.js'
import type { Machine } from './world.js'
import { ioAt } from './machine-io.js'

/** What the scenario takes from remote-rehearsal.ts over one world (its helpers, passed in: no import cycle). */
export interface DoorKit {
  /** The work dir is short enough for every machine's leader relay socket (a check of its own). */
  shortEnough(): boolean
  /** The boot every world takes, its checks named `<label>: boot: ...`: A leads. The roles a switch turns over, or null when a boot check failed. */
  boot(label: string): Promise<{ walnutId: string; roles: { leader: Machine; other: Machine } } | null>
  /** A session's turn on `m` (a task's first start, on `m`'s own daemon). */
  sessionTurn(m: Machine, o: { taskId: string; message: string; on: 'local' }): Promise<{ sid: string; ok: boolean; why?: string }>
  /** The mock CLI's answers in a session's history on `m`, counted by text. */
  answersOn(m: Machine, sid: string): Promise<Map<string, number>>
  /** Whether `m`'s server has each host's daemon connected. */
  hostsConnected(m: Machine, hosts: string[]): Promise<boolean>
  /** Write a few tasks on the leader and wait for a standby batch (the switch's preflight wants it caught up). */
  writeAndBatch(label: string): Promise<void>
  /** The switch from the leader to the other machine, with `env` on its command. */
  runSwitch(label: string, env: Record<string, string>): Promise<{ code: number | null; out: string }>
  /** `walnut leader switch --resume` on `m`, and the target job once it ended. */
  resume(m: Machine): Promise<{ code: number | null; state: SwitchState | null; target: TargetState | null }>
  /** Exactly one leader, `expected`, and never two at once. */
  oneLeader(label: string, expected: Machine): Promise<boolean>
  /** Afterwards every witness holds the leader's own record. */
  everyWitnessHoldsLeader(label: string, walnutId: string): Promise<void>
}

/**
 * The door world (remote-world.ts WorldOptions.doorHost, rehearsal (a) only): H's daemon runs under a service launcher,
 * A sets H's follower up (host-services.ts), and H is switched to its one Walnut service, which holds H's runtime and
 * dials A's door for hosts. Its own boot, then doorDaemonCalls, then the launcher stopped by the pids it recorded.
 */
export async function rehearseDoorHost(root: string, c: Checks, opts: { portA: number; portB: number; inProcessDaemon: InProcessDaemonSetting }, log: (s: string) => void, kitFor: (w: RemoteWorld) => DoorKit): Promise<void> {
  const label = 'door-host'
  let w: RemoteWorld
  try {
    w = await makeRemoteWorld(path.join(root, 'door'), { portA: opts.portA + 40, portB: opts.portB + 40, log, inProcessDaemon: opts.inProcessDaemon, doorHost: true })
  } catch (err) {
    c.add(`${label}: the world starts (H's daemon under a service launcher, every place of it in H's folder)`, false, err instanceof Error ? err.message : String(err))
    return
  }
  const door = w.doorHost!
  const k = kitFor(w)
  try {
    log(`--- ${label}: a world of its own`)
    if (!k.shortEnough()) return
    const booted = await k.boot(label)
    if (!booted) return
    await doorDaemonCalls(c, w, k, booted.roles, label).catch((err: unknown) => {
      if (err instanceof StandbyNotCaughtUp) c.add(`${label}: the standby caught up before its switch (no switch was tried)`, false, err.message)
      else c.add(`${label}: ran to its end`, false, err instanceof Error ? err.stack ?? err.message : String(err))
    })
    await k.everyWitnessHoldsLeader(label, booted.walnutId)
  } finally {
    // Before the world's own stop, whose sweep would end anything left by its HOME: the launcher ends only what it started.
    const end = await door.stop().catch((err: unknown) => ({ starts: [] as number[], left: [], why: err instanceof Error ? err.message : String(err) }))
    c.add(`${label}: H's launcher stopped by the pids it recorded, and nothing still runs under H's folder (${w.h.dir})`, !('why' in end) && end.starts.length > 0 && end.left.length === 0,
      `${'why' in end ? `${end.why}; ` : ''}its entries ${end.starts.join(', ') || 'none'}; left ${end.left.length ? end.left.slice(0, 4).map((p) => `${p.pid} ${p.cwd} ${p.args.slice(0, 80)}`).join(' | ') : 'none'}`)
    await w.stop().catch(() => {})
  }
}

/** One host_exec on `m` as an agent session calls it: POST /api/v1/hosts/:host/exec, the session in x-walnut-caller-sid (host-exec-v1.ts). */
async function hostExecAs(m: Machine, host: string, sid: string, body: Record<string, unknown>): Promise<{ status: number; json: any; ms: number }> {
  const t0 = Date.now()
  try {
    const res = await fetch(`http://127.0.0.1:${m.port}/api/v1/hosts/${encodeURIComponent(host)}/exec`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000),
    })
    return { status: res.status, json: await res.json().catch(() => null), ms: Date.now() - t0 }
  } catch (err) {
    return { status: 0, json: { error: err instanceof Error ? err.message : String(err) }, ms: Date.now() - t0 }
  }
}

/**
 * The runs a machine's daemon started whose command holds `words`: the start lines of its audit (host-exec-core.ts
 * `host-exec-audit.jsonl`), read there. A daemon keeps it in its dir's host-exec/; one started by a service launcher, in
 * its install root's (daemon-standalone.ts HOST_EXEC_DIR): the door world's H, both read.
 */
async function auditedRuns(w: RemoteWorld, m: Machine, words: string): Promise<Array<Record<string, unknown>>> {
  const dirs = m === w.h ? [w.daemons.h.dir, ...(w.doorHost ? [w.doorHost.installRoot] : [])] : [w.daemons[m === w.a ? 'a' : 'b'].dir]
  const lines: Array<Record<string, unknown>> = []
  for (const d of dirs) {
    const audit = path.join(d, 'host-exec', 'host-exec-audit.jsonl')
    for (const l of ((await ioAt(audit).op('text', audit)) ?? '').split('\n')) { try { lines.push(JSON.parse(l) as Record<string, unknown>) } catch { /* not a line */ } }
  }
  return lines.filter((l) => l.event === 'start' && typeof l.command === 'string' && l.command.includes(words))
}

/** What the host service's config copy (cache/replica/config.json, replication/kinds/config.ts) says of door_daemon_calls; `file` null: it has none. */
async function copySaysDoorCalls(dataDir: string): Promise<{ file: string | null; on: boolean }> {
  const file = path.join(dataDir, 'cache', 'replica', 'config.json')
  const t = await ioAt(file).op('text', file)
  return t === null ? { file: null, on: false } : { file, on: /"door_daemon_calls"\s*:\s*true/.test(t) }
}

/** The leader's host-server manager's view of `host`'s service (GET /api/replicas/status: its phase, its daemon's state), or null. */
export async function hostView(w: RemoteWorld, L: Machine, host: string): Promise<{ phase: string; daemonState: string | null } | null> {
  const r = await w.api(L, 'GET', '/api/replicas/status').catch(() => null)
  const v = ((r?.json?.hosts ?? []) as Array<{ hostKey?: string; phase?: string; daemonState?: string | null }>).find((x) => x.hostKey === host)
  return v ? { phase: String(v.phase), daemonState: v.daemonState ?? null } : null
}

/**
 * Whether host `O` dialed the leader's door (host-door.ts logs "a host dialed in" on the leader), and for a check's
 * detail: the leader's view of O's service (its host-server manager: a door credential is issued only to a host whose
 * service runs and names the door, leader-boot.ts lookIssue), the leader's door lines, and what O's service says of its
 * door and its session side (the only part of it that dials, host-boot.ts) in its log.
 */
export async function doorFacts(w: RemoteWorld, L: Machine, O: Machine, service: { dataDir: string; runDir: string }): Promise<{ dials: number; detail: string }> {
  const lines = await serverLog(L, /host door: a host dialed in/)
  const hostOf = (l: Record<string, unknown>) => l.host ?? (l.data as { host?: unknown } | undefined)?.host
  const dials = lines.filter((l) => hostOf(l) === O.id).length
  const v = await hostView(w, L, O.id)
  const doorLines = (await serverLog(L, /host door/)).map((l) => String(l.message ?? '')).filter((m) => !/a host dialed in/.test(m))
  const all = (await ioAt(service.runDir).op('serverLog', service.runDir).catch(() => [])) as Array<{ message?: unknown }>
  const own = all.map((l) => String(l.message ?? '')).filter((m) => /host door|host sessions|door daemon calls/.test(m))
  const copied = await copySaysDoorCalls(service.dataDir)
  return {
    dials,
    detail: `${L.id}'s log: ${dials} "a host dialed in" line(s) for ${O.id}, ${lines.length} for any host, its other door lines: ${[...new Set(doorLines)].slice(-3).join(' | ') || 'none'}; `
      + `${L.id}'s view of ${O.id}'s service: ${v ? `${v.phase} (its daemon says ${v.daemonState ?? 'nothing'})` : 'none'}; ${O.id}'s service log ${all.length} line(s), on its door or session side: `
      + `${[...new Set(own)].slice(-4).join(' | ') || 'none'}; its config copy ${copied.file ?? 'none'}`,
  }
}

/**
 * Daemon commands over a host's door (experiment `door_daemon_calls`, docs/reference/leader-switch.md "Daemon commands
 * through the door"), in the door world: H runs A's Walnut's one service under its launcher and dialed A's door, and
 * with A's daemon link to H cut (its proxy holding every connection silent) the door is the only way to H's daemon. The
 * call is an agent session's host_exec on the leader (a session on the leader's own daemon, so its first run makes the
 * own-host grant and asks no one), its cwd and the file it writes inside H's folder:
 *   1. the experiment on: it runs on H's daemon through the door (H's config copy says so too, or H has none and
 *      follows the leader's word in each call);
 *   2. off on the leader: the answer is the refusal the same call got before the experiment was ever on, the dial's
 *      refusal of a host with no daemon link (host_offline);
 *   3. while A hands over to B (the switch frozen right after its handover record): A is no longer the write-permit
 *      holder, so the door call is refused with nothing sent (not_permitted, no fall back to the daemon link), and
 *      nothing ran on H; then the switch resumes and completes.
 */
async function doorDaemonCalls(c: Checks, w: RemoteWorld, k: DoorKit, roles: { leader: Machine; other: Machine }, label: string): Promise<void> {
  const L = roles.leader
  const O = w.h
  const door = w.doorHost!
  // L's own host-server manager sets H's follower up (its view of H: running), as for any host it manages; then H to its
  // one Walnut service, as `walnut daemon update --serve` switches a host whose follower runs.
  const managed = await waitFor(`${L.id}'s manager to run ${O.id}'s follower`, async () => (await hostView(w, L, O.id))?.phase === 'running', 300_000, 2_000).then(() => true).catch(() => false)
  const viewBefore = await hostView(w, L, O.id)
  const served = managed ? await door.serve(300_000) : { ok: false, why: `${L.id}'s manager did not run ${O.id}'s follower` } as Awaited<ReturnType<typeof door.serve>>
  const inH = (p: string | undefined) => !!p && p.startsWith(`${O.dir}${path.sep}`)
  const daemonGone = served.before ? !(await ioAt(O.dir).op('alive', served.before)) : false
  if (!c.add(`${label}: ${L.id}'s host-server manager runs ${O.id}'s follower, ${O.id}'s daemon under a service launcher with its install root in ${O.id}'s folder; switched as \`walnut daemon update --serve\` does, its next entry is ${L.id}'s Walnut's one service there (daemon.pid names it, it listens on the follower's port)`,
    managed && served.ok && inH(door.installRoot) && inH(served.spec) && inH(served.dataDir) && inH(served.runDir) && daemonGone,
    `${L.id}'s view of ${O.id} ${JSON.stringify(viewBefore)}; ${served.ok ? '' : `${served.why}; `}install root ${door.installRoot}; spec ${served.spec ?? 'none'} (home ${served.home ?? '?'}, data dir ${served.dataDir ?? '?'}); daemon entry ${served.before ?? 'none'} ${daemonGone ? 'gone' : 'still running'}; `
      + `service entry ${served.pid ?? 'none'} listens on ${served.listens?.join(', ') || 'nothing'} (follower port ${served.port ?? '?'}); entries in ${door.log}`)) return
  const service = { dataDir: served.dataDir!, runDir: served.runDir! }
  const link = L === w.a ? w.links.aToH : w.links.bToH
  // The door itself: without a socket the host dialed, every call below would take link(host) whatever the
  // experiment says, and the checks would prove nothing about the door.
  const dialed = await waitFor(`${O.id}'s service to dial ${L.id}'s door`, async () => (await doorFacts(w, L, O, service)).dials > 0, 180_000, 2_000).then(() => true).catch(() => false)
  if (!c.add(`${label}: ${O.id}'s Walnut service dialed ${L.id}'s door (a door host: once the daemon link is cut, the only way a daemon command reaches ${O.id})`, dialed, (await doorFacts(w, L, O, service)).detail)) return
  const root = path.join(O.dir, 'door-calls')
  await w.io(O).op('mkdir', root)
  const task = await w.api(L, 'POST', '/api/tasks', { title: 'host_exec through a door', project: 'Rehearsal' })
  const caller = await k.sessionTurn(L, { taskId: task.json?.task?.id, message: 'ROUND door caller', on: 'local' })
  const answered = caller.ok && await waitFor('the door caller session to answer', async () => ((await k.answersOn(L, caller.sid)).get('echo: ROUND door caller') ?? 0) > 0, 120_000).then(() => true).catch(() => false)
  if (!c.add(`${label}: a session on ${L.id}'s own daemon to call host_exec from`, answered, caller.why ?? caller.sid)) return
  const connected = () => k.hostsConnected(L, [O.id])
  // The leader's daemon link to H down (its proxy closes it and holds every new one silent), and back.
  const cut = async () => { link.setMode('drop-hold'); return waitFor(`${L.id}'s daemon link to ${O.id} to drop`, async () => !(await connected()), 60_000, 250).then(() => true).catch(() => false) }
  const mend = async () => { link.setMode('pass'); return waitFor(`${L.id}'s daemon link to ${O.id} again`, connected, 180_000, 500).then(() => true).catch(() => false) }
  // The experiment on the leader as Settings writes it (PUT /api/config merges the flag; null removes it).
  const flag = async (m: Machine, on: boolean | null) => (await w.api(m, 'PUT', '/api/config', { experimental: { door_daemon_calls: on } }).catch(() => null))?.status ?? 0
  // H's word: its config copy's when it has one (it goes over the daemon link), else the leader's in each call (door-daemon.ts hostDoorDaemonFlag).
  const copyOn = () => waitFor(`${O.id}'s config copy, if it has one, to say door_daemon_calls`, async () => { const s = await copySaysDoorCalls(service.dataDir); return s.file === null || s.on }, 120_000, 1_000).then(() => true).catch(() => false)
  const hostWord = async () => { const s = await copySaysDoorCalls(service.dataDir); return s.file ? `its config copy ${s.file} says ${s.on}` : 'no config copy (it follows the leader\'s word in each call)' }
  /** One run: its cwd the folder in H's folder, the file it writes there; what came back, what ran where. */
  const run = async (tag: string) => {
    const nonce = `${tag}-${randomBytes(4).toString('hex')}`
    const marker = path.join(root, `ran-${nonce}`)
    const linkUp = await connected()
    const r = await hostExecAs(L, O.id, caller.sid, { command: `printf 'door call %s\\n' ${nonce}; pwd; printf ran > '${marker}'`, cwd: root, timeout_ms: 60_000 })
    return { nonce, marker, linkUp, linkUpAfter: await connected(), r, ran: await ioAt(marker).op('exists', marker), there: await auditedRuns(w, O, nonce), here: await auditedRuns(w, L, nonce) }
  }
  const answerOf = (r: { status: number; json: any }) => `${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`
  const sameAnswer = (p: { status: number; json: any }, q: { status: number; json: any }) => p.status === q.status && JSON.stringify(Object.keys(p.json ?? {}).sort()) === JSON.stringify(Object.keys(q.json ?? {}).sort()) && p.json?.code === q.json?.code && p.json?.error === q.json?.error
  // The dial's refusal before the door carried daemon commands (host-exec.ts dial at 49e2bf3f87^): no daemon link, nothing else tried.
  const legacy = (r: { status: number; json: any }) => r.status === 503 && r.json?.code === 'host_offline' && /^Walnut cannot reach .+ right now \(.+\)\.$/.test(String(r.json?.error ?? '')) && r.json?.nothingSent === undefined && r.json?.jobId === undefined
  try {
    // 0. The same call before the experiment was ever on: the answer today's code gives a host with no daemon link.
    const cut0 = await cut()
    const base = await run('before')
    const mend0 = await mend()
    // 1. On: the leader's config, then H's word.
    const set = await flag(L, true)
    const copied = await copyOn()
    const said = await hostWord()
    const cut1 = await cut()
    const on = await run('on')
    const job = on.there[0]
    const out = String(on.r.json?.output ?? '')
    const grants = ((await w.api(L, 'GET', '/api/v1/host-exec/grants').catch(() => null))?.json?.grants ?? []) as Array<{ id?: string; taskId?: string; host?: string; via?: string }>
    const grant = grants.find((g) => g.taskId === task.json?.task?.id && g.host === O.id)
    c.add(`${label}: with door_daemon_calls on and no daemon link from ${L.id} to ${O.id}, an agent session's host_exec from ${L.id} runs on ${O.id}'s daemon through its door, in ${O.id}'s folder, and the answer carries its output`,
      set === 200 && copied && cut0 && mend0 && cut1 && !on.linkUp && !on.linkUpAfter && on.r.status === 200 && on.r.json?.exitCode === 0 && out.includes(`door call ${on.nonce}`) && out.includes(root)
        && on.ran && on.there.length === 1 && job?.jobId === on.r.json?.jobId && on.here.length === 0 && grant?.via === 'own-host',
      `config ${set}; ${O.id}: ${said}; ${L.id}'s daemon link to ${O.id} up ${on.linkUp} before, ${on.linkUpAfter} after (its proxy holds every connection silent); ${O.id} dialed ${L.id}'s door ${(await doorFacts(w, L, O, service)).dials} time(s); `
        + `grant ${grant?.id ?? 'none'} via ${grant?.via ?? 'none'}; answer ${on.r.status} in ${on.r.ms} ms, exit ${on.r.json?.exitCode}, job ${on.r.json?.jobId}, output ${JSON.stringify(out.slice(0, 200))}; `
        + `${O.id}'s daemon ran ${on.there.length} such job (${job ? JSON.stringify({ jobId: job.jobId, daemonPid: job.daemonPid, cwd: job.cwd, caller: job.task, command: String(job.command).slice(0, 80) }) : 'none'}), ${L.id}'s daemon ${on.here.length}; the file it writes ${on.ran ? 'is' : 'is not'} there${on.r.status === 200 ? '' : `; ${answerOf(on.r)}`}`)
    // 2. Off on the leader (a copy on H would still say on: the link that would carry the change is down).
    const unset = await flag(L, false)
    const off = await run('off')
    c.add(`${label}: with door_daemon_calls off on ${L.id}, the same call is answered as before the experiment (${base.r.status} ${base.r.json?.code}: the dial's refusal of a host with no daemon link), and nothing ran on ${O.id}`,
      unset === 200 && legacy(base.r) && sameAnswer(off.r, base.r) && !off.linkUp && !base.linkUp && !off.ran && !base.ran && off.there.length === 0 && base.there.length === 0,
      `before the experiment: ${answerOf(base.r)} in ${base.r.ms} ms; off: ${answerOf(off.r)} in ${off.r.ms} ms; ${O.id}: ${await hostWord()}; ran on ${O.id}: ${base.there.length + off.there.length} job(s), files ${base.ran || off.ran ? 'written' : 'none'}`)
    // 3. The handover: on again, the link back for the switch, the switch frozen after its handover record.
    const reset = await flag(L, true)
    const mend1 = await mend()
    const copied3 = await copyOn()
    await k.writeAndBatch('door-handover')
    const first = await k.runSwitch(`${label}: frozen after the handover`, { WALNUT_LEADER_SWITCH_KILL_AT: 'after-handover' })
    if (first.code !== 4) {
      c.add(`${label}: a switch ${L.id} -> ${roles.other.id} stops right after its handover record`, false, `exit ${first.code}; ${first.out.trim().split('\n').slice(-2).join(' | ')}`)
      return
    }
    const standing = await status(w, L)
    const cut3 = await cut()
    const ho = await run('handover')
    const mend3 = await mend()
    const resumed = await k.resume(L)
    const done = resumed.state?.step === 'done' && resumed.target?.step === 'done'
    if (done) { roles.leader = roles.other; roles.other = L }
    c.add(`${label}: while ${L.id} hands over to ${done ? roles.leader.id : 'the other machine'} (the switch stopped right after its handover record), host_exec to ${O.id} through its door is refused with nothing sent (503 not_permitted), and ${O.id}'s daemon ran nothing`,
      reset === 200 && mend1 && copied3 && cut3 && !ho.linkUp && ho.r.status === 503 && ho.r.json?.code === 'not_permitted' && ho.r.json?.nothingSent === true
        && ho.r.json?.jobId === undefined && !ho.ran && ho.there.length === 0 && ho.here.length === 0,
      `${L.id} ${JSON.stringify(standing)}; ${L.id}'s daemon link to ${O.id} up ${ho.linkUp}; answer ${answerOf(ho.r)} in ${ho.r.ms} ms (before the experiment: ${answerOf(base.r)}); ran on ${O.id}: ${ho.there.length} job(s), the file ${ho.ran ? 'written' : 'not there'}; link back ${mend3}`)
    c.add(`${label}: the frozen switch resumes and completes`, done, `first exit ${first.code} (${/died at step (\S+)/.exec(first.out)?.[1] ?? 'no step'}); resume exit ${resumed.code}; source ${resumed.state?.step}; target ${resumed.target?.step}; ${(resumed.state?.rollbackWhy ?? resumed.target?.rollbackWhy)?.slice(0, 160) ?? ''}`)
    await k.oneLeader(label, roles.leader)
  } finally {
    link.setMode('pass')
    // The experiment as the run found it (removed) on whichever machine leads now.
    await flag(roles.leader, null)
  }
}
