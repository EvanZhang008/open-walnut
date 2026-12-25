/**
 * The one-row session lookups (getSessionByClaudeId, getSessionsForTask) hand out whole records
 * held since their last read (src/core/session-whole-records.ts) instead of reading the row again.
 * 2026-12-08: the two read about 28,000 rows whole in 31 minutes on the Mac, 716 MB of row text,
 * nearly all of it rows nobody had changed.
 *
 * The invariant that keeps it honest: after ANY write, by any path, a lookup answers what a fresh
 * read of the row answers. Every writer kind is listed below; the ratchet at the end fails when a
 * new place replaces the store snapshot without the held records following it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import Database from '../../src/lib/sqlite.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-session-whole-records'));
vi.mock('../../src/utils/process.js', () => ({
  isProcessAlive: () => false,
  isProcessAliveAsync: async () => false,
}));
vi.mock('../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => true,
  getDaemonDisconnectedSince: () => null,
}));

import {
  batchUpdateSessionRecords, createSessionRecord, deleteSessionRecords, getSessionByClaudeId,
  getSessionByClaudeIdSync, getSessionsForTask, listSessions, renameSessionId, unlinkSessionsFromTasks,
  updateSessionRecord, _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js';
import { closeDb, getDb, rowToSession, SESSION_DB_PATH } from '../../src/core/session-db.js';
import { wholeRecordStats } from '../../src/core/session-whole-records.js';
import { ENGINE_SWITCHED_PREFIX } from '../../src/core/sessions/engine-switch-marker.js';
import { WALNUT_HOME } from '../../src/constants.js';
import type { SessionRecord } from '../../src/core/types.js';

// Non-ASCII on purpose (as escapes): the row text is UTF-8 and the record must come back the same.
const PROMPT = 'spawn prompt \u4e2d\u6587 '.repeat(400);
const PERSONA = 'persona text '.repeat(500);

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => undefined);
});

/** The row as stored now, read whole, bypassing everything held. */
function fresh(id: string): SessionRecord | null {
  const row = getDb()!.prepare('SELECT * FROM sessions WHERE claude_session_id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToSession(row) : null;
}
function freshForTask(taskId: string): SessionRecord[] {
  const rows = getDb()!.prepare('SELECT * FROM sessions WHERE task_id = ?').all(taskId) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

async function seed(): Promise<void> {
  // A task has one active session at a time; an engine switch's earlier one is history, so
  // task-a holds two (w-1 switched away from) and task-b one.
  for (const [id, task, status] of [['w-1', 'task-a', 'stopped'], ['w-2', 'task-a', 'idle'], ['w-3', 'task-b', 'idle']] as const) {
    await createSessionRecord(id, task, 'proj', '/tmp', { title: `title ${id}` });
    await updateSessionRecord(id, {
      process_status: status, appliedAppendSystemPrompt: PROMPT,
      profile: { systemPrompt: PERSONA, label: 'lane' } as never,
      ...(id === 'w-1' ? { archived: true, archive_reason: `${ENGINE_SWITCHED_PREFIX}w-2` } : {}),
    } as never);
  }
  // The snapshot is what lets a lookup be held at all: a list read seeds it.
  await listSessions();
}

/** Warm the held records through both lookups, so the next ones can be hits. */
async function warm(): Promise<void> {
  for (const id of ['w-1', 'w-2', 'w-3']) await getSessionByClaudeId(id);
  await getSessionsForTask('task-a');
  await getSessionsForTask('task-b');
}

async function expectLookupsMatchStore(): Promise<void> {
  for (const id of ['w-1', 'w-2', 'w-3', 'w-9']) expect(await getSessionByClaudeId(id)).toEqual(fresh(id));
  for (const task of ['task-a', 'task-b', 'task-z']) expect(await getSessionsForTask(task)).toEqual(freshForTask(task));
}

/** Payload text that statements on the sessions table hand to JS while `fn` runs. */
async function payloadCharsRead(fn: () => Promise<unknown>): Promise<number> {
  const db = getDb()!;
  const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as Record<'all' | 'get', (...p: unknown[]) => unknown>;
  let chars = 0;
  for (const verb of ['all', 'get'] as const) {
    const real = proto[verb];
    vi.spyOn(proto, verb).mockImplementation(function (this: { source?: string }, ...params: unknown[]) {
      const out = real.apply(this, params);
      if (/\bFROM sessions\b/.test(this.source ?? '')) {
        for (const r of (verb === 'all' ? out : [out]) as Array<Record<string, unknown> | undefined>) {
          if (typeof r?.payload === 'string') chars += r.payload.length;
        }
      }
      return out;
    });
  }
  try { await fn(); } finally { vi.restoreAllMocks(); }
  return chars;
}

describe('held whole records of the one-row session lookups', () => {
  it('a repeated lookup reads no row text, and answers the whole record, prompts included', async () => {
    await seed();
    await warm();
    const chars = await payloadCharsRead(async () => {
      for (let i = 0; i < 5; i++) { await getSessionByClaudeId('w-1'); await getSessionsForTask('task-a'); }
    });
    expect(chars).toBe(0);
    const rec = await getSessionByClaudeId('w-1');
    expect(rec?.appliedAppendSystemPrompt).toBe(PROMPT);
    expect(rec?.profile?.systemPrompt).toBe(PERSONA);
    expect(rec).toEqual(fresh('w-1'));
    expect(wholeRecordStats().hits).toBeGreaterThan(0);
  });

  it('hands out copies: editing an answer never reaches the next one', async () => {
    await seed();
    await warm();
    const a = getSessionByClaudeIdSync('w-1')!;
    a.title = 'edited';
    a.status_history?.push({ status: 'error' } as never);
    if (a.profile) a.profile.label = 'edited';
    const [b] = await getSessionsForTask('task-b');
    b.title = 'edited too';
    expect(getSessionByClaudeIdSync('w-1')).toEqual(fresh('w-1'));
    expect((await getSessionsForTask('task-b'))[0]).toEqual(fresh('w-3'));
  });

  it('the order of a task\'s sessions is the statement\'s, as before', async () => {
    await seed();
    await warm();
    // A written row keeps its rowid (it is updated where it is), so its place in `WHERE task_id = ?` stays.
    await updateSessionRecord('w-1', { title: 'moved' });
    expect((await getSessionsForTask('task-a')).map((s) => s.claudeSessionId)).toEqual(freshForTask('task-a').map((s) => s.claudeSessionId));
  });

  // Every way a row changes: each must leave the lookups answering what the store holds.
  const writers: Array<[string, () => Promise<unknown>]> = [
    ['updateSessionRecord', () => updateSessionRecord('w-1', { title: 'updated', appliedAppendSystemPrompt: 'new prompt' })],
    ['a prompt cleared', () => updateSessionRecord('w-2', { appliedAppendSystemPrompt: undefined, profile: undefined })],
    ['batchUpdateSessionRecords', () => batchUpdateSessionRecords(['w-1', 'w-3'], { title: 'batched' })],
    ['renameSessionId', () => renameSessionId('w-2', 'w-9')],
    ['unlinkSessionsFromTasks', () => unlinkSessionsFromTasks(['task-a'])],
    ['deleteSessionRecords', () => deleteSessionRecords(new Set(['w-3']), 'test')],
    ['createSessionRecord in a held task', async () => {
      await updateSessionRecord('w-2', { archived: true, archive_reason: `${ENGINE_SWITCHED_PREFIX}w-9` } as never);
      await createSessionRecord('w-9', 'task-a', 'proj', '/tmp', { title: 'new' });
    }],
    ['a write outside the lock on the store\'s own connection', async () => {
      getDb()!.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run('unlocked', 'w-1');
    }],
    ['a commit from another connection', async () => {
      const other = new Database(SESSION_DB_PATH);
      try { other.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run('from outside', 'w-2'); } finally { other.close(); }
    }],
    ['a reopen of the database', async () => {
      closeDb();
      const other = new Database(SESSION_DB_PATH);
      try { other.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run('while closed', 'w-3'); } finally { other.close(); }
    }],
  ];
  for (const [name, write] of writers) {
    it(`after ${name}, every lookup answers the stored row`, async () => {
      await seed();
      await warm();
      await write();
      await expectLookupsMatchStore();
      // And again once the snapshot is current again (a list read rescans after a foreign commit).
      await listSessions();
      await expectLookupsMatchStore();
    });
  }
});

describe('ratchet: every place that replaces the store snapshot moves the held records with it', () => {
  it('assignments of sessionStoreCache live only in the functions that clear, forget or re-version', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/session-tracker.ts'), 'utf8');
    const fnAt = (index: number): string => {
      const head = src.slice(0, index).match(/(?:^|\n)(?:export )?(?:async )?function ([A-Za-z_$][\w$]*)[^\n]*$/gm);
      const last = head?.[head.length - 1] ?? '';
      return /function ([A-Za-z_$][\w$]*)/.exec(last)?.[1] ?? '?';
    };
    const owners = new Set<string>();
    for (const m of src.matchAll(/\bsessionStoreCache(?:DataVersion)?\s*=[^=]/g)) owners.add(fnAt(m.index!));
    // invalidateSessionStoreCache clears; patchSessionCacheRows forgets the ids it patches; the full
    // loads (scanInPlace on the loop, loadOffThread's apply of a worker's rows) set a new version
    // (held records are keyed by it), and the rows written during a worker's read go through
    // patchSessionCacheRows after the apply; snapshotHoldsAt sets a new version with no row changed
    // (the held records, keyed by the old one, are read again); the reset clears for tests.
    // A new owner must keep the held records right too, then join this list.
    expect([...owners].sort()).toEqual(['_resetSessionTrackerForTesting', 'invalidateSessionStoreCache', 'loadOffThread', 'patchSessionCacheRows', 'scanInPlace', 'snapshotHoldsAt']);
    expect(src).toMatch(/function invalidateSessionStoreCache\(\): void \{[^}]*clearWholeRecords\(\)/);
    expect(src).toMatch(/function patchSessionCacheRows\([^)]*\): void \{\s*forgetWholeRecords\(ids\)/);
  });
});
