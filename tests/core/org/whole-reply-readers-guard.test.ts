/**
 * A reply that holds an opening line (experiment threads_card_stream; lib/card-pairs.ts) is never
 * filed whole on any card (2026-12-05 review, M1: a pair that went wrong put every thread's words
 * under his message on each card). Its threads' words are read by pairs (lib/card-turn.ts); text
 * outside them, and a pair that went wrong, go on no card.
 *
 * The class, found from the source two ways, so a new member fails here until it is listed with how
 * it keeps an opening reply whole off every card:
 *  - by what it writes (review round 2, L1: a reader outside src/core/org that filed a transcript
 *    row through the store passed a guard that looked for readers by name): every caller anywhere
 *    under src of the doors that file words under his message (threads-store.ts setThreadAnswers,
 *    thread-answer-write.ts setAnswers and fileAnswer, the store's and the model's exports);
 *  - by what it reads: every call of answerOfRow (a transcript row as an answer), every read of
 *    transcript rows for threads (rowsSince, rowsSinceRead, answerPage, buildSessionTranscript under src/core/org), and the
 *    turn's own fallback to its last message (reply-card-earlier.ts).
 * Each reader is run on a turn with his message in the middle of it (round 2, B1: that row cut the
 * walk back to the opening, and the words after it were filed whole on his other thread).
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerOfRow, answersFromRows, turnOpensCards, type AnswerRow } from '../../../src/core/org/thread-answer-rows.js'
import { partsFromTurn } from '../../../src/core/org/reply-card-earlier.js'
import { cardOpenLine, cardTagLine, readCardTags } from '../../../src/lib/card-tag.js'
import { splitInternalLines } from '../../../src/lib/internal-lines.js'
import { afterAll, beforeAll } from 'vitest'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const p = `${dir}/${e.name}`
  if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p)
  return /\.ts$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
})
const codeLines = (f: string) => read(f).split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l))
const callers = (name: string, files: readonly string[]) => files.filter((f) => codeLines(f).some((l) => new RegExp(`\\b${name}\\(`).test(l) && !new RegExp(`function ${name}\\(`).test(l))).sort()

const streamOn = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setCardStream(on) }
beforeAll(() => streamOn(true))
afterAll(() => streamOn(false))

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const SRC = walk('src')

/** Each reader, and how a reply holding an opening line stays whole off every card there. */
const READERS: Record<string, string> = {
  'answerOfRow src/core/org/thread-answer-rows.ts': 'answerAfter: the reply run after his message; answerOfRow refuses a turn whose rows hide an opening line',
  'rowsSinceRead src/core/org/thread-answers.ts': 'answersIn (and rowsSince for the readers below): rows read rich (their hidden lines kept), then answersFromRows through answerOfRow',
  'rowsSince src/core/org/thread-elsewhere.ts': 'inHisChat: only the rows he wrote himself, to prove the words the agent quoted as his answer; never a reply\'s text',
  'rowsSince src/core/topics/topic-replies.ts': 'a topic\'s replies, never a thread\'s answer or part',
  'answerPage src/core/org/thread-chat-answers.ts': 'one chat message by its time, for a list made by hand (step chat_answers): refused when its lines name another card (turnNamesThreads)',
  'answerPage src/core/org/thread-answers.ts': 'rowsSince itself: its pages read rich (sessions/turn-end-transcript.ts answerPage)',
  'buildSessionTranscript src/core/org/reflection/context.ts': 'reflection reads a session to learn from it, never a thread\'s answer',
  'partsFromTurn src/core/org/reply-card-earlier.ts': 'withEarlierParts: the turn read as one (readCardTurn), no last-message fallback when any message opens a card',
}

