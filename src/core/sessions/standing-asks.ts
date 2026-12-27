/**
 * The places tasks left a decision to, followed until each stops asking it (`standing_asks`).
 *
 * A mark names the place and what it asked then. It is the pointer of a task that named another team's
 * place as the one that asks its decision (standing-pointer.ts), or was written when the task was told
 * that its decision waits on him elsewhere. Walnut never judges whether two questions are one decision,
 * so no pass reads the open questions against each other and none adds a mark that way.
 *
 * On the re-check clock (needs-recheck.ts, runStandingEnded) a followed place that ended brings its task
 * ONE note, the mark closed first: he answered it there (with his choice), it asks under another id in
 * other words now (the task reads whether that is still its decision), or it was closed or taken back.
 * Primary only, like the re-check; one note per task and at most TOLD_PER_PASS tasks a pass, and never
 * two passes at once. The note is the one wake of a task that gave way.
 *
 * An end is only what the place's own record SHOWS (endedHow): his answer filed there, the card closed or
 * settled by its task, a card that only points at a task's ask, another question there, the task
 * complete. A question is known again by its decision id, or by its own words as they were (askKey);
 * never by likeness. A card that moved or was merged is read where it is now (standing-follow.ts), and an
 * end note whose send fails opens the mark again. A place that could not be read, whose session runs a
 * turn, or that he snoozed or asked a question back on, has not ended: the mark stays. A card missing
 * from a Threads list that came back empty is not known either (a failed read can come back empty). While
 * the same question waits on him on another card of that task, or in its status, the mark stays too. His own words on the card since the mark, with no decision named, are never "no
 * answer": the follower is told to read them first.
 */
import { withoutCredentials } from '../credential-text.js';
import { log } from '../../logging/index.js';
import type { HisAnswer } from '../ask-repeat.js';
import { askKey, type AskAnswer } from '../same-ask.js';
import type { Task } from '../types.js';
import type { OrgThread } from '../org/threads-model.js';
import { asksHim } from '../org/ask-alike.js';
import { isOrgNode } from '../org/org-enabled.js';
import { pointsAtCard } from '../org/card-pointer.js';
import { personsReply } from '../org/thread-answer-facts.js';
import { decisionNamedOn, repliesToDecision } from '../org/thread-picked.js';
import { holdsDecisionId, holdsDecisionIdCertainly, replyAsksDecision, shownAskId } from '../org/ask-id-words.js';
import { askTakenOf } from '../org/ask-taken-report.js';
import { keptDecisions } from '../org/undecided.js';
import { pressOf } from '../org/thread-pressed.js';
import { pressedThere } from '../pressed-button.js';
import { isSignInCard, shows, signInCardId } from '../human-inbox/sign-in-card.js';
import { snoozedUntil } from '../snooze.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import { cardEnd, endWords, mayBeToldIn, readCard, threadsReader, TRY_AGAIN, type CardEnd } from './card-end.js';
import { signInCardOver } from './letter-pointer.js';
import { followPick } from './pick-follow.js';
import { askedNowOf, followedPlace } from './standing-follow.js';
import type { StandingAsk } from './task-record-types.js';
export type { StandingAsk } from './task-record-types.js';

/** At most this many tasks are told a pass. */
export const TOLD_PER_PASS = 3;
/** How many followed places a task keeps. */
const KEPT_MAX = 30;
const ASK_MAX = 200;
/** How much of the followed place's question a mark keeps. */
const SAID_MAX = 400;

/**
 * A place as a mark on disk names it: the node and the card, or its status with the decision id its
 * report holds (another decision asked in that status later is another place). Never the question's
 * words: reworded, it is the same place, told once.
 */
export const placeKey = (a: Pick<HisAnswer, 'node' | 'threadId' | 'statusId'>): string => `${a.node}:${a.threadId || `status${a.statusId ? `:${a.statusId}` : ''}`}`;

/** The mark of a task following the place `keeps`; `cardId`: the decision id its card shows now. Pure. */
function markOf(mine: string, keeps: HisAnswer, nowMs: number, cardId?: string): StandingAsk {
  const decision = keeps.threadId ? cardId : keeps.statusId;
  return {
    ask: mine, with: placeKey(keeps), at: new Date(nowMs).toISOString(), node: keeps.node, ...(keeps.threadId ? { threadId: keeps.threadId } : {}),
    said: flat(keeps.ask, SAID_MAX),
    ...(decision ? { decision } : {}), key: askKey(keeps.ask),
  };
}

