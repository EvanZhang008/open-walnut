/**
 * The five statuses of his thread design (src/core/org/thread-status5.ts; experiment
 * threads_conversation_status): a table over every reply kind x his act x the reply's snooze x the
 * thread's state x closed, each checked against the design's own sentences (the oracle below), then the
 * cases the table does not reach: a decision without choices, the first post, a decision held on the
 * thread, a snoozed thread, a pointer, a thread before numbers, the children seam. Invented garden data.
 */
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
  // His own messages and the node's holding words start Acknowledged.
  if (kind === 'working') return 'acknowledged'
  const waits = snooze === 'future'
  if (kind === 'ask') {
    // A decision stands until his choice or a close answers it, the thread closes, or the node moves the thread out of needs.
    const stands = !closed && state === 'needs' && acted !== 'choice' && acted !== 'close' && acted !== 'legacy'
    if (stands) return waits ? 'wait' : 'decide'
    return 'acknowledged'
  }
  // Need you to read until he acts on it; Snooze puts it aside until its time.
  if (acted) return 'acknowledged'
  return waits ? 'wait' : 'read'
}
function oracleThread(m: MessageStatus5, closed: boolean): ThreadStatus5 {
  const own: ThreadStatus5 = closed ? 'done' : 'wip'
  const fromMessage: ThreadStatus5 | null = m === 'acknowledged' ? null : m
  return fromMessage && RANK(fromMessage) < RANK(own) ? fromMessage : own
}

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
    rows.push([`${kind} acted=${acted} snooze=${snooze} state=${state} closed=${closed}`, got.thread, got.messages[r.id!]!, oracleThread(wantM, closed), wantM])
  }

  it('enumerates every combination', () => {
    expect(rows.length).toBe(REPLY_KINDS.length * ACTS.length * SNOOZES.length * THREAD_STATES.length * 2)
  })
  it('each message and each thread read as the design says', () => {
    const wrong = rows.filter(([, gotT, gotM, wantT, wantM]) => gotT !== wantT || gotM !== wantM).map(([name, gotT, gotM, wantT, wantM]) => `${name}: got ${gotT}/${gotM}, want ${wantT}/${wantM}`)
    expect(wrong).toEqual([])
  })
  it('his own message is acknowledged from the start, in every row', () => {
    for (const state of THREAD_STATES) expect(status5Of(thread([his([])], { state } as Partial<OrgThread>), NOW).messages['tm-aaaaaa000001']).toBe('acknowledged')
  })
})

describe('the five and the four', () => {
  it('most urgent first, and his words for each', () => {
    expect([...THREAD_STATUSES5]).toEqual(['decide', 'read', 'wip', 'wait', 'done'])
    expect([...MESSAGE_STATUSES5]).toEqual(['decide', 'read', 'wait', 'acknowledged'])
    expect(THREAD_STATUSES5.map((s) => STATUS5_WORDS[s])).toEqual(['Need you to decide', 'Need you to read', 'WIP', 'Wait', 'Done'])
  })
  it('messageStatus reads only the item: his, holding words, a decision, an act, a snooze', () => {
    expect(messageStatus({ author: 'him' }, NOW)).toBe('acknowledged')
    expect(messageStatus({ author: 'node', kind: 'working' }, NOW)).toBe('acknowledged')
    expect(messageStatus({ author: 'node', kind: 'ask', decision: true, acted: true }, NOW)).toBe('decide')
    expect(messageStatus({ author: 'node', kind: 'ask', decision: true, snoozed: { until: at(70) } }, NOW)).toBe('wait')
    expect(messageStatus({ author: 'node', kind: 'answer', acted: true, snoozed: { until: at(70) } }, NOW)).toBe('acknowledged')
    expect(messageStatus({ author: 'node', kind: 'update', snoozed: { until: at(70) } }, NOW)).toBe('wait')
    expect(messageStatus({ author: 'node', kind: 'update', snoozed: { until: at(70) } }, Date.parse(at(70)))).toBe('read')
  })
})

