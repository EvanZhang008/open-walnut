/**
 * The mock CLI never leaves a user line unread when its plain turn ends: like Claude Code, which
 * stays alive between turns and runs every line it reads, a line that reaches it while a turn is
 * being taken or is ending is its next turn on the same process.
 *
 * 2026-12-18, tests/e2e/thread-reply-sender-frame.test.ts (red 1 of 5): two replies gathered in one
 * wake were written into the owner's CLI back to back. The mock took the first, dropped the second
 * (no turn hook was set to take it) and exited; Walnut rightly gave that line back to its queue
 * ("CLI exited before taking queued lines") and wrote it again into the next process, so the test
 * saw it written twice. Writing both lines in one chunk puts the second in that gap every time.
 *
 * And every turn it runs on one process opens the way Claude Code's does, with its own init:
 * Claude Code 2.1.322 (live probe 2026-12-18) prints, per line, queued, started, init, the answer,
 * result, completed, and a line queued behind a turn gets its started and init right after that
 * turn's result; `/compact` prints its one init after its compacting status. A later turn without
 * its init reads to Walnut as a replay of the turn before, and its result is dropped
 * (2026-12-18, claude-missing-retry-e2e.test.ts: "ignoring duplicate result event").
 *
 * 2026-12-21, the same e2e test again (red 2 of 13): the second reply reached the pipe after the
 * first read had taken the first, while the plain turn ran in one go with no tick to read it; the
 * mock exited with it still in the pipe. A line in a stdin FIFO (as both mock daemons and the real
 * one give it) when a turn ends is now taken first, and every exit of the mock is either that turn
 * end (exitAfterTurn) or one named below with its reason.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeFifoLine } from '../helpers/mock-fifo-write.mjs'

const MOCK = path.join(import.meta.dirname, 'mock-claude.mjs')
const SID = '22222222-3333-4444-8555-666666666666'
const ARGS = ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--resume', SID]

const children: ChildProcess[] = []
afterEach(() => { for (const c of children.splice(0)) if (c.exitCode === null) c.kill('SIGTERM') })

const line = (uuid: string, text: string) => JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: text } }) + '\n'

const first = 'aaaaaaaa-1111-4222-8333-444444444444'
const second = 'bbbbbbbb-1111-4222-8333-444444444444'

/** Starts the mock, runs `write` on its stdin, and answers what it printed once it exited by itself. */
async function run(write: (stdin: NodeJS.WritableStream) => void) {
  const child = spawn(process.execPath, [MOCK, ...ARGS], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('MOCK_CLAUDE'))),
  })
  children.push(child)
  let text = ''
  child.stdout!.setEncoding('utf8')
  child.stdout!.on('data', (chunk: string) => { text += chunk })
  // `close`, not `exit`: stdout's last chunk may come after the exit.
  const exited = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)))
  write(child.stdin!)
  // The real event: the process ends by itself once it has nothing left to run.
  const code = await exited
  const out = text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] } })
  return {
    code,
    started: out.filter((l) => l.type === 'command_lifecycle' && l.state === 'started').map((l) => l.command_uuid),
    results: out.filter((l) => l.type === 'result').length,
  }
}

// Each way a second line reaches the mock before its plain turn exits; a new way joins this list.
const ways: Array<[string, (stdin: NodeJS.WritableStream) => void]> = [
  ['both lines in one write, taken by the first read', (stdin) => { stdin.write(line(first, 'pinch the basil now') + line(second, 'mulch it with straw')) }],
  ['the second line while the first turn runs', (stdin) => {
    stdin.write(line(first, 'slow:400 pinch the basil now'))
    setTimeout(() => stdin.write(line(second, 'mulch it with straw')), 150)
  }],
]

/**
 * As the daemons start it: stdin a FIFO opened read-write, non-blocking, each line written by
 * writeFifoLine; the plain turn's end held (MOCK_CLAUDE_HOLD_TURN_END) while `during` writes.
 */
