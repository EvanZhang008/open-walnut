/**
 * The Conversation Mode half of the turn-fold matrix: every kind of step, alone and mixed, times how
 * the turn is drawn, in a view a side thread turned to Conversation Mode, each checked folded and
 * opened. The plain half and the single tests are in turn-fold-matrix.spec.ts; the shared fixtures
 * and the run() driver are in turn-fold-matrix-cases.ts.
 */
import { test } from '@playwright/test';
import { SETS, STATES, run } from './turn-fold-matrix-cases';

test.describe.configure({ mode: 'parallel', timeout: 90_000 });

for (const [name, set] of Object.entries(SETS)) {
  for (const state of STATES) {
    // Saved rows that end in words before a notice are a finished turn by the transcript's
    // own record (turn-shape.ts): its last words are its answer, not a step.
    if (state === 'notice-cut-in' && set[set.length - 1] === 'words') continue;
    test(`conversation mode · ${name} · ${state}`, async ({ page }) => {
      await run(page, set, state, true);
    });
  }
}
