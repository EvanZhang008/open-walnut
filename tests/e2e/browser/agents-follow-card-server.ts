/**
 * Fixture server for Settings > Phones & Cloud's "Agent move progress" card (agents-follow-card.spec.ts).
 *
 * Its own server, not the shared :3457 fixture: the card reads this home's leader-switch records
 * (local/leader-switch/promoted.json and agents-follow.json), which the spec writes and rewrites per example, and
 * the shared fixture's home belongs to every other spec.
 *
 * What it provisions in a throwaway home:
 *   - the experiment switchable_leader on (its own switch), with no witnesses and no standby folder, so the
 *     switch's permit never boots: the card's route answers because of the experiment alone;
 *   - two remote hosts with neutral labels (the old leader machine, and another Mac a session may run on),
 *     enabled so Settings knows their labels, never dialled (an ephemeral server dials no remote host);
 *   - the VP and lead tasks the records name, so Open agent has a task to open on Home.
 * No promoted.json before the boot: a home a switch marked boots under the switch's permit (server.ts).
 *
 * Never :3456 and never the developer's data: OPEN_WALNUT_HOME, HOME and the daemon dirs all point inside one
 * temp directory that is removed on shutdown.
 *
 * Run: bun tests/e2e/browser/agents-follow-card-server.ts
 * Reads PW_AGENTS_FOLLOW_PORT; prints `AGENTS_FOLLOW_READY <json>` when it is serving.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fixtureHome } from './fixture-home'
import { AGENTS, OLD_HOST, OLD_LABEL, OTHER_HOST, OTHER_LABEL } from './agents-follow-card-data'

const port = Number(process.env.PW_AGENTS_FOLLOW_PORT ?? 3464)
// Its own home for real: Bun reads HOME only at startup (fixture-home.ts).
const tmpBase = await fixtureHome(path.join(os.tmpdir(), `walnut-agents-follow-${port}-${Date.now()}`))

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

const mockMainAgent = path.join(repoRoot, 'tests/providers/mock-main-agent.mjs')
await fs.writeFile(path.join(tmpBase, 'config.yaml'), JSON.stringify({
  version: 1,
  defaults: { priority: 'none', platform: 'local' },
  provider: { type: 'claude-code' },
  agent: {
    main_provider: 'store-cli',
    main_model: 'store-mock',
    triage: { debounce_minutes: 0 },
  },
  providers: { 'store-cli': { api: 'claude-cli', claude_cli_command: mockMainAgent } },
  experimental: { switchable_leader: true },
  hosts: {
    [OLD_HOST]: { hostname: `${OLD_HOST}.invalid`, label: OLD_LABEL, enabled: true },
    [OTHER_HOST]: { hostname: `${OTHER_HOST}.invalid`, label: OTHER_LABEL, enabled: true },
  },
}, null, 2))

const seededAt = new Date().toISOString()
await fs.writeFile(path.join(tmpBase, 'tasks', 'tasks.json'), JSON.stringify({
  version: 1,
  tasks: Object.values(AGENTS).map(({ id, title }) => ({
    id, title, status: 'todo', phase: 'TODO', priority: 'none', project: '', source: 'local',
    session_ids: [], active_session_ids: [], created_at: seededAt, updated_at: seededAt,
    description: '', summary: '', note: '', subtasks: [],
  })),
}, null, 2))

const { startServer, stopServer } = await import('../../../src/web/server.js')
const apiServer = await startServer({ port: 0, dev: true })
const apiAddress = apiServer.address()
if (!apiAddress || typeof apiAddress === 'string') throw new Error('Agents follow fixture did not bind a TCP port')
const apiTarget = `http://127.0.0.1:${apiAddress.port}`

const { createServer: createViteServer } = await import('vite')
const { restateOwnOrigin } = await import('../../../web/dev-proxy-origin.js')
// Ready only once the SPA is compiled (fixture-warm.ts), so the spec's first page never waits on the compile.
const { holdUntilWarm } = await import('./fixture-warm.js')
const warm = holdUntilWarm()
const viteServer = await createViteServer({
  root: path.join(repoRoot, 'web'),
  // Its own dependency cache: a Vite that re-optimizes into a cache another run is serving
  // from hands the page two copies of React ("reading 'useContext'" of null).
  cacheDir: path.join(tmpBase, 'vite-cache'),
  plugins: [warm.plugin],
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    proxy: {
      // The server trusts only its own Origin: without this the page's POSTs and its
      // WebSocket are refused as cross-site, and no live update ever arrives.
      '/api': { target: apiTarget, changeOrigin: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
      '/ws': { target: apiTarget.replace(/^http/, 'ws'), ws: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
    },
  },
  logLevel: 'warn',
})
await viteServer.listen()
await warm.warm(viteServer)

const fixture = { port, apiPort: apiAddress.port, home: tmpBase }
console.log(`AGENTS_FOLLOW_READY ${JSON.stringify(fixture)}`)

const shutdown = async () => {
  await viteServer.close().catch(() => {})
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
