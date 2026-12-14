/**
 * A host's process manager reads a session's transcript for the search ledger's file names
 * (ledger.scan, capability 'ledger-v1', src/providers/session-ledger-core.ts), in the session daemon
 * (daemon-standalone.ts) booted for real.
 *
 * The incident (2026-12-14): a host running no Walnut server of its own (only its process manager)
 * had none of its sessions read for file names, so a session there that wrote a file 210 MB before
 * its transcript's end was never found by that file's name. Only names and a cursor cross the link.
 *
 * MACHINE SAFETY: HOME, the daemon dir and the streams dir are temp paths; no
 * CLI is started; the daemon is SIGKILLed after each test.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { encodeProjectPathCore } from '../../src/providers/session-changes-core.js'
import { MANIFEST_SUFFIX } from '../../src/providers/transcript-archive-names.js'
import { testBun } from '../helpers/bun-runtime.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'

const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')

let root = ''
let proc: ChildProcess | null = null
let ws: WebSocket | null = null
let rpcId = 1

afterEach(async () => {
  try { ws?.close() } catch { /* already closed */ }
  ws = null
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise<void>((resolve) => { const t = setTimeout(resolve, 10_000); proc!.once('exit', () => { clearTimeout(t); resolve() }) })
    proc.kill('SIGKILL')
    await exited
  }
  proc = null
  if (root) fs.rmSync(root, { recursive: true, force: true })
})

async function boot(home: string, daemonDir: string): Promise<void> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    SHELL: '/bin/sh',
    HOME: home,
    WALNUT_DAEMON_DIR: daemonDir,
    WALNUT_STREAMS_DIR: path.join(root, 'streams'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams'),
    WALNUT_SPAWN_JOURNAL: path.join(root, 'spawn-journal.jsonl'),
    // Logs each command's cmd_recv line: logSettled() waits for one.
    WALNUT_DAEMON_DEBUG: '1',
  }
  proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc!.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    proc!.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc!, { daemonDir: daemonDir }, (err) => { clearTimeout(timer); reject(err) })
  })
  ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
}

function rpc(cmd: Record<string, unknown>, timeoutMs = 30_000): Promise<Record<string, unknown>> {
  const id = rpcId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc timeout: ' + String(cmd.cmd))), timeoutMs)
    const onMessage = (data: Buffer) => {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id === id) { clearTimeout(timer); ws!.off('message', onMessage); resolve(msg) }
    }
    ws!.on('message', onMessage)
    ws!.send(JSON.stringify({ id, ...cmd }))
  })
}

const L = (o: unknown) => JSON.stringify(o) + '\n'
const bash = (command: string) => L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command } }] } })
const talk = (i: number) => L({ type: 'user', message: { role: 'user', content: `later ${i} ${'q'.repeat(8000)}` } })

describe.skipIf(!BUN)('ledger.scan, standalone daemon (bun)', () => {
  it('answers the file names of the whole transcript in bounded steps, and never restores an archive', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ledger-scan-')))
    const home = path.join(root, 'home')
    const daemonDir = path.join(root, 'daemon')
    const cwd = path.join(root, 'work')
    const projectDir = path.join(home, '.claude', 'projects', encodeProjectPathCore(cwd))
    fs.mkdirSync(projectDir, { recursive: true })
    const sid = 'ledger-host-sid'
    const transcript = path.join(projectDir, `${sid}.jsonl`)
    // The file written early, then 3 MB of later talk: three steps of 1 MB.
    let text = bash("cat >> ~/.claude/cedar-golden.local.yaml <<'EOF'\n# body.md\nEOF")
    for (let i = 0; i < 380; i++) text += talk(i)
    text += bash('bun run test tests/late-check.test.ts')
    fs.writeFileSync(transcript, text)
    const size = fs.statSync(transcript).size
    // An archived session: only its manifest and archive lie here.
    fs.writeFileSync(path.join(projectDir, 'archived-sid' + MANIFEST_SUFFIX), '{}')
    fs.writeFileSync(path.join(projectDir, 'archived-sid.jsonl.gz'), '')

    await boot(home, daemonDir)
    const names: string[] = []
    let from: unknown = undefined
    let steps = 0
    for (; steps < 10; steps++) {
      const r = await rpc({ cmd: 'ledger.scan', sid, cwd, ...(from ? { from } : {}), stepBytes: 1024 * 1024 })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      expect(r.size).toBe(size)
      names.push(...(r.names as string[]))
      from = { epoch: r.epoch, at: r.at }
      if (r.at === size) break
    }
    expect(steps + 1).toBeGreaterThanOrEqual(3)
    expect(names).toEqual(['cedar-golden.local.yaml', 'late-check.test.ts'])

    // Read to the end: the next step reads nothing again.
    const again = await rpc({ cmd: 'ledger.scan', sid, cwd, from, stepBytes: 1024 * 1024 })
    expect(again).toMatchObject({ ok: true, at: size, names: [] })
    // No cwd: found by its folder all the same.
    expect((await rpc({ cmd: 'ledger.scan', sid, stepBytes: 64 * 1024 * 1024 })).names).toEqual(['cedar-golden.local.yaml', 'late-check.test.ts'])

    expect(await rpc({ cmd: 'ledger.scan', sid: 'no-such-sid', cwd })).toMatchObject({ ok: true, missing: true })
    expect(await rpc({ cmd: 'ledger.scan', sid: 'archived-sid', cwd })).toMatchObject({ ok: true, missing: true })
    expect(fs.existsSync(path.join(projectDir, 'archived-sid' + MANIFEST_SUFFIX))).toBe(true)
    expect(fs.existsSync(path.join(projectDir, 'archived-sid.jsonl'))).toBe(false)
    expect((await rpc({ cmd: 'ledger.scan', sid: '../x' })).ok).toBe(false)
    // Found but not readable: a failure (no verdict), never "missing" (which waits a day).
    fs.chmodSync(transcript, 0o000)
    try {
      if (process.getuid?.() !== 0) expect(await rpc({ cmd: 'ledger.scan', sid, cwd })).toMatchObject({ ok: false })
    } finally { fs.chmodSync(transcript, 0o644) }
  }, 90_000)
})
