/**
 * Every card line a turn's end did not write is told to the session that wrote it, once
 * (2026-11-30, production: half the turn ends that wrote card lines had no Stop check of them
 * before the turn ended, and the lines refused there were only logged; the node believed them
 * written, and the user saw duplicate cards and results that never reached a card).
 *
 * reply-card.ts applyReplyCards hands every refusal here (tests/core/org/reply-card-told-guard.test.ts),
 * built by `refusal` with the Stop check's own key for the same thing. Each is logged, and told:
 *  - on its thread's row of the status question asked right after the turn (the first choice:
 *    sessions/status-thread-asked.ts noteRefusedRow, status-threads.ts threadQuestionBlock);
 *  - on the session's next message (sessions/status-riding.ts rideLine).
 * Both hold one item: it rides the next message from the turn's end on, and the question that lists
 * its thread takes it off (toldOnRows), so whichever comes first tells it and the other says nothing.
 * A thread the question does not list (closed, moved, waiting on him, left out), a session that is
 * not asked, or a question that is off: the next message tells it.
 *
 * The one wake of its own: a decision for him (`needs`, `returned`) refused after the turn's status
 * question went on without the write (`late`, sessions/status-thread-carded.ts queueCardWrite) is
 * sent to the session as ONE note now, in place of its riding item (2026-12-01, production: the
 * whole-card read answered after the question, the session waited idle on him, no next message
 * came, and the node believed it had asked him). Only to the task's delivery session, never to a
 * finished task or a session he stopped himself, at most once per session and thread in
 * LATE_GAP_MS; otherwise, or when the send fails, it rides as above.
 *
 * Said once per turn end: one refusal is told once for the turn end that refused it, and the same
 * mistake in a later turn's lines is told again (review 2026-11-30: what the Stop check sent back
 * counted as said, but its hook may have timed out at the CLI, so it never arrived, and nothing told
 * it for 24 hours). What the Stop check sends back marks nothing said. The texts are the Stop
 * check's (reply-card-stop.ts CARD_STOP_LINES), so one refusal reads the same wherever it is told;
 * a line that yields to the turn's own thread_update has its own (yieldedText). A state line whose
 * new words wrote nothing (`unwritten`, threads_line_words_current) is told once while its reason
 * stands: the node gives that line every turn, so it is told again only after a line wrote the
 * thread (unwrittenText). A line for a thread he closed himself (`standing`) is told once per thread
 * and session (SAID_MS): the thread never opens for a session, so a second tell says nothing new
 * (2026-12-11, thread-closed-by.ts). Kept in memory.
 */
import { log } from '../../logging/index.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { WORDS_ON_NO_CARD, type CardRead, type CardTag } from '../../lib/card-tag.js';
import { LATER_WORDS_ON_NO_CARD } from '../../lib/card-merge-line.js';
import { CardLineLacks, closeKey, needsKey, type CardLack } from './reply-card-decision.js';
import { THREAD_REPLY_MAX } from './threads-model.js';
import { TITLE_KEPT } from './thread-latest-write.js';
import { describeCall } from './thread-description-check.js';
import { cutToWidth, LATEST_MAX, latestFits, oneLineOf, widthUnits } from '../../lib/thread-latest.js';
import type { DoneKind } from './done-has-result.js';
import type { SaidRefusal } from './thread-requests-said.js';
import { LINE_TOLD, LINE_TOLD_ALWAYS, lineWordsCurrentNow, toldReason, type LineOutcome, type LineUnwrittenReason } from '../sessions/status-thread-line.js';

export type RefusalKind = 'unread' | 'opening' | 'unnamed' | 'gone' | 'merge' | 'under' | 'close' | 'needs' | 'returned' | 'waits' | 'yielded' | 'nothing' | 'unwritten' | 'thin' | 'asks' | 'cut' | 'titled' | 'latest' | 'newer' | 'turnunread' | 'said' | 'notapplied' | 'unchecked' | 'described';