async function runOnFifo(firstLine: string, during: (write: (s: string) => void) => void, afterResult?: (write: (s: string) => void) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-turn-end-'))
  try {
    const pipe = path.join(dir, 'in.pipe')
    execFileSync('mkfifo', [pipe])
    const fd = fs.openSync(pipe, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
    const gate = path.join(dir, 'gate')
    const child = spawn(process.execPath, [MOCK, ...ARGS], {
      stdio: [fd, 'pipe', 'ignore'],
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('MOCK_CLAUDE'))), MOCK_CLAUDE_HOLD_TURN_END: gate },
    })
    fs.closeSync(fd)
    children.push(child)
    let text = ''
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => { text += chunk })
    const exited = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)))
    const write = (line: string) => expect(writeFifoLine(pipe, Buffer.from(line))).toBe('ok')
    // `afterResult`: once the first turn's result is out, while the mock decides whether to exit.
    if (afterResult) child.stdout!.on('data', () => { if (afterResult && resultsIn(parse(text)) >= 1) { const go = afterResult; afterResult = undefined; go(write) } })
    write(firstLine)
    await vi.waitFor(() => expect(fs.existsSync(`${gate}.held`)).toBe(true), { timeout: 10_000, interval: 20 })
    during(write)
    fs.writeFileSync(gate, '')
    const code = await exited
    const out = parse(text)
    return { code, started: out.filter((l) => l.type === 'command_lifecycle' && l.state === 'started').map((l) => l.command_uuid), results: resultsIn(out) }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// Linux only: the drain reads the FIFO through a second, non-blocking open of /proc/self/fd/0; macOS
// has no /proc, and its /dev/fd/0 is a dup of fd 0 that inherits the blocking flag, so the mock does
// not drain the pipe there (mock-claude.mjs takeWaitingLines).
const onLinux = process.platform === 'linux'

describe('a line that reaches the mock CLI as its turn is taken or ends', () => {
  it.skipIf(!onLinux)('a line written into its stdin FIFO while a plain turn ends with no tick to read it: run next on this process', async () => {
    const { code, started, results } = await runOnFifo(line(first, 'pinch the basil now'), (write) => write(line(second, 'mulch it with straw')))
    expect(code).toBe(0)
    expect(started).toEqual([first, second])
    expect(results).toBe(2)
  }, 20_000)

  it.skipIf(!onLinux)('a line half written when a plain turn ends: the mock reads on until it is whole, then runs it', async () => {
    const second2 = line(second, 'mulch it with straw')
    const cut = Math.floor(second2.length / 2)
    const { code, started, results } = await runOnFifo(line(first, 'pinch the basil now'),
      (write) => write(second2.slice(0, cut)),
      (write) => write(second2.slice(cut)))
    expect(code).toBe(0)
    expect(started).toEqual([first, second])
    expect(results).toBe(2)
  }, 20_000)

  it.each(ways)('%s: both run on this process, each started once, and it exits after the second', async (_name, write) => {
    const { code, started, results } = await run(write)
    expect(code).toBe(0)
    expect(started).toEqual([first, second])
    expect(results).toBe(2)
  }, 20_000)
})

type Line = Record<string, unknown>
const parse = (text: string): Line[] => text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Line] } catch { return [] } })
const third = 'cccccccc-1111-4222-8333-444444444444'
const interrupt = JSON.stringify({ type: 'control_request', request_id: 'req-stop-1', request: { subtype: 'interrupt' } }) + '\n'
const resultsIn = (out: Line[]) => out.filter((l) => l.type === 'result').length
const startedIn = (out: Line[], uuid: string) => out.some((l) => l.type === 'command_lifecycle' && l.state === 'started' && l.command_uuid === uuid)

/** One write: sent once `when` holds for what the mock printed so far (at once without one), `afterMs` later. */
type Step = { write: string; when?: (out: Line[]) => boolean; afterMs?: number }

