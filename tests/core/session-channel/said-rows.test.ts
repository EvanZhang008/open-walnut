/**
 * A host's start sends only the own rows its leader does not have (src/core/session-channel/said-rows.ts).
 *
 * 2026-12-22, clouddev: each start of its Walnut server said all 1,270 own rows whole again, 51 MB,
 * and the Mac took 20 to 58 s to catch up, about 15 times a day; a session started meanwhile showed
 * up 52 s late. Here: a real FactLog and SaidRows in a directory of their own and the real emitter,
 * stopped and made again over the same files as a restart does; `killed` leaves out what a clean stop
 * writes down.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventBus } from '../../../src/core/event-bus.js'
import { FactLog, type FactRecord } from '../../../src/core/session-channel/fact-log.js'
import { createHostEmitter, type HostEmitter } from '../../../src/core/session-channel/host-emitter.js'
import { rowDigest, SaidRows } from '../../../src/core/session-channel/said-rows.js'
import { LEADER_SESSION_FIELDS } from '../../../src/core/sessions/session-row-owner.js'
import type { SessionRecord } from '../../../src/core/types.js'

const HOST = 'marina-box'
const sidOf = (n: number): string => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`
const A = sidOf(1)
const B = sidOf(2)

let dir = ''
/** The host's store: what a start reads. */
let store = new Map<string, SessionRecord>()
let log: FactLog
let bus: EventBus
let emitter: HostEmitter
let rowFn: ((row: SessionRecord) => void) | null = null
let clock = 1_000

function row(sid: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: sid, taskId: `task-${sid.slice(0, 8)}`, project: 'Marina', process_status: 'stopped', mode: 'default',
    startedAt: '2026-11-22T00:00:00.000Z', lastActiveAt: '2026-11-22T00:00:00.000Z', last_status_change: '2026-11-22T00:00:00.000Z',
    messageCount: 1, host: HOST, judge: 'host', ...over,
  } as SessionRecord
}
/** A write of an own row: the store, then the row hook. */
function write(sid: string, over: Partial<SessionRecord>): void {
  const next = { ...store.get(sid) ?? row(sid), ...over } as SessionRecord
  store.set(sid, next)
  rowFn?.(next)
}
async function up(healRows = 0): Promise<FactRecord[]> {
  log = await FactLog.open({ dir, walnutId: 'w1', flushMs: 1, durable: false })
  const from = log.head
  const said = await SaidRows.open({ dir, walnutId: 'w1', logId: log.logId, head: log.head, now: () => clock, healRows })
  bus = new EventBus()
  emitter = createHostEmitter({
    log, channel: null, hostKey: HOST, ownRows: async () => [...store.values()].map((r) => structuredClone(r)),
    bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {}, said,
  })
  await emitter.start()
  await log.flush()
  return log.read(from)
}
async function down(killed = false): Promise<void> {
  emitter.stop()
  if (!killed) await emitter.saveSaid()
  await log.close()
}
const whole = (recs: FactRecord[]): string[] => recs.filter((r) => r.name === 'row').map((r) => r.sid)

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'said-rows-'))
  store = new Map()
  clock = 1_000
})
afterEach(async () => {
  emitter?.stop()
  await log?.close()
  await fsp.rm(dir, { recursive: true, force: true })
})