/** A card line that was not written. */
export interface LineRefusal {
  kind: RefusalKind;
  /** The thread the line named, when it named one. */
  thread?: string;
  /** The Stop check's key for the same thing (reply-card-stop.ts `things`). */
  key: string;
  /** The store's or the reader's own reason (the log, and applyReplyCards' answer). */
  reason: string;
  lacks?: readonly CardLack[];
  /** A line for a closed thread that carried a result: that result is on no card now. */
  lostResult?: boolean;
  /** A Done check verdict that came after the Stop check (done-read.ts): what the card shows him. */
  done?: DoneKind;
  /** That late verdict took the line's words and state off the card again (done-turn-end.ts): it was not left as given. */
  undone?: true;
  /** A state line with new words that wrote nothing (sessions/status-thread-line.ts LINE_TOLD): why, and (store_refused) the store's words. */
  why?: LineUnwrittenReason;
  store?: { code: string; text: string };
  /** kept_result: how many characters the new words may take above the whole result. */
  room?: number;
  /** yielded with no earlier turn end known (reply-card-op.ts): the op may be older than this turn. */
  unbounded?: true;
  /** One of several refusals of one kind on one thread that each ride on their own (said: continues and replaces). */
  rideApart?: string;
  /** Its reason stands whatever the turn (a thread he closed himself): told once by its key, not once per turn end (saidKey). */
  standing?: true;
}

/** A line that was not written, and why (one line, for the session or the log). */
export interface CardRefusal { thread: string; reason: string }

/** What applyReplyCards answers for its refusals. Pure. */
export const refusalsAnswered = (rs: readonly LineRefusal[]): CardRefusal[] => rs.map((r) => ({ thread: r.thread ?? '', reason: r.reason }));

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const errorText = (err: unknown) => oneLine(err instanceof Error ? err.message : String(err));

/** The key prefix of a state line's unwritten words (refusal.unwritten). */
const UNWRITTEN = 'unwritten:';

