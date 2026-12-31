/**
 * What a decision that waits on him said before it was put again (2026-12-28). Its newest words are its words, whole, so the ones
 * before leave the message he decides on: a letter waited for his yes, he asked "Is the ladder back?", and the decision then read
 * "Yes, it is back." over the letter's own choices, with nothing that led to the letter. No code can tell which of two texts he
 * needs, so the decision's box always has a line that opens the earlier ones, whichever way it was put again: a later turn's line,
 * a thread_update, or the asking that follows his own words. THE one reader, for the web's box and for the phone (`askEarlier`).
 *
 * Only where he may miss them: his own words came between the two askings (then the new words may only answer those), or the
 * earlier ones answered him and he never read them. A draft its agent wrote anew by itself is replaced whole: a line that opens
 * nearly the same letter on a third of his open decisions is one more thing to read for nothing.
 *
 * An earlier version is an asking of the same decision on the card: by its id, or, where his words between gave it a new one, by
 * the very same question. One he decided by a choice ends it: the same question after that is asked for the next time. Words that all
 * stand in the ones he reads now are no version behind them. Browser-safe and pure.
 */
import { decisionSettled } from './decision-mark.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { validReplies, wasQuestion, type ThreadReply } from './thread-requests.js';
import { sameQuestionText, standsIn } from './thread-text-stands.js';

/** One earlier version: its words whole, when it was put and by which session, and whether it answered him too and he never read it. */
export interface EarlierAsk { id?: string; at: string; text: string; sid?: string; host?: string; unread?: true }
type Card = { state?: string; closed?: unknown; askId?: string; opener?: unknown; messages?: unknown };

/** The words `r` came with answered him, and no act of his read them: they left his to read only as the decision was put again. */
const neverRead = (r: ThreadReply): boolean => r.from === 'answer' && (!r.acted || r.acted.how === 'legacy');

/** Which question of its thread `r` is: its id, or its name and time on a thread from before messages had ids. */
export const questionNameOf = (r: Pick<ThreadReply, 'id' | 'name' | 'at'>): string => r.id ?? `${r.name} ${r.at}`;

/**
 * The earlier versions of the decision `t` asks him now, the newest first; none while it asks nothing. `of`: of the question
 * this message of the card asks instead (questionNameOf), one the card keeps open beside what it asks.
 */
export function earlierAsksOf(t: object, of?: string): EarlierAsk[] {
  const { state, closed, askId, opener, messages } = t as Card;
  if ((state !== 'needs' && of === undefined) || closed || !Array.isArray(messages)) return [];
  const asks = [opener, ...messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter(wasQuestion)
    .sort((a, b) => a.at.localeCompare(b.at) || a.filedAt.localeCompare(b.filedAt));
  const now = asks.filter((r) => r.kind === 'ask' && !decisionSettled(r) && (of !== undefined ? questionNameOf(r) === of : !askId || r.askId === askId)).at(-1);
  if (!now) return [];
  const before = asks.slice(0, asks.indexOf(now)).filter((r) => (!!r.askId && r.askId === now.askId) || sameQuestionText(r, now));
  const his = messages.filter((m) => m && hisOwnMessage(m) && m.text?.trim()).map((m) => String(m.at));
  const out: EarlierAsk[] = [];
  for (const r of before.slice(before.map((x) => x.acted?.how).lastIndexOf('choice') + 1).reverse()) {
    const saidIn = (text: string): boolean => standsIn(r.text, text);
    const next = [...before, now].find((x) => x !== r && x.at > r.at);
    const spokeBetween = !!next && his.some((at) => at > r.at && at < next.at);
    if (!spokeBetween && !neverRead(r)) continue;
    if (!r.text.trim() || saidIn(now.text) || saidIn(now.ask ?? '') || out.some((v) => saidIn(v.text))) continue;
    out.push({ ...(r.id ? { id: r.id } : {}), at: r.at, text: r.text, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}), ...(neverRead(r) ? { unread: true as const } : {}) });
  }
  return out;
}

/** A card as it is served to him: with the earlier versions of the decision it asks (`askEarlier`), so the phone opens the same ones; the same object with none. */
export function withEarlierAsks<T extends object>(t: T): T {
  const askEarlier = earlierAsksOf(t);
  return askEarlier.length ? { ...t, askEarlier } : t;
}
