/**
 * A task's pod is asleep: its conversation and its files open at once and nothing wakes it, because they are read
 * from the copy its sleep left outside the cluster (src/core/pods/asleep-copy.ts).
 *
 * What's real: the server with its routes (startServer), config.yaml, the task's record, the very script that packs
 * a pod's copy (bucket-scripts.ts SAVE_BUILD) run over a made-up home in the test's temp folder, and the download of
 * it. Stand-ins: the bucket (an HTTP server here) and the pod's controller, whose every call is counted: one `wake`
 * fails the test.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type net from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { forgetLinkTarget } from '../../src/core/hosts/link.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { SAVE_BUILD } from '../../src/core/pods/bucket-scripts.js'
import { setPodsTransportForTest } from '../../src/core/pods/client.js'
import { POD_ASLEEP, POD_ASLEEP_FILE, podAsleepUnread } from '../../src/core/pods/asleep-words.js'
import type { TaskPod } from '../../src/core/pods/types.js'

const AGENT = 'a1b2c3d4e5f6a7b8c'
const sid = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`
const CHAT = sid(1), UNREAD = sid(2), SWAPPED = sid(3), LONG = sid(4)

let port: number, isolation: SshIsolation, podHome: string, dir: string, repo: string, bucket: http.Server, bucketUrl: string
const parts: Record<string, { sha: string; bytes: Buffer }> = {}
/** Per pod, what the bucket serves instead of `parts`. */
const swapped: Record<string, Buffer> = {}
const calls: string[] = []
const fetched: string[] = []
const pods: Record<string, { pod: string; task: string }> = {}

