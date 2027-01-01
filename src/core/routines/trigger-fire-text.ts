/**
 * What one trigger fire says to the session it goes to: the trigger's whole prompt, or one line
 * that points at it when this conversation already holds it.
 *
 * Every fire used to carry the whole prompt (2026-12-23: 15 fires into one session were 52,616
 * characters, 75% of them lines an earlier fire of the same trigger had brought). Content that
 * adds to a session's context arrives once, so a repeat says "same instruction" and then only what
 * is new: the timing line, the items and the input, exactly as a whole fire has them.
 *
 * What was told is on the session's own record (`SessionRecord.triggerPromptsTold`), as a message
 * hint's is (hints/hint-send.ts): written once the row is stored, never before, and by the leader
 * alone. Stored is not read, so a repeat goes short only once the row that carried the prompt was
 * read (rowWasRead). In every doubt the fire is whole. A host that delivers a fire no server claimed keeps no
 * such record and always sends the whole prompt (providers/daemon-trigger-runs.ts).
 *
 * This is the one place the server builds a check's fire for delivery; the ratchet is
 * tests/core/routines/trigger-fire-text.test.ts.
 */

import { createHash } from 'node:crypto';
import { log } from '../../logging/index.js';
import type { FirePart } from '../../providers/trigger-envelope-core.js';
import type { CronJob, TriggerFireText } from '../cron/types.js';
import type { SessionRecord, TriggerPromptTold } from '../types.js';
import { isLiveSessionStatus } from './session-target.js';
import { buildTriggerMessage } from './trigger-envelope.js';

/**
 * Every 10th repeat is whole again, a net for what the record cannot see: an engine that drops old
 * turns without reporting a compaction, or an instruction a long conversation has moved far from.
 * At 10 the net costs a tenth of what the repeats cost, and a trigger at its default budget (24
 * fires a day) restates its instruction at least twice a day.
 */
export const FULL_PROMPT_EVERY = 10;

/** Triggers remembered per session; past it the ones told longest ago go (their next fire is whole). */
export const TRIGGERS_TOLD_MAX = 50;

const NAME_MAX = 80;

type ToldMap = Record<string, TriggerPromptTold>;
/** What decides whether the conversation still holds an earlier fire. */
type ConversationView = Pick<TriggerPromptTold, 'compact' | 'rewinds'>;

function promptHash(prompt: string): string {
  return createHash('sha256').update(prompt.trim()).digest('hex').slice(0, 16);
}

