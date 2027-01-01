/**
 * The words a question on a card stands with: what he decides it by (2026-12-28). ONE RULE for a thread_update and a card
 * line: the question that waits, or waited, put again keeps its words, those its card shows, or its own message where a later
 * result took their place on the card. A question put in another text stands with its own words alone, for the ones there were
 * written for the one before, and stay in its message: words on the wood tell nothing about the paint. The same question in
 * other words is so only by decision="same". Read from fields and stored texts, never from what the words mean. Pure.
 */
import crypto from 'node:crypto';
import type { OrgThread, ThreadPatch, ThreadsFile, ThreadWriter } from './threads-model.js';
import { descriptionOf, splitEarlier } from './thread-reply-view.js';
import { liveHeld } from './held-marks.js';
import { wordsThenAsk } from './thread-requests-replies.js';
import { askedAt, asksOn, lastHisMessage, repliesOn } from './thread-return.js';
import { plainLabels } from '../../lib/card-question.js';
import { choicesOf } from './thread-ask-choices.js';
import type { ThreadReply } from './thread-requests.js';
import { bare, norm, sameQuestionText, saysOnlyAsk, standsIn, withoutAsk } from './thread-text-stands.js';
import { asksDecision } from './undecided.js';
import { named } from './which-message-name.js';

const ms = (iso: string | undefined): number => { const n = Date.parse(iso ?? ''); return Number.isFinite(n) ? n : 0; };

export type AskedThread = Pick<OrgThread, 'state' | 'closed'> & Partial<Pick<OrgThread, 'ask' | 'reply' | 'opener' | 'options' | 'needsAt' | 'replyAt' | 'messages' | 'letter'>>;

/**
 * The thread's summary was written for the decision it asks: it waits on him now, or it did, he
 * wrote on it since (his words moved it out of needs) and no summary was written after his words.
 * A summary older than the ask, or one written after his words, is another matter's: an earlier
 * result. So is one filed as a message of its own (by its time), said after the question. Pure.
 */
export function summaryIsTheDecisions(t: AskedThread): boolean {
  if (t.closed) return false;
  if (t.state === 'needs') return true;
  const asked = askedAt(t);
  if (!asked || !t.replyAt || ms(t.replyAt) < ms(asked)) return false;
  const his = lastHisMessage({ messages: t.messages ?? [], options: t.options, letter: t.letter });
  return !!his && ms(his.at) > ms(asked) && ms(t.replyAt) <= ms(his.at) && !(t.replyAt > asked && repliesOn(t).some((r) => r.kind !== 'ask' && r.at === t.replyAt));
}

/**
 * The message that asks what the card asks, or asked last, by what is stored: the card's id, else its question. Where neither names one, the
 * only question that waits, or, with none waiting, the newest he wrote on. Several waiting and none named: undefined, for joined to the wrong one, his answer
 * to the card's would end the other unseen (2026-12-28).
 */
function itsMessage(t: AskedThread & Pick<Partial<OrgThread>, 'askId'>): ThreadReply | undefined {
  const newest = (rs: readonly ThreadReply[]): ThreadReply | undefined => rs.reduce<ThreadReply | undefined>((a, x) => (a && a.at > x.at ? a : x), undefined);
  const all = asksOn(t), byId = t.askId ? all.filter((x) => x.askId === t.askId) : [], byAsk = byId.length || !t.ask?.trim() ? byId : all.filter((x) => sameQuestionText(x, { ask: t.ask }));
  const open = all.filter((x) => !x.acted), r = newest(byAsk) ?? (open.length > 1 ? undefined : open[0] ?? newest(all));
  return r && (!r.acted || r.acted.how === 'reply') && !(t.askId && r.askId && t.askId !== r.askId) ? r : undefined;
}

/** `ask` is the question `t` asks: the very text it, or its message, keeps. One that neither keeps is never looked for in the words: the agent says decision="same". */
const isItsQuestion = (t: AskedThread, ask: string): boolean => sameQuestionText(t.ask?.trim() ? t : itsMessage(t) ?? {}, { ask });

/**
 * `t` with its question kept ONE way: the card and the message that asks it have the same id, the same question, and that message
 * holds every word the card shows over it that no message says. Older versions left each of these on one of the two alone, and each rule of a write
 * read the half that lacked it. So a write meets a card only in this shape (threads-store.ts), and
 * a step that runs over the stored cards once makes the same. A question that neither keeps is left unknown: it is somewhere in the text, and none is
 * read out of it. The question of a letter, a Board choice or a task's report ends by its own item, and is left. `t` itself where nothing is to do. Pure.
 */
export function oneQuestion(t: OrgThread): OrgThread {
  if (t.closed || t.movedTo || t.mergedInto || t.reportAsk || liveHeld(t, 'letter') || liveHeld(t, 'choice')) return t;
  const r = itsMessage(t);
  if (!r || (t.ask?.trim() && r.ask?.trim() && !sameQuestionText(t, r))) return t;
  const ask = t.ask?.trim() ? t.ask : r.ask, open = !r.acted, needs = t.state === 'needs';
  const askId = r.askId ?? (open ? t.askId ?? `ask-${crypto.createHash('sha256').update(`${t.id}|${r.id ?? r.at}`).digest('hex').slice(0, 6)}` : undefined);
  const shown = t.reply_by !== 'human' && summaryIsTheDecisions(t) ? splitEarlier(descriptionOf(t) ?? '').head.trim() : '';
  // A card that names this message as its last words is that write's to join, for only it knows whether the question goes on (thread-requests-replies.ts lastSaysAll).
  const held = !shown || (!!r.id && t.last === r.id && norm(r.text) !== norm(ask ?? '')) || [(t.opener as { text?: string } | undefined)?.text ?? '', ...repliesOn(t).map((x) => x.text)].some((x) => standsIn(shown, x));
  const text = held ? r.text : norm(r.text) === norm(ask ?? '') ? shown : wordsThenAsk(r.text, shown);
  const card = { ...(ask && !t.ask?.trim() ? { ask } : {}), ...(needs && askId && !t.askId ? { askId } : {}) };
  const own = { ...(ask && !r.ask?.trim() ? { ask } : {}), ...(askId && !r.askId ? { askId } : {}), ...(text !== r.text ? { text } : {}) };
  if (!Object.keys(card).length && !Object.keys(own).length) return t;
  const on = <M extends object>(m: M): M => { const rs = (m as { replies?: ThreadReply[] }).replies; return Array.isArray(rs) && rs.some((x) => x.name === r.name && x.at === r.at && x.kind === 'ask') ? { ...m, replies: rs.map((x) => (x.name === r.name && x.at === r.at && x.kind === 'ask' ? { ...x, ...own } : x)) } : m; };
  return { ...t, ...card, ...(Object.keys(own).length ? { ...(t.opener ? { opener: on(t.opener) } : {}), messages: t.messages.map(on) } : {}) };
}

