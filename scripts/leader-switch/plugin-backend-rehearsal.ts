/**
 * A plugin backend on the machine that led before (the experiment plugin_backend_on_host), with real
 * servers: A leads, the switch moves the lead to B, A's machine becomes a host of B and B's replica
 * runs there (the console world, console-world.ts), and B places two plugins on A, whose handed-over
 * home holds their settings and credentials (plugin-backend-world.ts: the built-in tracker and an
 * installed relay plugin, stand-ins on this computer for their services). Then:
 *
 *   flag off      a "Runs on" choice moves nothing: B runs both, A's replica loads none;
 *   placed        A's replica runs both from the handed-over home, B holds them (discovered, not run);
 *   routes, tool  B forwards the relay's route and its agent tool to A and answers with A's answer;
 *   settings      a change on B reaches the relay on A live (its config.onChange fires there), nothing
 *                 loaded again;
 *   writes        the relay's task write and the tracker's pulled issue land on B;
 *   sends         one send reaches the stand-in once, also asked again, and again after B restarts;
 *   B restarts    the relay is held from B's boot and never runs on B before A reports it live;
 *   A cut off     B answers 503 naming A within the deadline, and A sends nothing while it cannot
 *                 reach B (the queued send says the leader is away), then sends it once;
 *   moving back   refused after the plugin wrote a credential on A, nothing copied;
 *   flag off      the tracker runs on B again; the relay, which wrote a credential of its own on A,
 *                 stays off on B with words that say so; nothing is sent twice;
 *   A's home      byte for byte as handed over (its plugin parts), and by the manifest's classes;
 *   machine H     a third machine that never led (plugin-backend-host-h.ts): the relay picked on H runs there
 *                 with H's own sign-in, handed over B -> H -> B never on two machines, H cut off.
 *
 * Only the Claude CLI is a stand-in for the servers; the outside services are stand-ins on this
 * computer. One step of a switch between machines does not run in this one-box world (no reverse
 * standby): the machine-facts record that names the machine that led before; the rehearsal writes it
 * into B's home as that step leaves it, and says so in its check. Nothing here reads or writes
 * outside `root`: no ~/.open-walnut, no :3456.
 *
 *   bun scripts/leader-switch-rehearsal.ts <work dir> --plugin-backend
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { Checks, caughtUpBeforeSwitch, seed, status, waitForBatch, type Check } from './rehearsal.js'
import { makeConsoleWorld, HOST_KEY_A, type ConsoleWorld } from './console-world.js'
import { compareKept, describeKept, snapshotHome } from '../../src/core/home-manifest/home-kept.js'
import { readSwitchOutcome } from '../../src/core/leader/switch/flow.js'
import { readHolder } from '../../src/core/handed-over-console.js'
import { machineFactsFile } from '../../src/core/leader/switch/machine-facts.js'
import { formerLeaderHost } from '../../src/core/plugins/plugins-on-hosts.js'
import { deepFind, JIRA_PULLED_PROJECT, RELAY_ID, RELAY_TOOL, recordOnB, reportOn, seedPluginHome, sleep, snapshotDiff, snapshotPluginParts, startStandIns, until } from './plugin-backend-world.js'
import { rehearseHostH } from './plugin-backend-host-h.js'

const reportOnB = (cw: ConsoleWorld) => reportOn(cw, HOST_KEY_A)

// Held because A's report says it runs there (not a boot hold, which waits for that report).
const heldOnB = (rec: { state?: string; reason?: string } | null) => rec?.state === 'disabled' && /^Its backend runs on machine-a/.test(rec.reason ?? '')

/** What B reads of a host's replica, for a check's words: its phase, program, last report time and what it says it runs. */
async function viewSummary(cw: ConsoleWorld, hostKey: string): Promise<string> {
  const r = await cw.api(cw.b, 'GET', '/api/host-servers')
  const v = ((r.json?.hosts ?? []) as Array<{ hostKey?: string; view?: Record<string, unknown> | null }>).find((h) => h.hostKey === hostKey)?.view
  const server = v?.server as { pluginBackends?: unknown; pluginBackendsApplied?: unknown } | null | undefined
  return JSON.stringify({ phase: v?.phase, program: v?.program, lastReportAt: v?.lastReportAt, now: Date.now(), pluginBackends: server?.pluginBackends, applied: server?.pluginBackendsApplied, hasServer: !!server })
}

