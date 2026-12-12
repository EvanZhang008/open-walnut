/**
 * E2E: a session started the moment a just-started `walnut web` answers runs (2026-12-12).
 *
 * The server listens before its session runner subscribes to the bus (sessionRunner.init comes
 * after listen in startServer). A quick start in that moment made its task and session record,
 * emitted the start to a runner that was not there yet, and the start was lost: the CLI never ran,
 * and 30 s later the health monitor marked the session stopped. Measured on a Linux dev host: 6 of 6
 * sessions started at once died, 3 of 3 started 15 s later ran. The bus now keeps what is addressed
 * to the runners from the boot's start until they subscribe (event-bus.ts holdUntilSubscribed).
 *
 * A real `walnut web` process from a throwaway home, the mocked Claude CLI on its PATH.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { freePort, request } from '../helpers/handover-servers.js'
import { bunPath } from '../helpers/real-walnut.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const MOCK_CLI = path.join(REPO, 'tests/providers/mock-claude.mjs')
const started: ChildProcess[] = []
const roots: string[] = []
afterAll(() => {
  // Only the server this test started (its own process group).
  for (const k of started) { if (k.pid) { try { process.kill(-k.pid, 'SIGKILL') } catch { /* gone */ } } }
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

describe('a session started the moment the server answers', () => {
  it('runs: its CLI answers the first message', async () => {
    const port = await freePort()
    const root = fs.mkdtempSync('/tmp/hsb-')
    roots.push(root)
    const home = path.join(root, 'h')
    const walnutHome = path.join(home, '.open-walnut')
    const bin = path.join(root, 'bin')
    const work = path.join(root, 'work')
    for (const d of [walnutHome, bin, work, path.join(root, 'dd'), path.join(root, 'ds')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    const bun = bunPath()
    const bunDir = path.dirname(spawnSync('sh', ['-c', `command -v ${JSON.stringify(bun)}`], { encoding: 'utf8' }).stdout.trim() || bun)
    const PATH = `${bin}:${bunDir}:/usr/local/bin:/usr/bin:/bin`
    // The mocked CLI, answering --version like a current release.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = "--version" ] && { echo "9.9.9 (Claude Code)"; exit 0; }\nexec ${JSON.stringify(bun)} ${JSON.stringify(MOCK_CLI)} "$@"\n`, { mode: 0o700 })
    // The process manager asks `$SHELL -lc` for the user's PATH; this one answers PATH above.
    const shell = path.join(bin, 'login-sh')
    fs.writeFileSync(shell, `#!/bin/sh\nPATH=${JSON.stringify(PATH)}; export PATH\nif [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$@"; fi\nexec /bin/sh "$@"\n`, { mode: 0o700 })
    const server = spawn(bun, ['src/cli.ts', 'web', '--port', String(port), '--dev'], {
      cwd: REPO, detached: true, stdio: 'ignore',
      env: {
        HOME: home, PATH, SHELL: shell, OPEN_WALNUT_HOME: walnutHome, WALNUT_DAEMON_DIR: path.join(root, 'dd'), WALNUT_STREAMS_DIR: path.join(root, 'ds'),
        WALNUT_DISABLE_SEARCH: '1', WALNUT_DISABLE_BACKGROUND_AI: '1', MOCK_CLAUDE_PLAIN_ECHO: '1', MOCK_CLAUDE_TRANSCRIPT_DIR: path.join(home, '.claude/projects'),
      },
    })
    started.push(server)
    // The first answer, then the start at once.
    const until = Date.now() + 240_000
    let up = false
    while (!up && Date.now() < until) {
      try { up = (await request(port, { path: '/api/config' })).status === 200 } catch { /* not yet */ }
      if (!up) await new Promise((r) => setTimeout(r, 50))
    }
    expect(up).toBe(true)
    const sid = randomUUID()
    const start = await request(port, { method: 'POST', path: '/api/sessions/quick-start', body: { cwd: work, engine: 'claude', message: 'a message at boot', sessionId: sid } })
    expect(start.status, start.body).toBeLessThan(300)
    let history = ''
    for (const end = Date.now() + 90_000; Date.now() < end && !history.includes('a message at boot'); ) {
      history = (await request(port, { path: `/api/sessions/${sid}/history` }).catch(() => ({ body: '' }))).body
      if (!history.includes('a message at boot')) await new Promise((r) => setTimeout(r, 250))
    }
    const record = history.includes('a message at boot') ? '' : (await request(port, { path: `/api/sessions/${sid}` }).catch(() => ({ body: '' }))).body.slice(0, 600)
    expect(history, record).toContain('a message at boot')
  }, 400_000)
})
