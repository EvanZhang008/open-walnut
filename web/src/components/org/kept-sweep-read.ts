/**
 * What the sweep reads of a card (src/core/org/thread-sweep.ts sweepRead), kept with its row. The list counts the cards
 * that need him twice at each of its draws (thread-needs-him.ts, useThreadSweep.ts), and each count read every card it
 * counts again from all its messages: one send or press draws the list several times while one row changes, and that
 * reading was most of the list's own work (2026-12-31, by CPU profile: 13 to 18 of the 19 to 23 in 100 of a send that the list took).
 *
 * A row handed to the lists is never written in place: an update is a new row (useOrgThreads.ts redraw), and nothing
 * is kept of any other thread. The rest the reading goes by is asked at each count and is what a kept one is of: the
 * switches, how many joined messages the card shows by now (cardMessages: they come in one after another, so the
 * number says which), and which of its messages were answered together with another thread's.
 * tests/web/kept-sweep-read.test.ts holds it to a fresh reading, kept-sweep-read-work.test.ts counts the work.
 */
import { cardMessages, switchesRead } from '@open-walnut/thread-view';
import { workingByTaskOn } from '@open-walnut/thread-groups';
import { choiceReadsRead, statusReads } from '../../../../src/core/org/reads-nothing';
import { freezeKept, isReadOnlyThread } from '../../../../src/core/org/thread-kept';
import { sweepRead, type SweepRead } from '../../../../src/core/org/thread-sweep';

const kept = new WeakMap<object, { of: string; out: SweepRead }>();

export const keptSweepRead: typeof sweepRead = (t, now, shared) => {
  if (!isReadOnlyThread(t)) return sweepRead(t, now, shared);
  const of = [switchesRead(), choiceReadsRead(), statusReads(), workingByTaskOn(), cardMessages(t, now).length, ...(shared.size ? t.messages.filter((m) => shared.has(m.id)).map((m) => m.id) : [])].join('|');
  const was = kept.get(t);
  if (was?.of === of) return was.out;
  const out = freezeKept(sweepRead(t, now, shared));
  kept.set(t, { of, out });
  return out;
};
