/**
 * The words of a closed record that keeps none of its own, for its card's head line (2026-12-18, QA on
 * his data: 44 cards of the Closed, Archived, Done and For your information groups drew their name and
 * nothing else). Two kinds of record keep no words: a merge's record (thread-merged-record.ts: its
 * messages live in the thread it went into) and the pointer a move leaves (threads-model.ts
 * moveThreadOut with `pointerOnly`, threads_pop_up: the thread lives on the task it went to). The list
 * read sends each such row `went`: the few words the head line's rule reads (web thread-tldr.ts
 * headTldrOf), taken from the thread it went into, each cut short. Additive: a client that knows no
 * `went` draws the record as before. Pure but for the read it is handed.
 */
import { isInterim } from './thread-answer-facts.js';
import type { OrgThread } from './threads-model.js';

/** What the head line reads of the thread a record went into (each cut to WENT_MAX characters). */
export interface WentWords {
  /** Its own maintained line and when it was written. */
  latest?: string;
  latest_at?: string;
  /** Its description (`reply`) and when it was written. */
  reply?: string;
  reply_at?: string;
  /** Its first words: the node's opener, else his first message. */
  first?: string;
  /** The newest answer on it. */
  answer?: string;
}

/** Each word field is cut here: the line takes one sentence, so a short start is all it needs. */
export const WENT_MAX = 280;
/** Hops followed from a record to the thread that holds its words (a merge into a thread that moved on). */
const HOPS = 4;

const cut = (s: string | undefined): string | undefined => {
  const x = s?.replace(/\s+/g, ' ').trim();
  if (!x) return undefined;
  const points = Array.from(x);
  return points.length > WENT_MAX ? `${points.slice(0, WENT_MAX).join('')}…` : x;
};

/** A closed record with no words of its own: a merge's record or a move's pointer, no message, opener, summary or latest. Pure. */
export function wordlessRecord(t: Pick<OrgThread, 'closed' | 'mergedInto' | 'movedTo' | 'messages' | 'opener' | 'reply' | 'latest'>): boolean {
  return !!t.closed && (!!t.mergedInto || !!t.movedTo) && !t.messages.length && !t.opener && !t.reply?.trim() && !t.latest?.trim();
}

/** The words of `t` the head line reads, or null when it has none. Pure. */
export function wentWordsOf(t: Pick<OrgThread, 'latest' | 'latest_at' | 'reply' | 'replyAt' | 'opener' | 'messages'>): WentWords | null {
  // Holding words ("on it") are no answer to sum the thread up with (thread-answer-facts.ts isInterim).
  const answer = [...t.messages].reverse().find((m) => !isInterim(m) && m.answer?.text?.trim())?.answer?.text;
  const out: WentWords = {
    ...(cut(t.latest) ? { latest: cut(t.latest)!, ...(t.latest_at ? { latest_at: t.latest_at } : {}) } : {}),
    ...(cut(t.reply) ? { reply: cut(t.reply)!, ...(t.replyAt ? { reply_at: t.replyAt } : {}) } : {}),
    ...(cut(t.opener?.text ?? t.messages[0]?.text) ? { first: cut(t.opener?.text ?? t.messages[0]?.text)! } : {}),
    ...(cut(answer) ? { answer: cut(answer)! } : {}),
  };
  return Object.keys(out).length ? out : null;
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
