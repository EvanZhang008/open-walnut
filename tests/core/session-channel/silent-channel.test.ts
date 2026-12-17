/**
 * A session channel that is open and carries nothing (silent-channel.ts, leader-side.ts), and a host
 * whose send waits on a link that writes nothing (channel.ts drained, SEND_STALL_MS).
 *
 * 2026-12-17: the Mac woke and linked clouddev; it asked for one owed row six times over 90 s,
 * clouddev ran each resync, and no channel frame reached the Mac until the whole host link closed
 * for silence. Here: the leader's link takes asks and delivers nothing; the leader closes it within
 * its bound, links again, asks again, and the owed row arrives. On the host, a read-back that waits
 * on a link whose unwritten bytes never go down is cut, never left short of caught up for good.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FactLog } from '../../../src/core/session-channel/fact-log.js'
import { HostChannel, isChannelFrame, READS_RESYNC_ACK, type ChannelCursor, type ChannelFrame } from '../../../src/core/session-channel/channel.js'
import { createLeaderSide, type ChannelSocket, type LeaderSide } from '../../../src/core/session-channel/leader-side.js'
import { silentBackoff, watchSilentChannel, type SilentStuck } from '../../../src/core/session-channel/silent-channel.js'
import type { HostChannelBatch } from '../../../src/core/session-tracker.js'

const HOST = 'devbox'
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await tick(5) }
}

let dir = ''
let logs: FactLog[] = []
let side: LeaderSide | null = null
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'silent-channel-')); logs = [] })
afterEach(async () => {
  side?.stop()
  side = null
  for (const l of logs) await l.close().catch(() => {})
  await fsp.rm(dir, { recursive: true, force: true })
})

async function openLog(): Promise<FactLog> {
  const log = await FactLog.open({ dir, walnutId: 'w1', flushMs: 1, durable: false })
  logs.push(log)
  return log
}

/** A link in this process: the leader's socket on one side, the host's attach on the other. `older`: a host of a build that sends no `resynced`. */
function linkTo(channel: HostChannel, o: { older?: boolean } = {}): ChannelSocket {
  let open = true
  let onMsg: ((t: string) => void) | null = null
  let onCl: (() => void) | null = null
  const early: string[] = []
  const toLeader = (t: string): void => { if (onMsg) onMsg(t); else early.push(t) }
  const h = channel.attach({
    send: (f) => { if (o.older && f.op === 'resynced') return; if (open) { const t = JSON.stringify(f); queueMicrotask(() => { if (open) toLeader(t) }) } },
    close: () => { if (open) { open = false; queueMicrotask(() => onCl?.()) } },
  })
  return {
    send: (t) => { if (open) queueMicrotask(() => { const f = JSON.parse(t); if (isChannelFrame(f)) h.onFrame(f) }) },
    close: () => { if (open) { open = false; h.onClose(); onCl?.() } },
    onMessage: (fn) => { onMsg = fn; for (const t of early.splice(0)) fn(t) },
    onClose: (fn) => { onCl = fn },
  }
}

/** A link that takes whatever the leader sends and delivers nothing back, and never closes by itself. */
function muteSocket() {
  const m = { sent: [] as string[], closed: false, onCl: null as (() => void) | null }
  const sock: ChannelSocket = {
    send: (t) => { m.sent.push(t) },
    close: () => { if (!m.closed) { m.closed = true; m.onCl?.() } },
    onMessage: () => {},
    onClose: (fn) => { m.onCl = fn },
  }
  return { m, sock }
}

/** The host: its channel, and a resync that writes the asked row into its log as host-emitter.ts does. */
async function hostOf() {
  const log = await openLog()
  const resyncs: string[][] = []
  const channel = new HostChannel({
    log, walnutId: 'w1', hostId: HOST, ownRows: async () => [],
    onResync: (sids) => {
      resyncs.push(sids)
      // A row this host does not have is answered with nothing on the wire (host-emitter.ts resync: no_own_row).
      for (const sid of sids) if (!sid.startsWith('gone')) log.append(sid, 'row', { resync: true, patch: { claudeSessionId: sid, taskId: 't', project: 'P', host: HOST, judge: 'host', process_status: 'running' } })
    },
  })
  return { log, channel, resyncs }
}