/** Every refusal is built here, with the key the Stop check gives the same thing. Pure. */
export const refusal = {
  unread: (error: string, thread?: string): LineRefusal => ({ kind: 'unread', key: `unread:${error}`, reason: error, ...(thread ? { thread } : {}) }),
  /** An opening line or its pair went wrong (lib/card-pairs.ts): its words are on no card. Told as its reason, after the turn only. */
  opening: (error: string, thread?: string): LineRefusal => ({ kind: 'opening', key: `opening:${error}`, reason: error, ...(thread ? { thread } : {}) }),
  unnamed: (value: string): LineRefusal => ({ kind: 'unnamed', key: `unnamed:${value}`, reason: value }),
  /** `standing`: the thread is closed by him (thread-closed-by.ts closedByHim), so the line is told once, not every turn it comes again. */
  gone: (c: CardTag, why: string, closed: boolean, standing = false): LineRefusal => ({
    kind: 'gone', thread: c.thread, key: `gone:${c.thread}`, reason: why,
    ...(closed && (!!c.summary || c.state === 'answered' || c.state === 'done') ? { lostResult: true } : {}),
    ...(standing ? { standing: true as const } : {}),
  }),
  /** `words`: where the words above the refused merge line went (reply-card-merged.ts mergeWordsLand): on no card, or on `on`'s own line. */
  merge: (c: CardTag, err: unknown, words?: 'nowhere' | { on: string }): LineRefusal => ({ kind: 'merge', thread: c.thread, key: `merge:${c.thread}:${c.merge}`, reason: `${errorText(err)}${words === 'nowhere' ? `; the words above its merge line were filed on no card: give them on a line of ${c.thread} or ${c.merge}` : words ? `; the words above its merge line were filed as ${words.on}'s answer, not ${c.thread}'s` : ''}` }),
  /** `standing`: the thread it names is closed by him (thread-under.ts underHisClose): told once, not every turn the line comes again. */
  under: (c: CardTag, err: unknown, standing = false): LineRefusal => ({ kind: 'under', thread: c.thread, key: `under:${c.thread}:${c.under}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}) }),
  /** `standing`: as gone's (a thread he closed himself): told once, not every turn the line comes again. */
  close: (c: CardTag, err: unknown, standing = false): LineRefusal => ({ kind: 'close', thread: c.thread, key: `close:${closeKey(c)}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}) }),
  /** `standing`: as gone's (a thread he closed himself): told once, not every turn the line comes again. */
  needs: (c: CardTag, err: unknown, standing = false): LineRefusal => ({
    ...(err instanceof CardLineLacks
      ? { kind: 'returned' as const, thread: c.thread, key: `needs:${needsKey(c)}`, reason: errorText(err), lacks: err.lacks }
      : { kind: 'needs' as const, thread: c.thread, key: `needs:${needsKey(c)}`, reason: errorText(err) }),
    ...(standing ? { standing: true as const } : {}),
  }),
  waits: (thread: string): LineRefusal => ({ kind: 'waits', thread, key: `waits:${thread}`, reason: `${thread} waits on his decision: a state line does not end it` }),
  /** The turn's own thread_update wrote the thread, and the line says another state or summary (reply-card.ts cardLines). */
  yielded: (c: Pick<CardTag, 'thread'>, unbounded = false): LineRefusal => ({ kind: 'yielded', thread: c.thread, key: `yielded:${c.thread}`, reason: `${c.thread}: the thread_update ${unbounded ? 'it holds' : 'of this turn'} stands, its line was not written`, ...(unbounded ? { unbounded: true as const } : {}) }),
  /**
   * A line of a turn end read after a newer one (turn-end-late.ts): what was written on its thread
   * since that turn ended stands. `ask`: it was a decision line (state needs), which then was NOT put
   * to him: the session hears so, and that a decision that still stands goes in its next reply again
   * (review round 1 of Part A, S5). `what`: the kind of line (a merge, under or close line).
   */
  newer: (thread: string, opts: { ask?: string; what?: 'merge' | 'under' | 'close' } = {}): LineRefusal => ({ kind: 'newer', thread, key: `newer:${opts.ask !== undefined ? 'needs:' : opts.what ? `${opts.what}:` : ''}${thread}`, reason: opts.ask !== undefined
    ? `${thread}: a newer turn already wrote this thread, so this decision was NOT put to him. If it still stands, write its needs line again in your next reply, on ${thread}, asking: "${opts.ask}"`
    : `${thread}: a newer turn already wrote this thread, so this ${opts.what ? `${opts.what} ` : ''}line was not applied (its words are filed). Nothing to redo.` }),
  /** A turn end heard late whose messages could not all be read for sure (turn-lines-durable.ts): their lines, if any, may be unwritten. Told once, after the turn. */
  turnUnread: (endedAt: string): LineRefusal => ({ kind: 'turnunread', key: `turnunread:${endedAt}`, reason: `Walnut could not read all of your turn that ended at ${endedAt}: write any card line of it again in your next reply.` }),
  /** The turn end's write of the lines failed part way, or before it began (reply-card.ts applyReplyCards, card-lines-lost.ts): some or all were not written. Told once per turn end. */
  notApplied: (endedAt: string): LineRefusal => ({ kind: 'notapplied', key: `notapplied:${endedAt}`, reason: `Walnut failed while writing the card lines of your turn that ended at ${endedAt}, so some or all of them were not written: read each thread they named (thread_get) and write again, in your next reply, every line whose state or words are not there.` }),
  /** A turn end heard late (its host was away from Walnut when it ended) whose lines had no Stop check: written at its end, but nothing checked them before (reply-card.ts applyReplyCards). One riding line per session (its key holds no time), rewritten by the newest such end, so a host back with many ends rides one line. */
  unchecked: (endedAt: string): LineRefusal => ({ kind: 'unchecked', key: 'unchecked', reason: `Your turn that ended at ${endedAt} ended while your host was away from Walnut, so no check read its card lines before it ended: they were written when Walnut heard the turn, and any refused is named here. If a message of his that turn has no line of yours, give it one in your next reply.` }),
  /** The Done check read the line's card as holding nothing for him, after the Stop check's time (done-read.ts); the Stop check's key. */
  nothing: (thread: string, kind: DoneKind, summary: string, why = '', undone = false): LineRefusal => ({ kind: 'nothing', thread, key: `nothing:${thread}:${summary}`, reason: `${thread}: the Done check read its card as ${kind}${why ? ` (${why})` : ''}; ${undone ? 'its words and state were taken off the card again' : 'it was written as given'}`, done: kind, ...(undone ? { undone: true as const } : {}) }),
  /** A state line whose new words wrote nothing (threads_line_words_current; reply-card.ts writeCards). Told once while it stands. */
  unwritten: (thread: string, why: LineUnwrittenReason, store?: { code: string; text: string }, room?: number): LineRefusal => ({ kind: 'unwritten', thread, key: `${UNWRITTEN}${thread}:${why}`, reason: `${thread}: its line's words were not written (${why}${store ? `: ${store.code}` : ''})`, why, ...(store ? { store } : {}), ...(room !== undefined ? { room } : {}) }),
  /** Written, but read alone the card leaves something unsaid (card-full.ts, after the turn's end): `note` is what it is told. */
  thin: (thread: string, note: string): LineRefusal => ({ kind: 'thin', thread, key: `thin:${thread}:${note}`, reason: note }),
  /** Written as a result, yet its own words ask him something its work waits on (card-ask.ts, threads_ask_is_needs): its own ride, never the gap's. */
  asks: (thread: string, note: string): LineRefusal => ({ kind: 'asks', thread, key: `asks:${thread}:${note}`, reason: note }),
  /** A place a line named for its reply (continues, replaces) the server refused (threads_reply_said, thread-requests-said.ts): the line was written, its reply filed by the rule. */
  said: (r: SaidRefusal): LineRefusal => ({ kind: 'said', thread: r.thread, key: `said:${r.thread}:${r.what}:${r.code}`, reason: r.text, rideApart: r.what }),
  /** threads_explicit_open: written, but its thread has no description (thread-description-check.ts): told once while it has none. */
  described: (thread: string): LineRefusal => ({ kind: 'described', thread, key: `described:${thread}`, reason: `${thread}: your line was written; the thread has no description yet: ${describeCall(thread)}.`, standing: true }),
  /** A second subject for a thread whose subject was taken already (threads_reply_is_card, thread-latest-write.ts): not written. */
  titled: (thread: string): LineRefusal => ({ kind: 'titled', thread, key: `titled:${thread}`, reason: `${thread}: ${TITLE_KEPT}` }),
  /** A line's latest="..." over the card's cap (threads_reply_is_card): written cut, never held; told once after the turn. */
  latest: (thread: string, given: string): LineRefusal => ({
    kind: 'latest', thread, key: `latest:${thread}:${given}`,
    reason: `${thread}: its latest line is ${widthUnits(oneLineOf(given))} width units and his card shows ${LATEST_MAX} under the subject (a CJK character counts 2), so it was written cut: "${cutToWidth(given, LATEST_MAX)}". Keep latest="..." to one short line of what is newest; the rest belongs in the reply.`,
  }),
  /** Written, but a line's summary was over what a card holds and lost its end (card-full.ts lineSummaryMax). `name`: its thread, or a new thread's title. */
  /** `inReply` (threads_reply_is_card): the words were a card line's, whose card is the reply; a part's words or a summary's say where they go then. */
  cut: (name: string, length: number, max: number, thread?: string, inReply?: 'part' | 'summary' | 'turn'): LineRefusal => ({
    kind: 'cut', key: `cut:${thread ?? name}:${length}`, ...(thread ? { thread } : {}),
    reason: inReply === 'turn'
      ? `${name}: its words in this turn's messages are ${length.toLocaleString('en-US')} characters together and his card keeps ${max.toLocaleString('en-US')}: the newest are whole, the oldest lost their end. Say less in the reply, or point to a file by its path.`
      : `${name}: its ${inReply === 'part' ? 'part of the reply' : 'summary'} is ${length.toLocaleString('en-US')} characters and his card keeps the first ${max.toLocaleString('en-US')}; the rest was dropped. `
      + (inReply === 'part' ? 'Say less in the reply, or point to a file by its path.'
        : inReply === 'summary' ? 'Put its words in the reply above its line instead, or point to a file by its path.'
          : 'Write it within that with thread_update {"id":"...","reply":"..."}, longer detail in a file by its path.'),
  }),
};


