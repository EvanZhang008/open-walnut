/**
 * A card he is replying on stays where it is while he types. News that closed or snoozed it took his
 * field away: the focus went to the page or the group's head, and the next keys were lost there (a space
 * on that head folds the group). Looked for after the typing record of
 * 2026-12-24 lost 5 keys on such a head. A card whose title or Description he edits was held already
 * (thread-words-held.ts), and one whose answer is being written (turn-groups.ts).
 *
 * Its news is drawn on the card at once (the answer he types on about); only its place waits, and what
 * would take the field away: the card closed, snoozed, placed out of Pending triage, or gone from the
 * rows. It lets go once his caret has left the field, or his words went, for SETTLE_MS: so keys typed
 * straight on after a send are kept too (utils/composer-caret-keep.ts parkAfterSend). A field with no
 * words in it never keeps such a waiting change back. A stay that lets the card go (his Clear all) ends
 * the hold with it, in the same commit, unless his caret stands on words there: held on alone, the card
 * he had sent words from left 2.1 s after his Clear all, which read as the agent's move, and "Moved to
 * Working" stood in its place (2026-12-24). So does a send that takes the card away itself
 * (threads_leave_at_once): the card went in the frame of his Enter, was drawn back for these 2 s in the next one
 * and left again (2026-12-24). And so does his answer to a decision once it was taken (useOrgThreads.ts heard): the
 * user, 2026-11-20, "why this even keep showing after I replied?". Every list of cards he replies in uses it: the
 * Threads list, grouped or plain (OrgThreads.tsx), and the card above a chat (useReplyOnShow).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { KEEP_MS } from '@/utils/composer-caret-keep';
import { heldRows } from './thread-words-held';
import { awaitsTriage } from './thread-triage';
import type { OrgThreadsState } from './org-threads-state';
import { withKeptOnShow } from './top-thread-model';
import { onReleased } from './ack-stay-release';

type LeftMarks = Pick<OrgThreadsState, 'isLeft' | 'subscribeLeft'>;
const NONE: readonly OrgThread[] = [];
/** A little past the caret keeper's own time, so a key it gives back finds the card. */
const SETTLE_MS = KEEP_MS + 100;
/** His title or Description being edited (thread-words-edit.tsx) has its own hold, which ends with the edit. */
const WORDS_FIELD = '.thread-words';

/** The list section a row's own flags put it in: another one takes the card's field away. */
const section = (t: OrgThread, now: number) => `${!!t.closed}|${snoozedNow(t, now)}|${awaitsTriage(t, now)}`;

const same = (a: OrgThread, b: OrgThread) => a.id === b.id && a.owner?.task_id === b.owner?.task_id;
/** `held`'s news would take his field away, so it waits. */
const waits = (rows: readonly OrgThread[], held: OrgThread, now: number) => {
  const t = rows.find((r) => same(r, held));
  return !t || section(t, now) !== section(held, now);
};

/** `rows` with the card he replies on kept in its section: live, or as last drawn (`drawn`) where its news would take his field. `rows` itself with none. Pure. */
export function replyRows(rows: OrgThread[] | null, held: readonly OrgThread[], drawn: readonly OrgThread[] | null, now = Date.now()): OrgThread[] | null {
  if (!rows || !held.length) return rows;
  const [h] = held as [OrgThread];
  return waits(rows, h, now) ? heldRows(rows, [drawn?.find((r) => same(r, h)) ?? h], drawn) : rows;
}

/**
 * The plain list each card he replies on (`held`) keeps, by id: `below` for one drawn in the ones in progress as he began
 * (`hidden`: those last drawn), `listed` for any other, kept with the cards listed for him though its news would put it in
 * progress (useThreadLists.ts listedNow). 2026-12-24: every one was kept listed, so a press in the field of a card in
 * progress drew the card anew in the list above, and his caret and every key of his went with the old field. Pure.
 */
export function repliedIn(held: readonly OrgThread[], hidden: readonly OrgThread[]): { listed: string; below: string } {
  const isBelow = (h: OrgThread) => hidden.some((t) => same(t, h));
  const ids = (rows: readonly OrgThread[]) => rows.map((t) => t.id).join(' ');
  return { listed: ids(held.filter((h) => !isBelow(h))), below: ids(held.filter(isBelow)) };
}

