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
 */
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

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

describe('a line that reaches the mock CLI as its turn is taken or ends', () => {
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
