import { defineConfig } from 'vitest/config';
import { maxWorkers, workerExecArgv } from './tests/setup/worker-budget';
import path from 'path';
import { openWalnutAliases } from './tests/setup/open-walnut-aliases';

/**
 * Dedicated config for the WorkflowGraph layout logic test.
 *
 * Drives FRONTEND pure logic (`@/components/sessions/workflow-layout.ts`). That module
 * only `import type`s from the hook (erased at compile), so no React/DOM is needed —
 * we test buildLayout()/phaseCounts() as plain data transforms. Stays repo-root-rooted
 * (like vitest.diff-view.config.ts) so it runs under scripts/test-parallel.mjs; we just
 * bridge the `@` alias into web/src.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'web/src'),
      // The web code's shared modules: tests/setup/open-walnut-aliases.ts.
      ...openWalnutAliases(),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/web/workflow-graph/**/*.test.ts'],
    globalSetup: ['tests/setup/global-setup.ts'],
    setupFiles: ['tests/setup/exec-guard.ts', 'tests/setup/bun-compat.ts', 'tests/setup/data-home-isolation.ts', 'tests/setup/dir-order.ts', 'tests/setup/prod-server-guard.ts', 'tests/setup/git-env-isolation.ts', 'tests/setup/worker-watchdog.ts', 'tests/setup/byte-equality.ts', 'tests/setup/outage-repeat-reset.ts', 'tests/setup/quiet-retry-off.ts', 'tests/setup/sleep-ledger-date-clock.ts', 'tests/setup/threads-freeze-reads.ts', 'tests/setup/load-timeout-scale.ts'],
    testTimeout: 30_000,
    pool: 'forks',
    // Machine-memory caps — see vitest.config.ts (2026-07-25 swap incident).
    maxWorkers: maxWorkers(),
    poolOptions: { forks: { execArgv: workerExecArgv() } },
  },
});
