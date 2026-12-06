/**
 * A merge never takes words off the kept card that the moving card's words do not hold
 * (src/core/org/thread-merge-carry.ts, the one rule for every merge that carries). 2026-12-06: a status
 * answer opened a hidden thread with one line of progress as its first post; Walnut's thread check
 * merged it into an answered card whose result he had not read, and the older rule for two cards the
 * node opened made the progress line the summary: the result left his card. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mergeThreads, normalizeThreads, openThread, emptyThreads, updateThread, type OrgThread, type ThreadsFile, type ThreadState, type ThreadWriter, type MergeOptions } from '../../../src/core/org/threads-model.js'
import { cardSummaryOf, setMergeLossless } from '../../../src/core/org/thread-one-matter.js'
import { hasThreadNews, summaryReadText, summaryUnread } from '../../../src/core/org/thread-view.js'
import { descriptionOf, earlierNoteOf, replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js'

const T0 = Date.parse('2026-11-01T00:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-garden'
const BY = `task:${NODE}` as const
const HEAD = '**Earlier on this card:**'
const RESULT = 'The soil test is back: pH 6.4, low in potassium. Add wood ash to the tomato bed before planting.'
const PROGRESS = 'Checking the compost temperature now.'
const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

afterEach(() => { setMergeLossless(false) })

/** The production shape: an answered card the node opened, its result unread; then a hidden card the status answer opened with one line of progress. */
function productionPair(): { f: ThreadsFile; kept: string; moving: string } {
  let f = openThread(emptyThreads(NODE), { title: 'Soil test', text: 'The soil test kit was sent off.', from: 'task', state: 'answered' }, BY, at(0)).file
  const kept = f.threads[0].id
  f = updateThread(f, kept, { reply: RESULT }, BY, at(10)).file
  f = openThread(f, { title: 'Soil test results', text: PROGRESS, from: 'task', state: 'answered' }, BY, at(30)).file
  const moving = f.threads.find((t) => t.id !== kept)!.id
  // The status answer's new subject opens out of his sight (working), its progress line the first post.
  f = { ...f, threads: f.threads.map((t) => (t.id === moving ? { ...t, state: 'working' as ThreadState } : t)) }
  return { f, kept, moving }
}

describe('the production case: a progress line merged into a card holding a result he has not read', () => {
  const ways: Array<[string, ThreadWriter, MergeOptions, boolean]> = [
    ['Walnut\'s thread check (carry asked)', 'agent', { carry: true }, false],
    ['a node\'s merge, lossless switch off', BY, {}, false],
    ['a node\'s merge, lossless switch on', BY, {}, true],
    ['his own merge', 'human', {}, true],
  ]
  for (const [name, by, opts, lossless] of ways) {
    it(`${name}: the result stays the summary, unread, at its own time; the progress line goes under it`, () => {
      setMergeLossless(lossless)
      const { f, kept, moving } = productionPair()
      const before = f.threads.find((t) => t.id === kept)!
      expect(summaryUnread(before)).toBe(true)
      const t = mergeThreads(f, moving, kept, by, at(32), opts).thread
      expect(t.reply).toBe(`${RESULT}\n\n${HEAD} ${PROGRESS}`)
      expect(t.replyAt).toBe(at(10))
      expect(t.reply_by).toBe(BY)
      expect(t.state).toBe('answered')
      expect(summaryUnread(t)).toBe(true)
      expect(hasThreadNews(t)).toBe(true)
    })
  }
})