export async function rehearsePluginBackend(root: string, print: (c: Check) => void, opts: { portA?: number; portB?: number; log?: (s: string) => void; /** A third machine that never led (default on). */ withHostH?: boolean } = {}): Promise<Checks> {
  const log = opts.log ?? (() => {})
  const c = new Checks(print)
  // The stand-ins are fakes on this computer: the servers may sync with them under a test runner.
  process.env.WALNUT_ALLOW_REMOTE_SYNC_IN_TEST = '1'
  const s = await startStandIns()
  // The relay is a plugin installed in the home, which only the switch's test knobs let be placed
  // (integration-loader.ts pluginBackendPlacementRefusal: phase 1 places built-in plugins only).
  const cw = await makeConsoleWorld(root, { portA: opts.portA ?? 4761, portB: opts.portB ?? 4762, env: { WALNUT_LEADER_SWITCH_TEST_KNOBS: '1', WALNUT_PLUGIN_BACKEND_TEST_INSTALLED: RELAY_ID }, withHostH: opts.withHostH ?? true })
  let stoppedDaemon: number | null = null
  const replica = () => cw.replicaPid()
  const relay = (method: string, p: string, body?: unknown) => cw.api(cw.b, method, `/api/plugins/${RELAY_ID}${p}`, body)
  const runOn = (id: string, host: string) => cw.api(cw.b, 'PUT', `/api/plugin-runtime/${id}/jobs/run-on`, { runOn: host })
  const experiment = (on: boolean) => cw.api(cw.b, 'PUT', '/api/config', { experimental: { plugin_backend_on_host: on } })
  try {
    c.add('plugin backend: the stand-ins listen on this computer\'s own address', true, `${s.relayUrl}, ${s.jiraUrl}${s.loopback ? ' (no address but loopback here: the guard only counts the writes)' : ''}`)
    seedPluginHome(cw.a.home, s)
    if (!c.add('A starts as the leader with both plugins', (await cw.side(cw.a).startServer('leader', 300_000)).ok)) return c
    await seed(cw, cw.a, 3)
    const t0 = Date.now()
    await waitForBatch(cw.b.standbyDir, t0, 600_000)
    if (!await caughtUpBeforeSwitch(c, 'plugin backend: switch A -> B', cw.a, cw.b.standbyDir, { boundMs: 600_000 })) return c
    const sw = await cw.cli(cw.a.home, ['leader', 'switch', '--to', cw.b.id])
    const st = readSwitchOutcome(cw.a.home)
    if (!c.add('plugin backend: switch A -> B completes', sw.code === 0 && st?.step === 'done', `exit ${sw.code}; ${sw.out.trim().split('\n').slice(-3).join(' | ')}`)) return c
    // A switch between machines records the old machine as it becomes a host of the new leader
    // (promote.ts, machine-facts.ts), which is what names the machine that led before. This one-box
    // world has no reverse standby, so that step does not run here: its record is written as it leaves it.
    const facts = machineFactsFile(cw.b.home, st!.id)
    if (!fs.existsSync(facts)) {
      fs.mkdirSync(path.dirname(facts), { recursive: true })
      fs.writeFileSync(facts, `${JSON.stringify({ v: 1, oldMachine: HOST_KEY_A, newMachine: null, localProfile: null, newProfile: null, oldProfile: null, at: new Date().toISOString(), files: [], done: true }, null, 2)}\n`)
    }
    c.add('plugin backend: B knows A as the machine that led before (its machine-facts record, written as a switch between machines writes it)', formerLeaderHost(cw.b.home) === HOST_KEY_A, `${formerLeaderHost(cw.b.home)}`)
    const partsAtSwitch = snapshotPluginParts(cw.a.home)
    const homeAtSwitch = await snapshotHome(cw.a.home)
    const walnutId = (fs.readdirSync(cw.consoleDir).find((f) => f.endsWith('.json') && !f.endsWith('.holder.json')) ?? '').replace(/\.json$/, '')
    await cw.api(cw.b, 'PUT', '/api/config', { hosts: { [HOST_KEY_A]: { hostname: `${HOST_KEY_A}.invalid`, label: HOST_KEY_A, server_program: 'replica' } } })
    await cw.api(cw.b, 'PUT', `/api/host-servers/${HOST_KEY_A}`, { enabled: true })
    const serving = await until(async () => readHolder(walnutId, cw.consoleDir)?.state === 'serving', 300_000)
    if (!c.add('plugin backend: B runs its replica on A', !!serving && !!replica(), `replica pid ${replica()}`)) return c
    const pidB = () => cw.leaderPid()

    // Flag off: a "Runs on" choice is only the jobs' meaning; nothing moves.
    const firstReplica = replica()
    const offPut = await runOn(RELAY_ID, HOST_KEY_A)
    await sleep(20_000)
    const offWho = await relay('GET', '/whoami')
    c.add('flag off: "Runs on A" moves nothing: B runs the relay, A\'s replica loads none and does not restart, nothing is sent',
      offPut.status === 200 && offWho.json?.pid === pidB() && !(await reportOnB(cw)) && replica() === firstReplica && s.sends().length === 0,
      `put ${offPut.status}; whoami pid ${offWho.json?.pid} (B ${pidB()}); report ${JSON.stringify(await reportOnB(cw))}; replica ${firstReplica} -> ${replica()}; sends ${s.sends().length}`)
    await runOn(RELAY_ID, '')

    // Flag on: both placed on A.
    const on = await experiment(true)
    const pj = await runOn('jira', HOST_KEY_A)
    const pr = await runOn(RELAY_ID, HOST_KEY_A)
    c.add('flag on: B places both plugins on A (the machine that led before)', on.status < 300 && pj.status === 200 && pr.status === 200, `config ${on.status}; jira ${pj.status} ${JSON.stringify(pj.json?.backend ?? pj.json)}; relay ${pr.status}`)
    const placedAt = Date.now()
    const seenReplicas = new Set<number>()
    const live = await until(async () => {
      const p = replica()
      if (p) seenReplicas.add(p)
      const r = await reportOnB(cw)
      return r?.jira?.state === 'live' && r?.[RELAY_ID]?.state === 'live' && heldOnB(await recordOnB(cw, 'jira')) && heldOnB(await recordOnB(cw, RELAY_ID)) ? r : null
    }, 300_000)
    seenReplicas.delete(firstReplica ?? -1)
    c.add('placed: A\'s replica runs both from the handed-over home (one restart to take the capability), and B holds them',
      !!live && seenReplicas.size === 1, `report ${JSON.stringify(live)}; jira on B ${JSON.stringify(await recordOnB(cw, 'jira'))}; new replica pids ${[...seenReplicas].join(',')}; in ${((Date.now() - placedAt) / 1000).toFixed(0)} s`)
    if (!live) return c

    // Routes and the agent tool: forwarded to A, answered by A.
    const who = await relay('GET', '/whoami')
    c.add('routes: B forwards the relay\'s route to A and answers with A\'s answer', who.status === 200 && who.json?.pid === replica() && who.json?.pid !== pidB(), `${who.status} pid ${who.json?.pid}; A's replica ${replica()}, B ${pidB()}`)
    const tool = await cw.api(cw.b, 'POST', '/api/v1/actions/invoke', { tool: RELAY_TOOL, args: {} })
    const toolPid = deepFind(tool.json?.result, 'pid')
    c.add('tool: B runs the relay\'s agent tool on A and answers with A\'s answer', tool.status === 200 && tool.json?.ok === true && toolPid === replica(), `${tool.status} ${JSON.stringify(tool.json).slice(0, 300)}`)

    // Settings: the leader is their source; a change on B reaches the relay on A live, nothing loads again.
    const pidBefore = replica()
    const settingsBefore = await relay('GET', '/settings')
    const put = await cw.api(cw.b, 'PUT', '/api/config', { plugins: { [RELAY_ID]: { enabled: true, service_url: s.relayUrl, greeting: 'from-the-leader' } } })
    const changed = await until(async () => {
      const r = await relay('GET', '/settings')
      return r.json?.settings?.greeting === 'from-the-leader' && (r.json?.changes ?? 0) > (settingsBefore.json?.changes ?? 0) ? r : null
    }, 120_000)
    c.add('settings: a change on B reaches the relay on A live and fires its config.onChange there, with nothing loaded again',
      put.status < 300 && !!changed && changed.json?.pid === pidBefore && replica() === pidBefore && !('greeting' in (settingsBefore.json?.settings ?? {})),
      `put ${put.status}; before ${JSON.stringify(settingsBefore.json).slice(0, 160)}; after ${JSON.stringify(changed?.json ?? null).slice(0, 200)}; replica ${pidBefore} -> ${replica()}`)

    // Writes: they land on B.
    const title = `Relay note ${randomBytes(3).toString('hex')}`
    const note = await relay('POST', '/note', { title })
    const notes = await until(async () => {
      const r = await cw.api(cw.b, 'GET', '/api/tasks?project=Relay')
      const n = ((r.json?.tasks ?? []) as Array<{ title: string }>).filter((t) => t.title === title).length
      return n > 0 ? n : null
    }, 30_000)
    c.add('writes: the relay\'s task write, made on A, lands on B once', note.status === 200 && note.json?.pid === replica() && notes === 1, `${note.status} ${JSON.stringify(note.json)}; on B ${notes}`)
    // A server whose data dir is under the OS temp dir never syncs with an outside service
    // (core/remote-sync-isolation.ts), and A's replica keeps its data under this root. Its daemon
    // gives it no TMPDIR, so its temp dir is /tmp, whatever this process's is.
    const tmp = fs.realpathSync('/tmp')
    if (fs.realpathSync(root).startsWith(tmp + path.sep)) {
      c.add('not run here: the tracker\'s pull on A landing on B (this work dir is under the OS temp dir, where Walnut never syncs; give it one outside)', true, root)
    } else {
      s.addIssue('ACME-2', 'Stand-in issue two')
      const pulledAt = Date.now()
      const pulled = await until(async () => {
        const r = await cw.api(cw.b, 'GET', `/api/tasks?project=${JIRA_PULLED_PROJECT}`)
        const n = ((r.json?.tasks ?? []) as Array<{ title: string }>).filter((t) => t.title === 'Stand-in issue two').length
        return n > 0 ? n : null
      }, 120_000)
      c.add('writes: the tracker\'s pull on A lands the new issue on B once, while B holds the tracker', pulled === 1 && heldOnB(await recordOnB(cw, 'jira')) && s.searchesSince(pulledAt) > 0,
        `on B ${pulled}; searches since ${s.searchesSince(pulledAt)}; jira on B ${JSON.stringify(await recordOnB(cw, 'jira'))}`)
    }

    // Sends: once, also asked again.
    const first = await relay('POST', '/send', { id: 'relay-send-1' })
    const again = await relay('POST', '/send', { id: 'relay-send-1' })
    c.add('sends: one send reaches the stand-in once; asked again, it is refused and not sent', first.json?.ok === true && again.json?.ok === false && s.sent('relay-send-1') === 1,
      `first ${JSON.stringify(first.json)}; again ${JSON.stringify(again.json).slice(0, 300)}; stand-in ${s.sent('relay-send-1')}`)

    // B restarts: the count survives it.
    const bSide = cw.side(cw.b)
    await bSide.stopServer()
    const restarted = await bSide.startServer('leader', 300_000)
    // Held from boot: B never runs the relay itself before A's report (it would send from both).
    const statesAfterBoot = new Set<string>()
    const acting = await until(async () => (await status(cw, cw.b))?.mayAct === true, 180_000)
    const liveAgain = await until(async () => {
      const rec = await recordOnB(cw, RELAY_ID)
      if (rec?.state) statesAfterBoot.add(rec.state)
      const r = await reportOnB(cw)
      return r?.[RELAY_ID]?.state === 'live' && heldOnB(rec) ? r : null
    }, 300_000, 250)
    c.add('B restart: the relay is held from boot and never runs on B before A reports it live', restarted.ok && !!liveAgain && !statesAfterBoot.has('active'), `states seen on B after its start: ${[...statesAfterBoot].join(', ') || 'none'}`)
    const third = await relay('POST', '/send', { id: 'relay-send-1' })
    const second = await relay('POST', '/send', { id: 'relay-send-2' })
    c.add('sends: after B restarts the same send is still refused, a new one goes once', restarted.ok && !!acting && !!liveAgain && third.json?.ok === false && s.sent('relay-send-1') === 1 && second.json?.ok === true && s.sent('relay-send-2') === 1,
      `restart ${restarted.ok}, acting ${!!acting}, held again ${!!liveAgain}; again ${JSON.stringify(third.json).slice(0, 200)}; new ${JSON.stringify(second.json)}; stand-in ${s.sent('relay-send-1')}/${s.sent('relay-send-2')}`)

    // A cut off: B answers 503 naming A in time, A sends nothing until it reaches B again.
    const queued = await relay('POST', '/queue', { id: 'relay-send-3', afterMs: 8_000 })
    const daemon = cw.hostDaemon.pid()
    if (daemon && queued.status === 200) {
      process.kill(daemon, 'SIGSTOP')
      stoppedDaemon = daemon
      const asked = Date.now()
      const cut = await relay('GET', '/whoami').catch((err: unknown) => ({ status: 0, json: { error: String(err) } }))
      const tookMs = Date.now() - asked
      c.add('A cut off: B answers 503 naming A within the deadline', cut.status === 503 && /runs on machine-a, which is not answering/.test(String(cut.json?.error ?? cut.json?.message ?? '')) && tookMs <= 15_000,
        `${cut.status} ${JSON.stringify(cut.json).slice(0, 200)} in ${tookMs} ms`)
      await sleep(Math.max(0, 30_000 - (Date.now() - asked)))
      const duringCut = s.sent('relay-send-3')
      process.kill(daemon, 'SIGCONT')
      stoppedDaemon = null
      const outbox = await until(async () => {
        const r = await relay('GET', '/outbox')
        return r.json?.outcomes?.['relay-send-3'] ? r.json : null
      }, 180_000, 2_000)
      const errors = (outbox?.outcomes?.['relay-send-3']?.errors ?? []) as string[]
      c.add('A cut off: the queued send sends nothing while A cannot reach B, says the leader is away, and goes once after',
        duringCut === 0 && errors.some((e) => /leader is away/i.test(e)) && s.sent('relay-send-3') === 1,
        `during the cut ${duringCut}; tries refused ${errors.length}: ${JSON.stringify(errors[0] ?? '').slice(0, 200)}; after ${s.sent('relay-send-3')}`)
    } else {
      c.add('A cut off', false, `queue ${queued.status}, daemon pid ${daemon}`)
    }

    // Moving back after a credential write on A: refused, nothing copied.
    const secretOnB = path.join(cw.b.home, 'secrets', 'plugins', `${RELAY_ID}.json`)
    const secretBefore = fs.existsSync(secretOnB) ? fs.readFileSync(secretOnB) : null
    const rotated = await relay('POST', '/rotate', {})
    const wrote = await until(async () => ((await reportOnB(cw))?.[RELAY_ID]?.wroteSecret ? true : null), 120_000)
    const back = await runOn(RELAY_ID, '')
    const secretAfter = fs.existsSync(secretOnB) ? fs.readFileSync(secretOnB) : null
    c.add('moving back: refused after the plugin wrote a credential on A, with the words, and nothing copied',
      rotated.json?.rotated === true && !!wrote && back.status === 400 && back.json?.code === 'backend_placement_refused' && /cannot move back/.test(back.json?.error ?? '') && /Nothing was copied/.test(back.json?.error ?? '') && Buffer.compare(secretBefore ?? Buffer.alloc(0), secretAfter ?? Buffer.alloc(0)) === 0,
      `rotate ${JSON.stringify(rotated.json)}; report wroteSecret ${!!wrote}; back ${back.status} ${JSON.stringify(back.json).slice(0, 300)}; B's credential ${secretBefore && secretAfter && secretBefore.equals(secretAfter) ? 'unchanged' : 'CHANGED'}`)

    // Flag off again: the tracker runs on B; the relay, which wrote a credential on A, stays off on B
    // with the words (running it here means copying that credential); nothing is sent twice.
    const sendsBefore = s.sends().length
    const off = await experiment(false)
    let relayOnB: { state?: string; reason?: string } | null = null
    const home = await until(async () => {
      relayOnB = await recordOnB(cw, RELAY_ID)
      const j = await recordOnB(cw, 'jira')
      return relayOnB?.state === 'disabled' && /^Its sign-in changed on machine-a while it ran there/.test(relayOnB.reason ?? '') && j?.state === 'active' && !(await reportOnB(cw)) ? j : null
    }, 300_000)
    await sleep(15_000)
    const stillOff = await recordOnB(cw, RELAY_ID)
    const twice = ['relay-send-1', 'relay-send-2', 'relay-send-3'].filter((id) => s.sent(id) > 1)
    c.add('flag off: the tracker runs on B again, the relay stays off on B with the words (its credential on A is newer), A\'s replica runs none, nothing is sent twice',
      off.status < 300 && !!home && stillOff?.state === 'disabled' && twice.length === 0 && s.sends().length === sendsBefore,
      `config ${off.status}; relay on B ${JSON.stringify(relayOnB).slice(0, 260)}; sent twice ${twice.join(',') || 'none'}; sends ${sendsBefore} -> ${s.sends().length}; A's view ${await viewSummary(cw, HOST_KEY_A)}`)

    // The person signs the relay in here again (the route an agent calls for them): it runs on B with
    // B's own credential, which stays as it was; nothing is copied from A.
    const signIn = await cw.api(cw.b, 'POST', `/api/plugin-runtime/${RELAY_ID}/backend/sign-in-here`, {})
    const relayHere = await until(async () => {
      const r = await recordOnB(cw, RELAY_ID)
      return r?.state === 'active' ? r : null
    }, 120_000)
    const secretAtEnd = fs.existsSync(secretOnB) ? fs.readFileSync(secretOnB) : null
    c.add('signed in here again: the relay runs on B again with B\'s own credential, unchanged, and nothing is copied',
      signIn.status === 200 && /runs here again with this machine's own sign-in/.test(String((signIn.json as { backend?: unknown } | null)?.backend ?? '')) && !!relayHere && Buffer.compare(secretBefore ?? Buffer.alloc(0), secretAtEnd ?? Buffer.alloc(0)) === 0,
      `sign in ${signIn.status} ${JSON.stringify(signIn.json).slice(0, 240)}; relay on B ${JSON.stringify(relayHere ?? await recordOnB(cw, RELAY_ID)).slice(0, 200)}; B's credential ${secretBefore && secretAtEnd && secretBefore.equals(secretAtEnd) ? 'unchanged' : 'CHANGED'}`)

    // A third machine that never led: the relay on it, with its own sign-in.
    if (cw.h) await rehearseHostH(cw, c, s, cw.a.home)

    // A's handed-over home: its plugin parts byte for byte, the rest by the manifest's classes.
    const diff = snapshotDiff(partsAtSwitch, snapshotPluginParts(cw.a.home))
    c.add('A\'s home: config.yaml, secrets, plugins and plugin-data byte for byte (bytes, mode, time) as handed over', diff.length === 0, diff.length ? diff.slice(0, 8).join(', ') : `${Object.keys(partsAtSwitch).length} entries the same`)
    const kept = compareKept(homeAtSwitch, await snapshotHome(cw.a.home))
    c.add('A\'s home: no path of the leader\'s data or this machine\'s data changed (by the manifest\'s classes)', kept.ok, describeKept(kept))
    log(`sends ${JSON.stringify(s.sends())}`)
    return c
  } finally {
    if (stoppedDaemon) try { process.kill(stoppedDaemon, 'SIGCONT') } catch { /* gone */ }
    await cw.stop().catch(() => {})
    await s.close().catch(() => {})
  }
}
