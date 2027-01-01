/**
 * One press on one message of a card greys that message alone while another message of the card is still unread
 * (on 2026-12-25 one press greyed the whole card with a message not yet acknowledged). Two of three answers of one
 * Request unread, his Acknowledge on the newest: the card stays under Needs you, its head says so, and nothing of it is
 * Clear all's to take. So it was once he had replied from the card five seconds before: his Reply named the whole Request
 * as read on the page, though it reads the one message it answers. Invented orchard data.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { requestSwitches } from '../helpers/request-page.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { named } from '../../src/core/org/which-message-name.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { answersTakeCard } from '../../web/src/components/org/thread-left'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import type { WriteOpts } from '../../web/src/components/org/useOrgThreads'

vi.mock('../../web/src/hooks/useExperimental', () => { const on = (id: string) => ['threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_request_response'].includes(id); return { useExperimentalFlags: () => ({}), useExperimental: on, experimentalOn: on } })
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { boxGreyed, cardGreyed, greyedOn } = await import('../../web/src/components/org/ack-stay')

beforeAll(() => requestSwitches(true))
afterAll(() => requestSwitches(false))

const T0 = Date.parse('2026-12-25T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const reply = (name: string, min: number, text: string, more: object = {}) => ({ id: `rp-0a00000000${name.toLowerCase()}`, name, from: 'summary', kind: 'answer', at: iso(min), filedAt: iso(min), text, ...more })
const ASKED = 'tm-0a0000000001', WROTE = 'tm-0a0000000002'

/** `state`: where the node says the thread stands; `wrote`: he replied to A3 five seconds before the press. */
const row = (state: string, wrote: boolean, opts: { alone?: boolean; more?: object } = {}): OrgThread => {
  const t = named({
    id: 'th-0a0000000000', title: 'Orchard fence', state, createdAt: iso(-90), updatedAt: iso(-1),
    messages: [
      { id: ASKED, at: iso(-60), text: 'Mend the fence by the pear trees.', via: 'chat', by: 'human', req: 7, n: 1, replies: [
        reply('A1', -55, 'On it.', { kind: 'update', told: true }),
        ...(opts.alone ? [] : [reply('A2', -50, 'The posts are in. The wire is on order.')]),
        reply('A3', -30, 'The wire came and is up.', wrote ? { acted: { at: iso(-1), how: 'reply' } } : { acted: { at: iso(-20), how: 'ack' } }),
        reply('A4', -10, 'The gate is hung as well.'),
      ], ...(wrote ? { readAt: iso(-1) } : {}), answer: { text: 'The wire came and is up.', at: iso(-30) } },
      ...(wrote ? [{ id: WROTE, at: iso(-1), text: 'Paint the gate too.', via: 'follow-up', re: ASKED, inBox: true, by: 'human', req: 8, n: 5, replies: [] }] : []),
    ],
    reply: 'The gate is hung as well.', replyAt: iso(-10), ...opts.more,
  })
  return { ...t, status5: status5Of(t as never, T0) } as never as OrgThread
}
const PRESS = [{ id: '#7 A4', at: iso(-10) }]

describe('his Acknowledge of one message while another waits for him', () => {
  for (const state of ['answered', 'working', 'pending']) for (const wrote of [false, true]) {
    it(`leaves the card where it is: ${state}${wrote ? ', after his reply to another one' : ''}`, () => {
      const t = row(state, wrote)
      expect(leftOnPress(t, PRESS, T0).his).toBe(true)
      expect(answersTakeCard(t, PRESS as never, [t], T0)).toBe(false)
    })
    it(`takes it when it was the last one: ${state}${wrote ? ', after his reply to another one' : ''}`, () => {
      const t = row(state, wrote, { alone: true })
      expect(leftOnPress(t, PRESS, T0).his).toBe(false)
      expect(answersTakeCard(t, PRESS as never, [t], T0)).toBe(true)
    })
  }
})

describe('the list, as he presses', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  let out: ReturnType<typeof useAckStay> | null = null
  let server: OrgThread
  const update = async (_id: string, _patch: object, _card?: string, opts?: WriteOpts) => { opts?.saved?.(server); return true }
  const Harness = ({ threads }: { threads: OrgThread[] }) => { out = useAckStay({ threads, error: null, update, split: async () => true, heard: () => {} } as never, 'node-garden', { every: true } as never); return null }
  const draw = (t: OrgThread) => act(async () => { root!.render(createElement(Harness, { threads: [t] })) })
  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    Object.assign(globalThis, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  })
  afterEach(async () => { await act(async () => { root!.unmount() }) })

  /** He replies from the card, the server reads the one message he answered, and he acknowledges the newest. */
  const walk = async (alone: boolean) => {
    root = createRoot(document.createElement('div'))
    const first = row('answered', false, { alone })
    await draw(first)
    const wrote = row('working', true, { alone })
    await act(async () => { out!.state.heard(first.id, wrote, 'Paint the gate too.', { re: ASKED, seen: { id: ASKED, at: iso(-10) }, key: ASKED }) })
    await draw(wrote)
    const read = { ...wrote, messages: wrote.messages.map((m) => ({ ...m, replies: ((m as { replies?: Array<{ name: string }> }).replies ?? []).map((r) => (r.name === 'A4' ? { ...r, acted: { at: iso(0), how: 'ack' } } : r)) })) } as never as OrgThread
    server = { ...read, status5: status5Of(read as never, T0) } as never as OrgThread
    await act(async () => { await out!.state.update(first.id, { ack_answers: PRESS } as never, undefined, { box: '#7 A4' } as never) })
    await draw(server)
    return first.id
  }
  it('greys the one he pressed and leaves the card his, with another unread', async () => {
    const id = await walk(false)
    expect(boxGreyed(out!.greyed, id, '#7 A4', iso(-10))).toBe(true)
    expect(cardGreyed(out!.greyed, id)).toBe(false)
    expect(leftOnPress(server, greyedOn(out!.greyed.stays.get(id)), T0), 'what its head says').toEqual({ status: 'read', his: true })
  })
  it('greys the card whole when it was the last', async () => {
    const id = await walk(true)
    expect(cardGreyed(out!.greyed, id)).toBe(true)
  })
  it('keeps the card his after its own key, when the server says another message waits', async () => {
    root = createRoot(document.createElement('div'))
    const first = row('answered', false, { alone: true })
    await draw(first)
    // One more came with the press on its way: the server read what the key named, and that one is unread.
    const late = row('answered', false)
    const read = { ...late, messages: late.messages.map((m) => ({ ...m, replies: (m as { replies: Array<{ name: string }> }).replies.map((r) => (r.name === 'A4' ? { ...r, acted: { at: iso(0), how: 'ack' } } : r)) })) }
    server = { ...read, status5: status5Of(read as never, T0) } as never as OrgThread
    await act(async () => { await out!.state.update(first.id, { ack_answers: PRESS } as never, undefined, {}) })
    expect(cardGreyed(out!.greyed, first.id)).toBe(false)
    expect(boxGreyed(out!.greyed, first.id, '#7 A4', iso(-10))).toBe(true)
  })
})