describe('the kept summary is never dropped', () => {
  it('two hidden cards the node opened (pending, full summaries): the newer one-line post on top, the summary under it whole', () => {
    const SUMMARY = 'The drip line runs 20 minutes at dawn; the timer battery was replaced and the rain sensor skips wet days.'
    let f = openThread(emptyThreads(NODE), { title: 'Watering', text: 'Set up the drip line.', from: 'task', state: 'answered' }, BY, at(0)).file
    const kept = f.threads[0].id
    f = updateThread(f, kept, { reply: SUMMARY, state: 'pending' }, BY, at(5)).file
    f = openThread(f, { title: 'Watering timer', text: PROGRESS, from: 'task', state: 'answered' }, BY, at(20)).file
    const moving = f.threads.find((t) => t.id !== kept)!.id
    f = { ...f, threads: f.threads.map((t) => (t.id === moving ? { ...t, state: 'working' as ThreadState } : t)) }
    const t = mergeThreads(f, moving, kept, BY, at(21), { carry: true }).thread
    expect(t.reply).toBe(`${PROGRESS}\n\n${HEAD} ${SUMMARY}`)
  })

  it('the kept card\'s own earlier note stays, the moving words added to it', () => {
    let f = openThread(emptyThreads(NODE), { title: 'Seedlings', text: 'Sowed the peppers.', from: 'task', state: 'answered' }, BY, at(0)).file
    const kept = f.threads[0].id
    f = updateThread(f, kept, { reply: `The peppers sprouted.\n\n${HEAD} The seed tray was moved to the warm shelf.` }, BY, at(10)).file
    f = openThread(f, { title: 'Pepper seedlings', text: PROGRESS, from: 'task', state: 'answered' }, BY, at(30)).file
    const moving = f.threads.find((t) => t.id !== kept)!.id
    f = { ...f, threads: f.threads.map((t) => (t.id === moving ? { ...t, state: 'working' as ThreadState } : t)) }
    const t = mergeThreads(f, moving, kept, 'agent', at(31), { carry: true }).thread
    expect(t.reply).toBe(`The peppers sprouted.\n\n${HEAD} The seed tray was moved to the warm shelf.\n\n${PROGRESS}`)
    expect(t.replyAt).toBe(at(10))
  })

  it('a reply\'s part kept whole beside its head stays whole, the moving words in the note beside it', () => {
    const { f, kept, moving } = productionPair()
    const whole = `${RESULT}\n\n${'The bed gets three bags of compost and a layer of straw. '.repeat(40).trim()}`
    const head = whole.slice(0, 1500)
    const parted = { ...f, threads: f.threads.map((t) => (t.id === kept ? { ...t, reply: head, replyIs: 'reply' as const, replyWhole: whole, replyKey: replyKeyOf(head) } : t)) }
    const t = mergeThreads(parted, moving, kept, 'agent', at(32), { carry: true }).thread
    expect(descriptionOf(t)).toBe(whole)
    expect(earlierNoteOf(t)).toBe(PROGRESS)
    expect(t.reply).toContain(PROGRESS)
    expect(t.replyAt).toBe(at(10))
  })
})

describe('an unread result is never put under words that are not one', () => {
  it('a moving result he has not read goes on top of a kept card\'s progress even when older', () => {
    let f = openThread(emptyThreads(NODE), { title: 'Fence', text: 'The fence post is loose.', from: 'task', state: 'answered' }, BY, at(0)).file
    const kept = f.threads[0].id
    f = updateThread(f, kept, { reply: 'Looking for a post driver.', state: 'pending' }, BY, at(20)).file
    f = openThread(f, { title: 'Fence post', text: 'The post is set in concrete; it holds.', from: 'task', state: 'answered' }, BY, at(10)).file
    const moving = f.threads.find((t) => t.id !== kept)!.id
    const t = mergeThreads(f, moving, kept, 'agent', at(21), { carry: true }).thread
    expect(t.reply).toBe(`The post is set in concrete; it holds.\n\n${HEAD} Looking for a post driver.`)
    expect(t.replyAt).toBe(at(10))
  })

  it('a newer moving result he has not read goes on top of the kept one, the kept under it', () => {
    const { f, kept } = productionPair()
    let g = openThread(f, { title: 'Soil fix', text: 'Wood ash went on the bed; the retest reads pH 6.8.', from: 'task', state: 'answered' }, BY, at(40)).file
    const newer = g.threads.find((t) => t.opener?.at === at(40))!.id
    g = { ...g, threads: g.threads.filter((t) => t.state !== 'working') }
    const t = mergeThreads(g, newer, kept, 'agent', at(41), { carry: true }).thread
    expect(t.reply).toBe(`Wood ash went on the bed; the retest reads pH 6.8.\n\n${HEAD} ${RESULT}`)
    expect(t.replyAt).toBe(at(40))
  })
})

