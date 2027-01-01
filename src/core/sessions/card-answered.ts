/**
 * A task that pointed its decision at a card (org/card-pointer.ts) is told what he wrote there:
 * his words reach only the card's own task (thread-reply.ts), and the pointing task has no clock of
 * its own. The first note is the pointer's, marked told on its report. From then on the task follows
 * the card (task.card_follows) and gets one note for his later words there, whatever the card's state
 * and whether or not it still holds the pointer, until the card ends for it (card-end.ts): it asks
 * another decision (the same one asked again goes on), is closed, moves, is merged or is gone, or the
 * task completes. A task that still waits on that card by its pointer is told that end once, with where
 * the card went and what he wrote there before (without this it would wait for ever); so is one whose
 * card stays open with nobody asking him there, and it goes on following his words. Each mark is written
 * before its send and taken back when the send fails, and every note goes to the task's session
 * stopped or not. The first note is tried when the task's status changes, his later words when the
 * card's Threads change (user-status-sync.ts), before its next question makes a reply with no decision
 * id uncertain; the needs re-check clock tries both again (runCardAnswers). A fold made by words alone
 * is not this (ask-answer.ts tellFoldAnswered).
 * Another pick of his on a card is told by one rule for every task told of the first (pick-follow.ts), never as later words here.
 */
import { log } from '../../logging/index.js';
import { withoutCredentials } from '../credential-text.js';
import { asksHim } from '../org/ask-alike.js';
import { goneOn, hisRepliesSince, pointerNow, pointsAtCard, repliesToPointed, type DecisionPointer } from '../org/card-pointer.js';
import { decisionNamedIn } from '../org/thread-answer-facts.js';
import { replyAsksDecision } from '../org/ask-id-words.js';
import { namesAnother } from '../org/same-question.js';
import { validReplies } from '../org/thread-requests.js';
import { keptFromTask, keptWords } from '../org/thread-kept-from.js';
import { optionOf, pickNow, type RepickThread } from '../org/thread-repick.js';
import type { OrgThread, ThreadMessage } from '../org/threads-model.js';
import type { Task } from '../types.js';
import { followedPlace } from './standing-follow.js';
import { cardFor, endWords, endsForGood, mayBeTold, pointedCard, quoted, readCard, repliedUnread, threadsReader, type CardEnd, type ThreadsOf } from './card-end.js';
import type { AnswerTold, CardFollow } from './task-record-types.js';

/** His words on the card, at most this many characters: the newest end, where a long answer says what it decides. */
const WORDS_MAX = 400;
/** How much of the task's own question a note carries. */
const ASK_MAX = 160;
/** How many cards a task follows: the newest told. */
export const KEPT_MAX = 10;
/** How many answers told (Task.answers_told) a task keeps: the newest. */
const TOLD_MAX = 50;
/** A card still open may be settled right after he answered: its end is told once the note with his words had this long to have its turn. */
const TURN_MS = 30 * 60_000;

const isOn = (f: CardFollow, node: string, threadId: string): boolean => f.node === node && f.threadId === threadId;
const newestAt = (replies: readonly ThreadMessage[]): string => replies.reduce((at, m) => (m.at > at ? m.at : at), '');
/** The pointer a follow reads its card by: the decision it was told of, from the newest word it was told. */
const pointerOf = (f: CardFollow): DecisionPointer => ({
  taskId: f.node, thread: f.threadId, ...(f.decision ? { decisionId: f.decision } : {}), askKey: f.key, at: f.at,
});

/** Whether `f` is read on the card `threadId` of `node`: the very one, or the card that carries its decision on since a merge (pointerNow). */
const readsOn = (f: CardFollow, node: string, threadId: string, rows: readonly OrgThread[]): boolean =>
  f.node === node && (f.threadId === threadId || pointerNow(pointerOf(f), rows).thread === threadId);

/** The card asks him another decision now, or did since the task was last told. The same one asked again is no end. */
const wentOn = (card: OrgThread, f: CardFollow): boolean => goneOn(card, pointerOf(f)) && (asksHim(card) || (card.needsAt ?? '') > f.at);

