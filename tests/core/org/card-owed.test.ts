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

/** Stand-in cards, stored as a door's store would hold them; a pass lists each under its `door` (report by default). */
const stored: Record<string, OwedCard & { ref: string; door?: string }> = {}
const keeps: Array<{ ref: string; mark: AskReadMark }> = []
const sends: Array<{ sid: string; text: string; source?: string; afterTurn?: boolean }> = []
const fakeDoor = (door: string) => ({
  card: async (ref: string) => stored[ref] ?? null,
  standing: async () => Object.values(stored).filter((c) => (c.door ?? 'report') === door).map((c) => ({ ref: c.ref, sig: c.sig, mark: c.mark, writer: c.writer })),
  keep: async (ref: string, mark: AskReadMark) => { keeps.push({ ref, mark }); if (stored[ref] && stored[ref]!.sig === mark.sig) stored[ref] = { ...stored[ref]!, mark } },
})
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-owed-unit'))
vi.mock('../../../src/core/org/card-owed-doors.js', () => ({ OWED_DOORS: { report: fakeDoor('report'), thread: fakeDoor('thread'), letter: fakeDoor('letter'), choice: fakeDoor('choice') } }))
vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionsForTask: async (id: string) => (id === 'nosess' ? [] : [{ claudeSessionId: `s-${id}`, taskId: id }]) }))
vi.mock('../../../src/core/routines/session-target.js', () => ({ pickDeliverySession: (rows: Array<{ claudeSessionId: string }>) => rows[0] ?? null }))
vi.mock('../../../src/core/session-message-queue.js', () => ({ sendMessageToSession: async (sid: string, text: string, o: { source?: string; afterTurn?: boolean }) => { sends.push({ sid, text, source: o.source, afterTurn: o.afterTurn }) } }))
/** The writers' tasks as stored (a finished one is never told). */
const tasks: Record<string, { id: string; phase: string }> = {}
vi.mock('../../../src/core/task-manager.js', async (orig) => ({ ...(await orig() as object), getTask: async (id: string) => tasks[id] ?? null, listTasks: async () => Object.values(tasks) }))
let follower = false
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => follower }))
let stopped = false
vi.mock('../../../src/lib/leader-clocks.js', () => ({ homeWritesStopped: () => stopped }))

import { normalizeAskRead, OWED_TRIES_IN_A_ROW } from '../../../src/core/org/ask-read-mark.js'
import { cardNotWholeRefusal, clearWholeVerdicts, LET_THROUGH_AFTER, notWholeRefusal, wholeSig, WHOLE_CAP_MS, type CardFace } from '../../../src/core/org/card-whole.js'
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
  for (const k of Object.keys(tasks)) delete tasks[k]
  keeps.length = 0; sends.length = 0
  // Threads on (inferred from its part) turns on every part in its set: card_full is held off here, as these cases read the whole check alone.
  setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: switchOn, threads_card_full: false } }))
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

  it('with threads_card_full, the owed read\'s row carries the confirm\'s verdict and label: ids, verdict, label, timing, no card text', async () => {
    setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: true, threads_card_full: true } }))
    setAuditReadOverride('confirm', async () => 'Thinking about the spring planting.\nNEEDED: CHOICE')
    const info = vi.spyOn(log.task, 'info')
    try {
      stored.a = card('a')
      expect(await readOwed('report', 'a')).toBe('missing')
      const row = info.mock.calls.find((c) => c[0] === 'card owed: read')?.[1]
      expect(row).toEqual({ door: 'report', ref: 'a', taskId: 'task-a', verdict: 'missing', try: expect.any(Number), called: true, ms: expect.any(Number), confirm: 'needed', label: 'CHOICE' })
      const text = JSON.stringify(info.mock.calls.filter((c) => c[0] === 'card owed: read' || c[0] === 'card full: gap confirm'))
      for (const words of ['spring planting', 'three questions', 'Thinking']) expect(text, words).not.toContain(words)
    } finally { setAuditReadOverride('confirm', null) }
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
    expect(notWholeRefusal('letter', 'the draft.', 2, true)).toBe('Not sent to the user: read alone, the card leaves unsaid: the draft. He sees only this card (its subject, body and buttons); the opener, your chat and other cards are not on it. Write that content into the letter\'s body, each item on its own line, and send it again. A long document or evidence named by its absolute path or link is on the card; a short text he is asked to send, approve, post or sign is on it only when its words are written out in full. On this card, the letter\'s body holds at most 16,000 characters. A text longer than 2,000 characters that does not fit on the card is on it by its absolute path or link when the card says it is too long to show there and how many characters it has. This is refusal 2 of 2 for this card: its next hand-in goes as written, reworded or not.')
  })
})

