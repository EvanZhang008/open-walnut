/**
 * A session row stored as a write would leave it is not written again (session-db.ts putSessionRow).
 *
 * 2026-12-09: the live server wrote 89 GiB to disk in a day with its files no larger.
 * sessions.sqlite took 50 MiB of it in ten minutes: 2,087 row writes of a 27 KB payload each, most
 * of them a host's facts merged into a row they did not change (1,430 facts in those ten
 * minutes). The row's one writer is INSERT OR REPLACE, which deletes the row and inserts it again:
 * each such write took the payload's overflow pages and every index entry of the row with it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-row-unchanged-write'));

import { WALNUT_HOME } from '../../src/constants.js';
import { _resetSessionRowWriteStatsForTesting, closeDb, getDb, putSessionRow, sessionRowWriteStats } from '../../src/core/session-db.js';
import { _resetSessionTrackerForTesting, getSessionByClaudeId, loadChannelCursor } from '../../src/core/session-tracker.js';
import { applyHanded } from '../helpers/handed-rows.js';
import { bus, type BusEvent } from '../../src/core/event-bus.js';
import type { SessionRecord } from '../../src/core/types.js';

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  _resetSessionRowWriteStatsForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});
afterEach(() => { bus.unsubscribe('row-unchanged-test'); closeDb(); _resetSessionTrackerForTesting(); });

/** A record with a payload of about 27 KB, as the live rows have. */
const record = (sid: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  claudeSessionId: sid, taskId: '', project: 'demo', process_status: 'running', mode: 'default',
  startedAt: '2026-12-09T00:00:00.000Z', lastActiveAt: '2026-12-09T00:00:00.000Z', messageCount: 1,
  tools: Array.from({ length: 900 }, (_, i) => `mcp__server__tool_number_${i}`), ...extra,
} as SessionRecord);

/** A REPLACE gives the row a new rowid: the same rowid is a row no statement touched. */
const rowid = (sid: string) => (getDb()!.prepare('SELECT rowid AS r FROM sessions WHERE claude_session_id = ?').get(sid) as { r: number }).r;
const changes = () => (getDb()!.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
const inTx = <T>(fn: () => T): T => getDb()!.transaction(fn)();

describe('putSessionRow: the row as it is stored', () => {
  it('is not written again, and counts as the same, with none of its payload bytes', () => {
    inTx(() => putSessionRow(getDb()!, record('s1')));
    const first = rowid('s1');
    const c = changes();
    const before = sessionRowWriteStats();
    expect(before.writes).toBe(1);
    expect(before.payloadBytesWritten).toBeGreaterThan(20_000);

    for (let i = 0; i < 5; i++) inTx(() => putSessionRow(getDb()!, record('s1')));
    expect(rowid('s1')).toBe(first);
    expect(changes()).toBe(c);
    expect(sessionRowWriteStats()).toMatchObject({ writes: 1, rowsSame: 5, payloadBytesWritten: before.payloadBytesWritten });
  });

  it('a change of one column or of one payload field is written', () => {
    inTx(() => putSessionRow(getDb()!, record('s1')));
    const c = changes();
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 2 })));
    expect((getDb()!.prepare('SELECT message_count AS n FROM sessions WHERE claude_session_id = ?').get('s1') as { n: number }).n).toBe(2);
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 2, tools: ['Read'] } as Partial<SessionRecord>)));
    expect(JSON.parse((getDb()!.prepare('SELECT payload FROM sessions WHERE claude_session_id = ?').get('s1') as { payload: string }).payload).tools).toEqual(['Read']);
    expect(changes()).toBeGreaterThan(c);
    expect(sessionRowWriteStats()).toMatchObject({ writes: 3, rowsSame: 0 });
  });

  it('a value that became absent is a change', () => {
    inTx(() => putSessionRow(getDb()!, record('s1', { title: 'Named' })));
    inTx(() => putSessionRow(getDb()!, record('s1')));
    expect((getDb()!.prepare('SELECT title FROM sessions WHERE claude_session_id = ?').get('s1') as { title: string | null }).title).toBeNull();
  });

  it('two writes of one id in one transaction are judged against the row as it is then, not as it was read', () => {
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 1 })));
    inTx(() => {
      putSessionRow(getDb()!, record('s1', { messageCount: 2 }));
      // Back to what the transaction found: it must be written, or the row would stay at 2.
      putSessionRow(getDb()!, record('s1', { messageCount: 1 }));
    });
    expect((getDb()!.prepare('SELECT message_count AS n FROM sessions WHERE claude_session_id = ?').get('s1') as { n: number }).n).toBe(1);
    expect(sessionRowWriteStats()).toMatchObject({ writes: 3, rowsSame: 0 });
  });

  it('an insert of an id that is stored is still refused', () => {
    inTx(() => putSessionRow(getDb()!, record('s1')));
    expect(() => inTx(() => putSessionRow(getDb()!, record('s1'), {}, { insert: true }))).toThrow(/UNIQUE|constraint/i);
  });
});

describe('a host\'s facts that change nothing', () => {
  const HOST = 'devbox';
  const born = (sid: string): Record<string, unknown> => ({
    claudeSessionId: sid, taskId: '', project: 'p', process_status: 'running', mode: 'default', host: HOST, judge: 'host',
    startedAt: '2026-12-09T00:00:00.000Z', lastActiveAt: '2026-12-09T00:00:00.000Z', messageCount: 0, title: 'From host',
    statusRevision: 1, statusUpdatedAt: '2026-12-09T00:00:00.000Z',
    tools: Array.from({ length: 900 }, (_, i) => `mcp__server__tool_number_${i}`),
  });

  it('leave the row as it is: the channel still moves on, the fact still counts as applied, and no status event is made up', async () => {
    await applyHanded({ hostId: HOST, rows: [{ sid: 'h1', born: true, patch: born('h1'), seq: 1 }], renames: [], cursor: { logId: 'L1', seq: 1 } });
    await applyHanded({ hostId: HOST, rows: [{ sid: 'h1', patch: { messageCount: 4 }, seq: 2 }], renames: [], cursor: { logId: 'L1', seq: 2 } });
    const first = rowid('h1');
    const before = sessionRowWriteStats();
    const events: BusEvent[] = [];
    bus.subscribe('row-unchanged-test', (e) => { events.push(e); }, { global: true, interest: ['session:'] });

    // The facts a host sends again and again with the value the row already holds.
    for (let seq = 3; seq <= 12; seq++) {
      const r = await applyHanded({ hostId: HOST, rows: [{ sid: 'h1', patch: { messageCount: 4 }, seq }], renames: [], cursor: { logId: 'L1', seq } });
      expect(r.written).toEqual(['h1']);
    }
    expect(rowid('h1')).toBe(first);
    const after = sessionRowWriteStats();
    expect(after.writes).toBe(before.writes);
    expect(after.rowsSame).toBe(before.rowsSame + 10);
    expect(after.payloadBytesWritten).toBe(before.payloadBytesWritten);
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 12 });
    expect(events.filter((e) => /status/i.test(e.name))).toEqual([]);

    // A fact that does change the row is written and read back.
    await applyHanded({ hostId: HOST, rows: [{ sid: 'h1', patch: { messageCount: 5 }, seq: 13 }], renames: [], cursor: { logId: 'L1', seq: 13 } });
    expect(rowid('h1')).not.toBe(first);
    expect((await getSessionByClaudeId('h1'))?.messageCount).toBe(5);
    expect(sessionRowWriteStats().writes).toBe(before.writes + 1);
  });
});
