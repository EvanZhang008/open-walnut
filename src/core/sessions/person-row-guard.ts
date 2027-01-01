/**
 * Words a person typed leave a session's queue unsent only by that person's own removal of that
 * message (2026-12-02 audit of the 11-30 loss, item 2: DELETE /sessions/:id/queue/:mid removed any
 * row for any caller, so a session's `api` call could drop his queued words and the ledger said only
 * `removed`).
 *
 * The one check every door that removes or rewrites a queued row on a caller's word asks (the console's
 * Delete and Edit, the phone's DELETE and PATCH, an agent's `api` call, the companion's relay):
 *
 *   his row (sentBy: person), the caller is the person   removed or edited; the ledger says by whom and where
 *   his row, any other caller                            kept as he wrote it, still goes as his message;
 *                                                        the caller hears why (409 person_words_kept)
 *   any other row (an agent's, Walnut's, an older row)   removed or edited by any caller, recorded with `by`
 *
 * The routes stay open to every caller (Every human action is an agent action too): an agent removes
 * its own and Walnut's rows as before, and only his words wait for him. Walnut's own ways a row
 * leaves unsent are listed with their reasons in tests/core/org/person-row-takeback-guard.test.ts.
 */
import { EventNames } from '../event-bus.js';
import { UNKNOWN_ASKER } from './end-cause.js';
import type { RowEditor } from './queue-edit-frame.js';
import type { ExitNote } from '../session-queue-exits.js';

/** Who asks, as changedBy (web/routes/changed-by.ts) words it ('human', 'task:<id>', 'agent ...'), and the door it came by. */
export interface RowCaller {
  by: string;
  /** `console` (the web composer), `api` (an HTTP call: the phone, the CLI, an agent's api op), `companion` (relayed). */
  door: 'console' | 'api' | 'companion';
}

/** The code a kept row answers with (api-v1.md). */
export const PERSON_WORDS_KEPT = 'person_words_kept';

/** The answer of a door that kept his row: its words say why (keptFor); a coded refusal (lib/coded-refusal.ts). */
export class PersonWordsKeptError extends Error {
  readonly status = 409;
  readonly code = PERSON_WORDS_KEPT;
  constructor(message: string) {
    super(message);
    this.name = 'PersonWordsKeptError';
  }
}

/**
 * A browser under automation is an agent whatever else the request says (automated-client.ts): its
 * caller for a queue change, on every door. Null for any other request or socket call.
 */
export async function automatedRowCaller(door: RowCaller['door']): Promise<RowCaller | null> {
  const { AUTOMATED_SEND_SOURCE, ambientStandIn } = await import('./stand-in-client.js');
  const standIn = ambientStandIn();
  if (!standIn) return null;
  return { by: `agent (a ${standIn.source === AUTOMATED_SEND_SOURCE ? 'browser under automation' : standIn.label})`, door };
}

/** A row of words a person typed (queueSentBy). An older row with no `sentBy` reads as before: anyone's. */
export function personsRow(row: { sentBy?: string } | null | undefined): boolean {
  return row?.sentBy === 'person';
}

/** The caller is the person himself (changedBy's 'human'). */
export function callerIsPerson(caller: RowCaller): boolean {
  return caller.by === 'human';
}

/**
 * `caller` on `row`. One nobody named (UNKNOWN_ASKER) came through an older companion, which let only the person
 * change a row of theirs: such a row was changed by them. Of any other row it stays not known.
 */
export function callerOn(row: { sentBy?: string } | null | undefined, caller: RowCaller): RowCaller {
  return caller.by === UNKNOWN_ASKER && personsRow(row) ? { ...caller, by: 'human' } : caller;
}

/** The caller as the editor of a row (queue-edit-frame.ts): undefined for the person, else an agent, by its task where it has one. */
export function rowEditorOf(caller: RowCaller): RowEditor | undefined {
  if (callerIsPerson(caller)) return undefined;
  const taskId = /^task:(\S+)/.exec(caller.by)?.[1];
  return { source: 'api-agent', ...(taskId ? { taskId } : {}), ...(caller.by === UNKNOWN_ASKER ? { label: 'an edit, not known by whom' } : {}) };
}

/**
 * The one check: null when `caller` may remove or rewrite `row`, else the answer naming why it stays.
 * A row the door cannot read (on a host that did not list it) is never handed to this with a guess:
 * the door leaves it for any caller but the person (host-queue-rows.ts discardQueued).
 */
export function keptFor(row: { sentBy?: string } | null | undefined, caller: RowCaller, change: 'remove' | 'edit'): string | null {
  if (callerIsPerson(caller) || !personsRow(row)) return null;
  return change === 'remove'
    ? 'Not removed: this queued message is words the user typed, and only he removes his own message. It stays queued and goes to the session as his message.'
    : 'Not edited: this queued message is words the user typed, and only he changes them. It stays queued as he wrote it and goes to the session as his message.';
}

/**
 * How words kept for a message that was still on its way (relay-fates.ts noteReworded) go into `row` now that it is
 * here: as the person's ({}), as another's (`by`), or not at all (null), when they are another's and the row is the person's.
 */
export function rewordingOf(row: { sentBy?: string }, by: string | undefined): { by?: RowEditor } | null {
  const caller = callerOn(row, { by: by ?? 'human', door: 'companion' });
  if (keptFor(row, caller, 'edit')) return null;
  const editor = rowEditorOf(caller);
  return editor ? { by: editor } : {};
}

/** What the delivery ledger records for a removal on a caller's word: who, and from where (the ledger's own step time is when). */
export function removalExit(caller: RowCaller): ExitNote {
  return { step: 'removed', why: `discarded by ${caller.by} from the ${caller.door}`, via: caller.door };
}

/** A ledger step's `why` that says the person himself discarded the row (removalExit). */
export function discardedByPerson(why: string | undefined): boolean {
  return typeof why === 'string' && why.startsWith('discarded by human ');
}

/** The rows a queue event says he took back before the session read them: a Stop that hands them back, or his own Delete. Pure. */
export function rowsHeTookBack(event: { name: string; data?: unknown }): string[] {
  const d = (event.data ?? {}) as { messageIds?: string[]; exits?: Record<string, { why?: string }> };
  if (event.name !== EventNames.SESSION_QUEUED_CANCELLED && event.name !== EventNames.SESSION_QUEUE_LEFT) return [];
  return (d.messageIds ?? []).filter((id) => event.name === EventNames.SESSION_QUEUED_CANCELLED || discardedByPerson(d.exits?.[id]?.why));
}
