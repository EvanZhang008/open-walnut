/**
 * Closed cards an older release deleted, put back where they were (thread-swept-find.ts finds them in the data folder's git
 * history): asked for with the other repairs (web/routes/thread-one-shape-v1.ts, step `swept_back`), in numbers first, then
 * written by the dry run's time, then taken back by the write's.
 *
 *  - A card comes back as its last version has it, closed, its times its own, so it is in no list and no count: it is found by its
 *    id and by the search (threads-named.ts). A message of it that stands on another card now is left out, and a card with none left is not written.
 *  - One that would show while it stays closed, for a card in sight hangs under it or under one that comes with it (threads-week.ts), and one with something no mark ends, which would
 *    be unread again at a reopen, is not written but named (`would_show`, with the `why`): only when asked for by its id. One that holds words he had not read, or a question he never answered, comes back closed like the
 *    others with those over by this (thread-put-back.ts): nothing is unread or asked when he reopens it, and it says it was put back. It is named (`unread`). What every
 *    older card got by itself at a start (thread-old-reads.ts throughSteps) is made of these too.
 *  - Nothing on it goes to a task: what was on its way then says it was not delivered, or sent, and stays so after a reopen (`on_their_way`).
 *  - Its T number is its own unless another card of the node has it now: then it has none. No other card is changed.
 *  - Written through rewriteThreads, so nobody is told, woken or pushed. Each node is copied first (BACKUP), is checked in memory (what is
 *    in sight is the same), and is read back before anyone else can write on it: where a card is not as written, or another one changed, nothing of
 *    that node is written and the run stops. Every other task is looked at again first, for a card that came back there meanwhile.
 *  - Taken back is a card that is still just as this wrote it. One somebody wrote on since stays, and is named.
 *
 * Ids, times and numbers in the answer and the log, never a word.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { walnutLetterLanguage } from '../human-inbox/walnut-letters/languages.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { writeCopy } from './thread-copies-file.js';
import { advanceNumberMarks, keepNumberMarks, loadNumberMarks, numberMarksNow } from './thread-numbers.js';
import { throughSteps } from './thread-old-reads.js';
import { added, COUNTED, countThread, headsOf, isRaw, NO_COUNTS, repliesIn, same, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import type { ShapeCounts } from './thread-one-shape.js';
import { alone, BEFORE_DIR, dryRunFirst, follows, notStopping, ShapeRefused } from './thread-one-shape-run.js';
import { hisOwnWait, putBackOver, showsReopened, type OnItsWay, type PutBackMarks, type Unended } from './thread-put-back.js';
import { unansweredOf, type Status5Thread } from './thread-status5.js';
import { hisOwnAct } from './thread-requests.js';
import { opened } from './thread-step-check.js';
import { findSwept, messageIds, missingByKind, nothingStands, readSwept, saidKey, standsToo, type Standing, type Swept, type SweptFound } from './thread-swept-find.js';
import { threadsOf } from './threads-history.js';
import { normalizeThreads, type OrgThread } from './threads-model.js';
import { rewriteThreads, storedThreads, threadsVersion, threadTaskIds } from './threads-store.js';
import { inSight } from './threads-week.js';

const BACKUP = `${BEFORE_DIR}/swept-back`, LOOK_MS = 15 * 60_000, LISTED = 300, TRIES = 5;
const dir = (): string => path.join(WALNUT_HOME, BACKUP), named = (at: string, what: string): string => path.join(dir(), `${what}.${at.replace(/[:.]/g, '-')}.json`);

/** Why a card is not written. `would_show`: it would be in a list, closed as it is, or unread at a reopen (WouldShow). */
const LEFT = ['would_show', 'nothing_left', 'unreadable'] as const;
type Left = (typeof LEFT)[number];
/** `asked`: when he wrote the newest of its `messages` with no answer. `by`: the user (`human`), a task, or Walnut. */
interface Unanswered { thread: string; node: string; messages: number; asked: string; closed: string; by: string; how: string }
interface Unread { thread: string; node: string; closed: string; replies: number; questions: number; why?: WouldShow; /** With `not_ended`: what no mark ends. */ marks?: Unended[] }
/** `card_under_it`: a card in sight hangs under it, or under one that comes back with it, so it would be in sight too. `card_above_it`: the same, and it hangs under a card that is there, out of sight, which would come in sight with it: not written. `not_ended`: something on it no mark ends. */
type WouldShow = 'card_under_it' | 'card_above_it' | 'not_ended';
type Words = { thread: string; node: string; messages: number };
type LeftOut = { swept: Swept; why: Left; open?: ShapeCounts; shows?: WouldShow; stuck?: Unended[] };
/** Cards with what he had not read or chosen on them, and how much that is on all. */
type WithUnread = Listed<Unread> & { replies: number; questions: number };
interface Listed<T> { count: number; first: T[]; more: number }
const listed = <T>(all: readonly T[]): Listed<T> => ({ count: all.length, first: all.slice(0, LISTED), more: Math.max(0, all.length - LISTED) });
function withUnread(all: ReadonlyArray<{ swept: Swept; open?: ShapeCounts; shows?: unknown; stuck?: Unended[] }>): WithUnread {
  const rows = all.map(({ swept: { id, node, closed }, open, shows, stuck }): Unread => ({ thread: id, node, closed, replies: open?.unread ?? 0, questions: open?.decisions ?? 0, ...(typeof shows === 'string' ? { why: shows as WouldShow } : {}), ...(stuck?.length ? { marks: stuck } : {}) }));
  return { ...listed(rows), replies: rows.reduce((n, r) => n + r.replies, 0), questions: rows.reduce((n, r) => n + r.questions, 0) };
}

