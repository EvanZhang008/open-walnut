/**
 * A decision he made keeps what each choice said (web/src/components/org/request-decided.ts): the detail, the
 * recommended one and his pick, whichever way it was asked. Invented garden words.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'
import { withDecidedQuestions } from '../../web/src/components/org/request-decided'
import type { CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'

const AT = '2026-01-01T09:00:00.000Z', LATER = '2026-01-01T10:00:00.000Z', ASK = 'Sow the beans now, or wait?', WORDS = 'The beds are ready.'
const CHOICES = [{ label: 'Sow now', id: 'now', detail: 'The soil is at 12 degrees', recommended: true as const }, { label: 'Wait', id: 'wait', detail: 'Two weeks, until the frost is over' }]
const LABELS = CHOICES.map((c) => c.label)

/** What the box of the decision draws as its choices, the decision stored as `reply` under his message, which `said` follow. */
const drawn = (reply: object, said: Array<{ text: string; at?: string; answers?: { ask_id: string }; quoted?: true; beside?: true }> = [], beside: object[] = []) => {
  const messages = [
    { id: 'tm-1', at: AT, text: 'What about the beans?', replies: [{ name: 'A1', at: AT, filedAt: AT, kind: 'ask', from: 'ask', text: WORDS, ask: ASK, askId: 'ask-1', ...reply }, ...beside] },
    ...said.map((m, i) => ({ id: `tm-${i + 2}`, at: LATER, ...m })),
  ]
  const t = { id: 'th-1', title: 'Beans', state: 'answered', messages } as unknown as OrgThread
  const box = { key: 'tm-1', kind: 'answer', messages: [messages[0]], text: WORDS, at: AT, ack: null }
  return withDecidedQuestions({ open: [box], earlier: [] } as unknown as CardBoxes<OrgThreadMessage>, t).open[0]!.chose
}

describe('the choices of a decision he made', () => {
  it('his pick on the page: each choice whole, the one he picked named', () => {
    expect(drawn({ options: LABELS, choices: CHOICES, acted: { at: LATER, how: 'choice' } }, [{ text: 'Wait', answers: { ask_id: 'ask-1' } }])).toEqual({ options: CHOICES, pick: 'Wait', change: { re: 'tm-1', replies: ['A1'] }, askId: 'ask-1' })
  })

  it('another option is his to pick until the agent wrote after it', () => {
    const his = { text: 'Wait', answers: { ask_id: 'ask-1' } }, asked = { options: LABELS, choices: CHOICES, acted: { at: LATER, how: 'choice' } }
    expect(drawn(asked, [his])?.change).toBeDefined()
    const wrote = [{ name: 'A2', at: '2026-12-31T10:00:00.000Z', filedAt: '2026-12-31T10:00:00.000Z', kind: 'answer', from: 'answer', text: 'The beans wait.' }]
    expect(drawn(asked, [his], wrote)).toEqual({ options: CHOICES, pick: 'Wait' })
  })

  it('a letter or a Board choice, which has no labels of its own: the pick kept as it was settled, by its id before its label', () => {
    const settled = (pick?: object) => drawn({ choices: CHOICES, acted: { at: LATER, how: 'choice', ...(pick ? { pick } : {}) } })
    expect(settled({ id: 'wait', label: 'Wait' })).toEqual({ options: CHOICES, pick: 'Wait' })
    expect(settled({ id: 'wait', label: 'Sow now' })?.pick).toBe('Wait')
    expect(settled({ label: 'Sow now' })?.pick).toBe('Sow now')
    expect(settled({ id: 'gone', label: 'Gone' })).toEqual({ options: CHOICES })
    // Answered in words of his own: its choices whole, none marked.
    expect(settled()).toEqual({ options: CHOICES })
  })

  it('a letter or a Board choice an older release ended: nothing on the question, his own reply beside it', () => {
    const ended = (by: string) => drawn({ choices: CHOICES }, [], [{ name: 'A2', at: LATER, filedAt: LATER, kind: 'answer', from: 'summary', text: 'You answered: Wait', by, acted: { at: LATER, how: 'reply' } }])
    expect(ended('human')).toEqual({ options: CHOICES })
    // Withdrawn by the one who asked: no decision of his.
    expect(ended('agent')).toBeUndefined()
  })

  it('his words that name an option by its id are that option, on a decision with labels of its own; on a letter only the kept pick is', () => {
    expect(drawn({ options: LABELS, choices: CHOICES, acted: { at: LATER, how: 'choice' } }, [{ text: 'now', answers: { ask_id: 'ask-1' } }])?.pick).toBe('Sow now')
    expect(drawn({ choices: CHOICES, acted: { at: LATER, how: 'choice' } }, [{ text: 'Wait', answers: { ask_id: 'ask-1' } }])).toEqual({ options: CHOICES })
  })

  it('a pick he changed is the one the question keeps, whatever his first message said', () => {
    expect(drawn({ options: LABELS, choices: CHOICES, acted: { at: LATER, how: 'choice', pick: { id: 'now', label: 'Sow now' } } }, [{ text: 'Wait', answers: { ask_id: 'ask-1' } }])?.pick).toBe('Sow now')
  })

  it('chat words the agent quoted name a pick only where the question keeps it: his changed mind marks no older choice, and words beside the question none', () => {
    const words = { acted: { at: LATER, how: 'reply', ended: true }, options: LABELS, choices: CHOICES }, his = { answers: { ask_id: 'ask-1' } }
    expect(drawn(words, [{ text: 'Wait', at: '2026-01-01T09:30:00.000Z', quoted: true, ...his }, { text: 'Sow now\nno, let me think', quoted: true, ...his }])).toEqual({ options: CHOICES })
    expect(drawn({ ...words, acted: { at: LATER, how: 'choice' } }, [{ text: 'Wait', beside: true }])?.pick).toBeUndefined()
  })

  it('a message from before the choices were kept: the names alone', () => {
    expect(drawn({ options: LABELS, acted: { at: LATER, how: 'choice' } }, [{ text: 'Sow now', answers: { ask_id: 'ask-1' } }])).toEqual({ options: [{ label: 'Sow now' }, { label: 'Wait' }], pick: 'Sow now', change: { re: 'tm-1', replies: ['A1'] }, askId: 'ask-1' })
  })

  it('one that still waits on him, and one with no choices, draw none', () => {
    expect(drawn({ options: LABELS, choices: CHOICES })).toBeUndefined()
    expect(drawn({ acted: { at: LATER, how: 'reply' } })).toBeUndefined()
  })
})
