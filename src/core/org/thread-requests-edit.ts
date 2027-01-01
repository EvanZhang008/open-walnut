/**
 * The editable copy of one thread the requests write layer works on (thread-requests-write.ts), with
 * an index of where each request lives: the messages of his that share its number, a first post its
 * opener. A reply is stored under the message it answers (2026-12-23; every reply went under the first
 * message of the number before), so a request's replies are read from all of them, in the order of their
 * names, and written back each where it was (HeadRef). The index is rebuilt only after a change that moves a request's
 * fields, so a write reads it in linear time however long the thread (review 2026-12-08, finding 8).
 * Pure.
 */
import type { OrgThread } from './thread-types.js';
import type { ThreadMessage } from './thread-message-types.js';
import { mergedReplies, nextPlace, postReplies, replyPlace, requestKey, validReplies, type RequestFields, type ThreadReply } from './thread-requests.js';

export type Msg = ThreadMessage & RequestFields & { re?: string; answers?: { ask_id: string } };
export interface HeadRef {
  key: string;
  /** Every reply of the request, wherever it is stored. */
  replies: () => ThreadReply[];
  /**
   * The request's replies now: each stays where it is, one `on` names (by its name) goes under that message, a new one under the last message the node has read.
   * A reply is under a message of this number or nowhere: his "Yes" or his press is a word on the request with no number of its own (`reactsTo`), so one named for it stays too.
   */
  set: (h: { replies: ThreadReply[] }, on?: ReadonlyMap<string, number>) => void;
  /** Takes the replies `gone` off for good: their names are given to no other (RequestFields.namedTo). */
  drop: (gone: (r: ThreadReply) => boolean) => void;
  /** The place the next reply is named by. */
  next: () => number;
  /** Where a reply that names no message goes: the last message of the request the node has read (-1: the first post). */
  last: () => number;
  /** The message reply `r` is stored under now. */
  home: (r: ThreadReply) => number;
}

/** His messages a session's queue still holds, or that came after all the turn said of their card, for the length of one write step (threads-store.ts mutateThreads, reply-queued.ts linesWaitingOn). */
let queued: ReadonlySet<string> = new Set();
/** `fn`, a write's step, with the messages `ids` read as not reached yet by every place that files what an agent says. The step is synchronous. */
export function withLinesWaiting<R>(ids: ReadonlySet<string>, fn: () => R): R {
  const was = queued;
  queued = ids;
  try { return fn(); } finally { queued = was; }
}

/**
 * His message has not reached the node: on its way or in a session's queue (and not read in the thread meanwhile), or never
 * sent. The one question every writer asks before it files words under a message of his (2026-12-27: the card lines knew the
 * queue, a thread_update and a decision did not, and a line he added while the agent worked read as answered).
 */
export const unreadByNode = (m: Pick<ThreadMessage, 'delivery'> & { id?: string }): boolean => {
  const s = m.delivery?.state;
  return s === 'dropped' || (!!m.id && queued.has(m.id)) || ((s === 'pending' || s === 'claimed') && !m.delivery?.seen);
};
const placeKey = (r: ThreadReply & { id?: string }): string => `${r.id ?? ''}|${r.name}`;

const REQ_FIELDS = new Set(['req', 'reqNode']);

export class Edit {
  t: OrgThread;
  private copied = false;
  /** The replies that are the words of the turn this write is for, by request and name (one that may move, by its id): filed now, or found there already (thread-requests-replies.ts). */
  readonly says: Array<{ key: string; name: string; id?: string | undefined }> = [];
  private idx: { at: Map<string, number[]>; order: string[] } | null = null;
  constructor(t: OrgThread) { this.t = t; }
  get changed(): boolean { return this.copied; }
  private copy(): void {
    if (this.copied) return;
    this.t = { ...this.t, messages: [...this.t.messages], ...(this.t.opener ? { opener: { ...this.t.opener } } : {}) };
    this.copied = true;
  }
  get msgs(): Msg[] { return this.t.messages as Msg[]; }
  get opener(): (RequestFields & NonNullable<OrgThread['opener']>) | undefined { return this.t.opener as never; }
  setThread(patch: Partial<OrgThread>): void { this.copy(); this.t = { ...this.t, ...patch }; }
  /** The card with the fields that name its own messages put on it (which-message-name.ts). */
  name(t: OrgThread): void { if (t === this.t) return; this.copied = true; this.t = t; this.idx = null; }
  setMessage(i: number, patch: Partial<Msg>): void {
    this.copy();
    this.t.messages[i] = { ...this.t.messages[i]!, ...patch } as ThreadMessage;
    if (Object.keys(patch).some((k) => REQ_FIELDS.has(k))) this.idx = null;
  }
  setOpener(patch: Partial<RequestFields>): void { this.copy(); this.t.opener = { ...this.t.opener!, ...patch }; this.idx = null; }
  /** Put a message or the first post back whole (its fields as the normalizer kept them). */
  replaceMessage(i: number, m: ThreadMessage): void { this.copy(); this.t.messages[i] = m; this.idx = null; }
  replaceOpener(o: NonNullable<OrgThread['opener']>): void { this.copy(); this.t.opener = o; this.idx = null; }

