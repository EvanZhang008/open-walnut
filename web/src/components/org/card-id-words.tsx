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
import { hisOpener } from '@open-walnut/thread-view';
import { AgentTextWords } from '@/components/common/AgentText';
import { useExperimental } from '@/hooks/useExperimental';
import { withoutThreadIds } from './thread-id-words';
import { CardIds, useCardIds } from './card-ids';
import type { CardWords } from './thread-message-rows';

export { messageRowsOf, saysToHim } from './thread-message-rows';

/** Made outside the render, so the kept reader holds the card's id alone (hooks/useLeanCallback.ts). */
const richIdsOutOf = (id: string) => (text: string): string => withoutThreadIds(text, id);

/** What the card's rich words draw of a text (AgentTextWords): its ids out under the switch, kept as links with thread_id_links on. */
function useRichIds(id: string): ((text: string) => string) | null {
  const on = useExperimental('threads_one_card');
  const links = useExperimental('thread_id_links');
  return useMemo(() => (on && !links ? richIdsOutOf(id) : null), [on, links, id]);
}

export function CardIdWordsOf({ id, children }: { id: string; children: ReactNode }) {
  const on = useExperimental('threads_one_card');
  const ids = useMemo(() => (on ? { own: id } : null), [on, id]);
  const rich = useRichIds(id);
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

/** What a card draws itself, which its rows never say again (thread-message-rows.ts). */
export function useRowWords(t: { id: string; title: string; opener?: { by?: string } }, description: string | null | undefined): CardWords {
  const ids = useRichIds(t.id);
  const his = hisOpener(t.opener);
  return useMemo(() => ({ title: t.title, description: description ?? null, hisOpener: his, ...(ids ? { ids } : {}) }), [t.title, description, his, ids]);
}
