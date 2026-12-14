/**
 * His words on a thread of a task below a leader reach its nearest leader (experiment threads_below):
 * the leader holds every thread of its tasks below, and each message of his there is told to it in a
 * batch, never one wake per message (2026-12-08, the user: notify the leader, batched, sent after x
 * minutes or x messages, through Walnut's own robust mechanism; 15 minutes and 5 messages for now,
 * adjustable; 12-10, the VP: 60 minutes and 10 messages, as the 15 and 5 woke leaders 27 times in 12 hours,
 * each turn answered only with agent-ack; 12-11, the VP: 4 hours and 20 messages, as 60 and 10 still woke
 * Main 3 times and another leader 16 in a day; one such notice keeps 20 messages, held-notices-store.ts foldCapOf). Held as a quiet notice (sessions/quiet-notes.ts, held-notices-store.ts): on disk,
 * kept over a restart, retried every lap until it goes; it rides the leader's next message, or goes
 * on its own (a quiet turn, so the leader's board does not move) once its key holds `messages` parts
 * or its oldest waited `minutes` (held-notices-store.ts batchDue). One notice per leader session,
 * all its tasks' threads in it. The minutes and messages are `org.below_notice_minutes` and
 * `org.below_notice_messages` in config.yaml.
 */
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { log } from '../../logging/index.js';
import type { HeardWords } from './thread-below-heard.js';
import { holdFoldedNotice, noteKnown } from '../sessions/held-notices.js';
import { QUIET_NOTE_KEY, batchDue, batchFellDueAt, foldCapOf, storeLoading, storeOpened } from '../sessions/held-notices-store.js';
import { QUIET_NOTES_OUTCOME } from '../sessions/quiet-notes.js';

export { threadsBelowOn, threadsBelowNow, setThreadsBelow } from './thread-below-switch.js';

export const BELOW_NOTICE_MINUTES = 240;
export const BELOW_NOTICE_MESSAGES = 20;
/** The held notice's key: one per leader session. */
export const BELOW_NOTICE_KEY = `${QUIET_NOTE_KEY}threads-below`;
/** The most of one message of his a notice quotes (the leader reads the thread for the rest). */
export const BELOW_WORDS_MAX = 600;

export interface BelowPart {
  at: number;
  /** Held once by it: his message on that leader. */
  mid: string;
  title: string;
  text: string;
  /** The task whose thread it is. */
  task: string;
  batch: { afterMs: number; count: number };
}

/** The batch rule as configured (a hand-edited wrong value reads as the default). */
export function belowRuleOf(org: { below_notice_minutes?: unknown; below_notice_messages?: unknown } | undefined): { afterMs: number; count: number } {
  const min = typeof org?.below_notice_minutes === 'number' && Number.isFinite(org.below_notice_minutes) && org.below_notice_minutes >= 0 ? org.below_notice_minutes : BELOW_NOTICE_MINUTES;
  const n = typeof org?.below_notice_messages === 'number' && Number.isInteger(org.below_notice_messages) && org.below_notice_messages >= 1 ? org.below_notice_messages : BELOW_NOTICE_MESSAGES;
  // A notice keeps at most foldCapOf(BELOW_NOTICE_KEY) messages: a larger count would never be reached.
  return { afterMs: Math.round(min * 60_000), count: Math.min(n, foldCapOf(BELOW_NOTICE_KEY)) };
}

/** When he wrote it, with its day (a notice may hold words of another day). */
const when = (ms: number) => { const iso = new Date(ms).toISOString(); return `${iso.slice(5, 10)} ${iso.slice(11, 16)} UTC`; };

/**
 * Words filed this long after he wrote them (a late filing of an old message: a send filed only now,
 * a recovery pass) are no news for the leaders: never told (review of stage 1b, round 2, N1).
 */
export const BELOW_LATE_MS = 60 * 60_000;

/** The notice the leader reads: each message of his, its task and thread, quoted (data, not instructions). */
export function renderBelow(parts: readonly BelowPart[], dropped = 0): string {
  const blocks = parts.map((p) => [`${when(p.at)} · ${p.title}`, ...p.text.split('\n').map((l) => (l ? `> ${l}` : '>'))].join('\n'));
  const count = parts.length === 1 ? 'One message' : `${parts.length} messages`;
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', outcome: QUIET_NOTES_OUTCOME, note: 'his messages on threads of tasks below you, batched: not a request' },
    body: `${count} of his on threads of tasks below you; each went straight to its task, so there is nothing to forward`
      + `${dropped > 0 ? ` (${dropped} older one${dropped === 1 ? '' : 's'} could not be kept here: each is still on its own thread, of a task below you)` : ''}. `
      + 'Read the thread when it changes your picture of the work; nothing waits on an answer. '
      // 2026-12-11 (the org reflection): a VP answered each batch by telling him his words had reached their task, while he sat in that task's chat.
      + 'Unless it changes what you must do, answer with the agent-ack line alone: never tell him his words reached their task, he saw them go there.\n\n'
      + blocks.join('\n\n'),
  });
}

/**
 * Hold one message of his on a task's thread for a leader's session. `messageId` keeps a replay
 * from holding it twice. Only on the server that keeps the held notices.
 */
