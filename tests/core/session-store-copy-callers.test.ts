/**
 * listSessions() copies every row of the session store (8.2k on the Mac). On 2026-12-09 its callers
 * made about 200k copies in the 31 minutes after a restart (the sessionCopiesBy note), most of them
 * for a reconnect's or the side-thread sweep's handful of rows. A reader that wants a few rows takes
 * them with listSessionsWhere, which copies only what it keeps.
 *
 * The ratchet below fails when a new listSessions() call appears in src/: take the rows with
 * listSessionsWhere (or a filtered helper) instead, or lower nothing and say why here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-session-copy-callers'));

import {
  createSessionRecord, listSessions, listSessionsWhere, updateSessionRecord,
  _resetSessionTrackerForTesting, _sessionStoreStatsForTesting,
} from '../../src/core/session-tracker.js';
import { closeDb } from '../../src/core/session-db.js';
import { WALNUT_HOME } from '../../src/constants.js';

const SRC = path.join(__dirname, '../../src');

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tsFiles(p));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});
afterEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => undefined);
});

describe('listSessionsWhere', () => {
  it('copies only the rows it keeps, each a copy of its own', async () => {
    for (let i = 0; i < 6; i++) await createSessionRecord(`c-${i}`, `task-${i}`, 'proj', '/tmp', { title: `t${i}` });
    await updateSessionRecord('c-2', { archived: true });
    await listSessions();
    const before = _sessionStoreStatsForTesting().clonedRows;
    const kept = await listSessionsWhere((s) => !s.archived && s.title !== 't0');
    expect(kept.map((s) => s.claudeSessionId).sort()).toEqual(['c-1', 'c-3', 'c-4', 'c-5']);
    expect(_sessionStoreStatsForTesting().clonedRows - before).toBe(4);
    kept[0].title = 'edited';
    expect((await listSessions()).find((s) => s.claudeSessionId === kept[0].claudeSessionId)?.title).not.toBe('edited');
  });
});

describe('ratchet: listSessions() callers in src only go down', () => {
  it('the whole-store copy is called from no new place', () => {
    const counts: Record<string, number> = {};
    for (const f of tsFiles(SRC)) {
      const rel = path.relative(SRC, f);
      if (rel === path.join('core', 'session-tracker.ts')) continue;
      const n = (fs.readFileSync(f, 'utf8').match(/\blistSessions\(\)/g) ?? []).length;
      if (n > 0) counts[rel] = n;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    // 56 on 2026-12-09, after the reconnect recovery (daemon-connection.ts) and the side-thread
    // sweep (side-thread-manager.ts) moved to listSessionsWhere. 52 the same day: four boot readers
    // (stream file cleanup, the router simplify backup, found hosts, the integrity check) read the
    // store's view instead (20 whole copies, 165k rows, in a boot's first 6 s). Lower it when a caller moves.
    expect(total).toBeLessThanOrEqual(52);
  });

  it('the reconnect recovery and the side-thread sweep take only their rows', () => {
    const conn = fs.readFileSync(path.join(SRC, 'providers/daemon-connection.ts'), 'utf8');
    const recover = conn.slice(conn.indexOf('private async recoverDisconnectedSessions('));
    expect(recover.slice(0, 1500)).toMatch(/listSessionsWhere\(/);
    expect(recover.slice(0, 1500)).not.toMatch(/\blistSessions\(\)/);
    const threads = fs.readFileSync(path.join(SRC, 'core/sessions/side-thread-manager.ts'), 'utf8');
    const body = threads.slice(threads.indexOf('private async threadRecords('));
    expect(body.slice(0, 800)).toMatch(/listSessionsWhere\(/);
    expect(body.slice(0, 800)).not.toMatch(/\blistSessions\(\)/);
  });
});