const get = (p: string) => fetch(`http://127.0.0.1:${port}${p}`)
const json = async (p: string) => { const r = await get(p); return { status: r.status, body: await r.json() as Record<string, any> } }
const history = (id: string, more = 'tail=400&turns=10') => json(`/api/sessions/${id}/history?${more}`)
const said = (body: Record<string, any>) => ((body.messages ?? []) as Array<{ text?: string }>).map((m) => m.text).filter(Boolean)
const fileUrl = (file: string, more = '') => `/api/file-content?${new URLSearchParams({ path: file, host: pods[CHAT].pod })}${more}`
const line = (o: object) => `${JSON.stringify(o)}\n`
const turn = (id: string, n: number, q: string, a: string) => {
  const at = (s: number) => new Date(Date.UTC(2030, 4, 1, 8, n, s)).toISOString()
  return line({ type: 'user', uuid: `u${n}-${id}`, parentUuid: n ? `a${n - 1}-${id}` : null, sessionId: id, cwd: repo, timestamp: at(0), message: { role: 'user', content: q } })
    + line({ type: 'assistant', uuid: `a${n}-${id}`, parentUuid: `u${n}-${id}`, sessionId: id, cwd: repo, timestamp: at(5), message: { id: `m${n}-${id}`, role: 'assistant', content: [{ type: 'text', text: a }] } })
}
/** A file of the made-up pod, by its path under that pod's home. */
async function onPod(rel: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(podHome, rel)), { recursive: true })
  await fs.writeFile(path.join(podHome, rel), data)
}
const setPod = (id: string, edit: Partial<TaskPod>) => updateTaskRaw(pods[id].task, (t) => ({ pod: { ...t.pod!, ...edit } }))

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  isolation = isolateFromRealSsh(path.join(WALNUT_HOME, 'ssh-isolation'))
  podHome = path.join(await fs.realpath(WALNUT_HOME), 'pod-home')
  const task = '.local/state/open-walnut/tasks/t-demo'
  dir = path.join(podHome, task)
  repo = path.join(dir, 'demo')
  const project = `.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, '-')}`
  const beds = (id: string) => turn(id, 0, 'How is the garden plan?', 'It is drawn.') + turn(id, 1, 'And the beds?', 'Dug before the sleep.')
  await onPod(`${project}/${CHAT}.jsonl`, beds(CHAT))
  await onPod(`${project}/${UNREAD}.jsonl`, beds(UNREAD))
  await onPod(`${project}/${SWAPPED}.jsonl`, beds(SWAPPED))
  await onPod(`${project}/${LONG}.jsonl`, Array.from({ length: 40 }, (_, i) => turn(LONG, i, `question ${i}`, `answer ${i}`)).join(''))
  await onPod(`${project}/${CHAT}/subagents/agent-${AGENT}.jsonl`, turn(CHAT, 0, 'Look at the beds', 'The helper looked.'))
  await onPod(`${project}/${CHAT}/workflows/wf_demo.json`, JSON.stringify({ runId: 'wf_demo', workflowName: 'garden-check', summary: 'a run', script: 'export const meta = {}', startTime: 1, workflowProgress: [{ type: 'workflow_agent', index: 1, label: 'planner', agentId: 'wf1', state: 'done' }] }))
  await onPod(`${task}/report.md`, '# Report\n')
  await onPod(`${task}/demo/src/plan.ts`, 'export const beds = 3\n')
  const env = { ...process.env, HOME: podHome }
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Example', '-c', 'user.email=e@example.com', ...a], { env })
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'one')
  await onPod(`${task}/demo/src/new file.ts`, 'export const fence = true\n')

  const out = execFileSync('sh', ['-c', SAVE_BUILD, 'sh', String(1024 ** 3)], { env, encoding: 'utf8' })
  const at = /^dir=(.+)$/m.exec(out)![1]
  for (const part of ['talk', 'work']) parts[part] = { sha: new RegExp(`^${part}=([0-9a-f]{64}) `, 'm').exec(out)![1], bytes: await fs.readFile(path.join(at, `${part}.tgz`)) }
  // The pod is not there to be read.
  await fs.rm(podHome, { recursive: true, force: true })

  bucket = http.createServer((req, res) => { const [, pod, part] = req.url!.split('/'); fetched.push(`${pod} ${part}`); res.end(swapped[pod] ?? parts[part].bytes) })
  await new Promise<void>((r) => bucket.listen(0, '127.0.0.1', r))
  bucketUrl = `http://127.0.0.1:${(bucket.address() as net.AddressInfo).port}`
  setPodsTransportForTest({
    token: async () => 't',
    http: async (_h, req) => {
      const [, name, what] = /\/v1\/pods(?:\/([^/?]+)\/([^/?]+))?/.exec(req.url)!
      if (!name) return { status: 200, body: JSON.stringify({ protocol: 1, backend: 'demo', at: new Date().toISOString(), capabilities: ['save'], awake: 0, pods: Object.values(pods).map((p) => ({ name: p.pod, taskId: p.task, state: 'asleep' })), limits: { maxAwake: 5, monthUsd: 100 }, rates: { awakeUsdPerHour: 0 }, month: { month: '2030-05', usd: 0 } }) }
      calls.push(`${what} ${name}`)
      return { status: 200, body: JSON.stringify({ url: `${bucketUrl}/${name}/${(JSON.parse(req.body!) as { part: string }).part}`, at: new Date().toISOString(), expiresAt: '' }) }
    },
  })

  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as net.AddressInfo).port
  const whole = { talk: parts.talk.sha, work: parts.work.sha }
  for (const id of [CHAT, UNREAD, SWAPPED, LONG]) {
    const { task: t } = await addTask({ title: `Garden ${id.slice(0, 8)}`, project: 'Example' } as never)
    const pod = `pod-${t.id}`
    pods[id] = { pod, task: t.id }
    await updateTaskRaw(t.id, () => ({ pod: { backend: 'demo', name: pod, state: 'asleep', at: '2030-05-01T09:00:00.000Z', ready_at: '2030-05-01T07:00:00.000Z', cwd: repo, bucket: { at: '2030-05-01T08:59:00.000Z', ...whole }, ...(id === UNREAD ? {} : { rest: whole }) } as TaskPod }))
    await createSessionRecord(id, t.id, 'Example', repo, { host: pod })
  }
  await updateConfig({
    pods: { backends: [{ id: 'demo', host: 'demo-ctl' }], repos: [] },
    hosts: Object.fromEntries(Object.values(pods).map((p) => [p.pod, { hostname: `${p.pod}.invalid`, enabled: false, pod: { backend: 'demo', task: p.task } }])),
  } as never)
  for (const p of Object.values(pods)) forgetLinkTarget(p.pod)
}, 90_000)

beforeEach(() => { calls.length = 0 })

