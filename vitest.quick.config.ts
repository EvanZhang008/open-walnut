import { defineConfig, mergeConfig } from 'vitest/config';
import path from 'path';
import baseConfig from './vitest.config.js';
import { SLOW_TEST_FILES, SLOW_TEST_DIRS } from './tests/setup/slow-tests.js';
import { QUARANTINED_TEST_FILES } from './tests/setup/quarantine.js';

/**
 * L1 — the FAST feedback tier (`npm run test:quick`). Target: under 60 seconds.
 *
 * Everything in the suite EXCEPT the 26 files measured >2s (tests/setup/slow-tests.ts)
 * and the two end-to-end-heavy directories. That leaves ~300 files of pure logic
 * — no `claude` CLI spawns, no local daemon, no git subprocesses, no real ports —
 * which is the layer worth running on every code change.
 *
 * It is deliberately BROAD rather than a hand-picked "unit" subset: excluding by
 * measured slowness means a newly-added fast test is included automatically, and
 * only a test that actually becomes slow needs a list entry. The complement
 * (`npm run test:slow`) runs exactly the excluded files, so nothing is orphaned —
 * tests/setup/quick-tier.test.ts asserts that partition holds.
 *
 * `include`/`exclude` are OVERWRITTEN rather than merged: mergeConfig concatenates
 * arrays. See vitest.unit.config.ts for the incident this caused.
 */
