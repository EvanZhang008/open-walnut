/**
 * The rules of lean records (src/core/session-channel/lean-records.ts), end against end without a link:
 *   - the token: it signs every rule both ends must agree on (the kinds, the block, its version, the
 *     limits, the ledger rows' own rules), so a change to any of them changes it, and a host leans
 *     only to a leader whose token is its own;
 *   - the class: every whole-snapshot record kind is leaned, any large field of one;
 *   - the limits: past the ledger LRU (100 sessions) and the field-set LRU (500), both ends still
 *     evict alike, so nothing fails to rebuild;
 *   - strictness: a block the leader does not handle (another version, a kind it does not lean) is
 *     a failure, never passed on; a record's own field named like the block crosses unharmed;
 *   - sharing: rebuilt records share frozen fields and rows, and the leader's readers of them
 *     (factAsLeaderSays, withLeaderSubagentRows, the host session's live state) only read them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

/** The Walnut subagents this leader runs, per parent session (subagents/registry.ts lightSubagentRows). */
const lightRows = vi.hoisted(() => new Map<string, Array<{ taskId: string; taskType: string; status: string }>>())
vi.mock('../../../src/core/subagents/registry.js', () => ({ lightSubagentRows: (sid: string) => lightRows.get(sid) ?? [] }))

import type { FactRecord } from '../../../src/core/session-channel/fact-log.js'
import {
  LEAN_OFF_MS, LEAN_RECORD_NAMES, LEAN_RECORD_RULES, LeanRecordRebuild, LeanRecordShaper, READS_LEAN_RECORDS, hostLean, leaderLean, leanRecordsToken,
  noteLeanRebuildFailed, type LeanRecordRules,
} from '../../../src/core/session-channel/lean-records.js'
import { SNAPSHOT_FACTS } from '../../../src/core/session-channel/event-classes.js'
import { factAsLeaderSays } from '../../../src/core/session-channel/fact-keys.js'
import { LEAN_FIELD_MIN_BYTES, LEAN_SIGNATURE } from '../../../src/lib/ws-lean-protocol.js'
import { LeanFrameCache } from '../../../src/lib/ws-lean-cache.js'
import { _resetRemoteJudgedSessionsForTesting, noteLiveState, remoteJudgedSession, withLeaderSubagentRows } from '../../../src/providers/remote-judged-session.js'

afterEach(() => { _resetRemoteJudgedSessionsForTesting(); lightRows.clear() })

let seq = 0
const rec = (name: string, sid: string, data: unknown): FactRecord => ({ v: 2, seq: ++seq, opId: `sf-l-${seq}`, rev: 1, at: 1, kind: 'session-fact', sid, sseq: seq, name, data })
/** One frame host to leader, as production carries it (JSON text). */
/** One frame's text host to leader, as production carries it (JSON). */
const wire = (shaper: LeanRecordShaper, recs: FactRecord[]): string => JSON.stringify(shaper.frame(recs))
const arrive = (rebuild: LeanRecordRebuild, text: string) => { const f = JSON.parse(text) as { lean: number; recs: FactRecord[] }; return rebuild.frame(f.lean, f.recs) }
const cross = (shaper: LeanRecordShaper, rebuild: LeanRecordRebuild, recs: FactRecord[]) => arrive(rebuild, wire(shaper, recs))
/** `v` and everything in it made read-only (a test's own check that a reader never edits in place). */
function deepFreeze<T>(v: T): T {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return v
  Object.freeze(v)
  for (const x of Object.values(v as object)) deepFreeze(x)
  return v
}
const big = 'x'.repeat(4096)

function rng(seed: number) {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}