/** Each caller of a door that files words under his message, and where its words come from. */
const DOORS = ['setThreadAnswers', 'setAnswers', 'fileAnswer'] as const
const WRITERS: Record<string, string> = {
  'setThreadAnswers src/core/org/reply-part-answers.ts': 'filePartAnswers: each line\'s part, read by pairs when the turn opens cards (readCardTurn), never the whole reply',
  'setThreadAnswers src/core/org/thread-answers.ts': 'the transcript\'s answers: answersFromRows, through answerOfRow, which refuses a turn that opened cards',
  'setThreadAnswers src/core/org/thread-handed-settle.ts': 'settleHandedHolds: the answer already standing under his later message on that card, filed again under the handed question it answers; never words read from a chat',
  'setAnswers src/core/org/threads-store.ts': 'setThreadAnswers itself: writes what its callers above give it',
  'fileAnswer src/core/org/thread-chat-answers.ts': 'the step chat_answers, by hand: one chat message whose lines name no other card, under his message that has no answer',
  'fileAnswer src/core/org/thread-answer-write.ts': 'setAnswers itself: one answer per message as given',
  'fileAnswer src/core/org/threads-model.ts': 'updateThread: a thread\'s own summary (a line\'s part or thread_update reply) fills his holding words; never a reply\'s text',
}

