/**
 * What a card's description is with threads_reply_is_card on (thread-view.ts cardView, its `reply`
 * option; the web and the phone say whether the switch is on): the reply is the card, so the
 * description is the newer of the node's stored description (`reply`, the reply's part a card line
 * wrote, or an older summary) and its newest answer under a message of his, shown whole. A reply
 * with no card line at all is that answer. The answer that IS the description (the same words, or
 * the reply a part of which the description is) is not listed again among the answers he has not
 * read: one reply, shown once. Off: cardView reads as before. Pure.
 */
import type { ThreadExchange, ViewMessage, ViewThread } from './thread-view.js';
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js';
import { summaryAt } from './thread-reply-standing.js';
import type { ReportSaid } from './thread-reply-fields.js';

/** The experiments threads_reply_is_card is in force only with: the card line it is read from, and one matter, one card. */
export const REPLY_IS_CARD_NEEDS = ['threads_reply_tag', 'threads_one_matter'] as const;
type ReplyIsCardId = 'threads_reply_is_card' | typeof REPLY_IS_CARD_NEEDS[number];

/** threads_reply_is_card is in force: it is on, and so is each experiment it needs. The server's switch (reply-is-card-switch.ts) asks this. Pure. */
export function replyIsCardWith(on: (id: ReplyIsCardId) => boolean): boolean {
  return on('threads_reply_is_card') && REPLY_IS_CARD_NEEDS.every((id) => on(id));
}

/** The same from the config's experiment flags (the web: useExperimentalFlags()). Pure. */
export function replyIsCardIn(flags: ExperimentalFlags | undefined): boolean {
  return replyIsCardWith((id) => experimentalEnabled(flags, id));
}

/**
 * threads_card_stream is in force: it is on and threads_reply_is_card is in force (each thread's
 * words open with an opening line, read by pairs; a reply that holds one is never filed whole). The
 * one rule the server's switch (card-stream-switch.ts), the prompt rule and the web ask. Pure.
 */
export function cardStreamWith(on: (id: ReplyIsCardId | 'threads_card_stream') => boolean): boolean {
  return on('threads_card_stream') && replyIsCardWith(on);
}

/** The same from the config's experiment flags (the web: useExperimentalFlags()). Pure. */
export function cardStreamIn(flags: ExperimentalFlags | undefined): boolean {
  return cardStreamWith((id) => experimentalEnabled(flags, id));
}

/** How one card's description reads with the switch on. */
export interface ReplyDescription<M extends ViewMessage = ViewMessage> {
  /** The words, whole. */
  text: string;
  /** Read from an answer under his message (no newer description is stored), or the node's words the stored one is: which exchange. */
  exchange?: ThreadExchange<M>;
  /** When its words were written: the answer's time, or the stored description's (summaryAt). */
  at?: string;
  /** The words are the stored description (with `exchange`: the answer or the first post it is, summaryHost). */
  stored?: true;
}

/** Words with every run of white space as one space: how a description and an answer are compared (the one copy). */
export const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Words this long or longer, a part of a longer note, are the same words; a short "Done." there may be another's. */
const PART_MIN = 40;

/**
 * `note` without each run of its paragraphs that is one of `said`, whole; '' when nothing else is in it.
 * Only the very same words go: a longer or changed text stays. Pure.
 */
export function unsaidOf(note: string, said: ReadonlyArray<string | undefined>): string {
  const cut = (s: string): string[] => s.split(/\n[^\S\n]*\n/).map((p) => p.trim()).filter(Boolean);
  let left = cut(note);
  for (const s of said) {
    const own = cut(s ?? '');
    if (!own.length || (own.length !== left.length && flat(s!).length < PART_MIN)) continue;
    const at = left.findIndex((_, i) => i + own.length <= left.length && own.every((p, k) => flat(left[i + k]!) === flat(p)));
    if (at >= 0) left = [...left.slice(0, at), ...left.slice(at + own.length)];
  }
  return left.length === cut(note).length ? note : left.join('\n\n');
}

