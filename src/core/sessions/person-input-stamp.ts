/**
 * What a session keeps of his inputs: when he last wrote to it, and the queue row each of his last ones went as, by which
 * person-inputs.ts finds the message he sent and the decision it answers. Imports nothing: the session runner writes it on every host.
 */
import type { PersonInput, SessionRecord } from '../types.js';

/** At most this many of his inputs are kept on a session, the newest ones. */
const PERSON_INPUTS_MAX = 20;

/** The fields of a session that say when he wrote to it. */
export type InputRecord = Pick<SessionRecord, 'humanInputAt' | 'chatInputAt' | 'personInputs'>;

/** The stamp of an input of his at `at`, sent as queue row `row`. `chat`: typed into the chat (phase.ts isChatSendSource). Pure. */
export function personInputStamp(cur: InputRecord, at: string, row: string | undefined, chat: boolean): InputRecord {
  const kept = cur.personInputs ?? [];
  // One stamped with no row (an older Walnut's) stays in the list as one nothing is known of.
  const before = cur.humanInputAt && !kept.some((i) => i.at === cur.humanInputAt) ? [...kept, { at: cur.humanInputAt, ...(cur.chatInputAt === cur.humanInputAt ? { chat: true as const } : {}) }] : kept;
  const input: PersonInput = { at, ...(row ? { row } : {}), ...(chat ? { chat: true as const } : {}) };
  return { humanInputAt: at, ...(chat ? { chatInputAt: at } : {}), personInputs: [...before, input].slice(-PERSON_INPUTS_MAX) };
}
