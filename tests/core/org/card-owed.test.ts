/**
 * The owed read of a card that asks the user and went through its door with no verdict
 * (src/core/org/card-owed.ts, card-whole.ts DoorRead, ask-read-mark.ts). The doors' stores are a
 * stand-in here (each door against its real store: tests/e2e/card-owed.test.ts); the model is the
 * thread check's read seam `whole`. Held here: what a door's read leaves on the card, when a card is
 * owed, the owed read's verdicts and tellings, its shared reads, its budget, its soon reads, and that
 * nothing is read with the experiment off, on a follower or after a leader switch's stop.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import type { AskReadMark } from '../../../src/core/org/ask-read-mark.js'
import type { OwedCard } from '../../../src/core/org/card-owed.js'

/** One stand-in card per door, stored as a door's store would hold it. */
const stored: Record<string, OwedCard & { ref: string }> = {}
const keeps: Array<{ ref: string; mark: AskReadMark }> = []
const sends: Array<{ sid: string; text: string; source?: string }> = []
const fakeDoor = {
  card: async (ref: string) => stored[ref] ?? null,
  standing: async () => Object.keys(stored),
  keep: async (ref: string, mark: AskReadMark) => { keeps.push({ ref, mark }); if (stored[ref] && stored[ref]!.sig === mark.sig) stored[ref] = { ...stored[ref]!, mark } },
}
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-owed-unit'))
vi.mock('../../../src/core/org/card-owed-doors.js', () => ({ OWED_DOORS: { report: fakeDoor, thread: fakeDoor, letter: fakeDoor, choice: fakeDoor } }))
vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionsForTask: async (id: string) => (id === 'nosess' ? [] : [{ claudeSessionId: `s-${id}`, taskId: id }]) }))
vi.mock('../../../src/core/routines/session-target.js', () => ({ pickDeliverySession: (rows: Array<{ claudeSessionId: string }>) => rows[0] ?? null }))
vi.mock('../../../src/core/session-message-queue.js', () => ({ sendMessageToSession: async (sid: string, text: string, o: { source?: string }) => { sends.push({ sid, text, source: o.source }) } }))
let follower = false
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => follower }))
let stopped = false
vi.mock('../../../src/lib/leader-clocks.js', () => ({ homeWritesStopped: () => stopped }))

import { normalizeAskRead } from '../../../src/core/org/ask-read-mark.js'
import { cardNotWholeRefusal, clearWholeVerdicts, LET_THROUGH_AFTER, notWholeRefusal, wholeSig, type CardFace } from '../../../src/core/org/card-whole.js'
import { afterDoorWrite, OWED_CALLS_PER_HOUR, OWED_PER_PASS, OWED_SOON_MS, owedNote, owedReadsSettled, owedSoonWaiting, readOwed, resetOwedReads, runOwedReads } from '../../../src/core/org/card-owed.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { log } from '../../../src/logging/index.js'

const POINTING = 'The spring planting is ready to start. Answering one of the three questions is enough for me to go on.'
const face = (summary = POINTING): CardFace => ({ title: 'Spring planting in the garden', question: 'Which part should I start with?', summary })
const card = (ref: string, over: Partial<OwedCard> = {}): OwedCard & { ref: string } => {
  const f = over.face ?? face()
  return { ref, face: f, sig: wholeSig(f), taskId: 'task-a', writer: 'task-a', mark: null, rewrite: 'Rewrite this same ask with task_report_set on task task-a.', ...over }
}