function leaderOf(dial: () => Promise<ChannelSocket>) {
  const store = { cursor: null as ChannelCursor | null, rows: [] as string[], logs: [] as Array<{ level: string; msg: string; data?: Record<string, unknown> }> }
  const s = createLeaderSide({
    walnutId: async () => 'w1',
    permit: () => ({ permitNumber: 0, epoch: 1 }),
    switchNow: async () => () => true,
    openStream: async () => { throw new Error('not used') },
    dial,
    applyBatch: async (b: HostChannelBatch) => { store.cursor = b.cursor; for (const r of b.rows) store.rows.push(r.sid); return { written: b.rows.map((r) => r.sid), skipped: [] } },
    loadCursor: async () => store.cursor,
    emit: () => {}, noteLive: () => {}, noteRename: () => {}, noteHostJudged: () => {},
    ownerOf: (sid) => (sid.startsWith('own') ? HOST : null),
    backoffMs: () => 20,
    silentBounds: { ms: 400, minMs: 100 },
    log: (level, msg, data) => { store.logs.push({ level, msg, ...(data ? { data } : {}) }) },
  })
  side = s
  return { side: s, store }
}

const relinks = (store: { logs: Array<{ msg: string; data?: Record<string, unknown> }> }) => store.logs.filter((l) => l.msg.includes('carried no frame for what was asked on it'))

describe('a session channel that is open and delivers nothing', () => {
  it('two asks with no frame between them: the leader closes the link, links again, asks again, and the owed row arrives', async () => {
    const host = await hostOf()
    const mute = muteSocket()
    let dials = 0
    const { side, store } = leaderOf(async () => (dials++ === 0 ? mute.sock : linkTo(host.channel)))
    await side.noteHost(HOST, { connected: true, judges: true })
    await until(() => side.linked(HOST), 'the first link')
    side.resyncNow(HOST, ['own-1'])
    await tick(150)
    side.resyncNow(HOST, ['own-1'])
    // Within the bound: the second ask closed the link (asks_unanswered, below), never the host link's own silence.
    await until(() => store.rows.includes('own-1'), 'the owed row on the next link', 3000)
    expect(mute.m.closed).toBe(true)
    expect(mute.m.sent.some((t) => JSON.parse(t).op === 'resync'), 'the asks went on the silent link').toBe(true)
    expect(dials).toBe(2)
    expect(relinks(store)).toHaveLength(1)
    expect(relinks(store)[0]!.data).toMatchObject({ host: HOST, why: 'asks_unanswered', asks: 2, sessionIds: ['own-1'] })
    expect(host.resyncs).toEqual([['own-1']])
  })

  it('no hello at all after the link opened: closed and linked again at the bound, with no ask needed', async () => {
    const host = await hostOf()
    const mute = muteSocket()
    let dials = 0
    const { side, store } = leaderOf(async () => (dials++ === 0 ? mute.sock : linkTo(host.channel)))
    await side.noteHost(HOST, { connected: true, judges: true })
    await until(() => dials === 2 && side.linked(HOST), 'the second link', 3000)
    expect(relinks(store)[0]!.data).toMatchObject({ why: 'no_hello', asks: 0 })
    // The new link speaks: an ask on it is answered, and nothing more is closed.
    side.resyncNow(HOST, ['own-2'])
    await until(() => store.rows.includes('own-2'), 'the row on the new link')
    await tick(600)
    expect(relinks(store)).toHaveLength(1)
  })

  it('an idle host asked again and again for a row it does not have answers each ask (resynced): its link is never closed', async () => {
    const host = await hostOf()
    let dials = 0
    const { side, store } = leaderOf(async () => { dials++; return linkTo(host.channel) })
    await side.noteHost(HOST, { connected: true, judges: true })
    await until(() => side.linked(HOST), 'the link')
    // As answered-rows.ts asks while the hand stands, past the rate limit; past the bound, the asks' gap many times over.
    for (let i = 0; i < 12; i++) { side.resyncNow(HOST, ['gone-1']); await tick(150) }
    await tick(600)
    expect(relinks(store)).toEqual([])
    expect(dials).toBe(1)
    expect(host.resyncs.length).toBe(12)
  })

  it('an older host that answers no resync: asked again and again for a row it lacks, its link is closed once at most, never in a loop', async () => {
    const host = await hostOf()
    let dials = 0
    const { side, store } = leaderOf(async () => { dials++; return linkTo(host.channel, { older: true }) })
    await side.noteHost(HOST, { connected: true, judges: true })
    await until(() => side.linked(HOST), 'the link')
    for (let i = 0; i < 12; i++) { side.resyncNow(HOST, ['gone-1']); await tick(150) }
    await tick(600)
    expect(relinks(store).length, 'one close for the unanswered asks, none after the asks went unanswered again').toBeLessThanOrEqual(1)
    expect(dials).toBeLessThanOrEqual(2)
    // The link still answers what the host has.
    side.resyncNow(HOST, ['own-4'])
    await until(() => store.rows.includes('own-4'), 'the row')
  })

  it('control: a link that answers its asks is never closed for silence', async () => {
    const host = await hostOf()
    let dials = 0
    const { side, store } = leaderOf(async () => { dials++; return linkTo(host.channel) })
    await side.noteHost(HOST, { connected: true, judges: true })
    await until(() => side.linked(HOST), 'the link')
    side.resyncNow(HOST, ['own-3'])
    await until(() => store.rows.includes('own-3'), 'the row')
    await tick(150)
    side.resyncNow(HOST, ['own-3'])
    await tick(700)
    expect(relinks(store)).toEqual([])
    expect(dials).toBe(1)
  })
})

