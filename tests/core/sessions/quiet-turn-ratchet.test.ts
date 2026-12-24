/**
 * The paths that would make noise at the end of a quiet turn (src/core/sessions/quiet-turn.ts: Walnut's idle
 * compaction) ask `isQuietTurn`: a summary, a notice, a push or a phase written for Walnut's own upkeep is what
 * the quiet turn exists to avoid. What each does then: quiet-turn.test.ts, idle-compaction.test.ts.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');

describe('the readers of a turn end that make noise', () => {
  it('the paths that would make noise are gated', () => {
    for (const f of [
      'src/web/server.ts', 'src/core/session-hooks/derive/session.ts', 'src/core/push-notification.ts',
      'src/core/session-auto-continue.ts', 'src/core/sessions/endpoint-wait.ts', 'src/core/org/thread-answers.ts',
      'src/core/sessions/thread-title.ts', 'src/core/sessions/thread-takeaway.ts',
      'src/core/time-tracking/agent-time.ts', 'src/core/triage/runs.ts', 'src/web/routes/quick-main-follow.ts',
      'src/core/user-status-sync.ts', 'src/core/phase.ts',
    ]) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/\bisQuietTurn\(/);
    }
  });
});
