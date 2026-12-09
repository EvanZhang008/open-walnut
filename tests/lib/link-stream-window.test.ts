/**
 * A link's streams keep their windows inside a large write, and all streams of one link share
 * one window, so a small answer never waits behind megabytes of bulk on a slow hop.
 *
 * 2026-12-09, the send.delivery alarm at 45 s: after the Mac woke, twenty-odd history reads of
 * about 900 KB each went out whole (a write sent every piece at once and only then waited for
 * acks), the link to the host carried 1.1 MB/s, its round trip read 5.3 s, reads gave up at 10 s
 * and a send into a live session there waited 45 s for its answer.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createStreamEndpoint, type StreamEndpoint } from '../../src/lib/link-stream.js'

const KB = 1024
const PIECE = 48 * KB

/**
 * Two endpoints joined by a link whose frames wait in queues until the test moves them, as a
 * slow hop holds them. The opener is `a`; `b` accepts and hands each stream to `onStream`.
 */
function pair(opts: { window?: number; linkWindow?: number } = {}) {
  const toB: Array<Record<string, unknown>> = []
  const toA: Array<Record<string, unknown>> = []
  const rename = (f: Record<string, unknown>) => {
    const { cmd, ...rest } = f
    return { ev: String(cmd).replace('stream.', 'stream-'), ...rest }
  }
  const incoming: Duplex[] = []
  let nextIncoming = 0
  const a: StreamEndpoint = createStreamEndpoint({ send: (f) => toB.push(f), ...opts })
  const b: StreamEndpoint = createStreamEndpoint({
    send: (f) => toA.push(f),
    accept: () => (s) => { incoming.push(s) },
    ...opts,
  })
  // The opener's ids are o<n>; the far side's must be r<n> (the daemon renames them).
  const deliverToB = (f: Record<string, unknown>) => {
    const sid = String(f.sid ?? '').replace(/^o/, 'r')
    b.handle({ ...rename(f), sid })
  }
  const deliverToA = (f: Record<string, unknown>) => {
    const sid = String(f.sid ?? '').replace(/^r/, 'o')
    a.handle({ ...rename(f), sid })
  }
  return {
    a, b, toB, toA, incoming,
    /** Move every queued frame across, both ways, until none is left. */
    flush(): void {
      for (let guard = 0; guard < 100_000 && (toB.length || toA.length); guard++) {
        const f = toB.shift()
        if (f) deliverToB(f)
        const g = toA.shift()
        if (g) deliverToA(g)
      }
    },
    /** Move only the frames a→b (data reaches b; b's acks stay queued). */
    flushToB(): void { while (toB.length) deliverToB(toB.shift()!) },
    async open(): Promise<{ near: Duplex; far: Duplex }> {
      const p = a.open('follower')
      this.flush()
      const near = await p
      const far = incoming[nextIncoming++]
      return { near, far }
    },
  }
}

/** Data bytes (decoded) in the frames waiting a→b. */
const dataQueued = (frames: Array<Record<string, unknown>>, sid?: string) =>
  frames.filter((f) => f.cmd === 'stream.data' && (sid === undefined || f.sid === sid))
    .reduce((n, f) => n + Buffer.from(String(f.d), 'base64').length, 0)

const tick = () => new Promise<void>((r) => setImmediate(r))