describe('the mark as stored', () => {
  it('reads back what a door wrote; anything malformed reads as no mark (not judged yet)', () => {
    const at = '2026-12-04T10:00:00.000Z'
    expect(normalizeAskRead({ sig: 'abc', at, verdict: 'missing', missing: 'the three questions', told: true })).toEqual({ sig: 'abc', at, verdict: 'missing', missing: 'the three questions', told: true })
    expect(normalizeAskRead({ sig: 'abc', at, verdict: 'whole', missing: 'x', told: true })).toEqual({ sig: 'abc', at, verdict: 'whole' })
    expect(normalizeAskRead({ sig: 'abc', at, verdict: 'whole', full: true, tries: 3 })).toEqual({ sig: 'abc', at, verdict: 'whole', full: true })
    expect(normalizeAskRead({ sig: 'abc', at, verdict: 'unread', tries: 3, full: true })).toEqual({ sig: 'abc', at, verdict: 'unread', tries: 3 })
    expect(normalizeAskRead({ sig: 'abc', at, verdict: 'unread', tries: -1 })).toEqual({ sig: 'abc', at, verdict: 'unread' })
    for (const bad of [null, 'whole', {}, { sig: 'abc', at, verdict: 'maybe' }, { sig: '', at, verdict: 'whole' }, { sig: 'abc', at: 'soon', verdict: 'whole' }, { sig: 'x'.repeat(65), at, verdict: 'whole' }]) expect(normalizeAskRead(bad)).toBeNull()
  })
})

