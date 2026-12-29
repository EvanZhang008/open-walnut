/**
 * Step `read_unseen`: only counts, never writes. From 2026-12-28T23:19Z his words in a Request, and from 2026-12-29T04:08Z his press
 * on an option, marked read every earlier message of that Request, by the server's clock. Two kinds he had not read were among them:
 * one he had put aside until later, and one that came after his card was drawn and before he sent (request-replied.ts hadBefore stops
 * both since). The first is exact. Of the second only the time between is known, so it is told in seconds, for a person to
 * judge. The step `settled` with `unread: true` gives each back. Ids and times, never a word. Pure.
 */
import { isOpenerCopy, snoozeOf } from './thread-message-fields.js';
import { isRaw, repliesIn, type Raw } from './thread-one-shape.js';
import type { ThreadMessage } from './thread-message-types.js';
import type { ThreadReply } from './thread-requests.js';

/** When each door began to read what stood before. */
export const TYPED_SINCE = '2026-12-28T23:19:00.000Z', PRESSED_SINCE = '2026-12-29T04:08:00.000Z';
/** How long before his act a message came, in seconds: those up to the second are named, those up to the last only counted. */
export const BANDS = [10, 60, 300] as const;

export interface UnseenRead {
  /** Its id; `opener`: the first post, as `settled` names it. */ reply: string;
  door: 'typed' | 'pressed';
  /** Whole seconds between the message and his act. */ gap: number;
  /** A question of the node's: `settled` gives none back. */ decision?: true;
  /** Put aside: until when. */ until?: string;
}
export interface ReadUnseen { aside: UnseenRead[]; after: UnseenRead[] }

const ms = (iso: string | undefined): number => Date.parse(iso ?? '');

export function readUnseen(kept: Raw): ReadUnseen {
  const out: ReadUnseen = { aside: [], after: [] };
  const post = isRaw(kept.opener) ? kept.opener : undefined;
  const his = (Array.isArray(kept.messages) ? kept.messages : []).filter(isRaw) as unknown as ThreadMessage[];
  for (const h of [post, ...his as unknown as Raw[]]) for (const raw of h ? repliesIn(h) : []) {
    const r = raw as unknown as ThreadReply;
    if (r.acted?.how !== 'reply') continue;
    const at = ms(r.acted.at), by = his.find((m) => m.at === r.acted!.at), door = by?.chose ? 'pressed' : 'typed';
    if (!(at >= ms(door === 'pressed' ? PRESSED_SINCE : TYPED_SINCE))) continue;
    // The one he wrote on is his act on it, put aside or not.
    if (by && (by.replyTo ? by.replyTo.id === r.id : by.reReplies?.includes(r.name))) continue;
    const gap = Math.floor((at - Math.max(ms(r.at), ms(r.filedAt) || 0)) / 1000), snooze = snoozeOf(r, post);
    const one: UnseenRead = { reply: r.id ?? (isOpenerCopy(r) ? 'opener' : r.name), door, gap, ...(r.kind === 'ask' ? { decision: true as const } : {}) };
    if (snooze && ms(snooze.until) > at && !(ms(snooze.at) > at)) out.aside.push({ ...one, until: snooze.until });
    else if (gap >= 0 && gap <= BANDS[2]) out.after.push(one);
  }
  return out;
}