/** `card` holds a question asked under the id `id`. */
const askedHere = (card: OrgThread, id: string): boolean => [card.opener, ...card.messages].some((h) => validReplies((h as { replies?: unknown } | undefined)?.replies).some((r) => replyAsksDecision(r, id)));

/** His words on a followed card the task was not told, to the decision it follows. */
const untold = (card: OrgThread, f: CardFollow): ThreadMessage[] => hisRepliesSince(card, pointerOf(f)).filter((m) => m.at > f.at && !m.repick);

/** The session a note to `task` goes into, or null: none yet, a team he stopped (team_stop), an Org node while the org is off. */
export async function sessionToTell(task: Task, all: readonly Task[]): Promise<{ sid: string; inTurn: boolean } | null> {
  if (all.some((t) => t.team_stop?.members?.some((m) => m.id === task.id))) return null;
  const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
  const orgOff = !(await isOrgEnabled());
  if (orgOff && isOrgNode(task)) return null;
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  const session = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []));
  return session?.claudeSessionId ? { sid: session.claudeSessionId, inTurn: session.process_status === 'running' } : null;
}

/** What a note about a card says: his words there (`again`: later ones than it was told), and how the card ended. With no new words, `before`: what it was told he wrote there, and `unread`: he may have written more, which cannot be told from other words where the card went (`lost`), or he replied to other words of the card (`other_words`, repliedUnread). `ref`: the decision his words are to. `readIt`: the call that reads them, and `lists`: the tasks the card lists (pointedCard). */
interface CardNews { ref: DecisionPointer; /** The task's own question that is asked there: left to that card by its report, or brought there by a merge (CardFollow.asked). */ asked?: { id?: string; ask: string }; readIt?: string; lists: readonly string[] | null | undefined; replies: readonly ThreadMessage[]; again?: boolean; /** He answered at this time, and the note goes by hand. */ late?: string; end?: CardEnd | null; before?: readonly ThreadMessage[]; unread?: 'lost' | 'other_words' }

/**
 * The first line of a note on his words there: which question of the task they are to, by its id, with its words where `words`. With none known,
 * and for later words of his (`again`), which may be to anything on that card, what the task said of the card.
 */
const wroteOn = (place: string, asked: CardNews['asked'], words: boolean, again?: boolean): string =>
  asked && !again && (words || asked.id) ? `He replied to your question ${[asked.id, words ? `"${quoted(asked.ask, ASK_MAX)}"` : ''].filter(Boolean).join(' ')} on ${place}.`
    : `He ${again ? 'wrote again' : 'replied'} on ${place}, which you said asks your decision.`;

/** His words in one line, masked before the cut so no part of a value survives it, the newest end kept. */
export function wordsOf(replies: readonly Pick<ThreadMessage, 'at' | 'text'>[]): { words: string; cut: boolean } {
  const said = Array.from(withoutCredentials([...replies].sort((a, b) => a.at.localeCompare(b.at)).map((m) => m.text.replace(/\s+/g, ' ').trim()).join(' / ')));
  const cut = said.length > WORDS_MAX;
  return { words: cut ? `\u2026${said.slice(1 - WORDS_MAX).join('')}` : said.join(''), cut };
}

/** What the task does about a card that ended with no new words of his it could be told. `readIt`: the call that reads the card, none for one that is gone. */
function whatNow(end: CardEnd, unread: boolean, readIt: string | undefined): string {
  if ('own' in end) return 'It is yours now, and what he writes there reaches you: read it, act on what he wrote, and ask him there if you still need your decision.';
  const first = (end.how === 'merged' || end.how === 'moved') && !end.gone ? 'Read the card it went into first. ' : readIt ? `Read it first (${readIt}). ` : '';
  // Nothing is left to read: only the ask is left to it.
  const ask = unread && !first ? 'If you still need your decision, ask him yourself, as a new one'
    : `${unread ? first : ''}If that decides yours, act on it and do not ask him again. If it does not and you still need your decision, ask him yourself, as a new one`;
  // Still open: the task goes on following it (tellFollowed).
  return endsForGood(end) ? `${ask}: nothing on that card will wake you for it.` : `${ask}. What he writes on that card later still reaches you.`;
}