/** The decision id the card of `keeps` shows now (ask-id-words.ts), or none: a status place, no card, an unreadable file. */
async function cardIdOf(keeps: HisAnswer): Promise<string | undefined> {
  if (!keeps.threadId) return undefined;
  const store = await import('../org/threads-store.js');
  const t = (await store.readThreads(keeps.node).catch(() => null))?.threads.find((x) => x.id === keeps.threadId);
  return t ? shownAskId(t) : undefined;
}

/** The marks with one more, each kind within its own cap: the places its pointer may name, and those it was told of at a write. Pure. */
function withMark(kept: readonly StandingAsk[], mark: StandingAsk): StandingAsk[] {
  const all = [...kept, mark];
  const told = all.filter((m) => m.ask).slice(-KEPT_MAX);
  const door = all.filter((m) => !m.ask).slice(-KEPT_MAX);
  return all.filter((m) => told.includes(m) || door.includes(m));
}

/**
 * The write check told `taskId` that its decision waits on him at `keeps` (ask-repeat.ts): the task
 * follows that place, once per place while it is followed. Never a second open mark for one place.
 */
export async function followed(taskId: string, keeps: HisAnswer, nowMs = Date.now()): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const mark = markOf('', keeps, nowMs, await cardIdOf(keeps));
  // Read and written under the row's lock: a mark added meanwhile is kept.
  await updateTaskRaw(taskId, (cur) => {
    const kept = cur.standing_asks ?? [];
    return kept.some((s) => s.with === mark.with && !s.ended) ? null : { standing_asks: withMark(kept, mark) };
  }, { push: false, source: 'standing-asks' });
}

/** Another team's words as kept or quoted here: one line, cut, never a code or a password (credential-text.ts). */
export const flat = (s: string, n: number) => withoutCredentials(s).replace(/\s+/g, ' ').trim().slice(0, n);

/** One question's own text, as written but for its case and spaces: what tells apart two whose words are all framing ("Shall we go ahead?"). */
const text = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** `ask` is the question of the mark, as that place asked it then: the mark finds its own question again by its own words. */
export const asksThat = (m: StandingAsk, ask: string | null | undefined): boolean => {
  if (!ask?.trim()) return false;
  const key = askKey(ask);
  return key ? key === (m.key || askKey(m.said)) : text(ask) === text(m.said);
};

/** The decision id an answer recorded on a task was given to (same-ask.ts AskAnswer). */
const answeredId = ({ askId }: AskAnswer): string => (askId ?? '').toLowerCase();

/** His words end as a question: he asked back, he did not choose. */
const QUESTION_BACK = /[?\uff1f]\s*$/;

/** What the place of a mark is now, as read: its task (absent: gone from the store) and, for a card, its node's Threads (absent: the read failed). */
export interface PlaceNow {
  task?: Pick<Task, 'id' | 'phase' | 'status' | 'status_report' | 'user_status' | 'ask_answered' | 'asks_answered'>;
  threads?: readonly OrgThread[];
  /** When a person last wrote in that task's chat (SessionRecord.humanInputAt), when it was read. */
  personAt?: string;
}

export type Ended =
  /** `pressed`: `chose` is the label of a button of that card, not words he typed. `record`: read on that task's own record (Task.asks_answered), so a card holds none of it. */
  | { how: 'answered'; chose: string; at: string; by?: string; pressed?: true; record?: true }
  /** He wrote on the card (or, `chat`, in that task's chat) after the mark, with no decision named: his words are there to read, never "no answer". */
  | { how: 'spoke'; at: string; chat?: true }
  /** It asks him something under another id, in other words (`now`): whether that is still the decision is the follower's to read. */
  | { how: 'changed'; now?: string }
  | { how: 'gone' };

/**
 * Whether the place a mark follows ended, by what its own record shows, or null: it still asks, the
 * same question waits on him elsewhere on that task, or nothing certain is known (see the file's comment). Pure.
 */
