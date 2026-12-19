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
 *  - the newest reply's own Follow up field where the card's boxes draw theirs (`field`);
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
import { useContext, useId, useState, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { fullTime } from '@/utils/time';
import { STAY_LIVE } from '@/utils/stay-live';
import { boxGreyed } from './ack-stay';
import { useBoxStay } from './stay-label';
import { ACK_WORD } from './stay-words';
import { Bubble } from './thread-bubble';
import { ackAllNow, ackAnswersPatch, ackRepliesLabel } from './thread-card-ack';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';
import { clock } from './thread-card-text';
import { compactOwnKey, foldView, partAcked, partHead, type CompactFold } from './thread-compact-model';
import { HandedTo } from './thread-handed-to';
import { useCardGreyed } from './useAckStay';
import { useAckStaysFor } from './ack-stay-store';
import type { CardLeave } from './useLeaveCard';
import '@/styles/thread-compact.css';

type Box = CardBox<OrgThreadMessage>;

export function ThreadCompactBox({ fold, t, name, now, leave, tasks, card, words, onShow, field }: {
  fold: CompactFold<OrgThreadMessage>; t: OrgThread; name: string; now: number; leave: CardLeave; tasks: readonly Task[];
  /** The card it is drawn in: its boxes and whether it draws its own "Acknowledge n replies" (CardAckAll.tsx reads the same). */
  card: { boxes: Pick<CardBoxes<OrgThreadMessage>, 'decision' | 'open'>; compact: boolean; decides: boolean };
  /** A box's words (the combined ones too, as its newest reply's), drawn as every box draws its answer: the boxes' own renderer. */
  words: (b: Box, text: string) => ReactNode;
  /** With the chat beside the card: a click on his bubble shows that message there. */
  onShow: ((m: OrgThreadMessage) => void) | null;
  /** The newest reply's own Follow up field (threads_box_input), given whether the box is greyed. */
  field?: (greyed: boolean) => ReactNode;
}) {
  const partsId = useId();
  // Opened for one look: a card drawn again starts with its replies folded.
  const [foldOpen, setFoldOpen] = useState(false);
  // The reply the box stands in the place of: the one rule foldView reads too.
  const newest = fold.parts.find((b) => b.key === fold.key) ?? fold.parts[0]!;
  const stays = useAckStaysFor(t.id);
  const greyed = (a: { id: string; at: string }): boolean => boxGreyed(stays, t.id, a.id, a.at);
  // Its own key, only where the card's key does not read exactly its replies (compactOwnKey).
  const cardReads = ackAllNow(t, card.boxes, { compact: card.compact, decides: card.decides }, greyed)?.patch.ack_answers ?? null;
  const own = compactOwnKey(fold.acks, cardReads, greyed);
  // Acknowledged while the card stays for him: greyed in place, with the greyed box's own word and Undo.
  const stay = useBoxStay(t.id, newest.ack?.id, newest.ack?.at);
  const cardStay = useCardGreyed(t.id);
  const n = fold.parts.length;
  const view = foldView(fold);
  return (
    <li className={`org-thread-box is-${newest.kind} is-combined`} data-testid="org-thread-entry" data-kind={newest.kind} data-combined={n} data-entry={fold.key} data-ack-id={newest.ackId} {...stay.attrs}>
      {view.above.map((m) => <Bubble key={m.id} m={m} t={t} onShow={onShow} />)}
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
                {partHead(name, p.at ? clock(p.at, now) : '', p.key === fold.key)}
                {/* His Acknowledge read it and the card stays greyed for him: said per reply, quietly, in the head's own words. */}
                {p.ack && partAcked(stays, t.id, p.ack) && <span className="org-thread-compact-part-acked" data-testid="org-thread-compact-part-acked">{` · ${ACK_WORD}`}</span>}
              </div>
              {asked.map((m) => <Bubble key={m.id} m={m} t={t} onShow={onShow} />)}
              {words(p, text)}
              {p.handedTo && <div className="org-thread-box-handed"><HandedTo ids={p.handedTo} tasks={tasks} /></div>}
            </li>
          ))}
        </ol>
      )}
      {field?.(stay.on || cardStay)}
      <div className="org-thread-entry-meta">
        <span className="org-thread-entry-by" title={newest.at ? fullTime(newest.at) : undefined}>{newest.at ? clock(newest.at, now) : ''}</span>
        <span className="org-thread-box-end">
          {stay.label}
          {own && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-compact-ack" data-n={own.n} onClick={() => void leave.patch(ackAnswersPatch(own.acks))}>{ackRepliesLabel(own.n)}</button>}
        </span>
      </div>
    </li>
  );
}
