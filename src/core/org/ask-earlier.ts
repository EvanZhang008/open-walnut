/**
 * What a decision that waits on him said before it was put again (2026-12-28). Its newest words are its words, whole, so the ones
 * before leave the message he decides on: a letter waited for his yes, he asked "Is the ladder back?", and the decision then read
 * "Yes, it is back." over the letter's own choices, with nothing that led to the letter. No code can tell which of two texts he
 * needs, so the decision's box always has a line that opens the earlier ones, whichever way it was put again: a later turn's line,
 * a thread_update, or the asking that follows his own words. THE one reader, for the web's box and for the phone (`askEarlier`).
 *
 * Only where he may miss them: his own words came between the two askings (then the new words may only answer those), or the
 * earlier ones answered him and he never read them. A draft its agent wrote anew by itself is replaced whole: a line that opens
 * nearly the same letter on a third of his open decisions is one more thing to read for nothing. That one the store ended as it was
 * replaced; one nothing was done to, asked again before he had read it at all (2027-01-01), is behind the line, as not read.
 *
 * An earlier version is an asking of the same decision on the card: by its id, or, where his words between gave it a new one, by
 * the very same question once that one is over: two that both wait are two questions (ask-id-words.ts, rule 1). One he decided by a choice ends it: the same question after that is asked for the next time. Words that all
 * stand in the ones he reads now are no version behind them.
 *
 * On the card only the newest wording of a question stands as a message; one that was only taken over by the next (wordingsOn) is left
 * out of the page's messages, and is behind the same line, by the same rule, once he answered the newest. Browser-safe and pure.
 */
import { sameDecisionId } from './ask-id-words.js';
import { isDecisionAck } from './decision-ack.js';
import { decisionSettled } from './decision-mark.js';
import { asksNow } from './kept-served.js';
import { answeredAsk } from './same-question.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { validReplies, wasQuestion, type ThreadReply } from './thread-requests.js';
import { sameQuestionText, standsIn } from './thread-text-stands.js';

/** One earlier version: its words whole, when it was put and by which session, and whether he never read it. */
export interface EarlierAsk { id?: string; at: string; text: string; sid?: string; host?: string; unread?: true }
type Card = { state?: string; closed?: unknown; askId?: string; opener?: unknown; messages?: unknown };

/** The words `r` came with answered him, and no act of his read them: they left his to read only as the decision was put again. */
const neverRead = (r: ThreadReply): boolean => r.from === 'answer' && (!r.acted || r.acted.how === 'legacy');

/** `r` put a question, and nothing was ever done to it: no act of his, and no write of the agent's ended it. */
const untouched = (r: ThreadReply): boolean => r.kind === 'ask' && !r.acted;

/** Which question of its thread `r` is: its id, or its name and time on a thread from before messages had ids. */
export const questionNameOf = (r: Pick<ThreadReply, 'id' | 'name' | 'at'>): string => r.id ?? `${r.name} ${r.at}`;

/** `r` put a question to him, or did until it was taken back. */
export const putQuestion = (r: Pick<ThreadReply, 'kind' | 'voidWhy'>): boolean => r.kind === 'ask' || !!r.voidWhy;

/** What put the same question as `r` among the replies `beside` it: one put otherwise names the one it took the place of. `asks`: which of them put one. */
export function sameQuestion(r: ThreadReply, beside: readonly ThreadReply[], asks: (y: ThreadReply) => boolean = (y) => y.kind === 'ask'): ThreadReply[] {
  const all = [r];
  for (let i = 0; i < all.length; i++) {
    const x = all[i]!;
    for (const y of beside) if (asks(y) && !all.includes(y) && ((!!x.replaces && x.replaces === y.name) || (!!y.replaces && y.replaces === x.name) || sameDecisionId(x.askId, y.askId))) all.push(y);
  }
  return all;
}

/** Every question ever put on the card, the oldest first. */
const askedOn = ({ opener, messages }: Card): ThreadReply[] => [opener, ...(Array.isArray(messages) ? messages : [])]
  .flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter(wasQuestion)
  .sort((a, b) => a.at.localeCompare(b.at) || a.filedAt.localeCompare(b.filedAt));

/** Of `asks`, what was put before `now` as the same question: by its id, by a wording taken over by it (`gone`), or, once over, in the very same words. */
const putBefore = (now: ThreadReply, asks: readonly ThreadReply[], gone: (r: ThreadReply) => boolean): ThreadReply[] =>
  asks.slice(0, asks.indexOf(now)).filter((r) => gone(r) || (!!r.askId && r.askId === now.askId) || (decisionSettled(r) && sameQuestionText(r, now)));

/** One he decided by a choice ends the versions before it. */
const sinceChoice = (rs: ThreadReply[], not: (r: ThreadReply) => boolean = () => false): ThreadReply[] => rs.slice(rs.map((x) => (not(x) ? undefined : x.acted?.how)).lastIndexOf('choice') + 1);

