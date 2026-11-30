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
  _resetSessionTrackerForTesting,
} from '../../../src/core/session-tracker.js';
import { closeDb } from '../../../src/core/session-db.js';
import { orphanedRow } from '../../../src/core/session-channel/rows-snapshot.js';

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
    expect(await cardOf('req-remote-stale')).toBeUndefined();
  });

  it('a stop the rescue may still undo keeps its prompt until the host says the process is gone', async () => {
    await asking('sess-settle', 'req-settle');
    await updateSessionRecord('sess-settle', {
      process_status: 'stopped', last_status_change: new Date().toISOString(),
      status_reason: 'daemon_reported_exit', status_changed_by: 'daemon',
    } as never);
    expect((await getSessionByClaudeId('sess-settle'))?.pendingPermission?.requestId).toBe('req-settle');
    await settleStoppedPrompt('sess-settle');
    await expectPromptGone('sess-settle', 'req-settle');
  });

  it('a row its host does not name is written stopped without its prompt', async () => {
    await asking('sess-orphan', 'req-orphan');
    const row = (await getSessionByClaudeId('sess-orphan'))!;
    const next = orphanedRow(row, new Date().toISOString());
    expect(next.process_status).toBe('stopped');
    expect(next.pendingPermission).toBeUndefined();
  });

  it('a stop for a lost connection keeps it: the remote CLI may still be asking', async () => {
    await asking('sess-unreachable', 'req-unreachable');
    await updateSessionRecord('sess-unreachable', { process_status: 'stopped', status_reason: 'remote_unreachable', status_changed_by: 'system' } as never);
    expect((await getSessionByClaudeId('sess-unreachable'))?.pendingPermission?.requestId).toBe('req-unreachable');
    expect(await cardOf('req-unreachable')).toBeUndefined();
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
  'src/core/session-tracker.ts': { count: 4, why: `completeTaskSessions drops the prompt of each row it stops; fixStaleRecords and the idle eviction are patches; an imported record is born stopped with no prompt` },
  'src/core/session-channel/rows-snapshot.ts': { count: 1, why: 'orphanedRow: the host does not name the row, so its prompt goes with it and its card is expired by the writer' },
  'src/core/session-channel/host-stale-repair.ts': { count: 1, why: PATCH },
  'src/core/session-health-monitor.ts': { count: 6, why: PATCH },
  'src/core/session-reconciler.ts': { count: 1, why: PATCH },
  'src/core/sessions/session-lifecycle.ts': { count: 3, why: PATCH },
  'src/core/sessions/session-enrich.ts': { count: 1, why: PATCH },
  'src/core/sessions/session-stop.ts': { count: 2, why: PATCH },
  'src/core/sessions/folder-gone.ts': { count: 1, why: PATCH },
  'src/providers/daemon-connection.ts': { count: 1, why: PATCH },
  'src/providers/claude-code-session.ts': { count: 1, why: PATCH },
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
