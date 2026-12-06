/**
 * A session's `.pgid` file names its CLI's pid, and the file outlives the CLI (a reboot, an exit
 * no daemon saw). The number then belongs to whatever has it now: a recycled pid, or on Linux a
 * thread id of another process, which kill(pid, 0) and /proc/<tid>/stat answer for like a process
 * (2026-12-06: after a reboot an MCP server's worker thread took a dead CLI's pid; an attach adopted
 * it as the session's running CLI, every send hit ENXIO, and every restart of the session was
 * refused for a CLI that did not exist, for hours).
 *
 * On a REAL daemon: a pid in a pgid file is the session's CLI only when its command line names the
 * session, for both places that read the file to adopt a CLI:
 *   attach   an attach of a sid the daemon does not hold (discoverSessionFromFiles)
 *   startup  the boot sweep of pgid files with no registry entry (cleanupOrphanedProcessGroups)
 * Each with a control: a live process whose command line names the session is still adopted.
 *
 * Hygiene: temp dirs only; the daemon and the stand-in processes are ours and stopped by pid.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { WebSocket } from 'ws'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const BUN: string | undefined = testBun()
const STRANGER = '11111111-1a1a-4a1a-8a1a-1a1a1a1a1a1a'
const NAMED = '22222222-2b2b-4b2b-8b2b-2b2b2b2b2b2b'
const THREAD = '33333333-3c3c-4c3c-8c3c-3c3c3c3c3c3c'
const BOOT_STRANGER = '44444444-4d4d-4d4d-8d4d-4d4d4d4d4d4d'
const BOOT_NAMED = '55555555-5e5e-4e5e-8e5e-5e5e5e5e5e5e'

/** A Claude CLI stand-in: init, a turn's end, idle, and gone with its stdin. */
const MOCK_CLI = `
const sid = process.argv[2]
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid })
out({ type: 'result', subtype: 'success', is_error: false, result: 'ready', session_id: sid })
out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
process.stdin.on('data', () => {})
process.stdin.on('end', () => process.exit(0))
setInterval(() => {}, 1 << 30)
`

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor<T>(fn: () => T, ms: number, label: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting for ' + label)
    await sleep(50)
  }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-pgid-'))
const pids = new Set<number>()
const sockets: WebSocket[] = []

afterAll(async () => {
  for (const ws of sockets) { try { ws.close() } catch { /* closed */ } }
  for (const pid of pids) { if (pid > 1 && alive(pid)) { try { process.kill(pid, 'SIGTERM') } catch { /* gone */ } } }
  await sleep(300)
  for (const pid of pids) { if (pid > 1 && alive(pid)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } } }
  fs.rmSync(base, { recursive: true, force: true })
})

/** A live process of its own group: a stranger, or one whose argv names `sid` as a CLI's would. */
function standIn(sid?: string): number {
  const script = path.join(base, 'stand-in.cjs')
  if (!fs.existsSync(script)) fs.writeFileSync(script, 'setInterval(() => {}, 1 << 30)\n')
  const args = sid ? [script, '-p', '--resume', sid] : [script]
  const proc = spawn(process.execPath, args, { detached: true, stdio: 'ignore' })
  proc.unref()
  pids.add(proc.pid!)
  return proc.pid!
}

/** The stream files a CLI leaves behind: an idle transcript and its pgid file. */
function leaveStream(dir: string, sid: string, pid: number): string {
  const streams = path.join(dir, 'streams')
  fs.mkdirSync(streams, { recursive: true })
  fs.writeFileSync(path.join(streams, sid + '.jsonl'), [
    { type: 'system', subtype: 'init', session_id: sid },
    { type: 'result', subtype: 'success', is_error: false, result: 'ready', session_id: sid },
    { type: 'system', subtype: 'session_state_changed', state: 'idle' },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n')
  const pgid = path.join(streams, sid + '.pgid')
  fs.writeFileSync(pgid, String(pid))
  return pgid
}

function connect(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    sockets.push(ws)
    const t = setTimeout(() => reject(new Error('ws connect timeout')), 5000)
    ws.once('open', () => { clearTimeout(t); resolve(ws) })
    ws.once('error', (e) => { clearTimeout(t); reject(e) })
  })
}
let cmdId = 1
function cmd(ws: WebSocket, body: Record<string, unknown>): Promise<Record<string, any>> {
  const id = cmdId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ws.off('message', on); reject(new Error(`cmd ${body.cmd} timed out`)) }, 15_000)
    const on = (data: WebSocket.Data) => {
      try { const m = JSON.parse(data.toString()); if (m.id === id) { clearTimeout(t); ws.off('message', on); resolve(m) } } catch { /* not json */ }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ id, ...body }))
  })
}

