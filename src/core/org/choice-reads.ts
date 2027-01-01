/**
 * His choice on a decision reads the decision's own box, never the card's other boxes (experiment
 * threads_choice_reads_box): each box has its own Acknowledge, and acknowledging one box never
 * acknowledges the others. A choice treated as a message that reads everything before it
 * (thread-view.ts readsWhatCameBefore) would drop an unread opening post, earlier answers and an
 * update from the card the moment the greyed stay ends.
 *
 * The ONE rule for "an act of his on one box reads that box only" is reads-nothing.ts readsOneBox:
 * a Follow up typed in one box (thread-box-follow-up.ts) is its first member, his choice the second.
 * Each reads its box when it is filed, through that box's own Acknowledge rule (thread-answer-ack.ts
 * ackAnswersOn), and is no receipt for anything else afterwards. This module says which box a
 * decision is drawn from, the same pick the web's card draws it by (web/src/components/org/
 * thread-card-boxes-model.ts cardBoxesOf and boxesOfCard ask decisionEntryOf, decisionWordsOf and
 * askedAfterSummary here; the server and the sweep ask decisionPick, the two together), and reads it.
 * Pure: the web bundles it.
 */
import type { AckSeen } from './thread-answer-ack.js';
import { holdsItem } from './held-marks.js';
import { eachMessageRead } from './reads-nothing.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { cardView, seenFrom, summaryAt, type CardEntry, type CardView, type ViewMessage, type ViewThread } from './thread-view.js';
import { descriptionOf, flat, reportSaidOn, splitEarlier, type Described } from './thread-reply-view.js';
import { decisionSettled, replyBox, requestsOf, standingAsk, type RequestThread, type ThreadReply } from './thread-requests.js';
import { bare, says as saysIt, standsIn } from './thread-text-stands.js';
import { isOfMessage } from './which-message.js';
import { leftBeside } from './undecided.js';

/**
 * The thread asked his decision after its summary was written (`needsAt` after `replyAt`): the
 * summary is the update it was while the card was in To review, never the decision's words, so the
 * decision is a box of its own drawn from none of the card's entries. Pure.
 */
export function askedAfterSummary(t: { needsAt?: string; replyAt?: string }): boolean {
  const asked = t.needsAt ? Date.parse(t.needsAt) : NaN;
  const wrote = t.replyAt ? Date.parse(t.replyAt) : NaN;
  return Number.isFinite(asked) && Number.isFinite(wrote) && wrote < asked;
}

/** What decisionApart reads of a thread. */
export interface DecisionShape {
  needsAt?: string; replyAt?: string; closed?: unknown; state?: string; askId?: string;
  heldAsk?: unknown; reportAsk?: unknown; letter?: { done?: true; off?: true }; choice?: { done?: true; off?: true };
}

/**
 * What `t` asks him is its task's own report, drawn from that. Never where the card asks a question of its own beside it: the report may
 * still name the one that question took the place of (looked up by the report's older id, the question would have no explanation). Pure.
 */
const drawnFromReport = (t: DecisionShape): boolean => !!t.heldAsk || (!!t.reportAsk && !(t.state === 'needs' && !!t.askId && t.askId !== (t.reportAsk as { id?: string }).id));

/**
 * The ONE rule "the decision is a box of its own, drawn from none of the card's entries": asked after
 * its summary (askedAfterSummary), a card holding its task's ask (its question drawn above the boxes
 * the thread had: `heldAsk` as the page reads it, projected on read by thread-report-ask.ts
 * withHeldAsk only onto a thread whose stored `reportAsk` says the task's ask lives there, so the
 * server, filing from the stored thread, asks `reportAsk`), a live decision letter, or a live Board
 * choice (each answered by its own buttons, its words the letter's or the choice's). The server's read of his choice (decisionBoxSeen)
 * reads no entry then, and the page's card (thread-card-boxes-model.ts boxesOfCard, OrgThreads.tsx,
 * PoppedThreadCard.tsx) draws its decision apart by the same answer
 * (tests/web/decision-apart-guard.test.ts enumerates the page's decision kinds). Pure.
 */
export function decisionApart(t: DecisionShape): boolean {
  return askedAfterSummary(t) || drawnFromReport(t) || holdsItem(t);
}

/** A decision's message and all its words (`text`), with the messages of his in its Request (`under`: none for one written under the first post), and the other messages of the node there (`beside`). */
export interface DecisionSaid { reply: ThreadReply; /** What it goes by while it has no id (replyBox). */ box?: string; text: string; under: readonly string[]; beside: ReadonlyArray<Pick<ThreadReply, 'at' | 'text'>> }
/**
 * Each message of `t` that put a decision to him, one the node took back too. The words it came with and its choices are
 * one; the first post of a thread that holds a letter or a Board choice is that decision's words as well. Pure.
 */