/**
 * The note. `told`: the task may be told that card now (mayBeTold); else it names the card by ids alone
 * and, in place of its words, the call that reads it, which answers any session. Quoted then are only his
 * words that are to its own decision for certain (repliesToPointed): what it waits for. Pure.
 */
function noteOf(card: OrgThread, node: string, all: readonly Task[], { ref, asked, readIt, replies, again, late, end, before, unread }: CardNews, told: boolean): { from: string; note: string; body: string } {
  const place = cardFor(card, node, all, told);
  if (!replies.length && end) {
    const wrote = !before?.length ? '' : told ? `: "${wordsOf(before).words}"` : readIt ? ` (${readIt} reads that card)` : '';
    const other = unread === 'other_words';
    const changed = end.how === 'changed';
    const rest = [
      other ? `${changed ? 'He' : 'It had asked him in other words, he'} replied there after you were told, and nobody read whether that was to your decision.`
        : unread ? 'What he may have written there to your decision after what you were told could not be read: it cannot be told from the other words where that card went.'
        : `He wrote nothing there to your decision after what you were told${wrote}.`,
      whatNow(end, !!unread, readIt),
    ].join('\n');
    return {
      from: 'Walnut: the card you pointed at has ended', note: other ? 'it asked him in other words, and he replied' : 'it no longer asks your decision',
      body: `The ${place}, which you said asks your decision, ${other && changed ? 'has asked him in other words since' : endWords(end, rest)}.\n${rest}`,
    };
  }
  const his = told ? replies : replies.filter((m) => repliesToPointed(card, ref, m));
  const { words, cut } = wordsOf(his);
  const wrote = his.length
    ? `${again ? 'Only his new words' : 'He wrote there'}: "${words}"${cut ? ` (the start is cut${readIt ? `: ${readIt} reads the whole` : ''})` : ''}${his.length === replies.length ? '' : readIt ? ` He wrote more there: read it (${readIt}).` : ' He wrote more there, and that card is no longer there to read.'}`
    : `Read what he wrote there (${readIt}).`;
  // He changed his pick before the task heard of any: which of these words stands.
  const changed = his.find((m) => m.repick);
  const pick = changed && pickNow(card as unknown as RepickThread, decisionNamedIn(changed))?.label;
  const head = wroteOn(place, asked, true, again);
  return {
    from: 'Walnut: your decision was answered', note: `he ${again ? 'wrote again' : 'answered'} on the card you pointed at`,
    // None of his words may be quoted, and none can be read: nothing there to act on.
    body: !his.length && !readIt ? `${head}\nThat card is gone, so what he wrote there cannot be read. If you still need your decision, ask him yourself, as a new one.` : [
      head,
      ...(late ? [`He wrote it at ${late}: this note comes late.`] : []),
      wrote,
      ...(pick ? [`His pick there is "${quoted(pick, 80)}" now.`] : []),
      // Why a new ask: any reply from the user ends the decision a card asked, so the old one can take no further answer.
      end
        ? `If ${again ? 'they decide yours, act on them' : 'it decides yours, act on it'} and do not ask him again. That card ${endWords(end, wrote)}: if you still need him, ask it as a new decision.`
        : again
          ? 'If they decide yours, act on them and do not ask him again.'
          : 'His reply ended that decision there. If it decides yours, act on it and do not ask him again; if you still need him after the card\'s task answered him, ask it as a new decision.',
    ].join('\n'),
  };
}

/**
 * The note about a card its task keeps private from this one (core/org/thread-kept-from.ts, a card that became private
 * after it was named): its id and the one sentence, never his words there nor a call that names its task, which would
 * read nothing and tell where it lives.
 */
