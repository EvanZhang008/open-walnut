/**
 * The List and By conversation are two drawings of one thread, each with a chain of steps of its own (request-one-answer.ts requestBoxes,
 * thread-time-model.ts itemsOfThread). What the one says he has to read or to decide, the other says too, and both hold all the server
 * counts: an unread answer that By conversation put under "Nothing for you now" was read by nobody. And on a card with Requests every
 * message is in one: a line "Acknowledged" outside them all says of nothing what it is of.
 *
 * Over threads made at random by a seed of their own: each way a message of his came to be there (merged in from another card too), each
 * kind of thing said to it, and words only the card itself keeps. The page's own functions, no page; invented garden words.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => { class S { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null } setItem(k: string, v: string) { this.m.set(k, String(v)) } removeItem(k: string) { this.m.delete(k) } clear() { this.m.clear() } key(i: number) { return [...this.m.keys()][i] ?? null } get length() { return this.m.size } }
  Object.defineProperty(globalThis, 'localStorage', { value: new S(), configurable: true, writable: true }) })
const { requestSwitches } = await import('../helpers/request-page')
const { cardView } = await import('../../src/core/org/thread-view')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { requestBoxes } = await import('../../web/src/components/org/request-one-answer')
const { cardHeads, headOfBox } = await import('../../web/src/components/org/request-runs')
const { boxesIn, itemsOfThread } = await import('../../web/src/components/org/thread-time-model')
const { needsHimIn } = await import('../../web/src/components/org/time-needs')
const { boxesAsking } = await import('../../web/src/components/org/kept-question')
const { everyBoxAck } = await import('../../web/src/components/org/thread-card-ack')
const { conversationsOf } = await import('../../web/src/components/org/conversation-status')
const { asksOf, piecesOf } = await import('../../web/src/components/org/request-pieces')
beforeAll(() => { requestSwitches(true) })

type Row = Record<string, any>
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString(), NONE = new Set<string>()
let seed = 7
const next = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }, pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!
/** What the agent can have said, and what became of it. */
const REPLIES: Record<string, Row | (() => Row)> = {
  read: { acted: { how: 'ack', at: at(1) } }, unread: {}, summary: { from: 'summary' }, summaryRead: { from: 'summary', acted: { how: 'ack', at: at(1) } }, none: { noAnswer: true }, summaryNone: { from: 'summary', noAnswer: true }, unplaced: { placed: undefined }, summaryUnplaced: { from: 'summary', placed: undefined },
  told: { kind: 'update', told: true, acted: { how: 'told', at: at(1) } }, news: { kind: 'update', from: 'summary' }, done: { acted: { how: 'done', at: at(1), in: at(1) } }, later: { snoozed: { until: new Date(NOW + 3.6e6).toISOString(), at: at(1) } },
}
const ask = (n: string, more: Row): Row => ({ kind: 'ask', from: 'ask', ask: `Which ${n}?`, askId: `ask-${n}`, options: ['One', 'Two'], ...more })
Object.assign(REPLIES, { picked: () => ask(`p${next()}`, { acted: { how: 'choice', at: at(1), ended: true, pick: { label: 'One' } } }), voided: () => ask(`v${next()}`, { acted: { how: 'legacy', at: at(1) } }), worded: () => ask(`w${next()}`, { acted: { how: 'reply', at: at(1), ended: true } }), kept: () => ask(`k${next()}`, { undecided: true, keptOpen: at(3) }), opens: { asks: 'Opened by the agent' }, opensRead: { asks: 'Opened too', acted: { how: 'ack', at: at(1) } } })
/** How a message of his came to be in the thread, and in which Request. */
const HIS: Record<string, Row> = { titled: {}, same: {}, merged: { mergedFrom: 'th-0a1b2c3d9999', mergedAt: at(2) }, mergedSame: { mergedFrom: 'th-0a1b2c3d9999', mergedAt: at(2) }, mergedPlain: { mergedFrom: 'th-0a1b2c3d9999', mergedAt: at(2) }, plain: {}, about: {}, asksNothing: { asksNothing: true } }
function made(): Row {
  const messages: Row[] = []; let n = 0, min = 900
  const all: string[] = [], reply = (kind: string) => { n++; min -= 7; all.push(kind); return { name: `A${n}`, id: `rp-0a1b2c3d7e${String(n).padStart(2, '0')}`, n, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text: `Said w${n}x about the bed.`, ...(typeof REPLIES[kind] === 'function' ? (REPLIES[kind] as () => Row)() : REPLIES[kind]) } }
  const t: Row = { id: 'th-0a1b2c3d7f01', title: 'Beds by the wall', titled: true, state: pick(['answered', 'working', 'waiting']), createdAt: at(950), updatedAt: at(1), entriesRead: {}, messages }
  if (next() < 0.4) { all.push('POST:'); const by = pick(['node', 'human']); t.opener = { id: 'rp-0a1b2c3d7e00', text: 'The beds are dug.', at: at(910), from: by === 'human' ? 'chat' : 'node', by: by === 'human' ? 'human' : 'task:x', req: 1, round: 'A', ...(next() < 0.5 ? { asks: 'Post' } : {}), replies: next() < 0.5 ? [reply(pick(Object.keys(REPLIES)))] : [] } }
  const count = 1 + Math.floor(next() * 4)
  for (let i = 0; i < count; i++) {
    const kind = pick(Object.keys(HIS)); min -= 7; all.push(`| ${kind}:`)
    const titled = messages.filter((m) => m.asks), id = `tm-0a1b2c3d7f${10 + i}`
    const m: Row = { id, at: at(min), text: `Word h${i}x of mine?`, via: pick(['chat', 'follow-up']), by: 'human', ...(next() < 0.7 ? { ownAnswer: true } : {}), ...(next() < 0.7 ? { readsNothing: true } : {}), round: 'A', req: i + 2, ...HIS[kind], replies: [] }
    if (kind === 'titled' || kind === 'merged' || !titled.length && kind !== 'plain' && kind !== 'asksNothing') m.asks = `Ask ${i}`
    else if (kind === 'same' || kind === 'mergedSame') m.sameAs = pick(titled).id
    else if (kind === 'about') m.reactsTo = { req: pick(titled).req }
    const r = Math.floor(next() * 4); for (let j = 0; j < r; j++) m.replies.push(reply(pick(Object.keys(REPLIES))))
    if (m.replies.length && next() < 0.4) { const last = m.replies[m.replies.length - 1]; m.answer = { text: last.text, at: last.at } }
    messages.push(m)
  }
  const last = [...(t.opener?.replies ?? []), ...messages.flatMap((m: Row) => m.replies)].filter((r: Row) => r.kind !== 'update' || r.from === 'summary').at(-1)
  if (next() < 0.2 && messages.length) { const m = pick(messages); if (!m.replies.length) { m.answer = { text: `Kept as text alone ${m.id}.`, at: m.at.slice(0, -4) + '9Z' }; if (next() < 0.5) m.readAt = at(1); all.push('+textAlone') } }
  if (next() < 0.2) { Object.assign(t, { reply: 'Words of the card alone.', replyAt: at(next() < 0.5 ? min - 2 : 905), reply_by: 'task:x', ...(next() < 0.5 ? { entriesRead: { description: at(1) } } : {}) }); all.push('+cardWords') }
  else if (last && next() < 0.7) Object.assign(t, { reply: last.text, replyAt: last.at, reply_by: 'task:x' })
  if (next() < 0.25 && messages.length) { const m = pick(messages), r = { ...reply('unread'), kind: 'ask', from: 'ask', ask: 'Leeks or beans?', askId: 'ask-now', options: ['One', 'Two'] }; m.replies.push(r); all.push(`+asks on ${m.id.slice(-2)}`); Object.assign(t, { state: 'needs', ask: r.ask, askId: 'ask-now', needsAt: r.at, options: ['One', 'Two'].map((label, i) => ({ id: `o${i}`, label })), reply: r.text, replyAt: r.at, replyIs: 'reply' }) }
  else if (next() < 0.15) t.closed = { how: 'acked', by: 'human', at: at(min + 3) }
  t.status5 = status5Of(t, NOW); t.named = all.join(' ')
  return t
}

