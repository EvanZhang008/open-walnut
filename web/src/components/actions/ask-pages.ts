/**
 * A task's asks, one page each. The block under a task's row shows ONE ask at a time, with its own
 * title, description, options and box, never mixed with another ask's; left and right page through
 * the others.
 *
 * Each page is answered on its own. One answered here stays where it was, marked answered with what
 * was said, until no open ask is left; a failed send makes it open again. Where the block stands (the
 * page it shows, what was answered here) is kept per task for this page's life, one record for every
 * place that draws the task's asks (its row and its session's strip show the same page and the same
 * marks), so a status push, a row moving between sections or a strip opening again finds it as it was.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { ActionItem } from '@open-walnut/user-status';
import { sameQuestion } from '../../../../src/core/asks-through-turn';
import { onTasksHeard } from '@/api/task-heard';
import { useLeanCallback } from '@/hooks/useLeanCallback';

/** What names an item's question, the same while the item goes by its words (ActionItem.decision). */
export const questionOf = (i: Pick<ActionItem, 'id' | 'decision'>): string => i.decision ?? i.id;

/** One ask answered from here: the item as it was, what was said, its place among the pages, and
 *  the other asks shown with it (it stays only beside one of them: a later ask starts afresh).
 *  `gone`: the status has dropped it since, so the same id coming back is a new ask; who saw it leave, see `AsksBy`. `onCard`: on the thread card that held it.
 *  `press`: his answer's own number, the same however the mark is rewritten; `knownAt`: when this was last learnt (his press, then the status that
 *  dropped it, performance.now): a read asked for before that tells nothing of it. */
export interface AnsweredAsk { item: ActionItem; said?: string; index: number; peers: readonly string[]; gone?: AsksBy; onCard?: true; press?: number; knownAt?: number }
/** Whose word a task's asks are: a status as it was `heard`, or the rows as `drawn`. A drawing can come after a newer status and still
 *  hold the older rows: an ask in it is back only when a drawing had seen it leave. And rows with no status yet draw no ask, which drops
 *  none: a drawing sees one leave only once a status was heard that dropped it. */
export type AsksBy = 'heard' | 'drawn';
/** The page shown: its ask, and where it was (a page that left gives its place to the next). */
export interface AskPageAt { id: string; index: number }
interface Kept { at?: AskPageAt; answered: Readonly<Record<string, AnsweredAsk>> }

const ALL = () => true;

/** Asked anew since, by the records alone: its report began to ask it later, or another refused close left it for him. No block draws a
 *  task that asks nothing, so none saw it leave: its same words read as answered until a reload. */
const askedAnew = (was: ActionItem, now: ActionItem): boolean =>
  (!!was.since && !!now.since && now.since > was.since) || (!!was.hold && !!now.hold && now.hold !== was.hold && !(was.hold === was.id && now.hold === now.id));

/** A mark that no longer holds: its id is asked again (back after the status dropped it, asked anew,
 *  or the same id reworded). That ask is a new one, open. */
function stale(mark: AnsweredAsk, now: ActionItem | undefined, by: AsksBy): boolean {
  const back = by === 'heard' ? !!mark.gone : mark.gone === 'drawn';
  return !!now && (back || askedAnew(mark.item, now) || now.summary !== mark.item.summary || (now.detail ?? '') !== (mark.item.detail ?? ''));
}

/** The marks that still hold for these items, each under the id its ask goes by now: the decision's, or its words' once a later turn ran (asks-through-turn.ts sameQuestion). */
export function liveMarks(items: readonly ActionItem[], answered: Readonly<Record<string, AnsweredAsk>>, by: AsksBy = 'drawn'): Record<string, AnsweredAsk> {
  const byId = new Map(items.map((i) => [i.id, i]));
  return Object.fromEntries(Object.entries(answered).flatMap(([id, a]) => {
    const now = byId.get(id) ?? items.find((i) => !answered[i.id] && sameQuestion(i, a.item));
    return stale(a, now, by) ? [] : [now && now.id !== id ? [now.id, { ...a, item: now }] as const : [id, a] as const];
  }));
}

/** The pages: the task's asks in their order, with the ones answered here kept at their place.
 *  `accepts`: the asks this place shows at all (a session's top leaves out the ones that are
 *  threads); a kept page it would not show stays out. */
