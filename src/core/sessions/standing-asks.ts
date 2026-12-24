/**
 * Two places that ask him one decision at the same time: the one that gives way is told (ask-standing.ts
 * says which and why; 2026-12-22, a lead's card and its task's card asked him one decision for two weeks).
 *
 * Each pass of the re-check clock (needs-recheck.ts): every decision waiting on him now is read
 * against the places it would give way to, by the words first and then by the fast model, at most
 * JUDGED_PER_PASS model calls a pass and never a pair the model judged twice in one process
 * (`judged`). The task of the one that gives way gets ONE note per pair of places (a place is a card
 * or a status decision, never its words: a reworded ask is not told again), recorded on the task
 * first (`standing_asks`): where the decision is asked already, and to take its own ask off him in
 * that turn or leave it when it is another decision. A place told to give way keeps nothing: no
 * other place is pointed at it; and while the place it was pointed at still asks, it is pointed at
 * no second one. Nothing is hidden or closed here. Primary only, like the re-check;
 * one note per task and at most TOLD_PER_PASS tasks a pass, and never two passes at once.
 *
 * Telling is its own switch (experiment asks_standing_tell). Off, a pair found is only written to the
 * log, ids alone, once per process: no mark, no note, so turning it on tells them then.
 *
 * Two cards on ONE task's Threads that ask him one decision in other words are found by the same read,
 * after the pairs of two tasks and with what is left of the pass's calls (sameTaskPairs). Since
 * 2026-12-24 these are only written to the log, ids alone, whatever the switch says: no mark, no note,
 * no change to a card. Telling comes later, once a person has read the pairs it finds.
 *
 * The place it left the decision to is then followed (2026-12-22: one task asked him to end a
 * program, took that back twenty minutes later, then asked another thing, while other tasks still
 * pointed him at the first ask). A mark names the place and what it asked: written by the note above
 * and by the write check when it tells a writer its decision waits on him elsewhere (ask-repeat.ts
 * followPlace). On the same clock (runStandingEnded), a followed place that ended brings ONE more
 * note, the mark closed first: he answered it there (with his choice), it asks another decision now
 * (the instruction changed; read as one), or it was closed or taken back. The task then corrects whatever of its
 * own still points him at the old ask. Within one tick of the clock, never at the instant of the
 * change; under the same switch (off: the place's end is only written to the log, and the mark stays
 * open).
 *
 * An end is only what the place's own record SHOWS (endedHow): his answer filed there, the card
 * closed or settled by its task, a card that only points at a task's ask, the task complete. Another
 * decision id in other words is no end by itself (`reasked`, 2026-12-24: a card filed again with a
 * shorter question read as another decision): the mark stays until the pass read it as another
 * decision, or could not in its tries (standing-reask.ts, `apart`). A card that moved or was merged
 * is read where it is now (standing-follow.ts), and an end note whose send fails opens the mark again. A place that could not be read, whose
 * session runs a turn, that he snoozed or asked a question back on, or that says the same decision
 * in other words, has not ended: the mark stays. A card missing from a Threads list that came back
 * empty is not known either (a failed read can come back empty). While the same decision waits on
 * him at any other place (a new card, a status that became a card), nothing is told and the mark
 * stays as it is: no other place's words are ever copied onto a mark. His own words on the card since the mark, with no decision named, are never "no answer": the
 * follower is told to read them first. A follower that asks the decision itself at another place
 * than the one it was told to give way at follows nothing: its mark is closed without a note.
 *
 * Giving way: naming the followed place as the same decision (FOR_USER_ASK_SAME, same_as) takes the
 * task's ask off him until the place ends (standing-pointer.ts); the end note above is its one wake.
 */
import { withoutCredentials } from '../credential-text.js';
import { STATUS_QUESTION } from '../../lib/internal-lines.js';
import { log } from '../../logging/index.js';
import { snoozedUntil } from '../snooze.js';
import { registerMemoryHolder } from '../observability/memory-ledger.js';
import { experimentCache } from '../experimental-cache.js';
import { meaningCandidates, privacyAllows, repeatLevel, type HisAnswer, type RepeatLevel } from '../ask-repeat.js';
import { keepersFor, pairKey, placeKey, retells, sameTaskKeepers, standingOrder } from '../ask-standing.js';
import { askKey, sameAskReworded, sameAskText, type TreeAsk } from '../same-ask.js';
import type { Task } from '../types.js';
import type { OrgThread } from '../org/threads-model.js';
import { decisionReply, personsReply } from '../org/thread-answer-facts.js';
import { threadAskText } from '../org/thread-view.js';
import { holdsDecisionId, shownAskId } from '../org/ask-id-words.js';
import { askTakenOf } from '../org/ask-taken-report.js';
import { pressedOnThread } from '../org/thread-pressed.js';
import { pressedThere } from '../pressed-button.js';
import { cardEnd, endWords, threadsReader } from './card-end.js';
import { followedPlace } from './standing-follow.js';
import type { StandingAsk } from './task-record-types.js';
export type { StandingAsk } from './task-record-types.js';

