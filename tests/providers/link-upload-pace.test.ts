/**
 * A file part written onto a host network machine over its link yields the uplink to the host
 * links (src/providers/link-upload-pace.ts): it goes as slices of about 250 ms of the one shared
 * pace, each only once the pace lets its bytes go, and the host's own transfer core joins them
 * into the part the caller sent. 2026-12-10: a host's Walnut server update went up its link as
 * 256 KB frames, 48 MB a try, and the host's history reads took 8 to 9 s while it ran.
 *
 * The pace is a gate the test holds (nothing is timed); the host is the daemons' real transfer core
 * (transfer-core.ts) over a temp dir.
 *
 * MACHINE SAFETY: no network, no process; files only under a temp dir.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { DaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { createTransferCore, type TransferCoreDeps } from '../../src/providers/transfer-core.js'
import { LINK_PART_SHAPES, LINK_SLICE_MAX_BYTES, LINK_SLICE_MIN_BYTES, PART_GUARD, SMALL_FIRST, linkSliceBytes, sendWholePaced, sendWritePartPaced, type LinkPace } from '../../src/providers/link-upload-pace.js'
import { createUploadPacer, type UploadPacer } from '../../src/lib/upload-pacer.js'
import type { UploadYield } from '../../src/providers/upload-yield.js'

let root = ''
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-link-pace-'))) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

/** A pace the test holds: `allow(n)` lets n more bytes through; every take is recorded. */
function heldPace(rate: number | null): { pace: LinkPace & UploadYield; takes: number[]; allow(n: number): void; let: () => number; reached(n: number): Promise<void> } {
  let budget = 0
  const takes: number[] = []
  const waiters: Array<{ n: number; go: () => void }> = []
  const drain = () => { while (waiters.length && waiters[0]!.n <= budget) { const w = waiters.shift()!; budget -= w.n; w.go() } }
  const pacer: UploadPacer = {
    take(n) { takes.push(n); return new Promise<void>((go) => { waiters.push({ n, go }); drain() }) },
    get queuedBytes() { return waiters.reduce((s, w) => s + w.n, 0) },
    get sentBytes() { return 0 },
    get lastSentAt() { return null },
    get limits() { return null },
    recentBytesPerSec: () => 0,
    setLimits: () => {},
    drop: () => {},
  }
  const pace = { pacer, rate, firstLook: Promise.resolve(), stop: () => {}, forLink: () => ({ pacer, rate }) }
  // reached(n): the code under test has asked the pace `n` times, so it is waiting at the held pace.
  return { pace, takes, allow(n) { budget += n; drain() }, let: () => budget, reached: (n) => vi.waitFor(() => expect(takes.length).toBeGreaterThanOrEqual(n)) }
}

const core = () => createTransferCore({ fs, path, crypto, spawn: spawn as unknown as TransferCoreDeps['spawn'], env: process.env, home: root })
// One turn of the event loop: a rejection nobody handled is reported before the next one starts.
const nextLoopTurn = () => new Promise((r) => setImmediate(r))
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')