describe('link stream windows', () => {
  it('a single large write puts at most one window on the link before acks', async () => {
    const link = pair()
    const { near } = await link.open()
    near.write(Buffer.alloc(1024 * KB, 7))
    await tick()
    const sent = dataQueued(link.toB)
    expect(sent).toBeGreaterThan(0)
    expect(sent).toBeLessThanOrEqual(256 * KB + PIECE)
  })

  it('all streams of a link together stay within the link window, and a small answer still goes at once', async () => {
    const link = pair({ linkWindow: 512 * KB })
    const bulk = await Promise.all(Array.from({ length: 8 }, () => link.open()))
    for (const { near } of bulk) near.write(Buffer.alloc(900 * KB, 1))
    await tick()
    expect(dataQueued(link.toB)).toBeLessThanOrEqual(512 * KB + 8 * PIECE)
    // A new stream's first piece is never held behind the others' bulk.
    const small = await link.open()
    const before = link.toB.length
    small.near.write(Buffer.from('{"ok":true}'))
    await tick()
    const smallSid = link.toB.slice(before).find((f) => f.cmd === 'stream.data')?.sid
    expect(smallSid).toBeTruthy()
    expect(dataQueued(link.toB, smallSid as string)).toBe(11)
  })

  it('every byte of every stream arrives whole and in order once the link moves', async () => {
    const link = pair({ linkWindow: 256 * KB })
    const streams = await Promise.all(Array.from({ length: 5 }, () => link.open()))
    const bodies = streams.map((_, i) => Buffer.from(Array.from({ length: 300 * KB }, (_, j) => (i * 31 + j) % 251)))
    const got = streams.map(() => [] as Buffer[])
    streams.forEach(({ far }, i) => far.on('data', (c: Buffer) => got[i].push(c)))
    const finished = streams.map(({ near }, i) => new Promise<void>((resolve, reject) => near.write(bodies[i], (e) => (e ? reject(e) : resolve()))))
    for (let round = 0; round < 200 && (link.toA.length || link.toB.length || got.some((g, i) => Buffer.concat(g).length < bodies[i].length)); round++) {
      link.flush()
      await tick()
    }
    await Promise.all(finished)
    got.forEach((g, i) => expect(Buffer.concat(g).equals(bodies[i])).toBe(true))
    expect((link.a as unknown as { inFlight(): number }).inFlight()).toBe(0)
  })

  it('a far reader that stopped reading one stream never stalls the others', async () => {
    const link = pair({ linkWindow: 256 * KB })
    const stuck = await link.open()
    stuck.far.pause()
    stuck.near.write(Buffer.alloc(2048 * KB, 3))
    const other = await link.open()
    const body = Buffer.alloc(600 * KB, 9)
    const got: Buffer[] = []
    other.far.on('data', (c: Buffer) => got.push(c))
    const done = new Promise<void>((resolve, reject) => other.near.write(body, (e) => (e ? reject(e) : resolve())))
    for (let round = 0; round < 400 && Buffer.concat(got).length < body.length; round++) {
      link.flush()
      await tick()
    }
    await done
    expect(Buffer.concat(got).length).toBe(body.length)
  })

  it('a stream closed with bytes in flight gives its room back to the streams waiting', async () => {
    const link = pair({ linkWindow: 256 * KB })
    const first = await link.open()
    const second = await link.open()
    first.near.write(Buffer.alloc(1024 * KB, 1))
    await tick()
    second.near.write(Buffer.alloc(1024 * KB, 2))
    await tick()
    const secondSid = link.toB.filter((f) => f.cmd === 'stream.data').map((f) => f.sid).find((s) => s !== link.toB.find((f) => f.cmd === 'stream.data')?.sid)
    const secondBefore = secondSid ? dataQueued(link.toB, secondSid as string) : 0
    expect(secondBefore).toBeLessThanOrEqual(PIECE)
    first.near.destroy()
    await tick()
    const after = dataQueued(link.toB) - dataQueued(link.toB.filter((f) => f.sid !== secondSid && f.cmd === 'stream.data'))
    expect(after).toBeGreaterThan(secondBefore)
  })

  it('a write on a closed stream fails instead of hanging', async () => {
    const link = pair()
    const { near } = await link.open()
    near.on('error', () => {})
    const result = new Promise<Error | null | undefined>((resolve) => near.write(Buffer.alloc(1024 * KB), (e) => resolve(e)))
    await tick()
    near.destroy()
    const err = await Promise.race([result, new Promise<'hung'>((r) => setTimeout(() => r('hung'), 1000))])
    expect(err).not.toBe('hung')
    expect(err).toBeInstanceOf(Error)
  })

  it('a stream both sides ended gives back its room, even when its last acks come after', async () => {
    const link = pair()
    const { near, far } = await link.open()
    far.on('data', () => {})
    near.end(Buffer.alloc(200 * KB, 4))
    await tick()
    // Data and the end reach the far side; it ends too; its acks are still on their way.
    link.flushToB()
    far.end()
    await tick()
    expect((link.a as unknown as { inFlight(): number }).inFlight()).toBeGreaterThan(0)
    for (let round = 0; round < 20; round++) { link.flush(); await tick() }
    expect((link.a as unknown as { inFlight(): number }).inFlight()).toBe(0)
  })

  it('a dropped link gives back all its room', async () => {
    const link = pair()
    const { near } = await link.open()
    near.on('error', () => {})
    near.write(Buffer.alloc(200 * KB, 5))
    await tick()
    expect((link.a as unknown as { inFlight(): number }).inFlight()).toBeGreaterThan(0)
    link.a.closeAll('the link dropped')
    expect((link.a as unknown as { inFlight(): number }).inFlight()).toBe(0)
  })
})

describe('the class: link data goes out only within the windows', () => {
  it('the server endpoint has one place that puts data on the link, and it sends only after asking for room', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/lib/link-stream.ts'), 'utf8')
    // One sender of stream.data frames: sendPiece, which counts every piece in the link's room.
    expect(src.match(/cmd: 'stream\.data'/g)?.length).toBe(1)
    const send = src.slice(src.indexOf('private sendPiece('), src.indexOf('private sendPiece(') + 400)
    expect(send).toMatch(/room\.added\(this, piece\.length\)/)
    // Every call of sendPiece is right after asking for room (mayAdd, or room() which loops on it).
    expect(src).toMatch(/private async room\(\)[^}]*room\.mayAdd\(this\)/)
    const calls = [...src.matchAll(/this\.sendPiece\(/g)].map((m) => m.index!)
    expect(calls.length).toBeGreaterThan(0)
    for (const at of calls) {
      const before = src.slice(Math.max(0, at - 300), at)
      expect(before).toMatch(/room\.mayAdd\(this\)|await this\.room\(\)/)
    }
  })
})
