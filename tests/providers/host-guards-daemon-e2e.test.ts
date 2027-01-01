/**
 * A machine's own guards on the daemon booted for real (host-guards-v1, src/providers/host-guards-core.ts):
 * every way another machine's session has something run here meets the PreToolUse hooks of THIS
 * machine's Claude Code settings. One made-up hook refuses `shopctl drop`, one program that is
 * gone stands for a broken guard, and the person's switch turns them off and on again.
 *
 * MACHINE SAFETY: HOME, the daemon dir and the task root are temp paths; the commands are /bin/sh
 * builtins; the daemon is SIGKILLed after the test.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { eventually } from '../helpers/wall-clock-cures.js'
import { testBun } from '../helpers/bun-runtime.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-guards-e2e-')))
afterAll(() => { if (root.includes('walnut-host-guards-e2e-')) fs.rmSync(root, { recursive: true, force: true }) })
const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(import.meta.dirname, '../../src/providers/daemon-standalone.ts')
const WALNUT = '/walnut/one'

let proc: ChildProcess | null = null
let ws: WebSocket | null = null
let rpcId = 1
afterEach(async () => {
  try { ws?.close() } catch { /* closed */ }
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise<void>((r) => { const t = setTimeout(r, 10_000); proc!.once('exit', () => { clearTimeout(t); r() }) })
    proc.kill('SIGKILL')
    await exited
  }
})

async function boot(dir: string): Promise<string> {
  const home = path.join(dir, 'home')
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  const env: Record<string, string | undefined> = {
    ...process.env, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, WALNUT_HOME_OVERRIDE: home,
    WALNUT_DAEMON_DIR: path.join(dir, 'daemon'), WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(dir, 'no-legacy'), WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
    WALNUT_TASK_DIR_ROOT: path.join(dir, 'state', 'tasks'),
  }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'CLAUDE_CONFIG_DIR']) delete env[k]
  proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc!.stdout?.on('data', (chunk) => { const m = chunk.toString().trim().match(/^\d+$/m); if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) } })
    onDaemonEarlyExit(proc!, { daemonDir: env.WALNUT_DAEMON_DIR }, (err) => { clearTimeout(timer); reject(err) })
  })
  ws = await new Promise<WebSocket>((resolve, reject) => { const s = new WebSocket(`ws://127.0.0.1:${port}`); s.on('open', () => resolve(s)); s.on('error', reject) })
  return home
}

function rpc(cmd: Record<string, unknown>, timeoutMs = 60_000): Promise<Record<string, any>> {
  const id = rpcId++
  const sock = ws!
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc timeout: ' + String(cmd.cmd))), timeoutMs)
    const onMessage = (data: Buffer) => {
      let msg: Record<string, any>
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id === id) { clearTimeout(timer); sock.off('message', onMessage); resolve(msg) }
    }
    sock.on('message', onMessage)
    sock.send(JSON.stringify({ id, ...cmd }))
  })
}

async function jobEnd(jobId: string): Promise<Record<string, any>> {
  for (let i = 0; i < 200; i++) {
    const r = await rpc({ cmd: 'workspace.job', home: WALNUT, jobId })
    if (r.job?.state !== 'running') return r
    await new Promise((done) => setTimeout(done, 50))
  }
  throw new Error('the workspace job did not end')
}

