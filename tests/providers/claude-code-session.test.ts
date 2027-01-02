/**
 * Tests for ClaudeCodeSession + SessionRunner (detached mode).
 *
 * Uses a mock CLI script (mock-claude.mjs) that emits JSONL streaming lines,
 * allowing us to test the full pipeline without the real Claude binary:
 *
 *   session:start → detached spawn → JSONL file → tailer → bus events → session:result
 *
 * Four test layers:
 *   1. ClaudeCodeSession unit: stream-json JSONL → bus events (text deltas, tool use, result)
 *   2. SessionRunner integration: bus subscriber lifecycle, multi-session management
 *   3. End-to-end flow: start → result → session tracker persisted + task linked
 *   4. Streaming events: text deltas, tool use, tool result emitted incrementally
 *
 * Key detail: The event bus uses strict destination routing. Events emitted to
 * ['web-ui'] only reach the subscriber named 'web-ui'. So tests must subscribe
 * under the correct names to intercept events.
 *
 * DETACHED MODE: Sessions spawn with stdout→file. A JsonlTailer reads the file.
 * PID liveness checks (3s interval) detect process exit. Results are typically
 * detected via the tailer reading the "result" JSONL line, not the liveness check.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

// ── Mock constants (isolate file I/O to temp dir) ──
vi.mock('../../src/constants.js', () => createMockConstants());

import { ClaudeCodeSession, SessionRunner, SIDE_QUESTION_STARTS_MS, shellQuote, outputFileCheckResult, stripCliStartupNoise, isBenignSshStderr, reconcileMcpMountStatus } from '../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { resetContextWindowCaches, rememberModelWindow, recallModelWindow } from '../../src/providers/context-window.js';
import { log } from '../../src/logging/index.js';
import { setStartDeathHandler } from '../../src/core/sessions/start-recovery.js';
import { markServerStopping, resetServerStopping } from '../../src/core/server-stopping.js';
import { SendOutcomeUnknownError } from '../../src/providers/delivery-failure.js';
import { LINK_FAILURE_KINDS, markLinkFailure } from '../../src/providers/link-failure.js';
import type { BusEvent } from '../../src/core/event-bus.js';
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js';
import { enqueueMessage, getQueue, markProcessing, resetCache as resetQueueCache, settleStartRecoveryHeld, START_RECOVERY_HELD_REASON } from '../../src/core/session-message-queue.js';
import { turnUserUuid } from '../../src/providers/batch-uuid.js';
import fs from 'node:fs';
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js';
import { resolveClaudeLaunchMode } from '../../src/providers/claude-launch-mode.js';
import { endKeptWork } from '../helpers/end-kept-work.js';
import { eventually } from '../helpers/wall-clock-cures.js';
import { settleBackgroundWork } from '../helpers/background-work.js';

// Retrieve the actual tmpBase from the mocked module (single source of truth)
const tmpBase = WALNUT_HOME;

// Use mock CLI directly — it has #!/usr/bin/env node shebang and is executable.
const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs');
// With no mode named, a session follows Claude Code's own settings, else Auto on a CLI that
// supports it, else the CLI's own default (claude-launch-mode.ts). The flag it gets is the one
// that rule picks on this machine: `--permission-mode <cli>`, or none.
async function implicitModePart(): Promise<string> {
  const choice = await resolveClaudeLaunchMode('__local__', process.cwd());
  return choice.cli ? `[permission-mode:${choice.cli}]` : '';
}

// ── File-level mock daemon ──
//
// EVERY session now goes through a daemon: createSessionManager() throws
// "Local daemon not running" without one (src/providers/session-manager.ts), since
// the unified-transport refactor routes local sessions over a WebSocket to the
// local daemon rather than spawning the CLI directly. This file predates that and
// constructed sessions with no daemon in sight, so 44 tests threw on construction
// and another 14 sat waiting for results that could never arrive — 15s each, which
// is most of why this file took 278s (80% of the whole unit tier).
//
// One MockDaemon for the file, shared via beforeAll rather than per-test: it is a
// real WebSocket server, and booting one per test costs ~150ms × 138 tests for no
// isolation benefit (each test uses its own session ids).
let sharedDaemon: MockDaemon;

/** Point a session/runner at the shared mock daemon. Without this the transport
 *  factory throws before any assertion in the test can run. */
function useDaemon<T extends { _testDaemonUrl?: string }>(target: T): T {
  target._testDaemonUrl = daemonUrl();
  return target;
}

/** For the static factories (attachToExisting) that take the URL as a parameter. */
function daemonUrl(): string {
  return `ws://127.0.0.1:${sharedDaemon.port}`;
}

/**
 * Poll until `pred()` holds, then return. Replaces fixed sleeps that waited out a
 * worst case on every run. Throws on timeout so a genuine hang still fails loudly
 * rather than silently asserting on an empty array.
 */
async function waitUntil(pred: () => boolean, timeoutMs = 5000, label = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms waiting for ${label}`);
}

/**
 * Prove a one-shot event stays one-shot. Waits for the first occurrence, then
 * watches a bounded window for a second.
 *
 * The anti-loop tests below used to sleep a flat 3000ms because the regression they
 * guard cycled every ~500ms. Waiting for the first event and then watching 600ms
 * (>1 cycle) preserves that guarantee at a fraction of the cost.
 */
async function settleOneShot(count: () => number, quietMs = 600): Promise<void> {
  await waitUntil(() => count() >= 1, 5000, 'the first event');
  await new Promise((r) => setTimeout(r, quietMs));
}

// '__local__' is the shared mock for the whole file, or the block's own mock while a
// block runs on one (localDaemonIs). Before, a read through DaemonFileReader('__local__')
// (an attach's cost state, its stream evidence) could make localDaemon spawn the real
// daemon binary mid-file, and the one pooled '__local__' connection then flipped between
// daemons on its reconnects (2026-10-28): a reconnect inside a block that runs on its
// own daemon landed on the shared one, which knows none of the block's sessions.
type LocalDaemonSeam = { _wsUrl: string | null; _port: number | null; ensureRunning: () => Promise<number> };
let localDaemonSeam: LocalDaemonSeam | null = null;
let localTarget: MockDaemon | null = null;

async function pointLocalDaemon(): Promise<number> {
  const target = localTarget ?? sharedDaemon;
  localDaemonSeam!._wsUrl = `ws://127.0.0.1:${target.port}`;
  localDaemonSeam!._port = target.port;
  return target.port;
}

/** Make '__local__' mean `daemon` (null: the shared one) for every dial from now on. */
async function localDaemonIs(daemon: MockDaemon | null): Promise<void> {
  localTarget = daemon;
  await pointLocalDaemon();
}

beforeAll(async () => {
  sharedDaemon = await createMockDaemon();
  const { localDaemon } = await import('../../src/providers/local-daemon.js');
  localDaemonSeam = localDaemon as unknown as LocalDaemonSeam;
  // An own property, so restoreAllMocks and a test's own spy (which restores to it) keep it.
  localDaemonSeam.ensureRunning = pointLocalDaemon;
  await pointLocalDaemon();
});

afterAll(async () => {
  if (localDaemonSeam) delete (localDaemonSeam as Partial<LocalDaemonSeam>).ensureRunning;
  await sharedDaemon.stop();
});

beforeEach(async () => {
  await endKeptWork();
  // Clear all bus subscribers to prevent stale handlers from prior tests
  bus.clear();
  resetQueueCache();

  await fsp.rm(tmpBase, { recursive: true, force: true });
  await fsp.mkdir(tmpBase, { recursive: true });
  // SESSION_STREAMS_DIR is created by send() automatically via mkdirSync,
  // but create it here too for tests that check the dir directly.
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true });

  // ── Drop the SQLite state that OUTLIVES the tmpBase wipe ──
  //
  // Tasks and sessions moved from tasks.json/sessions.json to tasks.sqlite /
  // sessions.sqlite, and both modules memoize their handle plus an
  // "already initialized" flag at MODULE scope. `rm -rf tmpBase` unlinks the
  // files but cannot close those handles, so without this reset:
  //   - session records ACCUMULATE across tests (the open handle keeps writing
  //     to the unlinked inode / recreated file). `listSessions().find(s =>
  //     s.taskId === 'e2e-task-001')` then returns the FIRST — i.e. some earlier
  //     test's record — so assertions read a stale process_status ('stopped'
  //     instead of 'running') and a stale cwd (the project-memory fallback dir
  //     instead of the cwd this test passed).
  //   - task-manager's `initialized` flag stays true, so ensureInit() never
  //     re-runs the tasks.json → SQLite migration. The `e2e-task-001` fixture
  //     that the E2E describe writes to tasks.json is therefore never imported,
  //     and getTask throws 'No task found matching ID prefix'.
  // Closing both handles + clearing both init flags makes each test open a fresh
  // DB inside the fresh tmpBase, which is what the file-level wipe intends.
  const [taskDb, sessionDb, taskManager, sessionTracker] = await Promise.all([
    import('../../src/core/task-db.js'),
    import('../../src/core/session-db.js'),
    import('../../src/core/task-manager.js'),
    import('../../src/core/session-tracker.js'),
  ]);
  taskDb.closeDb();
  sessionDb.closeDb();
  taskManager._resetForTesting();
  sessionTracker._resetSessionTrackerForTesting();
});

afterEach(async () => {
  await endKeptWork();
  // Clear all bus subscribers to stop receiving events
  bus.clear();

  // Yield one IO turn so fire-and-forget work (persistSessionRecord, etc.) can
  // start settling. This was an unconditional 200ms sleep x 133 tests = 25s, a
  // third of the file's runtime, and it was never load-bearing: the rm below
  // already retries (maxRetries:3, retryDelay:100), which is what actually
  // handles a writer still holding a file. Measured 88.9s -> 63.7s, 133/133 both.
  await new Promise((r) => setImmediate(r));
  await fsp.rm(tmpBase, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
});

// ── MCP mount health ──

describe('reconcileMcpMountStatus', () => {
  // Shapes below are VERBATIM from CLI 2.1.220, probed 2026-08-16. The whole
  // point of this helper is that a policy-refused mount is INVISIBLE except as
  // an absence: the CLI omits the server from init and only warns on stderr,
  // which the session classifies as startup noise. Walnut used to have no idea
  // whether its own mount came up, and the context inspector hardcoded a guess
  // ("blocked by machine policy on some hosts").

  it('marks a server the init event never mentions as blocked', () => {
    // Real observation: `--mcp-config` with the walnut server on a machine whose
    // managed settings block it → init carried `mcp_servers: []`, stderr said
    // "Warning: MCP server blocked by enterprise policy: walnut".
    expect(reconcileMcpMountStatus(['walnut'], [])).toEqual({ walnut: 'blocked' });
    // Field missing entirely (older CLI / other engine) must behave the same.
    expect(reconcileMcpMountStatus(['walnut'], undefined)).toEqual({ walnut: 'blocked' });
  });

  it("keeps the CLI's own status when the server IS reported", () => {
    // Real observation from the same probe with an sdk-type mount.
    expect(reconcileMcpMountStatus(['walnut'], [{ name: 'walnut', status: 'failed' }]))
      .toEqual({ walnut: 'failed' });
    expect(reconcileMcpMountStatus(['walnut'], [{ name: 'walnut', status: 'connected' }]))
      .toEqual({ walnut: 'connected' });
  });

  it('reports per-server verdicts and ignores servers we never requested', () => {
    expect(reconcileMcpMountStatus(['walnut', 'other'], [
      { name: 'other', status: 'connected' },
      { name: 'unrequested', status: 'connected' },
    ])).toEqual({ walnut: 'blocked', other: 'connected' });
  });

  it("keeps 'pending' verbatim — it is a healthy handshake, not a failure", () => {
    // Observed live 2026-08-16 the moment the policy allowed the mount: init said
    // {"name":"walnut","status":"pending"} and the very same turn successfully
    // called mcp__walnut__walnut_status. Treating pending as degraded warned on
    // every healthy mount, so the caller must be able to tell it apart.
    expect(reconcileMcpMountStatus(['walnut'], [{ name: 'walnut', status: 'pending' }]))
      .toEqual({ walnut: 'pending' });
  });

  it('falls back to unknown for a reported server with no status field', () => {
    expect(reconcileMcpMountStatus(['walnut'], [{ name: 'walnut' }]))
      .toEqual({ walnut: 'unknown' });
  });

  it('returns an empty map when nothing was mounted (no false alarms)', () => {
    expect(reconcileMcpMountStatus([], [])).toEqual({});
  });
});

// ── outputFileCheckResult tests ──

describe('outputFileCheckResult', () => {
  const tmpFile = path.join(tmpBase, 'test-result.jsonl')

  it('returns hasResult:true for a successful result event', () => {
    fs.writeFileSync(tmpFile, JSON.stringify({ type: 'result', is_error: false, session_id: 'abc' }) + '\n')
    expect(outputFileCheckResult(tmpFile)).toEqual({ hasResult: true })
  })

  it('returns hasResult:false with errorMessage for is_error:true result', () => {
    const event = {
      type: 'result',
      is_error: true,
      errors: ['No conversation found with session ID: ab0059cd'],
    }
    fs.writeFileSync(tmpFile, JSON.stringify(event) + '\n')
    const result = outputFileCheckResult(tmpFile)
    expect(result.hasResult).toBe(false)
    expect(result.errorMessage).toContain('No conversation found')
  })

  it('returns hasResult:false when file has no result event', () => {
    fs.writeFileSync(tmpFile, JSON.stringify({ type: 'assistant', text: 'hello' }) + '\n')
    expect(outputFileCheckResult(tmpFile)).toEqual({ hasResult: false })
  })

  it('returns hasResult:false for empty file', () => {
    fs.writeFileSync(tmpFile, '')
    expect(outputFileCheckResult(tmpFile)).toEqual({ hasResult: false })
  })

  it('returns hasResult:false for nonexistent file', () => {
    expect(outputFileCheckResult('/tmp/does-not-exist-walnut-test.jsonl')).toEqual({ hasResult: false })
  })

  it('respects fromOffset — ignores old result events before offset', () => {
    const oldResult = JSON.stringify({ type: 'result', is_error: false }) + '\n'
    const newData = JSON.stringify({ type: 'assistant', text: 'new turn' }) + '\n'
    fs.writeFileSync(tmpFile, oldResult + newData)
    // Offset past the old result — should not find it
    expect(outputFileCheckResult(tmpFile, oldResult.length)).toEqual({ hasResult: false })
  })

  it('returns hasResult:true for result after offset', () => {
    const oldData = JSON.stringify({ type: 'assistant', text: 'old' }) + '\n'
    const newResult = JSON.stringify({ type: 'result', is_error: false }) + '\n'
    fs.writeFileSync(tmpFile, oldData + newResult)
    expect(outputFileCheckResult(tmpFile, oldData.length)).toEqual({ hasResult: true })
  })

  it('returns errorMessage from is_error result after offset', () => {
    const oldData = JSON.stringify({ type: 'assistant', text: 'old' }) + '\n'
    const errorResult = JSON.stringify({ type: 'result', is_error: true, errors: ['Session expired'] }) + '\n'
    fs.writeFileSync(tmpFile, oldData + errorResult)
    const result = outputFileCheckResult(tmpFile, oldData.length)
    expect(result.hasResult).toBe(false)
    expect(result.errorMessage).toBe('Session expired')
  })
})

// ── Helpers ──

interface CollectedEvents {
  results: BusEvent[];
  errors: BusEvent[];
  started: BusEvent[];
  textDeltas: BusEvent[];
  toolUses: BusEvent[];
  toolResults: BusEvent[];
}

/**
 * Subscribe to the bus under 'main-ai'.
 *
 * All session events route to '*' (broadcast).
 * Subscribing as 'main-ai' captures every event exactly once.
 */
/**
 * Every session event on the bus, or only one task's when `taskId` is given. A
 * runner that detaches (destroy()) leaves its CLI running under the daemon by
 * design, and the next runner relays that CLI's result, so a test that asserts
 * on "the" result must name its task.
 */
function collectEvents(taskId?: string): CollectedEvents {
  const collected: CollectedEvents = {
    results: [],
    errors: [],
    started: [],
    textDeltas: [],
    toolUses: [],
    toolResults: [],
  };

  bus.subscribe('main-ai', (event: BusEvent) => {
    const eventTask = (event.data as { taskId?: unknown } | undefined)?.taskId
    if (taskId && eventTask !== undefined && eventTask !== taskId) return
    switch (event.name) {
      case EventNames.SESSION_RESULT:
        collected.results.push(event);
        break;
      case EventNames.SESSION_ERROR:
        collected.errors.push(event);
        break;
      case EventNames.SESSION_STARTED:
        collected.started.push(event);
        break;
      case EventNames.SESSION_TEXT_DELTA:
        collected.textDeltas.push(event);
        break;
      case EventNames.SESSION_TOOL_USE:
        collected.toolUses.push(event);
        break;
      case EventNames.SESSION_TOOL_RESULT:
        collected.toolResults.push(event);
        break;
    }
  });

  return collected;
}

function waitForResult(collected: CollectedEvents, timeoutMs = 15_000): Promise<BusEvent> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (collected.results.length > 0) {
        resolve(collected.results[0]);
        return;
      }
      if (collected.errors.length > 0) {
        resolve(collected.errors[0]);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(
          `Timed out waiting for session result (${timeoutMs}ms). ` +
          `Got ${collected.results.length} results, ${collected.errors.length} errors.`,
        ));
        return;
      }
      setTimeout(check, 50);
    };
    check();
  });
}

function waitForN(
  arr: BusEvent[],
  n: number,
  timeoutMs = 15_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (arr.length >= n) { resolve(); return; }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Timed out: expected ${n} events, got ${arr.length}`));
        return;
      }
      setTimeout(check, 50);
    };
    check();
  });
}

// ═══════════════════════════════════════════════════════════════════
//  Layer 1: ClaudeCodeSession — stream-json JSONL → bus events
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession', () => {
  it('spawns mock CLI detached and parses session ID from init event', async () => {
    const collected = collectEvents('task-1');
    const session = useDaemon(new ClaudeCodeSession('task-1', 'test-project', MOCK_CLI));

    expect(session.active).toBe(false);

    session.send('hello world');
    expect(session.active).toBe(true);

    // The id is PRE-ASSIGNED at send time: send() mints a uuid and passes
    // `--session-id`, so a UI-initiated start can return an id in its HTTP
    // response instead of waiting for the CLI's init event. (It used to be null
    // until the response arrived — that changed with the pre-assign path.)
    expect(session.sessionId).toBeTruthy();

    const result = await waitForResult(collected);

    // Result event is correct
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    const rd = result.data as { sessionId: string; taskId: string; result: string; isError: boolean };
    expect(rd.taskId).toBe('task-1');
    expect(rd.result).toContain('hello world');
    expect(rd.isError).toBe(false);
    // Session ID parsed from the JSON response
    expect(rd.sessionId).toBeTruthy();
    expect(typeof rd.sessionId).toBe('string');

    // Session ID set after response is parsed
    expect(session.sessionId).toBe(rd.sessionId);
  });

  it('creates output file in streams directory', async () => {
    const collected = collectEvents('task-file');
    const session = useDaemon(new ClaudeCodeSession('task-file', 'proj', MOCK_CLI));
    session.send('file test');

    await waitForResult(collected);

    // Sessions run through the daemon, so there is no LOCAL output file: the
    // transport reports a `remote://<host>/<sid>` sentinel and callers check
    // isRemote before attempting file I/O. Asserting a local `.jsonl` path here
    // predates that.
    //
    // NOTE: this currently observes the sentinel being clobbered back to null by
    // the rename path — see tests/providers/session-outputfile-clobber.test.ts,
    // which pins that bug. Assert only what is stable: whatever value is present
    // must be the sentinel form, never a local path.
    if (session.outputFile !== null) {
      expect(session.outputFile).toMatch(/^remote:\/\//);
    }
  });

  it('stores PID of spawned process', async () => {
    const collected = collectEvents('task-pid');
    const session = useDaemon(new ClaudeCodeSession('task-pid', 'proj', MOCK_CLI));
    // A turn that leaves the process alive, as the real FIFO-mode CLI does: the
    // mock's default mode exits at its result, and the pid goes with that exit,
    // so reading it after the result raced the exit (2026-10-28 CI, null after
    // two retries).
    session.send('snapshot-clean-turn');

    // The pid arrives when the DAEMON's spawn resolves, not synchronously inside
    // send() — the daemon owns the process now, so walnut learns the pid from the
    // start RPC reply. (This used to be a direct local spawn.)
    await waitForResult(collected);
    expect(session.processPid).toBeGreaterThan(0);
    // The live process would outlast the test in the file's shared daemon.
    session.kill();
  });

  it('generates unique session ID per send (from response)', async () => {
    const collected = collectEvents();
    const session1 = useDaemon(new ClaudeCodeSession('task-a', 'proj', MOCK_CLI));
    const session2 = useDaemon(new ClaudeCodeSession('task-b', 'proj', MOCK_CLI));

    session1.send('first');
    session2.send('second');

    await waitForN(collected.results, 2);

    // After responses arrive, session IDs should be set and unique
    expect(session1.sessionId).toBeTruthy();
    expect(session2.sessionId).toBeTruthy();
    expect(session1.sessionId).not.toBe(session2.sessionId);
  });

  it('emits SESSION_ERROR when process fails to spawn', async () => {
    const collected = collectEvents();
    // The DAEMON spawns the CLI now, so the constructor's cliCommand can no
    // longer force a spawn failure: createSessionManager ignores it
    // (session-manager.ts `_cliCommand` is "unused, kept for API compat") and the
    // daemon spawns whatever CLI IT was configured with. Pointing at
    // '/nonexistent/binary' therefore produced a perfectly happy mock-claude run
    // and a SESSION_RESULT. Fail the spawn where it actually happens — at the
    // daemon's cmdStart, which is what a bad cwd / mkfifo failure / `!proc.pid`
    // looks like on the wire (daemon-standalone.ts cmdStart → sendError).
    sharedDaemon.injectStartFault('spawn failed: process could not start (cwd missing)');
    try {
      const session = useDaemon(new ClaudeCodeSession('task-err', 'proj', MOCK_CLI));
      session.send('this should fail');

      const event = await waitForResult(collected);
      expect(event.name).toBe(EventNames.SESSION_ERROR);
      expect((event.data as { error: string }).error).toBeDefined();
      expect((event.data as { error: string }).error).toContain('spawn failed');
    } finally {
      // The fault is sticky (a broken host fails every spawn); the daemon is
      // shared file-wide, so leaking it would break every later test.
      sharedDaemon.injectStartFault(null);
    }
  });

  it('emits SESSION_ERROR when CLI exits with non-zero code', async () => {
    const collected = collectEvents('task-exit-err');
    const session = useDaemon(new ClaudeCodeSession('task-exit-err', 'proj', MOCK_CLI));
    session.send('error'); // Mock exits code 1 for "error"

    const event = await waitForResult(collected);
    expect(event.name).toBe(EventNames.SESSION_ERROR);
  });

  it('handles CLI outputting invalid JSONL gracefully (skips bad lines)', async () => {
    const collected = collectEvents('task-parse-err');
    const session = useDaemon(new ClaudeCodeSession('task-parse-err', 'proj', MOCK_CLI));
    session.send('parse-error'); // Mock outputs invalid JSON

    // In detached mode, unparseable lines are skipped by the tailer.
    // The mock outputs garbage, exits 0, no stderr → SESSION_RESULT with empty text.
    const event = await waitForResult(collected);
    expect(event.name).toBe(EventNames.SESSION_RESULT);
    const rd = event.data as { result: string; isError: boolean };
    expect(rd.result).toBe(''); // No text was accumulated
    expect(rd.isError).toBe(false);
  });

  it('kill() stops the process', async () => {
    const session = useDaemon(new ClaudeCodeSession('task-kill', 'proj', MOCK_CLI));
    session.send('hello');
    await new Promise((r) => setTimeout(r, 50));
    session.kill();
    expect(session.active).toBe(false);
  });

  it('detach() stops monitoring without killing', async () => {
    const session = useDaemon(new ClaudeCodeSession('task-detach', 'proj', MOCK_CLI));
    session.send('hello');
    await new Promise((r) => setTimeout(r, 50));
    const pid = session.processPid;
    session.detach();
    expect(session.active).toBe(false);
    // PID is still stored (process may still be running)
    expect(session.processPid).toBe(pid);
  });

  it('handles resume with --resume flag', async () => {
    const collected = collectEvents('task-resume');
    const session = useDaemon(new ClaudeCodeSession('task-resume', 'proj', MOCK_CLI));
    session.send('continue working', undefined, 'existing-session-123');

    // Session ID pre-set for resume
    expect(session.sessionId).toBe('existing-session-123');

    const result = await waitForResult(collected);
    expect((result.data as { sessionId: string }).sessionId).toBeDefined();
  });

  it('mode "plan" passes --permission-mode plan to CLI', async () => {
    const collected = collectEvents('task-plan');
    const session = useDaemon(new ClaudeCodeSession('task-plan', 'proj', MOCK_CLI));
    session.send('plan mode test', undefined, undefined, 'plan');

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    const rd = result.data as { result: string };
    expect(rd.result).toContain('[permission-mode:plan]');
  });

  it('mode "bypass" passes --permission-mode bypassPermissions to CLI', async () => {
    const collected = collectEvents('task-bypass');
    const session = useDaemon(new ClaudeCodeSession('task-bypass', 'proj', MOCK_CLI));
    session.send('bypass mode test', undefined, undefined, 'bypass');

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    const rd = result.data as { result: string };
    expect(rd.result).toContain('[permission-mode:bypassPermissions]');
  });

  it('no mode follows the engine settings, else Auto, never a forced bypassPermissions', async () => {
    const collected = collectEvents('task-default');
    const session = useDaemon(new ClaudeCodeSession('task-default', 'proj', MOCK_CLI));
    session.send('default mode test');

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    const rd = result.data as { result: string };
    const part = await implicitModePart();
    if (part) expect(rd.result).toContain(part);
    else expect(rd.result).not.toContain('[permission-mode:');
  });

  it('send() with cwd passes working directory to spawned process', async () => {
    const collected = collectEvents('task-cwd');
    const session = useDaemon(new ClaudeCodeSession('task-cwd', 'proj', MOCK_CLI));
    // Use tmpBase as cwd — it's a real directory that exists
    session.send('cwd test', tmpBase);

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);

    // Mock CLI echoes back process.cwd() in result text as [cwd:<path>]
    // macOS resolves /var → /private/var, so use realpath for comparison
    const rd = result.data as { result: string };
    const realTmpBase = fsp.realpath ? await fsp.realpath(tmpBase) : tmpBase;
    expect(rd.result).toContain(`[cwd:${realTmpBase}]`);
  });

  it('send() without cwd defaults to process.cwd()', async () => {
    const collected = collectEvents('task-no-cwd');
    const session = useDaemon(new ClaudeCodeSession('task-no-cwd', 'proj', MOCK_CLI));
    session.send('no cwd test');

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);

    // Without explicit cwd, the mock CLI should inherit process.cwd()
    const rd = result.data as { result: string };
    expect(rd.result).toContain(`[cwd:${process.cwd()}]`);
  });

  it('stdin is closed — session completes without stdin input', async () => {
    const collected = collectEvents('task-stdin');
    const session = useDaemon(new ClaudeCodeSession('task-stdin', 'proj', MOCK_CLI));
    session.send('stdin test');

    // If stdin were not closed, the mock might hang waiting for input.
    // Successful completion proves stdin was closed.
    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    expect((result.data as { result: string }).result).toContain('stdin test');
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Regression: delivery failure must not loop, must not lose the message
//  (2026-06-10 incident: SSH down → settleResumeFailure emitted a plain
//  SESSION_ERROR → session-runner treated it as turn-end → batch-completed
//  + processNext → re-deliver → fail → … at 2 cycles/sec, while the UI
//  deleted the optimistic message on each spurious batch-completed.)
// ═══════════════════════════════════════════════════════════════════

describe('delivery failure: no retry loop, no message loss', () => {
  let runner: SessionRunner;

  // COVERAGE NOTE: these tests now exercise the ASYNC spawn-settle path —
  // send() returns, THEN the daemon's start reply comes back ok:false →
  // onSpawnSettled(false) → settleResumeFailure. That is the exact path that
  // regressed on 2026-06-10 (double SESSION_ERROR emit + stopped-status leak),
  // so this is strictly better coverage than the old pre-daemon shape, where the
  // failure came from createSessionManager throwing SYNCHRONOUSLY inside
  // processNext ("Local daemon not running", caught by processNext's own catch)
  // and onSpawnSettled never fired at all.
  //
  // A bad `cliCommand` can no longer force the failure: the daemon owns the
  // spawn and ignores the constructor arg (session-manager.ts `_cliCommand` is
  // "unused, kept for API compat"), so the old '/nonexistent/claude-binary'
  // runner simply got a healthy mock-claude and a SESSION_RESULT. Fail the spawn
  // at the daemon instead — sticky, so a resurrected retry loop still registers
  // as N failures rather than one failure + N successes.
  beforeEach(async () => {
    sharedDaemon.injectStartFault('daemon start failed: publickey denied (simulated host outage)');
    runner = useDaemon(new SessionRunner(MOCK_CLI));
    runner.init();
    // Startup recovery drains every pending queue: a row a test enqueues before it has run
    // would be sent a second time by it, and counted as a second failure.
    await runner.startupRecoveryDone;
  });

  afterEach(() => {
    sharedDaemon.injectStartFault(null);
    runner.destroyAndKill();
  });

  it('failed delivery: one batch-failed, no batch-completed, message stays pending, no loop', async () => {
    const sessionId = 'loop-test-session';

    // Session record so processNext's --resume path resolves it (local host)
    const { createSessionRecord } = await import('../../src/core/session-tracker.js');
    await createSessionRecord(sessionId, 'loop-test-task', 'test');

    const batchFailed: BusEvent[] = [];
    const batchCompleted: BusEvent[] = [];
    const sessionErrors: BusEvent[] = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_BATCH_FAILED) batchFailed.push(event);
      if (event.name === EventNames.SESSION_BATCH_COMPLETED) batchCompleted.push(event);
      if (event.name === EventNames.SESSION_ERROR) sessionErrors.push(event);
    });

    await enqueueMessage(sessionId, 'precious message — do not lose');
    bus.emit(EventNames.SESSION_SEND, {
      sessionId,
      message: 'precious message — do not lose',
    }, ['session-runner'], { source: 'test' });

    // Wait for the failure, then watch a quiet window longer than one cycle of the
    // old ~500ms loop. Same guarantee as the previous flat 3000ms sleep, ~5x faster.
    await settleOneShot(() => batchFailed.length);

    // Exactly one delivery attempt failed — NOT a loop (old bug: 5-6 cycles in 3s)
    expect(batchFailed.length).toBe(1);
    // No spurious turn-completion (old bug: one per cycle → UI deleted the message)
    expect(batchCompleted.length).toBe(0);
    // SESSION_ERROR carries the structured kind, exactly once
    expect(sessionErrors.length).toBe(1);
    expect((sessionErrors[0].data as { errorKind?: string }).errorKind).toBe('delivery_failed');

    // The message SURVIVES on disk as pending (recoverable: Retry / restart / reconnect)
    const queue = await getQueue(sessionId);
    expect(queue).toHaveLength(1);
    expect(queue[0].status).toBe('pending');
    expect(queue[0].message).toBe('precious message — do not lose');
  }, 20_000);

  it('user retry after failure re-attempts delivery (no permanent stranding)', async () => {
    const sessionId = 'retry-test-session';
    const { createSessionRecord } = await import('../../src/core/session-tracker.js');
    await createSessionRecord(sessionId, 'retry-test-task', 'test');

    const batchFailed: BusEvent[] = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_BATCH_FAILED) batchFailed.push(event);
    });

    await enqueueMessage(sessionId, 'first try');
    bus.emit(EventNames.SESSION_SEND, { sessionId, message: 'first try' }, ['session-runner'], { source: 'test' });
    // Poll for the attempt instead of sleeping out a 1500ms worst case.
    await waitUntil(() => batchFailed.length >= 1, 5000, 'the first failed attempt');
    expect(batchFailed.length).toBe(1);

    // User-initiated retry = a NEW session:send → another single attempt
    bus.emit(EventNames.SESSION_SEND, { sessionId, message: 'first try' }, ['session-runner'], { source: 'test' });
    await waitUntil(() => batchFailed.length >= 2, 5000, 'the retried attempt');
    expect(batchFailed.length).toBe(2);

    // Still exactly one pending message — no duplication, no loss
    const queue = await getQueue(sessionId);
    expect(queue).toHaveLength(1);
    expect(queue[0].status).toBe('pending');
  }, 20_000);

  // Direct unit test of settleResumeFailure, complementing the two bus-driven
  // tests above (which now reach it through the real onSpawnSettled(false)
  // callback). Calling it directly pins the two invariants that are otherwise
  // only observable as an absence: exactly ONE SESSION_ERROR with
  // errorKind:'delivery_failed', routed to ['main-ai'] and NOT 'session-runner'
  // (re-entry there is what started the 2026-06-10 loop). The send()-catch's
  // terminal status + second emit remain gated on `!onSpawnSettled` — see that
  // block in send().
  it('settleResumeFailure emits one delivery_failed and reverts the batch (no loop, no loss)', async () => {
    const sessionId = 'settle-direct-sid';
    await enqueueMessage(sessionId, 'owned by settle callback');
    const batch = await markProcessing(sessionId);
    expect(batch).toHaveLength(1);

    const sessionErrors: BusEvent[] = [];
    const batchFailed: BusEvent[] = [];
    const reEntrant: BusEvent[] = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_ERROR) sessionErrors.push(event);
      if (event.name === EventNames.SESSION_BATCH_FAILED) batchFailed.push(event);
    });
    // If SESSION_ERROR were (re-)delivered to 'session-runner', its handler would
    // run turn-completion logic → the loop. Assert it is NOT routed there.
    bus.subscribe('session-runner', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_ERROR) reEntrant.push(event);
    });

    // Invoke the exact private method the async settle callback calls.
    (runner as unknown as {
      settleResumeFailure: (sid: string, msgs: typeof batch, err: Error) => void;
    }).settleResumeFailure(sessionId, batch, new Error('publickey denied (simulated SSH failure)'));

    await new Promise((r) => setTimeout(r, 300));

    // Exactly one SESSION_ERROR, tagged delivery_failed, and one batch-failed.
    expect(sessionErrors.length).toBe(1);
    expect((sessionErrors[0].data as { errorKind?: string }).errorKind).toBe('delivery_failed');
    expect(batchFailed.length).toBe(1);
    // Not routed back into session-runner → the turn-completion loop can't start.
    expect(reEntrant.length).toBe(0);

    // The message is reverted to 'pending' — recoverable, never lost.
    const queue = await getQueue(sessionId);
    expect(queue).toHaveLength(1);
    expect(queue[0].status).toBe('pending');
    expect(queue[0].message).toBe('owned by settle callback');
  }, 15_000);
});