export function decisionsSaid(t: DecisionShape & { title?: string; messages?: readonly unknown[]; opener?: unknown }): DecisionSaid[] {
  const heads = [...(t.opener ? [t.opener] : []), ...(t.messages ?? [])] as ReadonlyArray<{ id: string; req?: number; reqNode?: string; replies?: readonly ThreadReply[] }>;
  return heads.flatMap((m) => (m.replies ?? []).filter((r) => (r.kind === 'ask' || !!r.ask) && !!r.text.trim()).map((reply) => {
    const own = heads.filter((x) => x === m || (m.req !== undefined && x.req === m.req && x.reqNode === m.reqNode));
    const others = own.flatMap((x) => x.replies ?? []).filter((r) => r !== reply);
    const post = m === t.opener && holdsItem(t) ? others.find(isOpenerCopy) : undefined;
    // The title and the question are stored in the words' place where the letter or the choice came with none: no words of it.
    return { reply, ...(m.req !== undefined ? { box: replyBox({ req: m.req, ...(m.reqNode ? { node: m.reqNode } : {}), name: reply.name }) } : {}), text: post ? oneText([post.text, reply.text].filter((x) => x !== t.title && x !== reply.ask)) ?? reply.text : reply.text, under: own.flatMap((x) => (x === t.opener ? [] : [x.id])), beside: others.filter((r) => r !== post) };
  }));
}
/** The texts of one message (at most two), each word once: the longer when it says the other. */
const oneText = ([a, b]: string[]): string | undefined => (a === undefined || b === undefined ? a : standsIn(a, b) ? b : standsIn(b, a) ? a : `${a.trim()}\n\n${b.trim()}`);
/**
 * The message on `t` that asked the decision `id` and that he has not answered, the newest one: what explains it, whatever the
 * agent said on the card since (an update written after the question must not take its explanation off the
 * card). One that puts the same question `ask` in the same words is it too: asked again, or given another id since, the thread
 * and its message may name it apart, and matching by the id alone would drop its explanation. Never one left open beside
 * it, which has a box of its own. None when it came with no words (the store keeps the question in their place), or once the newest asking is over: an older one
 * never speaks for it. Pure.
 */
export function questionMessage(t: Parameters<typeof decisionsSaid>[0], id: string | undefined, ask?: string): DecisionSaid | undefined {
  const its = (r: ThreadReply): boolean => (!!id && r.askId === id) || (sameAsked(r, ask) && !(r.undecided && r.keptOpen));
  const asked = decisionsSaid(t).filter(({ reply: r }) => r.kind === 'ask' && its(r)).sort((a, b) => a.reply.at.localeCompare(b.reply.at)), newest = asked[asked.length - 1];
  return !newest || decisionSettled(newest.reply) ? undefined : asked.filter(({ reply: r, text }) => !decisionSettled(r) && text !== r.ask).pop();
}
/** `r` puts the question `ask`, word for word, the marks of its look aside. */
const sameAsked = (r: ThreadReply, ask: string | undefined): boolean => !!ask?.trim() && flat(bare(r.ask ?? '')) === flat(bare(ask));
/** The decision `t` asks him now: the message that stands, or the one its own question was put with (questionMessage) where none does or that one is newer: a question left open beside it never speaks for it (of two cards merged, the newer question would stand over the older one's words, and the older one nowhere). None for a task's ask it holds, which is drawn from that. Pure. */
export function decisionMessage(t: DecisionShape & { messages?: readonly unknown[] }): DecisionSaid | null {
  if (t.closed || t.state !== 'needs' || drawnFromReport(t)) return null;
  const x = t as unknown as RequestThread;
  const a = requestsOf(x).map((v) => standingAsk(v.replies, x)).find((r) => !!r && !leftBeside(r, x));
  const own = questionMessage(x, x.askId, x.ask);
  return (a && !(own && own.reply.at > a.at) ? decisionsSaid(x).find(({ reply: r }) => r.name === a.name && r.at === a.at && r.askId === a.askId) : own) ?? null;
}
/** When what `t` asks him now was put: its own time once it was put otherwise while he was waited on (`needsAt` keeps since when that is). A letter's or a Board choice's card was opened with it and keeps no other time of it. Pure. */
export function questionAt(t: DecisionShape & { messages?: readonly unknown[]; opener?: unknown }): string | undefined {
  const own = decisionMessage(t)?.reply.at;
  return own && own > (t.needsAt ?? '') ? own : t.needsAt ?? (t.letter || t.choice ? (t.opener as { at?: string } | undefined)?.at : undefined);
}
/**
 * When its task's report said something else under what `t` asks him than it was asked with (report-said.ts); none: it did not.
 * Only drawn, as the time of those words: what the question is found by, stands at and is new by stays when it was asked
 * (given as the box's own time, it would push the decision down and draw an older asking of it beside it). Pure.
 */
