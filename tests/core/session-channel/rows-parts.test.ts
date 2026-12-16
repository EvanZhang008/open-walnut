/**
 * A host's rows in parts (src/core/session-channel/channel.ts rows-part and rows-end), between a
 * HostChannel and a leader's channel over an in-memory ordered link:
 *
 *   - the four pairs: a leader that applies parts names rows-parts-v1 and gets parts; one that does
 *     not (an older leader, or a resume that names only stand-down-held-v1) gets the one rows frame;
 *     an older host's one frame still applies on a leader that reads parts; a listener the same by
 *     its listen's `reads`;
 *   - the host waits for the link to write a part before it makes the next, and sends no fact or
 *     flow between a send's first part and its end;
 *   - a part is cut by UTF-8 bytes, not string length;
 *   - any surprise on the ordered link closes it, and nothing after it applies;
 *   - rows past an older reader's cap: refused and closed, a Health condition, its role's next links
 *     refused before the hello for a hold, so a leader that starts its backoff over at each hello
 *     (leader-side.ts) backs off instead of dialing again at once; a reader that reads parts links
 *     at once all the same (it said so in its dial, or this host dialed it); one row past the cap
 *     is said as that row, and holds every reader; each send that goes clears the condition;
 *   - a host's next link applies only after the link before it stopped (leader-side.ts bind).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FactLog } from '../../../src/core/session-channel/fact-log.js'
import {
  HostChannel, READS_HELD_TURN_ENDS, READS_ROWS_PARTS, ROWS_CAP_HOLD_MS, ROWS_PART_BYTES, ROWS_SEND_HIGH_BYTES, attachLeaderChannel, nextTurn,
  type AppliedFact, type ChannelCursor, type ChannelFrame, type ChannelLink, type RowsOverCap,
} from '../../../src/core/session-channel/channel.js'
import { createLeaderSide, type ChannelSocket } from '../../../src/core/session-channel/leader-side.js'
import { startLoopBudget } from '../../../src/core/session-channel/start-budget.js'
import type { SessionRecord } from '../../../src/core/types.js'

let dir = ''
const logs: FactLog[] = []
/** Every link a test opened: cut before its log closes, so no ack lands after. */
const cuts: Array<() => void> = []
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rows-parts-')) })
afterEach(async () => {
  for (const cut of cuts.splice(0)) cut()
  for (const l of logs.splice(0)) await l.close().catch(() => {})
  await fsp.rm(dir, { recursive: true, force: true })
})

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await tick(2) }
}