// ═══════════════════════════════════════════════════════════════════
//  Layer 2: SessionRunner — bus-driven lifecycle
// ═══════════════════════════════════════════════════════════════════

describe('SessionRunner', () => {
  let runner: SessionRunner;

  beforeEach(() => {
    runner = useDaemon(new SessionRunner(MOCK_CLI));
    runner.init();
  });

  afterEach(() => {
    runner.destroyAndKill();
  });

  it('handles session:start and spawns a session', async () => {
    const collected = collectEvents('runner-task-1');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'runner-task-1',
      message: 'do something',
      project: 'test-proj',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);

    // Session tracked by task ID
    expect(runner.getByTaskId('runner-task-1')).toBeDefined();

    // session:started emitted
    expect(collected.started.length).toBeGreaterThanOrEqual(1);
    const sd = collected.started[0].data as { taskId: string; project: string };
    expect(sd.taskId).toBe('runner-task-1');
    expect(sd.project).toBe('test-proj');

    // session:result arrived
    const rd = result.data as { taskId: string; result: string };
    expect(rd.taskId).toBe('runner-task-1');
    expect(rd.result).toContain('do something');
  });

  it('kills existing session when starting new one for same task', async () => {
    const collected = collectEvents('replace-task');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'replace-task',
      message: 'first',
    }, ['session-runner'], { source: 'test' });

    await waitForResult(collected);

    bus.emit(EventNames.SESSION_START, {
      taskId: 'replace-task',
      message: 'second',
    }, ['session-runner'], { source: 'test' });

    await waitForN(collected.results, 2);
    expect(collected.results).toHaveLength(2);

    // Only one session tracked
    expect(runner.getByTaskId('replace-task')).toBeDefined();
  });

  it('manages multiple concurrent sessions for different tasks', async () => {
    const collected = collectEvents();

    bus.emit(EventNames.SESSION_START, {
      taskId: 'multi-a',
      message: 'task A',
      project: 'proj-a',
    }, ['session-runner'], { source: 'test' });

    bus.emit(EventNames.SESSION_START, {
      taskId: 'multi-b',
      message: 'task B',
      project: 'proj-b',
    }, ['session-runner'], { source: 'test' });

    await waitForN(collected.results, 2);

    expect(runner.getByTaskId('multi-a')).toBeDefined();
    expect(runner.getByTaskId('multi-b')).toBeDefined();
  });

  it('passes mode through to ClaudeCodeSession when starting session', async () => {
    const collected = collectEvents('mode-task');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'mode-task',
      message: 'plan via runner',
      project: 'test-proj',
      mode: 'plan',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    const rd = result.data as { result: string };
    expect(rd.result).toContain('[permission-mode:plan]');
  });

  it('passes bypass mode through to ClaudeCodeSession', async () => {
    const collected = collectEvents('bypass-task');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'bypass-task',
      message: 'bypass via runner',
      project: 'test-proj',
      mode: 'bypass',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    const rd = result.data as { result: string };
    expect(rd.result).toContain('[permission-mode:bypassPermissions]');
  });

  it('no mode in session:start follows the engine settings, else Auto', async () => {
    const collected = collectEvents('no-mode-task');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'no-mode-task',
      message: 'no mode via runner',
      project: 'test-proj',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);
    const rd = result.data as { result: string };
    const part = await implicitModePart();
    if (part) expect(rd.result).toContain(part);
    else expect(rd.result).not.toContain('[permission-mode:');
  });

  it('emits session:error for session:send with unknown session ID', async () => {
    const collected = collectEvents();

    // In the new queue-based flow, messages must be enqueued before the bus event
    // (normally done by the session:send RPC handler)
    await enqueueMessage('nonexistent-session-id', 'hello');

    bus.emit(EventNames.SESSION_SEND, {
      sessionId: 'nonexistent-session-id',
      message: 'hello',
    }, ['session-runner'], { source: 'test' });

    await waitForN(collected.errors, 1, 5_000);

    const errData = collected.errors[0].data as { error: string };
    expect(errData.error).toContain('No active session found');
  });

  it('destroy() detaches sessions and unsubscribes', async () => {
    const collected = collectEvents('destroy-task');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'destroy-task',
      message: 'work',
    }, ['session-runner'], { source: 'test' });

    // Registration is async (it waits on the daemon); a fixed 100ms sleep lost the
    // race under CI load, and the session it never destroyed then answered into the
    // next test's listener (2026-10-02, "expected 'destroy-task' to be 'e2e-task-001'").
    await vi.waitFor(() => expect(runner.getByTaskId('destroy-task')).toBeDefined(), { timeout: 10_000 });

    const session = runner.getByTaskId('destroy-task');
    expect(session).toBeDefined();

    runner.destroy();
    expect(session!.active).toBe(false);
    expect(runner.getByTaskId('destroy-task')).toBeUndefined();
  });

  it('destroyAndKill() kills sessions and unsubscribes', async () => {
    const collected = collectEvents('kill-task');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'kill-task',
      message: 'work',
    }, ['session-runner'], { source: 'test' });

    // Registration is async (it waits on the daemon); a fixed 100ms sleep lost the
    // race under CI load, and the session it never destroyed then answered into the
    // next test's listener (2026-10-02, "expected 'destroy-task' to be 'e2e-task-001'").
    await vi.waitFor(() => expect(runner.getByTaskId('kill-task')).toBeDefined(), { timeout: 10_000 });

    const session = runner.getByTaskId('kill-task');
    expect(session).toBeDefined();

    runner.destroyAndKill();
    expect(session!.active).toBe(false);
    expect(runner.getByTaskId('kill-task')).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Layer 3: End-to-end — start → result → persistence
// ═══════════════════════════════════════════════════════════════════