describe('the token signs every rule both ends must agree on', () => {
  it('this build\'s rules and token, pinned: a change to a rule changes the token with it (the next test), so update both pins', () => {
    expect(LEAN_RECORD_RULES).toEqual({
      names: ['live', 'session:background-tasks', 'session:model-catalog', 'session:team-info', 'session:turn-speed'],
      fieldsVersion: 1, block: 'leanFields', minFieldBytes: LEAN_FIELD_MIN_BYTES, maxFieldSets: 500, ledger: LEAN_SIGNATURE,
    })
    // `live` and every snapshot fact, and nothing else.
    expect([...LEAN_RECORD_NAMES].sort()).toEqual(['live', ...SNAPSHOT_FACTS].sort())
    expect(READS_LEAN_RECORDS).toBe(leanRecordsToken(LEAN_RECORD_RULES))
    expect(READS_LEAN_RECORDS).toBe('lean-records-1-MdfNlp4T5nys-Yg6')
  })

  it('a change to any one rule changes the token; the kinds\' order does not', () => {
    const r = LEAN_RECORD_RULES
    const variants: Record<keyof LeanRecordRules, LeanRecordRules[]> = {
      names: [{ ...r, names: [...r.names, 'session:future-snapshot'] }, { ...r, names: r.names.filter((n) => n !== 'session:turn-speed') }],
      fieldsVersion: [{ ...r, fieldsVersion: r.fieldsVersion + 1 }],
      block: [{ ...r, block: 'leanFields2' }],
      minFieldBytes: [{ ...r, minFieldBytes: r.minFieldBytes + 1 }],
      maxFieldSets: [{ ...r, maxFieldSets: r.maxFieldSets + 1 }],
      ledger: [{ ...r, ledger: `${r.ledger}x` }],
    }
    // Every key of the rules is varied here (a rule added later is signed by leanRecordsToken as is; add its variant).
    expect(Object.keys(variants).sort()).toEqual(Object.keys(r).sort())
    for (const list of Object.values(variants)) for (const v of list) expect(leanRecordsToken(v)).not.toBe(READS_LEAN_RECORDS)
    expect(leanRecordsToken({ ...r, names: [...r.names].reverse() })).toBe(READS_LEAN_RECORDS)
  })

  it('a host leans only to a leader whose token is exactly its own', () => {
    const leader = leaderLean('rules-host')
    expect(leader.reads).toEqual([READS_LEAN_RECORDS])
    expect(hostLean(new Set(leader.reads))).toBeInstanceOf(LeanRecordShaper)
    // A host leaner than the leader (one more kind, another block version): it sends whole records.
    expect(hostLean(new Set(leader.reads), { ...LEAN_RECORD_RULES, names: [...LEAN_RECORD_RULES.names, 'session:future-snapshot'] })).toBeNull()
    expect(hostLean(new Set(leader.reads), { ...LEAN_RECORD_RULES, fieldsVersion: 2 })).toBeNull()
    expect(hostLean(new Set(['lean-records-v1']))).toBeNull()
  })

  it('each end leans by the rules it was given: a kind not in them rides whole', () => {
    const rules = { ...LEAN_RECORD_RULES, names: LEAN_RECORD_RULES.names.filter((n) => n !== 'session:team-info') }
    const shaper = new LeanRecordShaper(rules)
    const data = { sessionId: 's1', members: big }
    shaper.frame([rec('session:team-info', 's1', data)])
    expect(shaper.frame([rec('session:team-info', 's1', data)]).recs[0]!.data).toBe(data)
  })
})

describe('the class: every whole-snapshot record kind is leaned, any large field of it', () => {
  it('a large field, one added later too, rides once while it does not change; a small one always rides; each rebuilds whole', () => {
    const shaper = new LeanRecordShaper()
    const rebuild = new LeanRecordRebuild()
    const sends: Array<[string, unknown]> = [
      ...[...SNAPSHOT_FACTS].filter((n) => n !== 'session:background-tasks').flatMap((n): Array<[string, unknown]> => [[n, { sessionId: 's1', members: big, n: 1 }], [n, { sessionId: 's1', members: big, n: 2 }]]),
      ['live', { state: { turnGen: 1, futureField: { list: big }, consumedOffset: 1 } }],
      ['live', { state: { turnGen: 1, futureField: { list: big }, consumedOffset: 2 } }],
      ['live', { state: { turnGen: 2, futureField: { list: big + 'y' }, consumedOffset: 3 } }],
    ]
    const sizes: number[] = []
    for (const [name, data] of sends) {
      const text = wire(shaper, [rec(name, 's1', data)])
      sizes.push(text.length)
      expect(arrive(rebuild, text)?.[0]?.data).toEqual(data)
    }
    for (let i = 0; i + 1 < sizes.length - 3; i += 2) expect(sizes[i + 1]!).toBeLessThan(1024)
    expect(sizes.at(-2)!).toBeLessThan(1024)
    expect(sizes.at(-1)!).toBeGreaterThan(4096)
  })
})

