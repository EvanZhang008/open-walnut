/**
 * A decision letter waits on the user as a thread of the task that sent it (experiment
 * `letters_as_threads`). One question shows in one place: the same letter in the inbox and atop the
 * task's chat, but missing from its Threads, reads as separate items.
 *
 * Every decision letter still waiting on the user (awaitsUserDecision) from a task that keeps Threads
 * (keepsThreads, the same rule routine updates follow: letter-to-thread.ts filesUpdatesAsThreads)
 * has one needs thread on that task, keyed by the letter (letter-thread-model.ts letterThreadId):
 * its question, its options and a link to the letter. That thread is the one place it shows: the
 * Action needed items and the counts leave the letter out while the thread holds it
 * (heldLetterIds, read by user-status-sync.ts), and its card answers through the letter's own
 * answer route, so the asker hears exactly what a letter answer tells it today.
 *
 * One function (syncLetterThread) makes a letter's thread match the letter, run on every letter
 * event (sent, answered, read, archived, settled), at boot and when the experiment is switched (the
 * migration of letters already sent: syncAllLetterThreads). It only opens or settles threads,
 * never touches a letter, and never makes two: the thread id is the letter's. When the letter no
 * longer waits on the user its thread says how it ended (answered by the user: closed as known;
 * answered for the user: answered, news; settled or archived: dropped). The experiment going off closes the open ones
 * (marked `off`); coming back on opens them again. Leader only: a replica keeps no Threads.
 */
import path from 'node:path';
import { IMAGES_DIR } from '../../constants.js';
import { settleHeldInWords, type HisHeldWords } from '../org/held-his-words.js';
import { credentialFreeText } from '../credential-text.js';
import { log } from '../../logging/index.js';
import { withReadScope } from '../read-scope.js';
import { experimentCache } from '../experimental-cache.js';
import type { Task } from '../types.js';
import { holdsLetter, letterThreadId, liveLetter, openLetterThread, settleLetterThread, type LetterOutcome } from '../org/letter-thread-model.js';
import { heldAside } from '../org/held-thread-model.js';
import { DECISION_ACK_OUTCOME, isDecisionAck } from '../org/decision-ack.js';
import { forgetHeld, heldHolders, heldSeen, noteHeld, noteHolder, startHeldThreads, writeHeldThread } from '../org/held-threads.js';
import { awaitsUserDecision, TAKEN_BACK, userAnsweredInThread } from './open-decision.js';
import { LETTER_TYPE_ROUTES, filesUpdatesAsThreads } from './letter-to-thread.js';
import { isSeenSignInCard, syncSignInCard } from './sign-in-card.js';
import { decisionCardLabel } from './walnut-letters/decision-card-words.js';
import { walnutLetterLanguage } from './walnut-letters/languages.js';
import type { LetterRecord, LetterType } from './types.js';

const flag = experimentCache('letters_as_threads');
/** The ids of letters' threads seen here: a change of one of them may change which letters count. */
const letterThreads = new Set<string>();
/** Whether a thread change may move which letters count (an unknown thread id: no). */
export function isLetterThread(threadId: string): boolean { return letterThreads.has(threadId); }
/** The tasks whose threads held a letter at the last count: a change of one (its Threads turned off, completed) may show the letter again. */
let holderTasks = new Set<string>();
export function holdsLettersNow(taskId: string): boolean { return holderTasks.has(taskId); }
/** The experiment as last read. */
export const lettersAsThreadsNow = flag.now;
/** The experiment, read from the config now (a status pass right after Settings changed it agrees). */
export const lettersAsThreadsOn = flag.on;

/** Why this letter never waits on a thread, whoever sent it; null when it may. Pure. */
export function letterThreadSkip(l: Pick<LetterRecord, 'type' | 'sender' | 'items' | 'credentialAsk' | 'actions'>): string | null {
  if (LETTER_TYPE_ROUTES[l.type as LetterType]?.lettersAsThreads.to !== 'needs_thread') return 'type';
  if (!l.sender?.taskId) return 'no_task';
  // A plugin's approval of a step outside Walnut, a sign-in ask, mail items: only their own pick settles them.
  if (l.sender.pluginId || l.sender.sessionId === 'external') return 'plugin';
  if (l.items?.length) return 'items';
  if (l.credentialAsk) return 'credential';
  if (!l.actions?.length) return 'no_options';
  return null;
}