async function spawnDaemon(dir: string): Promise<{ port: number; pid: number }> {
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WALNUT_DAEMON_DIR: dir,
    WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
    WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
    WALNUT_REPLICA_DIR: path.join(dir, 'host-replica'),
    WALNUT_HOME_OVERRIDE: path.join(dir, 'home'),
    WALNUT_DAEMON_KEEP_SESSIONS: '1',
  }
  delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
  const proc = spawn(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: ROOT })
  if (process.env.DEBUG_DAEMON) proc.stderr?.on('data', (b) => process.stderr.write('[daemon] ' + b.toString()))
  const portFile = path.join(dir, 'daemon.port')
  await waitFor(() => fs.existsSync(portFile) && fs.existsSync(path.join(dir, 'daemon.pid')), 60_000, 'the daemon')
  const pid = parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8').trim(), 10)
  pids.add(pid)
  return { port: parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10), pid }
}

/** A thread id of `pid` that is not `pid` itself (Linux only; a node process runs several threads). */
async function threadIdOf(pid: number): Promise<number | null> {
  for (let i = 0; i < 40; i++) {
    try {
      const tid = fs.readdirSync(`/proc/${pid}/task`).map(Number).find((t) => t !== pid)
      if (tid) return tid
    } catch { return null }
    await sleep(50)
  }
  return null
}

describe.skipIf(!BUN)('a pid in a pgid file is adopted only when its command line names the session', () => {
  it('attach and the startup sweep adopt the session\'s own CLI, never a stranger or a thread', async () => {
    const dir = path.join(base, 'daemon')
    // startup: pgid files with no registry entry, there before the daemon boots.
    const bootStranger = leaveStream(dir, BOOT_STRANGER, standIn())
    const bootNamedPid = standIn(BOOT_NAMED)
    leaveStream(dir, BOOT_NAMED, bootNamedPid)
    const d = await spawnDaemon(dir)
    const ws = await connect(d.port)

    // startup, stranger: not adopted (its file stays: a renamed session's CLI names its first id).
    const bootS = await cmd(ws, { cmd: 'status', sid: BOOT_STRANGER })
    expect(bootS.alive, JSON.stringify(bootS)).not.toBe(true)
    expect(fs.existsSync(bootStranger), 'the pgid file is left as it was').toBe(true)
    // startup, control: the process naming the session is adopted.
    expect(await cmd(ws, { cmd: 'status', sid: BOOT_NAMED })).toMatchObject({ ok: true, exists: true, alive: true, pid: bootNamedPid })

    // attach, stranger: a live process that is not the session's CLI.
    leaveStream(dir, STRANGER, standIn())
    await cmd(ws, { cmd: 'attach', sid: STRANGER, fromOffset: 0 })
    const s = await cmd(ws, { cmd: 'status', sid: STRANGER })
    expect(s.alive, JSON.stringify(s)).not.toBe(true)
    // ...and the session starts again: the stranger is never its "running CLI" (the user-visible
    // symptom was every restart refused as session_live).
    const mock = path.join(base, 'mock-cli.cjs')
    fs.writeFileSync(mock, MOCK_CLI)
    const cwd = fs.mkdtempSync(path.join(base, 'work-'))
    const started = await cmd(ws, { cmd: 'start', sid: STRANGER, cwd, message: 'resume', args: [process.execPath, mock, STRANGER] })
    expect(started.ok, JSON.stringify(started)).toBe(true)
    const restarted = await cmd(ws, { cmd: 'status', sid: STRANGER })
    if (typeof restarted.pid === 'number') pids.add(restarted.pid)

    // attach, control: the process naming the session is its CLI.
    const namedPid = standIn(NAMED)
    leaveStream(dir, NAMED, namedPid)
    await cmd(ws, { cmd: 'attach', sid: NAMED, fromOffset: 0 })
    expect(await cmd(ws, { cmd: 'status', sid: NAMED })).toMatchObject({ ok: true, exists: true, alive: true, pid: namedPid })

    // attach, thread (Linux): a thread id answers kill(tid, 0) and /proc/<tid>/stat like a process.
    if (process.platform === 'linux') {
      const tid = await threadIdOf(standIn())
      expect(tid, 'a stand-in thread id').toBeTruthy()
      expect(alive(tid!), 'kill(tid, 0) answers for a thread').toBe(true)
      leaveStream(dir, THREAD, tid!)
      await cmd(ws, { cmd: 'attach', sid: THREAD, fromOffset: 0 })
      const t = await cmd(ws, { cmd: 'status', sid: THREAD })
      expect(t.alive, JSON.stringify(t)).not.toBe(true)
    }
  }, 120_000)
})