let answer: () => Promise<string> = async () => 'WHOLE'
let calls = 0
let switchOn = true
beforeEach(() => {
  switchOn = true; follower = false; stopped = false; calls = 0
  for (const k of Object.keys(stored)) delete stored[k]
  keeps.length = 0; sends.length = 0
  setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: switchOn } }))
  setAuditReadOverride('whole', async () => { calls++; return answer() })
  answer = async () => 'MISSING: the three questions'
  resetOwedReads(); clearWholeVerdicts()
})
afterEach(async () => { await owedReadsSettled(); setAuditReadOverride('whole', null); resetOwedReads(); clearWholeVerdicts(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('what a door\'s read leaves with the card', () => {
  it('no answer in time, or one it cannot read: owed a read, no mark, one row with the door, its time and why', async () => {
    const info = vi.spyOn(log.task, 'info')
    answer = async () => { throw new Error('the read timed out') }
    expect(await cardNotWholeRefusal(face(), 'report', 'task-a', 'task-a')).toEqual({ refusal: null, owed: 'timeout' })
    expect(info.mock.calls.find((c) => c[0] === 'card whole: let through with no verdict')?.[1]).toMatchObject({ door: 'report', ref: 'task-a', why: 'timeout' })
    answer = async () => 'I am not sure.'
    expect(await cardNotWholeRefusal(face(`${POINTING} Two.`), 'report', 'task-a', 'task-a')).toEqual({ refusal: null, owed: 'unreadable' })
    answer = async () => { throw new Error('connection reset') }
    expect(await cardNotWholeRefusal(face(`${POINTING} Three.`), 'letter', 'task-a', 'task-a')).toEqual({ refusal: null, owed: 'failed' })
    // No card text in the row.
    expect(JSON.stringify(info.mock.calls.filter((c) => c[0] === 'card whole: let through with no verdict'))).not.toContain('spring planting')
  })

  it('whole: a mark for its words; refused: no mark; let through after its refusals in a row: a mark that it stands', async () => {
    answer = async () => 'WHOLE'
    const w = await cardNotWholeRefusal(face('Pick one: tulips or roses?'), 'thread', 'task-a', 'th-1')
    expect(w.refusal).toBeNull()
    expect(w.mark).toMatchObject({ verdict: 'whole', sig: wholeSig(face('Pick one: tulips or roses?')) })
    expect(w.owed).toBeUndefined()
    answer = async () => 'MISSING: the three questions'
    for (let i = 0; i < LET_THROUGH_AFTER; i++) {
      const r = await cardNotWholeRefusal(face(), 'thread', 'task-a', 'th-2')
      expect(r.refusal).toBe(notWholeRefusal('thread', 'the three questions', i + 1))
      expect(r.mark).toBeUndefined()
    }
    const insisted = await cardNotWholeRefusal(face(), 'thread', 'task-a', 'th-2')
    expect(insisted).toMatchObject({ refusal: null, mark: { verdict: 'through', sig: wholeSig(face()) } })
    expect(insisted.owed).toBeUndefined()
  })

  it('no model may be called here (no seam: a test run, background AI off): a mark that it went unread, never owed', async () => {
    setAuditReadOverride('whole', null)
    const r = await cardNotWholeRefusal(face(), 'choice', 'task-a', 'choice:task-a/c1')
    expect(r).toMatchObject({ refusal: null, mark: { verdict: 'unread' } })
    expect(r.owed).toBeUndefined()
  })

  it('the experiment off: nothing read, no mark, nothing owed', async () => {
    switchOn = false
    expect(await cardNotWholeRefusal(face(), 'report', 'task-a', 'task-a')).toEqual({ refusal: null })
    expect(calls).toBe(0)
  })

  it('a refusal reads byte for byte as before', () => {
    expect(notWholeRefusal('report', 'the three questions', 1)).toBe('Not put on the user: the card refers to the three questions, which is not written on it. He sees only this card (its task\'s title, the ask, ask_more and the buttons); the opener, your chat and other cards are not on it. Write that content into ask_more, each item on its own line, and send it again. A file or page named by its absolute path or link is on the card. If everything it names is on it, hand it in again as it is. This is refusal 1 of 2 for this card: after refusal 2 its next hand-in goes as written, reworded or not.')
    expect(notWholeRefusal('letter', 'the draft.', 2, true)).toBe('Not sent to the user: read alone, the card leaves unsaid: the draft. He sees only this card (its subject, body and buttons); the opener, your chat and other cards are not on it. Write that content into the letter\'s body, each item on its own line, and send it again. A long document or evidence named by its absolute path or link is on the card; a short text he is asked to send, approve, post or sign is on it only when its words are written out in full. This is refusal 2 of 2 for this card: its next hand-in goes as written, reworded or not.')
  })
})

describe('the mark as stored', () => {
  it('reads back what a door wrote; anything malformed reads as no mark (not judged yet)', () => {
    const at = '2026-12-04T10:00:00.000Z'
    expect(normalizeAskRead({ sig: 'abc', at, verdict: 'missing', missing: 'the three questions', told: true })).toEqual({ sig: 'abc', at, verdict: 'missing', missing: 'the three questions', told: true })
    expect(normalizeAskRead({ sig: 'abc', at, verdict: 'whole', missing: 'x', told: true })).toEqual({ sig: 'abc', at, verdict: 'whole' })
    for (const bad of [null, 'whole', {}, { sig: 'abc', at, verdict: 'maybe' }, { sig: '', at, verdict: 'whole' }, { sig: 'abc', at: 'soon', verdict: 'whole' }, { sig: 'x'.repeat(65), at, verdict: 'whole' }]) expect(normalizeAskRead(bad)).toBeNull()
  })
})

describe('the owed read', () => {
  it('MISSING: its writer is told once, in the door\'s words with how to rewrite the same ask; the card is kept as read; the same words are not read or told again', async () => {
    stored.a = card('a')
    expect(await readOwed('report', 'a')).toBe('missing')
    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatchObject({ sid: 's-task-a', source: 'card-check' })
    expect(sends[0]!.text).toContain('from="Walnut: card check"')
    expect(sends[0]!.text).toContain(owedNote('report', stored.a!, 'the three questions', false))
    expect(owedNote('report', stored.a!, 'the three questions', false)).toContain('the card refers to the three questions, which is not written on it. He sees only this card (its task\'s title, the ask, ask_more and the buttons)')
    expect(owedNote('report', stored.a!, 'the three questions', false)).toContain('Rewrite this same ask with task_report_set on task task-a.')
    expect(keeps).toEqual([{ ref: 'a', mark: expect.objectContaining({ sig: stored.a!.sig, verdict: 'missing', missing: 'the three questions', told: true }) }])
    expect(await readOwed('report', 'a')).toBe('kept')
    expect(calls).toBe(1)
    expect(sends).toHaveLength(1)
    // Rewritten, still missing: a new version, read and told again.
    stored.a = card('a', { face: face(`${POINTING} Thanks.`) })
    expect(await readOwed('report', 'a')).toBe('missing')
    expect(sends).toHaveLength(2)
  })

  it('WHOLE: kept, nothing told; no answer: nothing kept, read again later', async () => {
    stored.a = card('a')
    answer = async () => { throw new Error('the read timed out') }
    expect(await readOwed('thread', 'a')).toBe('unknown')
    expect(keeps).toEqual([])
    answer = async () => 'WHOLE'
    expect(await readOwed('thread', 'a')).toBe('whole')
    expect(keeps[0]!.mark).toMatchObject({ verdict: 'whole' })
    expect(sends).toEqual([])
  })

  it('read MISSING with no session to tell: kept untold, told on a later read with no second call', async () => {
    stored.a = card('a', { writer: 'nosess' })
    expect(await readOwed('letter', 'a')).toBe('missing')
    expect(stored.a!.mark).toMatchObject({ verdict: 'missing' })
    expect(stored.a!.mark!.told).toBeUndefined()
    stored.a = { ...stored.a!, writer: 'task-b' }
    expect(await readOwed('letter', 'a')).toBe('kept')
    expect(calls).toBe(1)
    expect(sends.map((s) => s.sid)).toEqual(['s-task-b'])
    expect(stored.a!.mark).toMatchObject({ told: true })
  })

  it('a card with a mark for its words now (whole, insisted, unread) costs no call; one no longer standing is gone', async () => {
    for (const verdict of ['whole', 'through', 'unread'] as const) {
      stored[verdict] = card(verdict, { mark: { sig: wholeSig(face()), at: new Date().toISOString(), verdict } })
      expect(await readOwed('choice', verdict)).toBe('kept')
    }
    expect(await readOwed('choice', 'nothing-here')).toBe('gone')
    expect(calls).toBe(0)
    // A mark for other words (the card was rewritten since) does not hold.
    stored.old = card('old', { mark: { sig: 'another-version', at: new Date().toISOString(), verdict: 'whole' } })
    expect(await readOwed('choice', 'old')).toBe('missing')
  })

  it('two callers of one card at once share one read and one telling', async () => {
    stored.a = card('a')
    const [x, y] = await Promise.all([readOwed('report', 'a'), readOwed('report', 'a')])
    expect([x, y]).toEqual(['missing', 'missing'])
    expect(calls).toBe(1)
    expect(sends).toHaveLength(1)
  })

  it('nothing is read with the experiment off, on a follower, or after a leader switch\'s stop', async () => {
    stored.a = card('a')
    switchOn = false
    expect(await readOwed('report', 'a')).toBe('off')
    switchOn = true; follower = true
    expect(await readOwed('report', 'a')).toBe('off')
    expect(await runOwedReads(Date.now(), { tasks: [] })).toBe(0)
    follower = false; stopped = true
    expect(await readOwed('report', 'a')).toBe('off')
    expect(await runOwedReads(Date.now(), { tasks: [] })).toBe(0)
    expect(calls).toBe(0)
  })
})

describe('bounded', () => {
  it('a pass reads at most OWED_PER_PASS cards; every door\'s cards are listed', async () => {
    answer = async () => { throw new Error('the read timed out') }
    for (let i = 0; i < OWED_PER_PASS + 3; i++) stored[`c${i}`] = card(`c${i}`, { face: face(`${POINTING} ${i}.`) })
    expect(await runOwedReads(Date.now(), { tasks: [] })).toBe(OWED_PER_PASS)
    expect(calls).toBe(OWED_PER_PASS)
  })

  it('at most OWED_CALLS_PER_HOUR model calls an hour, whatever reads them; the next hour reads again', async () => {
    answer = async () => { throw new Error('the read timed out') }
    const now = Date.parse('2026-12-04T10:00:00Z')
    for (let i = 0; i <= OWED_CALLS_PER_HOUR; i++) stored[`c${i}`] = card(`c${i}`, { face: face(`${POINTING} ${i}.`) })
    const out: string[] = []
    for (let i = 0; i <= OWED_CALLS_PER_HOUR; i++) out.push(await readOwed('report', `c${i}`, now + i))
    expect(out.filter((o) => o === 'unknown')).toHaveLength(OWED_CALLS_PER_HOUR)
    expect(out.at(-1)).toBe('budget')
    expect(calls).toBe(OWED_CALLS_PER_HOUR)
    expect(await readOwed('report', `c${OWED_CALLS_PER_HOUR}`, now + 3_600_000 + 1)).toBe('unknown')
  })

  it('a door write with no verdict is read about a minute later, then with a backoff, until it has one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    stored.a = card('a')
    answer = async () => { throw new Error('the read timed out') }
    await afterDoorWrite('report', 'a', { refusal: null, owed: 'timeout' })
    expect(owedSoonWaiting()).toEqual(['report:a'])
    await vi.advanceTimersByTimeAsync(OWED_SOON_MS[0]!)
    await owedReadsSettled()
    expect(calls).toBe(1)
    // No answer again: the next try after the backoff.
    expect(owedSoonWaiting()).toEqual(['report:a'])
    answer = async () => 'MISSING: the three questions'
    await vi.advanceTimersByTimeAsync(OWED_SOON_MS[1]!)
    await owedReadsSettled()
    expect(calls).toBe(2)
    expect(sends).toHaveLength(1)
    expect(owedSoonWaiting()).toEqual([])
    // A door write with a verdict arms nothing.
    await afterDoorWrite('report', 'a', { refusal: null, mark: { sig: 'x', at: new Date().toISOString(), verdict: 'whole' } })
    expect(owedSoonWaiting()).toEqual([])
  })
})
