/**
 * A prompt never outlives its CLI: a session that stops or dies drops the prompt it was
 * asking, both copies of it (the record's pendingPermission and the feed's `perm:<requestId>`
 * card). A card left unresolved reads as still pending, so Needs Action kept an ask nothing
 * could answer and the bell opened on it, until the next restart's sweep.
 *
 * 2026-11-30: completing or force-deleting a task stopped its sessions with a direct row write
 * (completeTaskSessions) and kept their asks; every browser spec on the shared fixture server
 * that opened the bell after a spec that cleaned up its asking tasks that way found Needs Action
 * instead of All (30 failures in one CI run). A stop through updateSessionRecord kept them too:
 * only 'error' dropped the prompt.
 *
 * Each way a session stops is a row below; the ratchet at the end lists every write of
 * 'stopped', so a new one has to say how its prompt goes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME } from '../../../src/constants.js';
import { addNotification, listNotifications } from '../../../src/core/notifications/store.js';
import { _resetForTesting as _resetTasksForTesting } from '../../../src/core/task-manager.js';
import {
  createSessionRecord, updateSessionRecord, getSessionByClaudeId, completeTaskSessions, settleStoppedPrompt,
  settleUnrescuableStoppedPrompts, healStalePendingPermissions,
  _resetSessionTrackerForTesting,
} from '../../../src/core/session-tracker.js';
import { closeDb } from '../../../src/core/session-db.js';
import { orphanedRow } from '../../../src/core/session-channel/rows-snapshot.js';
import { expireOrphanedPermissionNotifications } from '../../../src/core/notifications/permission-expiry.js';
import { createHostStaleRepair, runnerLiveness, type RunnerLiveness } from '../../../src/core/session-channel/host-stale-repair.js';
import { spawnSync } from 'node:child_process';

/** A pid known to have exited (a child this file ran to its end). */
const exitedPid = (): number => {
  const child = spawnSync('true');
  if (typeof child.pid !== 'number' || child.status !== 0) throw new Error('could not run a short-lived child for its pid');
  return child.pid;
};

const ASK = { toolName: 'Bash', subtype: 'can_use_tool', receivedAt: '2026-11-30T00:00:00.000Z' };

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  _resetTasksForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});

afterEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

/** A running session asking `requestId`, with its card in the feed. */
async function asking(sid: string, requestId: string): Promise<void> {
  await createSessionRecord(sid, `task-${sid}`, 'walnut');
  await updateSessionRecord(sid, { process_status: 'running', pendingPermission: { ...ASK, requestId } } as never);
  await addNotification({
    kind: 'permission', severity: 'warning', title: 'Bash',
    dedupKey: `perm:${requestId}`, requestId, sessionId: sid,
  });
}

async function cardOf(requestId: string): Promise<string | undefined> {
  const { feed } = await listNotifications();
  return feed.find((n) => n.dedupKey === `perm:${requestId}`)?.resolved;
}

/** The card is settled out of band (fire-and-forget from inside the row's transaction). */
async function expectPromptGone(sid: string, requestId: string): Promise<void> {
  expect((await getSessionByClaudeId(sid))?.pendingPermission).toBeUndefined();
  await vi.waitFor(async () => { expect(await cardOf(requestId)).toBe('expired'); }, { timeout: 10_000, interval: 25 });
}

/** Lets any fire-and-forget card expiry run to its end before a test asserts the card is untouched. */
async function flushExpiry(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  await listNotifications();
}

/** A stop the rescue may still undo (a daemon's exit report), stamped `lastChange`. */
async function stopRescuable(sid: string, lastChange: string = new Date().toISOString()): Promise<void> {
  await updateSessionRecord(sid, {
    process_status: 'stopped', last_status_change: new Date().toISOString(),
    status_reason: 'daemon_reported_exit', status_changed_by: 'daemon',
  } as never);
  if (lastChange) await updateSessionRecord(sid, { last_status_change: lastChange } as never);
}

const STOPS: Array<{ name: string; stop: (sid: string) => Promise<unknown> }> = [
  { name: 'a person stops it', stop: (sid) => updateSessionRecord(sid, { process_status: 'stopped', pid: undefined, status_reason: 'user_terminated', status_changed_by: 'user' } as never) },
  { name: 'an idle eviction ends it', stop: (sid) => updateSessionRecord(sid, { process_status: 'stopped', status_reason: 'idle_eviction', status_changed_by: 'system' } as never) },
  { name: 'it dies', stop: (sid) => updateSessionRecord(sid, { process_status: 'error', status_reason: 'process_died', status_changed_by: 'health-monitor' } as never) },
  { name: 'its task is completed or force-deleted', stop: (sid) => completeTaskSessions([sid]) },
];

