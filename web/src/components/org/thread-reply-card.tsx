/**
 * A thread card's parts with the experiment threads_reply_is_card on (2026-12-01, the user's pick of
 * two titles, option A; 2026-12-02: the node's reply is the card, one text in the chat and on the
 * thread). The model is thread-reply-card-model.ts; OrgThreads.tsx draws these only with the switch on.
 *
 *   the head          the subject in bold, whole; under it the grey latest line (ThreadLatest), only
 *                     when the thread has one of its own not older than the description (the folded
 *                     row, where the description is out of sight, falls back to its first sentence)
 *   You asked         his first message's start and date; a click opens the conversation there
 *   the description   the reply as markdown, whole, at its natural height (2026-12-04, the user: no
 *                     fold, the card shows everything by itself; the list scrolls as one). Only the
 *                     card above a chat (CardTextFolds) keeps it in a box of about 12 lines that
 *                     fades at its end with "Show all (N more lines)"; opened, the same box at the
 *                     same height scrolls inside itself, and "Show less" cuts it again.
 *   the previous summary  what the card said before this reply: the result the reply replaced
 *                     while he had not seen it (the earlier note) and a stored description older than
 *                     the answer (thread-card-entries.ts `previous`), under ONE folded line of its own,
 *                     "Previous summary", closed by default, after the answer's footer: never between
 *                     an answer and its footer, never read as a second current reply (U3)
 *
 * Above a chat, whether the description is open is read for one look, never kept (as every fold:
 * TextFold.tsx): a new description, or the card drawn again, starts cut.
 */
import { useContext, useEffect, useState } from 'react';
import { AgentText } from '@/components/common/AgentText';
import { FOLD_LABELS, useHiddenLines, useTextFold } from '@/components/common/TextFold';
import { DisclosureButton } from '@/components/controls';
import { hidePeek } from '@/utils/truncation-peek';
import { clockTime, dayDate, fullTime, lineStart, pointInTime } from '@/utils/time';
import type { AgentTextSource } from '@/utils/agent-text-source';
import { CardHeadLine, CardTextFolds, CardWords, hisWords } from './thread-card-text';
import { earlierNote } from './thread-reply-card-model';
import { bodyWithoutHead, bodyWithoutTitle } from './thread-tldr';
import '@/styles/thread-reply-card.css';

/** The grey line under the subject, inside the card's head. */
export function ThreadLatest({ text, from }: { text: string; from: 'latest' | 'description' }) {
  return <span className="org-thread-latest" data-testid="org-thread-latest" data-from={from}>{text}</span>;
}

/** "You asked, Nov 30: ..." (today and yesterday in words): his first message, one line; a click opens the conversation at it. */
export function ThreadYouAsked({ ask, t, now, onOpen }: { ask: { id: string; at: string; text: string }; t: Parameters<typeof hisWords>[1]; now: number; onOpen: (id: string) => void }) {
  const day = dayDate(ask.at, { now });
  const lead = /\d/.test(day) ? `You asked, ${day}:` : `You asked ${day}:`;
  return (
    <button type="button" className="btn btn-link org-thread-asked" data-testid="org-thread-asked" data-message-id={ask.id} title={`${fullTime(ask.at)}: open the conversation at this message`} onClick={() => onOpen(ask.id)}>
      <span className="org-thread-asked-line"><span className="org-thread-asked-lead">{lead}</span> <span className="org-thread-asked-words">{hisWords(ask, t)}</span></span>
    </button>
  );
}

/**
 * The node's reply on the card, whole; above a chat (CardTextFolds) up to about 12 lines, the rest in the same box behind Show all.
 * `title`: the card's title, which its words never say again (thread-tldr.ts bodyWithoutTitle); words that were only the title draw nothing.
 * `writing`: words still streamed, drawn as they come: their opening is dropped only once the turn ended
 * (review r1 of 2026-12-19: "X." alone, then gone at the next word).
 */
