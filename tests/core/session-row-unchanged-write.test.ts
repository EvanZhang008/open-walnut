/**
 * A session row stored as a write would leave it is not written again (session-db.ts putSessionRow).
 *
 * 2026-12-09: the live server wrote 89 GiB to disk in a day with its files no larger.
 * sessions.sqlite took 50 MiB of it in ten minutes: 2,087 row writes of a 27 KB payload each, most
 * of them a host's facts merged into a row they did not change (1,430 facts in those ten
 * minutes). The row's one writer is INSERT OR REPLACE, which deletes the row and inserts it again:
 * each such write took the payload's overflow pages and every index entry of the row with it.
 *
 * 2026-12-10: the writes that did change the row were still REPLACEs (16 pages each for a 24 KB
 * payload), and the host channel's position was one too (two pages, about 110 times a minute). A
 * stored row that differs is now changed where it is, in the columns that differ, and so is the
 * position.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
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

/** A REPLACE gives the row a new rowid: the same rowid is a row no statement deleted and inserted again. */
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
    // Where it is: the row is updated, never deleted and inserted again.
    expect(rowid('h1')).toBe(first);
    expect((await getSessionByClaudeId('h1'))?.messageCount).toBe(5);
    expect(sessionRowWriteStats().writes).toBe(before.writes + 1);
    expect(sessionRowWriteStats().rowsUpdated).toBe(before.rowsUpdated + 1);
  });

  it('the channel\'s position is changed where it is, a new log\'s too, and a host\'s first one is inserted', async () => {
    const position = (host: string) => getDb()!.prepare('SELECT rowid AS r, log_id, seq FROM session_channel_cursor WHERE host_id = ?').get(host) as { r: number; log_id: string; seq: number } | undefined;
    expect(position(HOST)).toBeUndefined();
    await applyHanded({ hostId: HOST, rows: [{ sid: 'h1', born: true, patch: born('h1'), seq: 1 }], renames: [], cursor: { logId: 'L1', seq: 1 } });
    const first = position(HOST)!;
    expect(first).toMatchObject({ log_id: 'L1', seq: 1 });
    for (let seq = 2; seq <= 8; seq++) await applyHanded({ hostId: HOST, rows: [{ sid: 'h1', patch: { messageCount: 0 }, seq }], renames: [], cursor: { logId: 'L1', seq } });
    expect(position(HOST)).toEqual({ r: first.r, log_id: 'L1', seq: 8 });
    await applyHanded({ hostId: HOST, rows: [], renames: [], cursor: { logId: 'L2', seq: 3 } });
    expect(position(HOST)).toEqual({ r: first.r, log_id: 'L2', seq: 3 });
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L2', seq: 3 });
    expect(getDb()!.prepare('SELECT count(*) AS n FROM session_channel_cursor').get()).toEqual({ n: 1 });
  });
});