/** The label of the earlier note a card keeps under newer words (thread-one-matter.ts withEarlier, the reply's own: cardView). */
export const EARLIER_LABEL = { en: '**Earlier on this card:**', zh: '**\u8fd9\u5f20\u5361\u4e4b\u524d\uff1a**' } as const;
/** The label in the card's own language. Pure. */
export const earlierHeadFor = (main: string, before: string): string => (/[\u4e00-\u9fff]/.test(`${main}${before}`) ? EARLIER_LABEL.zh : EARLIER_LABEL.en);
const escaped = (s: string): string => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
/** An earlier note's head (EARLIER_LABEL) with the blank line above it and the white space after it, a space as Walnut writes it or a line break as a node may: built from the label, so the readers cannot drift from the writer. */
const EARLIER_HEAD = `\\n\\n(?:${Object.values(EARLIER_LABEL).map(escaped).join('|')})(?:\\s+|$)`;
/** The note an earlier write left at a summary's end, either language, to the end (the one pattern: thread-one-matter.ts reads it too). */
export const EARLIER_NOTE = new RegExp(`${EARLIER_HEAD}[\\s\\S]*$`);
/** Every earlier note's head in a summary (a note may hold an older one). */
export const EARLIER_HEADS = new RegExp(EARLIER_HEAD, 'g');
/** The earlier notes at a summary's end, each whole and without its head, the newest first: a note is one message, its paragraphs together. Pure. */
export const notesIn = (summary: string): string[] => (EARLIER_NOTE.exec(summary)?.[0].split(EARLIER_HEADS) ?? []).map((x) => x.trim()).filter(Boolean);
/**
 * A summary as its own words and the earlier note written into its end (a card written by the
 * older writers keeps the note inside `reply`): `note` its words, the heads taken off; none when it
 * holds no note. `was`: the words the card held before a write (thread-one-matter.ts cardWordsOf).
 * Walnut writes the note only from those words (withEarlier cuts them, older builds' merges and status
 * lines kept them whole), so a note whose words were not on the card is a node's own text under a head
 * it typed, and stays in `head` (the card-full read, card-full.ts answeredFace). Pure.
 */
export function splitEarlier(summary: string, was?: string): { head: string; note?: string } {
  const m = EARLIER_NOTE.exec(summary);
  if (!m) return { head: summary.trim() };
  const note = m[0].replace(EARLIER_HEADS, '\n\n').trim();
  if (was !== undefined && note && !flat(was).includes(flat(note).replace(/\u2026$/, '').trimEnd())) return { head: summary.trim() };
  return { head: summary.slice(0, m.index).trim(), ...(note ? { note } : {}) };
}

/**
 * A short digest of `reply` (FNV-1a over its UTF-16 units, 8 hex digits). The whole and the earlier
 * note are kept with the digest of the `reply` they were written beside (`replyKey`): a `reply`
 * written since by any other way (an older version's writer, a rollback, a writer that went round
 * the store's) no longer matches, and they read as absent (review round 1, M3). Pure.
 */
