/**
 * A thread's Description row under its head (experiment threads_conversation_status; which words:
 * thread-description.ts). Folded by default: one "Description" line with the product's chevron
 * (DisclosureButton); a click shows the words whole, rendered as the cards render a reply
 * (AgentText, compact, pictures, short links). The pencil beside it, or a press on the words, edits
 * them in place (thread-words-edit.tsx). A thread with none says "Add description" there, which opens
 * the same field. Its open state is a row disclosure
 * (sessions/row-disclosure.ts): in a chat, a card's live row and its saved twin share it (`row`, the
 * chat row's id); in a Threads list it is the card's own, so a card drawn anew starts folded.
 */
import { useMemo, useRef, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { DisclosureButton } from '@/components/controls';
import type { AgentTextSource } from '@/utils/agent-text-source';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { useCardNames, useStayHeld } from './ConversationStatus';
import { cardDescriptionOf, ownDescriptionOf, type ThreadDescription } from './thread-description';
import { threadSummarySource } from './thread-text-source';
import { ArtifactHead } from '@/components/artifacts/ArtifactHead';
import { pressEdits, useWordsEdit, WordsField, WordsPencil, type WordsOf } from './thread-words-edit';
import '@/styles/thread-card-boxes.css';

export function ThreadDescriptionRow({ t, state, row, description, source, closedToo, whole, node }: WordsOf & { /** The task whose list the card is in, for its artifacts (artifacts/ArtifactHead.tsx). */ node?: string | undefined; /** Its words stand open, with no row of their own to open: what holds it was opened for them (thread-light-head.tsx). */ whole?: true; row?: string; /** Offer to add one on a closed thread too: the row stays where it is when a press closes the thread. */ closedToo?: true; description: ThreadDescription | null; source: AgentTextSource }) {
  const [open, setOpen] = useRowDisclosure(`thread-description\n${t.id}${row ? `\n${row}` : ''}`, false);
  const id = `${t.id}-description`;
  const edit = useWordsEdit<HTMLButtonElement>();
  const start = () => { setOpen(true); edit.start(); };
  // Closed when it was drawn and open again by a press (Mark unread, Reopen): the offer waits for the next draw, so no line comes in over what he reads.
  const shut = useRef(!!t.closed);
  const none = !description && !edit.editing;
  // The Card view draws the offer's line only where it holds artifacts (one-card-view.css).
  const [held, setHeld] = useState(false);
  if (none && (t.closed || shut.current) && !closedToo) return whole ? null : <ArtifactHead t={t} node={node} alone />;
  // A line of room for the field while there are no words.
  const words = description ? <AgentText text={description.text} compact pictures shortLinks {...source} /> : <span>{'\u200b'}</span>;
  // One tree with or without words: what stands on the line (an open list of artifacts) stays as they arrive.
  return (
    <div className={`org-thread-description-row${none ? ` is-offer${held ? ' has-artifacts' : ''}` : ''}`} {...(none ? { 'data-testid': 'org-thread-description-none' } : { 'data-testid': 'org-thread-description-row', 'data-from': description?.from })}>
      <div className={`org-thread-description-line${none ? ' is-offer' : ''}`}>
      {none
        ? <button ref={edit.opener} key="add" type="button" className="btn btn-link btn-sm btn-link-quiet org-thread-description-add" data-testid="org-thread-description-add" onClick={start}>Add description</button>
        : !whole && <DisclosureButton key="open" expanded={open} className="org-thread-toggle" data-testid="org-thread-description-toggle" aria-controls={id} onClick={() => setOpen(!open)}>Description</DisclosureButton>}
      {!none && !edit.editing && <WordsPencil what="description" edit={{ ...edit, start }} />}
      {!whole && <ArtifactHead key="artifacts" t={t} node={node} onHeld={setHeld} />}
      </div>
      {!none && (open || whole || edit.editing) && (
        <div id={id} className="org-thread-description" data-testid="org-thread-description" onClick={(e) => { if (!edit.editing && pressEdits(e)) start(); }}>
          {edit.editing ? <WordsField t={t} state={state} what="description" onDone={edit.done}>{words}</WordsField> : words}
        </div>
      )}
    </div>
  );
}

/**
 * The chat card's Description (sessions/chat-thread-card.tsx), decided once for its head and its row
 * on purpose: the thread's own description, never its summary (cardDescriptionOf). None without a thread, or off (threads_conversation_status).
 */
export function useChatCardDescription(t: OrgThread | undefined): ThreadDescription | null {
  const on = useCardNames();
  return useStayHeld(t?.id ?? '', useMemo(() => (on && t ? cardDescriptionOf(t) : null), [on, t]));
}

/** The chat card's Description row under its head's TLDR: the one useChatCardDescription decided, or where one is added when its thread has none. */
export function ChatCardDescription({ t, state, row, description, node }: WordsOf & { row: string; node?: string | undefined; description: ThreadDescription | null }) {
  const on = useCardNames();
  return description || (on && !ownDescriptionOf(t)) ? <ThreadDescriptionRow t={t} state={state} row={row} node={node} closedToo description={description} source={threadSummarySource(t)} /> : null;
}