describe('End-to-end session flow', () => {
  let runner: SessionRunner;

  beforeEach(async () => {
    // Seed a task in the task store
    const tasksDir = path.join(tmpBase, 'tasks');
    await fsp.mkdir(tasksDir, { recursive: true });
    await fsp.writeFile(
      path.join(tasksDir, 'tasks.json'),
      JSON.stringify({
        version: 1,
        tasks: [{
          id: 'e2e-task-001',
          title: 'Fix the widget',
          status: 'todo',
          priority: 'none',
          category: 'Work',
          project: 'Walnut',
          session_ids: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          description: '',
          summary: '',
          note: '',
        }],
      }),
    );

    runner = useDaemon(new SessionRunner(MOCK_CLI));
    runner.init();
  });

  afterEach(() => {
    runner.destroyAndKill();
  });

  it('full flow: session:start → process runs → session:result', async () => {
    const collected = collectEvents('e2e-task-001');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'e2e-task-001',
      message: 'fix the widget bug',
      project: 'Walnut',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);

    // Fail fast with diagnostic info if session errored
    expect(result.name, `Expected SESSION_RESULT but got ${result.name}: ${JSON.stringify(result.data)}`)
      .toBe(EventNames.SESSION_RESULT);

    // Result carries correct metadata
    const rd = result.data as {
      sessionId: string; taskId: string; result: string;
      totalCost: number; isError: boolean;
    };
    expect(rd.taskId).toBe('e2e-task-001');
    expect(rd.sessionId).toBeTruthy();
    expect(rd.result).toContain('fix the widget bug');
    expect(rd.totalCost).toBe(0.003);
    expect(rd.isError).toBe(false);

    // session:started was emitted
    expect(collected.started).toHaveLength(1);
  });

  it('persists SessionRecord to tracker after result', async () => {
    const collected = collectEvents('e2e-task-001');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'e2e-task-001',
      message: 'persist test',
      project: 'Walnut',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    const resultSid = (result.data as { sessionId?: string }).sessionId;

    // Poll, never a fixed sleep: the turn-end write is fire-and-forget (dynamic
    // import + write), and so is the clear of the pid when the mock CLI's exit
    // lands. The record is settled once both are in: the session runner's verdict
    // and no pid. A 500ms sleep read it before that on a busy box.
    const { listSessions } = await import('../../src/core/session-tracker.js');
    // THIS turn's record: earlier tests in this block start sessions for the same
    // task, and the one afterEach killed is persisted as an error.
    const ours = await vi.waitFor(async () => {
      const found = (await listSessions())
        .find((s) => s.taskId === 'e2e-task-001' && (!resultSid || s.claudeSessionId === resultSid));
      expect(found?.status_changed_by).toBe('session-runner');
      expect(found?.pid ?? null).toBeNull();
      // The mock CLI's exit lands after its result: the record ends stopped either way.
      expect(found?.process_status).toBe('stopped');
      return found;
    }, { timeout: 15_000, interval: 50 });
    expect(ours).toBeDefined();
    expect(ours!.project).toBe('Walnut');
    expect(ours!.claudeSessionId).toBeTruthy();

    // Status AFTER the turn is terminal, not 'running'.
    //
    // The old 'running' assertion described the pre-daemon spawn: walnut owned the
    // process, so the record was still mid-turn when the result landed. Two things
    // changed. (1) mock-claude.mjs exits at turn end (`process.stdout.write(result,
    // () => process.exit(0))`) — unlike the real CLI, which stays alive on its FIFO
    // across turns. (2) The result handler branches on liveness: FIFO-alive → 'idle',
    // daemon-remote-and-exited → 'idle', otherwise → 'stopped'. A local mock CLI that
    // has already exited takes the last branch, and the runner then persists that
    // in-memory status verbatim (deliberately — re-deriving it is what wrongly wrote
    // remote --resume sessions as 'stopped'). So 'stopped' is the CORRECT observation
    // for a mock that exits; 'running' can no longer occur here for any reason.
    //
    // Assert the real contract instead: the turn reached a terminal state via normal
    // completion, never an error. This still catches the failure this test exists to
    // catch (record persisted with a bogus/error status, or not persisted at all).
    //
    // The mock exits right after its result, and a result that still finds it running
    // takes the FIFO-alive branch ('idle', 'turn_completed'); its clean exit after that
    // says 'stopped' on the record (handleQuietProcessExit), so the record never keeps
    // describing a gone CLI as live (2026-12-18: task_start refused the task for 12 s).
    // The reason is the record's own field, not status_history[0]: an unstamped status
    // write can land before the stamped one and owns the transition entry ('unknown').
    expect(ours!.process_status).toBe('stopped');
    expect(ours!.status_reason).toBe('normal_completion');
    expect(ours!.errorMessage).toBeFalsy();
    expect(ours!.status_history?.some((t) => t.process_status === 'error')).toBe(false);

    // outputFile must survive: it is threaded into readSessionHistory,
    // computeSessionChanges and the health monitor. Daemon-backed sessions carry the
    // `remote://<host>/<sid>` sentinel rather than a local path — a bare truthy check
    // would also pass for a stale local path, so pin the sentinel shape.
    expect(ours!.outputFile).toMatch(/^remote:\/\//);

    // pid is deliberately CLEARED on a terminal status (session-tracker's
    // "terminal-state PID clear" — a retained pid gets orphan-killed once the OS
    // recycles it), so the old `pid > 0` assertion now contradicts a safety
    // invariant. The pid did reach the record mid-turn; that is what the clear
    // logged. Assert the invariant that matters: no live pid on a dead session.
    expect(ours!.pid == null).toBe(true);
  });

  it('session:start with cwd persists working directory to session record', async () => {
    const collected = collectEvents('e2e-task-001');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'e2e-task-001',
      message: 'cwd persist test',
      cwd: tmpBase,
      project: 'Walnut',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    expect(result.name).toBe(EventNames.SESSION_RESULT);

    // Give fire-and-forget persistence time to complete
    await new Promise((r) => setTimeout(r, 500));

    const { listSessions } = await import('../../src/core/session-tracker.js');
    const sessions = await listSessions();
    const ours = sessions.find((s) => s.taskId === 'e2e-task-001');
    expect(ours).toBeDefined();
    expect(ours!.cwd).toBe(tmpBase);
  });

  it('links session to task after result', async () => {
    const collected = collectEvents('e2e-task-001');

    // The exec slot is occupied DURING the session and released when it ends, so
    // watch the live link event rather than only the end state. `linkSessionSlot`
    // → `linkSession` → TASK_UPDATED(['web-ui']) is the exec-slot write; the
    // terminal-status handler then calls clearSessionSlot (see the
    // `status === 'stopped' || status === 'error'` branch in the runner's
    // result/error handler), because a dead session must not keep holding the
    // task's single exec slot — that leak is what made every UI entry point open a
    // dead session. Asserting exec_session_id AFTER the turn therefore tests the
    // opposite of the intended behavior; it only ever passed because the
    // pre-daemon mock CLI stayed alive (→ 'idle', no clear).
    const taskUpdates: BusEvent[] = [];
    bus.subscribe('web-ui', (event: BusEvent) => {
      if (event.name === EventNames.TASK_UPDATED) taskUpdates.push(event);
    });

    bus.emit(EventNames.SESSION_START, {
      taskId: 'e2e-task-001',
      message: 'link test',
      project: 'Walnut',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    const sessionId = (result.data as { sessionId: string }).sessionId;

    // 1. The session DID occupy the exec slot (non-plan mode) while it ran. The link is written after
    // the session's id is known, nobody awaiting it: waited for, never read after a fixed sleep.
    const linkedNow = () => taskUpdates
      .map((e) => (e.data as { task?: { exec_session_id?: string; session_ids?: string[] } }).task)
      .find((t) => t?.exec_session_id === sessionId);
    await vi.waitFor(() => expect(linkedNow(), 'session should have been linked to the exec slot').toBeDefined(), { timeout: 5_000, interval: 50 });
    expect(linkedNow()!.session_ids).toContain(sessionId);
    // The terminal status's slot release runs after the result too: what follows reads the task once it ran.
    await settleBackgroundWork();

    // 2. The DURABLE link survives the slot release: session_ids is the permanent
    //    history (the UI's session list for the task), unlike the exec slot which is
    //    a transient "who is running right now" pointer.
    const { getTask } = await import('../../src/core/task-manager.js');
    const task = await getTask('e2e-task-001');
    expect(task.session_ids).toContain(sessionId);
    // The primary slot survives too. The stopped-session release clears only the
    // plan/exec slots: session_id is what the task's phase edges and hooks name as
    // "the task's session" (TASK_PHASE_CHANGED carries task.session_id), so a
    // session that died must stay named there. Force-delete clears it explicitly.
    expect(task.session_id).toBe(sessionId);
  });

  it('a death restart recovery takes on keeps the task\'s exec slot; a plain error releases it', async () => {
    // 2026-11-05: a start killed while booting is started again by recovery
    // (sessions/start-recovery.ts); clearing its slot made the task read as having
    // no session while its line was about to run.
    const collected = collectEvents('e2e-task-001');
    bus.emit(EventNames.SESSION_START, { taskId: 'e2e-task-001', message: 'slot test', project: 'Walnut' }, ['session-runner'], { source: 'test' });
    const result = await waitForResult(collected);
    const sessionId = (result.data as { sessionId: string }).sessionId;
    await new Promise((r) => setTimeout(r, 500));
    const { getTask, linkSessionSlot } = await import('../../src/core/task-manager.js');
    const slotAfter = async (data: Record<string, unknown>) => {
      await linkSessionSlot('e2e-task-001', sessionId, 'exec');
      bus.emit(EventNames.SESSION_ERROR, { sessionId, taskId: 'e2e-task-001', error: 'Remote session exited with code -1', ...data }, ['session-runner'], { source: 'test' });
      await vi.waitFor(async () => {
        const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js');
        expect((await getSessionByClaudeId(sessionId))?.process_status).toBe('error');
      }, { timeout: 5_000, interval: 50 });
      await new Promise((r) => setTimeout(r, 500));
      return (await getTask('e2e-task-001')).exec_session_id;
    };
    expect(await slotAfter({ startRecovery: true })).toBe(sessionId);
    expect(await slotAfter({})).toBeFalsy();
  });

  it('session:result carries all fields needed by frontend', async () => {
    const collected = collectEvents('e2e-task-001');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'e2e-task-001',
      message: 'contract test',
      project: 'Walnut',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    const data = result.data as Record<string, unknown>;

    expect(data).toHaveProperty('result');
    expect(data).toHaveProperty('taskId');
    expect(data).toHaveProperty('sessionId');
    expect(data).toHaveProperty('isError');

    expect(typeof data.result).toBe('string');
    expect(data.taskId).toBe('e2e-task-001');
    expect(typeof data.sessionId).toBe('string');
    expect(data.isError).toBe(false);
  });

  it('event destinations are correctly routed', async () => {
    const collected = collectEvents('e2e-task-001');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'e2e-task-001',
      message: 'destination test',
      project: 'Walnut',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    expect(result.name, `Expected SESSION_RESULT but got ${result.name}: ${JSON.stringify(result.data)}`)
      .toBe(EventNames.SESSION_RESULT);

    const uniqueResults = new Set(collected.results.map((r) => (r.data as { sessionId: string }).sessionId));
    expect(uniqueResults.size).toBe(1);
    expect(collected.results[0].destinations).toContain('main-ai');
    expect(collected.results[0].destinations).not.toContain('web-ui');
  });

  it('session:result carries result text in data payload', async () => {
    const collected = collectEvents('e2e-task-001');

    bus.emit(EventNames.SESSION_START, {
      taskId: 'e2e-task-001',
      message: 'verify result text',
      project: 'Walnut',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);

    const rd = result.data as { result: string; taskId: string };
    expect(rd.result).toBeTruthy();
    expect(typeof rd.result).toBe('string');
    expect(rd.result).toContain('verify result text');
    expect(rd.taskId).toBe('e2e-task-001');
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Layer 4: Streaming events — text deltas, tool use, tool result
// ═══════════════════════════════════════════════════════════════════

describe('Streaming events (stream-json)', () => {
  it('emits session:text-delta for text content blocks', async () => {
    const collected = collectEvents('task-stream');
    const session = useDaemon(new ClaudeCodeSession('task-stream', 'proj', MOCK_CLI));
    session.send('hello streaming');

    await waitForResult(collected);

    expect(collected.textDeltas.length).toBeGreaterThan(0);
    const delta = collected.textDeltas[0].data as { delta: string; taskId: string; sessionId: string };
    expect(delta.delta).toContain('hello streaming');
    expect(delta.taskId).toBe('task-stream');
    expect(delta.sessionId).toBeTruthy();
  });

  it('emits session:tool-use and session:tool-result for tool calls', async () => {
    const collected = collectEvents('task-tool');
    const session = useDaemon(new ClaudeCodeSession('task-tool', 'proj', MOCK_CLI));
    session.send('tool-test');

    await waitForResult(collected);

    expect(collected.toolUses.length).toBeGreaterThan(0);
    const toolUse = collected.toolUses[0].data as {
      toolName: string; toolUseId: string; input: Record<string, unknown>;
      taskId: string; sessionId: string;
    };
    expect(toolUse.toolName).toBe('Read');
    expect(toolUse.toolUseId).toBe('toolu_mock_001');
    expect(toolUse.input).toEqual({ file_path: '/tmp/test.txt' });
    expect(toolUse.taskId).toBe('task-tool');

    expect(collected.toolResults.length).toBeGreaterThan(0);
    const toolResult = collected.toolResults[0].data as {
      toolUseId: string; result: string; taskId: string;
    };
    expect(toolResult.toolUseId).toBe('toolu_mock_001');
    expect(toolResult.result).toBe('File contents here');
    expect(toolResult.taskId).toBe('task-tool');
    // Each carries when the CLI wrote its line, not when it was read (usage-watch/session-hook.ts).
    expect((toolUse as { lineAt?: number }).lineAt).toBe(Date.parse('2026-01-01T00:00:00.000Z'));
    expect((toolResult as { lineAt?: number }).lineAt).toBe(Date.parse('2026-01-01T00:01:00.000Z'));
  });

  it('session ID is available from init event before text deltas', async () => {
    const collected = collectEvents('task-init');
    const session = useDaemon(new ClaudeCodeSession('task-init', 'proj', MOCK_CLI));
    session.send('init test');

    await waitForResult(collected);

    expect(session.sessionId).toBeTruthy();
    expect(collected.textDeltas.length).toBeGreaterThan(0);
    const delta = collected.textDeltas[0].data as { sessionId: string };
    expect(delta.sessionId).toBe(session.sessionId);
  });

  it('text deltas are accumulated into the final result', async () => {
    const collected = collectEvents('task-accum');
    const session = useDaemon(new ClaudeCodeSession('task-accum', 'proj', MOCK_CLI));
    session.send('accumulation test');

    const result = await waitForResult(collected);
    const rd = result.data as { result: string };

    expect(rd.result).toContain('accumulation test');

    const allDeltas = collected.textDeltas.map((e) => (e.data as { delta: string }).delta).join('');
    expect(rd.result).toBe(allDeltas);
  });

  it('streaming events are broadcast to all subscribers', async () => {
    const collected = collectEvents('task-broadcast');
    const session = useDaemon(new ClaudeCodeSession('task-broadcast', 'proj', MOCK_CLI));
    session.send('broadcast test');

    await waitForResult(collected);

    expect(collected.textDeltas.length).toBeGreaterThan(0);
    expect(collected.textDeltas[0].destinations).toContain('main-ai');
  });
});

// ══════════════════════════════════════════════════════════════════
//  Layer 5: appendSystemPrompt parameter
// ══════════════════════════════════════════════════════════════════

describe('appendSystemPrompt parameter', () => {
  it('passes --append-system-prompt flag to CLI', async () => {
    const collected = collectEvents('task-sysprompt');
    const session = useDaemon(new ClaudeCodeSession('task-sysprompt', 'proj', MOCK_CLI));
    session.send('hello', undefined, undefined, undefined, undefined, 'You are a helpful bot');

    const result = await waitForResult(collected);
    const rd = result.data as { result: string };
    expect(rd.result).toContain('[has-system-prompt]');
  });

  it('omits flag when appendSystemPrompt is undefined', async () => {
    const collected = collectEvents('task-no-sysprompt');
    const session = useDaemon(new ClaudeCodeSession('task-no-sysprompt', 'proj', MOCK_CLI));
    session.send('hello');

    const result = await waitForResult(collected);
    const rd = result.data as { result: string };
    expect(rd.result).not.toContain('[has-system-prompt]');
  });

  it('works combined with permission mode', async () => {
    const collected = collectEvents('task-combo');
    const session = useDaemon(new ClaudeCodeSession('task-combo', 'proj', MOCK_CLI));
    session.send('combo test', undefined, undefined, 'plan', undefined, 'You are a planner');

    const result = await waitForResult(collected);
    const rd = result.data as { result: string };
    expect(rd.result).toContain('[permission-mode:plan]');
    expect(rd.result).toContain('[has-system-prompt]');
  });

  it('message is always last arg regardless of flags', async () => {
    const collected = collectEvents('task-order');
    const session = useDaemon(new ClaudeCodeSession('task-order', 'proj', MOCK_CLI));
    session.send('order test', undefined, undefined, 'bypass', undefined, 'System context here');

    const result = await waitForResult(collected);
    const rd = result.data as { result: string };
    expect(rd.result).toContain('order test');
  });
});

// ══════════════════════════════════════════════════════════════════
//  Layer 6: SessionRunner context enrichment
// ══════════════════════════════════════════════════════════════════

describe('SessionRunner context enrichment', () => {
  // buildSessionContext injects EXACTLY the short walnut context hint (wn
  // gateway + skill pointer) — task-independent, no task/vault/server preamble
  // (that blanket was removed 2026-06-18 and must stay gone; the unit tests in
  // tests/core/sessions/session-context.test.ts pin the content and a size ceiling).
  it('handleStart injects the walnut context hint as the system prompt', async () => {
    const tasksDir = path.join(tmpBase, 'tasks');
    await fsp.mkdir(tasksDir, { recursive: true });
    await fsp.writeFile(
      path.join(tasksDir, 'tasks.json'),
      JSON.stringify({
        version: 1,
        tasks: [{
          id: 'ctx-runner-1', title: 'Context test task', status: 'todo',
          priority: 'none', category: 'Test', project: 'Test',
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          subtasks: [], source: 'ms-todo',
          session_ids: [],
          description: '', summary: '', note: '',
        }],
      }),
    );

    const collected = collectEvents('ctx-runner-1');
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    runner.init();

    bus.emit('session:start', {
      taskId: 'ctx-runner-1',
      project: 'Test',
      message: 'context enrichment test',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    const rd = result.data as { result: string };

    expect(rd.result).toContain('[has-system-prompt]');
    expect(rd.result).toContain('context enrichment test');

    runner.destroyAndKill();
  });

  it('a local start joins the daemon spawn when the boot-time daemon start timed out', async () => {
    // Server boot's 10s daemon start can time out on a loaded machine; the first
    // local start after that used to throw 'Local daemon not running' and lose
    // the session. Now handleStart ensures the daemon first.
    const { localDaemon } = await import('../../src/providers/local-daemon.js');
    const daemon = localDaemon as unknown as { _wsUrl: string | null };
    const prior = daemon._wsUrl;
    daemon._wsUrl = null;
    const ensure = vi.spyOn(localDaemon, 'ensureRunning').mockImplementation(async () => {
      daemon._wsUrl = daemonUrl();
      return sharedDaemon.port;
    });
    const collected = collectEvents('daemon-late-task');
    const runner = new SessionRunner(MOCK_CLI); // no _testDaemonUrl: the real lookup path
    runner.init();
    try {
      bus.emit('session:start', {
        taskId: 'daemon-late-task',
        project: 'Test',
        message: 'started while the daemon was still coming up',
      }, ['session-runner'], { source: 'test' });
      const result = await waitForResult(collected);
      expect((result.data as { result: string }).result).toContain('started while the daemon was still coming up');
      expect(ensure).toHaveBeenCalled();
    } finally {
      ensure.mockRestore();
      daemon._wsUrl = prior;
      runner.destroyAndKill();
    }
  });

  it('session starts even if the task does not exist (hint still injected)', async () => {
    const collected = collectEvents('nonexistent-task');
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    runner.init();

    bus.emit('session:start', {
      taskId: 'nonexistent-task',
      project: 'Test',
      message: 'should still work',
    }, ['session-runner'], { source: 'test' });

    const result = await waitForResult(collected);
    const rd = result.data as { result: string };

    expect(rd.result).toContain('should still work');
    // The walnut context hint is task-independent — a nonexistent task must
    // not block the session, and the hint still rides the system prompt.
    expect(rd.result).toContain('[has-system-prompt]');

    runner.destroyAndKill();
  });
});

// ══════════════════════════════════════════════════════════════════
//  Layer 7: attachToExisting (reconnection)
// ══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession.attachToExisting', () => {
  it('creates a session from a SessionRecord without spawning', async () => {
    const session = await ClaudeCodeSession.attachToExisting({
      claudeSessionId: 'test-session-id',
      taskId: 'task-123',
      project: 'proj',
      process_status: 'running',
      mode: 'default',
      startedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      messageCount: 1,
      pid: 99999,  // Fake PID — doesn't need to be alive for construction
      outputFile: '/tmp/nonexistent.jsonl',
    }, MOCK_CLI, daemonUrl());

    expect(session.sessionId).toBe('test-session-id');
    expect(session.taskId).toBe('task-123');
    expect(session.processPid).toBe(99999);
    expect(session.outputFile).toBe('/tmp/nonexistent.jsonl');
    expect(session.active).toBe(true);

    // Clean up
    session.detach();
  });

  it('keeps a dotted model id and the stored window, so an attached session shows its percent at once', async () => {
    const session = await ClaudeCodeSession.attachToExisting({
      claudeSessionId: 'attach-dotted-model',
      taskId: 'task-attach-dotted',
      project: 'proj',
      process_status: 'running',
      mode: 'default',
      startedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      messageCount: 1,
      pid: 99999,
      outputFile: '/tmp/nonexistent.jsonl',
      model: 'gpt-6.1-sol',
      modelMaxWindow: 1000000,
    } as any, MOCK_CLI, daemonUrl());
    const seen: Array<Record<string, unknown>> = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_USAGE_UPDATE) seen.push(event.data as Record<string, unknown>);
    });
    const line = (event: unknown) => (session as any).handleStreamLine(JSON.stringify({ type: 'stream_event', event }));
    line({ type: 'message_start', message: { id: 'm1', usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
    line({ type: 'message_delta', usage: { input_tokens: 436, cache_creation_input_tokens: 488, cache_read_input_tokens: 265328 } });

    expect(seen.at(-1)).toMatchObject({ model: 'gpt-6.1-sol', inputTokens: 266252, contextWindow: 1000000, contextPercent: 27 });
    session.detach();
  });

  it('restores a stored window as the CLI\'s own only when the record says it was', async () => {
    const base = {
      taskId: 'task-attach-window', project: 'proj', process_status: 'running', mode: 'default',
      startedAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(), messageCount: 1,
      pid: 99999, outputFile: '/tmp/nonexistent.jsonl', model: 'claude-opus-9',
    };
    // An older Walnut's 200K guess, with no source: a hint only.
    const guessed = await ClaudeCodeSession.attachToExisting({ ...base, claudeSessionId: 'attach-window-guess', modelMaxWindow: 200000 } as any, MOCK_CLI, daemonUrl());
    expect((guessed as any)._cliRawContextWindow).toBeUndefined();
    expect((guessed as any)._recordWindowHint).toBe(200000);
    expect((guessed as any).contextReadout(324_400).contextWindow).toBe(1_000_000);
    guessed.detach();
    const exact = await ClaudeCodeSession.attachToExisting({ ...base, claudeSessionId: 'attach-window-exact', modelMaxWindow: 400000, modelMaxWindowSource: 'cli-model-usage', modelMaxWindowModel: 'claude-opus-9' } as any, MOCK_CLI, daemonUrl());
    expect((exact as any)._cliRawContextWindow).toBe(400000);
    exact.detach();
    // The session switched model since the window was stored: that window is another model's.
    const switched = await ClaudeCodeSession.attachToExisting({ ...base, claudeSessionId: 'attach-window-switched', modelMaxWindow: 1000000, modelMaxWindowSource: 'cli-model-usage', modelMaxWindowModel: 'claude-opus-9[1m]', model: 'claude-sonnet-4-6' } as any, MOCK_CLI, daemonUrl());
    expect((switched as any)._cliRawContextWindow).toBeUndefined();
    expect((switched as any)._recordWindowHint).toBeUndefined();
    expect((switched as any).contextReadout(50_000).contextWindow).toBe(200_000);
    switched.detach();
  });

  it('inherits the requested MCP mounts from the record (attach must not blind the mount check)', async () => {
    // An attach builds a FRESH session object, so without this the requested-mount
    // list is empty and every init seen after an attach (server restart, reconnect,
    // cold resume) skips the mount-health check entirely — observed live 2026-08-16:
    // a lane spawned at 17:30 was attached to at 17:42, and its record carried no
    // mcpMountStatus even though the CLI had refused the mount.
    const session = await ClaudeCodeSession.attachToExisting({
      claudeSessionId: 'attach-mcp-session',
      taskId: 'task-attach-mcp',
      project: 'proj',
      process_status: 'running',
      mode: 'default',
      startedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      messageCount: 1,
      pid: 99999,
      outputFile: '/tmp/nonexistent.jsonl',
      profile: { mcpServers: { walnut: { command: 'node', args: ['cli.js', 'mcp'] } } },
    }, MOCK_CLI, daemonUrl());

    expect([...session.requestedMcpServers]).toEqual(['walnut']);
    session.detach();
  });

  it('attaching without a profile requests no mounts (no false blocked verdicts)', async () => {
    const session = await ClaudeCodeSession.attachToExisting({
      claudeSessionId: 'attach-no-mcp',
      taskId: 'task-attach-no-mcp',
      project: 'proj',
      process_status: 'running',
      mode: 'default',
      startedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      messageCount: 1,
      pid: 99999,
      outputFile: '/tmp/nonexistent.jsonl',
    }, MOCK_CLI, daemonUrl());

    expect([...session.requestedMcpServers]).toEqual([]);
    session.detach();
  });

  it('restores host field from SessionRecord', async () => {
    const session = await ClaudeCodeSession.attachToExisting({
      claudeSessionId: 'ssh-session-id',
      taskId: 'task-ssh',
      project: 'proj',
      process_status: 'running',
      mode: 'default',
      startedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      messageCount: 1,
      pid: 99999,
      outputFile: '/tmp/ssh-session.jsonl',
      host: 'remote-dev',
    }, MOCK_CLI, daemonUrl());

    expect(session.host).toBe('remote-dev');
    expect(session.sessionId).toBe('ssh-session-id');

    session.detach();
  });

  it('host is null when not in SessionRecord', async () => {
    const session = await ClaudeCodeSession.attachToExisting({
      claudeSessionId: 'local-session-id',
      taskId: 'task-local',
      project: 'proj',
      process_status: 'running',
      mode: 'default',
      startedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      messageCount: 1,
      pid: 99999,
      outputFile: '/tmp/local-session.jsonl',
    }, MOCK_CLI, daemonUrl());

    expect(session.host).toBeNull();

    session.detach();
  });
});

// ══════════════════════════════════════════════════════════════════
//  Layer 7b: isSessionStillAlive (rehydrate decision)
// ══════════════════════════════════════════════════════════════════

describe('SessionRunner.isSessionStillAlive', () => {
  it('returns true for a local record whose PID is the current process', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    try {
      const record = {
        claudeSessionId: 'alive-test',
        taskId: 't',
        project: 'p',
        process_status: 'running',
        mode: 'default',
        startedAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        messageCount: 0,
        pid: process.pid,
      } as any;
      const result = await (runner as any).isSessionStillAlive(record);
      expect(result).toBe(true);
    } finally {
      runner.destroy();
    }
  });

  it('returns false for a local record with an obviously dead PID', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    try {
      const record = {
        claudeSessionId: 'dead-test',
        taskId: 't',
        project: 'p',
        process_status: 'running',
        mode: 'default',
        startedAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        messageCount: 0,
        pid: 2 ** 22, // absurdly high PID that won't exist
      } as any;
      const result = await (runner as any).isSessionStillAlive(record);
      expect(result).toBe(false);
    } finally {
      runner.destroy();
    }
  });

  it('returns false for a local record with no PID', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    try {
      const record = {
        claudeSessionId: 'nopid-test',
        taskId: 't',
        project: 'p',
        process_status: 'running',
        mode: 'default',
        startedAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        messageCount: 0,
      } as any;
      const result = await (runner as any).isSessionStillAlive(record);
      expect(result).toBe(false);
    } finally {
      runner.destroy();
    }
  });

  // 'routes remote records through probeDaemonSession' lives in
  // session-runner-remote-probe.test.ts: it reset the module registry, which split this
  // file's module graph for every test after it (see the beforeAll above).
});

// ══════════════════════════════════════════════════════════════════
//  Layer 8: SSH helpers — shellQuote
//  (buildRemoteCommand suite deleted 2026-07-25: the symbol no longer exists.
//   The daemon-transport refactor stopped walnut building `ssh claude …` strings —
//   the daemon spawns the CLI on the remote host itself. See session-io.test.ts.)
// ══════════════════════════════════════════════════════════════════

describe('shellQuote', () => {
  it('wraps a simple string in single quotes', () => {
    expect(shellQuote('hello')).toBe("'hello'");
  });

  it('escapes embedded single quotes with close-escape-reopen pattern', () => {
    expect(shellQuote("it's a test")).toBe("'it'\\''s a test'");
  });

  it('handles strings with multiple single quotes', () => {
    expect(shellQuote("don't say 'hi'")).toBe("'don'\\''t say '\\''hi'\\'''");
  });

  it('handles empty string', () => {
    expect(shellQuote('')).toBe("''");
  });

  it('handles string that is a single quote', () => {
    expect(shellQuote("'")).toBe("''\\'''");
  });

  it('handles special characters (spaces, semicolons, pipes)', () => {
    expect(shellQuote('foo bar; rm -rf /')).toBe("'foo bar; rm -rf /'");
  });

  it('handles dollar signs and backticks', () => {
    expect(shellQuote('$HOME `whoami`')).toBe("'$HOME `whoami`'");
  });

  it('handles newlines in strings', () => {
    expect(shellQuote('line1\nline2')).toBe("'line1\nline2'");
  });
});

// ══════════════════════════════════════════════════════════════════
//  Layer 9: SSH session — host field on send()
// ══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession SSH host', () => {
  it('stores host key when provided to send()', async () => {
    const collected = collectEvents('task-ssh-host');
    const session = useDaemon(new ClaudeCodeSession('task-ssh-host', 'proj', MOCK_CLI));

    // send() with host but no sshTarget will just store the host key
    // and spawn locally (since sshTarget is not provided, it uses local spawn)
    session.send('test message', tmpBase, undefined, undefined, undefined, undefined, 'remote-dev');
    expect(session.host).toBe('remote-dev');

    await waitForResult(collected);
  });

  it('host is null when not provided to send()', async () => {
    const collected = collectEvents('task-no-host');
    const session = useDaemon(new ClaudeCodeSession('task-no-host', 'proj', MOCK_CLI));
    session.send('test');

    expect(session.host).toBeNull();

    await waitForResult(collected);
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Category C — Streaming event dedup regression
//
//  Uses mock-claude-replay.mjs to simulate daemon reconnect replaying
//  JSONL N times. Verifies handleStreamLine deduplicates repeated events.
// ═══════════════════════════════════════════════════════════════════

const MOCK_REPLAY_CLI = path.resolve(import.meta.dirname, 'mock-claude-replay.mjs');

describe('Category C: Streaming event dedup regression', () => {
  // Needs its OWN daemon: the CLI is chosen by the daemon that spawns it, not by
  // the ClaudeCodeSession constructor argument. Under the shared file-level daemon
  // these tests silently ran the ordinary mock-claude and asserted against the
  // replay mock's output — which is what the dedup logic under test needs.
  let replayDaemon: MockDaemon;
  /** The sessions this test started on the replay daemon. */
  let replaySessions: ClaudeCodeSession[] = [];

  beforeEach(async () => {
    replayDaemon = await createMockDaemon();
    replayDaemon.setCliCommand(MOCK_REPLAY_CLI);
    await localDaemonIs(replayDaemon);
  });

  afterEach(async () => {
    delete process.env.MOCK_REPLAY_COUNT;
    // The replay CLI exits right after its result. With its daemon stopped below, no exit event
    // reaches the session, so its liveness check (every 3 s) found the exit after the test and
    // wrote the death into whichever store was there then: another test's, or a folder being
    // removed (tests/setup/store-open-late.ts failed a later test on it). Detached here, before
    // the daemon goes, the session checks and writes nothing more.
    for (const session of replaySessions) session.detach();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(replaySessions.filter((s) => (s as any).livenessTimer !== null)).toEqual([]);
    replaySessions = [];
    await localDaemonIs(null);
    await replayDaemon.stop();
  });

  /** Point a session at the replay daemon instead of the shared one; it is detached when the test ends. */
  const useReplayDaemon = (t: ClaudeCodeSession): ClaudeCodeSession => {
    t._testDaemonUrl = `ws://127.0.0.1:${replayDaemon.port}`;
    replaySessions.push(t);
    return t;
  };

  // C1–C3: parameterized text replay (2x, 4x, 8x)
  for (const replayCount of [2, 4, 8]) {
    it(`C1-C3: ${replayCount}x text replay → exactly 1 text delta`, async () => {
      process.env.MOCK_REPLAY_COUNT = String(replayCount);
      const collected = collectEvents();
      const session = useReplayDaemon(new ClaudeCodeSession(`task-replay-${replayCount}x`, 'proj', MOCK_REPLAY_CLI));
      session.send('Hello');

      await waitForResult(collected);

      // Despite N replays, only 1 unique text block should be emitted
      expect(collected.textDeltas).toHaveLength(1);
      expect(collected.textDeltas[0].data.delta).toBe('Processed: Hello');
    });
  }

  it('C4: 4x tool_use replay → exactly 1 tool use event', async () => {
    process.env.MOCK_REPLAY_COUNT = '4';
    const collected = collectEvents('task-replay-tool');
    const session = useReplayDaemon(new ClaudeCodeSession('task-replay-tool', 'proj', MOCK_REPLAY_CLI));
    session.send('tool-test');

    await waitForResult(collected);

    expect(collected.toolUses).toHaveLength(1);
    expect(collected.toolUses[0].data.toolUseId).toBe('toolu_mock_001');
  });

  it('C5: 4x mixed content → textDeltas=2 (pre-tool + post-tool), toolUses=1', async () => {
    process.env.MOCK_REPLAY_COUNT = '4';
    const collected = collectEvents('task-replay-mixed');
    const session = useReplayDaemon(new ClaudeCodeSession('task-replay-mixed', 'proj', MOCK_REPLAY_CLI));
    session.send('tool-test');

    await waitForResult(collected);

    // Pre-tool text ("Let me read that file.") + post-tool text ("Processed: tool-test")
    expect(collected.textDeltas).toHaveLength(2);
    expect(collected.toolUses).toHaveLength(1);
  });

  it('C6: different texts in same message are NOT deduped', async () => {
    process.env.MOCK_REPLAY_COUNT = '2';
    const collected = collectEvents('task-replay-twotexts');
    const session = useReplayDaemon(new ClaudeCodeSession('task-replay-twotexts', 'proj', MOCK_REPLAY_CLI));
    session.send('two-texts');

    await waitForResult(collected);

    // Two genuinely different text blocks in the same message → both emitted
    expect(collected.textDeltas).toHaveLength(2);
    expect(collected.textDeltas[0].data.delta).toBe('First distinct text.');
    expect(collected.textDeltas[1].data.delta).toBe('Second distinct text.');
  });

  it('C7: fullText does not contain repeated content after 4x replay', async () => {
    process.env.MOCK_REPLAY_COUNT = '4';
    const collected = collectEvents('task-replay-fulltext');
    const session = useReplayDaemon(new ClaudeCodeSession('task-replay-fulltext', 'proj', MOCK_REPLAY_CLI));
    session.send('Hello');

    await waitForResult(collected);

    // fullText should contain the response text exactly once
    const expectedText = 'Processed: Hello';
    expect(session.fullText).toBe(expectedText);
    // Double-check: no duplication
    expect(session.fullText).not.toBe(expectedText + expectedText);
  });
});

// ── Side question ("/btw") control protocol round-trip ──
// Verifies the OUTBOUND direction of the stream-json control protocol: Walnut
// writes a control_request{subtype:side_question} to the CLI FIFO and resolves the
// answer when the matching control_response arrives — WITHOUT touching the transcript.
// We stub the transport's writeRaw to capture the envelope, then feed the CLI's
// reply through the private handleStreamLine (same path the live JSONL tailer uses).
describe('ClaudeCodeSession.askSideQuestion', () => {
  /** Minimal transport stub that captures writeRaw payloads. */
  function makeSessionWithStubTransport() {
    const session = useDaemon(new ClaudeCodeSession('task-btw', 'proj', MOCK_CLI));
    const writes: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    return { session, writes };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  it('sends a side_question control_request with a unique request_id', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // Nobody answers it: its 60s timer must not reject unhandled while later tests run (2026-10-28 CI).
    session.askSideQuestion('what did I ask?').catch(() => {});
    // Give the microtask that calls writeRaw a tick to run.
    await new Promise((r) => setTimeout(r, 5));

    expect(writes.length).toBe(1);
    const env = JSON.parse(writes[0]!);
    expect(env.type).toBe('control_request');
    expect(env.request.subtype).toBe('side_question');
    expect(env.request.question).toBe('what did I ask?');
    expect(typeof env.request_id).toBe('string');
    expect(env.request_id.startsWith('sq-')).toBe(true);
  });

  it('resolves with the answer when the matching control_response arrives', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.askSideQuestion('recall');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;

    // Simulate the CLI replying (answer nested 3 levels, per the protocol).
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: { response: 'You asked X', synthetic: false } },
    });

    await expect(promise).resolves.toBe('You asked X');
  });

  it('does NOT add the side-question answer to the transcript', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.askSideQuestion('q');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;
    const before = session.fullText;

    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: { response: 'a side answer' } },
    });
    await promise;

    // The main conversation text must be untouched by the side answer.
    expect(session.fullText).toBe(before);
    expect(session.fullText).not.toContain('a side answer');
  });

  // 2026-12-29: past the auto-compact line the CLI compacts a side question's own copy before it answers (70 s at 467K
  // tokens), so a voice message got no answer from that line on until the session's own compaction had ended.
  it('for somebody who waits now, auto-compact is off while the question starts, and given back after', async () => {
    vi.useFakeTimers();
    try {
      const { session, writes } = makeSessionWithStubTransport();
      const sent = () => writes.map((w) => JSON.parse(w).request as { subtype: string; settings?: unknown });
      const off = { subtype: 'apply_flag_settings', settings: { autoCompactEnabled: false } };
      const back = { subtype: 'apply_flag_settings', settings: { autoCompactEnabled: null } };
      session.askSideQuestion('q', 60_000, true).catch(() => {});
      await vi.advanceTimersByTimeAsync(SIDE_QUESTION_STARTS_MS - 1);
      expect(sent()).toEqual([off, { subtype: 'side_question', question: 'q' }]);
      // Two that overlap: the last to start gives it back.
      session.askSideQuestion('r', 60_000, true).catch(() => {});
      await vi.advanceTimersByTimeAsync(SIDE_QUESTION_STARTS_MS - 1);
      expect(sent()).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(sent().at(-1)).toEqual(back);
      expect(sent().filter((r) => JSON.stringify(r) === JSON.stringify(back))).toHaveLength(1);
      // Any other asker leaves the session's settings alone.
      writes.length = 0;
      session.askSideQuestion('s').catch(() => {});
      await vi.advanceTimersByTimeAsync(SIDE_QUESTION_STARTS_MS * 2);
      expect(sent()).toEqual([{ subtype: 'side_question', question: 's' }]);
    } finally { vi.useRealTimers(); }
  });

  // 2026-12-29: a question given up on ran to its end in the CLI, for nobody, about 0.9 USD each past the auto-compact line.
  it('the CLI is told when nobody waits any more: taken back by its asker, or out of time; never once it is answered', async () => {
    vi.useFakeTimers();
    try {
      const { session, writes } = makeSessionWithStubTransport();
      const cancels = () => writes.map((w) => JSON.parse(w)).filter((w) => w.type === 'control_cancel_request').map((w) => w.request_id as string);
      const back = session.askSideQuestion('a', 60_000, false, 'mine').catch((e: Error) => e.message);
      const late = session.askSideQuestion('b', 5_000).catch((e: Error) => e.message);
      session.cancelSideQuestion('mine');
      session.cancelSideQuestion('mine');
      session.cancelSideQuestion('another');
      expect(await back).toBe('side question taken back');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await late).toBe('side question timed out');
      const asked = writes.map((w) => JSON.parse(w)).filter((w) => w.request).map((w) => w.request_id as string);
      expect(cancels()).toEqual(asked);
      expect(asked[0]).toBe('sq-mine');
      const done = session.askSideQuestion('c', 5_000, false, 'done');
      await vi.advanceTimersByTimeAsync(1);
      feed(session, { type: 'control_response', response: { subtype: 'success', request_id: 'sq-done', response: { response: 'yes' } } });
      expect(await done).toBe('yes');
      session.cancelSideQuestion('done');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(cancels()).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  // The server replaced, or the link lost, in that moment: the CLI lives on with auto-compact off.
  it('auto-compact left off by a server that is gone is given back at the next read of the CLI, which is then asked again', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = session as any;
    const reads = [false, false, true];
    s.getContextUsage = () => Promise.resolve({ autoCompactEnabled: reads.shift() });
    const tick = () => new Promise((r) => setTimeout(r, 5));
    // While a question starts, "off" is our own switch.
    s._sideQuestionsStarting = 1;
    s.seedCliContextWindow('test');
    await tick();
    expect(writes).toEqual([]);
    s._sideQuestionsStarting = 0;
    s.seedCliContextWindow('test');
    await tick();
    expect(writes.map((w) => JSON.parse(w).request)).toEqual([{ subtype: 'apply_flag_settings', settings: { autoCompactEnabled: null } }]);
    expect(s._autoCompactOff).toBe(false);
    // Still off after that: the person's own choice, left alone.
    reads.push(false);
    s.seedCliContextWindow('test');
    await tick();
    expect(writes).toHaveLength(1);
    expect(s._autoCompactOff).toBe(true);
  });

  it('rejects on an error control_response', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.askSideQuestion('q');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;

    feed(session, {
      type: 'control_response',
      response: { subtype: 'error', request_id: requestId, error: 'no cache yet' },
    });

    await expect(promise).rejects.toThrow('no cache yet');
  });

  it('ignores a control_response with an unknown request_id (stale replay)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.askSideQuestion('q');
    await new Promise((r) => setTimeout(r, 5));
    const realId = JSON.parse(writes[0]!).request_id as string;

    // A replayed/foreign response must not resolve our pending promise.
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: 'sq-someone-else', response: { response: 'wrong' } },
    });
    // The real one still resolves correctly afterwards.
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: realId, response: { response: 'right' } },
    });

    await expect(promise).resolves.toBe('right');
  });

  it('rejects immediately when gracefulStop replaces the transport', async () => {
    const { session } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport.stop = vi.fn(async () => {});
    (session as any)._transport.stopTail = vi.fn();
    const pending = session.askSideQuestion('summarize this turn', 10_000);
    await new Promise((r) => setTimeout(r, 5));

    await session.gracefulStop(true);

    await expect(pending).rejects.toMatchObject({ code: 'SESSION_TRANSPORT_REPLACED' });
  });
});

