/**
 * Answers first on the bulk channel's own paced connection, and how a big upload yields to them
 * (src/providers/paced-chunk-send.ts, the yield rule of src/providers/paced-send-gate.ts).
 * 2026-12-10 19:57Z: a 1.15 MB picture manifest in one frame took 54 s at 21.8 KB/s, and two new
 * sessions' tool lists (88 KB, callers waiting 20 s) behind it were answered with an error. Pins:
 *   - C1: a big upload to a daemon that takes chunks goes as chunks of about CHUNK_SECS of the pace;
 *     an answer, an unpaced link, an older daemon, or a frame of one chunk goes whole;
 *   - C2: chunks go one at a time through the gate, and an answer written meanwhile goes between
 *     two of them (the old order, one frame, would make it wait for the whole upload);
 *   - C3: the socket gone or the gate refusing stops the chunks, nothing more written, and an
 *     abort tells the daemon to drop what came; big messages go one at a time, in order;
 *   - C4: bulk still moves while answers keep coming: once the head upload has been the head for
 *     YIELD_MAX_SECS, the next answer goes right after it, and its time counts that upload; the
 *     clock starts when it becomes the head, and a whole frame is never yielded to; at the lowest
 *     pace too, a chunked upload moves under a stream of answers that never stops (C4c);
 *   - C5: the class guard: every answer command this Mac sends a host that can ride the bulk
 *     channel is an ANSWERS_FIRST one (a source scan, with a sample that proves it catches a miss);
 *   - C6: the class guard for size: at any pace, no message to a daemon that takes chunks holds a
 *     later one longer than ANSWER_WHOLE_MAX_SECS, an answer included, and big answers' bytes not
 *     written yet are counted (2026-12-24: a 1.1 MB answer in one frame held a dev host's link 80 s);
 *   - C7: a big answer's chunks go before the waiting uploads and small answers skip them; an upload
 *     still gets one chunk by each YIELD_MAX_SECS, and that share is what the answer's time counts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  ANSWER_WHOLE_MAX_SECS, ANSWERS_FIRST, CHUNK_MAX_BYTES, CHUNK_MIN_BYTES, CHUNK_SECS, ChunkTurns, chunkBytesAt, chunkPlan, uploadShareBeside, writeChunks, type ChunkWrite,
} from '../../src/providers/paced-chunk-send.js'
import {
  AHEAD_MAX_SECS, FRAME_ALONE_MAX_SECS, PacedSendGate, relayAnswerSecs, YIELD_MAX_SECS, type PacedLink,
} from '../../src/providers/paced-send-gate.js'
import { FrameChunkAssembler, FRAME_CHUNK_HEADER_BYTES } from '../../src/providers/frame-chunks.js'
import { linkFailureKind } from '../../src/providers/link-failure.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'

const KB = 1024

function gateOf(pace: number) {
  const clock = { t: 1_000_000 }
  const state = { ahead: 0, up: 0 }
  const link: PacedLink = { aheadBytes: () => state.ahead, bytesPerSec: () => pace, upBytes: () => state.up }
  const gate = new PacedSendGate('dev-host', link, { now: () => clock.t, tickMs: 1_000_000 })
  /** The link lets `secs` of the pace go up. */
  const drain = (secs: number) => { const n = Math.min(state.ahead, pace * secs); state.ahead -= n; state.up += n; clock.t += secs * 1000 }
  return { gate, state, clock, link, drain }
}
const tick = () => new Promise((r) => setImmediate(r))
/** A chunk write with nothing in its way unless the test says so. */
const write = (o: Partial<ChunkWrite> & Pick<ChunkWrite, 'message' | 'key' | 'write'>): Promise<void> => writeChunks({
  chunkBytes: 16 * KB, what: 'replica.sync', turns: new ChunkTurns(), admit: () => null, stopped: () => null, socketOpen: () => true, ...o,
})