afterAll(async () => {
  setPodsTransportForTest(null)
  await stopServer()
  bucket?.close()
  isolation?.restore()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a pod that is asleep with a whole copy', () => {
  it('its conversation opens with its last turn, as a whole answer and not as a stale one, and is fetched once', async () => {
    const all = await Promise.all([history(CHAT), history(CHAT), history(CHAT, 'tail=400&turns=10&loadingOk=1&copyOk=1&heldOk=1')])
    for (const { status, body } of all) {
      expect(status).toBe(200)
      expect(said(body)).toEqual(['How is the garden plan?', 'It is drawn.', 'And the beds?', 'Dug before the sleep.'])
      expect([body.stale, body.loading, body.historyUnavailable]).toEqual([undefined, undefined, undefined])
    }
    expect(calls).toEqual([`save-url ${pods[CHAT].pod}`])
    expect(fetched.filter((f) => f === `${pods[CHAT].pod} talk`)).toHaveLength(1)
  })

  it('what the page asks next of it, and its older pages', async () => {
    const full = (await history(CHAT)).body
    const delta = (await history(CHAT, `since=${full.cursor}&staleOk=1&fromHost=1`)).body
    expect([delta.delta, delta.stale, said(delta)]).toEqual([true, undefined, []])
    const first = (await history(LONG, 'tail=6&turns=2')).body
    expect(said(first).at(-1)).toBe('answer 39')
    const older = (await history(LONG, `before=${encodeURIComponent('2030-05-01T08:30:00.000Z')}&limit=4`)).body
    expect(JSON.stringify(older)).toContain('answer 29')
  })

  it('the phone\'s read of it', async () => {
    const { status, body } = await json(`/api/v1/sessions/${CHAT}/transcript?fresh=1&rich=1`)
    expect(status).toBe(200)
    expect(JSON.stringify(body.messages)).toContain('Dug before the sleep.')
    expect(body.stale).toBeFalsy()
  })

  it('its subagent, its workflow and what it changed', async () => {
    expect(said((await json(`/api/sessions/${CHAT}/subagent/${AGENT}/history`)).body)).toContain('The helper looked.')
    expect((await json(`/api/sessions/${CHAT}/workflow`)).body).toMatchObject({ workflowName: 'garden-check' })
    expect((await json(`/api/sessions/${CHAT}/changes`)).status).toBe(200)
  })

  it('the files the task left outside its repositories; any other says where it is, and nothing keeps trying', async () => {
    expect((await json(fileUrl(path.join(dir, 'report.md')))).body).toMatchObject({ content: '# Report\n' })
    expect((await json(fileUrl('~/.local/state/open-walnut/tasks/t-demo/report.md'))).body.content).toBe('# Report\n')
    expect(await (await get(fileUrl(path.join(dir, 'report.md'), '&raw=1&download=1'))).text()).toBe('# Report\n')
    for (const name of ['src/plan.ts', 'src/new file.ts']) {
      const { body } = await json(fileUrl(path.join(repo, name)))
      expect([body.content, body.error, body.code, body.loading], name).toEqual([null, POD_ASLEEP_FILE, undefined, undefined])
    }
    // As a click on it in the chat asks: the file, with what is beside it. A folder is the pod's own to list.
    const list = (p: string) => json(`/api/files/list?${new URLSearchParams({ path: p, host: pods[CHAT].pod })}`)
    expect((await list(path.join(dir, 'report.md'))).body).toMatchObject({ path: dir, selectedFile: 'report.md', entries: [{ name: 'report.md', type: 'file' }] })
    expect((await list(repo)).body.error).toBe(POD_ASLEEP)
    // The work itself stays off this machine.
    expect((await fs.readdir(path.join(WALNUT_HOME, 'cache/history-pods', pods[CHAT].pod), { recursive: true })).filter((f) => /bundle|new file|plan\.ts/.test(f))).toEqual([])
  })

  it('goes on while it wakes, until its record says that it is awake', async () => {
    await setPod(CHAT, { state: 'waking', wants: 'wake' })
    expect((await history(CHAT)).body.stale).toBeUndefined()
    await setPod(CHAT, { state: 'asleep', wants: undefined })
  })

  it('nothing tried to reach it', () => {
    expect(isolation.calls().filter((l) => l.includes('pod-'))).toEqual([])
  })
})

describe('a pod that is asleep and may hold newer messages', () => {
  it('without a copy that is surely whole, the answer says so, and nothing wakes it', async () => {
    const { status, body } = await history(UNREAD)
    expect(status).toBe(200)
    expect([body.stale, body.staleReason, said(body)]).toEqual([true, podAsleepUnread(), []])
    expect(calls).toEqual([])
  })

  it('a copy in the bucket that is not the one its record names is not shown', async () => {
    swapped[pods[SWAPPED].pod] = execFileSync('gzip', ['-c'], { input: execFileSync('tar', ['-cf', '-', '-T', '/dev/null']) })
    const { body } = await history(SWAPPED)
    expect([body.stale, body.staleReason, said(body)]).toEqual([true, podAsleepUnread(), []])
    expect(calls.every((c) => c.startsWith('save-url '))).toBe(true)
  })
})

describe('a pod that is gone with its disk, and nothing of it was kept here', () => {
  it('its conversation opens from the copy: nothing newer is left anywhere', async () => {
    await setPod(UNREAD, { state: 'closed' })
    await updateConfig({ hosts: {} } as never)
    forgetLinkTarget(pods[UNREAD].pod)
    const { status, body } = await history(UNREAD)
    expect([status, body.stale, said(body).at(-1)]).toEqual([200, undefined, 'Dug before the sleep.'])
    expect(calls).toEqual([`save-url ${pods[UNREAD].pod}`])
  })
})