describe('turn-complete self-report across restart', () => {
  it('waits for an already-running restart before asking the replacement session', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const sid = 'self-report-restart-session';
    let finishRestart!: () => void;
    const restarting = new Promise<void>((resolve) => { finishRestart = resolve; });
    const askSideQuestion = vi.fn().mockResolvedValue('EXEC_SUMMARY: recovered after restart');
    const fake = { sessionId: sid, askSideQuestion };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).sessions.set('restart-task', fake);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).nativeSessionReinitializations = new Map([[sid, restarting]]);

    const report = runner.requestTurnCompleteSelfReport(sid, 'report prompt', 10_000);
    await new Promise((r) => setTimeout(r, 5));
    expect(askSideQuestion).not.toHaveBeenCalled();
    finishRestart();

    await expect(report).resolves.toBe('EXEC_SUMMARY: recovered after restart');
    expect(askSideQuestion).toHaveBeenCalledOnce();
  });

  it('does not retry a transport replacement without an explicit restart barrier', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const sid = 'self-report-cold-resume-session';
    const askSideQuestion = vi.fn().mockRejectedValue(Object.assign(
      new Error('session transport replaced'),
      { code: 'SESSION_TRANSPORT_REPLACED' },
    ));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).sessions.set('resume-task', { sessionId: sid, askSideQuestion });

    await expect(runner.requestTurnCompleteSelfReport(sid, 'report prompt', 10_000))
      .rejects.toMatchObject({ code: 'SESSION_TRANSPORT_REPLACED' });
    expect(askSideQuestion).toHaveBeenCalledOnce();
  });

  it('retries once when restart interrupts an in-flight self-report', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const sid = 'self-report-interrupted-session';
    const restarting = Promise.resolve();
    const askSideQuestion = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('session transport replaced'), {
        code: 'SESSION_TRANSPORT_REPLACED',
      }))
      .mockResolvedValueOnce('EXEC_SUMMARY: recovered after restart');
    const fake = { sessionId: sid, askSideQuestion };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).sessions.set('restart-task', fake);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).nativeSessionReinitializations = new Map([[sid, restarting]]);

    await expect(runner.requestTurnCompleteSelfReport(sid, 'report prompt', 10_000))
      .resolves.toBe('EXEC_SUMMARY: recovered after restart');
    expect(askSideQuestion).toHaveBeenCalledTimes(2);
  });

  it('routes a mid-turn send through the restart barrier, never the dying FIFO', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const sid = 'mid-turn-message-during-restart';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).activeProcessing.add(sid);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).nativeSessionReinitializations = new Map([[sid, new Promise<void>(() => {})]]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const processNext = vi.spyOn(runner as any, 'processNext').mockResolvedValue(undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const injectMidTurn = vi.spyOn(runner as any, 'injectMidTurn').mockResolvedValue(undefined);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (runner as any).handleSend({ sessionId: sid, message: 'wait for replacement' });
    await new Promise((r) => setTimeout(r, 0));

    expect(processNext).toHaveBeenCalledWith(sid, undefined);
    expect(injectMidTurn).not.toHaveBeenCalled();
  });

  it('keeps messages pending until an explicit restart is ready', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const sid = 'message-during-restart';
    let finishRestart!: () => void;
    const restarting = new Promise<void>((resolve) => { finishRestart = resolve; });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.spyOn(runner as any, 'performNativeReinitialize').mockReturnValue(restarting);
    const restart = runner.reinitialize(sid);
    const writeMessage = vi.fn(async () => true);
    const fake = {
      sessionId: sid,
      writeMessage,
      writeSyntheticUserEvent: vi.fn(),
      hasPendingPermission: false,
      hasPipe: true,
      active: true,
      processPid: 123,
      host: null,
      lastMessageDeliveryAt: 0,
      // processNext awaits the spawn barrier before it may conclude "no live
      // pipe" (a session is interactive while the CLI is still booting, so
      // skipping the wait used to SIGINT a starting CLI). A duck-typed fake
      // missing this member makes processNext throw
      // "targetSession.awaitSpawn is not a function", which its own catch turns
      // into a silent delivery_failed — the message is reverted and writeMessage
      // is never reached. That looks exactly like the restart barrier holding
      // forever, so the assertion below would pass for the wrong reason.
      awaitSpawn: async () => {},
      recoverCancelledRows: vi.fn(async () => true),
      stopEpoch: 0,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).sessions.set('restart-message-task', fake);
    await enqueueMessage(sid, 'must reach the replacement process');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const delivery = (runner as any).processNext(sid) as Promise<void>;
    await new Promise((r) => setTimeout(r, 10));
    expect(writeMessage).not.toHaveBeenCalled();
    expect((await getQueue(sid))[0]?.status).toBe('pending');

    finishRestart();
    await restart;
    await delivery;
    expect(writeMessage).toHaveBeenCalledOnce();
  });

  it('coalesces concurrent explicit restarts for the same session', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    let finishRestart!: () => void;
    const operation = new Promise<void>((resolve) => { finishRestart = resolve; });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const perform = vi.spyOn(runner as any, 'performNativeReinitialize').mockReturnValue(operation);

    const first = runner.reinitialize('same-session');
    const second = runner.reinitialize('same-session');
    await new Promise((r) => setTimeout(r, 0));

    expect(second).toBe(first);
    expect(perform).toHaveBeenCalledOnce();
    finishRestart();
    await first;
  });

  it('queues a concurrent mode override after the current restart', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    let finishRestart!: () => void;
    let finishModeRestart!: () => void;
    const firstOperation = new Promise<void>((resolve) => { finishRestart = resolve; });
    const secondOperation = new Promise<void>((resolve) => { finishModeRestart = resolve; });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const perform = vi.spyOn(runner as any, 'performNativeReinitialize')
      .mockReturnValueOnce(firstOperation)
      .mockReturnValueOnce(secondOperation);

    const first = runner.reinitialize('mode-session');
    const modeChange = runner.reinitialize('mode-session', 'bypass');
    const waiting = (runner as any).awaitNativeReinitialization('mode-session') as Promise<void>;
    let barrierSettled = false;
    void waiting.then(() => { barrierSettled = true; });
    await new Promise((r) => setTimeout(r, 0));
    expect(perform).toHaveBeenCalledTimes(1);

    finishRestart();
    await first;
    await new Promise((r) => setTimeout(r, 0));
    expect(perform).toHaveBeenCalledTimes(2);
    expect(perform).toHaveBeenLastCalledWith('mode-session', 'bypass');
    expect(barrierSettled).toBe(false);

    finishModeRestart();
    await modeChange;
    await waiting;
    expect(barrierSettled).toBe(true);
  });

  it('bounds restart waiting by the original self-report timeout', async () => {
    vi.useFakeTimers();
    try {
      const runner = useDaemon(new SessionRunner(MOCK_CLI));
      const sid = 'self-report-stuck-restart';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (runner as any).nativeSessionReinitializations = new Map([[sid, new Promise<void>(() => {})]]);

      const report = runner.requestTurnCompleteSelfReport(sid, 'report prompt', 100);
      const assertion = expect(report).rejects.toThrow('timed out during session restart');
      await vi.advanceTimersByTimeAsync(100);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════
//  applyEffort — mid-session reasoning-effort change via the
//  apply_flag_settings control_request (OUTBOUND ack, no respawn).
//  Same transport/feed harness as askSideQuestion above; the ack
//  branch is checked BEFORE the side-question branch in the handler.
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession.applyEffort', () => {
  function makeSessionWithStubTransport() {
    const session = useDaemon(new ClaudeCodeSession('task-eff', 'proj', MOCK_CLI));
    const writes: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    return { session, writes };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  it('sends an apply_flag_settings control_request carrying the effort level', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    session.applyEffort('low').catch(() => { /* no ack ever comes: the stub transport never answers */ });
    await new Promise((r) => setTimeout(r, 5));

    expect(writes.length).toBe(1);
    const env = JSON.parse(writes[0]!);
    expect(env.type).toBe('control_request');
    expect(env.request.subtype).toBe('apply_flag_settings');
    expect(env.request.settings.effortLevel).toBe('low');
    expect(typeof env.request_id).toBe('string');
    expect(env.request_id.startsWith('eff-')).toBe(true);
  });

  it('reflects the new effort immediately (for the badge / persistence) before the ack', () => {
    const { session } = makeSessionWithStubTransport();
    session.applyEffort('medium').catch(() => { /* no ack ever comes: the stub transport never answers */ });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._effort).toBe('medium');
  });

  it('resolves true when a success control_response arrives', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.applyEffort('high');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;

    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId },
    });

    await expect(promise).resolves.toBe(true);
  });

  it('rejects on an error control_response', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.applyEffort('low');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;

    feed(session, {
      type: 'control_response',
      response: { subtype: 'error', request_id: requestId, error: 'bad effort' },
    });

    await expect(promise).rejects.toThrow('bad effort');
  });

  it('throws synchronously when the session has no transport', async () => {
    const session = useDaemon(new ClaudeCodeSession('task-eff-dead', 'proj', MOCK_CLI));
    await expect(session.applyEffort('low')).rejects.toThrow('session not started');
  });
});

// ═══════════════════════════════════════════════════════════════════
//  applyModel — mid-session model change via the SAME apply_flag_settings
//  control_request as effort (live-verified on 2.1.170: {model:'sonnet'}
//  flips the NEXT turn's assistant model; [1m] suffixes round-trip; a
//  garbage value is ACKed but ignored → read-back is mandatory).
//  Replaces the old pendingModel → interrupt + --resume respawn path.
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession.applyModel', () => {
  function makeSessionWithStubTransport() {
    const session = useDaemon(new ClaudeCodeSession('task-mdl', 'proj', MOCK_CLI));
    const writes: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    return { session, writes };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  it('sends an apply_flag_settings control_request carrying the CLI model value', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    session.applyModel('sonnet[1m]').catch(() => { /* no ack ever comes: the stub transport never answers */ });
    await new Promise((r) => setTimeout(r, 5));

    expect(writes.length).toBe(1);
    const env = JSON.parse(writes[0]!);
    expect(env.type).toBe('control_request');
    expect(env.request.subtype).toBe('apply_flag_settings');
    expect(env.request.settings.model).toBe('sonnet[1m]');
    expect((env.request_id as string).startsWith('mdl-')).toBe(true);
  });

  it('reflects the new cliModel immediately (for resume persistence) before the ack', () => {
    const { session } = makeSessionWithStubTransport();
    session.applyModel('haiku').catch(() => { /* no ack ever comes: the stub transport never answers */ });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._cliModel).toBe('haiku');
  });

  it('resolves true when a success control_response arrives', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.applyModel('sonnet');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;

    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId },
    });

    await expect(promise).resolves.toBe(true);
  });

  it('throws when the session has no transport', async () => {
    const session = useDaemon(new ClaudeCodeSession('task-mdl-dead', 'proj', MOCK_CLI));
    await expect(session.applyModel('sonnet')).rejects.toThrow('session not started');
  });

  it('refreshAppliedSettings reconciles the live model from applied.model (read-back)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sid-mdl';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._model = 'claude-opus-4-8';
    const promise = session.refreshAppliedSettings('test');
    await new Promise((r) => setTimeout(r, 5));
    const gs = writes.map(w => JSON.parse(w)).find(e => e.request?.subtype === 'get_settings');
    expect(gs).toBeTruthy();
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: gs.request_id,
        // Verbatim 2.1.170 shape after apply_flag_settings{model:'sonnet[1m]'}
        response: { applied: { model: 'us.anthropic.claude-sonnet-4-6[1m]', effort: 'high', ultracode: false } },
      },
    });
    const result = await promise;
    expect(result?.model).toBe('us.anthropic.claude-sonnet-4-6[1m]');
    // _model reconciled to the short display form; _initModel keeps the full ID
    // so 1M-context detection follows the switch.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._model).toBe('claude-sonnet-4-6[1m]');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._initModel).toBe('us.anthropic.claude-sonnet-4-6[1m]');
  });

  it('a turn end reads settings again only after the gap, in the same process; other reasons always read', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = session as any;
    s.claudeSessionId = 'sid-gap';
    s._model = 'claude-opus-4-8';
    Object.defineProperty(session, 'pid', { configurable: true, get: () => 4242 });
    const reads = () => writes.map(w => JSON.parse(w)).filter(e => e.request?.subtype === 'get_settings');
    const answer = async (promise: Promise<unknown>) => {
      await new Promise((r) => setTimeout(r, 5));
      const gs = reads().at(-1);
      feed(session, { type: 'control_response', response: { subtype: 'success', request_id: gs.request_id, response: { applied: { model: 'claude-opus-4-8', effort: 'high' } } } });
      return promise;
    };
    await answer(session.refreshAppliedSettings('turn-end'));
    expect(reads()).toHaveLength(1);
    // A second turn end inside the gap writes no request (each answer is ~200 KB of stream file).
    await expect(session.refreshAppliedSettings('turn-end')).resolves.toBeNull();
    expect(reads()).toHaveLength(1);
    // A change Walnut made reads back at once.
    await answer(session.refreshAppliedSettings('model-change'));
    expect(reads()).toHaveLength(2);
    // Past the gap, or in a new process, a turn end reads again.
    s._settingsReadAt = Date.now() - ClaudeCodeSession.TURN_END_SETTINGS_GAP_MS - 1;
    await answer(session.refreshAppliedSettings('turn-end'));
    expect(reads()).toHaveLength(3);
    Object.defineProperty(session, 'pid', { configurable: true, get: () => 4343 });
    await answer(session.refreshAppliedSettings('turn-end'));
    expect(reads()).toHaveLength(4);
  });
});

// ═══════════════════════════════════════════════════════════════════
//  applyPermissionMode — mid-session permission-mode change via the
//  dedicated set_permission_mode control_request (NO respawn). The third
//  member of the live-settings family after model/effort. Live-verified on
//  2.1.170: the response ECHOES the new mode ({"mode":"plan"}) and the CLI
//  emits a system/status event with the new permissionMode (which the
//  existing status handler reconciles). Replaces pendingMode → --resume.
// ═══════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════
//  forceSettlePermissionRequests — retiring an archived plan session must
//  deny its pending permissions (ExitPlanMode etc.), stop the 60s re-emit
//  timers, and emit SESSION_PERMISSION_RESOLVED so the notification feed
//  stamps the record. Regression for the "archived plan session spams
//  'needs permission approval' every 60s forever" bug.
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession.forceSettlePermissionRequests', () => {
  function makePendingPermissionSession() {
    const session = useDaemon(new ClaudeCodeSession('task-settle', 'proj', MOCK_CLI));
    const writes: string[] = [];
    /* eslint-disable @typescript-eslint/no-explicit-any */
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
      stopTail: () => {},
      kill: () => {},
      detach: () => {},
    };
    (session as any)._active = true;
    (session as any).claudeSessionId = 'settle-sid-1';
    (session as any)._mode = 'default';
    // Feed a real control_request through handleStreamLine so the pending map
    // and the re-emit timer are populated by production code, not by hand.
    (session as any).handleStreamLine(JSON.stringify({
      type: 'control_request',
      request_id: 'req-settle-1',
      request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: 'x' } },
    }));
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return { session, writes };
  }

  it('denies pending requests, clears timers, and emits permission-resolved', async () => {
    const { session, writes } = makePendingPermissionSession();
    expect(session.hasPendingPermission).toBe(true);
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    expect((session as any)._permissionReEmitTimers.size).toBe(1);

    const resolved: BusEvent[] = [];
    bus.subscribe('test-settle', (e) => { resolved.push(e); },
      { global: true, interest: [EventNames.SESSION_PERMISSION_RESOLVED] });

    session.forceSettlePermissionRequests('Plan archived — executing in a new session');

    expect(session.hasPendingPermission).toBe(false);
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    expect((session as any)._permissionReEmitTimers.size).toBe(0);

    // Deny was written to the CLI as a control_response
    const denyLine = writes.map((w) => JSON.parse(w)).find((w) => w.type === 'control_response');
    expect(denyLine).toBeTruthy();
    expect(denyLine.response.request_id).toBe('req-settle-1');
    expect(denyLine.response.response.behavior).toBe('deny');

    const ev = resolved.find((e) => e.name === EventNames.SESSION_PERMISSION_RESOLVED);
    expect(ev).toBeTruthy();
    expect((ev!.data as { requestId: string }).requestId).toBe('req-settle-1');
    expect((ev!.data as { allowed: boolean }).allowed).toBe(false);
    bus.unsubscribe('test-settle');
  });

  it('does not re-queue when the transport is gone (unlike resolvePermissionRequest)', () => {
    const { session } = makePendingPermissionSession();
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    (session as any)._transport = null;

    session.forceSettlePermissionRequests('Session archived');

    // Pending map and timers must be empty even though the deny could not be delivered
    expect(session.hasPendingPermission).toBe(false);
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    expect((session as any)._permissionReEmitTimers.size).toBe(0);
  });

  it('kill() also clears pending permissions and timers', () => {
    const { session } = makePendingPermissionSession();
    session.kill();
    expect(session.hasPendingPermission).toBe(false);
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    expect((session as any)._permissionReEmitTimers.size).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════
//  AskUserQuestion — the CLI's multiple-choice tool reaches the human.
//
//  Two halves are pinned here:
//  (a) a bypass session must NOT auto-approve it (auto-approving replies with
//      the input unchanged, i.e. answers={}, and the CLI then reports a
//      fabricated "User has answered your questions" with nothing in it);
//  (b) resolvePermissionRequest's updatedInputPatch is shallow-merged OVER the
//      original tool input in the allow response, which is how the human's
//      chosen labels become the tool's `answers` argument.
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession AskUserQuestion answers injection', () => {
  const ASK_INPUT = {
    questions: [{
      question: 'Which database?',
      header: 'DB',
      options: [{ label: 'Postgres' }, { label: 'SQLite' }],
    }],
  };

  function makeAskSession(mode: string) {
    const session = useDaemon(new ClaudeCodeSession('task-askq', 'proj', MOCK_CLI));
    const writes: string[] = [];
    /* eslint-disable @typescript-eslint/no-explicit-any */
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
      stopTail: () => {}, kill: () => {}, detach: () => {},
    };
    (session as any)._active = true;
    (session as any).claudeSessionId = 'askq-sid-1';
    (session as any)._mode = mode;
    // Feed a real control_request through production code, not by hand.
    (session as any).handleStreamLine(JSON.stringify({
      type: 'control_request',
      request_id: 'req-askq-1',
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: ASK_INPUT },
    }));
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return { session, writes };
  }

  it('a BYPASS session leaves it pending for the human instead of auto-approving', async () => {
    const { session, writes } = makeAskSession('bypass');
    // A question first asks whether it is a worker's (worker-question.ts: this task
    // has no leader, so it is the user's); the prompt then waits for the human. If
    // the exemption regressed, an allow control_response would land in `writes`.
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    await eventually('the question waiting for the human', () => (session as any)._permissionReEmitTimers.size === 1);
    expect(session.hasPendingPermission).toBe(true);
    expect(writes.filter((w) => w.includes('control_response'))).toEqual([]);
    session.forceSettlePermissionRequests('test cleanup');
  });

  it('a BYPASS session still auto-approves every OTHER tool (behavior unchanged)', async () => {
    const session = useDaemon(new ClaudeCodeSession('task-askq-other', 'proj', MOCK_CLI));
    const writes: string[] = [];
    /* eslint-disable @typescript-eslint/no-explicit-any */
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
      stopTail: () => {}, kill: () => {}, detach: () => {},
    };
    (session as any)._active = true;
    (session as any).claudeSessionId = 'askq-sid-2';
    (session as any)._mode = 'bypass';
    (session as any).handleStreamLine(JSON.stringify({
      type: 'control_request',
      request_id: 'req-bash-1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } },
    }));
    /* eslint-enable @typescript-eslint/no-explicit-any */
    await new Promise((r) => setTimeout(r, 30));
    const allow = writes.map((w) => JSON.parse(w)).find((w) => w.type === 'control_response');
    expect(allow).toBeTruthy();
    expect(allow.response.response.behavior).toBe('allow');
    expect(session.hasPendingPermission).toBe(false);
  });

  it('merges answers into updatedInput, preserving every original input key', async () => {
    const { session, writes } = makeAskSession('default');
    const answers = { 'Which database?': 'Postgres' };

    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const ok = await (session as any).resolvePermissionRequest('req-askq-1', true, undefined, { answers });
    expect(ok).toBe(true);

    const resp = writes.map((w) => JSON.parse(w)).find((w) => w.type === 'control_response');
    expect(resp).toBeTruthy();
    expect(resp.response.request_id).toBe('req-askq-1');
    expect(resp.response.response.behavior).toBe('allow');
    // The tool call() reads BOTH `questions` (to know what it asked) and `answers`
    // (to echo back), so the patch must be a merge, never a replacement.
    expect(resp.response.response.updatedInput).toEqual({ ...ASK_INPUT, answers });
  });

  it('without a patch the allow response still sends the input verbatim', async () => {
    const { session, writes } = makeAskSession('default');
    await session.resolvePermissionRequest('req-askq-1', true);
    const resp = writes.map((w) => JSON.parse(w)).find((w) => w.type === 'control_response');
    expect(resp.response.response.updatedInput).toEqual(ASK_INPUT);
    expect(resp.response.response.updatedInput).not.toHaveProperty('answers');
  });

  it('a deny (Dismiss) carries the message and no updatedInput', async () => {
    const { session, writes } = makeAskSession('default');
    await session.resolvePermissionRequest('req-askq-1', false, 'User dismissed the questions');
    const resp = writes.map((w) => JSON.parse(w)).find((w) => w.type === 'control_response');
    expect(resp.response.response.behavior).toBe('deny');
    expect(resp.response.response.message).toBe('User dismissed the questions');
    expect(resp.response.response.updatedInput).toBeUndefined();
  });
});

describe('ClaudeCodeSession.applyPermissionMode', () => {
  function makeSessionWithStubTransport() {
    const session = useDaemon(new ClaudeCodeSession('task-pmode', 'proj', MOCK_CLI));
    const writes: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    return { session, writes };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  it('sends set_permission_mode with the CLI vocabulary (bypass → bypassPermissions)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // Nothing answers this request, so it rejects when its 15 s timeout fires. Catch
    // that: an unhandled rejection fails the whole file whenever the file is still
    // running 15 s later (a slow interrupted-turn case further down can take that long).
    session.applyPermissionMode('bypass').catch(() => {});
    await new Promise((r) => setTimeout(r, 5));

    expect(writes.length).toBe(1);
    const env = JSON.parse(writes[0]!);
    expect(env.type).toBe('control_request');
    expect(env.request.subtype).toBe('set_permission_mode');
    expect(env.request.mode).toBe('bypassPermissions');
    expect((env.request_id as string).startsWith('pmode-')).toBe(true);
  });

  it('resolves true when the CLI echoes the mode back (verbatim 2.1.170 shape)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.applyPermissionMode('plan');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;

    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: { mode: 'plan' } },
    });

    await expect(promise).resolves.toBe(true);
    // Optimistic in-memory mode set immediately.
    expect(session.mode).toBe('plan');
  });

  it('resolves false when the echo does not match (unconfirmed switch)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.applyPermissionMode('accept');
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;

    // CLI answered but with a different (or missing) mode → not confirmed.
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: {} },
    });

    await expect(promise).resolves.toBe(false);
  });

  it('throws when the session has no transport', async () => {
    const session = useDaemon(new ClaudeCodeSession('task-pmode-dead', 'proj', MOCK_CLI));
    await expect(session.applyPermissionMode('plan')).rejects.toThrow('session not started');
  });
});