describe('paced chunk send', () => {
  it('C1: what goes as chunks, and how big they are', () => {
    const pace = 21.8 * KB
    expect(chunkBytesAt(pace)).toBe(Math.round(pace * CHUNK_SECS))
    expect(chunkBytesAt(1 * KB)).toBe(CHUNK_MIN_BYTES)
    expect(chunkBytesAt(100 * 1024 * KB)).toBe(CHUNK_MAX_BYTES)
    const manifest = 1150 * KB
    expect(chunkPlan({ cmd: 'attachments.sync', bytes: manifest, pace, takesChunks: true })).toBe(chunkBytesAt(pace))
    // An answer goes whole (and first); so does everything on an unpaced link, to an older daemon, or of one chunk.
    // An answer goes whole, unless it is a big one (C6).
    expect(chunkPlan({ cmd: 'gateway-result', bytes: 90 * KB, pace, takesChunks: true })).toBeNull()
    expect(chunkPlan({ cmd: 'attachments.sync', bytes: manifest, pace: null, takesChunks: true })).toBeNull()
    expect(chunkPlan({ cmd: 'attachments.sync', bytes: manifest, pace, takesChunks: false })).toBeNull()
    expect(chunkPlan({ cmd: 'fs.writePart', bytes: chunkBytesAt(pace), pace, takesChunks: true })).toBeNull()
  })

  it('C2: chunks go through the gate one at a time; an answer written meanwhile waits behind one chunk, not the upload', async () => {
    const pace = 21.8 * KB
    const { gate, state, link, drain } = gateOf(pace)
    const message = JSON.stringify({ id: 77, cmd: 'attachments.sync', blob: 'p'.repeat(1150 * KB) })
    const wire: Buffer[] = []
    const done = write({
      message, key: 77, chunkBytes: chunkBytesAt(pace), what: 'attachments.sync',
      admit: (n) => gate.admit(n, { what: 'attachments.sync', stallMs: 60_000, maxMs: 600_000 }),
      write: (c) => { wire.push(c); state.ahead += c.length },
    })
    await tick()
    // The gate let a few seconds of the pace up at most, then the rest waits.
    expect(gate.waiting).toBe(1)
    expect(state.ahead).toBeLessThanOrEqual(AHEAD_MAX_SECS * pace + chunkBytesAt(pace) + FRAME_CHUNK_HEADER_BYTES)
    // The tool list of a new session: 88 KB, its caller waits 20 s.
    const answer = 88 * KB
    expect(relayAnswerSecs(link, answer, gate.answerWaitsBehind())!).toBeLessThan(19)
    // The old order, the whole manifest in one frame ahead of it, could not: 54 s.
    expect((Buffer.byteLength(message) + answer) / pace).toBeGreaterThan(19)
    expect(gate.admit(answer, { what: 'gateway-result', first: true, stallMs: 1, maxMs: 1 })).toBeNull()
    // The upload goes on as the link drains, and comes back whole.
    for (let i = 0; i < 200 && wire.length < Math.ceil(Buffer.byteLength(message) / chunkBytesAt(pace)); i++) { drain(1); gate.tick(); await tick() }
    await done
    const asm = new FrameChunkAssembler()
    const back = wire.map((c) => asm.take(c)).pop()!
    expect(back.kind === 'message' && back.bytes.toString('utf8')).toBe(message)
  })

  it('C3: a socket gone stops the chunks as "no link" and aborts what went; a gate refusal stops them too; big messages go in turn', async () => {
    const wire: Buffer[] = []
    let gone = false
    const err = await write({
      message: 'x'.repeat(100 * KB), key: 5, stopped: () => (gone ? 'the upload channel to dev-host dropped' : null),
      write: (c) => { wire.push(c); if (wire.length === 2) gone = true },
    }).then(() => null, (e: Error) => e)
    // Two chunks, then the abort (its flag), nothing else.
    expect(wire).toHaveLength(3)
    expect(wire[2]![16]).toBe(2)
    expect(linkFailureKind(err)).toBe('no-link')
    expect(err?.message).toMatch(/dropped after 2 of its 7 chunks went; it did not run, try again/)
    // The daemon then holds nothing of it.
    const asm = new FrameChunkAssembler()
    expect(wire.map((c) => asm.take(c).kind)).toEqual(['partial', 'partial', 'dropped'])
    expect(asm.pending).toBe(0)
    // Stopped before the first chunk: nothing was sent, no abort.
    const none: Buffer[] = []
    const err0 = await write({ message: 'x'.repeat(100 * KB), key: 4, stopped: () => 'the Walnut server on dev-host changed', write: (c) => { none.push(c) } }).then(() => null, (e: Error) => e)
    expect(none).toEqual([])
    expect(err0?.message).toMatch(/changed while it waited to go; nothing was sent, try again/)
    const refusal = new Error('waited too long')
    const wire2: Buffer[] = []
    await expect(write({
      message: 'x'.repeat(100 * KB), key: 6, admit: () => (wire2.length === 1 ? Promise.reject(refusal) : null), write: (c) => { wire2.push(c) },
    })).rejects.toBe(refusal)
    expect(wire2).toHaveLength(2)
    // Two big messages on one socket: the second starts once the first is all written.
    const turns = new ChunkTurns()
    const order: string[] = []
    let letGo!: () => void
    const held = new Promise<void>((r) => { letGo = r })
    const a = write({ message: 'a'.repeat(40 * KB), key: 1, turns, admit: () => (order.length === 1 ? held : null), write: () => { order.push('a') } })
    const b = write({ message: 'b'.repeat(40 * KB), key: 2, turns, write: () => { order.push('b') } })
    await tick(); await tick()
    expect(order).toEqual(['a'])
    letGo()
    await Promise.all([a, b])
    expect(order).toEqual(['a', 'a', 'a', 'b', 'b', 'b'])
  })

  it('C4: an upload waits behind answers YIELD_MAX_SECS at most; then the next answer goes right after it, and its time counts it', async () => {
    const pace = 20 * KB
    const { gate, state, clock, link, drain } = gateOf(pace)
    state.ahead = 10 * pace // answers going up
    let up = false
    void gate.admit(20 * KB, { what: 'fs.writePart', yieldable: true, stallMs: 600_000, maxMs: 600_000 })!.then(() => { up = true })
    // Before the yield time an answer skips it.
    clock.t += (YIELD_MAX_SECS - 1) * 1000
    expect(gate.answerWaitsBehind()).toBe(0)
    expect(gate.admit(30 * KB, { what: 'gateway-result', first: true, stallMs: 600_000, maxMs: 600_000 })).toBeNull()
    state.ahead += 30 * KB
    // Past it, the next answer waits for the upload, and its time says so.
    clock.t += 2000
    expect(gate.answerWaitsBehind()).toBe(20 * KB)
    expect(relayAnswerSecs(link, 30 * KB, gate.answerWaitsBehind())).toBeCloseTo((state.ahead + 20 * KB + 30 * KB) / pace)
    let answered = false
    const turn = gate.admit(30 * KB, { what: 'gateway-result', first: true, stallMs: 600_000, maxMs: 600_000 })
    expect(turn).not.toBeNull()
    void turn!.then(() => { answered = true })
    // A later upload stays behind that answer.
    let later = false
    void gate.admit(20 * KB, { what: 'fs.writePart', yieldable: true, stallMs: 600_000, maxMs: 600_000 })!.then(() => { later = true })
    gate.tick(); await tick()
    expect([up, answered, later]).toEqual([false, false, false])
    // Once few seconds are ahead the upload goes, and the answer in the same pass whatever is ahead then.
    while (state.ahead > AHEAD_MAX_SECS * pace) drain(1)
    gate.tick(); await tick()
    expect([up, answered, later]).toEqual([true, true, false])
  })

  it('C4b: the yield clock starts when an upload becomes the head; a whole frame is never yielded to', async () => {
    const pace = 20 * KB
    const { gate, state, clock } = gateOf(pace)
    state.ahead = 10 * pace
    const opts = { stallMs: 600_000, maxMs: 600_000 }
    void gate.admit(20 * KB, { what: 'fs.writePart', yieldable: true, ...opts })
    void gate.admit(20 * KB, { what: 'fs.writePart', yieldable: true, ...opts })
    // Both have waited long; the first goes, and the second is only now the head.
    clock.t += (YIELD_MAX_SECS + 5) * 1000
    // Room for one of them under the few seconds ahead, not both.
    state.ahead = 50 * KB
    gate.tick(); await tick()
    expect(gate.waiting).toBe(1)
    state.ahead = 10 * pace
    expect(gate.answerWaitsBehind()).toBe(0)
    expect(gate.admit(30 * KB, { what: 'gateway-result', first: true, ...opts })).toBeNull()
    clock.t += YIELD_MAX_SECS * 1000
    expect(gate.answerWaitsBehind()).toBe(20 * KB)
    // A whole manifest at the head (a daemon without chunks): an answer still goes at once, however long it waited.
    const big = gateOf(pace)
    big.state.ahead = 10 * pace
    void big.gate.admit(400 * KB, { what: 'attachments.sync', ...opts })
    big.clock.t += 60_000
    expect(big.gate.answerWaitsBehind()).toBe(0)
    expect(big.gate.admit(30 * KB, { what: 'gateway-result', first: true, ...opts })).toBeNull()
  })

  it('C4c: at a low pace a chunked upload still moves under answers that never stop; without the yield it would not', async () => {
    for (const yieldOn of [true, false]) {
      const pace = 4 * KB // below the smallest chunk a second: a chunk is CHUNK_MIN_BYTES plus its header
      const { gate, state, drain } = gateOf(pace)
      const wire: Buffer[] = []
      const done = write({
        message: 'm'.repeat(60 * KB), key: 31, chunkBytes: chunkBytesAt(pace),
        admit: (n) => gate.admit(n, { what: 'attachments.sync', yieldable: yieldOn, stallMs: 600_000, maxMs: 600_000 }),
        write: (c) => { wire.push(c); state.ahead += c.length },
      })
      await tick(); await tick()
      expect(wire[0]!.length).toBeGreaterThan(CHUNK_MIN_BYTES)
      // An answer every second, each as big as the pace: the link never has room for an upload on its own.
      for (let s = 0; s < 120; s++) {
        const turn = gate.admit(pace, { what: 'gateway-result', first: true, stallMs: 600_000, maxMs: 600_000 })
        if (turn) void turn.then(() => { state.ahead += pace })
        else state.ahead += pace
        drain(1)
        gate.tick(); await tick(); await tick()
      }
      const chunks = Math.ceil(60 * KB / chunkBytesAt(pace))
      if (yieldOn) {
        // One chunk at least every YIELD_MAX_SECS and the drain it waits for: all of it in two minutes.
        expect(wire.length).toBe(chunks)
        await done
      } else {
        // The old rule: answers skip it for as long as they come.
        expect(wire.length).toBeLessThan(chunks)
      }
    }
  })
})

