/**
 * A Threads card's state: its group's dot and word (thread-badge.ts threadBadge). Every kind of card
 * draws its state through this one piece: the node's own card (OrgThreads ThreadCard) and a thread
 * of a task below (PoppedThreadCard), so the two never read differently: a card of a task below in
 * Working has the same green dot and word as the node's own card, never a grey dot with no word.
 *
 * A card greyed by a choice on its decision (ack-stay.ts stayChose) is drawn as at the press, so its
 * group still reads as asking for an answer: its word says what the stay says instead ("Chose", "Replied"; the option's label is on the card where the choices were, and on hover),
 * never "Needs you" for an answered decision. With another box on the card still waiting, only
 * its decision box greys, and the word stays the group's until no box on it waits (ack-stay.ts
 * headWordOf, over the boxes the card told its list, so a card answered and read whole does not
 * say "Needs you" to the end of the stay). It takes at least the box the group's word had
 * (thread-ack-stay.css .org-thread-state-stay): a narrower word would let the pieces beside it wrap
 * again, and the card change height ("Replied" is narrower than "Needs you"); a wider one ("Approved"
 * after "Waiting") is read whole, never cut.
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

/**
 * `signal`: drawn on a row (a search hit, ThreadSearchRows), where Needs you is the row's one signal:
 * its red dot alone, the word only its accessible name (walnut-ui-requirements rule 17: never a word
 * saying the same beside the dot). Every other state keeps its dot and word; a card keeps both always.
 */
/** Said once on a folded row that holds an unread reply: the hover of its red mark, and what a screen reader hears (thread-fold.tsx). */
export const UNREAD_REPLY_WORDS = 'A reply you have not read';

/**
 * `unread` (a folded row, thread-fold.tsx): an unread reply waits on it. The row has one dot, this mark's, and it
 * is the red of Needs you then, whatever group's word stands beside it (rule 17: unread or needs-you is one small red
 * dot; a second dot beside the mark would make a whole column red). Needs you has that same red
 * itself, to decide or to read: the two are not split. Never on a card's head: no caller there passes it.
 */
export function ThreadState({ badge, threadId, signal = false, was, unread = false }: { badge: ThreadBadge; threadId?: string; signal?: boolean; /** The word it had at the press, on a card outside a list's stay: its room is kept. */ was?: string | undefined; unread?: boolean }) {
  const stays = useAckStaysFor(threadId ?? '');
  const drawnOf = useContext(AckStayDrawnOfContext);
  // threads_keys_below: the head says the thread's status at all times, greyed or not (the badge: the status list's word
  // through conversation-status.ts heldHeadStatus), and an action is said where it was taken (stay-label.tsx), never in its place.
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
  const dot = unread ? GROUP_DOT.needs : badge.dot;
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
      {word === undefined ? wordInRoom(badge.label, { was: room, own: room === badge.label || badge.dot === GROUP_DOT.needs }) : wordInRoom(word, { was: badge.was ?? badge.label, title: gone ? undefined : chose })}
    </span>
  );
}

/**
 * A state's word in the room of the one it takes over (`was`; thread-ack-stay.css .org-thread-state-stay), so nothing
 * beside it wraps again; plain with none. `own`: the word it always had, so only its box is this one and the next word
 * finds the very same room (to the part of a pixel); its dot is the status's own then. So is that of a thread that needs an answer
 * again by a press (Mark unread on a card that was Done): red, never the grey of a word a press took over. Called, never mounted: it holds nothing, and a component of its
 * own was one more draw at every press (threads-pane-press-draws.test.ts).
 */
export function wordInRoom(word: string, { was, title, own }: { was: string | undefined; title?: string | undefined; own?: boolean }) {
  if (was === undefined) return word;
  return <span className="org-thread-state-stay" data-was={was} title={title} {...(own ? { 'data-own-word': '' } : {})}><span>{word}</span></span>;
}