describe('the limits: past both LRUs the two ends still evict alike', () => {
  it('300 sessions (over 100 ledgers, over 500 field sets), 4,000 updates in a moving window: every record rebuilds exactly', () => {
    const r = rng(17)
    const shaper = new LeanRecordShaper()
    const rebuild = new LeanRecordRebuild()
    const sids = Array.from({ length: 300 }, (_, i) => `sess-${String(i).padStart(4, '0')}`)
    const rows = new Map(sids.map((sid) => [sid, Array.from({ length: 4 }, (_, i) => ({ taskId: `${sid}-t${i}`, status: 'running', toolUses: 0, summary: `row ${i} of ${sid}` }))]))
    const commands = { names: Array.from({ length: 60 }, (_, i) => `skill-${i}`) }
    let lean = 0
    for (let k = 0; k < 4000; k++) {
      // Mostly near the window's end (hits), sometimes anywhere (evicted sets come back).
      const at = r() < 0.7 ? (Math.floor(k / 10) + Math.floor(r() * 120)) % sids.length : Math.floor(r() * sids.length)
      const sid = sids[at]!
      const own = rows.get(sid)!
      own[Math.floor(r() * own.length)]!.toolUses += 1
      const ledger = { sessionId: sid, inFlight: 1, tasks: own.map((t) => ({ ...t })), scriptSource: `// ${sid} ${big.slice(0, 600)}` }
      const recs = [
        rec('session:background-tasks', sid, ledger),
        rec('live', sid, { state: { turnGen: 1, cliSlashCommands: commands, backgroundTasks: ledger, consumedOffset: k } }),
        rec('session:team-info', sid, { sessionId: sid, members: `${sid} ${big.slice(0, 700)}` }),
      ]
      const text = wire(shaper, recs)
      if (text.includes('"omit":["')) lean++
      const back = arrive(rebuild, text)
      expect(back, `update ${k}`).not.toBeNull()
      expect(JSON.stringify(back)).toBe(JSON.stringify(recs))
    }
    // The run did lean (it is not passing on whole records alone).
    expect(lean).toBeGreaterThan(1000)
  })
})

describe('strictness and the block\'s own name', () => {
  it('a block the leader does not handle is a failure: another version, a kind it does not lean, an omitted field it never got', () => {
    const fresh = () => new LeanRecordRebuild()
    expect(fresh().frame(1, [rec('session:team-info', 's1', { sessionId: 's1', members: 'm', leanFields: { v: 2, omit: [], keep: ['members'] } })])).toBeNull()
    expect(fresh().frame(1, [rec('session:result', 's1', { sessionId: 's1', text: null, leanFields: { v: 1, omit: ['text'], keep: [] } })])).toBeNull()
    expect(fresh().frame(1, [rec('session:result', 's1', { sessionId: 's1', text: 'a', leanFields: { v: 1, omit: [], keep: ['text'] } })])).toBeNull()
    expect(fresh().frame(1, [rec('live', 's1', { state: { members: null, leanFields: { v: 1, omit: ['members'], keep: [] } } })])).toBeNull()
    expect(fresh().frame(1, [rec('live', 's1', { state: { leanFields: 'not a block' } })])).toBeNull()
  })

  it('a lean frame out of turn is a failure: team-info A, then B lost on a link that stays open, then B again never rebuilds as A', () => {
    const shaper = new LeanRecordShaper()
    const rebuild = new LeanRecordRebuild()
    const team = (v: string) => rec('session:team-info', 's1', { sessionId: 's1', members: v.repeat(2048) })
    expect((arrive(rebuild, wire(shaper, [team('A')]))![0]!.data as { members: string }).members[0]).toBe('A')
    wire(shaper, [team('B')]) // lost: it never parsed on the leader
    const third = wire(shaper, [team('B')])
    // The host left B out (it sent it); without the frame's number the leader would put A back.
    expect(third).toContain('"omit":["members"]')
    expect(arrive(rebuild, third)).toBeNull()
    // A first frame numbered past the link's next is refused too.
    expect(new LeanRecordRebuild().frame(2, [team('C')])).toBeNull()
  })

  it('a drop of a session forgets it on both ends alike: its next record rides whole and rebuilds', () => {
    const shaper = new LeanRecordShaper()
    const rebuild = new LeanRecordRebuild()
    const ledger = { sessionId: 's1', inFlight: 1, tasks: [{ taskId: 't1', status: 'running' }], scriptSource: big }
    const recs = () => [rec('session:team-info', 's1', { sessionId: 's1', members: big }), rec('session:background-tasks', 's1', ledger), rec('live', 's1', { state: { cliSlashCommands: { names: [big] }, backgroundTasks: ledger } })]
    expect(cross(shaper, rebuild, recs())).not.toBeNull()
    const dropText = wire(shaper, [rec('drop', 's1', {})])
    expect(arrive(rebuild, dropText)).not.toBeNull()
    const next = recs()
    const again = wire(shaper, next)
    expect(again).not.toContain('"omit":["')
    expect(JSON.stringify(arrive(rebuild, again))).toBe(JSON.stringify(next))
  })

  it('a host\'s failed lean records are off for an hour, said once, then asked for again', () => {
    const logs: string[] = []
    const log = (msg: string) => { logs.push(msg) }
    noteLeanRebuildFailed('expiry-host', log, 1_000)
    noteLeanRebuildFailed('expiry-host', log, 2_000)
    expect(logs).toHaveLength(1)
    expect(leaderLean('expiry-host', LEAN_RECORD_RULES, 1_000 + LEAN_OFF_MS - 1)).toEqual({ reads: [], rebuild: null })
    const back = leaderLean('expiry-host', LEAN_RECORD_RULES, 1_000 + LEAN_OFF_MS)
    expect(back.reads).toEqual([READS_LEAN_RECORDS])
    noteLeanRebuildFailed('expiry-host', log, 1_000 + LEAN_OFF_MS + 5)
    expect(logs).toHaveLength(2)
  })

  it('a record\'s own field named like the block crosses unharmed, its place kept, in a leaned kind and in any other', () => {
    const shaper = new LeanRecordShaper()
    const rebuild = new LeanRecordRebuild()
    const sends = [
      rec('session:team-info', 's1', { sessionId: 's1', leanFields: { v: 1, omit: ['members'], keep: [] }, members: big }),
      rec('session:team-info', 's1', { sessionId: 's1', leanFields: 'small', members: big }),
      rec('live', 's1', { state: { leanFields: null, turnGen: 1 } }),
      rec('session:result', 's1', { sessionId: 's1', leanFields: { v: 1, omit: ['text'], keep: [] }, text: 'done' }),
      rec('session:result', 's1', { sessionId: 's1', text: 'plain' }),
    ]
    for (const r of sends) expect(JSON.stringify(cross(shaper, rebuild, [r]))).toBe(JSON.stringify([r]))
  })
})