export function endedHow(m: StandingAsk, place: PlaceNow): Ended | null {
  if (!m.node || m.ended) return null;
  const t = place.task;
  // His answer to that task's own question, recorded since the mark (same-ask.ts): it counts for a
  // card place too, when the question went from the card to the task's status and was answered there.
  const recorded = [...(t?.asks_answered ?? []), ...(t?.ask_answered ? [t.ask_answered] : [])]
    .filter((a) => a.at > m.at && ((!!m.decision && answeredId(a) === m.decision.toLowerCase()) || asksThat(m, a.ask)))
    .sort((x, y) => (x.at < y.at ? 1 : -1))[0];
  const answered = (): Ended | null => (recorded ? { how: 'answered', chose: recorded.text, at: recorded.at, record: true, ...(recorded.by !== 'human' ? { by: recorded.byTitle } : {}) } : null);
  const r = t?.status_report;
  // The same question waits on him elsewhere on that task: in its status, or on another card of its list.
  const elsewhere = (!!m.threadId && r?.state === 'needs' && ((!!m.decision && !!r.ask?.trim() && r.ask_id === m.decision) || asksThat(m, r.ask)))
    || !!place.threads?.some((x) => x.id !== m.threadId && asksHim(x) && ((!!m.decision && holdsDecisionIdCertainly(x, m.decision)) || asksThat(m, askedNowOf(x).now)));
  // He wrote in that task's chat since the mark: no end is told as "no answer of his" then.
  const chat = (): Ended | null => (place.personAt && place.personAt > m.at ? { how: 'spoke', at: place.personAt, chat: true } : null);
  const over = (e: Ended): Ended | null => answered() ?? (elsewhere ? null : chat() ?? e);
  if (m.threadId) {
    // A card: nothing is known of a file that could not be read. A failed read can come back as an
    // empty list (utils/fs.ts), so a card missing from an empty list of a task that exists is not known either.
    if (!place.threads) return null;
    const card = place.threads.find((x) => x.id === m.threadId);
    if (!card) return !t || place.threads.length ? over({ how: 'gone' }) : null;
    // His own answer to that decision since the mark, whatever the card asks now.
    let spoke: string | undefined;
    for (let i = card.messages.length - 1; i >= 0; i--) {
      const msg = card.messages[i]!;
      if (msg.at <= m.at) break;
      // Words of his on the card, typed there or filed there from his chat: enough to say "read them first".
      if (!personsReply(msg) || msg.delivery?.state === 'dropped' || !msg.text?.trim()) continue;
      spoke ??= msg.at;
      // His choice of that decision: only a message he wrote himself.
      const id = decisionNamedOn(card, msg);
      if (!id || msg.answers?.stale || !repliesToDecision(card, msg) || QUESTION_BACK.test(msg.text)) continue;
      if (!m.decision || id.toLowerCase() === m.decision.toLowerCase()) {
        const press = pressOf(card, msg);
        return { how: 'answered', at: msg.at, ...(press?.picked?.length === 1 && !press.more ? { chose: press.picked[0]!, pressed: true } : { chose: msg.text }) };
      }
    }
    // His words on the card since the mark: the follower reads them before anything (its own card may be the other place).
    const ends = (e: Ended): Ended | null => answered() ?? (spoke ? { how: 'spoke', at: spoke } : over(e));
    if (card.movedTo || card.mergedInto) return null;
    // A card that only points at a task's own ask (askOwner) asks him nothing: the decision shows there.
    if (!card.closed && card.askOwner) return ends({ how: 'gone' });
    // Left open there by a plain reply, whatever the card says now: he still owes it (org/undecided.ts).
    if (keptDecisions(card).some((r) => replyAsksDecision(r, m.decision) || asksThat(m, r.ask ?? r.text))) return null;
    if (!card.closed && card.state === 'needs') {
      const asked = askedNowOf(card);
      // The same decision by its id, in whatever words (the sign-in card's are written again as time passes); with no id on either side, by the words.
      if (isSignInCard(card) || (m.decision && holdsDecisionId(card, m.decision)) || asksThat(m, asked.now)) return null;
      if (m.decision && !asked.id) return null;
      return ends({ how: 'changed', now: asked.now });
    }
    // Closed, or settled by its task: over. Working: not known yet.
    return card.closed || card.state === 'answered' ? ends({ how: 'gone' }) : null;
  }
  // A task's own question.
  if (!t) return over({ how: 'gone' });
  if (recorded) return answered();
  if (t.phase === 'COMPLETE' || t.status === 'done') return over({ how: 'gone' });
  if (r?.state === 'needs' && r.ask?.trim()) {
    if ((m.decision && r.ask_id ? m.decision === r.ask_id : false) || asksThat(m, r.ask)) return null;
    if (m.decision && !r.ask_id) return null;
    return over({ how: 'changed', now: r.ask });
  }
  // A card took the ask off the report: not known yet. Its session is in a turn: not known yet either,
  // unless he wrote in its chat since the mark (his words are there to read).
  if (askTakenOf(r)) return null;
  if (t.user_status?.state === 'working') return chat();
  return over({ how: 'gone' });
}

