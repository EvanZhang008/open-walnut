/**
 * Who may take a private task's mark (`Task.sync_hold`) off, for a caller that is not the person.
 * The mark is what keeps a task's text out of an outside service, so taking it off publishes that
 * text and cannot be undone: it stands on the person's own words, checked in Walnut's record, never
 * on a sentence the caller typed. Every way a session could lose the mark asks here:
 *
 *   - Sync to its project's service (`refuseRelease`): only a session of the task itself, with one
 *     message the person wrote after the task was kept local (sessions/user-spoke.ts
 *     verifyUsersWords: its own chat, or a thread about it);
 *   - a merge (`refusePrivateMerge`): the merged task is deleted and its mark with it, and its
 *     sessions and threads go to the survivor, so no session merges a private task into another
 *     one, nor another task into a private one that is not its own;
 *   - a provider's rules loosened (`rulesLoosened`): tasks kept local are given back to that service
 *     (provider-rules.ts releaseHoldsOfUnsharedServices) or pass a check that asks nothing any more,
 *     so only the person loosens them (routes/config.ts).
 *
 * Two more hold by themselves, whoever calls: a move to another service's project keeps the mark
 * (task-manager.ts holdForProject), and closing the copy a task left outside sends none of its new
 * text (actOnOutsideCopy). A subtask that leaves its private parent is judged on its own text by the
 * model before anything goes (hold-tending.ts), and stays local where nothing is judged.
 *
 * Whether the message asks for this very step is the caller's to judge, as its tool says; code
 * holds only what the record can prove. Guard: tests/e2e/private-release-consent.test.ts.
 */
import type { Config, SyncHold, Task } from '../types.js';
import { projectOwnsHold } from './hold-owner.js';
import { resolveSyncRules } from './provider-rules.js';

/** The caller of a route: undefined for the person, else its session id or the outside stand-in (changed-by.ts callerSidOrOutside). */
type CallerSid = string | undefined;

/** A quote shorter than this ("ok", "yes") may answer anything in that chat, so it releases nothing. */
export const MIN_RELEASE_QUOTE = 10;

const PRESS_SYNC = 'Or leave it to the person: "Sync to ..." in the task\'s menu sends it.';

/** Whether the task's own mark keeps it local, not one a project step made only to stop a sync. */
export function heldAsPrivate(task: { sync_hold?: SyncHold | null }): boolean {
  return !!task.sync_hold && !projectOwnsHold(task.sync_hold);
}

export type ReleaseConsent = { ok: true; saidAt?: string; where?: string } | { ok: false; refusal: string };

/** Whether `callerSid` may send the kept task `task` out now, on `userWords`. */
export async function releaseConsent(task: Task, callerSid: CallerSid, userWords: unknown): Promise<ReleaseConsent> {
  if (callerSid === undefined) return { ok: true };
  const decision = 'Sending a task kept local to an outside service is the user\'s decision.';
  const { callerTaskOf, verifyUsersWords } = await import('../sessions/user-spoke.js');
  if (await callerTaskOf(callerSid) !== task.id) {
    return { ok: false, refusal: `${decision} Only a session of the task itself (${task.id}) may send it, with the user's own words: ask that task. ${PRESS_SYNC}` };
  }
  const words = typeof userWords === 'string' ? userWords.trim() : '';
  if (words.length < MIN_RELEASE_QUOTE) {
    return { ok: false, refusal: `${decision} Pass user_words with the message in which the user asked for it, word for word (at least ${MIN_RELEASE_QUOTE} characters). ${PRESS_SYNC}` };
  }
  const { listTasks } = await import('../task-manager.js');
  // A task with no mark was never kept local by anyone: his words of the last week count.
  const verdict = await verifyUsersWords(task, task.id, words, await listTasks().catch(() => []), 'sync to an outside service', task.sync_hold?.at ?? null);
  return verdict.ok ? { ok: true, saidAt: verdict.word.at, where: verdict.where } : { ok: false, refusal: `${verdict.refusal} ${PRESS_SYNC}` };
}

/** Why a session may not merge these tasks, with the ids in the way; null when it may, or for the person. */
export async function refusePrivateMerge(callerSid: CallerSid, survivor: Task, victims: readonly Task[]): Promise<{ ids: string[]; message: string } | null> {
  if (callerSid === undefined) return null;
  const held = victims.filter(heldAsPrivate);
  if (heldAsPrivate(survivor)) {
    const { callerTaskOf } = await import('../sessions/user-spoke.js');
    if (await callerTaskOf(callerSid) !== survivor.id) held.push(survivor);
  }
  if (!held.length) return null;
  const ids = held.map((t) => t.id);
  return {
    ids,
    message: `Nothing was merged: ${ids.join(', ')} ${ids.length === 1 ? 'is kept private' : 'are kept private'}, and a merge would take the private mark off or hand its conversation to another task. `
      + 'The user merges it on the page; or leave both tasks and say in yours which one is the duplicate.',
  };
}

/**
 * The services a settings write would let more out to: its check or AI rule turned off, a hard rule
 * taken away, or its AI rule reworded (code cannot tell a stricter wording from a looser one). Each
 * gives kept tasks back, or sends what waits to be judged. Adding a rule loosens nothing. Pure.
 */
export function rulesLoosened(
  before: Pick<Config, 'private_tasks'>, after: Pick<Config, 'private_tasks'>,
  services: ReadonlyArray<{ id: string; audience?: Parameters<typeof resolveSyncRules>[2] }>,
): string[] {
  return services.filter((s) => {
    const was = resolveSyncRules(before, s.id, s.audience), is = resolveSyncRules(after, s.id, s.audience);
    if (!was.check) return false;
    return !is.check || (was.ai && !is.ai) || (was.ai && is.aiRule !== was.aiRule) || was.words.some((w) => !is.words.includes(w));
  }).map((s) => s.id);
}
