/**
 * Guard: no chat thread card state he causes by his own action waits for the server to show
 * (2026-12-14: his Reply greyed the card only once the server took it, up to 4.8 s after his Enter,
 * and he saw a white card with its Acknowledge after replying).
 *
 *  - Every input of cardGreyOf (CardGreyState, read from its source) is either set by an action of his
 *    (OWN_ACTIONS) or read from the stored thread (STORED_FACTS): a new input fails until it is placed.
 *  - For each action of his, the card's grey right after the action, with the send still pending (no
 *    answer of the server yet), is the grey it ends with once the server took it and the stored thread
 *    holds it; a refused send takes it off again. A new action fails until its walk is written here.
 *  - The page records each action before it waits for the server: the Reply's words on their way
 *    (chatReplies.sending) before the send is awaited, the Acknowledge's press (chatPresses) before the
 *    write is awaited, and repliedOn reads no id the server gives.
 *
 * Invented garden data only. Read from the source with its comments left out (tests/helpers/greyable-files.ts codeOf).
 */
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { codeOf } from '../helpers/greyable-files'
import { OWN_ACTIONS, STORED_FACTS, cardGreyOf, repliedOn, type CardGrey } from '../../web/src/components/sessions/chat-thread-card-grey'
import { chatReplies, pendingShown, sentRepliesOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { chatPresses, pressKey } from '../../web/src/components/sessions/chat-thread-card-model'
import type { OrgThread } from '../../web/src/api/org-threads'

const ROOT = path.resolve(import.meta.dirname, '../..')
const code = (f: string) => codeOf(path.join(ROOT, f))

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ROW = { at: at(20) }
const ASKED = { id: 'tm-00000000ef11', at: at(21), text: 'Are the tulip bulbs in?', via: 'chat', answer: { at: ROW.at, text: 'Planted along the fence, ten centimetres deep.', part: true } }
const thread = (messages: unknown[]): OrgThread => ({ id: 'th-00000000ef01', title: 'Tulip bulbs', titled: true, state: 'answered', createdAt: at(120), updatedAt: at(1), messages }) as unknown as OrgThread

/** The card's grey as chat-thread-card.tsx computes it, from the page's records and the stored thread. */
function greyOf(t: OrgThread, card: string): CardGrey | null {
  const replies = sentRepliesOf(t, ROW, card, chatReplies.all())
  const p = chatReplies.pendingAll().get(card)
  const replied = repliedOn(replies, pendingShown(p, replies) ? p : null, chatReplies.wentAll().has(card))
  return cardGreyOf('ack', { replied, pressed: !!chatPresses.get(card)?.press, read: false, acknowledged: false, mark: null, earlier: false })
}

/**
 * Each action's walk: the grey right after the action with the send pending, the grey it ends with
 * once the server took it and the store holds it, and the grey after a refusal (null: live).
 */
const WALKS: Record<keyof typeof OWN_ACTIONS, () => { pending: CardGrey | null; final: CardGrey | null; refused: CardGrey | null }> = {
  reply: () => {
    const card = 'card-tulip-reply'
    const sentAt = at(10)
    chatReplies.sending(card, 'Water them once now?', sentAt)
    const pending = greyOf(thread([ASKED]), card)
    // The server took it (its id), then the stored thread holds it, on its way to the task.
    chatReplies.add(card, 'send-tulip', sentAt)
    chatReplies.went(card, sentAt)
    const mine = { id: 'tm-00000000ef12', at: sentAt, text: 'Water them once now?', via: 'follow-up', key: 'send-tulip', delivery: { state: 'pending', at: sentAt, by: 'human' } }
    const final = greyOf(thread([ASKED, mine]), card)
    // A refused send from another card: its words on their way, then back in the field.
    const other = 'card-tulip-refused'
    chatReplies.sending(other, 'And the crocuses?', at(9))
    chatReplies.failed(other, at(9))
    return { pending, final, refused: greyOf(thread([ASKED]), other) }
  },
  acknowledge: () => {
    const card = pressKey('th-00000000ef01', ROW.at)
    // His press is recorded before the write goes (chat-thread-card.tsx onAck).
    chatPresses.set(card, { press: { ack: { id: 'description', at: ROW.at } } })
    const pending = greyOf(thread([ASKED]), card)
    // Saved: the press keeps its Undo record, and the store reads the box acknowledged.
    chatPresses.set(card, { press: { ack: { id: 'description', at: ROW.at }, undoAt: at(1) } })
    const final = cardGreyOf('read', { replied: false, pressed: true, read: true, acknowledged: true, mark: null, earlier: false })
    // Refused: the press is taken off, its failure said beside the key.
    chatPresses.set(card, { failed: { how: 'ack', why: 'Not saved.', box: 'description' } as never })
    return { pending, final, refused: greyOf(thread([ASKED]), card) }
  },
}

describe('every input of the card\'s grey is his action or a stored fact', () => {
  const src = code('web/src/components/sessions/chat-thread-card-grey.ts')
  const body = /export interface CardGreyState\s*\{([^}]*)\}/.exec(src)?.[1] ?? ''
  const inputs = [...body.matchAll(/(\w+)\s*:/g)].map((m) => m[1]!)

  it('reads the inputs from the source', () => {
    expect(inputs.length).toBeGreaterThanOrEqual(4)
  })

  it('places each input once: an action of his, or a fact the store records', () => {
    const placed = [...Object.values(OWN_ACTIONS), ...STORED_FACTS]
    expect([...placed].sort()).toEqual([...inputs].sort())
    expect(new Set(placed).size).toBe(placed.length)
  })

  it('has a walk for each action of his', () => {
    expect(Object.keys(WALKS).sort()).toEqual(Object.keys(OWN_ACTIONS).sort())
  })
})

describe.each(Object.keys(OWN_ACTIONS) as Array<keyof typeof OWN_ACTIONS>)('his %s', (action) => {
  it('greys the card right after it, with the send pending, as it ends; a refusal makes it live again', () => {
    const { pending, final, refused } = WALKS[action]()
    expect(pending, 'greyed before the server answered').not.toBeNull()
    expect(pending).toEqual(final)
    expect(refused).toBeNull()
  })
})

describe('the page records each action before it waits for the server', () => {
  /** The code of `fn`'s body in `src`, from its name to the end of the file (enough to order two calls in it). */
  const from = (src: string, name: string) => src.slice(src.indexOf(name))
  it('the Reply: its words on their way before the send is awaited, and the row leaves at once', () => {
    const row = from(code('web/src/components/sessions/chat-card-reply-row.tsx'), 'const onSend')
    const sending = row.indexOf('chatReplies.sending(')
    expect(sending).toBeGreaterThan(-1)
    expect(sending).toBeLessThan(row.indexOf('await '))
    expect(row.indexOf('leave()')).toBeLessThan(row.indexOf('await '))
  })
  it('the Acknowledge: the press before the write is awaited', () => {
    const card = from(code('web/src/components/sessions/chat-thread-card.tsx'), 'const onAck')
    expect(card.indexOf('chatPresses.set(key, { press')).toBeGreaterThan(-1)
    expect(card.indexOf('chatPresses.set(key, { press')).toBeLessThan(card.indexOf('await '))
  })
  it('repliedOn reads no id the server gives', () => {
    const src = code('web/src/components/sessions/chat-thread-card-grey.ts')
    const fn = /export function repliedOn[\s\S]*?\n\}/.exec(src)?.[0] ?? ''
    expect(fn).not.toBe('')
    expect(fn).not.toMatch(/\.id\b/)
  })
})