/** The card of `root`'s list he is replying on (none, or one: the caret is in one field), as it was when he began. `left`: the list's own marks of the cards he takes away. */
export function useReplyHeld(rootRef: RefObject<HTMLElement | null>, rows: readonly OrgThread[] | null, left: LeftMarks): readonly OrgThread[] {
  const { isLeft, subscribeLeft } = left;
  const [held, setHeld] = useState(NONE);
  const latest = useRef(rows);
  const look = useRef(() => {});
  // A field taken away by its card's own news sends no focusout: each read looks again.
  useLayoutEffect(() => { latest.current = rows; look.current(); }, [rows]);
  useEffect(() => {
    let now: { row: OrgThread; words: boolean } | null = null, timer = 0;
    const cardOf = (el: EventTarget | null) => {
      const box = el as HTMLElement | null;
      if (box?.tagName !== 'TEXTAREA' || !rootRef.current?.contains(box) || box.closest(WORDS_FIELD)) return null;
      return box.closest<HTMLElement>('[data-testid="org-thread"]:not([data-copy])');
    };
    const isOf = (card: HTMLElement | null, t: OrgThread) => card?.dataset.threadId === t.id && card.dataset.owner === t.owner?.task_id;
    // His words went (a send empties the field with no input of his), or his caret did.
    const settle = () => {
      timer = 0;
      if (!now) return;
      const box = document.activeElement as HTMLTextAreaElement | null;
      if (isOf(cardOf(box), now.row) && (box!.value.trim() || (!now.words && !waits(latest.current ?? [], now.row, Date.now())))) return;
      letGo();
    };
    const letGo = () => { window.clearTimeout(timer); timer = 0; now = null; setHeld(NONE); };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(settle, SETTLE_MS); };
    const on = (e: Event) => {
      const card = cardOf(e.target);
      if (!card) return;
      if (!now || !isOf(card, now.row)) {
        const row = latest.current?.find((t) => isOf(card, t));
        if (!row) return;
        now = { row, words: false };
        setHeld([{ ...row }]);
      }
      if (e.type !== 'keydown') now.words = !!(e.target as HTMLTextAreaElement).value.trim();
      later();
    };
    // Only his own field's: each press of his elsewhere took the focus off something too and put the end off, so a card he had answered
    // and was through with stood on in the next lists he opened (2026-12-26).
    const off = (e: Event) => { if (now && (!timer || isOf(cardOf(e.target), now.row))) later(); };
    // Reads that keep coming never put it off.
    look.current = () => { if (now && !timer) later(); };
    const unheard = onReleased((ids) => {
      const box = document.activeElement as HTMLTextAreaElement | null;
      if (now && ids.includes(now.row.id) && !(isOf(cardOf(box), now.row) && box!.value.trim())) letGo();
    });
    // His own send took the card away: in the same commit, or it is drawn back for a moment.
    const stays = subscribeLeft?.(() => { if (now && isLeft?.(now.row.id)) letGo(); });
    const heard = ['focusin', 'input', 'keydown'] as const;
    for (const t of heard) document.addEventListener(t, on, true);
    document.addEventListener('focusout', off, true);
    return () => {
      for (const t of heard) document.removeEventListener(t, on, true);
      document.removeEventListener('focusout', off, true);
      unheard();
      stays?.();
      // Another chat's list in this one's place starts with no card of the last one held.
      letGo();
    };
  }, [rootRef, isLeft, subscribeLeft]);
  return held;
}

/** The card above a chat he is replying on stays the one on show, though its news takes it out of `list` (`all`: every thread of the chat). `at`: its place there. */
export function useReplyOnShow(rootRef: RefObject<HTMLElement | null>, list: OrgThread[], all: readonly OrgThread[] | null, at: RefObject<number>, left: LeftMarks): OrgThread[] {
  const held = useReplyHeld(rootRef, all, left);
  const drawn = useRef<readonly OrgThread[] | null>(null);
  const out = useMemo(() => {
    if (!held.length) return list;
    const rows = replyRows(all as OrgThread[] | null, held, drawn.current);
    return withKeptOnShow(list.map((t) => rows?.find((r) => same(r, t)) ?? t), rows, { id: held[0]!.id, at: Math.max(0, at.current) });
  }, [list, all, held, at]);
  useLayoutEffect(() => { drawn.current = out; }, [out]);
  return out;
}
