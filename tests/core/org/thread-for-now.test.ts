/**
 * The threads his chat messages open "for now" are placed (experiment threads_one_matter,
 * src/core/org/thread-for-now.ts; 2026-11-30: the rule in the prompt alone did not hold, a live
 * session gave each follow-up's thread its own line and never joined). Invented garden data.
 *
 *   - filing marks the new thread forNow, only with the switches on and only for his chat words
 *     that name no thread; every path that makes a thread of his message marks it (source guard);
 *   - the candidate list is one function: open, not itself, not waiting on his decision, newest first;
 *   - the Stop check holds once per thread, naming every unplaced one; a merge line or a line with
 *     apart="..." (10+ characters) places it; no candidate, nothing asked; switch off, nothing;
 *   - a pair kept apart is never a repeat candidate;
 *   - a card line reads apart;
 *   - back and forth with the last release: it reads and keeps both new fields, the new reader
 *     reads its file as before.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { APART_MIN, apartOf, forNowAtStop, joinCandidates, keptApartPair, resetForNowForTests } from '../../../src/core/org/thread-for-now.js'
import { repeatCandidates } from '../../../src/core/org/thread-audit-rules.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { releaseThreadsReader } from '../../helpers/release-threads-reader.js'

const TASK = 'orchard-for-now'
const SID = 'sess-orchard'
const T0 = Date.parse('2026-11-30T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ROOT = path.resolve(__dirname, '../../..')
const on = () => { setOneMatter(true); setReplyTag(true) }

afterEach(() => { setOneMatter(false); setReplyTag(false); resetForNowForTests() })

/** His two messages: the first answered long ago, the second filed this turn (after `at(30)`). */
function two(): { f: ThreadsFile; pear: string; why: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'How far back should the pear tree be cut?', via: 'chat', sid: SID, at: at(0) })
  const f1 = { ...one.file, threads: one.file.threads.map((t) => ({ ...t, state: 'answered' as const, forNow: undefined })) }
  const second = fileMessage(f1, { text: 'Why above the bud and not below it?', via: 'chat', sid: SID, at: at(40) })
  return { f: second.file, pear: one.thread.id, why: second.thread.id }
}
const card = (thread: string, more: Partial<CardTag> = {}): CardTag => ({ thread, state: 'answered', ...more })

