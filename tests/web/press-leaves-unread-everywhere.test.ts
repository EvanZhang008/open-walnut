/**
 * A press on one message never says the card is through while the server still has one for him (2026-12-25: a card the
 * agent opened, two updates unread, his Acknowledge on one: its head said Done and it left the Time view, until the page
 * was loaded again). One rule for every kind of card, asked in every place a card is drawn. Each kind goes through each
 * place: a new kind without its place, or a new place without its kinds, fails here. The server is the real one
 * (threads-store.ts updateThread). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { status5Of } from '../../src/core/org/thread-status5'
import { headLeft, statusAfter } from '../../web/src/components/org/stay-head-part'
import { leftOnPress, type Press } from '../../web/src/components/org/thread-pressed'
import { splitForHim } from '../../web/src/components/org/time-for-him'
import type { OrgThread } from '../../web/src/api/org-threads'
import { named } from '../../src/core/org/which-message-name.js'

const T0 = Date.parse('2026-12-25T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
type R = { id: string; name: string; at: string; kind: string; text: string; from: string; acted?: object; [k: string]: unknown }
const reply = (n: number, min: number, kind: string, text: string, more: object = {}): R => ({ id: `rp-0b000000000${n}`, name: `A${n}`, at: iso(min), filedAt: iso(min), kind, text, from: 'summary', ...more })
const ASKED = 'tm-0b0000000001', SECOND = 'tm-0b0000000002'
const base = { id: 'th-0b0000000000', title: 'The rain barrel', titled: true, createdAt: iso(-90), updatedAt: iso(-5) }
const his = (id: string, min: number, req: number, replies: R[], answer?: object) => ({ id, at: iso(min), text: 'Where does the barrel stand?', via: 'chat', by: 'human', req, round: 'A', replies, ...(answer ? { answer } : {}) })
const BY = 'It stands by the shed.', TAP = 'The tap is on the barrel now.'

/** Every kind of card, with two messages for him; each press reads one of them as the page names it. */
const KINDS: Record<string, { t: object; presses: Array<{ press: Press; reads: string }> }> = {
  'one he asked, two answers in one Request': {
    t: { ...base, state: 'answered', messages: [his(ASKED, -60, 1, [reply(1, -30, 'answer', BY), reply(2, -10, 'answer', TAP)], { text: TAP, at: iso(-10) })] },
    presses: [{ press: { id: '#1 A1', at: iso(-30) }, reads: 'A1' }, { press: { id: '#1 A2', at: iso(-10) }, reads: 'A2' }, { press: { id: ASKED, at: iso(-30) }, reads: 'A1' }],
  },
  'one he asked, two Requests': {
    t: { ...base, state: 'answered', messages: [his(ASKED, -60, 1, [reply(1, -30, 'answer', BY)], { text: BY, at: iso(-30) }), his(SECOND, -20, 2, [reply(2, -10, 'answer', TAP)], { text: TAP, at: iso(-10) })] },
    presses: [{ press: { id: ASKED, at: iso(-30) }, reads: 'A1' }, { press: { id: SECOND, at: iso(-10) }, reads: 'A2' }],
  },
  'one the agent opened, two updates and no Request': {
    t: { ...base, state: 'answered', opener: { at: iso(-30), text: BY, from: 'node', by: 'task:my-garden', req: 3, round: 'A', n: 1, id: 'rp-0b0000000001', replies: [{ ...reply(1, -30, 'answer', BY, { from: 'opener' }), id: undefined }, reply(2, -10, 'answer', TAP, { placed: true })] }, reply: TAP, replyAt: iso(-10), messages: [] },
    presses: [{ press: { id: 'opener', at: iso(-30) }, reads: 'A1' }, { press: { id: 'description', at: iso(-10) }, reads: 'A2' }],
  },
  'only updates under what he asked': {
    t: { ...base, state: 'working', messages: [his(ASKED, -60, 1, [reply(1, -30, 'update', BY), reply(2, -10, 'update', TAP)])], reply: TAP, replyAt: iso(-10) },
    presses: [{ press: { id: '#1 A1', at: iso(-30) }, reads: 'A1' }, { press: { id: 'description', at: iso(-10) }, reads: 'A2' }],
  },
  'a decision beside an update': {
    t: { ...base, state: 'needs', needsAt: iso(-10), ask: 'Move it to the west wall?', askId: 'ask-barrel', options: ['Move it', 'Leave it'], messages: [his(ASKED, -60, 1, [reply(1, -30, 'update', BY), reply(2, -10, 'ask', 'Move it to the west wall?', { ask: 'Move it to the west wall?', askId: 'ask-barrel', options: ['Move it', 'Leave it'] })])] },
    presses: [{ press: { id: '#1 A1', at: iso(-30) }, reads: 'A1' }],
  },
}
/** As the server sends a card: its words say which message they are. */
const served = (raw: object): OrgThread => { const t = named(raw); return { ...t, status5: status5Of(t as never, T0) } as never }
/** `t` as the server answers a press that read the reply `name`. */
const filed = (t: object, name: string): OrgThread => {
  const act = <M extends { replies?: R[] }>(m: M): M => ({ ...m, ...(m.replies ? { replies: m.replies.map((r) => (r.name === name ? { ...r, acted: { at: iso(0), how: 'ack' } } : r)) } : {}) })
  const x = t as { messages: Array<{ replies?: R[] }>; opener?: { replies?: R[] } }
  return served({ ...t, messages: x.messages.map(act), ...(x.opener ? { opener: act(x.opener) } : {}) })
}