export function saidUnderAt(t: DecisionShape & Described & { messages?: readonly unknown[] }): string | undefined {
  const place = t.reportAsk as { at?: string; explainedAt?: string } | undefined;
  const [asked, said] = t.heldAsk ? [place?.at, place?.explainedAt] : [questionAt(t), reportSaidOn(t)?.at];
  return said && said > (asked ?? '') ? said : undefined;
}
/**
 * When the message `one` put its decision, where the clock of `t` is another question's: a thread two were merged into keeps the
 * later one's (the older question would show the later one's time). None: its clock is its own. Only drawn, as saidUnderAt is. Pure.
 */
export function askedAtOwn(t: DecisionShape & { messages?: readonly unknown[]; opener?: unknown }, one: DecisionSaid | null): string | undefined {
  const r = one?.reply;
  return r && t.needsAt && r.at < t.needsAt && decisionsSaid(t).some(({ reply: x }) => x !== r && x.at === t.needsAt && !!x.ask?.trim() && !sameAsked(x, r.ask)) ? r.at : undefined;
}
/** Words said at `at` and drawn under these messages of his (none: the card's summary) are a decision's own: they stand in its message, said at its time or, with no other message of its Request that says them, nearest it. In doubt they are the other's, his to read. Pure. */
export const inDecision = (text: string | undefined, at: string | undefined, under: ReadonlyArray<{ id: string }>, a: DecisionSaid): boolean =>
  !!text?.trim() && (!under.length || under.some((m) => a.under.includes(m.id))) && standsIn(text, a.text)
  && a.beside.every((x) => {
    if (!standsIn(text, x.text)) return !at || apart(x.at, at) >= apart(a.reply.at, at);
    return at && at === a.reply.at ? x.at !== at : x.text !== text && (!at || apart(x.at, at) > apart(a.reply.at, at));
  });
const apart = (a: string, b: string): number => Math.abs(Date.parse(a) - Date.parse(b));
/** No other message of the decision's Request was said nearer to `at` than the decision: given later, beside another, the same words are an answer of their own, his to read. Pure. */
const nearestTo = (at: string | undefined, a: DecisionSaid): boolean => !at || a.beside.every((x) => apart(x.at, at) >= apart(a.reply.at, at));

/** The decision's words when no unread entry holds them, and when written. `said`: they are an answer's on the card, of that time. */
export interface DecisionWords { text: string; at?: string; said?: true }
/** The stored description, else the card's whole summary, which is its newest answer. Pure. */
export function decisionWordsOf<M extends ViewMessage>(t: ViewThread<M> & Described, card: Pick<CardView<M>, 'summary'>): DecisionWords | null {
  const stored = splitEarlier(descriptionOf(t)?.trim() ?? '').head;
  const at = summaryAt(t);
  if (stored) return { text: stored, ...(at ? { at } : {}) };
  return card.summary.whole ? { text: card.summary.text, said: true, ...(card.summary.at ? { at: card.summary.at } : {}) } : null;
}

/**
 * `says`, all a card has to draw its question `ask` with (put at `askedAt`) where no message on it is that question's, is
 * another message's: one that is no question says those very words, or they were written after the question was put. Then the
 * box draws the question and its choices alone, and the words stand where they were said (a plain answer written
 * after the question must not stand in its box as what is asked). Words that hold the question, in bold too, are its own, and so
 * are those a message put it with, but for one that was over by then: he decided on those, and they stay with it (a question
 * asked anew after an answer must not stand under the explanation of the answered one, with its own nowhere). A thread of before the numbered replies says nothing of who wrote what: never there. Pure.
 */
export function anothersWords(t: { messages?: readonly unknown[]; opener?: unknown; replyAt?: string }, says: string | undefined, ask: string | undefined, askedAt: string | undefined): boolean {
  if (!says?.trim() || !ask?.trim() || standsIn(bare(ask), bare(says))) return false;
  const said = ([...(t.opener ? [t.opener] : []), ...(t.messages ?? [])] as ReadonlyArray<{ replies?: readonly ThreadReply[] }>).flatMap((m) => m.replies ?? []);
  const over = (r: ThreadReply): boolean => r.kind === 'ask' && decisionSettled(r) && !!askedAt && r.acted!.at <= askedAt && saysIt(r.text, says);
  if (said.some((r) => r.kind === 'ask' && sameAsked(r, ask) && flat(r.text) === flat(says) && !over(r))) return false;
  return said.some((r) => over(r) || (r.kind !== 'ask' && flat(r.text) === flat(says))) || (said.length > 0 && !!askedAt && !!t.replyAt && t.replyAt > askedAt);
}