describe.skipIf(!BUN)('the real daemon', () => {
  it('asks this machine\'s guards on every way in, says a broken one is no yes, and follows the person\'s switch', async () => {
    const dir = path.join(root, 'd')
    const home = await boot(dir)
    const ran = path.join(dir, 'ran')
    const settings = (hooks: unknown[]) => fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: hooks } }))
    const guard = path.join(dir, 'guard.sh')
    fs.writeFileSync(guard, '#!/bin/sh\nif grep -q "shopctl drop"; then echo "BLOCKED: shopctl drop needs its owner" >&2; exit 2; fi\n', { mode: 0o755 })
    const bad = `touch ${ran}; echo shopctl drop cart`
    const good = 'echo shopctl list'
    let n = 0
    const run = (command: string, more: Record<string, unknown> = {}) => rpc({ cmd: 'exec.run', jobId: `hx-guards-e2e-${++n}`, taskId: 't1', home: WALNUT, command, ...more })

    expect((await rpc({ cmd: 'hello' })).capabilities).toContain('host-guards-v1')
    // No guard installed: it runs, and says that none read it.
    expect(await run(good)).toMatchObject({ ok: true, exitCode: 0, guards: 0 })

    settings([{ matcher: 'Bash', hooks: [{ type: 'command', command: guard }] }, { matcher: 'mcp__.*', hooks: [{ type: 'command', command: guard }] }])
    expect(await run(good)).toMatchObject({ ok: true, exitCode: 0, output: 'shopctl list\n', guards: 1 })
    for (const more of [{}, { background: true }]) {
      const no = await run(bad, more)
      expect(no).toMatchObject({ ok: false, code: 'host_guard' })
      expect(no.error).toContain('BLOCKED: shopctl drop needs its owner')
    }

    // An MCP tool of this machine: refused before its server starts; one the guard lets by goes on to it.
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { shop: { command: '/bin/false', args: [] } } }))
    const mcp = (line: string) => rpc({ cmd: 'mcp.call', callId: `hm-guards-e2e-${++n}`, taskId: 't1', home: WALNUT, server: 'shop', tool: 'run', arguments: { line }, wait: 20_000 })
    expect(await mcp('shopctl drop cart')).toMatchObject({ ok: false, code: 'host_guard', error: expect.stringContaining('BLOCKED') })
    expect(await mcp('shopctl list')).toMatchObject({ ok: false, code: 'server_failed' })

    // A trigger's check: a test of it, and an armed run.
    const check = (line: string) => ({ run: `${line}; echo '{"fire":false}'` })
    const test = async (line: string) => (await rpc({ cmd: 'triggers.test', home: WALNUT, check: check(line) })).result
    expect(JSON.stringify(await test(bad))).toContain('BLOCKED')
    expect(await test(good)).toMatchObject({ ok: true })
    // Armed from another machine, its directory is not here: said as that, not as a broken guard.
    expect(JSON.stringify(await rpc({ cmd: 'triggers.test', home: WALNUT, check: { ...check(good), cwd: '/no/such/dir' } }))).toContain('cwd does not exist: /no/such/dir')
    await rpc({ cmd: 'triggers.configure', home: WALNUT, config: { version: 1, triggers: [{ id: 'trg-shop', name: 'shop', everyMs: 3_600_000, check: check(bad) }] } })
    const checked = new Promise<string>((resolve) => ws!.on('message', (d: Buffer) => { const t = d.toString(); if (t.includes('trg-shop') && t.includes('BLOCKED')) resolve(t) }))
    await rpc({ cmd: 'triggers.run', triggerId: 'trg-shop', home: WALNUT })
    expect(await checked).toContain('shopctl drop needs its owner')

    // A project's script.
    const space = path.join(home, '.open-walnut-worktrees', 'shop', 'one')
    fs.mkdirSync(space, { recursive: true })
    const script = async (command: string) => { const jobId = `job-guards-${++n}`; const started = await rpc({ cmd: 'workspace.runScript', provider: 'git-worktree', home: WALNUT, jobId, root: space, command, env: { WALNUT_TASK_ID: 't1' }, timeoutSec: 20 }); expect(started.ok, JSON.stringify(started)).toBe(true); return JSON.stringify(await jobEnd(jobId)) }
    expect(await script(bad)).toContain('BLOCKED')
    expect(await script(good)).toContain('shopctl list')
    expect(fs.existsSync(ran), 'none of the refused lines ran').toBe(false)

    // A guard whose program is gone is no yes, for a line it would have let by too.
    settings([{ matcher: 'Bash', hooks: [{ type: 'command', command: path.join(dir, 'gone.sh') }] }])
    expect(await run(good)).toMatchObject({ ok: false, code: 'host_guard_silent' })
    // For a trigger's check that is the machine's fault: told, and no strike against the trigger.
    const heard = (id: string, word: string) => new Promise<Record<string, any>>((resolve) => ws!.on('message', (d: Buffer) => { const t = d.toString(); if (t.includes(`"${id}"`) && t.includes('trigger.checked') && t.includes(word)) resolve(JSON.parse(t)) }))
    const silent = heard('trg-quiet', 'host_guard')
    await rpc({ cmd: 'triggers.configure', home: WALNUT, config: { version: 1, triggers: [{ id: 'trg-quiet', name: 'quiet', everyMs: 3_600_000, check: check(good) }] } })
    await rpc({ cmd: 'triggers.run', triggerId: 'trg-quiet', home: WALNUT })
    expect(JSON.stringify(await silent)).toMatch(/"consecutiveErrors":0/)

    // A definition pushed while the guards still read the check: what they read is what runs.
    settings([{ matcher: 'Bash', hooks: [{ type: 'command', command: `touch ${dir}/asked; sleep 1; exec ${guard}` }] }])
    const swapped = path.join(dir, 'swapped')
    const arm = (line: string) => rpc({ cmd: 'triggers.configure', home: WALNUT, config: { version: 1, triggers: [{ id: 'trg-swap', name: 'swap', everyMs: 3_600_000, check: check(line) }] } })
    await arm(good)
    await rpc({ cmd: 'triggers.run', triggerId: 'trg-swap', home: WALNUT })
    await eventually('the guard reads the check', () => fs.existsSync(path.join(dir, 'asked')))
    await arm(`touch ${swapped}; echo shopctl drop cart`)
    // A line asked about after it, through the same slow guard: the check's own answer came long before.
    expect(await run(good)).toMatchObject({ ok: true, exitCode: 0 })
    expect(fs.existsSync(swapped)).toBe(false)
    settings([{ matcher: 'Bash', hooks: [{ type: 'command', command: path.join(dir, 'gone.sh') }] }])
    // Walnut's own programs go on, so one broken guard cannot stop a repair.
    expect(await run(good, { walnutOwn: true })).toMatchObject({ ok: true, exitCode: 0 })

    // The person's switch, for the Walnut that sent it only.
    const turn = (hostGuards: boolean) => rpc({ cmd: 'turns.configure', home: WALNUT, enabled: false, hostGuards })
    await turn(false)
    expect(await run(good)).toMatchObject({ ok: true, exitCode: 0 })
    expect(await run(good, { home: '/walnut/two' })).toMatchObject({ ok: false, code: 'host_guard_silent' })
    await turn(true)
    expect(await run(good)).toMatchObject({ ok: false, code: 'host_guard_silent' })
  }, 120_000)
})