// A code or a password never reaches the thread's outcome line (credential-text.ts).
const clip = (s: string, max: number) => { const t = credentialFreeText(s).replace(/\s+/g, ' ').trim(); return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`; };

/** The words he wrote back with, pressing no button: his message on the letter's thread (org/held-his-words.ts). Pure. */
export function letterHisWords(l: Pick<LetterRecord, 'id' | 'subject' | 'answered' | 'thread'>): HisHeldWords | undefined {
  const last = l.answered ? undefined : [...l.thread].reverse().find((t) => t.from === 'human');
  if (!last || last.by?.sessionId || (!last.text.trim() && !last.images?.length) || isDecisionAck(last.text)) return undefined;
  return { text: last.text, at: new Date(last.at).toISOString(), letter: l.id, about: l.subject, ...(last.images?.length ? { images: last.images.map((n) => path.join(IMAGES_DIR, n)) } : {}), ...(last.box ? { box: last.box } : {}), ...(last.drewTo ? { drewTo: last.drewTo } : {}) };
}

/** How the letter ended, as its thread says it; null while it still waits on him. Pure. */
export function letterOutcome(l: LetterRecord, withdrawnId: string): LetterOutcome | null {
  const a = l.answered;
  if (a) {
    if (a.actionId === withdrawnId) return { kind: 'moot', words: `Withdrawn by the task that asked: ${clip(a.freeText?.trim() || 'nothing to decide.', 300)}`, ...(a.freeText?.trim() ? { why: clip(a.freeText, 300) } : {}) };
    const said = `${a.label}${a.freeText?.trim() ? ` (${clip(a.freeText, 300)})` : ''}`;
    return a.by?.sessionId
      ? { kind: 'for_him', words: `Answered for you by ${a.by.name || 'another task'}: ${said}` }
      : { kind: 'his', words: `You answered: ${said}`, pick: { id: a.actionId, label: a.label }, ...(a.drewTo ? { drewTo: a.drewTo } : {}) };
  }
  if (userAnsweredInThread(l)) {
    const last = [...l.thread].reverse().find((t) => t.from === 'human');
    const words = `“${clip(last?.text || 'a picture', 300)}”`;
    if (!last?.by?.sessionId && isDecisionAck(last?.text)) return { kind: 'his', ack: true, words: DECISION_ACK_OUTCOME };
    return last?.by?.sessionId
      ? { kind: 'for_him', words: `Answered for you by ${last.by.name || 'another task'}: ${words}` }
      : { kind: 'his', words: `You wrote back: ${words}`, ...(last?.drewTo ? { drewTo: last.drewTo } : {}) };
  }
  if (l.settled) return { kind: 'moot', words: `Settled: ${clip(l.settled.reason, 300)}`, ...(l.settled.reason.trim() ? { why: clip(l.settled.reason, 300) } : {}) };
  if (l.archived) return { kind: 'moot', words: 'Archived in the inbox: nothing to decide here.', byHim: !l.archivedReason };
  return null;
}

/**
 * The task whose Threads this decision letter waits on, or null when it stays a letter only: a
 * letter that never does (letterThreadSkip), or a sender that keeps no Threads, files no updates
 * there or completed. `tasks`: the task list when the caller read it already.
 */
export async function letterThreadTask(l: LetterRecord, tasks?: readonly Task[]): Promise<Task | null> {
  const taskId = l.sender?.taskId;
  if (!taskId || letterThreadSkip(l)) return null;
  const task = tasks ? tasks.find((t) => t.id === taskId) : (await (await import('../task-manager.js')).listTasksByIds([taskId]).catch(() => []))[0];
  const { keepsThreads } = await import('../org/keeps-threads.js');
  const { isTriageLetterSender } = await import('./letter-origin.js');
  if (!task || task.phase === 'COMPLETE' || !filesUpdatesAsThreads(task, isTriageLetterSender(l.sender), keepsThreads)) return null;
  return task;
}

type Done = 'opened' | 'reopened' | 'settled' | 'off' | null;

/**
 * Make the letter's thread match the letter (see the header). `tasks`: the task list when the
 * caller read it already (the migration reads it once). Never throws for one letter's failure.
 */
export async function syncLetterThread(l: LetterRecord, tasks?: readonly Task[]): Promise<Done> {
  const taskId = l.sender?.taskId;
  if (!taskId || l.type !== 'action_required') return null;
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  const { oneSendPerNode } = await import('./away-thread.js');
  // One write at a time per task, shared with the updates it files (letter-to-thread.ts).
  return oneSendPerNode(taskId, () => syncNow(l, taskId, tasks)).catch((err: unknown) => {
    log.notif.warn('letter threads: a letter\'s thread not synced', { letterId: l.id, taskId, error: err instanceof Error ? err.message : String(err) });
    return null;
  });
}

async function syncNow(seen: LetterRecord, taskId: string, tasks?: readonly Task[]): Promise<Done> {
  const store = await import('../org/threads-store.js');
  const id = letterThreadId(seen.id);
  letterThreads.add(id);
  const holder = await store.threadHolder(taskId, id).catch(() => null);
  // The letter as it is now, read in this task's turn: a snapshot taken before an answer that
  // landed meanwhile must not open a thread for a letter already answered.
  const l = await (await import('./store.js')).getLetter(seen.id, { deferBodies: true }).catch(() => seen);
  if (!l) return holder && liveLetter(holder.thread) && (await settleGone(holder.node, id)) ? 'settled' : null;
  const waits = awaitsUserDecision(l);
  const at = new Date().toISOString();
  const aside = !!holder && heldAside(holder.thread, 'letter');
  const on = flag.now();
  // A thread that holds it, closed or not (one written before the ledger was): never a second one after it is deleted.
  if (waits && holder) await noteHolder(holder.thread);
  // He took back the answer that ended it: it asks him again, wherever it stands.
  const back = !!holder && !!holder.thread.letter?.done && l.thread.some((t) => t.delivery?.reason === TAKEN_BACK);
  if (waits && on && (!holder || aside || back)) {
    const asker = await letterThreadTask(l, tasks);
    if (!asker) return null;
    // It had a thread here that was deleted a week after it closed (held-threads.ts): never a second one.
    if (!holder && (await heldSeen(id)) === 'open') return null;
    const { letterItem, letterBodyWords } = await import('../action-needed-facts.js');
    const item = letterItem(l);
    // The letter's own words, whole (review P7), else its preview's: never the kind's reason alone.
    const full = await (await import('./store.js')).getLetter(l.id).catch(() => null);
    const body = full?.body && !full.bodyMissing ? letterBodyWords(full.body, full.bodyFormat) : '';
    const detail = body || item.detail;
    const options = (l.actions ?? []).map((a) => ({ id: a.id, label: a.label, ...(a.description ? { description: a.description } : {}), ...(a.recommended ? { recommended: true as const } : {}) }));
    const input = {
      label: decisionCardLabel(await walnutLetterLanguage().catch(() => 'en' as const), { options }, asker.title),
      letter: {
        id: l.id, task: taskId, subject: item.summary, ...(detail ? { detail } : {}), preview: detail ?? l.textPreview, createdAt: l.createdAt,
        options,
      },
      by: `task:${taskId}` as const, at,
    };
    const node = holder?.node ?? taskId;
    const changed = await writeHeldThread(node, id, (cur) => openLetterThread(cur, input, back), back);
    if (changed) {
      await noteHeld(id, 'letter', l.id, 'open');
      log.notif.info('letter threads: a decision letter waits on its thread', { letterId: l.id, taskId: node, threadId: id, how: changed });
    }
    return changed;
  }
  // Ended: no record of its thread is needed any more.
  if (!waits) await forgetHeld((e) => e.id === id);
  if (!holder || !liveLetter(holder.thread)) return null;
  const { WITHDRAWN_ACTION_ID } = await import('./store.js');
  const outcome: LetterOutcome | null = waits ? (on ? null : { kind: 'off' }) : letterOutcome(l, WITHDRAWN_ACTION_ID);
  if (!outcome) return null;
  // On another task's card now, his words go on with the letter's own session (thread-capture.ts): it only ends there.
  const done = await writeHeldThread(holder.node, id, (cur) => {
    const r = settleHeldInWords(cur, id, 'letter', outcome, holder.node === taskId ? letterHisWords(l) : undefined, at);
    return r && { file: r.file, changed: 'settled' as const };
  });
  if (!done) return null;
  if (outcome.kind === 'off') await noteHeld(id, 'letter', l.id, 'off');
  log.notif.info('letter threads: a letter\'s thread settled with it', { letterId: l.id, taskId: holder.node, threadId: id, outcome: outcome.kind });
  return outcome.kind === 'off' ? 'off' : 'settled';
}

/**
 * Every letter's thread made to match (the migration; run at boot, on or off, and on every
 * switch of it). On: each decision letter in the inbox, then each thread still holding a letter
 * that left the inbox since, closed ones included (the ledger records each). Off: only the threads
 * still holding a live letter, to set them aside. Idempotent: run twice, the second run changes
 * nothing.
 */
export function syncAllLetterThreads(): Promise<{ opened: number; settled: number }> {
  // One read (core/read-scope.ts): every node's file stat'd once, all at once.
  return withReadScope(syncAllNow);
}

async function syncAllNow(): Promise<{ opened: number; settled: number }> {
  const out = { opened: 0, settled: 0 };
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return out;
  const started = new Date().toISOString();
  const on = await flag.on();
  const inbox = await import('./store.js');
  const tasks = await (await import('../task-manager.js')).listTasks();
  const count = (d: Done) => { if (d === 'opened' || d === 'reopened') out.opened++; else if (d) out.settled++; };
  const seen = new Set<string>();
  if (on) {
    const open = (await inbox.listLetters({ archived: false })).letters.filter((l) => l.type === 'action_required' && l.sender?.taskId);
    for (const l of open) { seen.add(l.id); count(await syncLetterThread(l, tasks)); }
  }
  const store = await import('../org/threads-store.js');
  const nodes = await store.threadTaskIds();
  await store.prefetchThreadReads(nodes);
  for (const node of nodes) {
    for (const t of (await store.readThreads(node)).threads) {
      if (!t.letter || t.movedTo || seen.has(t.letter.id) || (on ? t.letter.done : !liveLetter(t))) continue;
      seen.add(t.letter.id);
      const l = await inbox.getLetter(t.letter.id, { deferBodies: true }).catch(() => null);
      if (l) count(await syncLetterThread(l, tasks));
      else if (await settleGone(node, t.id)) out.settled++;
    }
  }
  // A letter that left the inbox since needs no record of its thread. Off, the sweep saw only some
  // letters, so it forgets none; an entry written since the sweep began is a letter it never saw.
  if (on) await forgetHeld((e) => e.kind === 'letter' && !seen.has(e.key) && e.at < started);
  if (out.opened || out.settled) log.notif.info('letter threads: synced', out);
  return out;
}

/** The letter is gone from the store (deleted by hand): its thread has nothing left to answer. */
async function settleGone(node: string, threadId: string): Promise<boolean> {
  return !!(await writeHeldThread(node, threadId, (cur) => {
    const r = settleLetterThread(cur, threadId, { kind: 'moot', words: 'Its letter is no longer in the inbox: nothing to decide here.' }, new Date().toISOString());
    return r && { file: r.file, changed: 'settled' as const };
  }));
}

/** Which thread holds each of `letters` now (org/held-threads.ts heldHolders). Undefined while the experiment is off. */
export async function lettersOnCards(letters: ReadonlyArray<{ id: string; taskId: string }>): Promise<Awaited<ReturnType<typeof heldHolders>> | undefined> {
  if (!letters.length || !(await lettersAsThreadsOn())) return undefined;
  const items = letters.map((l) => ({ key: l.id, node: l.taskId, threadId: letterThreadId(l.id) }));
  return heldHolders(items, (t) => holdsLetter(t) && items.some((i) => i.key === t.letter!.id && i.threadId === t.id));
}

/**
 * The letters among `letters` a thread holds now (open, in needs, on a task still open, since a
 * completed task's threads are not counted): the status pass leaves them out of the Action needed
 * items and the Needs you it derives, since the thread counts them. Empty while the experiment is
 * off. A store Walnut cannot read holds none: a miss shows a letter twice, never hides one.
 */
export async function heldLetterIds(letters: readonly Pick<LetterRecord, 'id' | 'sender'>[]): Promise<Set<string>> {
  const held = new Set<string>();
  try {
    const on = await lettersOnCards(letters.flatMap((l) => (l.sender?.taskId ? [{ id: l.id, taskId: l.sender.taskId }] : [])));
    if (!on) return held;
    const { holders, counted } = on;
    for (const letterId of holders.keys()) letterThreads.add(letterThreadId(letterId));
    holderTasks = new Set(holders.values());
    // Counted only where its node's threads are counted (user-status-sync.ts readNodeThreads):
    // a task that stopped keeping Threads, or completed, shows the letter again.
    for (const letterId of counted) held.add(letterId);
  } catch { held.clear(); }
  return held;
}

const LETTER_EVENTS = ['human-inbox:letter', 'human-inbox:answered', 'human-inbox:state'];

const THREADS_CHANGED = 'org-threads:changed';

/** Follow the letters and the experiment switch (server boot, leader only; held-threads.ts startHeldThreads). */
export function startLetterThreads(opts: { firstMs?: number } = {}): { stop: () => void } {
  return startHeldThreads({
    name: 'letter-threads', flag, events: [...LETTER_EVENTS, THREADS_CHANGED],
    // The sign-ins he owes have one card of their own (sign-in-card.ts), kept by the same events.
    syncAll: async () => { await syncAllLetterThreads(); await syncSignInCard(); },
    ...(opts.firstMs !== undefined ? { firstMs: opts.firstMs } : {}),
    onEvent: (event, on) => {
      if (!on) return;
      // He closed the sign-in card, or it moved: its letters follow now, not at the next letter.
      if (event.name === THREADS_CHANGED) {
        if (isSeenSignInCard((event.data as { threadId?: string } | undefined)?.threadId)) void syncSignInCard();
        return;
      }
      const letterId = (event.data as { letterId?: unknown } | undefined)?.letterId;
      if (typeof letterId !== 'string') return;
      void syncSignInCard();
      void import('./store.js').then(({ getLetter }) => getLetter(letterId, { deferBodies: true }))
        .then((l) => (l ? syncLetterThread(l) : null))
        .catch(() => {});
    },
  });
}
