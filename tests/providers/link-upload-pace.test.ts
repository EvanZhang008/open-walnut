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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { createTransferCore, type TransferCoreDeps } from '../../src/providers/transfer-core.js'
import { LINK_SLICE_MAX_BYTES, LINK_SLICE_MIN_BYTES, linkSliceBytes, sendWritePartPaced, type LinkPace } from '../../src/providers/link-upload-pace.js'
import type { UploadPacer } from '../../src/lib/upload-pacer.js'
import type { UploadYield } from '../../src/providers/upload-yield.js'

let root = ''
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-link-pace-'))) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

/** A pace the test holds: `allow(n)` lets n more bytes through; every take is recorded. */
function heldPace(rate: number | null): { pace: LinkPace & UploadYield; takes: number[]; allow(n: number): void; let: () => number } {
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
  const pace = { pacer, rate, firstLook: Promise.resolve(), stop: () => {} }
  return { pace, takes, allow(n) { budget += n; drain() }, let: () => budget }
}

const core = () => createTransferCore({ fs, path, crypto, spawn: spawn as unknown as TransferCoreDeps['spawn'], env: process.env, home: root })
const flush = () => new Promise((r) => setTimeout(r, 20))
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
    await flush()
    expect(frames).toHaveLength(0)
    // One slice's worth: exactly one frame of 16 KB, not final.
    g.allow(LINK_SLICE_MIN_BYTES)
    await flush()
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

  it('a slice the host refuses ends the part with that answer, and nothing after it goes', async () => {
    const g = heldPace(64 * 1024)
    g.allow(1 << 30)
    const frames: Array<Record<string, unknown>> = []
    const send = async (p: Record<string, unknown>) => {
      frames.push(p)
      return frames.length === 2 ? { ok: false, code: 'gap', have: 0 } : { ok: true, staged: 0 }
    }
    const reply = await sendWritePartPaced({ path: '/x/y', offset: 0, data: crypto.randomBytes(100_000), final: true }, send, g.pace)
    expect(reply).toEqual({ ok: false, code: 'gap', have: 0 })
    expect(frames).toHaveLength(2)
  })

  it('a private write goes whole, after its bytes were let through', async () => {
    const g = heldPace(16 * 1024)
    const frames: Array<Record<string, unknown>> = []
    const data = crypto.randomBytes(100_000)
    const done = sendWritePartPaced({ path: '/x/y', offset: 0, data, final: true, private: true }, async (p) => { frames.push(p); return { ok: true } }, g.pace)
    await flush()
    expect(frames).toHaveLength(0)
    g.allow(data.length)
    await done
    expect(frames).toHaveLength(1)
    expect(frames[0]!.data).toBe(data)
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
    await flush()
    expect(frames).toHaveLength(0)
    g.allow(data.length)
    await done
    expect(frames.length).toBe(Math.ceil(data.length / LINK_SLICE_MIN_BYTES))
    expect(frames.every((f) => f.cmd === 'fs.writePart')).toBe(true)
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
