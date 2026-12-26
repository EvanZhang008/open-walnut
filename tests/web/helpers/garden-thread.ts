/** A garden thread in each status and with each kind of box, for the tests that draw its card (thread-box-reply.test.ts). Invented data. */
import type { BOX_KINDS } from '../../../web/src/components/org/thread-card-boxes-model'
import type { MESSAGE_STATUSES5 } from '../../../src/core/org/thread-status5'

export const NOW = Date.now()
export const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
export const ID = 'th-0b1c2d3e4f11'
export const MINE = 'tm-0b1c2d3e4f11'
export const OLD = 'tm-0b1c2d3e4f12'
export const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
export const BELOW = { task_id: 'task-roses-1', title: 'Roses' }
export type Row = Record<string, unknown>

export const reply = (n: number, min: number, text: string, more: Row = {}) => ({ name: 'A1', id: `rp-0b1c2d3e4f1${n}`, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...more })
export const asked = (id: string, n: number, min: number, text: string, more: Row = {}) => ({ id, at: at(min), text, via: 'follow-up', readsNothing: true, req: n, round: 'A', ...more })
export const read = (more: Row = {}) => asked(MINE, 2, 20, 'How thick a layer?', { answer: { text: 'Five centimetres.', at: at(15), part: true }, replies: [reply(2, 15, 'Five centimetres.', more)] })
export const acknowledged = asked(OLD, 1, 40, 'Which mulch?', { readAt: at(30), answer: { text: 'Bark.', at: at(35), part: true }, replies: [reply(1, 35, 'Bark.', { acted: { how: 'ack', at: at(30) } })] })
export const card = (more: Row = {}): Row => ({ id: ID, title: 'Mulch for the roses', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), messages: [acknowledged, read()], ...more })
export const DECIDE: Row = { state: 'needs', needsAt: at(10), ask: 'Now, or after the rain?', askId: 'ask-mulch-1', options: [{ id: 'now', label: 'Mulch now' }, { id: 'rain', label: 'After the rain' }], reply: 'The bark is here.', replyAt: at(10), replyIs: 'reply' }

export const STATUSES: Record<(typeof MESSAGE_STATUSES5)[number], Row> = {
  decide: card(DECIDE),
  read: card(),
  wait: card({ messages: [acknowledged, read({ snoozed: { until: new Date(NOW + 600_000).toISOString(), at: at(1) } })] }),
  acknowledged: card(),
}
export const KINDS: Record<(typeof BOX_KINDS)[number], Row> = {
  answer: card(),
  decision: card(DECIDE),
  holding: card({ state: 'working', messages: [acknowledged, asked(MINE, 2, 20, 'How thick a layer?', { answer: { text: 'Let me measure.', at: at(15), interim: true } })] }),
  // His own ask with no answer yet.
  waiting: card({ state: 'pending', messages: [acknowledged, asked(MINE, 2, 20, 'How thick a layer?')] }),
  update: card({ reply: 'The bed is dug.', replyAt: at(5), replyIs: 'reply', messages: [acknowledged] }),
  opener: card({ messages: [], opener: { id: 'rp-0b1c2d3e4f19', from: 'node', at: at(50), text: 'The plot plan is ready.' } }),
}
export const MORE: Record<string, Row> = {
  'a closed card': card({ closed: { how: 'acked', at: at(2), by: 'human' }, by: 'human' }),
}
