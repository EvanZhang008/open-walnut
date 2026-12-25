/**
 * A status line's newer words go on a card above the result he has not read (experiment
 * threads_line_words_current, src/core/sessions/status-thread-line.ts; 2026-12-01: 91 of 145 silent
 * card lines in two days were a working or waiting line with new words on an answered card he had
 * not read, and one card showed a five-day-old summary for 28 hours).
 *
 *   on       the words, then the unread result whole as the earlier note; state answered; the
 *            result kept on the thread (`wordsOver`), so a second and third line replace only the
 *            words; a whole that does not fit is not written (`kept_result`); words that hold the
 *            result are written alone; once he read it, the ordinary write
 *   off      today: nothing written, the reason counted
 *   the mark valid only while it is the card's write; the normaliser keeps it whole or drops it
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, THREAD_REPLY_MAX, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { hasThreadNews, shownToHim } from '../../../src/core/org/thread-view.js'
import { wordsOverResult } from '../../../src/core/org/thread-words-over.js'
import { withEarlierWhole } from '../../../src/core/org/thread-one-matter.js'
import { lineOutcome, newWords, patchForLine, planThreadWrites, setLineWordsCurrent, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 9, min)).toISOString()
const NODE = 'task:garden-1' as const
const RESULT = 'The balcony gets six hours of sun: basil and thyme go on the rail, mint stays in the shade.'
const HEAD = '**Earlier on this card:**'

afterEach(() => setLineWordsCurrent(false))

/** His question, answered in the chat and summed up on the card, unread. */
function unread(reply = RESULT): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('garden-1'), { text: 'what grows on the balcony?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Herbs that like sun: basil and thyme.', at: at(1) }]])).file
  f = updateThread(f, id, { title: 'Balcony garden', state: 'answered', reply }, NODE, at(2)).file
  return { f, id }
}
const of = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const line = (t: OrgThread, state: StatusThreadLine['state'], progress?: string): StatusThreadLine =>
  ({ id: t.id, title: t.title, state, ...(progress ? { progress } : {}), upTo: t.messages[t.messages.length - 1]?.id ?? '' })
/** One line planned and written the way writeOwnThreads writes it. */
function write(f: ThreadsFile, id: string, state: StatusThreadLine['state'], words: string, when: string): ThreadsFile {
  const p = patchForLine(of(f, id), line(of(f, id), state, words))
  expect(p, words).not.toBeNull()
  return updateThread(f, id, p!, NODE, when, undefined, { line: true }).file
}

