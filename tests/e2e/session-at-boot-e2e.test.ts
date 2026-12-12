/**
 * E2E: a session started the moment a just-started `walnut web` answers runs (2026-12-12).
 *
 * The server listens before its session runner subscribes to the bus (sessionRunner.init comes
 * after listen in startServer). A quick start in that moment made its task and session record,
 * emitted the start to a runner that was not there yet, and the start was lost: the CLI never ran,
 * and 30 s later the health monitor marked the session stopped. Measured on a Linux dev host: 6 of 6
 * sessions started at once died, 3 of 3 started 15 s later ran. The bus now keeps every event from
 * the boot's start until the boot is done, and hands a subscriber that comes in that time what it
 * missed (event-bus.ts beginBootWindow).
 *
 * A real `walnut web` process from a throwaway home, the mocked Claude CLI on its PATH. The runners
 * start 3 s late here (WALNUT_TEST_RUNNER_INIT_DELAY_MS), so the start always falls in the boot window,
 * and the server's log proves it did: the session runner was handed the start late. It also checks at
 * run time what the boot guard cannot read: no boot subscriber (bootReplay) comes after the window closed.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { freePort, request } from '../helpers/handover-servers.js'
import { bunPath } from '../helpers/real-walnut.js'
import { guardedPath } from '../setup/exec-guard.js'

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
    const PATH = guardedPath([bin, bunDir], '/usr/local/bin:/usr/bin:/bin')
    // The mocked CLI, answering --version like a current release.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = "--version" ] && { echo "9.9.9 (Claude Code)"; exit 0; }\nexec ${JSON.stringify(bun)} ${JSON.stringify(MOCK_CLI)} "$@"\n`, { mode: 0o700 })
    // The process manager asks `$SHELL -lc` for the user's PATH; this one answers PATH above.
    const shell = path.join(bin, 'login-sh')
    fs.writeFileSync(shell, `#!/bin/sh\nPATH=${JSON.stringify(PATH)}; export PATH\nif [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$@"; fi\nexec /bin/sh "$@"\n`, { mode: 0o700 })
    const server = spawn(bun, ['src/cli.ts', 'web', '--port', String(port), '--dev'], {
      cwd: REPO, detached: true, stdio: 'ignore',
      env: {
        HOME: home, PATH, SHELL: shell, OPEN_WALNUT_HOME: walnutHome, WALNUT_DAEMON_DIR: path.join(root, 'dd'), WALNUT_STREAMS_DIR: path.join(root, 'ds'),
        WALNUT_DISABLE_SEARCH: '1', WALNUT_DISABLE_BACKGROUND_AI: '1', MOCK_CLAUDE_PLAIN_ECHO: '1', WALNUT_TEST_RUNNER_INIT_DELAY_MS: '3000', MOCK_CLAUDE_TRANSCRIPT_DIR: path.join(home, '.claude/projects'),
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
    // The mocked CLI's reply (tests/providers/mock-claude.mjs, MOCK_CLAUDE_PLAIN_ECHO).
    const reply = 'I processed your message: a message at boot'
    let history = ''
    for (const end = Date.now() + 90_000; Date.now() < end && !history.includes(reply); ) {
      history = (await request(port, { path: `/api/sessions/${sid}/history` }).catch(() => ({ body: '' }))).body
      if (!history.includes(reply)) await new Promise((r) => setTimeout(r, 250))
    }
    const record = history.includes(reply) ? '' : (await request(port, { path: `/api/sessions/${sid}` }).catch(() => ({ body: '' }))).body.slice(0, 600)
    expect(history, record).toContain('a message at boot')
    expect(history, record).toContain(reply)
    // In the window: the runner subscribed after the start was sent, and the bus handed it the start
    // (event-bus-boot-window.ts drain). Without this line the start came after the runner, and the
    // test would pass on the old code too.
    // The server writes its log every 2 s (src/logging/logger.ts FLUSH_INTERVAL_MS): read it until the line is there.
    const dd = path.join(root, 'dd')
    let files: string[] = []
    let lines: string[] = []
    let handed: string[] = []
    for (const end = Date.now() + 15_000; ; ) {
      files = fs.readdirSync(dd, { recursive: true }).map(String).filter((f) => f.endsWith('.log'))
      lines = files.flatMap((f) => fs.readFileSync(path.join(dd, f), 'utf8').split('\n'))
      handed = lines.filter((l) => l.includes('boot events handed to a subscriber that came late') && l.includes('"session-runner"'))
      if (handed.length > 0 || Date.now() > end) break
      await new Promise((r) => setTimeout(r, 250))
    }
    const seen = lines.filter((l) => /boot window|came late|ALL DONE|session-runner/.test(l)).slice(0, 20).map((l) => l.slice(0, 300))
    expect(handed.length, `no boot window hand-over for the session runner in ${dd} (${files.join(', ')}):\n${seen.join('\n')}`).toBeGreaterThan(0)
    expect(handed.join('\n')).toContain('session:start')
    // The boot closed its window, and no boot subscriber came after it (event-bus.ts subscribe's
    // 'a boot subscriber came after the boot window closed'): read again a while after the close.
    const readLog = () => fs.readdirSync(dd, { recursive: true }).map(String).filter((f) => f.endsWith('.log')).flatMap((f) => fs.readFileSync(path.join(dd, f), 'utf8').split('\n'))
    let closed = false
    for (const end = Date.now() + 120_000; !closed && Date.now() < end; ) {
      closed = readLog().some((l) => l.includes('"boot window closed"'))
      if (!closed) await new Promise((r) => setTimeout(r, 250))
    }
    expect(closed, 'the boot window closed').toBe(true)
    // A negative check: what comes late, comes within this while (and the log writes every 2 s).
    await new Promise((r) => setTimeout(r, 5_000))
    const late = readLog().filter((l) => l.includes('a boot subscriber came after the boot window closed'))
    expect(late, late.join('\n')).toEqual([])
  }, 400_000)
})
