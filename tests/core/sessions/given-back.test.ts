/**
 * Which decision words he took back had answered, by name (src/core/sessions/given-back.ts askedByRow): read by the rule that says
 * what an answer is, so words typed in another box of the card, thanks and chat lines name none, and neither take his words out of
 * his chat box nor count as his answer. What he answers since is read by the same function (tests/e2e/item-taken-back.test.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-given-back'))

import { answerToOf, askedByRow } from '../../../src/core/sessions/given-back.js'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'

const AT = '2026-01-07T09:00:00.000Z'
const said = (over: Partial<ThreadMessage> & Record<string, unknown> = {}): ThreadMessage =>
  ({ id: 'tm-2', at: AT, text: 'The bark, please.', via: 'follow-up', by: 'human', key: 'qm-1', delivery: { state: 'dropped', at: AT, withdrawn: true }, ...over }) as ThreadMessage
const card = (m: ThreadMessage): OrgThread =>
  ({ id: 'th-garden', title: 'The beds', state: 'needs', ask: 'Peat or bark?', askId: 'ask-garden01', createdAt: AT, updatedAt: AT, messages: [{ id: 'tm-1', at: AT, text: 'Which mulch?', via: 'chat', by: 'human' }, m] }) as unknown as OrgThread
const named = (m: ThreadMessage) => askedByRow([card(m)], 'qm-1')

describe('what words he took back had answered', () => {
  it('his words on the question, taken back by now, name it', () => {
    expect(named(said())).toEqual(['ask-garden01'])
    expect(named(said({ answers: { ask_id: 'ask-garden02' } }))).toEqual(['ask-garden02'])
  })
  it.each([
    ['typed in another box of the card', { re: 'tm-1' }],
    ['kept beside its question', { beside: true }],
    ['thanks', { onQuestion: { askId: 'ask-garden01', thanks: true } }],
    ['on a question the card had replaced by then', { answers: { ask_id: 'ask-garden01', stale: true } }],
    ['typed in the chat', { via: 'chat' }],
    ['of another row', { key: 'qm-9' }],
  ])('none: %s', (_what, over) => expect(named(said(over))).toEqual([]))
  it('another option of a decision he picked on, from its own box, names it', () => {
    expect(named(said({ re: 'tm-1', repick: { askId: 'ask-garden01' } }))).toEqual(['ask-garden01'])
  })
})

it('an answer\'s name is read from a client only whole', () => {
  expect(answerToOf({ kind: 'letter', id: 'l-1', extra: 1 })).toEqual({ kind: 'letter', id: 'l-1' })
  expect(answerToOf({ kind: 'ask', task: 't-1', id: 'ask-1' })).toEqual({ kind: 'ask', task: 't-1', id: 'ask-1' })
  for (const bad of [null, 'letter', { kind: 'note', id: 'x' }, { kind: 'letter' }, { kind: 'choice', id: 'edge' }]) expect(answerToOf(bad)).toBeNull()
})
