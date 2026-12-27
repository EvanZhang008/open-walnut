/**
 * A card asks him one thing at a time: a question of the card's own takes the place of the item it holds, a decision
 * letter or a Board choice (held-marks.ts), and that item is over (2026-12-25: a card held an unanswered letter, its
 * agent wrote another decision on it with other choices, and both stood. The page drew the letter's buttons under the new words, so his press would
 * have answered the old letter: a yes to a deletion nobody asked him about there).
 *
 * Read by the one place a threads file is written (threads-store.ts mutateThreads), so no writer is left out: a
 * thread_update, a card line, a merge. The write that puts the question up stops
 * before a byte is written, the item is ended at its source, and the same write goes on with the item off the card: he
 * never sees both, and never the new question while the old one can be answered. An item that cannot be ended, or that he
 * has just answered, refuses the question. The task's own question, which Walnut places, never ends an item (notItsItem).
 *
 * Ending an item (endItem) is one act, for `supersedes` too (thread-supersede.ts): the letter is settled in the inbox and
 * the choice marked over on its Board, each with why, their words kept and no press of his taken any more.
 */
import { log } from '../../logging/index.js';
import { plainLabels } from '../../lib/card-question.js';
import { oneDecision } from '../ask-decision.js';
import { liveHeld, type HeldKind } from './held-marks.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** One item a question of the card's own took the place of. */
export interface ItemOver { kind: HeldKind; key: string; card: { id: string; title: string } }
/** What the write says of the decision it puts on a thread (ThreadPatch.decision), by thread id. */
export type Decides = ReadonlyMap<string, 'same' | 'new'>;

const KINDS = ['letter', 'choice'] as const;
const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
const labels = (options: ReadonlyArray<{ label: string }> | readonly string[] | undefined): string => plainLabels((options ?? []).map((o) => (typeof o === 'string' ? o : o.label))).sort().join('\n');

/** The item by its own id: the letter's, or the Board's task and the choice's. */
export const itemKey = (t: Pick<OrgThread, 'letter' | 'choice'>, kind: HeldKind): string => (kind === 'letter' ? `letter:${t.letter!.id}` : `choice:${t.choice!.board}/${t.choice!.id}`);

/** `o` are choices other than the item's. */
const others = (o: Parameters<typeof labels>[0], item: Parameters<typeof labels>[0]): boolean => !!o?.length && labels(o) !== labels(item);

/**
 * The card asks him something else than its item now, by this write. `prev`: the card that held the item before it; none,
 * the item came in with it, and only choices beside the item's tell. The same words and choices again are the item's, and
 * so is what the write itself calls the same decision while it brings no other choices. A card that held both before (stored
 * before this rule) and asks as it did is left: his pin on it withdraws nothing. Pure.
 */
function asksBeside(prev: OrgThread | undefined, t: OrgThread, kind: HeldKind, says: 'same' | 'new' | undefined): boolean {
  if (t.closed || t.movedTo || t.mergedInto || t.state !== 'needs') return false;
  if (hasOtherChoices(t, kind)) return !(prev && liveHeld(prev, kind) && hasOtherChoices(prev, kind) && labels(prev.options) === labels(t.options) && flat(prev.ask) === flat(t.ask));
  if (says === 'same' || !prev) return false;
  if (flat(t.ask) !== flat(prev.ask) && !!t.ask?.trim() && !oneDecision({ ask: prev.ask }, { ask: t.ask })) return true;
  return says === 'new' && (flat(t.ask) !== flat(prev.ask) || flat(t.reply) !== flat(prev.reply));
}

/**
 * The task's own question is another one than the item the card still holds: it goes on another card or on none. Walnut
 * places it by its own rule, so nobody said the item is over, and he may only have asked about it there. Pure.
 */
export const notItsItem = (t: OrgThread, ask: { ask?: string | null; options?: ReadonlyArray<string> | null }): boolean =>
  KINDS.some((kind) => liveHeld(t, kind) && (others(ask.options ?? undefined, t[kind]!.options) || !oneDecision({ ask: t.ask || t.title }, { ask: ask.ask })));

/** Choices of its own beside the item's, on a card that waits on him: whatever ends the item ends nothing else. Pure. */
export const hasOtherChoices = (t: OrgThread, kind: HeldKind): boolean => t.state === 'needs' && others(t.options, t[kind]?.options);

