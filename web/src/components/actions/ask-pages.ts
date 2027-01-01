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
 *
 * The page on show stays while he is on it (org/on-card.ts), until HE moves on (its answer, its snooze, the arrows, the key to what
 * waits, the card left): an ask that comes meanwhile only adds to the count. One the task asks no more while he looks at it stands as it stood, marked `over`, and
 * answers nothing: the next one in its place took a press already on its way (2027-01-01). The card of a thread above a chat has
 * the same rule (org/top-stays.ts).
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
export interface AnsweredAsk { item: ActionItem; said?: string; index: number; peers: readonly string[]; gone?: AsksBy; onCard?: true; press?: number; knownAt?: number; /** He did not answer it: the task asks it no more, and it stood before him as it went. */ over?: true }
/** Whose word a task's asks are: a status as it was `heard`, or the rows as `drawn`. A drawing can come after a newer status and still
 *  hold the older rows: an ask in it is back only when a drawing had seen it leave. And rows with no status yet draw no ask, which drops
 *  none: a drawing sees one leave only once a status was heard that dropped it. */
export type AsksBy = 'heard' | 'drawn';
/** The page shown: its ask, and where it was (a page that left gives its place to the next). */
export interface AskPageAt { id: string; index: number }
/** One block that draws the task's asks (its row, the strip above its chat): the open ask it has on show, the other asks it has seen beside it, and whether he is on its card (`since`: org/on-card.ts). */
interface Stand { item: ActionItem; index: number; peers: readonly string[]; on: (since?: number) => boolean }
interface Kept { at?: AskPageAt; answered: Readonly<Record<string, AnsweredAsk>>; /** By block. Each writes and takes back only its own, and all are judged by the task's asks: two that wrote one record over each other took the page down (2027-01-01). */ stands?: ReadonlyMap<object, Stand> }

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

/** The very question he read: a question of the task in other words, or with other choices, is another one under his hand, whatever its id. */
const asRead = (a: ActionItem, b: ActionItem): boolean => (a.kind !== 'ask' && a.kind !== 'choice') || (a.summary === b.summary && (a.options ?? []).map((o) => o.label).join('\n') === (b.options ?? []).map((o) => o.label).join('\n'));
const WAS = '~was';
/** The ask as he read it, a page of its own beside what the task asks now under the same id. */
const wasOf = (i: ActionItem): ActionItem => ({ ...i, id: `${i.id}${WAS}`, decision: questionOf(i) });
/** That it is over stands while the task does not ask it again as he read it. */
const overStill = (a: AnsweredAsk, all: readonly ActionItem[]): boolean => !all.some((i) => questionOf(i) === questionOf(a.item) && asRead(i, a.item));

/** The marks that still hold for these items, each under the id its ask goes by now: the decision's, or its words' once a later turn ran (asks-through-turn.ts sameQuestion). */
export function liveMarks(items: readonly ActionItem[], answered: Readonly<Record<string, AnsweredAsk>>, by: AsksBy = 'drawn'): Record<string, AnsweredAsk> {
  const byId = new Map(items.map((i) => [i.id, i]));
  return Object.fromEntries(Object.entries(answered).flatMap(([id, a]) => {
    if (a.over && id.endsWith(WAS)) return by === 'heard' && !overStill(a, items) ? [] : [[id, a] as const];
    const now = byId.get(id) ?? items.find((i) => !answered[i.id] && sameQuestion(i, a.item));
    return stale(a, now, by) ? [] : [now && now.id !== id ? [now.id, { ...a, item: now }] as const : [id, a] as const];
  }));
}

/** The marks as a block draws them from its rows `all`. A status is heard a moment before the rows that are drawn change: an ask over by it
 *  that the rows still hold is drawn open till they do, or for that moment nothing was, and his field was built anew (2027-01-01: a word half composed, a recording). */
function drawnMarks(all: readonly ActionItem[], answered: Readonly<Record<string, AnsweredAsk>>): Record<string, AnsweredAsk> {
  return Object.fromEntries(Object.entries(liveMarks(all, answered)).filter(([, a]) => !a.over || overStill(a, all)));
}

/** The pages: the task's asks in their order, with the ones answered here kept at their place.
 *  `accepts`: the asks this place shows at all (a session's top leaves out the ones that are
 *  threads); a kept page it would not show stays out. */