/** Every card of `file` so (oneQuestion); `file` itself where none changes. */
export function oneQuestions(file: ThreadsFile): ThreadsFile {
  // A question that took in the words over it may be the message the card's summary is (which-message.ts).
  const threads = file.threads.map((t) => { const now = oneQuestion(t); return now === t ? t : named(now, t); });
  return threads.some((t, i) => t !== file.threads[i]) ? { ...file, threads } : file;
}

/**
 * `made`, a write's result on `read` = oneQuestions(`raw`): a card the write did not touch is as it was stored. One it left at rest takes no question
 * the read gave it: its message keeps that, and a write that only files words changes nothing else on the card.
 */
export function untouchedAsStored(raw: ThreadsFile, read: ThreadsFile, made: ThreadsFile): ThreadsFile {
  if (raw === read) return made;
  const was = new Map(read.threads.map((t, i) => [t, raw.threads[i]!])), given = new Map(read.threads.flatMap((t, i) => (t.ask && raw.threads[i]!.ask === undefined ? [[t.id, t.ask] as const] : [])));
  const atRest = (t: OrgThread): OrgThread => { if (t.state === 'needs' || !t.ask || given.get(t.id) !== t.ask) return t; const { ask: _given, ...rest } = t; return rest; };
  return { ...made, threads: made.threads.map((t) => was.get(t) ?? atRest(t)) };
}

/**
 * The words the question of `t` was last put with, where he pressed none of its choices: its newest message that says more than the
 * question. `same`: the agent says it is that one, whatever its text; one that gave him other choices than those put now (`labels`) is another question all the same.
 */
export function wordsAsked(t: AskedThread, same: boolean, labels: readonly string[] = (t.options ?? []).map((o) => o.label)): string {
  const set = (xs: readonly string[]): string => JSON.stringify(plainLabels(xs).sort());
  const others = (r: ThreadReply): boolean => { const had = choicesOf(r).map((c) => c.label); return !!had.length && !!labels.length && set(had) !== set(labels); };
  const its = asksOn(t).filter((r) => r.acted?.how !== 'choice' && (same ? !others(r) : r.ask ? sameQuestionText(t, r) : r === itsMessage(t)) && !!withoutAsk(r.text, r.ask).trim());
  return its.reduce<ThreadReply | undefined>((a, r) => (a && a.at > r.at ? a : r), undefined)?.text ?? '';
}

/** The words the question `patch` puts on `t` stands with, where the write gives none ('': none of the card's either); undefined: the write is no such one, or the card's words stay as they are. */
export function askWords(t: OrgThread, patch: ThreadPatch, by: ThreadWriter): string | undefined {
  const same = patch.decision === 'same', ask = patch.ask?.trim() || (same ? t.ask?.trim() : undefined);
  if (by === 'human' || patch.reply !== undefined || (patch.state ?? t.state) !== 'needs' || !(t.ask?.trim() || itsMessage(t)) || !(ask || same)) return undefined;
  const its = summaryIsTheDecisions(t);
  if (!same && (patch.decision === 'new' || !isItsQuestion(t, ask!))) return its ? '' : undefined;
  const labels = Array.isArray(patch.options) ? patch.options.map((o: unknown) => String((typeof o === 'string' ? o : (o as { label?: unknown } | null)?.label) ?? '')) : undefined;
  return (!(its && descriptionOf(t)?.trim()) && wordsAsked(t, same, labels)) || undefined;
}

/** `words` say nothing the card had not said when he wrote: none, a question alone (`asks`), the words the card shows, or some of those a question of it came with. */
export const saysNothingNew = (t: AskedThread, words: string | undefined, asks: ReadonlyArray<string | undefined>): boolean =>
  asks.some((ask) => saysOnlyAsk(words, ask, descriptionOf(t))) || asksOn(t).some((r) => standsIn(bare(words ?? ''), bare(r.text)));

/** What the agent is told when its question stands with no words, where others stood: null for any other write. */
export function bareAskNote(before: OrgThread, t: OrgThread): string | null {
  if (t.closed || t.state !== 'needs' || !t.ask?.trim() || sameQuestionText(before, t) || descriptionOf(t)?.trim() || !descriptionOf(before)?.trim()) return null;
  const bare = `${t.id}: your question is up with no words under it, for those on the card were written for something else.`;
  // The one before still waits beside it: how to say the two are one is told apart, with its id (asked-answer.ts othersAskNote).
  if (asksDecision(before) && before.askId !== t.askId) return `${bare} Give what he decides by above its line.`;
  return `${bare} The question before, in other words: give it again with decision="same", and they stand under it. Another question: give what he decides by above its line.`;
}