describe('the silence watch', () => {
  function clocked() {
    let now = 0
    const timers: Array<{ at: number; fn: () => void; dead: boolean }> = []
    return {
      now: () => now,
      after: (ms: number, fn: () => void) => { const t = { at: now + ms, fn, dead: false }; timers.push(t); return { cancel: () => { t.dead = true } } },
      advance(ms: number) { now += ms; for (const t of timers) if (!t.dead && t.at <= now) { t.dead = true; t.fn() } },
    }
  }

  it('fires once: on a second unanswered ask past the gap, or at the bound; a frame between asks answers them', () => {
    const c = clocked()
    const stuck: SilentStuck[] = []
    let answered = 0
    const w = watchSilentChannel({ bounds: { ms: 1000, minMs: 100 }, onStuck: (s) => stuck.push(s), onAnswered: () => { answered++ }, now: c.now, after: c.after })
    w.heard()
    expect(answered, 'the hello answers no ask').toBe(0)
    w.asked(['a'])
    c.advance(50)
    w.asked(['a'])
    expect(stuck, 'a second ask inside the gap').toEqual([])
    w.heard()
    expect(answered).toBe(1)
    w.asked(['b'])
    c.advance(150)
    w.asked(['c'])
    expect(stuck).toEqual([{ why: 'asks_unanswered', silentMs: 150, asks: 2, sids: ['b', 'c'] }])
    c.advance(5000)
    w.asked(['d'])
    expect(stuck).toHaveLength(1)
  })

  it('one ask and silence: fires at the bound; the bounds double after each stuck link and reset once an ask is answered', () => {
    const c = clocked()
    const stuck: SilentStuck[] = []
    const w = watchSilentChannel({ bounds: { ms: 1000, minMs: 100 }, onStuck: (s) => stuck.push(s), now: c.now, after: c.after })
    w.heard()
    w.asked(['a'])
    c.advance(999)
    expect(stuck).toEqual([])
    c.advance(1)
    expect(stuck).toEqual([{ why: 'ask_unanswered', silentMs: 1000, asks: 1, sids: ['a'] }])
    const b = silentBackoff({ ms: 1000, minMs: 100 })
    b.stuck()
    b.stuck()
    expect(b.bounds()).toEqual({ ms: 4000, minMs: 400 })
    b.answered()
    expect(b.bounds()).toEqual({ ms: 1000, minMs: 100 })
  })
})

