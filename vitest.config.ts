import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { maxWorkers, workerExecArgv } from './tests/setup/worker-budget';
import { runtimeAliases, runtimeDeps } from './tests/setup/runtime-deps';
import { capFdLimit } from './tests/setup/fd-limit';

// Before any worker starts: a bun spawn costs ~0.6 us per descriptor the open-file limit allows (tests/setup/fd-limit.ts).
capFdLimit();

export default defineConfig({
  // Same aliases as vitest.quick.config.ts: '@open-walnut/*' are alias-only
  // (no real packages), so any tests/web/** file reaching web/src code dies at
  // COLLECTION under a config without them — zero assertions, invisible to the
  // baseline gate (this bit view-filter-model.test.ts and session-columns.test.ts).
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
      '@open-walnut/spoken-markup': path.resolve(import.meta.dirname, 'src/core/tts/spoken-markup.ts'),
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
      // `#ws` on bun: see tests/setup/runtime-deps.ts.
      ...runtimeAliases(import.meta.dirname),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    globalSetup: ['tests/setup/global-setup.ts'],
    // The related-open-tasks check (src/core/sessions/related-open-tasks.ts) refuses a
    // session's create that looks like an open task, and other features' fixtures make
    // look-alike tasks from sessions on purpose (for one, api-v1-task-title-brake posts
    // the same long title from several sessions into one server). Off here. Its own tests
    // (related-open-rank, api-v1-task-create-related*) turn it on, including a normal
    // lead-and-workers flow that must never be refused (api-v1-task-create-related).
    // Threads on (the experiment `threads`, off by default since 2026-12-16): the fixtures stand for a
    // Walnut that keeps Threads, as every Walnut did when they were written. A test of the default
    // clears it (tests/core/org/threads-off.test.ts); a config's own `threads` always wins.
    env: { WALNUT_RELATED_CHECK: '0', WALNUT_EXPERIMENTS_ON: 'threads' },
    // runtime-dir-isolation MUST be first: it redirects WALNUT_DAEMON_DIR (and
    // hence LOG_DIR / streams / images) away from the production /tmp/open-walnut
    // before any test module imports constants.ts and freezes those paths.
    // Per-worker parent-liveness watchdog — exits workers whose runner died
    // (they otherwise leak forever with ppid=1). See the file for the incident.
    // tmp-reaper: the harness removes every temp dir a test file creates directly
    // under $TMPDIR and forgot to clean (2,700 per full run before it existed).
    // temp-tree-rm: a test's recursive rm of a temp tree retries, so a late
    // writer of the code under test is not an ENOTEMPTY failure of its hook.
    // git-env-isolation: GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE override the
    // `cwd` every git test passes, so an inherited one aims the whole suite at
    // whatever repo the launcher was holding (2026-09-20: a stray commit on main).
    // exec-guard FIRST of all: a fake HOME and refusing claude/ssh/scp/sftp on
    // PATH before anything else reads HOME or spawns (tests/setup/exec-guard.ts).
    setupFiles: [
      'tests/setup/exec-guard.ts',
      // bun only (vi.mock paths, os.homedir): see the file.
      'tests/setup/bun-compat.ts',
      'tests/setup/runtime-dir-isolation.ts',
      // A directory listing always comes back in one fixed, unusual order: see the file.
      'tests/setup/dir-order.ts',
      'tests/setup/git-env-isolation.ts',
      'tests/setup/tmp-reaper.ts',
      'tests/setup/temp-tree-rm.ts',
      'tests/setup/worker-watchdog.ts',
      // toEqual on bytes compares bytes: see the file.
      'tests/setup/byte-equality.ts', 'tests/setup/outage-repeat-reset.ts', 'tests/setup/quiet-retry-off.ts', 'tests/setup/threads-freeze-reads.ts',
      // A test's starts never depend on this machine's size: see the file.
      'tests/setup/host-slots-pin.ts',
      // A move of Date never reads as the machine asleep: see the file.
      'tests/setup/sleep-ledger-date-clock.ts',
      // Each file's time against the quick tier's budget (tests/setup/file-time-budget-rule.ts).
      'tests/setup/file-time-budget.ts', 'tests/setup/load-timeout-scale.ts',
      // No serve of a local witness file outlives a test's cleanup: see the file.
      'tests/setup/witness-serves-end.ts',
      // WALNUT_TEST_SECTION_RERUN=1 runs every session write section twice: see the file.
      'tests/setup/section-rerun.ts',
      // No store opened while its folder goes, and nothing a test set off runs after it: see the files.
      'tests/setup/store-open-late.ts', 'tests/setup/kept-work-end.ts',
    ],
    include: ['tests/**/*.test.ts'],
    // notes-roundtrip runs under its own DOM-shimmed config (its deps live in
    // web/node_modules); exclude it from the node-env base/coverage runs so it
    // can't fail to resolve @tiptap/* here.
    exclude: ['tests/e2e/**/*.test.ts', 'tests/commands/**/*.test.ts', 'tests/web/notes-roundtrip/**', '**/*.live.test.ts'],
    // Module interop on bun: see tests/setup/runtime-deps.ts.
    deps: runtimeDeps(),
    pool: 'forks',
    // Machine-wide budget — see tests/setup/worker-budget.ts for the crash
    // rationale. Inherited by unit/integration via mergeConfig.
    // NOTE: must be maxWorkers, NOT poolOptions.forks.maxForks — maxForks takes
    // precedence over the --maxWorkers CLI flag and would silently void any
    // per-tier throttle (verified: with maxForks:4, `--maxWorkers 1` ran 4).
    maxWorkers: maxWorkers(),
    poolOptions: {
      forks: {
        execArgv: workerExecArgv(),
      },
    },
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/cli.ts',
        'src/cli/**',
        'src/commands/**',
        'src/index.ts',
        'src/hooks/**',
        'src/utils/terminal.ts',
        'src/utils/display.ts',
        'src/utils/json-output.ts',
        'src/providers/claude-code-session.ts',
        'src/model/model.ts',
        'src/core/types.ts',
      ],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 55,
        statements: 70,
      },
    },
  },
});
