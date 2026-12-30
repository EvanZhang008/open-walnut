/**
 * A status line's newer words go on a card that holds a result he has not read (experiment
 * threads_line_words_current, src/core/sessions/status-thread-line.ts; 2026-12-01: 91 of 145 silent
 * card lines in two days were a working or waiting line with new words on an answered card he had
 * not read, and one card showed a five-day-old summary for 28 hours).
 *
 *   on       the words alone, whatever the result's length; state answered; the card is marked that
 *            they went over a result (`wordsOver`, with the result's own time), which stands as a reply
 *            of its own (tests/core/org/thread-reply-note-store.test.ts); once he read it, the ordinary write
 *   off      today: nothing written, the reason counted
 *   the mark valid only while it is the card's write; the normaliser keeps it whole or drops it
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, THREAD_REPLY_MAX, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { hasThreadNews, shownToHim } from '../../../src/core/org/thread-view.js'
import { heldResult, wordsOverOrigin } from '../../../src/core/org/thread-words-over.js'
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
  it('a working or waiting line with new words writes them alone, and the card stays answered and in his sight', () => {
    setLineWordsCurrent(true)
    for (const state of ['working', 'waiting'] as const) {
      const { f, id } = unread()
      const words = state === 'working' ? 'Potting the basil now; the rail planter comes Friday.' : 'Waiting on the rail planter, due Friday.'
      expect(patchForLine(of(f, id), line(of(f, id), state, words))).toEqual({ state: 'answered', reply: words, words_over: true })
      const after = of(write(f, id, state, words, at(10)), id)
      expect(after.wordsOver).toEqual({ at: at(10), resultAt: at(2) })
      expect(after).toMatchObject({ state: 'answered', reply: words })
      expect(hasThreadNews(after)).toBe(true)
      expect(shownToHim(after, undefined, Date.parse(at(11)))).toBe(true)
    }
  })

  it('a second and a third line replace the words and keep the result\'s own time', () => {
    setLineWordsCurrent(true)
    let { f, id } = unread()
    const said = ['Potting the basil now.', 'Waiting on the rail planter.', 'The planter came; thyme goes in tomorrow.']
    said.forEach((w, i) => { f = write(f, id, i === 1 ? 'waiting' : 'working', w, at(10 + i)) })
    const t = of(f, id)
    expect(t.reply).toBe(said[2])
    // The result keeps its own time, the node's write at minute 2, through every line above it (review r1, item 6).
    expect(t.wordsOver).toEqual({ at: at(12), resultAt: at(2) })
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

  it('a result that fills the card takes no words off a line', () => {
    setLineWordsCurrent(true)
    const { f, id } = unread(`${'The rail planter holds basil, thyme and chives in a row. '.repeat(35)}End.`.slice(0, THREAD_REPLY_MAX))
    expect(lineOutcome(of(f, id), line(of(f, id), 'working', 'Potting the basil now.'))).toEqual({ patch: { state: 'answered', reply: 'Potting the basil now.', words_over: true }, why: 'written' })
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
    expect(wordsOverOrigin(of(f, id))).toBeUndefined()
    f = write(f, id, 'waiting', 'Waiting for the first leaves.', at(30))
    expect(wordsOverOrigin(of(f, id))).toEqual({ at: at(20), line: false })
  })

  it('a card an older build left with the result under its words: new words take its place, the same ones change nothing', () => {
    setLineWordsCurrent(true)
    for (const marked of [false, true]) {
      const { f, id } = unread(`Potting the basil now.\n\n${HEAD} ${RESULT}`)
      if (marked) of(f, id).wordsOver = { result: RESULT, at: of(f, id).replyAt!, resultAt: at(1) }
      expect(heldResult(of(f, id))).toBe(marked ? RESULT : undefined)
      expect(lineOutcome(of(f, id), line(of(f, id), 'working', 'Potting the basil now.'))).toEqual({ patch: null, why: 'same' })
      const after = of(write(f, id, 'working', 'Watering every second morning now.', at(10)), id)
      expect(after.reply).toBe('Watering every second morning now.')
      expect(after.wordsOver).toEqual({ at: at(10), resultAt: marked ? at(1) : at(2) })
    }
  })
})

describe('the result\'s own time (review r1, item 6)', () => {
  it('a node marking a composed card known never reads its result as read: still news, still in his sight', () => {
    setLineWordsCurrent(true)
    let { f, id } = unread()
    f = write(f, id, 'working', 'Potting the basil now.', at(10))
    // He writes his ok in the chat after the line, filed on another card, and the node quotes it: it may mark what he knows.
    const other = fileMessage(f, { text: 'is the hose long enough for the far corner?', via: 'chat', at: at(10.5) })
    f = fileMessage(other.file, { text: 'ok, got it', via: 'chat', threadId: other.thread.id, at: at(11) }).file
    f = updateThread(f, id, { known: 'all', user_words: 'ok, got it' }, NODE, at(12)).file
    const t = of(f, id)
    expect(t.known?.by).not.toBe('human')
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
  it('holds only while it is the card\'s write, and an older one while the card shows its result', () => {
    const composed = `Now.\n\n${HEAD} ${RESULT}`
    expect(heldResult({ reply: composed, replyAt: at(1), wordsOver: { result: RESULT, at: at(1) } })).toBe(RESULT)
    expect(heldResult({ reply: composed, replyAt: at(2), wordsOver: { result: RESULT, at: at(1) } })).toBeUndefined()
    expect(wordsOverOrigin({ reply: 'Now.', replyAt: at(1), wordsOver: { result: RESULT, at: at(1) } })).toBeUndefined()
    expect(wordsOverOrigin({ reply: 'Now.', replyAt: at(1), wordsOver: { at: at(1), resultAt: at(0) } })).toEqual({ at: at(0), line: false })
    expect(wordsOverOrigin({ reply: 'Now.', replyAt: at(2), wordsOver: { at: at(1), resultAt: at(0) } })).toBeUndefined()
  })

  it('is read back whole from disk, or dropped when it is not whole', () => {
    const { f, id } = unread()
    const t = of(f, id)
    const kept = normalizeThreads({ threads: [{ ...t, wordsOver: { result: RESULT, at: at(2) } }] }, 'garden-1').threads[0]
    expect(kept.wordsOver).toEqual({ result: RESULT, at: at(2) })
    expect(normalizeThreads({ threads: [{ ...t, wordsOver: { at: at(2), resultAt: at(1) } }] }, 'garden-1').threads[0].wordsOver).toEqual({ at: at(2), resultAt: at(1) })
    for (const bad of [{ result: '', at: at(2) }, { result: RESULT }, { result: RESULT, at: 'soon' }, 'x']) {
      expect(normalizeThreads({ threads: [{ ...t, wordsOver: bad }] }, 'garden-1').threads[0].wordsOver).toBeUndefined()
    }
  })

  it('an op\'s words_over is never stored: only a status line writes the mark', () => {
    const { f, id } = unread()
    const op = updateThread(f, id, { state: 'answered', reply: 'Basil is in.', words_over: true }, NODE, at(30)).file
    expect(of(op, id).wordsOver).toBeUndefined()
  })

  it('new words are counted against the words above the result, not the note', () => {
    expect(newWords({ reply: `Potting.\n\n${HEAD} ${RESULT}` }, 'Potting.')).toBe(false)
    expect(newWords({ reply: `Potting.\n\n${HEAD} ${RESULT}` }, 'Waiting.')).toBe(true)
    expect(newWords({ reply: RESULT }, undefined)).toBe(false)
  })
})
