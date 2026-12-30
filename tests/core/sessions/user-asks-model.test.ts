/**
 * The record of the user's unanswered messages in a task's chat (src/core/sessions/user-asks-model.ts).
 * A promise to answer later is not an answer: the question stays owed, and the record keeps it when
 * compaction drops it from the worker's context.
 */
import { describe, it, expect } from 'vitest'
import {
  addAsk, applyOwed, asksToJudge, CLOSED_KEEP_MS, CLOSED_MAX, RECENT_KEEP_MS, emptyUserAsks, JUDGE_MAX, OPEN_MAX, openAsks, OWED_STALE_MS, owedQuestionBlock,
  owedReadback, personWordsText, PERSON_WORDS_SEARCH_MAX, prune, readOwedLine, staleOwed, NO_THREAD_WORDS, type UserAsksFile,
  dueToWake, OPEN_TTL_MS, OWED_WAKE_MS, owedAsks, owedWaker, THREAD_WORD_STATES, type ThreadWord,
} from '../../../src/core/sessions/user-asks-model.js'

const T0 = Date.parse('2026-01-05T08:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

function withAsks(n: number, startMs = T0, stepMs = 60_000): UserAsksFile {
  let f = emptyUserAsks('t1')
  for (let i = 0; i < n; i++) f = addAsk(f, { id: `ua-${String(i).padStart(4, '0')}`, at: iso(startMs + i * stepMs), text: `question ${i}`, via: 'chat' }).file
  return f
}

describe('the user asks a task owes', () => {
  it('a retry of one send is one ask, by its id, or with none by its bytes seconds later; the same words again are two', () => {
    let f = emptyUserAsks('t1')
    f = addAsk(f, { id: 'ua-aaaa', at: iso(T0), text: 'Does the shed need new paint?', via: 'chat', key: 'qm-1' }).file
    expect(addAsk(f, { id: 'ua-bbbb', at: iso(T0 + 90_000), text: 'other words', via: 'chat', key: 'qm-1' }).added).toBe(false)
    // "continue", and again a few seconds later: he wrote both.
    f = addAsk(f, { id: 'ua-cccc', at: iso(T0 + 5_000), text: 'continue', via: 'chat', key: 'qm-2' }).file
    f = addAsk(f, { id: 'ua-dddd', at: iso(T0 + 9_000), text: 'continue', via: 'chat', key: 'qm-3' }).file
    expect(openAsks(f).map((a) => a.id)).toEqual(['ua-aaaa', 'ua-cccc', 'ua-dddd'])
    // An older client names no send.
    const old = (id: string, afterMs: number, text = 'And the fence?') => addAsk(f, { id, at: iso(T0 + afterMs), text, via: 'chat' })
    f = old('ua-eeee', 20_000).file
    expect(old('ua-ffff', 24_000).added).toBe(false)
    expect(old('ua-ffff', 24_000, 'And  the fence?').added).toBe(true)
    expect(old('ua-ffff', 60_000).added).toBe(true)
  })

  it('one button on three cards within a moment is three asks, with ids or without', () => {
    let f = emptyUserAsks('t1')
    const press = (id: string, card: string | undefined, afterMs: number) => addAsk(f, { id, at: iso(T0 + afterMs), text: 'Yes, plant it', via: 'chat', ...(card ? { card } : {}) })
    for (const [id, card] of [['ua-a', 'th-0a1b2c3d4e5f ask-1'], ['ua-b', 'th-5f4e3d2c1b0a ask-1'], ['ua-c', 'th-5f4e3d2c1b0a ask-2']] as const) {
      const r = press(id, card, 1_000)
      expect(r.added, id).toBe(true)
      f = r.file
    }
    expect(press('ua-d', 'th-5f4e3d2c1b0a ask-2', 5_000).added).toBe(false)
    expect(openAsks(f).map((a) => a.id)).toEqual(['ua-a', 'ua-b', 'ua-c'])
  })

  it('the status answer closes what it answered, keeps what it still owes, and leaves an ask it was not shown', () => {
    const f = withAsks(3)
    const shown = asksToJudge(f).slice(0, 2).map((a) => a.id)
    const answer = 'FOR_USER_STATE: working\nFOR_USER_NOW: checking\nFOR_USER_OWED: ua-0001'
    const owed = readOwedLine(answer)
    expect(owed).toEqual(new Set(['ua-0001']))
    const r = applyOwed(f, shown, owed, iso(T0 + 3_600_000))
    expect(r.closed).toEqual(['ua-0000'])
    const byId = Object.fromEntries(r.file.asks.map((a) => [a.id, a]))
    expect(byId['ua-0000']).toMatchObject({ state: 'closed', closedBy: 'report' })
    expect(byId['ua-0001']).toMatchObject({ state: 'open', owedAt: iso(T0 + 3_600_000) })
    expect(byId['ua-0002'].state).toBe('open')
    expect(byId['ua-0002'].owedAt).toBeUndefined()
  })

  it('"none" answers every ask shown; no FOR_USER_OWED line judges nothing', () => {
    const f = withAsks(2)
    const ids = f.asks.map((a) => a.id)
    expect(applyOwed(f, ids, readOwedLine('FOR_USER_OWED: none'), iso(T0)).closed).toEqual(ids)
    expect(readOwedLine('FOR_USER_STATE: done\nFOR_USER_NOW: shipped')).toBeNull()
    expect(applyOwed(f, ids, readOwedLine('FOR_USER_STATE: done'), iso(T0)).closed).toEqual([])
    expect(readOwedLine('**FOR_USER_OWED:** UA-0000, ua-0001.')).toEqual(new Set(['ua-0000', 'ua-0001']))
    // Ids on the lines below the label count, up to the next label.
    expect(readOwedLine('FOR_USER_OWED:\n- ua-0001\n- ua-0002\nFOR_USER_NEXT: ua-0009 later')).toEqual(new Set(['ua-0001', 'ua-0002']))
    // Neither ids nor none: nothing is judged, and no ask still waiting is closed.
    expect(readOwedLine('FOR_USER_OWED: the first one')).toBeNull()
    expect(readOwedLine('FOR_USER_OWED:\nFOR_USER_NEXT: x')).toBeNull()
    expect(applyOwed(f, ids, readOwedLine('FOR_USER_OWED: the first one'), iso(T0)).closed).toEqual([])
  })

  it('the question names his words with ids; at most JUDGE_MAX, the newest', () => {
    const f = withAsks(JUDGE_MAX + 3)
    const asks = asksToJudge(f)
    expect(asks).toHaveLength(JUDGE_MAX)
    expect(asks[asks.length - 1].text).toBe(`question ${JUDGE_MAX + 2}`)
    const block = owedQuestionBlock(asks, T0 + 3_600_000)
    expect(block).toContain(`[${asks[0].id}]`)
    expect(block).toMatch(/FOR_USER_OWED: /)
    expect(block).toMatch(/"I will check" and "on it" are still owed/)
    expect(owedQuestionBlock([], T0)).toBe('')
  })

  it('the readback quotes his words whole, oldest first, and stays within its room', () => {
    let f = emptyUserAsks('t1')
    f = addAsk(f, { id: 'ua-0001', at: iso(T0), text: 'Which sail fits the paper boat marked "It\'s blue"? Sample question one.', via: 'chat' }).file
    f = addAsk(f, { id: 'ua-0002', at: iso(T0 + 60_000), text: 'x'.repeat(1500), via: 'letter', about: 'Shelf labels' }).file
    const text = owedReadback(openAsks(f), T0 + 7 * 3_600_000)
    expect(text.indexOf('Which sail fits the paper boat marked "It\'s blue"? Sample question one.')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('paper boat')).toBeLessThan(text.indexOf('answering your letter "Shelf labels"'))
    expect(text).toContain('7 h ago (2026-01-05 08:00 UTC)')
    const many = withAsks(OPEN_MAX)
    for (const a of many.asks) a.text = 'y'.repeat(1200)
    const cut = owedReadback(openAsks(many), T0, 4_000)
    expect(cut.length).toBeLessThanOrEqual(4_100)
    expect(cut).toMatch(/and \d+ more: walnut tools call open_items '\{"words":"all"\}' reads them/)
  })

  it('stale means owed and older than OWED_STALE_MS; an ask never judged is not stale', () => {
    let f = withAsks(2)
    f = applyOwed(f, [f.asks[0].id], new Set([f.asks[0].id]), iso(T0 + 1000)).file
    expect(staleOwed(f, null, NO_THREAD_WORDS, T0 + OWED_STALE_MS - 1)).toHaveLength(0)
    expect(staleOwed(f, null, NO_THREAD_WORDS, T0 + OWED_STALE_MS + 1).map((a) => a.id)).toEqual([f.asks[0].id])
  })

  it('a week-old ask expires, the open cap expires the oldest, and closed asks are kept a month, then dropped', () => {
    const f = withAsks(OPEN_MAX + 2)
    expect(openAsks(f)).toHaveLength(OPEN_MAX)
    expect(f.asks.filter((a) => a.closedBy === 'expired')).toHaveLength(2)
    const week = prune(f, T0 + 8 * 24 * 3_600_000)
    expect(openAsks(week)).toHaveLength(0)
    // Kept for search well past the readback's two days (a task found by his own words).
    expect(prune(week, T0 + 12 * 24 * 3_600_000).asks).toHaveLength(OPEN_MAX + 2)
    expect(prune(week, T0 + 8 * 24 * 3_600_000 + CLOSED_KEEP_MS + 1).asks).toHaveLength(0)
  })

  // A task must be findable by the words typed in it: a long transcript is indexed only from its last
  // 4 MB, which trigger traffic can fill, so the search document carries these words itself.
  it("his words for the task's search document: every kept one, answered ones too, oldest first, the newest kept", () => {
    let f = emptyUserAsks('t1')
    f = addAsk(f, { id: 'ua-1', at: iso(T0), text: 'sample words one: paper boat, blue sail, lighthouse model', via: 'chat' }).file
    f = addAsk(f, { id: 'ua-2', at: iso(T0 + 3_600_000), text: 'sample words two: oven timer, returns box', via: 'chat' }).file
    f = applyOwed(f, ['ua-1', 'ua-2'], new Set(), iso(T0 + 4_000_000)).file
    expect(openAsks(f)).toHaveLength(0)
    expect(personWordsText(f)).toBe('sample words one: paper boat, blue sail, lighthouse model\nsample words two: oven timer, returns box')
    expect(personWordsText(emptyUserAsks('t1'))).toBe('')
    const many = withAsks(OPEN_MAX, T0, 60_000)
    const long = { ...many, asks: many.asks.map((a) => ({ ...a, text: 'x'.repeat(1_000) + a.id })) }
    const text = personWordsText(long)
    expect(text.length).toBeLessThanOrEqual(PERSON_WORDS_SEARCH_MAX)
    expect(text.endsWith('x'.repeat(1_000) + long.asks[OPEN_MAX - 1].id)).toBe(true)
    expect(text).not.toContain(long.asks[0].id)
  })

  it('a day of many messages is kept whole for a week, then only the newest closed ones', () => {
    // A burst of messages to one task must not push earlier ones out of the day its lead reads.
    const n = CLOSED_MAX * 3
    const asks = Array.from({ length: n }, (_, i) => ({ id: `ua-${i}`, at: iso(T0 + i * 60_000), text: `m${i}`, via: 'chat' as const, state: 'closed' as const, closedAt: iso(T0 + i * 60_000) }))
    const f = { version: 1 as const, taskId: 't1', asks }
    expect(prune(f, T0 + n * 60_000).asks).toHaveLength(n)
    const later = prune(f, T0 + n * 60_000 + RECENT_KEEP_MS).asks
    expect(later.map((a) => a.text)).toEqual(asks.slice(-CLOSED_MAX).map((a) => a.text))
  })

  it('his answer in a prompt is kept, closed at once: it is never owed, nor counted as a request', () => {
    const f = addAsk(withAsks(1), { id: 'ua-q001', at: iso(T0 + 60_000), text: 'Asked: Which one?\nHe answered: the second', via: 'question', key: 'prompt:r1' }).file
    expect(openAsks(f).map((a) => a.id)).toEqual(['ua-0000'])
    expect(f.asks).toHaveLength(2)
    expect(f.filed).toBe(1)
  })
})

// A Threads-keeping worker can owe an ask no thread holds. The thread re-check has no thread to wake it
// about, so the asks' wake must cover that ask, or it stays in the lead's note with nobody woken.
describe('every owed ask has exactly one waker, or is not owed', () => {
  type Waker = 'threads' | 'asks' | null
  // Key: keeps Threads / org on / what a thread says of the ask ('none': no thread holds it).
  const TABLE: Record<string, Waker> = {
    'keeps/on/waits': 'threads', 'keeps/on/answered': null, 'keeps/on/none': 'asks',
    'keeps/off/waits': 'asks', 'keeps/off/answered': null, 'keeps/off/none': 'asks',
    'plain/on/waits': 'asks', 'plain/on/answered': null, 'plain/on/none': 'asks',
    'plain/off/waits': 'asks', 'plain/off/answered': null, 'plain/off/none': 'asks',
  }
  const words: Array<ThreadWord | undefined> = [...THREAD_WORD_STATES, undefined]

  it('the table has one row for every combination, and the rule, owedAsks and dueToWake agree with it', () => {
    let f = withAsks(1)
    const id = f.asks[0].id
    f = applyOwed(f, [id], new Set([id]), iso(T0 + 1000)).file
    const now = T0 + 1000 + OWED_WAKE_MS + 1
    const seen = new Set<string>()
    for (const keepsThreads of [true, false]) {
      for (const orgOn of [true, false]) {
        for (const word of words) {
          const key = `${keepsThreads ? 'keeps' : 'plain'}/${orgOn ? 'on' : 'off'}/${word ?? 'none'}`
          seen.add(key)
          expect(key in TABLE, `no row for ${key}`).toBe(true)
          const task = { keepsThreads, orgOn }
          expect(owedWaker(task, word), key).toBe(TABLE[key])
          const threads = new Map(word ? [[id, word]] : [])
          // Not owed exactly when the rule names no waker; due to the asks' wake exactly when it is the waker.
          expect(owedAsks(f, null, threads, now).length, key).toBe(TABLE[key] === null ? 0 : 1)
          expect(dueToWake(f, null, threads, now, task).length, key).toBe(TABLE[key] === 'asks' ? 1 : 0)
        }
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(TABLE).sort())
  })

  it('an open owed ask past the week is owed to no reader, with no write between', () => {
    let f = withAsks(1)
    const id = f.asks[0].id
    f = applyOwed(f, [id], new Set([id]), iso(T0 + 22_000)).file
    const task = { keepsThreads: false, orgOn: true }
    expect(owedAsks(f, null, NO_THREAD_WORDS, T0 + OPEN_TTL_MS).map((a) => a.id)).toEqual([id])
    expect(staleOwed(f, null, NO_THREAD_WORDS, T0 + OPEN_TTL_MS)).toHaveLength(1)
    expect(dueToWake(f, null, NO_THREAD_WORDS, T0 + OPEN_TTL_MS, task)).toHaveLength(1)
    const later = T0 + OPEN_TTL_MS + 1
    // The file still holds it open: only a write would close it as expired.
    expect(openAsks(f).map((a) => a.id)).toEqual([id])
    expect(owedAsks(f, null, NO_THREAD_WORDS, later)).toEqual([])
    expect(staleOwed(f, null, NO_THREAD_WORDS, later)).toEqual([])
    expect(dueToWake(f, null, NO_THREAD_WORDS, later, task)).toEqual([])
  })
})