/** What a state line whose new words wrote nothing is told, by why: what stands, and what to do instead. */
export function unwrittenText(thread: string, why: LineUnwrittenReason | undefined, store?: { code: string; text: string }, room?: number): string {
  if (why === 'picture_lost') return lostPictureText(thread);
  const head = `${thread}: the words of this card line were not written`;
  switch (why) {
    // The numbers make it followable: a whole over the card's size is clipped, cutting the result's tail.
    case 'kept_result': return room !== undefined && room < 1
      ? `${head}: the result he has not read fills its card by itself, with no room for words above it (0 characters). Write the whole card yourself with thread_update {"id":"${thread}","state":"answered","reply":"<your new words and what of the result still holds, within ${THREAD_REPLY_MAX.toLocaleString('en-US')} characters>"}.`
      : `${head}: its card holds a result he has not read, and your words with that whole result do not fit on it. Give its line again with words of at most ${room ?? 'a few hundred'} characters: Walnut keeps the result under them itself, whole and unshortened.`;
    case 'acked': return `${head}: he acknowledged its result. A done line closes it; real news for him goes on with thread_update {"id":"${thread}","state":"answered","reply":"..."}.`;
    case 'words_dropped': return `${head}: they only point elsewhere or say his own words back. Say where it stands in the summary itself, readable alone by someone who never saw this chat.`;
    case 'waits_on_him': return `${head}: it waits on his decision, and its card changes only with a needs line (its decision, reworded).`;
    case 'nothing_to_read': return `${head}: it gave no words of its own (none, or only words that point elsewhere or say the work goes on), and its card holds nothing for him to read (no summary, no answer under a message of his), so it was not marked answered and keeps its state. Give the line again with what he should read, readable on its own.`;
    case 'answer_in_reply': return `${thread}: this status line did not mark it answered: his newest message there still waits, and no part of your reply answered it. The answer goes in your chat reply, above this thread's card line.`;
    // A reopen or a needs a line never makes: giving the line again would be dropped the same way.
    case 'store_refused': return store?.code === 'hands_to_user'
      ? `${head}: a card line neither opens a closed thread again nor hands one to him, so its card stands as it was. A closed thread opens again by his own words on it, or by thread_update {"id":"${thread}","reopen":true} where Walnut allows it; a decision for him is a needs line.`
      : `${head}: Walnut refused the write${store ? ` (${oneLine(store.text).replace(/[.\s]+$/, '')})` : ''}. Its card says what it said before; give its line again with that fixed, or say it with thread_update {"id":"${thread}",...}.`;
    default: return `${head}${why ? ` (${why})` : ''}.`;
  }
}

