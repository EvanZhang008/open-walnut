/**
 * Every answer of his to the question a task's report asks is told to its session one way: as a press
 * (org/thread-pressed.ts), or as words that ended the question (report-asks-now.ts endedByLine). The two read a
 * message by the one test, so no answer falls between them and none is told as both. Pure. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { askFormFrom, type AskKind } from '../../../src/core/user-status.js'
import { endedByLine } from '../../../src/core/sessions/report-asks-now.js'
import { formButtons, pressedOnAsk, pressedOnThread } from '../../../src/core/org/thread-pressed.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const ASK = 'Which wood for the fence?', WOODS = ['Oak', 'Pine']
const formOf = (kind: AskKind) => askFormFrom(ASK, kind, WOODS.map((label) => ({ label })))
/** His send names what he pressed, or nothing. */
const named = (words: string, press: boolean) => (press ? { ask: 'ask-aaaaaaaa', pick: words.split('. ')[0]! } : undefined)
const ended = (kind: AskKind, words: string, press = false) => {
  const form = formOf(kind)
  return endedByLine([{ ask: ASK, labels: formButtons(form).map((o) => o.label) }], `Answer to "${form.summary}": ${words}`, named(words, press))
}
const pressed = (kind: AskKind, words: string, press = false) => pressedOnAsk({ askForm: formOf(kind) }, `Answer to "${formOf(kind).summary}": ${words}`, named(words, press))

describe('his answer to the report\'s question is a press or words that ended it, never neither', () => {
  it.each<[AskKind, string, 'press' | 'words', true?]>([
    ['single', 'Oak', 'press'],
    ['single', 'Oak. The front first', 'press', true],
    ['single', 'Oak. The front first', 'words'],
    ['single', 'Oak\n\nis too dark', 'words'],
    ['single', 'Oak, but only the front', 'words'],
    ['single', 'Oak, Pine', 'words'],
    // The label in other letters is his choice too, as the question keeps it.
    ['single', 'oak', 'press'],
    ['single', 'Let us wait', 'words'],
    ['yes_no', 'Yes', 'press'],
    ['yes_no', 'Yes, but not the shed', 'words'],
    ['multi', 'Oak, Pine', 'press', true],
    ['multi', 'Oak, Pine. The front first', 'press', true],
    // Several labels are a choice of each only where the send names them as pressed.
    ['multi', 'Oak, Pine', 'words'],
    ['multi', 'Oak, but only the front', 'words'],
  ])('%s: %s', (kind, words, told, press) => {
    expect(!!pressed(kind, words, press)).toBe(told === 'press')
    expect(ended(kind, words, press)).toHaveLength(told === 'words' ? 1 : 0)
  })

  it('one that begins as a choice is told as maybe his choice', () => {
    expect(ended('yes_no', 'Yes, but not the shed')[0]!.maybeChose).toBe(true)
    expect(ended('yes_no', 'Let us wait')[0]!.maybeChose).toBeUndefined()
  })
})

describe('on the card that holds the task\'s question, several are a press only where the send names them', () => {
  const card = { id: 'th-aaaaaa01', state: 'pending', messages: [], reportAsk: { id: 'ask-aaaaaaaa', at: '2026-12-01T10:00:00.000Z', ask: ASK, options: WOODS, several: true } } as unknown as OrgThread
  it('reads the send\'s own word for it', () => {
    const said = (words: string, by?: 'press' | 'typed') => pressedOnThread(card, `Answer to "${ASK}": ${words}`, undefined, by)
    expect(pressedOnThread(card, 'Oak')?.picked).toEqual(['Oak'])
    expect(said('Oak, but only the front')).toBeUndefined()
    expect(said('Oak, Pine')).toBeUndefined()
    expect(said('Oak, Pine', 'typed')).toBeUndefined()
    expect(said('Oak, Pine', 'press')?.picked).toEqual(['Oak', 'Pine'])
  })
})
