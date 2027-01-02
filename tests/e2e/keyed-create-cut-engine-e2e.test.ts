/**
 * A task whose session the primary started on devbox on another engine, and was gone before anything told so but
 * devbox's process manager; a plugin's job on devbox then asks for a start of it that names no engine, in a project
 * of Claude Code's. The task has its session, so none is started beside it (offline-host-core.ts taskStarted):
 *
 *   the create    a keyed create the primary was cut in right after the worker came up: asked again on devbox, then
 *                 started by its id as a new call
 *   the start     a start of a task of the primary's own whose answer was lost (`last_start` unconfirmed), asked for
 *                 once the companion leads devbox (the experiment `hosts_start_while_away`)
 *
 * Every piece a real process, the engine a scripted adapter (host-judge-cluster.ts). The garden is made up.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startHostJudgeCluster, type HostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { ROOT, waitFor, WINDOWS } from '../helpers/replica-cluster.js'
import { hostJournal, keepLogsOnFailure, macSessions, macTasks, replicaKnowsDefaultHost } from '../helpers/replica-cluster-reads.js'
import { jobCaller, jobDir, jobPlugin } from '../helpers/plugin-job-rig.js'

const PROJECT = 'Garden beds'
type Answer = Record<string, any>

/** Boot code of the primary: the answer to a worker's start waits while `hold-engine` is there, and is lost while `lose-engine` is. */
const ENGINE_BOOT = `
{
  const eFs = await import('node:fs'), ePath = await import('node:path')
  const eDir = ePath.join(process.env.OPEN_WALNUT_HOME ?? '', '..')
  const { DaemonConnection } = await import(${JSON.stringify(path.join(ROOT, 'src/providers/daemon-connection.ts'))})
  const send = DaemonConnection.prototype.send
  DaemonConnection.prototype.send = async function (cmd, ...a) {
    const r = await send.call(this, cmd, ...a)
    if (cmd !== 'acpStart') return r
    eFs.appendFileSync(ePath.join(eDir, 'engine-answers'), JSON.stringify({ ok: r.ok, sid: a[0]?.sid, task: a[0]?.taskId, error: r.error }) + '\\n')
    while (eFs.existsSync(ePath.join(eDir, 'hold-engine'))) await new Promise((res) => setTimeout(res, 20))
    if (eFs.existsSync(ePath.join(eDir, 'lose-engine'))) throw new Error('daemon command timeout: acpStart (the test lost its answer)')
    return r
  }
}
`

