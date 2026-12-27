import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { restateOwnOrigin } from './dev-proxy-origin';
import { excalidrawAssets, pdfAssets } from './vendor-assets';
import { excalidrawEdits } from './excalidraw-edits';
import { LIST_WRAP_EDITS } from './excalidraw-list-wrap';
import { CANVAS_REUSE_EDITS } from './excalidraw-canvas-reuse';
import { bundleTrim } from './bundle-trim';
import { ensureBuildHeap } from './build-heap';
import { bootPreload } from './boot-preload';
import { bootGuard } from './boot-guard';
import { testInputs } from './test-inputs';
import { hexAssetNames } from './asset-names';
import { keyedSubjects, keyedSubjectsReach } from './css-subject-keys';

// Before anything is read: a build on a small default heap reruns itself with room (see the module).
ensureBuildHeap();

// The build the browser specs run on (tests/e2e/browser/test-spa.ts) carries their hooks and
// records what it read (test-inputs.ts); the build users get carries neither (web/src/utils/test-hooks.ts).
const testHooks = process.env.WALNUT_TEST_HOOKS === '1';
const testInputsRoot = process.env.WALNUT_TEST_INPUTS_ROOT;
// Only that build turns the hooks on: a WALNUT_TEST_HOOKS=1 left in a shell that builds a release
// stops here instead of shipping them (scripts/check-publish.mjs checks the release's files too).
if (testHooks && !testInputsRoot) {
  throw new Error('WALNUT_TEST_HOOKS=1 is for the browser specs\' build alone (tests/e2e/browser/test-spa.ts), which also sets WALNUT_TEST_INPUTS_ROOT');
}
// The style sheets of web/src, by the name the file system gives them too: Vite hands PostCSS real paths.
const keyedSheets = keyedSubjects({ under: path.resolve(__dirname, 'src'), real: fs.realpathSync });