describe('a file part written over a host link goes as paced slices', () => {
  it('a slice is about 250 ms of the pace, between 16 KB and a whole part', () => {
    expect(linkSliceBytes(null)).toBe(LINK_SLICE_MAX_BYTES)
    expect(linkSliceBytes(8 * 1024)).toBe(LINK_SLICE_MIN_BYTES)
    expect(linkSliceBytes(400 * 1024)).toBe(100 * 1024)
    expect(linkSliceBytes(64 * 1024 * 1024)).toBe(LINK_SLICE_MAX_BYTES)
  })

  it('sends nothing past a held pace, then joins the slices into the exact part on the host', async () => {
    const data = crypto.randomBytes(300_000)
    const target = path.join(root, 'out', 'daemon.gz')
    const t = core()
    const frames: Array<Record<string, unknown>> = []
    const g = heldPace(64 * 1024)
    const send = async (p: Record<string, unknown>) => { frames.push(p); return { ok: true, ...(await t.writePart(p)) } as Record<string, unknown> }
    const done = sendWritePartPaced({ path: target, offset: 0, data, final: true, size: data.length, sha256: sha(data) }, send, g.pace)
    await g.reached(1)
    expect(frames).toHaveLength(0)
    // One slice's worth: exactly one frame of 16 KB, not final.
    g.allow(LINK_SLICE_MIN_BYTES)
    await g.reached(2)
    expect(frames).toHaveLength(1)
    expect((frames[0]!.data as Buffer).length).toBe(LINK_SLICE_MIN_BYTES)
    expect(frames[0]!.final).toBe(false)
    expect(frames[0]!.sha256).toBeUndefined()
    g.allow(data.length)
    const reply = await done
    expect(reply).toMatchObject({ ok: true, done: true, sha256: sha(data) })
    expect(fs.readFileSync(target).equals(data)).toBe(true)
    // Every frame stayed one slice; only the last ended the part, at the offsets it covers.
    expect(frames.every((f) => (f.data as Buffer).length <= LINK_SLICE_MIN_BYTES)).toBe(true)
    expect(frames.filter((f) => f.final === true)).toHaveLength(1)
    expect(frames.at(-1)!.final).toBe(true)
    expect(frames.map((f) => f.offset)).toEqual(frames.map((_, i) => i * LINK_SLICE_MIN_BYTES))
    expect(g.takes.reduce((a, b) => a + b, 0)).toBe(data.length)
  })

  it('a file someone waits for, whole or in many slices, goes before an update\'s small pieces and a bigger file\'s slices, however many wait', async () => {
    const pacer = createUploadPacer({ bytesPerSec: 1024 * 1024, burstBytes: LINK_SLICE_MIN_BYTES })
    const pace: LinkPace = { pacer, rate: 64 * 1024 }
    const order: string[] = []
    const send = async (p: Record<string, unknown>) => { order.push(String(p.path)); return { ok: true, done: p.final === true } }
    const file = (name: string, size: number, mark = {}) => {
      const data = crypto.randomBytes(size)
      return sendWritePartPaced({ path: name, offset: 0, data, final: true, size, sha256: sha(data), ...mark }, send, pace)
    }
    // A host update goes up as whole files of about 30 KB; a bigger file no one marked waits its turn too.
    const bulk = Array.from({ length: 30 }, (_, i) => file(`piece-${i}`, 29_000).catch(() => null))
    bulk.push(file('big', 6 * LINK_SLICE_MIN_BYTES).catch(() => null))
    await file('small', 1_000, { [SMALL_FIRST]: true })
    // One slice had the full bucket; the small file waited for its own bytes, not for the pieces before it.
    expect(order.indexOf('small')).toBeLessThanOrEqual(2)
    // Twenty slices: between them the update keeps its share, one piece for every eight.
    const before = order.length
    await file('middle', 20 * LINK_SLICE_MIN_BYTES, { [SMALL_FIRST]: true })
    const since = order.slice(before)
    expect(since.filter((n) => n === 'middle')).toHaveLength(20)
    const others = since.length - 20
    expect(others).toBeGreaterThanOrEqual(2)
    expect(others).toBeLessThanOrEqual(5)
    pacer.drop('the test ended')
    await Promise.all(bulk)
  })

  it('a part that waits at the pace ends with its signal, and one its sender may no longer send is not sent', async () => {
    const data = crypto.randomBytes(3 * LINK_SLICE_MIN_BYTES)
    const part = { path: path.join(root, 'x'), offset: 0, data, final: true, size: data.length, sha256: sha(data) }
    const frames: unknown[] = []
    const send = async (p: Record<string, unknown>) => { frames.push(p); return { ok: true, done: p.final === true } }
    const g = heldPace(64 * 1024)
    const stop = new AbortController()
    const waiting = sendWritePartPaced({ ...part, [PART_GUARD]: { signal: stop.signal } }, send, g.pace)
    await g.reached(1)
    stop.abort(new Error('no longer wanted'))
    await expect(waiting).rejects.toThrow('no longer wanted')
    g.allow(10 * data.length)
    await nextLoopTurn()
    expect(frames).toHaveLength(0)

    const open = heldPace(64 * 1024)
    let asked = 0
    const check = () => { if (++asked > 1) throw new Error('revoked') }
    const revoked = sendWritePartPaced({ ...part, [PART_GUARD]: { check } }, send, open.pace)
    open.allow(10 * data.length)
    await expect(revoked).rejects.toThrow('revoked')
    expect(frames).toHaveLength(1)
  })

  it('a base64 part of a middle offset is sliced the same way and keeps its own final', async () => {
    const head = crypto.randomBytes(40_000)
    const tail = crypto.randomBytes(50_000)
    const target = path.join(root, 'two-parts')
    const t = core()
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    const send = async (p: Record<string, unknown>) => ({ ok: true, ...(await t.writePart(p)) }) as Record<string, unknown>
    const first = await sendWritePartPaced({ path: target, offset: 0, data: head.toString('base64'), final: false }, send, g.pace)
    expect(first).toMatchObject({ ok: true, staged: head.length })
    expect(fs.existsSync(target)).toBe(false)
    const whole = Buffer.concat([head, tail])
    const last = await sendWritePartPaced({ path: target, offset: head.length, data: tail.toString('base64'), final: true, size: whole.length, sha256: sha(whole) }, send, g.pace)
    expect(last).toMatchObject({ ok: true, done: true })
    expect(fs.readFileSync(target).equals(whole)).toBe(true)
  })

  it('a slice the host refuses ends the part with that answer, and at most the one slice already in flight follows it', async () => {
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    const frames: Array<Record<string, unknown>> = []
    const send = async (p: Record<string, unknown>) => {
      frames.push(p)
      return frames.length === 2 ? { ok: false, code: 'denied' } : { ok: true, staged: 0 }
    }
    const reply = await sendWritePartPaced({ path: '/x/y', offset: 0, data: crypto.randomBytes(100_000), final: true }, send, g.pace)
    expect(reply).toEqual({ ok: false, code: 'denied' })
    expect(frames).toHaveLength(3)
  })

  it('a last part sent again after its answer was lost is answered done, not sent again from the start', async () => {
    // part-retry.ts sends a final part again when its answer was lost; the host renamed the file already.
    const data = crypto.randomBytes(120_000)
    const target = path.join(root, 'renamed')
    const t = core()
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    const frames: Array<Record<string, unknown>> = []
    const send = async (p: Record<string, unknown>) => {
      frames.push(p)
      try { return { ok: true, ...(await t.writePart(p)) } as Record<string, unknown> } catch (e) { return { ok: false, code: (e as { code?: string }).code, ...((e as { data?: object }).data ?? {}) } }
    }
    const part = { path: target, offset: 0, data, final: true, size: data.length, sha256: sha(data) }
    expect(await sendWritePartPaced(part, send, g.pace)).toMatchObject({ ok: true, done: true })
    // A last part of a file in parts: its offset is past 0, so its first slice finds nothing staged.
    const whole = Buffer.concat([crypto.randomBytes(50_000), data])
    const two = path.join(root, 'two')
    await sendWritePartPaced({ path: two, offset: 0, data: whole.subarray(0, 50_000), final: false }, send, g.pace)
    const last = { path: two, offset: 50_000, data: whole.subarray(50_000), final: true, size: whole.length, sha256: sha(whole) }
    expect(await sendWritePartPaced(last, send, g.pace)).toMatchObject({ ok: true, done: true })
    frames.length = 0
    const again = await sendWritePartPaced(last, send, g.pace)
    expect(again).toMatchObject({ ok: true, done: true, sha256: sha(whole) })
    expect(fs.readFileSync(two).equals(whole)).toBe(true)
    // The probe: no bytes, at the part's end, final.
    expect(frames.at(-1)).toMatchObject({ offset: whole.length, final: true })
    expect((frames.at(-1)!.data as Buffer).length).toBe(0)
  })

  it('a part going as base64 counts a third more against the pace', async () => {
    const g = heldPace(null)
    g.allow(1 << 30)
    const data = crypto.randomBytes(30_000)
    await sendWritePartPaced({ path: '/x/y', offset: 0, data, final: true }, async () => ({ ok: true }), g.pace, () => 4 / 3)
    expect(g.takes).toEqual([40_000])
  })

  it('a slice that overtakes the one before it never hands the caller a gap inside its part: the part goes on from where the host stands', async () => {
    // Each slice picks its socket when it goes, so slice 1 may reach the host before slice 0 (2026-12-10 review).
    const head = crypto.randomBytes(40_000)
    const tail = crypto.randomBytes(100_000)
    const whole = Buffer.concat([head, tail])
    const target = path.join(root, 'overtaken')
    const t = core()
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    const answers: Array<Record<string, unknown>> = []
    let held: (() => void) | null = null
    let overtaken = false
    const call = async (p: Record<string, unknown>) => {
      try { return { ok: true, ...(await t.writePart(p)) } as Record<string, unknown> } catch (e) { return { ok: false, code: (e as { code?: string }).code, ...((e as { data?: object }).data ?? {}) } }
    }
    const send = async (p: Record<string, unknown>) => {
      // The tail part's first slice waits until its second one was answered.
      if (p.offset === head.length && !overtaken) { overtaken = true; await new Promise<void>((go) => { held = go }) }
      const r = await call(p)
      answers.push(r)
      if (held && p.offset === head.length + LINK_SLICE_MIN_BYTES) { const go = held; held = null; go() }
      return r
    }
    await sendWritePartPaced({ path: target, offset: 0, data: head, final: false }, send, g.pace)
    const reply = await sendWritePartPaced({ path: target, offset: head.length, data: tail, final: true, size: whole.length, sha256: sha(whole) }, send, g.pace)
    // The host did answer a gap inside the part, once; the caller sees the part done.
    expect(answers.filter((a) => a.code === 'gap' && a.have === head.length)).toHaveLength(1)
    expect(reply).toMatchObject({ ok: true, done: true, sha256: sha(whole) })
    expect(fs.readFileSync(target).equals(whole)).toBe(true)
  })

  it('slices that keep overtaking each other end in the part sent whole from its own offset', async () => {
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    const data = crypto.randomBytes(100_000)
    const frames: Array<Record<string, unknown>> = []
    // A host that takes only a part from its own offset, and answers every later slice a gap there.
    const send = async (p: Record<string, unknown>) => {
      frames.push(p)
      if (p.offset !== 1000) return { ok: false, code: 'gap', have: 1000 }
      return (p.data as Buffer).length === data.length ? { ok: true, done: true } : { ok: true, staged: 1000 + (p.data as Buffer).length }
    }
    const reply = await sendWritePartPaced({ path: '/x/y', offset: 1000, data, final: true }, send, g.pace)
    expect(reply).toEqual({ ok: true, done: true })
    expect((frames.at(-1)!.data as Buffer).length).toBe(data.length)
    expect(frames.at(-1)!.final).toBe(true)
  })

  it('a slice whose answer fails while the pace holds the next is never an unhandled rejection', async () => {
    const g = heldPace(64 * 1024)
    g.allow(LINK_SLICE_MIN_BYTES)
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => { unhandled.push(e) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const done = sendWritePartPaced({ path: '/x/y', offset: 0, data: crypto.randomBytes(100_000), final: true },
        async () => { throw new Error('link dropped') }, g.pace).then(() => null, (e: unknown) => e)
      await g.reached(2)
      g.allow(1 << 30)
      expect(String(await done)).toMatch(/link dropped/)
      await nextLoopTurn()
      expect(unhandled).toEqual([])
    } finally { process.off('unhandledRejection', onUnhandled) }
  })

  it('a private write goes whole, after its bytes were let through', async () => {
    const g = heldPace(16 * 1024)
    const frames: Array<Record<string, unknown>> = []
    const data = crypto.randomBytes(100_000)
    const done = sendWritePartPaced({ path: '/x/y', offset: 0, data, final: true, private: true }, async (p) => { frames.push(p); return { ok: true } }, g.pace)
    await g.reached(1)
    expect(frames).toHaveLength(0)
    g.allow(data.length)
    await done
    expect(frames).toHaveLength(1)
    expect(frames[0]!.data).toBe(data)
  })
})

