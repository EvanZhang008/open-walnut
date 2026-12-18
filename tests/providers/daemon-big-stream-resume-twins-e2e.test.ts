/**
 * A resume or an attach of a big stream file, run by the session daemon
 * (daemon-standalone.ts) booted for real.
 *
 * Why: on 2026-10-27 a resume of a session whose stream file was 2.5 GB, with
 * no checkpoint the daemon could use (a checkpoint format change had rejected
 * it), folded the whole file on the daemon's one thread before it answered
 * anything: every local session went quiet for 214 s. These tests pin that a
 * fold of any size leaves the daemon answering, that it leaves a checkpoint so
 * the next resume is cheap, that a stop during the fold ends it, and that a
 * resume of a file over the rotation cap then starts a fresh file (the
 * conversation lives in the Claude transcript, which must exist for that; a
 * file whose fold holds an armed cron or wakeup rotates too, and the fresh
 * file opens with a carry line naming them).
 *
 * The file is 128 MB by default with a background task every turn (the
 * quadratic case); WALNUT_TEST_BIG_STREAM_MB and WALNUT_TEST_BIG_STREAM_TASK_EVERY
 * scale it (the 2026-10-27 proof ran 3000 MB, a task every 10 turns).
 *
 * MACHINE SAFETY: HOME, the daemon dir and the streams dir are temp paths, the
 * "CLI" is /bin/sh, and the daemon is SIGKILLed after each test.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { guardedPath } from '../setup/exec-guard.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'
import { testBun } from '../helpers/bun-runtime.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { logLineLanded } from '../helpers/wall-clock-cures.js'

let root = ''
const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const BIG_MB = parseInt(process.env.WALNUT_TEST_BIG_STREAM_MB || '', 10) || 128
// One background task every this many turns (1 is the quadratic stress case).
const TASK_EVERY = parseInt(process.env.WALNUT_TEST_BIG_STREAM_TASK_EVERY || '', 10) || 1
// The daemon must answer a few pings before it answers the fold: a fold that
// held its loop in one block (2026-10-27) answers none until it is done. A count
// of answers, not a wait timed against the fold, so a busy machine cannot tip it.
const MIN_PINGS = 3
let proc: ChildProcess | null = null
let ws: WebSocket | null = null
let rpcId = 1

interface Dirs { home: string; streams: string; daemon: string }

function makeDirs(): Dirs {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-bigstream-')))
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  return { home, streams: path.join(root, 'streams'), daemon: path.join(root, 'daemon') }
}

async function boot(dirs: Dirs, extra: Record<string, string> = {}): Promise<void> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    SHELL: '/bin/sh',
    PATH: guardedPath([], '/usr/bin:/bin'),
    HOME: dirs.home,
    CLAUDE_CONFIG_DIR: undefined,
    WALNUT_DAEMON_DIR: dirs.daemon,
    WALNUT_STREAMS_DIR: dirs.streams,
    WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams'),
    WALNUT_SPAWN_JOURNAL: path.join(root, 'spawn-journal.jsonl'),
    // No compaction sweep during a test: it would read the same file.
    WALNUT_STREAM_COMPACT_SWEEP_MS: '600000000',
    ...extra,
  }
  proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc!.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    proc!.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc!, { daemonDir: dirs.daemon }, (err) => { clearTimeout(timer); reject(err) })
  })
  ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
}

async function stop(): Promise<void> {
  try { ws?.close() } catch { /* already closed */ }
  ws = null
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 10_000)
      proc!.once('exit', () => { clearTimeout(t); resolve() })
    })
    proc.kill('SIGKILL')
    await exited
  }
  proc = null
}