/** Starts the mock with `env`, sends each step when it is due, and answers what it printed up to its `turns`-th result. */
async function drive(steps: Step[], turns: number, env: Record<string, string> = {}): Promise<Line[]> {
  const child = spawn(process.execPath, [MOCK, ...ARGS], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('MOCK_CLAUDE'))), ...env },
  })
  children.push(child)
  let text = ''
  const pending = [...steps]
  // Steps go out in their order: one waiting out its afterMs holds the ones behind it.
  let holding = false
  // A write after the mock exited is the test's own failure to read, never an unhandled EPIPE.
  child.stdin!.on('error', () => {})
  const due = () => {
    const out = parse(text)
    while (!holding && pending.length > 0 && (pending[0].when?.(out) ?? true)) {
      const step = pending.shift()!
      if (!step.afterMs) { child.stdin!.write(step.write); continue }
      holding = true
      setTimeout(() => { child.stdin!.write(step.write); holding = false; due() }, step.afterMs)
    }
    return out
  }
  return new Promise<Line[]>((resolve) => {
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      text += chunk
      const out = due()
      if (resultsIn(out) >= turns) resolve(out)
    })
    child.once('close', () => resolve(parse(text)))
    due()
  })
}

// Each way a turn starts on one process: [name, the line uuid each turn runs (null: none), steps, env].
// A new way joins this list.
const turnStarts: Array<[string, Array<string | null>, Step[], Record<string, string>?]> = [
  ['the first line, taken by the first read', [first], [{ write: line(first, 'pinch the basil now') }]],
  ['the first line of a resume that waited for it', [first], [{ write: line(first, 'pinch the basil now'), afterMs: 900 }]],
  ['a second line in the first read', [first, second], [{ write: line(first, 'pinch the basil now') + line(second, 'mulch it with straw') }]],
  ['a line written while a plain turn runs', [first, second], [
    { write: line(first, 'slow:1500 pinch the basil now') },
    { write: line(second, 'mulch it with straw'), when: (out) => startedIn(out, first), afterMs: 100 },
  ]],
  ['a line after the turn ended', [first, second], [
    { write: line(first, 'snapshot-clean-turn:basil pinched') },
    { write: line(second, 'snapshot-clean-turn:straw down'), when: (out) => resultsIn(out) >= 1 },
  ]],
  ['a line queued behind a turn that thinks', [first, second], [
    { write: line(first, 'snapshot-clean-turn:basil pinched') },
    { write: line(second, 'snapshot-clean-turn:straw down'), when: (out) => startedIn(out, first) },
  ], { MOCK_CLAUDE_QUEUE_MIDTURN: '1' }],
  ['a line after an interrupted turn', [first, second], [
    { write: line(first, 'slow:5000 pinch the basil now') },
    { write: interrupt, when: (out) => out.some((l) => l.type === 'system' && l.subtype === 'init') },
    { write: line(second, 'mulch it with straw'), when: (out) => resultsIn(out) >= 1 },
  ]],
  ['/compact as the first line, then a line', [first, second], [
    { write: line(first, '/compact') },
    { write: line(second, 'mulch it with straw'), when: (out) => resultsIn(out) >= 1 },
  ], { MOCK_COMPACT_MS: '200' }],
  ['a context turn, then /compact, then a line', [first, second, third], [
    { write: line(first, 'big-context-turn:400000') },
    { write: line(second, '/compact'), when: (out) => resultsIn(out) >= 1 },
    { write: line(third, 'mulch it with straw'), when: (out) => resultsIn(out) >= 2 },
  ], { MOCK_COMPACT_MS: '200' }],
  ['a later line of a turn that left a command in the background', [first, second], [
    { write: line(first, 'backgrounded-error-test') },
    { write: line(second, 'check background status'), when: (out) => resultsIn(out) >= 1 },
  ]],
  ['a turn the CLI starts by itself', [first, null], [{ write: line(first, 'snapshot-init-edge:sprout') }],
    { MOCK_SNAPSHOT_EDGE_SETTLE_MS: '100', MOCK_SNAPSHOT_EDGE_HOLD_MS: '200' }],
]