describe('a session that stops drops the prompt it was asking', () => {
  for (const { name, stop } of STOPS) {
    it(`${name}: the record's copy and the feed's card both go`, async () => {
      const sid = `sess-${name.replace(/\W+/g, '-')}`;
      await asking(sid, `req-${sid}`);
      await stop(sid);
      await expectPromptGone(sid, `req-${sid}`);
    });
  }

  it('a session that only goes idle keeps its prompt (it still asks)', async () => {
    await asking('sess-idle', 'req-idle');
    await updateSessionRecord('sess-idle', { process_status: 'idle', status_reason: 'turn_ended', status_changed_by: 'system' } as never);
    expect((await getSessionByClaudeId('sess-idle'))?.pendingPermission?.requestId).toBe('req-idle');
    await flushExpiry();
    expect(await cardOf('req-idle')).toBeUndefined();
  });

  it('a remote session written stopped by the liveness check keeps its prompt and its card: the rescue may still find its CLI alive', async () => {
    await asking('sess-remote-stale', 'req-remote-stale');
    await updateSessionRecord('sess-remote-stale', { host: 'remote-box' } as never);
    // What fixStaleRecords writes for a host whose daemon has been away for minutes.
    await updateSessionRecord('sess-remote-stale', {
      process_status: 'stopped', last_status_change: new Date().toISOString(),
      status_reason: 'liveness_check_failed', status_changed_by: 'system',
    } as never);
    expect((await getSessionByClaudeId('sess-remote-stale'))?.pendingPermission?.requestId).toBe('req-remote-stale');
    await flushExpiry();
    expect(await cardOf('req-remote-stale')).toBeUndefined();
  });

  it('a stop the rescue may still undo keeps its prompt until the host says the process is gone', async () => {
    await asking('sess-settle', 'req-settle');
    await updateSessionRecord('sess-settle', {
      process_status: 'stopped', last_status_change: new Date().toISOString(),
      status_reason: 'daemon_reported_exit', status_changed_by: 'daemon',
    } as never);
    expect((await getSessionByClaudeId('sess-settle'))?.pendingPermission?.requestId).toBe('req-settle');
    await settleStoppedPrompt('sess-settle', 'req-settle');
    await expectPromptGone('sess-settle', 'req-settle');
  });

  it('a settle names the prompt its probe saw: a newer ask after a resume is left alone', async () => {
    await asking('sess-newer', 'req-old');
    await stopRescuable('sess-newer');
    // The session was resumed and asked again before the old probe's answer was acted on.
    await updateSessionRecord('sess-newer', { process_status: 'running', pendingPermission: { ...ASK, requestId: 'req-new' } } as never);
    await updateSessionRecord('sess-newer', { process_status: 'stopped', last_status_change: new Date().toISOString(), status_reason: 'daemon_reported_exit', status_changed_by: 'daemon' } as never);
    expect(await settleStoppedPrompt('sess-newer', 'req-old')).toBe(false);
    expect((await getSessionByClaudeId('sess-newer'))?.pendingPermission?.requestId).toBe('req-new');
    expect(await settleStoppedPrompt('sess-newer', 'req-new')).toBe(true);
    expect((await getSessionByClaudeId('sess-newer'))?.pendingPermission).toBeUndefined();
  });

  it('a settle of a row its host judges (the leader may not clear the field): the card goes, the row keeps the field', async () => {
    await asking('sess-host-row', 'req-host-row');
    await stopRescuable('sess-host-row');
    // The row's host judges it from now on: the prompt is a host field, which this leader may not clear
    // (sessions/session-row-owner.ts ownedPartOf drops it from the patch, and the write changes nothing).
    await updateSessionRecord('sess-host-row', { judge: 'host', host: 'remote-box' } as never);
    expect(await getSessionByClaudeId('sess-host-row')).toMatchObject({ judge: 'host', host: 'remote-box', pendingPermission: { requestId: 'req-host-row' } });
    // Answered false: the row's field was not cleared. Its card goes all the same: nothing can answer it.
    expect(await settleStoppedPrompt('sess-host-row', 'req-host-row')).toBe(false);
    expect((await getSessionByClaudeId('sess-host-row'))?.pendingPermission?.requestId).toBe('req-host-row');
    await vi.waitFor(async () => { expect(await cardOf('req-host-row')).toBe('expired'); }, { timeout: 10_000, interval: 25 });
  });

  it('an engine the rescue cannot probe drops its prompt at the stop, whatever the reason', async () => {
    await asking('sess-acp', 'req-acp');
    await updateSessionRecord('sess-acp', { engine: 'codex' } as never);
    await stopRescuable('sess-acp');
    await expectPromptGone('sess-acp', 'req-acp');
  });

  it('a kept prompt goes once its record ages out of the rescue window, with no probe needed', async () => {
    await asking('sess-aged', 'req-aged');
    await asking('sess-fresh', 'req-fresh');
    await stopRescuable('sess-aged');
    await stopRescuable('sess-fresh');
    // The host never came back: the aged stop is 25 hours old, the fresh one is not.
    await updateSessionRecord('sess-aged', { last_status_change: new Date(Date.now() - 25 * 3_600_000).toISOString() } as never);
    expect(await settleUnrescuableStoppedPrompts()).toBe(1);
    await expectPromptGone('sess-aged', 'req-aged');
    await flushExpiry();
    expect((await getSessionByClaudeId('sess-fresh'))?.pendingPermission?.requestId).toBe('req-fresh');
    expect(await cardOf('req-fresh')).toBeUndefined();
  });

  it('a row its host does not name is written stopped without its prompt', async () => {
    await asking('sess-orphan', 'req-orphan');
    const row = (await getSessionByClaudeId('sess-orphan'))!;
    const next = orphanedRow(row, new Date().toISOString());
    expect(next.process_status).toBe('stopped');
    expect(next.pendingPermission).toBeUndefined();
  });

  /** The stale repair as host-resend.ts wires it (runnerLiveness over this server's runner, the tracker's writer and settle), over `sid`'s row. */
  async function staleRepairOf(sid: string) {
    const { sessionRunner } = await import('../../../src/providers/claude-code-session.js');
    return createHostStaleRepair({
      ownRows: async () => [(await getSessionByClaudeId(sid))!],
      ...runnerLiveness(sessionRunner as unknown as RunnerLiveness),
      probes: () => true,
      write: (id, patch) => updateSessionRecord(id, patch),
      settle: (id, requestId) => settleStoppedPrompt(id, requestId),
      quietMs: 0,
    });
  }

  it('the stale repair of a CLI this machine found dead twice (its pid gone): the stop is final, so the prompt and its card go', async () => {
    await asking('sess-host-repair', 'req-host-repair');
    await updateSessionRecord('sess-host-repair', { pid: exitedPid() } as never);
    const repair = await staleRepairOf('sess-host-repair');
    expect(await repair.sweep()).toEqual([]);
    expect(await repair.sweep()).toEqual(['sess-host-repair']);
    expect(await getSessionByClaudeId('sess-host-repair')).toMatchObject({ process_status: 'stopped', status_reason: 'liveness_check_failed', status_changed_by: 'system' });
    await expectPromptGone('sess-host-repair', 'req-host-repair');
    const wiring = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/core/session-channel/host-resend.ts'), 'utf8');
    expect(wiring).toContain('...runnerLiveness(sessionRunner as unknown as RunnerLiveness),');
    expect(wiring).toContain('settle: (sid, requestId) => settleStoppedPrompt(sid, requestId),');
  });

  it('the stale repair of a CLI whose daemon gave no answer twice, then the reconnect finds it alive: the prompt and its card are still there', async () => {
    await asking('sess-no-answer', 'req-no-answer');
    // A session on a host this server reaches over a link that is down: no daemon answers, and its row
    // names no pid of this machine, so its death is not known (runnerLiveness asks only for that).
    await updateSessionRecord('sess-no-answer', { host: 'remote-box' } as never);
    const repair = await staleRepairOf('sess-no-answer');
    expect(await repair.sweep()).toEqual([]);
    expect(await repair.sweep()).toEqual(['sess-no-answer']);
    expect(await getSessionByClaudeId('sess-no-answer')).toMatchObject({ process_status: 'stopped', status_reason: 'liveness_check_failed' });
    await flushExpiry();
    expect((await getSessionByClaudeId('sess-no-answer'))?.pendingPermission?.requestId).toBe('req-no-answer');
    expect(await cardOf('req-no-answer')).toBeUndefined();
    // The link comes back and its daemon says the CLI lives: the reconnect's rescue makes the row live again.
    const { DaemonConnection } = await import('../../../src/providers/daemon-connection.js');
    const conn = new DaemonConnection('remote-box', null);
    const send = vi.spyOn(conn, 'send').mockImplementation(async (command) => (command === 'status' ? { ok: true, alive: true } : { ok: false, error: 'not in this test' }) as never);
    try {
      await (conn as unknown as { recoverDisconnectedSessions(): Promise<void> }).recoverDisconnectedSessions();
    } finally {
      send.mockRestore();
    }
    expect(await getSessionByClaudeId('sess-no-answer')).toMatchObject({ process_status: 'idle', status_reason: 'daemon_reconnected' });
    await flushExpiry();
    expect((await getSessionByClaudeId('sess-no-answer'))?.pendingPermission?.requestId).toBe('req-no-answer');
    expect(await cardOf('req-no-answer')).toBeUndefined();
  });

  it('the stale repair of a row whose pid this server may not signal (EPERM): a process lives under it, so the prompt and its card stay', async () => {
    await asking('sess-eperm', 'req-eperm');
    const pid = exitedPid();
    await updateSessionRecord('sess-eperm', { pid } as never);
    // The pid is taken by a process of another user: a probe of it is refused, never answered gone.
    const kill = process.kill.bind(process);
    const probed: number[] = [];
    const spy = vi.spyOn(process, 'kill').mockImplementation(((target: number, signal?: string | number) => {
      if (target === pid && signal === 0) {
        probed.push(target);
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      }
      return kill(target, signal as never);
    }) as never);
    try {
      const repair = await staleRepairOf('sess-eperm');
      expect(await repair.sweep()).toEqual([]);
      expect(await repair.sweep()).toEqual(['sess-eperm']);
    } finally {
      spy.mockRestore();
    }
    expect(await getSessionByClaudeId('sess-eperm')).toMatchObject({ process_status: 'stopped', status_reason: 'liveness_check_failed' });
    // The known-death check asked this machine about that pid, and was refused.
    expect(probed).toContain(pid);
    await flushExpiry();
    expect((await getSessionByClaudeId('sess-eperm'))?.pendingPermission?.requestId).toBe('req-eperm');
    expect(await cardOf('req-eperm')).toBeUndefined();
  });

  it('a stop for a lost connection keeps it: the remote CLI may still be asking', async () => {
    await asking('sess-unreachable', 'req-unreachable');
    await updateSessionRecord('sess-unreachable', { process_status: 'stopped', status_reason: 'remote_unreachable', status_changed_by: 'system' } as never);
    expect((await getSessionByClaudeId('sess-unreachable'))?.pendingPermission?.requestId).toBe('req-unreachable');
    await flushExpiry();
    expect(await cardOf('req-unreachable')).toBeUndefined();
  });
});

