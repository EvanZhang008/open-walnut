/**
 * What his task's report says under a question changes while he looks at the card: the new words stand in the old ones' place
 * (core/org/report-said.ts), and the old ones are kept behind Earlier. That line is drawn when the card is next drawn anew,
 * never while he looks: come in over the decision, it pushed it down under him (2026-12-27: 172 px, 215 px on a phone).
 * Every place that draws a card's boxes takes its thread through here: ThreadItem (the pop-out card too), ConversationList.
 */
import { useMemo, useRef } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';

type Holder = { replies?: readonly ThreadReply[] };
const keyOf = (r: ThreadReply): string => r.id ?? `${r.name} ${r.at}`;
const replacedIn = (t: OrgThread): string[] => [t.opener as Holder | null | undefined, ...(t.messages as readonly Holder[])].flatMap((h) => (h?.replies ?? []).filter((r) => r.stoodUnder).map(keyOf));

/** `t` without the replaced words that were not on it when he began to look (`had`); `t` itself when none came since. Pure. */
export function withoutReplacedSince(t: OrgThread, had: ReadonlySet<string>): OrgThread {
  if (replacedIn(t).every((k) => had.has(k))) return t;
  const less = <H extends Holder>(h: H): H => (h.replies?.some((r) => r.stoodUnder && !had.has(keyOf(r))) ? { ...h, replies: h.replies.filter((r) => !r.stoodUnder || had.has(keyOf(r))) } : h);
  return { ...t, ...(t.opener ? { opener: less(t.opener as Holder) } : {}), messages: (t.messages as readonly Holder[]).map(less) } as OrgThread;
}

/** `threads` as he looks at them: each without the words replaced since this list first drew it. A thread nothing changed on is the same object. */
export function useReplacedLaterIn(threads: readonly OrgThread[]): readonly OrgThread[] {
  const had = useRef(new Map<string, ReadonlySet<string>>());
  return useMemo(() => {
    const made = threads.map((t) => {
      if (!had.current.has(t.id)) had.current.set(t.id, new Set(replacedIn(t)));
      return withoutReplacedSince(t, had.current.get(t.id)!);
    });
    return made.every((t, i) => t === threads[i]) ? threads : made;
  }, [threads]);
}

/** One card of them. */
export function useReplacedLater(t: OrgThread): OrgThread {
  return useReplacedLaterIn(useMemo(() => [t], [t]))[0]!;
}