/** The note that the place a task left its decision to ended. `tell`: its words now may be told (card-end.ts mayBeToldIn); else it is named by ids alone, with the call that reads it in place of its words. `keeperTitle`: undefined when its task is gone from the store, and with it all a call could read. `why`: what happened to its card, and `signIn`: that was the sign-in card, whose letters say this (letter-pointer.ts signInCardOver). Pure. */
export function endedBody(m: StandingAsk, ended: Ended, keeperTitle: string | undefined, tell: boolean, why?: CardEnd | null, signIn?: Awaited<ReturnType<typeof signInCardOver>>): string {
  // The place's title of now is its words too: told only when they may be.
  const whose = tell && keeperTitle ? `${flat(keeperTitle, 40)} (${m.node})` : `the task ${m.node}`;
  const where = m.threadId ? `on the card ${m.threadId} of ${whose}` : `on the Needs you of ${whose}`;
  const read = m.threadId ? readCard(m.threadId, m.node!) : `task_get ${m.node}`;
  const first = `At ${m.at.slice(5, 16).replace('T', ' ')} UTC you were told the user is asked ${tell ? `"${flat(m.said ?? '', ASK_MAX)}"` : 'a decision of yours'} ${where}, and to leave that decision to it.`;
  const off = [
    'If a card, a status or a reply of yours still tells him to do it, or waits for his answer to it, correct that in this turn: say plainly that it is off.',
    'If your work still needs that decision, ask it yourself.',
  ];
  if (keeperTitle === undefined && !signIn) return [first, `It no longer waits on him there: that task is gone, and ${ended.how === 'answered' || ended.how === 'spoke' ? 'what he wrote there cannot be read' : 'no answer of his is recorded there'}.`, ...off].join('\n');
  if (ended.how === 'answered') {
    const record = ended.record || !m.threadId;
    const by = !ended.by ? 'He' : tell ? flat(ended.by, 40) : 'Another task';
    const who = `${by} answered it ${record && m.threadId ? 'on that task itself' : 'there'}${ended.by ? ' in his place' : ''} at ${ended.at.slice(5, 16).replace('T', ' ')} UTC`;
    const chose = flat(ended.chose, 80);
    // Both fields: task_get alone leaves out every answer but the newest, and an older record has that one only.
    const answer = record ? `task_get {"id":"${m.node}","fields":["ask_answered","asks_answered"]}` : read;
    return [
      first,
      tell ? `${who}: ${ended.pressed ? pressedThere(chose) : `"${chose}"`}.` : `${who} (${answer} reads it).`,
      'Act on that choice, only for what that place asked, and do not ask him again. If your work needs another decision, ask that one.',
    ].join('\n');
  }
  if (ended.how === 'spoke') {
    return [
      first,
      `That place no longer asks him that, and he wrote ${ended.chat ? "in that task's chat" : 'on that card'} at ${ended.at.slice(5, 16).replace('T', ' ')} UTC, after you were told. Read what he wrote first (${ended.chat ? `task_history ${m.node}` : read}).`,
      'If it answers that decision, act on it, only for what that place asked, and do not ask him again. If a card, a status or a reply of yours still waits for his answer to it, correct that in this turn.',
      'Ask him yourself only for what his words there leave open.',
    ].join('\n');
  }
  if (ended.how === 'changed') {
    return [
      first,
      `That place asks him in other words now${tell && ended.now ? `: "${flat(ended.now, ASK_MAX)}"` : ''}. No answer of his to the earlier question is recorded there, and only you can tell whether this is still the decision you left to it.`,
      `Read it there (${read}). If it still asks your decision, take your own ask off him and ask that task for his answer (task_send); else ask yours yourself. You are told this once.`,
    ].join('\n');
  }
  const closed = why ? `that card ${endWords(why)}` : 'the place was closed or taken back';
  // A card that is gone is found by no call.
  const more = [...(why?.how !== 'gone' ? [`${read} says why`] : []), ...(m.threadId ? [] : ["he may have answered in that task's chat"])].join('; ');
  const noAnswer = `${closed}, and no answer of his is recorded there${more ? ` (${more})` : ''}`;
  if (signIn) {
    const over = signIn === 'signed_in' ? 'he signed in on your machine' : why?.how === 'closed' && why.byHim ? closed : signIn === 'none_asks' ? 'no letter on that card asks for a sign-in any more' : noAnswer;
    return [first, `It no longer waits on him there: ${over}.`, TRY_AGAIN].join('\n');
  }
  return [first, `It no longer waits on him there: ${noAnswer}.`, ...off].join('\n');
}

