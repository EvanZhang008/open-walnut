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
 */
import { withoutCredentials } from '../credential-text.js';
import { log } from '../../logging/index.js';
import { snoozedUntil } from '../snooze.js';
import { registerMemoryHolder } from '../observability/memory-ledger.js';
import { experimentCache } from '../experimental-cache.js';
import { meaningCandidates, repeatLevel, type HisAnswer, type RepeatLevel } from '../ask-repeat.js';
import { keepersFor, placeKey, retells, standingOrder } from '../ask-standing.js';
import type { TreeAsk } from '../same-ask.js';

export interface StandingAsk {
  /** The task's own ask the note was about (ask-standing.ts placeKey). */
  ask: string;
  /** The place that keeps the decision. */
  with: string;
  at: string;
}

/** At most this many model calls a pass: the rest wait for the next one. */
export const JUDGED_PER_PASS = 4;
/** At most this many tasks are told a pass: a wrong matcher never wakes a crowd at once. */
export const TOLD_PER_PASS = 3;
/** The pass's clock step (needs-recheck.ts scans every 10 minutes): each step starts one place further down. */
const PASS_STEP_MS = 10 * 60_000;
/** How many told pairs a task keeps. */
const KEPT_MAX = 30;
const ASK_MAX = 200;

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
/** Pairs found while telling is off, logged once per process. */
const seenOff = new Set<string>();
registerMemoryHolder({ name: 'standing-asks.seenOff', budgetBytes: JUDGED_MAX * (JUDGED_KEY_CHARS * 2 + 16), read: () => ({ entries: seenOff.size, chars: seenOff.size * JUDGED_KEY_CHARS }) });
/** Tests: forget what the model read and what was logged. */
export function __resetStandingAsks(): void { judged.clear(); seenOff.clear(); }

