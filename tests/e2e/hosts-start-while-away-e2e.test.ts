/**
 * A task the primary made, placed on devbox, started there by a plugin's job while the primary is away
 * (the experiment `hosts_start_while_away`), every piece a real process: the primary, the cloud companion that
 * leads devbox meanwhile, devbox's own Walnut server and its process manager, and a mock CLI (the cluster of
 * tests/helpers/host-judge-cluster.ts, the plugin of tests/helpers/plugin-job-rig.ts):
 *
 *   refused   a task the primary started itself a moment before it went away is not started on devbox
 *   started   the job's start runs at once on devbox, once, in the job's own mode; asked again it is that
 *             start; the companion wrote down which machine it gave it to, and the phone lists the session
 *   back      the primary takes the session over: one task, one session, nothing listed as a conflict
 *   half way  the primary comes back while a CLI is still coming up on devbox: its own start of that task
 *             waits, and the task ends with devbox's one session
 *
 * The garden and its beds are made up. An older primary is tests/providers/offline-journal-given-starts.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHostJudgeCluster, type HostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { waitFor, WINDOWS } from '../helpers/replica-cluster.js'
import { hostJournal, hostStream, macSessions, macTasks, replicaKnowsDefaultHost, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { jobCaller, jobDir, jobPlugin, macConflicts, stepCallId } from '../helpers/plugin-job-rig.js'

const HOST_KEY = 'devbox'
const PROJECT = 'Garden beds'

describe('a job on devbox starts the primary\'s tasks while the primary is away', () => {
  let h: HostJudgeCluster
  let job: ReturnType<typeof jobCaller>
  let cwd = ''
  const bed: Record<'dry' | 'taken' | 'slow', string> = { dry: '', taken: '', slow: '' }
  const sid: Record<string, string> = {}
  /** While it is there, no CLI of a start made on devbox comes up. */
  const hold = path.join(os.tmpdir(), `hold-start-${process.pid}-${Date.now()}`)
  const fail = (err: unknown) => {
    const file = writeClusterLogs(h.c, 'hosts-start-while-away')
    const starts = `${h.companion?.log() ?? ''}\n${h.macLog()}`.split('\n').filter((l) => /start of|given|companion journal|adopt/i.test(l)).slice(-25).join('\n')
    throw new Error(`${String(err)}\nlogs at ${file}\n--- starts ---\n${starts}\n--- replica ---\n${h.c.logs().replica.slice(-3000)}`)
  }
  const start = (id: string, message: string) => job('task_start', { id, message, mode: 'default', expect_reply: false, _call_id: stepCallId(`start-${id}`) })
  const sessionsOf = (id: string) => macSessions(h.c).filter((s) => s.task_id === id).map((s) => String((s as { claude_session_id: unknown }).claude_session_id))
  /** The companion said yes to the start of `id` on devbox. */
  const given = (id: string) => h.companion!.log().split('\n').some((l) => l.includes('a start of the Mac') && l.includes(id) && /"given":\s*true/.test(l))
  const answered = (s: string, text: string) => hostStream(h.c, s).filter((l) => l.type === 'result' && String(l.result).includes(text)).length

  beforeAll(async () => {
    h = await startHostJudgeCluster({
      companion: true, backupLeader: true, plugin: jobPlugin({ id: 'garden', name: 'Garden' }),
      macExperiments: ['companion_starts_sessions', 'hosts_start_while_away'], hostEnv: { WALNUT_TEST_HOLD_HOST_START: hold },
    })
    cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const meta = await h.c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: HOST_KEY, default_cwd: cwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
    for (const name of Object.keys(bed) as Array<keyof typeof bed>) {
      const r = await h.c.mac('POST', '/api/tasks', { title: `Water the ${name} bed`, project: PROJECT, description: 'Row 3 is dry' })
      expect(r.status, JSON.stringify(r.json)).toBeLessThan(300)
      bed[name] = String((r.json as { task: { id: string } }).task.id)
    }
    await waitFor(() => (replicaKnowsDefaultHost(h.c, PROJECT, HOST_KEY) ? true : null), 120_000, 'devbox\'s copy to hold the project').catch(fail)
    await waitFor(async () => (await h.host('/companion')).linked, 180_000, 'devbox to link the companion').catch(fail)
    job = jobCaller(await waitFor(() => jobDir(h.c), 180_000, 'the plugin job to run on devbox').catch(fail) as string)
    for (const id of Object.values(bed)) await waitFor(async () => ((await h.phone('GET', `/api/v1/tasks/${id}`)).status === 200 ? true : null), 120_000, 'the companion to hold each bed').catch(fail)
    // The primary drains the companion's journal once with the kinds it takes, and says its copies are whole.
    await new Promise((r) => setTimeout(r, 20_000))
    // The primary's own start, on its own machine, and the lid closes at once.
    const mine = await h.c.mac('POST', `/api/v1/tasks/${bed.taken}/start`, { message: 'water the taken bed', host: '__local__', cwd: h.c.macCwd, no_workspace: true })
    expect(mine.status, JSON.stringify(mine.json)).toBeLessThan(300)
    h.c.sleepMac()
    // Past the takeover window the companion leads devbox.
    await new Promise((r) => setTimeout(r, WINDOWS.takeoverMs + 10_000))
  }, 900_000)
  afterAll(async () => { fs.rmSync(hold, { force: true }); await h?.stop() }, 180_000)

  it('one the primary started itself right before it went away: refused, with words, and nothing starts or is kept', async () => {
    const r = await start(bed.taken, 'water the taken bed')
    expect(r.ok, JSON.stringify(r).slice(0, 800)).toBe(false)
    expect(JSON.stringify(r), JSON.stringify(r).slice(0, 800)).toMatch(/your Mac/i)
    expect(hostJournal(h.c).filter((x) => x.taskId === bed.taken)).toEqual([])
  }, 120_000)

  it('the first start of one with no session runs on devbox at once, in the job\'s words, once however often it is asked', async () => {
    const r = await start(bed.dry, 'water the dry bed')
    if (!r.ok) fail(JSON.stringify(r).slice(0, 1500))
    sid.dry = String(r.result.sessionId ?? r.result.execution?.sessionId ?? '')
    expect(sid.dry, JSON.stringify(r).slice(0, 1500)).not.toBe('')
    await waitFor(() => (answered(sid.dry, 'water the dry bed') ? true : null), 120_000, 'its first answer').catch(fail)
    const again = await start(bed.dry, 'water the dry bed')
    expect(again.ok, JSON.stringify(again).slice(0, 800)).toBe(true)
    expect(String(again.result.sessionId ?? again.result.execution?.sessionId ?? sid.dry)).toBe(sid.dry)
    expect(answered(sid.dry, 'water the dry bed')).toBe(1)
    const runs = hostJournal(h.c).filter((x) => x.sid === sid.dry && x.taskId === bed.dry)
    expect(runs).toEqual([expect.objectContaining({ kind: 'session', run: 'task', primaryTask: true, given: true, actor: expect.objectContaining({ plugin: 'garden', job: 'worker' }) })])
    await waitFor(async () => {
      const list = (await h.phone('GET', '/api/v1/sessions')).json.sessions as Array<{ id: string; task_id: string }> | undefined
      return list?.some((s) => s.id === sid.dry && s.task_id === bed.dry) ? true : null
    }, 60_000, 'the phone to list it').catch(fail)
  }, 400_000)

  it('the primary comes back while another CLI is still coming up there: its own start waits, and each task has devbox\'s one session', async () => {
    fs.writeFileSync(hold, '')
    const coming = start(bed.slow, 'water the slow bed')
    await waitFor(() => (given(bed.slow) ? true : null), 60_000, 'the companion to give the slow bed to devbox').catch(fail)
    // The yes is there, and the CLI is held.
    await new Promise((r) => setTimeout(r, 2_000))
    expect(hostJournal(h.c).filter((x) => x.taskId === bed.slow), 'its CLI is held, so no record of it yet').toEqual([])
    h.c.wakeMac()
    // The one that is up is the task's as soon as that journal is read; the other is waited for.
    await waitFor(() => (sessionsOf(bed.dry).length ? true : null), 240_000, 'the primary to take the dry bed\'s session').catch(fail)
    const mine = await h.c.mac('POST', `/api/v1/tasks/${bed.slow}/start`, { message: 'water it from here', no_workspace: true })
    expect(mine.status, JSON.stringify(mine.json)).toBeLessThan(300)
    if (sessionsOf(bed.slow).length) fail(`started beside it: ${JSON.stringify(macSessions(h.c).filter((x) => x.task_id === bed.slow)).slice(0, 1200)}; answered ${JSON.stringify(mine.json).slice(0, 600)}`)
    fs.rmSync(hold, { force: true })
    const r = await coming
    if (!r.ok) fail(JSON.stringify(r).slice(0, 1500))
    sid.slow = String(r.result.sessionId ?? r.result.execution?.sessionId ?? '')
    await waitFor(() => (sessionsOf(bed.slow).length ? true : null), 240_000, 'the primary to take the slow bed\'s session').catch(fail)
    // Long enough for a second one to show, had the primary's own start gone out.
    await new Promise((res) => setTimeout(res, 15_000))
    expect(sessionsOf(bed.slow)).toEqual([sid.slow])
    expect(sessionsOf(bed.dry)).toEqual([sid.dry])
    expect(sessionsOf(bed.taken)).toHaveLength(1)
    expect(macTasks(h.c).filter((t) => t.project === PROJECT)).toHaveLength(3)
    expect(macConflicts(h.c).filter((e) => Object.values(bed).includes(String(e.taskId)))).toEqual([])
  }, 700_000)
})