const rowOf = (sid: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({ claudeSessionId: sid, taskId: 't', project: 'P', process_status: 'idle', mode: 'default', host: 'devbox', judge: 'host', ...extra } as SessionRecord)
/** `n` rows with a spawn prompt of `chars` characters each (`ch`: the character). */
const rowsOf = (n: number, chars: number, ch = 'p'): SessionRecord[] => Array.from({ length: n }, (_, i) => rowOf(`s${i}`, { appliedAppendSystemPrompt: ch.repeat(chars) } as Partial<SessionRecord>))

async function hostOf(rows: SessionRecord[], o: { now?: () => number; onRowsCap?: (role: string, over: RowsOverCap | null) => void } = {}) {
  const log = await FactLog.open({ dir, walnutId: 'w1', flushMs: 1, durable: false })
  logs.push(log)
  let reads = 0
  const host = new HostChannel({
    log, walnutId: 'w1', hostId: 'devbox', ownRows: async () => { reads++; return rows },
    ...(o.now ? { now: o.now } : {}), ...(o.onRowsCap ? { onRowsCap: o.onRowsCap } : {}),
  })
  return { log, host, ownRowsCalls: () => reads }
}

/** What the leader's channel did: the rows parts and ends gave it, the frame's rows, the facts, its position. */
class LeaderStore {
  rows = new Map<string, SessionRecord>()
  partCalls = 0
  ends: Array<{ named: string[]; next: ChannelCursor; at: number; gone: string[] }> = []
  frames = 0
  applied: AppliedFact[] = []
  /** A host it knew under another log: the host sends its rows first (resume after -1). */
  cursor: ChannelCursor | null = { logId: 'old-log', seq: 3 }
}

/**
 * A HostChannel and a leader's channel over one ordered link: each frame is delivered in a later
 * microtask, as text (JSON both ways). `wire` sees every frame the host sent, in order.
 */
function connect(host: HostChannel, store: LeaderStore, o: { parts?: boolean; link?: Partial<ChannelLink> } = {}) {
  let up = true
  const wire: ChannelFrame[] = []
  const closes: string[] = []
  let hostSide: ReturnType<HostChannel['attach']> | null = null
  let leaderSide: ReturnType<typeof attachLeaderChannel> | null = null
  const cut = (why?: string) => {
    if (!up) return
    up = false
    closes.push(why ?? '')
    hostSide?.onClose()
    leaderSide?.onClose()
  }
  const deliver = (text: string) => {
    if (!up) return
    const f = JSON.parse(text) as ChannelFrame
    wire.push(f)
    queueMicrotask(() => { if (up) leaderSide!.onFrame(f) })
  }
  const toLeader: ChannelLink = { send: (f) => deliver(JSON.stringify(f)), sendText: deliver, close: cut, ...(o.link ?? {}) }
  const toHost: ChannelLink = { send: (f) => { if (up) { const g = JSON.parse(JSON.stringify(f)) as ChannelFrame; queueMicrotask(() => { if (up) hostSide!.onFrame(g) }) } }, close: cut }
  leaderSide = attachLeaderChannel(toHost, {
    walnutId: 'w1', hostId: 'devbox', permit: () => ({ permitNumber: 0, epoch: 1 }), ackEveryMs: 1,
    loadCursor: async () => store.cursor,
    apply: async (_h, recs, next) => { store.applied.push(...recs); store.cursor = next },
    applyRows: async (_h, rows, next) => { store.frames++; for (const r of rows) store.rows.set(r.claudeSessionId, r); store.cursor = next },
    ...(o.parts !== false ? {
      applyRowsPart: async (_h: string, rows: SessionRecord[]) => { store.partCalls++; for (const r of rows) store.rows.set(r.claudeSessionId, r) },
      applyRowsEnd: async (_h: string, named: ReadonlySet<string>, next: ChannelCursor, frame: { at: number; gone: string[] }) => {
        store.ends.push({ named: [...named].sort(), next, at: frame.at, gone: frame.gone })
        for (const sid of [...store.rows.keys()]) if (!named.has(sid)) store.rows.delete(sid)
        store.cursor = next
      },
    } : {}),
  })
  hostSide = host.attach(toLeader)
  cuts.push(() => cut('test_end'))
  return { wire, closes, cut, get up() { return up }, idle: () => leaderSide!.idle(), leader: leaderSide }
}

const opsOf = (wire: ChannelFrame[]) => wire.map((f) => f.op)

describe('the four pairs of a host and its reader', () => {
  it('a leader that applies parts names rows-parts-v1 and gets every row in parts and an end, cut by bytes and count', async () => {
    // 300 rows of 9 KB: about 56 to a part by bytes, under the 64 rows a part may hold.
    const rows = rowsOf(300, 9_000)
    const { log, host } = await hostOf(rows)
    log.append('s1', 'session:result', { i: 1 })
    await log.flush()
    const store = new LeaderStore()
    const c = connect(host, store)
    await until(() => store.ends.length === 1)
    await c.idle()
    const parts = c.wire.filter((f): f is Extract<ChannelFrame, { op: 'rows-part' }> => f.op === 'rows-part')
    expect(parts.length).toBeGreaterThan(4)
    expect(parts.map((p) => p.k)).toEqual(parts.map((_, i) => i))
    for (const p of parts) expect(Buffer.byteLength(JSON.stringify(p.rows))).toBeLessThanOrEqual(ROWS_PART_BYTES + 1024)
    expect(new Set(parts.map((p) => p.rid)).size).toBe(1)
    expect(opsOf(c.wire)).not.toContain('rows')
    const end = c.wire.find((f): f is Extract<ChannelFrame, { op: 'rows-end' }> => f.op === 'rows-end')!
    expect(end).toMatchObject({ rid: parts[0]!.rid, parts: parts.length, count: 300 })
    // The end comes after the last part, and the facts after it.
    expect(opsOf(c.wire).indexOf('rows-end')).toBe(opsOf(c.wire).lastIndexOf('rows-part') + 1)
    expect(store.rows.size).toBe(300)
    expect(store.ends[0]!.named).toHaveLength(300)
    expect(store.frames).toBe(0)
  })

  it('a leader that applies only the one frame (an older leader) names no rows-parts-v1 and gets the one rows frame', async () => {
    const { host } = await hostOf(rowsOf(5, 100))
    const store = new LeaderStore()
    const c = connect(host, store, { parts: false })
    await until(() => store.frames === 1)
    expect(opsOf(c.wire)).toContain('rows')
    expect(opsOf(c.wire)).not.toContain('rows-part')
    expect(store.rows.size).toBe(5)
  })

  it('a resume that names stand-down-held-v1 and not rows-parts-v1 gets the one frame; one that names it gets parts', async () => {
    for (const reads of [[READS_HELD_TURN_ENDS], [READS_HELD_TURN_ENDS, READS_ROWS_PARTS]]) {
      const { host } = await hostOf(rowsOf(3, 100))
      const sent: ChannelFrame[] = []
      const side = host.attach({ send: (f) => sent.push(f), sendText: (t) => sent.push(JSON.parse(t)), close: () => {} })
      side.onFrame({ ch: 'sf', op: 'resume', walnutId: 'w1', hostId: 'devbox', permitNumber: 0, epoch: 1, logId: (sent[0] as { logId: string }).logId, after: -1, reads })
      await until(() => sent.some((f) => f.op === 'rows' || f.op === 'rows-end'))
      expect(opsOf(sent).includes('rows-part')).toBe(reads.includes(READS_ROWS_PARTS))
    }
  })

  it('an older host\'s one rows frame still applies on a leader that reads parts', async () => {
    const store = new LeaderStore()
    const sent: ChannelFrame[] = []
    const side = attachLeaderChannel({ send: (f) => sent.push(f), close: () => {} }, {
      walnutId: 'w1', hostId: 'devbox', permit: () => ({ permitNumber: 0, epoch: 1 }), loadCursor: async () => null,
      apply: async () => {}, applyRows: async (_h, rows, next) => { store.frames++; for (const r of rows) store.rows.set(r.claudeSessionId, r); store.cursor = next },
      applyRowsPart: async () => { store.partCalls++ }, applyRowsEnd: async () => {},
    })
    side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: 'devbox', logId: 'L', floor: 1, head: 3 })
    await side.idle()
    expect((sent[0] as { reads?: string[] }).reads).toContain(READS_ROWS_PARTS)
    side.onFrame({ ch: 'sf', op: 'rows', rows: [rowOf('a'), rowOf('b')], upTo: 3, rowsAt: 3, logId: 'L' })
    await side.idle()
    expect(store.frames).toBe(1)
    expect([...store.rows.keys()]).toEqual(['a', 'b'])
    expect(store.cursor).toEqual({ logId: 'L', seq: 3 })
  })

  it('a listener gets parts when its listen names rows-parts-v1, and the one frame when it names nothing', async () => {
    for (const reads of [undefined, [READS_ROWS_PARTS]]) {
      const { host } = await hostOf(rowsOf(3, 100))
      const sent: ChannelFrame[] = []
      const side = host.attach({ send: (f) => sent.push(f), sendText: (t) => sent.push(JSON.parse(t)), close: () => {} })
      side.onFrame({ ch: 'sf', op: 'listen', walnutId: 'w1', ...(reads ? { reads } : {}) })
      await until(() => sent.some((f) => f.op === 'rows' || f.op === 'rows-end'))
      expect(opsOf(sent).includes('rows-part')).toBe(!!reads)
      expect(opsOf(sent).includes('rows')).toBe(!reads)
    }
  })
})