export function ThreadReplyDescription({ text: given, title, source, writing = false }: { text: string; title: string | null; source: AgentTextSource; writing?: boolean }) {
  const folds = useContext(CardTextFolds);
  // Nor its head's line as its opening (CardHeadLine): a reply that is only that line keeps it.
  const head = useContext(CardHeadLine);
  const text = bodyWithoutHead(bodyWithoutTitle(given, title), writing ? null : head);
  if (given.trim() && !text.trim()) return null;
  if (!folds) {
    return (
      <div className="org-thread-desc" data-testid="org-thread-desc">
        <CardWords testId="org-thread-reply" data={{ 'data-is': 'reply' }}><AgentText text={text} compact pictures shortLinks {...source} /></CardWords>
      </div>
    );
  }
  return <FoldedDescription text={text} source={source} />;
}

/** The reply in its box of about 12 lines with Show all: the card above a chat only. */
function FoldedDescription({ text, source }: { text: string; source: AgentTextSource }) {
  const fold = useTextFold({ slack: 2 });
  const lines = useHiddenLines(fold.ref, fold);
  const { setWhole } = fold;
  // A new description starts cut, at its top.
  useEffect(() => { setWhole(false); if (fold.ref.current) fold.ref.current.scrollTop = 0; }, [text, setWhole, fold.ref]);
  const folded = fold.cut && !fold.whole;
  // Opened, whether words remain below what it shows: its end fades until he scrolls there.
  const [below, setBelow] = useState(true);
  const readBelow = () => { const el = fold.ref.current; if (el) setBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 1); };
  const toggle = () => {
    hidePeek();
    if (fold.whole && fold.ref.current) fold.ref.current.scrollTop = 0;
    setBelow(true);
    setWhole(!fold.whole);
  };
  return (
    <>
      <div ref={fold.ref} className={`org-thread-desc${fold.whole ? ' is-whole' : ''}${folded ? ' is-folded' : ''}`} data-testid="org-thread-desc" data-text-fold=""
        data-more={fold.whole && below ? 'true' : undefined} onScroll={fold.whole ? readBelow : undefined}>
        <CardWords testId="org-thread-reply" data={{ 'data-is': 'reply' }}><AgentText text={text} compact pictures shortLinks {...source} /></CardWords>
      </div>
      {(fold.cut || fold.whole) && (
        <DisclosureButton expanded={fold.whole} className="org-thread-toggle" data-testid="org-thread-desc-more" onClick={toggle}>
          {fold.whole ? FOLD_LABELS.less : FOLD_LABELS.all(lines)}
        </DisclosureButton>
      )}
    </>
  );
}

/**
 * What the card said before the answer above it, folded under one line of its own, closed by
 * default (U3): a stored description older than the answer (`previous`) and the earlier note
 * (`earlier`, with the server's own head in the card's language). Every mount of an answer that
 * has either draws it through here, after the answer's footer. Opened for one look, never kept.
 */
export function PreviousSummary({ main, previous, earlier, source, now }: {
  /** The answer above it, for the note's language. */
  main: string; previous?: { text: string; at: string }; earlier?: string; source: AgentTextSource; now: number;
}) {
  const [open, setOpen] = useState(false);
  const note = earlierNote({ text: main, earlier });
  if (!previous && !note) return null;
  return (
    <div className="org-thread-previous" data-testid="org-thread-previous">
      <DisclosureButton expanded={open} className="org-thread-toggle" data-testid="org-thread-previous-toggle" onClick={() => setOpen(!open)}>Previous summary</DisclosureButton>
      {open && previous && (
        <div className="org-thread-earlier" data-testid="org-thread-previous-text">
          <AgentText text={previous.text} compact shortLinks {...source} />
          {previous.at && <span className="org-thread-previous-at" title={fullTime(previous.at)}>{lineStart(pointInTime(previous.at, { now }))}</span>}
        </div>
      )}
      {open && note && (
        <div className="org-thread-earlier" data-testid="org-thread-earlier">
          <AgentText text={`${note.head} ${note.text}`} compact shortLinks {...source} />
        </div>
      )}
    </div>
  );
}

/** In the conversation, the answer that is the description above: who and when, never its words again. */
export function AnswerIsDescription({ by, at, now }: { by: string; at: string; now: number }) {
  const words = pointInTime(at, { now });
  return (
    <div className="org-thread-answer" data-testid="org-thread-answer-is-description" data-known="true">
      <div className="org-thread-answer-by">{by}{" \u00b7 "}{words.startsWith('today ') ? clockTime(at) : words}</div>
      <p className="org-thread-answer-same">The description above is this answer.</p>
    </div>
  );
}