/** A line moved its card's state with words that do not fit above the node's own picture (sessions/status-thread-line.ts picture_lost). */
export const lostPictureText = (thread: string): string =>
  `${thread}: its line's state and words were written, but they did not fit above the fuller summary your thread_update had written there, so that summary is no longer on the card. To keep what of it still holds, write the whole card again with thread_update {"id":"${thread}","reply":"<your new words and what of that summary still holds, within ${THREAD_REPLY_MAX.toLocaleString('en-US')} characters>"}.`;

/** After the Stop line of a late Done verdict other than `handed`: the card stands as given, and the node's next line is its word. */
export const DONE_LATE_TAIL = 'It was written as you gave it (the check answered after your turn could be sent back); your next line for it is taken as written.';
/**
 * The same, for a late `handed` that took the line off the card again (done-turn-end.ts): the card holds
 * what it held before, and the verdict always wins (the task owner, 2026-12-12): the same line again is
 * held and told no second time (done-read.ts toldAtStop), so only the result itself fills the card.
 */
export const DONE_UNDONE_TAIL = 'It was written, then taken off again when the check answered after your turn: the card holds what it held before that line. The same line again is not written either; give the result itself, as above, and the card takes it.';
/** A late `handed` whose line's write could no longer be taken off (the card moved on, or the line closed it): it stays, and the same line again is still held. */
export const DONE_HANDED_LATE_TAIL = 'It stays as written: the check answered after your turn could be sent back, when that line\'s write could no longer be taken off. The same line again is not written; give the result itself, as above, and the card takes it.';

/** A line that yielded to the turn's own thread_update: what stands, and where a newer word goes. */
export const yieldedText = (thread: string): string =>
  `${thread}: your thread_update of this turn stands, so this card line (its state and summary) was not written. A newer word for it goes in with thread_update {"id":"${thread}","reply":"...","state":"..."}.`;

/** The same, when no earlier turn end was known (reply-card-op.ts): the op may be from any turn. */
export const yieldedUnboundedText = (thread: string): string =>
  `${thread}: the summary your thread_update wrote on it stands, so this card line (its state and summary) was not written. To change it, write it with thread_update {"id":"${thread}","reply":"...","state":"..."}.`;

/** The thread a reader's error names, if any. */
export const threadIn = (error: string): string | undefined => /\bth-[0-9a-f]{6,32}\b/.exec(error)?.[0];

/**
 * What a turn's reads tell (reply-card.ts applyReplyCards): the last message's lines that could not be read and its
 * placeholders where a thread id belongs, as the Stop check reads them; and an earlier message's line whose words went
 * on no card (WORDS_ON_NO_CARD; a later plain line's, LATER_WORDS_ON_NO_CARD), which no check reads there (review
 * answer-once r2, M1), each once. Pure.
 */
