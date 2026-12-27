/**
 * Cards of older versions that hold words of the task no message of the list holds (thread-status5.ts unrecordedWords), as those
 * versions stored them; invented garden data. The real server is given them by tests/e2e/phone-decision-stages.test.ts, the store's
 * write by tests/core/org/thread-unrecorded-served.test.ts.
 */
import { answerMark } from '../../src/core/org/answer-mark.js'

type Raw = Record<string, any>
const NOW = Date.now()
/** `ago` minutes before this file was read: one age is one moment. */
export const storedAt = (ago: number) => new Date(NOW - ago * 60_000).toISOString()
const HIS = { acted: { at: storedAt(40), how: 'ack', by: 'human' } }
const reply = (id: string, name: string, ago: number, text: string, from: string, more: Raw = {}) =>
  ({ at: storedAt(ago), text, kind: from === 'answer' ? 'answer' : 'update', from, name, id: `rp-0000000000${id}`, filedAt: storedAt(ago), ...more })
const post = (by: string, text: string, replies?: Raw[]) => ({ text, at: storedAt(90), from: 'node', by, req: 1, round: 'A', ...(replies ? { replies } : {}) })
const his = (id: string, ago: number, text: string, more: Raw) => ({ id: `tm-0000000000${id}`, at: storedAt(ago), text, via: 'chat', req: 2, round: 'A', ...more })
const read = (by: string, text: string) => post(by, text, [reply('0c', 'A1', 90, text, 'opener', HIS)])
const TAP = 'The tap of the water butt is changed and holds. The lid is on.', SEEDS = 'I sorted the seed box: eleven kinds are past their year.'
const LID = 'The lid fits and is on.', HINGE = 'The hinge needs a longer screw.', SORT = 'The labels are written.', LONG = `The hose reaches every bed. ${'It runs along the wall, under the bench and past the shed. '.repeat(6)}`.trim(), LEAK = 'It leaks at the second joint.'
/** What he presses, by its words, and the moment after it. */
export type Press = { text: string; left: string[]; stage: string }
const last = (text: string): Press[] => [{ text, left: [], stage: 'all-acknowledged' }]
export interface StoredRow { name: string; title: string; row: (by: string) => Raw; /** What he has to read, oldest first. */ unread: string[]; /** `status5.unrecorded` as served. */ listed: Raw | undefined; first: string; presses: Press[]; after: string }
export const STORED_ROWS: StoredRow[] = [
  { // A summary, with a message beside it that says one sentence of it.
    name: '6-old-summary', title: 'Fix the water butt', unread: [TAP], listed: { description: 'read' }, first: 'the-old-words-unread', presses: last(TAP), after: 'done',
    row: (by) => ({ title: 'Water butt', state: 'answered', reply: TAP, replyAt: storedAt(30), reply_by: by, opener: read(by, 'I am looking at the water butt.'), messages: [his('a6', 60, 'Is the lid on?', { replies: [reply('0a', 'A1', 50, 'The lid is on.', 'answer', HIS)] })] }),
  },
  { // A first post, on a card still at work.
    name: '6-old-post', title: 'Sort the seed box', unread: [SEEDS], listed: { opener: 'read' }, first: 'the-old-words-unread', presses: last(SEEDS), after: 'wip',
    row: (by) => ({ title: 'Seed box', state: 'working', opener: post(by, SEEDS), messages: [] }),
  },
  { // A first post with an unread update beside it: his press on the update files the post as a message of its own, still his to read.
    name: '6-old-post-beside', title: 'Label the seed box', unread: [SEEDS, SORT], listed: { opener: 'read' }, first: 'both-unread', after: 'wip',
    presses: [{ text: SORT, left: [SEEDS], stage: 'the-newer-acknowledged' }, ...last(SEEDS)],
    row: (by) => ({ title: 'Seed labels', state: 'working', opener: post(by, SEEDS, [reply('0b', 'A2', 60, SORT, 'summary')]), messages: [] }),
  },
  { // An answer kept on his message alone, with a later one beside it: the same.
    name: '6-old-answer', title: 'Fit the lid', unread: [LID, HINGE], listed: { 'tm-0000000000a6': 'read' }, first: 'both-unread', after: 'done',
    presses: [{ text: HINGE, left: [LID], stage: 'the-newer-acknowledged' }, ...last(LID)],
    row: (by) => ({ title: 'The lid', state: 'answered', opener: read(by, 'I am fitting the lid.'), messages: [his('a6', 60, 'Does the lid fit?', { answer: { text: LID, at: storedAt(55) }, answerFiled: answerMark({ text: LID, at: storedAt(55) }), replies: [reply('0a', 'A1', 50, HINGE, 'answer')] })] }),
  },
  { // One long answer to two of his messages, read, kept as a message under the second: no words of their own under the first.
    name: '6-one-answer-twice', title: 'Lay the hose', unread: [LEAK], listed: undefined, first: 'the-later-unread', presses: last(LEAK), after: 'done',
    row: (by) => ({ title: 'The hose', state: 'answered', opener: read(by, 'I am laying the hose.'), messages: [
      his('a6', 62, 'Does it reach the far bed?', { answer: { text: LONG, at: storedAt(55) }, readAt: storedAt(40) }),
      his('b6', 60, 'And the near one?', { answer: { text: LONG, at: storedAt(55) }, readAt: storedAt(40), replies: [reply('0a', 'A1', 55, LONG, 'answer', HIS), reply('0b', 'A2', 45, LEAK, 'answer')] }),
    ] }),
  },
  { // The same answer, which is the card's summary too: it is the message's, never the summary's, for that is what a press on it is taken by.
    name: '6-old-answer-summary', title: 'Hang the gate', unread: [LID, HINGE], listed: { 'tm-0000000000a6': 'read' }, first: 'both-unread', after: 'done',
    presses: [{ text: LID, left: [HINGE], stage: 'the-older-acknowledged' }, ...last(HINGE)],
    row: (by) => ({ title: 'The gate', state: 'answered', reply: LID, replyAt: storedAt(55), reply_by: by, opener: read(by, 'I am fitting the gate.'), messages: [his('a6', 60, 'Does the lid fit?', { answer: { text: LID, at: storedAt(55) }, answerFiled: answerMark({ text: LID, at: storedAt(55) }), replies: [reply('0a', 'A1', 50, HINGE, 'answer')] })] }),
  },
  { // A first post and, an hour later, a summary that says the same: one text to him, two marks to the store.
    name: '6-old-post-summary', title: 'Count the seed box', unread: [SEEDS], listed: { opener: 'read', description: 'read' }, first: 'the-old-words-unread', presses: last(SEEDS), after: 'done',
    row: (by) => ({ title: 'Seed count', state: 'answered', reply: SEEDS, replyAt: storedAt(30), reply_by: by, opener: post(by, SEEDS), messages: [] }),
  },
  { // No number on it yet: the server names none of its words apart, and the card reads it by its old marks.
    name: '6-not-numbered', title: 'Oil the hinge', unread: [LID, HINGE], listed: undefined, first: 'both-unread', after: 'done',
    presses: [{ text: LID, left: [HINGE], stage: 'the-older-acknowledged' }, ...last(HINGE)],
    row: (by) => ({ title: 'The hinge', state: 'answered', reply: HINGE, replyAt: storedAt(30), reply_by: by, messages: [{ ...his('a6', 60, 'Does the lid fit?', { answer: { text: LID, at: storedAt(55) } }), req: undefined, round: undefined }] }),
  },
]
