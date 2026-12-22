/**
 * Migration notes: what a change of the Threads rules means for a session that was already running,
 * in plain words (2026-12-16, the user: "a clear migration instruction, auto injected if the task is
 * still just old"). The instruction notice (instruction-notice.ts) tells such a session the rules that
 * changed, as their new wording or their changed clauses; it never says what changed for the threads
 * the session already has, nor what to do about them. A note here says it once.
 *
 * A note rides the instruction notice and nothing else: the same notice, before its rules, and the
 * same told record (SessionInstructionsNoted.notes). It is due when all of these hold:
 *  - its experiments are in force (`inForce`, read the way the prompt builder reads them);
 *  - the session's prompt predates it: the prompt lacks `rule`, the fixed words that open the new rule
 *    (thread-rules.ts AGENT_OPENS_MARK), kept through any later rewording of the rest;
 *  - the notice carries that rule as changed now (a line or block word of the due holds it), so a
 *    session told the new rule before this note existed is not told it again;
 *  - it was not told on this prompt and compaction boundary (a compaction makes it due again, as the
 *    rules themselves are).
 * A fresh session, spawned on the new rules, never gets it; with its experiments off nothing changes.
 *
 * Every flag-gated rewording of the Threads rules in session-context.ts (withAgentFiles and the like)
 * has an entry here or a reason it needs none (tests/core/sessions/migration-notes-guard.test.ts).
 */
import { AGENT_OPENS_MARK, SAID_MARK } from '../org/thread-rules.js';
import { threadsOnNow } from '../org/keeps-threads.js';
import { threadsRequestsNow } from '../org/thread-requests-switch.js';
import { replySaidNow } from '../org/reply-said-switch.js';
import type { ExperimentalFeatureId } from '../experimental.js';
import type { Due } from './instruction-diff.js';

/** The most a note's text may take, in UTF-8 bytes. */
export const MIGRATION_NOTE_MAX_BYTES = 700;

export interface MigrationNote {
  /** Stable: recorded in the told record (SessionInstructionsNoted.notes). */
  id: string;
  /** The experiments it belongs to (experimental.ts ids): all of them on is when the note is current. */
  flags: readonly ExperimentalFeatureId[];
  /** The same, as the prompt builder reads the switches now. */
  inForce: () => boolean;
  /** Fixed words only the new rules carry, opening the rule (a thread-rules.ts *_MARK): a prompt without them predates the note. */
  rule: string;
  /** The session-context.ts swapper that puts `rule` into the Threads rules. */
  swapper: string;
  /** What changed and what to do, in English, one paragraph, at most MIGRATION_NOTE_MAX_BYTES. */
  text: string;
}

/** In the order a notice tells them. */
export const MIGRATION_NOTES: readonly MigrationNote[] = [
  {
    // Once the experiment threads_explicit_open (with threads_chat_first and threads_agent_files): everyone's with Threads on since 2026-12-19.
    id: 'threads_explicit_open',
    flags: ['threads'],
    inForce: threadsOnNow,
    rule: AGENT_OPENS_MARK,
    swapper: 'withAgentFiles',
    text: 'Threads changed: his chat messages are chat until you track them, and Walnut no longer offers a thread id '
      + 'beside them. A new matter worth tracking: call thread_create with from "chat", title, tldr (the thread in one line; latest= rewrites it) and '
      + 'description; it opens at once, takes his messages of this turn, and lists your other open threads (its receipt says how to join one of the same matter). Then write its words between its open '
      + 'and end lines, as for any thread. More of an open thread: your lines for it take his messages of this turn when '
      + 'they write one thread. No title= or merge= on an offered id any more; merge, split and close with thread_update. '
      + 'Your existing threads stay: do not re-file them.',
  },
  {
    id: 'threads_requests',
    flags: ['threads_requests', 'threads_reply_said'],
    inForce: () => threadsRequestsNow() && replySaidNow(),
    rule: SAID_MARK,
    swapper: 'withSaid',
    text: 'Threads now number what the user asks: each thread has a number (T12) and each request in it one too '
      + '(#57); your reply is filed under the request it answers. Nothing to do for your existing threads: they '
      + 'are numbered whole, oldest first, at your next write, and their earlier answers become their replies. One '
      + 'new habit: when a reply or a late result answers an earlier request than his newest, add continues="#57" '
      + 'to its card line; when it fixes a wrong answer you gave there, add replaces="#57". The numbers are in the '
      + 'notes on his messages; never make one up. Old replies stay as they are; never rewrite or re-post them to '
      + 'get a number.',
  },
];

/** The notice carries `rule` as changed: a plain line or a block word it tells holds it. */
function carries(due: Due, rule: string): boolean {
  return due.plain.some((c) => c.line.includes(rule)) || due.blocks.some((b) => b.added.some((l) => l.word.includes(rule)));
}

/**
 * The ids of the notes due with a notice of `due` to a session spawned on `prompt`, in registry order.
 * `told`: the note ids its told record holds for this prompt and boundary (none when the caller
 * restates everything, after a compaction), read only while a note is in force. Pure but for the switches.
 */
export function migrationNotesDue(
  prompt: string, due: Due, told: () => readonly string[] | undefined, notes: readonly MigrationNote[] = MIGRATION_NOTES,
): string[] {
  const live = notes.filter((n) => n.inForce());
  if (!live.length) return [];
  const held = told() ?? [];
  return live.filter((n) => !held.includes(n.id) && !prompt.includes(n.rule) && carries(due, n.rule)).map((n) => n.id);
}

/** The notes as the notice tells them, ahead of its rules: one paragraph each, then a blank line ('' for none). */
export function migrationNotesText(ids: readonly string[] | undefined): string {
  const texts = (ids ?? []).map((id) => MIGRATION_NOTES.find((n) => n.id === id)?.text).filter((t): t is string => !!t);
  return texts.length ? `${texts.join('\n\n')}\n\n` : '';
}
