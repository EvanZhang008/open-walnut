/**
 * A Threads card's state: its group's dot and word (thread-badge.ts threadBadge). Every kind of card
 * draws its state through this one piece: the node's own card (OrgThreads ThreadCard) and a thread
 * of a task below (PoppedThreadCard), so the two never read differently (2026-11-21, a review on his
 * data: a card of a task below sat in Working with a grey dot and no word, beside a green "Working").
 *
 * A card greyed by his choice on its decision (ack-stay.ts stayChose) is drawn as at his press, so its
 * group still reads as asking him: its word says what the stay says instead ("Chose", "Replied"; the option's label is on the card where the choices were, and on hover),
 * never "Needs you" for a decision he answered. With another box on the card still waiting for him only
 * its decision box greys, and the word stays the group's until no box on it waits (ack-stay.ts
 * headWordOf, over the boxes the card told its list: 2026-12-09, a card he answered and read whole
 * still said "Needs you" to the end of the stay). It takes at least the box the group's word had
 * (thread-ack-stay.css .org-thread-state-stay): a narrower word would let the pieces beside it wrap
 * again, and the card change height (2026-12-09: "Replied" shrank it 18.75 px); a wider one ("Approved"
 * after "Waiting") is read whole, never cut (2026-12-12 UI review r2).
 */
import { useContext } from 'react';
import { GROUP_DOT, type ThreadBadge } from './thread-badge';
import { headWordOf } from './ack-stay';
import { goneState } from './gone-stay';
import { useMinuteNow } from '@/utils/minute-clock';
import { AckStayDrawnOfContext } from './useAckStay';
import { useAckStaysFor } from './ack-stay-store';
import { stateWordOf } from './stay-words';
import { useKeysBelow } from './keys-below';
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';

/**
 * `signal`: drawn on a row (a search hit, ThreadSearchRows), where Needs you is the row's one signal:
 * its red dot alone, the word only its accessible name (walnut-ui-requirements rule 17: never a word
 * saying the same beside the dot). Every other state keeps its dot and word; a card keeps both always.
 */
/** Said once on a folded row that holds a reply he has not read: the hover of its red mark, and what a screen reader hears (thread-fold.tsx). */
export const UNREAD_REPLY_WORDS = 'A reply you have not read';

/**
 * `unread` (a folded row, thread-fold.tsx): a reply he has not read waits on it. The row has one dot, this mark's, and it
 * is the red of what needs him then, whatever group's word stands beside it (rule 17: unread or needs-you is one small red
 * dot; a second dot beside the mark made a whole column red). A row whose word already says Need you to read keeps that
 * word's grey, as the card's head has it: red beside a word that asks him is a decision, in the List, the Tree and Time
 * alike (2026-12-23, the user's three views said it three ways). Never on a card's head: no caller there passes it.
 */
export function ThreadState({ badge, threadId, signal = false, was, unread = false }: { badge: ThreadBadge; threadId?: string; signal?: boolean; /** The word it had at his press, on a card outside a list's stay: its room is kept. */ was?: string | undefined; unread?: boolean }) {
  const stays = useAckStaysFor(threadId ?? '');
  const drawnOf = useContext(AckStayDrawnOfContext);
  // threads_keys_below: the head says the thread's status at all times, greyed or not (the badge: the status list's word
  // through conversation-status.ts heldHeadStatus), and what he did is said where he did it (stay-label.tsx), never in its place.
  const below = useKeysBelow();
  const chose = below || threadId === undefined || !stays.stays.has(threadId) ? undefined : headWordOf(stays, threadId, drawnOf?.(threadId));
  // Another's write took it out of the list: the state it has now, never the one it stood in, or no word (gone-stay.ts), in
  // the room of the word it had, so its title wraps as it did.
  const stay = threadId === undefined ? undefined : stays.stays.get(threadId);
  const now = useMinuteNow(!!stay?.gone);
  const gone = stay?.gone ? { word: goneState(stay.row, stay.gone, now) } : null;
  const word = gone ? gone.word : chose === undefined ? undefined : stateWordOf(chose);
  // A card's word stands in its room from the start: a press that changes it changes no box, to the part of a pixel.
  const room = was ?? badge.was ?? (threadId === undefined ? undefined : badge.label);
  const known = badge.group === 'known' && !unread;
  const dot = unread && badge.label !== STATUS5_WORDS.read ? GROUP_DOT.needs : badge.dot;
  if (signal && badge.group === 'needs' && word === undefined) {
    return (
      <span className="org-thread-state" data-testid="org-thread-state" data-group={badge.group} role="img" aria-label={badge.label} title={badge.label}>
        <i style={{ background: badge.dot }} />
      </span>
    );
  }
  return (
    <span className="org-thread-state" data-testid="org-thread-state" data-group={badge.group} {...(unread ? { 'data-unread': 'true', title: UNREAD_REPLY_WORDS } : {})}>
      <i className={known ? 'is-known' : undefined} style={word === '' ? { opacity: 0 } : known ? undefined : { background: dot }} />
      {word === undefined ? wordInRoom(badge.label, { was: room, own: room === badge.label }) : wordInRoom(word, { was: badge.was ?? badge.label, title: gone ? undefined : chose })}
    </span>
  );
}

/**
 * A state's word in the room of the one it takes over (`was`; thread-ack-stay.css .org-thread-state-stay), so nothing
 * beside it wraps again; plain with none. `own`: the word it always had, so only its box is this one and the next word
 * finds the very same room (to the part of a pixel). Called, never mounted: it holds nothing, and a component of its
 * own was one more draw at every press (threads-pane-press-draws.test.ts).
 */
export function wordInRoom(word: string, { was, title, own }: { was: string | undefined; title?: string | undefined; own?: boolean }) {
  if (was === undefined) return word;
  return <span className="org-thread-state-stay" data-was={was} title={title} {...(own ? { 'data-own-word': '' } : {})}><span>{word}</span></span>;
}
