/**
 * What a session keeps of his inputs: when he last wrote to it, and the queue row each of his last ones went as, by which
 * person-inputs.ts finds the message he sent and the decision it answers. The machine that runs the session writes it.
 */
import { log } from '../../logging/index.js';
import type { PersonInput, SessionRecord } from '../types.js';

/** At most this many of his inputs are kept on a session, the newest ones. */
const PERSON_INPUTS_MAX = 20;

/** The fields of a session that say when he wrote to it. */
export type InputRecord = Pick<SessionRecord, 'humanInputAt' | 'chatInputAt' | 'personInputs'>;

/**
 * The stamp of his inputs that came at `at`, each sent as queue row `row`. `chat`: typed into the chat (phase.ts isChatSendSource).
 * A row sent again is the same message: it stands once, at its newest time. Pure.
 */
export function personInputStamp(cur: InputRecord, at: string, sent: ReadonlyArray<{ row?: string; chat?: boolean }>): InputRecord {
  const kept = cur.personInputs ?? [], was = cur.humanInputAt;
  // One stamped with no row (an older Walnut's) stays in the list as one nothing is known of.
  const before: PersonInput[] = was && !kept.some((i) => i.at === was) ? [...kept, { at: was, ...(cur.chatInputAt === was ? { chat: true as const } : {}) }] : kept;
  // What an input speaks to stays with its row (inputSpeaksTo may write it first).
  const toOf = (row: string | undefined): { to?: string } => { const to = row ? kept.find((i) => i.row === row)?.to : undefined; return to ? { to } : {}; };
  const now = sent.map(({ row, chat }): PersonInput => ({ at, ...(row ? { row } : {}), ...(chat ? { chat: true as const } : {}), ...toOf(row) }));
  return { humanInputAt: at, ...(now.some((i) => i.chat) ? { chatInputAt: at } : {}), personInputs: [...before.filter((i) => !i.row || !now.some((n) => n.row === i.row)), ...now].slice(-PERSON_INPUTS_MAX) };
}

/** What he sent as `row` at `at` speaks to `to` alone (sessions/hold-box.ts), whether or not the send stamped it yet. One heard of late takes its place in time: readers take the last for the newest. Never throws. */
export async function inputSpeaksTo(sessionId: string, row: string, to: string, at: string): Promise<void> {
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  await updateSessionRecordConditionally(sessionId, (cur) => {
    const kept = cur.personInputs ?? [];
    return { personInputs: kept.some((i) => i.row === row) ? kept.map((i) => (i.row === row ? { ...i, to } : i)) : [...kept, { at, row, chat: true as const, to }].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-PERSON_INPUTS_MAX) };
  }, () => true, { preserveLastActiveAt: true, judgeStub: true })
    .catch((err: unknown) => log.session.warn('what his words speak to was not noted on their session', { sessionId, error: err instanceof Error ? err.message : String(err) }));
}

/** He took back what went as `rows` (his Delete of a queued message, a Stop): it was said nowhere now, so it speaks to no question, also once the card it opened is gone. Never throws. */
export async function inputsTakenBack(sessionId: string, rows: readonly string[]): Promise<void> {
  const his = (i: PersonInput): boolean => !!i.chat && !!i.row && rows.includes(i.row);
  const { getSessionByClaudeId, updateSessionRecordConditionally } = await import('../session-tracker.js');
  await updateSessionRecordConditionally(sessionId, (cur) => ({ personInputs: cur.personInputs!.map((i) => (his(i) ? { at: i.at, row: i.row } : i)) }), (cur) => !!cur.personInputs?.some(his), { preserveLastActiveAt: true, judgeStub: true })
    .catch((err: unknown) => log.session.warn('words taken back were not noted on their session', { sessionId, error: err instanceof Error ? err.message : String(err) }));
  await (await import('./hold-box.js')).holdBoxTakenBack((await getSessionByClaudeId(sessionId).catch(() => null))?.taskId, rows);
}
