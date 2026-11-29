/**
 * Fixture for tests/e2e/browser/cloud-host.spec.ts: a primary paired with a
 * REAL cloud companion (a WALNUT_CLOUD_MODE=1 replica in a child process), so
 * the folder picker's Cloud chip, its folders and a session on it are the real
 * tunnel end to end. Only the CLI on the box is a mock.
 *
 * Never :3456 and never the developer's data: every HOME, data dir and daemon
 * dir sits under one temp base, removed on shutdown, and the only ssh on PATH
 * refuses at once (tests/helpers/isolate-ssh.ts). The primary is an
 * ephemeral child (argv) with WALNUT_EPHEMERAL_REMOTE_HOSTS=1; an ephemeral
 * server only ever takes a LOOPBACK companion as its cloud box
 * (core/hosts/cloud-box-probe.ts), which this one is.
 *
 * CLOUD_HOST_LINK_CONTROL=1 puts a silent-link proxy (tests/helpers/silent-link-proxy.ts)
 * between the Mac and the companion, and a loopback control port that switches it
 * (`GET /mode?m=pass|blackhole|drop-hold|slow`, and for slow `&ms=<delay>&bps=<bytes/s>`),
 * so a spec can make a connected companion go silent or slow (cloud-host-silent-link.spec.ts).
 *
 * Run: bun tests/e2e/browser/cloud-host-server.ts
 * Reads PW_TEST_PORT (default 3466); prints `CLOUD_HOST_READY <json>`.
 */
import fs from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { seedPrimaryPairing, startCloudBoxReplica } from '../../helpers/cloud-box-replica.js'
import { startSilentLinkProxy, type LinkMode } from '../../helpers/silent-link-proxy.js'
import { isolateFromRealSsh } from '../../helpers/isolate-ssh.js'
import { fixtureHome } from './fixture-home'

const port = Number(process.env.PW_TEST_PORT ?? 3466)
if (port === 3456) throw new Error('Production port is forbidden')
// The Mac's HOME is <base>/mac/isolated-home (isolateFromRealSsh below), set for
// the whole process before anything reads it.
const base = path.resolve(await fixtureHome(() => path.join(mkdtempSync(path.join(os.tmpdir(), 'walnut-cloudhost-pw-')), 'mac', 'isolated-home')), '../..')
const macHome = path.join(base, 'mac', 'data')
await fs.mkdir(path.join(macHome, 'tasks'), { recursive: true })

// CLOUD_HOST_SECOND_MAC=1: the companion already serves another Mac (`mac-primary`
// owns its machine credentials) and this Mac is `mac-second`, with none of its own.
const secondMac = process.env.CLOUD_HOST_SECOND_MAC === '1'

// The companion first: the Mac's pairing names its port.
const replica = await startCloudBoxReplica(base, undefined, secondMac ? { machineOwner: 'mac-primary' } : {})

// CLOUD_HOST_LINK_CONTROL=1: the link between the two can be made to go silent.
const link = process.env.CLOUD_HOST_LINK_CONTROL === '1' ? await startSilentLinkProxy(replica.port) : null
const control = link ? http.createServer((req, res) => {
  const q = new URL(req.url ?? '/', 'http://x').searchParams
  const m = q.get('m')
  if (m === 'slow') link.setMode('slow', { delayMs: Number(q.get('ms') ?? 300), bytesPerSec: Number(q.get('bps') ?? 64 * 1024) })
  else if (m === 'pass' || m === 'blackhole' || m === 'drop-hold') {
    link.setMode(m as LinkMode)
    // A spec's pass is a link that carries now: what a slow phase still held is not paced into the
    // next test (tests/helpers/silent-link-proxy-mode-switch.test.ts).
    if (m === 'pass') link.drain()
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ mode: link.mode(), accepted: link.accepted() }))
}) : null
if (control) await new Promise<void>((r) => control.listen(0, '127.0.0.1', r))
const linkControlPort = control ? (control.address() as { port: number }).port : null

const isolation = isolateFromRealSsh(path.join(base, 'mac'))
Object.assign(process.env, {
  OPEN_WALNUT_HOME: macHome,
  HOME: isolation.home,
  USERPROFILE: isolation.home,
  WALNUT_DAEMON_DIR: path.join(base, 'mac', 'daemon'),
  WALNUT_STREAMS_DIR: path.join(base, 'mac', 'daemon-streams'),
  WALNUT_SPAWN_JOURNAL: path.join(base, 'mac', 'spawn-journal.jsonl'),
  WALNUT_DISABLE_SEARCH: '1',
  WALNUT_DISABLE_BACKGROUND_AI: '1',
  WALNUT_LOCAL_CLAUDE_PROBE: '0',
  WALNUT_EPHEMERAL_REMOTE_HOSTS: '1',
})
await fs.mkdir(process.env.HOME!, { recursive: true })
process.argv.push('--_ephemeral-child', '--_own-accounts')

