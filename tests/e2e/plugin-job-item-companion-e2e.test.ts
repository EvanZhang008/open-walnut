/**
 * The session of a task a plugin's worker made on its host while the primary is away, with the cloud
 * companion leading that host meanwhile, every piece a real process (the cluster of
 * tests/helpers/host-judge-cluster.ts with its companion, the plugin of tests/helpers/plugin-job-rig.ts):
 *
 *   made      the worker's task_create (private, keyed) makes the task on the host and starts it there
 *   listed    the host tells the companion that leads it (`leader.sessions`, core/leader/host-started.ts), so
 *             the phone lists the session and its task, the task marked local, and reads what it said
 *   operated  the phone's message reaches it once, its stop ends a turn, its answer settles a prompt, all of
 *             it with the primary still away; a change of the task itself waits for the primary, said so
 *   back      the primary holds one task and one session, private, with nothing listed as a conflict, and the
 *             phone lists each once, by the primary's own record
 *
 * The plugin (garden) and its items are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { startHostJudgeCluster, type HostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { waitFor, WINDOWS } from '../helpers/replica-cluster.js'
import { hostStream, macSessions, macTasks, replicaKnowsDefaultHost, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { jobCaller, jobDir, jobPlugin, macConflicts, stepCallId } from '../helpers/plugin-job-rig.js'

const HOST_KEY = 'devbox'
const PROJECT = 'Garden beds'

describe('people talk with the session of an item taken while the primary is away', () => {
  let h: HostJudgeCluster
  let raw: ReturnType<typeof jobCaller>
  /** A step of the item, under the call id a worker gives it: the same when the item comes again. */
  const call = (name: string, args: Record<string, unknown>) => raw(name, { ...args, _call_id: stepCallId(name) })
  let cwd = ''
  let taskId = ''
  let sid = ''
  let endedTask = ''
  let endedSid = ''
  const mid = () => `qm-mobile-${crypto.randomBytes(6).toString('hex')}`
  const fail = (err: unknown) => {
    const file = writeClusterLogs(h.c, 'plugin-job-item-companion')
    const jobs = h.macLog().split('\n').filter((l) => /plugin.?job/i.test(l)).slice(-20).join('\n')
    throw new Error(`${String(err)}\nlogs at ${file}\n--- plugin jobs on the primary ---\n${jobs}\n--- companion ---\n${h.companion?.log().slice(-6000)}\n--- replica ---\n${h.c.logs().replica.slice(-4000)}`)
  }
  const answers = (text: string) => hostStream(h.c, sid).filter((l) => l.type === 'result' && String(l.result).includes(text)).length
  const item = () => ({
    title: 'Water bed 1', project: PROJECT, description: 'Bed 1 is dry', tags: ['garden:bed-1'], local: true, pinned: false, idempotency_key: 'garden:bed-1',
    message: 'water bed 1', cwd, host: HOST_KEY, mode: 'default', expect_reply: false, workspace: false,
  })

  beforeAll(async () => {
    h = await startHostJudgeCluster({ companion: true, backupLeader: true, plugin: jobPlugin({ id: 'garden', name: 'Garden' }) })
    cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const meta = await h.c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: HOST_KEY, default_cwd: cwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
    await waitFor(() => (replicaKnowsDefaultHost(h.c, PROJECT, HOST_KEY) ? true : null), 120_000, 'the host\'s copy to hold the project').catch(fail)
    await waitFor(async () => (await h.host('/companion')).linked, 180_000, 'the host to link the companion').catch(fail)
    raw = jobCaller(await waitFor(() => jobDir(h.c), 180_000, 'the plugin job to run on the host').catch(fail) as string)
    h.c.sleepMac()
    // Past the takeover window the companion leads the host.
    await new Promise((r) => setTimeout(r, WINDOWS.takeoverMs + 10_000))
  }, 900_000)
  afterAll(async () => { await h?.stop() }, 180_000)

  it('the worker\'s create makes it and starts it on the host with the companion leading, and asked again it is the same task', async () => {
    // The companion leads, and this host still makes and starts its own call's task itself.
    expect(await call('task_start_check', { mode: 'default' })).toMatchObject({ ok: true, result: { allowed: true, starts_here: true } })
    const made = await call('task_create', item())
    expect(made.ok, JSON.stringify(made).slice(0, 1500)).toBe(true)
    taskId = String(made.result.id ?? made.result.task?.id)
    sid = String(made.result.sessionId ?? made.result.execution?.sessionId ?? '')
    expect(sid, JSON.stringify(made).slice(0, 1500)).not.toBe('')
    await waitFor(() => (answers('water bed 1') ? true : null), 120_000, 'its first answer').catch(fail)
    expect(await call('task_create', item())).toMatchObject({ ok: true, result: { id: taskId, sessionId: sid } })
    expect(await raw('task_create', item())).toMatchObject({ ok: true, result: { reused: true, id: taskId } })
  }, 400_000)

  it('the phone lists the session and its task before the primary is back, the task local, and reads what it said', async () => {
    const row = await waitFor(async () => {
      const r = await h.phone('GET', '/api/v1/sessions')
      return r.status === 200 ? (r.json.sessions as Array<{ id: string }>).filter((s) => s.id === sid)[0] ?? null : null
    }, 60_000, 'the phone\'s list to show the session').catch(fail)
    expect(row).toMatchObject({ host: HOST_KEY, task_id: taskId, project: PROJECT })
    const tasks = await h.phone('GET', '/api/v1/tasks')
    expect((tasks.json.tasks as Array<{ id: string }>).filter((t) => t.id === taskId)).toEqual([expect.objectContaining({ title: 'Water bed 1', project: PROJECT })])
    const one = await h.phone('GET', `/api/v1/tasks/${taskId}`)
    expect(one.status, JSON.stringify(one.json)).toBe(200)
    expect(one.json.task).toMatchObject({ id: taskId, source: 'local', sync_hold: { state: 'chosen', by: 'user' }, session_id: sid })
    expect((await h.phone('GET', `/api/v1/tasks/${taskId}/sessions`)).json.sessions).toHaveLength(1)
    const d = await h.phone('GET', `/api/v1/sessions/${sid}`)
    expect(d.status, JSON.stringify(d.json)).toBe(200)
    const said = await h.phone('GET', `/api/v1/sessions/${sid}/transcript?fresh=1`)
    expect(said.status, JSON.stringify(said.json).slice(0, 600)).toBe(200)
    expect(JSON.stringify(said.json)).toContain('water bed 1')
    // Nothing of the task is written here: its changes are the primary's.
    const change = await h.phone('PATCH', `/api/v1/tasks/${taskId}`, { title: 'Water bed 9' })
    expect(change.status, JSON.stringify(change.json)).toBe(503)
    expect(change.json.error).toMatchObject({ code: 'needs_leader', why: 'made_while_away' })
  }, 200_000)

  it('the phone\'s message reaches it once, its stop ends a turn, and its answer settles a prompt, the primary still away', async () => {
    const id = mid()
    for (let i = 0; i < 2; i++) {
      const sent = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND from the phone', messageId: id })
      expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    }
    await waitFor(() => (answers('ROUND from the phone') ? true : null), 120_000, 'the answer to the phone').catch(fail)
    expect(answers('ROUND from the phone')).toBe(1)

    const gate = path.join(h.c.base, 'never-released')
    expect((await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: `please hold until ${gate}`, messageId: mid() })).status).toBe(202)
    await waitFor(async () => ((await h.phone('GET', `/api/v1/sessions/${sid}`)).json.session?.process_status === 'running' ? true : null), 60_000, 'the held turn to run').catch(fail)
    const stop = await h.phone('POST', `/api/v1/sessions/${sid}/interrupt`, {})
    expect(stop.status, JSON.stringify(stop.json)).toBe(200)
    await waitFor(() => (answers('interrupted') ? true : null), 60_000, 'the held turn to end').catch(fail)

    expect((await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'please run make check', messageId: mid() })).status).toBe(202)
    const prompt = await waitFor(async () => (await h.phone('GET', `/api/v1/sessions/${sid}`)).json.pendingPermissions?.[0] ?? null, 60_000, 'the prompt on the phone').catch(fail)
    const a = await h.phone('POST', `/api/v1/sessions/${sid}/permission`, { requestId: (prompt as { requestId: string }).requestId, allow: true })
    expect(a.status, JSON.stringify(a.json)).toBe(200)
    await waitFor(() => (answers('ran make check') ? true : null), 60_000, 'the tool to run').catch(fail)
  }, 400_000)

  it('a session that ends while the primary is away: the phone shows it stopped, still one, and it is the task\'s when the primary is back', async () => {
    // A call of its own: the step's id is the first item's.
    const other = await raw('task_create', { ...item(), title: 'Water bed 2', message: 'water bed 2', idempotency_key: 'garden:bed-2' })
    expect(other.ok, JSON.stringify(other).slice(0, 1500)).toBe(true)
    endedTask = String(other.result.id ?? other.result.task?.id)
    endedSid = String(other.result.sessionId ?? other.result.execution?.sessionId ?? '')
    await waitFor(async () => ((await h.phone('GET', '/api/v1/sessions')).json.sessions?.some((s: { id: string }) => s.id === endedSid) ? true : null), 60_000, 'the phone to list it').catch(fail)
    const stop = await h.phone('POST', `/api/v1/sessions/${endedSid}/terminate`, {})
    expect(stop.status, JSON.stringify(stop.json)).toBe(200)
    const rows = await waitFor(async () => {
      const of = ((await h.phone('GET', '/api/v1/sessions')).json.sessions as Array<{ id: string; process_status: string }>).filter((s) => s.id === endedSid)
      return of.length === 1 && of[0]!.process_status === 'stopped' ? of : null
    }, 60_000, 'the phone to show it stopped').catch(fail)
    expect(rows).toHaveLength(1)
  }, 300_000)

  it('the primary back holds one task and one session, private', async () => {
    h.c.wakeMac()
    const mine = await waitFor(() => {
      const s = macSessions(h.c).filter((x) => x.task_id === taskId)
      return s.length ? s : null
    }, 240_000, 'the primary to hold the session').catch(fail)
    expect((mine as Array<{ claude_session_id: string }>).map((s) => s.claude_session_id)).toEqual([sid])
    expect(macTasks(h.c).filter((t) => t.title === 'Water bed 1').map((t) => t.id)).toEqual([taskId])
    const r = await h.c.mac('GET', `/api/tasks/${taskId}`)
    expect((r.json as { task: unknown }).task).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', by: 'user' } })
    expect(macConflicts(h.c).filter((e) => e.taskId === taskId)).toEqual([])
    expect(await call('task_create', item())).toMatchObject({ ok: true, result: { reused: true, id: taskId } })
    // The companion hears of both from the primary's copy now: each once.
    const once = await waitFor(async () => {
      const [ss, ts] = [await h.phone('GET', '/api/v1/sessions'), await h.phone('GET', '/api/v1/tasks')]
      const n = [ss.json.sessions?.filter((x: { id: string }) => x.id === sid).length, ts.json.tasks?.filter((x: { id: string }) => x.id === taskId).length]
      return n[0] === 1 && n[1] === 1 ? n : null
    }, 120_000, 'the phone to list each once').catch(fail)
    expect(once).toEqual([1, 1])
    // The one that ended meanwhile: the same task's, once, and it runs nowhere.
    const ended = await waitFor(() => { const s = macSessions(h.c).filter((x) => x.task_id === endedTask); return s.length ? s : null }, 120_000, 'the primary to hold the ended session').catch(fail)
    expect((ended as Array<{ claude_session_id: string }>).map((s) => s.claude_session_id)).toEqual([endedSid])
    const shown = await waitFor(async () => {
      const of = ((await h.phone('GET', '/api/v1/sessions')).json.sessions as Array<{ id: string; process_status: string }>).filter((s) => s.id === endedSid)
      return of.length === 1 && of[0]!.process_status === 'stopped' ? of : null
    }, 120_000, 'the phone to show the ended one once').catch(fail)
    expect(shown).toHaveLength(1)
  }, 400_000)
})
