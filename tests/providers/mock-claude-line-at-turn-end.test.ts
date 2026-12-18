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
