/**
 * What his task's report says under a question changes while he looks at the card: the new words stand in the old ones' place
 * (core/org/report-said.ts), and the old ones are kept behind Earlier. That line is drawn when the card is next drawn anew,
 * never while he looks: come in over the decision, it pushed it down under him (2026-12-27: 172 px, 215 px on a phone). So
 * does the other way: words behind it that the report says again leave it in the store, and stay drawn till then.
 * Every place that draws a card's boxes takes its thread through here: ThreadItem (the pop-out card too), ConversationList.
 */
import { useMemo, useRef } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';

type Holder = { id?: string; replies?: readonly ThreadReply[] };
const POST = 'opener';
const keyOf = (r: ThreadReply): string => r.id ?? `${r.name} ${r.at}`;
const holdersOf = (t: OrgThread): Array<[string, Holder]> => [...(t.opener ? [[POST, t.opener as Holder] as [string, Holder]] : []), ...(t.messages as readonly Holder[]).map((m): [string, Holder] => [m.id ?? '', m])];

/** What he has of a card since he began to look: the messages drawn (`seen`), and the replaced words among them, each where it stood. */
export interface Looked { seen: Set<string>; behind: Map<string, { on: string; place: number; reply: ThreadReply }> }

/** `t` as he began to look at it: with no replaced words that came since, and with those that left since. `had` learns what is drawn now. `t` itself when nothing of either. */
export function asHeLooks(t: OrgThread, had: Looked, first: boolean): OrgThread {
  const all = holdersOf(t), now = new Set<string>();
  for (const [on, h] of all) for (const [place, r] of (h.replies ?? []).entries()) {
    const k = keyOf(r);
    now.add(k);
    if (first || !r.stoodUnder) had.seen.add(k);
    if (r.stoodUnder && had.seen.has(k)) had.behind.set(k, { on, place, reply: r });
  }
  const later = (r: ThreadReply): boolean => !!r.stoodUnder && !had.seen.has(keyOf(r));
  const gone = [...had.behind].filter(([k]) => !now.has(k)).map(([, x]) => x);
  if (!gone.length && !all.some(([, h]) => h.replies?.some(later))) return t;
  const made = <H extends Holder>(on: string, h: H): H => {
    const back = gone.filter((x) => x.on === on).sort((a, b) => a.place - b.place);
    if (!back.length && !h.replies?.some(later)) return h;
    const replies = (h.replies ?? []).filter((r) => !later(r));
    for (const x of back) replies.splice(x.place, 0, x.reply);
    return { ...h, replies };
  };
  return { ...t, ...(t.opener ? { opener: made(POST, t.opener as Holder) } : {}), messages: (t.messages as readonly Holder[]).map((m) => made(m.id ?? '', m)) } as OrgThread;
}

/** `threads` as he looks at them: each as this list first drew it, but for words replaced since. A thread nothing changed on is the same object. */
export function useReplacedLaterIn(threads: readonly OrgThread[]): readonly OrgThread[] {
  const had = useRef(new Map<string, Looked>());
  return useMemo(() => {
    const made = threads.map((t) => {
      const was = had.current.get(t.id), now = was ?? { seen: new Set<string>(), behind: new Map() };
      if (!was) had.current.set(t.id, now);
      return asHeLooks(t, now, !was);
    });
    return made.every((t, i) => t === threads[i]) ? threads : made;
  }, [threads]);
}

/** One card of them. */
export function useReplacedLater(t: OrgThread): OrgThread {
  return useReplacedLaterIn(useMemo(() => [t], [t]))[0]!;
}