function keptNote(id: string, { asked, replies, again }: CardNews): { from: string; note: string; body: string } {
  const head = replies.length ? wroteOn(`card ${id}`, asked, false, again) : `Card ${id}, which you said asks your decision, no longer asks him.`;
  return {
    from: 'Walnut: your decision was answered', note: replies.length ? 'he answered on the card you pointed at' : 'the card you pointed at ended',
    body: `${head} ${keptWords(id)} Nothing of it can be told here: if you still need your decision, ask him yourself, as a new one.`,
  };
}

/** What the task is told about a card, ready to send: whether it may be told that card is asked here, once a note, and before the caller marks it told. The send's false: not delivered. */
async function newsFor(task: Task, sid: string, card: OrgThread, node: string, all: readonly Task[], news: CardNews, holder?: { node: string; tasks: readonly string[] }): Promise<() => Promise<boolean>> {
  // Judged where the card lives now (`holder`): one moved off a private task is read there; one gone tells nothing of it either way.
  const note = holder && await keptFromTask(task.id, holder.node, { tasks: [...holder.tasks] }) ? keptNote(card.id, news) : noteOf(card, node, all, news, await mayBeTold(task, node, news.lists, all));
  return () => sendPointerNote(task, sid, note, { holder: node, threadId: card.id, again: !!news.again, words: news.replies.length, end: news.end?.how ?? null });
}