/** The items the write that made `after` of `before` puts another question over. Pure. */
export function itemsOver(before: ThreadsFile, after: ThreadsFile, decides?: Decides): ItemOver[] {
  const out: ItemOver[] = [];
  for (const t of after.threads) {
    for (const kind of KINDS) {
      if (!liveHeld(t, kind)) continue;
      const key = itemKey(t, kind);
      const prev = before.threads.find((x) => !!x[kind] && itemKey(x, kind) === key && !x.movedTo);
      if (prev !== t && asksBeside(prev, t, kind, decides?.get(t.id))) out.push({ kind, key, card: { id: t.id, title: t.title } });
    }
  }
  return out;
}

/** `file` with each item of `ended` off its card, which keeps what it was, and no question of the task's own beside a live item (notItsItem). Pure. */
export function withoutItems(file: ThreadsFile, ended: ReadonlySet<string>): ThreadsFile {
  let changed = false;
  const threads = file.threads.map((t) => {
    let next = t;
    for (const kind of KINDS) if (ended.size && liveHeld(next, kind) && ended.has(itemKey(next, kind))) next = { ...next, [kind]: { ...next[kind], done: true } } as OrgThread;
    if (next.reportAsk && !next.closed && notItsItem(next, next.reportAsk)) { const { reportAsk: _placed, ...rest } = next; next = rest as OrgThread; }
    changed ||= next !== t;
    return next;
  });
  return changed ? { ...file, threads } : file;
}

/** The write puts another question over these items: thrown inside its step, so nothing is written, and caught by the store alone. */
export class ItemsOver extends Error {
  constructor(readonly items: ItemOver[]) { super('a question of its own takes the place of an item on a card'); }
}

/** Why the item is over, as its own page says it, in the language the card is written in. Pure. */
const overLine = (card: { id: string; title: string }): string => (/[\u4e00-\u9fff]/.test(card.title)
  ? `\u201c${card.title}\u201d\uff08${card.id}\uff09\u4e0a\u5df2\u7ecf\u6362\u6210\u4e86\u53e6\u4e00\u4e2a\u95ee\u9898\u3002`
  : `Another question took its place on "${card.title}" (${card.id}).`);

/**
 * End one item at its source: nobody answers it any more. Answers what tells everyone it ended, for the caller to run
 * once its own write is down (the item's thread is synced on it). One that asks nothing by now (answered, ended or gone) is left as it is. Throws
 * when it could not be ended, and when he answered it before its card heard: his answer goes on the card first.
 */
export async function endItem(key: string, why: string | { id: string; title: string }, task?: string): Promise<() => void> {
  const line = typeof why === 'string' ? why : overLine(why);
  const id = key.slice(key.indexOf(':') + 1);
  if (key.startsWith('letter:')) {
    const { endLetterQuietly } = await import('../human-inbox/store.js');
    return endLetterQuietly(id, { reason: line, by: { sessionId: 'walnut', ...(task ? { taskId: task } : {}) } });
  }
  const { endChoiceQuietly } = await import('../boards/board-items.js');
  const cut = id.indexOf('/');
  return endChoiceQuietly(id.slice(0, cut), id.slice(cut + 1), line);
}

/** What the writer hears when the item could not be ended: its question is not up. Pure. */
const notEndedWords = (item: ItemOver, why: string): string =>
  `Not written: ${item.card.id} still holds ${item.kind === 'letter' ? `its letter (${item.key.slice('letter:'.length)})` : 'its Board choice'}, which could not be taken back (${why}), `
  + 'and a card asks him one thing at a time. Your new question is not in front of him: send it again.';

/**
 * Run `write`, a step that throws ItemsOver before it writes, until no question stands over a live item: each item is ended
 * first and joins `ended`, which the next run takes off its card. One that cannot be ended refuses the write (`refusal`).
 * What ended is told once the write is down or has failed: the item's own thread is synced on it.
 */
export async function endingItems(node: string, ended: Set<string>, refusal: (words: string) => Error, write: () => Promise<void>): Promise<void> {
  const ends: Array<() => void> = [];
  try {
    for (;;) {
      let over: ItemsOver['items'];
      // Awaited, no `.then`: that ends the stack here, and who wrote is read from it (threads-sync.ts noteThreadsWrite).
      try { await write(); return; } catch (err) { if (!(err instanceof ItemsOver)) throw err; over = err.items; }
      for (const item of over) {
        const about = { taskId: node, threadId: item.card.id, item: item.key };
        try {
          ends.push(await endItem(item.key, item.card, node));
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          log.task.warn('one ask on a card: an item was not ended, the question that would take its place is not up', { ...about, error: why });
          throw refusal(notEndedWords(item, why));
        }
        ended.add(item.key);
        log.task.info('one ask on a card: a question took the place of an item', about);
      }
    }
  } finally {
    for (const announce of ends) announce();
  }
}