describe('a start sends only the own rows the leader does not have', () => {
  it('the first start sends every row; a restart sends none of those that did not change, whatever their number and size', async () => {
    const prompt = 'p'.repeat(20_000)
    for (let i = 1; i <= 200; i++) store.set(sidOf(i), row(sidOf(i), { appendSystemPrompt: prompt } as Partial<SessionRecord>))
    expect(whole(await up())).toHaveLength(200)
    await down()
    expect(await up()).toEqual([])
    // Each stays this host's own: its next write is a patch, never a session born again.
    const from = log.head
    write(A, { messageCount: 2 })
    await log.flush()
    expect((await log.read(from)).map((r) => [r.sid, r.data])).toEqual([[A, { patch: { messageCount: 2 } }]])
  })

  it('a row changed while the host was down, or in a boot step before the start, goes whole', async () => {
    store.set(A, row(A)); store.set(B, row(B))
    await up(); await down()
    store.set(B, row(B, { process_status: 'error' }))
    const recs = await up()
    expect(whole(recs)).toEqual([B])
    expect(recs[0].data).toMatchObject({ resync: true, patch: { process_status: 'error' } })
  })

  it('a killed process: a session that moved since the last save goes whole, one that did not stays out', async () => {
    store.set(A, row(A)); store.set(B, row(B))
    await up(); await emitter.saveSaid()
    write(A, { messageCount: 7 })
    await log.flush(); await down(true)
    expect(whole(await up())).toEqual([A])
  })

  it('a row that changed and changed back after the save goes whole: the leader has the state between', async () => {
    store.set(A, row(A))
    await up(); await emitter.saveSaid()
    write(A, { process_status: 'error' })
    await log.flush(); await down(true)
    // The store is back at the state the file has a digest of.
    store.set(A, row(A))
    expect(whole(await up())).toEqual([A])
  })

  it('facts of a session since its row do not send the row again once they are written down', async () => {
    store.set(A, row(A))
    await up()
    bus.emit('session:result', { sessionId: A, result: 'done' }, ['x'])
    await down()
    expect(await up()).toEqual([])
  })

  it('every row goes when the file is missing, unreadable, or of another log', async () => {
    store.set(A, row(A)); store.set(B, row(B))
    await up(); await down()
    const file = SaidRows.fileOf(dir, 'w1')
    const text = await fsp.readFile(file, 'utf8')
    for (const bad of [null, text.slice(0, text.length / 2), text.replace(/"logId":"[^"]*"/, '"logId":"other"')]) {
      if (bad === null) await fsp.rm(file)
      else await fsp.writeFile(file, bad)
      expect(whole(await up()).sort()).toEqual([A, B])
      await down()
    }
  })

  it('every row goes when the log lost its end: its counts are kept beside it and still match', async () => {
    store.set(A, row(A)); store.set(B, row(B))
    await up(); await down()
    await fsp.writeFile(path.join(dir, 'facts-w1.ndjson'), '')
    expect(whole(await up()).sort()).toEqual([A, B])
  })

  it('what only the leader writes on its row (a turn\'s end, a recap) does not send the row again', async () => {
    store.set(A, row(A))
    await up(); await down()
    store.set(A, row(A, Object.fromEntries(LEADER_SESSION_FIELDS.map((k) => [k, 'written by the leader'])) as Partial<SessionRecord>))
    expect(await up()).toEqual([])
  })

  it('a row written while a save goes on is not taken as said', async () => {
    store.set(A, row(A)); store.set(B, row(B))
    await up()
    const flush = log.flush.bind(log)
    log.flush = async () => { log.flush = flush; write(A, { messageCount: 9 }); await flush() }
    await emitter.saveSaid()
    await down(true)
    expect(whole(await up())).toEqual([A])
  })

  it('the file is written only once the records it counts are durable', async () => {
    store.set(A, row(A))
    await up(); await emitter.saveSaid()
    const file = SaidRows.fileOf(dir, 'w1')
    const before = await fsp.readFile(file, 'utf8')
    const flush = log.flush.bind(log)
    log.flush = async () => { throw new Error('disk full') }
    write(A, { messageCount: 3 })
    await emitter.saveSaid()
    expect(await fsp.readFile(file, 'utf8')).toBe(before)
    log.flush = flush
    await emitter.saveSaid()
    expect(await fsp.readFile(file, 'utf8')).not.toBe(before)
  })

  it('a renamed session is known under its new id, a dropped or handed back one no longer', async () => {
    store.set(A, row(A)); store.set(B, row(B))
    await up()
    const C = sidOf(3)
    emitter.expectRename(A, C)
    store.delete(A)
    write(C, row(C, { taskId: 'task-00000001' }))
    emitter.noteDrop([B])
    store.delete(B)
    await down()
    expect(await up()).toEqual([])
    // Its row comes back (handed to this host again): the leader does not have it from here.
    await down()
    store.set(B, row(B))
    expect(whole(await up())).toEqual([B])
  })

  it('each start still sends a few unchanged rows, the ones that went whole longest ago, so a loss nobody noticed heals', async () => {
    for (let i = 1; i <= 5; i++) store.set(sidOf(i), row(sidOf(i)))
    await up(); await down()
    const seen: string[] = []
    for (let n = 0; n < 3; n++) { clock += 1_000; const sent = whole(await up(2)); expect(sent).toHaveLength(2); seen.push(...sent); await down() }
    expect(new Set(seen).size).toBe(5)
  })

  it('sessions that went while the process was dying take none of those places', async () => {
    for (let i = 1; i <= 5; i++) store.set(sidOf(i), row(sidOf(i)))
    await up(); await down()
    store.delete(sidOf(1)); store.delete(sidOf(2))
    expect(whole(await up(2))).toHaveLength(2)
  })
})

it('the digest does not depend on the order of the fields, and names every field the leader takes from here', () => {
  const a = row(A, { errorMessage: 'x', title: 'one' } as Partial<SessionRecord>)
  const b = Object.fromEntries(Object.entries(a).reverse()) as unknown as SessionRecord
  expect(rowDigest(b)).toBe(rowDigest(a))
  expect(rowDigest({ ...a, errorMessage: 'y' } as SessionRecord)).not.toBe(rowDigest(a))
  expect(rowDigest({ ...a, errorMessage: undefined } as unknown as SessionRecord)).not.toBe(rowDigest(a))
  // The title is the leader's own field.
  expect(rowDigest({ ...a, title: 'two' } as SessionRecord)).toBe(rowDigest(a))
})