// ═══════════════════════════════════════════════════════════════════
//  getContextUsage / getUsage / getBinaryVersion — payload-carrying reads
//  over the same control_request plumbing (shared _pendingPayloadReads).
//  Shapes verbatim from a 2.1.170 live probe.
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession payload reads (context usage / usage / version)', () => {
  function makeSessionWithStubTransport() {
    const session = useDaemon(new ClaudeCodeSession('task-reads', 'proj', MOCK_CLI));
    const writes: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    return { session, writes };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  it('getContextUsage normalizes categories/totals from the get_context_usage payload', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.getContextUsage();
    await new Promise((r) => setTimeout(r, 5));
    const env = JSON.parse(writes[0]!);
    expect(env.request.subtype).toBe('get_context_usage');

    // Verbatim 2.1.170 probe shape (gridRows and colors dropped by normalizer).
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: env.request_id,
        response: {
          categories: [
            { name: 'System prompt', tokens: 6219, color: 'promptBorder' },
            { name: 'MCP tools', tokens: 120132, color: 'cyan' },
            { name: 'Free space', tokens: 5479, color: 'promptBorder' },
          ],
          totalTokens: 111177, maxTokens: 200000, rawMaxTokens: 200000, percentage: 56,
          autocompactSource: 'model-default', isAutoCompactEnabled: false,
          gridRows: [[]],
        },
      },
    });

    const result = await promise;
    expect(result).toEqual({
      categories: [
        { name: 'System prompt', tokens: 6219 },
        { name: 'MCP tools', tokens: 120132 },
        { name: 'Free space', tokens: 5479 },
      ],
      totalTokens: 111177, maxTokens: 200000, percentage: 56,
      // Kept so the picker can explain a clamped denominator instead of just
      // showing it (on 2026-08-23 one place read 10% and another 25%, unexplained).
      rawMaxTokens: 200000, autocompactSource: 'model-default',
      // The CLI's own resolution of auto-compact (settings, legacy file, environment): with it off,
      // the badge is measured against the hard stop.
      autoCompactEnabled: false,
      // No model in this payload: a reading never checked against a model switch.
      model: null,
    });
  });

  it('getContextUsage tolerates an older CLI that omits the window-origin fields', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.getContextUsage();
    await new Promise((r) => setTimeout(r, 5));
    const env = JSON.parse(writes[0]!);
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: env.request_id,
        response: { categories: [], totalTokens: 100, maxTokens: 200000, percentage: 0 },
      },
    });
    const result = await promise;
    expect(result?.rawMaxTokens).toBeNull();
    expect(result?.autocompactSource).toBeNull();
  });

  it('getContextUsage seeds the effective (auto-compact) window via seedCliContextWindow', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(session as any).seedCliContextWindow('test');
    await new Promise((r) => setTimeout(r, 5));
    const env = JSON.parse(writes[0]!);
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: env.request_id,
        // Newer CLIs report the AUTO-COMPACT window here (e.g. env
        // CLAUDE_CODE_AUTO_COMPACT_WINDOW=400000 → 400K on a [1m] session).
        response: { categories: [], totalTokens: 36762, maxTokens: 400000, percentage: 9 },
      },
    });
    await new Promise((r) => setTimeout(r, 5));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._cliContextWindow).toBe(400000);
  });

  // 2026-11-07: report the real window, not a guess from the name. With nothing clamping it the CLI's
  // get_context_usage maxTokens IS the model's window (CLI 2.1.312: autocompactSource "auto"), so a
  // proxy model the name rule cannot name reads exact before its first turn ends; a clamp ("env")
  // stays only the effective window, and the name rule's answer is flagged as an estimate.
  it('an unclamped get_context_usage is the model window, exact; a clamped one is not', async () => {
    resetContextWindowCaches();
    for (const [src, want] of [['auto', { window: 400_000, estimate: false }], ['env', null]] as const) {
      const { session, writes } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = session as any;
      s._initModel = 'gpt-6.1-sol';
      s.seedCliContextWindow('test');
      await new Promise((r) => setTimeout(r, 5));
      const env = JSON.parse(writes[0]!);
      feed(session, { type: 'control_response', response: { subtype: 'success', request_id: env.request_id,
        response: { categories: [], totalTokens: 50_000, maxTokens: 400_000, rawMaxTokens: 400_000, autocompactSource: src, percentage: 12 } } });
      await new Promise((r) => setTimeout(r, 5));
      const r = s.contextReadout(50_000);
      if (want) {
        expect(r).toMatchObject({ contextWindow: want.window, contextWindowSource: 'cli-context-usage' });
        expect(r.contextWindowEstimate).toBeUndefined();
        expect(recallModelWindow(null, 'gpt-6.1-sol')).toBe(400_000);
      } else {
        // The clamp is never the model's own number: a proxy model the name cannot name gets no
        // window (tokens only) rather than the auto-compact point passed off as its window.
        expect(r.contextWindow).toBeUndefined();
        expect(r.autoCompactAt).toBe(400_000);
      }
      resetContextWindowCaches();
    }
    // The name rule alone: an estimate, and said so.
    const { session } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = session as any;
    s._initModel = 'global.anthropic.claude-opus-5-5';
    expect(s.contextReadout(10_000)).toMatchObject({ contextWindow: 1_000_000, contextWindowSource: 'model-string', contextWindowEstimate: true });
    expect(s.contextWindowsForUi()).toMatchObject({ modelMax: 1_000_000, estimate: true });
    // Once the CLI reports it at a turn end, it is exact.
    s._cliRawContextWindow = 1_000_000;
    expect(s.contextReadout(10_000).contextWindowEstimate).toBeUndefined();
  });

  // Review 2026-11-07: a get_context_usage asked before a model switch and answered after it carried
  // the old model's window under the new model's name, exact, into the cache.
  it('a usage read answered after a model switch is not taken as the new model\'s window', async () => {
    resetContextWindowCaches();
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = session as any;
    s._initModel = 'claude-haiku-4-5';
    s.seedCliContextWindow('test');
    await new Promise((r) => setTimeout(r, 5));
    const env = JSON.parse(writes[0]!);
    // The switch lands first (the init line of a resume on another model).
    s._initModel = 'global.anthropic.claude-opus-5-5';
    s._windowGen++;
    feed(session, { type: 'control_response', response: { subtype: 'success', request_id: env.request_id,
      response: { categories: [], totalTokens: 30_000, maxTokens: 200_000, rawMaxTokens: 200_000, autocompactSource: 'auto', model: 'claude-haiku-4-5', percentage: 15 } } });
    await new Promise((r) => setTimeout(r, 5));
    expect(s._cliUnclampedWindow).toBeUndefined();
    expect(s._cliContextWindow).toBeUndefined();
    expect(recallModelWindow(null, 'claude-opus-5-5')).toBeUndefined();
    expect(s.contextReadout(30_000)).toMatchObject({ contextWindow: 1_000_000, contextWindowEstimate: true });
    resetContextWindowCaches();
  });

  it('a [1m] request caches its window apart from the plain model', () => {
    resetContextWindowCaches();
    const { session } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = session as any;
    s._cliModel = 'claude-opus-4-8[1m]';
    s._initModel = 'claude-opus-4-8'; // the init line drops the marker
    s.harvestRawContextWindow({ 'claude-opus-4-8': { contextWindow: 1_000_000 } });
    expect(recallModelWindow(null, 'claude-opus-4-8[1m]')).toBe(1_000_000);
    expect(recallModelWindow(null, 'claude-opus-4-8')).toBeUndefined();
    resetContextWindowCaches();
  });

  // The seed read is the ONLY thing that can put a percentage on the badge of a
  // session that has produced no assistant message since this server started —
  // and for a custom proxy model there is no model-string fallback at all, so
  // without this push the badge sat blank (found in real-UI verification,
  // 2026-08-23). The payload already carries totalTokens; the emit is free.
  it('seedCliContextWindow publishes the percentage so the badge fills without a turn', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(session as any).claudeSessionId = 'sid-seed-emit';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(session as any)._initModel = 'gpt-5.6-sol'; // no [1m] ⇒ no string guess
    // The model's real window, as the CLI reports it for this unrecognized model.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(session as any)._envMaxContextTokens = 1_000_000;
    // Usage updates are addressed to 'main-ai' (the server relays them to the
    // browser), so the probe must subscribe under that name to see them.
    const seen: BusEvent[] = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_USAGE_UPDATE) seen.push(event);
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(session as any).seedCliContextWindow('session-start');
    await new Promise((r) => setTimeout(r, 5));
    const env = JSON.parse(writes[0]!);
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: env.request_id,
        response: { categories: [], totalTokens: 99_366, maxTokens: 400_000, percentage: 25 },
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    const data = seen.at(-1)?.data as {
      contextPercent?: number; contextWindow?: number; inputTokens?: number; autoCompactAt?: number;
    };
    expect(data?.contextWindow).toBe(1_000_000); // the MODEL's max, not the 400K clamp
    expect(data?.inputTokens).toBe(99_366);
    expect(data?.contextPercent).toBe(10);
    // …and the clamp still reaches the UI, as its own fact.
    expect(data?.autoCompactAt).toBe(400_000);
  });

  it('publishes final stream input usage without clearing the badge on zero starts', () => {
    const { session } = makeSessionWithStubTransport();
    (session as any).claudeSessionId = 'sid-final-usage';
    (session as any)._envMaxContextTokens = 1_000_000;
    (session as any)._autoCompactWindow = 500_000;
    const seen: Array<{ inputTokens: number; contextPercent: number }> = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_USAGE_UPDATE) seen.push(event.data as typeof seen[number]);
    });
    const stream = (event: unknown, parent?: string) => feed(session, {
      type: 'stream_event', event, parent_tool_use_id: parent ?? null,
    });
    const start = () => stream({ type: 'message_start', message: {
      id: 'msg-final', usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    } });
    const finish = (usage: unknown) => stream({ type: 'message_delta', usage });
    for (const usage of [
      { input_tokens: 436, cache_creation_input_tokens: 488, cache_read_input_tokens: 265328 },
      { input_tokens: 436, cache_creation_input_tokens: 266262, cache_read_input_tokens: 0 },
      { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 90560 },
    ]) {
      const count = seen.length;
      start();
      feed(session, { type: 'assistant', message: { id: 'msg-final', role: 'assistant', content: [], usage: { input_tokens: 0 } } });
      expect(seen).toHaveLength(count);
      finish(usage);
    }
    expect(seen.map((item) => item.inputTokens)).toEqual([266252, 266698, 90562]);
    expect(seen.map((item) => item.contextPercent)).toEqual([27, 27, 9]);
    finish({ output_tokens: 30 });
    stream({ type: 'message_start', message: { id: 'child', usage: { input_tokens: 1 } } }, 'tool-child');
    stream({ type: 'message_delta', usage: { input_tokens: 1 } }, 'tool-child');
    expect(seen).toHaveLength(3);
    (session as any)._consumedOffset = 100;
    (session as any).handleStreamLine(JSON.stringify({ type: 'stream_event', event: {
      type: 'message_delta', usage: { input_tokens: 800000 },
    } }), 50);
    expect(seen).toHaveLength(3);
    start();
    finish({ input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: null });
    expect(seen.at(-1)?.inputTokens).toBe(10);
  });

  it('merges final input deltas only with the same message start', () => {
    const { session } = makeSessionWithStubTransport();
    (session as any).claudeSessionId = 'sid-partial-usage';
    const seen: number[] = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_USAGE_UPDATE) seen.push((event.data as { inputTokens: number }).inputTokens);
    });
    for (const event of [
      { type: 'message_start', message: { id: 'one', usage: { input_tokens: 10, cache_read_input_tokens: 100 } } },
      { type: 'message_delta', usage: { input_tokens: 20 } },
      { type: 'message_start', message: { id: 'two', usage: { input_tokens: 0 } } },
      { type: 'message_delta', usage: { input_tokens: 30 } },
    ]) feed(session, { type: 'stream_event', event });
    expect(seen).toEqual([120, 30]);
  });

  // ── contextWindowForPercent: the context% denominator ──
  // The denominator is the MODEL'S ABSOLUTE MAX window. An auto-compact setting
  // never moves it: the badge answers "how much of this model am I using", and
  // folding a compaction setting into that is what made the same 99K read as 25%
  // on the pill and 10% in the picker (2026-08-23 report). The compaction point
  // is reported separately, see contextLimits. Rules + sources live in
  // ../../src/providers/context-window.ts.
  describe('contextWindowForPercent', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const win = (session: ClaudeCodeSession, totalInput?: number) => (session as any).contextWindowForPercent(totalInput);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const limits = (session: ClaudeCodeSession, totalInput?: number) => (session as any).contextLimits(totalInput);

    beforeEach(() => { resetContextWindowCaches(); });

    it('divides by the model max the CLI reported, NOT the auto-compact window', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'global.anthropic.claude-fable-5[1m]';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliRawContextWindow = 1_000_000; // modelUsage
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliContextWindow = 400_000; // get_context_usage (clamped)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._autoCompactWindow = 400_000;
      expect(win(session, 200_000)).toBe(1_000_000); // 20% of the model
      expect(limits(session, 200_000)).toEqual({ window: 1_000_000, autoCompactAt: 400_000, stopsAt: null });
    });

    it('reports no compaction point when the session compacts at the model limit', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-sonnet-4-6';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliContextWindow = 200_000;
      expect(limits(session, 50_000)).toEqual({ window: 200_000, autoCompactAt: null, stopsAt: null });
    });

    it('with auto-compact off, reports the hard stop and measures the percent against it', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-sonnet-4-6';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliContextWindow = 200_000;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._autoCompactOff = true;
      // 200K less the 20K summary reserve less the 3K blocking buffer (sessions/context-full.ts).
      expect(limits(session, 176_000)).toEqual({ window: 200_000, autoCompactAt: null, stopsAt: 177_000 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const readout = (session as any).contextReadout(176_000);
      expect(readout.stopsAt).toBe(177_000);
      expect(readout.contextPercent).toBe(99);
      // An output cap under 20K shrinks the reserve.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._maxOutputTokens = 8_192;
      expect(limits(session, 176_000).stopsAt).toBe(188_808);
    });

    it('CLI answer outranks the string guess (custom >200K window)', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'some-proxy-model'; // no [1m] marker
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliRawContextWindow = 262_000;
      expect(win(session, 100_000)).toBe(262_000);
    });

    it('falls back to the string guess when the CLI never answered', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-sonnet-4-6';
      expect(win(session)).toBe(200_000);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-sonnet-4-6[1m]';
      expect(win(session)).toBe(1_000_000);
    });

    it('observed tokens above the window force 1M (resume lost the [1m] suffix)', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-sonnet-4-6'; // suffix lost
      expect(win(session, 250_000)).toBe(1_000_000);
    });

    // A stored window can be a guess (200K). If an attach restores it as the CLI's own reading and the
    // picker's panel asks for the window with no tokens, nothing can correct it until the running turn
    // ends, and the panel shows more than 100% of the context in use.
    it('the panel window is lifted by the CLI effective window and the tokens seen, never a stored guess', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = session as any;
      s._initModel = 'claude-opus-9'; // a Claude id no catalog row names
      s._recordWindowHint = 200_000;
      expect(s.contextWindowsForUi().modelMax).toBe(200_000);
      s._cliContextWindow = 500_000; // get_context_usage.maxTokens at session start
      expect(s.contextWindowsForUi()).toMatchObject({ modelMax: 1_000_000, autoCompactAt: 500_000 });
      s._cliContextWindow = undefined;
      s.contextReadout(324_400); // a usage push
      expect(s.contextWindowsForUi().modelMax).toBe(1_000_000);
      expect(s.contextReadout(324_400).contextPercent).toBe(32);
    });

    it('a model with 1M built in reads 1M from its id alone', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-opus-5-5';
      expect(win(session)).toBe(1_000_000);
    });

    it('a custom proxy model with nothing CLI-sourced yields NO denominator', () => {
      const { session } = makeSessionWithStubTransport();
      // The 2026-08-23 incident: an Anthropic-shaped 200K guess for gpt-5.6-sol
      // put 50% on the badge, which then collapsed to 10% one turn later.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'gpt-5.6-sol';
      expect(win(session, 99_366)).toBeNull();
    });

    it('an auto-compact clamp alone is NOT a denominator for an unknown model', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'gpt-5.6-sol';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._autoCompactWindow = 400_000;
      expect(win(session, 99_366)).toBeNull(); // the clamp says nothing about the model
    });

    it('CLAUDE_CODE_MAX_CONTEXT_TOKENS answers for an unrecognized model', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'gpt-5.6-sol';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._envMaxContextTokens = 1_000_000;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._autoCompactWindow = 400_000;
      expect(win(session, 99_366)).toBe(1_000_000); // 10%, and it stays 10%
      expect(limits(session, 99_366).autoCompactAt).toBe(400_000);
    });

    it('result.modelUsage sets the model window verbatim — no clamping', () => {
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'global.anthropic.claude-fable-5[1m]';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._autoCompactWindow = 400_000;
      // Verbatim modelUsage block from a live 2.1.220 result event.
      feed(session, {
        type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'sid-mu',
        modelUsage: {
          'global.anthropic.claude-fable-5[1m]': {
            inputTokens: 244, outputTokens: 281264, costUSD: 36.57, contextWindow: 1_000_000,
          },
        },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((session as any)._cliRawContextWindow).toBe(1_000_000);
      expect(win(session, 200_000)).toBe(1_000_000);
    });

    it('caches the harvested window for the next session on this host+model', () => {
      // The exact window only arrives at a turn END, so a fresh session on the
      // same model would otherwise spend its first turn with no percentage.
      const { session } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'gpt-5.6-sol';
      feed(session, {
        type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'sid-mu-cache',
        modelUsage: { 'gpt-5.6-sol': { contextWindow: 1_000_000 } },
      });
      expect(recallModelWindow(null, 'gpt-5.6-sol')).toBe(1_000_000);

      const { session: fresh } = makeSessionWithStubTransport();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(fresh as any)._initModel = 'gpt-5.6-sol';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((fresh as any).contextWindowForPercent(99_366)).toBe(1_000_000);
    });

    it('modelUsage matches the main model by normalized key, not the largest window', () => {
      const { session } = makeSessionWithStubTransport();
      // init said a short id; result key carries provider prefix + [1m]
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-sonnet-4-6';
      feed(session, {
        type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'sid-mu2',
        modelUsage: {
          'us.anthropic.claude-sonnet-4-6-v1:0': { contextWindow: 200_000 },
          'us.anthropic.claude-haiku-4-5-v1:0': { contextWindow: 1_000_000 }, // subagent — must NOT win
        },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((session as any)._cliRawContextWindow).toBe(200_000);
    });

    it('model change clears BOTH cached windows (old window must not leak)', () => {
      const { session } = makeSessionWithStubTransport();
      // The init handler renames the transport before capturing the model —
      // the minimal stub needs those members or the handler dies mid-way.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._transport.renameForSession = () => {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._transport.outputFile = '/tmp/sid-mu3.jsonl';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'claude-fable-5[1m]';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliRawContextWindow = 1_000_000;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliContextWindow = 400_000;
      // /model switch → resume fires a fresh init with the new model
      feed(session, { type: 'system', subtype: 'init', session_id: 'sid-mu3', model: 'claude-haiku-4-5' });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((session as any)._cliRawContextWindow).toBeUndefined();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((session as any)._cliContextWindow).toBeUndefined();
      expect(win(session, 50_000)).toBe(200_000);
    });

    it('a model switch lands on the new MODEL\'s window, not a 5x-wrong guess', () => {
      // A model switch must not replay the whole discovery ladder: the host+model
      // cache answers for the new model immediately.
      const { session } = makeSessionWithStubTransport();
      rememberModelWindow(null, 'gpt-5.6-sol', 1_000_000);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._transport.renameForSession = () => {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._transport.outputFile = '/tmp/sid-mu4.jsonl';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._initModel = 'global.anthropic.claude-fable-5[1m]';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(session as any)._cliRawContextWindow = 1_000_000;
      expect(win(session, 99_366)).toBe(1_000_000);
      feed(session, { type: 'system', subtype: 'init', session_id: 'sid-mu4', model: 'openai.gpt-5.6-sol' });
      expect(win(session, 99_366)).toBe(1_000_000); // same denominator, no jump
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((session as any)._model).toBe('gpt-5.6-sol'); // not "6-sol"
    });
  });

  it('getUsage resolves the session block (cost + per-model usage)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.getUsage();
    await new Promise((r) => setTimeout(r, 5));
    const env = JSON.parse(writes[0]!);
    expect(env.request.subtype).toBe('get_usage');

    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: env.request_id,
        response: {
          session: {
            total_cost_usd: 0.139,
            model_usage: { 'us.anthropic.claude-haiku-4-5-20251001-v1:0': { inputTokens: 10, outputTokens: 86, contextWindow: 200000 } },
          },
          subscription_type: null,
        },
      },
    });

    const result = await promise;
    expect(result?.total_cost_usd).toBe(0.139);
    expect((result?.model_usage as Record<string, unknown>)['us.anthropic.claude-haiku-4-5-20251001-v1:0']).toBeTruthy();
  });

  it('getBinaryVersion resolves {version, buildTime}; errors resolve null (untrusted)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const p1 = session.getBinaryVersion();
    await new Promise((r) => setTimeout(r, 5));
    const env1 = JSON.parse(writes[0]!);
    expect(env1.request.subtype).toBe('get_binary_version');
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: env1.request_id, response: { version: '2.1.170', buildTime: '2026-06-09T15:09:09Z' } },
    });
    await expect(p1).resolves.toEqual({ version: '2.1.170', buildTime: '2026-06-09T15:09:09Z' });

    const p2 = session.getContextUsage();
    await new Promise((r) => setTimeout(r, 5));
    const env2 = JSON.parse(writes[1]!);
    feed(session, {
      type: 'control_response',
      response: { subtype: 'error', request_id: env2.request_id, error: 'unknown subtype' },
    });
    await expect(p2).resolves.toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════
//  getSettings — read the CLI's TRUE runtime effort via get_settings.
//  The apply_flag_settings ACK can't be trusted (CLI silently overrides
//  via env / downgrades unsupported levels and still ACKs success), so
//  we read back response.response.applied.effort — the runtime-resolved
//  value. Verified verbatim against binary 2.1.170.
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession.getSettings (effort read-back)', () => {
  function makeSessionWithStubTransport() {
    const session = useDaemon(new ClaudeCodeSession('task-gs', 'proj', MOCK_CLI));
    const writes: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    return { session, writes };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  it('sends a get_settings control_request', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    void session.getSettings();
    await new Promise((r) => setTimeout(r, 5));
    expect(writes.length).toBe(1);
    const env = JSON.parse(writes[0]!);
    expect(env.type).toBe('control_request');
    expect(env.request.subtype).toBe('get_settings');
    expect((env.request_id as string).startsWith('gs-')).toBe(true);
  });

  it('preserves applied runtime settings and the effective configured default', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.getSettingsSnapshot();
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;
    // Real shape (verbatim 2.1.170): response.response.applied.effort is the
    // runtime truth; effective.effortLevel is the disk merge (ignored here).
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: {
          effective: { effortLevel: 'xhigh' },
          sources: { effortLevel: 'userSettings' },
          applied: { model: 'claude-opus-4-8', effort: 'high', ultracode: false }, // env override → high
        },
      },
    });
    // `sources` in the CLI payload is intentionally NOT plumbed through — no
    // consumer reads it; the snapshot carries only applied + effective.
    await expect(promise).resolves.toEqual({
      applied: { model: 'claude-opus-4-8', effort: 'high', ultracode: false },
      effective: { effortLevel: 'xhigh' },
    });
  });

  it('resolves null on an error control_response (untrusted — never clobber)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.getSettings();
    await new Promise((r) => setTimeout(r, 5));
    const requestId = JSON.parse(writes[0]!).request_id as string;
    feed(session, {
      type: 'control_response',
      response: { subtype: 'error', request_id: requestId, error: 'nope' },
    });
    await expect(promise).resolves.toBeNull();
  });

  it('resolves null (not throw) when there is no transport', async () => {
    const session = useDaemon(new ClaudeCodeSession('task-gs-dead', 'proj', MOCK_CLI));
    await expect(session.getSettings()).resolves.toBeNull();
  });

  it('refreshEffectiveEffort reconciles _effectiveEffort from applied.effort and flags override', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sid-gs';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._effort = 'xhigh';         // requested xhigh
    const promise = session.refreshEffectiveEffort('test');
    await new Promise((r) => setTimeout(r, 5));
    // find the get_settings write (refreshEffectiveEffort calls getSettings internally)
    const gs = writes.map(w => JSON.parse(w)).find(e => e.request?.subtype === 'get_settings');
    expect(gs).toBeTruthy();
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: gs.request_id,
        response: { applied: { model: 'claude-opus-4-8', effort: 'high' } }, // env forced high
      },
    });
    const eff = await promise;
    expect(eff).toBe('high');                    // true runtime value
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._effectiveEffort).toBe('high');
    // requested xhigh ≠ effective high ⇒ this is the "overridden" case the badge flags
  });

  // Regression: the read-back must be PUSHED to the browser, not only persisted.
  // The panel fetches the session record once at mount, but the session-start
  // read-back lands ~1.5s later — with no event, the composer's effort pill kept
  // rendering its own guess while the picker (which live-pulls get_settings on
  // open) showed the CLI's real level. Two surfaces, one truth: the event is the
  // delivery path (effectiveEffort is not part of SessionStatusSnapshot).
  it('emits session:settings-applied with the read-back so the composer pill matches the picker', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sid-push';
    // No requested effort — the real-world case: the level lives in the CLI's own
    // settings.json (effortLevel: xhigh), which Walnut never asked for.
    const pushed: BusEvent[] = [];
    bus.subscribe('web-ui', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_SETTINGS_APPLIED) pushed.push(event);
    });
    const promise = session.refreshAppliedSettings('session-start');
    await new Promise((r) => setTimeout(r, 5));
    const gs = writes.map(w => JSON.parse(w)).find(e => e.request?.subtype === 'get_settings');
    feed(session, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: gs.request_id,
        response: { applied: { model: 'global.anthropic.claude-fable-5[1m]', effort: 'xhigh' } },
      },
    });
    await promise;
    expect(pushed.length).toBe(1);
    expect(pushed[0]!.data).toMatchObject({
      sessionId: 'sid-push',
      effectiveEffort: 'xhigh',      // what the pill must now render
      requestedEffort: null,         // nothing was requested — the guess had no basis
      model: 'global.anthropic.claude-fable-5[1m]',
    });
  });

  // A CLI started with no message (the session a move to another host makes) sends no init until its first turn.
  it('a CLI started with no message is asked for its model and menu before its first turn, again when it did not answer', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inner = session as any;
    inner.claudeSessionId = 'sid-idle';
    const pushed: BusEvent[] = [];
    bus.subscribe('web-ui', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_SETTINGS_APPLIED) pushed.push(event);
    });
    const asked = (subtype: string) => writes.map(w => JSON.parse(w)).filter(e => e.request?.subtype === subtype);
    const answer = (id: string, response: unknown) => feed(session, { type: 'control_response', response: { request_id: id, ...(response as object) } });
    inner.readBeforeFirstTurn([0, 0, 0]);
    await vi.waitFor(() => expect(asked('get_settings')).toHaveLength(1));
    answer(asked('get_settings')[0].request_id, { subtype: 'error', error: 'not yet' });
    await vi.waitFor(() => expect(asked('get_settings')).toHaveLength(2));
    answer(asked('get_settings')[1].request_id, { subtype: 'success', response: { applied: { model: 'claude-opus-5-6', effort: 'high' } } });
    await vi.waitFor(() => expect(asked('list_models')).toHaveLength(1));
    expect(pushed.map((e) => (e.data as { model?: string }).model)).toEqual(['claude-opus-5-6']);
    // A process that took its place is not asked on behalf of the old one.
    inner._initEffortRead = false;
    inner.readBeforeFirstTurn([5]);
    inner._transportGeneration++;
    await new Promise((r) => setTimeout(r, 30));
    expect(asked('get_settings')).toHaveLength(2);
  });

  // An UNTRUSTED read (old CLI / timeout / error) must not emit: pushing a null
  // here would clobber a known-good badge with "unknown" on every hiccup.
  it('does not emit session:settings-applied when the read is untrusted', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sid-untrusted';
    const pushed: BusEvent[] = [];
    bus.subscribe('web-ui', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_SETTINGS_APPLIED) pushed.push(event);
    });
    const promise = session.refreshAppliedSettings('session-start');
    await new Promise((r) => setTimeout(r, 5));
    const gs = writes.map(w => JSON.parse(w)).find(e => e.request?.subtype === 'get_settings');
    feed(session, {
      type: 'control_response',
      response: { subtype: 'error', request_id: gs.request_id, error: 'unsupported' },
    });
    await expect(promise).resolves.toBeNull();
    expect(pushed).toEqual([]);
  });
});

