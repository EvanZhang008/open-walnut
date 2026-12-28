/**
 * The one fold under an answer's footer: what its card said before it. In a file of its own, for the chat's cards draw a reply's
 * words (thread-reply-card.tsx) and no fold: a row of the chat keeps what is open for its saved twin (useRowDisclosure), and this
 * is opened for one look.
 */
import { useState } from 'react';
import { AgentText } from '@/components/common/AgentText';
import { DisclosureButton } from '@/components/controls';
import { fullTime, lineStart, pointInTime } from '@/utils/time';
import type { AgentTextSource } from '@/utils/agent-text-source';
import { earlierNote } from './thread-reply-card-model';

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
