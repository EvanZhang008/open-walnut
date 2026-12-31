/**
 * The words a task's report put under the question a card asks, kept apart from the card's own (OrgThread.reportSaid).
 *
 * The card's description is made of the two here alone (withReport): its own words, then the report's. It is stored made,
 * so every reader and an older version draw it as any description; the field says which part is whose. So the next report
 * takes the place of this one by what is stored, never by comparing it with the report before (2026-12-26: "9:00",
 * "10:00" and "11:00" all stayed, and "shut, open, shut" ended on "open").
 *
 * No report makes news of its own: the question waits on him already. A report's words come where the question has none, once (worded,
 * 2026-12-29): whoever wrote the card changes its words. What is said of taking another's place below holds for a question he may
 * answer with other choices now, and for the cards of 2026-12-26 to 29, when each report took the place of the one before.
 *  - The words it replaces are an earlier wording of that message, once, with their time (reworded, ask-wordings.ts): no message of their own.
 *    Until 2026-12-29 each was filed as one, behind Earlier, read (`stoodUnder`), so each report added one more to open.
 *  - A question the agent puts in new words says the newer thing: the report's part leaves, an earlier wording too (settleReport,
 *    run by the one write layer, thread-requests-write.ts, so no door is missed). A write that asks nothing takes nothing from a
 *    question that waits: the part stays in its message until he answers or another question takes its place (2026-12-28).
 *  - Words of a report the agent wrote its card after are an earlier wording at once: never lost, never over the newer ones (keepBehindOwn).
 *  - Words that stand again are no earlier wording any more, nor behind Earlier on an older card (standAgain), and words that came once he had answered are kept with the question he answered (keepWithAnswered).
 *  - The question he answers is filed with the words it was asked with (placeWords), so the next asking, whose words the place says from then on,
 *    leaves him what he decided on. A place that goes, or is made anew, with words no message says leaves them with that question's message, or as one behind Earlier where none asks it (settlePlace);
 *    his answer to that question, from a page that still drew it, files the question with them, and that copy leaves (standAgain).
 *  - Under a question left open while the card says other words, one message holds them (ThreadReply.explains).
 *  - A card that holds the report's own question (OrgThread.reportAsk) has no words of its own under it: the message that asks,
 *    and the first post of a card Walnut opened for it, are the report's, and say what it says now (sayOnPlace, 2026-12-27:
 *    they kept the words of the first report, and the decision was drawn from them).
 * Pure; no store import.
 */
import { carriesWords, decisionSettled, FIRST_ROUND, hisOwnAct, type ThreadReply } from './thread-requests.js';
import { Edit, type HeadRef } from './thread-requests-edit.js';
import { fileCarried, repliedTo, wordsThenAsk } from './thread-requests-replies.js';
import { replyHead } from './thread-latest-write.js';
import { THREAD_REPLY_MAX } from './thread-answer-max.js';
import { descriptionOf, joinedNote, ownWordsOf, redescribed, replyKeyOf, reportSaidOn, splitEarlier } from './thread-reply-view.js';
import { norm, says, standsIn, withoutAsk } from './thread-text-stands.js';
import { personsReply } from './thread-answer-facts.js';
import { openedForAsk } from './held-marks.js';
import { plainLabels } from '../../lib/card-question.js';
import { withoutOpeningTags } from '../../lib/card-open-inline.js';
import { actedSince, answersHis, askingOf, keepWording, lastWordsOf, withWordings, wordingOf } from './ask-wordings.js';
import { withIdsOf } from './thread-message-fields.js';
import type { AskWording, ReportSaid } from './thread-reply-fields.js';
import type { OrgThread } from './threads-model.js';

/** What a report says under its question, as a card keeps it: a card's opening tag is no words of it, and every read of a card takes one out (thread-open-tags.ts), so kept with it the description was no longer the one made with it. */
export const saidUnder = (more: string | undefined): string => withoutOpeningTags(more?.trim() ?? '');