export function readRefusals(reads: readonly Pick<CardRead, 'errors' | 'unread' | 'unnamed'>[]): LineRefusal[] {
  const last = reads[reads.length - 1];
  if (!last) return [];
  const of = (r: Pick<CardRead, 'unread'>, e: string): LineRefusal => refusal.unread(e, r.unread.find((u) => u.error === e)?.thread ?? threadIn(e));
  const lost = reads.slice(0, -1).flatMap((r) => r.errors.filter((e) => (e.endsWith(WORDS_ON_NO_CARD) || e.endsWith(LATER_WORDS_ON_NO_CARD)) && !last.errors.includes(e)).map((e) => of(r, e)));
  return [...last.errors.map((e) => of(last, e)), ...[...new Set(last.unnamed)].map(refusal.unnamed), ...lost.filter((x, i) => lost.findIndex((y) => y.key === x.key) === i)];
}

/** What a line for a closed thread carried is on no card now (three such results were lost in one day). */
export const lostResultText = (thread: string): string =>
  `The result it carried is on no card: a new ask about that subject is a new thread; when the same matter goes on, reopen it with thread_update {"id":"${thread}","reopen":true} and give its line again.`;

/**
 * The refusals for a turn's state lines whose new words wrote nothing (sessions/status-thread-line.ts
 * LINE_TOLD), with threads_line_words_current on; with it off only the ones told whatever it says
 * (LINE_TOLD_ALWAYS: a line refused for leaving its card with nothing to read, review r1 of
 * 2026-12-11), the rest only logged. Pure but for the switch.
 */
export function unwrittenRefusals(outcomes: readonly LineOutcome[]): LineRefusal[] {
  const told = lineWordsCurrentNow() ? LINE_TOLD : LINE_TOLD_ALWAYS;
  // A write whose words did not fit is told by its words (toldReason: kept_result, with the room).
  return outcomes.flatMap((o) => { const why = toldReason(o); return o.news && why !== 'written' && told.has(why) ? [refusal.unwritten(o.id, why, o.store, o.room)] : []; });
}

/** A line's own latest="..." over the cap, told once after the turn (a summary standing in as the latest line is cut, never told). Pure. */
export function latestOver(c: Pick<CardTag, 'thread' | 'latest'>): LineRefusal[] {
  return c.latest && !latestFits(c.latest) ? [refusal.latest(c.thread, c.latest)] : [];
}

/** The words told for a refusal: the Stop check's own text for it. */
export async function refusalText(r: LineRefusal): Promise<string> {
  const { CARD_STOP_LINES: L } = await import('./reply-card-stop.js');
  const t = r.thread ?? '';
  switch (r.kind) {
    case 'unread': return L.unread(r.reason);
    case 'unnamed': return L.unnamed(r.reason);
    case 'gone': return r.lostResult ? `${L.gone(r.reason)} ${lostResultText(t)}` : L.gone(r.reason);
    case 'merge': return L.merge(t, r.reason);
    case 'under': return L.under(t, r.reason);
    case 'close': return L.close(t, r.reason);
    case 'needs': return L.needs(t, r.reason);
    case 'returned': return L.returned(t, r.lacks ?? []);
    case 'waits': return L.waits(t);
    case 'yielded': return r.unbounded ? yieldedUnboundedText(t) : yieldedText(t);
    case 'nothing': return `${L.nothing(t, r.done ?? 'unsure')} ${r.undone ? DONE_UNDONE_TAIL : r.done === 'handed' ? DONE_HANDED_LATE_TAIL : DONE_LATE_TAIL}`;
    case 'unwritten': return unwrittenText(t, r.why, r.store, r.room);
    case 'opening':
    case 'thin':
    case 'asks':
    case 'cut':
    case 'titled':
    case 'latest':
    case 'newer':
    case 'said':
    case 'notapplied':
    case 'unchecked':
    case 'described':
    case 'turnunread': return r.reason;
  }
}

/** Per session, what it was told about its card lines here, by refusal and turn end, and when. */
const said = new Map<string, Map<string, number>>();
const SAID_MS = 24 * 3_600_000;
const SAID_SIDS_MAX = 500;
const SAID_KEYS_MAX = 200;

/** These things were told to `sid` (keys of `saidKey`). */
function noteSaid(sid: string, keys: Iterable<string>, now = Date.now()): void {
  const cur = said.get(sid) ?? new Map<string, number>();
  for (const k of keys) { cur.delete(k); cur.set(k, now); }
  while (cur.size > SAID_KEYS_MAX) cur.delete(cur.keys().next().value!);
  said.delete(sid);
  if (cur.size) said.set(sid, cur);
  if (said.size > SAID_SIDS_MAX) said.delete(said.keys().next().value!);
}