export function pagesOf(items: readonly ActionItem[], answered: Readonly<Record<string, AnsweredAsk>>, accepts: (item: ActionItem) => boolean = ALL): ActionItem[] {
  const open = new Set(items.map((i) => i.id));
  const pages = [...items];
  const gone = Object.values(answered)
    .filter((a) => !open.has(a.item.id) && a.peers.some((id) => open.has(id)) && accepts(a.item))
    .sort((x, y) => x.index - y.index);
  // After the last page that came before it when it was answered: the same place in every list,
  // whichever asks a place leaves out.
  for (const a of gone) {
    const before = new Set(a.peers.slice(0, a.index));
    let at = 0;
    pages.forEach((p, j) => { if (before.has(p.id)) at = j + 1; });
    pages.splice(at, 0, a.item);
  }
  return pages;
}

/** The page to show: the one kept, else the one now at its place, never past the last. */
export function pageIndex(ids: readonly string[], at: AskPageAt | undefined): number {
  if (!ids.length || !at) return 0;
  const i = ids.indexOf(at.id);
  return i >= 0 ? i : Math.min(Math.max(at.index, 0), ids.length - 1);
}

/** True while a page still waits on the user: with none left the block has nothing to show. */
export function anyOpen(pages: readonly ActionItem[], answered: Readonly<Record<string, AnsweredAsk>>): boolean {
  return pages.some((p) => !answered[p.id]);
}

/** The open page a folded place leads with: the one shown when it still waits on the user, else the
 *  next open one after it (from the first again past the last); -1 with none open. `waits`: the
 *  unanswered pages that count at all (a folded line leaves out the snoozed ones). */
export function openPageFrom(pages: readonly ActionItem[], answered: Readonly<Record<string, AnsweredAsk>>, index: number, waits: (item: ActionItem) => boolean = ALL): number {
  for (let k = 0; k < pages.length; k++) {
    const j = (index + k) % pages.length;
    if (!answered[pages[j]!.id] && waits(pages[j]!)) return j;
  }
  return -1;
}

let presses = 0;
/** His answer, now. */
const pressed = (): Required<Pick<AnsweredAsk, 'press' | 'knownAt'>> => ({ press: ++presses, knownAt: performance.now() });

const KEPT_MAX = 300;
const NONE: Kept = { answered: {} };
const kept = new Map<string, Kept>();
const heard = new Set<() => void>();
const hear = (l: () => void) => { heard.add(l); return () => { heard.delete(l); }; };
function keep(taskId: string, next: Kept): void {
  kept.delete(taskId);
  kept.set(taskId, next);
  if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!);
  for (const l of [...heard]) l();
}

/**
 * Keep a task's record true to its status, `all` its asks now: a mark whose ask was dropped learns it is gone (so the same id asked
 * again is new), and a mark that no longer holds is dropped for good. Told by the block that draws the asks and by every status the
 * page hears, an event or a read (api/task-heard.ts), with when it was asked for (`asOf`): a task that asks nothing has no block, and an answer taken back before the task read it would
 * bring the question back as answered until a reload.
 */
export function noteAsksNow(taskId: string, all: readonly ActionItem[], by: AsksBy = 'heard', asOf: number = performance.now()): void {
  const cur = kept.get(taskId);
  if (!cur) return;
  const open = new Set(all.map((i) => i.id));
  const known = Object.fromEntries(Object.entries(cur.answered).filter(([, a]) => asOf < (a.knownAt ?? -Infinity)));
  const live = { ...liveMarks(all, Object.fromEntries(Object.entries(cur.answered).filter(([id]) => !known[id])), by), ...known };
  let changed = Object.keys(live).length !== Object.keys(cur.answered).length || Object.keys(live).some((id) => !cur.answered[id]);
  const next: Record<string, AnsweredAsk> = {};
  for (const [id, a] of Object.entries(live)) {
    if (!known[id] && !open.has(id) && a.gone !== 'drawn' && a.gone !== by && (by === 'heard' || a.gone)) { next[id] = { ...a, gone: by, ...(by === 'heard' ? { knownAt: asOf } : {}) }; changed = true; } else next[id] = a;
  }
  if (changed) keep(taskId, { ...cur, answered: next });
}

onTasksHeard((taskId, asks, asOf) => noteAsksNow(taskId, asks, 'heard', asOf));

/** What is marked answered for a task now (its block reads it; tests too). */
export const answeredMarksOf = (taskId: string): Readonly<Record<string, AnsweredAsk>> => (kept.get(taskId) ?? NONE).answered;