describe('a host send waiting on a link that writes nothing', () => {
  async function hostWithBacklog(n: number) {
    const log = await openLog()
    for (let i = 0; i < n; i++) log.append('own-1', 'session:tool-use', { sessionId: 'own-1', i })
    await log.flush()
    const said: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = []
    const channel = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [], sendStall: { ms: 150, bytesPerMs: 1e6 }, onLog: (level, msg, data) => { said.push({ level, msg, ...(data ? { data } : {}) }) } })
    return { log, channel, said }
  }
  const resume = (log: FactLog): ChannelFrame => ({ ch: 'sf', op: 'resume', walnutId: 'w1', hostId: HOST, permitNumber: 0, epoch: 1, logId: log.logId, after: 0 })

  it('a read-back whose link holds the same unwritten bytes past the bound closes the link, never waits for good', async () => {
    const { log, channel, said } = await hostWithBacklog(5)
    let closed: string | undefined
    const frames: ChannelFrame[] = []
    const h = channel.attach({ send: (f) => { frames.push(f) }, close: (why) => { closed = why }, buffered: () => 2 * 1024 * 1024 })
    h.onFrame(resume(log))
    await until(() => closed !== undefined, 'the stalled link closed', 3000)
    expect(closed).toBe('send_stalled')
    expect(channel.leaderLive()).toBe(false)
    expect(frames.some((f) => f.op === 'facts'), 'nothing of the read-back went').toBe(false)
    expect(said.find((l) => l.msg.includes('wrote none of what it holds'))?.data).toMatchObject({ leader: true, caughtUp: false, sentUpTo: 0 })
  })

  it('control: a link that writes slowly is waited on, and the reader catches up', async () => {
    const { log, channel, said } = await hostWithBacklog(5)
    let held = 3 * 1024 * 1024
    let closed: string | undefined
    const frames: ChannelFrame[] = []
    const h = channel.attach({ send: (f) => { frames.push(f) }, sendText: (t) => { frames.push(JSON.parse(t) as ChannelFrame) }, close: (why) => { closed = why }, buffered: () => (held = Math.max(0, held - 64 * 1024)) })
    h.onFrame(resume(log))
    await until(() => channel.leaderLive(), 'caught up', 5000)
    expect(closed).toBeUndefined()
    expect(frames.filter((f) => f.op === 'facts').flatMap((f) => (f as Extract<ChannelFrame, { op: 'facts' }>).recs)).toHaveLength(5)
    // The trace says the resume, the first frame and the catch-up (channel-trace.ts).
    const msgs = said.map((l) => l.msg)
    expect(msgs).toEqual(expect.arrayContaining(['session channel: a reader\'s link attached', 'session channel: the leader resumed on a link', 'session channel: the first frame went to a reader after its start', 'session channel: a reader caught up']))
    expect(said.find((l) => l.msg === 'session channel: a reader caught up')?.data).toMatchObject({ op: 'resume', replayed: 5 })
  })

  it('control: an older reader\'s one large frame that the socket counts written only when whole is waited on by its size, not cut', async () => {
    const log = await openLog()
    for (let i = 0; i < 3; i++) log.append('own-1', 'session:tool-use', { sessionId: 'own-1', i })
    await log.flush()
    const channel = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [], sendStall: { ms: 150, bytesPerMs: 3000 } })
    let closed: string | undefined
    const began = Date.now()
    // 3 MB held unchanged for 500 ms (past 150 ms, inside 3 MB at 3,000 bytes a ms), then written whole.
    const h = channel.attach({ send: () => {}, close: (why) => { closed = why }, buffered: () => (Date.now() - began < 500 ? 3 * 1024 * 1024 : 0) })
    h.onFrame(resume(log))
    await until(() => channel.leaderLive(), 'caught up', 5000)
    expect(closed).toBeUndefined()
  })

  // Other frames on the same socket (door replies on a host-dialed link) grow what it holds between
  // looks: a link that writes is seen by any drop, not only by a new low.
  it('control: a link whose held bytes drop between looks while other frames add to them is never cut', async () => {
    const log = await openLog()
    for (let i = 0; i < 3; i++) log.append('own-1', 'session:tool-use', { sessionId: 'own-1', i })
    await log.flush()
    const channel = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [], sendStall: { ms: 150, bytesPerMs: 1e6 } })
    let closed: string | undefined
    const began = Date.now()
    // Each look alternates: written down by 100 KB, then grown by 200 KB (never a new low), for 600 ms.
    let held = 2 * 1024 * 1024
    let looks = 0
    const h = channel.attach({ send: () => {}, close: (why) => { closed = why }, buffered: () => {
      if (Date.now() - began >= 600) return 0
      held += looks++ % 2 === 0 ? 200 * 1024 : -100 * 1024
      return held
    } })
    h.onFrame(resume(log))
    await until(() => channel.leaderLive(), 'caught up', 5000)
    expect(closed).toBeUndefined()
    expect(looks, 'the send looked many times while the bytes moved').toBeGreaterThan(10)
  })

  it('a caught-up leader hears a resynced frame for every resync it asks, also for rows this host lacks', async () => {
    const log = await openLog()
    const channel = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [], onResync: () => {} })
    const frames: ChannelFrame[] = []
    const h = channel.attach({ send: (f) => { frames.push(f) }, close: () => {} })
    h.onFrame({ ...resume(log), reads: [READS_RESYNC_ACK] } as ChannelFrame)
    await until(() => channel.leaderLive(), 'caught up')
    h.onFrame({ ch: 'sf', op: 'resync', sids: ['gone-2'] })
    await until(() => frames.some((f) => f.op === 'resynced'), 'the ack')
    expect(frames.find((f) => f.op === 'resynced')).toEqual({ ch: 'sf', op: 'resynced', sids: ['gone-2'] })
  })

  it('control: a leader that does not read the ack (an older build) is never sent one', async () => {
    const log = await openLog()
    const channel = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [], onResync: () => {} })
    const frames: ChannelFrame[] = []
    const h = channel.attach({ send: (f) => { frames.push(f) }, close: () => {} })
    h.onFrame(resume(log))
    await until(() => channel.leaderLive(), 'caught up')
    h.onFrame({ ch: 'sf', op: 'resync', sids: ['gone-3'] })
    expect(frames.map((f) => f.op)).not.toContain('resynced')
  })

  it('an ask that comes while the resume still passes its checks is kept for it, never dropped', async () => {
    const log = await openLog()
    const asked: string[][] = []
    const channel = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [], onResync: (sids) => { asked.push(sids) } })
    const h = channel.attach({ send: () => {}, close: () => {} })
    h.onFrame(resume(log))
    h.onFrame({ ch: 'sf', op: 'resync', sids: ['own-9'] })
    await until(() => asked.length > 0, 'the ask taken')
    expect(asked).toEqual([['own-9']])
  })
})
