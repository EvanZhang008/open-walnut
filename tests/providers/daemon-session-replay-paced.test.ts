/**
 * A subscriber's catch-up replay goes a piece at a time, each once the socket drained, and the
 * order the client relies on holds: every replayed line, then the attach's answer, then the live
 * lines read meanwhile.
 *
 * 2026-12-10: after a reconnect, addSubscriber read up to 8 MB of a session's stream file in one
 * synchronous read and sent all of it into the session socket at once, so every command answer,
 * event and pong of that host waited behind it on a thin link.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDaemonSessionTailer } from '../../src/providers/daemon-session-tailer.js'
import { createSessionReplay } from '../../src/providers/daemon-session-replay.js'
import { Subscribers } from '../../src/providers/daemon-session-types.js'

const KB = 1024
let dir = ''
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = '' })

/** A stream file of `n` lines of about 1 KB each; the end offset of each line (its v). */
function streamFile(n: number): { file: string; ends: number[]; lines: string[] } {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-paced-'))
  const file = path.join(dir, 'stream.jsonl')
  const lines: string[] = []
  const ends: number[] = []
  let at = 0
  for (let i = 0; i < n; i++) {
    // Non-ASCII text on some lines: v counts bytes, not characters.
    const line = JSON.stringify({ type: 'assistant', i, text: (i % 7 === 0 ? '\u00e9\u4e2d' : 'x').repeat(300) })
    lines.push(line)
    at += Buffer.byteLength(line) + 1
    ends.push(at)
  }
  fs.writeFileSync(file, lines.join('\n') + '\n')
  return { file, ends, lines }
}

/** A client socket that keeps what it was handed as unwritten until the test drains it. */
function slowSocket() {
  const frames: Array<Record<string, unknown>> = []
  return {
    ws: { readyState: 1, data: {} as Record<string, unknown> },
    frames,
    unwritten: 0,
    take(frame: Record<string, unknown>) { frames.push(frame); this.unwritten += JSON.stringify(frame).length },
  }
}

describe('the catch-up replay on attach', () => {
  it('puts at most about a window ahead of later frames, and sends every line in order with its v', async () => {
    const { file, ends, lines } = streamFile(2000)
    const sock = slowSocket()
    const sid = 's1'
    const session = { jsonlPath: file, watcher: { offset: ends[ends.length - 1]!, pollTimer: null }, subscribers: new Subscribers<typeof sock.ws>() }
    const sessions = new Map([[sid, session]])
    const tailer = createDaemonSessionTailer({
      sessions,
      wsId: () => 1,
      logMsg: () => {},
      parsedFor: () => undefined,
      sendEvent: (_ws: unknown, ev: string, data: Record<string, unknown>) => sock.take({ ev, ...data }),
      socketBuffered: () => { polls++; return sock.unwritten },
      closeClient: () => {},
    } as never)

    let polls = 0
    const answered = vi.fn()
    const done = Promise.resolve(tailer.addSubscriber(sock.ws as never, sid, 0)).then((end) => { answered(end) })
    // Before: all ~2 MB went at once. Now: it stops once the socket holds 256 KB unwritten, and
    // keeps asking the socket (polls) without sending more while it stays full.
    await vi.waitFor(() => expect(sock.unwritten).toBeGreaterThanOrEqual(256 * KB))
    const framesAtWindow = sock.frames.length
    const pollsAtWindow = polls
    await vi.waitFor(() => expect(polls).toBeGreaterThan(pollsAtWindow + 3))
    expect(sock.frames.length).toBe(framesAtWindow)
    expect(sock.unwritten).toBeLessThan(256 * KB + 100 * KB)
    expect(sock.frames.length).toBeLessThan(lines.length)
    expect(answered).not.toHaveBeenCalled()

    // The socket drains: the rest goes, then the answer.
    const drain = setInterval(() => { sock.unwritten = 0 }, 5)
    await done
    clearInterval(drain)
    expect(answered).toHaveBeenCalledWith(ends[ends.length - 1])
    expect(sock.frames.map((f) => f.line)).toEqual(lines)
    expect(sock.frames.map((f) => f.v)).toEqual(ends)
  })
})

