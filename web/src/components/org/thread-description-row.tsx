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
import { useMemo, useRef } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { DisclosureButton } from '@/components/controls';
import type { AgentTextSource } from '@/utils/agent-text-source';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { useCardNames } from './ConversationStatus';
import { chatDescriptionOf, ownDescriptionOf, type ThreadDescription } from './thread-description';
import { threadSummarySource } from './thread-text-source';
import { pressEdits, useWordsEdit, WordsField, WordsPencil, type WordsOf } from './thread-words-edit';
import '@/styles/thread-card-boxes.css';

export function ThreadDescriptionRow({ t, state, row, description, source, closedToo, whole }: WordsOf & { /** Its words stand open, with no row of their own to open: what holds it was opened for them (thread-light-head.tsx). */ whole?: true; row?: string; /** Offer to add one on a closed thread too: the row stays where it is when a press closes the thread. */ closedToo?: true; description: ThreadDescription | null; source: AgentTextSource }) {
  const [open, setOpen] = useRowDisclosure(`thread-description\n${t.id}${row ? `\n${row}` : ''}`, false);
  const id = `${t.id}-description`;
  const edit = useWordsEdit<HTMLButtonElement>();
  const start = () => { setOpen(true); edit.start(); };
  // Closed when it was drawn and open again by a press (Mark unread, Reopen): the offer waits for the next draw, so no line comes in over what he reads.
  const shut = useRef(!!t.closed);
  if (!description && !edit.editing) {
    return (t.closed || shut.current) && !closedToo ? null : (
      <div className="org-thread-description-row" data-testid="org-thread-description-none">
        <button ref={edit.opener} type="button" className="btn btn-link btn-sm btn-link-quiet org-thread-description-add" data-testid="org-thread-description-add" onClick={start}>Add description</button>
      </div>
    );
  }
  // A line of room for the field while there are no words.
  const words = description ? <AgentText text={description.text} compact pictures shortLinks {...source} /> : <span>{'\u200b'}</span>;
  return (
    <div className="org-thread-description-row" data-testid="org-thread-description-row" data-from={description?.from}>
      <div className="org-thread-description-line">
      {!whole && <DisclosureButton expanded={open} className="org-thread-toggle" data-testid="org-thread-description-toggle" aria-controls={id} onClick={() => setOpen(!open)}>Description</DisclosureButton>}
      {!edit.editing && <WordsPencil what="description" edit={{ ...edit, start }} />}
      </div>
      {(open || whole || edit.editing) && (
        <div id={id} className="org-thread-description" data-testid="org-thread-description" onClick={(e) => { if (!edit.editing && pressEdits(e)) start(); }}>
          {edit.editing ? <WordsField t={t} state={state} what="description" onDone={edit.done}>{words}</WordsField> : words}
        </div>
      )}
    </div>
  );
}

/**
 * The chat card's Description (sessions/chat-thread-card.tsx), decided once for its head and its row
 * (review r1 of 2026-12-18, P3): the thread's own description (never its summary), unless the card's own
 * words are those words already (chatDescriptionOf). None without a thread, or off (threads_conversation_status).
 */
export function useChatCardDescription(t: OrgThread | undefined, words: string | null | undefined): ThreadDescription | null {
  const on = useCardNames();
  return useMemo(() => (on && t ? chatDescriptionOf(t, words) : null), [on, t, words]);
}

/** The chat card's Description row under its head's TLDR: the one useChatCardDescription decided, or where one is added when its thread has none. */
export function ChatCardDescription({ t, state, row, description }: WordsOf & { row: string; description: ThreadDescription | null }) {
  const on = useCardNames();
  return description || (on && !ownDescriptionOf(t)) ? <ThreadDescriptionRow t={t} state={state} row={row} closedToo description={description} source={threadSummarySource(t)} /> : null;
}