export function replyKeyOf(reply: string | undefined): string {
  let h = 0x811c9dc5;
  const s = reply ?? '';
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Some words of the node there (an answer, or its first post) were written with the summary (within
 * HOST_MS of its time): only then can it have a host (summaryHost), so a reader asks this before it
 * builds the exchanges (review round 1 of 2026-12-06, M6: the list read). Pure.
 */
export function mayHaveHost(t: Described & HostTimes & { messages: ReadonlyArray<{ answer?: { at: string } }>; opener?: { at: string } }): boolean {
  const at = t.reply?.trim() ? summaryAt({ reply: t.reply, replyAt: t.replyAt, updatedAt: t.updatedAt ?? '', by: t.by }) : undefined;
  if (!at) return false;
  const when = Date.parse(at);
  const near = (w: string) => Math.abs(Date.parse(w) - when) <= HOST_MS;
  return (!!t.opener && near(t.opener.at)) || t.messages.some((m) => !!m.answer && near(m.answer.at));
}

/** The summary's own times, for whether an answer was written with it (summaryHost). */
interface HostTimes { replyAt?: string; updatedAt?: string; by?: string }
/** How far apart a summary and the answer it is may be written (one reply filed twice: 0 s on his data). */
export const HOST_MS = 60_000;

/** What a thread keeps beside its `reply` (threads-model.ts OrgThread): read only here. */
export interface Described { reply?: string; replyWhole?: string; replyEarlier?: string; replyKey?: string; seenNote?: string; replyJoined?: { key: string; at: string }; reportSaid?: ReportSaid }
/** The whole and the note were written beside the `reply` it holds now. Pure. */
const besideReply = (t: Described): boolean => !!t.replyKey && t.replyKey === replyKeyOf(t.reply);
/** It holds a whole or a note written beside another `reply`: the next write drops them. Pure. */
export const asideStale = (t: Described): boolean => (t.replyWhole !== undefined || t.replyEarlier !== undefined || t.replyKey !== undefined) && !besideReply(t);

/**
 * A card's description whole: the reply's part kept whole (`replyWhole`, threads_reply_is_card) when
 * it is longer than `reply` holds and was written beside this `reply`, else `reply`. `reply` stays
 * what every other reader knows (at most THREAD_REPLY_MAX); only the readers that need the reply
 * itself ask here (tests/core/org/reply-whole-readers-guard.test.ts). Pure.
 */
export function descriptionOf(t: Described): string | undefined {
  return t.replyWhole !== undefined && besideReply(t) ? t.replyWhole : t.reply;
}

/** What the task's report put on `t` (report-said.ts), while its description is still the one made with it: an older version's write, or a merge, leaves another. Pure. */
export const reportSaidOn = (t: Described): ReportSaid | undefined => (t.reportSaid && t.reportSaid.key === replyKeyOf(descriptionOf(t)) ? t.reportSaid : undefined);

/** The card's own words: its description without the report's part. Pure. */
export const ownWordsOf = (t: Described): string => reportSaidOn(t)?.own ?? descriptionOf(t)?.trim() ?? '';

/** The earlier note a part keeps (`replyEarlier`, reply-earlier.ts), when written beside this `reply`. Pure. */
export function earlierNoteOf(t: Described): string | undefined {
  return t.replyEarlier?.trim() && besideReply(t) ? t.replyEarlier.trim() : undefined;
}

/**
 * The summary as its own words and the earlier note a write carried into its end. Where the thread
 * keeps the note beside it (`replyEarlier`), only that note: a label in the summary whose words are
 * not it is one the node quoted in its own words, and stays its words (review round 1 of 2026-12-06,
 * F1: splitEarlier's `was` guard, from what the thread keeps). With none beside it nothing tells a
 * quote from a status line's whole note (its paragraphs kept: 8 open cards on his
 * data), so it is split as every reader splits it. Pure.
 */
export function carriedNote(t: Described): { head: string; note?: string } {
  const split = splitEarlier(t.reply ?? '');
  if (!split.note) return split;
  const kept = earlierNoteOf(t);
  const cut = flat(split.note).replace(/\u2026$/, '').trimEnd();
  const writers = !kept || flat(kept).startsWith(cut) || cut.startsWith(flat(kept));
  return writers ? split : { head: (t.reply ?? '').trim() };
}

/** `t` without the earlier note its summary carries, when `words` are that summary's own words; null when there is none, or they are other words. Pure. */
export function withoutCarriedNote<T extends Described>(t: T, words: string): T | null {
  const { head, note } = carriedNote(t);
  if (!note || !head || descriptionOf(t) !== t.reply || head !== words.trim()) return null;
  const out: T = { ...t, reply: head };
  delete out.replyEarlier;
  delete out.replyKey;
  return out;
}

/**
 * `t` with `head` as its summary. A merge's marks (the note holds only words he had read, thread-view.ts
 * summaryReadText; when it brought the summary) name the stored `reply`: they go on, rebased onto the
 * summary sent; a stale one goes no further. Pure.
 */
function rebased<T extends Described>(t: T, head: string): T {
  const [out, stored] = [{ ...t, reply: head }, replyKeyOf(t.reply)];
  if (t.seenNote === stored) out.seenNote = replyKeyOf(head); else delete out.seenNote;
  if (t.replyJoined?.key === stored) out.replyJoined = { ...t.replyJoined, key: replyKeyOf(head) }; else delete out.replyJoined;
  return out;
}

/**
 * `t` described by `text` (`head`: what its `reply` holds of it), at no new time: the note kept beside its summary and a
 * merge's marks stay tied to it. Pure.
 */
export function redescribed<T extends Described>(t: T, text: string, head: string): T {
  const note = earlierNoteOf(t), { replyWhole: _w, replyEarlier: _e, replyKey: _k, ...rest } = rebased(t, head);
  return { ...rest, ...(text !== head ? { replyWhole: text } : {}), ...(note ? { replyEarlier: note } : {}), ...(text !== head || note ? { replyKey: replyKeyOf(head) } : {}) } as T;
}

/** The note under the summary holds only words he had read before a merge put it there (OrgThread.seenNote). Pure. */
export const noteSeen = (t: Described): boolean => !!t.seenNote && t.seenNote === replyKeyOf(t.reply);

/**
 * A thread as a client draws it (2026-12-05, one reply is one thing, point 7): the summary without the
 * earlier note a write carried into its end, and that note in its own field, `replyEarlier`, tied to
 * the summary sent (`replyKey`), so a client never draws it inside the summary and never compares it
 * with an answer. The stored thread keeps writing the note into `reply` (it is the only copy of the
 * result it replaced: on his data, 110 open cards, none of them said anywhere else on the card), so an
 * older version reads its own data unchanged; only what the clients are sent changes. A whole kept
 * beside the stored `reply` stays beside the one sent. A summary that is a note alone (no words above
 * the head) is sent as stored. Pure.
 */
export function drawnSummary<T extends Described>(t: T): T {
  if (!t.reply) return t;
  // A summary longer than `reply` holds, with its note written into its end: the note is whole in the whole alone.
  const long = t.replyWhole !== undefined && besideReply(t) && !earlierNoteOf(t) ? splitEarlier(t.replyWhole) : undefined;
  const { head, note } = carriedNote(t);
  if (long?.note && long.head) {
    const drawn = head && note ? head : t.reply;
    return { ...rebased(t, drawn), replyWhole: long.head, replyEarlier: long.note, replyKey: replyKeyOf(drawn) };
  }
  if (!note || !head) return t;
  const out: T = { ...rebased(t, head), replyEarlier: earlierNoteOf(t) ?? note, replyKey: replyKeyOf(head) };
  if (out.replyWhole !== undefined && !besideReply(t)) delete out.replyWhole;
  return out;
}

/**
 * `reply` with its earlier note inside it, as the card without the reply option draws it: the stored
 * text, or a client's read of it (drawnSummary) put back together. Pure.
 */
export function replyWithNote(t: Described): string {
  const reply = t.reply?.trim() ?? '';
  const note = splitEarlier(reply).note ? undefined : earlierNoteOf(t);
  return note && reply ? joinedNote(reply, note) : reply;
}

/** `head` with `note` under it, as the writer joins them: a blank line, the label in the card's language, the note. Pure. */
export const joinedNote = (head: string, note: string): string => `${head}\n\n${earlierHeadFor(head, note)} ${note}`;

/**
 * The exchange whose words the stored description is, the newest such: an answer under ANY message of
 * his (answerIsDescription: the same words, or the part of a reply the answer holds whole; answers are
 * not filed in the order of his messages: 2026-12-05, a summary that was the answer of the second of
 * three exchanges was drawn and counted as an update of its own), or the node's first post (the
 * opener, the same words: 2026-12-06, a decision card drew its first post and its question, one text,
 * as two boxes). One reply is one thing: every reader that draws, counts or reads the summary beside
 * the node's words asks this, never its own compare (tests/core/org/summary-host-readers-guard.test.ts).
 * `shared`: answers of one reply shared with another thread are left out (a part the description is
 * still counts: `sharedToo`). Pure.
 */
export function summaryHost<M extends ViewMessage>(t: Pick<ViewThread<M>, 'replyIs'> & Described & HostTimes, exchanges: readonly ThreadExchange<M>[], shared: ReadonlySet<string> = new Set(), sharedToo = false): ThreadExchange<M> | undefined {
  const { head: stored } = splitEarlier(descriptionOf(t)?.trim() ?? '');
  // Written at the same time as the words it is (one reply filed twice, or a first post and its
  // summary: on his data within 0 s, every one); older words that say the same are another reply
  // (review round 1 of 2026-12-06, M5: a "Done." he read before never reads a newer "Done.").
  const at = summaryAt({ reply: t.reply, replyAt: t.replyAt, updatedAt: t.updatedAt ?? '', by: t.by });
  if (!stored || !at) return undefined;
  const when = Date.parse(at);
  const isReply = t.replyIs === 'reply';
  for (let i = exchanges.length - 1; i >= 0; i--) {
    const x = exchanges[i]!;
    // The node's words there: the answer, or the first post (no message of his, never shared).
    const said = x.answer ?? x.opener;
    if (!said?.text.trim() || (!sharedToo && x.messages.some((m) => shared.has(m.id)))) continue;
    if (!(Math.abs(Date.parse(said.at) - when) <= HOST_MS)) continue;
    // A first post is no reply's part: only its very words are the description.
    if (answerIsDescription(said.text, stored, isReply && !x.opener)) return x;
  }
  return undefined;
}

/**
 * The exchange whose answer a held ask's `reply` is (thread-report-ask.ts withHeldAsk: the thread's
 * summary when the task asked, often the answer to his last follow-up), by the one rule (summaryHost):
 * then that answer is drawn in its box alone, never again as the held ask's words (2026-12-07: it was
 * drawn flat under the decision, and never left). None: the node's own words for the decision. Pure.
 */
export function heldReplyHost<M extends ViewMessage>(t: Pick<ViewThread<M>, 'replyIs'> & Described & HostTimes & { heldAsk?: { reply?: string } }, exchanges: readonly ThreadExchange<M>[], shared: ReadonlySet<string> = new Set()): ThreadExchange<M> | undefined {
  const reply = t.heldAsk?.reply;
  return reply?.trim() ? summaryHost({ ...t, reply }, exchanges, shared, true) : undefined;
}

/**
 * The description: the newest answer under a message of his (never one reply shared with another
 * thread, `shared`) when no stored description is newer than it, else the stored one; undefined
 * when neither holds words. A stored description that is the node's words there (summaryHost: an
 * answer, or the first post) is those words: its exchange goes with it, so no reader draws it beside them. A stored
 * part of a reply (`replyIs`) wins over the newer answer it is a part of, whatever the two times say:
 * of a reply in two parts where only one thread holds his message, that thread shows its own part,
 * not both. `storedAt`: when the stored one was written (thread-reply-standing.ts summaryAt). Pure.
 */
export function replyDescription<M extends ViewMessage>(t: Pick<ViewThread<M>, 'reply' | 'replyIs'> & Described, exchanges: readonly ThreadExchange<M>[], shared: ReadonlySet<string>, storedAt: string | undefined): ReplyDescription<M> | undefined {
  const stored = descriptionOf(t)?.trim() ?? '';
  const said = exchanges.filter((x) => !!x.answer?.text.trim() && !x.messages.some((m) => shared.has(m.id)));
  const newest = said[said.length - 1];
  const partOfIt = !!newest && !!stored && t.replyIs === 'reply' && answerIsDescription(newest.answer!.text, stored, true);
  if (newest && !partOfIt && (!stored || (!!storedAt && newest.answer!.at > storedAt && flat(newest.answer!.text) !== flat(splitEarlier(stored).head)))) {
    return { text: newest.answer!.text.trim(), exchange: newest, at: newest.answer!.at };
  }
  if (!stored) return undefined;
  const host = summaryHost(t, exchanges, shared);
  return { text: stored, stored: true, ...(host ? { exchange: host } : {}), ...(storedAt ? { at: storedAt } : host ? { at: (host.answer ?? host.opener)!.at } : {}) };
}

/**
 * The answer is the description: the same words, or the reply the description is a part of (`isReply`:
 * OrgThread.replyIs). The earlier note a write carried into the description's end (splitEarlier) is
 * no part of its words: a summary that is an answer plus such a note is that answer. Nor is the one an answer carries
 * (thread-one-wording.ts oneText). Pure.
 */
export function answerIsDescription(answer: string | undefined, description: string, isReply: boolean): boolean {
  if (!answer) return false;
  const a = flat(answer);
  const d = flat(splitEarlier(description).head);
  return !!d && (a === d || flat(splitEarlier(answer).head) === d || (isReply && a.includes(d)));
}

/**
 * The stored summary is one of the thread's messages filed again: a part of a chat reply (`replyIs`),
 * or the very words of an answer on it or of the node's first post (answerIsDescription), written at
 * any time. The line under a card's title never takes it (web thread-tldr.ts headTldrOf, the `went`
 * words of thread-went-words.ts): it is a copy of the conversation, drawn below in its own box
 * (2026-12-19, review r1 of the head line: a summary that was the answer gave its first sentence as
 * the line, the reply drawn again under it). It decides only that line, never which answer the
 * summary is (summaryHost). Pure.
 */
export function summaryIsMessage(t: Described & { replyIs?: string; opener?: { text?: string }; messages?: ReadonlyArray<{ answer?: { text?: string } }> }): boolean {
  const stored = descriptionOf(t)?.trim();
  if (!stored) return false;
  if (t.replyIs === 'reply') return true;
  return answerIsDescription(t.opener?.text, stored, false) || (t.messages ?? []).some((m) => answerIsDescription(m.answer?.text, stored, false));
}
