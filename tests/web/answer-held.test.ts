/**
 * The card above a chat stays on the question he answers while another one comes beside it (web/src/components/org/answer-held.ts).
 * In a browser, on a real session: tests/e2e/browser/thread-decision-next-question.spec.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)) }, removeItem: (k: string) => { m.delete(k) }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size } } })
})
import type { OrgThread } from '../../web/src/api/org-threads'
import { answerRows, answersNow, asksOther, writtenRows } from '../../web/src/components/org/answer-held'
import { foldedItems } from '../../web/src/components/actions/SessionActionStrip'
import { askReplyDraftKey, boxReplyDraftKey, keepAsked } from '../../web/src/components/org/thread-box-draft'
import { goneBetween } from '../../web/src/components/org/gone-stay'
import { writeDraft } from '../../web/src/utils/drafts'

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
    expect(writtenRows([now, other], [first], yes, yes)).toEqual([first, other])
    expect(writtenRows([other, now], [first], yes, yes)).toEqual([other, first])
  })
  it('of a task below stays in its place when the list holds it no more', () => {
    const below = { ...first, owner: { task_id: 't-2', title: 'Beds' } } as OrgThread
    expect(writtenRows([other], [below, other], yes, yes)).toEqual([below, other])
  })
  it.each([
    ['he writes nothing on it', closed, () => false],
    ['he closed it himself', thread('th-1', bark, [bark], { ...over, closed: { ...over.closed, by: 'human' } }), yes],
    ['it was merged into another, which draws his words', thread('th-1', bark, [bark], { ...over, mergedInto: { thread: 'th-2', title: 'Dig', at: dig.at, by: 'agent' } }), yes],
    ['only its words changed', thread('th-1', bark, [{ ...bark, text: 'About the bark, with prices' }], { by: 'agent', updatedAt: dig.at }), yes],
  ])('is the live one, in the same list, when %s', (_what, now, writes) => { const rows = [now, other]; expect(writtenRows(rows, [first], writes, writes)).toBe(rows) })
  it('is let go with the next look once his words went', () => {
    const rows = [closed, other], held = writtenRows(rows, [first], yes, yes)
    expect(held).toEqual([first, other])
    expect(writtenRows(rows, held, () => false, () => false)).toBe(rows)
  })
})

describe('the question of a task\'s report, answered in another field since', () => {
  const held = (t: OrgThread, id: string) => ({ ...t, heldAsk: { id, ask: t.ask, at: t.needsAt } }) as unknown as OrgThread
  const no = () => false, asked = held(first, 'bark'), other = thread('th-2', dig, [dig])
  beforeEach(() => localStorage.clear())
  it('stays as drawn while he answers it: the thread asks it by itself, as the report asks another one', () => {
    const rows = [first, other]
    expect(writtenRows(rows, [asked], no, yes)).toEqual([asked, other])
    expect(answerRows(rows, [asked], yes)).toEqual([asked, other])
    expect(writtenRows(rows, [asked], yes, no), 'words for something else on the thread').toBe(rows)
  })
  it('stays too with the next one of the report beside it on the same thread, and says so', () => {
    const rows = [held(both, 'dig')], out = writtenRows(rows, [asked], no, yes)!
    expect(out).toEqual([{ ...asked, waitsToo: 1 }])
    expect(writtenRows(rows, out, no, yes)![0], 'the same row at the next look').toBe(out[0])
    expect(writtenRows([first], out, no, yes), 'and no more once that one is over').toEqual([{ ...asked, waitsToo: 0 }])
  })
  it.each([
    ['the next one of the report took its place on that thread', held(thread('th-1', dig, [bark, dig]), 'dig')],
    ['he answered it in the chat', { ...thread('th-1', bark, [{ ...bark, acted: { how: 'answered', ended: true, at: dig.at } }]), state: 'answered', ask: undefined, askId: undefined, by: 'human', updatedAt: dig.at } as unknown as OrgThread],
  ])('is the live one once %s, whatever he has written', (_what, now) => { const rows = [now]; expect(writtenRows(rows, [asked], yes, yes)).toBe(rows) })
  it('is let go as he answered it in the chat and the agent wrote after it, though a line of his waits in the Reply to another message', () => {
    const his = { id: 'm2', from: 'human', at: dig.at, text: 'Pine bark or oak bark? Pine', answers: { ask_id: 'bark' } }, later = { state: 'answered', ask: undefined, askId: undefined, by: 'agent', updatedAt: dig.at }
    const now = { ...first, ...later, messages: [...first.messages, his] } as unknown as OrgThread, rows = [now]
    expect(writtenRows(rows, [asked], yes, no), 'that line is for something else').toBe(rows)
    expect(writtenRows(rows, [asked], yes, yes), 'nor for words he began for it before he answered').toBe(rows)
    const over = [{ ...first, ...later } as unknown as OrgThread]
    expect(writtenRows(over, [asked], yes, yes), 'over with no answer of his, while he writes one').toEqual([asked])
    expect(writtenRows([{ ...first, closed: { how: 'dropped', at: dig.at, by: 'agent' } } as unknown as OrgThread], [asked], yes, no), 'a closed card takes every line with it').toEqual([asked])
  })
  it('is answered by words for it alone: a line left in the Reply to another message is none', () => {
    writeDraft(boxReplyDraftKey('th-1', 'm1'), 'And the hedge')
    expect(answersNow(asked)).toBe(false)
    const field = askReplyDraftKey('s-1', 'bark')
    writeDraft(field, 'The coarse one')
    keepAsked('th-1', { id: 'ask:bark', ask: bark.ask, question: bark.ask }, field)
    expect(answersNow(asked)).toBe(true)
    expect(answersNow(first), 'as the thread asks it by itself').toBe(true)
  })
})

it('a list asks of no card but one another\'s write took whether he writes on it', () => {
  const rows = Array.from({ length: 60 }, (_, i) => thread(`th-${i}`, bark, [bark])), seen = vi.fn(yes)
  const fresh = rows.map((t, i) => (i === 7 ? { ...t, closed: { how: 'dropped', at: dig.at, by: 'agent' } } : { ...t }) as unknown as OrgThread)
  expect(goneBetween(rows, fresh, seen).map(([t]) => t.id)).toEqual(['th-7'])
  expect(seen).toHaveBeenCalledTimes(1)
})

it('the strip folded to one line names the card he writes on, though its task asks nothing any more', () => {
  const it1 = { id: 'bark', kind: 'ask', summary: bark.ask } as never, it2 = { id: 'dig', kind: 'ask', summary: dig.ask } as never
  expect(foldedItems([], { it: it1, over: true })).toEqual([it1])
  expect(foldedItems([it2], { it: it1, over: true })).toEqual([it1, it2])
  expect(foldedItems([it1], { it: it1, over: false })).toEqual([it1])
  expect(foldedItems([it2], null)).toEqual([it2])
})