describe('with the switch on', () => {
  it('a working or waiting line with new words writes them above the whole result, and the card stays answered and in his sight', () => {
    setLineWordsCurrent(true)
    for (const state of ['working', 'waiting'] as const) {
      const { f, id } = unread()
      const words = state === 'working' ? 'Potting the basil now; the rail planter comes Friday.' : 'Waiting on the rail planter, due Friday.'
      expect(patchForLine(of(f, id), line(of(f, id), state, words))).toEqual({ state: 'answered', reply: `${words}\n\n${HEAD} ${RESULT}`, words_over: RESULT })
      const after = of(write(f, id, state, words, at(10)), id)
      expect(after.wordsOver).toEqual({ result: RESULT, at: at(10), resultAt: at(2) })
      expect(after).toMatchObject({ state: 'answered', reply: `${words}\n\n${HEAD} ${RESULT}` })
      expect(hasThreadNews(after)).toBe(true)
      expect(shownToHim(after, undefined, Date.parse(at(11)))).toBe(true)
    }
  })

  it('a second and a third line replace only the words and keep the same result, never nested', () => {
    setLineWordsCurrent(true)
    let { f, id } = unread()
    const said = ['Potting the basil now.', 'Waiting on the rail planter.', 'The planter came; thyme goes in tomorrow.']
    said.forEach((w, i) => { f = write(f, id, i === 1 ? 'waiting' : 'working', w, at(10 + i)) })
    const t = of(f, id)
    expect(t.reply).toBe(`${said[2]}\n\n${HEAD} ${RESULT}`)
    expect(t.reply!.split(HEAD)).toHaveLength(2)
    // The result keeps its own time, the node's write at minute 2, through every line above it (review r1, item 6).
    expect(t.wordsOver).toEqual({ result: RESULT, at: at(12), resultAt: at(2) })
    // The same words again change nothing.
    expect(lineOutcome(t, line(t, 'working', said[2]))).toEqual({ patch: null, why: 'same' })
  })

  it('the card\'s very words, said again as the result, go with the write, and the summary stays as it is', () => {
    setLineWordsCurrent(true)
    const { f, id } = unread()
    const g = updateThread(f, id, { state: 'working', reply: 'Potting the basil now.' }, NODE, at(5)).file, t = of(g, id)
    expect(patchForLine(t, line(t, 'done', 'Potting the basil now.'))).toMatchObject({ state: 'answered', reply: t.reply })
    // Words that are only a part of the card's say nothing of the whole.
    expect(patchForLine(t, line(t, 'done', 'Potting the basil'))).not.toHaveProperty('reply')
    const after = of(write(g, id, 'done', 'Potting the basil now.', at(10)), id)
    expect([after.reply, after.replyAt]).toEqual([t.reply, t.replyAt])
  })

  it('a result keeps its own line breaks under the words', () => {
    setLineWordsCurrent(true)
    const list = 'Sun on the rail:\n- basil\n- thyme'
    const { f, id } = unread(list)
    expect(patchForLine(of(f, id), line(of(f, id), 'working', 'Potting them now.'))?.reply).toBe(`Potting them now.\n\n${HEAD} ${list}`)
  })

  it('a result too long to keep whole with the words is not written over: kept_result', () => {
    setLineWordsCurrent(true)
    const long = `${'The rail planter holds basil, thyme and chives in a row. '.repeat(34)}End.`
    expect(long.length).toBeLessThan(THREAD_REPLY_MAX)
    const { f, id } = unread(long)
    const words = 'Potting the basil now; the planter came this morning and the soil is in.'
    expect(withEarlierWhole(words, long, THREAD_REPLY_MAX)).toBeNull()
    // The room the words may take, so the session can follow the telling (review r1, item 4).
    const room = THREAD_REPLY_MAX - long.length - HEAD.length - 3
    expect(lineOutcome(of(f, id), line(of(f, id), 'working', words))).toEqual({ patch: null, why: 'kept_result', room })
    expect(withEarlierWhole(words.slice(0, room), long, THREAD_REPLY_MAX)).not.toBeNull()
    expect(withEarlierWhole(`${words.slice(0, room)}x`, long, THREAD_REPLY_MAX)).toBeNull()
  })

  it('a result that fills the card alone leaves the words no room: kept_result, room 0', () => {
    setLineWordsCurrent(true)
    const full = `${'The rail planter holds basil, thyme and chives in a row. '.repeat(35)}End.`.slice(0, THREAD_REPLY_MAX)
    const { f, id } = unread(full)
    expect(lineOutcome(of(f, id), line(of(f, id), 'working', 'Potting the basil now.'))).toEqual({ patch: null, why: 'kept_result', room: 0 })
  })

  it('words that already hold the result are written alone, with no mark', () => {
    setLineWordsCurrent(true)
    const { f, id } = unread()
    const words = `Still potting. ${RESULT}`
    expect(patchForLine(of(f, id), line(of(f, id), 'working', words))).toEqual({ state: 'answered', reply: words })
  })

  it('once he read the result, the ordinary write: the line\'s state and words, no note', () => {
    setLineWordsCurrent(true)
    const { f, id } = unread()
    const read = updateThread(f, id, { known: 'all' }, 'human', at(5)).file
    expect(hasThreadNews(of(read, id))).toBe(false)
    expect(patchForLine(of(read, id), line(of(read, id), 'working', 'Potting the basil now.'))).toEqual({ state: 'working', reply: 'Potting the basil now.' })
  })

  it('a mark another write made stale: the card\'s summary is the result', () => {
    setLineWordsCurrent(true)
    let { f, id } = unread()
    f = write(f, id, 'working', 'Potting the basil now.', at(10))
    // The node's own thread_update writes a new result: the mark no longer holds.
    f = updateThread(f, id, { state: 'answered', reply: 'Basil, thyme and chives are all in the rail planter.' }, NODE, at(20)).file
    expect(wordsOverResult(of(f, id))).toBeUndefined()
    const card = of(f, id).reply!
    const p = patchForLine(of(f, id), line(of(f, id), 'waiting', 'Waiting for the first leaves.'))!
    // Everything he has not read stays: the new result and, if the card still held it, the first one.
    expect(p.reply).toBe(`Waiting for the first leaves.\n\n${HEAD} ${card.replace(`\n\n${HEAD} `, '\n\n')}`)
    expect(p.reply!.split(HEAD)).toHaveLength(2)
  })

  // Review r1, item 1: an unmarked card that reads "R2, with an unread R1 kept as its earlier note"
  // (a node's thread_update, a merge or a fold left it) loses R1 to a line that keeps only R2.
  const R1 = 'Mint goes in the shaded corner pot.'
  const R2 = 'Basil and thyme are in the rail planter.'
  const earlierCard = (marked: boolean): { f: ThreadsFile; id: string } => {
    const { f, id } = unread(`${R2}\n\n${HEAD} ${R1}`)
    const t = of(f, id)
    if (marked) t.wordsOver = { result: `${R2}\n\n${R1}`, at: t.replyAt! }
    return { f, id }
  }

  it('a card that already holds an earlier note keeps all of it under the words, as one note, marked or not', () => {
    setLineWordsCurrent(true)
    for (const marked of [false, true]) {
      const { f, id } = earlierCard(marked)
      const words = 'Watering every second morning now.'
      const p = patchForLine(of(f, id), line(of(f, id), 'working', words))!
      expect(p, `marked ${marked}`).toEqual({ state: 'answered', reply: `${words}\n\n${HEAD} ${R2}\n\n${R1}`, words_over: `${R2}\n\n${R1}` })
      const after = of(write(f, id, 'working', words, at(10)), id)
      expect(after.reply).toContain(R1)
      expect(after.reply).toContain(R2)
      expect(after.reply!.split(HEAD)).toHaveLength(2)
      expect(wordsOverResult(after)).toBe(`${R2}\n\n${R1}`)
      // The next line replaces only the words again.
      const next = patchForLine(after, line(after, 'waiting', 'Waiting for rain.'))!
      expect(next.reply).toBe(`Waiting for rain.\n\n${HEAD} ${R2}\n\n${R1}`)
    }
  })

  it('a card with an earlier note whose whole does not fit with the words is not written: kept_result', () => {
    setLineWordsCurrent(true)
    const long = `${'The rail planter holds basil, thyme and chives in a row. '.repeat(33)}End.`
    const { f, id } = unread(`${long}\n\n${HEAD} ${R1}`)
    // The card holds both; the newest result alone would fit with the words, all of it does not.
    expect(of(f, id).reply).toContain(R1)
    expect(withEarlierWhole('Potting the basil now; the planter came this morning.', long, THREAD_REPLY_MAX)).not.toBeNull()
    expect(lineOutcome(of(f, id), line(of(f, id), 'working', 'Potting the basil now; the planter came this morning.')))
      .toEqual({ patch: null, why: 'kept_result', room: THREAD_REPLY_MAX - `${long}\n\n${R1}`.length - HEAD.length - 3 })
  })
})

