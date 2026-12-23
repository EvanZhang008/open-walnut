/**
 * A message of a card with nothing in it for him (acknowledged, WIP, put aside) is one grey line: its first
 * words, its status and its time (threads_keys_below; 2026-12-23, the user: "if already acked, why still
 * show? why not collapsed?"). A press opens it whole, with its Reply; "Show less" at its top is the way back.
 * One he has to read or decide is never folded, nor one with words of his waiting in its Reply. The one he
 * just acknowledged folds at once, its Undo on the line, and what is under it stays where he sees it: the list
 * scrolls by the room it gave up. At the list's start there is nothing to scroll by, so it waits greyed until
 * he has scrolled on (or its stay ends).
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { scrollerOf, tellKeepers } from '@/hooks/scroll-jump';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { STAY_LIVE } from '@/utils/stay-live';
import { shownDraft } from '@/utils/drafts';
import { firstWords } from './card-field-target';
import { boxReplyDraftKey } from './thread-box-reply';
import { AtPressRoot, useBoxStay } from './stay-label';
import { ENTRY_ROWS } from './leave-motion-names';
import type { CardBox } from './thread-card-boxes-model';
import { clock } from './thread-card-text';
import { useStayHeld } from './ConversationStatus';

/** More words than any line holds: the line cuts them itself. */
const WORDS = 40;

/** A line's height (thread-keys-below.css .org-thread-box-line-key). */
const LINE = 32;
/** How long the list has to rest before a message above what he reads is folded. */
const RESTED_MS = 200;

/**
 * Whether the message he acknowledged is drawn as its line: from his press on, or from when the list can
 * scroll by the room it gives up. `mark` is in the message, or on its line.
 */
function useFoldedAtAck(on: boolean, mark: { current: HTMLElement | null }): boolean {
  const [folded, setFolded] = useState(false);
  const keep = useRef<{ el: Element; top: number } | null>(null);
  useLayoutEffect(() => {
    const li = mark.current?.closest('li');
    const under = li?.nextElementSibling ?? li?.closest('[data-testid="org-thread"]')?.nextElementSibling ?? null;
    const box = li ? scrollerOf(li) : null;
    if (!li || on === folded) return undefined;
    const go = () => { keep.current = under ? { el: under, top: under.getBoundingClientRect().top } : null; setFolded(on); };
    const fits = () => !on || !under || !box || box.scrollTop >= li.offsetHeight - LINE || under.getBoundingClientRect().top >= box.getBoundingClientRect().bottom;
    if (fits() || !box) { go(); return undefined; }
    let rest: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => { clearTimeout(rest); rest = setTimeout(() => { if (fits()) go(); }, RESTED_MS); };
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => { clearTimeout(rest); box.removeEventListener('scroll', onScroll); };
  }, [on, folded, mark]);
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    const box = k?.el.isConnected ? scrollerOf(k.el) : null;
    if (!k || !box) return;
    const drift = k.el.getBoundingClientRect().top - k.top;
    if (Math.abs(drift) >= 0.5) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop += drift; }
  }, [folded]);
  return folded;
}

export function BoxLine({ b, t, now, quiet: isQuiet, status, children }: {
  b: CardBox<OrgThreadMessage>; t: OrgThread; now: number; quiet: boolean; status: ReactNode;
  /** The message whole; `fold`: its way back to the line, none on one that is never folded. */
  children: (fold: ReactNode) => ReactNode;
}) {
  const mark = useRef<HTMLElement>(null);
  const stay = useBoxStay(t.id, b.ack?.id, b.ack?.at);
  const acked = useFoldedAtAck(stay.on, mark);
  const quiet = useStayHeld(t.id, isQuiet) || acked;
  const [open, setOpen] = useRowDisclosure(`thread-box\n${t.id}\n${b.key}`, false);
  if (!quiet) return children(<i ref={mark} hidden />);
  if (open || shownDraft(boxReplyDraftKey(t.id, b.key)).trim()) {
    return children(<><i ref={mark} hidden /><DisclosureButton expanded className="org-thread-toggle org-thread-box-less" data-testid="org-thread-box-less" {...STAY_LIVE} onClick={() => setOpen(false)}>Show less</DisclosureButton></>);
  }
  const at = b.asked ?? b.at;
  return (
    <li className="org-thread-box-line" data-testid="org-thread-entry" data-kind={b.kind} data-entry={b.key} data-folded="" {...stay.attrs}>
      <AtPressRoot scope={ENTRY_ROWS}>
      <i ref={mark} hidden />
      <DisclosureButton expanded={false} block className="org-thread-box-line-key" data-testid="org-thread-box-line" {...STAY_LIVE} onClick={() => setOpen(true)}
        trailing={<span className="org-thread-box-line-end">{!stay.on && status}{at && <span className="org-thread-box-line-when">{clock(at, now)}</span>}</span>}>
        {firstWords(b.messages[0]?.text ?? b.text ?? '', WORDS)}
      </DisclosureButton>
      {stay.on && stay.label}
      </AtPressRoot>
    </li>
  );
}