  /** Where each request's messages are (-1: the opener), and the requests in thread order. */
  private index(): { at: Map<string, number[]>; order: string[] } {
    if (this.idx) return this.idx;
    const at = new Map<string, number[]>();
    const order: string[] = [];
    const put = (k: string, i: number) => { const l = at.get(k); if (l) l.push(i); else { at.set(k, [i]); order.push(k); } };
    const o = this.opener;
    if (o?.req !== undefined) put(requestKey(o.req, o.reqNode), -1);
    this.msgs.forEach((m, i) => { if (m.req !== undefined) put(requestKey(m.req, m.reqNode), i); });
    return (this.idx = { at, order });
  }

  keys(): string[] { return this.index().order; }

  /**
   * A number that holds two replies of one name (written by the release before this one, which named a
   * reply by the first message's alone): the later one takes the next free name, so his acts by name
   * find each. Run by a write before it files anything.
   */
  uniqueNames(): void {
    for (const at of this.index().at.values()) {
      if (at.length < 2) continue;
      const used = new Set<string>();
      let top = nextPlace(at.flatMap((i) => this.repliesAt(i)), ...at.map((i) => (i < 0 ? this.opener! : this.msgs[i]!))) - 1;
      for (const i of at) {
        const l = this.repliesAt(i);
        const own = l.map((r) => { const twice = used.has(r.name); const name = twice ? r.name.replace(/\d+$/, () => String(++top)) : r.name; used.add(name); return twice ? { ...r, name } : r; });
        if (own.every((r, k) => r === l[k])) continue;
        if (i < 0) this.setOpener({ replies: own }); else this.setMessage(i, { replies: own });
      }
    }
  }

  private repliesAt(i: number): ThreadReply[] { return mergedReplies(this.t as never, i < 0 ? postReplies(this.t as never, validReplies(this.opener?.replies)) : validReplies(this.msgs[i]!.replies)); }

  head(key: string): HeadRef | null {
    const at = this.index().at.get(key);
    if (!at) return null;
    const last = () => { for (let k = at.length - 1; k >= 0; k--) if (at[k]! < 0 || !unreadByNode(this.msgs[at[k]!]!)) return at[k]!; return at[at.length - 1]!; };
    const held = (i: number): RequestFields => (i < 0 ? this.opener! : this.msgs[i]!);
    return {
      key, last,
      next: () => nextPlace(at.flatMap((i) => this.repliesAt(i)), ...at.map(held)),
      drop: (gone) => {
        for (const i of at) {
          const all = this.repliesAt(i), stay = all.filter((r) => !gone(r));
          if (stay.length === all.length) continue;
          const patch = { replies: stay.length ? stay : undefined, namedTo: nextPlace(all, held(i)) - 1 };
          if (i < 0) this.setOpener({ ...patch, replies: stay }); else this.setMessage(i, patch);
        }
      },
      home: (r) => at.find((i) => this.repliesAt(i).some((x) => placeKey(x) === placeKey(r))) ?? at[0]!,
      replies: () => {
        const held = at.map((i) => this.repliesAt(i)).filter((l) => l.length);
        return held.length < 2 ? held[0] ?? [] : held.flat().sort((a, b) => replyPlace(a.name) - replyPlace(b.name) || a.filedAt.localeCompare(b.filedAt));
      },
      set: ({ replies }, on) => {
        const was = new Map<string, number>();
        const before = new Map(at.map((i) => [i, this.repliesAt(i)]));
        for (const [i, l] of before) for (const r of l) if (!was.has(placeKey(r))) was.set(placeKey(r), i);
        const now = new Map<number, ThreadReply[]>(at.map((i) => [i, []]));
        const placeOf = (r: ThreadReply): number => { const named = on?.get(r.name); return named !== undefined && now.has(named) ? named : was.get(placeKey(r)) ?? last(); };
        for (const r of replies) now.get(placeOf(r))!.push(r);
        for (const [i, l] of now) {
          const old = before.get(i)!;
          if (l.length === old.length && l.every((r, k) => r === old[k])) continue;
          if (i < 0) this.setOpener({ replies: l }); else this.setMessage(i, { replies: l.length ? l : undefined });
        }
      },
    };
  }

  round(key: string, fallback: string): string {
    const i = this.index().at.get(key)?.[0];
    if (i === undefined) return fallback;
    if (i < 0) return this.opener?.round ?? fallback;
    return this.msgs.find((m) => m.req !== undefined && requestKey(m.req, m.reqNode) === key && m.round)?.round ?? fallback;
  }

  /** The request of the newest message with a number, else the first post's. */
  latest(): string | null { return this.newest(() => true); }

  /** The request of the newest message the node has read, else the first post's: what its words answer when they name nothing. With none read, the newest. */
  latestRead(): string | null { return this.newest((m) => !unreadByNode(m)) ?? this.latest(); }

  /** The request of his newest message by `at`, else the first post's, else his first: where words of that time stand, never under a question he asked after them. */
  askedBy(at: string): string | null { return this.newest((m) => m.at <= at && !unreadByNode(m)) ?? this.keys()[0] ?? null; }

  private newest(ok: (m: Msg) => boolean): string | null {
    for (let i = this.msgs.length - 1; i >= 0; i--) { const m = this.msgs[i]!; if (m.req !== undefined && ok(m)) return requestKey(m.req, m.reqNode); }
    const o = this.opener;
    return o?.req !== undefined ? requestKey(o.req, o.reqNode) : null;
  }
}