export function pagesOf(items: readonly ActionItem[], answered: Readonly<Record<string, AnsweredAsk>>, accepts: (item: ActionItem) => boolean = ALL): ActionItem[] {
  const open = new Set(items.map((i) => i.id));
  const pages = [...items];
  const gone = Object.values(answered)
    .filter((a) => !open.has(a.item.id) && (a.over || a.peers.some((id) => open.has(id))) && accepts(a.item))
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

/** He is on the card of a block that has the question `q` on show. */
const onAny = (kept: Kept, q: string, since?: number): boolean => [...kept.stands?.values() ?? []].some((s) => questionOf(s.item) === q && s.on(since));

/** `kept` with what each block has on show kept there, `all` the task's asks now: under its new id, or marked over once the task asks it no more as he read it. He is on no card of it as something comes or it goes: what waits first comes first. */
function standing(kept: Kept, all: readonly ActionItem[], by: AsksBy): Kept {
  if (!kept.stands?.size) return kept;
  const stands = new Map(kept.stands), answered = { ...kept.answered };
  let at = kept.at, changed = false;
  for (const [block, s] of kept.stands) {
    const q = questionOf(s.item), now = all.find((i) => questionOf(i) === q), same = !!now && asRead(s.item, now), was = now && !same ? wasOf(s.item) : s.item;
    if (answered[s.item.id] || s.item.id.endsWith(WAS)) continue;
    if (same && now.id !== s.item.id) {
      if (at?.id === s.item.id) at = { ...at, id: now.id };
      stands.set(block, { ...s, item: now });
    } else if (same && all.every((i) => i.id === now.id || s.peers.includes(i.id))) continue;
    else if (!onAny(kept, q)) stands.delete(block);
    else if (same) continue;
    else {
      answered[was.id] ??= { item: was, index: s.index, peers: now ? [...s.peers, now.id] : s.peers, over: true, gone: by };
      if (at?.id === s.item.id) at = { ...at, id: was.id };
      stands.set(block, { ...s, item: was });
    }
    changed = true;
  }
  return changed ? { ...kept, ...(at ? { at } : {}), answered, stands } : kept;
}
/** He moved on: the asks that were over go with it. The same record with none. */
function movedOn(kept: Kept, goes: (a: AnsweredAsk) => boolean = () => true): Kept {
  const left = Object.entries(kept.answered).filter(([, a]) => !a.over || !goes(a));
  if (left.length === Object.keys(kept.answered).length) return kept;
  const { at, ...rest } = kept, answered = Object.fromEntries(left);
  return { ...rest, ...(at && !(at.id.endsWith(WAS) && !answered[at.id]) ? { at } : {}), answered };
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
  const was = kept.get(taskId);
  if (!was) return;
  const cur = standing(was, all, by);
  const open = new Set(all.map((i) => i.id));
  const known = Object.fromEntries(Object.entries(cur.answered).filter(([, a]) => asOf < (a.knownAt ?? -Infinity)));
  const live = { ...liveMarks(all, Object.fromEntries(Object.entries(cur.answered).filter(([id]) => !known[id])), by), ...known };
  let changed = cur !== was || Object.keys(live).length !== Object.keys(cur.answered).length || Object.keys(live).some((id) => !cur.answered[id]);
  const next: Record<string, AnsweredAsk> = {};
  for (const [id, a] of Object.entries(live)) {
    if (!known[id] && !open.has(id) && a.gone !== 'drawn' && a.gone !== by && (by === 'heard' || a.gone)) { next[id] = { ...a, gone: by, ...(by === 'heard' ? { knownAt: asOf } : {}) }; changed = true; } else next[id] = a;
  }
  if (changed) keep(taskId, { ...cur, answered: next });
}

onTasksHeard((taskId, asks, asOf) => noteAsksNow(taskId, asks, 'heard', asOf));

/** The block `block` has the open ask `item` on show, `all` the task's asks: it stays there until he moves on. */
export function standOn(taskId: string, block: object, item: ActionItem, all: readonly ActionItem[], on: Stand['on'] = () => true): void {
  const cur = kept.get(taskId) ?? NONE, s = cur.stands?.get(block), peers = all.map((p) => p.id).filter((id) => id !== item.id), index = Math.max(all.findIndex((i) => i.id === item.id), 0);
  if (s?.item === item && s.index === index && s.peers.join() === peers.join()) return;
  keep(taskId, { ...cur, stands: new Map(cur.stands).set(block, { item, index, peers, on }) });
}
/** The block is drawn no more (the chat left, the card folded): what it had on show goes, unless another block has it too. */
export function standsNoMore(taskId: string, block: object): void {
  const cur = kept.get(taskId), s = cur?.stands?.get(block);
  if (!cur || !s) return;
  const stands = new Map(cur.stands), q = questionOf(s.item);
  stands.delete(block);
  const next = { ...cur, stands };
  keep(taskId, [...stands.values()].some((x) => questionOf(x.item) === q) ? next : movedOn(next, (a) => questionOf(a.item) === q));
}
/** He left the card of the question `q`, or pressed the key to what waits: no block has it on show any more. `since`: only once he is on no other card of it (org/on-card.ts). */
export function movesOn(taskId: string, q: string, since?: number): void {
  const cur = kept.get(taskId);
  if (!cur || (since !== undefined && onAny(cur, q, since))) return;
  keep(taskId, { ...movedOn(cur, (a) => questionOf(a.item) === q), stands: new Map([...cur.stands ?? []].filter(([, s]) => questionOf(s.item) !== q)) });
}

/** The ask of the task he looks at, over by itself since, `all` its asks now; none: it asks on, or he moved on. */
export function useAskOver(taskId: string, all: readonly ActionItem[]): ActionItem | undefined {
  const read = () => kept.get(taskId) ?? NONE, now = standing(useSyncExternalStore(hear, read, read), all, 'drawn');
  return Object.values(drawnMarks(all, now.answered)).find((a) => a.over)?.item;
}
/** The ask of `among` that stands before him, by its question; none drawn. */
export const askStanding = (taskId: string, among: readonly ActionItem[]): string | undefined =>
  [...kept.get(taskId)?.stands?.values() ?? []].map((s) => questionOf(s.item)).find((q) => among.some((i) => questionOf(i) === q));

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
  keep(taskId, { ...cur, at: { id: item.id, index }, answered: { ...cur.answered, [item.id]: mark } });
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
  answered: Readonly<Record<string, AnsweredAsk>>;
  /** The page shown was chosen, by him or another place of the task. */
  chose: boolean;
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
export function useAskPages(taskId: string, all: readonly ActionItem[], accepts: (item: ActionItem) => boolean = ALL, block?: object): AskPages {
  const items = accepts === ALL ? all : all.filter(accepts);
  const read = () => kept.get(taskId) ?? NONE;
  const stored = useSyncExternalStore(hear, read, read);
  const held = standing(stored, all, 'drawn'), marks = drawnMarks(all, held.answered);
  const now: Kept = { ...held, answered: marks };
  const pages = pagesOf(items, marks, accepts);
  const ids = all.map((i) => `${i.id}\t${i.summary}\t${i.since ?? ''}\t${i.hold ?? ''}\t${(i.options ?? []).map((o) => o.label).join('\r')}`).join('\n');
  useEffect(() => noteAsksNow(taskId, all, 'drawn'), [taskId, ids]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page he chose; else the one this block has on show, or another block of the task; else the first.
  const own = block && now.stands?.get(block), shownAt = [now.at?.id, own?.item.id, ...[...now.stands?.values() ?? []].map((s) => s.item.id)]
    .flatMap((id) => (id ? [id, id.endsWith(WAS) ? id.slice(0, -WAS.length) : id] : [])).map((id) => pages.findIndex((p) => p.id === id)).find((i) => i >= 0);
  const index = shownAt ?? pageIndex(pages.map((p) => p.id), now.at);
  const write = (next: Kept) => keep(taskId, next);
  // To another page: the one that stood before him stands no more.
  const turn = (at: AskPageAt) => { const { stands: _left, ...rest } = movedOn(now); write({ ...rest, at }); };
  // Stable, and each call reads the latest render's pages and place (useLeanCallback).
  const go = useLeanCallback((delta: number): boolean => {
    const to = Math.min(Math.max(index + delta, 0), pages.length - 1);
    if (to === index || !pages[to]) return false;
    turn({ id: pages[to]!.id, index: to });
    return true;
  }, []);
  const show = useLeanCallback((id: string) => {
    const i = pages.findIndex((p) => p.id === id);
    turn({ id, index: Math.max(i, 0) });
  }, []);
  const answer = useLeanCallback((item: ActionItem, said?: string) => {
    const i = Math.max(pages.findIndex((p) => p.id === item.id), 0);
    const peers = pages.map((p) => p.id).filter((id) => id !== item.id);
    write({ ...now, at: { id: item.id, index: i }, answered: { ...now.answered, [item.id]: { item, index: i, peers, ...pressed(), ...(said?.trim() ? { said: said.trim() } : {}) } } });
  }, []);
  const reopen = useLeanCallback((id: string) => {
    // A send that fails late, while another page is shown, never changes the page: it says
    // "1 not sent" and the failed one shows its reason when it is opened.
    const { [id]: _gone, ...rest } = now.answered;
    write({ ...now, answered: rest });
  }, []);
  return { pages, index, chose: !!now.at && pages[index]?.id === now.at.id, answered: now.answered, go, show, answer, reopen };
}
