/**
 * runSshBounded: every ssh call answers by its deadline, even when a
 * ProxyCommand child outlives ssh and holds its stderr pipe.
 *
 * Reported 2026-09-28: a 5s status probe answered after 11 minutes, a
 * ControlMaster start took 15, one reconnect attempt ran 47. The proxy client
 * inherits ssh's stderr, and Node's 'close' (and execFile's timeout) waits for
 * EVERY holder of the pipe, so killing ssh settled nothing while the proxy hung.
 *
 * MACHINE SAFETY: real child processes, but only `/bin/sh`, `sleep` and `cat`
 * (and a fake `ssh` script in the shape of one whose ProxyCommand never answers;
 * no test runs the real ssh, tests/setup/exec-guard.ts). Each stray grandchild is
 * a short `sleep` that exits by itself, or a long one (it must outlast the test) that
 * the test stops by the pid it wrote.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runRemoteSh, runSshBounded, RemoteCommandError } from '../../src/providers/remote-sh.js'
import { guardedPath } from '../setup/exec-guard.js'

const sh = (script: string, timeoutMs: number, input?: string) => runSshBounded(['-c', script], { bin: '/bin/sh', timeoutMs, input })

/** A sleep that outlasts any test, holding the pipes it inherited; `pidFile` gets its pid. */
const longHolder = (pidFile: string) => `sleep 600 </dev/null >/dev/null & echo $! > '${pidFile}'`
/** Stop the long holder by the pid it wrote, only while that pid is still a sleep. */
function stopHolder(pidFile: string): void {
  const pid = Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').trim() : 0)
  if (!(pid > 1)) return
  const cmd = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout.trim()
  if (cmd.startsWith('sleep 600')) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
}

describe('runSshBounded', () => {
  it('a plain command settles on close with its output and code', async () => {
    const r = await sh('echo out; echo err >&2', 10_000)
    expect(r).toMatchObject({ stdout: 'out\n', stderr: 'err\n', code: 0, timedOut: false })
    // On close: an answer taken at the pipe grace would say its pipes were held.
    expect(r.pipesHeld).toBeUndefined()
  })

  it('a non-zero exit keeps its code and stderr', async () => {
    const r = await sh('echo "Permission denied (publickey)." >&2; exit 255', 10_000)
    expect(r.code).toBe(255)
    expect(r.stderr).toContain('Permission denied')
    expect(r.timedOut).toBe(false)
  })

  it('the deadline settles at once even while a grandchild still holds stderr', async () => {
    // The shape of a stuck ProxyCommand: a background child keeps stderr open
    // and the foreground never ends. Both outlast the test: only the deadline can answer.
    const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ssh-holder-')), 'holder.pid')
    try {
      const t0 = Date.now()
      const r = await sh(`${longHolder(pidFile)}; sleep 600`, 300)
      expect(r.timedOut).toBe(true)
      expect(r.code).toBeNull()
      expect(Date.now() - t0).toBeGreaterThanOrEqual(290)
    } finally {
      stopHolder(pidFile)
      fs.rmSync(path.dirname(pidFile), { recursive: true, force: true })
    }
  })

  it('a finished command answers within the pipe grace when a grandchild outlives it', async () => {
    // ssh done, its proxy still running: the answer is ssh's, not the proxy's lifetime. The
    // proxy outlasts the test, and the 10 s deadline would say timedOut: only the grace answers.
    const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ssh-holder-')), 'holder.pid')
    try {
      const r = await sh(`echo done; ${longHolder(pidFile)}; exit 0`, 10_000)
      expect(r).toMatchObject({ stdout: 'done\n', code: 0, timedOut: false, pipesHeld: true })
    } finally {
      stopHolder(pidFile)
      fs.rmSync(path.dirname(pidFile), { recursive: true, force: true })
    }
  })

  it('carries a large stdin to a large stdout intact', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024) + '\nend\n'
    const r = await runSshBounded([], { bin: 'cat', input: big, timeoutMs: 20_000 })
    expect(r.code).toBe(0)
    expect(r.stdout.length).toBe(big.length)
    expect(r.stdout.endsWith('\nend\n')).toBe(true)
  })

  it('a binary that cannot start answers with spawnError, not a hang', async () => {
    const r = await runSshBounded(['-V'], { bin: '/nonexistent/walnut-ssh-test', timeoutMs: 5_000 })
    expect(r.spawnError).toBeInstanceOf(Error)
    expect(r.code).toBeNull()
  })
})

describe('runRemoteSh with an ssh whose ProxyCommand never answers', () => {
  it('rejects as timed out by its deadline, not when the proxy exits', async () => {
    // ssh hands its stderr to the proxy, which outlives it, and neither ends.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fake-ssh-'))
    // Both sleep past the test, as a real stuck proxy never ends: only the deadline can answer
    // (before the fix the call settled only when the proxy exited).
    const pidFile = path.join(dir, 'proxy.pid')
    fs.writeFileSync(path.join(dir, 'ssh'), `#!/bin/sh\n${longHolder(pidFile)}\nexec sleep 600\n`, { mode: 0o755 })
    const saved = process.env.PATH
    process.env.PATH = guardedPath([dir])
    const err = await runRemoteSh([
      '-F', '/dev/null', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'ProxyCommand=sleep 6', 'nobody@walnut-test.invalid',
    ], 'echo hi', 1_500).catch((e: unknown) => e).finally(() => {
      process.env.PATH = saved
      stopHolder(pidFile)
      fs.rmSync(dir, { recursive: true, force: true })
    })
    expect(err).toBeInstanceOf(RemoteCommandError)
    expect((err as Error).message).toContain('timed out after 1500ms')
  })
})