/** THE one place the two are put together: the card's own words, then the report's; one that says the other whole stands alone. A card that says no more than its question says the report's. An earlier note stays last. */
export function withReport(own: string, said: string, ask = ''): string {
  const { head, note } = splitEarlier(own);
  const both = !head || norm(head) === norm(ask) ? said : wordsThenAsk(head, said);
  return note ? joinedNote(both, note) : both;
}

/** The message that asks the question `askId`, not answered; on a card with no id, its own question, never one left open beside it. */
const isAsk = (askId: string | undefined) => (r: ThreadReply): boolean => r.kind === 'ask' && !decisionSettled(r) && (askId ? r.askId === askId : !r.undecided);
/** The request where `r` stands, by the newest first. */
const headWith = (e: Edit, its: (r: ThreadReply) => boolean): HeadRef | null =>
  e.keys().map((k) => e.head(k)!).filter((h) => h.replies().some(its)).pop() ?? null;
const replaceIn = (head: HeadRef, its: (r: ThreadReply) => boolean, make: (r: ThreadReply) => ThreadReply): void => head.set({ replies: head.replies().map((r) => (its(r) ? make(r) : r)) });
/** The message says `text` now, in its place, under its time, his act on it kept; a TL;DR of the words before goes with them. */
function saying(r: ThreadReply, text: string): ThreadReply {
  if (r.text === text) return r;
  const { tldr: _was, askedOver: _over, ...rest } = r;
  return withWordings({ ...rest, text }, []);
}

/**
 * Words were said for the decision `askId` on this card: with the question as it was put, or under it by a report. Then no report writes
 * there, in the message, behind it or as a message of its own: whoever writes the card changes them. A report still asking the same
 * decision says it again in other words each time (2026-12-29: fourteen updates of one matter in half an hour on one card). Which
 * question is told by its id alone. One put with no words of its own is stored with the card's words of before, which were not said for
 * it: the message he had not read yet asks it now (`askedOver`; told by the card's own times where it was stored without), or an earlier
 * message says them to the letter. `over`: of a question he answered too. Pure.
 */
export function worded(t: OrgThread, askId: string | undefined, over = false): boolean {
  const own = (words: string | undefined, ask: string | undefined): boolean => !!withoutAsk(words ?? '', ask).trim(), place = t.reportAsk;
  if (askId && place?.id === askId && !over && own(place.explained, place.ask)) return true;
  const e = new Edit(t), all = e.keys().flatMap((k) => e.head(k)!.replies()), asked = isAsk(askId);
  const older = (r: ThreadReply): boolean => !!r.askedOver || (carriesWords(r) && r.askId === t.askId && !reportSaidOn(t) && (t.replyAt ?? '') < (t.needsAt ?? ''));
  const before = (r: ThreadReply): boolean => older(r) || all.some((x) => x !== r && (x.kind !== 'ask' || x.askId !== r.askId) && x.at < r.at && norm(x.text) === norm(r.text));
  return all.some((r) => (!!askId && (r.explains === askId || (over && r.stoodUnder === askId))) || ((asked(r) || (over && !!askId && r.kind === 'ask' && r.askId === askId)) && own(r.text, r.ask ?? t.ask) && !before(r)));
}

/**
 * What was said under the question `askId`, which other words took the place of: an earlier wording of the message that asks it
 * (ask-wordings.ts), but for an answer to a message of his (answersHis), which is his to read till he acts. Where none does, the first such words are a message themselves, read, for they have nowhere else to stand, and the
 * later ones an earlier wording of that one. Nothing where a message says them still.
 */
