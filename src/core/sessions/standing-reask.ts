/**
 * A place of another team that the standing pass told a task to leave its decision to (`standing_asks`),
 * asking him something in other words under another decision id.
 *
 * 2026-12-24: a card was filed again while it waited on him, a shorter question with new facts and a new
 * id. Within a minute the task that waited on it was told that the place asked another decision, and
 * its mark was closed, so nothing would have told it his answer. A holder may as well close the card and
 * file it anew: the cards filed instead of it (org/card-pointer.ts filedInstead) are read the same way.
 *
 * While the place asks him, the mark stays (endedHow says `reasked`). Whether it is still the same
 * decision is read on the standing pass, by the rule and the tries of a task pointer (owner-reask.ts
 * readChanged), what that place asked then against what it asks now:
 *  - the same: the mark holds the ask of now, on the card that asks it, and nobody is told;
 *  - another decision, or no verdict: the mark is `apart`, the task's own ask is his again
 *    (standing-pointer.ts standingHeld), and the ended pass of the same clock tells it, once.
 */
import { log } from '../../logging/index.js';
import type { OpenNow } from '../ask-repeat.js';
import { askKey } from '../same-ask.js';
import type { Task } from '../types.js';
import { mayBeToldIn, threadsReader } from './card-end.js';
import { finished, placeOf, readableOf, readChanged, type ReadSame } from './owner-reask.js';
import { endedHow, followsNothing } from './standing-asks.js';
import { followedPlace } from './standing-follow.js';
import type { StandingAsk } from './task-record-types.js';

/** `change` put onto the marks of `task` that follow the place of `m`; read by the status sync, since the task's own ask may be his again. */
async function writeMark(taskId: string, m: StandingAsk, change: Partial<StandingAsk>): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => ({
    standing_asks: (cur.standing_asks ?? []).map((k) => (k.with === m.with && k.at === m.at && !k.ended ? { ...k, ...change } : k)),
  }), { push: false, emitEvent: true, source: 'standing-asks' });
}

/** The pass's step: every followed place that asks him in other words now. Tells nobody. `reads`: the tasks the pass reads. */
export async function readMovedMarks(now: OpenNow, nowMs: number, same: ReadSame, reads: (t: Task) => boolean): Promise<void> {
  const store = await import('../org/threads-store.js');
  const threadsOf = threadsReader((node) => store.readThreads(node));
  for (const task of now.everything) {
    const open = (task.standing_asks ?? []).filter((m) => m.node && !m.ended && !m.apart);
    if (!open.length || finished(task) || !reads(task)) continue;
    for (const m of open) {
      try {
        const { mark: there, threads } = await followedPlace(m, threadsOf);
        if (followsNothing(task, m, now, threads)) continue;
        const keeper = now.byId.get(there.node!);
        const e = endedHow(there, { task: keeper, ...(threads ? { threads } : {}) }, now.open);
        // In its turn too: the question stands meanwhile, and a turn may take hours (owner-reask.ts).
        if (e?.how !== 'reasked' || !keeper) continue;
        const at = there.threadId ?? '';
        const listed = (id: string): readonly string[] => threads?.find((t) => t.id === id)?.tasks ?? [];
        // The card itself in other words, or each card filed instead of it, the newest first: those whose words the task may be told.
        const { asks, may } = readableOf([e, ...(e.also ?? [])], (a) => [m.node!, keeper.id].every((node) => mayBeToldIn(task, node, [...listed(at), ...listed(a.card ?? at)], now)));
        const places = asks.map((a) => placeOf(keeper, a.now, `${a.card ?? at}${a.id ?? askKey(a.now)}`, a.more, nowMs));
        const found = await readChanged({
          task, now, same,
          mine: placeOf(keeper, m.said ?? '', `${at}${m.decision ?? m.key ?? ''}`, undefined, nowMs),
          places, may, left: `${m.with}|${m.at}`,
        });
        if (!found) continue;
        const to = typeof found === 'object' ? asks[places.indexOf(found)]! : null;
        await writeMark(task.id, m, to ? { decision: to.id, key: askKey(to.now), ...(to.card ? { node: keeper.id, threadId: to.card } : {}) } : { apart: found as 'other' | 'unread' });
        log.task.info('standing asks: the followed place asks in other words, read', { taskId: task.id, node: keeper.id, keeperThread: there.threadId ?? null, same: typeof found === 'object', read: found !== 'unread' });
      } catch (err) {
        log.task.warn('standing asks: one followed place was not read', { taskId: task.id, node: m.node, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
}