// Verifies the per-session model catalog: getModelCatalog() sends ONE
// `list_models` control_request (the CLI's read-only catalog query, 2.1.199+),
// falls back to `initialize` when the CLI errors it (old builds answer with a
// fast explicit "Unsupported control request subtype"), sanitizes the
// response's models[] (the CLI's own allowlist-filtered picker source), caches
// it on the session, shares an in-flight fetch between parallel callers, and
// drops the cache on the documented invalidation events. Same stub-transport
// pattern as getSettings.
describe('ClaudeCodeSession.getModelCatalog', () => {
  function makeSessionWithStubTransport() {
    const session = useDaemon(new ClaudeCodeSession('task-cat', 'proj', MOCK_CLI));
    const writes: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transport = {
      writeRaw: (json: string) => { writes.push(json); return Promise.resolve(true); },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    return { session, writes };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  // Real 2.1.199 list_models/initialize response shape (trimmed — the two
  // subtypes serve models[] from the same function in the CLI).
  const CLI_MODELS = [
    { value: 'default', resolvedModel: 'global.anthropic.claude-fable-5', displayName: 'Default' },
    {
      value: 'global.anthropic.claude-fable-5', resolvedModel: 'global.anthropic.claude-fable-5',
      displayName: 'Fable', description: 'Fast & capable',
      supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    },
    {
      value: 'global.anthropic.claude-opus-4-8[1m]', resolvedModel: 'global.anthropic.claude-opus-4-8[1m]',
      displayName: 'Opus (1M context)', disabled: true,
    },
  ];

  async function fetchWithReply(session: ClaudeCodeSession, writes: string[], models: unknown) {
    const promise = session.getModelCatalog();
    await new Promise((r) => setTimeout(r, 5));
    const env = writes.map((w) => JSON.parse(w)).find((e) => e.request?.subtype === 'list_models');
    expect(env).toBeTruthy();
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: env.request_id, response: { models } },
    });
    return promise;
  }

  it('sends a list_models control_request and returns the sanitized catalog', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const catalog = await fetchWithReply(session, writes, CLI_MODELS);
    expect(writes.length).toBe(1);
    expect((JSON.parse(writes[0]!).request_id as string).startsWith('lm-')).toBe(true);
    expect(catalog).not.toBeNull();
    expect(catalog!.models.map((m) => m.value)).toEqual([
      'default', 'global.anthropic.claude-fable-5', 'global.anthropic.claude-opus-4-8[1m]',
    ]);
    expect(catalog!.models[1]).toMatchObject({
      displayName: 'Fable', supportsEffort: true,
      supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(catalog!.models[2].disabled).toBe(true);
    expect(typeof catalog!.fetchedAt).toBe('number');
  });

  it('drops malformed rows and filters bogus effort levels', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const catalog = await fetchWithReply(session, writes, [
      { value: '', displayName: 'no value' },              // dropped
      { displayName: 'missing value' },                    // dropped
      { value: 'm1' },                                     // dropped (no displayName)
      { value: 'ok', displayName: 'OK', supportedEffortLevels: ['high', 'ultra', 42] },
    ]);
    expect(catalog!.models).toHaveLength(1);
    expect(catalog!.models[0].supportedEffortLevels).toEqual(['high']);
  });

  it('resolves null when models is missing or empty after sanitize (old CLI)', async () => {
    const a = makeSessionWithStubTransport();
    expect(await fetchWithReply(a.session, a.writes, undefined)).toBeNull();
    const b = makeSessionWithStubTransport();
    expect(await fetchWithReply(b.session, b.writes, [{ displayName: 'junk only' }])).toBeNull();
  });

  it('falls back to initialize when the CLI errors list_models (old build)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.getModelCatalog();
    await new Promise((r) => setTimeout(r, 5));
    // Old CLI: fast explicit error on the unknown subtype…
    const lmId = JSON.parse(writes[0]!).request_id as string;
    expect(lmId.startsWith('lm-')).toBe(true);
    feed(session, { type: 'control_response', response: { subtype: 'error', request_id: lmId, error: 'Unsupported control request subtype: list_models' } });
    await new Promise((r) => setTimeout(r, 5));
    // …must trigger a second write: the initialize fallback.
    expect(writes.length).toBe(2);
    const initEnv = JSON.parse(writes[1]!);
    expect(initEnv.request?.subtype).toBe('initialize');
    expect((initEnv.request_id as string).startsWith('init-')).toBe(true);
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: initEnv.request_id, response: { pid: 1, models: CLI_MODELS } },
    });
    const catalog = await promise;
    expect(catalog!.models).toHaveLength(3);
  });

  it('resolves null when both subtypes error, and with no transport', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const promise = session.getModelCatalog();
    await new Promise((r) => setTimeout(r, 5));
    feed(session, { type: 'control_response', response: { subtype: 'error', request_id: JSON.parse(writes[0]!).request_id, error: 'nope' } });
    await new Promise((r) => setTimeout(r, 5));
    feed(session, { type: 'control_response', response: { subtype: 'error', request_id: JSON.parse(writes[1]!).request_id, error: 'nope' } });
    await expect(promise).resolves.toBeNull();
    expect(writes.length).toBe(2);

    const bare = useDaemon(new ClaudeCodeSession('task-cat-dead', 'proj', MOCK_CLI));
    await expect(bare.getModelCatalog()).resolves.toBeNull();
  });

  it('does NOT fall back to initialize when list_models times out (CLI unresponsive)', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // Tiny budget, no reply: the list_models wait consumes it all — a second
    // attempt against an unresponsive CLI would just hang the same way.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (session as any).fetchModelCatalog(80);
    expect(result).toBeNull();
    expect(writes.length).toBe(1);
    expect(JSON.parse(writes[0]!).request?.subtype).toBe('list_models');
  });

  it('caches: second call answers from cache with zero extra writes', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    await fetchWithReply(session, writes, CLI_MODELS);
    const again = await session.getModelCatalog();
    expect(writes.length).toBe(1);
    expect(again!.models).toHaveLength(3);
  });

  it('parallel callers share ONE in-flight initialize write', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    const p1 = session.getModelCatalog();
    const p2 = session.getModelCatalog();
    await new Promise((r) => setTimeout(r, 5));
    expect(writes.length).toBe(1);
    const requestId = JSON.parse(writes[0]!).request_id as string;
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: { models: CLI_MODELS } },
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1!.models).toHaveLength(3);
    expect(r2!.models).toHaveLength(3);
  });

  it('invalidateModelCatalog forces a refetch; force:true bypasses a warm cache', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    await fetchWithReply(session, writes, CLI_MODELS);

    session.invalidateModelCatalog();
    const p2 = session.getModelCatalog();
    await new Promise((r) => setTimeout(r, 5));
    expect(writes.length).toBe(2); // cache dropped → second initialize write
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: JSON.parse(writes[1]!).request_id, response: { models: CLI_MODELS.slice(0, 2) } },
    });
    expect((await p2)!.models).toHaveLength(2);

    const p3 = session.getModelCatalog({ force: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(writes.length).toBe(3); // warm cache bypassed
    feed(session, {
      type: 'control_response',
      response: { subtype: 'success', request_id: JSON.parse(writes[2]!).request_id, response: { models: CLI_MODELS } },
    });
    expect((await p3)!.models).toHaveLength(3);
  });

  it('teardown (_rejectAllSideQuestions path) clears the cache', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    await fetchWithReply(session, writes, CLI_MODELS);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._rejectAllSideQuestions('teardown');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._modelCatalog).toBeNull();
  });

  it('ignores an old transport catalog result without clearing the new fetch', async () => {
    const { session } = makeSessionWithStubTransport();
    let resolveOld!: (models: typeof CLI_MODELS) => void;
    let resolveNew!: (models: typeof CLI_MODELS) => void;
    const oldFetch = new Promise<typeof CLI_MODELS>((resolve) => { resolveOld = resolve; });
    const newFetch = new Promise<typeof CLI_MODELS>((resolve) => { resolveNew = resolve; });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.spyOn(session as any, 'fetchModelCatalog')
      .mockReturnValueOnce(oldFetch)
      .mockReturnValueOnce(newFetch);

    const oldRequest = session.getModelCatalog();
    // Simulate transport replacement: generation advances and the new process gets
    // its own independent catalog fetch while the old Promise is still settling.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._transportGeneration++;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._modelCatalogInflight = null;
    const newRequest = session.getModelCatalog();

    resolveOld(CLI_MODELS);
    await expect(oldRequest).resolves.toBeNull();
    // Old finally must not clear the replacement process's in-flight fetch.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._modelCatalogInflight).not.toBeNull();

    const replacementModels = CLI_MODELS.slice(0, 1);
    resolveNew(replacementModels as typeof CLI_MODELS);
    await expect(newRequest).resolves.toMatchObject({ models: replacementModels });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((session as any)._modelCatalog.models).toEqual(replacementModels);
  });

  // ── Eager catalog side effects: every REAL fetch emits SESSION_MODEL_CATALOG
  // (clients render without a per-open pull) and writes the host-level store
  // (feeds the quick-session dropdown / dead-session pickers). Cache hits do
  // neither — the push would be redundant.
  it('a real fetch emits session:model-catalog and writes the host store; a cache hit does not re-emit', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sid-cat-push';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._cwd = '/tmp/proj';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._spawnTs = 1_700_000_000_000;

    const events: BusEvent[] = [];
    bus.subscribe('main-ai', (e) => { if (e.name === EventNames.SESSION_MODEL_CATALOG) events.push(e); });

    await fetchWithReply(session, writes, CLI_MODELS);
    // The dynamic import and the store's write chain: waited for, then the file write flushed.
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 5_000, interval: 20 });
    const data = events[0]!.data as { sessionId: string; host?: string; models: unknown[]; fetchedAt: string };
    expect(data.sessionId).toBe('sid-cat-push');
    expect(data.host).toBeUndefined(); // local session → no host field
    expect(data.models).toHaveLength(3);
    expect(typeof data.fetchedAt).toBe('string');
    // A leader ranks a host's menu by the start of the process that answered.
    expect((data as { sourceSpawnTs?: number }).sourceSpawnTs).toBe(1_700_000_000_000);

    // Host store written under the local key, cwd recorded.
    const { getHostModelCatalog, _resetHostModelCatalogCache, _flushHostModelCatalogWrites } = await import('../../src/core/host-model-catalog.js');
    await _flushHostModelCatalogWrites();
    _resetHostModelCatalogCache(); // force a disk read — proves persistence, not just memory
    const stored = await getHostModelCatalog(null);
    expect(stored?.models).toHaveLength(3);
    expect(stored?.cwd).toBe('/tmp/proj');

    // Cache hit → no second emit, no extra write.
    await session.getModelCatalog();
    expect(events).toHaveLength(1);
    expect(writes).toHaveLength(1);
  });

  it('the older model a session itself runs is a row of its own menu, never of its host\'s', async () => {
    const { session, writes } = makeSessionWithStubTransport();
    /* eslint-disable @typescript-eslint/no-explicit-any */
    (session as any).claudeSessionId = 'sid-cat-own';
    (session as any)._host = 'own-row-host';
    (session as any)._cliModel = 'global.anthropic.claude-opus-5-5[1m]';
    // Switched since: Claude Code goes on listing the first one.
    (session as any)._cliModel = 'opus';
    /* eslint-enable @typescript-eslint/no-explicit-any */
    const events: BusEvent[] = [];
    bus.subscribe('main-ai', (e) => { if (e.name === EventNames.SESSION_MODEL_CATALOG) events.push(e); });
    const menu = [
      { value: 'opus', displayName: 'Opus 5.6', description: '', resolvedModel: 'claude-opus-5-6' },
      { value: 'global.anthropic.claude-opus-5-5[1m]', displayName: 'Opus 5.5', description: '', resolvedModel: 'global.anthropic.claude-opus-5-5' },
    ];
    const own = await fetchWithReply(session, writes, menu);
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 5_000, interval: 20 });
    expect((events[0]!.data as { models: Array<{ value: string }> }).models.map((m) => m.value)).toEqual(['opus']);
    const { getHostModelCatalog } = await import('../../src/core/host-model-catalog.js');
    expect((await getHostModelCatalog('own-row-host'))?.models.map((m) => m.value)).toEqual(['opus']);
    expect((own as { models: unknown[] }).models).toHaveLength(2);
  });

  it('handleStreamLine init event triggers ONE deferred eager fetch (list_models write)', async () => {
    vi.useFakeTimers();
    try {
      const { session, writes } = makeSessionWithStubTransport();
      // The init branch renames the transport's stream file to the real session
      // id — the minimal stub needs those members or the branch throws before
      // reaching the eager-fetch scheduling.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Object.assign((session as any)._transport, {
        renameForSession: () => {},
        outputFile: '/tmp/stub-output.jsonl',
      });
      // Init event: the CLI announcing itself — must schedule the eager fetch.
      feed(session, { type: 'system', subtype: 'init', session_id: 'sid-eager-1', model: 'claude-fable-5' });
      expect(writes).toHaveLength(0); // deferred, not immediate (CLI still wiring ask())
      await vi.advanceTimersByTimeAsync(1600);
      const lm = writes.map((w) => JSON.parse(w)).filter((e) => e.request?.subtype === 'list_models');
      expect(lm).toHaveLength(1);

      // A second init (new TURN, same process, catalog cached) must NOT refetch.
      feed(session, {
        type: 'control_response',
        response: { subtype: 'success', request_id: JSON.parse(writes[writes.length - 1]!).request_id, response: { models: CLI_MODELS } },
      });
      await vi.advanceTimersByTimeAsync(10)
      feed(session, { type: 'system', subtype: 'init', session_id: 'sid-eager-1', model: 'claude-fable-5' });
      await vi.advanceTimersByTimeAsync(1600);
      const lmAfter = writes.map((w) => JSON.parse(w)).filter((e) => e.request?.subtype === 'list_models');
      expect(lmAfter).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Turn-ledger live round-trip — SessionRunner.currentTurn() through a REAL
//  daemon (MockDaemon), not a stubbed transport. Proves the promissory note
//  opened by setActiveProcessing (processNext) settles with the outcome
//  clearActiveProcessing's call sites already decide, end-to-end through the
//  same daemon/session-manager plumbing production code uses.
// ═══════════════════════════════════════════════════════════════════

describe('SessionRunner.currentTurn — live daemon round-trip', () => {
  let daemon: MockDaemon;
  let runner: SessionRunner;

  beforeEach(async () => {
    daemon = await createMockDaemon();
    await localDaemonIs(daemon);
    runner = useDaemon(new SessionRunner(MOCK_CLI));
    runner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`);
    runner.init();
  });

  afterEach(async () => {
    runner.destroyAndKill();
    await localDaemonIs(null);
    await daemon.stop();
  });

  it('currentTurn resolves with the result outcome once the real turn completes', async () => {
    const collected = collectEvents();
    const sessionId = 'ledger-live-task';

    bus.emit(EventNames.SESSION_START, {
      taskId: sessionId,
      message: 'hello ledger',
      project: 'test-proj',
    }, ['session-runner'], { source: 'test' });

    // handleStart's `this.sessions.set(mapKey, session)` runs asynchronously
    // after SESSION_START is emitted (it's inside an async bus handler) — poll
    // until the session object exists before awaiting its sessionReady.
    let liveSession: ClaudeCodeSession | undefined;
    for (let i = 0; i < 200 && !liveSession; i++) {
      liveSession = runner.getByTaskId(sessionId);
      if (!liveSession) await new Promise((r) => setTimeout(r, 10));
    }
    expect(liveSession).toBeDefined();
    const claudeSessionId = await liveSession!.sessionReady;
    expect(claudeSessionId).toBeTruthy();

    // By the time sessionReady resolves the FIRST turn may already be settling
    // (init arrives before result). Wait for its result before starting a fresh,
    // independently-observable second turn on the same session.
    await waitForResult(collected);
    // The mock CLI is single-turn: it exits right after that result. Wait until
    // the session has seen the exit, so the second send takes the --resume path
    // inside ONE ledger turn. Sent before the exit lands, the write finds the
    // process dead, the line goes back to the queue and is delivered in a second
    // ledger turn that opens after this one settles (about 1 run in 9 under load).
    for (let i = 0; i < 500 && liveSession!.processEndCount === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(liveSession!.processEndCount).toBeGreaterThan(0);

    // Re-drive a second turn on the SAME session and observe currentTurn
    // transition open → settled live, through the real daemon round-trip.
    const collected2 = collectEvents();
    await enqueueMessage(claudeSessionId, 'second turn');
    bus.emit(EventNames.SESSION_SEND, {
      sessionId: claudeSessionId,
      message: 'second turn',
    }, ['session-runner'], { source: 'test' });

    // Poll until the turn opens (processNext's setActiveProcessing runs async).
    let openPromise: Promise<import('../../src/providers/turn-ledger.js').TurnOutcome> | undefined;
    const pollStart = Date.now();
    while (!openPromise && Date.now() - pollStart < 5000) {
      openPromise = runner.currentTurn(claudeSessionId);
      if (!openPromise) await new Promise((r) => setTimeout(r, 10));
    }
    expect(openPromise).toBeDefined();

    await waitForResult(collected2);

    const outcome = await openPromise!;
    expect(outcome).toEqual({ kind: 'result', isError: false });
    // Settled — no longer open.
    expect(runner.currentTurn(claudeSessionId)).toBeUndefined();
  });

  // The activeProcessing safety timer re-arms while the session under the id runs a
  // turn that has not ended (inTurn, active-processing-live-turn.test.ts). This
  // pins that on a real session through the daemon: it holds from the resume spawn
  // to the result, and the result ends it.
  it('a running turn reads inTurn from its resume spawn until its result', async () => {
    const collected = collectEvents();
    const sessionId = 'ledger-live-watermark-task';
    bus.emit(EventNames.SESSION_START, { taskId: sessionId, message: 'hello', project: 'test-proj' }, ['session-runner'], { source: 'test' });
    let liveSession: ClaudeCodeSession | undefined;
    for (let i = 0; i < 200 && !liveSession; i++) {
      liveSession = runner.getByTaskId(sessionId);
      if (!liveSession) await new Promise((r) => setTimeout(r, 10));
    }
    const claudeSessionId = await liveSession!.sessionReady;
    await waitForResult(collected);
    for (let i = 0; i < 500 && liveSession!.processEndCount === 0; i++) await new Promise((r) => setTimeout(r, 10));

    const collected2 = collectEvents();
    await enqueueMessage(claudeSessionId, 'slow:2500 second turn');
    bus.emit(EventNames.SESSION_SEND, { sessionId: claudeSessionId, message: 'slow:2500 second turn' }, ['session-runner'], { source: 'test' });
    let openPromise: Promise<unknown> | undefined;
    const pollStart = Date.now();
    while (!openPromise && Date.now() - pollStart < 5000) {
      openPromise = runner.currentTurn(claudeSessionId);
      if (!openPromise) await new Promise((r) => setTimeout(r, 10));
    }
    expect(openPromise).toBeDefined();
    const live = () => runner.findSessionByClaudeId(claudeSessionId)!;
    // Sampled until the result. The entry opens just before the spawn, so the first
    // samples may still read the old process's idle; from the spawn on, in flight.
    const samples: boolean[] = [];
    while (collected2.results.length === 0 && Date.now() - pollStart < 20_000) {
      samples.push(live().inTurn);
      await new Promise((r) => setTimeout(r, 100));
    }
    const fromSpawn = samples.slice(samples.indexOf(true), -2);
    expect(samples.indexOf(true)).toBeGreaterThanOrEqual(0);
    // A cold resume under load may take a few seconds to read running.
    expect(samples.indexOf(true)).toBeLessThan(80);
    expect(fromSpawn.length).toBeGreaterThan(5);
    expect(fromSpawn.every(Boolean), JSON.stringify(samples)).toBe(true);
    await openPromise;
    expect(live().inTurn).toBe(false);
  });

  it('currentTurn rejects with a stopped outcome when the turn is interrupted', async () => {
    const collected = collectEvents();
    const sessionId = 'ledger-live-interrupt-task';

    // The INITIAL spawn (SESSION_START → handleStart → session.send()) is not
    // ledger-tracked — only the activeProcessing chokepoints (processNext /
    // injectMidTurn, reached via SESSION_SEND) open a turn. So first let the
    // initial turn complete, then drive a second, ledger-tracked turn we can
    // interrupt mid-flight.
    bus.emit(EventNames.SESSION_START, {
      taskId: sessionId,
      message: 'hello',
      project: 'test-proj',
    }, ['session-runner'], { source: 'test' });

    let liveSession: ClaudeCodeSession | undefined;
    for (let i = 0; i < 200 && !liveSession; i++) {
      liveSession = runner.getByTaskId(sessionId);
      if (!liveSession) await new Promise((r) => setTimeout(r, 10));
    }
    expect(liveSession).toBeDefined();
    const claudeSessionId = await liveSession!.sessionReady;
    expect(claudeSessionId).toBeTruthy();
    await waitForResult(collected);
    // The mock CLI exits after its result: wait for that exit (as the test above does), so the
    // second turn is one cold resume.
    for (let i = 0; i < 500 && liveSession!.processEndCount === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(liveSession!.processEndCount).toBeGreaterThan(0);

    const collected2 = collectEvents();
    await enqueueMessage(claudeSessionId, 'slow:2000 second turn');
    bus.emit(EventNames.SESSION_SEND, {
      sessionId: claudeSessionId,
      message: 'slow:2000 second turn',
    }, ['session-runner'], { source: 'test' });

    // Poll until the second turn opens (processNext's setActiveProcessing).
    let openPromise: Promise<import('../../src/providers/turn-ledger.js').TurnOutcome> | undefined;
    const pollStart = Date.now();
    while (!openPromise && Date.now() - pollStart < 5000) {
      openPromise = runner.currentTurn(claudeSessionId);
      if (!openPromise) await new Promise((r) => setTimeout(r, 10));
    }
    expect(openPromise).toBeDefined();
    // Interrupt the turn once it runs: the turn opens while its cold resume is still being prepared,
    // and an interrupting send (send-now) cancels no batch still preparing, by design: the prepared
    // batch then goes out and its turn answers. Sent in that window, the interrupt found no process
    // and the turn ended with its result, whenever the prepare took a few more event-loop turns.
    for (let i = 0; i < 500 && !(liveSession!.processStatus === 'running' && liveSession!.processPid); i++) await new Promise((r) => setTimeout(r, 10));
    expect(liveSession!.processStatus).toBe('running');

    bus.emit(EventNames.SESSION_SEND, {
      sessionId: claudeSessionId,
      message: '',
      interrupt: true,
    }, ['session-runner'], { source: 'test' });

    const outcome = await openPromise!;
    expect(outcome).toEqual({ kind: 'stopped' });

    // Drain the still-running mock CLI's eventual result so it doesn't leak
    // into the next test's bus subscribers.
    await waitForResult(collected2).catch(() => {});
  }, 20_000);
});

// ═══════════════════════════════════════════════════════════════════
//  REGRESSION inc-1785091339102 — the 60s activeProcessing safety timeout used
//  to DELETE batchMessageIds. A normal turn routinely runs longer than 60s (228s
//  in the incident), so the eventual SESSION_BATCH_COMPLETED fired WITHOUT ids
//  (`ids=0` in the logs). That demoted the frontend from exact-id bubble removal
//  to the count fallback and left the user's message pinned at the bottom of the
//  timeline for 20 minutes.
//
//  Invariant pinned here: the timeout may clear the in-flight FLAG (its job), but
//  the batch's message ids must SURVIVE so a late result still names them.
// ═══════════════════════════════════════════════════════════════════

describe('activeProcessing safety timeout — batch ids survive for a late result', () => {
  // White-box on purpose: the regression is one line inside setActiveProcessing's
  // timeout body, and the observable consequence (SESSION_BATCH_COMPLETED carrying
  // ids) is produced by the result handler reading `batchMessageIds` MINUTES later.
  // Driving a >60s real turn would mean a 60s test; asserting the map directly pins
  // the exact invariant the incident violated.
  interface RunnerInternals {
    setActiveProcessing(sessionId: string, batchCount: number, messageIds?: string[]): void
    activeProcessing: Set<string>
    batchCounts: Map<string, number>
    batchMessageIds: Map<string, string[]>
    activeProcessingTimers: Map<string, ReturnType<typeof setTimeout>>
  }

  it('the timeout clears the in-flight flag but KEEPS the batch messageIds', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const internal = runner as unknown as RunnerInternals;
    const sid = 'timeout-keeps-ids';

    try {
      vi.useFakeTimers();
      internal.setActiveProcessing(sid, 1, ['qm-late-1']);
      // The ledger promise rejects on abortTurn — observe it so the abort below
      // doesn't surface as an unhandled rejection.
      const turn = runner.currentTurn(sid);
      expect(turn).toBeDefined();
      const settled = turn!.then(() => 'resolved').catch(() => 'rejected');

      expect(internal.activeProcessing.has(sid)).toBe(true);
      expect(internal.batchMessageIds.get(sid)).toEqual(['qm-late-1']);

      // Turn outlives 60s (228s in the incident) — the safety timeout fires first.
      await vi.advanceTimersByTimeAsync(60_000);

      // Flag cleared: that IS the timeout's job (unblock routing).
      expect(internal.activeProcessing.has(sid)).toBe(false);
      expect(internal.batchCounts.has(sid)).toBe(false);
      // THE ASSERTION — pre-fix this was deleted, so the late result's
      // SESSION_BATCH_COMPLETED fired with `ids=0` and the frontend fell back to
      // count matching, pinning the user's bubble at the bottom of the timeline.
      expect(internal.batchMessageIds.get(sid)).toEqual(['qm-late-1']);

      expect(await settled).toBe('rejected');
    } finally {
      vi.useRealTimers();
      runner.destroyAndKill();
    }
  });

  it('a later batch overwrites the retained ids (no unbounded staleness)', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const internal = runner as unknown as RunnerInternals;
    const sid = 'timeout-ids-overwritten';

    try {
      vi.useFakeTimers();
      internal.setActiveProcessing(sid, 1, ['qm-old']);
      const first = runner.currentTurn(sid)!.catch(() => 'rejected');
      await vi.advanceTimersByTimeAsync(60_000);
      await first;
      expect(internal.batchMessageIds.get(sid)).toEqual(['qm-old']);

      // Next batch replaces the entry wholesale — retained ids can never
      // accumulate or leak across turns.
      internal.setActiveProcessing(sid, 2, ['qm-new-a', 'qm-new-b']);
      const second = runner.currentTurn(sid)!.catch(() => 'rejected');
      expect(internal.batchMessageIds.get(sid)).toEqual(['qm-new-a', 'qm-new-b']);
      await vi.advanceTimersByTimeAsync(60_000);
      await second;
    } finally {
      vi.useRealTimers();
      runner.destroyAndKill();
    }
  });
});

// The safety timeout re-enters processNext while the CLI may still be inside the
// previous turn. Every row, a question row (userUuid) included, is written then:
// holding a question back hid the user's message from the CLI until the turn
// ended (2026-10-23, 8 minutes). The running turn's answer is then mixed, so no
// question claims it.
describe('processNext while the CLI is still inside a turn', () => {
  function fakeSession(sid: string, inTurn: boolean) {
    return {
      sessionId: sid,
      inTurn,
      writeMessage: vi.fn(async () => true),
      writeSyntheticUserEvent: vi.fn(),
      hasPendingPermission: false,
      hasPipe: true,
      active: true,
      processPid: 123,
      host: null,
      lastMessageDeliveryAt: 0,
      awaitSpawn: async () => {},
      recoverCancelledRows: vi.fn(async () => true),
      stopEpoch: 0,
      kill: vi.fn(),
    };
  }

  it('writes a question row into the running turn and leaves the turn unattributed', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const sid = 'question-written-mid-turn';
    const uuid = '33333333-3333-4333-8333-333333333333';
    const fake = fakeSession(sid, true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).sessions.set('question-mid-turn-task', fake);
    await enqueueMessage(sid, '[Q3] what does the year range mean?', { userUuid: uuid });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (runner as any).processNext(sid);
    expect(fake.writeMessage).toHaveBeenCalledOnce();
    expect(fake.writeMessage.mock.calls[0]?.[0]).toBe('[Q3] what does the year range mean?');
    expect(turnUserUuid(sid)).toBeUndefined();
    runner.destroyAndKill();
  });

  it('still sends a plain row mid-turn (it joins the running turn as before)', async () => {
    const runner = useDaemon(new SessionRunner(MOCK_CLI));
    const sid = 'plain-row-mid-turn';
    const fake = fakeSession(sid, true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (runner as any).sessions.set('plain-row-task', fake);
    await enqueueMessage(sid, 'also check the footer');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (runner as any).processNext(sid);
    expect(fake.writeMessage).toHaveBeenCalledOnce();
    runner.destroyAndKill();
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Result-text fallback — the turn answered on `result` alone
//
//  Port of upstream ACP fix #858 (issue #453). A cache-replayed turn can
//  generate zero output tokens and skip streaming entirely: no stream_event
//  deltas, no consolidated `assistant` message, the answer only on `result`.
//  Walnut's UI treats session:result as a pure turn boundary (it never renders
//  the text) and history parsing keeps only user/assistant roles, so that
//  answer was lost in BOTH surfaces — the turn rendered empty.
//
//  The naive check (output_tokens === 0 && result non-empty) double-emits when
//  the answer already streamed, so the guard pairs it with a per-turn
//  "did any main-lane text reach the UI" flag set at the emit sites.
// ═══════════════════════════════════════════════════════════════════

describe('ClaudeCodeSession result-text fallback (#858)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));

  /** A session wired far enough to run handleStreamLine's result case. */
  function makeSession(id: string) {
    const session = useDaemon(new ClaudeCodeSession(`task-${id}`, 'proj', MOCK_CLI));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._active = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = id;
    const deltas: string[] = [];
    const results: string[] = [];
    bus.subscribe('main-ai', (event: BusEvent) => {
      const d = event.data as { sessionId?: string; delta?: string; result?: string };
      if (d.sessionId !== id) return;
      if (event.name === EventNames.SESSION_TEXT_DELTA) deltas.push(d.delta ?? '');
      if (event.name === EventNames.SESSION_RESULT) results.push(d.result ?? '');
    });
    return { session, deltas, results };
  }

  const resultLine = (id: string, text: string, outputTokens: number, extra: Record<string, unknown> = {}) => ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    session_id: id,
    num_turns: 1,
    usage: { input_tokens: 4, output_tokens: outputTokens },
    ...extra,
  });

  it('forwards the result text when nothing else carried it', () => {
    const id = 'fb-silent';
    const { session, deltas } = makeSession(id);

    // No assistant message, no stream_event — the replayed-turn signature.
    feed(session, resultLine(id, 'The cached answer.', 0));

    // The answer reached the UI stream instead of vanishing.
    expect(deltas.join('')).toContain('The cached answer.');
  });

  it('does NOT re-emit when a consolidated assistant message already delivered it', () => {
    const id = 'fb-assistant';
    const { session, deltas } = makeSession(id);

    feed(session, {
      type: 'assistant',
      message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'Streamed answer.' }] },
    });
    // The CLI's result line is a trailing COPY of the same text.
    feed(session, resultLine(id, 'Streamed answer.', 0));

    // Exactly once — the naive output_tokens check double-emits here.
    expect(deltas.filter((d) => d.includes('Streamed answer.')).length).toBe(1);
  });

  it('does NOT re-emit when stream_event deltas already delivered it', () => {
    const id = 'fb-sse';
    const { session, deltas } = makeSession(id);

    feed(session, { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_2' } } });
    feed(session, {
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'SSE answer.' } },
    });
    feed(session, resultLine(id, 'SSE answer.', 0));

    expect(deltas.filter((d) => d.includes('SSE answer.')).length).toBe(1);
  });

  it('does NOT forward when the turn generated output tokens (normal turn)', () => {
    const id = 'fb-tokens';
    const { session, deltas } = makeSession(id);

    // Non-zero output tokens = a real generation, so the result is a trailing
    // copy even if our delta paths somehow saw nothing.
    feed(session, resultLine(id, 'Generated answer.', 128));

    expect(deltas.join('')).not.toContain('Generated answer.');
  });

  it('does NOT forward an error result (already surfaced as the error message)', () => {
    const id = 'fb-error';
    const { session, deltas } = makeSession(id);

    feed(session, resultLine(id, 'API Error: 400 bad request', 0, { is_error: true }));

    expect(deltas.join('')).not.toContain('API Error: 400 bad request');
  });

  it('does NOT forward a task-notification followup (background prose)', () => {
    const id = 'fb-tasknotif';
    const { session, deltas } = makeSession(id);

    // A background followup runs alongside a user turn — its output must never
    // be injected into that turn's feed.
    feed(session, resultLine(id, 'Background agent finished.', 0, { origin: { kind: 'task-notification' } }));

    expect(deltas.join('')).not.toContain('Background agent finished.');
  });

  it('subagent text does not count as the turn answer (fallback still fires)', () => {
    const id = 'fb-subagent';
    const { session, deltas } = makeSession(id);

    // Subagent text lives in its own lane and is never the turn's answer.
    feed(session, {
      type: 'assistant',
      parent_tool_use_id: 'toolu_child',
      message: { id: 'msg_sub', role: 'assistant', content: [{ type: 'text', text: 'child prose' }] },
    });
    feed(session, resultLine(id, 'The real answer.', 0));

    expect(deltas.join('')).toContain('The real answer.');
  });

  it('a turn that streamed does not suppress the NEXT turn fallback', () => {
    const id = 'fb-nextturn';
    const { session, deltas } = makeSession(id);

    // Turn 1: streams normally, result is a trailing copy.
    feed(session, {
      type: 'assistant',
      message: { id: 'msg_t1', role: 'assistant', content: [{ type: 'text', text: 'turn one text' }] },
    });
    feed(session, resultLine(id, 'turn one text', 0));

    // A new init opens turn 2 (the auto-continuation / replay path that resets
    // the per-turn result guard).
    feed(session, { type: 'system', subtype: 'init', session_id: id });

    // Turn 2 is the silent replayed one — its fallback MUST still fire.
    feed(session, resultLine(id, 'turn two cached answer.', 0));

    expect(deltas.join('')).toContain('turn two cached answer.');
    expect(deltas.filter((d) => d.includes('turn one text')).length).toBe(1);
  });

  it('does not forward an empty or whitespace-only result', () => {
    const id = 'fb-empty';
    const { session, deltas } = makeSession(id);

    feed(session, resultLine(id, '   \n  ', 0));

    expect(deltas.join('').trim()).toBe('');
  });

  it('treats a missing usage object as the replay signature', () => {
    const id = 'fb-nousage';
    const { session, deltas } = makeSession(id);

    // Third-party backends have been observed omitting usage fields entirely,
    // and the replay lane was reported from exactly such a backend.
    feed(session, {
      type: 'result', subtype: 'success', is_error: false,
      result: 'Answer with no usage block.', session_id: id, num_turns: 1,
    });

    expect(deltas.join('')).toContain('Answer with no usage block.');
  });
});

/**
 * Regression: a session that ALREADY initialized must not report its shutdown as
 * "session init failed" (2026-08-10). Marking a task done runs completeTaskSessions,
 * which SIGINTs the linked CLI; the liveness monitor then saw an unexplained death
 * and ran the init-failure branch, whose diagnostics re-read the spawn-time `.err`
 * file — so a 2-hour-old session's shutdown surfaced as a red toast quoting the
 * CLI's harmless managed-settings advisory. log.session.error() is what toasts
 * (log-error → notification bridge), so the level is the contract under test.
 */
describe('handleProcessDeath — init failure vs ordinary shutdown', () => {
  /** A session with a live-looking transport whose isAlive() reports death. */
  function makeDeadSession(id: string, opts: { initialized: boolean; stderr?: string }) {
    const session = useDaemon(new ClaudeCodeSession(`task-${id}`, 'proj', MOCK_CLI));
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const s = session as any;
    s.claudeSessionId = id;
    s.pid = 4242;
    s._active = true;
    s._exitCode = 0;
    // Writing the .err file is what made the old code quote stale startup noise.
    if (opts.stderr !== undefined) {
      const errFile = path.join(SESSION_STREAMS_DIR, `${id}.jsonl`);
      fs.mkdirSync(SESSION_STREAMS_DIR, { recursive: true });
      fs.writeFileSync(errFile + '.err', opts.stderr);
      s._outputFile = errFile;
    }
    // The real init path resolves sessionReady with the (pre-assigned) id.
    if (opts.initialized) s._resolveSessionReady(id);
    s._transport = {
      isRemote: false,
      isAlive: async () => false,
      deletePipe: () => {}, flushTail: () => {}, stopTail: () => {},
    };
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return session;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const die = (session: ClaudeCodeSession) => (session as any).handleProcessDeath();

  const MANAGED_SETTINGS_NOISE =
    'Managed settings contain invalid entries (remaining valid policies are still enforced):\n'
    + '  /Library/Application Support/ClaudeCode/managed-settings.json (allowedMcpServers[]): '
    + 'Invalid entry was ignored: failed validation';

  let errors: { msg: string; meta?: Record<string, unknown> }[];
  let warns: string[];
  let infos: string[];

  beforeEach(() => {
    errors = []; warns = []; infos = [];
    vi.spyOn(log.session, 'error').mockImplementation(((msg: string, meta?: Record<string, unknown>) => {
      errors.push({ msg, meta });
    }) as never);
    vi.spyOn(log.session, 'warn').mockImplementation(((msg: string) => { warns.push(msg); }) as never);
    vi.spyOn(log.session, 'info').mockImplementation(((msg: string) => { infos.push(msg); }) as never);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('a death BEFORE init still reports an init failure (real startup crash)', () => {
    die(makeDeadSession('death-preinit', { initialized: false, stderr: 'claude: command not found' }));

    expect(errors.map((e) => e.msg)).toContain('session init failed — process died before init event');
  });

  it('a death AFTER init does NOT log at error level (no spurious toast)', () => {
    die(makeDeadSession('death-postinit', { initialized: true, stderr: MANAGED_SETTINGS_NOISE }));

    expect(errors).toEqual([]);
    expect(warns).toContain('session process exited unexpectedly after init');
  });

  it('an intentional teardown (task completed) logs at info, not error', () => {
    const session = makeDeadSession('death-expected', { initialized: true, stderr: MANAGED_SETTINGS_NOISE });
    session.markExpectedTeardown('task_completed');

    die(session);

    expect(errors).toEqual([]);
    expect(warns).not.toContain('session process exited unexpectedly after init');
    expect(infos).toContain('session process exited (expected teardown)');
  });

  it('a death between turns publishes stopped (the result had published idle)', () => {
    const session = makeDeadSession('death-between-turns', { initialized: true });
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const s = session as any;
    // The turn's result saw the CLI alive: idle, result handled, ready for a next turn.
    s._turnResultEmitted = true;
    s.resultEmitted = false;
    s._processStatus = 'idle';
    const published = vi.spyOn(s, 'emitStatusChanged').mockImplementation(() => {});
    /* eslint-enable @typescript-eslint/no-explicit-any */

    die(session);

    expect(session.processStatus).toBe('stopped');
    expect(published).toHaveBeenCalledTimes(1);
  });

  // 2026-11-13: a CLI that exited after its failed turn had the process end write the error away,
  // so the task read "its session failed" and an error that is the user's (a sign-in) no longer
  // reached him. The failure, and its words, stay until the next turn runs.
  it('a death between turns after a failed turn keeps the failure, in its words, until a turn runs', async () => {
    const { createSessionRecord, getSessionByClaudeId } = await import('../../src/core/session-tracker.js');
    const id = 'death-after-failed-turn';
    await createSessionRecord(id, `task-${id}`, 'proj');
    const session = makeDeadSession(id, { initialized: true });
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const s = session as any;
    // The turn ended on an error result, the CLI still up.
    s._turnResultEmitted = true;
    s.resultEmitted = false;
    s._processStatus = 'error';
    s.emitStatusChanged('NEED_ACTION', 'API Error: 529 Overloaded');

    die(session);
    await s._statusCommit;

    expect(session.processStatus).toBe('error');
    expect(await getSessionByClaudeId(id)).toMatchObject({ process_status: 'error', errorMessage: 'API Error: 529 Overloaded' });
    // The next turn runs and ends well: no word of the old failure is left.
    s._turnGen++;
    s._processStatus = 'running';
    s.emitStatusChanged('IN_PROGRESS');
    s._processStatus = 'idle';
    s.emitStatusChanged('NEED_ACTION');
    await s._statusCommit;
    /* eslint-enable @typescript-eslint/no-explicit-any */
    expect((await getSessionByClaudeId(id))?.errorMessage).toBeUndefined();
  });

  it('never quotes the CLI managed-settings advisory as a death cause', () => {
    // Same noise, but on the genuine init-failure path — the message is a startup
    // advisory the CLI prints while continuing normally, so it explains nothing.
    die(makeDeadSession('death-noise', { initialized: false, stderr: MANAGED_SETTINGS_NOISE }));

    const initFailure = errors.find((e) => e.msg.startsWith('session init failed'));
    expect(initFailure).toBeDefined();
    expect(initFailure?.meta?.stderr).toBeUndefined();
  });

  describe('a death with no result: the CLI\'s exit decides, never its stderr', () => {
    // 2026-10-26: newer CLIs end the advisory line at "ignored" and add tagged diagnostics;
    // the advisory was quoted as "Its session failed" on a turn that had ended normally.
    const NEW_ADVISORY = 'Managed settings contain invalid entries (remaining valid policies are still enforced):\n'
      + '  /Library/Application Support/ClaudeCode/managed-settings.json (allowedMcpServers[]): Invalid entry was ignored\n'
      + '[claude-code:unrecognized_model] {"model":"mock-model","query_source":"sdk"}'
    let busErrors: BusEvent[]
    beforeEach(() => {
      busErrors = []
      bus.subscribe('main-ai', (event: BusEvent) => {
        if (event.name === EventNames.SESSION_ERROR) busErrors.push(event)
      })
    })
    const midTurn = (session: ClaudeCodeSession, exitCode: number | null) => {
      /* eslint-disable @typescript-eslint/no-explicit-any */
      ;(session as any).resultEmitted = false
      ;(session as any)._turnResultEmitted = false
      ;(session as any)._exitCode = exitCode
      /* eslint-enable @typescript-eslint/no-explicit-any */
      return session
    }

    it('a clean exit (code 0) with only advisories on stderr is not a failure', () => {
      die(midTurn(makeDeadSession('death-clean-advisory', { initialized: true, stderr: NEW_ADVISORY }), 0))
      expect(busErrors).toEqual([])
    })

    it('a clean exit is not a failure even when stderr holds something else', () => {
      die(midTurn(makeDeadSession('death-clean-other', { initialized: true, stderr: 'warning: something odd' }), 0))
      expect(busErrors).toEqual([])
    })

    it('a stop Walnut asked for is not a failure, whatever the exit code', () => {
      const session = midTurn(makeDeadSession('death-reaped', { initialized: true, stderr: 'Error: connect ECONNREFUSED' }), 143)
      session.markExpectedTeardown('idle_timeout')
      die(session)
      expect(busErrors).toEqual([])
    })

    it('an unknown exit (the pid was found gone) with only advisories is not a failure', () => {
      // The incident's shape: the liveness check finds the process gone, no exit code known.
      die(midTurn(makeDeadSession('death-unknown-exit', { initialized: true, stderr: NEW_ADVISORY }), null))
      expect(busErrors).toEqual([])
    })

    it('a failing exit names the real diagnostic, without the advisories', () => {
      die(midTurn(makeDeadSession('death-real', { initialized: true, stderr: `${NEW_ADVISORY}\nError: connect ECONNREFUSED` }), 1))
      expect(busErrors).toHaveLength(1)
      expect((busErrors[0]!.data as { error: string }).error).toBe('Error: connect ECONNREFUSED')
    })

    it('a failing exit with only advisories on stderr quotes none of them', () => {
      die(midTurn(makeDeadSession('death-real-noise', { initialized: true, stderr: NEW_ADVISORY }), 1))
      expect(busErrors).toEqual([])
    })
  })

  it('an attached session (init is historic fact) never reports an init failure', async () => {
    const record = {
      claudeSessionId: 'death-attached', taskId: 'task-death-attached', project: 'proj',
      process_status: 'running' as const, mode: 'default' as const,
      startedAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(),
    };
    // On Linux CI this attach hung past the test timeout (2026-10-28): a task store open that
    // failed under an earlier test's teardown had wedged task-manager's write lock, so the
    // attach's first task read waited forever (tests/core/task-manager-db-open-failure.test.ts).
    // Should it stall again, fail sooner, with the log lines this block's spies took.
    let stall: ReturnType<typeof setTimeout> | undefined;
    const session = await Promise.race([
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ClaudeCodeSession.attachToExisting(record as any, MOCK_CLI, daemonUrl()),
      new Promise<never>((_, reject) => {
        stall = setTimeout(() => reject(new Error(`attachToExisting did not return in 45s; logged so far: ${JSON.stringify({
          infos: infos.slice(-20), warns: warns.slice(-12), errors: errors.slice(-6).map((e) => e.msg),
        })}`)), 45_000);
      }),
    ]).finally(() => clearTimeout(stall));
    /* eslint-disable @typescript-eslint/no-explicit-any */
    (session as any).pid = 4242;
    (session as any)._transport = {
      isRemote: false, isAlive: async () => false,
      deletePipe: () => {}, flushTail: () => {}, stopTail: () => {},
    };
    /* eslint-enable @typescript-eslint/no-explicit-any */

    die(session);

    expect(errors.filter((e) => e.msg.startsWith('session init failed'))).toEqual([]);
  });
});

describe('handleRemoteProcessExit — daemon-reported exit is not always an error', () => {
  // The daemon path (used by BOTH remote hosts and the __local__ daemon) is the one
  // that actually fired the false "Session Error" toast: marking a task done sends
  // SIGINT to the CLI we spawned, the daemon reports exit -1, and the CLI's spawn-time
  // .err file — holding only the managed-settings advisory — got quoted as the cause.
  // handleProcessDeath already suppressed this; this path did not (2026-08-10).
  const MANAGED_SETTINGS_NOISE =
    'Managed settings contain invalid entries (remaining valid policies are still enforced):\n'
    + '  /Library/Application Support/ClaudeCode/managed-settings.json (allowedMcpServers[]): '
    + 'Invalid entry was ignored: failed validation';

  function makeRemoteSession(id: string) {
    const session = useDaemon(new ClaudeCodeSession(`task-${id}`, 'proj', MOCK_CLI));
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const s = session as any;
    s.claudeSessionId = id;
    s.pid = 4242;
    s._active = true;
    s._resolveSessionReady(id);
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return session;
  }

  const exit = (session: ClaudeCodeSession, code: number, stderr?: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).handleRemoteProcessExit(code, stderr);

  const errorOf = (event?: BusEvent) => String((event?.data as { error?: string } | undefined)?.error);

  let errors: { msg: string; meta?: Record<string, unknown> }[];
  let warns: string[];
  let infos: string[];
  let busErrors: BusEvent[];

  beforeEach(() => {
    errors = []; warns = []; infos = []; busErrors = [];
    vi.spyOn(log.session, 'error').mockImplementation(((msg: string, meta?: Record<string, unknown>) => {
      errors.push({ msg, meta });
    }) as never);
    vi.spyOn(log.session, 'warn').mockImplementation(((msg: string) => { warns.push(msg); }) as never);
    vi.spyOn(log.session, 'info').mockImplementation(((msg: string) => { infos.push(msg); }) as never);
    bus.subscribe('main-ai', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_ERROR) busErrors.push(event);
    });
  });

  afterEach(() => { vi.restoreAllMocks(); });

  describe('start recovery: a process that ended before it read its first line (2026-11-05)', () => {
    let offers: string[];
    /** Of those, the ones offered as sent: their machine is asked before they go out again. */
    let asSent: string[];
    let withdrawn: string[];
    let take: boolean;
    let owns: boolean;
    beforeEach(() => {
      offers = []; asSent = []; withdrawn = []; take = true;
      owns = true;
      setStartDeathHandler({
        take: (sid, sent) => { offers.push(sid); if (sent) asSent.push(sid); return take; },
        withdraw: (sid) => { withdrawn.push(sid); },
        owns: () => take && owns,
      });
    });
    afterEach(() => { setStartDeathHandler(null); });

    /** A fresh start whose `start` carried its first line, killed before its init. */
    function booting(id: string, line = 'Fix the flaky test.', uuid?: string) {
      const session = makeRemoteSession(id);
      /* eslint-disable @typescript-eslint/no-explicit-any */
      (session as any)._initSeenThisProcess = false;
      (session as any)._spawnFirstLine = { text: line, ...(uuid ? { uuid } : {}) };
      (session as any)._spawnedAtMs = Date.now();
      /* eslint-enable @typescript-eslint/no-explicit-any */
      return session;
    }
    const heldRows = async (sid: string) => (await getQueue(sid)).filter((m) => m.status === 'parked' && m.parkedReason === START_RECOVERY_HELD_REASON);
    // Only for what must NOT happen: past the 2 s settle (RESUME_LINE_SETTLE_MS) nothing came.
    const settle = () => new Promise((r) => setTimeout(r, 2_300));
    // What must happen: waited for. The settle's timer and the write after it take longer on a loaded box.
    const eventually = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 7_000, interval: 50 });

    it('hands the death to recovery: no error log, the session error says so, and the carried line is held in the queue as it was', async () => {
      const uuid = '0b6f2f5e-8f3a-4d6e-9c1a-2b3c4d5e6f70';
      const session = booting('start-killed', 'Fix the flaky test.', uuid);
      expect(session.hasUnreadFirstLine()).toBe(true);
      exit(session, -1);
      expect(offers).toEqual(['start-killed']);
      expect(session.hasUnreadFirstLine()).toBe(false);
      expect(errors).toEqual([]);
      expect(busErrors).toHaveLength(1);
      expect(busErrors[0].data).toMatchObject({ sessionId: 'start-killed', startRecovery: true });
      await eventually(async () => {
        const held = await heldRows('start-killed');
        expect(held).toHaveLength(1);
        expect(held[0]).toMatchObject({ message: 'Fix the flaky test.', userUuid: uuid, lineUuid: uuid });
      });
    }, 10_000);

    it('a message sent while the start had no answer yet stays behind the first words, held and once they are released', async () => {
      const session = booting('start-second', 'Water the row.');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (session as any)._spawnedAtMs = Date.now() - 5_000;
      await enqueueMessage('start-second', 'Then weed the bed.');
      exit(session, -1);
      const words = async () => (await getQueue('start-second')).map((m) => m.message);
      await eventually(async () => { expect(await heldRows('start-second')).toHaveLength(1); });
      expect(await words()).toEqual(['Water the row.', 'Then weed the bed.']);
      await settleStartRecoveryHeld('start-second', 'deliver');
      expect((await markProcessing('start-second')).map((m) => m.message)[0]).toBe('Water the row.');
    }, 10_000);

    it('a message sent before the start went out, its session made already, stays behind the first words too', async () => {
      const session = booting('start-queued-early', 'Water the row.');
      const { createSessionRecord } = await import('../../src/core/session-tracker.js');
      await createSessionRecord('start-queued-early', 'task-1', 'Garden', undefined, { initialStatusReason: 'awaiting_spawn' });
      await enqueueMessage('start-queued-early', 'Then weed the bed.');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Object.assign(session as any, { _spawnedAtMs: Date.now() + 1, _spawnFirstLine: { text: 'Water the row.', fresh: true } });
      exit(session, -1);
      await eventually(async () => { expect(await heldRows('start-queued-early')).toHaveLength(1); });
      expect((await getQueue('start-queued-early')).map((m) => m.message)).toEqual(['Water the row.', 'Then weed the bed.']);
    }, 10_000);

    it('a recovery that declines leaves the old error path, and is not asked again for that process', async () => {
      take = false;
      const session = booting('start-declined');
      exit(session, -1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((session as any).offerUnreadFirstLine()).toBe(false);
      expect(offers).toHaveLength(1);
      expect(errors.map((e) => e.msg)).toContain('remote session process exited with error');
      expect((busErrors[0].data as { startRecovery?: boolean }).startRecovery).toBeUndefined();
      await settle();
      expect(await heldRows('start-declined')).toEqual([]);
    }, 10_000);

    it.each([
      ['a process that read its init', (s: ClaudeCodeSession) => { (s as any)._initSeenThisProcess = true; }],
      ['a CLI that said why it could not start', () => {}, 1, 'Error: invalid --model'],
      ['a conversation that was never written', () => {}, 1, 'No conversation found with session ID: x'],
      ['a start with no line of its own', (s: ClaudeCodeSession) => { (s as any)._spawnFirstLine = null; }],
    ] as Array<[string, (s: ClaudeCodeSession) => void, number?, string?]>)('is not offered for %s', (_label, prep, code = -1, stderr) => {
      const session = booting('start-not-offered');
      prep(session);
      exit(session, code, stderr);
      expect(offers).toEqual([]);
      expect((busErrors[0]?.data as { startRecovery?: boolean } | undefined)?.startRecovery).toBeUndefined();
    });

    it('a death it does not offer is not waited for: a dead snapshot hands back as before', () => {
      const session = booting('start-terminal');
      exit(session, 1, 'Error: invalid --model');
      expect(offers).toEqual([]);
      expect(session.hasUnreadFirstLine()).toBe(false);
    });

    it('the carried line is on disk at once: a respawn right after the death cannot lose it', async () => {
      const session = booting('start-respawn', 'first words');
      exit(session, -1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (session as any)._spawnLineRow;
      expect((await heldRows('start-respawn')).map((m) => m.message)).toEqual(['first words']);
    });

    it('a held resume line keeps its rows, unchanged, held for the new start', async () => {
      const sid = 'resume-killed';
      const first = await enqueueMessage(sid, 'first');
      const second = await enqueueMessage(sid, 'second');
      const rows = await markProcessing(sid);
      const session = booting(sid);
      /* eslint-disable @typescript-eslint/no-explicit-any */
      (session as any)._spawnFirstLine = null;
      (session as any)._resumeLineHold = rows;
      /* eslint-enable @typescript-eslint/no-explicit-any */
      exit(session, -1);
      expect(offers).toEqual([sid]);
      await eventually(async () => {
        expect((await heldRows(sid)).map((m) => [m.id, m.message])).toEqual([[first.id, 'first'], [second.id, 'second']]);
      });
    }, 10_000);

    it('an exit that comes before the spawn was confirmed still hands the rows over once the hold is set', async () => {
      const sid = 'resume-early-exit';
      const row = await enqueueMessage(sid, 'only');
      const rows = await markProcessing(sid);
      const session = booting(sid);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (session as any)._spawnFirstLine = null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const endsBefore = (session as any)._processEnds;
      exit(session, -1);
      expect(offers).toEqual([]);
      expect(session.holdResumeLineUntilRead(rows, endsBefore)).toBe(true);
      await eventually(async () => {
        expect(offers).toEqual([sid]);
        expect((await heldRows(sid)).map((m) => m.id)).toEqual([row.id]);
      });
    }, 10_000);

    it('a start whose outcome is unknown keeps the offer open: its adopted process dying before it reads is offered', () => {
      const session = booting('start-unknown');
      /* eslint-disable @typescript-eslint/no-explicit-any */
      expect((session as any).offerFailedStart(new SendOutcomeUnknownError('start: no answer from the daemon'), true)).toBe(false);
      expect(offers).toEqual([]);
      expect(session.hasUnreadFirstLine()).toBe(true);
      /* eslint-enable @typescript-eslint/no-explicit-any */
      exit(session, -1);
      expect(offers).toEqual(['start-unknown']);
    });

    it('a start that never reached its host is offered once; a refusal for another reason closes the offer', () => {
      const unreachable = booting('start-unreachable');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((unreachable as any).offerFailedStart(new Error('Connection to clouddev failed: Permission denied (publickey)'), true)).toBe(true);
      expect(offers).toEqual(['start-unreachable']);
      const refused = booting('start-refused');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((refused as any).offerFailedStart(new Error('Error: invalid --model'), true)).toBe(false);
      expect(refused.hasUnreadFirstLine()).toBe(false);
    });

    // 2027-01-01: a tunnel's error named none of the words a failure was judged by, and the first words of a
    // start answered as the link went were in no queue and no session. The link's own tag decides, for every kind.
    it.each(LINK_FAILURE_KINDS)('a start that failed on its link (%s) is owed, whatever the words of its error: as sent when it went out', (kind) => {
      const failed = () => markLinkFailure(new Error('connection closed'), kind);
      for (const sent of [false, true]) {
        const session = booting(`start-${kind}-${sent}`);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((session as any).offerFailedStart(failed(), true, sent)).toBe(true);
      }
      expect(offers).toEqual([`start-${kind}-false`, `start-${kind}-true`]);
      // One that never left is given again at once; one that may be there is asked for first.
      expect(asSent).toEqual(kind === 'no-link' ? [] : [`start-${kind}-true`]);
    });

    it('rows held for a recovery that no longer owns the death are parked for a Retry, never left held', async () => {
      // Recovery took the death, then dropped it before the rows were held (a give-up, a withdraw).
      owns = false;
      const session = booting('start-dropped', 'never stranded');
      exit(session, -1);
      expect(offers).toEqual(['start-dropped']);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (session as any)._spawnLineRow;
      await new Promise((r) => setTimeout(r, 200));
      expect(await heldRows('start-dropped')).toEqual([]);
      const parked = (await getQueue('start-dropped')).filter((m) => m.status === 'parked');
      expect(parked.map((m) => m.message)).toEqual(['never stranded']);
      expect(parked[0].parkedReason).toMatch(/Retry it\.$/);
    }, 10_000);

    it('a server that stops lets go of recovery while the line is being written: it stays held for the next boot, never parked for a Retry', async () => {
      owns = false;
      markServerStopping();
      try {
        const session = booting('start-cut-by-stop', 'Survey the dock.');
        exit(session, -1);
        setStartDeathHandler(null);
        expect(offers).toEqual(['start-cut-by-stop']);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (session as any)._spawnLineRow;
        expect((await heldRows('start-cut-by-stop')).map((m) => m.message)).toEqual(['Survey the dock.']);
      } finally { resetServerStopping(); }
    }, 10_000);

    it('a start killed while booting with only the managed-settings advisory on stderr is still offered', () => {
      const session = booting('start-advisory');
      exit(session, -1, MANAGED_SETTINGS_NOISE);
      expect(offers).toEqual(['start-advisory']);
      expect(busErrors[0]?.data).toMatchObject({ sessionId: 'start-advisory', startRecovery: true });
    });

    it('a late init after a resume line was held puts its rows back and kicks the queue (never pending with nothing to drive them)', async () => {
      const sid = 'resume-late-init';
      const row = await enqueueMessage(sid, 'resume words');
      const rows = await markProcessing(sid);
      const session = booting(sid);
      /* eslint-disable @typescript-eslint/no-explicit-any */
      (session as any)._spawnFirstLine = null;
      (session as any)._resumeLineHold = rows;
      /* eslint-enable @typescript-eslint/no-explicit-any */
      const kicks: string[] = [];
      bus.subscribe('test-start-recovery-kicks', (event: BusEvent) => {
        if (event.name === EventNames.SESSION_SEND) kicks.push((event.data as { sessionId: string }).sessionId);
      }, { global: true, interest: [EventNames.SESSION_SEND] });
      try {
        exit(session, -1);
        await eventually(async () => {
          expect((await heldRows(sid)).map((m) => m.id)).toEqual([row.id]);
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (session as any).noteInitCapabilities(['msg_lifecycle_v1'], false);
        await vi.waitFor(async () => {
          expect((await getQueue(sid)).map((m) => [m.id, m.status])).toEqual([[row.id, 'pending']]);
          expect(kicks).toContain(sid);
        }, { timeout: 3_000, interval: 50 });
      } finally {
        bus.unsubscribe('test-start-recovery-kicks');
      }
    }, 10_000);

    it('an init that lands after the exit withdraws the offer, reports the death plainly, and holds nothing', async () => {
      const session = booting('late-init');
      exit(session, -1);
      expect(offers).toHaveLength(1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (session as any).noteInitCapabilities(['msg_lifecycle_v1'], false);
      expect(withdrawn).toEqual(['late-init']);
      expect(busErrors).toHaveLength(2);
      expect((busErrors[1].data as { startRecovery?: boolean }).startRecovery).toBeUndefined();
      // The line ran: its row leaves the queue whatever its status (born held), never put back to run twice.
      await eventually(async () => { expect(await getQueue('late-init')).toEqual([]); });
    }, 10_000);
  });

  it('an intentional teardown (task marked done) is not an error, despite exit -1', () => {
    const session = makeRemoteSession('remote-expected');
    session.markExpectedTeardown('task_completed');

    exit(session, -1, MANAGED_SETTINGS_NOISE);

    expect(errors).toEqual([]);
    expect(busErrors).toEqual([]);
    expect(infos).toContain('remote session process exited (expected teardown)');
    expect(session.processStatus).toBe('stopped');
  });

  it('an unexpected exit whose only stderr is startup noise does not raise an error', () => {
    exit(makeRemoteSession('remote-noise-only'), -1, MANAGED_SETTINGS_NOISE);

    expect(errors).toEqual([]);
    expect(busErrors).toEqual([]);
    expect(warns).toContain('remote session exited with only CLI startup advisories');
  });

  it('a quiet exit after a failed turn keeps the failure, in its words', async () => {
    const { createSessionRecord, getSessionByClaudeId } = await import('../../src/core/session-tracker.js');
    const id = 'remote-noise-after-failed-turn';
    await createSessionRecord(id, `task-${id}`, 'proj');
    const session = makeRemoteSession(id);
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const s = session as any;
    s._processStatus = 'error';
    s.emitStatusChanged('NEED_ACTION', 'API Error: 529 Overloaded');

    exit(session, 0, MANAGED_SETTINGS_NOISE);
    await s._statusCommit;
    /* eslint-enable @typescript-eslint/no-explicit-any */

    expect(session.processStatus).toBe('error');
    expect(await getSessionByClaudeId(id)).toMatchObject({ process_status: 'error', errorMessage: 'API Error: 529 Overloaded' });
  });

  it('a REAL remote failure still raises an error', () => {
    const session = makeRemoteSession('remote-real');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._host = 'clouddev';
    exit(session, 127, 'claude: command not found');

    expect(errors.map((e) => e.msg)).toContain('remote session process exited with error');
    expect(busErrors).toHaveLength(1);
    // The session:error is carded by the server; the log line must not card the same failure again.
    expect(errors.find((e) => e.msg === 'remote session process exited with error')?.meta?.skipNotify).toBe(true);
    // Exit 127 names the missing half with the spawn gate's own sentence.
    // The install command rides the readiness problem's `commands` (a Copy chip), not the sentence.
    expect(errorOf(busErrors[0])).toContain('Claude Code is not installed on this host.');
    expect(errorOf(busErrors[0])).toContain('[clouddev]');
  });

  it('a crash after the turn already reported keeps the log card, its only signal', () => {
    const session = makeRemoteSession('remote-after-result');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).resultEmitted = true;
    exit(session, 1, 'segfault');

    expect(busErrors).toHaveLength(0);
    const line = errors.find((e) => e.msg === 'remote session process exited with error');
    expect(line).toBeDefined();
    expect(line?.meta?.skipNotify).toBeUndefined();
  });

  it('an npm claude whose shebang finds no node reports the Node.js cause, not "CLI not found"', () => {
    const session = makeRemoteSession('remote-no-node');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._host = 'clouddev';
    exit(session, 127, "/usr/bin/env: 'node': No such file or directory");

    const err = errorOf(busErrors[0]);
    expect(err).toContain('Claude Code on this host is the npm build and no working Node.js was found.');
    expect(err).toContain('Install the native build, which needs no Node.');
    expect(err).not.toContain('Claude CLI not found');
  });

  it('an exit 127 with an unrecognised stderr keeps the generic wording', () => {
    const session = makeRemoteSession('remote-127-other');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._host = 'clouddev';
    exit(session, 127, 'some-wrapper: exec failed');

    expect(errorOf(busErrors[0])).toContain('Claude CLI not found on remote host');
  });

  it('a real failure arriving WITH startup noise reports only the real cause', () => {
    exit(makeRemoteSession('remote-mixed'), 1, `${MANAGED_SETTINGS_NOISE}\nError: ENOSPC: no space left on device`);

    const err = errorOf(busErrors[0]);
    expect(err).toContain('ENOSPC');
    expect(err).not.toContain('Managed settings contain invalid entries');
  });

  it('a LOCAL daemon session never claims to be "Remote" in its error message', () => {
    // The __local__ daemon takes the same exit path; "Remote session exited …
    // Check remote host configuration" on a local session sent users to the
    // wrong settings page (2026-08-10).
    exit(makeRemoteSession('local-real'), 1, 'Error: something actually broke');

    expect(busErrors).toHaveLength(1);
    const err = errorOf(busErrors[0]);
    expect(err).toContain('Session process exited with code 1');
    expect(err).not.toContain('Remote');
  });

  it('a remote session (host set) still says "Remote session exited"', () => {
    const session = makeRemoteSession('remote-labelled');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._host = 'clouddev';
    exit(session, 1, 'Error: something actually broke');

    expect(errorOf(busErrors[0])).toContain('Remote session exited with code 1');
  });

  // Claude Code 2.1.314 (2026-10-30) exits 1 and prints the error whenever startup
  // fails; before, it exited 0 with no output and read as a quiet turn end.
  it('a CLI that exits before its init line with a message reads "could not start", with the message', () => {
    const session = makeRemoteSession('startup-fail');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._initSeenThisProcess = false;
    exit(session, 1, 'Error: Invalid MCP configuration:\nMCP config is not a valid JSON');

    expect(busErrors).toHaveLength(1);
    const err = errorOf(busErrors[0]);
    expect(err).toContain('Claude Code could not start (exit code 1)');
    expect(err).toContain('MCP config is not a valid JSON');
    expect(session.processStatus).toBe('error');
  });

  it('the same exit after the CLI started is a plain exit, and a silent exit 0 before init is no error', () => {
    exit(makeRemoteSession('after-init'), 1, 'Error: something actually broke');
    expect(errorOf(busErrors[0])).toContain('Session process exited with code 1');
    expect(errorOf(busErrors[0])).not.toContain('could not start');

    const quiet = makeRemoteSession('quiet-before-init');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (quiet as any)._initSeenThisProcess = false;
    exit(quiet, 0, MANAGED_SETTINGS_NOISE);
    expect(busErrors).toHaveLength(1);
  });

  it('a startup failure marks its record terminal, so automatic recovery never respawns it', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../../src/providers/claude-code-session.ts'), 'utf-8');
    expect(src).toMatch(/if \(startupFailure\) \{\s*await write\(\{ errorKind: 'terminal', errorMessage: errMsg \}/);
  });
});

describe('CLI startup advisories are classified as noise, not failure', () => {
  const ADVISORY =
    'Managed settings contain invalid entries (remaining valid policies are still enforced):\n'
    + '  /Library/Application Support/ClaudeCode/managed-settings.json (allowedMcpServers[]): '
    + 'Invalid entry was ignored: failed validation';

  it('strips the advisory but keeps real diagnostics', () => {
    expect(stripCliStartupNoise(ADVISORY)).toBe('');
    expect(stripCliStartupNoise(`${ADVISORY}\nError: connect ECONNREFUSED`))
      .toBe('Error: connect ECONNREFUSED');
    expect(stripCliStartupNoise('Error: connect ECONNREFUSED'))
      .toBe('Error: connect ECONNREFUSED');
  });

  it('strips the newer advisory line and the CLI\'s tagged diagnostics', () => {
    const newer = 'Managed settings contain invalid entries (remaining valid policies are still enforced):\n'
      + '  /Library/Application Support/ClaudeCode/managed-settings.json (allowedMcpServers[]): Invalid entry was ignored\n'
      + '[claude-code:unrecognized_model] {"model":"mock-model"}';
    expect(stripCliStartupNoise(newer)).toBe('');
    expect(stripCliStartupNoise(`${newer}\nfatal: out of memory`)).toBe('fatal: out of memory');
  });

  it('treats an advisory-only stderr as benign, a real error as not', () => {
    expect(isBenignSshStderr(ADVISORY)).toBe(true);
    expect(isBenignSshStderr(`${ADVISORY}\nclaude: command not found`)).toBe(false);
    expect(isBenignSshStderr('claude: command not found')).toBe(false);
  });
});

// 2026-11-06: Claude Code's own error reply ("Prompt is too long") streamed as answer text and drew
// as the assistant's bubble. It is the CLI's error line, the same one its history row reads as.
describe("Claude Code's own error reply streams as its error line", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));
  const reply = (text: string, extra: Record<string, unknown>) => ({
    type: 'assistant', parent_tool_use_id: null, uuid: `u-${text.length}-${Object.keys(extra).length}`,
    message: { id: `m-${text.length}`, type: 'message', role: 'assistant', content: [{ type: 'text', text }], ...extra.message as object },
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'message')),
  });

  it('a refused line is an error line with no answer text; a model reply naming the phrase is an answer', () => {
    const session = useDaemon(new ClaudeCodeSession('task-cli-error', 'proj', MOCK_CLI));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sess-cli-error';
    const seen: BusEvent[] = [];
    bus.subscribe('main-ai', (e: BusEvent) => { seen.push(e); });
    try {
      feed(session, reply('Prompt is too long', { error: 'invalid_request', message: { model: '<synthetic>' } }));
      const lines = seen.filter((e) => e.name === EventNames.SESSION_SYSTEM_EVENT).map((e) => e.data);
      expect(lines).toEqual([expect.objectContaining({ variant: 'error', message: 'Claude Code: Prompt is too long', cliError: true })]);
      expect(seen.some((e) => e.name === EventNames.SESSION_TEXT_DELTA)).toBe(false);
      expect(session.fullText).not.toContain('Prompt is too long');

      seen.length = 0;
      feed(session, reply('Your prompt is too long for one message, so I split it.', { message: { model: 'claude-opus-5-5' } }));
      expect(seen.some((e) => e.name === EventNames.SESSION_SYSTEM_EVENT)).toBe(false);
      expect(session.fullText).toContain('so I split it');
    } finally {
      bus.unsubscribe('main-ai');
    }
  });
});

// 2026-11-11: a turn the model's safeguards refused carries the fact on its session:result, read from
// Claude Code's own marks (its error reply's stop_reason and the result line), never from the words.
describe('a refused turn carries safeguardStop on its result', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const feed = (session: ClaudeCodeSession, obj: unknown) => (session as any).handleStreamLine(JSON.stringify(obj));
  const refusalText = "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations.\n\nDetails: `[reasoning_extraction]`";
  // The stream-json form of Claude Code 2.1.322's reply (snake_case marks), as a daemon stream file holds it.
  const refusedReply = {
    type: 'assistant', parent_tool_use_id: null, uuid: 'u-refused-1', session_id: 'sess-refused',
    error: 'invalid_request', is_api_error_message: true, refused_message_id: 'msg_x',
    message: {
      id: 'm-refused-1', model: '<synthetic>', role: 'assistant', type: 'message', stop_reason: 'refusal',
      stop_details: { type: 'refusal', category: 'reasoning_extraction' }, content: [{ type: 'text', text: refusalText }],
    },
  };
  const result = (extra: Record<string, unknown>) => ({
    type: 'result', subtype: 'success', session_id: 'sess-refused', duration_ms: 10, num_turns: 1, total_cost_usd: 0, ...extra,
  });
  const resultOf = (seen: BusEvent[]) => seen.filter((e) => e.name === EventNames.SESSION_RESULT).map((e) => e.data as Record<string, unknown>);

  it('the refusal reply then its error result: safeguardStop with the flag', () => {
    const session = useDaemon(new ClaudeCodeSession('task-refused', 'proj', MOCK_CLI));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sess-refused';
    const seen: BusEvent[] = [];
    bus.subscribe('main-ai', (e: BusEvent) => { seen.push(e); });
    try {
      feed(session, refusedReply);
      feed(session, result({ is_error: true, stop_reason: 'refusal', terminal_reason: 'api_error', result: refusalText }));
      const results = resultOf(seen);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ isError: true, safeguardStop: { category: 'reasoning_extraction' } });
    } finally {
      bus.unsubscribe('main-ai');
    }
  });

  // 2026-12-01: Claude Code answered a session set to GPT-6.2 Sol on Opus 5.5 (its model fallback); the
  // refusal must name Opus, the model whose reply was refused, not the model Walnut set.
  it('the refusal names the model the turn ran on, not the one Walnut set', () => {
    const session = useDaemon(new ClaudeCodeSession('task-refused-fb', 'proj', MOCK_CLI));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sess-refused-fb';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any)._model = 'gpt-6.2-sol';
    const seen: BusEvent[] = [];
    bus.subscribe('main-ai', (e: BusEvent) => { seen.push(e); });
    try {
      feed(session, {
        type: 'assistant', parent_tool_use_id: null, uuid: 'u-fb-1', session_id: 'sess-refused-fb',
        message: { id: 'm-fb-1', model: 'claude-opus-5-5', role: 'assistant', type: 'message', stop_reason: 'refusal', content: [] },
      });
      feed(session, refusedReply);
      feed(session, result({ is_error: true, stop_reason: 'refusal', terminal_reason: 'api_error', result: refusalText }));
      expect(resultOf(seen)[0]).toMatchObject({ isError: true, safeguardStop: { category: 'reasoning_extraction', model: 'claude-opus-5-5' } });
    } finally {
      bus.unsubscribe('main-ai');
    }
    // No reply of its own this turn: the model Walnut set.
    const other = useDaemon(new ClaudeCodeSession('task-refused-fb2', 'proj', MOCK_CLI));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (other as any).claudeSessionId = 'sess-refused-fb2';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (other as any)._model = 'gpt-6.2-sol';
    const got: BusEvent[] = [];
    bus.subscribe('main-ai', (e: BusEvent) => { got.push(e); });
    try {
      feed(other, refusedReply);
      feed(other, result({ is_error: true, stop_reason: 'refusal', terminal_reason: 'api_error', result: refusalText }));
      expect(resultOf(got)[0]).toMatchObject({ safeguardStop: { model: 'gpt-6.2-sol' } });
    } finally {
      bus.unsubscribe('main-ai');
    }
  });

  it('a result line alone that says refusal counts; another error, or prose naming the safeguards, does not', () => {
    const session = useDaemon(new ClaudeCodeSession('task-refused-2', 'proj', MOCK_CLI));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as any).claudeSessionId = 'sess-refused-2';
    const seen: BusEvent[] = [];
    bus.subscribe('main-ai', (e: BusEvent) => { seen.push(e); });
    try {
      feed(session, result({ is_error: true, stop_reason: 'refusal', terminal_reason: 'api_error', result: refusalText }));
      expect(resultOf(seen)[0]).toMatchObject({ isError: true, safeguardStop: {} });
    } finally {
      bus.unsubscribe('main-ai');
    }
    for (const [i, extra] of ([
      { is_error: true, stop_reason: 'end_turn', result: refusalText },
      { is_error: false, stop_reason: 'end_turn', result: 'The safeguards flagged this message earlier; I carried on.' },
    ] as Array<Record<string, unknown>>).entries()) {
      const other = useDaemon(new ClaudeCodeSession(`task-not-refused-${i}`, 'proj', MOCK_CLI));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (other as any).claudeSessionId = `sess-not-refused-${i}`;
      const got: BusEvent[] = [];
      bus.subscribe('main-ai', (e: BusEvent) => { got.push(e); });
      try {
        feed(other, result(extra));
        const r = resultOf(got);
        expect(r).toHaveLength(1);
        expect(r[0]!.safeguardStop).toBeUndefined();
      } finally {
        bus.unsubscribe('main-ai');
      }
    }
  });
});

// 2026-11-13: a CLI that ended after its failed turn had that end write the failure away (the
// record said "failed" with no reason), or write an exit code over it, so an error that is the
// user's (a sign-in) no longer reached him. Every exit handler follows one rule
// (statusAfterProcessEnd): a failed turn stays 'error' in its own words, unless Walnut asked for
// the end. A new exit handler must join the list below, or this suite fails.
describe('every exit handler keeps a failed turn failed, in its words', () => {
  const SOURCE = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/providers/claude-code-session.ts'), 'utf8');
  // A sign-in error, the kind only the user can fix (U+00B7 is the CLI's own separator).
  const TURN = 'Invalid API key \u00b7 Please run /login';
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const ENDS: Record<string, (s: any) => void> = {
    handleProcessDeath: (s) => s.handleProcessDeath(),
    handleQuietProcessExit: (s) => s.handleQuietProcessExit(),
    // An exit code with nothing on stderr (SIGTERM), after the turn already failed.
    handleRemoteProcessExit: (s) => s.handleRemoteProcessExit(143, ''),
  };

  let seq = 0;
  /** A session whose turn just ended on TURN's error result, the CLI still up, the record written. */
  async function failedTurn(): Promise<{ session: ClaudeCodeSession; s: any; id: string }> {
    const { createSessionRecord } = await import('../../src/core/session-tracker.js');
    const id = `exit-after-failed-turn-${++seq}`;
    await createSessionRecord(id, `task-${id}`, 'proj');
    const session = useDaemon(new ClaudeCodeSession(`task-${id}`, 'proj', MOCK_CLI));
    const s = session as any;
    s.claudeSessionId = id;
    s.pid = 4242;
    s._active = true;
    s._exitCode = 0;
    s._resolveSessionReady(id);
    s._transport = { isRemote: false, isAlive: async () => false, deletePipe: () => {}, flushTail: () => {}, stopTail: () => {} };
    s._turnResultEmitted = true;
    s.resultEmitted = false;
    s._processStatus = 'error';
    s.emitStatusChanged('NEED_ACTION', TURN);
    await s._statusCommit;
    return { session, s, id };
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */

  beforeEach(() => {
    vi.spyOn(log.session, 'error').mockImplementation((() => {}) as never);
    vi.spyOn(log.session, 'warn').mockImplementation((() => {}) as never);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('lists every exit handler of the session runner', () => {
    const found = [...SOURCE.matchAll(/private (handle\w*Process(?:Exit|Death)\w*)\(/g)].map((m) => m[1]).sort();
    expect(found).toEqual(Object.keys(ENDS).sort());
  });

  for (const [name, end] of Object.entries(ENDS)) {
    it(`${name}: after a failed turn the record stays 'error', the turn's words first`, async () => {
      const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js');
      const { session, s, id } = await failedTurn();

      end(s);
      await s._statusCommit;

      expect(session.processStatus).toBe('error');
      await vi.waitFor(async () => {
        const rec = await getSessionByClaudeId(id);
        expect(rec?.process_status).toBe('error');
        expect(rec?.errorMessage?.startsWith(TURN), rec?.errorMessage).toBe(true);
      }, { timeout: 5_000, interval: 50 });
    });

    it(`${name}: an end Walnut asked for (idle reap) is 'stopped' and carries no word of the turn`, async () => {
      const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js');
      const { session, s, id } = await failedTurn();
      session.markExpectedTeardown('idle_timeout');

      end(s);
      // The reaper's own reason is the record's (the snapshot adopts it): the runner's next
      // write of this stop must not put the turn's words back.
      s.emitStatusChanged('NEED_ACTION');
      await s._statusCommit;

      expect(session.processStatus).toBe('stopped');
      await vi.waitFor(async () => {
        expect((await getSessionByClaudeId(id))?.errorMessage).toBeUndefined();
      }, { timeout: 5_000, interval: 50 });
    });
  }
});