describe('a start beside a session of another engine the primary started on devbox', () => {
  let h: HostJudgeCluster
  let job: ReturnType<typeof jobCaller>
  let cwd = ''
  let fern = ''
  const file = (name: string) => path.join(path.dirname(h.c.macData), name)
  const workers = (): Answer[] => { try { return fs.readFileSync(file('engine-answers'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Answer) } catch { return [] } }
  const ofTask = (id: string) => macSessions(h.c).filter((s) => s.task_id === id) as Answer[]
  /** The sessions this host started itself for the task: each has its record in the host's journal. */
  const startedHere = (id: string) => hostJournal(h.c).filter((r) => r.kind === 'session' && r.taskId === id)

  beforeAll(async () => {
    h = await startHostJudgeCluster({
      macSwitch: false, macAcp: true, companion: true, backupLeader: true, plugin: jobPlugin({ id: 'garden', name: 'Garden' }),
      macExperiments: ['companion_starts_sessions', 'hosts_start_while_away'], macConfigExtra: ['session_limits:', '  devbox: 20'], macBootExtra: ENGINE_BOOT,
    })
    cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const meta = await h.c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: 'devbox', default_cwd: cwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
    await waitFor(() => (replicaKnowsDefaultHost(h.c, PROJECT, 'devbox') ? true : null), 120_000, 'devbox\'s copy to hold the project')
    await waitFor(async () => (await h.host('/companion')).linked, 180_000, 'devbox to link the companion')
    job = jobCaller(await waitFor(() => jobDir(h.c), 180_000, 'the plugin job to run on devbox'))
    // The primary drains the companion's journal once with the kinds it takes, and says its copies are whole.
    await new Promise((r) => setTimeout(r, 20_000))
  }, 900_000)
  afterAll(async () => { for (const f of ['hold-engine', 'lose-engine']) { try { fs.rmSync(file(f), { force: true }) } catch { /* no cluster */ } } await h?.stop() }, 180_000)

  // A case that failed half way leaves the next one a primary that answers.
  afterEach(() => { if (h?.c.asleep()) h.c.wakeMac() })

  it('a start whose answer was lost: once the companion leads, a new start of the task makes no second session', async () => {
    keepLogsOnFailure(() => h.c, 'engine-start-lost')
    const made = await h.c.mac('POST', '/api/tasks', { title: 'Water the fern bed', project: PROJECT, description: 'Row 3 is dry' })
    fern = String(made.json.task.id)
    fs.writeFileSync(file('lose-engine'), '')
    const mine = await h.c.mac('POST', `/api/v1/tasks/${fern}/start`, { message: 'water the fern bed', host: 'devbox', cwd, engine: 'codex', no_workspace: true })
    process.stdout.write(`LOST ${mine.status} ${JSON.stringify(mine.json).slice(0, 500)}\n`)
    fs.rmSync(file('lose-engine'), { force: true })
    expect(workers().filter((w) => w.task === fern), 'its worker came up on devbox').toEqual([expect.objectContaining({ ok: true })])
    await waitFor(async () => (((await h.phone('GET', `/api/v1/tasks/${fern}`)).status === 200) ? true : null), 120_000, 'the companion to hold the bed')
    expect(JSON.parse(String((macTasks(h.c).find((t) => t.id === fern) as Answer).payload)).last_start, 'the primary could not confirm its start').toMatchObject({ state: 'unconfirmed' })
    // Past the beat that says the companion's copy is whole.
    await new Promise((r) => setTimeout(r, 15_000))
    h.c.sleepMac()
    await new Promise((r) => setTimeout(r, WINDOWS.takeoverMs + 10_000))
    const r = await job('task_start', { id: fern, message: 'water the fern bed', mode: 'default', expect_reply: false })
    process.stdout.write(`START ${JSON.stringify(r).slice(0, 700)}\n`)
    expect(r, JSON.stringify(r).slice(0, 800)).toMatchObject({ ok: false, code: 'start_unconfirmed', message: expect.stringContaining('on another engine') })
    expect(startedHere(fern)).toEqual([])
  }, 400_000)

  it('a keyed create cut before its copy came: asked again and then started by its id, it has the primary\'s one session', async () => {
    keepLogsOnFailure(() => h.c, 'engine-create-cut')
    await waitFor(async () => ((await h.c.mac('GET', '/api/tasks')).status === 200 ? true : null), 60_000, 'the primary to answer again')
    await new Promise((r) => setTimeout(r, WINDOWS.takeoverMs))
    const args = { title: 'Water the moss bed', project: PROJECT, description: 'Row 4 is dry', local: true, pinned: false, idempotency_key: 'garden:bed-moss', message: 'water the moss bed', cwd, host: 'devbox', mode: 'bypass', engine: 'codex', expect_reply: false, workspace: false }
    const before = workers().length
    fs.writeFileSync(file('hold-engine'), '')
    const first = job('task_create', args)
    await waitFor(() => (workers().length > before ? true : null), 120_000, 'its worker to come up on devbox', 20)
    h.c.sleepMac()
    const at = Date.now()
    fs.rmSync(file('hold-engine'), { force: true })
    const lost = await first
    expect(lost).toMatchObject({ ok: false, code: 'hub_timeout' })
    if (Date.now() - at < WINDOWS.quietMs + 1_000) await new Promise((r) => setTimeout(r, WINDOWS.quietMs + 1_000 - (Date.now() - at)))
    const again = await job('task_create', args)
    process.stdout.write(`AGAIN ${JSON.stringify(again).slice(0, 900)}\n`)
    const id = String(workers().at(-1)!.task)
    const r = await job('task_start', { id, message: 'water the moss bed', cwd, host: 'devbox', mode: 'bypass', expect_reply: false })
    process.stdout.write(`START ${JSON.stringify(r).slice(0, 700)}\n`)
    expect(r.ok, JSON.stringify(r).slice(0, 800)).toBe(false)
    expect(startedHere(id)).toEqual([])
    h.c.wakeMac()
    await waitFor(() => (ofTask(id).length ? true : null), 120_000, 'the primary to hold its own session of the bed')
    await new Promise((res) => setTimeout(res, 8_000))
    expect(ofTask(id)).toHaveLength(1)
    expect((await h.mac(`/row?sid=${ofTask(id)[0]!.claude_session_id}`)).row).toMatchObject({ engine: 'codex' })
    expect(macTasks(h.c).filter((t) => t.title === 'Water the moss bed')).toHaveLength(1)
  }, 400_000)
})
