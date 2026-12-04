/**
 * Every way a turn's end reaches the turn-end hooks (session-hooks/derive/session.ts onTurnComplete,
 * then session-hooks/builtins.ts: the turn's card lines, org/reply-card.ts turnEndedWith, and its
 * status question), with where that end's words come from and when it is dated.
 *
 * A turn end is read with its words whichever event announced it (2026-12-03: a lead's turns woken
 * by the engine's own background-task notification end with no result event; their end reached the
 * hooks only as a settle, read as wordless, so the card lines of those replies were never read and a
 * short status answer stood in for them). The words are what this server already holds of the turn:
 * its result's text when the announcement carries one, else the messages the turn streamed
 * (derive/session.ts noteReply, the same messages a result hands as `replies`). Both are in memory
 * and bounded; nothing here reads a transcript.
 *
 * Every emitter of a settle and every event the derivation turns into onTurnComplete is named here
 * (tests/core/sessions/turn-end-announcers-guard.test.ts reads the source), so a new one fails until
 * it says where its words come from.
 */

/** Where an announcement's words come from. */
export type TurnEndWordsFrom =
  /** its own result text, else the last message the turn streamed */
  | 'result'
  /** the messages the turn streamed on this server (none after a restart, none heard: wordless) */
  | 'streamed'
  /** none: the turn's words were read when it ended, before a restart, or are not held any more */
  | 'none';

export interface TurnEndAnnouncer {
  /** The file that announces it. */
  file: string;
  /** The event it announces with. */
  event: 'session:result' | 'session:turn-settled';
  words: TurnEndWordsFrom;
  /** Dated when the session went idle (its record), not when heard: a snapshot or reconcile hears an idle later. */
  datedAtIdle: boolean;
  /**
   * An end of its own: the runner said it at one reply's result, so other words after it in the same
   * turn of the runner are a new end, never this end's fuller text (derive/session.ts heardBefore).
   */
  ownEnd?: true;
  why: string;
}

/**
 * Keyed by the settle's `source` (the snapshot's own sources share one entry), and `result` for the
 * runner's result. Order is not meaningful.
 */
export const TURN_END_ANNOUNCERS: Readonly<Record<string, TurnEndAnnouncer>> = {
  result: {
    file: 'src/providers/claude-code-session.ts', event: 'session:result', words: 'result', datedAtIdle: false,
    why: 'the runner read the turn\'s result line (a host\'s runner: its fact, said again on the leader)',
  },
  'followup-result': {
    file: 'src/providers/claude-code-session.ts', event: 'session:turn-settled', words: 'result', datedAtIdle: false, ownEnd: true,
    why: 'the CLI\'s own follow-up turn (a background task\'s notification woke it) ended: no result event is sent for it, so its end is said with its result text, once per result (a follow-up with no withheld turn open moves the consumed watermark); while its runner still holds work open it is `withheld`: its card lines only',
  },
  'withheld-result': {
    file: 'src/providers/claude-code-session.ts', event: 'session:turn-settled', words: 'result', datedAtIdle: false, ownEnd: true,
    why: 'a result of the user\'s turn came while background work still runs: the runner withholds the turn, and the result the drain sends carries the last reply\'s words, so this reply is said now with its text, `withheld` (its card lines only), once per result line (the same said line as a follow-up\'s, SessionRecord.followupSaidV), and only when a message of its turn holds a card line (with none, the drain reads its words as before)',
  },
  'earlier-result': {
    file: 'src/providers/claude-code-session.ts', event: 'session:turn-settled', words: 'result', datedAtIdle: false, ownEnd: true,
    why: 'a leader\'s read-on after its restart (experiment sessions_attach_read_on) found a turn end before its window\'s last one: its card lines only (`withheld`), with its own words, once per result line; no result event says it, so nothing else of it acts now (no push, triage, phase or next send)',
  },
  snapshot: {
    file: 'src/core/session-snapshot-apply.ts', event: 'session:turn-settled', words: 'streamed', datedAtIdle: true,
    why: 'a snapshot saw the session go idle while no live runner reported the turn (a restart, a detach, an idle the snapshot gate dropped)',
  },
  'session-reconcile': {
    file: 'src/core/session-reconcile.ts', event: 'session:turn-settled', words: 'streamed', datedAtIdle: true,
    why: 'the reconcile converged a record stuck running to idle',
  },
  restart: {
    file: 'src/core/sessions/report-phase.ts', event: 'session:turn-settled', words: 'none', datedAtIdle: true,
    why: 'the sweep after a restart asks again for a report the restart lost: the turn\'s lines were read when it ended, and this server holds none of its words now',
  },
};

/** Is a settle of `source` an end of its own (TurnEndAnnouncer.ownEnd)? */
export function isOwnEnd(source: unknown): boolean {
  return typeof source === 'string' && TURN_END_ANNOUNCERS[source]?.ownEnd === true;
}

/** The announcer a settle's `source` names (a snapshot's own sources, daemon-push, pull-30s and the rest, are one). */
export function settleAnnouncer(source: string | undefined): TurnEndAnnouncer {
  const named = source ? TURN_END_ANNOUNCERS[source] : undefined;
  return named?.event === 'session:turn-settled' ? named : TURN_END_ANNOUNCERS.snapshot;
}
