/**
 * What the "Hidden by Walnut" fold under a reply shows for its card lines (2026-11-29: the user keeps
 * the developer switch on, liked seeing the card lines a session ends its reply with, and asked for
 * them rendered, each thread one click away, with its id to match a card by). Pure: the component is
 * hidden-card-lines.tsx.
 *
 * The lines are read by the one card line parser, src/lib/card-tag.ts (cardLinesOf says which lines
 * are card lines, readCardTags reads each): a line that is no card line, or one the parser refuses,
 * stays raw text as the session wrote it. A card line becomes a row: the thread it names (its title
 * now, from the chat's own threads), its state in plain words and its id, with every other attribute
 * it carries listed under it; a merge line says which thread merged into which.
 *
 * With the same switch his own message says where Walnut filed it when he only typed it in the chat
 * (2026-11-29, the user: a new thread Walnut opened for his message should show with the hidden
 * lines too): its `threads` hint, read by the shared reply-thread.ts, becomes "New thread" or
 * "Filed under", then the thread. A message he sent ON a thread has its thread line already.
 */
import { cardLinesOf, readCardTags, type CardState, type CardTag } from '@open-walnut/card-tag';
import { sentOnThread, threadOfHintText, type ReplyThread } from '@open-walnut/reply-thread';

/** One of the chat's threads as its host read it (reply-thread-line.tsx HostThread). */
export interface LiveThread { id: string; title: string; movedTo?: { task: string; merged?: string }; was?: readonly string[] }

export type HiddenPiece =
  | { kind: 'text'; text: string }
  | { kind: 'card'; raw: string; card: CardTag };

/** A state as the row says it. Every state of the parser has its words (a new one fails the type check). */
export const CARD_STATE_WORDS: Readonly<Record<CardState, string>> = {
  working: 'working',
  waiting: 'waiting',
  answered: 'answered',
  done: 'done',
  needs: 'needs you',
};

/** The hidden text cut into runs of raw lines and the card lines the shared parser reads, in order. Pure. */
export function hiddenPieces(text: string): HiddenPiece[] {
  const lines = text.split('\n');
  const isCard = cardLinesOf(lines);
  const out: HiddenPiece[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.join('').trim()) out.push({ kind: 'text', text: run.join('\n') });
    run = [];
  };
  lines.forEach((line, i) => {
    const card = isCard[i] ? readCardTags(line).cards[0] : undefined;
    if (!card) { run.push(line); return; }
    flush();
    out.push({ kind: 'card', raw: line.trim(), card });
  });
  flush();
  return out;
}

/** The pieces hold a card line the fold renders as a row. */
export const hasCardRow = (pieces: readonly HiddenPiece[]): boolean => pieces.some((p) => p.kind === 'card');

/**
 * The thread an id names in this chat now, as a thread link opens it (ReplyThread): its own record,
 * else the thread it was merged into (`was`), else gone (no longer kept: the link is disabled). With
 * no list read yet the id is taken as it is. A thread that moved on opens where it went. Pure.
 */
export function threadNow(id: string, threads: readonly LiveThread[] | null): { thread: ReplyThread; title?: string } {
  if (!threads) return { thread: { id } };
  const own = threads.find((t) => t.id === id);
  if (own?.movedTo) return { thread: { id: own.movedTo.merged ?? id, node: own.movedTo.task }, title: own.title || undefined };
  if (own) return { thread: { id }, title: own.title || undefined };
  const holder = threads.find((t) => !t.movedTo && t.was?.includes(id)) ?? threads.find((t) => t.was?.includes(id));
  if (holder) return threadNow(holder.id, threads);
  return { thread: { id, gone: true } };
}

export interface CardRow {
  /** The line as the session wrote it: the row's hover. */
  raw: string;
  /** The thread the row's link opens: the one the line names, or for a merge the one it joined. */
  thread: ReplyThread;
  /** The link's words: the thread's title, or its id when there is none (then no id after it). */
  title: string;
  /** The title is a real title, so the id follows it. */
  titled: boolean;
  /** The state in plain words (absent on a merge line). */
  state?: string;
  /** A merge line: the id of the thread that merged into `thread`. */
  merged?: string;
  /** Every other attribute the line carries, as `name: value`. */
  extras: Array<{ name: string; value: string }>;
}

/** What a value says on its own line. */
function words(v: unknown): string {
  if (Array.isArray(v)) return v.join('; ');
  if (v === true) return 'yes';
  return String(v);
}

/** One card line as its row in this chat. Pure. */
export function cardRow(card: CardTag, raw: string, threads: readonly LiveThread[] | null): CardRow {
  const target = card.merge ?? card.thread;
  const now = threadNow(target, threads);
  const title = now.title ?? (card.merge ? undefined : card.title);
  // What the row itself says is not listed again: the thread, its state, a merge's target and the title shown.
  const shown = new Set<string>(['thread', 'state', 'merge']);
  if (title !== undefined && title === card.title) shown.add('title');
  const extras = Object.entries(card)
    .filter(([name, v]) => !shown.has(name) && v !== undefined && v !== '')
    .map(([name, v]) => ({ name, value: words(v) }));
  return {
    raw,
    thread: now.thread,
    title: title ?? now.thread.id,
    titled: title !== undefined,
    ...(card.state ? { state: CARD_STATE_WORDS[card.state] } : {}),
    ...(card.merge ? { merged: card.thread } : {}),
    extras,
  };
}

/** A hint as a row carries it (hints/hint-format.ts CarriedHint). */
interface HintLike { kind: string; text: string }

export type FiledHow = 'new' | 'under';

/** The words before the thread on his message: what Walnut did with it. */
export const FILED_WORDS: Readonly<Record<FiledHow, string>> = { new: 'New thread', under: 'Filed under' };

export interface FiledRow { how: FiledHow; thread: ReplyThread; title: string; titled: boolean }

/**
 * Where Walnut filed a message he only typed in the chat, as its line says it: from its `threads`
 * hint ("filed as new thread", "filed under thread", "already filed under thread"), the thread as
 * this chat has it now. Null for a message sent on a thread (its own thread line says that) or with
 * no such hint. Pure.
 */
export function filedRow(hints: readonly HintLike[] | undefined, threads: readonly LiveThread[] | null): FiledRow | null {
  const hint = hints?.find((h) => h.kind === 'threads');
  if (!hint || sentOnThread(hint.text)) return null;
  const told = threadOfHintText(hint.text);
  if (!told) return null;
  const how: FiledHow = /^filed as new thread /.test(hint.text.trim()) ? 'new' : 'under';
  // Held by a task below or moved on: opened there, by the hint's own words.
  const now = told.node ? { thread: told, title: told.title } : threadNow(told.id, threads);
  const title = now.title ?? told.title;
  return { how, thread: now.thread, title: title ?? now.thread.id, titled: title !== undefined };
}
