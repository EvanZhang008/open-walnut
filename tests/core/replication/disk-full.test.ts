/**
 * A copy target whose disk takes no new file (2026-12-07: clouddev ran out of inodes,
 * 524,288,000 of 524,288,000 used with 275 GB free). Its host server answered every copy
 * step with the generic `write_failed`, and the Mac logged "copies: round failed" once per
 * kind per round, 32 in an hour, without saying why.
 *
 * Pinned here: the follower names the cause (`507 disk_full`), the leader holds it as one
 * standing state per target (one warn, the Health gauge, one line when it ends), a round
 * skips the target's other kinds, and the class guard: every follower route that answers
 * `write_failed` names a full disk first.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import express from 'express'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-disk-full-test'))

import { log as walnutLog } from '../../../src/logging/index.js'
import { DISK_FULL_ERROR, DISK_FULL_METRIC, DISK_FULL_STATUS, isDiskFullError } from '../../../src/core/replication/disk-full.js'
import {
  _resetRoundOutagesForTesting, noteRoundFailure, noteRoundReached, noteWriteTaken, OUTAGE_RENOTE_MS, targetDiskFull,
} from '../../../src/core/replication/round-outage.js'
import { setGaugeSink } from '../../../src/core/health-monitor/gauges.js'
import { copyKindHeldBy, syncCopyKinds, type CopyKind } from '../../../src/core/replication/kinds/copy-kind.js'
import { _resetReplicaStatusForTesting } from '../../../src/core/replication/replica-status.js'
import { registerFollowerKind } from '../../../src/core/replication/kind-follower.js'
import { createLinkedReplicaRouter } from '../../../src/web/routes/bridge-replica.js'
import { builtinAlarm } from '../../../src/core/health-monitor/alarms.js'

const ROOT = path.resolve(__dirname, '../../..')

function recorder() {
  const lines: Array<{ level: 'warn' | 'info'; message: string; data?: Record<string, unknown> }> = []
  return {
    lines,
    log: {
      warn: (message: string, data?: Record<string, unknown>) => { lines.push({ level: 'warn', message, data }) },
      info: (message: string, data?: Record<string, unknown>) => { lines.push({ level: 'info', message, data }) },
    },
  }
}

const enospc = (): Error => Object.assign(new Error("ENOSPC: no space left on device, open '/home/u/.open-walnut/x.tmp'"), { code: 'ENOSPC' })

describe('isDiskFullError', () => {
  it.each([
    ['an fs ENOSPC', enospc()],
    ['a quota', Object.assign(new Error('write failed'), { code: 'EDQUOT' })],
    ['SQLite', Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' })],
    ['a wrapper that kept the cause', new Error('could not write the copy', { cause: enospc() })],
    ['a wrapper that kept only the words', new Error('rename failed: ENOSPC: no space left on device')],
    ['a plain string', 'No space left on device'],
  ])('%s is a full disk', (_name, err) => {
    expect(isDiskFullError(err)).toBe(true)
  })

  it.each([
    ['a permission error', Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })],
    ['a missing file', Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })],
    ['a bad row', new Error('row 3 has no id')],
    ['an inotify limit (Linux words it ENOSPC)', Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' })],
    ['another code that names a folder called ENOSPC', Object.assign(new Error("EACCES: permission denied, open '/x/ENOSPC/y'"), { code: 'EACCES' })],
    ['nothing', null],
  ])('%s is not', (_name, err) => {
    expect(isDiskFullError(err)).toBe(false)
  })
})

describe('the follower answers 507 disk_full for a step the disk refused', () => {
  let server: HttpServer
  let port = 0
  let fail: unknown = enospc()
  let unregister: () => void = () => {}

  beforeAll(async () => {
    const app = express()
    app.use('/bridge/replica', createLinkedReplicaRouter())
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
    port = (server.address() as { port: number }).port
  })
  afterAll(async () => { unregister(); await new Promise<void>((resolve) => server.close(() => resolve())) })
  beforeEach(async () => {
    // Register after the route's own kinds, so the test kind is in place for each post.
    await post({ op: 'status', kind: 'none' })
    unregister = registerFollowerKind({ kind: 'test-full', schemaVersion: 1, step: () => { throw fail } })
  })
  afterEach(() => { unregister(); vi.restoreAllMocks() })

  async function post(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
    const r = await fetch(`http://127.0.0.1:${port}/bridge/replica`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: await r.json() as Record<string, unknown> }
  }

  it('ENOSPC is a 507 with the word disk_full and the system\'s own words', async () => {
    vi.spyOn(walnutLog.web, 'warn').mockImplementation(() => {})
    fail = enospc()
    const r = await post({ op: 'sync', kind: 'test-full', schemaVersion: 1, entries: [] })
    expect(r.status).toBe(DISK_FULL_STATUS)
    expect(r.body).toMatchObject({ ok: false, error: DISK_FULL_ERROR })
    expect(String(r.body.detail)).toContain('no space left on device')
  })

  it('any other failure stays the 500 write_failed it was', async () => {
    vi.spyOn(walnutLog.web, 'warn').mockImplementation(() => {})
    fail = new Error('row 3 has no id')
    const r = await post({ op: 'sync', kind: 'test-full', schemaVersion: 1, entries: [] })
    expect(r.status).toBe(500)
    expect(r.body).toEqual({ ok: false, error: 'write_failed' })
  })
})

describe('the leader holds a full disk as one standing state per target', () => {
  const gauges: Array<[string, number | null]> = []
  beforeEach(() => { _resetRoundOutagesForTesting(); gauges.length = 0; setGaugeSink((k, v) => { gauges.push([k, v]) }) })
  afterEach(() => setGaugeSink(null))

  it('reads the follower\'s word, a bare 507, and a daemon\'s raw ENOSPC; nothing else', () => {
    expect(targetDiskFull(DISK_FULL_ERROR)).toBe(true)
    expect(targetDiskFull(`replica.put: ${DISK_FULL_ERROR}`)).toBe(true)
    expect(targetDiskFull('HTTP 507')).toBe(true)
    expect(targetDiskFull("ENOSPC: no space left on device, open '/home/u/.open-walnut/x'")).toBe(true)
    expect(targetDiskFull('write_failed')).toBe(false)
    expect(targetDiskFull('HTTP 502')).toBe(false)
  })

  it('one warn however many rounds and kinds, the gauge on, again hourly, and one line when a write is taken', () => {
    const { lines, log } = recorder()
    for (let i = 0; i < 300; i++) {
      // Each round's reads still answer (a status step works on a full disk): the state stands.
      noteRoundReached(log, 'copies', 'host:clouddev')
      expect(noteRoundFailure(log, 'copies', 'host:clouddev', DISK_FULL_ERROR, { kind: i % 2 ? 'routines' : 'sessions' }, { now: 1_000 + i })).toBe(true)
    }
    expect(lines).toEqual([{ level: 'warn', message: "copies: a target's disk takes no new file, its rounds wait until it has room", data: { target: 'host:clouddev', kind: 'sessions', error: DISK_FULL_ERROR } }])
    expect(gauges).toEqual([[`${DISK_FULL_METRIC}{target=host:clouddev}`, 1]])

    noteRoundFailure(log, 'copies', 'host:clouddev', DISK_FULL_ERROR, {}, { now: 1_000 + OUTAGE_RENOTE_MS })
    expect(lines.map((l) => [l.level, l.message])).toEqual([
      ['warn', "copies: a target's disk takes no new file, its rounds wait until it has room"],
      ['warn', "copies: a target's disk still takes no new file"],
    ])

    noteWriteTaken(log, 'copies', 'host:clouddev', { now: 61_000 })
    expect(lines[2]).toMatchObject({ level: 'info', message: "copies: a target's disk takes files again", data: { target: 'host:clouddev', waitedS: 60 } })
    expect(gauges.at(-1)).toEqual([`${DISK_FULL_METRIC}{target=host:clouddev}`, 0])
  })

  it('the disk is the target\'s: another round\'s write ends it, and two rounds meeting it warn once', () => {
    const { lines, log } = recorder()
    noteRoundFailure(log, 'copies', 'host:a', DISK_FULL_ERROR)
    noteRoundFailure(log, 'task replica', 'host:a', DISK_FULL_ERROR)
    expect(lines.filter((l) => l.level === 'warn')).toHaveLength(1)
    noteWriteTaken(log, 'search replica', 'host:a')
    expect(gauges.at(-1)).toEqual([`${DISK_FULL_METRIC}{target=host:a}`, 0])
    noteWriteTaken(log, 'copies', 'host:a')
    expect(lines).toHaveLength(2)
  })

  it('after a restart, the first write taken reports 0, so an alarm from before clears', () => {
    const { lines, log } = recorder()
    noteWriteTaken(log, 'copies', 'host:c')
    expect(gauges).toEqual([[`${DISK_FULL_METRIC}{target=host:c}`, 0]])
    noteWriteTaken(log, 'copies', 'host:c')
    expect(gauges).toHaveLength(1)
    expect(lines).toEqual([])
  })

  it('the Health alarm reads the gauge, opens a fix task, and a target no round met reads OK', () => {
    const def = builtinAlarm('replica.disk_full')
    expect(def).toMatchObject({ metric: `${DISK_FULL_METRIC}{target=*}`, kind: 'gauge', comparison: '>=', threshold: 1, missing: 'notBreaching' })
    expect(def?.action.then).toBe('fix-task')
  })
})

describe('syncCopyKinds against a host whose disk is full (the 2026-12-07 spike)', () => {
  beforeEach(() => { _resetRoundOutagesForTesting(); _resetReplicaStatusForTesting(); setGaugeSink(() => {}) })
  afterEach(() => { vi.restoreAllMocks(); setGaugeSink(null) })

  const kindOf = (name: string): CopyKind<{ id: string }> => ({
    kind: name, schemaVersion: 1, key: (r) => r.id, hash: (r) => r.id,
    rows: async () => [{ id: `${name}-1` }], ordered: false, digest: false, choice: 'sessions', watch: () => () => {},
  })
  const full507 = { ok: false as const, outcome: 'failed' as const, status: 507, error: DISK_FULL_ERROR, body: { ok: false, error: DISK_FULL_ERROR } }

  it('reads answer, writes do not: one warn in all, and every kind is taken once it has room', async () => {
    const warn = vi.spyOn(walnutLog.session, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(walnutLog.session, 'info').mockImplementation(() => {})
    let full = true
    const posts: string[] = []
    const target = {
      id: 'host:t', kind: 'host' as const, label: 't', program: () => 'replica', available: async () => true,
      post: async (payload: Record<string, unknown>) => {
        posts.push(`${String(payload.op)}:${String(payload.kind)}`)
        // The manifest step answers (it reads); the put that stores the rows is refused.
        if (payload.op === 'sync') return { ok: true as const, reply: { ok: true, need: [`${String(payload.kind)}-1`] } }
        return full ? full507 : { ok: true as const, reply: { ok: true, stored: 1 } }
      },
    }
    const kinds = [kindOf('sessions'), kindOf('routines'), kindOf('boards')]
    for (let round = 0; round < 20; round++) await syncCopyKinds(kinds, { targets: () => [target] })
    expect(posts.filter((p) => p.startsWith('put:'))).toHaveLength(20) // one write tried per round
    expect(warn.mock.calls.map(([m]) => m)).toEqual(["copies: a target's disk takes no new file, its rounds wait until it has room"])
    expect(info.mock.calls.filter(([m]) => m === "copies: a target's disk takes files again")).toHaveLength(0)

    full = false
    const results = await syncCopyKinds(kinds, { targets: () => [target] })
    expect(results.map((r) => r.action)).toEqual(['synced', 'synced', 'synced'])
    for (const k of kinds) expect(copyKindHeldBy('host:t', k.kind)).toBe(true)
    expect(info.mock.calls.filter(([m]) => m === "copies: a target's disk takes files again")).toHaveLength(1)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('a kind the user turned off is still purged while the disk is full: a purge frees files', async () => {
    vi.spyOn(walnutLog.session, 'warn').mockImplementation(() => {})
    vi.spyOn(walnutLog.session, 'info').mockImplementation(() => {})
    const ops: string[] = []
    const target = {
      id: 'host:t', kind: 'host' as const, label: 't', program: () => 'replica', available: async () => true,
      copies: async () => ({ inbox: false }),
      post: async (payload: Record<string, unknown>) => {
        ops.push(`${String(payload.op)}:${String(payload.kind)}`)
        return payload.op === 'purge' ? { ok: true as const, reply: { ok: true, removed: 40 } } : full507
      },
    }
    const off: CopyKind<{ id: string }> = { ...kindOf('inbox'), choice: 'inbox' as CopyKind<{ id: string }>['choice'] }
    const results = await syncCopyKinds([kindOf('sessions'), off], { targets: () => [target] })
    expect(ops).toContain('purge:inbox')
    expect(results.find((r) => r.kind === 'inbox')).toMatchObject({ removed: 40 })
  })
})

/**
 * The class guard: a follower route that answers the generic `write_failed` must name a
 * full disk first, or the next route a new kind of copy adds brings the spike back.
 */
