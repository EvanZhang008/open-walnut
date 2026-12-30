/**
 * Every kind of task moves between two hosts, over the real route and real daemons on both sides
 * (tests/helpers/replica-cluster.ts: a Mac server, devbox behind a link the test can cut; the CLI is
 * the cluster's mock). The parts are pinned one by one in tests/core/sessions/task-move.test.ts.
 *
 *   M1  a task that never started: its files go to devbox, nothing runs, and its start then runs there
 *   M2  a finished task moves and stays finished: its new session gets no turn
 *   M3  devbox drops out: its task goes on on the Mac with no file; devbox answers again and what the
 *       task had left there comes, beside what it made meanwhile, and its session is told once
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, startReplicaCluster, waitFor, type ReplicaCluster } from '../helpers/replica-cluster.js'
import { hostStream } from '../helpers/replica-cluster-reads.js'
import { gitChildEnv } from '../../src/lib/git-env.js'
import { HOST_GONE_AFTER_MS } from '../../src/core/sessions/host-lost.js'

const RUN = !!BUN && process.platform !== 'win32'

describe.skipIf(!RUN)('every kind of task moves, every piece a real process', () => {
  let c: ReplicaCluster
  const say = (what: string) => `${what}\n--- mac ---\n${c.logs().mac.slice(-6000)}`
  const dirOn = (side: 'mh' | 'hh', id: string) => path.join(c.base, side, '.local', 'state', 'open-walnut', 'tasks', id)
  const task = async (id: string) => (await c.mac('GET', `/api/tasks/${id}`)).json.task as Record<string, any>
  const session = async (sid: string) => (await c.mac('GET', `/api/sessions/${sid}`)).json.session as Record<string, any>
  const make = async (title: string) => {
    const t = await c.mac('POST', '/api/tasks', { title, project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    return t.json.task.id as string
  }
  const move = (id: string, body: Record<string, unknown>) => c.mac('POST', `/api/v1/tasks/${id}/move`, { wait_ms: 170_000, ...body })
  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, env: gitChildEnv(process.env), stdio: 'pipe' }).toString().trim()
  /** A repository of the task's own with one commit and one file not committed. */
  const repo = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q')
    write(path.join(dir, 'fast.txt'), 'fast path\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'the fast path')
    write(path.join(dir, 'open.txt'), 'not committed\n')
  }
  const answered = (sid: string, text: string) => hostStream(c, sid).some((l) => l.type === 'result' && String(l.result).includes(text))
  const startOnHost = async (id: string, message: string) => {
    const st = await c.mac('POST', `/api/v1/tasks/${id}/start`, { host: HOST_KEY, mode: 'default', message })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    await waitFor(() => answered(st.json.sessionId, message), 120_000, 'the session on devbox to answer')
    return st.json.sessionId as string
  }

  beforeAll(async () => { c = await startReplicaCluster({ linkProxy: true }) }, 900_000)
  afterAll(async () => { await c?.stop() }, 120_000)

  it('M1: a task that never started goes with its files, and starts there', async () => {
    const id = await make('Parser not started')
    const here = dirOn('mh', id)
    write(path.join(here, 'brief.md'), 'the brief\n')
    repo(path.join(here, 'parser'))
    const r = await move(id, { host: HOST_KEY })
    expect(r.status, say(JSON.stringify(r.json))).toBe(200)
    expect(r.json).toMatchObject({ state: 'placed', host: HOST_KEY, fromHost: '__local__' })
    const there = dirOn('hh', id)
    expect(fs.readFileSync(path.join(there, 'brief.md'), 'utf8')).toBe('the brief\n')
    expect(fs.readFileSync(path.join(there, 'parser', 'open.txt'), 'utf8')).toBe('not committed\n')
    expect(git(path.join(there, 'parser'), 'log', '--format=%s')).toBe('the fast path')
    expect((await task(id)).start_host).toMatchObject({ host: HOST_KEY })
    const st = await c.mac('POST', `/api/v1/tasks/${id}/start`, { mode: 'default', message: 'hello placed' })
    expect(st.status, say(JSON.stringify(st.json))).toBe(202)
    await waitFor(() => answered(st.json.sessionId, 'hello placed'), 120_000, 'its session to answer on devbox')
    expect(await session(st.json.sessionId)).toMatchObject({ host: HOST_KEY })
    await waitFor(async () => !(await task(id)).start_host, 30_000, 'the choice to be used up')
  }, 600_000)

  it('M2: a finished task moves and stays finished', async () => {
    const id = await make('Parser finished')
    await startOnHost(id, 'hello finished')
    const done = await c.mac('PATCH', `/api/tasks/${id}`, { phase: 'COMPLETE' })
    expect(done.status, JSON.stringify(done.json)).toBe(200)
    const r = await move(id, { host: 'local' })
    expect(r.status, say(JSON.stringify(r.json))).toBe(200)
    expect(r.json).toMatchObject({ state: 'done', host: '__local__', fromHost: HOST_KEY })
    await new Promise((res) => { setTimeout(res, 5_000) })
    expect((await task(id)).phase).toBe('COMPLETE')
    expect((await session(r.json.sessionId)).process_status).not.toBe('running')
  }, 600_000)

  it('M3: what a task left on a host that dropped out comes when that host answers again', async () => {
    const id = await make('Parser on devbox')
    const old = await startOnHost(id, 'hello devbox')
    const there = dirOn('hh', id)
    write(path.join(there, 'plan.md'), 'the plan as it was on devbox\n')
    repo(path.join(there, 'parser'))
    c.cutLink()
    // Work goes on elsewhere only once a host has been away a while (host-lost.ts hostGone).
    await new Promise((res) => { setTimeout(res, HOST_GONE_AFTER_MS + 15_000) })
    const r = await move(id, { host: 'local', text: 'hello mac' })
    expect(r.status, say(JSON.stringify(r.json))).toBe(200)
    expect(String(r.json.moved)).toMatch(/could not be reached/)
    const here = dirOn('mh', id)
    write(path.join(here, 'plan.md'), 'the plan as rewritten here\n')
    expect((await session(old)).workLeft?.at).toBeTruthy()
    c.mendLink()
    await waitFor(async () => !(await session(old)).workLeft, 300_000, say('the work left on devbox to come'), 1_000)
    const from = path.join(here, `from-${HOST_KEY}`)
    expect(fs.readFileSync(path.join(from, 'plan.md'), 'utf8')).toBe('the plan as it was on devbox\n')
    expect(fs.readFileSync(path.join(from, 'parser', 'open.txt'), 'utf8')).toBe('not committed\n')
    expect(git(path.join(from, 'parser'), 'log', '--format=%s')).toBe('the fast path')
    expect(fs.readFileSync(path.join(here, 'plan.md'), 'utf8')).toBe('the plan as rewritten here\n')
    expect(fs.readFileSync(path.join(there, 'plan.md'), 'utf8')).toBe('the plan as it was on devbox\n')
    const brought = () => c.logs({ whole: true }).mac.match(/left work: brought/g)?.length ?? 0
    await waitFor(() => brought() > 0, 30_000, say('the log line that says it came'))
    expect(brought(), say('told once')).toBe(1)
  }, 900_000)
})
