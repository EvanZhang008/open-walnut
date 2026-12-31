/**
 * The saved rows of a chat whose card no fold takes (kept-cards.ts): a turn's newest card of each thread, and every older one
 * but those the server says are handled and copies of a later one. What is not known stays: the threads not read yet, a
 * thread that lives in another task, words no reply of it keeps. Known to be over with no word of the reply itself, so that
 * handled cards do not stay out for good: a thread no task holds any more (a closed one goes after a week), and a thread
 * served with no statuses (the experiment off, an older server), whose older cards fold.
 * A card that holds a Reply or a pick stays: only Acknowledge folds a card. A Reply also marks the card as read, so read
 * alone must not fold it under "Sent 1 message" with the reply's words on it when the chat is opened again.
 *
 * Nothing folds while in view. The page is drawn before the threads are read, never held for them, so a card they then say is
 * handled folds only out of view, the line being read staying where it is (reader-anchor.ts); a card in view, and one read
 * here, stays where it is until the chat is opened again.
 */
import { useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ServedStatus5 } from '@/components/org/conversation-status';
import type { SessionHistoryMessage } from '@/types/session';
import { hisWordsOn } from './chat-card-reply-model';
import { keepsReply, repliesOf } from './chat-card-stored-reply';
import { cardThreadsOf, filedOn, rowThreadsOf } from './chat-thread-card-model';
import { threadNow } from './hidden-card-lines-model';
import type { cardRowsOf } from './kept-cards';
import { useThreadsOf, type HostThread } from './reply-thread-line';
import { placeOf } from './thread-elsewhere';
import { refsStamp, subscribeThreadRefs, threadRefOf } from './thread-refs-store';

/** When a row was written, and when its turn's end filed it where it is the turn's last reply (ReplyThread.turnAt). */
export const rowTimes = (m: SessionHistoryMessage): { at?: string; turnAt?: string | undefined } => ({ ...(m.timestamp ? { at: m.timestamp } : {}), turnAt: rowThreadsOf(m).find((e) => e.turnAt)?.turnAt });

/** A reply's id without its part (`msg~2`), as the live stream names it. */
const replyIdOf = (m: SessionHistoryMessage | undefined) => m?.msgId?.split('~')[0];

type Cards = ReturnType<typeof cardRowsOf>;
/**
 * Of the older cards (cardRowsOf), the rows of those a fold takes: `copies` of a later card, one reply of the node, and those
 * already handled (`handled`). `away`: those whose thread this chat's list does not hold, with its id: gone, or another task's.
 * `read`: the threads were.
 */
export interface OlderFolded { read: boolean; copies: number[]; handled: number[]; away: Array<{ row: number; id: string }> }

/** Every reply row `m` said on `thread`, as `t` keeps them: a row folds only once all of them are over. */
const keptBy = (t: OrgThread, m: SessionHistoryMessage, thread: string) => {
  const { replies, beside, ...when } = filedOn(cardThreadsOf(m), t.id, thread);
  if ([...(replies ?? []), ...(beside ?? [])].some((id) => !keepsReply(t, [id]))) return [];
  return repliesOf(t, { at: m.timestamp ?? '', id: replyIdOf(m), streaming: false, ...when, ...(replies || beside ? { replies: [...(replies ?? []), ...(beside ?? [])] } : {}) }).map((x) => x.r);
};

/** What the threads say of the older cards (OlderFolded). Pure. */
export function olderFolded(older: Cards['older'], messages: readonly SessionHistoryMessage[], threads: readonly HostThread[] | null): OlderFolded {
  const copies: number[] = [], handled: number[] = [], away: OlderFolded['away'] = [];
  for (const c of older) {
    const m = messages[c.key];
    const at = threads && m ? threadNow(c.thread, threads, undefined, cardThreadsOf(m).map((e) => e.id)).thread : null;
    const t = at && !at.node && !at.away ? threads!.find((x) => x.id === at.id) as (OrgThread & ServedStatus5) | undefined : undefined;
    const kept = t && m ? keptBy(t, m, c.thread) : [], ids = new Set(kept.map((r) => r.id));
    // The same words again are a copy where the thread keeps one reply for both, or the later one's alone: two turns' are two replies.
    const copy = kept.length ? c.again.some((y) => keptBy(t!, messages[y.key]!, c.thread).some((r) => ids.has(r.id))) : c.oneTurn;
    const over = kept.length > 0 && kept.every((r) => t!.status5?.messages?.[r.id!] === 'acknowledged' && !(r.kind === 'ask' && r.acted?.how === 'choice') && !hisWordsOn(t!, r.id!, c.span.from, threads as readonly OrgThread[]));
    if (copy) copies.push(c.key);
    else if (over || (t && !t.status5)) handled.push(c.key);
    else if (at?.away) away.push({ row: c.key, id: at.id });
  }
  return { read: !!threads, copies, handled, away };
}

