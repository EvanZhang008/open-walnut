/**
 * When a message of his stops waiting with no answer of its own under it (thread-status5.ts coveredIn;
 * 2026-12-24: 57 messages he had handled still said WIP on two lists of his): he acted on the newest
 * words under it, or a full answer elsewhere on the thread covers it. Each case is a shape read on his
 * threads. An answer he has not read asks him in the box it is kept in, never in the one it covers too, and no case moves
 * the status of any message of the node, so what is unread stays unread. Invented garden data.
 */
import { boxWords } from '../../helpers/box-words.js'
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'
import type { ReplyAct, ReplyKind, ThreadReply } from '../../../src/core/org/thread-requests.js'
import { messageStatus, status5Of, statusItemsOf, threadStatus } from '../../../src/core/org/thread-status5.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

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

  it('an answer that names its number: Acknowledged, read or not, for it is read where it is kept, in any state', () => {
    for (const state of ['working', 'pending', 'answered'] as const) {
      expect(boxes([his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2, [reply('answer', 10, read, { for: [1] })])], state), state).toMatchObject({ a: 'acknowledged' })
      expect(boxes([his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2, [reply('answer', 10, undefined, { for: [1] })])], state), state).toEqual({ a: 'acknowledged', b: 'read' })
    }
  })

  it('the first full answer after it, to a message sent no earlier, once the node handed the thread back', () => {
    const asked = (acted?: [ReplyAct, number]) => [his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2), his('c', 3, 4, [reply('answer', 10, acted)])]
    expect(boxes(asked(read))).toEqual({ a: 'acknowledged', b: 'acknowledged', c: 'acknowledged' })
    expect(boxes(asked()), 'not read yet: said once, where it is kept').toEqual({ a: 'acknowledged', b: 'acknowledged', c: 'read' })
    // 2026-12-25: beside a question of its own, six messages it had gone on from read as open for days.
    expect(boxes(asked(read), 'needs'), 'it asks him: his turn').toEqual({ a: 'acknowledged', b: 'acknowledged', c: 'acknowledged' })
    expect(boxes([his('a', 1, 0, [reply('working', 1)])], 'needs'), 'nothing answered it').toEqual({ a: 'unanswered' })
    expect(boxes(asked(read), 'working'), 'still at work').toMatchObject({ a: 'unanswered', b: 'unanswered' })
  })

  it('an unread answer kept elsewhere asks him in one box, and the thread still asks him', () => {
    const covers = { 'by its number': { for: [1] }, 'as the first full answer after it': {} }
    for (const [how, extra] of Object.entries(covers)) for (const state of ['pending', 'answered', 'needs'] as const) {
      const t = thread([his('a', 1, 0, [reply('working', 1)]), his('b', 2, 2, [reply('answer', 10, undefined, extra)])], state), s = status5Of(t, NOW)
      expect([s.boxes['tm-a'], s.boxes['tm-b'], s.unanswered, s.thread], `${how}, ${state}`).toEqual(['acknowledged', 'read', undefined, state === 'needs' ? 'decide' : 'read'])
    }
    // Put aside: the wait is said where the answer is too.
    const aside = status5Of(thread([his('a', 1, 0), his('b', 2, 2, [reply('answer', 10, undefined, { for: [1], snoozed: { at: at(11), until: new Date(NOW + 3_600_000).toISOString() } } as Partial<ThreadReply>)])]), NOW)
    expect([aside.boxes['tm-a'], aside.boxes['tm-b']]).toEqual(['acknowledged', 'wait'])
    // Something of its own to read, or his own number again: its box says so as before.
    expect(boxes([his('a', 1, 0, [reply('answer', 3)]), his('b', 2, 2, [reply('answer', 10, undefined, { for: [1] })])])).toEqual({ a: 'read', b: 'read' })
  })

  it('made-up threads: each message and the thread say what they said, every one he has to read is said by a box, and only boxes with their answer elsewhere went down', () => {
    const random = seeded(31)
    let unread = 0, elsewhere = 0
    for (let i = 0; i < 1500; i++) {
      const t = madeUpThread(random, i, i % 2 === 0) as unknown as OrgThread
      if (t.closed) continue
      const s = status5Of(t as never, MADE_UP_NOW)
      // The statuses with no box in the reckoning, as every list reads them.
      const own = statusItemsOf(t as never, { boxes: false }).filter((x) => x.item.author === 'node' && x.key).map((x) => [x.key, messageStatus(x.item, MADE_UP_NOW)])
      expect([s.thread, own.map(([k]) => [k, s.messages[k!]])], String(i)).toEqual([threadStatus(t as never, MADE_UP_NOW), own])
      const asksHere = new Set(statusItemsOf(t as never).filter((x) => messageStatus(x.item, MADE_UP_NOW) === 'read').flatMap((x) => (x.boxes ?? []).filter((b) => !x.elsewhere?.includes(b))))
      for (const [b, says] of Object.entries(s.boxes)) if (says === 'read') expect(asksHere.has(b), `${i} ${b}`).toBe(true)
      for (const x of statusItemsOf(t as never)) {
        elsewhere += x.elsewhere?.length ?? 0
        if (x.item.author !== 'node' || messageStatus(x.item, MADE_UP_NOW) !== 'read') continue
        unread++
        expect((x.boxes ?? []).filter((b) => !x.elsewhere?.includes(b)).some((b) => ['read', 'decide'].includes(s.boxes[b]!)), `${i} ${x.key}`).toBe(true)
        expect(['read', 'decide', 'wait'], String(i)).toContain(s.thread)
      }
    }
    expect([unread > 200, elsewhere > 20], `${unread} ${elsewhere}`).toEqual([true, true])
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
