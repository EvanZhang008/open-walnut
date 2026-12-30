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
 *  - No node is read or written before its change is made: each door of the store waits for it (threads-store.ts oldReadsFirst), so nothing
 *    is unread on the way, and no write settles or reopens a card by what is not marked yet. The server goes through the other nodes itself.
 *  - The nodes' changes run one after another, each from a new turn of the loop, one somebody asks for before those nobody did.
 *  - STATE is kept before the first card is changed, with `since` and the nodes to do, and again at the end with those that failed: cut
 *    short, the next start goes on, and finds nothing to do on a node that was done. A node made later is in no list. Where the nodes
 *    cannot be listed, `since` alone is kept, and the next start lists them.
 *  - No copy of a node is kept: marks are only added, and the release before reads the same cards the same. Going back to it and updating
 *    again, words read only by the guess in between are unread again: the change is made once.
 *
 * Ids and counts in the log, never a word.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { joinedCardAt } from './choice-card-at.js';
import { readsNothing, readsOneBox, sentLive, typedOnItsCard } from './reads-nothing.js';
import { heldForHisAct } from './thread-answer-facts.js';
import { storedReplies } from './thread-one-shape.js';
import { carriedNote, earlierNoteOf, joinedNote, noteSeen, summaryHost } from './thread-reply-view.js';
import { isPointerThread } from './thread-requests.js';
import { cardSays, markedAnswer } from './thread-said.js';
import { DECISION_KEY, messageStatus, OPENER_KEY, saysSummary, statusItemsOf, SUMMARY_KEY, type Status5Thread } from './thread-status5.js';
import { opened } from './thread-step-check.js';
import { standsIn } from './thread-text-stands.js';
import { saidBy } from './thread-unrecorded.js';
import { carriedNoteText, exchangesOf, joinedNoteUnread, onSummarySince, readsAsReaction, seenFrom, summaryAt, summaryUnread, type ThreadExchange } from './thread-view.js';
import { knownAsReceipts, type OrgThread, type ThreadMessage } from './threads-model.js';
import { oldReadsStart } from './threads-boot-arm.js';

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
    const replies = items.filter(({ reply }) => { const r = reply!.r; return said ? saidBy(said, r) : note === undefined ? saysSummary(its, r.text) : standsIn(note, r.text); });
    const here = replies.filter((i) => i.boxes?.some((b) => own.has(b)));
    return (here.length ? here : replies).some((i) => { const s = messageStatus(i.item, now); return s === 'decide' || s === 'wait'; });
  }));
}

const withReads = (t: OrgThread, { readAt, entries }: OldReads): OrgThread => ({
  ...t, messages: t.messages.map((m) => { const at = readAt.get(m.id); return at && m.answer && !(m.readAt && m.readAt >= at) ? { ...m, readAt: at } : m; }),
  ...(Object.keys(entries).length ? { entriesRead: { ...t.entriesRead, ...entries } } : {}),
});

/** The marks `t` is to get, judged as it would stand open, for his reopen or news opens it again; null for none. Pure. */
export function oldReadsOf(t: OrgThread, since: string, now: number): OldReads | null {
  if (isPointerThread(t)) return null;
  const was = opened(t), done = new Set<string>();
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
/** `threads` with their marks put, each on the card as it is now. */
export const withOldReads = (threads: readonly OrgThread[], marks: ReadonlyMap<string, OldReads>): OrgThread[] => threads.map((t) => { const m = marks.get(t.id); return m ? withReads(t, m) : t; });

/** How the store reads and writes a node beside its own doors, which wait for this change. */
export interface OldReadsStore { nodes: () => Promise<string[]>; read: (node: string) => Promise<readonly OrgThread[]>; write: (node: string, marks: ReadonlyMap<string, OldReads>) => Promise<void> }
interface State { since: string; left?: string[] }
const STATE = 'org/threads-old-reads.json', stateFile = (): string => path.join(WALNUT_HOME, STATE);
/** The loop is let go after this long, between two cards. */
const SLICE_MS = 10;

let begun: Promise<{ since: string; left: Set<string> } | null> | null = null, start = 0, over = 0;
const runs = new Map<string, Promise<void>>();
/** The end of the last change asked for: many nodes asked for at once never add their slices up in one turn of the loop. */
let line: Promise<void> = Promise.resolve();
/** A server's start asked for the change (threads-boot-arm.ts armOldReads), and it is not over. No other process makes it. */
function armed(): boolean {
  const s = oldReadsStart();
  if (!s || s === over) return false;
  if (s !== start) { start = s; begun = null; runs.clear(); }
  return true;
}

async function begin(store: OldReadsStore): Promise<{ since: string; left: Set<string> } | null> {
  try {
    const kept = await readJsonFile<State | null>(stateFile(), null, { readErrors: 'throw' }), since = kept?.since ?? new Date().toISOString();
    let left = kept?.left;
    if (!left) try { left = await store.nodes(); } finally { await writeJsonFile(stateFile(), { since, left } satisfies State, { durable: true }); }
    if (!left.length) over = start;
    return { since, left: new Set(left) };
  } catch (err) {
    over = start;
    log.task.warn('org threads: the read marks of older cards wait for the next start', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

async function change(node: string, since: string, store: OldReadsStore): Promise<boolean> {
  try {
    await yieldLoopTurn();
    const marks = new Map<string, OldReads>(), now = Date.now();
    let from = performance.now();
    for (const t of await store.read(node)) {
      if (performance.now() - from > SLICE_MS) { await yieldLoopTurn(); from = performance.now(); }
      const m = oldReadsOf(t, since, now);
      if (m) marks.set(t.id, m);
    }
    if (homeWritesStopped()) throw new Error('this server is stopping');
    if (marks.size) await store.write(node, marks);
    if (marks.size) log.task.info('org threads: older cards marked read by what he had read', { node, cards: marks.size });
    return true;
  } catch (err) {
    log.task.warn('org threads: a node keeps its older cards as they are until the next start', { node, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** The change of `node`, made after the one before it in line or waited for; undefined for a node that has it. */
function given(node: string, s: { since: string; left: Set<string> }, store: OldReadsStore): Promise<void> | undefined {
  if (!s.left.has(node)) return undefined;
  let run = runs.get(node);
  if (!run) runs.set(node, line = run = line.then(() => change(node, s.since, store)).then((ok) => { if (ok) s.left.delete(node); }));
  return run;
}
/** The change of `node`, made or waited for; undefined (nothing to wait for) once every node has it, or where no start asked for it. It never throws. */
export function oldReadsGiven(node: string, store: OldReadsStore): Promise<void> | undefined {
  return armed() ? (begun ??= begin(store)).then((s) => (s ? given(node, s, store) : undefined)) : undefined;
}

/** Every node that has it still to come, one after another, and what is left of them kept. */
export async function giveOldReads(store: OldReadsStore): Promise<void> {
  if (!armed()) return;
  const s = await (begun ??= begin(store));
  // None left here may be the readers' doing: that it is done is still to be kept.
  if (!s || over === start) return;
  for (const node of [...s.left]) {
    // Only once nobody waits for another, so one asked for has at most the change under way before it.
    for (let last; last !== line;) await (last = line);
    await given(node, s, store);
  }
  await writeJsonFile(stateFile(), { since: s.since, left: [...s.left] } satisfies State, { durable: true });
  if (!s.left.size) over = start;
}
