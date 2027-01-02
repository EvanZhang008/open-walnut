/**
 * Vitest globalSetup — runs once before any test file in the worker pool.
 *
 * Sets WALNUT_HOME, WALNUT_DAEMON_DIR and NODE_ENV so that even child forks
 * (which inherit process.env) never resolve to the production ~/.open-walnut/
 * directory or the production /tmp/open-walnut/ runtime directory.
 *
 * This is Layer 1 of the production-data protection stack:
 *   L1: globalSetup env propagation (this file)
 *   L2: assertNotProductionPath() in constants.ts
 *   L3: hardcoded-path fixes in scripts/
 *   L4: lint grep guard
 *
 * ⚠️ WALNUT_DAEMON_DIR used to be left UNSET here, which isolated the data dir
 * but NOT the runtime dir. constants.ts derives LOG_DIR, SESSION_STREAMS_DIR and
 * IMAGES_DIR from `WALNUT_DAEMON_DIR || '/tmp/open-walnut'`, so all ~125 test
 * files that call startServer() wrote their logs, session streams and images into
 * the PRODUCTION runtime dir alongside the live :3456 server. Consequences seen on
 * 2026-08-09: test-server log lines interleaved into
 * /tmp/open-walnut/open-walnut-<date>.log, which is the file every diagnostic in
 * CLAUDE.md's log toolkit reads — 43 test servers' background-loop output appeared
 * there as if it were production, making a real machine-starvation incident
 * unreadable and sending the investigation down the wrong path entirely.
 */
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { acquireTestSlot, releaseTestSlot } from './test-gate';
import { assertTestRuntime } from './runtime-deps';
import { assertNotOnWalnutDevHost } from './walnut-dev-host';
import { assertNoMachineHold } from '../../src/lib/machine-hold';
import { noteStartedByTask } from '../../src/providers/session-env';
import { VITEST_PROJECT_TMP_RULE, sweepStaleTmpDirs } from './stale-tmp';
// Shared with runtime-dir-isolation.ts (workers): one name, one sweep rule.
import { RUNTIME_DIR_PREFIX, isCallerChosenRuntime, pointsAtProductionRuntime, processDataHome } from './runtime-dir-choice';
import { stripGitRedirectEnv } from './git-env-isolation';
import { EXEC_GUARD_HOME_PREFIX, formatHit, unattributedHitsSince, unreadHitsOfRun, type ExecGuardHit } from './exec-guard-core';

// A suite an agent runs: its kills are held by its own guards (group-signal-ownership-guard.test.ts), and the
// daemons under test end sessions they started with a stripped env (src/providers/kill-guard-core.ts).
process.env.WALNUT_KILL_OWN_CHECK ??= 'the test suite, held by group-signal-ownership-guard';

/** When this run started, for the exec guard's unattributed-hit check at teardown. */
const RUN_STARTED_MS = Date.now();

export async function setup(): Promise<void> {
  // A walnut-dev host runs its tests in its container, never bare on the host (walnut-dev-host.ts).
  assertNotOnWalnutDevHost();

  // A machine on hold, or in its quiet night, starts no test run (src/lib/machine-hold.ts):
  // every config with this setup, the ones that set no worker budget too (fleet, live).
  assertNoMachineHold();

  // Before anything spawns git: an inherited GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE
  // outranks the `cwd` every git test passes, so the runner and its children would
  // address the launcher's repo (2026-09-20: a stray commit landed on main that way).
  // Workers get the same strip from the setupFile, which is the only channel that
  // reaches an already-forked one.
  stripGitRedirectEnv();

  // On bun only, and a bun that runs every file (runtime-deps.ts). The configs
  // that take no module interop setting (the frontend ones) are checked here.
  assertTestRuntime();

  // Machine-wide gate: a second concurrent vitest run queues instead of
  // stacking another ~8GB of fork workers (see tests/setup/test-gate.ts).
  await acquireTestSlot();

  const current = process.env.OPEN_WALNUT_HOME;

  // Runtime dir (logs / session streams / images) must be isolated too — it is a
  // SEPARATE env var from the data dir, and leaving it unset silently pointed every
  // test server at the production /tmp/open-walnut/. Done whatever data home the
  // caller chose, so a caller-supplied OPEN_WALNUT_HOME still gets runtime isolation.
  isolateRuntimeDir();
  isolateSpawnJournal();
  isolateTaskDirRoot();
  sweepRuntimeDirs();

  // This run gets a data home of its own, named for the runner's pid: in $TMPDIR, or in a
  // subdir of the home the caller chose (runtime-dir-choice.ts processDataHome). It used to be
  // one fixed dir every run on the machine shared, so the state a data home keeps across
  // restarts (update hold clocks, update records) leaked from one run into the next
  // (2026-12-11). Workers each move to a home of their own again (data-home-isolation.ts); this
  // one is for the runner and what it spawns.
  const testHome = processDataHome(current, process.pid, os.tmpdir());
  if (testHome) {
    // Emptied first: a killed runner with this pid may have left one.
    fs.rmSync(testHome, { recursive: true, force: true });
    fs.mkdirSync(testHome, { recursive: true });
    process.env.OPEN_WALNUT_HOME = testHome;
    sweepCallerHomes(path.dirname(testHome));
  }
  process.env.NODE_ENV = 'test';
}

