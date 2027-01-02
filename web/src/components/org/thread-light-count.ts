/**
 * What a thread holds for the reader, on its lighter card (threads_light_card): "1 to decide" in its head and the n of "Acknowledge all n"
 * at its foot are the counts the bar over the list says, of this one thread, presses on it counted (thread-pressed.ts asksLeft,
 * core thread-sweep.ts sweepAsks). A thread an older server serves with no statuses says by its own state whether it asks.
 */
import { useMemo } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { decidesHere } from '@open-walnut/thread-view';
import type { SweepAsks } from '../../../../src/core/org/thread-sweep';
import type { Stay } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { asksLeft } from './thread-pressed';
import { heldBy } from './thread-sweep-page-model';

const NONE: SweepAsks = { decide: 0, read: 0 };

/** Pure but for the clock. */
export function asksOn(t: OrgThread, stay?: Stay, now: number = Date.now()): SweepAsks {
  const by = stay ? heldBy(new Map([[t.id, stay]]))(t.id) : null;
  if (by === 'whole') return NONE;
  const left = asksLeft(t, by ?? [], now);
  return !left.decide && !(t as { status5?: unknown }).status5 && !by && decidesHere(t) ? { ...left, decide: 1 } : left;
}

export function useAsksOn(t: OrgThread): SweepAsks {
  const stay = useAckStaysOf((m) => m.stays.get(t.id));
  return useMemo(() => asksOn(t, stay), [t, stay]);
}
