/**
 * Holding words for him in a box are seen once they were in front of him for as long as reading them takes
 * (thread-view.ts readMsFor): the write their Acknowledge would make, quietly. Every drawing of a box uses this.
 */
import type { RefObject } from 'react';
import { readMsFor } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { ackAnswersPatch } from './thread-card-ack';
import type { CardBox } from './thread-card-boxes-model';
import { useSeenOnScreen, writeSeen } from './thread-seen-write';
import type { OrgThreadsState } from './useOrgThreads';

export function useBoxSeen(ref: RefObject<HTMLElement | null>, b: Pick<CardBox, 'seen' | 'live'>, t: OrgThread, state: OrgThreadsState, earlier: boolean): void {
  const seen = !earlier && !b.live ? b.seen : undefined;
  useSeenOnScreen(ref, seen ? { key: `${t.id}\n${seen.id}\n${seen.at}`, value: seen } : null, readMsFor(seen?.text), (v) => {
    void writeSeen(`${t.id}\n${v.id}\n${v.at}`, () => state.update(t.id, ackAnswersPatch([v]), undefined, { quiet: true, ...(t.owner ? { owner: t.owner.task_id } : {}) }), { threadId: t.id, messageId: v.id });
  });
}