const config = mergeConfig(
  baseConfig,
  defineConfig({
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, 'web/src'),
        '@open-walnut/core': path.resolve(import.meta.dirname, 'src/core/types.ts'),
        '@open-walnut/task-query': path.resolve(import.meta.dirname, 'src/core/task-query.ts'),
        '@open-walnut/letter-frame': path.resolve(import.meta.dirname, 'src/core/human-inbox/letter-frame.ts'),
        '@open-walnut/pending-markup': path.resolve(import.meta.dirname, 'src/core/stream/pending-markup.ts'),
        '@open-walnut/service-url': path.resolve(import.meta.dirname, 'src/core/service-url.ts'),
        '@open-walnut/page-places': path.resolve(import.meta.dirname, 'src/core/page-places.ts'),
        '@open-walnut/pure-leader-auto': path.resolve(import.meta.dirname, 'src/core/org/pure-leader-auto.ts'),
        '@open-walnut/leader-words': path.resolve(import.meta.dirname, 'src/core/replication/leader-words.ts'),
        '@open-walnut/mail-folder-name': path.resolve(import.meta.dirname, 'src/integrations/mail/folder-name.ts'),
        '@open-walnut/content-item': path.resolve(import.meta.dirname, 'src/core/content-actions/content-item.ts'),
        '@open-walnut/compaction-notice': path.resolve(import.meta.dirname, 'src/core/stream/compaction-notice.ts'),
        '@open-walnut/hint-format': path.resolve(import.meta.dirname, 'src/core/hints/hint-format.ts'),
        '@open-walnut/keeps-threads': path.resolve(import.meta.dirname, 'src/core/org/keeps-threads.ts'),
        '@open-walnut/agent-memory-room': path.resolve(import.meta.dirname, 'src/core/sessions/agent-memory-room.ts'),
        '@open-walnut/budget-engines': path.resolve(import.meta.dirname, 'src/core/usage/budget-engines.ts'),
        '@open-walnut/model-line': path.resolve(import.meta.dirname, 'src/core/usage/model-line.ts'),
        '@open-walnut/speed-totals': path.resolve(import.meta.dirname, 'src/core/sessions/speed-totals.ts'),
        '@open-walnut/pcm-l16': path.resolve(import.meta.dirname, 'src/core/tts/pcm.ts'),
        '@open-walnut/session-cost-settled': path.resolve(import.meta.dirname, 'src/core/usage/session-cost-settled.ts'),
        '@open-walnut/search-transcript': path.resolve(import.meta.dirname, 'src/core/task-search-transcript.ts'),
        '@open-walnut/host-problem': path.resolve(import.meta.dirname, 'src/core/hosts/host-problem.ts'),
        '@open-walnut/notice-audience': path.resolve(import.meta.dirname, 'src/core/notifications/audience.ts'),
        '@open-walnut/focus-scope': path.resolve(import.meta.dirname, 'src/core/focus-spaces/scope.ts'),
        '@open-walnut/found-host-offer': path.resolve(import.meta.dirname, 'src/core/hosts/found-host-offer.ts'),
        '@open-walnut/ask-list': path.resolve(import.meta.dirname, 'src/core/sessions/ask-list.ts'),
        '@open-walnut/org-tree': path.resolve(import.meta.dirname, 'src/core/org/org-tree.ts'),
        '@open-walnut/org-avatars': path.resolve(import.meta.dirname, 'src/core/org/avatars/index.ts'),
        '@open-walnut/user-status': path.resolve(import.meta.dirname, 'src/core/user-status.ts'),
        '@open-walnut/board-summary-text': path.resolve(import.meta.dirname, 'src/core/boards/board-summary-text.ts'),
        '@open-walnut/message-about': path.resolve(import.meta.dirname, 'src/core/org/message-about.ts'),
        '@open-walnut/reply-thread': path.resolve(import.meta.dirname, 'src/core/org/reply-thread.ts'),
        '@open-walnut/card-tag': path.resolve(import.meta.dirname, 'src/lib/card-tag.ts'),
        '@open-walnut/thread-view': path.resolve(import.meta.dirname, 'src/core/org/thread-view.ts'),
        '@open-walnut/thread-row-words': path.resolve(import.meta.dirname, 'src/core/org/thread-row-words.ts'),
        '@open-walnut/thread-groups': path.resolve(import.meta.dirname, 'src/core/org/thread-groups.ts'),
        '@open-walnut/thread-dup-words': path.resolve(import.meta.dirname, 'src/core/org/thread-dup-words.ts'),
        '@open-walnut/live-activity': path.resolve(import.meta.dirname, 'src/core/live-activity.ts'),
        '@open-walnut/terminal-key': path.resolve(import.meta.dirname, 'src/core/terminal-key.ts'),
        '@open-walnut/brief-structure': path.resolve(import.meta.dirname, 'src/core/sessions/brief-structure.ts'),
        '@open-walnut/brief-fresh': path.resolve(import.meta.dirname, 'src/core/sessions/brief-fresh.ts'),
        '@open-walnut/companion-keep': path.resolve(import.meta.dirname, 'src/core/replication/companion-keep.ts'),
        '@open-walnut/history-turn-window': path.resolve(import.meta.dirname, 'src/lib/history-turn-window.ts'),
        '@open-walnut/transcript-sent-by': path.resolve(import.meta.dirname, 'src/core/sessions/transcript-sent-by.ts'),
        '@open-walnut/history-injected-banner': path.resolve(import.meta.dirname, 'src/lib/history-injected-banner.ts'),
        '@open-walnut/history-session-envelope': path.resolve(import.meta.dirname, 'src/lib/history-session-envelope.ts'),
        '@open-walnut/turn-end-marker': path.resolve(import.meta.dirname, 'src/lib/turn-end-marker.ts'),
        '@open-walnut/tool-header-text': path.resolve(import.meta.dirname, 'src/lib/tool-header-text.ts'),
        '@open-walnut/history-walnut-riders': path.resolve(import.meta.dirname, 'src/lib/history-walnut-riders.ts'),
        '@open-walnut/attachment-headers': path.resolve(import.meta.dirname, 'src/lib/attachment-headers.ts'),
        '@open-walnut/walnut-added': path.resolve(import.meta.dirname, 'src/lib/walnut-added.ts'),
        '@open-walnut/composed-framing': path.resolve(import.meta.dirname, 'src/lib/composed-framing.ts'),
        '@open-walnut/send-targets': path.resolve(import.meta.dirname, 'src/lib/send-targets.ts'),
        '@open-walnut/outbound-send-call': path.resolve(import.meta.dirname, 'src/lib/outbound-send-call.ts'),
        '@open-walnut/three-way-merge': path.resolve(import.meta.dirname, 'src/lib/three-way-merge.ts'),
        '@open-walnut/mail-subject-pattern': path.resolve(import.meta.dirname, 'src/integrations/mail/sort-regex-safety.ts'),
      },
    },
    test: {
      // Fast tests have no excuse to hang; a low ceiling keeps a regression from
      // quietly turning L1 into a 5-minute tier.
      testTimeout: 15_000,
      hookTimeout: 15_000,
    },
  }),
);

config.test!.include = ['tests/**/*.test.ts'];

config.test!.exclude = [
  ...SLOW_TEST_DIRS,
  ...SLOW_TEST_FILES,
  // Files that fail at random run in the slow tier (CI, with retries) until fixed: tests/setup/quarantine.ts.
  ...QUARANTINED_TEST_FILES,
  '**/*.live.test.ts',
  // Frontend-rooted suites — their deps live in web/node_modules and they need a
  // DOM shim, so they run ONLY under their own configs (`npm run test:frontend:ci`).
  //
  // All four must be listed. Missing tests/web/markdown/** made 3 files
  // permanently red in the quick tier for a reason unrelated to the code under
  // test: `dompurify` is not installed at the repo root, so without
  // vitest.markdown.config.ts's alias into web/node_modules they die at import
  // with `notePurify.addHook is not a function`. Worse, an import-time death
  // produces ZERO assertionResults, so they were invisible to the baseline gate
  // too (see scripts/test-baseline.mjs). tests/web/workflow-graph/** does pass
  // here, but is excluded for the same reason: one owner per test file, so it
  // can't run twice and can't drift between two configs.
  'tests/web/notes-roundtrip/**',
  'tests/web/diff-view/**',
  'tests/web/markdown/**',
  'tests/web/workflow-graph/**',
];

export default config;
