/**
 * A stand-in for the session the runner holds (sessionRunner's session map), for a test whose CLI is
 * not run: it answers the status question with `askSideQuestion` and is otherwise idle.
 *
 * The runner's SESSION_RESULT handler calls the held session's turn-end hand-over
 * (ClaudeCodeSession.statusCommitsBefore, noteTurnVerdictWrite). A stand-in without them made that
 * handler throw before it handed the queue on (2026-12-20, tests/e2e/reply-card-attach-read-on.test.ts);
 * this one has them, as a session that commits no status of its own: nothing to wait for, nothing to
 * hand over. Their shape is checked against ClaudeCodeSession with `satisfies` (for a reader and an
 * editor: tsc -p . does not read tests/).
 */
import type { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'

export function runnerStandIn(sessionId: string, askSideQuestion: (prompt: string) => Promise<string>) {
  return {
    sessionId, detach: () => {}, kill: () => {}, get active() { return false },
    askSideQuestion,
    ...({
      statusCommitsBefore: () => undefined,
      noteTurnVerdictWrite: () => {},
    } satisfies Pick<ClaudeCodeSession, 'statusCommitsBefore' | 'noteTurnVerdictWrite'>),
  }
}