/** The one line a repeat carries in the prompt's place. Pure. */
export function samePromptLine(job: Pick<CronJob, 'id' | 'name'>, hasNews: boolean): string {
  const name = job.name.replace(/["\s]+/g, ' ').trim().slice(0, NAME_MAX);
  return `Same instruction as this trigger's earlier fire in this conversation (trigger ${job.id} "${name}"): `
    + `do it again${hasNews ? ' for what is new below' : ''}. Its full text: trigger_list {"name":"${job.id}","full":true}.`;
}

/**
 * Both forms of one delivery: one fire, or a backlog delivered as one. A prompt no longer than the
 * line that would stand for it has no short form: sending it whole costs less.
 */
export function fireTextOf(
  job: Pick<CronJob, 'id' | 'name'>, fires: readonly FirePart[], prompt: string, opts: { deliveredAtMs: number },
): TriggerFireText {
  const hasNews = fires.some((f) => (f.items?.length ?? 0) > 0 || (f.input ?? '').trim() !== '');
  const line = samePromptLine(job, hasNews);
  return {
    triggerId: job.id,
    promptHash: promptHash(prompt),
    full: buildTriggerMessage(job, fires, prompt, opts),
    repeat: line.length < prompt.trim().length ? buildTriggerMessage(job, fires, line, opts) : null,
  };
}

/** The same change made to both forms (a note of Walnut's own in the envelope's body). */
export function mapFireText(fire: TriggerFireText, change: (text: string) => string): TriggerFireText {
  return { ...fire, full: change(fire.full), repeat: fire.repeat === null ? null : change(fire.repeat) };
}

/** A compaction drops an earlier fire from the model's view, and so may an in-place rewind. */
function viewOf(record: Pick<SessionRecord, 'lastCompactUuid' | 'inPlaceRewinds'>): ConversationView {
  return {
    ...(record.lastCompactUuid ? { compact: record.lastCompactUuid } : {}),
    ...(record.inPlaceRewinds?.length ? { rewinds: record.inPlaceRewinds.length } : {}),
  };
}

/** The entry that says this conversation holds the fire's prompt, as it is now. */
function heldEntry(told: ToldMap | undefined, fire: TriggerFireText, view: ConversationView): TriggerPromptTold | undefined {
  const entry = told?.[fire.triggerId];
  return entry && entry.hash === fire.promptHash && entry.compact === view.compact && entry.rewinds === view.rewinds ? entry : undefined;
}

/**
 * The row that carried the whole prompt was read, as far as this server knows. One check for every way
 * a row can stay unread (still queued, parked, held, cancelled, removed, failed, lost): a row in a
 * queue was not read yet, and one that left counts only when the delivery ledger says the session read
 * it, for a session its host runs too. A row the ledger does not know (written with no word of its read
 * yet, older than the ledger keeps) reads as unread, so the fire goes whole.
 */
async function rowWasRead(rowId: string): Promise<boolean> {
  const { findQueuedMessage } = await import('../session-message-queue.js');
  if (await findQueuedMessage(rowId)) return false;
  const { deliveryTrailOf } = await import('../sessions/delivery-ledger-one.js');
  return (await deliveryTrailOf(rowId))?.state === 'read';
}

/** A stopped session of an engine that cannot open a past thread: this message starts it in a new, empty one. */
function startsOver(record: Pick<SessionRecord, 'acpCapabilities' | 'process_status'>): boolean {
  const can = record.acpCapabilities;
  return !!can && can.loadSession === false && can.resumeSession !== true && !isLiveSessionStatus(record.process_status);
}

/** Whether this fire may go short into the conversation `record` describes, if its row was read. Pure. */
export function repeatsPrompt(record: Pick<SessionRecord, 'lastCompactUuid' | 'inPlaceRewinds' | 'triggerPromptsTold'>, fire: TriggerFireText): boolean {
  if (fire.repeat === null) return false;
  const held = heldEntry(record.triggerPromptsTold, fire, viewOf(record));
  return !!held && held.repeats + 1 < FULL_PROMPT_EVERY;
}

/** The record after a delivery was stored as row `row`. `view` is the conversation it was decided for. Pure. */
export function toldAfter(
  told: ToldMap | undefined, fire: TriggerFireText, sent: { short: boolean; view: ConversationView; row: string; now: number },
): ToldMap {
  if (sent.short) {
    const held = heldEntry(told, fire, sent.view);
    // Forgotten or told anew in between: a repeat says nothing about the prompt.
    return held ? { ...told, [fire.triggerId]: { ...held, repeats: held.repeats + 1, ran: true as const } } : told ?? {};
  }
  const { [fire.triggerId]: _before, ...rest } = told ?? {};
  const kept = Object.entries(rest).sort(([, a], [, b]) => b.at.localeCompare(a.at)).slice(0, TRIGGERS_TOLD_MAX - 1);
  return {
    ...Object.fromEntries(kept),
    [fire.triggerId]: { hash: fire.promptHash, at: new Date(sent.now).toISOString(), repeats: 0, row: sent.row, ...sent.view },
  };
}

/** The text a delivery sends, and what to call with the row once it is stored. */
export interface ChosenFireText {
  text: string;
  /** Record what was told. Never throws; a record that could not be written makes the next fire whole. */
  stored(row: { id: string; sessionId: string; message: string }): Promise<void>;
}

/** Which form goes into `sessionId`: the decision every server delivery of a fire asks. Never throws. */
export async function chooseFireText(sessionId: string, fire: TriggerFireText): Promise<ChosenFireText> {
  try {
    // The record is the leader's; another server's copy may lag behind what was told or compacted.
    if ((await import('../server-role.js')).role() !== 'leader') return { text: fire.full, stored: async () => {} };
    // The session the queue will really put it in (sendMessageToSession asks the same).
    const { activeSessionFor, movingFrom } = await import('../sessions/engine-switch.js');
    const target = await activeSessionFor(sessionId);
    // Held for the session its task changes to, which heard nothing of this trigger yet.
    const forNext = movingFrom({ sessionId: target }) !== undefined;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(target);
    if (!record) return { text: fire.full, stored: async () => {} };
    // Read now, not when the row is stored: a compaction in between makes the next fire whole.
    const view = viewOf(record);
    const held = record.triggerPromptsTold?.[fire.triggerId];
    const short = !forNext && !!held && repeatsPrompt(record, fire) && !startsOver(record) && (held.ran === true || await rowWasRead(held.row));
    const text = short ? fire.repeat! : fire.full;
    return {
      text,
      stored: async (row) => {
        // A resend that met its own row still queued: that row's text is what counts, and it was recorded.
        if (!row.message.includes(text)) return;
        await writeTold(row.sessionId, (cur) => toldAfter(cur, fire, { short, view, row: row.id, now: Date.now() }));
      },
    };
  } catch (err) {
    log.cron.warn('trigger fire: what the session was told could not be read, so the whole prompt goes', {
      jobId: fire.triggerId, sessionId, error: err instanceof Error ? err.message : String(err),
    });
    return { text: fire.full, stored: async () => {} };
  }
}

/** A queued row was taken back or rewritten before it ran: a prompt only it carried was never read. Never throws. */
export async function forgetFireRow(sessionId: string, rowId: string): Promise<void> {
  await writeTold(sessionId, (told) => Object.fromEntries(Object.entries(told ?? {}).filter(([, t]) => t.row !== rowId)),
    (told) => Object.values(told ?? {}).some((t) => t.row === rowId));
}

async function writeTold(
  sessionId: string, change: (told: ToldMap | undefined) => ToldMap, when: (told: ToldMap | undefined) => boolean = () => true,
): Promise<void> {
  try {
    const { updateSessionRecordConditionally } = await import('../session-tracker.js');
    await updateSessionRecordConditionally(sessionId, (cur) => ({ triggerPromptsTold: change(cur.triggerPromptsTold) }),
      (cur) => when(cur.triggerPromptsTold), { preserveLastActiveAt: true });
  } catch (err) {
    log.cron.warn('trigger fire: what the session was told could not be recorded', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
}