function reworded(e: Edit, askId: string | undefined, was: AskWording, at: string): void {
  if (e.keys().some((k) => e.head(k)!.replies().some((r) => norm(r.text) === norm(was.text)))) return;
  const id = askId ?? e.t.id, his = answersHis(e, was.text), on = his ? null : askingOf(e, askId, isAsk(askId)) ?? lastWordsOf(e, id), to = on ? null : e.latestRead();
  if (on) keepWording(e, on, was);
  else if (to) fileCarried(e.head(to)!, e.round(to, FIRST_ROUND), { ...was, filedAt: at, kind: 'update', from: 'summary', noAnswer: true, placed: true, ...(his && !actedSince(e, was.at) ? {} : { acted: { at, how: 'legacy' as const } }), stoodUnder: id });
}

/** The message `on` holds the words of `gone` now, which left: whoever named one of them finds it (withIdsOf). */
function takesIds(e: Edit, on: { key: string; name: string } | null, gone: readonly ThreadReply[]): void {
  if (on && gone.length) replaceIn(e.head(on.key)!, (r) => r.name === on.name, (r) => withIdsOf(r, gone));
}

/** `now` stands under the question `askId`: a copy behind Earlier of words it says leaves, so opened, no words stand twice (2026-12-27: A, B, A). One he replied to, acted on or marked unread stays. */
export function standAgain(e: Edit, askId: string | undefined, now: string): void {
  const under = askId ?? e.t.id, named = repliedTo([e.t]);
  const again = (r: ThreadReply): boolean => r.stoodUnder === under && r.acted?.how === 'legacy' && !r.unread && !(r.id && named.has(r.id)) && standsIn(r.text, now);
  const before: AskWording[] = [], left: ThreadReply[] = [];
  for (const k of e.keys()) {
    const head = e.head(k)!, gone = head.replies().filter(again);
    before.push(...gone.flatMap((r) => r.wordings ?? []));
    left.push(...gone);
    if (gone.length) head.drop(again);
  }
  takesIds(e, askingOf(e, askId, isAsk(askId)) ?? lastWordsOf(e, under), left);
  // What that copy said before stays with the question.
  for (const w of before) if (!standsIn(w.text, now)) reworded(e, askId, w, w.at);
}

/** He answered the decision `askId` on `t` once the report had asked it. */
export const heAnswered = (t: OrgThread, askId: string | undefined, asked: string): boolean =>
  !!askId && t.messages.some((m) => m.answers?.ask_id === askId && !m.answers.stale && !m.delivery?.withdrawn && personsReply(m) && m.at >= asked);

/** The words of the message `r`, which asks the question `id` on `t`, are the agent's own: the card asks it by itself. Else they are its report's. */
function agentAsked(t: OrgThread, id: string, r: ThreadReply): boolean {
  const held = (t as { heldAsk?: { was?: string } }).heldAsk;
  return !!r.keptOpen || (held ? held.was === 'needs' : t.askId === id);
}
/**
 * `t` as a card of today says its report's question: an older version kept what the report said last on the card's place alone
 * (`reportAsk.explained`), and the message that asks still says the words before, which the decision is drawn from (2026-12-27).
 * Read so where a thread is served to him, and by the next report's write; nothing stored changes by it. The report's own message
 * says the new words and its older ones are behind Earlier, read, as sayOnPlace leaves them; a card its agent asked on says its own,
 * then the report's (withReport). The older words have an id of their own, the same at every read: a message with none has no line on the card. Nothing is unread by it. `t` itself where any message says the new words, the agent asked again
 * after them, or the question is answered, void, or not what the thread asks. Same in, same out. Pure.
 */
