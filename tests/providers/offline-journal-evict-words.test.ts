/**
 * The journal's word bound keeps the newest (offline-journal-core.ts evictOldestWords; the second
 * review of the companion's direct sends: past the bound the newest send, most often his last Follow
 * up, was the one not kept). Past `keep`, the oldest waiting record of the kinds loses its words: its
 * fields go under its own seq (the rest drains in its place) or the whole record goes; never a record
 * of another kind, never one a drain handed out; and what it did holds when the file is read again
 * and after a compaction.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { JHOME, journalTmpDir, cleanupJournalDirs, journalStore } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

const clock = { now: Date.parse('2026-12-04T09:00:00Z') }
const delivery = (n: number, words?: string) => ({ kind: 'delivery', fromSessionId: '', toSessionId: 'sid-bean-row', messageId: `qm-bean-${n}`, ...(words ? { words, threadId: 'th-0a1b2c3d4e5f' } : {}) })
const pick = (recs: Array<Record<string, unknown>>) => recs.map((r) => [r.messageId ?? r.kind, typeof r.words === 'string' ? r.words : null])

describe('evictOldestWords', () => {
  it('strips the oldest waiting records past the bound, in their place; another kind and a record without words are untouched', () => {
    const dir = journalTmpDir()
    const j = journalStore(dir, clock)
    j.append(JHOME, delivery(1, 'stake row one'))
    j.append(JHOME, { kind: 'stop', sid: 'sid-bean-row', stopRequestId: 'stop-1', requestedAt: '2026-12-04T09:00:00Z', words: 'not a chat message kind' })
    j.append(JHOME, delivery(2))
    j.append(JHOME, delivery(3, 'stake row three'))
    j.append(JHOME, delivery(4, 'stake row four'))
    const gone = j.evictOldestWords(JHOME, { kinds: ['delivery', 'resume'], field: 'words', fields: ['words', 'threadId'], keep: 2 })
    expect(gone.map((r) => r.messageId)).toEqual(['qm-bean-1'])
    const recs = j.records(JHOME)
    expect(pick(recs)).toEqual([['qm-bean-1', null], ['stop', 'not a chat message kind'], ['qm-bean-2', null], ['qm-bean-3', 'stake row three'], ['qm-bean-4', 'stake row four']])
    expect(recs[0]).toMatchObject({ seq: gone[0].seq, opId: gone[0].opId, rev: 2, wordsEvicted: true })
    expect('threadId' in recs[0]).toBe(false)
    // Read again from disk, then compacted: the same.
    const again = journalStore(dir, clock)
    expect(pick(again.records(JHOME))).toEqual(pick(recs))
    again.compact(JHOME)
    expect(pick(journalStore(dir, clock).records(JHOME))).toEqual(pick(recs))
    // Within the bound: nothing.
    expect(again.evictOldestWords(JHOME, { kinds: ['delivery'], field: 'words', keep: 2 })).toEqual([])
  })

  it('whole: the oldest record goes, the rest keep their seqs; a record a drain holds is neither dropped nor counted', () => {
    const dir = journalTmpDir()
    const j = journalStore(dir, clock)
    for (const n of [1, 2]) j.append(JHOME, { kind: 'session-send-direct', sessionId: 'sid-bean-row', messageId: `qm-bean-${n}`, text: `bed ${n}` })
    // Those two are handed out and wait for their ack.
    expect(j.drain(JHOME, { kinds: ['session-send-direct'] }).records).toHaveLength(2)
    for (const n of [3, 4, 5]) j.append(JHOME, { kind: 'session-send-direct', sessionId: 'sid-bean-row', messageId: `qm-bean-${n}`, text: `bed ${n}` })
    const gone = j.evictOldestWords(JHOME, { kinds: ['session-send-direct'], field: 'text', keep: 2, whole: true })
    expect(gone.map((r) => r.messageId)).toEqual(['qm-bean-3'])
    const left = () => j.records(JHOME).map((r) => r.messageId)
    expect(left()).toEqual(['qm-bean-1', 'qm-bean-2', 'qm-bean-4', 'qm-bean-5'])
    expect(pick(journalStore(dir, clock).records(JHOME)).map(([id]) => id)).toEqual(left())
    // The held two are acked as usual.
    const held = j.records(JHOME).filter((r) => r.messageId === 'qm-bean-1' || r.messageId === 'qm-bean-2').map((r) => r.seq)
    expect(j.ack(JHOME, { seqs: held }).acked).toHaveLength(2)
    expect(left()).toEqual(['qm-bean-4', 'qm-bean-5'])
  })
})