describe('the result\'s own time (review r1, item 6)', () => {
  it('a node marking a composed card known never reads its result as read: still news, still in his sight', () => {
    setLineWordsCurrent(true)
    let { f, id } = unread()
    f = write(f, id, 'working', 'Potting the basil now.', at(10))
    // He writes again (another subject) after the line, so the node may mark what he knows.
    f = fileMessage(f, { text: 'is the hose long enough for the far corner?', via: 'chat', at: at(11) }).file
    f = updateThread(f, id, { known: 'all' }, NODE, at(12)).file
    const t = of(f, id)
    expect(t.known?.by).not.toBe('human')
    expect(t.reply).toContain(RESULT)
    expect(hasThreadNews(t)).toBe(true)
    expect(shownToHim(t, undefined, Date.parse(at(13)))).toBe(true)
  })

  it('a line that only moves its words keeps the result\'s time; a stale mark starts again from the card\'s own time', () => {
    setLineWordsCurrent(true)
    let { f, id } = unread()
    f = write(f, id, 'working', 'Potting the basil now.', at(10))
    f = write(f, id, 'waiting', 'Waiting on the planter.', at(20))
    expect(of(f, id).wordsOver?.resultAt).toBe(at(2))
    f = updateThread(f, id, { state: 'answered', reply: 'Basil and thyme are in.' }, NODE, at(30)).file
    f = write(f, id, 'working', 'Watering now.', at(40))
    expect(of(f, id).wordsOver).toMatchObject({ at: at(40), resultAt: at(30) })
    expect(of(f, id).wordsOver?.resultLine).toBeUndefined()
  })
})

