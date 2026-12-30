/**
 * The emoji the agent put on his message in place of words that only say it was received (src/lib/card-react.ts): one small
 * mark at the foot of his words, with nothing to read and no key. The one drawing of it, in the chat and on a thread's card.
 */
import type { Reaction } from '../../../../src/lib/card-react';
import '@/styles/message-reactions.css';

export function MessageReactions({ list, under }: { list?: readonly Reaction[]; /** Below his chat bubble, at its right edge. */ under?: boolean }) {
  if (!list?.length) return null;
  return (
    <span className={`message-reactions${under ? ' message-reactions--under' : ''}`} data-testid="message-reactions" data-find-skip="">
      {list.map((r) => <span key={r.emoji} className="message-reaction" role="img" aria-label={`Received: ${r.emoji}`} title="Received">{r.emoji}</span>)}
    </span>
  );
}
