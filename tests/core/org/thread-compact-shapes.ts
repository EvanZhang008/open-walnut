/**
 * The invented garden thread the Compact rule tests share (tests/core/org/thread-compact*.test.ts):
 * the greenhouse heater thread with his questions answered and none read, the names of its parts, and
 * the switches the card's boxes read.
 */
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../../src/core/org/one-matter-switch'
import type { OrgThread } from '../../../src/core/org/threads-model'
import { partMark, type CompactThread, type ThreadCompact } from '../../../src/core/org/thread-compact'

export const MOMENT = '2026-12-01T00:00:00.000Z'
export const NOW = Date.parse('2026-12-14T12:00:00.000Z')
export const at = (hhmm: string) => `2026-12-14T${hhmm}:00.000Z`
export const NONE: ReadonlySet<string> = new Set()

/** The switches the boxes read, as the Threads page has them with Compact in force; and back. */
export const switchesOn = (): void => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) }
export const switchesOff = (): void => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) }

export const Q = ['tm-0000000c0a01', 'tm-0000000c0a02', 'tm-0000000c0a03', 'tm-0000000c0a04', 'tm-0000000c0a05', 'tm-0000000c0a06']
export const SAID = [
  'It trips at about 3 am. I think the old thermostat is at fault.',
  'Correction: the thermostat is fine. The breaker trips when the heater and the pump start together.',
  'Fixed: the pump now starts 10 minutes after the heater. No trip last night. The log is in /garden/logs/heater.txt and the plan at https://example.org/greenhouse/plan.',
  'The spare fuse is in the shed drawer.',
  'The night sensor reads 18 C again.',
  'The cover of the fuse box is back on.',
]
export const ASKED = ['Why does the heater trip at night?', 'Is it the thermostat?', 'Is it fixed now?', 'Where is the spare fuse?', 'And the night sensor?', 'Is the fuse box closed again?']

/** His message `i` with the node's answer to it, both on the morning of the 14th. */
export const msg = (i: number, extra: Record<string, unknown> = {}) => ({
  id: Q[i]!, at: at(`0${3 + i}:00`), text: ASKED[i]!, via: 'chat', readsNothing: true,
  answer: { text: SAID[i]!, at: at(`0${3 + i}:05`), part: true }, ...extra,
})
export const ref = (i: number) => ({ id: Q[i]!, at: at(`0${3 + i}:05`) })
/** The same part as a run writes it: with the mark of its words. */
export const marked = (i: number) => ({ ...ref(i), h: partMark(SAID[i]!) })

/** The greenhouse heater thread with his first `n` questions answered, none read. */
export function heater(n: number, extra: Record<string, unknown> = {}): OrgThread {
  return {
    id: 'th-00000000c0a1', title: 'Greenhouse heater trips at night', titled: true, state: 'answered',
    createdAt: at('03:00'), updatedAt: at('07:45'), by: 'task:lead',
    messages: Array.from({ length: n }, (_, i) => msg(i)), ...extra,
  } as unknown as OrgThread
}
export const view = (t: OrgThread) => t as unknown as CompactThread
export const record = (refs: Array<{ id: string; at: string; h?: string }>, extra: Partial<ThreadCompact> = {}): ThreadCompact => ({ text: 'Fixed: the pump starts 10 minutes after the heater.', parts: refs, at: at('08:00'), by: 'agent', ...extra })
export const frozen = <T>(v: T): T => { if (v && typeof v === 'object') { Object.values(v).forEach(frozen); Object.freeze(v) } return v }