const ASKS = ['read', 'decide']
/** Every place that says a card is through, or takes it away. */
const PLACES: Record<string, (t: OrgThread, press: Press) => boolean> = {
  'the head, on the List, the Tree and in the chat': (t, p) => { const s = headLeft(t, [p]); return s === null || ASKS.includes(s) },
  'the number at the top': (t, p) => ASKS.includes(statusAfter(t as never, [p], T0)!),
  'whether the card greys whole': (t, p) => leftOnPress(t, [p], T0).his,
  'Time, what goes under its last line': (t) => splitForHim([t], (x) => x.id, (x) => leftOnPress(x, [], T0).his, { top: new Set(), rest: new Set() }).top.length === 1,
}

describe('one message read, another waiting', () => {
  for (const [kind, { t, presses }] of Object.entries(KINDS)) for (const [place, asksHim] of Object.entries(PLACES)) for (const { press, reads } of presses) {
    it(`${kind}: ${place} (${press.id}, ${reads})`, () => {
      expect(asksHim(served(t), press), 'at his press').toBe(true)
      expect(asksHim(filed(t, reads), press), 'as the server answered').toBe(true)
    })
  }
  // The other way: his last press ends it, at the press and once the server has it.
  for (const [kind, { t, presses }] of Object.entries(KINDS)) if (presses.length > 1) for (const [place, asksHim] of Object.entries(PLACES)) for (const { press, reads } of presses.slice(0, 2)) {
    it(`${kind}: ${place}, the last one read (${press.id}, ${reads})`, () => {
      const before = filed(t, reads === 'A1' ? 'A2' : 'A1')
      if (!place.startsWith('Time')) expect(asksHim(before, press), 'at his press').toBe(false)
      const { status5: _s, ...bare } = before as unknown as Record<string, unknown>
      expect(asksHim(filed(bare, reads), press), 'as the server answered').toBe(false)
    })
  }
  it('the Time view asks the row the server has, never his presses', () => {
    const src = readFileSync(fileURLToPath(new URL('../../web/src/components/org/OrgThreads.tsx', import.meta.url)), 'utf8')
    expect(src).toMatch(/const leftOf = [^\n]*leftOnPress\([^\n]*given\.threads[^\n]*, \[\]\)\.his/)
  })
})
