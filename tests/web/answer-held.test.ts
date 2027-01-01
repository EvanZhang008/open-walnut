/**
 * The card above a chat stays on the question he answers while another one comes beside it (web/src/components/org/answer-held.ts).
 * In a browser, on a real session: tests/e2e/browser/thread-decision-next-question.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { answerRows, asksOther, writtenRows } from '../../web/src/components/org/answer-held'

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

describe('the card he writes on', () => {
  const other = thread('th-2', dig, [dig]), over = { closed: { how: 'dropped', at: dig.at, by: 'agent', why: 'The task asks you something else now.' }, by: 'agent', updatedAt: dig.at }
  const closed = thread('th-1', bark, [bark], over)
  it.each([
    ['closed', closed],
    ['moved to another task', thread('th-1', bark, [bark], { ...over, movedTo: { task: 't-2', title: 'Beds', at: dig.at, by: 'agent' } })],
    ['asked no more', thread('th-1', bark, [bark], { state: 'working', ask: undefined, askId: undefined, by: 'agent', updatedAt: dig.at })],
  ])('stays as drawn when another\'s write has it %s, in its place, and what came beside it is there too', (_what, now) => {
    expect(writtenRows([now, other], [first], yes)).toEqual([first, other])
    expect(writtenRows([other, now], [first], yes)).toEqual([other, first])
  })
  it('of a task below stays in its place when the list holds it no more', () => {
    const below = { ...first, owner: { task_id: 't-2', title: 'Beds' } } as OrgThread
    expect(writtenRows([other], [below, other], yes)).toEqual([below, other])
  })
  it.each([
    ['he writes nothing on it', closed, () => false],
    ['he closed it himself', thread('th-1', bark, [bark], { ...over, closed: { ...over.closed, by: 'human' } }), yes],
    ['it was merged into another, which draws his words', thread('th-1', bark, [bark], { ...over, mergedInto: { thread: 'th-2', title: 'Dig', at: dig.at, by: 'agent' } }), yes],
    ['only its words changed', thread('th-1', bark, [{ ...bark, text: 'About the bark, with prices' }], { by: 'agent', updatedAt: dig.at }), yes],
  ])('is the live one, in the same list, when %s', (_what, now, writes) => { const rows = [now, other]; expect(writtenRows(rows, [first], writes)).toBe(rows) })
  it('stays as drawn when its thread asks by itself what its task asked, as the task asks another beside it', () => {
    const asked = { ...first, heldAsk: { id: 'bark', ask: bark.ask, at: bark.at } } as unknown as OrgThread, rows = [first, other]
    expect(writtenRows(rows, [asked], yes)).toEqual([asked, other])
    expect(writtenRows(rows, [asked], () => false)).toBe(rows)
  })
  it('is let go with the next look once his words went', () => {
    const rows = [closed, other], held = writtenRows(rows, [first], yes)
    expect(held).toEqual([first, other])
    expect(writtenRows(rows, held, () => false)).toBe(rows)
  })
})