/** Homes dead workers left in a home the caller chose ($TMPDIR's are in sweepRuntimeDirs). */
function sweepCallerHomes(root: string): void {
  if (path.resolve(root) === path.resolve(os.tmpdir())) return;
  const removed = sweepStaleTmpDirs([{ prefix: RUNTIME_DIR_PREFIX, pidFrom: 'name' }], root);
  if (removed.length > 0) console.log(`[runtime-dir] reclaimed ${removed.length} data home(s) left by dead test processes in ${root}`);
}

/**
 * Point WALNUT_DAEMON_DIR at a throwaway dir unless the caller already chose a
 * non-production one. Tests that need their own per-file runtime dir (the daemon
 * suites) still set it themselves and are left alone.
 *
 * This covers the RUNNER process and anything it spawns directly. Worker processes
 * get the same treatment from tests/setup/runtime-dir-isolation.ts (a setupFile),
 * because env set here does not reliably reach an already-forked worker. Both use
 * the same pid-suffixed shape so a daemon's `WALNUT_DAEMON_DIR + '-streams'`
 * sibling (see daemon-standalone.ts) also stays per-process.
 */
function isolateRuntimeDir(): void {
  const current = process.env.WALNUT_DAEMON_DIR;
  // Either production dir: the runner of a test run inside a Walnut session inherits its daemon's.
  if (!pointsAtProductionRuntime(current)) return;

  const testRuntime = path.join(os.tmpdir(), `${RUNTIME_DIR_PREFIX}${process.pid}`);
  // Emptied first: a killed runner with this pid may have left its port file there.
  for (const dir of [testRuntime, `${testRuntime}-streams`]) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(testRuntime, { recursive: true });
  process.env.WALNUT_DAEMON_DIR = testRuntime;
}

/**
 * Session daemons journal every CLI they start into ~/.open-walnut/local (see
 * SPAWN_JOURNAL in daemon-standalone.ts). Test daemons run under the real HOME,
 * and a mock spawn has no transcript in ~/.claude, so its line is pure noise in
 * the real journal. Unconditional (unlike isolateRuntimeDir): a caller that
 * already chose a runtime dir still gets its journal kept out of the real one.
 * Workers re-point it per pid in runtime-dir-isolation.ts; configs without that
 * setupFile inherit this runner-wide file.
 */
function isolateSpawnJournal(): void {
  if (process.env.WALNUT_SPAWN_JOURNAL) return;
  process.env.WALNUT_SPAWN_JOURNAL = path.join(os.tmpdir(), `${RUNTIME_DIR_PREFIX}${process.pid}`, 'spawn-journal.jsonl');
}

/**
 * Session daemons make each task's working directory under
 * ~/.local/state/open-walnut/tasks (src/lib/task-dir.ts), and test daemons run
 * under the real HOME. Point the root into the runner's runtime dir, and drop a
 * WALNUT_TASK_DIR inherited from the session that runs the tests, so no test
 * reads that session's directory as its own. Workers do the same per pid.
 */
function isolateTaskDirRoot(): void {
  // Which task runs these tests stays first, so that task alone can stop what they leave behind (kill-guard-core.ts).
  noteStartedByTask(process.env);
  delete process.env.WALNUT_TASK_DIR;
  if (!process.env.WALNUT_DAEMON_PREVIOUS_ROOT) {
    // The kept copies of a replaced daemon (local-daemon-replace.ts previousKeepDir) too.
    process.env.WALNUT_DAEMON_PREVIOUS_ROOT = path.join(os.tmpdir(), `${RUNTIME_DIR_PREFIX}${process.pid}`, 'daemon-previous');
  }
  if (process.env.WALNUT_TASK_DIR_ROOT) return;
  process.env.WALNUT_TASK_DIR_ROOT = path.join(os.tmpdir(), `${RUNTIME_DIR_PREFIX}${process.pid}`, 'task-dirs');
}

