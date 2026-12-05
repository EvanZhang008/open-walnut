/**
 * A reply that holds an opening line (experiment threads_card_stream; lib/card-pairs.ts) is never
 * filed whole on any card (2026-12-05 review, M1: a pair that went wrong put every thread's words
 * under his message on each card). Its threads' words are read by pairs (lib/card-turn.ts); text
 * outside them, and a pair that went wrong, go on no card.
 *
 * The class: every reader that turns a reply's whole text into a thread's answer or part. Its
 * members come from the source: every call of answerOfRow (a transcript row as an answer), every
 * read of transcript rows for threads (rowsSince, buildSessionTranscript under src/core/org), and
 * the turn's own fallback to its last message (reply-card-earlier.ts). A new one fails here until
 * it is listed with how it keeps an opening reply whole off every card; each listed one is run.
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerOfRow, answersFromRows, turnOpensCards, type AnswerRow } from '../../../src/core/org/thread-answer-rows.js'
import { partsFromTurn } from '../../../src/core/org/reply-card-earlier.js'
import { cardOpenLine, cardTagLine, readCardTags } from '../../../src/lib/card-tag.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const p = `${dir}/${e.name}`
  if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p)
  return /\.ts$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
})
const codeLines = (f: string) => read(f).split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l))
const callers = (name: string, files: readonly string[]) => files.filter((f) => codeLines(f).some((l) => new RegExp(`\\b${name}\\(`).test(l) && !new RegExp(`function ${name}\\(`).test(l))).sort()

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const SRC = walk('src')

/** Each reader, and how a reply holding an opening line stays whole off every card there. */
const READERS: Record<string, string> = {
  'answerOfRow src/core/org/thread-answer-rows.ts': 'answerAfter: the reply run after his message; answerOfRow refuses a turn whose rows hide an opening line',
  'answerOfRow src/core/org/thread-answered-check.ts': 'the answered check: answerOfRow refuses it, and the check writes nothing',
  'rowsSince src/core/org/thread-answers.ts': 'answersIn: rows read rich (their hidden lines kept), then answersFromRows through answerOfRow',
  'rowsSince src/core/org/thread-answered-check.ts': 'the answered check reads rows the same way, then answerOfRow',
  'rowsSince src/core/topics/topic-replies.ts': 'a topic\'s replies, never a thread\'s answer or part',
  'buildSessionTranscript src/core/org/thread-answers.ts': 'rowsSince itself, with rich: true',
  'buildSessionTranscript src/core/org/reflection/context.ts': 'reflection reads a session to learn from it, never a thread\'s answer',
  'partsFromTurn src/core/org/reply-card-earlier.ts': 'withEarlierParts: the turn read as one (readCardTurn), no last-message fallback when any message opens a card',
}

describe('every reader that may file a reply whole on a card is known', () => {
  it('found from the source, each listed', () => {
    const found = [
      ...callers('answerOfRow', SRC).map((f) => `answerOfRow ${f}`),
      ...callers('rowsSince', SRC).map((f) => `rowsSince ${f}`),
      ...callers('buildSessionTranscript', SRC.filter((f) => f.startsWith('src/core/org/'))).map((f) => `buildSessionTranscript ${f}`),
      ...callers('partsFromTurn', SRC).map((f) => `partsFromTurn ${f}`),
    ].sort()
    expect(found).toEqual(Object.keys(READERS).sort())
  })

  it('the transcript is read with the lines Walnut hid, so an opening line is seen there', () => {
    expect(read('src/core/org/thread-answers.ts')).toMatch(/buildSessionTranscript\(sid, \{ live: true, rich: true,/)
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
    // The same reply with only end lines hidden: today's answer, whole.
    const plain = [rows[0], row('assistant', 'Two metres, tied in threes.', cardTagLine(A), 2)]
    expect(answerOfRow(plain, 1)).toMatchObject({ text: 'Two metres, tied in threes.' })
    // An opening of an earlier turn, behind his message, is not this turn's.
    const earlier = [row('assistant', 'Old.', opened, 0), row('user', his.text, undefined, 1), row('assistant', 'New.', undefined, 2)]
    expect(turnOpensCards(earlier, 2)).toBe(false)
  })

  it('answersFromRows: his message under such a turn gets no answer from the transcript', () => {
    const rows = [row('user', his.text, undefined, 1), row('assistant', 'Poles: two metres. Tulips: November.', [cardOpenLine(A), cardOpenLine(B), cardTagLine(A), cardTagLine(B)].join('\n'), 2)]
    const until = { wholeUntil: new Date(Date.UTC(2026, 11, 5, 10)).toISOString() }
    expect(answersFromRows([his], rows, until).size).toBe(0)
    // The same turn with no opening line: today's answer (so the row was found, and only the opening kept it off).
    const plain = [rows[0], { ...rows[1], hidden: [cardTagLine(A), cardTagLine(B)].join('\n') }]
    expect(answersFromRows([his], plain, until).get('tm-1')).toMatchObject({ text: 'Poles: two metres. Tulips: November.' })
  })

  it('partsFromTurn: a card with no words gets none of the last message when any message of the turn opens a card', () => {
    const card = readCardTags(cardTagLine(B), { reply: true }).cards[0]
    const msgs = [[cardOpenLine(A), 'Poles: two metres.'].join('\n'), 'Tulips go in during November.']
    expect(partsFromTurn([{ ...card, part: '' }], msgs)[0].part).toBe('')
    // With no opening anywhere, today's fallback: the last message whole.
    expect(partsFromTurn([{ ...card, part: '' }], ['Poles: two metres.', 'Tulips go in during November.'])[0].part).toBe('Tulips go in during November.')
  })
})