/**
 * An ask answered from a place that is not the task's own block: the thread card that holds it
 * (org/ThreadAskCard.tsx). The same mark the block writes, so when the row draws the ask again (the
 * thread stops holding it once a reply is written there, and the status keeps the ask until the
 * task's turn moves it) the block reads it answered, never as an open question with its buttons
 * back. This matters most while the session's host is away: the turn cannot move, so without the
 * mark the answered ask would return under the row as a plain card. Returns the undo for a send
 * that failed.
 */
export function markAskAnswered(taskId: string, item: ActionItem, all: readonly ActionItem[], said?: string): () => void {
  const cur = kept.get(taskId) ?? NONE;
  const ids = all.map((i) => i.id);
  const index = Math.max(ids.indexOf(item.id), 0);
  const mark: AnsweredAsk = { item, index, onCard: true, ...pressed(), peers: ids.filter((id) => id !== item.id), ...(said?.trim() ? { said: said.trim() } : {}) };
  keep(taskId, { at: { id: item.id, index }, answered: { ...cur.answered, [item.id]: mark } });
  return () => {
    const now = kept.get(taskId);
    const rest = Object.entries(now?.answered ?? {}).filter(([, a]) => a.press !== mark.press);
    if (now && rest.length < Object.keys(now.answered).length) keep(taskId, { ...now, answered: Object.fromEntries(rest) });
  };
}

/** Whether an ask of the task still asks him, for a place beside its thread's cards (the strip above a chat): one he answered on such a card stands there, and is no page here. */
export function useAsksStill(taskId: string, all: readonly ActionItem[]): (item: ActionItem) => boolean {
  const read = () => kept.get(taskId) ?? NONE;
  const marks = liveMarks(all, useSyncExternalStore(hear, read, read).answered);
  return (item) => !marks[item.id]?.onCard;
}

export interface AskPages {
  pages: ActionItem[];
  index: number;
  /** The page chosen last, by him or another place of the task; none chose one yet. */
  at: string | undefined;
  answered: Readonly<Record<string, AnsweredAsk>>;
  /** One page on (+1) or back (-1); false at either end. */
  go: (delta: number) => boolean;
  show: (id: string) => void;
  /** Answered from here: kept, marked, with what was said. */
  answer: (item: ActionItem, said?: string) => void;
  /** Its send failed: open again where it is (the page shown does not change). */
  reopen: (id: string) => void;
}

/** `all`: every ask of the task's status (what a mark is judged against, the same in every place);
 *  `accepts`: the ones this place shows. */
export function useAskPages(taskId: string, all: readonly ActionItem[], accepts: (item: ActionItem) => boolean = ALL): AskPages {
  const items = accepts === ALL ? all : all.filter(accepts);
  const read = () => kept.get(taskId) ?? NONE;
  const stored = useSyncExternalStore(hear, read, read);
  const marks = liveMarks(all, stored.answered);
  const now: Kept = { ...stored, answered: marks };
  const pages = pagesOf(items, marks, accepts);
  const ids = all.map((i) => `${i.id}\t${i.summary}\t${i.since ?? ''}\t${i.hold ?? ''}`).join('\n');
  useEffect(() => noteAsksNow(taskId, all, 'drawn'), [taskId, ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const index = pageIndex(pages.map((p) => p.id), now.at);
  const write = (next: Kept) => keep(taskId, next);
  // Stable, and each call reads the latest render's pages and place (useLeanCallback).
  const go = useLeanCallback((delta: number): boolean => {
    const to = Math.min(Math.max(index + delta, 0), pages.length - 1);
    if (to === index || !pages[to]) return false;
    write({ ...now, at: { id: pages[to]!.id, index: to } });
    return true;
  }, []);
  const show = useLeanCallback((id: string) => {
    const i = pages.findIndex((p) => p.id === id);
    write({ ...now, at: { id, index: Math.max(i, 0) } });
  }, []);
  const answer = useLeanCallback((item: ActionItem, said?: string) => {
    const i = Math.max(pages.findIndex((p) => p.id === item.id), 0);
    const peers = pages.map((p) => p.id).filter((id) => id !== item.id);
    write({ at: { id: item.id, index: i }, answered: { ...now.answered, [item.id]: { item, index: i, peers, ...pressed(), ...(said?.trim() ? { said: said.trim() } : {}) } } });
  }, []);
  const reopen = useLeanCallback((id: string) => {
    // A send that fails late, while another page is shown, never changes the page: it says
    // "1 not sent" and the failed one shows its reason when it is opened.
    const { [id]: _gone, ...rest } = now.answered;
    write({ ...now, answered: rest });
  }, []);
  return { pages, index, at: now.at?.id, answered: now.answered, go, show, answer, reopen };
}