// ── C5: the class guard ──────────────────────────────────────────────────────

/** The answer commands a source sends a host: `send('<name>-result'`. */
function answerCommands(source: string): string[] {
  return [...new Set([...source.matchAll(/\.send\('([a-z][\w.-]*-result)'/g)].map((m) => m[1]!))].sort()
}

/** Answer commands that can ride the bulk channel (an upload, at any size) but do not go first. */
function answersBehindBulk(cmds: string[], isUpload: (cmd: string, params: Record<string, unknown>) => boolean, first: ReadonlySet<string>): string[] {
  const big = { relayId: 1, result: { blob: 'x'.repeat(4 * 1024 * KB) }, text: 'x'.repeat(4 * 1024 * KB) }
  return cmds.filter((cmd) => (isUpload(cmd, big) || isUpload(cmd, {})) && !first.has(cmd))
}

describe('C6: a big answer never holds the link for the smaller ones after it', () => {
  it.each([...ANSWERS_FIRST, 'attachments.sync'])('%s: what one frame of it holds, at any pace and size', (cmd) => {
    for (const pace of [6 * KB, 13.7 * KB, 21.8 * KB, 64 * KB, 512 * KB]) {
      for (let bytes = 64 * KB; bytes <= 16 * KB * KB; bytes = Math.round(bytes * 1.3)) {
        // Too slow for one frame: refused by the gate, never written (an answer nobody waits that long for).
        if (ANSWERS_FIRST.has(cmd) && bytes / pace > FRAME_ALONE_MAX_SECS) continue
        const chunk = chunkPlan({ cmd, bytes, pace, takesChunks: true })
        expect((chunk ?? bytes) / pace, `${cmd} ${bytes} bytes at ${pace}/s`).toBeLessThanOrEqual(ANSWER_WHOLE_MAX_SECS)
      }
    }
  })

  it('an answer nobody waits long enough for stays one frame, so the gate refuses it', () => {
    const pace = 13.7 * KB
    expect(chunkPlan({ cmd: 'gateway-result', bytes: pace * (FRAME_ALONE_MAX_SECS + 5), pace, takesChunks: true })).toBeNull()
    expect(chunkPlan({ cmd: 'gateway-result', bytes: 1.1 * KB * KB, pace, takesChunks: true })).toBe(chunkBytesAt(pace))
  })

  it('the bytes of its messages not written yet are counted, and none are left once they ended either way', async () => {
    const turns = new ChunkTurns()
    const seen: number[] = []
    const a = write({ message: 'a'.repeat(40 * KB), key: 1, turns, write: () => { seen.push(turns.bytesLeft) } })
    const b = write({ message: 'b'.repeat(20 * KB), key: 2, turns, stopped: (i) => (i === 1 ? 'the upload channel to dev-host dropped' : null), write: () => { seen.push(turns.bytesLeft) } }).catch(() => {})
    expect(turns.bytesLeft).toBe(60 * KB)
    await Promise.all([a, b])
    expect(seen.slice(0, 4)).toEqual([60 * KB, 44 * KB, 28 * KB, 20 * KB])
    expect(turns.bytesLeft).toBe(0)
  })
})

describe('C7: a big answer beside a big upload', () => {
  it('its chunks go first, small answers skip both, and the upload still moves by each YIELD_MAX_SECS', async () => {
    const pace = 14 * KB
    const { gate, state, clock, drain } = gateOf(pace)
    const chunk = chunkBytesAt(pace)
    const wire: string[] = []
    const stop = { on: false }
    const send = (name: 'answer' | 'upload', bytes: number) => write({
      message: 'x'.repeat(bytes), key: name === 'answer' ? 1 : 2, chunkBytes: chunk, what: name, stopped: () => (stop.on ? 'the test ended' : null),
      admit: (n) => gate.admit(n, { what: name, yieldable: true, answerChunk: name === 'answer', stallMs: 600_000, maxMs: 600_000 }),
      write: (c) => { wire.push(name); state.ahead += c.length },
    }).catch(() => {})
    const upload = send('upload', 100 * chunk)
    await tick(); await tick()
    // Three seconds of the pace are ahead: the upload waits at the head, and the answer comes.
    const before = wire.length
    const answer = send('answer', 30 * chunk)
    let secs = 0
    for (; wire.filter((w) => w === 'answer').length < 30 && secs < 200; secs++) {
      drain(1)
      gate.tick()
      await tick(); await tick(); await tick()
      // A small answer never waits for more than the chunk its head yielded to, and one more.
      expect(gate.answerWaitsBehind()).toBeLessThanOrEqual(2 * (chunk + FRAME_CHUNK_HEADER_BYTES))
    }
    await answer
    const beside = wire.slice(before)
    const uploads = beside.slice(0, beside.lastIndexOf('answer')).filter((w) => w === 'upload').length
    expect(uploads).toBeGreaterThanOrEqual(2)
    expect(uploads * chunk).toBeLessThanOrEqual(uploadShareBeside(30 * chunk, pace) + chunk)
    // About its own time and that share, not twice its own.
    expect(secs).toBeLessThan((30 * chunk + uploadShareBeside(30 * chunk, pace)) / pace + AHEAD_MAX_SECS + 3)
    expect(clock.t).toBeGreaterThan(0)
    stop.on = true
    for (let i = 0; i < 5; i++) { drain(3); gate.tick(); await tick(); await tick() }
    await upload
  })
})

describe('C5: every answer a caller waits for that can ride the bulk channel goes first', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../../src/providers/daemon-connection.ts', import.meta.url)), 'utf8')
  const isUpload = (cmd: string, params: Record<string, unknown>) => DaemonConnection.isUpload(cmd, params)

  it('daemon-connection.ts sends no answer that can queue behind bulk', () => {
    const cmds = answerCommands(source)
    // The scan still sees the answers it is about (a scan gone blind proves nothing).
    expect(cmds).toEqual(expect.arrayContaining(['gateway-result', 'launch-result', 'message-result', 'control-result']))
    expect(answersBehindBulk(cmds, isUpload, ANSWERS_FIRST)).toEqual([])
    // And the big one does ride the bulk channel: that is why it is first.
    expect(isUpload('gateway-result', { relayId: 1, result: { blob: 'x'.repeat(200 * KB) } })).toBe(true)
  })

  it('the guard catches an answer that rides bulk without going first', () => {
    const rides = (cmd: string) => cmd === 'gateway-result' || cmd === 'launch-result'
    expect(answersBehindBulk(['gateway-result', 'launch-result'], rides, ANSWERS_FIRST)).toEqual(['launch-result'])
    expect(answerCommands("x.send('stt-result', a); this.send('gateway-result', b)")).toEqual(['gateway-result', 'stt-result'])
  })
})