export default defineConfig({
  define: { __WALNUT_TEST_HOOKS__: JSON.stringify(testHooks) },
  // bundleTrim: code of bundled packages Walnut never reaches stays out of the build (see the module).
  // bootPreload: index.html asks for the console's chunks at once, not one import after another.
  // bootGuard: a start that loses a file asks again, then reloads, then says so (src/boot-guard-inline.ts).
  plugins: [bundleTrim(), excalidrawEdits([...LIST_WRAP_EDITS, ...CANVAS_REUSE_EDITS]), react(), pdfAssets(), excalidrawAssets(), bootPreload(), bootGuard(), ...(testHooks && testInputsRoot ? [testInputs(testInputsRoot)] : []), keyedSubjectsReach(keyedSheets, 'web/src')],
  // keyedSubjects: a rule whose subject is a list (`X :is(.a, .b)`) is written out per argument, so the
  // browser files it under each argument's key instead of trying it on every element (see the module).
  // Only the app's own sheets: a package's CSS is shipped as its authors wrote it.
  // A build that hands it no sheet of web/src fails (keyedSubjectsReach, above).
  css: { postcss: { plugins: [keyedSheets] } },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@open-walnut/core': path.resolve(__dirname, '../src/core/types.ts'),
      // Separate alias (NOT folded into @open-walnut/core): task-query.ts is the
      // shared pure query model — browser-safe, no db/config/logging imports —
      // reused verbatim by REST, the agent tool and both task surfaces.
      '@open-walnut/task-query': path.resolve(__dirname, '../src/core/task-query.ts'),
      // Same reason: the letter reader's frame + CSP floor is ONE module, because
      // the server streams big letter bodies pre-wrapped in that exact frame.
      '@open-walnut/letter-frame': path.resolve(__dirname, '../src/core/human-inbox/letter-frame.ts'),
      // Same reason again: "does this stream end mid-tag" must have ONE answer,
      // because the browser reducer and the server-side stream buffer are twins
      // and a rule only one of them applies reappears as an artifact on reload.
      '@open-walnut/pending-markup': path.resolve(__dirname, '../src/core/stream/pending-markup.ts'),
      '@open-walnut/service-url': path.resolve(__dirname, '../src/core/service-url.ts'),
      // Same reason: a place's visit key has ONE definition, counted here and judged by the server's real use.
      '@open-walnut/page-places': path.resolve(__dirname, '../src/core/page-places.ts'),
      // Same reason: Pure leader's Auto rule has ONE definition, the row's value and the server's prompt.
      '@open-walnut/pure-leader-auto': path.resolve(__dirname, '../src/core/org/pure-leader-auto.ts'),
      // Same reason: what a replica and its console call the leader has ONE rewrite (leader-words.ts).
      '@open-walnut/leader-words': path.resolve(__dirname, '../src/core/replication/leader-words.ts'),
      '@open-walnut/mail-folder-name': path.resolve(__dirname, '../src/integrations/mail/folder-name.ts'),
      // Same reason: what "Talk to CEO" sends and what "New task" fills a draft with have ONE
      // definition, read by the server's route and this browser alike.
      '@open-walnut/content-item': path.resolve(__dirname, '../src/core/content-actions/content-item.ts'),
      // Same reason, third time: "one compaction is one row" must hold in the
      // browser reducer AND in the server stream buffer, or the row count changes
      // when a reload swaps which twin produced the timeline.
      '@open-walnut/compaction-notice': path.resolve(__dirname, '../src/core/stream/compaction-notice.ts'),
      // The message-hint wire format: the client reads and strips the very blocks the server writes.
      '@open-walnut/hint-format': path.resolve(__dirname, '../src/core/hints/hint-format.ts'),
      // Same reason: what of a reply is markup with no words has ONE definition, for the answer
      // read whole on the server and read as it streams here.
      '@open-walnut/spoken-markup': path.resolve(__dirname, '../src/core/tts/spoken-markup.ts'),
      '@open-walnut/keeps-threads': path.resolve(__dirname, '../src/core/org/keeps-threads.ts'),
      '@open-walnut/agent-memory-room': path.resolve(__dirname, '../src/core/sessions/agent-memory-room.ts'),
      '@open-walnut/budget-engines': path.resolve(__dirname, '../src/core/usage/budget-engines.ts'),
      '@open-walnut/model-line': path.resolve(__dirname, '../src/core/usage/model-line.ts'),
      // One rule for counting a turn into the session's average speed: the server folds each final
      // in, and this browser folds a final it holds live into a record read before it landed.
      '@open-walnut/speed-totals': path.resolve(__dirname, '../src/core/sessions/speed-totals.ts'),
      '@open-walnut/pcm-l16': path.resolve(__dirname, '../src/core/tts/pcm.ts'),
      // Same reason: which cost answer is a finished read has one rule, the server cache's and this browser's.
      '@open-walnut/session-cost-settled': path.resolve(__dirname, '../src/core/usage/session-cost-settled.ts'),
      // Same reason once more: the ✦ search's prompt and answer are BUILT by the
      // server and READ BACK by the transcript renderer, so the sentinels and
      // their parser must have one owner or a card silently stops matching.
      '@open-walnut/search-transcript': path.resolve(__dirname, '../src/core/task-search-transcript.ts'),
      // Same reason: a remote host problem must read the SAME sentence on the
      // banner, the picker, Settings and the server's Start refusal (409 body).
      '@open-walnut/host-problem': path.resolve(__dirname, '../src/core/hosts/host-problem.ts'),
      '@open-walnut/notice-audience': path.resolve(__dirname, '../src/core/notifications/audience.ts'),
      '@open-walnut/focus-scope': path.resolve(__dirname, '../src/core/focus-spaces/scope.ts'),
      // Which found hosts Walnut offers: the server's lists and the browser's read one rule.
      '@open-walnut/found-host-offer': path.resolve(__dirname, '../src/core/hosts/found-host-offer.ts'),
      // The asks list (membership, order, title, state): the same module
      // GET /api/v1/asks serves the phone from, so the drawer and the phone agree.
      '@open-walnut/ask-list': path.resolve(__dirname, '../src/core/sessions/ask-list.ts'),
      // The org (who reports to whom): the same function GET /api/v1/org builds from.
      '@open-walnut/org-tree': path.resolve(__dirname, '../src/core/org/org-tree.ts'),
      '@open-walnut/org-avatars': path.resolve(__dirname, '../src/core/org/avatars/index.ts'),
      '@open-walnut/user-status': path.resolve(__dirname, '../src/core/user-status.ts'),
      '@open-walnut/board-summary-text': path.resolve(__dirname, '../src/core/boards/board-summary-text.ts'),
      '@open-walnut/message-about': path.resolve(__dirname, '../src/core/org/message-about.ts'),
      '@open-walnut/reply-thread': path.resolve(__dirname, '../src/core/org/reply-thread.ts'),
      '@open-walnut/card-tag': path.resolve(__dirname, '../src/lib/card-tag.ts'),
      '@open-walnut/thread-view': path.resolve(__dirname, '../src/core/org/thread-view.ts'),
      '@open-walnut/thread-row-words': path.resolve(__dirname, '../src/core/org/thread-row-words.ts'),
      // The inbox's threads that need him: their order and the counts, as GET /api/v1/inbox/needs reads them.
      '@open-walnut/thread-groups': path.resolve(__dirname, '../src/core/org/thread-groups.ts'),
      '@open-walnut/live-activity': path.resolve(__dirname, '../src/core/live-activity.ts'),
      '@open-walnut/terminal-key': path.resolve(__dirname, '../src/core/terminal-key.ts'),
      // The Brief's three sections: the server stores the letter in them, the page keeps them live.
      '@open-walnut/brief-structure': path.resolve(__dirname, '../src/core/sessions/brief-structure.ts'),
      '@open-walnut/brief-fresh': path.resolve(__dirname, '../src/core/sessions/brief-fresh.ts'),
      // Where the cloud companion's keep choice lives: Settings reads it as the server does.
      '@open-walnut/companion-keep': path.resolve(__dirname, '../src/core/replication/companion-keep.ts'),
      '@open-walnut/history-turn-window': path.resolve(__dirname, '../src/lib/history-turn-window.ts'),
      '@open-walnut/raw-reply': path.resolve(__dirname, '../src/lib/raw-reply.ts'),
      '@open-walnut/transcript-sent-by': path.resolve(__dirname, '../src/core/sessions/transcript-sent-by.ts'),
      '@open-walnut/history-injected-banner': path.resolve(__dirname, '../src/lib/history-injected-banner.ts'),
      '@open-walnut/history-session-envelope': path.resolve(__dirname, '../src/lib/history-session-envelope.ts'),
      '@open-walnut/turn-end-marker': path.resolve(__dirname, '../src/lib/turn-end-marker.ts'),
      '@open-walnut/tool-header-text': path.resolve(__dirname, '../src/lib/tool-header-text.ts'),
      '@open-walnut/history-walnut-riders': path.resolve(__dirname, '../src/lib/history-walnut-riders.ts'),
      '@open-walnut/attachment-headers': path.resolve(__dirname, '../src/lib/attachment-headers.ts'),
      '@open-walnut/walnut-added': path.resolve(__dirname, '../src/lib/walnut-added.ts'),
      '@open-walnut/composed-framing': path.resolve(__dirname, '../src/lib/composed-framing.ts'),
      '@open-walnut/send-targets': path.resolve(__dirname, '../src/lib/send-targets.ts'),
      '@open-walnut/three-way-merge': path.resolve(__dirname, '../src/lib/three-way-merge.ts'),
      // Same reason: the Settings rule editor refuses a subject pattern with the server's own check.
      '@open-walnut/mail-subject-pattern': path.resolve(__dirname, '../src/integrations/mail/sort-regex-safety.ts'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      // restateOwnOrigin: the server trusts only its own Origin (see the module).
      '/api': {
        target: 'http://localhost:3456',
        changeOrigin: true,
        configure: (proxy) => restateOwnOrigin(proxy, 'http://localhost:3456'),
      },
      '/ws': {
        target: 'ws://localhost:3456',
        ws: true,
        configure: (proxy) => restateOwnOrigin(proxy, 'ws://localhost:3456'),
      },
    },
  },
  optimizeDeps: {
    // Pre-bundle the office renderers instead of discovering them on the first
    // office-file click. They are large CommonJS libraries (SheetJS alone ~1MB),
    // and vite's on-demand "new dependencies optimized" path FULL-PAGE-RELOADS
    // when it finds them mid-session — which drops the preview that just
    // mounted, and made the browser tests flake on whichever office spec ran
    // first in a cold run.
    // katex: the notes editor's math rendering, imported the first time a note holds math.
    include: ['xlsx', 'docx-preview', 'pptx-preview', 'pdfjs-dist', 'katex'],
  },
  build: {
    outDir: '../dist/web/static',
    emptyOutDir: true,
    // The hash in a built file's name can spell no word (see the module).
    rollupOptions: hexAssetNames,
  },
  worker: { rollupOptions: hexAssetNames },
});