describe('every reader that may file a reply whole on a card is known', () => {
  it('found from the source, each listed', () => {
    const found = [
      ...callers('answerOfRow', SRC).map((f) => `answerOfRow ${f}`),
      ...callers('rowsSince', SRC).map((f) => `rowsSince ${f}`),
      ...callers('rowsSinceRead', SRC).map((f) => `rowsSinceRead ${f}`),
      ...callers('answerPage', SRC).map((f) => `answerPage ${f}`),
      ...callers('buildSessionTranscript', SRC.filter((f) => f.startsWith('src/core/org/'))).map((f) => `buildSessionTranscript ${f}`),
      ...callers('partsFromTurn', SRC).map((f) => `partsFromTurn ${f}`),
    ].sort()
    expect(found).toEqual(Object.keys(READERS).sort())
  })

  it('every caller of a door that files words under his message is known, anywhere under src', () => {
    const found = DOORS.flatMap((d) => callers(d, SRC).map((f) => `${d} ${f}`)).sort()
    expect(found).toEqual(Object.keys(WRITERS).sort())
  })

  it('the transcript is read with the lines Walnut hid, so an opening line is seen there', () => {
    expect(read('src/core/org/thread-answers.ts')).toMatch(/answerPage\(sid, \{ since/)
    expect(read('src/core/sessions/turn-end-transcript.ts')).toMatch(/const page: BuildTranscriptOptions = \{ live: true, rich: true,/)
  })
})

describe('each one keeps a reply with an opening line whole off every card', () => {
  const row = (role: string, text: string, hidden?: string, ts = 1): AnswerRow => ({ role, text, timestamp: new Date(Date.UTC(2026, 11, 5, 9, 0, ts)).toISOString(), ...(hidden ? { hidden } : {}) })
  const his = { id: 'tm-1', at: new Date(Date.UTC(2026, 11, 5, 9, 0, 0)).toISOString(), text: 'How tall should the bean poles be?', via: 'chat' as const }
  const opened = [cardOpenLine(A), cardTagLine(A)].join('\n')

  it('answerOfRow: a turn whose rows hide an opening line, in its own row or an earlier one of its run, is no answer', () => {
    const rows = [row('user', his.text, undefined, 0), row('assistant', 'Checking the poles.', cardOpenLine(A), 1), row('assistant', 'Two metres, tied in threes.', cardTagLine(A), 2)]
    expect(turnOpensCards(rows, 2)).toBe(true)
    expect(answerOfRow(rows, 2)).toBeNull()
    // The same reply with only end lines hidden: still no answer, its words are A's part (turnNamesThreads, 2026-12-16);
    // with no card line at all, the answer, whole.
    const plain = [rows[0], row('assistant', 'Two metres, tied in threes.', cardTagLine(A), 2)]
    expect(answerOfRow(plain, 1)).toBeNull()
    const bare = [rows[0], row('assistant', 'Two metres, tied in threes.', undefined, 2)]
    expect(answerOfRow(bare, 1)).toMatchObject({ text: 'Two metres, tied in threes.' })
    // An opening of an earlier turn, behind his message, is not this turn's.
    const earlier = [row('assistant', 'Old.', opened, 0), row('user', his.text, undefined, 1), row('assistant', 'New.', undefined, 2)]
    expect(turnOpensCards(earlier, 2)).toBe(false)
  })

  it('answersFromRows: his message under such a turn gets no answer from the transcript', () => {
    const rows = [row('user', his.text, undefined, 1), row('assistant', 'Poles: two metres. Tulips: November.', [cardOpenLine(A), cardOpenLine(B), cardTagLine(A), cardTagLine(B)].join('\n'), 2)]
    const until = { wholeUntil: new Date(Date.UTC(2026, 11, 5, 10)).toISOString() }
    expect(answersFromRows([his], rows, until).size).toBe(0)
    // The same turn with end lines only: still none, the words are A's and B's parts (turnNamesThreads, 2026-12-16).
    const plain = [rows[0], { ...rows[1], hidden: [cardTagLine(A), cardTagLine(B)].join('\n') }]
    expect(answersFromRows([his], plain, until).size).toBe(0)
    // With no card line: the answer (so the row was found, and only the lines kept it off).
    const bare = [rows[0], { ...rows[1], hidden: undefined }]
    expect(answersFromRows([his], bare, until).get('tm-1')).toMatchObject({ text: 'Poles: two metres. Tulips: November.' })
  })

  it('partsFromTurn: a card with no words gets none of the last message when any message of the turn opens a card', () => {
    const card = readCardTags(cardTagLine(B), { reply: true }).cards[0]
    const msgs = [[cardOpenLine(A), 'Poles: two metres.'].join('\n'), 'Tulips go in during November.']
    expect(partsFromTurn([{ ...card, part: '' }], msgs)[0].part).toBe('')
    // With no opening anywhere, today's fallback: the last message whole.
    expect(partsFromTurn([{ ...card, part: '' }], ['Poles: two metres.', 'Tulips go in during November.'])[0].part).toBe('Tulips go in during November.')
  })

  // Review round 2, B1: his message arrives while the turn works (after a tool call), filed on
  // another thread; the words after it are still the turn's, and the turn opened A's words.
  const hidden = (text: string) => splitInternalLines(text)
  const said = (role: string, text: string, ts: number, kind?: string): AnswerRow => {
    const h = role === 'assistant' ? hidden(text) : { text }
    return { role, text: h.text, timestamp: new Date(Date.UTC(2026, 11, 5, 9, 0, ts)).toISOString(), ...(kind ? { kind } : {}), ...(h.hidden ? { hidden: h.hidden } : {}) }
  }
  const mid = { id: 'tm-2', at: new Date(Date.UTC(2026, 11, 5, 9, 0, 3)).toISOString(), text: 'And the tulips?', via: 'chat' as const }
  const midTurn = (later: string): AnswerRow[] => [
    said('user', his.text, 0),
    said('assistant', [cardOpenLine(A), 'Measuring the poles.'].join('\n'), 1),
    said('assistant', 'Bash', 2, 'tool'),
    said('user', mid.text, 3),
    said('assistant', later, 4),
  ]

  it('each reader, on a turn with his message in its middle: nothing of it is filed whole', () => {
    const rows = midTurn(['Two metres, tied in threes.', cardTagLine(A)].join('\n'))
    expect(answerOfRow(rows, 4)).toBeNull()
    const until = { wholeUntil: new Date(Date.UTC(2026, 11, 5, 10)).toISOString() }
    expect(answersFromRows([his, mid], rows, until).size).toBe(0)
    const card = readCardTags(cardTagLine(B), { reply: true }).cards[0]
    expect(partsFromTurn([{ ...card, part: '' }], [[cardOpenLine(A), 'Measuring the poles.'].join('\n'), 'Two metres, tied in threes.'])[0].part).toBe('')
    // The turn before his first message ended on words: a reply of a new turn with no opening is filed as today.
    const next = [...rows, said('user', 'Thanks, and the hose?', 10), said('assistant', 'Fifteen metres.', 11)]
    expect(answerOfRow(next, 6)).toMatchObject({ text: 'Fifteen metres.' })
  })
})
