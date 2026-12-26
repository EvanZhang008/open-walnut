/**
 * Launch prompts: the first message of a session that just started, held until
 * the CLI's transcript can show it.
 *
 * A composer send gets an optimistic bubble the moment Enter is pressed. A LAUNCH
 * prompt never did: the server hands it to the CLI at spawn, and the only thing
 * that could show it was persisted history. The CLI writes that line only after
 * it boots (measured 2026-09-28: 6.4s from spawn to init on the Mac), and the
 * panel's opening fetches land long before, so a fresh session showed "Claude
 * Code is working…" over an empty timeline. The turn-start refetch
 * (web/src/components/sessions/turn-prompt-refetch.ts) shortened that to "until
 * the model's first output", which was still 13s on the reported session.
 *
 * So the server keeps what it launched with, and `session:get-queue` (which every
 * panel calls as it opens) returns it next to the queue. The panel shows it as the
 * turn's first bubble and drops it as soon as history holds a user row. That works
 * for every opener, not just the tab that pressed Start: a reload, a second window,
 * a session an agent started.
 *
 * In memory on purpose. The entry only matters for the seconds between spawn and
 * the first transcript line; losing it on a restart only brings back the old wait,
 * which the turn-start refetch still covers.
 */
import { bus, eventData } from '../event-bus.js';
import { launchNamingText } from './launch-naming.js';
import { hasHintBlock, parseHinted } from '../hints/hint-format.js';
import { redactAiOnly } from '../../lib/ai-only-envelope.js';
import { typedUserText } from '../../lib/history-injected-banner.js';
import { readsAsPerson } from './send-frame.js';
import { isSideThreadLane } from './side-thread-fork.js';

export interface LaunchPrompt {
  /** Stable per session, so a re-read never mints a second bubble. */
  id: string;
  /** The human's words (see launch-naming.ts), not the wire message. */
  text: string;
  /** ISO time the launch was recorded. */
  at: string;
  /** The session is a fork: its history opens with what it inherited, so this message stands
   *  below those rows, and the first user row of the history is not its row. */
  fork?: true;
}

/** The first turn is long over by then; the cap only bounds a session whose
 *  result never arrived. */
const TTL_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 200;
/** A prompt this large was spilled to a file anyway (quick-start-spill.ts), so
 *  the text is a short pointer. Past this we keep nothing rather than a copy of it. */
const MAX_TEXT_CHARS = 100_000;

const entries = new Map<string, LaunchPrompt & { expiresAt: number }>();

export function launchPromptId(sessionId: string): string {
  return `launch-${sessionId}`;
}

export function noteLaunchPrompt(sessionId: string, text: string, now = Date.now(), fork = false): void {
  if (!sessionId || !text.trim() || text.length > MAX_TEXT_CHARS) return;
  entries.delete(sessionId);
  entries.set(sessionId, { id: launchPromptId(sessionId), text, at: new Date(now).toISOString(), ...(fork ? { fork: true as const } : {}), expiresAt: now + TTL_MS });
  // Map order is insertion order: the first key is the oldest launch.
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

export function launchPromptFor(sessionId: string, now = Date.now()): LaunchPrompt | undefined {
  const e = entries.get(sessionId);
  if (!e) return undefined;
  if (e.expiresAt <= now) {
    entries.delete(sessionId);
    return undefined;
  }
  return { id: e.id, text: e.text, at: e.at, ...(e.fork ? { fork: true as const } : {}) };
}

export function forgetLaunchPrompt(sessionId: string): void {
  entries.delete(sessionId);
}

/** Test hook. */
export function clearLaunchPrompts(): void {
  entries.clear();
}

/**
 * Which starts have a prompt worth holding. Only a start whose session id is
 * known up front (the native engine's pre-assigned id; ACP engines issue their
 * own), and never a chat lane's, whose prompts are plumbing that history hides
 * on purpose. A side thread is a lane too, but its first message is the question
 * the person asked.
 *
 * A fork is held like any other start, and marked. Forks were left out until
 * 2026-12-24, because the panel took the history's first user row for the launch's
 * own and a fork's history opens with its parent's: every fork (a task's, a side
 * thread, a move to another host) showed "Claude Code is working…" with the message
 * just sent nowhere, until the CLI had booted and written it.
 */
export function launchPromptOfStart(data: {
  message: string;
  namingMessage?: string;
  preassignedSessionId?: string;
  forkedFromSessionId?: string;
  lane?: string;
}): { sessionId: string; text: string; fork?: true } | null {
  if (!data.preassignedSessionId || (data.lane && !isSideThreadLane(data.lane))) return null;
  // Words Walnut framed for the agent (another task's brief, a routine's) show as the card their row
  // will be, never as something the person typed.
  const message = data.message ?? '';
  const said = hasHintBlock(message) ? parseHinted(message).text : message;
  // An App's brief for the AI alone may lead them: no reader gets its text (ai-only-envelope.ts).
  const text = redactAiOnly(said.trim() && !readsAsPerson(said) ? said : launchNamingText(message, data.namingMessage));
  // Nothing but bracketed context reads as no typed row, so its row could never take this one's place.
  return typedUserText(text).trim() ? { sessionId: data.preassignedSessionId, text, ...(data.forkedFromSessionId ? { fork: true as const } : {}) } : null;
}

/** Hold what a start sends first, if it is worth holding. Every way in calls it: the bus subscriber
 *  below, and SessionRunner.startSession, which a task's start and a move to another host call with
 *  no event (until 2026-12-24 those sessions showed nothing until their CLI had booted). */
export function noteLaunchOfStart(data: Parameters<typeof launchPromptOfStart>[0]): void {
  const hit = launchPromptOfStart(data);
  if (hit) noteLaunchPrompt(hit.sessionId, hit.text, Date.now(), hit.fork);
}

/**
 * Record launches and forget them when the first turn ends. Idempotent: the bus
 * keys subscribers by name, so a second server in the same process replaces it.
 * `session:start` handlers run synchronously inside emit(), so the entry exists
 * before the launch's HTTP answer reaches the browser that opens the panel.
 */
export function startLaunchPromptRegistry(): void {
  bus.subscribe('launch-prompts', (event) => {
    switch (event.name) {
      case 'session:start': {
        noteLaunchOfStart(eventData<'session:start'>(event));
        return;
      }
      // By the end of the first turn the transcript holds the prompt, and the
      // panel's turn-end refetch shows it from there.
      case 'session:result':
      case 'session:ended': {
        const sid = (event.data as { sessionId?: string } | undefined)?.sessionId;
        if (sid) forgetLaunchPrompt(sid);
        return;
      }
      // Set aside in the queue under the prompt's own id (stopped-start-line.ts), on this server or on the
      // host that runs the session: the row is it from now on, and a discarded row must not come back as it.
      case 'session:batch-failed': {
        const { sessionId, messageIds } = eventData<'session:batch-failed'>(event);
        if (sessionId && messageIds?.includes(launchPromptId(sessionId))) forgetLaunchPrompt(sessionId);
        return;
      }
      case 'session:deleted': {
        for (const sid of eventData<'session:deleted'>(event).sessionIds ?? []) forgetLaunchPrompt(sid);
        return;
      }
      default:
    }
  }, { global: true, interest: ['session:start', 'session:result', 'session:ended', 'session:batch-failed', 'session:deleted'] });
}