describe('the host\'s send', () => {
  it('waits while the link holds more than its mark unwritten, and sends no fact or flow between the first part and the end', async () => {
    const rows = rowsOf(40, 60_000)
    const { log, host } = await hostOf(rows)
    let released = false
    const store = new LeaderStore()
    // Once the first part is out, the link reads as holding more than the mark until released.
    const c = connect(host, store, { link: { buffered: () => (!released && c.wire.some((f) => f.op === 'rows-part') ? ROWS_SEND_HIGH_BYTES + 1 : 0) } })
    await until(() => c.wire.some((f) => f.op === 'rows-part'))
    await tick(30)
    // The link never wrote: one part out, no more.
    expect(opsOf(c.wire).filter((op) => op === 'rows-part')).toHaveLength(1)
    log.append('s1', 'session:result', { i: 1 })
    await log.flush()
    host.flow('s1', 'session:text-delta', { sessionId: 's1', delta: 'x', msgId: 'm' })
    await tick(30)
    expect(opsOf(c.wire).filter((op) => op === 'facts' || op === 'flow')).toEqual([])
    released = true
    await until(() => store.ends.length === 1 && store.applied.length === 1)
    const ops = opsOf(c.wire)
    expect(ops.indexOf('facts')).toBeGreaterThan(ops.indexOf('rows-end'))
    expect(store.rows.size).toBe(40)
  })

  it('sends a live durable batch past one frame over later turns, in order, and a flow said after it behind it', async () => {
    const { log, host } = await hostOf([])
    const store = new LeaderStore()
    const c = connect(host, store)
    await until(() => store.ends.length === 1)
    await until(() => host.leaderLive())
    // 12 records of 100 KB: three frames of a read-back's size (512 KB).
    for (let i = 0; i < 12; i++) log.append(`s${i}`, 'session:result', { i, text: 'r'.repeat(100_000) })
    await log.flush()
    host.flow('s11', 'session:text-delta', { sessionId: 's11', delta: 'after', msgId: 'm' })
    // None goes in the turn the batch became durable (the log's write): it goes from the outbox.
    expect(opsOf(c.wire).filter((op) => op === 'facts')).toHaveLength(0)
    await until(() => store.applied.length === 12 && c.wire.some((f) => f.op === 'flow'))
    const live = c.wire.filter((f) => f.op === 'facts' || f.op === 'flow')
    expect(live.map((f) => f.op)).toEqual(['facts', 'facts', 'facts', 'flow'])
    expect(store.applied.map((r) => (r.data as { i: number }).i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  })

  it('sends a facts frame only in a turn whose session-side slice is not spent by its other work', async () => {
    // The emitter's appends spend the slice (start-budget.ts) in the turn they run; a frame beside
    // them made that turn 25.4 to 28.4 ms (2026-12-16, restart/c79-all.log, c83-live.log).
    const { log, host } = await hostOf([])
    const store = new LeaderStore()
    const c = connect(host, store)
    await until(() => store.ends.length === 1)
    await until(() => host.leaderLive())
    const spent = vi.spyOn(startLoopBudget, 'over').mockReturnValue(true)
    try {
      for (let i = 0; i < 4; i++) log.append(`s${i}`, 'session:result', { i, text: 'r'.repeat(100_000) })
      await log.flush()
      for (let i = 0; i < 20; i++) await nextTurn()
      expect(opsOf(c.wire).filter((op) => op === 'facts')).toHaveLength(0)
    } finally { spent.mockRestore() }
    await until(() => store.applied.length === 4)
    expect(store.applied.map((r) => (r.data as { i: number }).i)).toEqual([0, 1, 2, 3])
  })

  it('cuts a part by its UTF-8 bytes: rows of CJK text go fewer to a part than their length would allow', async () => {
    // Test data: 100,000 CJK characters a prompt (U+6F22), 300,000 bytes in UTF-8: one row a part by bytes, five by length.
    const rows = rowsOf(6, 100_000, '\u6f22')
    const { host } = await hostOf(rows)
    const store = new LeaderStore()
    const c = connect(host, store)
    await until(() => store.ends.length === 1)
    const parts = c.wire.filter((f): f is Extract<ChannelFrame, { op: 'rows-part' }> => f.op === 'rows-part')
    expect(parts.map((p) => p.rows.length)).toEqual([1, 1, 1, 1, 1, 1])
    expect(store.rows.get('s5')?.appliedAppendSystemPrompt).toBe('\u6f22'.repeat(100_000))
  })

  it('refuses a second listen on one link (two sends of rows would interleave)', async () => {
    const { host } = await hostOf(rowsOf(2, 10))
    const sent: ChannelFrame[] = []
    const closed: string[] = []
    const side = host.attach({ send: (f) => sent.push(f), close: (w) => closed.push(w ?? '') })
    side.onFrame({ ch: 'sf', op: 'listen', walnutId: 'w1' })
    side.onFrame({ ch: 'sf', op: 'listen', walnutId: 'w1' })
    expect(closed).toEqual(['listen_again'])
    expect(sent.find((f) => f.op === 'refuse')).toMatchObject({ why: 'listen_again' })
  })
})

describe('a send that is not whole closes the leader\'s link', () => {
  function leaderOn(o: { readsParts?: boolean } = {}) {
    const store = new LeaderStore()
    store.cursor = { logId: 'L', seq: 50 }
    const closed: string[] = []
    const sent: ChannelFrame[] = []
    const logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = []
    const side = attachLeaderChannel({ send: (f) => { sent.push(f) }, close: (w) => closed.push(w ?? '') }, {
      walnutId: 'w1', hostId: 'devbox', permit: () => ({ permitNumber: 0, epoch: 1 }), loadCursor: async () => store.cursor,
      apply: async (_h, recs, next) => { store.applied.push(...recs); store.cursor = next },
      applyRows: async () => { store.frames++ },
      ...(o.readsParts === false ? {} : {
        applyRowsPart: async () => { store.partCalls++ },
        applyRowsEnd: async (_h: string, named: ReadonlySet<string>, next: { logId: string; seq: number }, f: { at: number; gone: string[] }) => { store.ends.push({ named: [...named], next, at: f.at, gone: f.gone }); store.cursor = next },
      }),
      onLog: (level, msg, data) => { logs.push({ level, msg, ...(data ? { data } : {}) }) },
    })
    side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: 'devbox', logId: 'L', floor: 400, head: 900 })
    const part = (k: number, rid = 'r1'): ChannelFrame => ({ ch: 'sf', op: 'rows-part', rid, k, logId: 'L', rowsAt: 900, rows: [rowOf(`s${k}`)] })
    const end = (parts: number, count: number, rid = 'r1'): ChannelFrame => ({ ch: 'sf', op: 'rows-end', rid, parts, count, upTo: 399, rowsAt: 900, logId: 'L' })
    const facts: ChannelFrame = { ch: 'sf', op: 'facts', recs: [400, 401, 402].map((seq) => ({ seq, sid: 's1', name: 'session:result', data: {}, at: Date.now() })), replay: true }
    return { store, closed, sent, logs, side, part, end, facts }
  }

  it('a part out of order: closed, and the end and the facts after it apply nothing', async () => {
    const t = leaderOn()
    await t.side.idle()
    t.side.onFrame(t.part(0))
    t.side.onFrame(t.part(2))
    t.side.onFrame(t.end(3, 3))
    t.side.onFrame(t.facts)
    await t.side.idle()
    expect(t.closed).toEqual(['rows_part_gap'])
    expect(t.store.ends).toEqual([])
    expect(t.store.applied).toEqual([])
    expect(t.store.cursor).toEqual({ logId: 'L', seq: 50 })
  })

  it('a part of another send, an end whose count or parts differ: closed; the facts after a refused end never move the position', async () => {
    for (const [frames, why] of [
      [(t: ReturnType<typeof leaderOn>) => [t.part(0), t.part(1, 'r2')], 'rows_part_rid'],
      [(t: ReturnType<typeof leaderOn>) => [t.part(0), t.part(1), t.end(2, 3)], 'rows_end_mismatch'],
      [(t: ReturnType<typeof leaderOn>) => [t.part(0), t.end(2, 1)], 'rows_end_mismatch'],
      [(t: ReturnType<typeof leaderOn>) => [t.end(1, 0)], 'rows_end_mismatch'],
      [(t: ReturnType<typeof leaderOn>) => [t.part(1)], 'rows_part_gap'],
    ] as const) {
      const t = leaderOn()
      await t.side.idle()
      for (const f of frames(t)) t.side.onFrame(f)
      t.side.onFrame(t.facts)
      await t.side.idle()
      expect(t.closed, why).toEqual([why])
      expect(t.store.ends).toEqual([])
      expect(t.store.applied).toEqual([])
      expect(t.store.cursor).toEqual({ logId: 'L', seq: 50 })
    }
  })

  it('a fact, a flow or a rows frame while a send is open: closed', async () => {
    for (const f of [
      (t: ReturnType<typeof leaderOn>) => t.facts,
      () => ({ ch: 'sf', op: 'flow', sid: 's1', name: 'session:text-delta', data: {} }) as ChannelFrame,
      () => ({ ch: 'sf', op: 'rows', rows: [], upTo: 399, rowsAt: 900, logId: 'L' }) as ChannelFrame,
    ]) {
      const t = leaderOn()
      await t.side.idle()
      t.side.onFrame(t.part(0))
      t.side.onFrame(f(t))
      await t.side.idle()
      expect(t.closed).toEqual(['rows_send_open'])
      expect(t.store.applied).toEqual([])
      expect(t.store.frames).toBe(0)
    }
  })

  it('a part or an end to a leader that does not read parts: closed and said, and the facts after it apply nothing', async () => {
    // Its resume names no rows-parts-v1, so no host sends it parts; one that did would have its rows
    // unapplied and the facts after them applied over them.
    for (const [frame, why] of [
      [(t: ReturnType<typeof leaderOn>) => t.part(0), 'rows_part_unasked'],
      [(t: ReturnType<typeof leaderOn>) => t.end(0, 0), 'rows_end_unasked'],
    ] as const) {
      const t = leaderOn({ readsParts: false })
      await t.side.idle()
      expect((t.sent.find((f) => f.op === 'resume') as { reads?: string[] } | undefined)?.reads).not.toContain(READS_ROWS_PARTS)
      t.side.onFrame(frame(t))
      t.side.onFrame(t.facts)
      await t.side.idle()
      expect(t.closed, why).toEqual([why])
      expect(t.logs.filter((l) => l.level === 'warn').map((l) => l.data?.why), why).toEqual([why])
      expect(t.store.partCalls + t.store.ends.length, why).toBe(0)
      expect(t.store.applied, why).toEqual([])
      expect(t.store.cursor, why).toEqual({ logId: 'L', seq: 50 })
    }
  })

  it('every break of a send says which one in its warning, as the reason the link closed with', async () => {
    for (const frames of [
      (t: ReturnType<typeof leaderOn>) => [t.part(1)],
      (t: ReturnType<typeof leaderOn>) => [t.part(0), t.part(1, 'r2')],
      (t: ReturnType<typeof leaderOn>) => [t.part(0), t.end(2, 1)],
      (t: ReturnType<typeof leaderOn>) => [t.part(0), t.facts],
      (t: ReturnType<typeof leaderOn>) => [{ ch: 'sf', op: 'rows-part', rid: 'r1', k: 0, logId: 'other', rowsAt: 900, rows: [] } as ChannelFrame],
    ]) {
      const t = leaderOn()
      await t.side.idle()
      for (const f of frames(t)) t.side.onFrame(f)
      await t.side.idle()
      expect(t.closed).toHaveLength(1)
      expect(t.logs.filter((l) => l.level === 'warn').map((l) => l.data?.why)).toEqual(t.closed)
    }
  })

  it('a part, an end or a facts frame whose link closes while it waits for its turn applies nothing', async () => {
    // The next link loads the stored position and its host replays from it: applied here too, a
    // record would apply twice (tests/core/session-channel/lean-records.test.ts, the cut links).
    for (const frames of [
      (t: ReturnType<typeof leaderOn>) => [t.facts],
      (t: ReturnType<typeof leaderOn>) => [t.part(0)],
      (t: ReturnType<typeof leaderOn>) => [t.end(0, 0)],
    ]) {
      const t = leaderOn()
      await t.side.idle()
      for (const f of frames(t)) t.side.onFrame(f)
      // Its apply started and waits for its turn (nextTurn: two immediates); the link closes then.
      await new Promise((r) => setImmediate(r))
      t.side.onClose()
      await t.side.idle()
      expect(t.store.applied).toEqual([])
      expect(t.store.partCalls + t.store.ends.length).toBe(0)
      expect(t.store.cursor).toEqual({ logId: 'L', seq: 50 })
    }
  })

  it('a whole send moves the position only at its end, and an end with no part stands for a host with no rows', async () => {
    const t = leaderOn()
    await t.side.idle()
    t.side.onFrame(t.part(0))
    t.side.onFrame(t.part(1))
    await t.side.idle()
    expect(t.store.partCalls).toBe(2)
    expect(t.store.cursor).toEqual({ logId: 'L', seq: 50 })
    t.side.onFrame(t.end(2, 2))
    await t.side.idle()
    expect(t.store.ends).toEqual([{ named: ['s0', 's1'], next: { logId: 'L', seq: 399 }, at: 900, gone: [] }])
    const e = leaderOn()
    await e.side.idle()
    e.side.onFrame({ ch: 'sf', op: 'rows-end', rid: 'r0', parts: 0, count: 0, upTo: 399, rowsAt: 900, logId: 'L' })
    await e.side.idle()
    expect(e.closed).toEqual([])
    expect(e.store.ends).toEqual([{ named: [], next: { logId: 'L', seq: 399 }, at: 900, gone: [] }])
  })
})