describe('beyond the table', () => {
  it('a question without choices that stands is his to read, not to decide', () => {
    const r = reply('ask', { options: undefined })
    const s = status5Of(thread([his([r])], { state: 'needs', options: undefined } as Partial<OrgThread>), NOW)
    expect(s.messages[r.id!]).toBe('read')
    expect(s.thread).toBe('read')
  })

  it('a decision whose choices are on the thread for the same decision is his to decide', () => {
    const r = reply('ask', { options: undefined })
    const t = thread([his([r])], { state: 'needs', options: [{ id: 'o1', label: 'Leaf mould' }, { id: 'o2', label: 'Manure' }] } as Partial<OrgThread>)
    expect(status5Of(t, NOW).messages[r.id!]).toBe('decide')
  })

  it('a letter or a Board choice with buttons is his to decide, by the thread its own opener makes; ended or with no button, its words are his to read', () => {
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
      expect(status5Of(ended, NOW).messages[r.id!], `${name}, ended: a later question in words`).toBe('read')
    }
    expect(status5Of(letterOf([]), NOW).thread, 'a letter with no button').toBe('read')
  })

  it('only the newest decision after the last result stands; an older one is history', () => {
    const old = reply('ask', { name: 'A1', id: 'rp-aaaaaaaaaaa1' })
    const result = reply('answer', { name: 'A2', id: 'rp-aaaaaaaaaaa2', at: at(6), filedAt: at(6), acted: { at: at(7), how: 'ack' } })
    const s = status5Of(thread([his([old, result])], { state: 'needs' }), NOW)
    expect(s.messages['rp-aaaaaaaaaaa1']).toBe('acknowledged')
    expect(s.thread).toBe('wip')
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
    expect(inTask.thread).toBe('wip')
    expect(inTask.messages[DECISION_KEY]).toBeUndefined()
  })

  it('a task\'s held ask in words (needs, heldAsk, no choices, no reply of its own) is his to read, under the decision key (review r1, 1)', () => {
    const heldAsk = { id: 'ask-shed', ask: 'Is the shed roof still leaking?', was: 'working' }
    const held = status5Of(thread([his([])], { state: 'needs', heldAsk } as Partial<OrgThread>), NOW)
    expect(held).toEqual({ thread: 'read', messages: { 'tm-aaaaaa000001': 'acknowledged', [DECISION_KEY]: 'read' } })
    expect(status5Of(thread([his([])], { state: 'needs', heldAsk, askedIn: { task: 'task-shed', answered: false } } as Partial<OrgThread>), NOW).thread, 'asked in a task: answered there').toBe('wip')
    expect(status5Of(thread([his([])], { state: 'working', heldAsk } as Partial<OrgThread>), NOW).thread, 'only while it waits on him').toBe('wip')
  })

  it('which decision stands is the requests\' one rule (standingAsk), never a walk of its own (review r1, 8)', () => {
    const rule = readFileSync(join(__dirname, '..', '..', '..', 'src/core/org/thread-status5.ts'), 'utf8')
    expect(rule).toMatch(/standingAsk\(v\.replies, t\)/)
    expect(rule).not.toMatch(/function newestAsk|askStands\(/)
  })

  it('a Done thread with words he has not acted on reads Need you to read: the most urgent wins', () => {
    const t = thread([his([reply('answer')])], { state: 'answered', closed: { how: 'acked', at: at(8), by: 'agent' } } as Partial<OrgThread>)
    expect(threadStatus(t, NOW)).toBe('read')
  })

  it('a new thread is WIP until the node writes; every open state is WIP once all is acknowledged; closed is Done', () => {
    for (const state of THREAD_STATES) expect(threadStatus(thread([his([])], { state } as Partial<OrgThread>), NOW), state).toBe('wip')
    expect(threadStatus(thread([his([reply('answer', { acted: { at: at(6), how: 'ack' } })])], { state: 'answered', closed: { how: 'acked', at: at(8), by: 'human' } } as Partial<OrgThread>), NOW)).toBe('done')
  })

  it('the first post: its id and snooze are on the post, its act on its copy among the replies', () => {
    const opener = { from: 'node', at: at(0), text: 'The roses need feeding.', id: 'rp-opener000001', n: 1, req: 1, round: 'A', replies: [{ name: 'A1', at: at(0), filedAt: at(0), kind: 'update', text: 'The roses need feeding.', from: 'opener' }] }
    const t = thread([], { opener, state: 'working' } as unknown as Partial<OrgThread>)
    expect(status5Of(t, NOW).messages['rp-opener000001']).toBe('read')
    const snoozed = { ...t, opener: { ...opener, snoozed: { until: at(70), at: at(2), by: 'human' } } } as unknown as OrgThread
    expect(status5Of(snoozed, NOW)).toEqual({ thread: 'wip', messages: { 'rp-opener000001': 'wait' } })
    const read = { ...t, opener: { ...opener, replies: [{ ...opener.replies[0], acted: { at: at(3), how: 'ack' } }] } } as unknown as OrgThread
    expect(status5Of(read, NOW).messages['rp-opener000001']).toBe('acknowledged')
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
    expect(status5Of(thread([], {}), NOW)).toEqual({ thread: 'done', messages: {} })
    expect(status5Of(thread([his([reply('answer')])], { movedTo: { task: 'task-shed', title: 'Shed', at: at(9) } } as Partial<OrgThread>), NOW)).toEqual({ thread: 'done', messages: {} })
  })

  it('a thread written before numbers reads through its derived requests; its replies have no id to name', () => {
    const t = thread([{ id: 'tm-bbbbbb000001', at: at(1), text: 'When do the bulbs go in?', via: 'chat', answer: { text: 'In October, a hand deep.', at: at(4) } } as ThreadMessage], { state: 'answered', tno: undefined })
    expect(status5Of(t, NOW)).toEqual({ thread: 'read', messages: { 'tm-bbbbbb000001': 'acknowledged' } })
  })

  it('children (stage 4\'s seam) count by urgency like messages', () => {
    const t = thread([his([])], { state: 'working' })
    expect(threadStatus(t, NOW, ['decide'])).toBe('decide')
    expect(threadStatus(t, NOW, ['done', 'wait'])).toBe('wip')
    expect(threadStatus({ ...t, closed: { how: 'acked', at: at(8), by: 'agent' } } as OrgThread, NOW, ['wait'])).toBe('wait')
  })
})
