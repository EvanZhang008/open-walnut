/**
 * A message of a card with nothing in it for him (acknowledged, WIP, put aside) is one grey line: its first
 * words, its status and its time (threads_keys_below; 2026-12-23, the user: "if already acked, why still
 * show? why not collapsed?"). A press opens it whole, with its Reply; "Show less" at its top is the way back.
 * One he has to read or decide is never folded, nor one with words of his waiting in its Reply. The one he
 * just acknowledged folds at once, its Undo on the line (folded-at-ack.ts).
 */
import { useRef, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { shownDraft } from '@/utils/drafts';
import { firstWords } from './card-field-target';
import { boxReplyDraftKey } from './thread-box-draft';
import { useFoldedAtAck } from './folded-at-ack';
import { AtPressRoot, useBoxStay } from './stay-label';
import { ENTRY_ROWS } from './leave-motion-names';
import type { CardBox } from './thread-card-boxes-model';
import { clock } from './thread-card-text';
import { useStayHeld } from './ConversationStatus';

/** More words than any line holds: the line cuts them itself. */
const WORDS = 40;

export function BoxLine({ b, t, now, quiet: isQuiet, status, starts = false, children }: {
  b: CardBox<OrgThreadMessage>; t: OrgThread; now: number; quiet: boolean; status: ReactNode;
  /** Open till he folds it: the card has no other message to show. */
  starts?: boolean;
  /** The message whole; `fold`: its way back to the line, none on one that is never folded. */
  children: (fold: ReactNode) => ReactNode;
}) {
  const mark = useRef<HTMLElement>(null);
  const stay = useBoxStay(t.id, b.ack?.id, b.ack?.at);
  const acked = useFoldedAtAck(stay.on, mark);
  const quiet = useStayHeld(t.id, isQuiet) || acked;
  const [open, setOpen] = useRowDisclosure(`thread-box\n${t.id}\n${b.key}${starts ? '\nnewest' : ''}`, starts);
  if (!quiet) return children(<i ref={mark} hidden />);
  const whole = open || !!shownDraft(boxReplyDraftKey(t.id, b.key)).trim();
  const turn = () => setOpen(!whole);
  if (whole) {
    return children(<><i ref={mark} hidden /><DisclosureButton expanded={whole} className="org-thread-toggle org-thread-box-less" data-testid="org-thread-box-less" {...STAY_LIVE} onClick={turn}>Show less</DisclosureButton></>);
  }
  const at = b.asked ?? b.at;
  return (
    <li className="thread-folded" data-testid="org-thread-entry" data-kind={b.kind} data-entry={b.key} data-folded="" {...stay.attrs}>
      <AtPressRoot scope={ENTRY_ROWS}>
      <i ref={mark} hidden />
      <DisclosureButton expanded={whole} block className="thread-folded-key" data-testid="org-thread-box-line" {...STAY_LIVE} onClick={turn}
        trailing={<span className="thread-folded-end">{!stay.on && status}{at && <span className="thread-folded-when">{clock(at, now)}</span>}</span>}>
        {firstWords(b.messages[0]?.text ?? b.text ?? '', WORDS)}
      </DisclosureButton>
      {stay.on && stay.label}
      </AtPressRoot>
    </li>
  );
}