function saidBefore(sid: string, key: string, now: number): boolean {
  const at = said.get(sid)?.get(key);
  return at !== undefined && now - at <= SAID_MS;
}

/**
 * One refusal at one turn end. A state line's unwritten words are told once while the reason stands
 * (threads_line_words_current: the same line comes every turn, and its card is unchanged): by its
 * thread and reason alone, until a line writes that thread (forgetStanding).
 */
const saidKey = (r: LineRefusal, turnEnd: string) => (r.kind === 'unwritten' || r.standing ? r.key : `${r.key}@${turnEnd}`);

/** The threads a turn's lines wrote: what was told of their unwritten words, or of their close (`standing`), stands no more. */
function forgetStanding(sid: string, threads: readonly string[]): void {
  const cur = said.get(sid);
  if (!cur) return;
  for (const k of [...cur.keys()]) if ((k.startsWith(UNWRITTEN) && threads.some((id) => k.startsWith(`${UNWRITTEN}${id}:`))) || threads.some((id) => k === `gone:${id}`)) cur.delete(k);
}

/** The riding item of one thread and reason (and part, for a kind whose refusals of one line ride apart). */
const rideKey = (r: LineRefusal) => `card-line:${r.thread ?? r.key}:${r.kind}${r.rideApart ? `:${r.rideApart}` : ''}`;

/**
 * Tell `sessionId` every refusal of its turn's end, once (see the header): logs each with how it was
 * told. `turnEnd`: when that turn ended (the same end announced again tells nothing new). `written`:
 * the threads the turn's lines wrote, whose earlier refusals still riding are dropped first. `late`:
 * whether the turn's status question went on before this write ended (see the header), asked once
 * the rows are noted, so a question that goes on from then lists them itself. Answers the refusals
 * with `told` set where they were told now. `via`: the lines were the status answer's, not a reply's
 * card lines (sessions/status-threads.ts), which their riding words then name. Never throws.
 */
export async function tellRefusals(input: { taskId: string; sessionId: string; refusals: readonly LineRefusal[]; turnEnd: string; written?: readonly string[]; late?: () => boolean; now?: number; via?: 'status answer' }): Promise<Array<LineRefusal & { told?: boolean }>> {
  const { taskId, sessionId, turnEnd } = input;
  const now = input.now ?? Date.now();
  const out: Array<LineRefusal & { told?: boolean }> = [];
  const seen = new Set<string>();
  for (const r of input.refusals) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    out.push({ ...r });
  }
  try {
    const { rideLine } = await import('../sessions/status-riding.js');
    const { forgetRefusedRows, noteRefusedRow } = await import('../sessions/status-thread-asked.js');
    // A thread this turn wrote a line for: what an earlier turn's refusal of it still says is no news.
    // The status answer's writes end only what was told of its own unwritten words: a reply's refusal still riding is the reply's to end.
    if (input.written?.length) { if (!input.via) forgetRefusedRows(taskId, sessionId, input.written); forgetStanding(sessionId, input.written); }
    if (!out.length) return out;
    const decisions: LateItem[] = [];
    for (const r of out) {
      if (saidBefore(sessionId, saidKey(r, turnEnd), now)) continue;
      const text = await refusalText(r);
      const ride = rideKey(r);
      if (!rideLine(sessionId, ride, rideText(text, input.via), now)) continue;
      // A thread the question lists says it on its row instead (a closed or moved one is never listed).
      if (r.thread && r.kind !== 'gone' && r.kind !== 'unnamed') noteRefusedRow(taskId, r.thread, sessionId, { ride, text }, now);
      r.told = true;
      if (r.thread && (r.kind === 'needs' || r.kind === 'returned')) decisions.push({ thread: r.thread, text, ride });
    }
    noteSaid(sessionId, out.filter((r) => r.told).map((r) => saidKey(r, turnEnd)), now);
    if (decisions.length && input.late?.()) await tellLateNow(taskId, sessionId, decisions, now);
  } catch (err) {
    log.task.warn('reply card lines: refused lines not told', { taskId, sessionId, error: errorText(err) });
  }
  log.task.info('reply card lines: refused', { taskId, sessionId, ...(input.via ? { via: input.via } : {}), refused: out.map((r) => ({ thread: r.thread, kind: r.kind, reason: r.reason, told: r.told ? 'now' : 'before' })) });
  return out;
}

/** A decision refused late: its thread, the words told for it, and its riding item. */
interface LateItem { thread: string; text: string; ride: string }

