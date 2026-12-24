/**
 * The measured slow-test list — files that take >2s and therefore cannot live in
 * the fast feedback tier (`npm run test:quick`).
 *
 * This list is DATA, not judgement: it was produced by running the whole suite
 * with `--reporter=json` and taking every file whose wall-clock exceeded 2000ms
 * (2026-07-25). Slowness here is almost always "this file starts a real process"
 * — a local daemon, a `claude` CLI, an ssh preamble, a git subprocess — or waits
 * on a real timeout. Those are exactly the tests that must still run, just not on
 * every keystroke.
 *
 * Keeping it in one module (rather than inline in a config) means:
 *   - `test:quick` excludes it, and
 *   - `test:slow` includes EXACTLY it,
 * so the two tiers are complementary by construction and no file can silently
 * fall out of both. tests/setup/quick-tier.test.ts asserts that partition.
 *
 * Maintenance: re-measure rather than hand-edit. See docs/reference/testing-pipeline.md.
 */

/**
 * NOTE (2026-07-26): tests/web/routes/sessions.test.ts left this list — it went 60s
 * -> 1.1s. Two of its tests each burned the full 30s WAIT_TIMEOUT_MS in
 * src/web/routes/sessions.ts's /execute handler waiting for a SESSION_START that no
 * subscriber would ever answer (the tests literally assert
 * `bus.has('session-runner') === false` first). That fix is a ONE-LINE early bail in
 * the route and is NOT committed here, because sessions.ts has uncommitted work from
 * another agent. If this file creeps back to 60s, that guard was lost.
 */

import { panelDrawSources } from './panel-draw-sources.js'

