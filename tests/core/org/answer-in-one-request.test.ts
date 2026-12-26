/**
 * One answer stands for the questions of one Request (threads_request_response): what he asked in another Request keeps
 * waiting until an answer is filed under it or names it (2026-12-26: he asked in two Requests, the agent answered the
 * second, and the first lost its "No reply yet"). Every door that files one answer under several of his messages is here:
 * the turn's end line, the live card, the chat's whole reply and the agent's own summary. The running session:
 * tests/e2e/unanswered-live.test.ts. Invented garden data.
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { answersFromRows } from '../../../src/core/org/thread-answer-rows.js'
import { answerStands } from '../../../src/core/org/request-groups.js'
import { updateThread, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { requestSwitches } from '../../helpers/request-page.js'
import { liveAnswers } from '../../../web/src/components/org/card-live-thread'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const ID = 'th-0000000bed01'
const said = (n: number, min: number) => ({ id: `rp-0000000bed0${n}`, name: `A${n}`, at: at(min), filedAt: at(min), kind: 'answer', text: `Answer ${n}.`, from: 'answer', placed: true, acted: { how: 'ack', at: at(min + 1) } })
const first = (n: number, min: number, asks: string) => ({ id: `tm-0000000bed0${n}`, at: at(min), text: asks, asks, via: 'chat', readsNothing: true, req: n, round: 'A', answer: { text: `Answer ${n}.`, at: at(min + 1), part: true }, replies: [said(n, min + 1)] })
/** Two Requests with their answers, then what he asked from the Reply of each: `far` in the first, `near` in the second. */
const beds = (more: object = {}): ThreadsFile => ({ version: 1, taskId: 'lead-1', threads: [{
  id: ID, title: 'Two beds', titled: true, state: 'working', createdAt: at(0), updatedAt: at(20), messages: [
    first(1, 1, 'Does the far bed get sun?'), first(2, 3, 'Does the near bed drain?'),
    { id: 'tm-far', at: at(10), text: 'how wide is it', via: 'follow-up', re: 'tm-0000000bed01', sameAs: 'tm-0000000bed01', readsNothing: true, ownAnswer: true, req: 3, round: 'C', sid: 'S1' },
    { id: 'tm-near', at: at(12), text: 'how deep is it', via: 'follow-up', re: 'tm-0000000bed02', sameAs: 'tm-0000000bed02', readsNothing: true, ownAnswer: true, req: 4, round: 'D', sid: 'S1', ...more },
  ] }] }) as unknown as ThreadsFile
const only = (f: ThreadsFile): OrgThread => f.threads[0]!
const WORDS = 'It is two feet deep, with clay below.'
const lineOf = (f: ThreadsFile, after: number, line: object = {}) => partAnswers(f, [{ thread: ID, part: WORDS, state: 'answered', ...line } as never], () => true, { after: at(after), upTo: at(20) }, at(20)).flatMap((p) => p.messages)

beforeEach(() => requestSwitches(true))
afterEach(() => requestSwitches(false))

it('the turn\'s end files its line under the newest question\'s Request, though the turn read both', () => {
  expect(lineOf(beds(), 9)).toEqual(['tm-near'])
})
it('a later turn with no question of its own names none: of the two that wait it answers neither, and one that waits alone it answers', () => {
  expect(lineOf(beds(), 15)).toEqual([])
  const one = beds()
  one.threads[0]!.messages = one.threads[0]!.messages.filter((m) => m.id !== 'tm-near')
  expect(lineOf(one, 15)).toEqual(['tm-far'])
})
it('a question the line names is answered, and one it does not name is not', () => {
  expect(lineOf(beds(), 15, { continues: [3] })).toEqual(['tm-far'])
  expect(lineOf(beds(), 9, { continues: [3] })).toEqual(['tm-far'])
  expect(lineOf(beds(), 9, { continues: [3, 4] })).toEqual(['tm-far', 'tm-near'])
})
it('two questions of one Request share the answer', () => {
  expect(lineOf(beds({ re: 'tm-0000000bed01', sameAs: 'tm-0000000bed01' }), 9)).toEqual(['tm-far', 'tm-near'])
})
it('the live card draws the words where the turn\'s end files them', () => {
  expect(liveAnswers(only(beds()) as never, 'S1', undefined, true).map((m) => m.id)).toEqual(['tm-near'])
})
it('the agent\'s own summary, which names none, goes under neither of the two that wait', () => {
  const t = updateThread(beds(), ID, { reply: WORDS, state: 'answered' }, 'task:lead-1', at(21), { sid: 'S1', host: '__local__' } as never, { readTo: at(15) }).thread
  expect(t.messages.map((m) => m.answer?.text)).toEqual(['Answer 1.', 'Answer 2.', undefined, undefined])
})
it('one chat reply to two messages is the answer of the newer Request, also once that one holds it', () => {
  const rows = [
    { role: 'user', sentBy: 'person', text: 'how wide is it', timestamp: at(10) },
    { role: 'user', sentBy: 'person', text: 'how deep is it', timestamp: at(12) },
    { role: 'assistant', text: WORDS, timestamp: at(14) },
  ] as never
  const t = only(beds()), stands = answerStands(t as never)
  const read = (ms: ThreadMessage[], apart?: (a: string, b: string) => boolean) => [...answersFromRows(ms, rows, { wholeUntil: at(20), ...(apart ? { apart } : {}) }).keys()]
  const his = t.messages.slice(2)
  expect(read(his)).toEqual(['tm-far', 'tm-near'])
  expect(read(his, (a, b) => !stands(a, b))).toEqual(['tm-near'])
  expect(read([his[0]!, { ...his[1]!, answer: { text: WORDS, at: at(14) } }], (a, b) => !stands(a, b))).toEqual([])
})
it('with the experiment off both take the answer, as before', () => {
  requestSwitches(false)
  expect(lineOf(beds(), 9)).toEqual(['tm-far', 'tm-near'])
})