describe('putSessionRow: a stored row that differs is changed where it is', () => {
  /** The columns the statements of this test named in their SET lists, in order. */
  const watchColumns = (...columns: string[]): (() => string[]) => {
    const db = getDb()!;
    db.exec('CREATE TEMP TABLE named_columns (col TEXT)');
    for (const c of columns) db.exec(`CREATE TEMP TRIGGER named_${c} AFTER UPDATE OF ${c} ON main.sessions BEGIN INSERT INTO named_columns VALUES ('${c}'); END`);
    return () => (db.prepare('SELECT col FROM named_columns ORDER BY rowid').all() as Array<{ col: string }>).map((r) => r.col);
  };
  /** The frames in the store's WAL: none after `restart`, else those written since. */
  const walFrames = (restart = false): number =>
    Number((getDb()!.prepare(`PRAGMA wal_checkpoint(${restart ? 'TRUNCATE' : 'PASSIVE'})`).get() as { log: number }).log);
  const at = (n: number) => new Date(Date.parse('2026-12-10T00:00:00.000Z') + n * 1000).toISOString();

  it('a column that changed is the only one written: the row keeps its place and its payload is not touched', () => {
    // 3 to 2 keeps its width (0 and 1 take no byte in a row): a column of another size moves the
    // payload's spaces with it (session-row-hot-field-write-bytes.test.ts).
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 3 })));
    const first = rowid('s1');
    const named = watchColumns('message_count', 'title', 'last_active_at', 'payload');
    const before = sessionRowWriteStats();
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 2 })));
    expect(named()).toEqual(['message_count']);
    expect(rowid('s1')).toBe(first);
    expect(sessionRowWriteStats()).toMatchObject({ writes: 2, rowsUpdated: 1, rowsSame: 0, payloadBytesWritten: before.payloadBytesWritten });
    // A payload field: the payload is the column written, and its bytes are counted.
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 2, tools: ['Read'] } as Partial<SessionRecord>)));
    expect(named()).toEqual(['message_count', 'payload']);
    expect(rowid('s1')).toBe(first);
    expect(sessionRowWriteStats().rowsUpdated).toBe(2);
    expect(sessionRowWriteStats().payloadBytesWritten).toBeGreaterThan(before.payloadBytesWritten);
    // A value that became absent, and one that came back.
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 2, tools: ['Read'], title: 'Named' } as Partial<SessionRecord>)));
    inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: 2, tools: ['Read'] } as Partial<SessionRecord>)));
    expect(named()).toEqual(['message_count', 'payload', 'title', 'title']);
    expect((getDb()!.prepare('SELECT title FROM sessions WHERE claude_session_id = ?').get('s1') as { title: string | null }).title).toBeNull();
  });

  it('a row not stored yet is inserted whole, and a write of another id never changes this one', () => {
    inTx(() => putSessionRow(getDb()!, record('s1', { title: 'One' })));
    inTx(() => putSessionRow(getDb()!, record('s2', { title: 'Two', messageCount: 7 })));
    inTx(() => putSessionRow(getDb()!, record('s2', { title: 'Two again', messageCount: 7 })));
    const rows = getDb()!.prepare('SELECT claude_session_id AS sid, title, message_count AS n FROM sessions ORDER BY claude_session_id').all();
    expect(rows).toEqual([{ sid: 's1', title: 'One', n: 1 }, { sid: 's2', title: 'Two again', n: 7 }]);
    expect(sessionRowWriteStats()).toMatchObject({ writes: 3, rowsUpdated: 1 });
  });

  it('a change of two columns of a row with a 27 KB payload writes a few pages, not the payload\'s', () => {
    inTx(() => putSessionRow(getDb()!, record('s1')));
    walFrames(true);
    for (let n = 1; n <= 20; n++) inTx(() => putSessionRow(getDb()!, record('s1', { messageCount: n + 1, lastActiveAt: at(n) })));
    // The table's page and the index on the time: a REPLACE took the payload's seven pages and every index with it.
    const written = walFrames();
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThanOrEqual(20 * 4);
    expect(sessionRowWriteStats().rowsUpdated).toBe(20);
  });

  it('a payload that keeps its length writes only the pages whose bytes changed', () => {
    const tools = (last: string) => [...Array.from({ length: 900 }, (_, i) => `mcp__server__tool_number_${i}`), last];
    inTx(() => putSessionRow(getDb()!, record('s1', { tools: tools('tail-00') } as Partial<SessionRecord>)));
    walFrames(true);
    for (let n = 1; n <= 20; n++) inTx(() => putSessionRow(getDb()!, record('s1', { tools: tools(`tail-${String(n).padStart(2, '0')}`) } as Partial<SessionRecord>)));
    // The payload's one changed page, the row's own, and the entries of the indexes on the payload's fields: a REPLACE took sixteen.
    const written = walFrames();
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThanOrEqual(20 * 5);
    expect(JSON.parse((getDb()!.prepare('SELECT payload FROM sessions WHERE claude_session_id = ?').get('s1') as { payload: string }).payload).tools.at(-1)).toBe('tail-20');
  });

  it('many different sets of changed columns are all written (the kept statements are bounded)', () => {
    inTx(() => putSessionRow(getDb()!, record('s1')));
    const fields: Array<Partial<SessionRecord>> = [];
    // 2^7 sets of seven columns: more than the statements kept.
    for (let mask = 1; mask < 128; mask++) {
      fields.push({
        ...(mask & 1 ? { title: `t${mask}` } : {}), ...(mask & 2 ? { messageCount: 100 + mask } : {}), ...(mask & 4 ? { lastActiveAt: at(mask) } : {}),
        ...(mask & 8 ? { cwd: `/w/${mask}` } : {}), ...(mask & 16 ? { model: `m${mask}` } : {}), ...(mask & 32 ? { description: `d${mask}` } : {}),
        ...(mask & 64 ? { project: `p${mask}` } : {}),
      });
    }
    let kept: Partial<SessionRecord> = {};
    const read = () => getDb()!.prepare('SELECT title, message_count AS n, cwd, model, description, project FROM sessions WHERE claude_session_id = ?').get('s1');
    for (const f of fields) {
      kept = { ...kept, ...f };
      inTx(() => putSessionRow(getDb()!, record('s1', kept)));
    }
    expect(read()).toEqual({ title: 't127', n: 227, cwd: '/w/127', model: 'm127', description: 'd127', project: 'p127' });
    // The same sets again, the first ones long out of the kept statements: each is prepared again and written.
    const before = sessionRowWriteStats().rowsUpdated;
    for (const f of fields) {
      kept = { ...kept, ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'number' ? v + 1000 : `${v}-again`])) };
      inTx(() => putSessionRow(getDb()!, record('s1', kept)));
    }
    expect(sessionRowWriteStats().rowsUpdated).toBe(before + fields.length);
    expect(read()).toEqual({ title: 't127-again', n: 1227, cwd: '/w/127-again', model: 'm127-again', description: 'd127-again', project: 'p127-again' });
  });

  it('the row\'s writer is the only place that replaces a session row, and the position\'s the only one that replaces its own', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts')) {
          const text = fs.readFileSync(p, 'utf8');
          for (const m of text.matchAll(/OR REPLACE INTO (sessions|session_channel_cursor)\b/g)) hits.push(`${p}: ${m[1]}`);
        }
      }
    };
    walk('src');
    // Each once, as the fallback for a row that is not stored: a new writer goes through putSessionRow or writeChannelCursor.
    expect(hits.sort()).toEqual(['src/core/session-db.ts: session_channel_cursor', 'src/core/session-db.ts: sessions']);
  });
});
