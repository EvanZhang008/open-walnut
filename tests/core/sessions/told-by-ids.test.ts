/**
 * A task that may not be told another task's words (src/core/sessions/card-end.ts mayBeToldIn) gets its ids
 * and the call that reads the place, in every sentence that would else say them. The sentences alone, over
 * made-up garden data; that each call works for the task that is told: tests/e2e/ask-card-refiled.test.ts,
 * ask-owner-asks-again.test.ts and ask-standing-ended.test.ts.
 */
import { describe, expect, it } from 'vitest'
import type { Task } from '../../../src/core/types.js'
import { askKey } from '../../../src/core/same-ask.js'
import type { DecisionPointer } from '../../../src/core/org/card-pointer.js'
import { foldAnsweredBody } from '../../../src/core/sessions/ask-answer.js'
import { apartNote, ownerEndLine } from '../../../src/core/sessions/owner-reask.js'
import { endedMarkLine } from '../../../src/core/sessions/standing-ended-mark.js'

const at = '2026-12-24T08:00:00.000Z'
const TITLE = 'Surprise swing'
const ASK = 'Hang the swing in the pear tree?'
const owner = { id: 'own-1', title: TITLE } as Task
const tellsNothing = (text: string) => expect(text).not.toMatch(/swing|pear|Orchard lead|In the pear/i)

describe('a newer card of the owner that ended unread (apartNote)', () => {
  const note = (ended?: { id: string; read?: string }) => apartNote(owner, { how: 'other', named: false, ...(ended ? { ended } : {}) }).body
  it('by its id where it may be told, and with the call that reads it where not', () => {
    const read = 'thread_get {"id":"th-0a0b0c0d","task":"own-1"}'
    expect(note({ id: 'th-0a0b0c0d' })).toContain(' A newer card there (th-0a0b0c0d) ended before Walnut read whether it was your decision.')
    expect(note({ id: 'th-0a0b0c0d', read })).toContain(` A newer card there (th-0a0b0c0d: ${read} reads it) ended before Walnut read whether it was your decision.`)
    expect(note()).not.toContain('A newer card')
    tellsNothing(note({ id: 'th-0a0b0c0d', read }))
  })
})

describe('why its own ask is back, for a task that left it to another (ownerEndLine)', () => {
  const ref = { taskId: 'own-1', askKey: 'k', at } as DecisionPointer
  it('the owner by name, by id with the call, or gone with none', () => {
    expect(ownerEndLine(ref, owner, true)).toBe(`You had left this decision to "${TITLE}" (own-1). That task asks him nothing now, so your own ask is before him again: keep it only if you still need it.`)
    expect(ownerEndLine(ref, owner, false)).toBe('You had left this decision to task own-1 (task_get own-1 reads it). That task asks him nothing now, so your own ask is before him again: keep it only if you still need it.')
    expect(ownerEndLine(ref, undefined, false)).toContain('You had left this decision to task own-1, which is gone. ')
  })
})

describe('its folded ask was answered at another task (foldAnsweredBody)', () => {
  const self = { status_report: { state: 'needs', ask: 'The rope waits for your word.', at } } as unknown as Task
  const fold = { id: 'own-1', title: TITLE, ask: ASK }
  const answer = (by: string, byTitle: string) => ({ ask_answered: { key: askKey(ASK), ask: ASK, text: 'In the pear tree', by, byTitle, at } }) as Task
  const DO = 'Carry on with that answer, and do not ask the user again.'

  it('one that may be told reads the ask, who answered and what', () => {
    expect(foldAnsweredBody(self, fold, answer('lead-1', 'Orchard lead'), true)).toBe([
      `Your ask of the user ("${ASK}") was the same as the one of "${TITLE}" (own-1), beside you in your team, and it was answered there.`,
      'Orchard lead answered it for the user: "In the pear tree".', DO,
    ].join('\n'))
  })

  it.each([
    ['another task answered', answer('lead-1', 'Orchard lead'), 'Another task answered it for the user: read the answer (task_get {"id":"own-1","fields":["ask_answered","asks_answered"]}).'],
    ['he answered, and it is on record', answer('human', 'The user'), 'The user answered it there: read the answer (task_get {"id":"own-1","fields":["ask_answered","asks_answered"]}).'],
    ['he answered in its chat', {} as Task, 'The user answered it there: read the answer (task_history own-1).'],
  ])('one that may not reads its own ask, the id and the call: %s', (_, holder, line) => {
    const body = foldAnsweredBody(self, fold, holder, false)
    expect(body).toBe(['Your ask of the user ("The rope waits for your word.") was the same as the one of the task own-1, beside you in your team, and it was answered there.', line, DO].join('\n'))
    tellsNothing(body)
  })

  it('that task is gone: no call, and nothing to carry on with', () => {
    const body = foldAnsweredBody(self, fold, undefined, false)
    expect(body).toMatch(/\nThat task is gone, so the answer cannot be read\. If you still need it, ask the user yourself, as a new decision\.$/)
    expect(body).not.toMatch(/task_get|task_history|Carry on/)
    tellsNothing(body)
  })

  it('folded over one matter, it is of another team', () => {
    expect(foldAnsweredBody(self, { ...fold, matter: 'GARDEN-12' }, {} as Task, false)).toContain('the task own-1, in another team, and it was answered there.')
  })
})

describe('its decision asked again after the place it left it to ended (endedMarkLine)', () => {
  it.each(['answered', 'spoke'] as const)('the call names the card and its task, else it looks on the reader\'s own Threads: %s', (how) => {
    const mark = { ask: '', with: 'own-1:th-0a0b0c0d', at, node: 'own-1', threadId: 'th-0a0b0c0d', ended: at, how, quiet: true as const }
    const line = endedMarkLine(mark, TITLE)
    expect(line).toContain('(thread_get {"id":"th-0a0b0c0d","task":"own-1"})')
    expect(line).toContain('on the card th-0a0b0c0d of the task own-1')
    tellsNothing(line)
  })
})