describe('readProcStartTime: a thread id is not a process', () => {
  // A fake /proc: pid 900 is a process (its own thread group), tid 901 a thread of it.
  const files: Record<string, string> = {
    '/proc/900/stat': '900 (node) S 1 900 900 0 -1 0 0 0 0 0 0 0 0 0 20 0 7 0 3774044 0 0',
    '/proc/900/status': 'Name:\tnode\nTgid:\t900\nPid:\t900\n',
    '/proc/901/stat': '901 (tokio-rt-worker) S 1 900 900 0 -1 0 0 0 0 0 0 0 0 0 20 0 7 0 3774100 0 0',
    '/proc/901/status': 'Name:\ttokio-rt-worker\nTgid:\t900\nPid:\t901\n',
    '/proc/self/stat': '1 (x) S',
  }
  const fakeFs = {
    readFileSync: (p: string) => { if (p in files) return files[p]!; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
    existsSync: (p: string) => p in files,
  } as unknown as Parameters<typeof import('../../src/providers/daemon-core.js').readProcStartTime>[0]

  it('reads a process\'s start time, and a thread\'s as one no recorded start time equals', async () => {
    const { readProcStartTime } = await import('../../src/providers/daemon-core.js')
    expect(readProcStartTime(fakeFs, 900)).toBe('3774044')
    expect(readProcStartTime(fakeFs, 901)).toBe('thread-of-900')
    expect(readProcStartTime(fakeFs, 902), 'a pid that is gone').toBeNull()
  })
})

describe('the identity checks a recorded pid meets', () => {
  it('on this Linux host a real thread id reads as a thread, this process as itself', async () => {
    if (process.platform !== 'linux') return
    const { readProcStartTime } = await import('../../src/providers/daemon-core.js')
    const tid = fs.readdirSync(`/proc/${process.pid}/task`).map(Number).find((t) => t !== process.pid)
    expect(tid, 'a thread of this test process').toBeTruthy()
    expect(readProcStartTime(fs, tid!)).toBe(`thread-of-${process.pid}`)
    expect(readProcStartTime(fs, process.pid)).toMatch(/^\d+$/)
  })

  it('reconcile never adopts a thread, with or without a recorded start time', async () => {
    const { reconcileVerdict } = await import('../../src/providers/daemon-core.js')
    const io = { bootId: undefined, kill: () => {}, startTimeOf: () => 'thread-of-10984' }
    expect(reconcileVerdict({ pid: 11012, startTime: '3774044' }, io)).toBe('reconcile-pid-recycled')
    expect(reconcileVerdict({ pid: 11012 }, io)).toBe('reconcile-pid-recycled')
    expect(reconcileVerdict({ pid: 11012, startTime: '3774044' }, { ...io, startTimeOf: () => '3774044' })).toBeNull()
  })

  it('pgidProcessIsSession reads every form a Walnut CLI names its session in', async () => {
    const { pgidProcessIsSession } = await import('../../src/providers/daemon-core.js')
    const sid = NAMED
    const of = (line: string | null) => async () => line
    const cases: Array<[string | null, boolean | null]> = [
      [`claude -p --output-format stream-json --resume ${sid} --append-system-prompt-file /x`, true],
      [`claude -p --session-id ${sid}`, true],
      [`claude -p --session-id=${sid}`, true],
      [`claude -p --resume=${sid}`, true],
      [`claude -p --resume ${STRANGER} --fork-session --session-id ${sid}`, true],
      [`zsh -c . /x/preamble.sh; exec claude -p --resume ${sid} --model m`, true],
      [`claude -p --resume ${sid} --fork-session --session-id ${STRANGER}`, false],
      ['/opt/acme-mcp/bin/acme-mcp --bundle default', false],
      [`claude -p --resume ${STRANGER}`, false],
      ['', null],
      [null, null],
    ]
    for (const [line, want] of cases) expect(await pgidProcessIsSession(4242, sid, of(line)), String(line)).toBe(want)
    expect(await pgidProcessIsSession(1, sid, of(`claude -p --resume ${sid}`)), 'pid 1').toBe(false)
  })
})