export interface SweptReport {
  step: 'swept_back'; dry_run: boolean; at: string; ms: number; backup: string;
  /** Cards put back, or to be; on how many nodes, the most on one, and how many of those nodes have no threads now. */
  cards: { back: number; nodes: number; most_on_one: number; nodes_new: number; /** Of those found, gone before their week was over. */ within_week: Listed<string>; first: string[] };
  left: Record<Exclude<Left, 'would_show'>, Listed<string>> & { would_show: WithUnread }; /** Of those put back: they hold something he never read or chose. */ unread: WithUnread; /** What of it this ended, so that it is not new when he reopens the card: replies, questions, and first posts or summaries. */ put_back: PutBackMarks; /** Cards with a message he marked unread again, or put aside, himself: it stays so, and may show when he reopens the card. */ his_marks: string[]; /** Cards put back that would show him something unread or ask him anything after his own reopen, beside those marks of his: none, or it is a fault. */ shows_at_reopen: string[]; /** Of those put back, what was on its way to a task when they were deleted; none of it goes now. Words of his that never left (`not_sent`), those in a session's queue once, read or not (`queued`), and how many of agents. */ on_their_way: { not_sent: Words[]; queued: Words[]; of_agents: number }; /** Cards put back that are in sight, for a card in sight hangs under them: only those asked for by id. */ put_in_sight: string[];
  /** On the cards put back. `elsewhere`: messages left out, for they stand on another card; `number_taken`: a T number another card has now; `parent_gone`: the card it hung under is nowhere. */
  on_them: { messages: number; characters: number; elsewhere: number; /** A message that stands elsewhere too, kept for an answer that does not. */ kept_for_its_answer: string[]; number_taken: string[]; /** A Request number of theirs is on another card of the task too; both keep it. */ number_on_two: string[]; parent_gone: string[]; waiting_for_an_answer: number };
  /** Cards put back with a message of his nobody answered (`waiting_for_an_answer`, all such messages): who closed each, with how many there are of each, and the day of the newest such message. */
  unanswered: { cards: Unanswered[]; closed_by: Record<string, number>; newest: string | null };
  /** What was found gone and is not such a card, by why. */
  others: Record<keyof SweptFound['others'], Listed<string>>; messages_missing: Listed<SweptFound['messages_missing'][number]>; /** Of those, by kind: all, and those likely lost (only on another side, no such words on the card). */ missing_by_kind: ReturnType<typeof missingByKind>; open_gone: SweptFound['open_gone'];
  /** All cards of the install, in numbers: `threads` grows by `cards.back`, the rest stands. */
  before: ShapeCounts; after: ShapeCounts; in_sight: { before: number; after: number };
  /** Found, and the version after the one taken cannot be read, so a newer one may hold more: written only when asked for by its id. */ unsure: Listed<string>;
  git: SweptFound['git']; nodes_looked_at: number; not_reached: string[]; /** The node where a write stopped, for it would not hold or something could not be read: nothing is written there, and what was before is taken back by this `at`. */ failed: string[];
}
export interface SweptTaken { step: 'swept_back'; dry_run: boolean; at: string; written: string; taken_back: number; /** Written on since, or another card was hung on it since: they stay. */ stay: Listed<string>; gone_since: number; before: ShapeCounts; after: ShapeCounts }