describe('filing marks his new thread for now', () => {
  it('his chat words that name no thread, with both switches on; never off, never a named thread, never a node post', () => {
    expect(fileMessage(emptyThreads(TASK), { text: 'Is the soil too wet?', via: 'chat', at: at(0) }).thread.forNow).toBeUndefined()
    setOneMatter(true)
    // Without card lines nothing would place it.
    expect(fileMessage(emptyThreads(TASK), { text: 'Is the soil too wet?', via: 'chat', at: at(0) }).thread.forNow).toBeUndefined()
    setReplyTag(true)
    const first = fileMessage(emptyThreads(TASK), { text: 'Is the soil too wet?', via: 'chat', at: at(0) })
    expect(first.thread.forNow).toBe(at(0))
    const named = fileMessage(first.file, { text: 'And the clay?', via: 'chat', threadId: first.thread.id, at: at(5) })
    expect(named.created).toBe(false)
    expect(named.thread.forNow).toBe(at(0))
  })

  it('source guard: every place that makes a thread of his message marks it, or says why not', () => {
    // A thread literal holding a message: `state: '...'` and `messages: [x]` on one line.
    const allowed: Record<string, string> = {
      // thread_split: the node placed that message itself by splitting it out.
      'src/core/org/threads-model.ts:splitOut': 'a split message is placed by the split',
    }
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) {
          const lines = fs.readFileSync(p, 'utf8').split('\n')
          lines.forEach((l, i) => {
            if (!/state: '[a-z]+'.*messages: \[[a-z]/.test(l)) return
            const rel = path.relative(ROOT, p)
            const near = lines.slice(i, i + 6).join('\n')
            if (near.includes('forNowMark(')) return
            const key = `${rel}:${/splitOut/.test(l) ? 'splitOut' : i + 1}`
            if (!allowed[key]) hits.push(`${rel}:${i + 1}`)
          })
        }
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(hits, 'a new thread made of his message: mark it with forNowMark, or list why not').toEqual([])
    expect(fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8')).toMatch(/\.\.\.forNowMark\(input, input\.at\)/)
  })
})

describe('the candidates', () => {
  it('open threads of the node but itself and one waiting on his decision, newest first', () => {
    on()
    const { f, pear, why } = two()
    const ladder = { ...f.threads[0], id: 'th-ladder0000', state: 'needs' as const, updatedAt: at(50) }
    const shed = { ...f.threads[0], id: 'th-shed000000', updatedAt: at(45) }
    const gone = { ...f.threads[0], id: 'th-gone000000', updatedAt: at(46), closed: { how: 'acked' as const, at: at(46), by: 'human' as const } }
    const all = [...f.threads, ladder, shed, gone]
    expect(joinCandidates(all, { id: why }).map((t) => t.id)).toEqual(['th-shed000000', pear])
  })
})

describe('the Stop check', () => {
  it('holds a plain line once, naming the thread and its candidates; the next check never holds it again', () => {
    on()
    const { f, pear, why } = two()
    const held = forNowAtStop(f, [card(why)], SID, at(30))
    expect(held.map((h) => h.thread.id)).toEqual([why])
    expect(held[0].candidates.map((c) => c.id)).toEqual([pear])
    expect(forNowAtStop(f, [card(why)], SID, at(30))).toEqual([])
  })
  it('a merge line or a line saying why it is apart places it; a short reason does not', () => {
    on()
    const { f, pear, why } = two()
    expect(forNowAtStop(f, [{ thread: why, merge: pear } as CardTag], SID, at(30))).toEqual([])
    expect(forNowAtStop(f, [card(why, { apart: 'the grafting history, not the cut' })], SID, at(30))).toEqual([])
    expect('too short'.length).toBeLessThan(APART_MIN)
    expect(apartOf({ apart: 'too short' })).toBeNull()
    expect(forNowAtStop(f, [card(why, { apart: 'too short' })], SID, at(30)).map((h) => h.thread.id)).toEqual([why])
  })
  it('every unplaced thread of the turn in one hold; one of an earlier turn or another session is not asked', () => {
    on()
    const { f, pear, why } = two()
    const third = fileMessage(f, { text: 'Who invented grafting?', via: 'chat', sid: SID, at: at(42) })
    const other = fileMessage(third.file, { text: 'Is the hose long enough?', via: 'chat', sid: 'sess-other', at: at(43) })
    const held = forNowAtStop(other.file, [], SID, at(30)).map((h) => h.thread.id)
    expect(held.sort()).toEqual([why, third.thread.id].sort())
    expect(held).not.toContain(pear)
    expect(held).not.toContain(other.thread.id)
  })
  it('no other open thread: nothing is asked; switch off: nothing', () => {
    on()
    const alone = fileMessage(emptyThreads(TASK), { text: 'Is the soil too wet?', via: 'chat', sid: SID, at: at(40) })
    expect(forNowAtStop(alone.file, [], SID, at(30))).toEqual([])
    const { f, why } = two()
    setOneMatter(false)
    expect(forNowAtStop(f, [card(why)], SID, at(30))).toEqual([])
  })
})

describe('a pair kept apart', () => {
  it('is never a repeat candidate, whichever side names the other', () => {
    const NOW = T0 + 60 * 60_000
    const t = (id: string, title: string, extra: Partial<OrgThread> = {}): OrgThread => ({ id, title, state: 'answered', createdAt: at(0), updatedAt: at(10), messages: [], ...extra } as OrgThread)
    const tree = (own: OrgThread[]) => [{ task: { id: TASK, title: 'Orchard' }, threads: own }]
    const a = t('th-aaaa0001', 'Pear tree winter pruning cut')
    const b = t('th-aaaa0002', 'Pear tree pruning cut history')
    expect(repeatCandidates(TASK, tree([a, b]), NOW).map((c) => c.key)).toContain('repeat:th-aaaa0001+th-aaaa0002')
    const apart = { reason: 'the history of the cut, not how to make it', at: at(20), by: `task:${TASK}` as const, from: [a.id] }
    expect(keptApartPair(a, { ...b, apart })).toBe(true)
    expect(keptApartPair({ ...b, apart }, a)).toBe(true)
    expect(repeatCandidates(TASK, tree([a, { ...b, apart }]), NOW)).toEqual([])
    expect(repeatCandidates(TASK, tree([{ ...b, apart }, a]), NOW)).toEqual([])
  })
})

describe('the card line', () => {
  it('reads apart beside its state and title', () => {
    const r = readCardTags('Grafting is older than the orchard.\n\n<walnut-card thread="th-aaaa0003" state="answered" title="Who invented grafting" apart="the history of grafting, not the cut"/>')
    expect(r.cards[0]).toMatchObject({ thread: 'th-aaaa0003', state: 'answered', title: 'Who invented grafting', apart: 'the history of grafting, not the cut' })
  })
})

describe('back and forth with the last release', () => {
  const reader = releaseThreadsReader('forNow')
  /** A file with one thread still for now and one kept apart. */
  function written(): { f: ThreadsFile; why: string; pear: string } {
    on()
    const { f, pear, why } = two()
    const apart = { reason: 'the history of the cut, not how to make it', at: at(41), by: `task:${TASK}` as const, from: [why] }
    return { f: { ...f, threads: f.threads.map((t) => (t.id === pear ? { ...t, apart } : t)) }, why, pear }
  }

  it('the new reader keeps both fields and drops a malformed one', () => {
    const { f, why, pear } = written()
    const back = normalizeThreads(JSON.parse(JSON.stringify(f)), TASK)
    expect(back.threads.find((t) => t.id === why)?.forNow).toBe(at(40))
    expect(back.threads.find((t) => t.id === pear)?.apart?.from).toEqual([why])
    const bad = normalizeThreads({ threads: [{ ...f.threads[0], forNow: 5, apart: { reason: 3 } }] }, TASK)
    expect(bad.threads[0].forNow).toBeUndefined()
    expect(bad.threads[0].apart).toBeUndefined()
  })

  it.skipIf(!reader)('the release opens the new file and keeps both fields, every thread as it was', async () => {
    const old = await import(reader!) as { normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile }
    const { f, why, pear } = written()
    const read = old.normalizeThreads(JSON.parse(JSON.stringify(f)), TASK)
    expect(read.threads.map((t) => t.id)).toEqual(f.threads.map((t) => t.id))
    expect(read.threads.find((t) => t.id === why)).toMatchObject({ forNow: at(40), state: 'new' })
    expect(read.threads.find((t) => t.id === pear)).toMatchObject({ apart: { from: [why] }, state: 'answered' })
    // What it writes back the new reader reads the same.
    const again = normalizeThreads(JSON.parse(JSON.stringify(read)), TASK)
    expect(again.threads.find((t) => t.id === why)?.forNow).toBe(at(40))
  })

  it.skipIf(!reader)('the new reader reads what the release wrote as before', async () => {
    const old = await import(reader!) as { fileMessage: typeof fileMessage; emptyThreads: typeof emptyThreads }
    const theirs = old.fileMessage(old.emptyThreads(TASK), { text: 'Is the soil too wet?', via: 'chat', at: at(0) }).file
    const ours = normalizeThreads(JSON.parse(JSON.stringify(theirs)), TASK)
    expect(ours.threads).toHaveLength(1)
    expect(ours.threads[0].forNow).toBeUndefined()
    expect(ours.threads[0].apart).toBeUndefined()
  })
})