describe('rows past the cap of a reader that takes only the one frame', () => {
  const CAP = 3 * 1024 * 1024
  // 40 rows of 60 KB: 2.4 MB, past a 3 MB link's 2 MB (its cap less the room a frame keeps).
  const big = () => rowsOf(40, 60_000)

  it('refuses the reader and closes, raises the condition, and refuses that role\'s next links before the hello for the hold', async () => {
    let now = 1_000_000
    const told: Array<RowsOverCap | null> = []
    const { host, ownRowsCalls } = await hostOf(big(), { now: () => now, onRowsCap: (_r, over) => told.push(over) })
    const store = new LeaderStore()
    const c = connect(host, store, { parts: false, link: { peerMaxBytes: CAP, role: 'leader' } })
    await until(() => !c.up)
    expect(c.closes).toEqual(['rows_over_cap'])
    expect(c.wire.find((f) => f.op === 'refuse')).toMatchObject({ why: 'rows_over_cap' })
    expect(opsOf(c.wire)).not.toContain('rows')
    expect(store.frames).toBe(0)
    expect(store.applied).toEqual([])
    expect(told).toEqual([expect.objectContaining({ role: 'leader', rows: 40, capBytes: CAP - 1024 * 1024, holdMs: ROWS_CAP_HOLD_MS })])
    // The next link of a leader, inside the hold: no hello, so an older leader does not start its backoff over.
    const again = connect(host, new LeaderStore(), { parts: false, link: { peerMaxBytes: CAP, role: 'leader' } })
    expect(opsOf(again.wire)).toEqual(['refuse'])
    expect(again.closes).toEqual(['rows_over_cap'])
    expect(ownRowsCalls()).toBe(1)
    // A listener is another role: its link is not held.
    const toListener: ChannelFrame[] = []
    host.attach({ send: (f) => toListener.push(f), close: () => {}, role: 'listener' })
    expect(opsOf(toListener)).toEqual(['hello'])
    // After the hold, the rows are tried again; a leader that reads parts gets them, and the condition clears.
    now += ROWS_CAP_HOLD_MS + 1
    const updated = new LeaderStore()
    connect(host, updated, { link: { peerMaxBytes: CAP, role: 'leader' } })
    await until(() => updated.ends.length === 1)
    expect(updated.rows.size).toBe(40)
    expect(told.at(-1)).toBeNull()
  })

  it('the hold doubles at each refusal', async () => {
    let now = 1_000_000
    const told: Array<RowsOverCap | null> = []
    const { host } = await hostOf(big(), { now: () => now, onRowsCap: (_r, over) => told.push(over) })
    for (let i = 0; i < 3; i++) {
      const c = connect(host, new LeaderStore(), { parts: false, link: { peerMaxBytes: CAP, role: 'leader' } })
      await until(() => !c.up)
      now += (told.at(-1)?.holdMs ?? 0) + 1
    }
    expect(told.map((t) => t?.holdMs)).toEqual([ROWS_CAP_HOLD_MS, 2 * ROWS_CAP_HOLD_MS, 4 * ROWS_CAP_HOLD_MS])
  })

  it('an older leader that dials the host itself (it starts its backoff over at each hello) backs off: one read of the rows, a few dials', async () => {
    const { host, ownRowsCalls } = await hostOf(big())
    let dials = 0
    // The leader side's own dial, over an in-memory socket to the host's channel; the socket takes
    // rows-parts-v1 out of the resume, as an older leader's resume never names it.
    const dial = async (): Promise<ChannelSocket> => {
      dials++
      let up = true
      const held: string[] = []
      let onText: ((t: string) => void) | null = null
      let onGone: (() => void) | null = null
      const toLeader = (t: string) => { if (!up) return; if (onText) setImmediate(() => onText?.(t)); else held.push(t) }
      const down = () => { if (!up) return; up = false; side.onClose(); setImmediate(() => onGone?.()) }
      const side = host.attach({ role: 'leader', peerMaxBytes: CAP, send: (f) => toLeader(JSON.stringify(f)), sendText: toLeader, close: down })
      return {
        kind: 'leader-dialed',
        send: (text) => {
          if (!up) return
          const f = JSON.parse(text) as ChannelFrame
          if (f.op === 'resume') f.reads = (f.reads ?? []).filter((m) => m !== READS_ROWS_PARTS)
          setImmediate(() => { if (up) side.onFrame(f) })
        },
        close: down,
        onMessage: (fn) => { onText = fn; for (const t of held.splice(0)) setImmediate(() => fn(t)) },
        onClose: (fn) => { onGone = fn; if (!up) fn() },
      }
    }
    const leader = createLeaderSide({
      walnutId: async () => 'w1', permit: () => ({ permitNumber: 0, epoch: 1 }), switchNow: async () => () => true,
      openStream: async () => { throw new Error('not here') }, dial,
      applyBatch: async () => ({ written: [], skipped: [] }), ownerOf: () => null, loadCursor: async () => ({ logId: 'old-log', seq: 3 }),
      emit: () => {}, noteLive: () => {}, noteRename: () => {}, noteHostJudged: () => {},
      // 20 ms doubling: without the hold, a dial every 20 ms, each reading every row again.
      backoffMs: (a) => 20 * 2 ** Math.min(a, 10), log: () => {},
    })
    try {
      await leader.noteHost('devbox', { connected: true, judges: true })
      await tick(1_500)
      expect(ownRowsCalls()).toBe(1)
      expect(dials).toBeGreaterThan(1)
      expect(dials).toBeLessThanOrEqual(8)
    } finally {
      leader.stop()
    }
  })
})

