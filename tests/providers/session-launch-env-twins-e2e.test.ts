/**
 * On the daemon booted for real (src/providers/session-env.ts): a daemon started from inside a
 * Claude Code session (its env holds CLAUDECODE, CLAUDE_CODE_CHILD_SESSION and that session's
 * ids) starts a new session's CLI without them, and an app that session opens with `open`
 * (2026-11-29: an iTerm2 opened by an agent gave every later window of the user's terminal the
 * agent's session) gets none of the session's variables: the engine's markers the CLI adds for
 * its Bash children, Walnut's, the secrets and knobs the daemon added, the page silencer.
 *
 * MACHINE SAFETY: HOME and the daemon dir are temp dirs, PATH leads with a fake `open` (it
 * prints the env it got) ahead of the exec guard, SHELL=/bin/sh; the only session is a /bin/sh
 * script that writes two files and sleeps in its own process group, SIGKILLed by group after.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { guardedPath } from '../setup/exec-guard.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { SESSION_ADDED_ENV, SESSION_PATH_DIRS } from '../../src/providers/session-env.js'

const BUN = [process.env.BUN_INSTALL && path.join(process.env.BUN_INSTALL, 'bin/bun'), path.join(os.homedir(), '.bun/bin/bun'), '/opt/homebrew/bin/bun', '/usr/local/bin/bun']
  .find((p): p is string => !!p && fs.existsSync(p))
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
let root = ''
let proc: ChildProcess | null = null
let ws: WebSocket | null = null
const started: number[] = []

afterEach(async () => {
  try { ws?.close() } catch { /* closed */ }
  ws = null
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise<void>((resolve) => proc!.once('exit', () => resolve()))
    proc.kill('SIGKILL')
    await exited
  }
  proc = null
  for (const pid of started.splice(0)) if (pid > 1) { try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ } }
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

async function boot(fakeBin: string, extraEnv: Record<string, string>): Promise<string> {
  const home = path.join(root, 'home')
  const daemonDir = path.join(root, 'd', 'open-walnut')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(daemonDir, { recursive: true })
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    SHELL: '/bin/sh',
    PATH: guardedPath([fakeBin], '/usr/bin:/bin'),
    WALNUT_DAEMON_DIR: daemonDir,
    WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams'),
    ...extraEnv,
  }
  for (const k of ['NVM_DIR', 'FNM_DIR', 'VOLTA_HOME', 'ASDF_DATA_DIR', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'WALNUT_STREAMS_DIR', 'WALNUT_DAEMON_PARENT_PID', 'WALNUT_TASK_DIR_ROOT', 'NODE_OPTIONS', 'BUN_OPTIONS']) delete env[k]
  proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 60_000)
    proc!.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    proc!.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc!, { daemonDir }, (err) => { clearTimeout(timer); reject(err) })
  })
  ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
  return daemonDir
}

let nextId = 1
function rpc(frame: Record<string, unknown>, timeoutMs = 30_000): Promise<Record<string, unknown>> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`rpc ${String(frame.cmd)} timeout`)), timeoutMs)
    const onMessage = (data: Buffer) => {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id === id) { clearTimeout(timer); ws!.off('message', onMessage); resolve(msg) }
    }
    ws!.on('message', onMessage)
    ws!.send(JSON.stringify({ id, ...frame }))
  })
}

// Each file is written whole under another name and renamed into place, so one that exists is
// complete. An end marker in the text could match the env itself (CLAUDE_CODE_SESSION_ATTENDED
// holds END) and read a file still being written. The waits allow for a loaded machine.
async function waitFile(file: string, ms = 60_000): Promise<string> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('no file ' + file)
}

const envOf = (text: string): Record<string, string> =>
  Object.fromEntries(text.split('\n').map((l) => /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => [m[1], m[2]]))

