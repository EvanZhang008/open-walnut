/**
 * An invented thread for the answered-since.ts rule: answered, with a thread_update summary written
 * after the last message, some hand-off rows settled before the summary and one never settled, handed
 * to a long-lived teammate. Shared by the replay (tests/core/org/answered-since-handed-live.test.ts) and
 * the live-state ratchet (tests/core/org/answered-since-guard.test.ts). Built with the real writer
 * (updateThread, the thread_update path). Invented garden data.
 */
import { emptyThreads, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { StampedTask } from '../../../src/core/org/thread-at-work.js'

/** Day 0 holds the questions; day 1 is the day after, when a reminder could fire. */
export const at = (d: number, h: number, m = 0) => new Date(Date.UTC(2026, 3, 6 + d, h, m)).toISOString()
export const NODE = 'task:node-1' as const
export const ID = 'th-orchard'
export const SUB = 'sub-orchard'
export const SUMMARY = 'The pear trees go along the north wall, the plums by the pond, and the hedge is trimmed in May.'
export const OPEN_Q = 'and when do we graft the pears?'
/** When the summary was written. */
export const SUMMARY_AT = at(0, 21)

type Msg = OrgThread['messages'][number]
export type Ans = NonNullable<Msg['answer']>
export const ask = (id: string, when: string, text: string, answer?: Ans): Msg => ({ id, at: when, text, via: 'chat', ...(answer ? { answer } : {}) }) as Msg
const handed = (when: string, extra: Partial<Ans> = {}): Ans => ({ text: 'Handed to the orchard task.', at: when, part: true, interim: true, handedTo: [SUB], ...extra }) as Ans

/** Example messages, all on day 0 and before the summary; three hand-off rows, two settled before the summary. */
function messages(): Msg[] {
  return [
    ask('tm-1', at(0, 8, 0), 'where do the pear trees go?'),
    ask('tm-2', at(0, 9, 0), 'which rootstock for the plums?', handed(at(0, 9, 5), { handedAsks: ['rq-1'], handedSettledAt: at(0, 10, 0) })),
    ask('tm-3', at(0, 10, 0), 'is the north wall warm enough?', { text: 'Warm enough for pears.', at: at(0, 10, 2), part: true } as Ans),
    ask('tm-4', at(0, 11, 0), 'how far apart do the plums stand?', handed(at(0, 11, 5), { handedAsks: ['rq-2'], handedSettledAt: at(0, 12, 0) })),
    ask('tm-5', at(0, 12, 0), 'what about the pond edge?'),
    ask('tm-6', at(0, 13, 0), OPEN_Q, handed(at(0, 13, 5))),
    ask('tm-7', at(0, 14, 0), 'do we need netting?'),
    ask('tm-8', at(0, 15, 0), 'when is the hedge trimmed?'),
    ask('tm-9', at(0, 16, 0), 'can the hens go under the trees?'),
    ask('tm-10', at(0, 17, 0), 'anything else for the orchard?'),
  ]
}

/** The example threads file: the node's thread_update summary is written at SUMMARY_AT. */
export function orchardFile(): ThreadsFile {
  const t = { id: ID, title: 'Orchard plan', state: 'working', createdAt: at(0, 8), updatedAt: at(0, 17), by: NODE, messages: messages() } as OrgThread
  return updateThread({ ...emptyThreads('node-1'), threads: [t] }, ID, { state: 'answered', reply: SUMMARY }, NODE, SUMMARY_AT).file
}
export const orchardOf = (f: ThreadsFile): OrgThread => f.threads.find((t) => t.id === ID)!
/** The example thread, taken from that file. */
export const orchardThread = (): OrgThread => orchardOf(orchardFile())

/** The teammate as the task list holds it: its status state and when it was last written. */
export const teammate = (state: 'working' | 'waiting', stamp: string): StampedTask[] => [{ id: SUB, phase: 'IN_PROGRESS', user_status: { state, at: stamp } as never }]
