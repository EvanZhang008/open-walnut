/**
 * A plugin's worker takes an item from its queue while the primary is away: every call it makes for one
 * item, in its order, against a real host server and process manager (tests/helpers/replica-cluster.ts)
 * with the primary really stopped (SIGSTOP of its server and its own process manager):
 *
 *   task_start_check            yes, and that this host makes and starts it itself (`starts_here`)
 *   task_list {tags_any}        no task for the item yet; the one made here a second ago afterwards
 *   task_create {local, key}    the task, off outside services from its first byte, and its session here
 *   task_get, task_get_bulk, api /api/sessions/task/:id, api /api/sessions/:id, task_history
 *   task_create again           the same key and payload: the same task, no second session, also after a
 *                               restart of the host's server; another payload under the key: a conflict
 *   task_start                  of a task whose create started nothing; asked twice, one session
 *   task_send, forced too       to a task that was finished
 *   task_update, task_pin_set, task_focus_tier_set
 *   task_send                   to what the primary made and ran here before it left: a running session, a
 *                               stopped one (started again with it) and a finished task's; and to a task whose
 *                               session is on another machine, refused
 *   the primary back            one task and one session per item, private, the key the primary's own;
 *                               the same create asked of it again is the same task, under the call id
 *                               it had and under a new one; asked again whole, the item starts nothing
 *
 * Every call carries the `_call_id` such a worker gives it: one per step of the item, the same when the
 * item comes again.
 *
 * What every call answered is written to <base>/calls.json (`PLUGIN_ITEM_CALLS` names another file), so
 * the whole list reads as one table, and printed as one line each (`PLUGIN_ITEM_PRINT=0` for none). The plugin (garden) and its items are made up.
 */
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startReplicaCluster, waitFor, WINDOWS, type ReplicaCluster } from '../helpers/replica-cluster.js'
import { jobCaller, jobDir, jobPlugin, macConflicts, stepCallId } from '../helpers/plugin-job-rig.js'
import { deliveries, hostJournal, hostStream, macSessions, macTasks, replicaKnowsDefaultHost, replicaRows, sessionCliPid, turnsWith, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { cmd, connectWs } from '../helpers/follower-twin-rig.js'

const PLUGIN = jobPlugin({ id: 'garden', name: 'Garden' })
const PROJECT = 'Garden beds'
type Answer = Record<string, any>

const idOf = (a: Answer): string => String(a.result?.id ?? a.result?.task?.id ?? '')
const sidOf = (a: Answer): string => String(a.result?.sessionId ?? a.result?.execution?.sessionId ?? '')

describe('a plugin\'s worker takes an item while the primary is away', () => {
  let c: ReplicaCluster
  let token = ''
  let hostCwd = ''
  let raw: ReturnType<typeof jobCaller>
  const table: Array<{ call: string; args: Record<string, unknown>; ok: boolean; answer: unknown }> = []
  /** `step`: the step of the item it is (`what` when it is a step of its own): one call id each. */
  const call = async (what: string, name: string, args: Record<string, unknown>, step = what): Promise<Answer> => {
    const a = await raw(name, { ...args, _call_id: stepCallId(step) })
    table.push({ call: what, args, ok: a.ok === true, answer: a.ok ? a.result : { code: a.code, message: a.message } })
    fs.writeFileSync(process.env.PLUGIN_ITEM_CALLS || path.join(c.base, 'calls.json'), JSON.stringify(table, null, 1))
    if (process.env.PLUGIN_ITEM_PRINT !== '0') process.stdout.write(`CALL ${what} | ${a.ok ? 'ok' : a.code} | ${JSON.stringify(a.ok ? a.result?.outcome ?? '' : a.message).slice(0, 400)}\n`)
    return a
  }
  const good = (a: Answer): Answer => { expect(a.ok, JSON.stringify(a).slice(0, 1500)).toBe(true); return a }
  const keepLogs = () => onTestFailed(() => { if (c) process.stdout.write(`plugin-job-item: logs at ${writeClusterLogs(c, 'plugin-job-item')}\n`) })
  const item = (n: number, over: Record<string, unknown> = {}) => ({
    title: `Water bed ${n}`, project: PROJECT, description: `Bed ${n} is dry`, tags: ['source:garden', `garden:bed-${n}`],
    local: true, pinned: false, idempotency_key: `garden:bed-${n}`, message: `water bed ${n}`,
    cwd: hostCwd, host: 'devbox', mode: 'bypass', expect_reply: false, workspace: false, ...over,
  })

  let bed1 = ''
  let bed1Sid = ''
  let bed2 = ''
  let bed2Sid = ''
  /** Tasks the primary made and ran on this host before it left. */
  const ran = { running: { id: '', sid: '' }, stopped: { id: '', sid: '' }, finished: { id: '', sid: '' } }
  const RAN = ['running', 'stopped', 'finished'] as const

  /** The idle reaper's stop of a session here, and its CLI gone. */
  async function stopIdle(sid: string): Promise<void> {
    if (sessionCliPid(c, sid) === 0) return
    const ws = await connectWs(Number(fs.readFileSync(path.join(c.base, 'hd', 'daemon.port'), 'utf8').trim()))
    try { expect(await cmd(ws, { cmd: 'stop', sid, reason: 'idle', home: c.macData })).toMatchObject({ ok: true }) } finally { ws.close() }
    await waitFor(() => sessionCliPid(c, sid) === 0 || null, 30_000, `the CLI of ${sid} to end`)
  }

  async function ranBefore(): Promise<void> {
    for (const how of RAN) {
      const made = await c.mac('POST', '/api/tasks', { title: `Rake path, ${how}`, project: PROJECT })
      expect(made.status, JSON.stringify(made.json)).toBe(201)
      const id = String(made.json.task.id)
      const started = await c.mac('POST', `/api/v1/tasks/${id}/start`, { host: 'devbox', cwd: hostCwd, mode: 'default', message: `rake, ${how}` })
      expect(started.status, JSON.stringify(started.json)).toBe(202)
      ran[how] = { id, sid: String(started.json.sessionId) }
      await waitFor(() => turnsWith(c, ran[how].sid, `rake, ${how}`) > 0 || null, 120_000, `the ${how} session to answer`)
    }
    good(await raw('task_update', { id: ran.finished.id, phase: 'COMPLETE' }))
    await waitFor(() => {
      const held = (c.stores().sessions as { hashes?: Record<string, string> } | null)?.hashes ?? {}
      const row = replicaRows(c, 'SELECT * FROM tasks WHERE id = ?', path.join('tasks', 'tasks.sqlite'), ran.finished.id)[0]
      return RAN.every((how) => held[ran[how].sid]) && JSON.stringify(row ?? '').includes('COMPLETE') ? true : null
    }, 120_000, 'the host\'s copy to hold the three tasks')
    await stopIdle(ran.stopped.sid)
    await stopIdle(ran.finished.sid)
    expect(sessionCliPid(c, ran.running.sid)).not.toBe(0)
  }

  beforeAll(async () => {
    c = await startReplicaCluster({ plugin: PLUGIN })
    hostCwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
    token = await c.pairDevice('garden-phone')
    const meta = await c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: 'devbox', default_cwd: hostCwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
    await waitFor(() => (replicaKnowsDefaultHost(c, PROJECT, 'devbox') ? true : null), 120_000, 'the host\'s copy to hold the project')
    raw = jobCaller(await waitFor(() => jobDir(c), 180_000, 'the plugin job to run on the host'))
    good(await raw('task_list', { limit: 1 }))
    // While the primary answers, nothing is promised of this host.
    expect(good(await raw('task_start_check', { mode: 'bypass' })).result).not.toHaveProperty('starts_here')
    await ranBefore()
    const slept = c.sleepMac()
    await c.waitAway(token, undefined, { judged: true })
    const quietAt = slept.after + WINDOWS.quietMs + 1_000
    if (Date.now() < quietAt) await new Promise((r) => setTimeout(r, quietAt - Date.now()))
  }, 900_000)

  afterAll(async () => { await c?.stop() }, 120_000)

  it('asks whether it may start here, and finds no task for the item yet', async () => {
    keepLogs()
    const check = good(await call('task_start_check', 'task_start_check', { mode: 'bypass' }))
    expect(check.result).toMatchObject({ allowed: true, mode: 'bypass', caller: 'plugin-job', starts_here: true })
    const none = good(await call('task_list, none yet', 'task_list', { tags_any: 'garden:bed-1', fields: 'full', limit: 5 }))
    expect(none.result.tasks).toEqual([])
  }, 240_000)

  it('makes the task off outside services and starts its session here', async () => {
    keepLogs()
    const made = good(await call('task_create', 'task_create', item(1)))
    bed1 = idOf(made)
    bed1Sid = sidOf(made)
    expect(bed1).not.toBe('')
    expect(bed1Sid, JSON.stringify(made).slice(0, 1500)).not.toBe('')
    // The record says local from its first byte: every line of it in the journal, as a kind no older version takes.
    const lines = hostJournal(c).filter((r) => r.kind === 'task-create' && r.taskId === bed1)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ keyed: true, localOnly: true, private: true, actor: { kind: 'plugin-job', plugin: 'garden', job: 'worker' }, fields: { pinned: false } })
    await waitFor(() => hostStream(c, bed1Sid).some((l) => l.type === 'result'), 120_000, 'the session to answer')
  }, 240_000)

  it('reads it back by tag, id, session and conversation', async () => {
    keepLogs()
    const listed = good(await call('task_list, made here', 'task_list', { tags_any: 'garden:bed-1', fields: 'full', limit: 5 }))
    expect(listed.result.tasks.map((t: Answer) => t.id)).toEqual([bed1])
    expect(listed.result.tasks[0].source ?? 'local').toBe('local')
    const got = good(await call('task_get', 'task_get', { id: bed1 }))
    expect(got.result.task).toMatchObject({ id: bed1, source: 'local', pinned: false })
    const bulk = good(await call('task_get_bulk', 'task_get_bulk', { ids: [bed1] }))
    expect(JSON.stringify(bulk.result)).toContain(bed1)
    const ofTask = good(await call('api GET /api/sessions/task/:id', 'api', { method: 'GET', path: `/api/sessions/task/${bed1}` }))
    expect(ofTask.result.sessions).toEqual([expect.objectContaining({ claudeSessionId: bed1Sid, taskId: bed1, host: 'devbox', mode: 'bypass' })])
    const one = good(await call('api GET /api/sessions/:id', 'api', { method: 'GET', path: `/api/sessions/${bed1Sid}` }))
    expect(JSON.stringify(one.result)).toContain(bed1Sid)
    const from = new Date(Date.now() - 10 * 60_000).toISOString()
    const history = good(await call('task_history {since, before}', 'task_history', { id: bed1, since: from, before: new Date(Date.now() + 60_000).toISOString() }))
    expect(JSON.stringify(history.result)).toContain('water bed 1')
  }, 240_000)

  it('the same key and payload is the same task, after a restart of the host\'s server too; another payload conflicts', async () => {
    keepLogs()
    const again = good(await call('task_create, the item again', 'task_create', item(1), 'task_create'))
    // The very call again is answered as it was: its task and its session. Its server may be a new one since (below): then the key answers.
    expect([idOf(again), sidOf(again)]).toEqual([bed1, bed1Sid])
    expect(good(await call('task_create, same key, a new call id', 'task_create', item(1))).result).toMatchObject({ reused: true, id: bed1, next: expect.stringContaining('task_start') })
    const other = await call('task_create, same key, another payload', 'task_create', item(1, { description: 'Bed 1 is flooded' }))
    expect(other.ok).toBe(false)
    expect(other.code).toBe('idempotency_conflict')
    await c.restartReplica()
    await c.waitAway(token)
    const later = good(await call('task_create, the item again after a restart', 'task_create', item(1), 'task_create'))
    expect(later.result).toMatchObject({ reused: true })
    expect(idOf(later)).toBe(bed1)
    expect(hostJournal(c).filter((r) => r.kind === 'task-create')).toHaveLength(1)
    expect(new Set(hostJournal(c).filter((r) => r.kind === 'session').map((r) => r.sid))).toEqual(new Set([bed1Sid]))
  }, 420_000)

  it('starts a task whose create could not start it, once however often it asks', async () => {
    keepLogs()
    // Asked for on a machine that is not this one: the task is made, and the answer says it did not start.
    const made = await call('task_create on another machine', 'task_create', item(2, { host: 'newdev' }))
    const unstarted = good(await call('task_list, not started', 'task_list', { tags_any: 'garden:bed-2', fields: 'full', limit: 5 }))
    bed2 = String(unstarted.result.tasks[0]?.id ?? '')
    expect(bed2).not.toBe('')
    expect(made).toMatchObject({ ok: false, code: 'needs_leader', message: expect.stringContaining('did not start'), detail: { id: bed2, next: expect.stringContaining('task_start') } })
    const start = { id: bed2, message: 'water bed 2', cwd: hostCwd, host: 'devbox', mode: 'bypass', expect_reply: false, workspace: false }
    const started = good(await call('task_start', 'task_start', start))
    bed2Sid = sidOf(started)
    expect(bed2Sid).not.toBe('')
    await waitFor(() => hostStream(c, bed2Sid).some((l) => l.type === 'result'), 120_000, 'the second session to answer')
    good(await call('task_start again', 'task_start', start, 'task_start'))
    good(await call('task_start, a new call id', 'task_start', start))
    expect(new Set(hostJournal(c).filter((r) => r.kind === 'session' && r.taskId === bed2).map((r) => r.sid))).toEqual(new Set([bed2Sid]))
  }, 420_000)

  it('sends to it, finishes it, and sends to the finished one with force and a reason', async () => {
    keepLogs()
    const heard = (text: string) => waitFor(() => hostStream(c, bed1Sid).some((l) => l.type === 'result' && String(l.result).includes(text)), 120_000, `the session to hear "${text}"`)
    good(await call('task_send', 'task_send', { to: bed1, title: 'More water', text: 'bed 1 is still dry', expect_reply: false, wake: true }))
    await heard('bed 1 is still dry')
    good(await call('task_update tags', 'task_update', { id: bed1, tags: ['source:garden', 'garden:bed-1', 'garden:watered'] }))
    good(await call('task_update phase', 'task_update', { id: bed1, phase: 'COMPLETE' }))
    const refused = await call('task_send, finished, no force', 'task_send', { to: bed1, title: 'Dry again', text: 'bed 1 dried out', expect_reply: false, wake: true })
    expect(refused, JSON.stringify(refused).slice(0, 500)).toMatchObject({ ok: false, code: 'target_complete' })
    good(await call('task_send, forced', 'task_send', { to: bed1, title: 'Dry again', text: 'bed 1 dried out again', expect_reply: false, wake: true, force: true, reason: 'the item came back' }))
    await heard('bed 1 dried out again')
    const open = good(await call('task_get, after the forced one', 'task_get', { id: bed1 }))
    expect(open.result.task).toMatchObject({ phase: 'IN_PROGRESS' })
    good(await call('task_update reopen', 'task_update', { id: bed1, phase: 'IN_PROGRESS' }))
  }, 420_000)

  const words = (how: string) => `the third row is dry, ${how}`
  const note = (how: 'running' | 'stopped' | 'finished') => ({
    to: ran[how].id, title: 'Other row', text: words(how), expect_reply: false, wake: true,
    ...(how === 'finished' ? { force: true, reason: 'the row dried out again' } : {}),
  })

  it('sends to a task the primary made and ran here: into its running session, or starting its stopped one with it, once', async () => {
    keepLogs()
    const unforced = await call('task_send to one the primary finished, no force', 'task_send', { ...note('finished'), force: undefined, reason: undefined })
    expect(unforced.ok, JSON.stringify(unforced).slice(0, 500)).toBe(false)
    for (const how of RAN) {
      const sent = good(await call(`task_send to one the primary ran here, ${how}`, 'task_send', note(how)))
      expect(sent.result, how).toMatchObject({ targetSessionId: ran[how].sid, targetTaskId: ran[how].id })
      if (how === 'running') expect(sent.result, how).not.toHaveProperty('resumed')
      else expect(sent.result, how).toMatchObject({ resumed: true })
      await waitFor(() => turnsWith(c, ran[how].sid, words(how)) > 0 || null, 120_000, `the ${how} session to hear it`)
      // The very call again (its answer lost) is answered, and written no second time.
      good(await call(`task_send again, ${how}`, 'task_send', note(how), `task_send to one the primary ran here, ${how}`))
      expect([deliveries(c, ran[how].sid, words(how)), turnsWith(c, ran[how].sid, words(how))], how).toEqual([1, 1])
    }
    expect(good(await call('task_get of the finished one', 'task_get', { id: ran.finished.id })).result.task).toMatchObject({ phase: 'IN_PROGRESS' })
  }, 420_000)

  it('a task whose session is on another machine is refused with the reason, and nothing is kept', async () => {
    keepLogs()
    const before = hostJournal(c).length
    const no = await call('task_send, its session on another machine', 'task_send', { to: c.ids.board, title: 'Other row', text: 'the other row is dry', expect_reply: false, wake: true })
    process.stdout.write(`OTHER MACHINE ${JSON.stringify(no)}\n`)
    expect(no, JSON.stringify(no)).toMatchObject({ ok: false, code: 'needs_leader' })
    expect(hostJournal(c)).toHaveLength(before)
  }, 240_000)

  it('pins it, names its tier and unpins it', async () => {
    keepLogs()
    good(await call('task_pin_set true', 'task_pin_set', { id: bed1, pinned: true }))
    good(await call('task_focus_tier_set', 'task_focus_tier_set', { id: bed1, tier: 'focus' }))
    good(await call('task_pin_set false', 'task_pin_set', { id: bed1, pinned: false }))
    good(await call('task_update project', 'task_update', { id: bed2, project: PROJECT }))
  }, 240_000)

  it('the primary back holds one task and one session per item, private, under its own key', async () => {
    keepLogs()
    c.wakeMac()
    await c.waitBack(token)
    const rows = await waitFor(() => {
      const tasks = macTasks(c).filter((t) => String(t.title).startsWith('Water bed '))
      const sessions = macSessions(c).filter((s) => s.task_id === bed1 || s.task_id === bed2)
      return tasks.length === 2 && sessions.length === 2 ? { tasks, sessions } : null
    }, 180_000, 'the primary to hold both tasks and their sessions')
    expect(rows.tasks.map((t) => t.id).sort()).toEqual([bed1, bed2].sort())
    expect(rows.sessions.map((s) => s.claude_session_id).sort()).toEqual([bed1Sid, bed2Sid].sort())
    let phase = ''
    await waitFor(async () => {
      phase = String(((await c.mac('GET', `/api/tasks/${bed1}`)).json as Answer).task?.phase)
      return phase === 'IN_PROGRESS' ? true : null
    }, 60_000, 'the primary to hold the last phase').catch((err) => { throw new Error(`${String(err)} (it holds ${phase})`) })
    for (const id of [bed1, bed2]) {
      const r = await c.mac('GET', `/api/tasks/${id}`)
      expect((r.json as Answer).task).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', by: 'user' } })
      expect((r.json as Answer).task.pinned ?? false).toBe(false)
    }
    expect(macConflicts(c).filter((e) => e.taskId === bed1 || e.taskId === bed2)).toEqual([])
    // The item asked for again, now of the primary: its own ledger knows the key.
    const heard = () => hostStream(c, bed1Sid).filter((l) => l.type === 'result' && String(l.result).includes('water bed 1')).length
    const before = heard()
    for (const [what, step] of [['the item again, the primary back', 'task_create'], ['same key, a new call id, the primary back', undefined]] as const) {
      const again = good(await call(`task_create, ${what}`, 'task_create', item(1), step))
      expect(again.result, what).toMatchObject({ reused: true, id: bed1 })
    }
    expect(macTasks(c).filter((t) => t.title === 'Water bed 1')).toHaveLength(1)
    // The rest of the item's calls again, each under its first id: every one is answered, and nothing runs twice.
    const sessionsBefore = macSessions(c).length
    for (const [step, name, args] of [
      ['task_start_check', 'task_start_check', { mode: 'bypass' }], ['task_update tags', 'task_update', { id: bed1, tags: ['source:garden', 'garden:bed-1', 'garden:watered'] }],
      ['task_pin_set false', 'task_pin_set', { id: bed1, pinned: false }], ['task_send', 'task_send', { to: bed1, title: 'More water', text: 'bed 1 is still dry', expect_reply: false, wake: true }],
    ] as Array<[string, string, Record<string, unknown>]>) good(await call(`${step}, the primary back`, name, args, step))
    expect(heard()).toBe(before)
    // What it sent to the tasks the primary ran here: asked again of the primary, still written once, in the one session each has.
    for (const how of RAN) {
      const back = good(await call(`task_send to the ${how} one, the primary back`, 'task_send', note(how), `task_send to one the primary ran here, ${how}`))
      expect(back.result, how).toMatchObject({ duplicate: true })
      expect(macSessions(c).filter((s) => s.task_id === ran[how].id).map((s) => s.claude_session_id), how).toEqual([ran[how].sid])
    }
    // Open again on the primary too; its session answered since, so the turn's end may have moved it on.
    expect(['IN_PROGRESS', 'NEED_ACTION']).toContain(((await c.mac('GET', `/api/tasks/${ran.finished.id}`)).json as Answer).task?.phase)
    for (const how of RAN) expect([deliveries(c, ran[how].sid, words(how)), turnsWith(c, ran[how].sid, words(how))], how).toEqual([1, 1])
    expect(macConflicts(c).filter((e) => RAN.some((how) => e.taskId === ran[how].id))).toEqual([])
    expect(macSessions(c)).toHaveLength(sessionsBefore)
  }, 420_000)
})