/** What the boxes `of` thread `t` ask him to read, by its name, and to decide, by when it was asked. */
const asking = (t: Row, of: readonly Row[]): string[] => [...new Set(of.flatMap((b) => (b.kind === 'decision' ? [`decide ${b.at}`] : piecesOf(t as never, b as never).filter((x) => asksOf(x, null)).map((x) => (x.each.asks !== undefined || x.each.status === 'decide' ? `decide ${x.p.at}` : x.each.own?.id ?? `at ${x.p.at}`)))))].sort()

describe.each([['today\'s look', false], ['the lighter look', true]] as const)('%s', (_look, light) => {
  const facts = { everyAck: true, once: true, status: true, aside: light, decision: (t: Row) => ({ stored: t, decides: t.state === 'needs' }) } as never
  it('what asks him in the List asks him in By conversation, nothing the server counts is missing, and every message is in a Request where there is one', () => {
    const bad: string[] = [], outside: string[] = [], short: string[] = []
    for (let i = 0; i < 1500; i++) {
      const t = made(), card = everyBoxAck(boxesAsking(t as never, cardView(t as never, NONE, { reply: true }) as never, NONE, t.state === 'needs', NOW)), heads = cardHeads(t as never)
      const drawn = requestBoxes(card, t as never, conversationsOf(t as never)), all = [...(drawn.decision ? [drawn.decision] : []), ...drawn.open, ...drawn.earlier], list = asking(t, all)
      // On a closed card each item is one that rests: he has it to read there, and it asks for nothing.
      const conversation = asking(t, itemsOfThread(t as never, NONE, NOW, facts).filter((c) => needsHimIn(c, false) || t.closed).flatMap((c) => [...boxesIn(c)]))
      if (list.join() !== conversation.join()) bad.push(`${t.state} ${t.named}\n  List             ${list.join(', ')}\n  By conversation  ${conversation.join(', ')}`)
      const served = Object.entries(t.status5.messages as Record<string, string>).filter(([id, x]) => (x === 'read' || x === 'decide') && !id.endsWith('e00')).length
      if (list.length < served) short.push(`${t.state} ${t.named}\n  the server counts ${served}, the List has ${list.join(', ')}`)
      if ([...heads.values()].some((h) => h.n)) outside.push(...all.filter((b) => b.kind !== 'decision' && !headOfBox(heads, b)?.n).map((b) => `${b.key} of ${t.named}`))
    }
    expect(bad.slice(0, 3), `${bad.length} differ`).toEqual([])
    expect(short.slice(0, 3), `${short.length} short`).toEqual([])
    expect(outside.slice(0, 3), `${outside.length} outside every Request`).toEqual([])
  })
})
