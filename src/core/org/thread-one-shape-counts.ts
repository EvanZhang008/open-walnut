/**
 * The change of older cards on tasks that nobody but the server may open: asked for by hand for the tasks named, answered in counts.
 *
 * - The steps STEPS are made in one run (thread-one-shape-run.ts), first in numbers alone, then written. Nothing of its report leaves
 *   here but how many: no title, no word, no id, in the answer, in what is kept as the last run, in an error or in a log.
 * - SAME is the same on each card with the change as without it, asked before anything is written, in the dry run too; and after the write
 *   the store holds that very change, to the letter (writeOne of the run). When it is not so, when the counts are not the dry run's or when
 *   the write was cut short, all of it is taken back by the way back of those steps, and the answer says only what did not hold. A card
 *   somebody wrote on meanwhile keeps that write, and how many did is told.
 * - Its copies stay in HERE, on this machine: in no git history, no backup and no standby copy. Nothing removes them, and they are the only way
 *   back. What is taken back are the cards: the numbers given to messages meanwhile (thread-numbers.ts) stay used.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { WALNUT_HOME } from '../../constants.js';
import { keepUnnamed, log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { headsOf, isRaw, same, storedReplies, type Raw } from './thread-one-shape.js';
import { COUNTED_DIR, DRY_RUN_MS, onItsOwn, ShapeRefused, SKIP_MIN, type Holds, type ShapeReport } from './thread-one-shape-run.js';
import { served } from './thread-copies-joined.js';
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';
import { notesIn, splitEarlier } from './thread-reply-view.js';
import { validWordings, wordingsOf as wordingsOfReply } from './ask-wordings.js';
import type { AskWording } from './thread-reply-fields.js';
import { answerTo } from './thread-said.js';
import { settledByWords } from './thread-answered-list.js';
import { untitledCounts, untitledOn, type Untitled, type UntitledCounts } from './thread-requests-untitled.js';
import { storedThreads, threadTaskIds } from './threads-store.js';

export const HERE = COUNTED_DIR;
const STEPS = ['old_texts', 'copies_joined', 'asks_filed', 'merges_said', 'message_ids', 'last_word_id', 'older_wordings'] as const;
/**
 * `his_words`: his messages, in their order, to the letter. `words`: the lines of all else a card says, each once, as a step may keep a text in
 * a second place. `unread`: those he is given of what he has not read, each once too, but for those a decision that waits says: one text counted
 * as two unread is one after a step. `decisions`: what waits for his choice, by the question and its choices. Then how it is closed, and what he put aside.
 */
const SAME = ['his_words', 'words', 'unread', 'decisions', 'closed', 'put_aside'] as const;
type Facts = Record<Exclude<(typeof SAME)[number], 'unread'>, string> & { /** What `unread` is told by. */ news: ReadonlySet<string>; asks: ReadonlySet<string> };