/** Files measured >2s. Paths are repo-root-relative, matching vitest's include/exclude. */
export const SLOW_TEST_FILES = [
  // ── Spawns a real `claude` CLI / local daemon (the heavyweights) ────────────
  // Was 278s — 80% of the old "unit" tier in one file. Two fixes, both root causes:
  // (a) no daemon existed to spawn sessions, so 44 tests threw on construction and
  // 14 more sat out a 15s timeout; a file-level MockDaemon fixed that. (b) an
  // unconditional 200ms sleep in afterEach x 133 tests, plus three flat 1.5-3s
  // sleeps waiting out an anti-loop window. Now 48s, and still here because it
  // spawns real mock-CLI processes.
  'tests/providers/claude-code-session.test.ts', // 48s
  // Builds an index of 1,500 notes twice (a note at a time, then in batches) to compare the log each writes.
  'tests/core/notes-index-rebuild-writes.test.ts', // 24-37s
  'tests/providers/local-daemon.test.ts', // 41s
  'tests/providers/local-daemon-session-e2e.test.ts', // 29s
  'tests/providers/net-restart-e2e.test.ts', // ~160s at load 100: three daemons and real walnut-nets a case, across a daemon restart (net_survives_restart)
  'tests/providers/claude-stream-partial.e2e.test.ts', // 11s
  'tests/providers/acp-worker.test.ts', // 9s
  'tests/providers/pi-acp-bundle.test.ts', // 6.5s
  'tests/providers/session-io.test.ts', // 2.5s (was 9s — dead RemoteIO suites + afterEach sleep)
  // 3-5s: compiles desktop/SessionHost.swift once (the same file Walnut.app is
  // built from) and runs it — the only way to ask macOS who it holds responsible
  // for the processes below it.
  'tests/providers/session-host-native.test.ts',
  'tests/core/calendar-bridge-native.test.ts', // compiles the calendar protocol twice with swiftc
  'tests/core/reader-bridge-native.test.ts', // ~18s: compiles walnut-reader.swift twice with swiftc
  'tests/providers/acp-daemon.test.ts', // 7s
  // Starts real worker processes (built from source by tests/helpers/acp-worker-bundle.ts).
  'tests/providers/acp-straggler-sweep.test.ts',
  'tests/providers/session-background-workflow.test.ts', // 0.3s (was 5s — afterEach sleep was 90% of it)
  'tests/providers/daemon-transport-unit.test.ts', // 3s
  'tests/providers/daemon-triggers.test.ts', // ~35s: real daemon + real check processes on a 5s clock
  'tests/integration/trigger-checked-replay-twins.test.ts', // ~260s measured: the real daemon, offline checks, reboots and failure recovery
  'tests/integration/trigger-unsent-checks-daemon.test.ts', // ~72s measured: the real daemon checks on its 10s clock with no server, then a restart
  'tests/integration/trigger-host-delivery-daemon.test.ts', // ~60s: the daemon, real sessions, waits out the host grace and the 5s tick
  'tests/providers/remote-session-manager-session-state.test.ts', // 2s
  'tests/integration/agent-gateway.test.ts', // ~10s — real daemon per test + a 2s hub timeout
  'tests/integration/host-server-twins.test.ts', // ~40s: the daemon as a process, a 5s restart backoff, a daemon restart each
  'tests/integration/plugin-jobs-twins.test.ts', // ~30s: the daemon as a process runs plugin jobs, a 5s restart backoff, a 3s every job, a daemon restart each
  'tests/integration/bridge-stream-twins.test.ts', // ~20s: the daemon as a process dials a /bridge, streams to the primary (WP13)
  'tests/integration/replica-front-twins.test.ts', // ~4 min: the daemon supervises a real `web --replica` (tsx), a 6s quiet window, a crash loop to the fallback
  'tests/integration/clock-routine-twins.test.ts', // ~7 min: the daemon as a process, clock slots, daemon restarts, replays until acked, routine runs the host starts
  'tests/integration/journal-v2-twins.test.ts', // ~3 min: the daemon as a process, SIGKILL and reboot, a 1fe1fd194 daemon, 1,000 appends, a 30s quiet window
  'tests/integration/replica-local-routes-twins.test.ts', // the daemon as a process, the real startServer as its host replica, a 13 MB copy
  'tests/integration/note-journal-twins.test.ts', // the daemon as a process, a follower and a session saving one note, 120 autosaves, a drain (WP11)
  'tests/core/offline-merge/notes-property.test.ts', // ~90s: 1,000 seeded runs, three drain orders each, every one in a fresh temp vault (WP11)
  'tests/core/loop-sqlite-budget.test.ts', // ~2.5 min (load 80; ~4 min at load 130): builds a home of a real user's size (8,344 sessions, 8,930 tasks, a 22,000-doc index) and holds every store's loop SQLite to the budget
  'tests/core/host-replica-loop-sqlite-budget.test.ts', // ~15s (load 55): builds a host replica's store of a busy dev host's size (8,300 sessions, 45 MB of payload) and holds its loop SQLite to the budget
  'tests/core/session-write-loop-hold.test.ts', // ~50s: a child process drives every session write once with a slow disk under the store's WAL (walslow preload) and holds the loop to 50 ms per write
  'tests/core/slow-call-sampler.test.ts', // ~47s alone (2026-12-22, the higher of two runs alone, 44728 and 46842 ms, 1-min load 65 to 72): stand-in samplers on the real clock; each long-call case holds the loop thread in SQLite until the stand-in step it needs. Its pure tests are in tests/core/slow-call-sampler-verdict.test.ts (quick tier)
  'tests/core/search-loop-reads.test.ts', // ~2 min (load 150): builds a 22,000-doc search index, empties the OS cache and holds a search's loop thread to no index read and the loop budget
  'tests/core/search-task-update-writes.test.ts', // ~1 min: 3,000 real-size tasks indexed through the wiring, each kind of task:updated measured in WAL bytes
  'tests/core/search-replica-loop-sqlite-budget.test.ts', // a follower's search copy of a host's size (22,000 docs, all stamped) at a start, its stamps read with the file out of the OS cache, held to the loop budget
  'tests/core/session-store-boot-budget.test.ts', // ~2 min (load 65): builds a leader's session store of a real user's size (8,344 sessions), starts the real server with its file cold and holds its loop SQLite to the budget; the start holds the worker 30 to 34 s of CPU without a turn (on trunk too): the one-session-per-task split (sessions/split-multi-session-tasks.ts) detaches the fixture's 6,258 extra sessions (4 a task) one awaited write after another, with no turn between (BootRun.driveHold)
  'tests/core/session-store-boot-budget-host.test.ts', // ~1 min (load 65): the same for a host replica's store of a busy dev host's size (8,300 sessions, 45 MB of payload)
  'tests/core/session-prompt-memo-interleave-long.test.ts', // the long run of session-prompt-memo-interleave.test.ts: 6 seeds of 300 steps, the memo on and off, two processes on one store
  'tests/web/session-audit-stop.test.ts', // ~40s: starts the real server and stops it, the audit append held until the stop waits in its step
  'tests/core/session-prompt-strip-random.test.ts', // ~70 s: a store of a real user's size built, then three seeds of random writes beside the strip pass and a model of the pass before
  'tests/core/completed-task-sessions-boot-budget.test.ts', // ~30s (load 100): builds the session and task stores of a real user's size (8,344 sessions, 8,930 tasks, each session linked by a task) and holds the start's pass over the sessions of COMPLETE tasks to the loop budget
  'tests/core/notes-index-loop-budget.test.ts', // ~45s (load 80): builds a vault of 9,500 notes (34 MB) and 1,500 attachments (60 MB of text), runs a start with the file cold and the notes routes, holding every call on the notes index to the loop budget
  'tests/core/task-store-boot-load-budget.test.ts', // ~15s (load 60): builds a task store of 8,853 rows (35 MB of text) and holds a host replica's boot load to the loop budget, its file cold
  'tests/core/task-store-boot-load-turns.test.ts', // ~10s (load 100): builds a task store sized to 100 ms of decoding (3,000 to 24,000 rows) and holds the boot load's decode slices to at least 7 ms each on a busy loop
  'tests/core/org/threads-boot-read-budget.test.ts', // ~35s (load 80): builds a Threads database of 227 nodes (13 M chars of JSON, one node 2.4 M) and holds a server's first read of every node to 50 ms of the loop at once, over 27 restarts
  'tests/core/org/threads-boot-read-fuzz.test.ts', // ~490s (load 65 to 85): builds the same Threads database and runs 200 seeded mixes of reads, writes, the sweep, files changed outside and a stop during the boot read, each beside the same changes with every node loaded in place
  'tests/core/org/threads-boot-read-start.test.ts', // ~95s to 150s (load 65 to 120): builds the same Threads database and runs two real startServer on it: the boot read armed once the instance lock is held, no thread's or message's body read on the loop from the start until every node was read, and no read of every node beside a living server it took over from
  'tests/core/task-store-leader-boot-budget.test.ts', // ~70s (load 60): builds a task store of 8,853 rows (35 MB of text) and runs a real startServer on it, its file cold, holding the task store's calls to the loop budget
  'tests/core/task-store-leader-boot-budget-wal.test.ts', // ~70s (load 60): the same start with a WAL over the checkpoint threshold left behind (1,000 to 4,000 pages)
  'tests/core/task-store-repair-warmup.test.ts', // ~10s (load 100): builds the same task store, its file cold, and holds every batch of the start's row repairs to no byte fetched from storage on the loop thread
  'tests/web/static-mirror-start-loop.test.ts', // ~70s (load 100): writes a build of 875 files (40 MB) and a mirror of 6 more, runs a real startServer and holds the web-asset mirror's refresh to the loop budget
  'tests/core/session-channel/host-start-loop.test.ts', // ~1 min (load 80): fills a host replica's store of a busy dev host's size (8,300 sessions) and holds the session side's start (the emitter's whole rows, the fact log's open and compaction) to the loop budget
  'tests/providers/cron-replay-restart-real-size.test.ts', // ~45 s (load 180): writes 48 session streams of a busy dev host's size (844 MB), runs a process manager's start over them six times and holds its cron metadata replay to no stream read again after a restart, the start's read allowance, and the loop budget
  'tests/core/session-channel/host-own-rows-loop.test.ts', // ~1 min: a host replica's store of a busy dev host's size, its 872 own rows given 20 KB spawn prompts, and the read of them whole held to the loop budget
  'tests/core/session-channel/rows-parts-loop.test.ts', // ~3 min: a host replica's store of a busy dev host's size, its 872 own rows given 20 KB spawn prompts, sent in parts to a leader in another process, each end's loop held to the loop budget (the leader's through its leader side and door, the write lock held 200 ms mid-send)
  'tests/core/leader/permit/model-check.test.ts', // ~6 min: about 1,300 seeded 15-minute schedules of the write permission (op sends, two processes a machine), safe and with each safety part removed
  'tests/core/leader/permit/instance.test.ts', // ~11s: the instance lock between real processes (a crash, SIGSTOP past the stale time)
  'tests/core/leader/permit/net-slow-witness.test.ts', // ~3s: 10-minute simulated leaders with one slow witness, through the real network transport
  'tests/core/leader/switch/promote-daemon-runtime.test.ts', // a real daemon (on bun) writing in a home promoted twice around it
  'tests/core/leader/switch/witness-route.test.ts', // real leader doors on loopback sockets, witness records on disk
  'tests/core/leader/switch/witness-twin.test.ts', // a real host daemon runtime in a bun process relaying the leader's stream to a real leader door
  'tests/core/leader/switch/witness-setup.test.ts', // real witness doors on loopback sockets, three machines' records on disk
  'tests/core/leader/switch/witness-link-gate.test.ts', // a real permit runtime, the daemon link spied on, loopback witness doors
  'tests/core/leader/switch/witness-holder-only.test.ts', // real permit runtimes over loopback host-service doors with the experiment off, stand-downs waited on
  'tests/core/leader/switch/witness-reader.test.ts', // a real permit runtime over three remote witness doors, and the route that reads them
  'tests/core/leader/switch/witness-transport.test.ts', // three witness machines on loopback sockets: a permit client over real HTTP, the renew round trip measured
  'tests/core/leader/switch/witness-door.test.ts', // three direct witness doors behind TLS on loopback: a permit client over them, every refusal, the renew round trip measured
  'tests/core/leader/switch/witness-ways.test.ts', // three witness machines on loopback sockets: way a and way c on one record
  'tests/core/leader/switch/retake-after-handover.test.ts', // ~70s: a real permit runtime waits out a handover's 30 s holds at two witnesses, one out of reach; a handover and its cancel that did not stand
  'tests/core/leader/permit/change-repair.test.ts', // ~4s: 35 ten-minute schedules of candidates racing for the permission (back-off)
  'tests/core/offline-merge/notes.test.ts', // ~3s: two 1 MB merges in a worker thread under the stall recorder, one waits out the 2 s deadline (WP11)
  'tests/integration/replica-ask-twins.test.ts', // the daemon as a process, mock CLIs spawned from the spawn template, a resume, ten asks an hour
  'tests/providers/follower-owner-scope-twins.test.ts', // the daemon as a process, two Walnuts and mock CLIs (WP6 owner scope)
  'tests/core/cloud-setup/cli-exec.test.ts', // real shell/node subprocesses
  'tests/providers/daemon-connection-upload-fake-ssh.test.ts', // ~5s idle, ~20s at load 27: a stand-in ssh process per chunk, ~90 of them
  'tests/utils/file-lock-multiprocess.test.ts', // ~1.5s idle, 3s+ under load: four real locker processes
  'tests/core/self-update/install-lock-multiprocess.test.ts', // updater processes and install.sh runs on one root
  'tests/core/self-update/startup-update-wait.test.ts', // a real process waits out a 1.5 s detached install
  'tests/integration/cloud-setup-e2e.test.ts', // real cloud-mode HTTP server + git sync

  // ── Real git subprocesses (repo creation, history rewrite, packing) ─────────
  'tests/integrations/git-compaction.test.ts', // 67s
  // ~21s: a fake slow git on PATH (1s per step) and a step cut at its deadline.
  'tests/integrations/git-compaction-recovery-async.test.ts',
  // 13-19s per test at idle load: 5 real repos + a bare hub, ~480 real commits,
  // a force-with-lease push, and a gc. It sat in the quick tier
  // straddling that tier's 15s timeout, so which of its tests failed shifted run
  // to run — a margin, not a logic bug. Measured, not guessed.
  'tests/integrations/git-compaction-remote.test.ts', // 13-19s
  'tests/integrations/git-sync.test.ts', // 11s
  'tests/integrations/git-sync-mass-revert-guard.test.ts', // many real repos and commits
  'tests/integrations/git-sync-health.test.ts', // 6s: real repos, commits and ls-files
  'tests/core/plugins/linked-checkout.test.ts', // 4s: bare origin + publisher + linked clone
  'tests/providers/git-commit-core.test.ts', // ~46s at load 200: ~15 temp repos, hooks, bare remotes, real pushes
  'tests/providers/git-commit-twin-parity.test.ts', // ~2.5s at load 200: two temp repos + the full source-twin build
  'tests/providers/turn-snapshot-core.test.ts', // ~24s: 32 tests, each on its own temp repo with real snapshot refs
  'tests/providers/workspace-core.test.ts', // 10-19s: real git worktrees and provider processes in temp dirs
  'tests/providers/workspace-core-recheck.test.ts', // ~8s: real worktrees, bare remotes, fetches and the provider process
  'tests/providers/daemon-workspace-twins-e2e.test.ts', // 6-15s: boots the daemon and makes real worktrees
  'tests/providers/daemon-standalone-no-bash.test.ts', // ~2.5s: boots the daemon twice and starts a shim CLI under it

  // ── Real HTTP server + session plumbing ────────────────────────────────────
  'tests/scripts/devprod-render-check.test.ts', // ~25s — launches a headless Chromium per verdict
  'tests/scripts/cloud-ensure-harness.test.ts', // ~75s: 67 tests, mostly real runs of the harness script and setup.sh blocks (bash + node) in a sandbox
  'tests/scripts/companion-launch.test.ts', // ~13s: the companion launcher as a real process, with trial deadlines and signal waits
  'tests/scripts/release-promote-steps.test.ts', // ~10-40s: the release job's steps against a bare origin, real git pushes
  'tests/scripts/test-layers-run.test.ts', // ~5-10s: real vitest runs of a scratch project (the layer runner's verdicts, the duration reporter)
  'tests/scripts/install-sh.test.ts', // ~40s: 20 cases of real install.sh runs against a local release server, under sh and dash
  'tests/scripts/cli-fast-bytecode.test.ts', // ~5-15s: bun builds the real dist/cli-fast.js (20 MB), then a dozen CLI runs of it
  'tests/scripts/file-distribution.e2e.test.ts', // builds the real compiled file at two versions (minutes; cached by content), then install.sh, npm and self-update end to end
  'tests/scripts/test-baseline-shard-cut.test.ts', // ~5-15s: three real nested vitest runs, checking the gate's --shard cut
  'tests/lib/hybrid-search-embed-worker-process.test.ts', // ~5-15s: real node hosts and workers through tsx
  'tests/lib/hybrid-search-diff-writes-walk-long.test.ts', // minutes: the diff writer's long random walk, three seeds of 3000 steps over 600 docs
  'tests/core/search-replica-walk-long.test.ts', // minutes: the search copy's long random walk, three seeds of 400 rounds over 400 docs
  'tests/core/components/features.test.ts', // ~5-10s: packs the real component archives (gzip -9 of ~55 MB) and installs them
  'tests/providers/daemon-isolated-exit-reap-twins.test.ts', // ~15s: the daemon exits with live sessions; one case waits out the 5s SIGINT grace
  'tests/providers/daemon-link-liveness-twins-e2e.test.ts', // ~35s: the daemon, the bridge silence watchdog and the trusted-client keepalive on sub-second clocks
  'tests/providers/daemon-bridge-slow-link-twins-e2e.test.ts', // ~55s: three daemon runtimes, a 1 MB read across a rate-limited bridge link, and a dead link's teardown
  'tests/providers/daemon-bridge-wss-twins-e2e.test.ts', // ~15s: three daemon runtimes dialing wss://localhost with a certificate made by openssl at runtime
  'tests/providers/history-ready-twins-e2e.test.ts', // not measured yet: compiles the daemon binary (two entries) and boots three daemon runtimes
  'tests/web/routes/bug-report.test.ts', // 5s
  'tests/web/routes/task-hook-maintainer.test.ts', // 5s
  'tests/web/routes/chat-plan-mode.test.ts', // 5s
  'tests/web/routes/chat-engine-provider.test.ts', // 9s — boots a server per engine flag
  'tests/web/routes/producers-engine-provider.test.ts', // 17s — boots a server per producer × engine flag
  'tests/web/routes/api-v1-lane-engine.test.ts', // boots a server per test × engine flag (SSE contract)
  'tests/web/routes/chat-task-context.test.ts', // 3.3s
  'tests/web/routes/notes-v2.test.ts', // 2s
  'tests/web/routes/api-v1-notes-extras.test.ts', // real QMD note indexing
  'tests/web/routes/sessions-compare-modes-diverge.test.ts', // 2s
  'tests/web/routes/sessions-git-diff.test.ts', // 2s
  'tests/web/routes/companion-bases-wiring-cloud.test.ts', // 2s: the real startServer in CLOUD_MODE, a copy round over /bridge/replica (WP13)
  'tests/web/human-inbox-routes.test.ts', // boots a real server (route mount + ops parity)
  'tests/web/repo-size-recovery.test.ts', // ~70s: two real server boots, each waiting out one 30s git tick for the size sentinel
  // Boots a real server + a real notes vault and waits on the debounced notes
  // indexer, so it is seconds by construction rather than by accident.
  'tests/integration/tracking-note-ops.test.ts',

  // ── Real timers / pollers / plugin discovery ───────────────────────────────
  'tests/unit/subagent-poller.test.ts', // 15s
  'tests/core/session-hooks-triage-debounce.test.ts', // 9s
  'tests/core/stt-mlx-daemon-health.test.ts', // 11s: fake mlx daemons on real ports, slow-probe timings
  'tests/core/plugin-sources.test.ts', // 3s
  'tests/core/stt-daemon-source-stdin.test.ts', // 3s: spawns fake python daemons on real ports
  // 26k heart-rate buckets into a real SQLite store, then a full materialize drain.
  'tests/core/health/perf.test.ts', // 3.6s
  // Real inspector profiler around a real 1.8s loop block, on the 1s probe cadence.
  'tests/core/stall-recorder-profile.test.ts', // 4s
  // The stall recorder's hold span on real CPU: CPU burns up to 1.2 s, and a
  // running recorder through real 2 to 3 s stops of its loop, three runs each.
  'tests/core/stall-recorder-running.test.ts', // 30-33s
  // A host replica: the real startServer in-process with the replica env (WP1).
  'tests/replica/leader-door.test.ts',
  'tests/replica/env-scrub.test.ts',
  'tests/replica/search-helper-credential.test.ts', // ~25s: the real startServer as a host replica, and a stand-in CLI child
  'tests/replica/route-table-coverage.test.ts', // ~7s: boots the real startServer as a host replica to walk its routes
  'tests/web/api-v1-callers-exist.test.ts', // ~20s: boots the real startServer to walk its routes against every /api/v1 caller
  // The WP4 copies: 5,000 session rows through the real follower route into a real SQLite copy.
  'tests/core/replication/sessions-scale.test.ts',
  // A real `sleep` child whose pid the copied rows name (it must survive every process path).
  'tests/core/sessions/replica-process-guard.test.ts',
  // WP14: logs.tail and the running log cap on the daemon as a process (~30s).
  'tests/integration/replica-logs-twins.test.ts',
  // The companion's build door on a real tree: the host install script with real npm, real smoke boots.
  'tests/core/companion-build-box.test.ts',
  'tests/web/routes/bridge-build.test.ts', // ~3s: one real install through the route
  'tests/web/routes/bridge-build-cloud.test.ts', // ~3s: the real CLOUD_MODE startServer
  // 20k+ croner next-run comparisons against the shared schedule core (croner's own cost).
  'tests/core/cron/schedule-equiv.test.ts', // ~11s
  // Real process managers, two or three a seed, killed at a moment of the plan (40 seeds by default).
  // Its plans run on a model with no process in the quick tier: tests/providers/host-exec-kill-model.test.ts.
  'tests/providers/host-exec-kill-fuzz.test.ts',
  // The cases of host-script-gate.test.ts that need a process manager to die: each starts one or two.
  'tests/providers/host-script-gate-killed.test.ts',
  // Real chat panels mounted with real React under the app's providers, on a DOM: each loads most of the web app once.
  'tests/web/session-panel-draws.test.ts', // ~25s of tests on a host at twice its cores in load (2026-12-18, on the rig's own clock; ~160s while it waited out each hold on the real one): every kind of click that is not a chat's own, each read for what it draws in every panel
  'tests/web/session-panel-draws-random.test.ts', // ~18s there (~140s on the real clock): three seeds of 40 random steps on a page of its own each, the same rule after every step
  // The real task store mounted with real React, every module fresh for each test
  // (tests/helpers/typing-list-store.ts). Measured on a dev host at load 100 (2026-12-17).
  'tests/web/typing-holds-list-writes.test.ts', // ~9s: four cases wait on React's own scheduler in real time
  'tests/web/typing-holds-list-writes-random.test.ts', // ~14s: 24 seeds, each run twice on a fresh store
  // The model of a typing burst on React's own scheduler: real time by design (a burst past the
  // hold's 30 s bound, and the moments a key can still be slow). Its draw counts are the gate.
  'tests/web/typing-burst-key-times.test.ts',
] as const

