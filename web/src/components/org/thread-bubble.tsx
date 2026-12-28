/**
 * His words on a thread card, in the chat's own bubble (thread-card-boxes.tsx draws them in a box; a
 * chat thread card draws the ones its Reply sent: sessions/chat-card-reply.tsx). Its own file so a
 * reader of the bubble alone never takes in the box's field and its composer.
 */
import type { MouseEvent, ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { Words } from './thread-card-text';

/** His words, as the chat's own bubble; with a way to the chat (`onShow`), a click shows that message there. `children`: what stands under his words in it (the pictures he just sent). */
export function Bubble({ m, t, onShow, lead, children }: { /** Who said it and when, in front of his words on their own line (thread-light-words.tsx). */ lead?: ReactNode; m: OrgThreadMessage; t: OrgThread; onShow: ((m: OrgThreadMessage) => void) | null; children?: ReactNode }) {
  const words = lead ? <div className="org-request-mine-words">{lead}<Words m={m} t={t} /></div> : <Words m={m} t={t} />;
  // No way to the chat (the Org page): his words, and nothing to press (review round 2, R2-3).
  if (!onShow) return <div className="org-thread-q"><div className="session-msg session-msg-user org-thread-bubble is-static" data-testid="org-thread-bubble" data-message-id={m.id}>{words}{children}</div></div>;
  const show = (e: MouseEvent) => {
    // A selection made in the bubble is his, not a click on it; a link in his words opens the link.
    if ((window.getSelection?.()?.toString() ?? '').trim()) return;
    if (e.target instanceof Element && e.target.closest('a')) return;
    onShow(m);
  };
  return (
    <div className="org-thread-q">
      <div className="session-msg session-msg-user org-thread-bubble" role="button" tabIndex={0} data-hover-tip="Show this message in the chat" data-testid="org-thread-bubble" data-message-id={m.id}
        onClick={show} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onShow(m); } }}>
        {words}
        {children}
      </div>
    </div>
  );
}
