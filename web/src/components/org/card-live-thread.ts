/**
 * The live reply as the stored card will hold it (threads_card_stream; 2026-12-10 review of the live
 * slot, M1 to M6). The card never predicts by hand what the stored answer will look like: it draws the
 * thread with the answer filed as the store files it, through the same functions (cardView, the
 * entries, the boxes, the Acknowledge rules) and the same components, so the hand-over draws the
 * same rows and only their words' source changes.
 *
 *   stored thread + live slice (writing, when it began, its end line: card-stream.ts useLiveFor)
 *         v
 *   liveThreadOf: the answer under his messages it answers (the unanswered tail: one reply to two
 *         |  messages is one exchange), else the node's own update (the description); its state and
 *         |  latest line as the end line gives them, the common end (answered, the line kept) while
 *         |  it is still written
 *         v
 *   the card's own model and rows; a text whose words are LIVE_WORDS reads the words itself
 *   (LiveWords: card-live-words.tsx), so a delta redraws that text only; a control of the answer not
 *   stored yet keeps its room, hidden and inert (LiveRoom), never sticky.
 *
 * What is decided by the end line is read from it once `writing` is false, so the store's write
 * changes nothing; what only the stored card knows (a decision's question and choices) comes with it.
 * Pure but for the memo hook.
 */
import { useMemo } from 'react';
import { HOLDING_STATES } from '../../../../src/lib/card-turn';
import { BARE_HOLD_MAX } from '@open-walnut/thread-view';
import { summaryAt } from '../../../../src/core/org/thread-reply-standing';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { LiveFor } from './card-stream';
import { answeredByLive } from './card-stream-model';
import { cutToWidth, LATEST_MAX, latestLine } from './thread-reply-card-model';

/** The words of an answer being written: a mark no stored text holds, read as "draw the live words here". */
export const LIVE_WORDS = '\u2063live\u2063';

/**
 * The mark as the card's rules read the words' length: holding words shorter than BARE_HOLD_MAX are
 * bare and have no Acknowledge (thread-answer-facts.ts answerForHim), so words longer than that get a
 * mark as long, and the live row keeps the room of the stored row's key (2026-12-10: a reply ending
 * at work grew 40 px at the hand-over). Pure.
 */
export const liveMark = (bare: boolean): string => (bare ? LIVE_WORDS : LIVE_WORDS.padEnd(BARE_HOLD_MAX, '\u2063'));

/** Whether a text the card draws is the live answer (its words are read from the stream). Pure. */
export const isLiveText = (text: string | undefined | null): boolean => !!text && text.includes(LIVE_WORDS);

/** The thread as the stored card will hold it, and whether the head keeps the room of a latest line still to come. */
export interface LiveThread { t: OrgThread; latestRoom: boolean }

/**
 * Thread `t` with the reply being written filed as the store files it (see the header). `live`: the
 * card's slice; `sid`: the session writing it. Pure.
 */
export function liveThreadOf(t: OrgThread, live: Pick<LiveFor, 'writing' | 'at' | 'line'> & { bare?: boolean }, sid?: string): LiveThread {
  const line = live.writing ? undefined : live.line;
  // Its time: when this page first drew the words, never before what the thread holds already (the
  // store writes the answer after all of it; a page's clock behind the server's would put it first).
  const at = afterAll(t, live.at);
  const his = answeredByLive(t, sid);
  // His messages after the one it answers still wait in the queue: the thread is still at work for them.
  const queuedAfter = !!his && t.messages.slice(his.n).some((m) => m.via !== 'letter' && !m.answer);
  // The common end while written: a result for him (unless more of his waits). A line that only moves
  // the state (working, waiting) files holding words.
  const state = (line?.state ?? (queuedAfter ? t.state : 'answered')) as OrgThread['state'];
  const held = HOLDING_STATES.has(state) && !(queuedAfter && !line);
  const words = liveMark(live.bare ?? true);
  const answer: NonNullable<OrgThreadMessage['answer']> = { text: words, at, part: true, ...(held ? { interim: true } : {}), ...(sid ? { sid } : {}) };
  const on = new Set<string>();
  if (his) {
    on.add(his.m.id);
    // His messages before it that nothing answered: the one reply covers them all (thread-view.ts exchangesOf).
    for (let i = his.n - 2; i >= 0; i--) {
      const m = t.messages[i]!;
      if (m.answer || m.via === 'letter') break;
      on.add(m.id);
    }
  }
  const next: OrgThread = { ...t, state, messages: on.size ? t.messages.map((m) => (on.has(m.id) ? { ...m, answer } : m)) : t.messages };
  // A result's words are the card's description too (the part, threads-model.ts updateThread); holding
  // words leave it, and so does an answer while more of his waits in the queue (the store files it
  // under his message, his next one still owed: thread-card-boxes.test.ts).
  const described = !held && !queuedAfter;
  if (described) {
    next.reply = words;
    next.replyIs = 'reply';
    next.replyAt = at;
    delete next.replyWhole; delete next.replyEarlier; delete next.replyKey;
  }
  // The head's latest line (thread-latest-write.ts): while written, the line it shows now stays (the
  // common end gives one), else its room is kept; the end line's own once it came.
  const shown = latestLine(t, t.reply ? { text: t.reply, ...(summaryAt(t) ? { at: summaryAt(t)! } : {}) } : null)?.from === 'latest';
  let latestRoom = false;
  if (live.writing) {
    if (shown && t.latest) next.latest_at = at;
    else { delete next.latest; delete next.latest_at; latestRoom = true; }
  } else if (line?.latest !== undefined) {
    const cut = line.latest.trim() ? cutToWidth(line.latest, LATEST_MAX) : '';
    if (cut) { next.latest = cut; next.latest_at = at; } else { delete next.latest; delete next.latest_at; }
  } else if (described || state !== t.state) {
    // New words, or a state moved, with no line of its own: the old line goes (setReply, latestFollowsState).
    delete next.latest; delete next.latest_at;
  }
  return { t: next, latestRoom };
}

/** `at`, or a moment after the newest time thread `t` holds (his messages, their answers, its description, its latest line). Pure. */
function afterAll(t: OrgThread, at: string): string {
  const times = [t.replyAt, t.latest_at, ...t.messages.flatMap((m) => [m.at, m.answer?.at])].filter((x): x is string => !!x);
  const newest = times.reduce((a, b) => (b > a ? b : a), '');
  if (!newest || at > newest) return at;
  const ms = Date.parse(newest);
  return Number.isFinite(ms) ? new Date(ms + 1).toISOString() : at;
}

/** The thread as its card draws it now: `t` itself when nothing is written for it. */
export function useLiveThread(t: OrgThread, live: LiveFor | null, sid: string | undefined): LiveThread {
  return useMemo(() => (live ? liveThreadOf(t, live, sid) : { t, latestRoom: false }), [t, live, sid]);
}