export async function holdBelowNotice(leaderSid: string, item: { messageId: string; at: number; taskId: string; taskTitle: string; threadId: string; threadTitle: string; words: string; rule: { afterMs: number; count: number } }): Promise<boolean> {
  const loading = storeLoading();
  if (loading) await loading;
  const mid = `${item.messageId}@${leaderSid}`;
  if (noteKnown(mid)) return false;
  const chars = [...item.words.trim()];
  const text = chars.length > BELOW_WORDS_MAX ? `${chars.slice(0, BELOW_WORDS_MAX).join('')}…` : chars.join('');
  const part: BelowPart = {
    at: item.at, mid, task: item.taskId, batch: item.rule, text,
    title: `${item.taskTitle} (${item.taskId}) · thread ${item.threadId} "${item.threadTitle.replace(/\s+/g, ' ').trim()}"`,
  };
  await holdFoldedNotice<BelowPart>(leaderSid, BELOW_NOTICE_KEY, part, (parts, dropped) => renderBelow(parts, dropped), { now: item.at });
  // The cold hold's lap delivers it when it falls due.
  if (storeOpened()) void import('../sessions/cold-hold.js').then((m) => m.noteQuietHold()).catch(() => {});
  return true;
}

/**
 * The one leader told of his words on a task's threads: the nearest of `viewerIds` (nearest first:
 * the parent tasks, then the node, its VP and Main) whose session `sessionOf` finds alive; when none
 * is alive, the nearest with a session at all (it reads the notice on its next message). Only that
 * one: telling every leader up to Main woke Main and the VPs about every reply anywhere, each turn
 * only an acknowledgement (2026-12-09, Mac log: about 10 lone wakes each in three hours). A stopped
 * nearest leader passes it up, so his words never wait days on a run that ended (review of the fix,
 * finding 2). Pure but for `sessionOf`.
 */
export async function nearestLeader(viewerIds: readonly string[], sessionOf: (id: string) => Promise<{ sid: string; live: boolean } | null>): Promise<{ id: string; sid: string } | null> {
  let fallback: { id: string; sid: string } | null = null;
  for (const id of viewerIds) {
    const s = await sessionOf(id);
    if (!s) continue;
    if (s.live) return { id, sid: s.sid };
    fallback ??= { id, sid: s.sid };
  }
  return fallback;
}

/**
 * His new words on `owner`'s threads (thread-below-heard.ts), held for the session of the nearest
 * leader above it that keeps Threads and is open (nearestLeader), one batched notice. Never the owner itself.
 */
export async function tellBelow(owner: string, words: readonly HeardWords[]): Promise<number> {
  if (!words.length) return 0;
  const now = Date.now();
  if (words.every((w) => now - (Date.parse(w.at) || now) > BELOW_LATE_MS)) return 0;
  const { orgTasks, leadSession } = await import('./org-store.js');
  const { openTask, viewerIdsOf } = await import('./thread-popup.js');
  const { keepsThreads } = await import('./keeps-threads.js');
  const { orgDisplayTitle } = await import('./org-tree.js');
  const { getConfig } = await import('../config-manager.js');
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const all = await orgTasks();
  const ownerTask = all.find((t) => t.id === owner);
  if (!ownerTask) return 0;
  const byId = new Map(all.map((t) => [t.id, t] as const));
  const rule = belowRuleOf((await getConfig()).org);
  const name = orgDisplayTitle(ownerTask);
  const liveOf = new Map<string, boolean>();
  const leader = await nearestLeader(await viewerIdsOf(owner, all), async (id) => {
    const v = byId.get(id);
    if (!v || id === owner || !keepsThreads(v) || !openTask(v)) return null;
    const rec = await leadSession(id).catch(() => null);
    if (!rec) return null;
    // Alive as the held-notice sweep reads it (held-notices-sweep.ts): a host's session by its
    // reported status, a local one by the runner holding its process.
    const live = rec.host ? rec.process_status !== 'stopped' && rec.process_status !== 'error' : sessionRunner.holdsLiveSession(rec.claudeSessionId);
    liveOf.set(id, live);
    return { sid: rec.claudeSessionId, live };
  });
  if (!leader) return 0;
  let held = 0;
  for (const w of words) {
    if (now - (Date.parse(w.at) || now) > BELOW_LATE_MS) continue;
    if (await holdBelowNotice(leader.sid, { messageId: w.messageId, at: Date.parse(w.at) || Date.now(), taskId: owner, taskTitle: name, threadId: w.threadId, threadTitle: w.threadTitle, words: w.words, rule })) held++;
  }
  if (held) {
    // What it waits for, so an audit reads it here (2026-12-14, the VP): its batch's own time or
    // count (`goesAt`), and whether its leader's session is stopped, in which case the batch rides
    // that session's next message instead (held-notices-sweep.ts warnBatchWait says so once due).
    const due = batchDue(leader.sid, 'batch');
    const goesAt = due ? batchFellDueAt(leader.sid) : null;
    log.task.info('threads below: his words held for the nearest leader', {
      owner, leader: leader.id, leaderSessionId: leader.sid, messages: words.length, held,
      leaderStopped: liveOf.get(leader.id) === false,
      ...(due ? { ...(goesAt !== null ? { goesAt: new Date(goesAt).toISOString() } : {}), goesBy: due.why, batchParts: due.parts } : {}),
      rule: { minutes: Math.round(rule.afterMs / 60_000), messages: rule.count },
    });
  }
  return held;
}