/** What this view of the chat knows of its cards, beside the threads. */
export interface CardView {
  /** The reply a row holds, by its id. */
  idOf: (row: number) => string | undefined;
  /** The replies whose card stays out of the fold until the chat is opened again, and those whose card was out as last drawn: both kept up here. */
  stay: Set<string>; out: Set<string>;
  /** Whether the row is in view, as the page stands. */
  inView: (row: number) => boolean;
  /** The row's turn goes on: its end opens and files its threads, so one not found is not one that is gone. */
  running: (row: number) => boolean;
  /** Whether no task holds this thread; undefined: the server has not said. */
  gone: (id: string) => boolean | undefined;
}

/** The rows whose card is out of every fold now. */
export function cardsOut(cards: Cards, folded: OlderFolded, v: CardView): ReadonlySet<number> {
  const copies = new Set(folded.copies), handled = new Set(folded.handled), unsaid = new Set<number>();
  for (const { row, id } of folded.away) if (!v.running(row)) { const gone = v.gone(id); if (gone) handled.add(row); else if (gone === undefined) unsaid.add(row); }
  /** One that was out and is in view stays out, from the moment the threads are read. */
  const stays = (row: number): boolean => {
    const id = v.idOf(row);
    if (!id) return false;
    if (!v.stay.has(id) && v.out.has(id) && v.inView(row)) v.stay.add(id);
    return v.stay.has(id);
  };
  for (const row of unsaid) stays(row);
  const rows = new Set([...cards.newest, ...cards.older.map((c) => c.key).filter((row) => !copies.has(row) && (!handled.has(row) || stays(row)))]);
  v.out.clear();
  for (const row of rows) { const id = v.idOf(row); if (id) { v.out.add(id); if (folded.read && !unsaid.has(row)) v.stay.add(id); } }
  return rows;
}

/** `chat`: the task whose threads they are. `stay`: CardView's, the live stream's own cards among them. `running`: the ids of the rows whose turn goes on, one a line (none: null). */
export function useCardRows(chat: string | undefined, cards: Cards, messages: readonly SessionHistoryMessage[], stay: Set<string>, box: RefObject<HTMLElement | null>, running: string | null): ReadonlySet<number> {
  const folded = useThreadsOf((threads) => olderFolded(cards.older, messages, threads), [cards, messages]);
  // A card out of the fold asks where its thread is itself (thread-elsewhere.ts): the answer is heard here.
  const away = useMemo(() => folded.away.map((a) => a.id), [folded]);
  const stamp = useSyncExternalStore(subscribeThreadRefs, () => (chat && away.length ? refsStamp(chat, away) : ''));
  const out = useRef(new Set<string>());
  return useMemo(() => {
    const going = new Set(running?.split('\n'));
    return cardsOut(cards, folded, {
      idOf: (row) => replyIdOf(messages[row]), stay, out: out.current,
      inView: (row) => sees(box.current, messages[row]?.msgId),
      running: (row) => going.has(messages[row]?.msgId ?? ''),
      gone: (id) => { const ref = chat ? threadRefOf(chat, id) : undefined; return ref && !!placeOf({ id, away: true }, chat, ref).gone; },
    });
  }, [cards, folded, messages, stay, box, running, chat, stamp]);
}

/** Whether any of the row of message `id` shows in `box`. */
function sees(box: HTMLElement | null, id: string | undefined): boolean {
  const row = id ? box?.querySelector(`[data-message-id="${CSS.escape(id)}"]`)?.getBoundingClientRect() : undefined;
  if (!box || !row?.height) return false;
  const view = box.getBoundingClientRect();
  return row.bottom > view.top && row.top < view.bottom;
}