/**
 * The unread entry of a card waiting on his decision that its decision box is drawn from, oldest
 * first: an exchange whose answer is the description (or the answer the decision's words are: `from`), a first post that is it, or the node's own news; none when no entry is it. Pure.
 */
export function decisionEntryOf<M extends ViewMessage>(entries: readonly CardEntry<M>[], from?: DecisionWords | null): CardEntry<M> | null {
  for (const e of entries) {
    if (e.kind === 'exchange' && e.exchange) {
      if (e.described || (!!from?.said && e.at === from.at)) return e;
      continue;
    }
    if (e.kind === 'opener') {
      if (e.described) return e;
      continue;
    }
    if (e.joined) continue;
    return e;
  }
  return null;
}

/**
 * The ONE pick "what the decision of `t` is drawn from", for the server's read of his choice
 * (decisionBoxSeen) and for the sweep, which never counts the decision's own box as words to
 * acknowledge (thread-sweep.ts decisionOwn): the entry of `card` the box is (decisionEntryOf), with the
 * decision's words (decisionWordsOf). An entry whose words the decision's own message
 * holds is it first (decisionMessage); else null when the decision is a box of its own (decisionApart),
 * drawn from no entry.
 *
 * `own`: where the card draws each message by itself (eachMessageRead), and what the box would stand on is another message
 * than the one that asks, the box is that message alone: its words, its time, no entry. So his choice leaves the other
 * one, which has its own Acknowledge, his to read (else an answer, or news written after the question, would be read
 * by it unseen, and the answer drawn twice). With no message of the question's own, another message's words are never
 * its own either (anothersWords). Pure but for the switch.
 */
export function decisionPick<M extends ViewMessage>(t: ViewThread<M> & Described & DecisionShape & { ask?: string }, card: Pick<CardView<M>, 'summary' | 'entries'>): { entry: CardEntry<M> | null; words: string | undefined; own?: { at: string } } | null {
  const one = decisionMessage(t);
  const its = one && (card.entries ?? []).find((e) => e.kind === 'exchange' && !!e.exchange?.answer && e.exchange.messages.some((m) => one.under.includes(m.id)) && isOfMessage(e.exchange.answer, one.reply, one.box) && nearestTo(e.at, one));
  if (its) return { entry: its, words: one.text.trim() };
  if (decisionApart(t)) return null;
  const from = decisionWordsOf(t, card), words = from?.text.trim();
  const entry = decisionEntryOf(card.entries ?? [], from);
  const says = entry?.text ?? words ?? '';
  if (one && eachMessageRead() && !(says && (standsIn(one.text, says) || standsIn(says, one.text)))) return { entry: null, words: one.text.trim(), own: { at: one.reply.at } };
  if (!one && eachMessageRead() && entry?.kind !== 'opener' && anothersWords(t, says, t.ask, questionAt(t))) return { entry: null, words: undefined, own: { at: questionAt(t) ?? '' } };
  return { entry, words };
}

/** An entry as its Acknowledge names it: its ack id (a node entry: its kind) and the time the card draws it; null for an exchange with nothing to name. Pure. */
export function entrySeen<M extends ViewMessage>(e: CardEntry<M>): AckSeen | null {
  if (e.kind === 'exchange') return e.ackId ? { id: e.ackId, at: e.at } : null;
  return { id: e.kind, at: e.at };
}

/**
 * What the decision box of `t`, a thread waiting on his decision, reads as its Acknowledge would: the
 * entry it is drawn from (decisionPick), by its ack id and the time the card draws it; null when it
 * is drawn from nothing he has to read (a box of its own: decisionApart, or no entry is it).
 *
 * `sentAt`: his choice was not sent live (a drained send, a phone queue past LIVE_SEND_MS), sent at
 * that time. It still answered the decision he saw, so it reads the decision's box when that box was
 * written before he sent and the card asked nothing newer since (questionAt not after it); else
 * nothing, as the card he saw is not known. Pure.
 */
export function decisionBoxSeen<M extends ViewMessage>(t: ViewThread<M> & Described & DecisionShape, shared: ReadonlySet<string>, sentAt?: string): AckSeen | null {
  // Stored, a card says not whether he saw its own question or its task's report's (withHeldAsk): his choice reads neither box, and what was not on his card stays his to read.
  if (t.reportAsk) return null;
  if (sentAt !== undefined && (questionAt(t) ?? '') > sentAt) return null;
  const e = decisionPick(t, cardView(t, shared, { reply: true }))?.entry;
  if (!e) return null;
  // Written by when this leader filed it (seenFrom): words that reached it after his send were not on his card.
  const written = e.exchange?.answer ? seenFrom(e.exchange.answer) : e.at;
  if (sentAt !== undefined && !(!!written && written <= sentAt)) return null;
  return entrySeen(e);
}
