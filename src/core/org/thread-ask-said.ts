/**
 * Step `asks_filed`: a decision that waits on the user by its card alone, its question and choices with no message that asks them (a card
 * from before the requests kept every reply), gets that message, since every message of the node is one stored
 * message. Which one it is, and where, is the write's own rule (ask-unfiled.ts withAskFiled), so the step and a write make the same.
 * What the user sees of the card stays: the decision waits as it did, now under its message's id, and at the next ordinary write too
 * (thread-step-check.ts). One where that is not so is left as it is, and named with why. Pure.
 */
import { askUnplaced, withAskFiled, type AskUnplaced } from './ask-unfiled.js';
import { repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import type { RequestFields } from './thread-requests.js';
import { fewerWithAsk, outlastsNextWrite, sees, seesOf } from './thread-step-check.js';
import { newReplyId } from './thread-reply-id.js';
import type { OrgThread } from './threads-model.js';

/** `under`: `opener`, or the user's message whose Request it was asked in. */
export interface AskPut { reply: string; under: string; choices: number; characters: number; /** Its words were counted unread as the card's summary too. */ fewer: 0 | 1 }
/** `his_words`: the card's text over the decision is the user's own, which no message of the agent takes. */
export type AskLeft = 'would_change_more' | 'next_write' | 'his_words' | AskUnplaced;
export interface AskSaid { made: Raw; put?: AskPut; left?: AskLeft }

/**
 * `t` with that decision filed as the write files it. The card's words answered every question of the user that stood over them; filed under the
 * newest, the decision names the others it answers (`for`), so none of them starts waiting that did not wait on `was`.
 */
export function withAskKept(t: OrgThread, was: OrgThread, now: number): OrgThread {
  const filed = withAskFiled(t);
  if (filed === t) return t;
  const before = new Set(seesOf(was, now).waits), more = seesOf(filed, now).waits.filter((id) => !before.has(id));
  const others = [...new Set(more.flatMap((id) => (filed.messages as Array<RequestFields & { id: string }>).filter((m) => m.id === id && m.req !== undefined && !m.reqNode).map((m) => m.req!)))];
  if (!others.length) return filed;
  const had = new Set(storedReplies(t as unknown as Raw).map((r) => `${String(r.name)} ${String(r.at)}`));
  return withHeads(filed as unknown as Raw, (h) => (repliesIn(h).some((r) => !had.has(`${String(r.name)} ${String(r.at)}`))
    ? { ...h, replies: repliesIn(h).map((r) => (had.has(`${String(r.name)} ${String(r.at)}`) ? r : { ...r, for: others })) } : h)) as unknown as OrgThread;
}

export function askSaid(kept: Raw, read: ReadBy, now: number): AskSaid {
  const t = read(kept), filed = t && withAskKept(t, t, now);
  if (!t || !filed) return { made: kept };
  if (filed === t) { const left = askUnplaced(t); return { made: kept, ...(left ? { left } : {}) }; }
  if (t.reply_by === 'human') return { made: kept, left: 'his_words' };
  // The one reply it has more, and the message of the card it is under.
  let ask: Raw | undefined, under: unknown;
  const was = new Map<unknown, number>();
  withHeads(t as unknown as Raw, (h) => { was.set(h.id ?? null, repliesIn(h).length); return h; });
  withHeads(filed as unknown as Raw, (h) => { if (repliesIn(h).length > (was.get(h.id ?? null) ?? 0)) { ask = repliesIn(h).at(-1); under = h.id ?? null; } return h; });
  if (!ask) return { made: kept };
  const id = newReplyId(`${String(kept.id)}|${String(ask.at)}|asked`), n = typeof kept.nextN === 'number' ? kept.nextN : undefined;
  const message: Raw = { ...ask, id, ...(n === undefined ? {} : { n }) };
  const made: Raw = { ...withHeads(kept, (h) => ((h.id ?? null) === under ? { ...h, replies: [...(Array.isArray(h.replies) ? h.replies as unknown[] : []), message] } : h)), ...(n === undefined ? {} : { nextN: n + 1 }) };
  const fewer = fewerWithAsk(sees(kept, read, now), sees(made, read, now), id);
  if (fewer === null) return { made: kept, left: 'would_change_more' };
  if (!outlastsNextWrite(t, read(made)!, now)) return { made: kept, left: 'next_write' };
  return { made, put: { reply: id, under: under === ((kept.opener as Raw | undefined)?.id ?? null) ? 'opener' : String(under), choices: Array.isArray(message.options) ? message.options.length : 0, characters: String(message.text).length + String(message.ask ?? '').length, fewer } };
}
