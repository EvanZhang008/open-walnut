/**
 * The card above a chat stays on the question he answers while another one comes beside it (web/src/components/org/answer-held.ts).
 * In a browser, on a real session: tests/e2e/browser/thread-decision-next-question.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { answerRows, asksOther } from '../../web/src/components/org/answer-held'

const ask = (askId: string, text: string, min: number, more: object = {}) => ({ name: `r-${askId}`, kind: 'ask', at: `2026-01-05T10:${String(min).padStart(2, '0')}:00.000Z`, text: `About ${text}`, ask: text, askId, options: [{ label: 'Yes' }, { label: 'No' }], ...more })
const thread = (id: string, own: ReturnType<typeof ask>, replies: object[], more: object = {}) => ({
  id, title: 'The rose bed', state: 'needs', ask: own.ask, askId: own.askId, needsAt: own.at, options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }],
  createdAt: own.at, updatedAt: own.at, messages: [{ id: 'm1', from: 'human', at: '2026-01-05T09:00:00.000Z', text: 'How is the bed?', replies }], ...more,
}) as unknown as OrgThread
const bark = ask('bark', 'Pine bark or oak bark?', 1), dig = ask('dig', 'May I dig out the old bed?', 5), open = { undecided: true, keptOpen: true }
const first = thread('th-1', bark, [bark]), both = thread('th-1', dig, [{ ...bark, ...open }, dig])
const yes = () => true

describe('the row of a question he answers', () => {
  it('stays as drawn while another one comes beside it', () => {
    const other = thread('th-2', dig, [dig])
    expect(asksOther(first, both)).toBe(true)
    expect(answerRows([both, other], [first, other], yes)).toEqual([first, other])
    expect(answerRows([both], [first], yes)![0]).toBe(first)
  })
  it('is the live one, in the same list, when he does not answer it', () => {
    const rows = [both]
    expect(answerRows(rows, [first], () => false)).toBe(rows)
    expect(answerRows(rows, null, yes)).toBe(rows)
  })
  it.each([
    ['he answered it', thread('th-1', dig, [{ ...bark, ...open, acted: { how: 'reply', ended: true, at: dig.at } }, dig])],
    ['the other one took its place', thread('th-1', dig, [bark, dig])],
    ['the thread closed', thread('th-1', dig, [{ ...bark, ...open }, dig], { closed: { at: dig.at } })],
    ['the same question was written again', thread('th-1', bark, [{ ...bark, text: 'About the bark, with prices' }])],
  ])('is the live one once %s', (_what, now) => { const rows = [now]; expect(answerRows(rows, [first], yes)).toBe(rows) })
})