export function saidNewest<T extends OrgThread>(t: T): T {
  const place = t.reportAsk, text = place?.explained?.trim(), held = (t as { heldAsk?: { was?: string; reply?: string } }).heldAsk;
  if (!place || !text || t.closed || norm(text) === norm(place.ask ?? '') || heAnswered(t, place.id, place.at)) return t;
  const e = new Edit(t), said = place.explainedAt ?? place.at, asks = isAsk(place.id), head = headWith(e, asks), r = head?.replies().filter(asks).pop();
  const another = t.state === 'needs' && !held && !!t.askId && t.askId !== place.id;
  if (!head || !r || r.voidWhy || r.at > said || (another && !r.keptOpen) || norm(r.text).includes(norm(text)) || saidOnCard(e, text, held ? held.reply ?? '' : undefined)) return t;
  // Whose words the message says: the agent's, where the card asks by itself.
  if (agentAsked(t, place.id, r)) {
    if (!held && t.state === 'needs') return sayUnderQuestion(t, text, said, said) as T;
    replaceIn(head, (x) => x.name === r.name, (x) => saying(x, withReport(r.text, text, place.ask)));
    return e.t as T;
  }
  if (openedForAsk(t) === place.id && e.t.opener) e.replaceOpener({ ...e.t.opener, text });
  replaceIn(head, (x) => x.name === r.name, (x) => saying(x, text));
  if (norm(r.text) !== norm(place.ask ?? '') && !standsIn(r.text, text)) reworded(e, place.id, wordingOf(r, { ...r, tldr: undefined }), said);
  return e.t as T;
}

/** What the report said last under the question `id` that `t` holds or was opened for, as the card has it: its own message where Walnut opened the card for it, else the place's. */
function saidOnPlace(t: OrgThread, id: string): { text: string; at: string; tldr?: string } | undefined {
  const own = openedForAsk(t) === id ? headWith(new Edit(t), isAsk(id))?.replies().find(isAsk(id)) : undefined;
  const place = t.reportAsk?.id === id && t.reportAsk.explained !== undefined ? { text: t.reportAsk.explained, at: t.reportAsk.explainedAt ?? t.reportAsk.at } : undefined;
  return own ? { text: own.text, ...(own.tldr ? { tldr: own.tldr } : {}), at: (place && t.reportAsk!.explainedAt) ?? own.at } : place;
}
/** What the question on a card's place says under it, which is what he answers there: its explanation, else the question alone. */
export const placeWords = (place: { ask?: string; explained?: string }): string => place.explained?.trim() || place.ask || '';
/**
 * A version from before these words were kept put the question on `t`: its place says none, not even that there were none. On the card
 * opened for it the first post says them while it asks; once he answered that, the place alone can.
 */
const placedBefore = (t: OrgThread, id: string): boolean => t.reportAsk?.id === id && t.reportAsk.explained === undefined && (openedForAsk(t) !== id || !headWith(new Edit(t), isAsk(id)));
/** The report asks him to choose from something else than its question on the card did, or to choose at all: words for the choices of before would mislead him. Told by the stored labels, in any order. A caller that does not know them (no `choices`) says nothing of them. */
const otherChoices = (t: OrgThread, ask: { id: string; choices?: readonly string[] }): boolean => {
  const list = (x: readonly string[] = []): string => JSON.stringify(plainLabels(x).sort());
  return 'choices' in ask && t.reportAsk?.id === ask.id && list(t.reportAsk.options) !== list(ask.choices);
};
/** The report says something else under the question `ask` than the card has, whose words for it are none yet, or for other choices: never nothing, and never words the card has cut short. Also when the card's place has none kept: they are filled in, so the next ones are told from them. */
export function saysElse(stored: OrgThread, ask: { id: string; explained?: string; choices?: readonly string[] }): boolean {
  if (worded(stored, ask.id) && !otherChoices(stored, ask)) return false;
  if (ask.explained !== undefined && placedBefore(stored, ask.id)) return true;
  const t = saidNewest(stored);
  const was = ask.explained ? saidOnPlace(t, ask.id) : undefined;
  return !!was && !says(ask.explained!, was.text) && !(t.reportAsk?.id === ask.id && norm(t.reportAsk.explained ?? '') === norm(ask.explained!));
}
/**
 * `t`, which holds its report's question `ask`, with what the report of `said` says under it, in the place of what it said
 * before: in the message that asks and in the first post that is that question. The words before are behind Earlier, whole.
 */
