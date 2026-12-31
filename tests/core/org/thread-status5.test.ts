/**
 * The five statuses of his thread design (src/core/org/thread-status5.ts; experiment
 * threads_conversation_status): a table over every reply kind x his act x the reply's snooze x the
 * thread's state x closed, each checked against the design's own sentences (the oracle below), then the
 * cases the table does not reach: a decision without choices, the first post, a decision held on the
 * thread, a snoozed thread, a pointer, a thread before numbers, the children seam. Invented garden data.
 */
import { boxWords } from '../../helpers/box-words.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { THREAD_STATES } from '../../../src/core/org/threads-model-facts.js'
import { REPLY_KINDS, type ReplyAct, type ReplyKind, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { askInWords, DECISION_KEY, MESSAGE_STATUSES5, STATUS5_WORDS, THREAD_STATUSES5, messageStatus, status5Of, threadStatus, type MessageStatus5, type ThreadStatus5 } from '../../../src/core/org/thread-status5.js'

const T0 = Date.parse('2026-12-21T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 60 * 60_000
const ASK_ID = 'ask-compost'

const reply = (kind: ReplyKind, extra: Partial<ThreadReply> = {}): ThreadReply => ({
  name: 'A1', id: 'rp-aaaaaaaaaaa1', n: 2, at: at(5), filedAt: at(5), kind, text: `The beds are ${kind}.`, from: kind === 'ask' ? 'ask' : 'answer',
  ...(kind === 'ask' ? { ask: 'Which compost?', options: ['Leaf mould', 'Manure'], askId: ASK_ID } : {}),
  ...extra,
})
const his = (replies: ThreadReply[], extra: Partial<ThreadMessage> = {}): ThreadMessage =>
  ({ id: 'tm-aaaaaa000001', at: at(1), text: 'Which compost for the roses?', via: 'chat', n: 1, req: 1, round: 'A', replies, ...extra } as ThreadMessage)
const thread = (messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id: 'th-aaaaaa000001', title: 'Rose beds', state: 'working', messages, createdAt: at(0), updatedAt: at(5), tno: 1, askId: ASK_ID, ...extra } as OrgThread)

const ACTS: Array<ReplyAct | null> = [null, 'ack', 'reply', 'choice', 'reaction', 'close', 'legacy']
const SNOOZES = ['none', 'future', 'past'] as const
const RANK = (s: ThreadStatus5) => THREAD_STATUSES5.indexOf(s)

/** The design's sentences, written out: what a reply of the node reads as. */
function oracleMessage(kind: ReplyKind, acted: ReplyAct | null, snooze: typeof SNOOZES[number], state: string, closed: boolean): MessageStatus5 {
  const waits = snooze === 'future'
  if (kind === 'ask') {
    // A decision stands until his choice or a close answers it, the thread closes, or the node moves the thread out of needs.
    const stands = !closed && state === 'needs' && acted !== 'choice' && acted !== 'close' && acted !== 'legacy'
    if (stands) return waits ? 'wait' : 'decide'
    return 'acknowledged'
  }
  // Needs you until he acts on it; Snooze puts it aside until its time.
  if (acted) return 'acknowledged'
  return waits ? 'wait' : 'read'
}
/** Closed, or its result is in and read: Done. Handed to someone: Wait. Else the node's work. */
function oracleThread(kind: ReplyKind, m: MessageStatus5, state: string, closed: boolean): ThreadStatus5 {
  // Closed is Done, whatever in it he has not read.
  if (closed) return 'done'
  // One that says needs with no question on record still asks him.
  const own: ThreadStatus5 = state === 'answered' ? 'done' : state === 'pending' ? 'wait' : state === 'needs' && kind !== 'ask' ? 'decide' : 'wip'
  const fromMessage: ThreadStatus5 | null = m === 'acknowledged' ? null : m
  return fromMessage && RANK(fromMessage) < RANK(own) ? fromMessage : own
}

describe('a thread that says needs, with a question in words', () => {
  const words = (extra: Partial<ThreadReply> = {}) => reply('ask', { options: undefined, ask: 'How deep do the roots go?', ...extra })
  const answer = (extra: Partial<ThreadReply> = {}) => reply('answer', { name: 'A2', id: 'rp-aaaaaaaaaaa2', n: 3, at: at(7), filedAt: at(7), ...extra })
  const status = (replies: ThreadReply[]) => status5Of(thread([his(replies)], { state: 'needs' }), NOW).thread

  it('stays his while only the answer beside it is acknowledged, till he acts on the question itself', () => {
    const acked = { acted: { at: at(9), how: 'ack' as const } }
    expect(status([words(), answer(acked)])).toBe('decide')
    expect(status([words({ askId: 'ask-older', ...acked }), words({ name: 'A3', id: 'rp-aaaaaaaaaaa3', n: 4 }), answer(acked)])).toBe('decide')
    expect(status([words(acked), answer(acked)])).not.toBe('decide')
  })

  it('is his with no question stored at all', () => {
    expect(status([])).toBe('decide')
  })
})

describe('the table: every reply kind x act x snooze x state x closed', () => {
  const rows: Array<[string, ThreadStatus5, MessageStatus5, ThreadStatus5, MessageStatus5]> = []
  for (const kind of REPLY_KINDS) for (const acted of ACTS) for (const snooze of SNOOZES) for (const state of THREAD_STATES) for (const closed of [false, true]) {
    const r = reply(kind, {
      ...(acted ? { acted: { at: at(6), how: acted } } : {}),
      ...(snooze === 'none' ? {} : { snoozed: { until: snooze === 'future' ? at(70) : at(30), at: at(6), by: 'human' as const } }),
    })
    const t = thread([his([r])], { state, ...(closed ? { closed: { how: 'acked', at: at(8), by: 'human' } } : {}) } as Partial<OrgThread>)
    const got = status5Of(t, NOW)
    const wantM = oracleMessage(kind, acted, snooze, state, closed)
    rows.push([`${kind} acted=${acted} snooze=${snooze} state=${state} closed=${closed}`, got.thread, got.messages[r.id!]!, oracleThread(kind, wantM, state, closed), wantM])
  }

  it('enumerates every combination', () => {
    expect(rows.length).toBe(REPLY_KINDS.length * ACTS.length * SNOOZES.length * THREAD_STATES.length * 2)
  })
  it('each message and each thread read as the design says', () => {
    const wrong = rows.filter(([, gotT, gotM, wantT, wantM]) => gotT !== wantT || gotM !== wantM).map(([name, gotT, gotM, wantT, wantM]) => `${name}: got ${gotT}/${gotM}, want ${wantT}/${wantM}`)
    expect(wrong).toEqual([])
  })
  it('his own message is never served as handled while nobody answered it, and is acknowledged once nothing waits on it', () => {
    for (const state of THREAD_STATES) {
      const s = status5Of(thread([his([])], { state } as Partial<OrgThread>), NOW)
      expect(s.messages['tm-aaaaaa000001'], state).toBe(s.unanswered?.includes('tm-aaaaaa000001') ? undefined : 'acknowledged')
      expect(status5Of(thread([his([])], { state, closed: { how: 'acked', at: at(9), by: 'human' } } as Partial<OrgThread>), NOW).messages['tm-aaaaaa000001'], `${state}, closed`).toBe('acknowledged')
    }
  })
})

describe('the five and the four', () => {
  it('most urgent first, and his words for each', () => {
    expect([...THREAD_STATUSES5]).toEqual(['decide', 'read', 'wip', 'wait', 'done'])
    expect([...MESSAGE_STATUSES5]).toEqual(['decide', 'read', 'wait', 'acknowledged'])
    expect(THREAD_STATUSES5.map((s) => STATUS5_WORDS[s])).toEqual(['Needs you', 'Needs you', 'WIP', 'Snoozed', 'Done'])
  })
  it('messageStatus reads only the item: his, a decision, an act, a snooze', () => {
    expect(messageStatus({ author: 'him' }, NOW)).toBe('acknowledged')
    expect(messageStatus({ author: 'node', kind: 'update', acted: true }, NOW)).toBe('acknowledged')
    expect(messageStatus({ author: 'node', kind: 'ask', decision: true, acted: true }, NOW)).toBe('decide')
    expect(messageStatus({ author: 'node', kind: 'ask', decision: true, snoozed: { until: at(70) } }, NOW)).toBe('wait')
    expect(messageStatus({ author: 'node', kind: 'answer', acted: true, snoozed: { until: at(70) } }, NOW)).toBe('acknowledged')
    expect(messageStatus({ author: 'node', kind: 'update', snoozed: { until: at(70) } }, NOW)).toBe('wait')
    expect(messageStatus({ author: 'node', kind: 'update', snoozed: { until: at(70) } }, Date.parse(at(70)))).toBe('read')
  })
})

describe('beyond the table', () => {
  it('a question without choices that stands is his to answer; his Acknowledge ends it', () => {
    const r = reply('ask', { options: undefined })
    const s = status5Of(thread([his([r])], { state: 'needs', options: undefined } as Partial<OrgThread>), NOW)
    expect(s.messages[r.id!]).toBe('decide')
    expect(s.thread).toBe('decide')
    const acked = { ...r, acted: { at: at(6), how: 'ack' as const } }
    expect(status5Of(thread([his([acked])], { state: 'needs', options: undefined } as Partial<OrgThread>), NOW).messages[r.id!]).toBe('acknowledged')
  })

  it('a decision whose choices are on the thread for the same decision is his to decide', () => {
    const r = reply('ask', { options: undefined })
    const t = thread([his([r])], { state: 'needs', options: [{ id: 'o1', label: 'Leaf mould' }, { id: 'o2', label: 'Manure' }] } as Partial<OrgThread>)
    expect(status5Of(t, NOW).messages[r.id!]).toBe('decide')
  })

  it('a letter or a Board choice with buttons is his to decide, by the thread its own opener makes; ended, a later question in words is too, and so is a letter with no button', () => {
    const options = [{ id: 'closed', label: 'Keep it closed' }, { id: 'open', label: 'Open it' }]
    const letterOf = (o: typeof options) => openLetterThread({ version: 1, threads: [] } as unknown as ThreadsFile, {
      letter: { id: 'lt-aaaaaa000001', task: 'task-gate', subject: 'Open the garden gate to visitors?', options: o, createdAt: T0 }, by: 'task:task-gate', at: at(0),
    }).thread
    const choice = openChoiceThread({ version: 1, threads: [] } as unknown as ThreadsFile, {
      choice: { board: 'task-nets', id: 'net-when', title: 'When do the cherry nets go up?', options: [{ value: 'now', label: 'Now' }, { value: 'may', label: 'In May' }] }, by: 'task:task-nets', at: at(0),
    }).thread
    for (const [name, t] of [['letter', letterOf(options)], ['choice', choice]] as const) {
      expect(t.options, `${name}: its buttons are its own, never the thread's options`).toBeUndefined()
      expect(status5Of(t, NOW).thread, name).toBe('decide')
      // The same with its question as a reply of a numbered thread.
      const r = reply('ask', { options: undefined, askId: undefined })
      const numbered = { ...t, askId: undefined, messages: [his([r])] } as OrgThread
      expect(status5Of(numbered, NOW).messages[r.id!], `${name}, numbered`).toBe('decide')
      expect(askInWords(r, numbered), `${name}: no Acknowledge reads it`).toBe(false)
      const ended = { ...numbered, [name]: { ...numbered[name], done: true } } as OrgThread
      expect(status5Of(ended, NOW).messages[r.id!], `${name}, ended: a later question in words`).toBe('decide')
    }
    expect(status5Of(letterOf([]), NOW).thread, 'a letter with no button').toBe('decide')
  })

  it('only the newest decision after the last result stands as a message; the thread still asks him till he acts on that question', () => {
    const old = reply('ask', { name: 'A1', id: 'rp-aaaaaaaaaaa1' })
    const result = reply('answer', { name: 'A2', id: 'rp-aaaaaaaaaaa2', at: at(6), filedAt: at(6), acted: { at: at(7), how: 'ack' } })
    const s = status5Of(thread([his([old, result])], { state: 'needs' }), NOW)
    expect(s.messages['rp-aaaaaaaaaaa1']).toBe('acknowledged')
    expect(s.thread).toBe('decide')
  })

  it('a decision another decision replaced (another id) no longer stands', () => {
    const r = reply('ask', { askId: 'ask-older' })
    expect(status5Of(thread([his([r])], { state: 'needs', askId: 'ask-newer' }), NOW).messages[r.id!]).toBe('acknowledged')
  })

  it('a decision held on the thread with no reply of its own is his to decide, under the decision key; one asked in a task is not', () => {
    const options = [{ id: 'o1', label: 'Leaf mould' }]
    const held = status5Of(thread([his([])], { state: 'needs', options } as Partial<OrgThread>), NOW)
    expect(held.messages[DECISION_KEY]).toBe('decide')
    expect(held.thread).toBe('decide')
    const inTask = status5Of(thread([his([])], { state: 'needs', options, askedIn: { task: 'task-shed', answered: false } } as Partial<OrgThread>), NOW)
    expect(inTask.thread).toBe('wait')
    expect(inTask.messages[DECISION_KEY]).toBeUndefined()
  })

  it('a task\'s held ask in words (needs, heldAsk, no choices, no reply of its own) is his to answer, under the decision key (review r1, 1)', () => {
    const heldAsk = { id: 'ask-shed', ask: 'Is the shed roof still leaking?', was: 'working' }
    const held = status5Of(thread([his([])], { state: 'needs', heldAsk } as Partial<OrgThread>), NOW)
    expect(held).toMatchObject({ thread: 'decide', messages: { [DECISION_KEY]: 'decide' } })
    expect(held.messages['tm-aaaaaa000001']).toBe(held.unanswered?.includes('tm-aaaaaa000001') ? undefined : 'acknowledged')
    expect(status5Of(thread([his([])], { state: 'needs', heldAsk, askedIn: { task: 'task-shed', answered: false } } as Partial<OrgThread>), NOW).thread, 'asked in a task: answered there').toBe('wait')
    expect(status5Of(thread([his([])], { state: 'working', heldAsk } as Partial<OrgThread>), NOW).thread, 'only while it waits on him').toBe('wip')
  })

  it('which decision stands is the requests\' one rule (standingAsk), never a walk of its own (review r1, 8)', () => {
    const rule = readFileSync(join(__dirname, '..', '..', '..', 'src/core/org/thread-status5.ts'), 'utf8')
    expect(rule).toMatch(/standingAsk\(v\.replies, t\)/)
    expect(rule).not.toMatch(/function newestAsk|askStands\(/)
  })

  it('an open thread with words he has not acted on reads Needs you; a closed one is Done, its message keeps its own status', () => {
    const t = (extra: Partial<OrgThread>) => status5Of(thread([his([reply('answer')])], { state: 'answered', ...extra } as Partial<OrgThread>), NOW)
    expect(t({}).thread).toBe('read')
    const closed = t({ closed: { how: 'acked', at: at(8), by: 'agent' } } as Partial<OrgThread>)
    expect(closed.thread).toBe('done')
    expect(closed.messages['rp-aaaaaaaaaaa1']).toBe('read')
  })

  it('a new thread is WIP until the node writes; with all read, the node\'s word says: its result in is Done once his question has an answer, handed on is Wait, else WIP; closed is Done', () => {
    const want: Record<string, ThreadStatus5> = { pending: 'wait', needs: 'decide' }
    for (const state of THREAD_STATES) expect(threadStatus(thread([his([])], { state } as Partial<OrgThread>), NOW), state).toBe(want[state] ?? 'wip')
    expect(threadStatus(thread([his([reply('answer', { acted: { at: at(6), how: 'ack' } })])], { state: 'answered' }), NOW)).toBe('done')
    expect(threadStatus(thread([his([reply('answer', { acted: { at: at(6), how: 'ack' } })])], { state: 'answered', closed: { how: 'acked', at: at(8), by: 'human' } } as Partial<OrgThread>), NOW)).toBe('done')
  })

  it('each box of the card says one status: the most urgent word in it, Wait or none while he waits there, the decision only in its own box', () => {
    const second = { id: 'tm-aaaaaa000002', at: at(20), text: 'And the tulips?', via: 'chat', n: 5, req: 2, round: 'A' } as ThreadMessage
    const [one, two] = ['tm-aaaaaa000001', 'tm-aaaaaa000002']
    // At work is what a request and a thread say, never a message (2026-12-25).
    for (const state of THREAD_STATES) for (const m of [[], [reply('working')], [reply('answer')]]) {
      const s = status5Of(thread([his(m)], { state } as Partial<OrgThread>), NOW)
      expect([...Object.values(s.boxes), ...Object.values(s.messages)], state).not.toContain('wip')
      if (!m.length) expect(s.unanswered, `${state}: nobody answered it`).toEqual([one])
    }
    expect(status5Of(thread([his([])], { state: 'working', closed: { how: 'acked', at: at(9), by: 'human' } } as Partial<OrgThread>), NOW).unanswered, 'closed: he waits for nothing').toBeUndefined()
    const boxes = (messages: ThreadMessage[], extra: Partial<OrgThread> = {}) => boxWords(status5Of(thread(messages, extra), NOW))
    expect(boxes([his([reply('answer')]), { ...second, replies: [reply('working')] }])).toEqual({ [one]: 'read', [two]: 'unanswered' })
    expect(boxes([his([reply('answer', { acted: { at: at(6), how: 'ack' } })]), second], { state: 'pending' })).toEqual({ [one]: 'acknowledged', [two]: 'wait' })
    expect(boxes([his([reply('answer', { snoozed: { until: at(70), at: at(6), by: 'human' } })])])).toEqual({ [one]: 'wait' })
    expect(boxes([his([reply('ask')])], { state: 'needs' })).toEqual({ [one]: 'acknowledged', [DECISION_KEY]: 'decide' })
    expect(boxes([his([reply('answer')]), { ...second, req: undefined, reactsTo: { req: 1, name: 'A1' } } as unknown as ThreadMessage]), 'an ok asks for nothing').toEqual({ [one]: 'read', [two]: 'acknowledged' })
    expect(boxes([his([])], { closed: { how: 'acked', at: at(8), by: 'human' } } as Partial<OrgThread>), 'closed: nothing is owed').toEqual({ [one]: 'acknowledged' })
    // The node called the thread answered; an unread reply waits on him, and his newer message has none: that one is the node's work.
    expect(status5Of(thread([his([reply('answer')]), second], { state: 'answered' }), NOW)).toMatchObject({ thread: 'read', boxes: { [one]: 'read' }, unanswered: [two] })
    expect(boxes([his([reply('answer', { acted: { at: at(6), how: 'ack' } })]), second], { state: 'answered' }), '2026-12-25: what nobody answered stays open').toEqual({ [one]: 'acknowledged', [two]: 'unanswered' })
    expect(boxes([his([reply('answer', { acted: { at: at(6), how: 'ack' } })]), { ...second, text: 'ok, thanks' }], { state: 'answered' }), 'an ok is words as any other: it waits').toEqual({ [one]: 'acknowledged', [two]: 'unanswered' })
    expect(boxes([his([reply('answer', { acted: { at: at(6), how: 'ack' } })]), { ...second, text: 'ok, thanks', asksNothing: { by: 'task:node-1', at: at(21) } } as ThreadMessage], { state: 'answered' }), 'an ok the agent marked as asking nothing waits for nothing').toEqual({ [one]: 'acknowledged', [two]: 'acknowledged' })
  })

  // Until 2026-12-23 a result was still shown after it had been acknowledged.
  it('a result he acknowledged is Done at once; the node still moves it; one he read while work goes on stays WIP', () => {
    const read = [his([reply('answer', { acted: { at: at(6), how: 'ack' } })])]
    const acked = { state: 'pending', ackedAt: at(6), reactedAt: at(6), ackedResult: true } as Partial<OrgThread>
    const placed = (to: string, by: string) => ({ ...acked, ackPlaced: { to, by, at: at(7), why: 'the fence' } }) as Partial<OrgThread>
    expect(threadStatus(thread(read, acked), NOW)).toBe('done')
    expect(threadStatus(thread(read, placed('working', 'walnut')), NOW), 'a task that still runs beside it is no reason').toBe('done')
    expect(threadStatus(thread(read, placed('working', 'node')), NOW)).toBe('wip')
    expect(threadStatus(thread(read, placed('waiting', 'node')), NOW)).toBe('wait')
    expect(threadStatus(thread(read, { ...acked, ackedResult: false }), NOW)).toBe('wip')
    expect(threadStatus(thread([his([reply('answer')])], acked), NOW), 'a reply since is his to read').toBe('read')
    expect(threadStatus(thread(read, { ...acked, snoozed: { until: at(70), at: at(10), by: 'human' } }), NOW), 'put aside').toBe('wait')
    expect(threadStatus(thread(read, { ...acked, askedIn: { task: 'task-shed', answered: false } } as unknown as Partial<OrgThread>), NOW), 'its question is asked in a task').toBe('wait')
  })

  it('the first post: its id and snooze are on the post, its act on its copy among the replies', () => {
    const opener = { from: 'node', at: at(0), text: 'The roses need feeding.', id: 'rp-opener000001', n: 1, req: 1, round: 'A', replies: [{ name: 'A1', at: at(0), filedAt: at(0), kind: 'update', text: 'The roses need feeding.', from: 'opener' }] }
    const t = thread([], { opener, state: 'working' } as unknown as Partial<OrgThread>)
    expect(status5Of(t, NOW).messages['rp-opener000001']).toBe('read')
    const snoozed = { ...t, opener: { ...opener, snoozed: { until: at(70), at: at(2), by: 'human' } } } as unknown as OrgThread
    expect(status5Of(snoozed, NOW)).toMatchObject({ thread: 'wip', messages: { 'rp-opener000001': 'wait' } })
    const read = { ...t, opener: { ...opener, replies: [{ ...opener.replies[0], acted: { at: at(3), how: 'ack' } }] } } as unknown as OrgThread
    expect(status5Of(read, NOW).messages['rp-opener000001']).toBe('acknowledged')
  })

  it('a first post he wrote himself is his own words: its numbered copy with no act on it is not for him to read', () => {
    const copy = reply('update', { from: 'opener', id: undefined })
    const t = (by: 'human' | 'agent') => thread([], { state: 'answered', opener: { text: copy.text, at: at(5), from: 'node', by, replies: [copy] } } as unknown as Partial<OrgThread>)
    expect(threadStatus(t('human'), NOW)).not.toBe('read')
    expect(threadStatus(t('agent'), NOW)).toBe('read')
  })

  it('a snoozed thread is Wait until its time, whatever waits in it; Done stays Done; news since ends it', () => {
    const snoozed = { until: at(70), at: at(10), by: 'human' as const }
    const deciding = thread([his([reply('ask')])], { state: 'needs', snoozed })
    expect(threadStatus(deciding, NOW)).toBe('wait')
    expect(threadStatus(deciding, Date.parse(at(71)))).toBe('decide')
    expect(threadStatus(thread([his([])], { state: 'working', snoozed }), NOW)).toBe('wait')
    expect(threadStatus(thread([his([])], { state: 'working', snoozed }), NOW, ['read']), 'a child below is held too').toBe('wait')
    const news = thread([his([reply('answer')]), { id: 'tm-aaaaaa000002', at: at(20), text: 'And the tulips?', via: 'chat' } as ThreadMessage], { state: 'working', snoozed })
    expect(threadStatus(news, NOW)).toBe('read')
  })

  it('a merge\'s or a move\'s record here is Done and names no message', () => {
    expect(status5Of(thread([], {}), NOW)).toMatchObject({ thread: 'done', messages: {} })
    expect(status5Of(thread([his([reply('answer')])], { movedTo: { task: 'task-shed', title: 'Shed', at: at(9) } } as Partial<OrgThread>), NOW)).toMatchObject({ thread: 'done', messages: {} })
  })

  it('a thread written before numbers reads through its derived requests; its replies have no id to name', () => {
    const t = thread([{ id: 'tm-bbbbbb000001', at: at(1), text: 'When do the bulbs go in?', via: 'chat', answer: { text: 'In October, a hand deep.', at: at(4) } } as ThreadMessage], { state: 'answered', tno: undefined })
    expect(status5Of(t, NOW)).toMatchObject({ thread: 'read', messages: { 'tm-bbbbbb000001': 'acknowledged' } })
  })

  it('children (what is below it: statusTree) count by urgency like messages, over a closed thread\'s own Done too', () => {
    const t = thread([his([])], { state: 'working' })
    expect(threadStatus(t, NOW, ['decide'])).toBe('decide')
    expect(threadStatus(t, NOW, ['done', 'wait'])).toBe('wip')
    const closed = { ...t, closed: { how: 'acked', at: at(8), by: 'agent' } } as OrgThread
    expect(([[], ['done'], ['wait'], ['decide', 'done']] as const).map((below) => threadStatus(closed, NOW, below))).toEqual(['done', 'done', 'wait', 'decide'])
  })
})