// ---- The review of 2026-12-06: each pair it found, in invented words ----

const card = (id: string, o: Partial<OrgThread>): OrgThread => ({ id, title: `Card ${id}`, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(1), by: BY, messages: [], ...o } as OrgThread)
const merge = (from: OrgThread, into: OrgThread, by: ThreadWriter, opts: MergeOptions = {}) => mergeThreads({ version: 1, taskId: NODE, threads: [from, into] }, from.id, into.id, by, at(100), opts).thread
const LONG = (tag: string, n: number) => `${tag}: ${'The bed gets three bags of compost and a layer of straw before frost. '.repeat(Math.ceil(n / 70))}`.slice(0, n).trim()
const POST = { text: 'The soil kit was sent off.', at: at(0), from: 'task' as const, by: BY }

describe('words of a card out of his sight never go above a result on a card he can see', () => {
  // The acknowledged card: it must never come back to review with a line of progress on top.
  const acked = () => card('th-b0b0b0b0b0d3', { opener: POST, reply: RESULT, replyAt: at(10), reply_by: BY, ackedAt: at(15), known: { by: 'human', at: at(15) } })
  const progress = () => card('th-a0a0a0a0a0d3', { state: 'working', opener: { ...POST, text: PROGRESS, at: at(30) } })
  const ways: Array<[string, ThreadWriter, MergeOptions, boolean]> = [
    ['a node\'s merge line, switch on', BY, {}, true],
    ['Walnut\'s carry', 'agent', { carry: true }, true],
    ['his own merge', 'human', {}, false],
    ['a node\'s merge, switch off', BY, {}, false],
  ]
  for (const [name, by, opts, lossless] of ways) {
    it(`${name}: the acknowledged result stays on top, read, at its time; the progress under it`, () => {
      setMergeLossless(lossless)
      const into = acked()
      expect(summaryUnread(into)).toBe(false)
      const t = merge(progress(), into, by, opts)
      expect(t.reply).toBe(`${RESULT}\n\n${HEAD} ${PROGRESS}`)
      expect(t).toMatchObject({ replyAt: at(10), reply_by: BY, state: 'answered' })
      expect(summaryUnread(t)).toBe(false)
      expect(hasThreadNews(t)).toBe(false)
    })
  }
  it('a hidden card\'s newer progress summary goes under a result he read too (Walnut carry)', () => {
    const from = card('th-a0a0a0a0a0a5', { state: 'working', reply: PROGRESS, replyAt: at(30), reply_by: BY })
    const t = merge(from, acked(), 'agent', { carry: true })
    expect(cardSummaryOf(t)).toBe(RESULT)
    expect(summaryUnread(t)).toBe(false)
  })
})

describe('a note a merge adds never makes a summary he read unread again', () => {
  // He wrote "thanks" 8 s after a 130-character result: read. A 200-character note under it must not undo that.
  const SHORT = 'The soil test is back: pH 6.4, low in potassium. Add wood ash to the tomato bed before planting, about two cups per square metre.'
  const thanks = new Date(Date.parse(at(10)) + 8000).toISOString()
  const read = (o: Partial<OrgThread>) => card('th-b0b0b0b0b0d1', { reply: SHORT, replyAt: at(10), reply_by: BY, reactedAt: thanks, messages: [{ id: 'tm-0000000000a1', at: thanks, text: 'thanks', via: 'chat' }] as OrgThread['messages'], ...o })
  it('two cards the node opened (a status merge): older progress under, still read', () => {
    const into = read({ opener: POST })
    expect(summaryUnread(into)).toBe(false)
    const t = merge(card('th-a0a0a0a0a0d1', { state: 'working', opener: { ...POST, text: LONG('Older progress', 200), at: at(5) } }), into, BY)
    expect(t.reply).toContain(LONG('Older progress', 200))
    expect(summaryUnread(t)).toBe(false)
  })
  it('his own question\'s cards on the lossless path (it was unread after the merge before this fix too)', () => {
    const t = merge(card('th-a0a0a0a0a0d2', { state: 'working', reply: LONG('Older progress summary', 200), replyAt: at(5), reply_by: BY }), read({}), 'agent', { carry: true })
    expect(t.reply).toContain(LONG('Older progress summary', 200))
    expect(summaryUnread(t)).toBe(false)
  })
})

