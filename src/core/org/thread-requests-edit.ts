/**
 * The editable copy of one thread the requests write layer works on (thread-requests-write.ts), with
 * an index of where each request lives: its head (the message that holds its replies, else its first
 * message; a first post its opener). The index is rebuilt only after a change that moves a request's
 * fields, so a write reads it in linear time however long the thread (review 2026-12-08, finding 8).
 * Pure.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { requestKey, validReplies, type RequestFields, type ThreadReply } from './thread-requests.js';

export type Msg = ThreadMessage & RequestFields & { re?: string; answers?: { ask_id: string } };
export type Head = { replies?: ThreadReply[]; round?: string };
export interface HeadRef { key: string; get: () => Head; set: (h: Head) => void; replies: () => ThreadReply[] }

const REQ_FIELDS = new Set(['req', 'reqNode', 'replies', 'round', 'reactsTo']);

export class Edit {
  t: OrgThread;
  private copied = false;
  private idx: { heads: Map<string, number>; order: string[] } | null = null;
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
  setMessage(i: number, patch: Partial<Msg>): void {
    this.copy();
    this.t.messages[i] = { ...this.t.messages[i]!, ...patch } as ThreadMessage;
    if (Object.keys(patch).some((k) => REQ_FIELDS.has(k))) this.idx = null;
  }
  setOpener(patch: Partial<RequestFields>): void { this.copy(); this.t.opener = { ...this.t.opener!, ...patch }; this.idx = null; }
  /** Put a message or the first post back whole (its fields as the normalizer kept them). */
  replaceMessage(i: number, m: ThreadMessage): void { this.copy(); this.t.messages[i] = m; this.idx = null; }
  replaceOpener(o: NonNullable<OrgThread['opener']>): void { this.copy(); this.t.opener = o; this.idx = null; }

  /** Where each request's head is (-1: the opener), and the requests in thread order. */
  private index(): { heads: Map<string, number>; order: string[] } {
    if (this.idx) return this.idx;
    const heads = new Map<string, number>();
    const order: string[] = [];
    const o = this.opener;
    if (o?.req !== undefined) { const k = requestKey(o.req, o.reqNode); heads.set(k, -1); order.push(k); }
    this.msgs.forEach((m, i) => {
      if (m.req === undefined) return;
      const k = requestKey(m.req, m.reqNode);
      const at = heads.get(k);
      if (at === undefined) { heads.set(k, i); order.push(k); } else if (at >= 0 && !this.msgs[at]!.replies && m.replies) heads.set(k, i);
    });
    return (this.idx = { heads, order });
  }

  keys(): string[] { return this.index().order; }

  head(key: string): HeadRef | null {
    const i = this.index().heads.get(key);
    if (i === undefined) return null;
    if (i < 0) return { key, get: () => this.t.opener as Head, set: (h) => this.setOpener(h), replies: () => validReplies(this.opener?.replies) };
    return { key, get: () => this.t.messages[i] as Head, set: (h) => this.setMessage(i, h), replies: () => validReplies((this.t.messages[i] as Msg).replies) };
  }

  round(key: string, fallback: string): string {
    const i = this.index().heads.get(key);
    if (i === undefined) return fallback;
    if (i < 0) return this.opener?.round ?? fallback;
    return this.msgs.find((m) => m.req !== undefined && requestKey(m.req, m.reqNode) === key && m.round)?.round ?? fallback;
  }

  /** The request of the newest message with a number, else the first post's. */
  latest(): string | null {
    for (let i = this.msgs.length - 1; i >= 0; i--) { const m = this.msgs[i]!; if (m.req !== undefined) return requestKey(m.req, m.reqNode); }
    const o = this.opener;
    return o?.req !== undefined ? requestKey(o.req, o.reqNode) : null;
  }
}
