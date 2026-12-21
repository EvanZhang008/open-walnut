/**
 * Where a thread card's face takes internal thread ids out of its words (thread-id-words.ts), as one
 * switch: the user's one-card switch (threads_one_card; decided after review r1 of QA round 2). Off,
 * every card draws its words as before. Every kind of card is drawn inside CardIdWordsOf (OrgThreads.tsx
 * ThreadItem, the chat card's head): its plain-text lines read useCardIds, its rich words (AgentText)
 * read AgentTextWords. His own messages are his: HisOwnWords draws them as he wrote them, an id he
 * pasted included. With thread_id_links on, an id in rich words is a link he asked for: kept there.
 * Guard: tests/web/thread-card-face-round2.test.ts (1).
 */
import { useMemo, type ReactNode } from 'react';
import { AgentTextWords } from '@/components/common/AgentText';
import { useExperimental } from '@/hooks/useExperimental';
import { threadLinksOn } from '@/utils/thread-link-facts';
import { withoutThreadIds } from './thread-id-words';
import { CardIds, useCardIds } from './card-ids';

export function CardIdWordsOf({ id, children }: { id: string; children: ReactNode }) {
  const on = useExperimental('threads_one_card');
  const ids = useMemo(() => (on ? { own: id } : null), [on, id]);
  const rich = useMemo(() => (on ? (text: string) => (threadLinksOn() ? text : withoutThreadIds(text, id)) : null), [on, id]);
  return <CardIds.Provider value={ids}><AgentTextWords.Provider value={rich}>{children}</AgentTextWords.Provider></CardIds.Provider>;
}

/** A card's title as its face draws it (its ids out under the switch). */
export function TitleWords({ text }: { text: string }) {
  return <>{useCardIds()(text)}</>;
}

/** His own words on a card: drawn as he wrote them. */
export function HisOwnWords({ children }: { children: ReactNode }) {
  return <AgentTextWords.Provider value={null}>{children}</AgentTextWords.Provider>;
}