describe('a merge never cuts words he has not read', () => {
  const kept = (n: number, o: Partial<OrgThread> = {}) => card('th-b0b0b0b0b0b1', { reply: LONG('Kept result', n), replyAt: at(10), reply_by: BY, ...o })
  it('two unread results too long for one card: Walnut\'s and a node\'s merge are refused, naming both lengths', () => {
    const from = card('th-a0a0a0a0a0a1', { reply: LONG('Moving result', 1900), replyAt: at(20), reply_by: BY })
    for (const [by, opts] of [['agent', { carry: true }], [BY, {}]] as const) {
      setMergeLossless(true)
      expect(() => merge(from, kept(900), by, opts)).toThrow(`carries ${from.reply!.length} characters and th-b0b0b0b0b0b1 ${kept(900).reply!.length}, more than one card holds whole (2000)`)
    }
  })
  it('the same with the moving card\'s first post newer and long (two cards the node opened)', () => {
    const from = card('th-a0a0a0a0a0a3', { opener: { ...POST, text: LONG('Moving first post', 1700), at: at(20) } })
    expect(() => merge(from, kept(1000, { opener: POST }), BY)).toThrow(`carries ${from.opener!.text.length} characters and th-b0b0b0b0b0b1 ${kept(1000).reply!.length},`)
  })
  it('his own merge goes through: the newer whole, as much of the older as fits, with a cut mark', () => {
    const from = card('th-a0a0a0a0a0a1', { reply: LONG('Moving result', 1900), replyAt: at(20), reply_by: BY })
    setMergeLossless(true)
    const t = merge(from, kept(900, { opener: POST }), 'human', {})
    // His own merge of cards he asked carries nothing (as before): give it two node cards instead.
    expect(t.reply).toBe(LONG('Kept result', 900))
    const fromPost = card('th-a0a0a0a0a0a3', { opener: { ...POST, text: LONG('Moving first post', 1700), at: at(20) } })
    const u = merge(fromPost, kept(1000, { opener: POST }), 'human', {})
    expect(u.reply!.startsWith(`${LONG('Moving first post', 1700)}\n\n${HEAD} Kept result: `)).toBe(true)
    expect(u.reply!.endsWith('\u2026')).toBe(true)
    expect(u.reply!.length).toBeLessThanOrEqual(2000)
  })
  it('a long result he already read may be cut under an unread one: the merge goes through', () => {
    const from = card('th-a0a0a0a0a0a1', { reply: LONG('Moving result', 1900), replyAt: at(20), reply_by: BY })
    const t = merge(from, kept(900, { ackedAt: at(12), known: { by: 'human', at: at(12) } }), 'agent', { carry: true })
    expect(cardSummaryOf(t)).toBe(LONG('Moving result', 1900))
    expect(t.reply!.endsWith('\u2026')).toBe(true)
  })
})

describe('a moving unread result on top puts the card in his sight', () => {
  const unread = () => card('th-a0a0a0a0a0e1', { opener: { ...POST, at: at(1) }, reply: 'Frost hit -2 C; the tomatoes need covers tonight.', replyAt: at(20), reply_by: BY })
  for (const state of ['pending', 'working'] as const) {
    it(`a ${state} kept card becomes answered`, () => {
      const t = merge(unread(), card('th-b0b0b0b0b0e1', { state, opener: POST, reply: 'Waiting for the overnight low.', replyAt: at(5), reply_by: BY }), state === 'pending' ? BY : 'agent', { carry: true })
      expect(cardSummaryOf(t)).toBe('Frost hit -2 C; the tomatoes need covers tonight.')
      expect(t.state).toBe('answered')
      expect(hasThreadNews(t)).toBe(true)
    })
  }
  it('a kept card waiting on his decision stays needs', () => {
    const t = merge(unread(), card('th-b0b0b0b0b0e3', { state: 'needs', opener: POST, reply: 'Cover the tomatoes tonight or wait?', replyAt: at(5), reply_by: BY }), BY, { carry: true })
    expect(t.state).toBe('needs')
  })
})