const linesOf = (x: unknown): string[] => (typeof x === 'string' ? [splitEarlier(x).head, ...notesIn(x)].flatMap((p) => p.split('\n')).map((l) => l.trim()).filter(Boolean) : []);
const labelsOf = (x: unknown): string[] => (Array.isArray(x) ? x.flatMap((o) => (isRaw(o) ? [o.label, o.description] : [o])).flatMap(linesOf) : []);
const inOrder = (_key: string, v: unknown): unknown => (isRaw(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
const said = (x: unknown): string => JSON.stringify(x ?? null, inOrder);

/** SAME of one card; `added`: its messages that `words` leaves out. */
function factsOf(t: Raw, read: Parameters<Holds>[2], now: number, added?: ReadonlySet<unknown>): Facts {
  const its = read(t), items = its && !t.closed ? statusItemsOf(served(its) as unknown as Status5Thread).filter((x) => x.item.author === 'node') : [];
  const [unread, asking] = ['read', 'decide'].map((status) => items.filter((x) => messageStatus(x.item, now) === status)) as [typeof items, typeof items];
  // One question asked more than once, all still open, waits for one choice of his: its newest.
  const idOf = (x: (typeof items)[number]): string | undefined => x.reply?.r.askId, asked = asking.filter((x) => !idOf(x) || !asking.some((y) => y !== x && idOf(y) === idOf(x) && y.reply!.r.filedAt > x.reply!.r.filedAt));
  const lines = (xs: typeof items): Set<string> => new Set(xs.flatMap((x) => (x.reply ? [x.reply.r.text, x.reply.r.ask, ...wordingsOfReply(x.reply.r)] : x.item.decision ? [t.ask, t.reply] : [x.words]).flatMap(linesOf))), heads = headsOf(t), replies = storedReplies(t).filter((r) => !added?.has((r as Raw).id));
  return {
    his_words: said(heads.filter((h) => h !== t.opener).map((h) => [(h as Raw).id, h.text])),
    words: said([...new Set([
      ...[t.title, t.tldr, t.latest, t.reply, t.description, t.ask, t.replyWhole, t.replyEarlier, (t.opener as Raw | undefined)?.text].flatMap(linesOf), ...labelsOf(t.options),
      ...heads.flatMap((h) => linesOf(answerTo(h)?.text)), ...replies.flatMap((r) => [...linesOf(r.text), ...(validWordings((r as Raw).wordings) ? ((r as Raw).wordings as AskWording[]).flatMap((w) => [...linesOf(w.text), ...linesOf(w.ask), ...labelsOf(w.options)]) : []), ...linesOf(r.ask), ...labelsOf((r as Raw).options)]),
    ])].sort()),
    news: lines(unread), asks: lines(asking), decisions: said([asked.flatMap((x) => linesOf(x.reply?.r.ask ?? t.ask ?? x.reply?.r.text)), asked.flatMap((x) => labelsOf((x.reply?.r as Raw | undefined)?.options ?? t.options))].map((xs) => [...new Set(xs)].sort())), closed: said(t.closed),
    put_aside: said([t.snoozed, replies.filter((r) => (r as Raw).snoozed).map((r) => [r.id, (r as Raw).snoozed])]),
  };
}
/** Asked with the change made in memory; that the store holds just that after the write is asked by the run (writeOne). */
const holds: Holds = (kept, made, read, now) => {
  // The message an older merge gets (merges_said) is the one thing that may come: how many, and their length, are in the counts. That none is unread is asked of it too.
  const had = new Set(storedReplies(kept).map((r) => (r as Raw).id)), merges = new Set(storedReplies(made).flatMap((r) => { const { id, mergeOf } = r as Raw; return mergeOf && !had.has(id) ? [id] : []; }));
  const was = factsOf(kept, read, now), is = factsOf(made, read, now, merges);
  const news = (x: Facts): string => said([...x.news].filter((l) => !was.asks.has(l) && !is.asks.has(l)).sort());
  return SAME.find((k) => (k === 'unread' ? news(was) !== news(is) : was[k] !== is[k]));
};

/** A card as stored, `whole` but for the number its next message gets, which never goes back, and when it was last written on. */
interface Card { whole: string; written: string }
const cardOf = (t: Raw): Card => ({ whole: crypto.createHash('sha256').update(said({ ...t, nextN: undefined })).digest('hex'), written: String(t.updatedAt) });
/** Every card of `nodes` as stored now. */
async function cardsOf(nodes: readonly string[]): Promise<Record<string, Card>> {
  const out: Record<string, Card> = {};
  for (const n of nodes) {
    const { stored } = await storedThreads(n), all = (stored as { threads?: unknown[] } | null)?.threads ?? [];
    for (const [i, t] of all.filter(isRaw).entries()) {
      if (i % 8 === 7) await yieldLoopTurn();
      out[`${n} ${String(t.id)}`] = cardOf(t);
    }
  }
  return out;
}

export interface Counts {
  tasks: number; cards: number; /** Of `cards`, those the server itself cannot read: no page draws them, and no step tells of them. */ unreadable: number;
  old_texts: { made: number; numbered: number; decisions: number; left: number }; copies_joined: { made: number; left: number };
  asks_filed: { made: number; left: number }; merges_said: { made: number; characters: number; marked: number; left: number };
  message_ids: { made: number; left: number; /** Messages still without an id: the next ordinary write of their card gives them one. */ unnamed: number };
  /** What questions said before (thread-older-wordings.ts): `made`, with those he had not read (`unread`) and that still asked him (`asks`) among them; `left`, by why. */
  older_wordings: { made: number; threads: number; characters: number; unread: number; asks: number; left: Record<string, number> };
  /** `made`: cards that get the id of the message their words are, on open and closed ones; `named`: those that had it; `left`: those no one message says, `his` those on the user's own words. */
  last_word_id: { made: number; named: number; left: number; his: number };
}
/** One of SAME; `counts`: not what the dry run said; `refused`: a card or task the steps would not take; `run`: it stopped on the way; `cut_short`: the run before this one did; `way_back`. */
type Failed = (typeof SAME)[number] | 'counts' | 'refused' | 'run' | 'cut_short' | 'way_back';
export type CountsAnswer = { counts_only: true } & (
  | { ok: true; dry_run: boolean; at: string; counts: Counts; /** Of a dry run: his messages, as the cards stand now, that only their plain words keep from waiting for an answer (thread-answered-list.ts settledByWords). No step touches them. */ by_words?: ByWordsCount; /** Of a dry run: the Requests on open cards with no title, and the AI's messages of the last 24 hours in none. */ requests_untitled?: UntitledCounts; answered_copies?: CopyCounts; /** Cards somebody wrote on while it ran: they keep that. */ written_on?: number }
  | { ok: true; restored: true } | { ok: false; failed: Failed; /** None when nothing had been written. */ taken_back?: boolean; written_on?: number });
const no = (failed: Failed, back?: Back): CountsAnswer => ({ counts_only: true, ok: false, failed, ...(back ? { taken_back: back.whole, written_on: back.written_on } : {}) });

const wordingsOf = ({ moved, stays }: NonNullable<ShapeReport['older_wordings']>): Counts['older_wordings'] => ({ made: moved.messages, threads: moved.threads, characters: moved.characters, unread: moved.unread, asks: moved.asks, left: stays.why });
const lastOf = ({ put, stay }: NonNullable<ShapeReport['last_word_id']>): Counts['last_word_id'] => {
  const n = (x: { open: number; closed: number }): number => x.open + x.closed;
  return { made: n(put.same) + n(put.other_time) + n(put.holds), named: n(stay.named), left: n(stay.none) + n(stay.other_words), his: n(stay.his) };
};

const countsOf = (r: ShapeReport, tasks: number): Counts => ({
  tasks, cards: r.before.threads, unreadable: r.no_reader.count,
  old_texts: { made: r.texts!.put.count, numbered: r.texts!.numbered, decisions: r.texts!.decisions, left: r.texts!.left.count },
  copies_joined: { made: r.copies!.count, left: r.copies!.left.count },
  asks_filed: { made: r.asks!.put.count, left: r.asks!.left.count },
  merges_said: { made: r.merges!.written.count, characters: r.merges!.characters, marked: r.merges!.marked.count, left: r.merges!.left.count },
  message_ids: { made: r.ids!.copies, left: r.ids!.left.count, unnamed: r.ids!.unnamed },
  older_wordings: wordingsOf(r.older_wordings!),
  last_word_id: lastOf(r.last_word_id!),
});
/** Second, unread copies of decisions he had answered (step `answered_copies`), those of other words, which stay, and the cards anything else would change on. Counted alone too. */
interface CopyCounts { copies: number; left: number; not_adding_up: number }
async function copiesOf(its: Its, nodes: readonly string[]): Promise<CopyCounts> {
  const r = await its.run({ steps: ['answered_copies'], nodes: [...nodes], dryRun: true }), c = r.answered_copies!;
  return { copies: c.put.length, left: c.left.length, not_adding_up: r.not_adding_up.count };
}
interface ByWordsCount { count: number; /** Those of them on open cards. */ open: number }
/** What no step touches, on the cards of `nodes` as they stand at `now`: how many of his messages only their words settle, and the Requests with no title. */
async function onlyCounted(nodes: readonly string[], now: number): Promise<{ by_words: ByWordsCount; requests_untitled: UntitledCounts }> {
  const words: ByWordsCount = { count: 0, open: 0 }, untitled: Untitled[] = [];
  for (const n of nodes) {
    const { stored, read: readRaw } = await storedThreads(n), all = (stored as { threads?: unknown[] } | null)?.threads ?? [];
    // A card the server cannot read is in `unreadable`.
    const read = (t: unknown): ReturnType<typeof readRaw> | undefined => { try { return readRaw(t); } catch { return undefined; } };
    for (const [i, kept] of all.filter(isRaw).entries()) {
      if (i % 8 === 7) await yieldLoopTurn();
      const t = read(kept), its = t ? settledByWords(kept, t, read) : [], u = t && !isRaw(kept.mergedInto) ? untitledOn(t, now) : null;
      words.count += its.length; words.open += its.filter((x) => x.open).length;
      if (u) untitled.push(u);
    }
  }
  return { by_words: words, requests_untitled: untitledCounts(untitled) };
}
/** Why a run is none to go on with: what did not hold on a card, by its name, or that a card or task was refused. */
const refusedBy = (r: ShapeReport): Failed | undefined => (!r.nodes.refused && !r.nodes.skipped && !r.not_adding_up.count ? undefined : SAME.find((k) => r.not_adding_up.first.some((x) => x.what === k)) ?? 'refused');

/** The tasks named, by id or its first characters: each is one task, or nothing is done. */
async function tasksNamed(names: readonly string[]): Promise<string[]> {
  const every = await threadTaskIds(), found = names.map((x) => x.trim().toLowerCase()).map((x) => every.filter((n) => n.toLowerCase() === x || (x.length >= SKIP_MIN && n.toLowerCase().startsWith(x))));
  const bad = found.flatMap((x, i) => (x.length === 1 ? [] : [i + 1]));
  if (!names.length || bad.length) throw new ShapeRefused(404, 'unknown_task', `Nothing was read or written. ${bad.length ? `Not the name of one task: ${bad.join(', ')} (of ${names.length}, in the order given)` : 'No task was named'}.`);
  keepUnnamed(found.flat());
  return [...new Set(found.flat())].sort();
}

/** What the last dry run said. A server started since asks for another. */
let dryRun: { at: string; nodes: string[]; counts: Counts } | null = null;
type Its = Parameters<Parameters<typeof onItsOwn>[1]>[0];
/** There from before the first write until it is good or taken back, with every card as it was: one the next call finds was cut short. */
const underWay = (): string => path.join(WALNUT_HOME, HERE, 'under-way.json');
interface UnderWay { at: string; nodes: string[]; cards: Record<string, Card>; /** By its id, what the run leaves of each card it writes. */ left: Record<string, Card[]> }
/** `whole`: no card stands as the run left it. `written_on`: those somebody wrote on since, by their time. */
interface Back { whole: boolean; written_on: number }

/** Its cards by what stands of them now. A write on one card may bring the others of its file to the shape the store keeps now: such a one is neither as it was nor as the run left it, and nobody wrote on it. */
async function standing(w: UnderWay): Promise<Back> {
  const is = await cardsOf(w.nodes), each = Object.entries(w.cards).map(([card, was]) => ({ was, now: is[card] as Card | undefined, left: w.left[card.split(' ')[1]!] ?? [] }));
  return {
    whole: !each.some((x) => x.now && x.now.whole !== x.was.whole && x.left.some((l) => l.whole === x.now!.whole)),
    written_on: each.filter((x) => x.now && ![x.was, ...x.left].some((c) => c.written === x.now!.written)).length,
  };
}

/** A task the write never reached: its way back is written down before it is. */
const NOT_REACHED: readonly string[] = ['unknown_write', 'nothing_to_take_back', 'not_written_down'];
/** Every step of the write made at `written`, or of all that stands here, taken back, the last first. */
async function stepsBack({ back, nodes }: Its, written?: string): Promise<boolean> {
  let all = true;
  for (const node of await nodes()) for (const step of [...STEPS].reverse()) {
    try {
      const dry = await back([node], { dryRun: true, step, written });
      await back([node], { dryRunAt: dry.at, step, written });
    } catch (err) { if (!(err instanceof ShapeRefused && NOT_REACHED.includes(err.code))) all = false; }
  }
  return all;
}
/** The write `w` taken back, as far as it goes; whole, it is under way no more. */
async function takeBack(its: Its, w: UnderWay): Promise<Back> {
  try {
    const all = await stepsBack(its, w.at), now = await standing(w), whole = all && now.whole;
    if (whole) await fs.rm(underWay(), { force: true });
    return { ...now, whole };
  } catch { return { whole: false, written_on: 0 }; }
}

async function write(its: Its, nodes: string[], dry: NonNullable<typeof dryRun>): Promise<CountsAnswer> {
  const now = Date.now(), at = new Date(now).toISOString(), w: UnderWay = { at, nodes, cards: await cardsOf(nodes), left: {} };
  const note = (): Promise<void> => writeJsonFile(underWay(), w, { durable: true });
  const seen: Holds = (kept, made, read, t) => { (w.left[String(made.id)] ??= []).push(cardOf(made)); return holds(kept, made, read, t); };
  await note();
  let failed: Failed | undefined;
  try {
    const r = await its.run({ steps: STEPS, nodes, dryRunAt: dry.at, now, holds: seen, noted: note });
    failed = refusedBy(r) ?? (same(countsOf(r, nodes.length), dry.counts) ? undefined : 'counts');
    if (!failed) {
      const { written_on } = await standing(w);
      // Good only once it is under way no more: the next call would take it back.
      await fs.rm(underWay(), { force: true });
      return { counts_only: true, ok: true, dry_run: false, at, counts: dry.counts, written_on };
    }
  } catch { failed = 'run'; }
  const back = await takeBack(its, w);
  log.task.warn('org threads: a change told in counts alone did not hold', { failed, takenBack: back.whole });
  return no(failed, back);
}

/** All that stands of these changes taken back. What a write cut short left that would not go by itself no longer keeps the next one from being asked for. */
async function restoreAll(its: Its, cut: UnderWay | null): Promise<CountsAnswer> {
  const all = await stepsBack(its), now = cut ? await standing(cut) : null;
  if (!all) return no('way_back', { whole: false, written_on: now?.written_on ?? 0 });
  await fs.rm(underWay(), { force: true });
  return now && !now.whole ? no('way_back', now) : { counts_only: true, ok: true, restored: true };
}

export const countsOnly = (o: { tasks?: readonly string[]; dryRunAt?: string; restore?: boolean }): Promise<CountsAnswer> => onItsOwn(HERE, async (its) => {
  try {
    const cut = await readJsonFile<UnderWay | null>(underWay(), null, { readErrors: 'throw' });
    if (cut) keepUnnamed(cut.nodes);
    // A server started since knows none of their names, and its log would say them.
    if (o.restore) { keepUnnamed(await its.nodes()); return await restoreAll(its, cut); }
    if (cut) return no('cut_short', await takeBack(its, cut));
    const nodes = await tasksNamed(o.tasks ?? []), dry = dryRun;
    dryRun = null;
    if (o.dryRunAt !== undefined) {
      if (!dry || dry.at !== o.dryRunAt || Date.now() - Date.parse(dry.at) > DRY_RUN_MS || !same(dry.nodes, nodes)) throw new ShapeRefused(409, 'dry_run_first', 'Read the numbers first: the same tasks with dry_run true, then its `at` as dry_run_at within 30 minutes.');
      return await write(its, nodes, dry);
    }
    // Counted first: a run keeps its last dry run as the one a write follows, and that must be the run of STEPS.
    const copies = await copiesOf(its, nodes);
    const r = await its.run({ steps: STEPS, nodes, dryRun: true, holds }), failed = refusedBy(r);
    if (failed) return no(failed);
    dryRun = { at: r.at, nodes, counts: countsOf(r, nodes.length) };
    return { counts_only: true, ok: true, dry_run: true, at: r.at, counts: dryRun.counts, ...await onlyCounted(nodes, Date.parse(r.at)), answered_copies: copies };
  } catch (err) {
    // Another's words may hold an id or a piece of a card.
    if (err instanceof ShapeRefused && ['unknown_task', 'dry_run_first', 'stopping'].includes(err.code)) throw err;
    throw new ShapeRefused(500, 'failed', 'It stopped before anything was written.');
  }
});
