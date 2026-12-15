/**
 * A client hears that a session's process is gone only behind the lines the daemon still holds
 * for it.
 *
 * While a client gets its catch-up replay of a session (daemon-session-replay.ts), that session's
 * live lines and its exit are held for it and go after the replay. The other news of the death
 * went at once: the answer to a `status` that found the process gone, and the `session_state`
 * broadcast. A server whose liveness probe asked in that window (2026-12-12, under load) judged
 * the death before the CLI's last result reached it: the turn ended with no answer ("session PID
 * died but no result event") and its line went back to the queue.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDaemonSessionTailer } from '../../src/providers/daemon-session-tailer.js'
import { createDaemonSessionCommands } from '../../src/providers/daemon-session-commands.js'
import { createDaemonSessionSnapshot } from '../../src/providers/daemon-session-snapshot.js'
import { createDaemonCore } from '../../src/providers/daemon-core.js'
import { initialFoldState } from '../../src/providers/daemon-fold.js'
import { buildDeps, makeTestSession } from '../helpers/daemon-core-fixtures.js'
import { Subscribers } from '../../src/providers/daemon-session-types.js'
import { daemonRuntimeText, daemonAreaModules } from '../helpers/daemon-runtime-text.js'

/** The runtime's source files: daemon-standalone.ts and its area modules. */
const daemonRuntimeSources = () => ['src/providers/daemon-standalone.ts', ...daemonAreaModules()]
  .map((rel) => path.resolve(import.meta.dirname, '../..', rel))

const KB = 1024
let dir = ''
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = '' })

/** A stream file well over the replay's 256 KB window, so its replay waits for the socket. */
function streamFile(): { file: string; end: number } {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'death-after-held-'))
  const file = path.join(dir, 'stream.jsonl')
  const lines: string[] = []
  for (let i = 0; i < 800; i++) lines.push(JSON.stringify({ type: 'assistant', i, text: 'x'.repeat(1000) }))
  const text = lines.join('\n') + '\n'
  fs.writeFileSync(file, text)
  return { file, end: Buffer.byteLength(text) }
}

type Frame = Record<string, unknown>

/** One daemon (its tailer and its session commands) and one client whose socket the test drains. */
function daemonWithClient() {
  const { file, end } = streamFile()
  const frames: Frame[] = []
  let unwritten = 0
  const take = (frame: Frame) => { frames.push(frame); unwritten += JSON.stringify(frame).length }
  const ws = { readyState: 1, data: {} as Record<string, unknown> }
  const sid = 's1'
  const session = {
    jsonlPath: file, watcher: { offset: end, pollTimer: null }, subscribers: new Subscribers<typeof ws>(),
    state: 'running', pid: null, exitCode: null, exitReason: null, pendingCtrl: null,
  }
  const sessions = new Map([[sid, session]])
  const tailer = createDaemonSessionTailer({
    sessions,
    wsId: () => 1,
    logMsg: () => {},
    parsedFor: () => undefined,
    sendEvent: (_ws: unknown, ev: string, data: Frame) => take({ ev, ...data }),
    socketBuffered: () => unwritten,
    closeClient: () => {},
  } as never)
  const commands = createDaemonSessionCommands({
    sessions,
    reapSession: () => {},
    afterSubscriberEvents: (tailer as { afterSubscriberEvents?: unknown }).afterSubscriberEvents,
    logMsg: () => {},
    sendOk: (_ws: unknown, id: number | null, data: Frame) => take({ id, ok: true, ...data }),
    sendError: (_ws: unknown, id: number | null, error: string) => take({ id, ok: false, error }),
  } as never)
  return { ws, sid, session, end, frames, tailer, commands, drain: () => { unwritten = 0 }, isFull: () => unwritten >= 256 * KB }
}

const settle = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)) }

