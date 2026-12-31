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
const ended = (kind: AskKind, words: string) => {
  const form = formOf(kind)
  return endedByLine([{ ask: ASK, labels: formButtons(form).map((o) => o.label), ...(kind === 'multi' ? { several: true as const } : {}) }], `Answer to "${form.summary}": ${words}`)
}
const pressed = (kind: AskKind, words: string) => pressedOnAsk({ askForm: formOf(kind) }, `Answer to "${formOf(kind).summary}": ${words}`)

describe('his answer to the report\'s question is a press or words that ended it, never neither', () => {
  it.each<[AskKind, string, 'press' | 'words']>([
    ['single', 'Oak', 'press'],
    ['single', 'Oak. The front first', 'press'],
    ['single', 'Oak, but only the front', 'words'],
    ['single', 'Oak, Pine', 'words'],
    ['single', 'oak', 'words'],
    ['single', 'Let us wait', 'words'],
    ['yes_no', 'Yes', 'press'],
    ['yes_no', 'Yes, but not the shed', 'words'],
    ['multi', 'Oak, Pine', 'press'],
    ['multi', 'Oak, Pine. The front first', 'press'],
    ['multi', 'Oak, but only the front', 'words'],
  ])('%s: %s', (kind, words, told) => {
    expect(!!pressed(kind, words)).toBe(told === 'press')
    expect(ended(kind, words)).toHaveLength(told === 'words' ? 1 : 0)
  })

  it('one that begins as a choice is told as maybe his choice', () => {
    expect(ended('yes_no', 'Yes, but not the shed')[0]!.maybeChose).toBe(true)
    expect(ended('yes_no', 'Let us wait')[0]!.maybeChose).toBeUndefined()
  })
})

describe('on the card that holds the task\'s question, several are a press only where several may be picked', () => {
  const card = (several?: true) => ({ id: 'th-aaaaaa01', state: 'pending', messages: [], reportAsk: { id: 'ask-aaaaaaaa', at: '2026-12-01T10:00:00.000Z', ask: ASK, options: WOODS, ...(several ? { several } : {}) } }) as unknown as OrgThread
  it('reads the card\'s own word for it', () => {
    expect(pressedOnThread(card(), 'Oak')?.picked).toEqual(['Oak'])
    expect(pressedOnThread(card(), `Answer to "${ASK}": Oak, but only the front`)).toBeUndefined()
    // A card stored before it kept the word: labels and nothing else are what he ticked.
    expect(pressedOnThread(card(), `Answer to "${ASK}": Oak, Pine`)?.picked).toEqual(['Oak', 'Pine'])
    expect(pressedOnThread(card(), `Answer to "${ASK}": Oak, Pine\nonly the front`)).toBeUndefined()
    expect(pressedOnThread(card(true), `Answer to "${ASK}": Oak, Pine`)?.picked).toEqual(['Oak', 'Pine'])
    expect(pressedOnThread(card(true), `Answer to "${ASK}": Oak, but only the front`)).toBeUndefined()
  })
})
