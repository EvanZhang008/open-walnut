/**
 * An agent's own list of thread ids and states never reaches his chat (experiment
 * `threads_list_hidden`; the lead, 2026-12-14). Some replies end with lines like
 * `th-<id>: needs | <words> | unknown`; the web drew such a list as a second card of the same thread,
 * with raw ids, which he read as a duplicate card.
 *
 * Two parts, so the result holds whether or not the session obeys, both on ONE rule
 * (lib/thread-list-hide.ts threadListSendBack: the hide takes a list line out of what he reads):
 *   - at the Stop hook (GET /api/v1/me/open?hook=stop, beside the threads reminder's hold), a reply
 *     whose list lines the hide would take out (on the buffered reply: the hook's shape holds no
 *     words) goes back ONCE a turn, with a note that opens with HIDDEN_FROM_CHAT_MARK and carries
 *     SENT_BACK_FOR_THREAD_LIST: the route takes the reply out of the live chat (reply-sent-back.ts)
 *     and every history reader drops it (lib/hidden-from-chat.ts sentBackReply), so the rewrite takes
 *     its place and the send-back adds no line to his chat. A line today's rule hides already, or a
 *     list he asked for (kept, without ids) sends nothing back, unless every line of it is only an id
 *     and a state (nothing of it left to read: THREAD_LIST_BARE_REASON). The
 *     hook's second stop (`again`) never runs this check, and one that does not send `again` finds
 *     the turn already held;
 *   - a rewrite that still holds the list shows without it: every reader passes the switch to the
 *     hide as an argument (thread-list-switch.ts), and card-chat-pieces.ts draws no card for a part
 *     that is only the list.
 * The live views that cannot take words back (the phone's session stream, the quick box, voice)
 * hold such a reply until this check decided (lib/reply-language-live.ts).
 * In memory; a restart forgets a hold, at worst one hold more. Leader only. Never throws.
 */
import { log } from '../../logging/index.js';
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_THREAD_LIST } from '../../lib/hidden-from-chat.js';
import { threadListSendBack } from '../../lib/thread-list-hide.js';
import { lastTurnEnd } from './turn-ends.js';
import { threadListHiddenOn } from './thread-list-switch.js';
import { turnOnce } from './turn-once.js';

/**
 * What the session reads when its reply goes back. Opens with the mark: no chat draws it. It agrees
 * with the Threads rule (a list in a reply only when he asks, lib/internal-lines.ts THREAD_LINE_CHANNEL),
 * and asks for his language, so a language hold in the same stop is not needed again.
 */
export const THREAD_LIST_REASON = `${HIDDEN_FROM_CHAT_MARK} Your reply ${SENT_BACK_FOR_THREAD_LIST}, `
  + 'lines of thread ids and states ("th-...: needs | ..."). A thread\'s state is its card line, and what waits on him '
  + 'is its decision line; a list of threads goes in a reply only when he asks for one, and then without raw ids. '
  + 'Write the reply again whole, in the language he writes in, its words and card lines as they were, '
  + 'without those list lines. Write no word about this note.';

/**
 * What the session reads when every line its reply's list kept is only a thread id and a state, words of
 * its own or not (lib/thread-list-hide.ts threadListSendBack `bare`): the hide drops each, so he would read
 * nothing of the list (review listkept r2 H1: a lead-in pointed at nothing). One short line, the same mark
 * and words as THREAD_LIST_REASON (the route takes the reply out of the live chat), the same once-a-turn
 * hold: held again, it shows as the hide leaves it (the lead, 2026-12-15).
 */
export const THREAD_LIST_BARE_REASON = `${HIDDEN_FROM_CHAT_MARK} Your reply ${SENT_BACK_FOR_THREAD_LIST}: `
  + 'that list is only thread ids and states. Say in words what each one is, in the language he writes in. Write no word about this note.';

/** Sessions held, by the turn (its lines and the previous turn's end): a turn is held once. */
const held = turnOnce();

/**
 * The Stop hook's reason for `callerSid`, or null when nothing should hold the turn: the buffered
 * reply holds an agent's own thread list the hide would take out, and this turn was not held for it
 * yet. `hold()` marks the turn held: the route calls it only when it sends this reason back.
 */
export async function threadListAtStop(callerSid: string | undefined): Promise<{ reason: string; hold: () => void } | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid) return null;
  try {
    if (!(await threadListHiddenOn())) return null;
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return null;
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js');
    const reply = sessionStreamBuffer.lastReplyText(sid);
    const why = reply ? threadListSendBack(reply) : null;
    if (!why) return null;
    // The turn: the lines it took as the CLI named them, and when the turn before it ended.
    const turn = `${[...(sessionStreamBuffer.turnLineRowIds(sid) ?? [])].sort().join(',')}|${lastTurnEnd(sid) ?? ''}`;
    if (held.held(sid, turn)) {
      log.session.info('thread list stop: already held this turn, its lines stay hidden', { sessionId: sid });
      return null;
    }
    return {
      reason: why === 'bare' ? THREAD_LIST_BARE_REASON : THREAD_LIST_REASON,
      hold: () => {
        held.hold(sid, turn);
        log.session.info('thread list stop: the reply goes back once to drop its thread list', { sessionId: sid, why });
      },
    };
  } catch {
    return null;
  }
}

/** Test seam. */
export function _clearThreadListHeldForTest(): void { held.clear(); }