const sorted = (_k: string, v: unknown): unknown => (isRaw(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
const hashOf = (x: unknown): string => crypto.createHash('sha256').update(JSON.stringify(x, sorted) ?? 'null').digest('hex');
type Read = (t: unknown) => OrgThread | undefined;
/** A card as a reader takes it: the threads files write every card of a node anew in that form at each write of one. */
const readHash = (t: Raw, read: Read): string => hashOf(readBy(read, structuredClone(t)) ?? t);

/** What the install holds now, in numbers and by id. */
async function look(nodes: readonly string[]): Promise<{ on: Standing; counts: ShapeCounts; inSight: number; failed: string[]; versions: Map<string, string | null> }> {
  const on = nothingStands(), failed: string[] = [], versions = new Map<string, string | null>(), now = Date.now();
  let counts = NO_COUNTS, seen = 0;
  for (const n of nodes) {
    notStopping();
    try {
      versions.set(n, await threadsVersion(n));
      const { stored, read } = await storedThreads(n), threads = threadsOf(stored);
      for (const [i, t] of threads.entries()) { if (i % 8 === 7) await yieldLoopTurn(); standsToo(on, t); counts = added(counts, countOf(t, read, now)); }
      seen += sightOf(threads).length;
    } catch { failed.push(n); }
    await yieldLoopTurn();
  }
  return { on, counts, inSight: seen, failed, versions };
}
/** What was written on any task since: a card that came back there meanwhile stands. */
async function lookAgain(on: Standing, versions: Map<string, string | null>): Promise<void> {
  for (const n of await threadTaskIds()) {
    const is = await threadsVersion(n);
    if (is !== null && versions.get(n) === is) continue;
    for (const t of threadsOf((await storedThreads(n)).stored)) standsToo(on, t);
    versions.set(n, is);
  }
}
const readBy = (read: Read, t: unknown): OrgThread | undefined => { try { return read(t); } catch { return undefined; } };
const countOf = (t: Raw, read: Read, now: number): ShapeCounts => countThread(t, readBy(read, t), now);
const sightOf = (threads: readonly Raw[]): unknown[] => inSight({ threads: threads as unknown as OrgThread[] }).file.threads.map((t) => t.id);

/** `t` without the messages that stand elsewhere: a reply goes alone, one of his when nothing of its own is left under it, and no answer kept on it stands nowhere else (`kept`). */
function withoutStanding(t: Raw, on: Standing): { card: Raw; out: number; kept: boolean } {
  let out = 0, kept = false;
  const gone = (m: unknown): boolean => isRaw(m) && typeof m.id === 'string' && on.messages.has(m.id);
  const answers = (m: Raw): boolean => { const k = isRaw(m.answer) ? saidKey(m.answer.text) : undefined; return !!k && !on.said.has(k); };
  const bare = (h: Raw): Raw => { if (!Array.isArray(h.replies)) return h; const replies = h.replies.filter((r) => !gone(r)); out += h.replies.length - replies.length; return replies.length === h.replies.length ? h : { ...h, replies }; };
  const card = { ...t, ...(isRaw(t.opener) ? { opener: bare(t.opener) } : {}), ...(Array.isArray(t.messages) ? { messages: t.messages.map((m: unknown) => (isRaw(m) ? bare(m) : m)).filter((m: unknown) => { if (!gone(m) || ((m as Raw).replies as unknown[] | undefined)?.length) return true; if (answers(m as Raw)) { kept = true; return true; } out++; return false; }) } : {}) };
  return { card: out ? card : t, out, kept };
}

interface Made { card: Raw; swept: Swept; marks: PutBackMarks; his: number; way: OnItsWay; /** In sight, for a card there hangs under it. */ inSight?: true; shows: boolean; elsewhere: number; kept: boolean; sharesNumber: boolean; numberTaken: boolean; counts: ShapeCounts; open: ShapeCounts; waits?: Unanswered }
const howOf = (acted: unknown): string | undefined => (isRaw(acted) && typeof acted.how === 'string' ? acted.how : undefined);
/** `r` with the later mark `acted` another side of its history has. An act of his own stays, and only one of his own takes the place of a mark there. What he marked unread again, or put aside, stays so unless he acted on it after that. */
function withMark(r: Raw, acted: Raw): Raw {
  const his = hisOwnAct(howOf(acted));
  if (hisOwnWait(r)) {
    const { unread, snoozed, ...rest } = r, since = [unread, snoozed].map((x) => (isRaw(x) ? String(x.at) : '')).sort().pop()!;
    return his && String(acted.at) > since ? { ...rest, acted } : r;
  }
  return !isRaw(r.acted) || (his && !hisOwnAct(howOf(r.acted))) ? { ...r, acted } : r;
}
function withMarks(t: Raw, marks: Swept['marks']): Raw {
  if (!marks) return t;
  const by = new Map(marks.map((m) => [m.reply, m.acted]));
  return withHeads(t, (h) => (repliesIn(h).some((r) => by.has(String(r.id))) ? { ...h, replies: (h.replies as unknown[]).map((r) => { const acted = isRaw(r) ? by.get(String(r.id)) : undefined; return acted ? withMark(r as Raw, acted) : r; }) } : h));
}
/** Every time and name a card is stored by is there, in the database too: one without would stop the write of its whole task. */
const storable = (t: OrgThread): boolean => [t.id, t.state, t.createdAt, t.updatedAt, ...t.messages.flatMap((m) => [m.id, m.at])].every((x) => typeof x === 'string' && !!x);
/** The cards of one node as they are to stand, or why one is not written. Each is taken in as any threads file is, old forms made today's (threads-model.ts normalizeThreads). `on`: what stands now and what comes back with them. */
async function make(node: string, its: readonly Swept[], texts: ReadonlyMap<string, Raw>, on: Standing, steps: (t: OrgThread, now: number) => OrgThread, now: number, at: string, asked: ReadonlySet<string>): Promise<{ made: Made[]; left: LeftOut[] }> {
  const lang = await walnutLetterLanguage(), { stored, read: asStored } = await storedThreads(node), here = threadsOf(stored), numbers = new Set<unknown>(here.map((t) => t.tno).filter((n) => n !== undefined));
  const read: Read = (t) => asStored(normalizeThreads({ version: 1, taskId: node, threads: [structuredClone(t)] }, node, lang).threads[0]);
  const requests = new Set<unknown>(here.flatMap((t) => headsOf(t).map((h) => h as Raw).filter((h) => !h.reqNode || h.reqNode === node).map((h) => h.req)).filter((n) => n !== undefined));
  await loadNumberMarks(node);
  // The next numbers of the node: a card with none yet, whose question is filed as its message here, takes some. Kept with the write (writeNode).
  let marks = numberMarksNow(node);
  const past = (cards: readonly Raw[]): void => { const { max, tno } = highest(cards, node); marks = { req: Math.max(marks.req, max + 1), thread: Math.max(marks.thread, tno + 1) }; };
  past([...here, ...its.flatMap((s): Raw[] => { const t = texts.get(s.id); return t ? [t] : []; })]);
  const made: Made[] = [], left: LeftOut[] = [], shown = wouldShow(here, its.flatMap((s): Raw[] => { const t = texts.get(s.id); return t ? [t] : []; }));
  for (const swept of its) {
    const text = texts.get(swept.id);
    await yieldLoopTurn();
    if (!text) { left.push({ swept, why: 'unreadable' }); continue; }
    const had = messageIds(text).length, { card: rest, out: elsewhere, kept } = withoutStanding(withMarks(text, swept.marks), on);
    if (had && !messageIds(rest).length && !(isRaw(rest.opener) && storedReplies(rest).length)) { left.push({ swept, why: 'nothing_left' }); continue; }
    const shared = (t2: Raw): unknown[] => headsOf(t2).map((h) => h as Raw).filter((h) => !h.reqNode || h.reqNode === node).map((h) => h.req).filter((n) => n !== undefined), t = readBy(read, rest);
    // What no reader would get is not written as if it stood: one that lost a message or its first post on the way in, or has no time at all.
    if (!t || !storable(t) || (isRaw(rest.opener) && !!saidKey(rest.opener.text) && !t.opener) || new Set(messageIds(rest)).size > new Set(messageIds(t as unknown as Raw)).size) { left.push({ swept, why: 'unreadable' }); continue; }
    const after = steps(t, now), asOpen = opened(readBy(read, after) ?? after), open = countThread(after, asOpen, now), { made: over, marks: ends, stuck, his, way } = putBackOver(after, at, now, node, marks), marked = JSON.parse(JSON.stringify(over)) as Raw;
    const numberTaken = marked.tno !== undefined && numbers.has(marked.tno), { tno: _tno, ...unnumbered } = marked, card = numberTaken ? unnumbered : marked;
    const is = readBy(read, card);
    if (!is) { left.push({ swept, why: 'unreadable' }); continue; }
    const shows = shown.get(swept.id) ?? (stuck.length ? 'not_ended' : undefined);
    if (shows && (!asked.has(swept.id) || shows === 'card_above_it')) { left.push({ swept, why: 'would_show', open, shows, stuck }); continue; }
    numbers.add(card.tno);
    standsToo(on, card);
    const reopened = showsReopened(is, now, node, marks);
    past([card]);
    made.push({ card, swept, marks: ends, his, way, shows: !!(reopened.rest.length || reopened.asked.length), elsewhere, kept, sharesNumber: shared(card).some((n) => requests.has(n)), numberTaken, counts: countThread(card, is, now), open, ...waitsOn(asOpen, swept, node, t.closed) });
  }
  // In sight for what hangs under it: marked as every write marks such a card (thread-layers.ts parentsKept), or the database would not list it.
  const sight = new Set(sightOf([...here, ...made.map((m) => m.card)]));
  for (const m of made) if (sight.has(m.swept.id)) { m.inSight = true; m.card.holds = true; }
  return { made, left };
}
/** Of `back`, those that would be in sight beside `here`, for a card in sight hangs under them, straight or through others of them. */
function wouldShow(here: readonly Raw[], back: readonly Raw[]): Map<string, WouldShow> {
  const view = new Set(sightOf(here)), there = new Map(here.map((t) => [String(t.id), t])), its = new Map(back.map((t) => [String(t.id), t])), out = new Map<string, WouldShow>();
  const above = (t: Raw): string => (isRaw(t.branchOf) ? String(t.branchOf.id) : '');
  for (const t of here) {
    if (!view.has(t.id)) continue;
    const chain: string[] = [];
    let up = above(t);
    for (; its.has(up) && !chain.includes(up); up = above(its.get(up)!)) chain.push(up);
    const why: WouldShow = there.has(up) && !view.has(up) ? 'card_above_it' : 'card_under_it';
    for (const id of chain) out.set(id, why);
  }
  return out;
}
/** The messages of the user on `t`, as if it were open, that nobody answered. */
function waitsOn(t: OrgThread, { id, closed }: Swept, node: string, by: OrgThread['closed']): { waits?: Unanswered } {
  const ids = new Set(unansweredOf(t as unknown as Status5Thread)), asked = [...t.messages, ...(t.opener ? [t.opener] : [])].filter((m) => m.id !== undefined && ids.has(m.id)).map((m) => m.at).sort();
  return ids.size ? { waits: { thread: id, node, messages: ids.size, asked: asked.at(-1) ?? '', closed, by: by?.by ?? '', how: by?.how ?? '' } } : {};
}
const byNode = (cards: readonly Swept[]): Map<string, Swept[]> => { const by = new Map<string, Swept[]>(); for (const c of cards) by.set(c.node, [...(by.get(c.node) ?? []), c]); return by; };

interface Plan { version: 1; at: string; history?: string; cards: Swept[] }
interface Written { version: 1; at: string; dry: string; /** By node, what each card was written as; before the write, so a run cut short is known. */ nodes: Record<string, { copy: string; cards: Record<string, string> }>; undone?: string }

export interface SweptAsk { dryRun?: boolean; dryRunAt?: string; /** Only these nodes are looked at, in a dry run; only these cards written, of a dry run's. */ nodes?: readonly string[]; threads?: readonly string[]; history?: string; by?: string }
export const sweptBack = (o: SweptAsk): Promise<SweptReport> => alone(() => run(o));
async function run(o: SweptAsk): Promise<SweptReport> {
  const t0 = Date.now(), at = new Date(t0).toISOString(), plan = o.dryRun ? null : await planOf(o.dryRunAt, t0);
  const unknown = plan && o.threads?.filter((id) => !plan.cards.some((c) => c.id === id));
  if (unknown?.length) throw new ShapeRefused(404, 'unknown_thread', `Not among the cards of that dry run: ${unknown.slice(0, LISTED).join(', ')}`);
  const nodes = (await threadTaskIds()).sort(), is = await look(nodes), steps = await throughSteps();
  // A card of a task that cannot be read just now would look gone, and come back beside itself.
  if (is.failed.length) throw new ShapeRefused(409, 'unreadable_tasks', `Nothing was looked for: the threads of these tasks cannot be read now: ${is.failed.slice(0, LISTED).join(', ')}.`);
  const found = plan ? null : await findSwept({ now: t0, on: is.on, ...(o.nodes ? { nodes: o.nodes } : {}), ...(o.history ? { history: o.history } : {}), deadline: t0 + LOOK_MS, stopping: notStopping });
  // One that came back since the dry run is there: it is not written twice.
  const cards = (found?.cards ?? plan!.cards).filter((c) => !is.on.cards.has(c.id) && (plan ? (o.threads ? o.threads.includes(c.id) : !c.unsure) : true));
  const unsure = cards.filter((c) => c.unsure).map((c) => c.id);
  const out: SweptReport = {
    step: 'swept_back', dry_run: !!o.dryRun, at, ms: 0, backup: BACKUP, cards: { back: 0, nodes: 0, most_on_one: 0, nodes_new: 0, within_week: listed(found?.within_week ?? []), first: [] },
    left: { would_show: withUnread([]), nothing_left: listed([]), unreadable: listed([]) }, unread: withUnread([]), put_back: { replies: 0, questions: 0, posts: 0 }, his_marks: [], shows_at_reopen: [], on_their_way: { not_sent: [], queued: [], of_agents: 0 }, put_in_sight: [], on_them: { messages: 0, characters: 0, elsewhere: 0, kept_for_its_answer: [], number_taken: [], number_on_two: [], parent_gone: [], waiting_for_an_answer: 0 }, unanswered: { cards: [], closed_by: {}, newest: null },
    others: Object.fromEntries(Object.entries(found?.others ?? {}).map(([k, ids]) => [k, listed(ids)])) as SweptReport['others'], messages_missing: listed(found?.messages_missing ?? []), missing_by_kind: missingByKind(found?.messages_missing ?? []), open_gone: found?.open_gone ?? [], unsure: listed(unsure),
    before: is.counts, after: is.counts, in_sight: { before: is.inSight, after: is.inSight }, git: found?.git ?? { here: true, logs: 0, versions: 0, failed: 0, looks: 0 }, nodes_looked_at: found?.nodes ?? 0, not_reached: found?.not_reached ?? [], failed: [],
  };
  const asked = new Set(plan ? o.threads : []);
  const wrote: Written = { version: 1, at, dry: plan?.at ?? at, nodes: {} }, left: LeftOut[] = [], done: Made[] = [];
  for (const [node, all] of byNode(cards.filter((c) => plan || !c.unsure))) {
    try {
      notStopping();
      if (plan) { await beforeWrite?.(node); await lookAgain(is.on, is.versions); }
      const its = plan ? all.filter((c) => !is.on.cards.has(c.id)) : all;
      if (!its.length) continue;
      const texts = await readSwept(its, plan ? plan.history : o.history), m = await make(node, its, texts, is.on, steps, t0, at, asked);
      left.push(...m.left);
      if (!m.made.length) continue;
      if (plan && !(await writeNode(node, m.made, wrote))) { out.failed.push(node); break; }
      done.push(...m.made);
      if (plan) is.versions.set(node, await threadsVersion(node));
      out.cards.nodes++; out.cards.most_on_one = Math.max(out.cards.most_on_one, m.made.length); if (!nodes.includes(node)) out.cards.nodes_new++;
    } catch (err) {
      // What was written before stays, and the answer says by which time it is taken back (so does sweptWrites).
      if (!plan) throw err;
      log.task.warn('org threads: putting deleted cards back stopped on the way', { node, error: err instanceof Error ? err.message : String(err) });
      out.failed.push(node);
      break;
    }
  }
  out.cards.back = done.length; out.cards.first = done.slice(0, LISTED).map((m) => m.swept.id);
  const ids = (why: Left): string[] => left.filter((x) => x.why === why).map((x) => x.swept.id);
  out.left = { would_show: withUnread(left.filter((x) => x.why === 'would_show')), nothing_left: listed(ids('nothing_left')), unreadable: listed(ids('unreadable')) };
  out.unread = withUnread(done.filter(({ open }) => open.unread || open.decisions));
  for (const k of ['replies', 'questions', 'posts'] as const) out.put_back[k] = done.reduce((n, m) => n + m.marks[k], 0);
  out.shows_at_reopen = done.filter((m) => m.shows).map((m) => m.swept.id);
  const words = (k: 'unsent' | 'queued'): Words[] => done.filter((m) => m.way[k]).map((m) => ({ thread: m.swept.id, node: m.swept.node, messages: m.way[k] }));
  out.on_their_way = { not_sent: words('unsent'), queued: words('queued'), of_agents: done.reduce((n, m) => n + m.way.agents, 0) };
  out.put_in_sight = done.filter((m) => m.inSight).map((m) => m.swept.id);
  out.his_marks = done.filter((m) => m.his).map((m) => m.swept.id);
  const sum = done.reduce((n, m) => added(n, m.counts), NO_COUNTS);
  out.on_them = { messages: sum.messages, characters: sum.characters, elsewhere: done.reduce((n, m) => n + m.elsewhere, 0), kept_for_its_answer: done.filter((m) => m.kept).map((m) => m.swept.id), number_taken: done.filter((m) => m.numberTaken).map((m) => m.swept.id), number_on_two: done.filter((m) => m.sharesNumber).map((m) => m.swept.id), parent_gone: done.filter((m) => isRaw(m.card.branchOf) && !is.on.cards.has(String(m.card.branchOf.id)) && !done.some((d) => d.swept.id === (m.card.branchOf as Raw).id)).map((m) => m.swept.id), waiting_for_an_answer: done.reduce((n, m) => n + m.open.unanswered, 0) };
  const waits = done.flatMap((m) => m.waits ?? []).sort((a, b) => (a.asked < b.asked ? 1 : -1));
  out.unanswered = { cards: waits, closed_by: {}, newest: waits[0]?.asked ?? null };
  for (const { by } of waits) { const who = by.replace(/:.*/, ''); out.unanswered.closed_by[who] = (out.unanswered.closed_by[who] ?? 0) + 1; }
  // A write is counted from the store again, a dry run from what it would put.
  const now = plan ? await threadTaskIds().then((ns) => look(ns.sort())).catch(() => null) : null;
  out.after = now?.counts ?? added(is.counts, sum); out.in_sight.after = now?.inSight ?? is.inSight + out.put_in_sight.length;
  if (!plan) await writeJsonFile(named(at, 'dry'), { version: 1, at, ...(o.history ? { history: o.history } : {}), cards } satisfies Plan, { durable: true });
  out.ms = Date.now() - t0;
  log.task.info('org threads: cards an older release deleted, put back', { by: o.by, dryRun: out.dry_run, cards: out.cards.back, nodes: out.cards.nodes, unread: out.unread.count, failed: out.failed.length, notReached: out.not_reached.length, looks: out.git.looks, ms: out.ms });
  return out;
}

async function planOf(dryAt: string | undefined, now: number): Promise<Plan> {
  if (!dryAt || !follows(dryAt, dryAt, now)) throw dryRunFirst();
  const plan = await readJsonFile<Plan | null>(named(dryAt, 'dry'), null, { readErrors: 'throw' });
  if (plan?.at !== dryAt) throw dryRunFirst();
  return plan;
}

/** The write of a node would not hold: nothing of it is written. */
const notHeld = new Error('the cards do not stand as written');
/** What happens before a node's write, in a test. */
let beforeWrite: ((node: string) => Promise<void>) | null = null;
export const _beforeSweptWriteForTesting = (fn: typeof beforeWrite): void => { beforeWrite = fn; };

/** One node copied, written and read back under its own lock. False: it did not hold, and is as it was. */
async function writeNode(node: string, made: readonly Made[], wrote: Written): Promise<boolean> {
  const cards = made.map((m) => m.card), ids = new Set(cards.map((c) => String(c.id))), come = new Set(made.flatMap((m) => (m.inSight ? [m.swept.id] : [])));
  for (let i = 0; i < TRIES; i++) {
    const { stored, read } = await storedThreads(node), was = hashOf(stored), copy = `${node}.${wrote.at.replace(/[:.]/g, '-')}.json`;
    await writeCopy(path.join(dir(), copy), JSON.stringify(stored ?? null));
    wrote.nodes[node] = { copy, cards: Object.fromEntries(cards.map((c) => [String(c.id), readHash(c, read)])) };
    await writeJsonFile(named(wrote.at, 'written'), wrote, { durable: true });
    // Before the cards stand: no number of theirs is given in between.
    const { max: req, tno } = highest(cards, node);
    await loadNumberMarks(node); advanceNumberMarks(node, { req: req + 1, thread: tno + 1 }); await keepNumberMarks(node, { req: req + 1, thread: tno + 1 });
    let moved = false;
    try {
      await rewriteThreads(node, (cur) => {
        moved = hashOf(cur) !== was;
        if (moved) return null;
        const threads = threadsOf(cur), all = [...threads, ...cards], others = new Map(threads.map((t) => [t.id, hashOf(t)]));
        if (threads.some((t) => ids.has(String(t.id))) || !same(sightOf(all).filter((x) => !come.has(String(x))), sightOf(threads))) throw notHeld;
        return { file: { version: 1, taskId: node, ...(cur as object | null), threads: [...(Array.isArray((cur as Raw | null)?.threads) ? (cur as Raw).threads as unknown[] : []), ...cards] }, ids, holds: (is) => {
          const now = new Map(threadsOf(is).map((t) => [t.id, hashOf(t)]));
          if (now.size !== others.size + cards.length || ![...others].every(([id, h]) => now.get(id) === h) || !cards.every((c) => now.get(c.id) === hashOf(c))) throw notHeld;
        } };
      });
    } catch (err) { if (err !== notHeld) throw err; break; }
    if (!moved) return true;
  }
  delete wrote.nodes[node];
  await writeJsonFile(named(wrote.at, 'written'), wrote, { durable: true });
  return false;
}
/** The highest numbers these cards hold: what is given next is higher (thread-numbers.ts). */
const highest = (cards: readonly Raw[], node: string): { max: number; tno: number } => {
  const of = (xs: unknown[]): number => xs.reduce<number>((n, x) => (typeof x === 'number' && Number.isSafeInteger(x) ? Math.max(n, x) : n), 0);
  return { max: of(cards.flatMap((c) => headsOf(c).map((h) => h as Raw).filter((h) => !h.reqNode || h.reqNode === node).map((h) => h.req))), tno: of(cards.map((c) => c.tno)) };
};

/** The writes that stand, a run cut short too, each by the `at` that takes it back. */
export async function sweptWrites(): Promise<Array<{ at: string; nodes: number; cards: number }>> {
  const names = (await fs.readdir(dir()).catch(() => [] as string[])).filter((n) => /^written\..*\.json$/.test(n)).sort(), out: Array<{ at: string; nodes: number; cards: number }> = [];
  for (const n of names) {
    const w = await readJsonFile<Written | null>(path.join(dir(), n), null).catch(() => null);
    const nodes = w && !w.undone ? Object.values(w.nodes) : [];
    if (nodes.length) out.push({ at: w!.at, nodes: nodes.length, cards: nodes.reduce((sum, x) => sum + Object.keys(x.cards).length, 0) });
  }
  return out;
}

const without = (all: ShapeCounts, out: ShapeCounts): ShapeCounts => Object.fromEntries(COUNTED.map((k) => [k, all[k] - out[k]])) as unknown as ShapeCounts;
/** The cards the write that answered this `at` put back, taken out again. */
export const takeSweptBack = (written: string, o: { dryRun?: boolean; by?: string } = {}): Promise<SweptTaken> => alone(async () => {
  const file = named(written, 'written'), wrote = await readJsonFile<Written | null>(file, null, { readErrors: 'throw' });
  if (wrote?.at !== written || wrote.undone) throw new ShapeRefused(404, 'unknown_write', `No write of swept_back at ${written} stands: never made, or taken back already.`);
  const at = new Date().toISOString(), before = (await look((await threadTaskIds()).sort())).counts, stay: string[] = [];
  let back = 0, gone = 0, out = NO_COUNTS;
  for (const [node, { cards }] of Object.entries(wrote.nodes)) {
    notStopping();
    const { stored, read } = await storedThreads(node), asPut = (t: Raw): boolean => readHash(t, read) === cards[String(t.id)];
    const take = (cur: unknown): { threads: unknown[]; ids: Set<string>; stays: string[]; gone: number; counts: ShapeCounts } => {
      const threads = threadsOf(cur), its = threads.filter((t) => cards[String(t.id)] !== undefined), rest = threads.filter((t) => !asPut(t));
      const held = new Set(rest.flatMap((t) => [isRaw(t.branchOf) && String(t.branchOf.at) > written ? String(t.branchOf.id) : '', isRaw(t.mergedInto) ? String(t.mergedInto.id) : '']));
      const ids = new Set(its.filter((t) => asPut(t) && !held.has(String(t.id))).map((t) => String(t.id)));
      return { threads: ((cur as Raw | null)?.threads as unknown[] ?? []).filter((t) => !isRaw(t) || !ids.has(String(t.id))), ids, stays: its.map((t) => String(t.id)).filter((id) => !ids.has(id)), gone: Object.keys(cards).length - its.length, counts: its.filter((t) => ids.has(String(t.id))).reduce<ShapeCounts>((n, t) => added(n, countOf(t, read, Date.now())), NO_COUNTS) };
    };
    let did = take(stored);
    if (!o.dryRun) await rewriteThreads(node, (cur) => { did = take(cur); return did.ids.size ? { file: { ...(cur as object), threads: did.threads }, ids: did.ids } : null; });
    back += did.ids.size; gone += did.gone; out = added(out, did.counts); stay.push(...did.stays);
    await yieldLoopTurn();
  }
  if (!o.dryRun) await writeJsonFile(file, { ...wrote, undone: at }, { durable: true });
  const after = o.dryRun ? without(before, out) : (await look((await threadTaskIds()).sort())).counts;
  log.task.info('org threads: cards put back were taken out again', { by: o.by, dryRun: !!o.dryRun, written, back, stay: stay.length, gone });
  return { step: 'swept_back', dry_run: !!o.dryRun, at, written, taken_back: back, stay: listed(stay), gone_since: gone, before, after };
});