describe('the death of a session reaches a client behind the lines held for it', () => {
  it('during a catch-up replay, the status that finds the process gone and the dead state come after the CLI\'s last result and its exit', async () => {
    const d = daemonWithClient()
    const attached = d.tailer.addSubscriber(d.ws as never, d.sid, 0)
    // The replay waits for the client's socket to drain.
    await vi.waitFor(() => expect(d.isFull()).toBe(true))

    // A live answer is not held: the server's probe while the CLI runs gets it at once.
    await d.commands.cmdStatus(d.ws as never, 40, { sid: d.sid })
    expect(d.frames.find((f) => f.id === 40)).toMatchObject({ alive: true })

    // The CLI writes its result and exits; the runtime hands each to the client as it does
    // (a live line and the exit go through subscriberEvent, so does the state broadcast).
    const result = JSON.stringify({ type: 'result', subtype: 'success', result: 'the answer' })
    d.tailer.subscriberEvent(d.ws as never, d.sid, 'jsonl', { sid: d.sid, line: result, v: d.end + Buffer.byteLength(result) + 1 })
    d.session.state = 'dead'
    d.tailer.subscriberEvent(d.ws as never, d.sid, 'exit', { sid: d.sid, code: 0 })
    d.tailer.subscriberEvent(d.ws as never, d.sid, 'session_state', { sid: d.sid, state: 'dead', exitCode: 0 })

    // The server's liveness probe asks now.
    await d.commands.cmdStatus(d.ws as never, 41, { sid: d.sid })
    // Before: the answer "not alive" went at once, ahead of the result the replay still held.
    expect(d.frames.find((f) => f.id === 41)).toBeUndefined()
    expect(d.frames.find((f) => f.line === result)).toBeUndefined()

    const drain = setInterval(d.drain, 5)
    try {
      await attached
      await settle()
    } finally { clearInterval(drain) }

    const at = (pred: (f: Frame) => boolean) => d.frames.findIndex(pred)
    const resultAt = at((f) => f.ev === 'jsonl' && f.line === result)
    const exitAt = at((f) => f.ev === 'exit')
    const stateAt = at((f) => f.ev === 'session_state')
    const statusAt = at((f) => f.id === 41)
    expect(resultAt).toBeGreaterThan(-1)
    expect(exitAt).toBeGreaterThan(resultAt)
    expect(stateAt).toBeGreaterThan(resultAt)
    expect(statusAt).toBeGreaterThan(exitAt)
    expect(d.frames[statusAt]).toMatchObject({ ok: true, exists: true, alive: false })
    // Every line of the replay came before the result, and nothing was sent twice.
    expect(d.frames.filter((f) => f.ev === 'jsonl').length).toBe(801)
  })

  it('a status whose kill check reaps during a replay: the drained lines, the death snapshot, the exit and the dead state all come behind the held result, in stream order', async () => {
    // The real death path: cmdStatus's kill check calls daemon-core's reapSession, whose drain
    // (daemon-session-snapshot.ts drainSessionFold) sends the lines the tailer had not read, then
    // the death snapshot, the exit and the dead state, wired as daemon-standalone.ts wires them.
    const { file, end } = streamFile()
    const ctx = await buildDeps()
    try {
      const frames: Frame[] = []
      let unwritten = 0
      const take = (frame: Frame) => { frames.push(frame); unwritten += JSON.stringify(frame).length }
      const ws = { readyState: 1, data: {} as Record<string, unknown> }
      const sid = 's1'
      // A pid no process has (above every pid_max): the kill check finds it gone.
      const session = Object.assign(makeTestSession({
        pid: 99_999_999, jsonlPath: file, pipePath: path.join(ctx.tmpDir, 's1.pipe'), pgidPath: path.join(ctx.tmpDir, 's1.pgid'), cwd: ctx.tmpDir,
      }), { watcher: { offset: end, pollTimer: null }, subscribers: new Subscribers<typeof ws>(), foldState: initialFoldState(end), taskState: {}, offset: end, pendingCtrl: null })
      ctx.sessions.set(sid, session as never)
      const tailer = createDaemonSessionTailer({
        sessions: ctx.sessions, wsId: () => 1, logMsg: () => {}, parsedFor: () => undefined,
        sendEvent: (_ws: unknown, ev: string, data: Frame) => take({ ev, ...data }),
        socketBuffered: () => unwritten, closeClient: () => {},
      } as never)
      const snapshot = createDaemonSessionSnapshot({
        FOLD_REBUILD_CHUNK: 64 * KB, SNAPSHOT_COALESCE_MS: 50, TAILER_CARRY_MAX: 1024 * KB, sessions: ctx.sessions as never,
        applyTaskEvent: () => false, setTimeout, clearTimeout, logMsg: () => {},
        subscriberEvent: (w: unknown, s: string, ev: string, data: Frame) => tailer.subscriberEvent(w as never, s, ev, data),
        // What an older drain sent straight to the socket, so this case fails there on the order.
        sendEvent: (_ws: unknown, ev: string, data: Frame) => take({ ev, ...data }),
      } as never) as ReturnType<typeof createDaemonSessionSnapshot>
      const core = createDaemonCore({
        ...ctx.deps,
        drainFoldFn: (s) => snapshot.drainSessionFold(s as never, sid),
        pushSnapshotFn: (s, immediate) => snapshot.pushSnapshot(s, immediate),
        broadcastExitToWatchersFn: (s, code, stderr) => {
          for (const client of (s as unknown as typeof session).subscribers) tailer.subscriberEvent(client as never, sid, 'exit', { sid, code, stderr })
          ;(s as unknown as typeof session).subscribers.clear()
        },
        broadcastSessionStateFn: (payload) => tailer.subscriberEvent(ws as never, String(payload.sid), 'session_state', payload),
      })
      const commands = createDaemonSessionCommands({
        sessions: ctx.sessions, reapSession: core.reapSession, afterSubscriberEvents: tailer.afterSubscriberEvents,
        logMsg: () => {}, sendOk: (_w: unknown, id: number | null, data: Frame) => take({ id, ok: true, ...data }), sendError: () => {},
      } as never)

      const attached = tailer.addSubscriber(ws as never, sid, 0)
      await vi.waitFor(() => expect(unwritten).toBeGreaterThanOrEqual(256 * KB))
      // The tailer reads the CLI's result (held for this client) and publishes its boundary.
      const result = JSON.stringify({ type: 'result', subtype: 'success', result: 'the answer' })
      fs.appendFileSync(file, result + '\n')
      const afterResult = end + Buffer.byteLength(result) + 1
      tailer.subscriberEvent(ws as never, sid, 'jsonl', { sid, line: result, v: afterResult })
      session.watcher.offset = afterResult
      // The CLI writes its trailing line and exits before the tailer reads it.
      const trailing = JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
      fs.appendFileSync(file, trailing + '\n')

      await commands.cmdStatus(ws as never, 41, { sid })
      expect(session.state).toBe('dead')
      // Nothing of the death passed the replay: before, the drained line and the snapshot went at once.
      expect(frames.find((f) => f.line === trailing || f.ev === 'snapshot' || f.id === 41)).toBeUndefined()

      const drain = setInterval(() => { unwritten = 0 }, 5)
      try {
        await attached
        await settle()
      } finally { clearInterval(drain) }

      const lines = frames.filter((f) => f.ev === 'jsonl')
      // The server drops a line at or below the last v it saw: every v must rise, or the result is lost.
      const vs = lines.map((f) => Number(f.v))
      expect(vs.every((v, i) => i === 0 || v > vs[i - 1]!)).toBe(true)
      const at = (pred: (f: Frame) => boolean) => frames.findIndex(pred)
      const resultAt = at((f) => f.line === result)
      const trailingAt = at((f) => f.line === trailing)
      const snapshotAt = at((f) => f.ev === 'snapshot')
      const exitAt = at((f) => f.ev === 'exit')
      const stateAt = at((f) => f.ev === 'session_state' && f.state === 'dead')
      const statusAt = at((f) => f.id === 41)
      expect(resultAt).toBe(800)
      expect(trailingAt).toBe(resultAt + 1)
      expect(snapshotAt).toBeGreaterThan(trailingAt)
      expect(exitAt).toBeGreaterThan(trailingAt)
      expect(stateAt).toBeGreaterThan(exitAt)
      expect(statusAt).toBeGreaterThan(stateAt)
      expect(frames[statusAt]).toMatchObject({ exists: true, alive: false })
    } finally { await ctx.cleanup() }
  })

  it('with no replay running, the status that finds the process gone answers at once', async () => {
    const d = daemonWithClient()
    d.session.state = 'dead'
    await d.commands.cmdStatus(d.ws as never, 7, { sid: d.sid })
    expect(d.frames).toEqual([expect.objectContaining({ id: 7, exists: true, alive: false })])
    await d.commands.cmdStatus(d.ws as never, 8, { sid: 'unknown' })
    expect(d.frames[1]).toMatchObject({ id: 8, exists: false })
  })
})