describe('with the switch off', () => {
  it('each case writes nothing, as before, and says why', () => {
    const { f, id } = unread()
    for (const state of ['working', 'waiting'] as const) {
      expect(patchForLine(of(f, id), line(of(f, id), state, 'Potting the basil now.'))).toBeNull()
      expect(lineOutcome(of(f, id), line(of(f, id), state, 'Potting the basil now.')).why).toBe('kept_result')
      // Words that hold the result, or no words at all, are no news: nothing to say.
      expect(lineOutcome(of(f, id), line(of(f, id), state)).why).toBe('same')
    }
    const long = unread(`${'The rail planter holds basil, thyme and chives in a row. '.repeat(34)}End.`)
    expect(patchForLine(of(long.f, long.id), line(of(long.f, long.id), 'working', 'Potting the basil now.'))).toBeNull()
    expect(patchForLine(of(f, id), line(of(f, id), 'working', `Still potting. ${RESULT}`))).toBeNull()
  })

  it('the planner gives every line an outcome, in order', () => {
    const { f, id } = unread()
    const t = of(f, id)
    const lines = [line(t, 'working', 'Potting the basil now.'), { ...line(t, 'working', 'x'), id: 'th-000000000000' }, { ...line(t, 'working', 'Later.'), upTo: 'tm-gone' }]
    const plan = planThreadWrites(f, lines, [])
    expect(plan.outcomes.map((o) => [o.id, o.why, o.news])).toEqual([[id, 'kept_result', true], ['th-000000000000', 'no_thread', true], [id, 'he_wrote_since', true]])
    expect(plan.writes).toEqual([])
  })
})

describe('the mark', () => {
  it('holds only while it is the card\'s write and the card shows the result', () => {
    expect(wordsOverResult({ reply: `Now.\n\n${HEAD} ${RESULT}`, replyAt: at(1), wordsOver: { result: RESULT, at: at(1) } })).toBe(RESULT)
    expect(wordsOverResult({ reply: `Now.\n\n${HEAD} ${RESULT}`, replyAt: at(2), wordsOver: { result: RESULT, at: at(1) } })).toBeUndefined()
    expect(wordsOverResult({ reply: 'Now.', replyAt: at(1), wordsOver: { result: RESULT, at: at(1) } })).toBeUndefined()
  })

  it('is read back whole from disk, or dropped when it is not whole', () => {
    const { f, id } = unread()
    const t = of(f, id)
    const kept = normalizeThreads({ threads: [{ ...t, wordsOver: { result: RESULT, at: at(2) } }] }, 'garden-1').threads[0]
    expect(kept.wordsOver).toEqual({ result: RESULT, at: at(2) })
    for (const bad of [{ result: '', at: at(2) }, { result: RESULT }, { result: RESULT, at: 'soon' }, 'x']) {
      expect(normalizeThreads({ threads: [{ ...t, wordsOver: bad }] }, 'garden-1').threads[0].wordsOver).toBeUndefined()
    }
  })

  it('an op\'s words_over is never stored: only a status line writes the mark', () => {
    const { f, id } = unread()
    const op = updateThread(f, id, { state: 'answered', reply: 'Basil is in.', words_over: RESULT }, NODE, at(30)).file
    expect(of(op, id).wordsOver).toBeUndefined()
  })

  it('new words are counted against the words above the result, not the note', () => {
    expect(newWords({ reply: `Potting.\n\n${HEAD} ${RESULT}` }, 'Potting.')).toBe(false)
    expect(newWords({ reply: `Potting.\n\n${HEAD} ${RESULT}` }, 'Waiting.')).toBe(true)
    expect(newWords({ reply: RESULT }, undefined)).toBe(false)
  })
})
