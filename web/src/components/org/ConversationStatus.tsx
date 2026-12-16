/**
 * A conversation's status word on a thread card (experiment threads_conversation_status;
 * conversation-status.ts holds the rule and the one table): the product's status look (NoticeStatus,
 * a dot and a word), never a style of its own.
 */
import { useMemo } from 'react';
import type { RequestStatus } from '../../../../src/core/org/thread-requests';
import type { OrgThread } from '@/api/org-threads';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { useExperimental } from '@/hooks/useExperimental';
import { conversationsOf, STATUS_LOOK, type ThreadConversations } from './conversation-status';
import { tldrOf } from './thread-tldr';
import '@/styles/thread-card-boxes.css';

/** The thread's conversations with the switch on and request data stored; else null (the card as before). */
export function useConversations(t: OrgThread | undefined): ThreadConversations | null {
  const on = useExperimental('threads_conversation_status');
  return useMemo(() => (on && t ? conversationsOf(t) : null), [on, t]);
}

/** One conversation's status: its dot and word. */
export function ConversationWord({ status }: { status: RequestStatus }) {
  const look = STATUS_LOOK[status];
  return (
    <span className="org-conversation-status" data-testid="org-conversation-status" data-status={status}>
      <NoticeStatus tone={look.tone} whole>{look.word}</NoticeStatus>
    </span>
  );
}

/** The switch alone: every card's head names its thread with its title and TLDR (amendment 1), request data or not. */
export const useCardNames = (): boolean => useExperimental('threads_conversation_status');

/**
 * A card head's name of its thread with the switch on (amendment 1; thread-tldr.ts): `title` on a card
 * whose head draws none of its own (a thread of a task below holding a decision), then its TLDR, one
 * line cut with an ellipsis, the whole on hover. Off: nothing.
 */
export function CardHeadName({ t, title = false, ask, className = '' }: { t: OrgThread; title?: boolean; ask?: string; className?: string }) {
  const on = useCardNames();
  const tldr = useMemo(() => (on ? tldrOf(t, ask) : null), [on, t, ask]);
  if (!on) return null;
  return (
    <>
      {title && <span className={`org-thread-title org-thread-head-name ${className}`.trim()} data-testid="org-thread-title">{t.title}</span>}
      {tldr && <span className={`org-thread-tldr ${className}`.trim()} data-testid="org-thread-tldr" title={tldr}>{tldr}</span>}
    </>
  );
}
