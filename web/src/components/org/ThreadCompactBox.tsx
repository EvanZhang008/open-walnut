/**
 * Several replies he has not read on one thread, drawn as ONE box (experiment threads_compact; which
 * boxes and which keys: thread-compact-model.ts). It stands among the card's boxes in the place of the
 * newest of its replies (thread-card-boxes.tsx) and is a box like them:
 *
 *  - his messages those replies answered, once, as the chat's own bubble;
 *  - the record's words, drawn by the renderer every box's answer uses (files, links, pictures work);
 *  - a fold, closed at first, "3 replies combined": open, each reply whole, newest first, with who
 *    wrote it and when. Where the record's words are the newest reply's own (no model's words were
 *    taken), the box is that reply, and its fold says "2 earlier replies" and opens only those,
 *    each without the shown words; a reply that says nothing else is no reply of the fold, and with
 *    none left there is no fold (foldView). Nothing inside the fold is a key: no Acknowledge, no field, no menu. Opening it
 *    marks nothing read. The fold names what it opens (aria-controls) only while that is drawn;
 *  - its time line, and at its end its own "Acknowledge n replies" only where the card's own key is
 *    not exactly that (compactOwnKey). Its press reads the replies drawn in it, in one write, through
 *    the card's own leave path, so it greys in place as any Acknowledge does.
 *
 * Greyed (its replies acknowledged while the card stays), it says what a greyed box says, and the
 * fold still opens: it only shows words, so it stays live on a greyed card (utils/stay-live.ts).
 * Inside it each reply his Acknowledge read says so after its head line, quietly ("Acknowledged",
 * partAcked: read from the stay the card's list already holds, never written here).
 * Combining is not seeing: nothing here writes but that key.
 *
 * It mounts no reply box itself: a box's words are drawn by the boxes' own file (`words`), the one
 * place the card's reply box is mounted (tests/web/thread-card-words-guard.test.ts).
 */