describe('live lines during a replay', () => {
  it('are held for that client and go after the answer, the ones the replay carried not twice', async () => {
    const { file, ends, lines } = streamFile(300)
    const sent: Array<{ line: string; v: number }> = []
    let unwritten = 0
    const ws = { readyState: 1 }
    const replay = createSessionReplay<typeof ws>({
      sendEvent: (_ws, _ev, data) => { sent.push({ line: String(data.line), v: Number(data.v) }); unwritten += String(data.line).length },
      buffered: () => unwritten,
      close: () => {},
      logMsg: () => {},
      wsId: () => 1,
    })
    const to = ends[ends.length - 1]!
    const run = replay.run(ws, { sid: 's', path: file, from: 0, to: () => to, maxBytes: 8 * 1024 * KB, marker: () => '', still: () => true })
    // The tailer reads two more lines meanwhile, and one the replay also carries.
    const live = (line: string, v: number) => ['jsonl', { sid: 's', line, v }] as const
    expect(replay.hold(ws, 's', ...live(lines[lines.length - 1]!, to))).toBe(true)
    expect(replay.hold(ws, 's', ...live('{"live":1}', to + 11))).toBe(true)
    expect(replay.hold(ws, 's', ...live('{"live":2}', to + 22))).toBe(true)
    // An unrelated session's line is not held.
    expect(replay.hold(ws, 'other', 'jsonl', { sid: 'other', line: '{"x":1}', v: 5 })).toBe(false)
    const drain = setInterval(() => { unwritten = 0 }, 5)
    const end = await run
    // The caller answers in this same tick.
    sent.push({ line: 'ANSWER', v: end })
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))
    clearInterval(drain)
    expect(end).toBe(to)
    const tail = sent.slice(-3).map((s) => s.line)
    expect(tail).toEqual(['ANSWER', '{"live":1}', '{"live":2}'])
    expect(sent.filter((s) => s.line === lines[lines.length - 1]).length).toBe(1)
    // After the release, a live line goes at once.
    expect(replay.hold(ws, 's', ...live('{"live":3}', to + 33))).toBe(false)
  })
})