describe('every way the daemon tells a client a session ended keeps the stream order', () => {
  const runtime = daemonRuntimeText()

  it('no line, snapshot, exit, state or stderr tail of a session is sent to a client past its held lines', () => {
    // A new send of one straight to a socket would overtake a replay's held lines again (a drained
    // line's higher v made the client drop the held result). Only the replay itself sends past its
    // hold: its own lines, and the held ones at the release.
    const sources = daemonRuntimeSources().filter((f) => !f.endsWith('daemon-session-replay.ts'))
    expect(sources.some((f) => f.endsWith('daemon-session-snapshot.ts'))).toBe(true)
    const runtimeOutsideReplay = sources.map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    expect(runtimeOutsideReplay).not.toMatch(/\bsendEvent\(\s*[\w.]+\s*,\s*'(?:jsonl|snapshot|exit|session_state|stderr_tail)'/)
    expect(runtime).toMatch(/subscriberEvent\(ws, sid, 'jsonl', \{ sid, line, v \}\)/)
    expect(runtime).toMatch(/subscriberEvent\(ws, sid, 'snapshot', \{ sid, snapshot \}\)/)
    expect(runtime).toMatch(/subscriberEvent\(client, [^,]+, 'session_state', payload\)/)
    expect(runtime).toMatch(/subscriberEvent\(client, [^,]+, 'exit', /)
  })

  it('a status answer that says the process is gone waits behind the held lines', () => {
    const body = runtime.match(/^(?:async )?function cmdStatus\([\s\S]*?\n\}/m)?.[0]
    expect(body, 'cmdStatus in the daemon runtime').toBeTruthy()
    // One answer path: live at once, gone behind the held events. No other reply in the body.
    expect(body).toMatch(/afterSubscriberEvents\(ws, sid, \(\) => sendOk\(ws, id, reply\)\)/)
    expect(body!.match(/\bsendOk\(/g)?.length).toBe(2)
    expect(body).not.toMatch(/return sendOk\(/)
  })
})
