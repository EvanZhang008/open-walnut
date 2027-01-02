/**
 * The one change this version makes of older cards, by itself, once: words of the node that only a guess called read get their read mark.
 *
 * Until 2026-12-29 a later message of his read what came before it when it came long enough after (its length / 25 characters a second).
 * What he read is now what a record says (reads-nothing.ts readTo), so with no mark every such old answer, first post and summary would be
 * unread again. The guess is kept here alone, for the messages of his from before this version first ran (`since`), and nothing else asks it.
 *
 *  - The mark is the one a reply on the card writes: on an answer the time of the message of his that read it, on a first post or a summary
 *    its own time. Every release reads it. A decision that waits for him and words he put aside get none: they stay his. All others keep what
 *    every reader said of them, also where the reply that records them is not acted on: the page goes on saying that of the message.
 *  - How it goes over the nodes, each before its first reader and once per home: thread-node-steps.ts.
 *  - No copy of a node is kept: marks are only added, and the release before reads the same cards the same. Going back to it and updating
 *    again, words read only by the guess in between are unread again: the change is made once.
 */
import { joinedCardAt } from './choice-card-at.js';
import { readsNothing, readsOneBox, sentLive, typedOnItsCard } from './reads-nothing.js';
import { heldForHisAct } from './thread-answer-facts.js';
import { storedReplies } from './thread-one-shape.js';
import { carriedNote, earlierNoteOf, joinedNote, noteSeen, summaryHost } from './thread-reply-view.js';
import { isPointerThread } from './thread-requests.js';
import { cardSays, markedAnswer } from './thread-said.js';
import { DECISION_KEY, messageStatus, OPENER_KEY, statusItemsOf, SUMMARY_KEY, type Status5Thread } from './thread-status5.js';
import { overNodes, type NodeStep, type StepStore } from './thread-node-steps.js';
import { threadsBootHoldOver } from './threads-boot-arm.js';
import { opened } from './thread-step-check.js';
import { summaryKept } from './which-message.js';
import { named, naming } from './which-message-name.js';
import { saysHead, saysKept, standsIn } from './which-message-words.js';
import { carriedNoteText, exchangesOf, joinedNoteUnread, onSummarySince, readsAsReaction, seenFrom, summaryAt, summaryUnread, type ThreadExchange } from './thread-view.js';
import { knownAsReceipts, type OrgThread, type ThreadMessage } from './threads-model.js';

type Exchange = ThreadExchange<ThreadMessage>;
/** The marks one card gets: when he read the answer kept on each message, and the first post and summary he read. */
export interface OldReads { readAt: ReadonlyMap<string, string>; entries: NonNullable<OrgThread['entriesRead']> }

// The guess: he had the time to read `word` before his message at `hisAt`.
const CHARS_PER_SECOND = 25, READ_MIN_MS = 2_000;
const hadTime = (word: { at: string; text?: string; filedAt?: string }, hisAt: string): boolean =>
  Date.parse(hisAt) - Date.parse(seenFrom(word)) >= Math.max(READ_MIN_MS, Math.ceil((Array.from(word.text ?? '').length / CHARS_PER_SECOND) * 1000));
/** A message of his that read what came before it on its thread, by that rule: not one filed as reading nothing, unless he typed it on the card. */
const didRead = (m: ThreadMessage): boolean => readsAsReaction(m) && !readsOneBox(m) && (!readsNothing(m) || (typedOnItsCard(m) && sentLive(m)));
/** The words of the summary he had to have the time for: its note too, but for one he had read. */
function summaryWords(t: OrgThread): string {
  const { head, note } = carriedNote(t), kept = earlierNoteOf(t) ?? note;
  return noteSeen(t) ? head : kept && head ? joinedNote(head, kept) : cardSays(t)?.text ?? '';
}

const keyOf = (x: Exchange): string => (x.opener ? OPENER_KEY : x.messages.at(-1)!.id);

/** The words of the open card `t` no mark says he read and the guess does, by what a press on them names, each with the time its mark has. */
function guessed(t: OrgThread, xs: readonly Exchange[], since: string): Map<string, string> {
  const out = new Map<string, string>(), his = t.messages.flatMap((m, i) => (m.at < since && didRead(m) ? [{ at: m.at, i }] : []));
  const last = [...his.map((h) => h.at), t.reactedAt && t.reactedAt < since ? t.reactedAt : ''].sort().at(-1);
  if (!last) return out;
  const place = new Map(t.messages.map((m, i) => [m.id, i])), host = summaryHost(t, xs, undefined, true), note = joinedNoteUnread(t), unread = summaryUnread(t), at = summaryAt(t);
  for (const x of xs) {
    // The answer the summary is may be known by an agent's mark alone, which reads no summary.
    if (x.known && !(x === host && unread && !note)) continue;
    if (x.opener) { if (hadTime(x.opener, last)) out.set(OPENER_KEY, x.opener.at); continue; }
    const a = x.answer;
    if (!a || heldForHisAct(a)) continue;
    const owner = x.messages.find((m) => { const own = markedAnswer(m); return own?.at === a.at && own.text === a.text; }) ?? x.messages[0]!, end = place.get(keyOf(x))!;
    const by = his.find((h) => h.i > end && h.at > joinedCardAt(owner) && hadTime(a, h.at));
    if (by) out.set(keyOf(x), by.at);
  }
  const own = !host && unread, by = onSummarySince(t, last);
  if (at && by && (note || own) && (!note || hadTime({ at: t.replyJoined!.at, text: carriedNoteText(t) }, by)) && (!own || hadTime({ at, text: summaryWords(t) }, by))) out.set(SUMMARY_KEY, at);
  return out;
}

