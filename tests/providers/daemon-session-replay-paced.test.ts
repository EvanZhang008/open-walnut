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
    const line = JSON.stringify({ type: 'assistant', i, text: (i % 7 === 0 ? 'é中' : 'x').repeat(300) })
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
      socketBuffered: () => sock.unwritten,
      closeClient: () => {},
    } as never)

    const answered = vi.fn()
    const done = Promise.resolve(tailer.addSubscriber(sock.ws as never, sid, 0)).then((end) => { answered(end) })
    await new Promise((r) => setTimeout(r, 100))
    // Before: all ~2 MB went at once. Now: it waits while the socket holds 256 KB unwritten.
    expect(sock.unwritten).toBeLessThan(256 * KB + 100 * KB)
    expect(sock.frames.length).toBeLessThan(lines.length)
    expect(answered).not.toHaveBeenCalled()

    // The socket drains: the rest goes, then the answer.
    for (let i = 0; i < 400 && !answered.mock.calls.length; i++) {
      sock.unwritten = 0
      await new Promise((r) => setTimeout(r, 15))
    }
    await done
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
    expect(replay.hold(ws, 's', lines[lines.length - 1]!, to)).toBe(true)
    expect(replay.hold(ws, 's', '{"live":1}', to + 11)).toBe(true)
    expect(replay.hold(ws, 's', '{"live":2}', to + 22)).toBe(true)
    // An unrelated session's line is not held.
    expect(replay.hold(ws, 'other', '{"x":1}', 5)).toBe(false)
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
    expect(replay.hold(ws, 's', '{"live":3}', to + 33)).toBe(false)
  })
})