/** At most this many model calls a pass: the rest wait for the next one. */
export const JUDGED_PER_PASS = 4;
/** At most this many tasks are told a pass: a wrong matcher never wakes a crowd at once. */
export const TOLD_PER_PASS = 3;
/** The pass's clock step (needs-recheck.ts scans every 10 minutes): each step starts one place further down. */
const PASS_STEP_MS = 10 * 60_000;
/** How many told pairs a task keeps. */
const KEPT_MAX = 30;
const ASK_MAX = 200;
/** How much of the followed place's question a mark keeps. */
const SAID_MAX = 400;

/** The mark of a task following the place `keeps`; `cardId`: the decision id its card shows now. Pure. */
function markOf(mine: string, keeps: HisAnswer, nowMs: number, cardId?: string): StandingAsk {
  const decision = keeps.threadId ? cardId : keeps.statusId;
  return {
    ask: mine, with: placeKey(keeps), at: new Date(nowMs).toISOString(), node: keeps.node, ...(keeps.threadId ? { threadId: keeps.threadId } : {}),
    // Another team's words kept on this task: never a code or a password (credential-text.ts).
    said: withoutCredentials(keeps.ask).replace(/\s+/g, ' ').trim().slice(0, SAID_MAX),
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

/** The marks with one more, each kind within its own cap: the pairs told (pass) and the places followed from the write check. Pure. */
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

/** Pairs the model already read in this process (a restart reads them once more: bounded by JUDGED_PER_PASS a pass). */
const judged = new Map<string, number>();
const JUDGED_MAX = 2000;
/** A key is two place keys: about 200 characters. */
const JUDGED_KEY_CHARS = 200;
registerMemoryHolder({ name: 'standing-asks.judged', budgetBytes: JUDGED_MAX * (JUDGED_KEY_CHARS * 2 + 16), read: () => ({ entries: judged.size, chars: judged.size * JUDGED_KEY_CHARS }) });
function markJudged(key: string, now: number): void {
  judged.set(key, now);
  while (judged.size > JUDGED_MAX) judged.delete(judged.keys().next().value as string);
}
/** Pairs the model called one decision, read twice, in this process: kept so a pair found while telling is off is told once it is on. */
const same = new Map<string, number>();
registerMemoryHolder({ name: 'standing-asks.same', budgetBytes: JUDGED_MAX * (JUDGED_KEY_CHARS * 2 + 16), read: () => ({ entries: same.size, chars: same.size * JUDGED_KEY_CHARS }) });
/** Pairs found and only logged (telling is off, or two cards of one task), once per process. */
const seenOff = new Set<string>();
registerMemoryHolder({ name: 'standing-asks.seenOff', budgetBytes: JUDGED_MAX * (JUDGED_KEY_CHARS * 2 + 16), read: () => ({ entries: seenOff.size, chars: seenOff.size * JUDGED_KEY_CHARS }) });
/** Tests: forget what the model read and what was logged. */
export function __resetStandingAsks(): void { judged.clear(); same.clear(); seenOff.clear(); endedOff.clear(); }

const tellFlag = experimentCache('asks_standing_tell');
/** Whether a pair found is told (the experiment), read from the config now. */
export const standingTellOn = tellFlag.on;
let passOff = false;
/** The pass and its telling as each config change reads them (user-status-sync.ts). */
export function noteStandingSwitches(on: boolean): void { passOff = !on; }
/** Read and off: no end of a followed place is told, so nothing may stay hidden on one (standing-pointer.ts). */
export const standingPassKnownOff = (): boolean => passOff;

const flat = (s: string, n: number) => withoutCredentials(s).replace(/\s+/g, ' ').trim().slice(0, n);

/** The note the pass brings into the session of the one that gives way. Pure. */
export function standingBody(gives: HisAnswer, keeps: HisAnswer, level: RepeatLevel, keeperTitle: string): string {
  const sure = level === 'words' || level === 'id';
  const mine = gives.threadId ? `on your card "${flat(gives.title, 60)}" (${gives.threadId})` : 'in your status (Needs you)';
  const theirs = keeps.threadId
    ? `on the card "${flat(keeps.title, 60)}" (${keeps.threadId}) of ${flat(keeperTitle, 40)} (${keeps.node})`
    : `on the Needs you of ${flat(keeperTitle, 40)} (${keeps.node})`;
  const off = gives.threadId
    ? `close your card or move it out of needs (thread_update ${gives.threadId}) with one line naming that ${keeps.threadId ? 'card' : 'task'}`
    : `report needs with same_as ${keeps.node} (task_report_set, or name it as the same decision in ${STATUS_QUESTION} after your turn)`;
  return [
    `You ask the user ${mine}: "${flat(gives.ask, ASK_MAX)}".`,
    // Another team's words quoted here: never a code or a password (credential-text.ts).
    `${sure ? 'The same decision' : 'What looks like the same decision'} waits on him ${theirs} since ${keeps.at.slice(5, 16).replace('T', ' ')} UTC: "${withoutCredentials(keeps.ask).replace(/\s+/g, ' ').trim().slice(0, ASK_MAX)}".`,
    `${retells(gives, keeps) ? 'Your card lists that task, which does the work, so its ask is the one he answers.' : keeps.at <= gives.at ? 'That place asked first, so it keeps the ask.' : 'Your card lists a task that asks him something of its own, so the other place keeps the ask.'} Both are open asks of him now.`,
    `${sure ? '' : `Read that ${keeps.threadId ? `card first (thread_get ${keeps.threadId})` : `task first (task_get ${keeps.node})`}. `}If yours is that decision, take yours off him in this turn: ${off}. Send that task what its ${keeps.threadId ? 'card' : 'ask'} lacks (task_send, expect_reply=false). Walnut tells you his answer.`,
    'If yours asks more than that one does, keep only the part it does not ask. If yours is another decision, leave it as it is: you are told this once.',
  ].join('\n');
}

/**
 * The place among `fresh` (the one that keeps the decision first) that asks what `gives` asks: by the
 * words, then (within the pass's budget) by the fast model; null: none found now. A pair the model
 * judged is not read again in this process; one it did not judge (a timeout, no model, the meaning
 * check off) or did not list (more than MEANING_LIST_MAX share words with it) waits for a later pass.
 */
async function sameAmong(
  gives: HisAnswer, fresh: readonly HisAnswer[], titleOf: (id: string) => string, nowMs: number, budget: { calls: number },
  /** Its session named these places itself: read whether or not they share a word with it. */
  named = false,
): Promise<{ keeps: HisAnswer; level: RepeatLevel } | null> {
  // By the words: the same words before alike ones, then the first in the order (the place the others give way to too).
  // A card known only by its title is the model's to read (ask-open.ts openWordsCount).
  let byWords: { keeps: HisAnswer; level: RepeatLevel } | null = null;
  for (const k of gives.byTitle ? [] : fresh) {
    const level = repeatLevel({ text: gives.ask }, k);
    if (level && (!byWords || (level === 'words' && byWords.level !== 'words'))) byWords = { keeps: k, level };
  }
  if (byWords) return byWords;
  const pair = (k: HisAnswer) => pairKey(gives, k);
  // A pair the model called one decision in this process is that still: found while telling was off,
  // it is told once telling is on, with no second model call.
  const known = fresh.find((k) => same.has(pair(k)));
  if (known) return { keeps: known, level: 'meaning' };
  const unread = fresh.filter((k) => !judged.has(pair(k)));
  if (!unread.length || budget.calls >= JUDGED_PER_PASS) return null;
  const { sameAskByMeaningJudged, MEANING_LIST_MAX, MEANING_DETAIL_FULL_MAX } = await import('../same-ask-meaning.js');
  const words = gives.threadId && !gives.byTitle ? `${gives.title}\n${gives.ask}` : gives.ask;
  // Those that share a word with it, at most MEANING_LIST_MAX a call: the rest are listed by a later pass, once these were judged.
  const listed = named ? unread.slice(0, MEANING_LIST_MAX) : meaningCandidates([{ text: words }], unread, MEANING_LIST_MAX, nowMs, true);
  if (!listed.length) return null;
  const list: TreeAsk[] = listed.map((a) => ({
    taskId: a.node, title: titleOf(a.node), ask: a.ask, ...(a.threadId ? { where: 'thread' as const, threadId: a.threadId, threadTitle: a.title } : { where: 'status' as const }), at: a.at, relation: 'elsewhere',
    // What he reads under each question: a headline that names no object ("send the review out?")
    // is told apart by the review its detail names (2026-12-23: two reviews to one reviewer read as one decision).
    ...(a.more ? { detail: a.more } : {}),
  }));
  // Counted before it is asked: a model that answers nothing still spends the pass's calls.
  budget.calls += 1;
  const read = await sameAskByMeaningJudged(gives.node, words, list, { detail: gives.more });
  if (!read.judged) return null;
  const at = read.hit ? listed.findIndex((a) => a.node === read.hit!.taskId && (a.threadId || undefined) === read.hit!.threadId && a.ask === read.hit!.ask) : -1;
  if (at < 0) {
    for (const k of listed) markJudged(pair(k), nowMs);
    return null;
  }
  // A SAME is read once more before anyone is told, that place alone and with both details whole
  // (the first read cuts them): one stray verdict of the model wakes nobody (2026-12-23: one of the
  // first two pairs found was two decisions). No call left this pass: nothing is marked, and the
  // next pass comes back to it (the first verdict is kept for a while, same-ask-meaning.ts).
  if (budget.calls >= JUDGED_PER_PASS) return null;
  budget.calls += 1;
  const again = await sameAskByMeaningJudged(gives.node, words, [list[at]!], { detail: gives.more, detailMax: MEANING_DETAIL_FULL_MAX, again: true });
  if (!again.judged) return null;
  // Only that pair has a verdict now: the model names one place a call, so the others it listed are read again.
  markJudged(pair(listed[at]!), nowMs);
  if (!again.hit) return null;
  same.set(pair(listed[at]!), nowMs);
  while (same.size > JUDGED_MAX) same.delete(same.keys().next().value as string);
  return { keeps: listed[at]!, level: 'meaning' };
}

/**
 * The pairs of one task's own cards (ask-standing.ts sameTaskKeepers), read once the pairs of two tasks
 * had their turn at the pass's calls. Log only (2026-12-24, the file's comment): one row per pair, ids
 * alone. A pair written down is left out of the next read, so a third card is still read against both.
 */
async function sameTaskPairs(places: readonly HisAnswer[], keepers: (a: HisAnswer) => HisAnswer[], titleOf: (id: string) => string, nowMs: number, budget: { calls: number }): Promise<number> {
  let found = 0;
  for (const a of places) {
    if (seenOff.size >= JUDGED_MAX) break;
    const fresh = keepers(a).filter((k) => !seenOff.has(pairKey(a, k)));
    const hit = fresh.length ? await sameAmong(a, fresh, titleOf, nowMs, budget) : null;
    if (!hit) continue;
    seenOff.add(pairKey(a, hit.keeps));
    found += 1;
    log.task.info('standing asks: two cards of one task ask him one decision, found and not told (log only)', {
      taskId: a.node, threadId: a.threadId, keeperThread: hit.keeps.threadId, level: hit.level,
    });
  }
  return found;
}

let inPass = false;

/** One pass: a note to each task whose ask of the user is asked by another place it gives way to. Never two at once. */
export async function runStandingAsks(nowMs = Date.now()): Promise<string[]> {
  if (inPass) return [];
  inPass = true;
  try { return await standingPass(nowMs); } finally { inPass = false; }
}

async function standingPass(nowMs: number): Promise<string[]> {
  const woken: string[] = [];
  try {
    const { openAsksNow } = await import('../ask-repeat.js');
    const now = await openAsksNow(nowMs);
    if (!now) return woken;
    const { updateTaskRaw } = await import('../task-manager.js');
    const { getSessionsForTask } = await import('../session-tracker.js');
    const { pickDeliverySession } = await import('../routines/session-target.js');
    // The org is off (org/org-enabled.ts): Main and the VPs are not woken, and their note would be refused.
    const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
    const orgOff = !(await isOrgEnabled());
    const quieted = new Set(now.everything.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
    const titleOf = (id: string) => now.byId.get(id)?.title ?? id;
    const budget = { calls: 0 };
    const tell = await standingTellOn();
    // A snoozed task is not reminded before its date (snooze.ts), like the re-checks on this clock.
    const leftAlone = (t: Task) => !!t.plugin_only || quieted.has(t.id) || (orgOff && isOrgNode(t)) || !!snoozedUntil(t, now.byId, nowMs);
    // The tasks that left their decision to one whose ask changed (owner-reask.ts), first: their own ask
    // is hidden meanwhile. Telling off, none is hidden (standingPassKnownOff).
    const samePlace = async (gives: HisAnswer, places: readonly HisAnswer[]) => {
      // A SAME takes two calls: with room for fewer, no verdict is no try of that ask.
      const room = budget.calls + 1 < JUDGED_PER_PASS;
      const hit = await sameAmong(gives, places, titleOf, nowMs, budget, true);
      if (hit) return hit.keeps;
      if (places.length && places.every((k) => judged.has(pairKey(gives, k)))) return 'other' as const;
      return room ? null : 'later' as const;
    };
    if (tell) {
      woken.push(...await (await import('./owner-reask.js')).readMovedOwners(now, nowMs, samePlace, leftAlone, TOLD_PER_PASS));
      // And the followed places of other teams that ask in other words: runStandingEnded tells those.
      await (await import('./standing-reask.js')).readMovedMarks(now, nowMs, samePlace, leftAlone);
    }
    if (now.open.length < 2) return woken;
    const order = standingOrder(now.open);
    const asking = new Set(order.map(placeKey));
    // The place of an open mark that asks under another id by now: still one place (a status place is keyed by its decision).
    const askingAt = new Set(order.map((a) => `${a.node}|${a.threadId}`));
    const stillThere = (s: StandingAsk) => asking.has(s.with) || (!s.ended && askingAt.has(`${s.node}|${s.threadId ?? ''}`));
    // A place already told to give way keeps nothing: no other place is pointed at it.
    const gaveWay = new Set(now.everything.flatMap((t) => (t.standing_asks ?? []).map((m) => m.ask).filter(Boolean)));
    let foundOff = 0;
    // Each pass starts JUDGED_PER_PASS places further down the list: a restart every pass (the pairs
    // read are kept in memory only) still reads every place once in order.length / JUDGED_PER_PASS passes.
    const from = (Math.floor(nowMs / PASS_STEP_MS) * JUDGED_PER_PASS) % order.length;
    const places = [...order.slice(from), ...order.slice(0, from)];
    for (const gives of places) {
      if (woken.length >= TOLD_PER_PASS) break;
      const task = now.byId.get(gives.node);
      if (!task || woken.includes(task.id) || leftAlone(task)) continue;
      const mine = placeKey(gives);
      const kept = task.standing_asks ?? [];
      // Told already, and the place it was pointed at still asks: one pointer a place, never a second one at another place.
      if (kept.some((s) => s.ask === mine && stillThere(s))) continue;
      const fresh = keepersFor(gives, order, now).filter((k) => !gaveWay.has(placeKey(k)) && !kept.some((s) => s.ask === mine && s.with === placeKey(k)));
      if (!fresh.length) continue;
      // Before the model is asked: a task with no session to tell is read again once it has one.
      const target = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []));
      if (!target) continue;
      const found = await sameAmong(gives, fresh, titleOf, nowMs, budget);
      if (!found) continue;
      if (!tell) {
        // Telling is off: the pair is written down once, ids alone, and nothing else happens.
        const pair = pairKey(gives, found.keeps);
        if (!seenOff.has(pair) && seenOff.size < JUDGED_MAX) {
          seenOff.add(pair);
          foundOff += 1;
          log.task.info('standing asks: two places ask him one decision, found and not told (telling is off)', {
            taskId: task.id, threadId: gives.threadId || null, node: found.keeps.node, keeperThread: found.keeps.threadId || null, level: found.level, above: retells(gives, found.keeps),
          });
        }
        continue;
      }
      const mark = markOf(mine, found.keeps, nowMs, await cardIdOf(found.keeps));
      // Recorded first, and sent only once recorded: a failed wake never repeats, and a failed write never sends every pass.
      const recorded = await updateTaskRaw(task.id, (cur) => ({ standing_asks: withMark(cur.standing_asks ?? [], mark) }), { push: false, source: 'standing-asks' }).then(() => true, () => false);
      if (!recorded) continue;
      gaveWay.add(mine);
      const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
      const { sendMessageToSession } = await import('../session-message-queue.js');
      const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
      try {
        await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
          kind: 'trigger',
          attrs: { from: 'Walnut: one decision asked twice', note: 'another place already asks the user this decision' },
          body: standingBody(gives, found.keeps, found.level, titleOf(found.keeps.node)),
        }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id });
        woken.push(task.id);
        // Ids and numbers only, never the words of an ask.
        log.task.info('standing asks: two places ask him one decision, the one that gives way told', {
          taskId: task.id, threadId: gives.threadId || null, node: found.keeps.node, keeperThread: found.keeps.threadId || null, level: found.level, above: retells(gives, found.keeps),
        });
      } catch (err) {
        log.task.warn('standing asks: note not delivered', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    const crossCalls = budget.calls;
    const readable = places.filter((a) => { const t = now.byId.get(a.node); return !!t && !leftAlone(t); });
    const foundSame = await sameTaskPairs(readable, (a) => sameTaskKeepers(a, order, now), titleOf, nowMs, budget);
    if (budget.calls || woken.length || foundOff || foundSame) {
      log.task.info('standing asks: pass', { open: now.open.length, calls: budget.calls, told: woken.length, found: foundOff, tell, sameTask: foundSame, sameTaskCalls: budget.calls - crossCalls });
    }
  } catch (err) {
    log.task.warn('standing asks pass failed', { error: err instanceof Error ? err.message : String(err) });
  }
  return woken;
}

/** The mark's decision said again by `ask`: the key of its whole question, or its words reworded (same-ask.ts, the test for one task's ask over time). */
const sameWords = (m: StandingAsk, ask: string | null | undefined): boolean =>
  !!ask?.trim() && ((!!m.key && m.key === askKey(ask)) || askKey(m.said ?? '') === askKey(ask) || sameAskText(m.said ?? '', ask) || sameAskReworded(m.said ?? '', ask));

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
  /** `pressed`: `chose` is the label of a button of that card, not words he typed. */
  | { how: 'answered'; chose: string; at: string; by?: string; pressed?: true }
  /** He wrote on the card (or, `chat`, in that task's chat) after the mark, with no decision named: his words are there to read, never "no answer". */
  | { how: 'spoke'; at: string; chat?: true }
  | { how: 'changed'; now?: string }
  | { how: 'gone' };
/** No end: it asks him under another id in other words (`more`: what he reads under them), and the pass has not read yet whether that is still the decision (standing-reask.ts). */
export interface Reasked { how: 'reasked'; now: string; id?: string; more?: string }

/**
 * Whether the place a mark follows ended, by what its own record shows, or null: it still asks, the
 * same decision waits on him at another place, or nothing certain is known (see the file's comment).
 * `reasked`: it asks him, in words only a read by meaning can tell.
 * `open`: every decision waiting on him now. Pure.
 */
export function endedHow(m: StandingAsk, place: PlaceNow, open: readonly HisAnswer[]): Ended | Reasked | null {
  if (!m.node || m.ended) return null;
  const here = (a: HisAnswer) => a.node === m.node && (a.threadId || '') === (m.threadId ?? '');
  // The same decision waits on him at another place (the same id on its own node, else the same words
  // anywhere): it is not over, and the mark stays as it is. Only whether one exists is used, never its words.
  const elsewhere = open.some((a) => !here(a) && ((a.node === m.node && !!m.decision && a.statusId === m.decision) || sameWords(m, a.ask)));
  const t = place.task;
  // His answer to that task's own question, recorded since the mark (same-ask.ts): it counts for a
  // card place too, when the question went from the card to the task's status and was answered there.
  const recorded = [...(t?.asks_answered ?? []), ...(t?.ask_answered ? [t.ask_answered] : [])]
    .filter((a) => a.at > m.at && ((!!m.key && a.key === m.key) || sameWords(m, a.ask)))
    .sort((x, y) => (x.at < y.at ? 1 : -1))[0];
  const answered = (): Ended | null => (recorded ? { how: 'answered', chose: recorded.text, at: recorded.at, ...(recorded.by !== 'human' ? { by: recorded.byTitle } : {}) } : null);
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
      const id = msg.answers?.ask_id;
      if (!id || msg.answers!.stale || !decisionReply(msg) || QUESTION_BACK.test(msg.text)) continue;
      if (!m.decision || id.toLowerCase() === m.decision.toLowerCase()) {
        const press = pressedOnThread(card, msg.text, msg.took);
        return { how: 'answered', at: msg.at, ...(press?.picked?.length === 1 && !press.more ? { chose: press.picked[0]!, pressed: true } : { chose: msg.text }) };
      }
    }
    // His words on the card since the mark: whatever ended it, and wherever else it is asked, the
    // follower reads them before anything (its own card may be the other place).
    const ends = (e: Ended): Ended | null => answered() ?? (spoke ? { how: 'spoke', at: spoke } : over(e));
    if (card.movedTo || card.mergedInto) return null;
    // A card that only points at a task's own ask (askOwner) asks him nothing: the decision shows there.
    if (!card.closed && card.askOwner) return ends({ how: 'gone' });
    if (!card.closed && card.state === 'needs') {
      const asked = threadAskText(card)?.trim() || card.title;
      // The same decision by its id, in whatever words; with no id on either side, by the words.
      if ((m.decision && holdsDecisionId(card, m.decision)) || sameWords(m, asked)) return null;
      const id = shownAskId(card);
      if (m.decision && !id) return null;
      if (m.apart) return ends({ how: 'changed', now: asked });
      return answered() ?? (elsewhere && !spoke ? null : { how: 'reasked', now: asked, ...(id ? { id } : {}), ...(card.reply?.trim() ? { more: card.reply } : {}) });
    }
    // Closed, or settled by its task: over. Working: not known yet.
    return card.closed || card.state === 'answered' ? ends({ how: 'gone' }) : null;
  }
  // A task's own question.
  if (!t) return over({ how: 'gone' });
  if (recorded) return answered();
  if (t.phase === 'COMPLETE' || t.status === 'done') return over({ how: 'gone' });
  const r = t.status_report;
  if (r?.state === 'needs' && r.ask?.trim()) {
    if ((m.decision && r.ask_id ? m.decision === r.ask_id : false) || sameWords(m, r.ask)) return null;
    if (m.decision && !r.ask_id) return null;
    if (m.apart) return over({ how: 'changed', now: r.ask });
    return elsewhere ? null : { how: 'reasked', now: r.ask, ...(r.ask_id ? { id: r.ask_id } : {}), ...(r.ask_more?.trim() ? { more: r.ask_more } : {}) };
  }
  // A card took the ask off the report: not known yet. Its session is in a turn: not known yet either,
  // unless he wrote in its chat since the mark (his words are there to read).
  if (askTakenOf(r)) return null;
  if (t.user_status?.state === 'working') return elsewhere ? null : chat();
  return over({ how: 'gone' });
}