describe('the boot sweeps judge a stopped session with the same rule as the stop', () => {
  /** A final stop (a person's) that holds a prompt written after it: only the sweeps can drop that. */
  async function finalStopWithPrompt(sid: string, requestId: string): Promise<void> {
    await createSessionRecord(sid, `task-${sid}`, 'walnut');
    await updateSessionRecord(sid, { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' } as never);
    await updateSessionRecord(sid, { pendingPermission: { ...ASK, requestId } } as never);
    await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash',
      dedupKey: `perm:${requestId}`, requestId, sessionId: sid,
    });
  }

  it('the boot heal keeps a prompt on a stop the rescue may undo and drops a final stop\'s', async () => {
    await asking('sess-heal-kept', 'req-heal-kept');
    await stopRescuable('sess-heal-kept');
    await finalStopWithPrompt('sess-heal-final', 'req-heal-final');
    expect(await healStalePendingPermissions()).toBe(1);
    expect((await getSessionByClaudeId('sess-heal-kept'))?.pendingPermission?.requestId).toBe('req-heal-kept');
    expect((await getSessionByClaudeId('sess-heal-final'))?.pendingPermission).toBeUndefined();
  });

  it('the boot heal drops a kept prompt whose record is past the rescue window', async () => {
    await asking('sess-heal-old', 'req-heal-old');
    await stopRescuable('sess-heal-old', new Date(Date.now() - 25 * 3_600_000).toISOString());
    expect(await healStalePendingPermissions()).toBe(1);
    expect((await getSessionByClaudeId('sess-heal-old'))?.pendingPermission).toBeUndefined();
  });

  it('the feed sweep keeps the card of a prompt the rescue may undo and expires a final stop\'s', async () => {
    await asking('sess-feed-kept', 'req-feed-kept');
    await stopRescuable('sess-feed-kept');
    await finalStopWithPrompt('sess-feed-final', 'req-feed-final');
    expect(await expireOrphanedPermissionNotifications()).toBe(1);
    expect(await cardOf('req-feed-kept')).toBeUndefined();
    expect(await cardOf('req-feed-final')).toBe('expired');
  });
});