describe('sharing: rebuilt records share kept fields and rows, and the leader\'s readers only read them', () => {
  it('nothing is frozen in production; on deep-frozen rebuilt records the leader\'s apply path reads without a throw', () => {
    const shaper = new LeanRecordShaper()
    const rebuild = new LeanRecordRebuild()
    const sid = 'frozen-1'
    lightRows.set(sid, [{ taskId: 'light-1', taskType: 'walnut_subagent', status: 'running' }])
    const ledger = (n: number) => ({ sessionId: sid, taskId: 'task-a', inFlight: 1, foregroundActive: false, tasks: [{ taskId: 'bg-1', status: 'running', toolUses: n }, { taskId: 'bg-2', status: 'running', toolUses: 0 }], phases: [], agents: [], scriptSource: big })
    const live = (n: number) => rec('live', sid, { state: { processStatus: 'running', inTurn: true, cliSlashCommands: { names: [big] }, pendingPermissionRequests: [{ id: 'p1', text: big }], backgroundTasks: ledger(n), outliving: ['background'], consumedOffset: n } })
    const team = () => rec('session:team-info', sid, { sessionId: sid, taskId: 'task-a', members: [{ name: big }] })
    // The second round leaves out what the first carried: it reads the leader's kept, frozen values.
    cross(shaper, rebuild, [rec('session:background-tasks', sid, ledger(0)), live(0), team()])
    const back = cross(shaper, rebuild, [rec('session:background-tasks', sid, ledger(1)), live(1), team()])!
    expect(back).not.toBeNull()
    const [bg, lv, tm] = back as [FactRecord, FactRecord, FactRecord]
    const state = (lv.data as { state: Record<string, unknown> }).state
    const bgData = bg.data as { tasks: Array<Record<string, unknown>> }
    // Production freezes nothing (a frozen big array but a mutable small one would be a trap); the
    // read-only contract is the type's (channel.ts AppliedFact). Here every rebuilt record is
    // frozen whole, the values the leader keeps and shares included, so an in-place edit throws.
    expect(Object.isFrozen((state.cliSlashCommands as { names: string[] }).names)).toBe(false)
    deepFreeze(back)
    expect(() => { (bgData.tasks[1] as { status: string }).status = 'edited' }).toThrow(TypeError)

    for (const r of back) {
      if (r.name === 'live') continue
      const said = factAsLeaderSays(r.name, r.data, { sid, hostId: 'devbox', taskId: 'task-leader', scope: (_k, ids) => ids })
      expect(said).not.toBeNull()
      expect((said as { taskId?: string }).taskId).toBe('task-leader')
    }
    const withLight = withLeaderSubagentRows(bg.data as Record<string, unknown>, sid)
    expect((withLight.tasks as unknown[]).length).toBe(3)
    noteLiveState(sid, state as Parameters<typeof noteLiveState>[1], 'devbox')
    const p = remoteJudgedSession(sid, 'devbox', 'native')
    expect((p.backgroundTasksSnapshot()!.tasks as unknown[]).length).toBe(3)
    expect(p.getPendingPermissionRequests()).toHaveLength(1)
    expect(p.onlyBackgroundRuns()).toBe(true)
    expect(p.cliSlashCommands).toEqual({ names: [big] })
    expect((tm.data as { members: unknown[] }).members).toHaveLength(1)
    // The web client's cache keeps deep copies: its stores edit what they are handed.
    const web = new LeanFrameCache()
    const out = web.rebuild('session:background-tasks', { sessionId: 's', tasks: null, lean: { v: 1, kind: 'background-tasks', changed: [{ taskId: 'a' }], ids: ['a'] } }) as { tasks: object[] }
    expect(Object.isFrozen(out.tasks[0])).toBe(false)
  })
})