describe('the owed read', () => {
  it('MISSING: its writer is told once, in the door\'s words with how to rewrite the same ask; the card is kept as read; the same words are not read or told again', async () => {
    stored.a = card('a')
    expect(await readOwed('report', 'a')).toBe('missing')
    expect(sends).toHaveLength(1)
    // After the turn that runs: never read inside the reply the writer is giving him.
    expect(sends[0]).toMatchObject({ sid: 's-task-a', source: 'card-check', afterTurn: true })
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

  it('WHOLE: kept, nothing told; no answer: kept as one try, read again later', async () => {
    stored.a = card('a')
    answer = async () => { throw new Error('the read timed out') }
    expect(await readOwed('thread', 'a')).toBe('unknown')
    expect(keeps).toEqual([{ ref: 'a', mark: expect.objectContaining({ sig: stored.a!.sig, verdict: 'unread', tries: 1 }) }])
    answer = async () => 'WHOLE'
    expect(await readOwed('thread', 'a')).toBe('whole')
    expect(keeps[1]!.mark).toMatchObject({ verdict: 'whole' })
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

const HOUR = 3_600_000
const passOf = (now: number) => runOwedReads(now, { tasks: Object.values(tasks) as never })

describe('review round 1 (2026-12-04): each case failed before its fix', () => {
  it('R1: a door read never waits on a background read of the same words; it makes its own capped read and counts its refusal', async () => {
    let release: ((s: string) => void) | undefined
    setAuditReadOverride('whole', () => { calls++; return calls === 1 ? new Promise<string>((r) => { release = r }) : Promise.resolve('MISSING: the three questions') })
    stored.a = card('a')
    const owed = readOwed('report', 'a')
    await vi.waitFor(() => expect(release).toBeDefined())
    const door = await Promise.race([cardNotWholeRefusal(face(), 'report', 'task-a', 'task-a'), new Promise<'waited'>((r) => { setTimeout(() => r('waited'), WHOLE_CAP_MS / 4) })])
    expect(door).not.toBe('waited')
    expect(door).toMatchObject({ refusal: notWholeRefusal('report', 'the three questions', 1) })
    expect(calls).toBe(2)
    release!('WHOLE')
    expect(await owed).toBe('whole')
  })

  it('R2: a card that stopped asking during the call is told nothing and keeps nothing', async () => {
    stored.a = card('a')
    setAuditReadOverride('whole', async () => { calls++; delete stored.a; return 'MISSING: the three questions' })
    expect(await readOwed('report', 'a')).toBe('gone')
    expect(sends).toEqual([])
    expect(keeps).toEqual([])
  })

  it('rewritten during the call: the old words\' verdict is not told; the new words get their own read', async () => {
    stored.a = card('a')
    setAuditReadOverride('whole', async () => { calls++; if (calls === 1) stored.a = card('a', { face: face(`${POINTING} Reworded.`) }); return 'MISSING: the three questions' })
    expect(await readOwed('report', 'a')).toBe('gone')
    expect(sends).toEqual([])
    expect(keeps).toEqual([])
    expect(await readOwed('report', 'a')).toBe('missing')
    expect(calls).toBe(2)
    expect(sends).toHaveLength(1)
  })

  it('told by the other reader during the call (the thread check): not told twice', async () => {
    stored.a = card('a', { door: 'thread' })
    setAuditReadOverride('whole', async () => { calls++; stored.a = { ...stored.a!, mark: { sig: stored.a!.sig, at: new Date().toISOString(), verdict: 'missing', missing: 'the three questions', told: true } }; return 'MISSING: the three questions' })
    expect(await readOwed('thread', 'a')).toBe('gone')
    expect(sends).toEqual([])
  })

  it(`R3: a model that never answers: each card tried ${OWED_TRIES_IN_A_ROW} times in a row, then once a day, a restart forgetting nothing; no card waits behind the others`, async () => {
    const seen: string[] = []
    setAuditReadOverride('whole', async (input) => { calls++; seen.push(/stuck card \d|late card/.exec(input)?.[0] ?? '?'); throw new Error('the read timed out') })
    // The last in the list's order is the one a pass that always starts at the top would leave out.
    stored.late = card('late', { face: face('late card') })
    for (let i = 0; i < 4; i++) stored[`stuck-${i}`] = card(`stuck-${i}`, { face: face(`stuck card ${i}`) })
    const start = Date.parse('2026-12-04T00:00:00Z')
    let t = start
    const runUntil = async (until: number) => { while (t < until) { await passOf(t); t += 10 * 60_000 } }
    await runUntil(start + 2 * HOUR)
    // Every card read in the first two passes: each pass starts after the card the last one ended on.
    expect(new Set(seen.slice(0, 2 * OWED_PER_PASS))).toEqual(new Set(['late card', 'stuck card 0', 'stuck card 1', 'stuck card 2', 'stuck card 3']))
    // 12 passes in 2 hours: 5 cards x OWED_TRIES_IN_A_ROW calls, not 4 a pass.
    expect(calls).toBe(5 * OWED_TRIES_IN_A_ROW)
    expect(stored['stuck-3']!.mark).toMatchObject({ verdict: 'unread', tries: OWED_TRIES_IN_A_ROW })
    resetOwedReads()
    await runUntil(start + 24 * HOUR)
    expect(calls).toBe(5 * OWED_TRIES_IN_A_ROW)
    // A day after its last try, one more each.
    await runUntil(start + 26 * HOUR)
    expect(calls).toBe(5 * OWED_TRIES_IN_A_ROW + 5)
  }, 30_000)

  it('cards judged for their words take no place in the list: past 60 marked cards, the next one is read', async () => {
    answer = async () => 'WHOLE'
    const at = new Date().toISOString()
    for (let i = 0; i <= 60; i++) {
      const c = card(`c${String(i).padStart(2, '0')}`, { face: face(`${POINTING} ${i}.`) })
      stored[c.ref] = i < 60 ? { ...c, mark: { sig: c.sig, at, verdict: 'whole' } } : c
    }
    expect(await passOf(Date.now())).toBe(1)
    expect(calls).toBe(1)
    expect(stored.c60!.mark).toMatchObject({ verdict: 'whole' })
  })

  it('a pass started while one runs does nothing', async () => {
    let release: ((s: string) => void) | undefined
    setAuditReadOverride('whole', () => { calls++; return new Promise<string>((r) => { release = r }) })
    stored.a = card('a')
    const first = passOf(Date.now())
    await vi.waitFor(() => expect(release).toBeDefined())
    expect(await passOf(Date.now())).toBe(0)
    release!('WHOLE')
    expect(await first).toBe(1)
    expect(calls).toBe(1)
  })

  it('a finished writer is never woken; told only if it reopens while the card still asks, with no second call', async () => {
    tasks['task-b'] = { id: 'task-b', phase: 'COMPLETE' }
    stored.b = card('b', { writer: 'task-b' })
    expect(await readOwed('report', 'b')).toBe('missing')
    expect(sends).toEqual([])
    expect(stored.b!.mark).toMatchObject({ verdict: 'missing', missing: 'the three questions' })
    expect(stored.b!.mark!.told).toBeUndefined()
    // While it is finished, a pass tells and calls nothing, and does not even try it.
    const info = vi.spyOn(log.task, 'info')
    await passOf(Date.now())
    expect(sends).toEqual([])
    expect(info.mock.calls.filter((c) => c[0] === 'card owed: its writer finished, not told')).toEqual([])
    info.mockRestore()
    // Reopened for another reason, its card no longer asking: nothing.
    tasks['task-b'] = { id: 'task-b', phase: 'IN_PROGRESS' }
    const kept = stored.b!
    delete stored.b
    await passOf(Date.now())
    expect(sends).toEqual([])
    // Reopened while the card still asks: told once.
    stored.b = kept
    await passOf(Date.now())
    expect(sends.map((x) => x.sid)).toEqual(['s-task-b'])
    expect(calls).toBe(1)
  })
})