export function sayOnPlace(stored: OrgThread, ask: { id: string; ask: string; explained?: string; choices?: readonly string[] }, said: string, at: string): OrgThread {
  // From what he was shown, so the words an older version kept on the place alone go behind Earlier too.
  const t = saidNewest(stored);
  const was = saidOnPlace(t, ask.id), text = ask.explained!;
  const e = new Edit({ ...t, reportAsk: { ...t.reportAsk!, ...('choices' in ask ? { options: ask.choices && [...ask.choices] } : {}), explained: text, ...(said > t.reportAsk!.at ? { explainedAt: said } : {}) } });
  const its = openedForAsk(t) === ask.id, asks = isAsk(ask.id), head = headWith(e, asks);
  if (its) e.replaceOpener({ ...e.t.opener!, text });
  // On his own thread too, where a pick he took back left the message that asks.
  if (head) replaceIn(head, (r) => asks(r) && (its || !agentAsked(t, ask.id, r)), (r) => saying(r, text));
  if (was?.text && norm(was.text) !== norm(ask.ask) && !standsIn(was.text, text)) reworded(e, ask.id, { ...was, ...(otherChoices(t, ask) && t.reportAsk!.options ? { options: [...t.reportAsk!.options] } : {}) }, at);
  standAgain(e, ask.id, text);
  return e.t;
}

/** Some words of the card `e` say `text`, read or not. `own`: its summary, where it is served with its report's words in that (heldOn). */
const saidOnCard = (e: Edit, text: string, own = descriptionOf(e.t) ?? ''): boolean => standsIn(text, own) || e.keys().some((k) => e.head(k)!.replies().some((r) => standsIn(text, r.text)));

/** `t` with `text`, what a report of `said` says under the question `askId`, whose card the agent wrote itself since: that is the newer word, so these are behind Earlier. `t` itself when the card says them, read or not. */
export function keepBehindOwn(t: OrgThread, askId: string | undefined, text: string, said: string, at: string): OrgThread {
  const e = new Edit(t);
  if (saidOnCard(e, text)) return t;
  reworded(e, askId, { text, at: said }, at);
  return e.t;
}

/**
 * `t` with `text`, what the report of `said` says under the question `askId`, which he answered before these words were on the
 * card: behind Earlier, with the question he answered (2026-12-27: they were nowhere). His answer, and whose turn it is, stay.
 * `t` itself when he answered before that report, or the card says them.
 */
export function keepWithAnswered(t: OrgThread, askId: string | undefined, text: string, said: string, at: string): OrgThread {
  const e = new Edit(t), head = askId ? headWith(e, (r) => r.kind === 'ask' && r.askId === askId && hisOwnAct(r.acted?.how) && decisionSettled(r) && r.acted!.at >= said) : null;
  if (!head || saidOnCard(e, text)) return t;
  reworded(e, askId, { text, at: said }, at);
  return e.t;
}

/**
 * The last word of a write that takes the question's place off a card, or makes it anew (`before`: the card before it): what it said
 * under it goes behind Earlier where no message says it, with the question he answered. A pick of his filed the two together already
 * (thread-requests-write.ts fileHeldAsk); words of his that name no question, and a report that stops asking, did not. Not for a place
 * that only went to another card (`elsewhere`): the words went with it. One this card asks itself now says the agent's words in their place.
 */
export function settlePlace(e: Edit, before: OrgThread | undefined, elsewhere: (id: string) => boolean, at: string): void {
  const was = before?.reportAsk, now = e.t.reportAsk, text = was?.explained?.trim();
  if (!was || !text || norm(text) === norm(was.ask ?? '') || (now?.id === was.id && now.at === was.at) || (elsewhere(was.id) && e.t.askId !== was.id)) return;
  if (saidOnCard(e, text) || (now && standsIn(text, now.explained ?? ''))) return;
  reworded(e, was.id, { text, at: was.explainedAt ?? was.at }, at);
}

