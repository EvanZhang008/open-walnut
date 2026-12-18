/**
 * A thread's Description row under its head (experiment threads_conversation_status; which words:
 * thread-description.ts). Folded by default: one "Description" line with the product's chevron
 * (DisclosureButton); a click shows the words whole, rendered as the cards render a reply
 * (AgentText, compact, pictures, short links). Its open state is a row disclosure
 * (sessions/row-disclosure.ts): in a chat, a card's live row and its saved twin share it (`row`, the
 * chat row's id); in a Threads list it is the card's own, so a card drawn anew starts folded.
 */
import { useMemo } from 'react';
import { cardView } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { DisclosureButton } from '@/components/controls';
import type { AgentTextSource } from '@/utils/agent-text-source';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { useCardNames } from './ConversationStatus';
import { chatDescriptionOf, type ThreadDescription } from './thread-description';
import { threadSummarySource } from './thread-text-source';
import '@/styles/thread-card-boxes.css';

export function ThreadDescriptionRow({ threadId, row, description, source }: { threadId: string; row?: string; description: ThreadDescription; source: AgentTextSource }) {
  const [open, setOpen] = useRowDisclosure(`thread-description\n${threadId}${row ? `\n${row}` : ''}`, false);
  const id = `${threadId}-description`;
  return (
    <div className="org-thread-description-row" data-testid="org-thread-description-row" data-from={description.from}>
      <DisclosureButton expanded={open} className="org-thread-toggle" data-testid="org-thread-description-toggle" aria-controls={id} onClick={() => setOpen(!open)}>Description</DisclosureButton>
      {open && (
        <div id={id} className="org-thread-description" data-testid="org-thread-description">
          <AgentText text={description.text} compact pictures shortLinks {...source} />
        </div>
      )}
    </div>
  );
}

/**
 * The chat card's Description (sessions/chat-thread-card.tsx), decided once for its head and its row
 * (review r1 of 2026-12-18, P3): the thread's own description, else its summary, unless the card's own
 * words are those words already (chatDescriptionOf). None without a thread, or off (threads_conversation_status).
 */
export function useChatCardDescription(t: OrgThread | undefined, words: string | null | undefined): ThreadDescription | null {
  const on = useCardNames();
  return useMemo(() => {
    if (!on || !t) return null;
    const s = cardView(t, undefined, { reply: true }).summary;
    return chatDescriptionOf(t, s.by === 'node' && s.whole ? s.text : null, words);
  }, [on, t, words]);
}

/** The chat card's Description row under its head's TLDR: the one useChatCardDescription decided. */
export function ChatCardDescription({ t, row, description }: { t: OrgThread; row: string; description: ThreadDescription | null }) {
  return description ? <ThreadDescriptionRow threadId={t.id} row={row} description={description} source={threadSummarySource(t)} /> : null;
}