/**
 * Slow-tier guards a land runs when it changes a file they guard (scripts/test-layers.mjs scopedLayer:
 * the land layer takes a slow-tier file only when the change touches it otherwise, and main's CI runs
 * the slow tier after the land). Each lists the source files whose code its verdict judges; each runs
 * once (retry: 0 in the test itself). 2026-12-14: once the three start guards moved to the slow tier,
 * no land that changed the stores or the start ran them.
 */
const SESSION_START_SOURCES = [
  'src/core/session-tracker.ts', 'src/core/session-db.ts', 'src/core/session-store-load.ts',
  'src/core/session-health-monitor.ts', 'src/core/sessions/judge-of.ts', 'src/core/session-channel/leader-boot.ts',
  'src/lib/sqlite-read-worker.ts', 'src/web/server.ts', 'src/core/sqlite-loop-budget.ts', 'src/core/blocking-calls.ts',
  // What the drives run besides: the prompt maintenance and its gate, the one-session-per-task split,
  // the command gate and the link it holds, the host's copy round, the late indexes, the timing hooks.
  'src/core/session-prompt-jobs.ts', 'src/core/session-prompt-gate.ts', 'src/core/sessions/split-multi-session-tasks.ts',
  'src/core/sessions/one-session-per-task.ts', 'src/core/sessions/session-command-gate.ts', 'src/providers/daemon-connection.ts',
  'src/core/replication/kinds/sessions.ts', 'src/lib/sqlite-late-index.ts', 'src/lib/sqlite.ts',
] as const
/** What the leader start guards of the task store run (tests/helpers/leader-boot-guard.ts): a change to one runs both. */
const TASK_LEADER_START_SOURCES = [
  'src/core/task-db.ts', 'src/core/task-manager.ts', 'src/lib/sqlite-read-worker.ts', 'src/web/server.ts',
  'src/core/sqlite-loop-budget.ts', 'src/core/blocking-calls.ts', 'src/core/sqlite-wal-checkpoint.ts',
  'src/core/task-store-load.ts', 'tests/helpers/leader-boot-guard.ts',
] as const
/**
 * What both guards of the Threads store's boot read run: the store's own files, its doors, what gives the read
 * its slice and its turns of the loop (task-store-load.ts), and the helpers that measure.
 */
