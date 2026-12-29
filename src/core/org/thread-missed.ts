/**
 * Two more counts of the step `read_unseen`, which writes nothing (thread-read-unseen.ts). Ids and times, never a word. Pure.
 *
 * `typed_missed`: messages an answer typed in a decision's own field should have marked read and did not, for a result had come
 * under the decision before it was sent (request-replied.ts repliedTo). What the card had drawn before the answer is read by the
 * very rule of the write (readWithAnswer). The step `settled` marks each handled.
 *
 * `lost_decisions`: a decision stored as a plain message, so its choices are gone from its Request, while the card asks it on; or
 * once was, after an older question was answered beside it (thread-requests.ts standingAsk). `waits`: the card asks it still and no
 * answer names it: `settled` with `asks: true` makes it a question again.
 */
import { readWithAnswer } from './request-replied.js';
import { answeredAsk } from './same-question.js';
import { actMarked } from './thread-answer-facts.js';
import { isRaw, repliesIn, type Raw } from './thread-one-shape.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { TYPED_SINCE } from './thread-read-unseen.js';
import type { ThreadMessage } from './thread-message-types.js';
import type { ThreadReply } from './thread-requests.js';

export interface TypedMissed { reply: string; /** When it came, and when his answer went. */ at: string; answered: string; /** His card was known to have drawn it; without, it came before he sent by the server's clock alone. */ drawn?: true }
export interface LostDecision { reply: string; at: string; waits: boolean }
export interface Missed { typed: TypedMissed[]; lost: LostDecision[] }

type Card = Raw & { state?: string; askId?: string };
const hisOf = (t: Raw): ThreadMessage[] => (Array.isArray(t.messages) ? t.messages.filter(isRaw) : []) as unknown as ThreadMessage[];
const requestsIn = (t: Raw): ThreadReply[][] => [t.opener, ...hisOf(t) as unknown as Raw[]].filter(isRaw).map((h) => repliesIn(h) as unknown as ThreadReply[]);
const nameOf = (r: ThreadReply): string => r.id ?? (isOpenerCopy(r) ? 'opener' : r.name);

/** The decision `r`, asked by `t` and by no message that is a question, waits on: no word of his names it. */
export function asksUnsaid(t: Raw, r: ThreadReply): boolean {
  const { state, askId } = t as Card;
  return !t.closed && state === 'needs' && !!askId && r.askId === askId && r.kind === 'answer'
    && !requestsIn(t).flat().some((x) => x.kind === 'ask' && x.askId === askId) && !hisOf(t).some((m) => answeredAsk(m) === askId);
}

export function missedOn(t: Raw): Missed {
  const all = requestsIn(t), found = new Map<string, TypedMissed>();
  for (const m of hisOf(t)) {
    if (m.via !== 'follow-up' || m.re || actMarked(m) || m.beside || m.at < TYPED_SINCE || m.onQuestion?.thanks || !(m.chose || m.onQuestion?.named)) continue;
    const id = m.onQuestion?.askId, ask = all.flat().filter((r) => r.kind === 'ask' && (id ? r.askId === id : r.acted?.at === m.at)).at(-1);
    for (const reply of ask?.id ? readWithAnswer(t as never, ask.id, m) : []) {
      const r = all.flat().find((x) => x.id === reply || (isOpenerCopy(x) && (t.opener as { id?: string } | undefined)?.id === reply));
      if (r && !found.has(reply)) found.set(reply, { reply: nameOf(r), at: r.at, answered: m.at, ...(m.drewTo ? { drawn: true as const } : {}) });
    }
  }
  const lost = all.flatMap((replies) => replies.flatMap((r, i) => {
    if (r.kind !== 'answer' || !r.askId || r.replacedBy || r.voidWhy) return [];
    const waits = asksUnsaid(t, r);
    // An older question stored after it, as it was answered.
    const beside = replies.slice(i + 1).some((x) => x.kind === 'ask' && !!x.acted && x.askId !== r.askId && x.at < r.at && x.filedAt > r.filedAt);
    return waits || beside ? [{ reply: nameOf(r), at: r.at, waits }] : [];
  }));
  return { typed: [...found.values()], lost };
}