/**
 * `t`, which `from` was merged into, where both held the same question of the task and said other words under it: the card that stays
 * goes on saying its own (those of `from` where it has none), and those of `from` are an earlier wording, for its place goes with the
 * merge and they would stand on no card. They are marked as the merge's (`mergeOf`), so its Undo takes them off again. `t` itself
 * where they stand on it.
 */
export function withPlaceOf(t: OrgThread, from: OrgThread, at: string): OrgThread {
  const now = t.reportAsk, was = from.reportAsk, text = was?.explained?.trim();
  if (!was || !text || now?.id !== was.id || norm(text) === norm(was.ask ?? '') || standsIn(text, now.explained ?? '')) return t;
  const e = new Edit(t), said = was.explainedAt ?? was.at;
  if (saidOnCard(e, text)) return t;
  if (!now.explained?.trim()) return { ...t, reportAsk: { ...now, explained: text, explainedAt: said } };
  reworded(e, was.id, wordingOf({ text, at: said, ask: was.ask, options: was.options, mergeOf: from.id }, now), at);
  return e.t;
}

/** The card asks the question itself again: each message that held a report's words under it, or under one that is over, is an earlier wording of it. One he acted on or replied to stays as it is; one whose question no message asks is read. */
function endExplaining(e: Edit, askId: string | undefined, at: string): void {
  const its = (r: ThreadReply): boolean => !!r.explains && (r.explains === askId || !headWith(e, isAsk(r.explains))), named = repliedTo([e.t]);
  for (const k of e.keys()) {
    const head = e.head(k)!;
    for (const r of head.replies().filter(its)) {
      const id = r.explains!, on = askingOf(e, id), one = (x: ThreadReply): boolean => x.name === r.name;
      if (on && !answersHis(e, r.text) && !r.acted && !r.unread && !(r.id && named.has(r.id))) {
        head.drop(one);
        takesIds(e, on, [r]);
        for (const w of [...(r.wordings ?? []), wordingOf(r, {})]) keepWording(e, on, w);
      } else replaceIn(head, one, ({ explains, ...x }) => (x.acted ? x : { ...x, stoodUnder: id, acted: { at, how: 'legacy' } }));
    }
  }
}

/** The description `t` has with `text`, its task's report, under its question, and the card's own words in it; null when those say it already. */
function partsWith(t: OrgThread, text: string): { own: string; words: string } | null {
  const own = ownWordsOf(t);
  return !reportSaidOn(t) && standsIn(text, own) ? null : { own, words: withReport(own, text, t.ask) };
}
/** `t` described by those `words`, both parts whole however long, and which part is the report's (`text`, of the time `said`). */
const inParts = (t: OrgThread, { own, words }: { own: string; words: string }, text: string, said: string): OrgThread =>
  ({ ...redescribed(t, words, replyHead(words, THREAD_REPLY_MAX)), reportSaid: { text, at: said, own, key: replyKeyOf(words) } });

/** `t` with what the report of `said` says under the question it asks, in the place of what the report before said; `t` itself when he has it. */
export function sayUnderQuestion(t: OrgThread, text: string, said: string, at: string): OrgThread {
  const was = reportSaidOn(t), parts = partsWith(t, text);
  if (!parts || (was && (was.at >= said || norm(was.text) === norm(text)))) return t;
  const before = descriptionOf(t)?.trim() ?? '', now = parts.words;
  const e = new Edit(inParts(t, parts, text, said)), its = t.askId, asks = isAsk(its), head = headWith(e, asks);
  const drawn = splitEarlier(before).head;
  if (head) replaceIn(head, asks, (r) => saying(r, norm(r.text) === norm(drawn) ? splitEarlier(now).head : withReport(withoutReport(r.text, was, t.ask), text, t.ask)));
  endExplaining(e, its, at);
  if (was && !standsIn(was.text, now)) reworded(e, its, { text: was.text, at: was.at }, at);
  standAgain(e, its, now);
  return e.t;
}