const tellFlag = experimentCache('asks_standing_tell');
/** Whether a pair found is told (the experiment), read from the config now. */
export const standingTellOn = tellFlag.on;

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
    : 'report your status without the ask';
  return [
    `You ask the user ${mine}: "${flat(gives.ask, ASK_MAX)}".`,
    // Another team's words quoted here: never a code or a password (credential-text.ts).
    `${sure ? 'The same decision' : 'What looks like the same decision'} waits on him ${theirs} since ${keeps.at.slice(5, 16).replace('T', ' ')} UTC: "${withoutCredentials(keeps.ask).replace(/\s+/g, ' ').trim().slice(0, ASK_MAX)}".`,
    `${retells(gives, keeps) ? 'Your card lists that task, which does the work, so its ask is the one he answers.' : keeps.at <= gives.at ? 'That place asked first, so it keeps the ask.' : 'Your card lists a task that asks him something of its own, so the other place keeps the ask.'} Both are open asks of him now.`,
    `${sure ? '' : `Read that ${keeps.threadId ? `card first (thread_get ${keeps.threadId})` : `task first (task_get ${keeps.node})`}. `}If yours is that decision, take yours off him in this turn: ${off}. Send that task what yours says that its ask lacks, ask it to put that ${keeps.threadId ? 'on its card' : 'in its ask'}, and ask it for his answer (task_send: it owes you a reply once he answers).`,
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
): Promise<{ keeps: HisAnswer; level: RepeatLevel } | null> {
  // By the words: the same words before alike ones, then the first in the order (the place the others give way to too).
  // A card known only by its title is the model's to read (ask-open.ts openWordsCount).
  let byWords: { keeps: HisAnswer; level: RepeatLevel } | null = null;
  for (const k of gives.byTitle ? [] : fresh) {
    const level = repeatLevel({ text: gives.ask }, k);
    if (level && (!byWords || (level === 'words' && byWords.level !== 'words'))) byWords = { keeps: k, level };
  }
  if (byWords) return byWords;
  const pair = (k: HisAnswer) => `${placeKey(gives)}|${placeKey(k)}`;
  const unread = fresh.filter((k) => !judged.has(pair(k)));
  if (!unread.length || budget.calls >= JUDGED_PER_PASS) return null;
  const { sameAskByMeaningJudged, MEANING_LIST_MAX } = await import('../same-ask-meaning.js');
  const words = gives.threadId && !gives.byTitle ? `${gives.title}\n${gives.ask}` : gives.ask;
  // Those that share a word with it, at most MEANING_LIST_MAX a call: the rest are listed by a later pass, once these were judged.
  const listed = meaningCandidates([{ text: words }], unread, MEANING_LIST_MAX, nowMs, true);
  if (!listed.length) return null;
  const list: TreeAsk[] = listed.map((a) => ({
    taskId: a.node, title: titleOf(a.node), ask: a.ask, ...(a.threadId ? { where: 'thread' as const, threadId: a.threadId, threadTitle: a.title } : { where: 'status' as const }), at: a.at, relation: 'elsewhere',
  }));
  // Counted before it is asked: a model that answers nothing still spends the pass's calls.
  budget.calls += 1;
  const read = await sameAskByMeaningJudged(gives.node, words, list);
  if (!read.judged) return null;
  for (const k of listed) markJudged(pair(k), nowMs);
  const keeps = read.hit && listed.find((a) => a.node === read.hit!.taskId && (a.threadId || undefined) === read.hit!.threadId);
  return keeps ? { keeps, level: 'meaning' } : null;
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
    if (!now || now.open.length < 2) return woken;
    const { updateTaskRaw } = await import('../task-manager.js');
    const { getSessionsForTask } = await import('../session-tracker.js');
    const { pickDeliverySession } = await import('../routines/session-target.js');
    // The org is off (org/org-enabled.ts): Main and the VPs are not woken, and their note would be refused.
    const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
    const orgOff = !(await isOrgEnabled());
    const quieted = new Set(now.everything.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
    const titleOf = (id: string) => now.byId.get(id)?.title ?? id;
    const order = standingOrder(now.open);
    const asking = new Set(order.map(placeKey));
    // A place already told to give way keeps nothing: no other place is pointed at it.
    const gaveWay = new Set(now.everything.flatMap((t) => (t.standing_asks ?? []).map((m) => m.ask).filter(Boolean)));
    const budget = { calls: 0 };
    const tell = await standingTellOn();
    let foundOff = 0;
    // Each pass starts further down the list, so a restart every few passes still reaches its end.
    const from = Math.floor(nowMs / PASS_STEP_MS) % order.length;
    for (const gives of [...order.slice(from), ...order.slice(0, from)]) {
      if (woken.length >= TOLD_PER_PASS) break;
      const task = now.byId.get(gives.node);
      if (!task || woken.includes(task.id) || task.plugin_only || quieted.has(task.id) || (orgOff && isOrgNode(task))) continue;
      // A snoozed task is not reminded before its date (snooze.ts), like the re-checks on this clock.
      if (snoozedUntil(task, now.byId, nowMs)) continue;
      const mine = placeKey(gives);
      const kept = task.standing_asks ?? [];
      // Told already, and the place it was pointed at still asks: one pointer a place, never a second one at another place.
      if (kept.some((s) => s.ask === mine && asking.has(s.with))) continue;
      const fresh = keepersFor(gives, order, now).filter((k) => !gaveWay.has(placeKey(k)) && !kept.some((s) => s.ask === mine && s.with === placeKey(k)));
      if (!fresh.length) continue;
      // Before the model is asked: a task with no session to tell is read again once it has one.
      const target = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []));
      if (!target) continue;
      const found = await sameAmong(gives, fresh, titleOf, nowMs, budget);
      if (!found) continue;
      if (!tell) {
        // Telling is off: the pair is written down once, ids alone, and nothing else happens.
        const pair = `${mine}|${placeKey(found.keeps)}`;
        if (!seenOff.has(pair) && seenOff.size < JUDGED_MAX) {
          seenOff.add(pair);
          foundOff += 1;
          log.task.info('standing asks: two places ask him one decision, found and not told (telling is off)', {
            taskId: task.id, threadId: gives.threadId || null, node: found.keeps.node, keeperThread: found.keeps.threadId || null, level: found.level, above: retells(gives, found.keeps),
          });
        }
        continue;
      }
      const next: StandingAsk[] = [...kept, { ask: mine, with: placeKey(found.keeps), at: new Date(nowMs).toISOString() }].slice(-KEPT_MAX);
      // Recorded first, and sent only once recorded: a failed wake never repeats, and a failed write never sends every pass.
      const recorded = await updateTaskRaw(task.id, { standing_asks: next }, { push: false, source: 'standing-asks' }).then(() => true, () => false);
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
    if (budget.calls || woken.length || foundOff) log.task.info('standing asks: pass', { open: now.open.length, calls: budget.calls, told: woken.length, found: foundOff, tell });
  } catch (err) {
    log.task.warn('standing asks pass failed', { error: err instanceof Error ? err.message : String(err) });
  }
  return woken;
}
