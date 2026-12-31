/**
 * What a decision said before it was put again, under its words: one quiet line that opens the earlier versions whole, in their
 * place. A decision put again can carry only a short reply as its words, so without this line nothing beside the choices would lead
 * to the full text they are about. Which versions there are: src/core/org/ask-earlier.ts, the phone's `askEarlier` too. It sits with
 * the words, so it shows wherever they do. The page's one unread dot stands on it while a version that answered the user is unread;
 * opening it reads nothing, as Load earlier does.
 */
import { useId, useState } from 'react';
import { DisclosureButton } from '@/components/controls';
import { fullTime } from '@/utils/time';
import type { EarlierAsk } from '../../../../src/core/org/ask-earlier';
import { CardHeadLine, CardTextFolds, clock } from './thread-card-text';
import { ThreadReplyDescription } from './thread-reply-card';
import { threadAnswerSource } from './thread-text-source';

export function EarlierVersions({ versions, now }: { versions: readonly EarlierAsk[]; now: number }) {
  const [open, setOpen] = useState(false), id = useId();
  if (!versions.length) return null;
  return (
    <div className="org-thread-versions" data-testid="org-thread-versions">
      <DisclosureButton expanded={open} className="org-thread-toggle" data-testid="org-thread-versions-toggle" aria-controls={id} onClick={() => setOpen(!open)}>
        {versions.length > 1 ? `Earlier versions \u00b7 ${versions.length}` : 'Earlier version'}
        {versions.some((v) => v.unread) && <i className="task-unread-dot org-thread-box-unread" role="img" aria-label="Not read yet" title="Not read yet" data-testid="org-thread-versions-unread" />}
      </DisclosureButton>
      {/* Whole: no line of the card's head left out of them, none behind a Show all. */}
      {open && <CardHeadLine.Provider value={null}><CardTextFolds.Provider value={false}><div id={id} className="org-thread-versions-words">{versions.map((v) => (
        <div key={`${v.at}\n${v.id ?? ''}`} data-testid="org-thread-version">
          <div className="org-thread-entry-by" title={fullTime(v.at)}>{clock(v.at, now)}</div>
          <ThreadReplyDescription text={v.text} title={null} source={threadAnswerSource({ text: v.text, at: v.at, ...(v.sid ? { sid: v.sid } : {}), ...(v.host ? { host: v.host } : {}) })} />
        </div>
      ))}</div></CardTextFolds.Provider></CardHeadLine.Provider>}
    </div>
  );
}