// A Mac the person already works on: one task of their own. An empty board with no Claude Code
// (the probe is off here) is a first use, whose welcome card takes Home's place for the
// attention banner the Cloud specs read (web/src/pages/home-first-use-card.ts, utils/first-use.ts).
const seededAt = new Date().toISOString()
await fs.writeFile(path.join(macHome, 'tasks', 'tasks.json'), JSON.stringify({
  version: 1,
  tasks: [{
    id: 'cloud-host-earlier-task', title: 'Earlier work on this Mac', status: 'todo', phase: 'TODO', priority: 'none',
    project: '', source: 'local', session_ids: [], active_session_ids: [], created_at: seededAt, updated_at: seededAt,
    description: '', summary: '', note: '', subtasks: [],
  }],
}))
await fs.writeFile(path.join(macHome, 'config.yaml'), JSON.stringify({
  version: 1, user: { name: 'Tester' }, defaults: { priority: 'none' },
}))
await seedPrimaryPairing(macHome, `127.0.0.1:${link?.port ?? replica.port}`, replica.tokens,
  secondMac ? { as: 'mac-second', secondMac: replica.tokens.secondMac, cachedMachineToken: false } : {})

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..')
const { startServer, stopServer } = await import('../../../src/web/server.js')
const apiServer = await startServer({ port: 0, dev: true })
const apiAddress = apiServer.address()
if (!apiAddress || typeof apiAddress === 'string') throw new Error('cloud host fixture did not bind a TCP port')
const apiTarget = `http://127.0.0.1:${apiAddress.port}`

const { createServer: createViteServer } = await import('vite')
const { restateOwnOrigin } = await import('../../../web/dev-proxy-origin.js')
const viteServer = await createViteServer({
  root: path.join(repoRoot, 'web'),
  // Its own dependency cache: sharing one another run re-optimizes hands the page two Reacts.
  cacheDir: path.join(base, 'vite-cache'),
  server: {
    host: '127.0.0.1', port, strictPort: true,
    proxy: {
      // The server trusts only its own Origin. Without our own `configure`, the one in
      // web/vite.config.ts survives the merge and restates the page as :3456, so every
      // POST and the WebSocket are refused as cross-site.
      '/api': { target: apiTarget, changeOrigin: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
      '/ws': { target: apiTarget.replace(/^http/, 'ws'), ws: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
    },
  },
  logLevel: 'warn',
})
await viteServer.listen()

const fixture = {
  port, apiPort: apiAddress.port, replicaPort: replica.port, projects: replica.box.projects, tunnelDir: replica.box.tunnelDir, base,
  // The box's config.yaml, so a spec can turn cloud.exec off the way an operator would.
  boxConfig: path.join(replica.box.data, 'config.yaml'),
  // The companion's auth.json, so a spec can read who owns its machine credentials.
  boxAuth: path.join(replica.box.data, 'auth.json'),
  // Its data dir and HOME, so a spec can run `walnut device …` there as an operator would.
  boxData: replica.box.data, boxHome: replica.box.home,
  // The device ids its auth.json was seeded with (ownership is keyed by them).
  ids: replica.ids,
  // CLOUD_HOST_LINK_CONTROL=1: the port that switches the link (null otherwise).
  linkControlPort,
}
// Port-keyed, so the spec (which Playwright runs apart from this process) finds it.
const fixtureFile = path.join(os.tmpdir(), `walnut-cloudhost-pw-${port}.json`)
await fs.writeFile(fixtureFile, JSON.stringify(fixture, null, 2))
console.log(`CLOUD_HOST_READY ${JSON.stringify(fixture)}`)

let closing = false
const shutdown = async () => {
  if (closing) return
  closing = true
  // Bounded well inside the config's 45s gracefulShutdown, so the cleanup below
  // runs before Playwright SIGKILLs the group.
  const teardown = (async () => {
    link?.setMode('pass')
    await replica.stop().catch(() => {}) // the box daemon first: it has no watchdog
    await link?.close().catch(() => {})
    if (control) await new Promise<void>((r) => control.close(() => r()))
    await viteServer.close().catch(() => {})
    await stopServer().catch(() => {})
    try {
      const { localDaemon } = await import('../../../src/providers/local-daemon.js')
      await localDaemon.stopIfIsolated()
    } catch { /* best effort */ }
  })()
  await Promise.race([teardown, new Promise((r) => setTimeout(r, 30_000))])
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
// Same two traps as tests/e2e/browser/test-server.ts: startServer() re-raises
// SIGTERM unless an owner will exit after teardown, and Vite's
// `parentSigtermCallback` calls process.exit() mid-teardown. Either one left the
// box daemon running and this temp dir behind on every run.
const { armGracefulSignalExit } = await import('../../../src/web/server.js')
armGracefulSignalExit()
for (const l of process.listeners('SIGTERM')) if (l.name === 'parentSigtermCallback') process.off('SIGTERM', l)
for (const l of process.stdin.listeners('end')) if (l.name === 'parentSigtermCallback') process.stdin.off('end', l as (...args: unknown[]) => void)
// Last word, synchronous and after startServer()'s own 'exit' log write: the
// box daemon (no parent watchdog, by design), the replica and the temp dir.
process.on('exit', () => {
  replica.killNow()
  try { rmSync(base, { recursive: true, force: true, maxRetries: 3 }) } catch { /* best effort */ }
  try { rmSync(fixtureFile, { force: true }) } catch { /* best effort */ }
})
