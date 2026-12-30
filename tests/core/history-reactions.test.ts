/** The emoji of a reply stands on his row, in one parse and in one joined from two (src/core/history-reactions.ts). Invented data. */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { parseSessionMessages } from '../../src/core/session-history.js'
import { joinParsedRows } from '../../src/core/history-parse.js'
import { composeHinted, renderHintBlock } from '../../src/core/hints/hint-format.js'
import { transcriptRowsFromJsonl } from '../../src/core/sessions/transcript-from-jsonl.js'
import { reactedBehind } from '../../src/core/history-reactions.js'

const UP = '\u{1F44D}', LINE = `<walnut-card react="${UP}"/>`
const at = (s: number) => new Date(Date.UTC(2026, 11, 30, 8, 0, s)).toISOString()
let n = 0
const his = (text: string) => ({ type: 'user', uuid: `u${++n}`, sessionId: 's', timestamp: at(n), message: { role: 'user', content: text } })
const says = (text: string) => ({ type: 'assistant', uuid: `a${++n}`, sessionId: 's', timestamp: at(n), message: { id: `m${n}`, role: 'assistant', content: [{ type: 'text', text }] } })
const parse = (...rows: object[]) => parseSessionMessages(rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
const marks = (rows: ReturnType<typeof parse>) => rows.map((r) => [r.role, r.text, r.reactions?.[0]?.emoji])
const NOTE = '<walnut-message kind="peer-note" from="Seed list" from-task="t1">\nThe list is ready.\n</walnut-message>'

describe('the emoji on his row', () => {
  it('a reply of the line alone: his message carries it, and the reply has no row', () => {
    expect(marks(parse(his('I ordered the seeds already'), says(LINE)))).toEqual([['user', 'I ordered the seeds already', UP]])
  })
  it('the emoji first and the answer after it: both are there', () => {
    expect(marks(parse(his('How long is the hose?'), says(LINE), says('It is 15 m.')))).toEqual([['user', 'How long is the hose?', UP], ['assistant', 'It is 15 m.', undefined]])
  })
  it('his newest message takes it, an earlier one does not', () => {
    expect(marks(parse(his('Paint the fence'), says('Done.'), his('Thanks, seen it'), says(LINE))).filter((r) => r[2])).toEqual([['user', 'Thanks, seen it', UP]])
  })
  it('a turn a task\'s note began puts nothing on what he wrote before it', () => {
    expect(marks(parse(his('Paint the fence'), says('Done.'), his(NOTE), says(LINE))).some((r) => r[2])).toBe(false)
  })
  it('a parse whose tail holds only the reply reads as one parse, and the frozen part is not changed', () => {
    const rows = [his('I ordered the seeds already'), says(LINE)]
    const early = parse(rows[0]!), joined = joinParsedRows(early, parse(rows[1]!))
    expect(marks(joined)).toEqual(marks(parse(...rows)))
    expect(early[0]!.reactions).toBeUndefined()
  })
  it('a note and an answer between the parts: a parse in two places it where one parse would, which is nowhere', () => {
    const rows = [his('Paint the fence'), says('Done.'), his(NOTE), says(LINE)]
    const joined = joinParsedRows(parse(rows[0]!, rows[1]!), parse(rows[2]!, rows[3]!))
    expect(marks(joined)).toEqual(marks(parse(...rows)))
    expect(marks(joined).some((r) => r[2])).toBe(false)
    // The answer in the later part ends the search there: the part before it is not asked.
    expect(marks(joinParsedRows(parse(rows[0]!), parse(rows[1]!, rows[2]!, rows[3]!))).some((r) => r[2])).toBe(false)
  })
  it('a line that names a message by its number: that row, across other turns and parts', () => {
    const noted = (text: string, no: number) => his(composeHinted(text, { before: [], after: [renderHintBlock('threads', `filed under thread th-aaaaaaaaaaaa "Fence" as #${no}.`)] }))
    const rows = [noted('Paint the fence', 7), says('Done.'), noted('And the gate', 8), says(`<walnut-card react="${UP}" continues="#7"/>`)]
    const whole = parse(...rows)
    expect(whole.map((r) => r.reactions?.[0]?.emoji)).toEqual([UP, undefined, undefined])
    expect(marks(joinParsedRows(parse(rows[0]!, rows[1]!), parse(rows[2]!, rows[3]!)))).toEqual(marks(whole))
  })
  it('an open chat gets his row again with the rows after it', () => {
    const rows = parse(his('I ordered the seeds already'), says(LINE))
    expect(reactedBehind(rows, 1).map((r) => r.text)).toEqual(['I ordered the seeds already'])
    expect(reactedBehind(parse(his('Hello'), says('Hi.')), 1)).toEqual([])
  })
  it('the phone\'s rows, read from the tail of a session, carry it on the same message', () => {
    const numbered = composeHinted('Which hose fits?', { before: [], after: [renderHintBlock('threads', 'filed under thread th-aaaaaaaaaaaa "Hose" as #7.')] })
    for (const rows of [
      [his('I ordered the seeds already'), says(LINE)],
      [his('How long is the hose?'), says(LINE), says('It is 15 m.')],
      [his('Paint the fence'), says('Done.'), his('Thanks, seen it'), says(LINE)],
      [his('Paint the fence'), says('Done.'), his(NOTE), says(LINE)],
      [his(numbered), says('It is a 13 mm one.'), his('And the tap?'), says(`<walnut-card react="${UP}" continues="#7"/>`)],
    ]) {
      const main = parse(...rows).filter((r) => r.reactions).map((r) => [r.text, r.reactions])
      const tail = transcriptRowsFromJsonl(rows.map((r) => JSON.stringify(r)).join('\n') + '\n').filter((r) => r.reactions).map((r) => [r.text, r.reactions])
      expect(tail).toEqual(main)
    }
  })
})
