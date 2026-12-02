import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Real server, isolated files, and one team on the board in Focus for TeamUnlinkUITests: a
// leader with three workers. The leader's page releases one worker from its Team section and
// one from its Workers list; the third worker's own page leaves the leader from its Leader row.
// GET <control>/state answers each task's leader as the server holds it now.
const out = process.argv[2]
if (!out || !path.resolve(out).startsWith('/tmp/team-unlink-ios/')) throw new Error('Use a dedicated /tmp/team-unlink-ios/ evidence directory')
await fs.mkdir(out, { recursive: true })
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'team-unlink-ios-'))
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, OPEN_WALNUT_HOME: home, WALNUT_DAEMON_DIR: path.join(home, 'daemon'),
  WALNUT_STREAMS_DIR: path.join(home, 'streams'), WALNUT_SPAWN_JOURNAL: path.join(home, 'spawn.jsonl'),
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'), WALNUT_LEGACY_STREAMS_DIR: path.join(home, 'legacy-streams'),
  WALNUT_DISABLE_SEARCH: '1', WALNUT_DISABLE_BACKGROUND_AI: '1', WALNUT_LOCAL_CLAUDE_PROBE: '0',
  MOCK_CLAUDE_TRANSCRIPT_DIR: path.join(home, '.claude/projects'), MOCK_CLAUDE_TURN_TRANSCRIPT_DIR: path.join(home, '.claude/projects'),
})
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name]
process.argv.push('--_ephemeral-child')
const { startServer, stopServer } = await import('../../../src/web/server.js')
const { sessionRunner } = await import('../../../src/providers/claude-code-session.js')
const { createMockDaemon } = await import('../../../tests/helpers/mock-daemon.js')
const { createDevice } = await import('../../../src/core/device-auth.js')
const { addTask, ensureProject, listTasks } = await import('../../../src/core/task-manager.js')
const daemon = await createMockDaemon()
sessionRunner.setCliCommand(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../tests/providers/mock-claude.mjs'))
sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)

const server = await startServer({ port: 0, dev: true })
await ensureProject('Atlas')
const pin = { project: 'Atlas', pinned: true, focus_tier: 'focus' }
const leader = await addTask({ title: 'Ship the spring release', ...pin } as never)
const notes = await addTask({ title: 'Draft the release notes', parent_task_id: leader.task.id, ...pin } as never)
const upgrade = await addTask({ title: 'Check the upgrade path', parent_task_id: leader.task.id, ...pin } as never)
const video = await addTask({ title: 'Record the demo video', parent_task_id: leader.task.id, ...pin } as never)
for (const t of [notes, upgrade, video]) {
  if (t.task.parent_task_id !== leader.task.id) throw new Error(`fixture worker ${t.task.id} has no leader`)
}

const port = (server.address() as { port: number }).port
const token = (await createDevice('team-unlink-fixture-phone')).token
const ids = { leader: leader.task.id, notes: notes.task.id, upgrade: upgrade.task.id, video: video.task.id }
const control = http.createServer(async (req, res) => {
  const send = (code: number, data: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)) }
  try {
    if (req.url === '/state' && req.method === 'GET') {
      const tasks = (await listTasks()).filter(t => t.project === 'Atlas')
        .map(t => ({ id: t.id, title: t.title, phase: t.phase, parent_task_id: t.parent_task_id ?? '' }))
      return send(200, { ...ids, tasks })
    }
    send(404, { error: 'Unknown fixture route' })
  } catch { send(500, { error: 'Fixture control failed' }) }
})
await new Promise<void>(resolve => control.listen(0, '127.0.0.1', resolve))
const controlPort = (control.address() as { port: number }).port
await fs.writeFile(path.join(out, 'ready.json'), JSON.stringify({ server: `http://127.0.0.1:${port}`, token, control: `http://127.0.0.1:${controlPort}`, ...ids }))
console.log('TEAM_UNLINK_IOS_FIXTURE_READY', port)

let closing = false
async function close() {
  if (closing) return
  closing = true
  control.close()
  await stopServer(); await daemon.stop()
  await fs.rm(home, { recursive: true, force: true })
  process.exit(0)
}
process.on('SIGTERM', () => { void close() })
process.on('SIGINT', () => { void close() })
setTimeout(() => { void close() }, 30 * 60_000).unref()