/** The words of a message without the report's part. */
function withoutReport(text: string, was: ReportSaid | undefined, ask = ''): string {
  if (!was) return text;
  if (norm(text) === norm(splitEarlier(withReport(was.own, was.text, ask)).head)) return splitEarlier(was.own).head || ask || text;
  return endsWithPart(text, was.text) ? text.slice(0, -was.text.length).trimEnd() || ask || text : text;
}
/** `part`, a report's, stands at the end of a question's own words; or alone, in a question that has none of its own. */
const endsWithPart = (text: string, part: string): boolean => text === part || text.endsWith(`\n\n${part}`);

/** `t` with what the report says under the question `askId` it left open: in that question's message, in the place of what the report before said there; else one message of its own, whose words and time are the last report's; `t` itself when he has it. The first one is his to read, the ones after it add nothing to read. */
export function sayUnderOpen(t: OrgThread, askId: string, text: string, said: string, at: string): OrgThread {
  const e = new Edit(t), head = headWith(e, isAsk(askId));
  if (!head) return t;
  const its = (r: ThreadReply): boolean => r.explains === askId;
  const asks = head.replies().filter(isAsk(askId)).pop()!, part = asks.reported;
  if (part && endsWithPart(asks.text, part.text)) {
    if (part.at >= said || norm(part.text) === norm(text)) return t;
    const own = asks.text.slice(0, -part.text.length).trimEnd();
    replaceIn(head, (r) => r.name === asks.name, (r) => ({ ...saying(r, own ? wordsThenAsk(own, text) : text), reported: { text, at: said } }));
    reworded(e, askId, { text: part.text, at: part.at }, at);
    standAgain(e, askId, text);
    return e.t;
  }
  const host = headWith(e, its), was = host?.replies().find(its);
  if (host && was) {
    if (was.at >= said || norm(was.text) === norm(text)) return t;
    const his = answersHis(e, was.text);
    replaceIn(host, its, (r) => ({ ...withWordings(saying(r, text), his ? [] : [wordingOf(was, {})]), at: said }));
    if (his) reworded(e, askId, wordingOf(was, {}), at);
    standAgain(e, askId, text);
    return e.t;
  }
  if (head.replies().some((r) => r.acted?.how !== 'legacy' && standsIn(text, r.text))) return t;
  fileCarried(head, e.round(head.key, FIRST_ROUND), { at: said, filedAt: at, kind: 'update', from: 'answer', text, placed: true, explains: askId });
  standAgain(e, askId, text);
  return e.t;
}

/**
 * The last word of every write on a card whose description held a report's part before it (`before`) and does not now: that
 * part goes behind Earlier, off the message that asked the question too: the agent asks it in words of its own now. Nothing when
 * the part stands, or the new words say it themselves. A write that asks nothing, or another question, leaves the message as he saw it.
 */
export function settleReport(e: Edit, before: OrgThread | undefined, at: string): void {
  const now = reportSaidOn(e.t), was = before && reportSaidOn(before);
  if (e.t.reportSaid && !now) e.setThread({ reportSaid: undefined });
  if (!was || now?.text === was.text) return;
  const words = descriptionOf(e.t) ?? '', askId = before.askId, asks = isAsk(askId), head = headWith(e, asks);
  // The write asks nothing and the question still waits, or it asks another one (told by the id): its message says all he decides by, the report's part too (2026-12-28: 9 cards lost it to "working on it").
  if (head && (e.t.state !== 'needs' || (askId && e.t.askId && e.t.askId !== askId))) { replaceIn(head, asks, (r) => (endsWithPart(r.text, was.text) ? { ...r, reported: { text: was.text, at: was.at } } : r)); return; }
  // One made of the new parts already (sayUnderQuestion) stays as it is.
  if (head) replaceIn(head, asks, (r) => (now && norm(r.text) === norm(splitEarlier(words).head) ? r : saying(r, withoutReport(r.text, was, before.ask))));
  if (!standsIn(was.text, words)) reworded(e, askId, { text: was.text, at: was.at }, at);
  standAgain(e, askId, words);
}
