/**
 * A runtime inside a server queues its error lines like any other line (log-appender-core.ts
 * urgentSync, 2026-12-15: one appendFileSync of an error line held the Mac server's loop 917 ms).
 * Its server's crash must still leave them on disk: the crash exits (process.exit) and a signal
 * before the server's own handler is armed (which runs no 'exit' listener) write them first, and a
 * stopped runtime's hook is gone (in-process-daemon.ts exitFlushes).
 * The work runs in a bun child (fixtures/in-process-exit-flush.ts). MACHINE SAFETY: a temp root
 * only; nothing is signalled.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'

const FIXTURE = path.resolve(__dirname, 'fixtures/in-process-exit-flush.ts')
const BUN = process.versions.bun ? process.execPath : null
const REPO = path.resolve(__dirname, '../..')
const roots: string[] = []
afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }) })

async function run(mode: 'exit' | 'raw'): Promise<{ stdout: string; stderr: string; code: number | null; dir: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inproc-exit-flush-'))
  roots.push(root)
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const dir = path.join(root, 'd')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    WALNUT_HOME_OVERRIDE: home,
    OPEN_WALNUT_HOME: path.join(root, 'walnut-home'),
    WALNUT_DAEMON_DIR: dir,
    WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy'),
    SHELL: '/bin/sh',
    PATH: guardedPath([], '/usr/bin:/bin'),
  }
  for (const k of ['WALNUT_STREAMS_DIR', 'WALNUT_DAEMON_KEEP_SESSIONS', 'WALNUT_DAEMON_STATE_DIR', 'WALNUT_DAEMON_PARENT_PID']) delete env[k]
  const out = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
    const child = execFile(BUN!, [FIXTURE, mode], { env, timeout: 40_000 }, (error, stdout, stderr) => {
      resolve({ stdout: String(stdout), stderr: String(stderr), code: error ? (typeof error.code === 'number' ? error.code : null) : 0 })
    })
    child.stdin?.end()
  })
  return { ...out, dir }
}

function logged(dir: string, text: string): boolean {
  return fs.readdirSync(dir).filter((n) => /^daemon-.*\.log$/.test(n) && !n.startsWith('daemon-exit-'))
    .some((n) => fs.readFileSync(path.join(dir, n), 'utf8').includes(text))
}

describe.skipIf(!BUN)('a server that ends right after its process manager logged an error', () => {
  it('a crash exit (process.exit) leaves the error line on disk', async () => {
    const r = await run('exit')
    expect(r.code, r.stderr.slice(-2000)).toBe(1)
    expect(logged(r.dir, 'exit-flush-probe: crash'), 'the error line in the daemon log').toBe(true)
  }, 60_000)

  it('the flush a signal\'s exit calls writes it too, and a stopped runtime leaves no exit hook', async () => {
    const r = await run('raw')
    expect(r.code, r.stderr.slice(-2000)).toBe(0)
    const out = JSON.parse(r.stdout.trim().split('\n').pop()!) as { onDisk: boolean; exitListenersBefore: number; listenersWhileRunning: number; listenersAfterStop: number }
    expect(out.onDisk, 'the error line on disk right after the flush').toBe(true)
    expect(out.listenersWhileRunning).toBe(out.exitListenersBefore + 1)
    expect(out.listenersAfterStop).toBe(out.exitListenersBefore)
  }, 60_000)

  it('the server\'s signal path with no owner yet calls that flush before it re-raises', () => {
    const source = fs.readFileSync(path.join(REPO, 'src/web/server.ts'), 'utf8')
    const body = source.slice(source.indexOf('if (signalExitArmed) return'), source.indexOf('process.kill(process.pid, name)'))
    expect(body).toContain('flushInProcessDaemonSync()')
  })
})