describe('every turn on one mock CLI process opens with its own init, in Claude Code\'s order', () => {
  it.each(turnStarts)('%s', async (_name, lines, steps, env) => {
    const out = await drive(steps, lines.length, env)
    const ends = out.flatMap((l, i) => (l.type === 'result' ? [i] : []))
    expect(ends.length, 'every turn ran to its result').toBeGreaterThanOrEqual(lines.length)
    lines.forEach((uuid, turn) => {
      const from = turn === 0 ? 0 : ends[turn - 1] + 1
      const seg = out.slice(from, ends[turn] + 1)
      const at = (pred: (l: Line) => boolean) => seg.findIndex(pred)
      const inits = seg.filter((l) => l.type === 'system' && l.subtype === 'init')
      expect(inits.length, `turn ${turn + 1} prints one init`).toBe(1)
      const init = at((l) => l.type === 'system' && l.subtype === 'init')
      if (uuid) {
        const started = at((l) => l.type === 'command_lifecycle' && l.state === 'started' && l.command_uuid === uuid)
        expect(started, `turn ${turn + 1}'s line is named started in its turn`).toBeGreaterThanOrEqual(0)
        expect(started, `turn ${turn + 1}: started, then init`).toBeLessThan(init)
      }
      const firstAnswer = at((l) => l.type === 'assistant' || l.type === 'stream_event')
      if (firstAnswer >= 0) expect(init, `turn ${turn + 1}: init before its answer`).toBeLessThan(firstAnswer)
    })
  }, 20_000)
})

/**
 * Every exit of the mock CLI that is not a turn's end, with its reason. A turn ends through
 * exitAfterTurn, which exits only once no line waits for the process; a new exit joins this list
 * with its reason, or goes through exitAfterTurn.
 */
const EXITS_NOT_AT_A_TURN_END: Array<{ line: string; why: string }> = [
  { line: 'if (process.ppid !== spawnedBy) process.exit(0);', why: 'orphan guard: the in-process daemon that spawned it is gone' },
  { line: 'try { process.kill(spawnedBy, 0); } catch { process.exit(0); }', why: 'orphan guard: the in-process daemon that spawned it is gone' },
  { line: 'process.exit(1);', why: "the `error` command: the CLI fails before any turn" },
  { line: 'process.exit(0);', why: 'the `parse-error` command: garbage on stdout, no turn' },
  { line: 'if (queuedUserLines.length === 0) process.exit(0);', why: 'exitAfterTurn itself, once no line waits' },
  { line: 'try { process.kill(process.ppid, 0); } catch { process.exit(0); }', why: 'orphan guard of an init-only spawn parked on stdin' },
  { line: 'if (process.ppid === 1) process.exit(0);', why: 'orphan guard of an init-only spawn parked on stdin' },
  { line: 'const hardStop = setTimeout(() => process.exit(0), 5 * 60_000);', why: "an init-only spawn's 5-minute ceiling, no turn ever ran" },
]

describe('the mock CLI exits at a turn\'s end only through exitAfterTurn', () => {
  it('every other process.exit in mock-claude.mjs is listed with its reason, and every listed one is there', () => {
    const lines = fs.readFileSync(MOCK, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /\bprocess\.exit\(/.test(l) && !l.startsWith('//') && !l.startsWith('*'))
    const listed = EXITS_NOT_AT_A_TURN_END.map((e) => e.line)
    expect(lines.filter((l) => !listed.includes(l)), 'an exit that is no turn end listed here: go through exitAfterTurn, or list it with its reason').toEqual([])
    expect(listed.filter((l) => !lines.includes(l)), 'a listed exit no longer in the mock').toEqual([])
    expect(lines).toHaveLength(listed.length)
  })
})