describe('the replay\'s edge cases', () => {
  const quietSocket = () => {
    const sent: Array<{ ev: string; line?: string; v?: number }> = []
    const ws = { readyState: 1 }
    const replay = createSessionReplay<typeof ws>({
      sendEvent: (_ws, ev, data) => { sent.push({ ev, line: data.line as string | undefined, v: data.v as number | undefined }) },
      buffered: () => 0,
      close: () => {},
      logMsg: () => {},
      wsId: () => 1,
    })
    return { ws, sent, replay }
  }

  it('an exit during a replay comes after the replayed lines and the answer', async () => {
    const { file, ends, lines } = streamFile(200)
    const { ws, sent, replay } = quietSocket()
    const to = ends[ends.length - 1]!
    const run = replay.run(ws, { sid: 's', path: file, from: 0, to: () => to, maxBytes: 8 * 1024 * KB, marker: () => '', still: () => true })
    expect(replay.hold(ws, 's', 'exit', { sid: 's', code: 0 })).toBe(true)
    await run
    sent.push({ ev: 'ANSWER' })
    await new Promise((r) => setImmediate(r))
    expect(sent.map((e) => e.ev).slice(-2)).toEqual(['ANSWER', 'exit'])
    expect(sent.filter((e) => e.ev === 'jsonl').map((e) => e.line)).toEqual(lines)
  })

  it('a line longer than a piece arrives whole, with its v', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-paced-'))
    const file = path.join(dir, 'stream.jsonl')
    const long = JSON.stringify({ type: 'user', text: 'y'.repeat(300 * KB) })
    fs.writeFileSync(file, '{"a":1}\n' + long + '\n{"b":2}\n')
    const to = fs.statSync(file).size
    const { ws, sent, replay } = quietSocket()
    await replay.run(ws, { sid: 's', path: file, from: 0, to: () => to, maxBytes: 8 * 1024 * KB, marker: () => '', still: () => true })
    expect(sent.map((e) => e.line)).toEqual(['{"a":1}', long, '{"b":2}'])
    expect(sent.map((e) => e.v)).toEqual([8, 8 + Buffer.byteLength(long) + 1, to])
  })

  it('a capped window with no line start in it still sends the marker', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-paced-'))
    const file = path.join(dir, 'stream.jsonl')
    fs.writeFileSync(file, 'z'.repeat(400 * KB) + '\n')
    const to = fs.statSync(file).size
    const { ws, sent, replay } = quietSocket()
    await replay.run(ws, { sid: 's', path: file, from: 0, to: () => to, maxBytes: 100 * KB, marker: (skipped, at) => `marker ${skipped} ${at}`, still: () => true })
    expect(sent.map((e) => e.line)).toEqual([`marker ${to} ${to}`])
  })

  it('an attach that has nothing to replay waits for a replay of the same session to the same client', async () => {
    const { file, ends } = streamFile(2000)
    const sock = slowSocket()
    const sid = 's1'
    const session = { jsonlPath: file, watcher: { offset: ends[ends.length - 1]!, pollTimer: null }, subscribers: new Subscribers<typeof sock.ws>() }
    const tailer = createDaemonSessionTailer({
      sessions: new Map([[sid, session]]), wsId: () => 1, logMsg: () => {}, parsedFor: () => undefined,
      sendEvent: (_ws: unknown, ev: string, data: Record<string, unknown>) => sock.take({ ev, ...data }),
      socketBuffered: () => { polls++; return sock.unwritten }, closeClient: () => {},
    } as never)
    let polls = 0
    const order: string[] = []
    const first = tailer.addSubscriber(sock.ws as never, sid, 0).then(() => order.push('first'))
    const second = tailer.addSubscriber(sock.ws as never, sid, Number.MAX_SAFE_INTEGER).then(() => order.push('second'))
    // The first replay is paused on a full socket (it keeps polling): the second still waits.
    await vi.waitFor(() => expect(sock.unwritten).toBeGreaterThanOrEqual(256 * KB))
    const pollsAtWindow = polls
    await vi.waitFor(() => expect(polls).toBeGreaterThan(pollsAtWindow + 3))
    expect(order).toEqual([])
    const drain = setInterval(() => { sock.unwritten = 0 }, 5)
    await Promise.all([first, second])
    clearInterval(drain)
    expect(order).toEqual(['first', 'second'])
  })

  it('a chained attach with nothing to replay never drops the live lines the first replay did not carry', async () => {
    const { file, ends } = streamFile(300)
    const { ws, sent, replay } = quietSocket()
    const to = ends[ends.length - 1]!
    const job = (from: number, end: number) => ({ sid: 's', path: file, from, to: () => end, maxBytes: 8 * 1024 * KB, marker: () => '', still: () => true })
    const first = replay.run(ws, job(0, to))
    // A line the tailer read after the first replay's end, then a future-only attach, which begins
    // once the tailer is past that line: it replays nothing, so the held line must still go.
    expect(replay.hold(ws, 's', 'jsonl', { sid: 's', line: '{"live":1}', v: to + 11 })).toBe(true)
    const second = replay.run(ws, job(Number.MAX_SAFE_INTEGER, to + 11))
    await Promise.all([first, second])
    await new Promise((r) => setImmediate(r))
    expect(sent.filter((e) => e.line === '{"live":1}').length).toBe(1)
  })

  it('a replay that cannot read its file rejects, so the attach is not answered with an offset past a gap', async () => {
    const { ws, sent, replay } = quietSocket()
    const job = { sid: 's', path: '/nonexistent/stream.jsonl', from: 0, to: () => 100, maxBytes: 8 * 1024 * KB, marker: () => '', still: () => true }
    expect(replay.hold(ws, 's', 'jsonl', { sid: 's', line: '{"live":1}', v: 50 })).toBe(false)
    const run = replay.run(ws, job)
    expect(replay.hold(ws, 's', 'jsonl', { sid: 's', line: '{"live":1}', v: 50 })).toBe(true)
    await expect(run).rejects.toThrow()
    await new Promise((r) => setImmediate(r))
    // The held line still goes: no replay sent its range.
    expect(sent.map((e) => e.line)).toEqual(['{"live":1}'])
  })

  it('a start answers before the first replayed line, so it never waits on the replay', async () => {
    const { file, ends } = streamFile(50)
    const frames: string[] = []
    const ws = { readyState: 1, data: {} }
    const sid = 's1'
    const session = { jsonlPath: file, watcher: { offset: ends[ends.length - 1]!, pollTimer: null }, subscribers: new Subscribers<typeof ws>() }
    const tailer = createDaemonSessionTailer({
      sessions: new Map([[sid, session]]), wsId: () => 1, logMsg: () => {}, parsedFor: () => undefined,
      sendEvent: (_ws: unknown, ev: string) => { frames.push(ev) }, socketBuffered: () => 0, closeClient: () => {},
    } as never)
    // What cmdStart does: subscribe, then answer in the same tick.
    const replayed = tailer.addSubscriber(ws as never, sid, 0)
    frames.push('ANSWER')
    await replayed
    expect(frames[0]).toBe('ANSWER')
    expect(frames.filter((f) => f === 'jsonl').length).toBe(50)
  })
})
