/**
 * A node with open threads that was last given its open-thread list HELD_WAKE_MS
 * ago (threads-held.ts), whose list changed through someone else since (a thread a task below opened or
 * ended, his close, a merge Walnut made: threads-held.ts heldChangedSince), and has sent nothing since is
 * woken once with a note, which carries the list
 * (the hint's identity reads it as due: threads-held.ts heldIdentity). 2026-12-18, his design page
 * ("every 10 messages, or 4 hours from the last list ... with open threads, wake the AI to give it once,
 * at a little more cost"): counted from the last list, never from the last word, so a few words now and
 * then never put it off. A node that got no message since its last list already holds that list and is
 * never woken: 2026-12-19, the first day live woke 108 nodes 193 times in six hours, most idle for days
 * (their last list 28 to 442 hours old), each wake a full read of its context, again every 4 hours (his
 * words: "at a little more cost"). A message after the list was not enough either: on the next day a node
 * woke at 05:02 got an unrelated notice at 05:04 and was woken again at 09:04 to be told the same list, 13
 * such wakes in 80 minutes; what the node does not know yet is a change someone else made, so only that
 * wakes it. Run by the re-check pass (thread-recheck.ts runThreadRecheck), so it shares its
 * limits: primary only, never on an ephemeral server, not while the org is off, never a node whose team
 * or session the user stopped, never into a turn that runs. Never throws.
 */
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { HELD_WAKE_MS, heldStale } from './threads-held.js';
import { heldStatement } from '../sessions/hook-statement.js';

/** The node woken last and when, in this process: a note still queued (its list not yet told) wakes it no more often. */
const wokeAt = new Map<string, number>();
/** A node whose wake carried no list (its told time did not move: the hint off or not added), by the told time it kept: woken no more until a list goes out. */
const listless = new Map<string, string>();

/** The note: it asks only for what changed, and the turn ends with no line in his chat when nothing did. */
export function heldWakeMessage(hours: number): string {
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: threads', outcome: 'threads-held', note: `your open threads, ${hours} hours after the last list` },
    body: `It is ${hours} hours since your last list of open threads; it is below. Where a thread changed, bring its state and TL;DR up to date with thread_update. Write nothing in the chat for him unless a thread has news he must read.`,
  });
}

/** Whether `node`'s delivery session is due a wake by the clock: told the list HELD_WAKE_MS ago, a message came after it, not woken since (runHeldWake also needs the list changed through someone else). Pure but for the switch. */
export function heldWakeDue(session: Pick<SessionRecord, 'hintState' | 'lastCompactAt'> | undefined, nodeId: string, nowMs: number, woke: ReadonlyMap<string, number> = wokeAt): boolean {
  // What the conversation holds: a fork's statement (void) is not a list it read (sessions/hook-statement.ts).
  const told = heldStatement(session?.hintState?.told?.['threads-held'], session ?? {});
  if (!told || !heldStale(told.whole?.at ?? told.at, nowMs)) return false;
  // Nothing came after the list (its send is the last one): the node holds it as it is, so a wake would only re-read its context.
  if ((session?.hintState?.sends ?? 0) <= told.send) return false;
  const last = woke.get(nodeId);
  return last === undefined || nowMs - last >= HELD_WAKE_MS;
}

/** One pass over the nodes the re-check reaches (`nodes`): each due one with open threads gets one note. Returns the ids woken. */
export async function runHeldWake(nodes: readonly Task[], nowMs = Date.now()): Promise<string[]> {
  const woken: string[] = [];
  try {
    const [{ getSessionsForTask }, { pickDeliverySession }, recheck, held] = await Promise.all([
      import('../session-tracker.js'), import('../routines/session-target.js'), import('./thread-recheck.js'), import('./threads-held.js'),
    ]);
    // The list goes only where its hint is on: with it off, a wake would say "it is below" over nothing.
    const config = await import('../config-manager.js').then((m) => m.getConfig()).catch(() => null);
    const { effectiveHints } = await import('../hints/hint-registry.js');
    if (!effectiveHints(config).some((h) => h.kind === 'threads-held' && h.enabled)) return woken;
    for (const node of nodes) {
      const target = pickDeliverySession(await getSessionsForTask(node.id).catch(() => [] as SessionRecord[]));
      if (!target || recheck.personStopped(target) || !heldWakeDue(target, node.id, nowMs)) continue;
      const toldAt = target.hintState!.told['threads-held']!.at;
      if (listless.get(node.id) === toldAt) continue;
      const state = await held.threadsHeldFor(node, nowMs);
      // Nothing changed through someone else since the list: the node holds it as it is.
      if (!state || !held.heldChangedSince(state, target.hintState!.told['threads-held']!.hash, toldAt)) continue;
      if (await recheck.inTurnNow(target)) continue;
      const whole = target.hintState!.told['threads-held']!.whole?.at ?? toldAt;
      const hours = Math.floor((nowMs - Date.parse(whole)) / 3600_000);
      try {
        await recheck.sendThreadNote(target.claudeSessionId, heldWakeMessage(hours), node.id);
        wokeAt.set(node.id, nowMs);
        woken.push(node.id);
        // The note's send tells the list and moves the told time (hint-send.ts advanceHintState); one that did not carried none.
        const after = (await getSessionsForTask(node.id).catch(() => [] as SessionRecord[])).find((x) => x.claudeSessionId === target.claudeSessionId)?.hintState?.told?.['threads-held']?.at;
        if (after === toldAt) { listless.set(node.id, toldAt); log.task.warn('org threads: open-thread list wake carried no list; not woken again until a list goes out', { taskId: node.id, sessionId: target.claudeSessionId }); }
        else log.task.info('org threads: open-thread list due, node woken', { taskId: node.id, sessionId: target.claudeSessionId, hours });
      } catch (err) {
        log.task.warn('org threads: open-thread list wake not delivered', { taskId: node.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  } catch (err) {
    log.task.warn('org threads: open-thread list wake pass failed', { error: err instanceof Error ? err.message : String(err) });
  }
  return woken;
}

/** For tests: forget the wakes of this process. */
export const resetHeldWake = (): void => { wokeAt.clear(); listless.clear(); };