describe('every follower route that answers write_failed names a full disk first', () => {
  it('each such route reads isDiskFullError', () => {
    const dir = path.join(ROOT, 'src/web/routes')
    const answering = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))
      .map((f) => ({ rel: `src/web/routes/${f}`, src: fs.readFileSync(path.join(dir, f), 'utf8') }))
      .filter((f) => /json\(\{[^}]*error: 'write_failed'/.test(f.src))
    expect(answering.map((f) => f.rel).sort()).toEqual(expect.arrayContaining(['src/web/routes/bridge-ingest.ts', 'src/web/routes/bridge-replica.ts']))
    const missing = answering.filter((f) => !f.src.includes('isDiskFullError(')).map((f) => f.rel)
    expect(missing, 'answer DISK_FULL_ERROR (src/core/replication/disk-full.ts) when isDiskFullError(err)').toEqual([])
  })
})

/**
 * The leader's half of the class: a round driver that reports failures through
 * noteRoundFailure must say when a write was taken (noteWriteTaken), or a disk-full state
 * it met stands for the life of the process and its alarm never clears.
 */
describe('every round driver that reports failures ends a disk-full state on a taken write', () => {
  it('each file calling noteRoundFailure also calls noteWriteTaken', () => {
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) files.push(p)
      }
    }
    walk(path.join(ROOT, 'src'))
    const drivers = files.map((p) => ({ rel: path.relative(ROOT, p), src: fs.readFileSync(p, 'utf8') }))
      .filter((f) => f.rel !== 'src/core/replication/round-outage.ts' && /\bnoteRoundFailure\(/.test(f.src))
    expect(drivers.length).toBeGreaterThanOrEqual(6)
    // A step whose target stores nothing takes no write, so a disk-full state is not its to end.
    const STORES_NOTHING = ['src/core/replication/search-embed-leader.ts'] // it answers vectors (search-embed-follower.ts), the leader keeps them
    const missing = drivers.filter((f) => !/\bnoteWriteTaken\(/.test(f.src)).map((f) => f.rel).filter((f) => !STORES_NOTHING.includes(f))
    expect(STORES_NOTHING.filter((f) => !drivers.some((d) => d.rel === f && !/\bnoteWriteTaken\(/.test(d.src))), 'gone, or it stores now: drop it').toEqual([])
    expect(missing, 'call noteWriteTaken(log, scope, target) when the target stores a write').toEqual([])
  })
})