function rpc(cmd: Record<string, unknown>, timeoutMs = 600_000): Promise<Record<string, unknown>> {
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

/**
 * Run `work` while pinging the daemon: the pings it answered before it answered `work` (its loop
 * turned while the work went on), and the slowest ping answer in ms, for the log only.
 */
async function pingsDuring<T>(work: Promise<T>): Promise<{ result: T; answeredBefore: number; worstPingMs: number }> {
  let done = false
  let answered = false
  let answeredBefore = 0
  let worst = 0
  const pinger = (async () => {
    while (!done) {
      const t0 = Date.now()
      await rpc({ cmd: 'ping' })
      worst = Math.max(worst, Date.now() - t0)
      if (!answered) answeredBefore++
      await new Promise((r) => setTimeout(r, 20))
    }
  })()
  let result: T
  try {
    result = await work.finally(() => { answered = true })
  } finally {
    done = true
    await pinger
  }
  return { result, answeredBefore, worstPingMs: worst }
}

/**
 * Overwrite, in place (the same file, inode and size), one tool result line near the middle of
 * `file` with a task_started line for `taskId` of the same length: a fold that reads the file from
 * its start finds the task, one that starts from a checkpoint past it never does.
 */
function plantTaskMidFile(file: string, taskId: string): void {
  const fd = fs.openSync(file, 'r+')
  try {
    const from = Math.floor(fs.fstatSync(fd).size / 2)
    const buf = Buffer.alloc(64 * 1024)
    const text = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, from)).toString('latin1')
    const at = text.indexOf('\n{"type":"user","message":{"content":[{"type":"tool_result"')
    const end = at < 0 ? -1 : text.indexOf('\n', at + 1)
    if (end < 0) throw new Error('no whole tool result line near the middle of the stream file')
    const line = JSON.stringify({ type: 'system', subtype: 'task_started', task_id: taskId, description: 'planted', tool_use_id: 'tu-planted', pad: '' })
    const room = end - at - 1 - line.length
    if (room < 0) throw new Error('the tool result line is shorter than the planted line')
    fs.writeSync(fd, line.replace('"pad":""', `"pad":"${' '.repeat(room)}"`), from + at + 1, 'latin1')
  } finally {
    fs.closeSync(fd)
  }
}

async function waitFor(check: () => boolean, ms = 20_000, every = 50): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, every))
  }
  return check()
}

function daemonLog(dirs: Dirs): string {
  try {
    return fs.readdirSync(dirs.daemon).filter((f) => f.startsWith('daemon-') && f.endsWith('.log'))
      .map((f) => fs.readFileSync(path.join(dirs.daemon, f), 'utf8')).join('')
  } catch { return '' }
}

/** Bytes the daemon process has read so far (Linux /proc/<pid>/io `rchar`); null where that cannot be read. */
function daemonReadBytes(): number | null {
  if (!proc?.pid) return null
  try {
    const m = /^rchar: (\d+)/m.exec(fs.readFileSync(`/proc/${proc.pid}/io`, 'utf8'))
    return m ? Number(m[1]) : null
  } catch { return null }
}

const L = (o: unknown) => JSON.stringify(o) + '\n'
const WAKEUP_AT = Date.now() + 3_600_000
const epochOf = (file: string) => { const st = fs.statSync(file); return `${st.dev}:${st.ino}:${Math.floor(st.birthtimeMs)}` }

/**
 * Write a stream file of about `mb` MB shaped like a real one: turns of token
 * deltas, assistant text, tool calls with large results, and background task
 * lines. It ends with a finished turn and one background task still running.
 */