import { useContext, useId, useRef, useState, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { fullTime } from '@/utils/time';
import { STAY_LIVE } from '@/utils/stay-live';
import { boxGreyed } from './ack-stay';
import { useBoxStay } from './stay-label';
import { ACK_WORD } from './stay-words';
import { CardSaid } from './thread-said-bubble';
import { ackAllNow, ackAnswersPatch, ackRepliesLabel, boxesAckAll } from './thread-card-ack';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';
import { clock } from './thread-card-text';
import { compactOwnKey, foldView, partAcked, partHead, type CompactFold } from './thread-compact-model';
import { HandedTo } from './thread-handed-to';
import { useAckStaysFor } from './ack-stay-store';
import { useKeysBelow } from './keys-below';
import { cardKeyBoxes } from './CardAckAll';
import { useConversations } from './ConversationStatus';
import { useBoxReply, type BoxReplyTo } from './thread-box-reply';
import type { CardLeave } from './useLeaveCard';
import '@/styles/thread-compact.css';
import { BoxLast } from './box-last';
import { useHadOnScreen } from './had-on-screen';

type Box = CardBox<OrgThreadMessage>;

export function ThreadCompactBox({ status, fold, t, now, leave, tasks, card, words, onShow, reply: to }: {
  /** Its own status word, its newest reply's (all its replies are unread), in the head row every box has; none: no word. */
  status?: ReactNode;
  fold: CompactFold<OrgThreadMessage>; t: OrgThread; now: number; leave: CardLeave; tasks: readonly Task[];
  /** The card it is drawn in: its boxes and whether it draws its own "Acknowledge n replies" (CardAckAll.tsx reads the same). */
  card: { boxes: Pick<CardBoxes<OrgThreadMessage>, 'decision' | 'open'>; compact: boolean; decides: boolean; /** Its last row has only tools (a held ask, a task below's letter): no key of the card's. */ noKey?: boolean };
  /** A box's words (the combined ones too, as its newest reply's), drawn as every box draws its answer: the boxes' own renderer. */
  words: (b: Box, text: string) => ReactNode;
  /** With the chat beside the card: a click on his bubble shows that message there. */
  onShow: ((m: OrgThreadMessage) => void) | null;
  /** What takes his Reply (thread-box-reply.tsx): the box is its newest reply, so his words name that one. */
  reply: BoxReplyTo | null;
}) {
  const partsId = useId();
  const below = useKeysBelow();
  // Opened for one look: a card drawn again starts with its replies folded.
  const [foldOpen, setFoldOpen] = useState(false);
  // The reply the box stands in the place of: the one rule foldView reads too.
  const newest = fold.parts.find((b) => b.key === fold.key) ?? fold.parts[0]!;
  const stays = useAckStaysFor(t.id);
  const greyed = (a: { id: string; at: string }): boolean => boxGreyed(stays, t.id, a.id, a.at);
  // Its own key, only where the card's key does not read exactly its replies (compactOwnKey).
  // With its keys at its bottom the card's key waits for answers read to their end, and these are folded: always its own.
  const cardReads = below ? null : ackAllNow(t, card.boxes, { compact: card.compact, decides: card.decides }, greyed)?.patch.ack_answers ?? null;
  const own = compactOwnKey(fold.acks, cardReads, greyed);
  // One count on a card (2026-12-23, "Acknowledge 16 replies" beside "Acknowledge 17 replies"): where the card's key counts, this one is its message's, as every other's.
  const conv = useConversations(t);
  const cardCounts = below && !card.noKey && !!boxesAckAll(t, cardKeyBoxes(conv, card.boxes, greyed), { compact: card.compact });
  // Acknowledged while the card stays for him: greyed in place, with the greyed box's own word and Undo.
  const stay = useBoxStay(t.id, newest.ack?.id, newest.ack?.at);
  const n = fold.parts.length;
  const reply = useBoxReply(t, newest, to, fold.parts);
  const view = foldView(fold), root = useRef<HTMLLIElement>(null);
  // Its words stand for every reply in it.
  useHadOnScreen(root, fold.acks.length ? { thread: t.id, ids: fold.acks.map((a) => a.id), at: fold.acks.map((a) => a.at).sort().at(-1) } : null);
  return (
    <li ref={root} className={`org-thread-box is-${newest.kind} is-combined`} data-testid="org-thread-entry" data-kind={newest.kind} data-combined={n} data-entry={fold.key} data-ack-id={newest.ackId} {...stay.attrs}>
      {status && !below && <div className="org-thread-box-label" data-testid="org-thread-entry-head">{status}</div>}
      {view.above.map((m) => <CardSaid key={m.id} m={m} t={t} onShow={onShow} />)}
      <div className="org-thread-compact-words" data-testid="org-thread-compact-words">{words(newest, view.words)}</div>
      {/* The box is the newest reply itself: the tasks it handed to are drawn with it, not behind the fold. */}
      {view.handedTo.length > 0 && <div className="org-thread-box-handed"><HandedTo ids={view.handedTo} tasks={tasks} /></div>}
      {view.parts.length > 0 && <DisclosureButton expanded={foldOpen} className="org-thread-toggle org-thread-compact-toggle" data-testid="org-thread-compact-fold" data-n={view.parts.length} data-stand-in={fold.standIn ? '' : undefined} aria-controls={foldOpen ? partsId : undefined} {...STAY_LIVE} onClick={() => setFoldOpen(!foldOpen)}>
        {view.label}
      </DisclosureButton>}
      {foldOpen && view.parts.length > 0 && (
        <ol id={partsId} className="org-thread-compact-parts" data-testid="org-thread-compact-parts">
          {view.parts.map(({ box: p, text, asked }) => (
            <li key={p.key} className="org-thread-compact-part" data-testid="org-thread-compact-part" data-part={p.ackId}>
              <div className="org-thread-box-label" data-testid="org-thread-compact-part-head" title={p.at ? fullTime(p.at) : undefined}>
                {partHead(p.at ? clock(p.at, now) : '', p.key === fold.key)}
                {/* His Acknowledge read it and the card stays greyed for him: said per reply, quietly, in the head's own words. */}
                {p.ack && partAcked(stays, t.id, p.ack) && <span className="org-thread-compact-part-acked" data-testid="org-thread-compact-part-acked">{` · ${ACK_WORD}`}</span>}
              </div>
              {asked.map((m) => <CardSaid key={m.id} m={m} t={t} onShow={onShow} />)}
              {words(p, text)}
              {p.handedTo && <div className="org-thread-box-handed"><HandedTo ids={p.handedTo} tasks={tasks} /></div>}
            </li>
          ))}
        </ol>
      )}
      {/* threads_keys_below: its status in its last row, beside its keys, as every message's. */}
      {below && <BoxLast />}
      <div className="org-thread-entry-meta" data-replies={reply.key ? '' : undefined}>
        {below && status}
        <span className="org-thread-entry-by" title={newest.at ? fullTime(newest.at) : undefined}>{newest.at ? clock(newest.at, now) : ''}</span>
        <span className="org-thread-box-end">
          {reply.key}
          {stay.label}
          {own && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-compact-ack" data-n={own.n} onClick={() => void leave.patch(ackAnswersPatch(own.acks))}>{cardCounts ? 'Acknowledge' : ackRepliesLabel(own.n)}</button>}
        </span>
      </div>
      {reply.field}
    </li>
  );
}
