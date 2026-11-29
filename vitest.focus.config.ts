import { defineConfig, mergeConfig } from 'vitest/config';
import path from 'path';
import baseConfig from './vitest.config.js';
import { E2E_MAX_WORKERS, namesE2eFiles } from './tests/setup/worker-budget';

/**
 * L2 — `npm run test:focus <path>`: run whatever the developer names, full stop.
 *
 * Deliberately has the WIDEST include of any config and excludes only `.live`
 * tests (which cost real money and need credentials). The whole point of a focus
 * run is "I am debugging this one file" — so a tier-shaped exclude list is
 * actively harmful here. Pointing test:focus at the quick config meant naming any
 * of the 26 slow files, or anything under tests/e2e/, printed `No test files
 * found, exiting with code 1` — a hard failure that looks like a broken test,
 * for exactly the heavy files someone debugging would reach for first.
 *
 * The frontend-rooted suites (tests/web/{markdown,diff-view,workflow-graph,
 * notes-roundtrip}) still cannot run here — their deps live in web/node_modules
 * and they need a DOM shim, so they only work under their own configs. Focus on
 * one of those with `npm run test:frontend:ci` instead; the message below says so.
 *
 * Timeouts are generous because this config can host a daemon-spawning test.
 */
const config = mergeConfig(
  baseConfig,
  defineConfig({
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, 'web/src'),
        '@open-walnut/core': path.resolve(import.meta.dirname, 'src/core/types.ts'),
        '@open-walnut/task-query': path.resolve(import.meta.dirname, 'src/core/task-query.ts'),
        '@open-walnut/host-problem': path.resolve(import.meta.dirname, 'src/core/hosts/host-problem.ts'),
        '@open-walnut/notice-audience': path.resolve(import.meta.dirname, 'src/core/notifications/audience.ts'),
        '@open-walnut/focus-scope': path.resolve(import.meta.dirname, 'src/core/focus-spaces/scope.ts'),
        '@open-walnut/found-host-offer': path.resolve(import.meta.dirname, 'src/core/hosts/found-host-offer.ts'),
        '@open-walnut/ask-list': path.resolve(import.meta.dirname, 'src/core/sessions/ask-list.ts'),
        '@open-walnut/org-tree': path.resolve(import.meta.dirname, 'src/core/org/org-tree.ts'),
        '@open-walnut/org-avatars': path.resolve(import.meta.dirname, 'src/core/org/avatars/index.ts'),
        '@open-walnut/model-line': path.resolve(import.meta.dirname, 'src/core/usage/model-line.ts'),
        '@open-walnut/speed-totals': path.resolve(import.meta.dirname, 'src/core/sessions/speed-totals.ts'),
        '@open-walnut/pcm-l16': path.resolve(import.meta.dirname, 'src/core/tts/pcm.ts'),
        '@open-walnut/session-cost-settled': path.resolve(import.meta.dirname, 'src/core/usage/session-cost-settled.ts'),
        '@open-walnut/user-status': path.resolve(import.meta.dirname, 'src/core/user-status.ts'),
        '@open-walnut/board-summary-text': path.resolve(import.meta.dirname, 'src/core/boards/board-summary-text.ts'),
        '@open-walnut/message-about': path.resolve(import.meta.dirname, 'src/core/org/message-about.ts'),
        '@open-walnut/reply-thread': path.resolve(import.meta.dirname, 'src/core/org/reply-thread.ts'),
        '@open-walnut/card-tag': path.resolve(import.meta.dirname, 'src/lib/card-tag.ts'),
        '@open-walnut/thread-view': path.resolve(import.meta.dirname, 'src/core/org/thread-view.ts'),
        '@open-walnut/thread-groups': path.resolve(import.meta.dirname, 'src/core/org/thread-groups.ts'),
        '@open-walnut/thread-dup-words': path.resolve(import.meta.dirname, 'src/core/org/thread-dup-words.ts'),
        '@open-walnut/live-activity': path.resolve(import.meta.dirname, 'src/core/live-activity.ts'),
        '@open-walnut/terminal-key': path.resolve(import.meta.dirname, 'src/core/terminal-key.ts'),
        '@open-walnut/brief-structure': path.resolve(import.meta.dirname, 'src/core/sessions/brief-structure.ts'),
        '@open-walnut/brief-fresh': path.resolve(import.meta.dirname, 'src/core/sessions/brief-fresh.ts'),
        '@open-walnut/companion-keep': path.resolve(import.meta.dirname, 'src/core/replication/companion-keep.ts'),
        '@open-walnut/three-way-merge': path.resolve(import.meta.dirname, 'src/lib/three-way-merge.ts'),
        '@open-walnut/mail-subject-pattern': path.resolve(import.meta.dirname, 'src/integrations/mail/sort-regex-safety.ts'),
        '@open-walnut/mail-folder-name': path.resolve(import.meta.dirname, 'src/integrations/mail/folder-name.ts'),
      },
    },
    test: {
      testTimeout: 60_000,
      hookTimeout: 60_000,
      // e2e files share one test home: they run one at a time (worker-budget.ts).
      ...(namesE2eFiles() ? { maxWorkers: E2E_MAX_WORKERS } : {}),
    },
  }),
);

// Overwritten, not merged — mergeConfig concatenates arrays (see vitest.unit.config.ts).
config.test!.include = ['tests/**/*.test.ts'];
config.test!.exclude = [
  '**/*.live.test.ts',
  // Cannot resolve under a repo-root config; run `npm run test:frontend:ci`.
  'tests/web/notes-roundtrip/**',
  'tests/web/diff-view/**',
  'tests/web/markdown/**',
  'tests/web/workflow-graph/**',
];

export default config;
