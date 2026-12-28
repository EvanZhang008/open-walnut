/**
 * The words of a closed record that keeps none of its own, for its card's head line (2026-12-18, QA on
 * his data: 44 cards of the Closed, Archived, Done and results groups drew their name and
 * nothing else). Two kinds of record keep no words: a merge's record (thread-merged-record.ts: its
 * messages live in the thread it went into) and the pointer a move leaves (threads-model.ts
 * moveThreadOut with `pointerOnly`, threads_pop_up: the thread lives on the task it went to). The list
 * read sends each such row `went`: the few words the head line's rule reads (web thread-tldr.ts
 * headTldrOf), taken from the thread it went into, each cut short. Additive: a client that knows no
 * `went` draws the record as before. Pure but for the read it is handed.
 */
import { nothingLeft, withoutCredentials } from '../credential-text.js';
import type { OrgThread } from './thread-types.js';
import { summaryIsMessage, type Described } from './thread-reply-view.js';
import { cardSays } from './thread-said.js';

/** What the head line reads of the thread a record went into (each cut to WENT_MAX characters). */
export interface WentWords {
  /** Its own maintained line and when it was written. */
  latest?: string;
  latest_at?: string;
  /** Its summary (`reply`), only when it is not one of its messages filed again (summaryIsMessage), and when it was written (kept either way: the latest's freshness reads it). */
  reply?: string;
  reply_at?: string;
  /** Its own description field (OrgThread.description, thread_create and thread_update). */
  description?: string;
}

/** Each word field is cut here: the line takes one sentence, so a short start is all it needs. */
export const WENT_MAX = 280;
/** Hops followed from a record to the thread that holds its words (a merge into a thread that moved on). */
const HOPS = 4;

/**
 * A text as the head line's reader needs it: the credential rule first (it is line based: a line that
 * is only a code is dropped, and a key is masked whole), its lines kept, then cut (review r1: squashing
 * the lines first turned "Padlock for the shed" and a code on its own line into one line with the code,
 * and a cut first left half a key the rule no longer knew).
 */
const cut = (s: string | undefined): string | undefined => {
  const x = withoutCredentials(s?.replace(/\r\n?/g, '\n') ?? '').trim();
  if (!x || nothingLeft(x)) return undefined;
  const points = Array.from(x);
  return points.length > WENT_MAX ? `${points.slice(0, WENT_MAX).join('').trimEnd()}…` : x;
};

/** A closed record with no words of its own: a merge's record or a move's pointer, no message, opener, summary or latest. Pure. */
export function wordlessRecord(t: Pick<OrgThread, 'closed' | 'mergedInto' | 'movedTo' | 'messages' | 'opener' | 'reply' | 'latest'>): boolean {
  return !!t.closed && (!!t.mergedInto || !!t.movedTo) && !t.messages.length && !t.opener && !cardSays(t)?.text.trim() && !t.latest?.trim();
}

/**
 * The words of `t` the head line reads, or null when it has none. Never a message's words (2026-12-19:
 * the line is the thread's own TLDR, never a copy of the conversation, thread-tldr.ts headTldrOf): no
 * opener, no answer, and no summary that is one of them filed again. Pure.
 */
export function wentWordsOf(t: Pick<OrgThread, 'latest' | 'latest_at' | 'reply' | 'replyAt' | 'replyIs' | 'description' | 'opener' | 'messages'> & Described): WentWords | null {
  const says = cardSays(t), reply = summaryIsMessage(t) ? undefined : cut(says?.text);
  const out: WentWords = {
    ...(cut(t.latest) ? { latest: cut(t.latest)!, ...(t.latest_at ? { latest_at: t.latest_at } : {}) } : {}),
    ...(reply ? { reply } : {}),
    ...(says?.text.trim() && says.at ? { reply_at: says.at } : {}),
    ...(cut(t.description) ? { description: cut(t.description)! } : {}),
  };
  return out.latest || out.reply || out.description ? out : null;
}

/** Where a record's words went: the node and thread id it points at, or null. Pure. */
function wentTo(t: Pick<OrgThread, 'id' | 'mergedInto' | 'movedTo'>, node: string): { node: string; id: string } | null {
  if (t.mergedInto) return { node: t.mergedInto.task ?? node, id: t.mergedInto.id };
  if (t.movedTo) return { node: t.movedTo.task, id: t.movedTo.merged ?? t.id };
  return null;
}

/**
 * `went` for every wordless record among `rows` of node `node`: the words of the thread it went into,
 * followed a few hops (`holder`: where a thread lives now, threads-store.ts threadHolder). A record
 * whose thread is gone, or has no words either, gets none. Each target is read once.
 */
export async function wentWordsFor(
  node: string,
  rows: readonly OrgThread[],
  holder: (node: string, id: string) => Promise<{ node: string; thread: OrgThread } | null>,
): Promise<Map<string, WentWords>> {
  const out = new Map<string, WentWords>();
  const seen = new Map<string, Promise<{ node: string; thread: OrgThread } | null>>();
  const read = (n: string, id: string) => {
    const key = `${n}\u0000${id}`;
    if (!seen.has(key)) seen.set(key, holder(n, id).catch(() => null));
    return seen.get(key)!;
  };
  await Promise.all(rows.filter(wordlessRecord).map(async (t) => {
    let at = node;
    let cur: OrgThread = t;
    for (let hop = 0; hop < HOPS; hop++) {
      const to = wentTo(cur, at);
      if (!to) return;
      const found = await read(to.node, to.id);
      if (!found || found.thread.id === cur.id && found.node === at) return;
      if (!wordlessRecord(found.thread)) {
        const words = wentWordsOf(found.thread);
        if (words) out.set(t.id, words);
        return;
      }
      at = found.node;
      cur = found.thread;
    }
  }));
  return out;
}

/**
 * The last `went` the server computed for each record, by node and id (review r1: a read past its
 * deadline sent none, so the line went off and came back on the next read). A late read answers these;
 * bounded, the oldest out first. In memory only: a restart reads them afresh.
 */
const lastWent = new Map<string, WentWords>();
const LAST_WENT_MAX = 2_000;
const lastKey = (node: string, id: string): string => `${node}\u0000${id}`;

/** Keep what one read computed for its wordless rows; a row it found none for forgets its old words. */
export function keepWent(node: string, rows: readonly OrgThread[], went: ReadonlyMap<string, WentWords>): void {
  for (const t of rows) {
    if (!wordlessRecord(t)) continue;
    const key = lastKey(node, t.id);
    lastWent.delete(key);
    const w = went.get(t.id);
    if (w) lastWent.set(key, w);
  }
  while (lastWent.size > LAST_WENT_MAX) lastWent.delete(lastWent.keys().next().value!);
}

/** What a late read answers: the last words computed for each wordless row of `rows` (none for a row never read). */
export function lastWentFor(node: string, rows: readonly OrgThread[]): Map<string, WentWords> {
  const out = new Map<string, WentWords>();
  for (const t of rows) {
    const w = wordlessRecord(t) ? lastWent.get(lastKey(node, t.id)) : undefined;
    if (w) out.set(t.id, w);
  }
  return out;
}
