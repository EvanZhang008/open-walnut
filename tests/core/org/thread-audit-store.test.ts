/**
 * What the thread check remembers and counts (src/core/org/thread-audit-store.ts): a told finding
 * stays while it is found, is counted fixed once it is not, the day rows add up per node and kind,
 * and days past 60, judged pairs past 30 days (or past the newest 300 of a node) and nodes not checked
 * in 60 days are dropped; a verdict past 14 days is kept on record but asked again. An older file
 * reads as before, and the previous release reads a file this one wrote. Pure, plus one locked write
 * through a temp home.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-audit-store'))

import type { AuditFinding } from '../../../src/core/org/thread-audit-rules.js'
import {
  DAYS_KEPT, JUDGED_MAX, countsView, dayOf, emptyNode, normalizeAudit, readAudit, recordPass, settleTold, trimAudit, updateAudit, verdictHolds, zeroKinds, type AuditFile, type JudgedPair,
} from '../../../src/core/org/thread-audit-store.js'

const NOW = Date.parse('2026-11-25T12:00:00Z')
const DAY = 24 * 3_600_000
const f = (kind: AuditFinding['kind'], id: string): AuditFinding => ({ kind, key: `${kind}:${id}`, thread: { id, title: 'Fence', state: 'answered', taskId: 'n1' }, why: 'test' })
const empty = (): AuditFile => normalizeAudit(null)

describe('told and fixed', () => {
  it('a told finding found again stays; one not found is fixed; a repeat not judged this pass stands; the ones told now are stamped', () => {
    const node = { ...emptyNode(), told: {
      'stale:th-1': { kind: 'stale' as const, at: new Date(NOW - DAY).toISOString() },
      'thin:th-2': { kind: 'thin' as const, at: new Date(NOW - DAY).toISOString() },
      'repeat:th-3+th-4': { kind: 'repeat' as const, at: new Date(NOW - DAY).toISOString() },
      'repeat:th-5+th-6': { kind: 'repeat' as const, at: new Date(NOW - DAY).toISOString() },
    } }
    const r = settleTold(node, [f('stale', 'th-1'), f('unasked', 'th-7')], new Set(['repeat:th-3+th-4']), [f('unasked', 'th-7')], NOW)
    expect(Object.keys(r.node.told).sort()).toEqual(['repeat:th-3+th-4', 'stale:th-1', 'unasked:th-7'])
    expect(r.node.told['stale:th-1'].at).toBe(new Date(NOW - DAY).toISOString())
    expect(r.node.told['unasked:th-7']).toEqual({ kind: 'unasked', at: new Date(NOW).toISOString() })
    expect(r.fixed).toEqual({ ...zeroKinds(), thin: 1, repeat: 1 })
  })
})

describe('the day rows', () => {
  it('add up per day, node and kind, with the model calls and their milliseconds', () => {
    let file = recordPass(empty(), 'n1', emptyNode(), { found: [f('stale', 'a'), f('thin', 'b')], reported: [f('stale', 'a')], fixed: zeroKinds(), calls: 1, callMs: 1200 }, NOW)
    file = recordPass(file, 'n1', emptyNode(), { found: [f('stale', 'a')], reported: [], fixed: { ...zeroKinds(), thin: 1 }, calls: 0, callMs: 0 }, NOW + 1000)
    file = recordPass(file, 'n2', emptyNode(), { found: [f('repeat', 'c')], reported: [f('repeat', 'c')], fixed: zeroKinds(), calls: 1, callMs: 800 }, NOW + 2000)
    const row = file.days[dayOf(NOW)].n1
    expect(row).toMatchObject({ passes: 2, calls: 1, callMs: 1200 })
    expect(row.found).toMatchObject({ stale: 2, thin: 1 })
    expect(row.reported).toMatchObject({ stale: 1, thin: 0 })
    expect(row.fixed).toMatchObject({ thin: 1 })
    expect(file.nodes.n1.lastPassAt).toBe(new Date(NOW + 1000).toISOString())
    const view = countsView(file, { days: 7 }, NOW)
    expect(view.totals).toMatchObject({ passes: 3, calls: 2, callMs: 2000 })
    expect(view.totals.found).toMatchObject({ repeat: 1, stale: 2, thin: 1 })
    expect(countsView(file, { days: 7, task: 'n2' }, NOW).totals.passes).toBe(1)
    expect(countsView(file, { days: 7, task: 'none' }, NOW).days).toEqual([])
  })

  it('keeps 60 days: older days, judged pairs past 30 days and nodes not checked in 60 days go', () => {
    const old = new Date(NOW - (DAYS_KEPT + 1) * DAY).toISOString()
    const file: AuditFile = {
      version: 1,
      days: { [dayOf(NOW - DAYS_KEPT * DAY)]: {}, [dayOf(NOW - (DAYS_KEPT - 1) * DAY)]: {}, [dayOf(NOW)]: {} },
      nodes: {
        gone: { ...emptyNode(), lastPassAt: old },
        kept: { ...emptyNode(), lastPassAt: new Date(NOW).toISOString(), judged: {
          'repeat:a+b': { verdict: 'same', sig: 's', at: new Date(NOW - 15 * DAY).toISOString() },
          'repeat:c+d': { verdict: 'different', sig: 's', at: new Date(NOW - 13 * DAY).toISOString() },
          'repeat:e+f': { verdict: 'same', sig: 's', at: new Date(NOW - 31 * DAY).toISOString() },
        } },
      },
    }
    const t = trimAudit(file, NOW)
    expect(Object.keys(t.days).sort()).toEqual([dayOf(NOW - (DAYS_KEPT - 1) * DAY), dayOf(NOW)])
    expect(Object.keys(t.nodes)).toEqual(['kept'])
    expect(Object.keys(t.nodes.kept.judged).sort()).toEqual(['repeat:a+b', 'repeat:c+d'])
    // On record past 14 days, but no longer the verdict: the pair is asked again.
    expect(verdictHolds(t.nodes.kept.judged['repeat:a+b'], 's', NOW)).toBe(false)
    expect(verdictHolds(t.nodes.kept.judged['repeat:c+d'], 's', NOW)).toBe(true)
    expect(verdictHolds(t.nodes.kept.judged['repeat:c+d'], 'other', NOW)).toBe(false)
  })

  it('keeps the newest JUDGED_MAX pairs of a node', () => {
    const judged: Record<string, JudgedPair> = {}
    for (let i = 0; i < JUDGED_MAX + 5; i++) judged[`repeat:a${i}+b${i}`] = { verdict: 'different', sig: 's', at: new Date(NOW - i * 60_000).toISOString() }
    const t = trimAudit({ version: 1, days: {}, nodes: { n: { ...emptyNode(), lastPassAt: new Date(NOW).toISOString(), judged } } }, NOW)
    const kept = Object.keys(t.nodes.n.judged)
    expect(kept).toHaveLength(JUDGED_MAX)
    expect(kept).toContain('repeat:a0+b0')
    expect(kept).not.toContain(`repeat:a${JUDGED_MAX}+b${JUDGED_MAX}`)
    // The newest pair it dropped is noted, so his record can say it is short of it.
    expect(t.nodes.n.judgedDroppedAt).toBe(new Date(NOW - JUDGED_MAX * 60_000).toISOString())
    // A later trim with nothing to drop keeps the note; one dropping newer pairs moves it forward.
    expect(trimAudit(t, NOW).nodes.n.judgedDroppedAt).toBe(t.nodes.n.judgedDroppedAt)
  })

  it('a node under the cap notes nothing dropped, and an older file without the note reads as nothing dropped', () => {
    const judged: Record<string, JudgedPair> = { 'repeat:a+b': { verdict: 'same', sig: 's', at: new Date(NOW).toISOString() } }
    const t = trimAudit({ version: 1, days: {}, nodes: { n: { ...emptyNode(), lastPassAt: new Date(NOW).toISOString(), judged } } }, NOW)
    expect(t.nodes.n.judgedDroppedAt).toBeUndefined()
    expect(normalizeAudit({ nodes: { n: { told: {}, judged: {} } } }).nodes.n.judgedDroppedAt).toBeUndefined()
    expect(normalizeAudit({ nodes: { n: { told: {}, judged: {}, judgedDroppedAt: 'not a time' } } }).nodes.n.judgedDroppedAt).toBeUndefined()
    expect(normalizeAudit({ nodes: { n: { told: {}, judged: {}, judgedDroppedAt: '2026-11-29T10:00:00.000Z' } } }).nodes.n.judgedDroppedAt).toBe('2026-11-29T10:00:00.000Z')
  })

  it('a malformed file reads as empty, and a write goes through the lock', async () => {
    expect(normalizeAudit({ nodes: { x: { told: 'bad' } }, days: [] })).toEqual({ version: 1, nodes: { x: { told: {}, judged: {} } }, days: {} })
    await updateAudit((cur) => recordPass(cur, 'n1', emptyNode(), { found: [], reported: [], fixed: zeroKinds(), calls: 0, callMs: 0 }, Date.now()))
    expect((await readAudit()).nodes.n1.lastPassAt).toBeTruthy()
  })
})

describe('the shared read', () => {
  it('two reads of an unchanged file are one parse; a write is read at once', async () => {
    await updateAudit((cur) => ({ ...cur, nodes: { ...cur.nodes, nA: emptyNode() } }))
    // Past the racy window of the file's stamp (json-kept.ts RACY_MS): a file written this instant is read, never kept.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 1_000)
      const a = await readAudit()
      const b = await readAudit()
      expect(b).toBe(a)
      expect(Object.keys(a.nodes)).toContain('nA')
      await updateAudit((cur) => ({ ...cur, nodes: { ...cur.nodes, nB: emptyNode() } }))
      expect(Object.keys((await readAudit()).nodes)).toContain('nB')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the record across releases', () => {
  const card = (id: string) => ({ id, title: `Card ${id}`, state: 'answered', taskId: 'n1', taskTitle: 'Orchard VP' })
  const newer: JudgedPair = {
    verdict: 'same', sig: 's1', at: new Date(NOW - DAY).toISOString(), reason: 'one gate latch',
    cards: [card('th-a1'), card('th-b1')], by: 'meaning',
    second: { verdict: 'merge', sig: 's1', at: new Date(NOW - DAY).toISOString(), reason: 'nothing lost' },
    outcome: { how: 'merged', at: new Date(NOW - DAY).toISOString(), by: 'walnut', into: 'th-b1' },
  }

  it('an older file (no record fields, no proposal) reads as before', () => {
    const older = { version: 1, days: {}, nodes: { n1: { lastPassAt: new Date(NOW).toISOString(), told: {}, judged: { 'repeat:th-a1+th-b1': { verdict: 'same', sig: 's1', at: new Date(NOW).toISOString(), reason: 'r' } } } } }
    const read = normalizeAudit(JSON.parse(JSON.stringify(older)))
    expect(read.nodes.n1.judged['repeat:th-a1+th-b1']).toEqual({ verdict: 'same', sig: 's1', at: new Date(NOW).toISOString(), reason: 'r' })
    expect(read.nodes.n1.proposal).toBeUndefined()
  })

  it('a newer file keeps its record; malformed record fields are left out, the verdict kept', () => {
    const raw = { version: 1, days: {}, nodes: { n1: { told: {}, judged: {
      'repeat:th-a1+th-b1': newer,
      'repeat:th-c1+th-d1': { verdict: 'same', sig: 's2', at: new Date(NOW).toISOString(), cards: ['bad'], by: 'guess', outcome: { how: 'vanished', at: 'x' }, second: { verdict: 'maybe' } },
      'repeat:th-e1+th-f1': 'not a pair',
    }, proposal: { sig: 'p1', at: new Date(NOW).toISOString(), pairs: [['th-a1', 'th-b1'], ['only-one'], 7] } } } }
    const read = normalizeAudit(JSON.parse(JSON.stringify(raw)))
    expect(read.nodes.n1.judged['repeat:th-a1+th-b1']).toEqual(newer)
    expect(read.nodes.n1.judged['repeat:th-c1+th-d1']).toEqual({ verdict: 'same', sig: 's2', at: new Date(NOW).toISOString() })
    expect(read.nodes.n1.judged['repeat:th-e1+th-f1']).toBeUndefined()
    expect(read.nodes.n1.proposal).toEqual({ sig: 'p1', at: new Date(NOW).toISOString(), pairs: [['th-a1', 'th-b1']] })
  })

  it('the previous release reads a file this one wrote: its normalize and trim keep the verdicts and the record as they are', () => {
    // The previous release's reader, as it shipped (thread-audit-store.ts before 2026-11-29).
    const prevNormalize = (raw: any) => {
      const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {})
      const nodes: Record<string, any> = {}
      for (const [id, n] of Object.entries(obj(raw?.nodes))) nodes[id] = { ...n, told: obj(n?.told), judged: obj(n?.judged) }
      return { version: 1, nodes, days: obj(raw?.days) }
    }
    const prevTrim = (file: any, now: number) => {
      const nodes: Record<string, any> = {}
      for (const [id, n] of Object.entries<any>(file.nodes)) nodes[id] = { ...n, judged: Object.fromEntries(Object.entries<any>(n.judged).filter(([, j]) => now - Date.parse(j.at) < 14 * DAY)) }
      return { ...file, nodes }
    }
    const written = recordPass(empty(), 'n1', { ...emptyNode(), judged: { 'repeat:th-a1+th-b1': newer }, proposal: { sig: 'p1', at: new Date(NOW).toISOString(), pairs: [['th-a1', 'th-b1']] } },
      { found: [], reported: [], fixed: zeroKinds(), calls: 2, callMs: 10 }, NOW)
    const prev = prevTrim(prevNormalize(JSON.parse(JSON.stringify(written))), NOW)
    const j = prev.nodes.n1.judged['repeat:th-a1+th-b1']
    // What the previous release reads of a verdict: the same fields, the same types.
    expect([typeof j.verdict, typeof j.sig, typeof j.at, typeof j.reason]).toEqual(['string', 'string', 'string', 'string'])
    expect(['same', 'different', 'unsure']).toContain(j.verdict)
    // And it writes the rest back untouched (its spreads), so going forward again finds the record.
    expect(normalizeAudit(JSON.parse(JSON.stringify(prev))).nodes.n1.judged['repeat:th-a1+th-b1']).toEqual(newer)
    expect(prev.nodes.n1.proposal.sig).toBe('p1')
  })

  it('the notes on their way (sent, a riding note\'s findings, again) survive a round trip through the previous release', () => {
    const prevNormalize = (raw: any) => {
      const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {})
      const nodes: Record<string, any> = {}
      for (const [id, n] of Object.entries(obj(raw?.nodes))) nodes[id] = { ...n, told: obj(n?.told), judged: obj(n?.judged) }
      return { version: 1, nodes, days: obj(raw?.days) }
    }
    const finding = f('unasked', 'th-a7')
    const node = { ...emptyNode(), sent: [{ sid: 's1', qm: 'qm-1', at: new Date(NOW).toISOString(), findings: [finding] }], ride: { sid: 's1', keys: [finding.key], token: 't1', findings: [finding] }, again: [finding.key] }
    const written = recordPass(empty(), 'n1', node, { found: [], reported: [], fixed: zeroKinds(), calls: 0, callMs: 0 }, NOW)
    const prev = prevNormalize(JSON.parse(JSON.stringify(written)))
    // The previous release reads its own ride fields as before, and writes the new ones back untouched.
    expect(prev.nodes.n1.ride).toMatchObject({ sid: 's1', keys: [finding.key], token: 't1' })
    const back = normalizeAudit(JSON.parse(JSON.stringify(prev))).nodes.n1
    expect(back.sent).toEqual(node.sent)
    expect(back.ride).toEqual(node.ride)
    expect(back.again).toEqual(node.again)
    // A malformed note is left out, a malformed finding of a kept note too.
    const bad = normalizeAudit({ version: 1, days: {}, nodes: { n1: { told: {}, judged: {}, sent: [{ sid: 1 }, { sid: 's', qm: 'q', at: 'a', findings: [{ kind: 'nope' }, finding] }], again: [3, 'k'] } } }).nodes.n1
    expect(bad.sent).toEqual([{ sid: 's', qm: 'q', at: 'a', findings: [finding] }])
    expect(bad.again).toEqual(['k'])
  })
})
