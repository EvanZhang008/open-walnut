/**
 * When a message of his stops waiting with no answer of its own under it (thread-status5.ts coveredIn;
 * 2026-12-24: 57 messages he had handled still said WIP on two lists of his): he acted on the newest
 * words under it, or a full answer elsewhere on the thread covers it. Each case is a shape read on his
 * threads. An answer he has not read never makes the message it covers Acknowledged, and no case moves
 * the status of any message of the node, so what is unread stays unread. Invented garden data.
 */
import { boxWords } from '../../helpers/box-words.js'
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'
import type { ReplyAct, ReplyKind, ThreadReply } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

const T0 = Date.parse('2026-12-21T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 600 * 60_000

let made = 0
const reply = (kind: ReplyKind, min: number, acted?: [ReplyAct, number], extra: Partial<ThreadReply> = {}): ThreadReply => {
  made += 1
  return { name: `A${made}`, id: `rp-${String(made).padStart(12, '0')}`, n: made, at: at(min), filedAt: at(min), kind, text: `Bed ${made}.`, from: 'answer', ...(acted ? { acted: { how: acted[0], at: at(acted[1]) } } : {}), ...extra } as ThreadReply
}
const his = (id: string, req: number, min: number, replies: ThreadReply[] = [], extra: Partial<ThreadMessage> = {}): ThreadMessage =>
  ({ id: `tm-${id}`, at: at(min), text: `Bed ${id}?`, via: 'chat', req, round: 'A', ...(replies.length ? { replies } : {}), ...extra } as ThreadMessage)
const thread = (messages: ThreadMessage[], state: OrgThread['state'] = 'pending'): OrgThread =>
  ({ id: 'th-garden', title: 'Beds', state, messages, createdAt: at(0), updatedAt: at(0), tno: 1 } as unknown as OrgThread)
const boxes = (messages: ThreadMessage[], state?: OrgThread['state']) => {
  const s = boxWords(status5Of(thread(messages, state), NOW))
  return Object.fromEntries(messages.map((m) => [m.id.slice(3), s[m.id]]))
}

describe('he acted on the newest words under it', () => {
  it('his Acknowledge, his choice and his reply each end it, whatever the node\'s state', () => {
    for (const how of ['ack', 'choice', 'reply'] as const) for (const state of ['working', 'pending', 'needs'] as const) {
      expect(boxes([his('a', 1, 0, [reply('working', 1, [how, 5])])], state), `${how} ${state}`).toEqual({ a: 'acknowledged' })
    }
  })

  it('an old read mark and the node\'s own done are no act of his', () => {
    for (const how of ['legacy', 'done'] as const) expect(boxes([his('a', 1, 0, [reply('working', 1, [how, 5])])], 'working')).toEqual({ a: 'unanswered' })
  })

  it('newer words since his act are waited on again; an act after all of them reads them all, whichever holds the mark', () => {
    expect(boxes([his('a', 1, 0, [reply('working', 1, ['ack', 5]), reply('working', 6)])], 'working')).toEqual({ a: 'unanswered' })
    expect(boxes([his('a', 1, 0, [reply('working', 3), reply('working', 2, ['ack', 5])])], 'working')).toEqual({ a: 'acknowledged' })
  })

  it('one "on it" said for two numbers ends both, and every message sent under each', () => {
    expect(boxes([his('a', 1, 0), his('b', 1, 1), his('c', 2, 2, [reply('working', 4), reply('working', 3, ['ack', 60], { for: [1] })]), his('d', 2, 2.5)]))
      .toEqual({ a: 'acknowledged', b: 'acknowledged', c: 'acknowledged', d: 'acknowledged' })
  })

  it('nothing said under it, or words he left alone, is still waited on', () => {
    expect(boxes([his('a', 1, 0), his('b', 2, 1, [reply('working', 2)])], 'working')).toEqual({ a: 'unanswered', b: 'unanswered' })
  })
})

describe('a full answer elsewhere on the thread covers it', () => {
  const read: [ReplyAct, number] = ['ack', 30]

  it('an answer that names its number: Acknowledged with that answer, to read until then, in any state', () => {
    for (const state of ['working', 'pending', 'answered'] as const) {
      expect(boxes([his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2, [reply('answer', 10, read, { for: [1] })])], state), state).toMatchObject({ a: 'acknowledged' })
      expect(boxes([his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2, [reply('answer', 10, undefined, { for: [1] })])], state), state).toEqual({ a: 'read', b: 'read' })
    }
  })

  it('the first full answer after it, to a message sent no earlier, once the node handed the thread back', () => {
    const asked = (acted?: [ReplyAct, number]) => [his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2), his('c', 3, 4, [reply('answer', 10, acted)])]
    expect(boxes(asked(read))).toEqual({ a: 'acknowledged', b: 'acknowledged', c: 'acknowledged' })
    expect(boxes(asked()), 'not read yet').toEqual({ a: 'read', b: 'read', c: 'read' })
    // 2026-12-25: beside a question of its own, six messages it had gone on from read as open for days.
    expect(boxes(asked(read), 'needs'), 'it asks him: his turn').toEqual({ a: 'acknowledged', b: 'acknowledged', c: 'acknowledged' })
    expect(boxes([his('a', 1, 0, [reply('working', 1)])], 'needs'), 'nothing answered it').toEqual({ a: 'unanswered' })
    expect(boxes(asked(read), 'working'), 'still at work').toMatchObject({ a: 'unanswered', b: 'unanswered' })
  })

  it('words that put a question to him are no answer to an older message while the question waits', () => {
    const asked = (acted?: [ReplyAct, number]) => [his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2, [reply('ask', 10, acted)])]
    expect(boxes(asked(), 'needs')).toMatchObject({ a: 'unanswered' })
    expect(status5Of(thread(asked(), 'needs'), NOW).unanswered).toEqual(['tm-a'])
    expect(boxes(asked(['choice', 30]), 'needs'), 'he answered it: what was said then').toMatchObject({ a: 'acknowledged' })
    expect(boxes([...asked(), his('c', 3, 11, [reply('answer', 12, read)])], 'needs'), 'a real answer beside it').toMatchObject({ a: 'acknowledged' })
  })

  it('an earlier question\'s answer, an answer before it came in, and an update cover nothing', () => {
    expect(boxes([his('a', 1, 0, [reply('answer', 10, read)]), his('b', 2, 5)])).toMatchObject({ b: 'wait' })
    expect(boxes([his('a', 1, 0, [], { arrivedAt: at(20) } as Partial<ThreadMessage>), his('b', 2, 5, [reply('answer', 10, read)])])).toMatchObject({ a: 'wait' })
    expect(boxes([his('a', 1, 0), his('b', 2, 5, [reply('update', 10, read)])])).toMatchObject({ a: 'wait' })
  })

  it('one still on its way is covered by nothing', () => {
    expect(boxes([his('a', 1, 0, [], { delivery: { state: 'pending' } } as unknown as Partial<ThreadMessage>), his('b', 2, 5, [reply('answer', 10, read)])])).toMatchObject({ a: 'unanswered' })
  })
})