describe('rows past the cap: who is held, and what is said', () => {
  const CAP = 3 * 1024 * 1024
  const big = () => rowsOf(40, 60_000)

  it('inside a hold, a leader that said in its dial it reads parts links at once, and one this host dialed is judged at its resume', async () => {
    const now = 1_000_000
    const told: Array<RowsOverCap | null> = []
    const { host } = await hostOf(big(), { now: () => now, onRowsCap: (_r, over) => told.push(over) })
    const old = connect(host, new LeaderStore(), { parts: false, link: { peerMaxBytes: CAP, role: 'leader' } })
    await until(() => !old.up)
    expect(told).toHaveLength(1)
    // Updated, dialing in (leader-links.ts dialOverStream `?reads=`): not held, its rows go in parts.
    const updated = new LeaderStore()
    connect(host, updated, { link: { peerMaxBytes: CAP, role: 'leader', readsAhead: new Set([READS_ROWS_PARTS]) } })
    await until(() => updated.ends.length === 1)
    expect(updated.rows.size).toBe(40)
    expect(told.at(-1)).toBeNull()
  })

  it('a link this host dialed, to a reader of no parts, inside the hold: refused at its resume, before any row is read', async () => {
    const now = 1_000_000
    const { host, ownRowsCalls } = await hostOf(big(), { now: () => now })
    const old = connect(host, new LeaderStore(), { parts: false, link: { peerMaxBytes: CAP, role: 'leader' } })
    await until(() => !old.up)
    expect(ownRowsCalls()).toBe(1)
    const dialed = connect(host, new LeaderStore(), { parts: false, link: { peerMaxBytes: CAP, role: 'leader', dialedHere: true } })
    await until(() => !dialed.up)
    expect(opsOf(dialed.wire)).toEqual(['hello', 'refuse'])
    expect(dialed.closes).toEqual(['rows_over_cap'])
    expect(ownRowsCalls()).toBe(1)
    // One this host dialed that reads parts: its rows go.
    const reads = new LeaderStore()
    connect(host, reads, { link: { peerMaxBytes: CAP, role: 'leader', dialedHere: true } })
    await until(() => reads.ends.length === 1)
  })

  it('one row past the cap is said as that row, and holds a reader of parts too', async () => {
    const now = 1_000_000
    const told: Array<RowsOverCap | null> = []
    const rows = [rowOf('small'), rowOf('huge', { appliedAppendSystemPrompt: 'h'.repeat(2_500_000) } as Partial<SessionRecord>)]
    const { host, ownRowsCalls } = await hostOf(rows, { now: () => now, onRowsCap: (_r, over) => told.push(over) })
    const c = connect(host, new LeaderStore(), { link: { peerMaxBytes: CAP, role: 'leader', readsAhead: new Set([READS_ROWS_PARTS]) } })
    await until(() => !c.up)
    expect(c.closes).toEqual(['row_over_cap'])
    expect(told).toEqual([expect.objectContaining({ role: 'leader', sessionId: 'huge', holdMs: ROWS_CAP_HOLD_MS })])
    const again = connect(host, new LeaderStore(), { link: { peerMaxBytes: CAP, role: 'leader', readsAhead: new Set([READS_ROWS_PARTS]) } })
    expect(opsOf(again.wire)).toEqual(['refuse'])
    expect(again.closes).toEqual(['row_over_cap'])
    expect(ownRowsCalls()).toBe(1)
  })

  it('a hold set by a link that takes less never holds a link that takes the rows (review round 2, S1)', async () => {
    const now = 1_000_000
    const told: Array<RowsOverCap | null> = []
    const { host } = await hostOf(big(), { now: () => now, onRowsCap: (_r, over) => told.push(over) })
    // An older leader: the host's own dial to its door takes 3 MB here, its rows do not pass.
    const dialed = connect(host, new LeaderStore(), { parts: false, link: { peerMaxBytes: CAP, role: 'leader', dialedHere: true } })
    await until(() => !dialed.up)
    expect(dialed.closes).toEqual(['rows_over_cap'])
    // Its own dial to the host takes 100 MiB: the one frame goes, inside the hold.
    const own = new LeaderStore()
    connect(host, own, { parts: false, link: { peerMaxBytes: 100 * 1024 * 1024, role: 'leader' } })
    await until(() => own.frames === 1)
    expect(own.rows.size).toBe(40)
    // That says nothing of a link that takes 3 MB: still held, before its hello, and the item stays.
    const again = connect(host, new LeaderStore(), { parts: false, link: { peerMaxBytes: CAP, role: 'leader' } })
    expect(opsOf(again.wire)).toEqual(['refuse'])
    expect(told.filter((t) => t === null)).toEqual([])
  })

  it('every send that goes clears the condition, with no hold in this process (an item kept from before a restart)', async () => {
    const told: Array<RowsOverCap | null> = []
    const { host } = await hostOf(rowsOf(3, 10), { onRowsCap: (_r, over) => told.push(over) })
    const store = new LeaderStore()
    connect(host, store)
    await until(() => store.ends.length === 1)
    expect(told).toEqual([null])
  })
})