/**
 * `task` follows the place of `m` no more: its pointer is this very card, or a letter it shows, whose own
 * note is its one note (card-answered.ts, letter-answered.ts). Pure.
 */
export function followsNothing(task: Pick<Task, 'status_report'>, m: StandingAsk, threads: readonly OrgThread[] = []): boolean {
  const pointed = task.status_report?.decision_owner;
  if (!m.threadId || !pointed) return false;
  if (pointsAtCard(pointed, m.node!, m.threadId, threads)) return true;
  const card = threads.find((t) => t.id === m.threadId);
  return !!pointed.letter && (signInCardId(pointed.letter) === m.threadId || (!!card && isSignInCard(card) && shows(card).includes(pointed.letter)));
}

/**
 * Whether the pass wakes a task of `all`: not one of a plugin, of a team stopped or quieted in one step
 * (team-stop.ts), an Org node while the org is off (its note would be refused), nor a snoozed one, which
 * is not reminded before its date (snooze.ts).
 */
function mayWake(all: readonly Task[], orgOn: boolean, nowMs: number): (task: Task) => boolean {
  const stopped = new Set(all.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
  const byId = tasksByIdOf(all);
  return (t) => !t.plugin_only && !stopped.has(t.id) && !(!orgOn && isOrgNode(t)) && !snoozedUntil(t, byId, nowMs);
}

let inEndedPass = false;

/** One pass: a note to each task whose followed place ended. Never two at once. */
export async function runStandingEnded(nowMs = Date.now()): Promise<string[]> {
  if (inEndedPass) return [];
  inEndedPass = true;
  try { return await endedPass(nowMs); } finally { inEndedPass = false; }
}

async function endedPass(nowMs: number): Promise<string[]> {
  const woken: string[] = [];
  try {
    const { taskStoreSnapshot, getStoreProjects, updateTaskRaw } = await import('../task-manager.js');
    const everything = await taskStoreSnapshot();
    const follows = everything.filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done' && t.standing_asks?.some((m) => m.node && !m.ended));
    if (!follows.length) return woken;
    const now = { byId: tasksByIdOf(everything), projects: await getStoreProjects() };
    const { getSessionsForTask } = await import('../session-tracker.js');
    const { pickDeliverySession } = await import('../routines/session-target.js');
    const { personInputAtOf } = await import('./person-inputs.js');
    // Through the module, so a read that fails is seen as one (never an empty list).
    const store = await import('../org/threads-store.js');
    const threadsOf = threadsReader((node) => store.readThreads(node));
    const wakes = mayWake(everything, await (await import('../org/org-enabled.js')).isOrgEnabled(), nowMs);
    const at = new Date(nowMs).toISOString();
    const samePlace = (k: StandingAsk, m: StandingAsk) => k.node === m.node && (k.threadId ?? '') === (m.threadId ?? '') && !k.ended;
    // One write of the task's marks, read under the row's lock; false: nothing written.
    const write = (taskId: string, change: (kept: StandingAsk[]) => StandingAsk[]) =>
      updateTaskRaw(taskId, (cur) => ({ standing_asks: change([...(cur.standing_asks ?? [])]) }), { push: false, source: 'standing-asks' }).then(() => true, () => false);
    for (const task of follows) {
      if (woken.length >= TOLD_PER_PASS) break;
      if (!wakes(task)) continue;
      for (const m of task.standing_asks ?? []) {
        if (!m.node || m.ended) continue;
        // A card moved or merged since the mark is followed to where it is now.
        const { mark: there, threads } = await followedPlace(m, threadsOf);
        if (followsNothing(task, m, threads)) {
          await write(task.id, (list) => list.map((k) => (samePlace(k, m) ? { ...k, ended: at } : k)));
          continue;
        }
        const node = there.node!;
        const keeper = now.byId.get(node);
        // A task's own question may be on one of its cards by now.
        const rows = threads ?? await threadsOf(node);
        if (!rows) continue;
        const place: PlaceNow = { task: keeper, threads: rows };
        let ended = endedHow(there, place);
        // Before "no answer of his is there", and for a task's own question its report no longer asks:
        // whether he wrote in that task's chat since (read only then).
        const lookChat = !!keeper && (ended ? ended.how === 'gone' || ended.how === 'changed' : !m.threadId && keeper.status_report?.state !== 'needs');
        if (lookChat) ended = endedHow(there, { ...place, personAt: await personInputAtOf(keeper!, m.decision ? [m.decision] : undefined) });
        if (!ended) continue;
        // A task with no session to tell keeps following: it is told once it has one.
        const target = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []));
        if (!target) break;
        // Every mark on that place is closed with it: one note for a place. Recorded first, as above.
        const card = threads?.find((x) => x.id === there.threadId);
        const gone = there.threadId && ended.how === 'gone' ? cardEnd(card, keeper, false) : null;
        const signIn = gone && card ? await signInCardOver(task, card).catch(() => 'unknown' as const) : null;
        const words = mayBeToldIn(task, node, [m.node, ...(card?.tasks ?? [])], now);
        // How it ended stays on the mark when his words are there to read: the task asking it again is refused once (standing-ended-mark.ts).
        const how = keeper && (ended.how === 'answered' || ended.how === 'spoke')
          ? { how: ended.how, ...(ended.how === 'answered' && words ? { chose: flat(ended.chose, 80) } : {}), ...(words ? {} : { quiet: true as const }) }
          : {};
        if (!(await write(task.id, (list) => list.map((k) => (samePlace(k, m) ? { ...k, ended: at, ...how } : k))))) break;
        const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
        const { sendMessageToSession } = await import('../session-message-queue.js');
        const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
        try {
          await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
            kind: 'trigger',
            attrs: { from: 'Walnut: the ask you left a decision to has ended', note: ended.how === 'answered' ? 'it was answered there' : ended.how === 'spoke' ? 'he wrote there' : ended.how === 'changed' ? 'it asks the user in other words now' : 'it no longer asks the user that' },
            body: endedBody(there, ended, keeper?.title, words, gone, signIn),
          }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id });
          woken.push(task.id);
          // He may change that pick while its agent has not acted on it.
          if (ended.how === 'answered') await followPick(task.id, { node, ...(there.threadId ? { threadId: there.threadId, at: ended.at } : {}), ...(m.decision ? { decision: m.decision } : {}), ask: m.key ?? askKey(m.said ?? '') });
          log.task.info('standing asks: the place a task left its decision to ended, the task told', { taskId: task.id, node, keeperThread: there.threadId ?? null, how: ended.how });
        } catch (err) {
          log.task.warn('standing asks: ended note not delivered', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
          // Not sent: what this write closed opens again, so the next pass sends it.
          await write(task.id, (list) => list.map((k) => {
            if (k.ended !== at || k.node !== m.node || (k.threadId ?? '') !== (m.threadId ?? '')) return k;
            const { ended: _ended, how: _how, chose: _chose, quiet: _quiet, ...open } = k;
            return open;
          }));
        }
        // One note per task per pass.
        break;
      }
    }
  } catch (err) {
    log.task.warn('standing asks ended pass failed', { error: err instanceof Error ? err.message : String(err) });
  }
  return woken;
}
