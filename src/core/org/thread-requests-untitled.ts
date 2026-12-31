/**
 * Step `requests_untitled`: only counts, never writes. A Request's title is written by the AI, saying what is wanted, so a
 * card reads alone weeks later. This says where one is missing, on open cards: his Requests, by the message each begins with;
 * first posts, which are Request 1 and are drawn with a number alone; and, of the last 24 hours, the AI's messages that stand
 * in no Request, each by the door it came through. Ids, never a word; in `counts_only` how many alone (thread-one-shape-counts.ts).
 *
 * Which messages are one Request is drawnRequests' word (request-groups.ts), the card's own. A message is in none when it
 * answers none of his (ThreadReply.noAnswer): the store keeps it under his newest, a place only. A decision always stands in one
 * (web light-request.ts homeOf). Words that only tell how the work goes, the line of a merge and words of his that ask
 * nothing are not counted. Pure.
 */
import { drawnRequests } from './request-groups.js';
import { isTold, type RequestFields, type RequestThread, type ThreadReply } from './thread-requests.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { askMarkId } from './ask-thread-mark.js';
import type { TurnWrite } from './turn-write-mark.js';
import type { OrgThread } from './threads-model.js';
import type { Task } from '../types.js';

/** How far back the AI's messages are counted. */
export const LOOSE_MS = 24 * 3600_000;

export interface Untitled {
  /** His Requests with a title. */ titled: number;
  /** Those with none: the first message of each, and how many of his are in it. */ his: Array<{ message: string; messages: number }>;
  /** Its first post has none: what made the card. */ first?: string;
  /** The AI's messages of the last 24 hours. */ written: number;
  /** Of those: under a Request of his with no title. */ under: number;
  /** Of those: in no Request. */ loose: Array<{ reply: string; door: string }>;
}

/** What made a card the AI opened: a letter, a Board choice and a task's question each give it their own words for a name. */
function madeBy(t: OrgThread): string {
  if (t.letter) return 'letter';
  if (t.choice) return 'board_choice';
  if (askMarkId(t)) return 'task_question';
  return t.opener?.by === 'human' ? 'his' : 'thread_create';
}

/** The ops that write on a card, by the names their marks carry; another is said as `op`: an answer of counts alone holds no word it did not choose. */
const OPS: ReadonlySet<string> = new Set(['thread_update', 'thread_create', 'thread_split', 'thread_file', 'thread_move']);

/** The door message `r` came through, as its thread keeps it: a card line, else the op by its name; `unknown`: the door is not on record, as for a call with no id. */
function doorOf(t: OrgThread, r: ThreadReply): string {
  if (r.stoodUnder || r.explains) return 'task_report';
  if (!r.write) return 'unknown';
  const mark = ((t.turnWrites ?? []) as readonly TurnWrite[]).find((w) => w.row === r.write || w.call === r.write);
  // A thread keeps its newest marks alone; a call's id has its own form (turn-wrote.ts callOfOpId).
  return mark?.op ? (OPS.has(mark.op) ? mark.op : 'op') : r.write.startsWith('oc-') ? 'op' : 'card_line';
}

/** What has no title on `t`, and which of the AI's messages since `now` less 24 hours are in no Request; null: no open card. */
export function untitledOn(t: OrgThread, now: number): Untitled | null {
  if (t.closed || t.movedTo || t.chatOnly) return null;
  const from = now - LOOSE_MS, drawn = drawnRequests(t as unknown as RequestThread), his = drawn.filter((r) => !r.first);
  // A message the agent marked as asking nothing, with nothing before it, is a group of its own and asks no Request.
  const quiet = new Set(t.messages.filter((m) => m.asksNothing).map((m) => m.id)), none = his.filter((r) => !r.title), bare = none.filter((r) => !r.ids.every((id) => quiet.has(id)));
  const out: Untitled = { titled: his.length - none.length, his: bare.map((r) => ({ message: r.ids[0]!, messages: r.ids.length })), written: 0, under: 0, loose: [] };
  const post = t.opener as (OrgThread['opener'] & RequestFields) | undefined, of = new Set(bare.flatMap((r) => r.ids));
  if (post && !post.asks?.trim() && drawn.some((r) => r.first)) out.first = madeBy(t);
  for (const head of [post, ...t.messages as ReadonlyArray<OrgThread['messages'][number] & RequestFields>]) for (const r of head?.replies ?? []) {
    if (isTold(r) || r.mergeOf || r.by === 'human' || isOpenerCopy(r) || !(Date.parse(r.at) >= from)) continue;
    out.written++;
    if (head !== post && r.noAnswer && r.kind !== 'ask') out.loose.push({ reply: r.id ?? r.name, door: doorOf(t, r) });
    else if (head !== post && of.has((head as { id: string }).id)) out.under++;
  }
  return out;
}

export interface UntitledCounts {
  /** Open cards. */ cards: number;
  /** His Requests: with a title, with none, and on how many cards. */ titled: number; untitled: number; on_cards: number;
  /** First posts with none, by what made the card. */ first_posts: number; made_by: Record<string, number>;
  /** The AI's messages of the last 24 hours; of those under an untitled Request of his; in no Request, by door. */
  last_24h: { written: number; under_untitled: number; no_request: number; by_door: Record<string, number> };
}

const byName = (xs: readonly string[]): Record<string, number> => { const out: Record<string, number> = {}; for (const x of [...xs].sort()) out[x] = (out[x] ?? 0) + 1; return out; };

export function untitledCounts(cards: readonly Untitled[]): UntitledCounts {
  const sum = (f: (u: Untitled) => number): number => cards.reduce((n, u) => n + f(u), 0), first = cards.flatMap((u) => (u.first ? [u.first] : [])), loose = cards.flatMap((u) => u.loose);
  return {
    cards: cards.length, titled: sum((u) => u.titled), untitled: sum((u) => u.his.length), on_cards: cards.filter((u) => u.his.length).length,
    first_posts: first.length, made_by: byName(first),
    last_24h: { written: sum((u) => u.written), under_untitled: sum((u) => u.under), no_request: loose.length, by_door: byName(loose.map((x) => x.door)) },
  };
}

/** Whether the task a card is on can still give its titles. */
export type WriterState = 'open' | 'finished' | 'no_session' | 'gone';
export const writerState = (t: Pick<Task, 'phase' | 'session_id' | 'session_ids'> | undefined): WriterState =>
  (!t ? 'gone' : t.phase === 'COMPLETE' ? 'finished' : t.session_id || t.session_ids?.length ? 'open' : 'no_session');
