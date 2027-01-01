/**
 * A call the primary took and did, asked again of its own host once the primary is gone: the answer was
 * lost on the way back, so the caller sends the very same call (one `_call_id`), and now the host's own
 * Walnut server answers. A real primary, host server and process manager (tests/helpers/replica-cluster.ts),
 * the primary really stopped (SIGSTOP), the CLI mocked. The reverse order (the host first, the primary
 * after) is tests/e2e/plugin-job-item-mac-away-e2e.test.ts.
 *
 *   task_send      of a plugin's job and of a session: into a running session, and one the primary started
 *                  again with it; heard once
 *   task_start     with words, of a task that has its session here: the same
 *   task_create    of a plugin's job (local, keyed), and of a session (keyed, and with no key): the primary
 *                  made the task and started its session here while the host's server could not copy it
 *                  (stopped meanwhile), so its copy holds no row of it; one task, one session
 *   the primary back   the same still holds, and nothing is listed as a conflict
 *
 * The plugin (garden), its items and its tasks are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startReplicaCluster, waitFor, WINDOWS, type ReplicaCluster } from '../helpers/replica-cluster.js'
import { jobCaller, jobDir, jobPlugin, macConflicts, stepCallId } from '../helpers/plugin-job-rig.js'
import { deliveries, gatewayCall, hostStream, keepLogsOnFailure, macSessions, macTasks, replicaKnowsDefaultHost, replicaRows, sessionCliPid, turnsWith } from '../helpers/replica-cluster-reads.js'
import { cmd, connectWs } from '../helpers/follower-twin-rig.js'

const PLUGIN = jobPlugin({ id: 'garden', name: 'Garden' })
const PROJECT = 'Garden beds'
type Answer = Record<string, any>

const idOf = (a: Answer): string => String(a.result?.id ?? a.result?.task?.id ?? '')
const sidOf = (a: Answer): string => String(a.result?.sessionId ?? a.result?.execution?.sessionId ?? '')

describe('a call the primary did, asked again of the host once the primary is away', () => {
  let c: ReplicaCluster
  let token = ''
  let hostCwd = ''
  let raw: ReturnType<typeof jobCaller>
  /** Tasks with a session here, made by the primary: the one that calls, a running one and a stopped one. */
  const ran = { caller: { id: '', sid: '' }, running: { id: '', sid: '' }, stopped: { id: '', sid: '' }, rested: { id: '', sid: '' }, woken: { id: '', sid: '' }, roused: { id: '', sid: '' } }
  type Ran = keyof typeof ran
  const firstAnswers: Record<string, Answer> = {}

  const job = (step: string, name: string, args: Record<string, unknown>) => raw(name, { ...args, _call_id: stepCallId(step) })
  const session = (step: string, name: string, args: Record<string, unknown>) => gatewayCall(c, ran.caller.sid, name, args, stepCallId(step))
  const good = (a: Answer): Answer => { expect(a.ok, JSON.stringify(a).slice(0, 1500)).toBe(true); return a }

  const sends = {
    'job, running': { by: job, to: 'running' as Ran, text: 'the first row is dry' },
    'job, stopped': { by: job, to: 'stopped' as Ran, text: 'the second row is dry' },
    'session, running': { by: session, to: 'running' as Ran, text: 'the third row is dry' },
    'session, stopped': { by: session, to: 'rested' as Ran, text: 'the fourth row is dry' },
    // A start with words of a task whose session is stopped: they go into it.
    'job, start': { by: job, to: 'woken' as Ran, text: 'the fifth row is dry', start: true },
    'session, start': { by: session, to: 'roused' as Ran, text: 'the sixth row is dry', start: true },
  }
  type Send = { by: typeof job; to: Ran; text: string; start?: boolean }
  const sendArgs = (s: Send) => (s.start
    ? { id: ran[s.to].id, message: s.text, expect_reply: false }
    : { to: ran[s.to].id, title: 'A row', text: s.text, expect_reply: false, wake: true })
  const ask = (what: string, s: Send) => s.by(`send ${what}`, s.start ? 'task_start' : 'task_send', sendArgs(s))
  const item = (n: number, over: Record<string, unknown> = {}) => ({
    title: `Water bed ${n}`, project: PROJECT, description: `Bed ${n} is dry`, message: `water bed ${n}`,
    cwd: hostCwd, host: 'devbox', expect_reply: false, workspace: false, ...over,
  })
  const keyed = (n: number) => ({ local: true, idempotency_key: `garden:bed-${n}` })
  const creates = {
    'job, keyed': { by: job, n: 1, args: () => item(1, { ...keyed(1), mode: 'bypass', pinned: false, tags: ['source:garden'] }) },
    'session, keyed': { by: session, n: 2, args: () => item(2, keyed(2)) },
    'session, no key': { by: session, n: 3, args: () => item(3) },
  }
  const made: Record<string, { id: string; sid: string }> = {}
  /** Made and started by the primary too, and asked for here under another call. */
  let bed5 = { id: '', sid: '' }

  /** The idle reaper's stop of a session here, and its CLI gone. */
  async function stopIdle(sid: string): Promise<void> {
    const ws = await connectWs(Number(fs.readFileSync(path.join(c.base, 'hd', 'daemon.port'), 'utf8').trim()))
    try { expect(await cmd(ws, { cmd: 'stop', sid, reason: 'idle', home: c.macData })).toMatchObject({ ok: true }) } finally { ws.close() }
    await waitFor(() => sessionCliPid(c, sid) === 0 || null, 30_000, `the CLI of ${sid} to end`)
  }
  const copyHolds = (id: string) => replicaRows(c, 'SELECT id FROM tasks WHERE id = ?', path.join('tasks', 'tasks.sqlite'), id).length > 0
  /** Every session of this host that was given `text` (the mark this host's start or a delivery leaves, or its turn), by its stream file. */
  const sessionsThatHeard = (text: string): string[] => fs.readdirSync(path.join(c.base, 'hd', 'streams'))
    .filter((n) => n.endsWith('.jsonl')).map((n) => n.slice(0, -'.jsonl'.length)).filter((sid) => deliveries(c, sid, text) + turnsWith(c, sid, text) > 0)

  beforeAll(async () => {
    // Room for every session here at once, whatever the size of the machine this runs on.
    c = await startReplicaCluster({ plugin: PLUGIN, macConfigExtra: ['session_limits:', '  devbox: 20'] })
    hostCwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
    token = await c.pairDevice('garden-phone')
    const meta = await c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: 'devbox', default_cwd: hostCwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
    await waitFor(() => (replicaKnowsDefaultHost(c, PROJECT, 'devbox') ? true : null), 120_000, 'the host\'s copy to hold the project')
    raw = jobCaller(await waitFor(() => jobDir(c), 180_000, 'the plugin job to run on the host'))
    for (const how of Object.keys(ran) as Ran[]) {
      const task = await c.mac('POST', '/api/tasks', { title: `Rake path, ${how}`, project: PROJECT })
      const id = String(task.json.task.id)
      const started = await c.mac('POST', `/api/v1/tasks/${id}/start`, { host: 'devbox', cwd: hostCwd, mode: 'default', message: `rake, ${how}` })
      expect(started.status, JSON.stringify(started.json)).toBe(202)
      ran[how] = { id, sid: String(started.json.sessionId) }
      await waitFor(() => turnsWith(c, ran[how].sid, `rake, ${how}`) > 0 || null, 120_000, `the ${how} session to answer`)
    }
    await waitFor(() => {
      const held = (c.stores().sessions as { hashes?: Record<string, string> } | null)?.hashes ?? {}
      return (Object.keys(ran) as Ran[]).every((how) => held[ran[how].sid] && copyHolds(ran[how].id)) || null
    }, 120_000, 'the host\'s copy to hold the tasks and their sessions')
    for (const how of ['stopped', 'rested', 'woken', 'roused'] as Ran[]) await stopIdle(ran[how].sid)

    // The primary does every call, each under its id.
    for (const [what, s] of Object.entries(sends) as Array<[string, Send]>) {
      firstAnswers[what] = good(await ask(what, s))
      await waitFor(() => turnsWith(c, ran[s.to].sid, s.text) > 0 || null, 120_000, `the session to hear it (${what})`)
    }
    // Its host's server stands still meanwhile, so what the primary makes now is in no copy when it leaves.
    c.pauseReplica()
    for (const [what, m] of Object.entries(creates)) {
      const a = firstAnswers[what] = good(await m.by(`create ${what}`, 'task_create', m.args()))
      made[what] = { id: idOf(a), sid: sidOf(a) }
      await waitFor(() => turnsWith(c, made[what].sid, `water bed ${m.n}`) > 0 || null, 120_000, `its session to answer (${what})`)
    }
    const fifth = good(await session('create bed 5', 'task_create', item(5, keyed(5))))
    bed5 = { id: idOf(fifth), sid: sidOf(fifth) }
    await waitFor(() => turnsWith(c, bed5.sid, 'water bed 5') > 0 || null, 120_000, 'its session to answer (bed 5)')
    const slept = c.sleepMac()
    c.resumeReplica()
    await c.waitAway(token, undefined, { judged: true })
    const quietAt = slept.after + WINDOWS.quietMs + 1_000
    if (Date.now() < quietAt) await new Promise((r) => setTimeout(r, quietAt - Date.now()))
  }, 900_000)

  afterAll(async () => { await c?.stop() }, 120_000)

  it('a status read of the job\'s never says this host leads', async () => {
    keepLogsOnFailure(() => c, 'primary-then-host')
    const status = good(await raw('walnut_status', {}))
    process.stdout.write(`STATUS ${JSON.stringify(status.result).slice(0, 1500)}\n`)
    expect(status.result).toMatchObject({ role: expect.any(String) })
    expect(status.result.role).not.toBe('leader')
  }, 120_000)

  const heardOnce = (s: { to: Ran; text: string }) => [deliveries(c, ran[s.to].sid, s.text), turnsWith(c, ran[s.to].sid, s.text)]

  it.each(Object.keys(sends) as Array<keyof typeof sends>)('task_send (%s) is heard once', async (what) => {
    keepLogsOnFailure(() => c, 'primary-then-host')
    const s: Send = sends[what]
    expect(heardOnce(s)).toEqual([1, 1])
    const again = await ask(what, s)
    process.stdout.write(`AGAIN send ${what} ${JSON.stringify(again).slice(0, 700)}\n`)
    good(again)
    expect(again.result.targetSessionId ?? again.result.sessionId).toBe(ran[s.to].sid)
    // Another message after it: once that one is answered, a second copy of the first would have been too.
    const after = `and weed it, ${what}`
    good(await job(`after ${what}`, 'task_send', sendArgs({ by: job, to: s.to, text: after })))
    await waitFor(() => turnsWith(c, ran[s.to].sid, after) > 0 || null, 120_000, 'the session to hear the next message')
    expect(heardOnce(s)).toEqual([1, 1])
  }, 240_000)

  it.each(Object.keys(creates) as Array<keyof typeof creates>)('task_create (%s) is one task and one session', async (what) => {
    keepLogsOnFailure(() => c, 'primary-then-host')
    const m = creates[what]
    expect(copyHolds(made[what].id), 'the host\'s copy holds no row of it yet').toBe(false)
    const again = await m.by(`create ${what}`, 'task_create', m.args())
    process.stdout.write(`AGAIN create ${what} ${JSON.stringify(again).slice(0, 900)}\n`)
    if (what !== 'session, no key') {
      good(again)
      expect([idOf(again), sidOf(again)]).toEqual([made[what].id, made[what].sid])
    }
    expect(sessionsThatHeard(`water bed ${m.n}`)).toEqual([made[what].sid])
  }, 240_000)

  it('another call of the same key gets the session the primary started here, and another start goes on in it', async () => {
    keepLogsOnFailure(() => c, 'primary-then-host')
    const other = good(await session('create bed 5, another call', 'task_create', item(5, keyed(5))))
    expect([idOf(other), sidOf(other)]).toEqual([bed5.id, bed5.sid])
    good(await session('start bed 5', 'task_start', { id: bed5.id, message: 'and weed bed 5', expect_reply: false }))
    await waitFor(() => turnsWith(c, bed5.sid, 'and weed bed 5') > 0 || null, 120_000, 'its session to hear it')
    expect(['water bed 5', 'and weed bed 5'].map(sessionsThatHeard)).toEqual([[bed5.sid], [bed5.sid]])
  }, 240_000)

  it('the primary back: one task and one session each, every message once, no conflict', async () => {
    keepLogsOnFailure(() => c, 'primary-then-host')
    c.wakeMac()
    await c.waitBack(token)
    for (const [what, m] of Object.entries(creates)) {
      const again = good(await m.by(`create ${what}`, 'task_create', m.args()))
      expect(idOf(again), what).toBe(made[what].id)
      expect(macTasks(c).filter((t) => t.title === `Water bed ${m.n}`).map((t) => t.id), what).toEqual([made[what].id])
      expect(macSessions(c).filter((s) => s.task_id === made[what].id).map((s) => s.claude_session_id), what).toEqual([made[what].sid])
      expect(sessionsThatHeard(`water bed ${m.n}`), what).toEqual([made[what].sid])
    }
    for (const [what, s] of Object.entries(sends) as Array<[string, Send]>) {
      good(await ask(what, s))
      expect(heardOnce(s), what).toEqual([1, 1])
    }
    expect(macTasks(c).filter((t) => t.title === 'Water bed 5').map((t) => t.id)).toEqual([bed5.id])
    expect(macSessions(c).filter((x) => x.task_id === bed5.id).map((x) => x.claude_session_id)).toEqual([bed5.sid])
    expect(macConflicts(c)).toEqual([])
  }, 420_000)

  it('the primary stops while it makes and starts a task, before it could answer: one task, one session at the end', async () => {
    keepLogsOnFailure(() => c, 'primary-then-host')
    // Room for one more here, whatever this machine's memory allows.
    for (const m of [...Object.values(made), bed5]) if (sessionCliPid(c, m.sid) !== 0) await stopIdle(m.sid)
    const args = item(4, keyed(4))
    const ofBed4 = () => macTasks(c).filter((t) => t.title === 'Water bed 4')
    const first = session('create cut', 'task_create', args)
    await waitFor(() => ofBed4().length > 0 || null, 60_000, 'the primary to make the task', 5)
    const slept = c.sleepMac()
    const startedThen = sessionsThatHeard('water bed 4').length
    await c.waitAway(token, undefined, { judged: true })
    const quietAt = slept.after + WINDOWS.quietMs + 1_000
    if (Date.now() < quietAt) await new Promise((r) => setTimeout(r, quietAt - Date.now()))
    const again = await session('create cut', 'task_create', args)
    process.stdout.write(`AGAIN create cut (started before: ${startedThen}) ${JSON.stringify(again).slice(0, 900)}\n`)
    // Its session, when the primary started one; else nobody here can tell, and nothing is started.
    if (!again.ok) expect(JSON.stringify(again)).toMatch(/start_unconfirmed/)
    c.wakeMac()
    await c.waitBack(token)
    await first
    const last = good(await session('create cut', 'task_create', args))
    expect(ofBed4().map((t) => t.id)).toEqual([idOf(last)])
    // One session of it, whoever started it. Frozen between its record and its process, the primary brings
    // that session up by its own recovery, minutes later: until then it has heard nothing.
    const held = await waitFor(() => { const s = macSessions(c).filter((x) => x.task_id === idOf(last)); return s.length ? s : null }, 120_000, 'the primary to hold its session')
    expect(held).toHaveLength(1)
    if (again.ok) expect(held[0]!.claude_session_id).toBe(sidOf(again))
    const heard = sessionsThatHeard('water bed 4')
    expect(heard).toEqual(again.ok || heard.length ? [held[0]!.claude_session_id] : [])
  }, 600_000)
})