const THREADS_BOOT_READ_SOURCES = [
  'src/core/org/threads-sync.ts', 'src/core/org/threads-db.ts', 'src/core/org/threads-boot-arm.ts', 'src/core/org/threads-store.ts',
  'src/core/org/threads-backend.ts', 'src/core/read-scope.ts', 'src/lib/sqlite-read-worker.ts', 'src/core/sqlite-loop-budget.ts',
  'src/core/blocking-calls.ts', 'src/core/task-store-load.ts',
  'tests/helpers/real-size-home.ts', 'tests/helpers/loop-sqlite-verdict.ts', 'tests/helpers/threads-body-reads.ts',
] as const
/**
 * What the two guards of a killed process manager judge: every source of a detached run's start,
 * end and adoption, and the process and plans they run them on.
 */
const DETACHED_RUN_SOURCES = [
  'src/providers/host-exec-core.ts', 'src/providers/host-exec-adopt.ts', 'src/providers/host-exec-job.ts', 'src/providers/host-exec-recall.ts',
  'src/providers/host-script-detached.ts', 'src/providers/host-script-core.ts', 'src/providers/detached-run.ts', 'src/providers/detached-registry.ts',
  'tests/helpers/host-exec-core-proc.ts', 'tests/helpers/host-exec-core-proc-client.ts', 'tests/helpers/own-process-group.ts',
] as const
/** What the typing hold of the task list is made of: a change to one runs both of its guards. */
const TYPING_HOLD_SOURCES = [
  'web/src/hooks/useTasks.ts', 'web/src/hooks/useHeldWhileTyping.ts', 'web/src/utils/typing-now.ts',
  'web/src/contexts/TasksContext.tsx', 'web/src/hooks/task-list-merge.ts', 'tests/helpers/typing-list-store.ts',
  // What the hold stands on: when leaving and the bound take effect, what a text box is, the
  // refs the store's writes read, the log line of a write that waits, and React itself (a new
  // React may order two writes of one state otherwise: web/package.json).
  'web/src/utils/after-paint.ts', 'web/src/utils/focus-unless-typing.ts', 'web/src/hooks/useCommittedRef.ts',
  'web/src/utils/list-write-waiting.ts', 'web/src/utils/frame-cause.ts', 'web/package.json',
] as const
export const SLOW_GUARD_SOURCES: Readonly<Record<string, readonly string[]>> = {
  'tests/providers/host-exec-kill-fuzz.test.ts': [...DETACHED_RUN_SOURCES, 'tests/helpers/host-exec-kill-plan.ts'],
  'tests/providers/host-script-gate-killed.test.ts': [...DETACHED_RUN_SOURCES, 'tests/helpers/detached-gate-probe.ts', 'tests/helpers/detached-gate-holder.ts'],
  'tests/web/typing-holds-list-writes.test.ts': TYPING_HOLD_SOURCES,
  'tests/web/typing-holds-list-writes-random.test.ts': TYPING_HOLD_SOURCES,
  'tests/web/typing-burst-key-times.test.ts': TYPING_HOLD_SOURCES,
  'tests/core/session-store-boot-budget.test.ts': SESSION_START_SOURCES,
  'tests/core/session-store-boot-budget-host.test.ts': SESSION_START_SOURCES,
  'tests/core/completed-task-sessions-boot-budget.test.ts': [
    'src/core/session-tracker.ts', 'src/core/session-db.ts', 'src/core/task-manager.ts', 'src/core/sessions/task-complete-stop.ts',
    'src/core/sqlite-loop-budget.ts', 'src/core/blocking-calls.ts', 'src/lib/sqlite.ts',
  ],
  'tests/core/task-store-leader-boot-budget.test.ts': TASK_LEADER_START_SOURCES,
  'tests/core/task-store-leader-boot-budget-wal.test.ts': TASK_LEADER_START_SOURCES,
  'tests/core/task-store-repair-warmup.test.ts': [...TASK_LEADER_START_SOURCES, 'src/lib/sqlite.ts', 'tests/helpers/real-size-home.ts'],
  // The Threads store's boot read: the worker's read of every node's rows, the decode in slices on the loop, and the
  // store's doors the first pass reads through. Its arm is set by hand there, so it runs no line of server.ts.
  'tests/core/org/threads-boot-read-budget.test.ts': [...THREADS_BOOT_READ_SOURCES, 'tests/helpers/threads-base-load.ts'],
  // The same on a real startServer: what arms it, when (after the instance lock and the check for another holder
  // of the database) and with which hold (the server a handover took over from, while its process lives), and what
  // could read a node's rows on the loop before or beside it: the start's own steps, and the passes over every node.
  'tests/core/org/threads-boot-read-start.test.ts': [
    ...THREADS_BOOT_READ_SOURCES, 'src/web/server.ts', 'src/core/instance-lock.ts', 'src/web/handover/server-glue.ts', 'src/utils/process.ts',
    'src/core/org/thread-follow.ts', 'src/core/org/thread-answers.ts', 'src/core/org/thread-reply.ts', 'src/core/org/node-view.ts',
    'src/core/boards/choice-threads.ts', 'src/core/human-inbox/letter-threads.ts', 'src/core/search/thread-index.ts', 'src/core/user-status-sync.ts',
  ],
  'tests/web/static-mirror-start-loop.test.ts': ['src/web/static-mirror.ts', 'src/web/static-mirror-eviction.ts', 'src/web/static-mirror-generations.ts', 'src/web/server.ts'],
  'tests/core/notes-index-loop-budget.test.ts': [
    'src/core/notes-index.ts', 'src/core/notes-indexer.ts', 'src/core/attachment-text.ts', 'src/web/routes/notes-v2.ts',
    'src/core/mention-sources/notes-source.ts', 'src/core/mention-sources/run.ts', 'src/lib/sqlite-read-worker.ts',
    'src/core/sqlite-loop-budget.ts', 'src/core/blocking-calls.ts', 'src/lib/sqlite.ts', 'src/lib/sqlite-late-index.ts',
  ],
  'tests/core/session-channel/host-start-loop.test.ts': ['src/core/session-channel/host-emitter.ts', 'src/core/session-channel/fact-log.ts', 'src/core/session-channel/start-budget.ts', 'src/providers/loop-budget.ts'],
  'tests/providers/cron-replay-restart-real-size.test.ts': [
    'src/providers/daemon-cron-replay.ts', 'src/providers/daemon-cron-metadata.ts', 'src/providers/daemon-session-tailer.ts',
    'src/providers/session-tailer.ts', 'src/providers/registry-writer-core.ts', 'src/providers/loop-budget.ts',
    'src/core/sqlite-loop-budget.ts', 'tests/helpers/cron-replay-streams.ts',
  ],
  'tests/core/session-channel/host-own-rows-loop.test.ts': ['src/core/session-channel/host-boot.ts', 'src/core/session-channel/start-budget.ts', 'src/core/session-tracker.ts', 'src/core/session-db.ts', 'src/providers/loop-budget.ts'],
  // Every file its verdicts judge: the live case the log's writes, compaction and FACT_WRITE_BYTES, each
  // facts frame's making and rebuild (lean-records, record-text), the leader's row writes and lock wait
  // (session-db), every slice's clock (loop-budget), and the guard's own far side, fixture and clocks.
  'tests/core/session-channel/rows-parts-loop.test.ts': [
    'src/core/session-channel/channel.ts', 'src/core/session-channel/leader-apply.ts', 'src/core/session-channel/leader-side.ts', 'src/core/session-channel/host-door.ts',
    'src/core/session-tracker.ts', 'src/core/session-channel/start-budget.ts', 'src/core/session-channel/fact-log.ts', 'src/core/session-channel/lean-records.ts',
    'src/core/session-channel/record-text.ts', 'src/core/session-db.ts', 'src/providers/loop-budget.ts',
    'tests/helpers/rows-parts-far-side.ts', 'tests/helpers/real-size-home.ts', 'tests/helpers/loop-sqlite-verdict.ts', 'tests/helpers/turn-diag.ts', 'tests/helpers/thread-cpu.ts',
  ],
  // What the chat panel draw guards judge: every module a mounted panel reaches and every one
  // their rig loads above it, read from the imports when asked for (panel-draw-sources.ts; some
  // 1,700 files, so not written out here). 2026-12-18: a click on the rail ran the body of every
  // open chat because of a read in one of these.
  get 'tests/web/session-panel-draws.test.ts'() { return panelDrawSources() },
  get 'tests/web/session-panel-draws-random.test.ts'() { return panelDrawSources() },
}

/**
 * Directories that are heavy END TO END — every file inside starts a server or a
 * browser, so the quick tier skips the whole directory instead of enumerating it.
 * (tests/e2e is 97/103 heavy; tests/commands is 2/2; tests/mcp starts a real
 * server + an in-process MCP client pair, ~13s.)
 */
export const SLOW_TEST_DIRS = ['tests/e2e/**', 'tests/commands/**', 'tests/mcp/**'] as const