/** The riding line of a refusal. */
const rideText = (text: string, via?: 'status answer'): string => `- On the ${via === 'status answer' ? 'thread lines of your last status answer' : 'card lines of your last reply'}: ${text}`;

/** Per session and thread, when a late decision refusal was last sent as a note of its own. */
const lateSent = new Map<string, number>();
export const LATE_GAP_MS = 10 * 60_000;
const LATE_MAX = 500;

/** The note for decisions refused late: Walnut's notification, each refusal's own words once. Pure. */
export function lateRefusalMessage(texts: readonly string[]): string {
  const one = texts.length === 1;
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: threads', outcome: 'card-line-late', note: `${one ? 'a decision line' : 'decision lines'} of your last reply not written` },
    body: [
      `${one ? 'A decision line' : `${texts.length} decision lines`} of your last reply ${one ? 'was' : 'were'} not written. The check answered after that turn's status question, so this is the first time you hear it. He does not see ${one ? 'the decision' : 'these decisions'} until a line for ${one ? 'it' : 'each'} is written:`,
      ...texts.map((t) => `- ${t}`),
    ].join('\n'),
  });
}

/**
 * Send the session one note now for these decisions (see the header), in place of their riding
 * items, so each is said once. Anything that fails leaves them riding, logged. Never throws.
 */
async function tellLateNow(taskId: string, sessionId: string, items: readonly LateItem[], now: number): Promise<void> {
  const key = (i: LateItem) => `${sessionId}:${i.thread}`;
  const due = items.filter((i) => { const at = lateSent.get(key(i)); return at === undefined || now - at > LATE_GAP_MS; });
  if (!due.length) return;
  const { rideLine, unrideLine } = await import('../sessions/status-riding.js');
  let told: LateItem[] = [];
  try {
    const [{ getTask }, { getSessionsForTask }, { pickDeliverySession }, { personStopped, sendThreadNote }] = await Promise.all([
      import('../task-manager.js'), import('../session-tracker.js'), import('../routines/session-target.js'), import('./thread-recheck.js'),
    ]);
    if ((await getTask(taskId).catch(() => null))?.phase === 'COMPLETE') return;
    const target = pickDeliverySession(await getSessionsForTask(taskId));
    if (!target || target.claudeSessionId !== sessionId || personStopped(target)) return;
    // The note says them, so their riding items come off: they would say them again in front of it.
    // One that rides no more was told meanwhile (a question's row took it, a message carried it).
    told = due.filter((i) => unrideLine(sessionId, i.ride));
    if (!told.length) return;
    // `afterTurn`: a turn that runs is never interrupted; an idle session starts one now.
    await sendThreadNote(sessionId, lateRefusalMessage(told.map((i) => i.text)), taskId, { afterTurn: true });
    for (const i of told) { lateSent.delete(key(i)); lateSent.set(key(i), now); }
    while (lateSent.size > LATE_MAX) lateSent.delete(lateSent.keys().next().value!);
    log.task.info('reply card lines: a decision line refused late, its node is told now', { taskId, sessionId, threads: told.map((i) => i.thread) });
  } catch (err) {
    for (const i of told) rideLine(sessionId, i.ride, rideText(i.text), now);
    log.task.warn('reply card lines: the note of a decision line refused late was not sent, it rides', { taskId, sessionId, error: errorText(err) });
  }
}

/** Tests only. */
export function resetToldRefusals(): void {
  said.clear();
  lateSent.clear();
}

/**
 * A turn end's queued write (reply-card.ts turnEndedWith), told when it throws outside applyReplyCards,
 * which tells its own: the queue keeps going whatever a write does (status-thread-carded.ts heldAtMost),
 * so a throw there was a turn's lines dropped with a log row alone (2026-12-19, Walnut VP on the user's
 * 12-08 question, "will it show error to ai if failed?"). `cards`: the task asks card lines. Never throws.
 */
export async function linesLostTold(at: { taskId: string; sessionId: string; endedAt: string; cards: boolean }, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (err) {
    log.task.warn('reply card lines: the turn end write threw', { taskId: at.taskId, sessionId: at.sessionId, error: err instanceof Error ? err.message : String(err) });
    if (at.cards) await tellRefusals({ taskId: at.taskId, sessionId: at.sessionId, refusals: [refusal.notApplied(at.endedAt)], turnEnd: at.endedAt }).catch(() => []);
  }
}
