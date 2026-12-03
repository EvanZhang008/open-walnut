/**
 * The Stop hook's transcript scan reads a bounded window at the transcript's end and has its own
 * time box, so the hook's call to Walnut (the last lines, the unanswered-request check) always goes
 * out within the CLI's five seconds, however long the session has lived
 * (src/providers/stop-unanswered-hook.ts askIdsScript).
 *
 * 2026-11-29: the scan read the whole transcript first; a long-lived lead's was 1.2 GB, the read
 * took 23 s, and the CLI cancelled the hook at 5 s on every one of 189 stops before it asked
 * Walnut anything, so no card line of that session was ever checked.
 *
 * The real hook command runs here in /bin/sh against a stub `walnut` that answers with the
 * arguments it got.
 *
 * MACHINE SAFETY: the only files made are this test's own temp folder (a stub `walnut`, a stub
 * `grep` that waits, and transcripts, one of them a sparse file that takes almost no disk), removed
 * at the end; the hook only reads its stdin and those files.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { askHintText } from '../../src/core/sessions/ask-thread.js'
import { ASK_SCAN_BYTES, ASK_SCAN_SECS, STOP_UNANSWERED_HOOK_COMMAND, stopHookCommand } from '../../src/providers/stop-unanswered-hook.js'
import { cardTagLine } from '../../src/lib/card-tag.js'

const FENCE = 'th-0a1b2c3d4e5f'
const REPLY = `The fence is up.\n${cardTagLine(FENCE)}`
let root = ''

const user = (text: string) => JSON.stringify({ type: 'user', message: { content: text } })
const assistant = (text: string) => JSON.stringify({ parentUuid: 'a', type: 'assistant', message: { content: [{ type: 'text', text }] } })
const answer = (thread: string, name: string) => assistant(`<walnut-ask-answer thread="${thread}" name="${name}">\nyes\n</walnut-ask-answer>`)
/** A tool result of about `n` bytes: the bulk of a real transcript. */
const bulk = (n: number, i: number) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'x'.repeat(n) }] } })

interface Args { hook?: string; asked?: string; answered?: string; last_lines?: string }

function run(command: string, transcript: string, opts: { slow?: boolean; stuck?: boolean; tmp?: string } = {}): { args: Args | null; ms: number; calls: number } {
  const bin = path.join(root, opts.stuck ? 'bin-stuck' : opts.slow ? 'bin-slow' : 'bin')
  fs.writeFileSync(path.join(bin, 'calls'), '')
  const input = JSON.stringify({ session_id: 's', transcript_path: transcript, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: REPLY })
  const started = Date.now()
  const r = spawnSync('/bin/sh', ['-c', command], {
    input, encoding: 'utf8', timeout: 20_000,
    env: { PATH: guardedPath([], `${bin}:/usr/bin:/bin`), HOME: root, TMPDIR: opts.tmp ?? root },
  })
  const ms = Date.now() - started
  expect(r.status, r.stderr).toBe(0)
  const out = r.stdout.trim()
  const calls = fs.readFileSync(path.join(bin, 'calls'), 'utf8').split('\n').filter(Boolean).length
  return { args: out ? (JSON.parse(out) as { args: Args }).args : null, ms, calls }
}

const sorted = (list: string | undefined) => (list ?? '').split(',').filter(Boolean).sort()

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-stop-scan-'))
  const walnut = '#!/bin/sh\necho call >> "$(dirname "$0")/calls"\nprintf \'{"decision":"block","args":%s}\\n\' "$4"\n'
  for (const dir of ['bin', 'bin-slow', 'bin-stuck']) {
    fs.mkdirSync(path.join(root, dir))
    fs.writeFileSync(path.join(root, dir, 'walnut'), walnut, { mode: 0o755 })
  }
  // A scan that is slow (a slow disk, a loaded host): its filter starts only after the time box ran out.
  const slowGrep = (secs: number) => `#!/bin/sh\nsleep ${secs}\nfor g in /usr/bin/grep /bin/grep; do [ -x "$g" ] && exec "$g" "$@"; done\nexit 2\n`
  fs.writeFileSync(path.join(root, 'bin-slow', 'grep'), slowGrep(4), { mode: 0o755 })
  // One slower than run()'s own 20 s limit: a hook that waited for its scan would fail there.
  fs.writeFileSync(path.join(root, 'bin-stuck', 'grep'), slowGrep(30), { mode: 0o755 })
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('the scan reads a window at the transcript\'s end', () => {
  it('a transcript far past the window: the call goes out at once with the last lines, and the asks in the window are read', () => {
    // 2 GiB, almost all of it a sparse run: what the hook reads of it is the window alone.
    const file = path.join(root, 'huge.jsonl')
    fs.writeFileSync(file, `${user(askHintText('3', 'three'))}\n`)
    fs.truncateSync(file, 2 * 1024 * 1024 * 1024)
    fs.appendFileSync(file, ['', user(askHintText('6', 'six')), bulk(2000, 1), answer('6', 'six'), user(askHintText('7', 'seven')), bulk(2000, 2), ''].join('\n'))
    // Read whole, the 2 GiB would outlast the scan's time box (no lists at all) or name 3 as well:
    // the lists below say only the window was read. The box is longer than run()'s 20 s limit: a
    // busy host (the 32 MiB window read taking over the default box) must not drop the lists, and
    // a whole-file read still shows in the lists (3 named) or in run()'s own limit.
    const { args, calls } = run(stopHookCommand(true, { secs: 60 }), file)
    expect(calls).toBe(1)
    expect(args?.last_lines).toBe(`x\n${cardTagLine(FENCE)}`)
    // 7 is open, 6 answered after its ask; 3 was asked 2 GiB ago, past the window, and is knowingly not named.
    expect(args?.asked).toBe('7')
    expect(args?.answered).toBe('6')
    fs.rmSync(file)
  })

  it('in a small window: an ask inside is found, its answer after it counts, an ask before the window is not read', () => {
    const file = path.join(root, 'small-window.jsonl')
    const lines = [user(askHintText('3', 'three'))]
    for (let i = 0; i < 200; i++) lines.push(bulk(1000, i))
    lines.push(user(askHintText('6', 'six')), bulk(500, 900), answer('6', 'six'), user(askHintText('8', 'eight')), '')
    fs.writeFileSync(file, lines.join('\n'))
    const { args } = run(stopHookCommand(true, { bytes: 8192 }), file)
    expect(sorted(args?.asked)).toEqual(['8'])
    expect(args?.answered).toBe('6')
    // A follow-up in 6 inside the window counts again, as before.
    fs.appendFileSync(file, `${user(askHintText('6', 'six'))}\n`)
    expect(sorted(run(stopHookCommand(true, { bytes: 8192 }), file).args?.asked)).toEqual(['6', '8'])
    // The whole file read (a window wider than it) still finds the ask from the start.
    expect(sorted(run(stopHookCommand(true, { bytes: 10_000_000 }), file).args?.asked)).toEqual(['3', '6', '8'])
  })

  it('a window that starts inside a line drops that line: a tag at its end is never read as a line of its own', () => {
    const file = path.join(root, 'cut-line.jsonl')
    // An assistant line that quotes an ask in a tool call; cut at the window it would end in a bare user ask.
    const quoted = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', input: { command: `${'y'.repeat(9000)}` } }] } }).replace(/"}}]}}$/, '')
    const tail = `{"type":"user","message":{"content":"${askHintText('9', 'nine').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"}}`
    fs.writeFileSync(file, `${quoted}${tail}\n${user(askHintText('8', 'eight'))}\n`)
    const { args } = run(stopHookCommand(true, { bytes: 4096 }), file)
    expect(sorted(args?.asked)).toEqual(['8'])
  })
})