it('with the moving first post on top the newest line stays (the kept card\'s when the moving card has none)', () => {
  const t = merge(card('th-a0a0a0a0a0f1', { opener: { ...POST, text: 'The covers are on the tomatoes.', at: at(30) } }),
    card('th-b0b0b0b0b0f1', { opener: POST, reply: 'Frost is due tonight.', replyAt: at(10), reply_by: BY, ackedAt: at(12), known: { by: 'human', at: at(12) }, latest: 'Frost due tonight', latest_at: at(10) }), BY)
  expect(cardSummaryOf(t)).toBe('The covers are on the tomatoes.')
  expect(t).toMatchObject({ latest: 'Frost due tonight', latest_at: at(10) })
})

// ---- Round 2 of the review: the reading time and the refusal ----

describe('the reading time leaves out only a note of words he had read, or progress', () => {
  const iso = (min: number, sec: number) => new Date(Date.parse(at(min)) + sec * 1000).toISOString()
  it('no merge: a short summary over an unread earlier result, his "ok" 6 s later: still unread', () => {
    const t = card('th-b0b0b0b0b0f4', { reply: `The bed is ready.\n\n${HEAD} ${LONG('An earlier result he never read', 600)}`, replyAt: at(10), reply_by: BY, reactedAt: iso(10, 6), messages: [{ id: 'tm-0000000000b1', at: iso(10, 6), text: 'ok', via: 'chat' }] as OrgThread['messages'] })
    expect(summaryUnread(t)).toBe(true)
    expect(hasThreadNews(t)).toBe(true)
  })
  it('a merge putting a short unread result over a long unread one: his line on the kept card 10 s later reads neither', () => {
    const into = card('th-b0b0b0b0b0f3', { reply: LONG('Kept long result', 1500), replyAt: at(10), reply_by: BY, reactedAt: iso(10, 30), messages: [{ id: 'tm-0000000000b2', at: iso(10, 30), text: 'one question about the bed', via: 'chat' }] as OrgThread['messages'] })
    const from = card('th-a0a0a0a0a0f3', { reply: 'The covers are on.', replyAt: iso(10, 20), reply_by: BY })
    const t = merge(from, into, 'agent', { carry: true })
    expect(cardSummaryOf(t)).toBe('The covers are on.')
    expect(t.seenNote).toBeUndefined()
    expect(summaryUnread(t)).toBe(true)
  })
  it('a progress note under a summary he read is marked, and a later write of the summary leaves the mark stale', () => {
    const into = card('th-b0b0b0b0b0f5', { opener: POST, reply: RESULT, replyAt: at(10), reply_by: BY, ackedAt: at(15), known: { by: 'human', at: at(15) } })
    const t = merge(card('th-a0a0a0a0a0f5', { state: 'working', opener: { ...POST, text: PROGRESS, at: at(30) } }), into, BY)
    expect(t.seenNote).toBe(replyKeyOf(t.reply))
    const f = updateThread({ version: 1, taskId: NODE, threads: [t] }, t.id, { reply: 'The tomato bed got its wood ash.' }, BY, at(110)).file
    expect(f.threads[0].seenNote === replyKeyOf(f.threads[0].reply)).toBe(false)
    expect(summaryReadText(f.threads[0])).toBe(f.threads[0].reply)
  })
})