describe('an app a session opens gets no session env (the daemon for real)', () => {
  it.skipIf(!BUN)('a daemon started inside a session starts a clean CLI, and `open` from that session hands the app a plain env', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-launch-env-')))
    const fakeBin = path.join(root, 'fake-bin')
    fs.mkdirSync(fakeBin)
    // The "real" open: what LaunchServices would hand the app is this process's env.
    fs.writeFileSync(path.join(fakeBin, 'open'), '#!/bin/sh\nenv\nfor a in "$@"; do printf \'ARG:%s\\n\' "$a"; done\n', { mode: 0o755 })
    const cliSeen = path.join(root, 'cli.env')
    const appSeen = path.join(root, 'app.env')
    const daemonDir = await boot(fakeBin, {
      // What the daemon inherited from the session that started it.
      CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SESSION_ID: 'outer-claude-session', CLAUDE_PID: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli', CODEX_THREAD_ID: 'outer-thread', WALNUT_TERMINAL_SESSION_ID: 'outer-terminal',
      KEEP_ME: 'machine-setting',
    })
    // The CLI: records its own env, then does what Claude Code's Bash tool does (its markers on
    // the child) and opens an app, as an agent would.
    const script = [
      `env > '${cliSeen}.part'; mv '${cliSeen}.part' '${cliSeen}'`,
      `export CLAUDECODE=1 CLAUDE_CODE_CHILD_SESSION=1 CLAUDE_CODE_SESSION_ID=inner CLAUDE_PID=$$ AI_AGENT=claude-code`,
      `open -a iTerm 'two words' > '${appSeen}.part' 2>&1; mv '${appSeen}.part' '${appSeen}'`,
      'exec /bin/sleep 60',
    ].join('; ')
    const reply = await rpc({ cmd: 'start', sid: 'launch-env-1', args: ['/bin/sh', '-c', script], cwd: root, message: 'init\n' })
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    const pid = Number((reply as { pid?: unknown }).pid ?? (reply as { result?: { pid?: unknown } }).result?.pid)
    if (pid > 1) started.push(pid)

    const cli = envOf(await waitFile(cliSeen))
    // The CLI is no child of the session that started its daemon.
    for (const k of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'WALNUT_TERMINAL_SESSION_ID']) {
      expect(cli, k).not.toHaveProperty(k)
    }
    expect(cli.WALNUT_SESSION_ID).toBe('launch-env-1')
    expect(cli.KEEP_ME).toBe('machine-setting')
    // It names what it added, and Walnut's dirs on its PATH, for its launch shims.
    expect(cli[SESSION_ADDED_ENV].split(' ')).toEqual(expect.arrayContaining(['MCP_CONNECTION_NONBLOCKING', 'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS', 'WALNUT_SESSION_ID']))
    const launchDir = path.join(daemonDir, 'launch-bin')
    expect(cli[SESSION_PATH_DIRS].split(':')).toContain(launchDir)
    expect(cli.PATH.split(':')[0]).toBe(launchDir)
    expect(fs.existsSync(path.join(launchDir, 'open'))).toBe(true)

    const appText = await waitFile(appSeen)
    const app = envOf(appText)
    expect(appText).toContain('ARG:-a\nARG:iTerm\nARG:two words\n')
    for (const k of Object.keys(app)) expect(k, `the app got ${k}`).not.toMatch(/^(CLAUDE|CODEX_|WALNUT_|OPEN_WALNUT_|ANTHROPIC_|AI_AGENT$|MCP_CONNECTION_NONBLOCKING$)/)
    expect(app.NODE_OPTIONS ?? '').not.toContain('pw-silence-preload')
    expect(app.BUN_OPTIONS ?? '').not.toContain('pw-silence-preload')
    expect(app.KEEP_ME).toBe('machine-setting')
    expect(app.PATH.split(':')).not.toContain(launchDir)
    expect(app.PATH.split(':')[0]).toBe(fakeBin)
  }, 180_000)
})