/** The one send about a place into the session of a task that pointed at it: a card, or a letter (letter-answered.ts). `about`: ids and counts for the log. False: not delivered. */
export async function sendPointerNote(task: Task, sid: string, { body, ...attrs }: { from: string; note: string; body: string }, about: Record<string, string | number | boolean | null>): Promise<boolean> {
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  const { sendMessageToSession } = await import('../session-message-queue.js');
  const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
  try {
    await sendMessageToSession(sid, buildWalnutMessage({ kind: 'trigger', attrs, body }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id });
  } catch (err) {
    log.task.warn('card answered: note not delivered', { taskId: task.id, ...about, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
  log.task.info('card answered: the task that pointed at it told', { taskId: task.id, ...about });
  return true;
}

/**
 * Put `to` where the task's follow `of` was told up to `from` (undefined: it has none; `to` undefined: it follows no more), under the
 * task's lock. False when the follow moved meanwhile. A follow is known by its card and its decision: a task may have two questions on one
 * card, and the answer to one ends no follow of the other.
 */
async function swapFollow(taskId: string, of: CardFollow, from: string | undefined, to: CardFollow | undefined): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const swapped = await updateTaskRaw(taskId, (cur) => {
    const kept = cur.card_follows ?? [], isIt = (f: CardFollow): boolean => isOn(f, of.node, of.threadId) && f.decision?.toLowerCase() === of.decision?.toLowerCase();
    if (kept.find(isIt)?.at !== from) return null;
    return { card_follows: [...kept.filter((f) => !isIt(f)), ...(to ? [to] : [])] };
  }, { push: false, source: 'card-answered' });
  return swapped.changed;
}

/**
 * The task follows the card from the words it was just told (`on` false: it holds another decision by
 * now, so nothing there is left to follow): its older follow of it ends, by an id from before a merge
 * too (`rows`: that node's Threads), but for one of another question of its own there that was told nothing yet, and so does every open standing mark there (standing-asks.ts), whose end note would tell it the same words.
 */
async function follow(taskId: string, to: CardFollow, on: boolean, rows: readonly OrgThread[]): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const ended = new Date().toISOString();
  await updateTaskRaw(taskId, (cur) => {
    const marks = cur.standing_asks ?? [];
    const there = (m: (typeof marks)[number]) => !m.ended && m.node === to.node && m.threadId === to.threadId;
    return {
      card_follows: [...(cur.card_follows ?? []).filter((f) => !readsOn(f, to.node, to.threadId, rows) || (!!f.asked && f.decision?.toLowerCase() !== to.decision?.toLowerCase())), ...(on ? [to] : [])].slice(-KEPT_MAX),
      ...(marks.some(there) ? { standing_asks: marks.map((m) => (there(m) ? { ...m, ended } : m)) } : {}),
    };
  }, { push: false, source: 'card-answered' });
}

export async function tellCardAnswered(taskId: string): Promise<boolean> {
  const { getTask, taskStoreSnapshot } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const ref = task?.status_report?.decision_owner;
  if (!task || !ref?.thread || ref.told_at || task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return false;
  const { readThreads } = await import('../org/threads-store.js');
  const all = await taskStoreSnapshot();
  const followOf = (at: string, threadId = ref.thread!): CardFollow => ({ node: ref.taskId, threadId, at, ...(ref.decisionId ? { decision: ref.decisionId } : {}), key: ref.askKey });
  // A card that moved or was merged before this note is read by his words from before it left.
  const threadsOf = threadsReader(readThreads);
  const read = await pointedCard(task, ref, all, threadsOf, (c) => wentOn(c, followOf(newestAt(hisRepliesSince(c, ref)) || (ref.at ?? ''))));
  if (!read) return false;
  const { card, end, lists, readIt, holder } = read;
  const rows = (await threadsOf(ref.taskId)) ?? [];
  // It may follow this card from an earlier pointer: nothing told then is told again, and what is
  // still owed of that decision goes in this one note.
  const before = task.card_follows?.find((f) => readsOn(f, ref.taskId, card.id, rows) || isOn(f, ref.taskId, ref.thread!));
  const answers = hisRepliesSince(card, ref).filter((m) => !before || (m.at > before.at && !m.repick));
  if (!answers.length) return false;
  const owed = before ? untold(card, before).filter((m) => !answers.includes(m)) : [];
  const replies = [...owed, ...answers];
  const to = await sessionToTell(task, all);
  if (!to) return false;
  // One still open is told as answered: how it stands then is its task's next word (tellFollowed).
  const over = endsForGood(end), own = task.status_report;
  const send = await newsFor(task, to.sid, card, ref.taskId, all, { ref, ...(own?.ask?.trim() ? { asked: { ...(own.ask_id ? { id: own.ask_id } : {}), ask: own.ask } } : {}), lists, readIt, replies, ...(over ? { end } : {}) }, holder);
  // Marked first: two passes never send two notes.
  const { markCardAnswerTold } = await import('./report-set.js');
  const toldAt = new Date().toISOString();
  if (!(await markCardAnswerTold(taskId, ref.thread, toldAt))) return false;
  if (!(await send())) {
    await markCardAnswerTold(taskId, ref.thread, toldAt, true);
    return false;
  }
  await follow(taskId, followOf(newestAt(replies), card.id), !over, rows).catch((err) => log.task.warn('card answered: the card is not followed', { taskId, threadId: card.id, error: err instanceof Error ? err.message : String(err) }));
  await (await import('./pick-follow.js')).followPick(taskId, { node: ref.taskId, threadId: card.id, at: newestAt(replies), ...(ref.decisionId ? { decision: ref.decisionId } : {}), ask: ref.askKey });
  // What he wrote while this note was on its way changed the card before the follow was there.
  void tellCardFollowers(ref.taskId, card.id).catch(() => {});
  return true;
}

/** The follow `f` on the open card that holds its question since the card it names was moved or merged: told nothing yet, it goes where the question went. Null: no such card. */
async function wentWith(f: CardFollow, threadsOf: ThreadsOf): Promise<CardFollow | null> {
  const { mark, threads } = await followedPlace({ ask: '', with: '', at: '', node: f.node, threadId: f.threadId }, threadsOf);
  const card = threads?.find((t) => t.id === mark.threadId);
  if (!f.asked || !card || card.closed || card.movedTo || card.mergedInto || !askedHere(card, f.asked.id) || (mark.node === f.node && card.id === f.threadId)) return null;
  return { ...f, node: mark.node!, threadId: card.id };
}

/** His new words on one card `task` follows, and how that card ended when the task waits on it, each told once. */
async function tellFollowed(task: Task, f: CardFollow, all: readonly Task[], threadsOf: ThreadsOf): Promise<boolean> {
  const drop = () => swapFollow(task.id, f, f.at, undefined);
  if (task.phase === 'COMPLETE' || task.status === 'done') { await drop(); return false; }
  if (task.plugin_only) return false;
  const read = await pointedCard(task, pointerOf(f), all, threadsOf, (card) => wentOn(card, f));
  if (!read) return false;
  const { card, end, lost, lists, readIt, holder } = read;
  if (f.asked && (end?.how === 'moved' || end?.how === 'merged')) {
    const went = await wentWith(f, threadsOf);
    // Its own card holds the question now: his words there reach its session by themselves.
    if (went?.node === task.id) { await drop(); return false; }
    if (went) return await swapFollow(task.id, f, f.at, went) && await tellFollowed(task, went, all, threadsOf);
  }
  // The merge is undone: the question stands on the card it came from.
  if (f.asked && !end && !askedHere(card, f.asked.id)) { await drop(); return false; }
  const over = endsForGood(end);
  // An answer of his is told by that one rule, however he gave it (pick-follow.ts): a choice, or words the agent said answer it.
  const picks = pickNow(card as unknown as RepickThread, f.decision)?.options;
  const { followsAnswerOf, pickNote } = await import('./pick-follow.js');
  const replies = untold(card, f).filter((m) => !((m.quoted || (picks && optionOf(m, picks, undefined))) && followsAnswerOf(task, f.node, f.threadId, m)));
  // Words it was told are taken back since and the card asks him again: no pick, so the rule above never says it.
  const back = !replies.length && !end ? card.messages.find((m) => m.at <= f.at && m.delivery?.withdrawn && m.delivery.at > f.at && !(f.decision && namesAnother(m, f.decision))) : undefined;
  if (back && asksHim(card) && !task.pick_follows?.some((p) => p.node === f.node && p.threadId === f.threadId)) {
    const to = await sessionToTell(task, all), next = { ...f, at: back.delivery!.at };
    if (!to || !(await swapFollow(task.id, f, f.at, next))) return false;
    const hidden = !(await mayBeTold(task, f.node, card.tasks, all));
    if (await sendPointerNote(task, to.sid, pickNote(card, f.node, all, back.text, undefined, hidden), { holder: f.node, threadId: card.id, takenBack: true })) return true;
    await swapFollow(task.id, f, next.at, f);
    return false;
  }
  const ref = task.status_report?.decision_owner;
  const held = pointsAtCard(ref, f.node, f.threadId, (await threadsOf(f.node)) ?? []) ? ref : undefined;
  if (end?.how === 'changed' && held?.apart && !replies.length) { await drop(); return false; }
  // It waits on that card with no clock of its own: told how it ended, or it waits for ever.
  const waits = !!end && !!held?.told_at && !f.quiet
    && (over || Date.now() - Math.max(Date.parse(held.told_at), Date.parse(f.at)) > TURN_MS);
  if (!replies.length && !waits) {
    if (over) await drop();
    return false;
  }
  // A pointer of it to this card whose own note is still to go carries these words.
  if (held && !held.told_at && hisRepliesSince(card, held).some((m) => m.at > f.at)) return false;
  const to = await sessionToTell(task, all);
  // In a turn it may be acting on his words right now, which takes its pointer off: the next pass sees.
  if (!to || (!replies.length && to.inTurn)) return false;
  const { quiet: _told, asked, ...open } = f;
  const next = over ? undefined : replies.length ? { ...open, at: newestAt(replies) } : { ...f, quiet: true as const };
  const its = pointerOf(f);
  const about = { ref: its, lists, readIt };
  const news: CardNews = replies.length ? { ...about, replies, ...(asked ? { asked } : { again: true }), ...(over ? { end } : {}) }
    : { ...about, replies, end, before: held && !task.pick_follows?.some((p) => p.node === f.node && p.threadId === f.threadId) ? hisRepliesSince(card, held) : [], ...(untold({ ...card, messages: [...lost] }, f).length ? { unread: 'lost' } : repliedUnread(card, its, held?.apart) ? { unread: 'other_words' } : {}) };
  const send = await newsFor(task, to.sid, card, f.node, all, news, holder);
  // Marked first: two passes never send two notes.
  if (!(await swapFollow(task.id, f, f.at, next))) return false;
  if (await send()) {
    if (asked && replies.length) await toldOf(task.id, { id: asked.id, node: f.node, threadId: card.id, at: newestAt(replies) });
    // Another answer of his to it is told by that rule from here on, as after a pointer's first note.
    if (asked && replies.length) await (await import('./pick-follow.js')).followPick(task.id, { node: f.node, threadId: card.id, at: newestAt(replies), decision: asked.id, ask: f.key });
    return true;
  }
  await swapFollow(task.id, f, next?.at, f);
  return false;
}

/** The task was told his answer to its question that a merge brought onto that card: kept when its follow of the card ends, as nothing else says it was told. */
async function toldOf(taskId: string, told: AnswerTold): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => ({ answers_told: [...(cur.answers_told ?? []).filter((x) => x.id !== told.id || x.threadId !== told.threadId), told].slice(-TOLD_MAX) }), { push: false, source: 'card-answered' })
    .catch((err: unknown) => log.task.warn('card answered: that the task was told is not kept', { taskId, threadId: told.threadId, error: err instanceof Error ? err.message : String(err) }));
}