describe('the scan never costs the call', () => {
  it(`a scan past its ${ASK_SCAN_SECS} s is stopped, and the call goes out with the last lines and no lists`, () => {
    const file = path.join(root, 'slow.jsonl')
    fs.writeFileSync(file, `${user(askHintText('7', 'seven'))}\n`)
    const { args, ms, calls } = run(STOP_UNANSWERED_HOOK_COMMAND, file, { stuck: true })
    expect(calls).toBe(1)
    expect(args?.hook).toBe('stop')
    expect(args?.last_lines).toBe(`x\n${cardTagLine(FENCE)}`)
    expect(args?.asked).toBeUndefined()
    // Its time box, not the slow read, set the wait, well inside the CLI's five seconds.
    expect(ms).toBeGreaterThanOrEqual(ASK_SCAN_SECS * 1000 - 100)
    expect(ASK_SCAN_SECS * 1000 + 3000).toBeLessThan(5000)
    // A fast scan never waits for the box: with a box longer than run()'s 20 s limit, only a scan
    // that ends and stops the box lets the hook return, and its lists are read.
    expect(run(stopHookCommand(true, { secs: 60 }), file).args?.asked).toBe('7')
  })

  it('a path that is no regular file (a pipe, a folder) is not read, and the call still goes out', () => {
    const fifo = path.join(root, 'pipe.jsonl')
    const made = spawnSync('mkfifo', [fifo])
    for (const target of made.status === 0 ? [fifo, root] : [root]) {
      // The box is longer than run()'s 20 s limit: a hook that opened the pipe (no writer ever comes)
      // or waited for the box would fail there.
      const { args } = run(stopHookCommand(true, { secs: 60 }), target)
      expect(args).toMatchObject({ hook: 'stop', last_lines: `x\n${cardTagLine(FENCE)}` })
      expect(args?.asked).toBeUndefined()
    }
  })

  it('no walnut at all (no server, no CLI): nothing printed, exit 0', () => {
    const file = path.join(root, 'none.jsonl')
    fs.writeFileSync(file, `${user(askHintText('7', 'seven'))}\n`)
    const input = JSON.stringify({ transcript_path: file, stop_hook_active: false, last_assistant_message: REPLY })
    const r = spawnSync('/bin/sh', ['-c', STOP_UNANSWERED_HOOK_COMMAND], { input, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: root, TMPDIR: root } })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('the scan leaves no temp file behind, a cut-off one either once it ended', async () => {
    // A temp folder of its own: the cut-off scan of the test above may still be running.
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'))
    const left = () => fs.readdirSync(tmp)
    const file = path.join(root, 'leftover.jsonl')
    fs.writeFileSync(file, `${user(askHintText('7', 'seven'))}\n`)
    run(STOP_UNANSWERED_HOOK_COMMAND, file, { tmp })
    expect(left()).toEqual([])
    run(STOP_UNANSWERED_HOOK_COMMAND, file, { slow: true, tmp })
    // The cut-off scan's slow filter ends about 4 s after it started, and its file goes with it.
    await vi.waitFor(() => { expect(left()).toEqual([]) }, { timeout: 10_000, interval: 200 })
  }, 15_000)

  it('the shipped window is the measured one', () => {
    expect(ASK_SCAN_BYTES).toBe(32 * 1024 * 1024)
  })
})