describe('the other bulk uploads go on the same pace', () => {
  it('a session upload\'s chunk goes as base64 slices, and the host joins them into the uploaded file', async () => {
    const data = crypto.randomBytes(70_000)
    const uploads = path.join(root, 'uploads')
    const t = core()
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    const frames: Array<Record<string, unknown>> = []
    const call = async (p: Record<string, unknown>) => {
      try { return { ok: true, ...(await t.uploadPart(p, uploads)) } as Record<string, unknown> } catch (e) { return { ok: false, code: (e as { code?: string }).code, ...((e as { data?: object }).data ?? {}) } }
    }
    const send = async (p: Record<string, unknown>) => { frames.push(p); return call(p) }
    const part = { uploadId: 'up-abcdef123456', name: 'photo.jpg', size: data.length, offset: 0, data: data.toString('base64'), sha256: sha(data) }
    const reply = await sendWritePartPaced(part, send, g.pace, () => 4 / 3, LINK_PART_SHAPES['upload.part'])
    expect(reply).toMatchObject({ ok: true, done: true, sha256: sha(data) })
    expect(fs.readFileSync(String(reply.path)).equals(data)).toBe(true)
    expect(frames.length).toBe(Math.ceil(data.length / LINK_SLICE_MIN_BYTES))
    // The command reads text: every slice is base64, counted as such against the pace.
    expect(frames.every((f) => typeof f.data === 'string')).toBe(true)
    expect(g.takes.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(Math.floor(data.length * 4 / 3))
    // Its last chunk sent again after the answer was lost: the probe at its end answers the path.
    frames.length = 0
    expect(await sendWritePartPaced(part, send, g.pace, () => 4 / 3, LINK_PART_SHAPES['upload.part'])).toMatchObject({ ok: true, done: true, path: reply.path })
  })

  it('a note picture\'s chunk goes as base64 slices; one that overtakes the slice before it goes on from where the copy stands', async () => {
    const data = crypto.randomBytes(60_000)
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    // The host's put as attachment-copy-core.ts does it: a chunk past what arrived answers errorKind 'offset'.
    let file = Buffer.alloc(0)
    let held: (() => void) | null = null
    let overtaken = false
    const put = (p: Record<string, unknown>) => {
      const at = p.offset as number
      const bytes = Buffer.from(String(p.data), 'base64')
      if (at > file.length) return { ok: false, error: 'a chunk past the bytes that arrived', errorKind: 'offset', have: file.length }
      file = Buffer.concat([file.subarray(0, at), bytes])
      return { ok: true, have: file.length, stored: file.length === data.length }
    }
    const send = async (p: Record<string, unknown>) => {
      if (p.offset === 0 && !overtaken) { overtaken = true; await new Promise<void>((go) => { held = go }) }
      const r = put(p)
      if (held && p.offset === LINK_SLICE_MIN_BYTES) { const go = held; held = null; go() }
      return r
    }
    const reply = await sendWritePartPaced({ home: '/h', k: 'a.png', h: 'x', offset: 0, data: data.toString('base64') }, send, g.pace, () => 4 / 3, LINK_PART_SHAPES['attachments.put'])
    expect(reply).toEqual({ ok: true, have: data.length, stored: true })
    expect(file.equals(data)).toBe(true)
  })

  it('a replica batch goes whole once the pace let its bytes through', async () => {
    const g = heldPace(64 * 1024)
    const frames: Array<Record<string, unknown>> = []
    const done = sendWholePaced({ files: [{ k: 'a.md', body: 'x'.repeat(1000) }] }, async (p) => { frames.push(p); return { ok: true } }, g.pace, 1100)
    await g.reached(1)
    expect(frames).toHaveLength(0)
    g.allow(1100)
    await done
    expect(frames).toHaveLength(1)
    expect(g.takes).toEqual([1100])
  })
})

describe('DaemonConnection paces a host network machine\'s file parts, and only those', () => {
  /** A connection whose one try of a command is recorded here (no socket): what send() hands the link. */
  function connection(via: 'net' | undefined, pace: (() => UploadYield | null) | null) {
    const conn = new DaemonConnection('devbox', { hostname: 'devbox.example.test', user: 'me', ...(via ? { via } : {}) } as never)
    const frames: Array<{ cmd: string; params: Record<string, unknown> }> = []
    const priv = conn as unknown as Record<string, unknown>
    priv.uploadYieldFactory = pace
    priv.sendResending = async (cmd: string, params: Record<string, unknown>) => { frames.push({ cmd, params }); return { ok: true, staged: 0 } }
    return { conn, frames }
  }

  it('a net host part waits for the pace and goes in slices', async () => {
    const g = heldPace(64 * 1024)
    const { conn, frames } = connection('net', () => g.pace)
    const data = crypto.randomBytes(200_000)
    const done = conn.send('fs.writePart', { path: '/tmp/x', offset: 0, data, final: true, size: data.length })
    await g.reached(1)
    expect(frames).toHaveLength(0)
    // This host takes no binary part: base64 on the wire, a third more against the pace.
    g.allow(Math.ceil(data.length * 4 / 3) + 16)
    await done
    expect(frames.length).toBe(Math.ceil(data.length / LINK_SLICE_MIN_BYTES))
    expect(frames.every((f) => f.cmd === 'fs.writePart')).toBe(true)
  })

  it.each(['fs.writePart', 'upload.part', 'attachments.put', 'replica.put'])('every bulk upload to a net host waits for the pace: %s', async (cmd) => {
    expect(DaemonConnection.BULK_UPLOADS.has(cmd)).toBe(true)
    const g = heldPace(64 * 1024)
    const { conn, frames } = connection('net', () => g.pace)
    const data = crypto.randomBytes(40_000)
    const params = cmd === 'replica.put' ? { home: '/h', kind: 'notes', files: [{ k: 'a.md', body: data.toString('base64') }] }
      : cmd === 'upload.part' ? { uploadId: 'up-abcdef123456', name: 'a.bin', size: data.length, offset: 0, data: data.toString('base64') }
        : cmd === 'attachments.put' ? { home: '/h', k: 'a.png', h: 'x', offset: 0, data: data.toString('base64') }
          : { path: '/tmp/x', offset: 0, data, final: true, size: data.length }
    const done = conn.send(cmd, params)
    await g.reached(1)
    expect(frames).toHaveLength(0)
    g.allow(1 << 30)
    await done
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.every((f) => f.cmd === cmd)).toBe(true)
  })

  it('a paced upload\'s bytes count whole until it is answered, for its own link and each host network link that hears (busySending)', async () => {
    // The pace spreads a part's bytes to what the path takes, so its bytes of a short window undercount
    // it: 2026-12-10, a 3 MB part at its first slices read as an idle path and a quiet link beside it closed.
    const g = heldPace(64 * 1024)
    const { conn: up } = connection('net', () => g.pace)
    const { conn: beside } = connection('net', null)
    const heard = (c: DaemonConnection, at: number) => vi.spyOn(c, 'lastHeardAt').mockReturnValue(at)
    for (const c of [up, beside]) { (c as unknown as Record<string, unknown>)._connected = true; heard(c, Date.now()) }
    setPooledConnectionForTest('netbox-up', up)
    setPooledConnectionForTest('netbox-beside', beside)
    const part = (n: number) => ({ path: '/tmp/x', offset: 0, data: crypto.randomBytes(n), final: true, size: n })
    try {
      expect(beside.isBusySending()).toBe(false)
      // A small part waiting for the pace is below the bar, as its bytes sent at once would be.
      const small = up.send('fs.writePart', part(2_000))
      await g.reached(1)
      expect(beside.isBusySending()).toBe(false)
      const big = up.send('fs.writePart', part(DaemonConnection.PROBE_SENDING_BYTES + 1_000))
      await g.reached(2)
      expect(up.isBusySending()).toBe(true)
      expect(beside.isBusySending()).toBe(true)
      // A link silent past the bound is not held up by another's upload, nor is an uploading one silent that long.
      heard(beside, Date.now() - DaemonConnection.CROSS_LINK_BUSY_MAX_MS - 1_000)
      expect(beside.isBusySending()).toBe(false)
      heard(beside, Date.now())
      heard(up, Date.now() - DaemonConnection.CROSS_LINK_BUSY_MAX_MS - 1_000)
      expect(up.isBusySending()).toBe(false)
      expect(beside.isBusySending()).toBe(false)
      heard(up, Date.now())
      g.allow(1 << 30)
      await Promise.all([small, big])
      expect(beside.isBusySending()).toBe(false)
      // Its slices in flight are unconfirmed bytes as well: counted once, the larger of the two
      // (150 KB is 200 KB of base64 here, in flight and on the pace: under the bar, not twice it).
      const g2 = heldPace(64 * 1024)
      ;(up as unknown as Record<string, unknown>).uploadYieldFactory = () => g2.pace
      const backlog = vi.spyOn(up as unknown as { unconfirmedOnLink(): number }, 'unconfirmedOnLink').mockReturnValue(200_000)
      const mid = up.send('fs.writePart', part(150_000))
      await g2.reached(1)
      expect((up as unknown as { pacedBytes: number }).pacedBytes).toBe(200_000)
      expect(up.isBusySending()).toBe(false)
      g2.allow(1 << 30)
      await mid
      backlog.mockRestore()
      // An upload that fails gives its bytes back too.
      ;(up as unknown as Record<string, unknown>).sendResending = async () => { throw new Error('the link dropped') }
      await expect(up.send('fs.writePart', part(DaemonConnection.PROBE_SENDING_BYTES + 1_000))).rejects.toThrow('the link dropped')
      expect(up.isBusySending()).toBe(false)
      expect(beside.isBusySending()).toBe(false)
    } finally {
      setPooledConnectionForTest('netbox-up', null)
      setPooledConnectionForTest('netbox-beside', null)
    }
  })

  it('every bulk upload the connection names is sliced, or is a replica batch paced whole', () => {
    for (const cmd of DaemonConnection.BULK_UPLOADS) expect(Object.hasOwn(LINK_PART_SHAPES, cmd) || cmd === 'replica.put', cmd).toBe(true)
  })

  it('an SSH host part and any other command go as they are', async () => {
    const g = heldPace(64 * 1024)
    const ssh = connection(undefined, () => g.pace)
    const data = crypto.randomBytes(200_000)
    await ssh.conn.send('fs.writePart', { path: '/tmp/x', offset: 0, data, final: true })
    expect(ssh.frames).toHaveLength(1)
    const net = connection('net', () => g.pace)
    await net.conn.send('fs.read', { path: '/tmp/x' })
    expect(net.frames).toHaveLength(1)
    expect(g.takes).toEqual([])
  })
})