/** One run at a time: a note that failed takes its mark back only while no other run moved it on. */
let line: Promise<unknown> = Promise.resolve();

/**
 * By hand alone: the task that asked `question`, brought by a merge onto a card where he answered it, is told that answer now, as the note it
 * would have had then, with the time he wrote it. Once: `told` when a record says it was told (org/thread-merged-untold.ts).
 */
export type TellMerged = 'sent' | 'no_question' | 'not_answered' | 'told' | 'task_done' | 'no_session' | 'not_sent';
export function tellMergedAnswer(question: string): Promise<TellMerged> {
  const mine = line.then(() => tellMerged(question));
  line = mine.catch(() => {});
  return mine;
}
async function tellMerged(question: string): Promise<TellMerged> {
  const [{ taskStoreSnapshot }, { listThreadNodes, readThreads }, { mergedQuestions }, { sameDecisionId }, { tasksByIdOf }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js'), import('../org/thread-merged-untold.js'), import('../org/ask-id-words.js'), import('../tasks-by-id.js')]);
  const all = await taskStoreSnapshot(), byId = tasksByIdOf(all), threadsOf = threadsReader(readThreads);
  for (const node of await listThreadNodes()) {
    const rows = (await threadsOf(node)) ?? [];
    for (const card of rows) for (const q of mergedQuestions(card, node, rows, byId)) {
      const task = sameDecisionId(q.id, question) ? byId.get(q.asker) : undefined;
      if (!task) continue;
      if (!q.replies.length) return 'not_answered';
      if (q.told === 'yes' || q.told === 'by_report') return 'told';
      if (task.phase === 'COMPLETE' || task.status === 'done') return 'task_done';
      const to = await sessionToTell(task, all), at = newestAt(q.replies), { key } = q;
      if (!to) return 'no_session';
      const ref = pointerOf({ node, threadId: card.id, at: q.mergedAt, decision: q.id, key });
      const send = await newsFor(task, to.sid, card, node, all, { ref, asked: { id: q.id, ask: q.ask }, lists: card.tasks, readIt: readCard(card.id, node), replies: q.replies, late: q.replies[0]!.at });
      if (!(await send())) return 'not_sent';
      await toldOf(task.id, { id: q.id, node, threadId: card.id, at });
      const f = task.card_follows?.find((x) => isOn(x, node, card.id) && sameDecisionId(x.decision, q.id));
      if (f?.asked) { const { asked: _asked, ...open } = f; await swapFollow(task.id, f, f.at, { ...open, at }); }
      await (await import('./pick-follow.js')).followPick(task.id, { node, threadId: card.id, at, decision: q.id, ask: key });
      return 'sent';
    }
  }
  return 'no_question';
}

/** His later words on the followed cards `wanted` names, each to the tasks that follow it. The tasks told now. */
function tellFollowers(wanted: (f: CardFollow, threadsOf: ThreadsOf) => boolean | Promise<boolean>, begun?: () => void): Promise<string[]> {
  const run = async (): Promise<string[]> => {
    begun?.();
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const all = await taskStoreSnapshot();
    const { readThreads } = await import('../org/threads-store.js');
    const threadsOf = threadsReader(readThreads);
    const { tellPick } = await import('./pick-follow.js');
    const told: string[] = [];
    const lost = (task: Task, threadId: string, err: unknown) => log.task.warn('card answered: a followed card was not read', { taskId: task.id, threadId, error: err instanceof Error ? err.message : String(err) });
    for (const task of all) {
      // His pick of now first: how the card ended is told after it.
      for (const p of task.pick_follows ?? []) {
        try {
          if (await wanted({ ...p, at: '', key: '' }, threadsOf) && await tellPick(task, p, all, threadsOf)) told.push(task.id);
        } catch (err) { lost(task, p.threadId, err); }
      }
      for (const f of task.card_follows ?? []) {
        try {
          if (!(await wanted(f, threadsOf))) continue;
          if (await tellFollowed(task, f, all, threadsOf)) told.push(task.id);
        } catch (err) {
          lost(task, f.threadId, err);
        }
      }
    }
    return told;
  };
  const mine = line.then(run);
  line = mine.catch(() => {});
  return mine;
}

/** The changes whose run has not begun: one more of the same is read by that run. */
const waiting = new Set<string>();

/**
 * The Threads of `node` changed, on `threadId` when the change names one: its followers are told his
 * new words now, while the card still holds the decision they answer. Reads the node's Threads only
 * when a task follows a card there. A follow made before a merge names the card by its old id.
 */
export async function tellCardFollowers(node: string, threadId?: string): Promise<void> {
  const key = `${node} ${threadId ?? ''}`;
  if (waiting.has(key)) return;
  waiting.add(key);
  await tellFollowers(async (f, threadsOf) => f.node === node
    && (!threadId || f.threadId === threadId || pointsAtCard(pointerOf(f), node, threadId, (await threadsOf(node)) ?? []) || readsOn(f, node, threadId, (await threadsOf(node)) ?? [])), () => waiting.delete(key));
}

/**
 * The clock's pass: every task whose pointer to a card reads answered and was not told (a send that
 * failed, a session that was not there, or a restart between the status and the mark), or whose own ask
 * came back on him, since a card that moved or was merged first took his answer along, or whose status shows
 * no question at all (he wrote to it since, and that turn ended with no report: the ask reads as over while its pointer
 * stands, and an answer on the card would reach nobody); then his later
 * words on the cards tasks follow, and the ends of those cards. The tasks told now. Exported for the
 * clock and tests.
 */
export async function runCardAnswers(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const due = (await taskStoreSnapshot()).filter((t) => {
    const ref = t.status_report?.decision_owner;
    const s = t.user_status;
    return !!ref?.thread && !ref.told_at && (s?.state === 'needs' || (s?.state !== 'working' && !s?.sameAsk) || (!!s?.sameAsk?.answered && s.sameAsk.id === ref.taskId));
  });
  const told: string[] = [];
  for (const task of due) if (await tellCardAnswered(task.id)) told.push(task.id);
  told.push(...await tellFollowers(() => true));
  // And those that named a task, not a card, that he answered (owner-answered.ts).
  told.push(...await (await import('./owner-answered.js')).runOwnerAnswers());
  return told;
}