describe('only an unread result refuses a merge for its length', () => {
  const long = (o: Partial<OrgThread>) => card('th-b0b0b0b0b0f1', { opener: POST, reply: LONG('Kept result', 1972), replyAt: at(10), reply_by: BY, ...o })
  const progress = () => card('th-a0a0a0a0a0f1', { state: 'working', opener: { ...POST, text: 'Checking the compost temperature now.', at: at(30) } })
  const ways: Array<[string, ThreadWriter, MergeOptions]> = [['a status merge line', BY, {}], ['Walnut\'s merge', 'agent', { carry: true }], ['a node\'s merge_into', BY, {}]]
  for (const [name, by, opts] of ways) {
    for (const read of [true, false]) {
      it(`${name}: one line of a hidden card's progress under a 1972-character result he ${read ? 'read' : 'has not read'} goes through, the result whole`, () => {
        setMergeLossless(true)
        const into = long(read ? { ackedAt: at(15), known: { by: 'human', at: at(15) } } : {})
        const t = merge(progress(), into, by, opts)
        expect(cardSummaryOf(t)).toBe(into.reply)
        expect(t.replyAt).toBe(at(10))
        expect(summaryUnread(t)).toBe(!read)
      })
    }
  }
})

// ---- Round 3 of the review: a card the status answer opened as waiting ----

describe('a waiting card\'s words are progress', () => {
  it('a status answer\'s waiting subject is stored pending, and no store writes or reads a waiting state', () => {
    const plan = planThreadWrites(emptyThreads(NODE), [], [{ title: 'Lab report', state: 'waiting', progress: 'Waiting for the lab to email the full report.' }])
    expect(plan.opens.map((o) => o.state)).toEqual(['pending'])
    const f = openThread(emptyThreads(NODE), { title: 'Lab report', text: 'Sent the soil off.', from: 'task', state: 'answered' }, BY, at(0)).file
    expect(() => updateThread(f, f.threads[0].id, { state: 'waiting' as ThreadState }, BY, at(1))).toThrow(/state must be one of/)
    expect(normalizeThreads({ threads: [{ ...f.threads[0], state: 'waiting' }] }, NODE).threads[0].state).toBe('new')
  })
  // The stored shape (pending) and a raw `waiting` a store never writes: the same answer for both.
  for (const state of ['pending', 'waiting'] as ThreadState[]) {
    const waiting = (o: Partial<OrgThread>) => card('th-a0a0a0a0a0h1', { state, opener: { ...POST, text: 'Waiting for the lab to email the full report.', at: at(30) }, ...o })
    const kept = (o: Partial<OrgThread> = {}) => card('th-b0b0b0b0b0h1', { opener: POST, reply: RESULT, replyAt: at(10), reply_by: BY, ...o })
    const acked = { ackedAt: at(15), known: { by: 'human' as const, at: at(15) } }
    it(`P16c/P16d (${state}): his unread result stays on top, unread, at its time; the waiting words under it`, () => {
      setMergeLossless(true)
      for (const [by, opts] of [['agent', { carry: true }], [BY, {}]] as const) {
        const t = merge(waiting({}), kept(), by, opts)
        expect(t.reply).toBe(`${RESULT}\n\n${HEAD} Waiting for the lab to email the full report.`)
        expect(t.replyAt).toBe(at(10))
        expect(summaryUnread(t)).toBe(true)
      }
    })
    it(`P16b (${state}): an acknowledged result stays read; the card does not come back`, () => {
      setMergeLossless(true)
      const t = merge(waiting({}), kept(acked), BY)
      expect(cardSummaryOf(t)).toBe(RESULT)
      expect([summaryUnread(t), hasThreadNews(t)]).toEqual([false, false])
    })
    it(`P16 (${state}): a waiting card's newer summary under an acknowledged result; the card does not come back`, () => {
      const from = card('th-a0a0a0a0a0g2', { state, reply: 'Waiting on the nursery to call back.', replyAt: at(30), reply_by: BY })
      const t = merge(from, kept(acked), 'agent', { carry: true })
      expect(cardSummaryOf(t)).toBe(RESULT)
      expect([summaryUnread(t), hasThreadNews(t)]).toEqual([false, false])
    })
  }
})