describe('a host\'s next link applies after the link before it stopped (review M1)', () => {
  it('the newer link\'s hello waits for the older link\'s batch under way, and the older starts none after it', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    // What happened, in order: each link's position read, and the older link's batch ending.
    const events: string[] = []
    let batches = 0
    const sockets: Array<{ deliver(f: ChannelFrame): void; sock: ChannelSocket; bound: boolean; sent: string[] }> = []
    const makeSock = (kind: 'leader-dialed' | 'host-dialed') => {
      let onText: ((t: string) => void) | null = null
      const entry = {
        deliver: (f: ChannelFrame) => onText?.(JSON.stringify(f)),
        bound: false,
        sent: [] as string[],
        sock: null as unknown as ChannelSocket,
      }
      entry.sock = { kind, send: (t) => { entry.sent.push(t) }, close: () => {}, onMessage: (fn) => { onText = fn; entry.bound = true }, onClose: () => {} }
      sockets.push(entry)
      return entry
    }
    const leader = createLeaderSide({
      walnutId: async () => 'w1', permit: () => ({ permitNumber: 0, epoch: 1 }), switchNow: async () => () => true,
      openStream: async () => { throw new Error('not here') },
      dial: async () => makeSock('leader-dialed').sock,
      applyBatch: async () => { if (++batches === 1) { await gate; events.push('older batch ended') } return { written: [], skipped: [], taken: 1 } },
      ownerOf: () => null,
      loadCursor: async () => { events.push(`position read (${sockets.length} links)`); return { logId: 'L', seq: 3 } },
      emit: () => {}, noteLive: () => {}, noteRename: () => {}, noteHostJudged: () => {}, backoffMs: () => 10_000, log: () => {},
    })
    const resumed = (e: { sent: string[] }) => e.sent.some((t) => (JSON.parse(t) as ChannelFrame).op === 'resume')
    try {
      await leader.noteHost('devbox', { connected: true, judges: true })
      await until(() => sockets[0]?.bound === true)
      const a = sockets[0]!
      a.deliver({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: 'devbox', logId: 'L', floor: 1, head: 900 })
      await until(() => resumed(a))
      a.deliver({ ch: 'sf', op: 'rows-part', rid: 'r', k: 0, logId: 'L', rowsAt: 800, rows: [rowOf('s0'), rowOf('s1'), rowOf('s2')] })
      await until(() => batches === 1)
      // The host dials in: the older link is replaced while its first batch waits.
      const b = makeSock('host-dialed')
      expect(leader.adopt('devbox', b.sock)).toBe(true)
      b.deliver({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: 'devbox', logId: 'L', floor: 1, head: 900 })
      release()
      await until(() => resumed(b))
      await leader.idle('devbox')
      // The newer link read its position only once the older link's batch ended, and the older
      // link's part stopped there: none of its other rows went.
      expect(events).toEqual(['position read (1 links)', 'older batch ended', 'position read (2 links)'])
      expect(batches).toBe(1)
    } finally {
      leader.stop()
    }
  })

  it('a wait for the link before past its bound is said, and said ended when it ends; the new link waits on all the same', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const waits: Array<number | null> = []
    let batches = 0
    let loads = 0
    const sockets: Array<{ deliver(f: ChannelFrame): void; sock: ChannelSocket; bound: boolean; sent: string[] }> = []
    const makeSock = (kind: 'leader-dialed' | 'host-dialed') => {
      let onText: ((t: string) => void) | null = null
      const entry = { deliver: (f: ChannelFrame) => onText?.(JSON.stringify(f)), bound: false, sent: [] as string[], sock: null as unknown as ChannelSocket }
      entry.sock = { kind, send: (t) => { entry.sent.push(t) }, close: () => {}, onMessage: (fn) => { onText = fn; entry.bound = true }, onClose: () => {} }
      sockets.push(entry)
      return entry
    }
    const leader = createLeaderSide({
      walnutId: async () => 'w1', permit: () => ({ permitNumber: 0, epoch: 1 }), switchNow: async () => () => true,
      openStream: async () => { throw new Error('not here') },
      dial: async () => makeSock('leader-dialed').sock,
      // The older link's first batch hangs until the test lets it go.
      applyBatch: async () => { if (++batches === 1) await gate; return { written: [], skipped: [], taken: 1 } },
      ownerOf: () => null, loadCursor: async () => { loads++; return { logId: 'L', seq: 3 } },
      onLinkWait: (_h, ms) => { waits.push(ms) }, linkWaitSayMs: 1,
      emit: () => {}, noteLive: () => {}, noteRename: () => {}, noteHostJudged: () => {}, backoffMs: () => 10_000, log: () => {},
    })
    const resumed = (e: { sent: string[] }) => e.sent.some((t) => (JSON.parse(t) as ChannelFrame).op === 'resume')
    try {
      await leader.noteHost('devbox', { connected: true, judges: true })
      await until(() => sockets[0]?.bound === true)
      const a = sockets[0]!
      a.deliver({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: 'devbox', logId: 'L', floor: 1, head: 900 })
      await until(() => resumed(a))
      a.deliver({ ch: 'sf', op: 'rows-part', rid: 'r', k: 0, logId: 'L', rowsAt: 800, rows: [rowOf('s0'), rowOf('s1')] })
      await until(() => batches === 1)
      const b = makeSock('host-dialed')
      expect(leader.adopt('devbox', b.sock)).toBe(true)
      b.deliver({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: 'devbox', logId: 'L', floor: 1, head: 900 })
      await until(() => waits.length === 1)
      expect(waits[0]).toBeGreaterThanOrEqual(1)
      // Said, and still waiting: the newer link has read no position.
      expect(loads).toBe(1)
      release()
      await until(() => resumed(b))
      expect(waits).toEqual([waits[0], null])
    } finally {
      leader.stop()
    }
  })
})
