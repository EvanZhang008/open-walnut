import { defineConfig } from 'vitest/config';
import { maxWorkers, workerExecArgv } from './tests/setup/worker-budget';
import path from 'path';
import { openWalnutAliases } from './tests/setup/open-walnut-aliases';

/**
 * Dedicated config for the markdown round-trip corpus (IMPL-CONTRACT §6/§7.1).
 *
 * These tests drive the FRONTEND editor's serializer/parser, whose dependencies
 * (`tiptap-markdown`, `@tiptap/*`, `prosemirror-markdown`) live in `web/node_modules`,
 * not the repo root. Setting `root: web/` makes module resolution + the `@/` alias
 * behave exactly like the live Vite app. The DOM shim (`dom-setup.ts`) installs a
 * `linkedom`-backed `document`/`DOMParser` so the parse half runs headlessly — no
 * jsdom/happy-dom install required (the brief forbids `npm install`).
 */
export default defineConfig({
  root: path.resolve(import.meta.dirname, 'web'),
  resolve: {
    // One copy of the editor, as in the app: a test's own import would find the repo root's, and a step or a
    // selection made with one copy is not one for the other.
    dedupe: ['@tiptap/core', '@tiptap/pm', 'prosemirror-model', 'prosemirror-state', 'prosemirror-transform', 'prosemirror-view', 'prosemirror-history'],
    alias: {
      '@': path.resolve(import.meta.dirname, 'web/src'),
      ...openWalnutAliases(),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    // Paths are relative to `root` (web/).
    globalSetup: ['../tests/setup/global-setup.ts'],
    setupFiles: ['../tests/setup/exec-guard.ts', '../tests/setup/bun-compat.ts', '../tests/setup/data-home-isolation.ts', '../tests/setup/dir-order.ts', '../tests/setup/prod-server-guard.ts', '../tests/setup/git-env-isolation.ts', '../tests/setup/worker-watchdog.ts', '../tests/web/notes-roundtrip/dom-setup.ts', '../tests/setup/byte-equality.ts', '../tests/setup/outage-repeat-reset.ts', '../tests/setup/quiet-retry-off.ts', '../tests/setup/sleep-ledger-date-clock.ts', '../tests/setup/threads-freeze-reads.ts', '../tests/setup/load-timeout-scale.ts'],
    include: ['../tests/web/notes-roundtrip/**/*.test.ts'],
    testTimeout: 30_000,
    pool: 'forks',
    // Machine-memory caps — see vitest.config.ts (2026-07-25 swap incident).
    maxWorkers: maxWorkers(),
    poolOptions: { forks: { execArgv: workerExecArgv() } },
  },
});
