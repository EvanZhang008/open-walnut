/**
 * What a thread holds for him, on its lighter card (threads_light_card): "1 to decide" in its head and the n of "Acknowledge all n"
 * at its foot are the counts the bar over the list says, of this one thread, his presses on it counted (thread-pressed.ts asksLeft,
 * core thread-sweep.ts sweepAsks). A thread an older server serves with no statuses says by its own state whether it asks.
 */
import { useMemo } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { decidesHere } from '@open-walnut/thread-view';
import type { SweepAsks } from '../../../../src/core/org/thread-sweep';
import type { Stay } from './ack-stay';
import { useKeptByPress } from './kept-by-press';
import { useAckStaysOf } from './ack-stay-store';
import { requestHeads, runOfBox } from './request-runs';
import { homeOf } from './light-request';
import type { CardBoxes } from './thread-card-boxes-model';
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

/**
 * The card is one answer of one Request: its Reply is that answer's own, so the card's foot has no "Reply to thread..." and its menu
 * has it. As he came to it: no press of his brings the key or takes it (2026-12-28: he acknowledged one of two, the key went, and an
 * empty row stood in its place); one more answer than he came to brings it.
 */
export function useOneAnswer(t: OrgThread, boxes: Pick<CardBoxes<OrgThreadMessage>, 'decision' | 'open' | 'earlier'>): boolean {
  const { requests, asks } = useMemo(() => {
    const heads = requestHeads(t), left = asksOn(t);
    return { requests: new Set([...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier].map((b) => runOfBox(heads, b, homeOf(heads, t, b)))).size, asks: left.decide + left.read };
  }, [t, boxes]);
  const one = useKeptByPress<boolean | null>(t.id, 'one answer', null);
  if (one.current === null) one.current = requests === 1 && asks === 1; else if (asks > 1 || requests > 1) one.current = false;
  return one.current;
}