type HisWords = Parameters<typeof answeredAsk>[0] & { at: string; text?: string; replyTo?: { id: string }; delivery?: { withdrawn?: boolean }; replies?: ThreadReply[] };
/** The questions of a card by questionNameOf: those only taken over by a newer wording, each with the newest one, and those he answered or wrote on. */
export interface Wordings { over: ReadonlyMap<string, string>; his: ReadonlySet<string> }
/** Whether the line under `now` comes to `r`, which nothing was done to (earlierAsksOf opens it by the same two rules). */
const lineComesTo = (r: ThreadReply, now: ThreadReply, t: Card): boolean => {
  if (decisionSettled(now)) return true;
  const asks = askedOn(t), named = (x: ThreadReply) => (y: ThreadReply): boolean => questionNameOf(y) === questionNameOf(x), it = asks.find(named(now));
  return !t.closed && !!it && sinceChoice(putBefore(it, asks, named(r))).some(named(r));
};

/**
 * Which wordings of one question, put under one message, were only taken over by the next: over, with no answer and no words of his
 * on them while they were the newest (what he did after that is on the newer one). So is one nothing was done to: no message of the
 * card says it, and the line under the newest one does (earlierAsksOf). One that asks him still, by an id of its own, is none, nor is one
 * taken back unread; nor is one that line does not come to, on a card that closed with the question open or before one he chose: it stays
 * a message, or no place would say it. Told by ids and times alone: two ids with no `replaces` between them are two questions.
 */
export function wordingsOn(t: object): Wordings {
  const { opener, messages } = t as { opener?: HisWords; messages?: readonly HisWords[] };
  const over = new Map<string, string>(), his = new Set<string>();
  const words = (messages ?? []).filter((m) => !m.delivery?.withdrawn && !isDecisionAck(m.text));
  for (const m of [...(opener ? [opener] : []), ...(messages ?? [])]) {
    const asks = (m.replies ?? []).filter(putQuestion);
    for (const r of asks) {
      const later = sameQuestion(r, asks, putQuestion).filter((x) => x.kind === 'ask' && x.at > r.at).sort((a, b) => a.at.localeCompare(b.at));
      const then = (at: string): boolean => !later[0] || at < later[0].at;
      const acted = r.acted && (r.acted.how === 'choice' || r.acted.how === 'reply' || r.acted.how === 'reaction' || r.acted.ended) && then(r.acted.at);
      if (acted || words.some((w) => (!!r.id && w.replyTo?.id === r.id) || (sameDecisionId(answeredAsk(w), r.askId) && w.at >= r.at && then(w.at)))) his.add(questionNameOf(r));
      else if (later.length && (decisionSettled(r) || (untouched(r) && !asksNow(r, asks, t) && lineComesTo(r, later.at(-1)!, t as Card)))) over.set(questionNameOf(r), questionNameOf(later.at(-1)!));
    }
  }
  return { over, his };
}

/**
 * The earlier versions of the decision `t` asks him now, the newest first; none while it asks nothing. `of`: of the question
 * this message of the card puts instead (questionNameOf): one the card keeps open beside what it asks, or one he answered, whose
 * line then opens only what no message of the card says, and none of it as unread: he is through with that question.
 */
export function earlierAsksOf(t: object, of?: string): EarlierAsk[] {
  const { state, closed, askId, messages } = t as Card;
  if ((state !== 'needs' && of === undefined) || (closed && of === undefined) || !Array.isArray(messages)) return [];
  const asks = askedOn(t as Card);
  const now = asks.filter((r) => r.kind === 'ask' && (of !== undefined ? questionNameOf(r) === of : !decisionSettled(r) && (!askId || r.askId === askId))).at(-1);
  const done = !!now && decisionSettled(now);
  if (!now || (closed && !done)) return [];
  const { over, his: wrote } = wordingsOn(t), name = questionNameOf(now);
  const gone = (r: ThreadReply): boolean => over.get(questionNameOf(r)) === name;
  const one = (r: ThreadReply): boolean => gone(r) || (!!r.askId && r.askId === now.askId);
  const same = putBefore(now, asks, gone);
  const before = done ? same.filter(gone) : same;
  const unread = (r: ThreadReply): boolean => neverRead(r) || (untouched(r) && one(r) && !wrote.has(questionNameOf(r)));
  // His one act on the newest is stored on those before it too: it read the newest, and says nothing of whether he saw them.
  const withNow = (r: ThreadReply): boolean => done && gone(r) && !!r.acted && r.acted.how !== 'legacy' && r.acted.at > now.at;
  const his = messages.filter((m) => m && hisOwnMessage(m) && m.text?.trim()).map((m) => String(m.at));
  const out: EarlierAsk[] = [];
  for (const r of sinceChoice(before, withNow).reverse()) {
    const saidIn = (text: string): boolean => standsIn(r.text, text);
    const next = [...same, now].find((x) => x !== r && x.at > r.at);
    const spokeBetween = !!next && his.some((at) => at > r.at && at < next.at);
    if (!spokeBetween && !unread(r) && !withNow(r)) continue;
    if (!r.text.trim() || saidIn(now.text) || saidIn(now.ask ?? '') || out.some((v) => saidIn(v.text))) continue;
    out.push({ ...(r.id ? { id: r.id } : {}), at: r.at, text: r.text, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}), ...(!done && unread(r) ? { unread: true as const } : {}) });
  }
  return out;
}

/** A card as it is served to him: with the earlier versions of the decision it asks (`askEarlier`), so the phone opens the same ones; the same object with none. */
export function withEarlierAsks<T extends object>(t: T): T {
  const askEarlier = earlierAsksOf(t);
  return askEarlier.length ? { ...t, askEarlier } : t;
}