/** The note that the place a task left its decision to ended. `tell`: its words now may be told (the privacy rule). `why`: what happened to its card (card-end.ts endWords). Pure. */
export function endedBody(m: StandingAsk, ended: Ended, keeperTitle: string, tell: boolean, why?: string): string {
  // The place's title of now is its words too: told only when they may be.
  const whose = tell ? `${flat(keeperTitle, 40)} (${m.node})` : `the task ${m.node}`;
  const where = m.threadId ? `on the card ${m.threadId} of ${whose}` : `on the Needs you of ${whose}`;
  const read = m.threadId ? `thread_get ${m.threadId}` : `task_get ${m.node}`;
  const first = `At ${m.at.slice(5, 16).replace('T', ' ')} UTC you were told the user is asked ${tell ? `"${flat(m.said ?? '', ASK_MAX)}"` : 'a decision of yours'} ${where}, and to leave that decision to it.`;
  if (ended.how === 'answered') {
    const who = ended.by ? `${flat(ended.by, 40)} answered it there in his place` : 'He answered it there';
    const chose = withoutCredentials(ended.chose).replace(/\s+/g, ' ').trim().slice(0, 80);
    return [
      first,
      tell ? `${who} at ${ended.at.slice(5, 16).replace('T', ' ')} UTC: ${ended.pressed ? pressedThere(chose) : `"${chose}"`}.` : `${who} (${read}).`,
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
  if (ended.how === 'changed' && m.apart === 'unread') {
    return [
      first,
      `That place asks him in other words now, and it could not be read whether that is still the decision you left to it${tell && ended.now ? `: "${withoutCredentials(ended.now).replace(/\s+/g, ' ').trim().slice(0, ASK_MAX)}"` : ''}.`,
      `Read it there (${read}). If it still asks your decision, take your own ask off him and ask that task for his answer (task_send); else ask yours yourself. You are told this once.`,
    ].join('\n');
  }
  return [
    first,
    ended.how === 'changed'
      ? `That place asks him another decision now${tell && ended.now ? `: "${withoutCredentials(ended.now).replace(/\s+/g, ' ').trim().slice(0, ASK_MAX)}"` : ''}. The earlier question is no longer in front of him there, and no answer of his to it is recorded there.`
      : `It no longer waits on him there: ${why ? `that card ${why}` : 'the place was closed or taken back'}, and no answer of his is recorded there (${read} says why${m.threadId ? '' : '; he may have answered in that task\'s chat'}).`,
    'If a card, a status or a reply of yours still tells him to do it, or waits for his answer to it, correct that in this turn: say plainly that it is off.',
    'If your work still needs that decision, ask it yourself: the write check tells you if another place asks it by then.',
  ].join('\n');
}

/**
 * `task` follows the place of `m` no more: it asks the decision itself by now, at another place than
 * the one it was told to give way at (it said how its own differs, or asked again); or its pointer is
 * this very card, whose own note is its one note (card-answered.ts). Its ask that the note was about,
 * still open, is a task that has not acted on the note yet, and one that is before him again since the
 * mark is `apart` waits for its note: both keep following. Pure.
 */
export function followsNothing(task: Task, m: StandingAsk, now: { open: readonly HisAnswer[] }): boolean {
  const pointed = task.status_report?.decision_owner;
  if (m.threadId && pointed?.thread === m.threadId && pointed.taskId === m.node) return true;
  return !m.apart && now.open.some((a) => a.node === task.id && placeKey(a) !== m.ask && sameWords(m, a.ask));
}

/** Ends found while telling is off, logged once per process. */
const endedOff = new Set<string>();
registerMemoryHolder({ name: 'standing-asks.endedOff', budgetBytes: JUDGED_MAX * (JUDGED_KEY_CHARS * 2 + 16), read: () => ({ entries: endedOff.size, chars: endedOff.size * JUDGED_KEY_CHARS }) });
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
    const { openAsksNow } = await import('../ask-repeat.js');
    const now = await openAsksNow(nowMs);
    if (!now) return woken;
    const tell = await standingTellOn();
    const { updateTaskRaw } = await import('../task-manager.js');
    const { getSessionsForTask } = await import('../session-tracker.js');
    const { pickDeliverySession } = await import('../routines/session-target.js');
    const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
    const { personInputAtOf } = await import('../same-ask-tree.js');
    // Through the module, so a read that fails is seen as one (never an empty list).
    const store = await import('../org/threads-store.js');
    const threadsOf = threadsReader((node) => store.readThreads(node));
    const orgOff = !(await isOrgEnabled());
    const quieted = new Set(now.everything.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
    const at = new Date(nowMs).toISOString();
    const samePlace = (k: StandingAsk, m: StandingAsk) => k.node === m.node && (k.threadId ?? '') === (m.threadId ?? '') && !k.ended;
    // One write of the task's marks, read under the row's lock; false: nothing written.
    const write = (taskId: string, change: (kept: StandingAsk[]) => StandingAsk[]) =>
      updateTaskRaw(taskId, (cur) => ({ standing_asks: change([...(cur.standing_asks ?? [])]) }), { push: false, source: 'standing-asks' }).then(() => true, () => false);
    for (const task of now.everything) {
      if (woken.length >= TOLD_PER_PASS) break;
      const kept = task.standing_asks ?? [];
      if (!kept.some((m) => m.node && !m.ended) || task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) continue;
      if (quieted.has(task.id) || (orgOff && isOrgNode(task)) || snoozedUntil(task, now.byId, nowMs)) continue;
      for (const m of kept) {
        if (!m.node || m.ended) continue;
        if (followsNothing(task, m, now)) {
          await write(task.id, (list) => list.map((k) => (samePlace(k, m) ? { ...k, ended: at } : k)));
          continue;
        }
        // A card moved or merged since the mark is followed to where it is now.
        const { mark: there, threads } = await followedPlace(m, threadsOf);
        const node = there.node!;
        const keeper = now.byId.get(node);
        const place: PlaceNow = { task: keeper, ...(threads ? { threads } : {}) };
        // Its own ask, before him again since the mark is `apart`, is not that place's decision waiting elsewhere.
        const open = m.apart ? now.open.filter((a) => a.node !== task.id) : now.open;
        const at0 = endedHow(there, place, open);
        // It asks him in other words: whether that is an end is read first (standing-reask.ts).
        if (at0?.how === 'reasked') continue;
        let ended: Ended | null = at0;
        // Before "no answer of his is there", and for a task's own question its report no longer asks:
        // whether he wrote in that task's chat since (read only then).
        const lookChat = !!keeper && (ended ? ended.how === 'gone' || ended.how === 'changed' : !m.threadId && keeper.status_report?.state !== 'needs');
        if (lookChat) ended = endedHow(there, { ...place, personAt: await personInputAtOf(keeper!) }, open) as Ended | null;
        if (!ended) continue;
        if (!tell) {
          // Telling is off: the end is written down once, ids alone, and the mark stays open.
          const key = `${task.id}|${m.with}`;
          if (!endedOff.has(key) && endedOff.size < JUDGED_MAX) {
            endedOff.add(key);
            log.task.info('standing asks: the place a task left its decision to ended, found and not told (telling is off)', { taskId: task.id, node, keeperThread: there.threadId ?? null, how: ended.how });
          }
          break;
        }
        // A task with no session to tell keeps following: it is told once it has one.
        const target = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []));
        if (!target) break;
        // Every mark on that place is closed with it: one note for a place, however many of the task's asks followed it.
        // Recorded first, and sent only once recorded: a failed wake never repeats, and a failed write never sends every pass.
        const card = threads?.find((x) => x.id === there.threadId);
        const gone = there.threadId && ended.how === 'gone' ? cardEnd(card, keeper, false) : null;
        const words = privacyAllows(task, { tasks: [...new Set([m.node, node, ...(card?.tasks ?? [])])] }, now.byId, now.projects);
        // How it ended stays on the mark when his words are there: the task asking it again is refused once (endedMarkFor).
        const how = ended.how === 'answered' || ended.how === 'spoke'
          ? { how: ended.how, ...(ended.how === 'answered' && words ? { chose: flat(ended.chose, 80) } : {}), ...(words ? {} : { quiet: true as const }) }
          : {};
        if (!(await write(task.id, (list) => list.map((k) => (samePlace(k, m) ? { ...k, ended: at, ...how } : k))))) break;
        const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
        const { sendMessageToSession } = await import('../session-message-queue.js');
        const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
        try {
          await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
            kind: 'trigger',
            attrs: { from: 'Walnut: the ask you left a decision to has ended', note: ended.how === 'answered' ? 'it was answered there' : ended.how === 'spoke' ? 'he wrote there' : ended.how === 'changed' && m.apart === 'unread' ? 'it asks the user in other words now' : 'it no longer asks the user that' },
            body: endedBody(there, ended, keeper?.title ?? node, words, gone ? endWords(gone) : undefined),
          }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id });
          woken.push(task.id);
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

/** How long an ended mark holds a repeat of its decision back: as long as an answer of his (same-ask.ts ASK_ANSWER_HOLD_MS). */
const ENDED_HOLD_MS = 7 * 24 * 60 * 60_000;

/**
 * The mark of `task` whose place ended with words of his (his choice, or words to read), for a write
 * that asks that decision again: the write is refused once and told where to read (ask-repeat.ts
 * refuseRepeat), since no record anywhere else holds what he typed in a chat. Pure.
 */
export function endedMarkFor(task: Pick<Task, 'standing_asks'>, texts: readonly string[], nowMs = Date.now()): StandingAsk | undefined {
  return (task.standing_asks ?? []).find((m) => !!m.ended && !!m.how && !m.again && nowMs - Date.parse(m.ended) <= ENDED_HOLD_MS && texts.some((x) => sameWords(m, x)));
}

/** The line a write that repeats an ended mark's decision is refused with. `title`: the place's task, told only when its words may be. Pure. */
export function endedMarkLine(m: StandingAsk, title: string): string {
  const whose = m.quiet ? `the task ${m.node}` : `${flat(title, 40)} (${m.node})`;
  const where = m.threadId ? `on the card ${m.threadId} of ${whose}` : `in the task ${whose}`;
  const read = m.threadId ? `thread_get ${m.threadId}` : `task_history ${m.node}`;
  if (m.how === 'answered') {
    return `You left this decision to the ask ${where}, and the user answered it there${m.chose ? `: he chose "${m.chose}"` : ` (${read})`}. `
      + 'If yours is that decision, do not ask it again: act on his choice, only for what that place asked.';
  }
  return `You left this decision to the ask ${where}, and the user wrote there after that. Read what he wrote first (${read}): if it answers your question, do not ask it again.`;
}

/** The task asked its ended mark's decision again and was refused: the same write goes through next time. Never throws. */
export async function markAskedAgain(taskId: string, mark: StandingAsk, nowMs = Date.now()): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const at = new Date(nowMs).toISOString();
  await updateTaskRaw(taskId, (cur) => ({
    standing_asks: (cur.standing_asks ?? []).map((k) => (k.with === mark.with && k.ended === mark.ended && !k.again ? { ...k, again: at } : k)),
  }), { push: false, source: 'standing-asks' }).catch(() => {});
}
