/**
 * A turn that Walnut's thread reminder alone started puts no line in his chat: its result belongs
 * on the threads (experiment `threads_reminder_quiet`).
 *
 * 2026-12-13, three turns the overdue note (org/thread-recheck.ts) started: two ended in plain words
 * on no thread ("the card is rewritten, nothing for you to do"), which told him nothing; the third
 * ended in the threads' own lines, which is right. The note now asks for the ack line
 * (lib/turn-end-marker.ts THREADS_WRITE_END); this is the server's brake behind it, at the Stop hook
 * (GET /api/v1/me/open?hook=stop, beside ackOnPersonAtStop):
 *   - every row the buffered turn took is the reminder's (reminder-rows.ts, noted where the queue
 *     stores it; the turn's lines as the CLI named them, session-stream-buffer.ts turnLineRowIds);
 *     a turn that also took a person's message or another notice, or whose lines are unknown, is
 *     never held;
 *   - its reply has words (not the agent-ack line alone: ack-on-person.ts isAckOnly, the one reader
 *     of that) and carries no thread line (lib/card-tag.ts hasCardLine: a line read or not, in the
 *     buffered reply or the hook's shape of it);
 *   - then the turn is held ONCE, with a note that opens with HIDDEN_FROM_CHAT_MARK and carries
 *     SENT_BACK_FOR_THREADS: the route takes the reply out of the live chat (reply-sent-back.ts) and
 *     every history reader drops it (lib/hidden-from-chat.ts sentBackReply). The next end of the
 *     same turn is never held by this check: the hook's second stop (`again`) never runs it, and a
 *     hook that does not send `again` finds the turn's rows already held; with the reply-language
 *     check on, that second stop still runs the language check, so words in another language are
 *     held by it. A write that still fails after its fix ends the turn on one line saying so
 *     (WRITE_STILL_FAILS): that line is the one report of it, and it goes through.
 *   - with the experiment on and every row the reminder's, each stop logs ONE info line of what
 *     the check did and why (row ids and the session id, never the reply's text), so a deployed
 *     build shows whether it saw a reminder turn at all; any other stop logs nothing. The line also
 *     says whether a client had that chat open (`watched`, `viewers`: viewersOf): a person watching
 *     sees the held words stream in and leave, and the lead revisits the live hold by that count.
 * In memory; a restart forgets a hold, at worst one hold more. Leader only.
 */
import { log } from '../../logging/index.js';
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_THREADS } from '../../lib/hidden-from-chat.js';
import { hasCardLine } from '../../lib/card-tag.js';
import { ACK_LINE_ONLY, WRITE_STILL_FAILS } from '../../lib/turn-end-marker.js';
import { experimentCache } from '../experimental-cache.js';
import { isReminderRow } from './reminder-rows.js';

const flag = experimentCache('threads_reminder_quiet');
/** The experiment, read from the config now. */
export const reminderQuietOn = flag.on;

/** What the session reads when its turn goes back. Opens with the mark: no chat draws it. */
export const REMINDER_QUIET_REASON = `${HIDDEN_FROM_CHAT_MARK} This ${SENT_BACK_FOR_THREADS}, and a line here is on no thread: `
  + 'he never reads it. What he must read goes on its thread (thread_update, or the thread\'s line in your reply); '
  + 'a write that was refused names its fix: write it again with that fix. '
  + `Then ${ACK_LINE_ONLY}, or, ${WRITE_STILL_FAILS} (that line goes through). Write no word about this note.`;

/** Sessions held, by the turn's rows (sorted, joined): a turn is held once. Bounded. */
const MAX_HELD = 2_000;
const held = new Map<string, string>();

/** Why a reminder turn's stop was not held, as its log line says it. */
type NotHeld = 'already held' | 'no reply text' | 'ack line only' | 'the reply carries a thread line';

/** The reply has no words: empty, or only the agent-ack line (Walnut's hidden lines and card lines aside). */
async function noWords(text: string | undefined): Promise<NotHeld | null> {
  if (!text?.trim()) return 'no reply text';
  const { isAckOnly } = await import('./ack-on-person.js');
  return isAckOnly(text) ? 'ack line only' : null;
}

/** A heartbeat this recent counts as a person in that chat ("looking now", brief-refresh.ts LOOKING_MS). */
const WATCH_MS = 3 * 60_000;

/**
 * Whether a person's client had this session's chat open as the turn stopped (the held words streamed
 * there, then left; the lead counts how often). `viewers`: live session streams of it now
 * (GET /api/v1/sessions/:id/stream, the phone's open session screen; the console reads its chat over
 * the socket's firehose, which names no session). `watched`: a viewer, or an attention heartbeat
 * naming the session within WATCH_MS (org/user-away.ts: the console or the phone, in use, tab visible).
 * Two map reads, only when the line is logged; never throws.
 */
async function viewersOf(sid: string): Promise<{ watched: boolean; viewers: number }> {
  try {
    const [{ sseConnCount }, { sessionChannelKey }, { sessionSeenAt }] = await Promise.all([
      import('../../web/sse-channels.js'), import('../../web/session-event-sse.js'), import('../org/user-away.js'),
    ]);
    const viewers = sseConnCount(sessionChannelKey(sid));
    const seenAt = sessionSeenAt(sid);
    return { watched: viewers > 0 || (seenAt > 0 && Date.now() - seenAt < WATCH_MS), viewers };
  } catch {
    return { watched: false, viewers: 0 };
  }
}

/** The one line a reminder turn's stop logs: what the check did and why, and who had the chat open; ids, counts and booleans only. */
async function logStop(sid: string, rows: readonly string[], why: NotHeld | null): Promise<void> {
  log.session.info('threads reminder turn stop', {
    sessionId: sid, rows, held: !why, why: why ?? 'it ended in words on no thread', ...(await viewersOf(sid)),
  });
}

/**
 * The Stop hook's reason for `callerSid`, or null when nothing should hold the turn. `tail`: the
 * hook's shape of the reply's last lines (`last_lines`). Never throws.
 */
export async function reminderQuietAtStop(callerSid: string | undefined, tail?: unknown): Promise<{ reason: string } | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid) return null;
  try {
    if (!(await reminderQuietOn())) return null;
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return null;
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js');
    const rows = sessionStreamBuffer.turnLineRowIds(sid);
    if (!rows || !rows.every(isReminderRow)) return null;
    const key = [...rows].sort().join(',');
    if (held.get(sid) === key) { await logStop(sid, rows, 'already held'); return null; }
    const reply = sessionStreamBuffer.lastReplyText(sid);
    const quiet = await noWords(reply);
    if (quiet) { await logStop(sid, rows, quiet); return null; }
    if (hasCardLine(reply) || (typeof tail === 'string' && hasCardLine(tail))) {
      await logStop(sid, rows, 'the reply carries a thread line');
      return null;
    }
    held.delete(sid);
    held.set(sid, key);
    if (held.size > MAX_HELD) held.delete(held.keys().next().value!);
    await logStop(sid, rows, null);
    return { reason: REMINDER_QUIET_REASON };
  } catch {
    return null;
  }
}

/** Test seam. */
export function _clearReminderQuietForTest(): void { held.clear(); }