const MOCK_HOME_NAME = /^[a-z][a-z0-9-]*-\d{13}-[a-z0-9]{6,}$/;

/**
 * Reclaim runtime dirs whose worker or runner is gone.
 *
 * Every worker gets its own `<prefix><pid>` dir (plus a `-streams` sibling) and
 * removes it on exit, but a SIGKILLed run — an agent session timing out, the OOM
 * killer, Ctrl-C mid-hang — leaves them behind, one per test FILE. Measured
 * 2026-09-13: 26,073 of them in $TMPDIR. The pid in the name says whether the
 * owner is alive, so a concurrent run's dirs are never touched.
 */
function sweepRuntimeDirs(): void {
  const removed = sweepStaleTmpDirs([
    { prefix: RUNTIME_DIR_PREFIX, pidFrom: 'name' },
    // The exec guard's fake HOME, one per worker (tests/setup/exec-guard.ts).
    { prefix: EXEC_GUARD_HOME_PREFIX, pidFrom: 'name' },
    // Mock homes from tests/helpers/mock-constants.ts (`<prefix>-<13-digit ms>-<base36>`).
    // The worker's tmp-reaper removes them, but a spawned daemon or CLI can write
    // into one AFTER that (notifications.json, logs/), re-creating it from a
    // process the reaper cannot see — 17 such stubs a day on 2026-09-17. Vitest
    // runs are serialized by the test gate, so at setup/teardown time nothing
    // live owns a mock home older than an hour.
    { prefix: '', name: MOCK_HOME_NAME, pidFrom: 'age', orphanAgeMs: 60 * 60_000 },
    // Vitest's own per-project dir, left by every killed run (stale-tmp.ts).
    VITEST_PROJECT_TMP_RULE,
  ]);
  // A dir the caller chose (CI's per-job one) holds one subdir per worker
  // (runtime-dir-choice.ts); reclaim the dead ones there too.
  const chosen = process.env.WALNUT_DAEMON_DIR;
  if (isCallerChosenRuntime(chosen)) {
    removed.push(...sweepStaleTmpDirs([{ prefix: RUNTIME_DIR_PREFIX, pidFrom: 'name' }], chosen));
  }
  if (removed.length > 0) {
    console.log(`[runtime-dir] reclaimed ${removed.length} runtime dir(s) left by dead test processes`);
  }
}

export function teardown(): void {
  const own = process.env.WALNUT_DAEMON_DIR;
  if (own && path.basename(own) === `${RUNTIME_DIR_PREFIX}${process.pid}`) {
    for (const dir of [own, `${own}-streams`]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }
  // The run's own data home (in $TMPDIR or the caller's dir): null means it is already this pid's.
  const ownHome = process.env.OPEN_WALNUT_HOME;
  if (ownHome && processDataHome(ownHome, process.pid, os.tmpdir()) === null) {
    try { fs.rmSync(ownHome, { recursive: true, force: true }); } catch { /* best effort */ }
    // And the workers' homes there that a signal ended before their exit hook ran.
    sweepCallerHomes(path.dirname(ownHome));
  }
  // Before the sweep: it removes the dead workers' homes, and their logs with them.
  const unread = unreadHitsOfRun(process.pid);
  sweepRuntimeDirs();
  releaseTestSlot();
  failOnUnattributedExecHits(unread);
}

/**
 * A guarded tool no test was failed for still fails the run: one a worker's
 * checks never read (a background dial that outlived its test; `started by`
 * names that test), or one from a process that had lost the test env. Something
 * reached for the real claude or ssh, and the shim was all that stopped it
 * (tests/setup/exec-guard.ts).
 */
function failOnUnattributedExecHits(unread: ExecGuardHit[]): void {
  const lost = unattributedHitsSince(RUN_STARTED_MS);
  if (unread.length === 0 && lost.length === 0) return;
  const parts: string[] = [];
  if (unread.length > 0) parts.push(`${unread.length} after the check of the test that started them:\n${unread.map(formatHit).join('\n')}`);
  if (lost.length > 0) parts.push(`${lost.length} from a process that had lost the test env:\n${lost.map(formatHit).join('\n')}`);
  throw new Error(
    `[exec-guard] ${unread.length + lost.length} call(s) to a real claude/ssh/scp/sftp were refused that no test `
    + 'was failed for:\n' + parts.join('\n'),
  );
}
