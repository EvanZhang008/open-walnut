/**
 * Fixture server for pod-asleep-chat.spec.ts: two tasks whose pods are asleep. One left a whole copy of its
 * conversation as it went to sleep; the other may hold newer messages than any copy.
 *
 * The copies are packed by the script a pod runs (bucket-scripts.ts SAVE_BUILD) over a made-up home and served by
 * an HTTP server in place of the bucket. Nothing here can wake a pod: what was asked of the controller is at
 * `<bucketUrl>/calls`.
 *
 * Never :3456 and never the developer's data: the data home, HOME and the daemon dirs all point inside one temp
 * directory that is removed on shutdown.
 *
 * Run: bun tests/e2e/browser/pod-asleep-server.ts
 * Reads PW_POD_ASLEEP_PORT; prints `POD_ASLEEP_READY <json>` when it is serving.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fixtureHome } from './fixture-home'

const port = Number(process.env.PW_POD_ASLEEP_PORT ?? 3467)
const tmpBase = await fixtureHome(path.join(os.tmpdir(), `walnut-pod-asleep-${port}-${Date.now()}`))

// Before any server import: constants.ts resolves the data home at import time.
process.env.OPEN_WALNUT_HOME = tmpBase
process.env.WALNUT_DAEMON_DIR = path.join(tmpBase, 'daemon')
process.env.WALNUT_STREAMS_DIR = path.join(tmpBase, 'daemon-streams')
process.env.WALNUT_DISABLE_SEARCH = '1'
process.env.WALNUT_DISABLE_BACKGROUND_AI = '1'
process.env.HOME = tmpBase
process.env.USERPROFILE = tmpBase
process.argv.push('--_ephemeral-child', '--_own-accounts')

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..')

await fs.rm(tmpBase, { recursive: true, force: true })
await fs.mkdir(path.join(tmpBase, 'tasks'), { recursive: true })
await fs.writeFile(path.join(tmpBase, 'config.yaml'), JSON.stringify({
  version: 1,
  defaults: { priority: 'none', platform: 'local' },
  provider: { type: 'claude-code' },
  agent: { main_provider: 'store-cli', main_model: 'store-mock', triage: { debounce_minutes: 0 } },
  providers: { 'store-cli': { api: 'claude-cli', claude_cli_command: path.join(repoRoot, 'tests/providers/mock-main-agent.mjs') } },
}, null, 2))
await fs.writeFile(path.join(tmpBase, 'tasks', 'tasks.json'), JSON.stringify({ version: 1, tasks: [] }, null, 2))

const { startServer, stopServer } = await import('../../../src/web/server.js')
const apiServer = await startServer({ port: 0, dev: true })
const apiAddress = apiServer.address()
if (!apiAddress || typeof apiAddress === 'string') throw new Error('Sleeping pod fixture did not bind a TCP port')
const apiTarget = `http://127.0.0.1:${apiAddress.port}`

// A made-up pod's home, packed by the script a real pod runs before it sleeps, then gone.
const podHome = path.join(tmpBase, 'pod-home')
const taskDir = '.local/state/open-walnut/tasks/t-demo'
const cwd = path.join(podHome, taskDir, 'demo')
const project = `.claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}`
const [whole, unread] = ['7a1e0c55-2222-4000-8000-000000000001', '7a1e0c55-2222-4000-8000-000000000002']
const turn = (id: string, n: number, q: string, a: string) => [
  { type: 'user', uuid: `u${n}-${id}`, parentUuid: n ? `a${n - 1}-${id}` : null, sessionId: id, cwd, timestamp: `2030-05-01T08:0${n}:00.000Z`, message: { role: 'user', content: q } },
  { type: 'assistant', uuid: `a${n}-${id}`, parentUuid: `u${n}-${id}`, sessionId: id, cwd, timestamp: `2030-05-01T08:0${n}:05.000Z`, message: { id: `m${n}-${id}`, role: 'assistant', content: [{ type: 'text', text: a }] } },
].map((l) => `${JSON.stringify(l)}\n`).join('')
const onPod = async (rel: string, text: string) => { await fs.mkdir(path.dirname(path.join(podHome, rel)), { recursive: true }); await fs.writeFile(path.join(podHome, rel), text) }
await onPod(`${project}/${whole}.jsonl`, turn(whole, 0, 'How is the garden plan?', `It is drawn: \`${path.join(podHome, taskDir, 'report.md')}\``) + turn(whole, 1, 'And the beds?', 'The last word before the sleep.'))
await onPod(`${project}/${unread}.jsonl`, turn(unread, 0, 'How is the garden plan?', 'It is drawn.'))
await onPod(`${taskDir}/report.md`, '# Garden report\n')
const { SAVE_BUILD } = await import('../../../src/core/pods/bucket-scripts.js')
const packed = execFileSync('sh', ['-c', SAVE_BUILD, 'sh', String(1024 ** 3)], { env: { ...process.env, HOME: podHome }, encoding: 'utf8' })
const packedIn = /^dir=(.+)$/m.exec(packed)![1]
const part = async (name: string) => ({ sha: new RegExp(`^${name}=([0-9a-f]{64}) `, 'm').exec(packed)![1], bytes: await fs.readFile(path.join(packedIn, `${name}.tgz`)) })
const parts: Record<string, { sha: string; bytes: Buffer }> = { talk: await part('talk'), work: await part('work') }
await fs.rm(podHome, { recursive: true, force: true })

// The bucket, and the pods' controller: `/calls` says what was asked of it.
const calls: string[] = []
const bucket = http.createServer((req, res) => {
  if (req.url === '/calls') { res.end(JSON.stringify(calls)); return }
  res.end(parts[req.url!.split('/')[2]!]!.bytes)
})
await new Promise<void>((r) => bucket.listen(0, '127.0.0.1', r))
const bucketUrl = `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`
const { setPodsTransportForTest } = await import('../../../src/core/pods/client.js')
setPodsTransportForTest({
  token: async () => 't',
  http: async (_host, req) => {
    const [, name, what] = /\/v1\/pods(?:\/([^/?]+)\/([^/?]+))?/.exec(req.url)!
    if (!name) return { status: 503, body: JSON.stringify({ error: 'not in this fixture' }) }
    calls.push(`${what} ${name}`)
    if (what !== 'save-url') return { status: 503, body: JSON.stringify({ error: 'not in this fixture' }) }
    return { status: 200, body: JSON.stringify({ url: `${bucketUrl}/${name}/${(JSON.parse(req.body!) as { part: string }).part}`, at: new Date().toISOString(), expiresAt: '' }) }
  },
})

const { createSessionRecord, updateSessionRecord } = await import('../../../src/core/session-tracker.js')
const { linkSession, updateTaskRaw } = await import('../../../src/core/task-manager.js')
const { updateConfig } = await import('../../../src/core/config-manager.js')
const { noteHostJudged } = await import('../../../src/core/sessions/judge-of.js')
const { noteHostReadsHistory } = await import('../../../src/core/sessions/host-history-reads.js')
const { writeHistoryCache } = await import('../../../src/core/history-disk-cache.js')
const taskIds: string[] = []
const sessions = [whole, unread]
const hosts: Record<string, object> = {}
const held = { talk: parts.talk!.sha, work: parts.work!.sha }
for (const [i, sid] of sessions.entries()) {
  const title = i ? 'Sleeping garden, maybe newer' : 'Sleeping garden'
  const created = await fetch(`${apiTarget}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, project: 'Probe' }) })
  if (created.status !== 201) throw new Error(`fixture task: ${created.status} ${await created.text()}`)
  const taskId = ((await created.json()) as { task: { id: string } }).task.id
  const pod = `pod-${taskId}`
  taskIds.push(taskId)
  hosts[pod] = { hostname: `${pod}.invalid`, enabled: false, pod: { backend: 'demo', task: taskId } }
  await updateTaskRaw(taskId, () => ({ pod: { backend: 'demo', name: pod, state: 'asleep', at: '2030-05-01T09:00:00.000Z', ready_at: '2030-05-01T07:00:00.000Z', cwd, bucket: { at: '2030-05-01T08:59:00.000Z', ...held }, ...(i ? {} : { rest: held }) } }) as never)
  await createSessionRecord(sid, taskId, 'Probe', cwd, { host: pod })
  await updateSessionRecord(sid, { process_status: 'stopped', title })
  await linkSession(taskId, sid)
  // As on a Walnut that read it while it was awake, a turn before its last: the pod is known to answer reads itself.
  noteHostJudged(sid, pod)
  noteHostReadsHistory(pod, 'answers')
  noteHostReadsHistory(pod, 'down')
  writeHistoryCache(sid, [
    { role: 'user', text: 'How is the garden plan?', timestamp: '2030-05-01T08:00:00.000Z', msgId: `u0-${sid}` },
    { role: 'assistant', text: 'It is drawn.', timestamp: '2030-05-01T08:00:05.000Z', msgId: `m0-${sid}` },
  ] as never)
}
await updateConfig({ pods: { backends: [{ id: 'demo', host: 'demo-ctl' }], repos: [] }, hosts } as never)

const { createServer: createViteServer } = await import('vite')
const { restateOwnOrigin } = await import('../../../web/dev-proxy-origin.js')
const { holdUntilWarm } = await import('./fixture-warm.js')
const warm = holdUntilWarm()
const viteServer = await createViteServer({
  root: path.join(repoRoot, 'web'),
  // Every request waits behind the SPA's first compile (fixture-warm.ts).
  plugins: [warm.plugin],
  // Its own dependency cache: a Vite that re-optimizes into a cache another run is serving
  // from hands the page two copies of React.
  cacheDir: path.join(tmpBase, 'vite-cache'),
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
      '/ws': { target: apiTarget.replace(/^http/, 'ws'), ws: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
    },
  },
  logLevel: 'warn',
})
await viteServer.listen()
await warm.warm(viteServer)

console.log(`POD_ASLEEP_READY ${JSON.stringify({ port, apiPort: apiAddress.port, taskIds, sessions, bucketUrl, report: path.join(podHome, taskDir, 'report.md') })}`)

const shutdown = async () => {
  await viteServer.close().catch(() => {})
  bucket.close()
  await stopServer()
  try {
    const { localDaemon } = await import('../../../src/providers/local-daemon.js')
    await localDaemon.stopIfIsolated()
  } catch { /* best effort */ }
  await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {})
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