function writeBigStream(file: string, mb: number, opts: { cron?: boolean } = {}): number {
  const fd = fs.openSync(file, 'w')
  const target = mb * 1024 * 1024
  let size = 0
  const put = (s: string) => { fs.writeSync(fd, s); size += Buffer.byteLength(s) }
  put(L({ type: 'system', subtype: 'init', session_id: 'big-real-id' }))
  if (opts.cron) {
    // An armed cron and a ScheduleWakeup: both outlive the process.
    put(L({ type: 'user', message: { role: 'user', content: 'arm a loop' } }))
    put(L({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-cron', name: 'CronCreate', input: { cron: '7 9 * * *' } }] } }))
    put(L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-cron', content: 'ok' }] }, tool_use_result: { id: 'job-1' } }))
    put(L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-wake', content: 'Next wakeup scheduled' }] }, tool_use_result: { scheduledFor: WAKEUP_AT } }))
  }
  const delta = L({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'word '.repeat(30) } } })
  const result = 'r'.repeat(6000)
  let turn = 0
  while (size < target) {
    turn++
    const block: string[] = []
    block.push(L({ type: 'user', message: { role: 'user', content: 'turn ' + turn } }))
    for (let i = 0; i < 40; i++) block.push(delta)
    block.push(L({ type: 'system', subtype: 'thinking_tokens', tokens: 40 }))
    block.push(L({ type: 'assistant', message: { content: [{ type: 'text', text: 'answer '.repeat(200) }] } }))
    block.push(L({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-' + turn, name: 'Bash', input: { command: 'ls' } }] } }))
    block.push(L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-' + turn, content: result }] } }))
    // One background task per turn with progress ticks: a long session holds
    // thousands of tasks (the 2026-10-27 stream's task pass was quadratic in them).
    if (turn === 50 || turn % TASK_EVERY === 0) {
      block.push(L({ type: 'system', subtype: 'task_started', task_id: 'bg-' + turn, description: 'build', tool_use_id: 'tu-' + turn }))
      for (let i = 0; i < 8; i++) block.push(L({ type: 'system', subtype: 'task_progress', task_id: 'bg-' + turn, tool_use_id: 'tu-' + turn, description: 'step ' + i }))
      block.push(L({ type: 'system', subtype: 'task_notification', task_id: 'bg-' + turn, tool_use_id: 'tu-' + turn, status: 'completed' }))
    }
    block.push(L({ duration_api_ms: 10, stop_reason: 'end_turn', type: 'result', subtype: 'success', is_error: false, num_turns: turn }))
    block.push(L({ type: 'system', subtype: 'session_state_changed', state: 'idle' }))
    put(block.join(''))
  }
  put(L({ type: 'system', subtype: 'task_started', task_id: 'bg-last', description: 'still running' }))
  fs.closeSync(fd)
  return size
}

afterEach(async () => {
  await stop()
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

describe.skipIf(!BUN)('big stream resume: standalone daemon (bun)', () => {
  it('a resume with no checkpoint folds the whole file while the daemon keeps answering, and leaves a checkpoint', async () => {
    const dirs = makeDirs()
    await boot(dirs)
    fs.mkdirSync(dirs.streams, { recursive: true })
    const jsonl = path.join(dirs.streams, 'big-1.jsonl')
    const size = writeBigStream(jsonl, BIG_MB)
    const ino = fs.statSync(jsonl).ino

    const t0 = Date.now()
    const { result: resumed, answeredBefore, worstPingMs } = await pingsDuring(rpc({
      cmd: 'start', sid: 'big-1', cwd: root, message: '', mode: 'default', resume: true,
      args: ['/bin/sh', '-c', 'sleep 30', 'sh'],
    }))
    console.log(`[big-stream] standalone: ${BIG_MB} MB resume ${Date.now() - t0} ms, ${answeredBefore} pings answered during it, worst ${worstPingMs} ms`)
    expect(resumed.ok).toBe(true)
    // The fold read every complete line: the watcher starts at the end.
    expect(resumed.offset).toBe(size)
    expect(fs.statSync(jsonl).ino).toBe(ino)
    expect(answeredBefore).toBeGreaterThanOrEqual(MIN_PINGS)

    const state = await rpc({ cmd: 'getState', sid: 'big-1' })
    expect((state.snapshot as { v: number }).v).toBe(size)
    const tasks = (state.taskState as { tasks: Record<string, { status: string }> }).tasks
    expect(tasks['bg-last']?.status).toBe('running')
    expect(tasks['bg-50']?.status).toBe('completed')

    // The checkpoint the fold left describes the whole file.
    const ck = JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8'))
    expect(ck.epoch).toBe(epochOf(jsonl))
    expect(ck.boundary).toBe(size)

    // So the next resume (a restarted daemon, nothing in memory) starts from the checkpoint and never
    // reads the file before it: a task planted in the middle, which a fold from the start would find,
    // stays unknown (what the resume read, not how long it took on this machine).
    await rpc({ cmd: 'stop', sid: 'big-1' })
    await stop()
    plantTaskMidFile(jsonl, 'bg-planted')
    expect(fs.statSync(jsonl).ino).toBe(ino)
    await boot(dirs)
    const again = await rpc({
      cmd: 'start', sid: 'big-1', cwd: root, message: '', mode: 'default', resume: true,
      args: ['/bin/sh', '-c', 'sleep 30', 'sh'],
    })
    expect(again.ok).toBe(true)
    expect(again.offset as number).toBeGreaterThanOrEqual(size)
    const later = await rpc({ cmd: 'getState', sid: 'big-1' })
    const laterTasks = (later.taskState as { tasks: Record<string, { status: string }> }).tasks
    expect(laterTasks['bg-last']?.status).toBe('running')
    expect(laterTasks['bg-50']?.status).toBe('completed')
    expect(laterTasks['bg-planted']).toBeUndefined()
    await rpc({ cmd: 'stop', sid: 'big-1' })
  }, 900_000)

  it('an attach that discovers a big unknown stream folds it while the daemon keeps answering', async () => {
    const dirs = makeDirs()
    await boot(dirs)
    fs.mkdirSync(dirs.streams, { recursive: true })
    const jsonl = path.join(dirs.streams, 'big-2.jsonl')
    const size = writeBigStream(jsonl, BIG_MB)
    const t0 = Date.now()
    const { result: attached, answeredBefore, worstPingMs } = await pingsDuring(rpc({ cmd: 'attach', sid: 'big-2', fromOffset: 0 }))
    console.log(`[big-stream] standalone: ${BIG_MB} MB attach ${Date.now() - t0} ms, ${answeredBefore} pings answered during it, worst ${worstPingMs} ms`)
    expect(attached.ok).toBe(true)
    expect(attached.alive).toBe(false)
    expect(answeredBefore).toBeGreaterThanOrEqual(MIN_PINGS)
    const state = await rpc({ cmd: 'getState', sid: 'big-2' })
    expect((state.snapshot as { v: number }).v).toBe(size)
    expect((state.taskState as { tasks: Record<string, { status: string }> }).tasks['bg-last']?.status).toBe('running')
  }, 900_000)

  it('a resume of a file over the rotation cap starts a fresh file when the transcript exists', async () => {
    const dirs = makeDirs()
    await boot(dirs, { WALNUT_STREAM_ROTATE_BYTES: String(4 * 1024 * 1024) })
    fs.mkdirSync(dirs.streams, { recursive: true })
    const projects = path.join(dirs.home, '.claude', 'projects', '-work-repo')
    fs.mkdirSync(projects, { recursive: true })
    fs.writeFileSync(path.join(projects, 'rot-1.jsonl'), L({ type: 'user', message: { content: 'hi' } }))
    const jsonl = path.join(dirs.streams, 'rot-1.jsonl')
    writeBigStream(jsonl, 8)
    fs.writeFileSync(jsonl + '.fold', '{}')
    const oldEpoch = epochOf(jsonl)
    const out = path.join(root, 'out.jsonl')
    fs.writeFileSync(out, L({ type: 'system', subtype: 'init', session_id: 'rot-1' }))

    const resumed = await rpc({
      cmd: 'start', sid: 'rot-1', cwd: root, message: '', mode: 'default', resume: true,
      args: ['/bin/sh', '-c', `cat ${JSON.stringify(out)}; sleep 30`, 'sh', '--resume', 'rot-1'],
    })
    expect(resumed.ok).toBe(true)
    expect(resumed.offset).toBe(0)
    expect(await waitFor(() => fs.readFileSync(jsonl, 'utf8').includes('"session_id":"rot-1"'))).toBe(true)
    expect(epochOf(jsonl)).not.toBe(oldEpoch)
    expect(fs.readFileSync(jsonl, 'utf8')).not.toContain('turn 1"')
    expect(fs.existsSync(jsonl + '.fold')).toBe(false)
    // The rotation's line reaches the log a moment after the reply (logLineLanded says why).
    await logLineLanded(() => daemonLog(dirs).includes('"stream rotated"'))
    expect(daemonLog(dirs)).toContain('"stream rotated"')
    const state = await rpc({ cmd: 'getState', sid: 'rot-1' })
    expect((state.snapshot as { streamEpoch: string }).streamEpoch).toBe(epochOf(jsonl))
    // The old process's background tasks died with it.
    expect((state.taskState as { tasks: Record<string, unknown> }).tasks['bg-last']).toBeUndefined()
    await rpc({ cmd: 'stop', sid: 'rot-1' })
  }, 120_000)

  it('a stop during the fold ends it: the start spawns nothing and the progress is kept', async () => {
    const dirs = makeDirs()
    await boot(dirs)
    fs.mkdirSync(dirs.streams, { recursive: true })
    // A cut fold keeps a checkpoint only past fold-checkpoint-core's 8 MB floor. Where the
    // fold stands when the stop lands depends on the machine (2026-10-28 CI: a stop at
    // 100 ms found it under the floor). Where the daemon's own read count can be seen (Linux
    // /proc), the stop waits for the fold to read past the floor; elsewhere a stop that came
    // too early tries again later.
    const CHECKPOINT_FLOOR = 8 * 1024 * 1024
    for (let attempt = 1, delayMs = 100; ; attempt++, delayMs *= 2) {
      const sid = `stop-${attempt}`
      const jsonl = path.join(dirs.streams, `${sid}.jsonl`)
      const size = writeBigStream(jsonl, BIG_MB)
      const readBefore = daemonReadBytes()
      const started = rpc({
        cmd: 'start', sid, cwd: root, message: '', mode: 'default', resume: true,
        args: ['/bin/sh', '-c', 'sleep 30', 'sh'],
      })
      if (readBefore === null) await new Promise((r) => setTimeout(r, delayMs))
      else expect(await waitFor(() => (daemonReadBytes() ?? 0) - readBefore > CHECKPOINT_FLOOR + 1024 * 1024, loadScaled(60_000), 10), 'the fold read past the checkpoint floor').toBe(true)
      const t0 = Date.now()
      const stopped = rpc({ cmd: 'stop', sid, reason: 'user' })
      const [start, stop] = await Promise.all([started, stopped])
      const stopMs = Date.now() - t0
      expect(start.reason, JSON.stringify(start)).toBe('session_stopped')
      expect(stop.id).toBeDefined()
      expect(fs.existsSync(path.join(dirs.streams, `${sid}.pgid`))).toBe(false)
      const foldedLine = () => daemonLog(dirs).split('\n').filter((l) => l.includes('"stream folded"') && l.includes(JSON.stringify(jsonl)))
        .map((l) => JSON.parse(l) as { boundary: number; aborted: boolean }).at(-1)
      // A checkpoint was kept, so a fold was cut: its line reaches the log a moment after the two
      // replies (logLineLanded says why). With none kept, a fold may not have begun and no line comes.
      if (fs.existsSync(jsonl + '.fold')) await logLineLanded(() => foldedLine()?.aborted === true)
      const folded = foldedLine()
      if (!fs.existsSync(jsonl + '.fold')) {
        // Too early: the start had not folded past the floor (or not begun), so nothing is
        // kept. A cut past the floor that kept nothing would be the bug this test is for.
        // (The log's boundary may run one line past the fold's own.)
        expect(folded?.boundary ?? 0, 'a fold cut past the checkpoint floor kept no checkpoint').toBeLessThan(CHECKPOINT_FLOOR + 1024 * 1024)
        console.log(`[big-stream] standalone: a stop after ${delayMs} ms came before the fold reached the checkpoint floor (${folded ? folded.boundary : 'not begun'})`)
        if (attempt < 4) continue
        throw new Error(`no stop in four tries landed after the fold reached ${CHECKPOINT_FLOOR} bytes`)
      }
      expect(folded?.aborted).toBe(true)
      // A partial fold's checkpoint is still a valid prefix; the next resume continues it.
      const ck = JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8'))
      expect(ck.boundary).toBeGreaterThanOrEqual(CHECKPOINT_FLOOR)
      expect(ck.boundary).toBeLessThanOrEqual(folded!.boundary)
      expect(ck.boundary).toBeLessThan(size)
      console.log(`[big-stream] standalone: stop answered after ${stopMs} ms, fold stopped at ${ck.boundary} of ${size}`)
      break
    }
  }, 900_000)

  it('a big file whose fold holds an armed cron rotates, and the new file carries the cron and the wakeup', async () => {
    const dirs = makeDirs()
    await boot(dirs, { WALNUT_STREAM_ROTATE_BYTES: String(4 * 1024 * 1024) })
    fs.mkdirSync(dirs.streams, { recursive: true })
    const projects = path.join(dirs.home, '.claude', 'projects', '-work-repo')
    fs.mkdirSync(projects, { recursive: true })
    fs.writeFileSync(path.join(projects, 'cron-1.jsonl'), L({ type: 'user', message: { content: 'hi' } }))
    const jsonl = path.join(dirs.streams, 'cron-1.jsonl')
    const size = writeBigStream(jsonl, 8, { cron: true })
    const oldEpoch = epochOf(jsonl)
    const resumed = await rpc({
      cmd: 'start', sid: 'cron-1', cwd: root, message: '', mode: 'default', resume: true,
      args: ['/bin/sh', '-c', 'sleep 30', 'sh', '--resume', 'cron-1'],
    })
    expect(resumed.ok).toBe(true)
    expect(resumed.offset).toBe(0)
    // A new file, told by the epoch the daemon itself uses: Linux reuses a freed
    // inode number at once, so the inode alone may repeat (ext4, XFS).
    expect(epochOf(jsonl)).not.toBe(oldEpoch)
    expect(fs.statSync(jsonl).size).toBeLessThan(size / 1000)
    // The line reaches the log a moment after the reply (logLineLanded says why).
    await logLineLanded(() => /"stream rotation carried armed work"/.test(daemonLog(dirs)))
    expect(daemonLog(dirs)).toMatch(/"stream rotation carried armed work"/)
    expect(daemonLog(dirs)).not.toMatch(/"stream rotation skipped"/)
    // The fold reads the carry line from the fresh file: the reapers still see both.
    for (let i = 0; i < 100; i++) {
      if (((await rpc({ cmd: 'getState', sid: 'cron-1' })).snapshot as { cronActive?: boolean } | undefined)?.cronActive === true) break
      await new Promise((r) => setTimeout(r, 200))
    }
    const state = await rpc({ cmd: 'getState', sid: 'cron-1' })
    const snap = state.snapshot as { cronActive: boolean; wakeupAt?: number | null }
    expect(snap.cronActive).toBe(true)
    expect(snap.wakeupAt).toBe(WAKEUP_AT)
    // The carry line sits before the new process's first byte, so the watcher
    // starts behind it: the cron replay must not read that as a cut stream
    // (2026-11-01 prod: "Cron metadata stream was truncated" on every such rotation).
    await new Promise((r) => setTimeout(r, 1500))
    const failed = daemonLog(dirs).split('\n').filter((l) => l.includes('"cron metadata replay failed"'))
    expect(failed).toEqual([])
    await rpc({ cmd: 'stop', sid: 'cron-1' })
  }, 120_000)

  it('a resume of a file a dead CLI cut mid-line replays the cron metadata without calling it truncated', async () => {
    const dirs = makeDirs()
    await boot(dirs)
    fs.mkdirSync(dirs.streams, { recursive: true })
    const jsonl = path.join(dirs.streams, 'cut-1.jsonl')
    // The fold's boundary stops before the cut line; the new process writes after it.
    fs.writeFileSync(jsonl, L({ type: 'system', subtype: 'init', session_id: 'cut-1' })
      + L({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-cron', name: 'CronCreate', input: { cron: '7 9 * * *' } }] } })
      + L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-cron', content: 'ok' }] }, tool_use_result: { id: 'job-1' } })
      + '{"type":"assistant","message":{"content":[{"type":"text","text":"cut her')
    const size = fs.statSync(jsonl).size
    const resumed = await rpc({
      cmd: 'start', sid: 'cut-1', cwd: root, message: '', mode: 'default', resume: true,
      args: ['/bin/sh', '-c', 'sleep 30', 'sh', '--resume', 'cut-1'],
    })
    expect(resumed.ok).toBe(true)
    expect(resumed.offset as number).toBeLessThan(size)
    await new Promise((r) => setTimeout(r, 1500))
    const failed = daemonLog(dirs).split('\n').filter((l) => l.includes('"cron metadata replay failed"'))
    expect(failed).toEqual([])
    await rpc({ cmd: 'stop', sid: 'cut-1' })
  }, 120_000)

  it('a big file is kept when its transcript is missing or the cap is not reached', async () => {
    const dirs = makeDirs()
    await boot(dirs, { WALNUT_STREAM_ROTATE_BYTES: String(4 * 1024 * 1024) })
    fs.mkdirSync(dirs.streams, { recursive: true })
    // Over the cap, but no transcript: the stream file may be the only copy.
    const a = path.join(dirs.streams, 'keep-1.jsonl')
    const aSize = writeBigStream(a, 8)
    const aIno = fs.statSync(a).ino
    const ra = await rpc({
      cmd: 'start', sid: 'keep-1', cwd: root, message: '', mode: 'default', resume: true,
      args: ['/bin/sh', '-c', 'sleep 30', 'sh', '--resume', 'keep-1'],
    })
    expect(ra.ok).toBe(true)
    expect(ra.offset).toBe(aSize)
    expect(fs.statSync(a).ino).toBe(aIno)

    // Under the cap, with a transcript: kept.
    const projects = path.join(dirs.home, '.claude', 'projects', '-work-repo')
    fs.mkdirSync(projects, { recursive: true })
    fs.writeFileSync(path.join(projects, 'keep-2.jsonl'), L({ type: 'user', message: { content: 'hi' } }))
    const b = path.join(dirs.streams, 'keep-2.jsonl')
    const bSize = writeBigStream(b, 2)
    const rb = await rpc({
      cmd: 'start', sid: 'keep-2', cwd: root, message: '', mode: 'default', resume: true,
      args: ['/bin/sh', '-c', 'sleep 30', 'sh', '--resume', 'keep-2'],
    })
    expect(rb.ok).toBe(true)
    expect(rb.offset).toBe(bSize)
    expect(daemonLog(dirs)).not.toContain('"stream rotated"')
    await rpc({ cmd: 'stop', sid: 'keep-1' })
    await rpc({ cmd: 'stop', sid: 'keep-2' })
  }, 120_000)
})