const PATCH = 'a patch handed to updateSessionRecord (applyUpdateToSession drops the prompt of a final stop)';

/**
 * Every place that writes 'stopped', as an assignment (`x.process_status = 'stopped'`) or an
 * object literal (`process_status: 'stopped'`), with how its prompt goes. Most are patches that
 * go through applyUpdateToSession; the others write a row directly and drop the prompt
 * themselves or say why it is safe. A new one fails here until it is listed.
 */
const STOPPED_WRITES: Record<string, { count: number; why: string }> = {
  'src/core/session-tracker.ts': { count: 5, why: `completeTaskSessions drops the prompt of each row it stops, and names that same stop in the row's history; fixStaleRecords and the idle eviction are patches; an imported record is born stopped with no prompt` },
  'src/core/leader/started-reader.ts': { count: 1, why: "no store's row: the companion's own list of what a machine told it, once the primary stopped that session there" },
  'src/core/session-channel/rows-snapshot.ts': { count: 1, why: 'orphanedRow: the host does not name the row, so its prompt goes with it and its card is expired by the writer' },
  'src/core/session-channel/host-stale-repair.ts': { count: 1, why: `${PATCH}; the stop keeps the prompt for a rescue (dead includes "no answer"), settled after it only when the process is known gone (settleStoppedPrompt)` },
  'src/core/session-health-monitor.ts': { count: 6, why: PATCH },
  'src/core/session-reconciler.ts': { count: 1, why: PATCH },
  'src/core/sessions/cut-acp-turns.ts': { count: 1, why: PATCH },
  'src/core/sessions/session-lifecycle.ts': { count: 3, why: PATCH },
  'src/core/sessions/session-enrich.ts': { count: 1, why: PATCH },
  'src/core/sessions/session-stop.ts': { count: 3, why: PATCH },
  'src/core/sessions/folder-gone.ts': { count: 1, why: PATCH },
  'src/core/pods/sessions-back.ts': { count: 1, why: `${PATCH}; the pod's machine is gone, and its CLI with it` },
  'src/providers/daemon-connection.ts': { count: 1, why: PATCH },
  'src/providers/claude-code-session.ts': { count: 1, why: PATCH },
  'src/providers/host-start-seed.ts': { count: 1, why: `${PATCH}; a start a person stopped before it was handed to its host: no CLI of the session ever ran, so it holds no prompt` },
  'src/core/session-db-migration.ts': { count: 1, why: 'a legacy row at migration, before boot; the boot heal drops its prompt' },
  'src/hooks/session-status-store.ts': { count: 1, why: "raw SQL from the hooks process, which cannot write the feed; the boot heal drops its prompt" },
};

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sourceFiles(p) : /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

describe('ratchet: writes of a stopped status', () => {
  it('each one is listed with how its prompt goes', () => {
    const root = path.resolve(import.meta.dirname, '../../..');
    const found: Record<string, number> = {};
    for (const file of sourceFiles(path.join(root, 'src'))) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const code = line.trim();
        if (code.startsWith('*') || code.startsWith('//')) continue;
        if (/process_status\s*[:=]\s*['"]stopped['"]/.test(code)) found[rel] = (found[rel] ?? 0) + 1;
      }
    }
    const listed = Object.fromEntries(Object.entries(STOPPED_WRITES).map(([f, v]) => [f, v.count]));
    expect(found, "a new write of 'stopped' may bypass applyUpdateToSession's prompt drop: send it through updateSessionRecord, or drop the session's pending prompt there too (completeTaskSessions shows how), and list it in STOPPED_WRITES").toEqual(listed);
  });
});