/**
 * Those of `keys` a stored reply says are kept for him: a decision that waits, or words he put aside. The one in their own box (or the decision that
 * stands), else any of the thread. A reply that is merely not acted on keeps no mark away: the two records said different things before too,
 * and each reader goes on saying what it said.
 */
function keptForHim(t: OrgThread, xs: readonly Exchange[], keys: readonly string[], now: number): Set<string> {
  const its = t as unknown as Status5Thread, nameOf = (r: { name?: unknown; at?: unknown }): string => `${r.name} ${r.at}`, there = new Set(storedReplies(t).map(nameOf));
  // A decision only its card keeps, and the replies of a thread from before numbers, are made up by the reader: none is a record.
  const items = statusItemsOf(its).filter((i) => i.reply && there.has(nameOf(i.reply.r)));
  return new Set(keys.filter((key) => {
    const x = xs.find((e) => keyOf(e) === key), said = x?.answer ?? x?.opener;
    // A summary that is one of those is told by it; then the note under it is what is left.
    const note = !x && summaryHost(t, xs, undefined, true) ? carriedNoteText(t) ?? '' : undefined, own = new Set([DECISION_KEY, ...(x?.opener ? [OPENER_KEY] : x?.messages.map((m) => m.id) ?? [])]);
    const replies = items.filter(({ reply }) => { const r = reply!.r; return said ? saysKept(said, r) : note === undefined ? saysHead(summaryKept(t).text, r) : standsIn(note, r.text); });
    const here = replies.filter((i) => i.boxes?.some((b) => own.has(b)));
    return (here.length ? here : replies).some((i) => { const s = messageStatus(i.item, now); return s === 'decide' || s === 'wait'; });
  }));
}

/** `t` with those marks. Pure. */
export const withReads = (t: OrgThread, { readAt, entries }: OldReads): OrgThread => ({
  ...t, messages: t.messages.map((m) => { const at = readAt.get(m.id); return at && m.answer && !(m.readAt && m.readAt >= at) ? { ...m, readAt: at } : m; }),
  ...(Object.keys(entries).length ? { entriesRead: { ...t.entriesRead, ...entries } } : {}),
});

/** The marks `t` is to get, judged as it would stand open, for his reopen or news opens it again; null for none. Pure. */
export function oldReadsOf(t: OrgThread, since: string, now: number): OldReads | null {
  if (isPointerThread(t)) return null;
  const was = named(opened(t)), done = new Set<string>();
  let is = was, entries: OldReads['entries'] = {};
  // One mark may show another is needed: the note under a summary, then the answer that summary is.
  for (;;) {
    const xs = exchangesOf(is), found = guessed(is, xs, since), left = [...found.keys()].filter((k) => !done.has(k)), his = left.length ? keptForHim(is, xs, left, now) : done, keys = left.filter((k) => !his.has(k));
    if (!keys.length) break;
    for (const k of left) done.add(k);
    const on = new Map(xs.flatMap((x) => (!x.opener && keys.includes(keyOf(x)) ? x.messages.map((m): [string, string] => [m.id, found.get(keyOf(x))!]) : [])));
    entries = { ...entries, ...(keys.includes(OPENER_KEY) ? { opener: found.get(OPENER_KEY)! } : {}), ...(keys.includes(SUMMARY_KEY) ? { description: found.get(SUMMARY_KEY)! } : {}) };
    // What an older mark on the card says of the other answers ends with the first receipt on one: each gets its own first, as in every write.
    is = withReads(on.size ? knownAsReceipts(is) : is, { readAt: on, entries });
  }
  if (is === was) return null;
  const had = new Map(was.messages.map((m) => [m.id, m.readAt]));
  return { readAt: new Map(is.messages.flatMap((m): Array<[string, string]> => (m.readAt && m.readAt !== had.get(m.id) ? [[m.id, m.readAt]] : []))), entries };
}
/** Each card of before with its marks, on the card as it is stored then. */
const OLD_READS = overNodes({ keptIn: 'org/threads-old-reads.json', what: 'marked read by what he had read', changeOf: (t, since, now) => { const m = oldReadsOf(t, since, now); return m ? (is) => withReads(is, m) : null; } });
/** Each card of before, and each an older version wrote since, naming the messages its words are (which-message-name.ts): what every reader goes by. */
const NAMES = overNodes({ what: 'named the messages their words are', changeOf: (t) => naming(t) });

/** Every step over older cards, in its order: a new one goes in here, and is made of a node, of all of them, and of a card that comes back. */
const STEPS: readonly NodeStep[] = [NAMES, OLD_READS];

/** The steps of `node`, each on what the one before left, made or waited for; undefined (nothing to wait for) once every node has them, or where no start asked for them. It never throws. */
export function oldReadsGiven(node: string, store: StepStore): Promise<void> | undefined {
  return STEPS.reduce<Promise<void> | undefined>((before, step) => (before ? before.then(() => step.given(node, store)) : step.given(node, store)), undefined);
}
/** The steps for every node that has one still to come, one after another. */
export async function giveOldReads(store: StepStore): Promise<void> { await threadsBootHoldOver(); for (const step of STEPS) await step.all(store); }
/** What takes a card through all of them by itself: one that comes back was not there when its node had them. */
export async function throughSteps(): Promise<(t: OrgThread, now: number) => OrgThread> {
  const each = await Promise.all(STEPS.map((step) => step.one()));
  return (t, now) => each.reduce((is, make) => make(is, now), t);
}
