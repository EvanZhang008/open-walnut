/**
 * A write of a few small fields of a large session row writes a page or two, not the row
 * (session-payload-layout.ts, session-db.ts putSessionRow and PAYLOAD_LATE_INDEXES).
 *
 * 2026-12-17: sessions.sqlite took about 2.2 GB of the server's disk writes a day: about 31,000 row
 * writes of a 25 KB payload, 12 pages each in the write-ahead log alone. Most of them change one small
 * field (turnEnds, a summary, consumedOffset, a cost watermark). A payload whose byte length changed
 * moved the whole row to new pages, a change in its middle shifted every byte after it, and three
 * indexes on payload fields held every row (mostly NULL keys), so each payload write rewrote an
 * entry in each.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-row-hot-field-writes'));

import { WALNUT_HOME } from '../../src/constants.js';
import { _resetSessionRowWriteStatsForTesting, closeDb, getDb, putSessionRow, sessionRowWriteStats } from '../../src/core/session-db.js';
import {
  _resetSessionTrackerForTesting, getSessionByClaudeId, getSessionByLane, listChatLaneSessions, listPendingSessionStops, listSessionsByLane,
  listTaskCompleteStops, updateSessionRecord,
} from '../../src/core/session-tracker.js';
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js';
import { assignToTail, paddedPayload } from '../../src/core/session-payload-layout.js';
import { projectSession, sessionCopyHash } from '../../src/core/replication/kinds/sessions.js';
import type { SessionRecord } from '../../src/core/types.js';

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  _resetSessionRowWriteStatsForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});

/** A session whose payload is about 27 KB: a long tool list, as a session with many MCP servers has. */
const record = (sid: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  claudeSessionId: sid, taskId: '', project: 'demo', process_status: 'running', mode: 'default',
  startedAt: '2026-12-17T00:00:00.000Z', lastActiveAt: '2026-12-17T00:00:00.000Z', messageCount: 1,
  tools: Array.from({ length: 900 }, (_, i) => `mcp__server__tool_number_${i}`), ...extra,
} as SessionRecord);

const inTx = <T>(fn: () => T): T => getDb()!.transaction(fn)();
/** The frames in the store's WAL: none after `restart`, else those written since. */
const walFrames = (restart = false): number => {
  const r = getDb()!.prepare(`PRAGMA wal_checkpoint(${restart ? 'TRUNCATE' : 'PASSIVE'})`).get() as { busy: number; log: number };
  // A checkpoint another reader held back would leave old frames in the count.
  expect(r.busy).toBe(0);
  return Number(r.log);
};
const storedPayload = (sid: string): string =>
  (getDb()!.prepare('SELECT payload FROM sessions WHERE claude_session_id = ?').get(sid) as { payload: string }).payload;
const at = (n: number) => new Date(Date.parse('2026-12-17T00:00:00.000Z') + n * 1000).toISOString();

/** The hot fields of the n-th update: lengths that change from one update to the next, as they do. */
const hotUpdate = (n: number): Partial<SessionRecord> => {
  switch (n % 4) {
    case 0: return { turnEnds: { last: at(n), prev: at(n - 1) } };
    case 1: return { summary: `Summary ${n}: ${'did a thing. '.repeat(20 + ((n * 7) % 30))}` };
    case 2: return { consumedOffset: 1_000 + n * 9_137 };
    default: return { costWatermark: Math.round(n * 0.37 * 1000) / 1000, followupSaidV: n };
  }
};

describe('a write of a few small fields of a large session row', () => {
  it('writes a bounded number of pages, not the row, and every reader sees the newest values', async () => {
    inTx(() => putSessionRow(getDb()!, record('s1')));
    const rowBytes = Buffer.byteLength(storedPayload('s1'), 'utf8');
    expect(rowBytes).toBeGreaterThan(25_000);
    const pageSize = Number(getDb()!.pragma('page_size', { simple: true }));
    // One write first: a row written by the start has none of these fields yet.
    for (let n = 0; n < 4; n++) await updateSessionRecord('s1', hotUpdate(n));
    walFrames(true);
    const resizedBefore = sessionRowWriteStats().payloadResized;
    const columnsBefore = sessionRowWriteStats().columnsResized;

    const N = 40;
    for (let n = 4; n < 4 + N; n++) await updateSessionRecord('s1', hotUpdate(n));
    const frames = walFrames();

    // The payload's tail page, the row's leaf and the entry of the index on the time it was last
    // active: 3 pages a write. Before: 9 to 12, the row's 7 overflow pages every time its length changed.
    expect(frames).toBeGreaterThan(0);
    expect(frames).toBeLessThanOrEqual(N * 3);
    expect(frames * pageSize).toBeLessThan((N * rowBytes) / 2);
    // The payload kept its byte length: the row was rewritten in place each time.
    expect(sessionRowWriteStats().payloadResized).toBe(resizedBefore);
    expect(sessionRowWriteStats().columnsResized).toBe(columnsBefore);
    // A column before the payload that changes its length moves the row: counted, so the share shows in the log.
    await updateSessionRecord('s1', { activity: 'reading files' });
    expect(sessionRowWriteStats().columnsResized).toBe(columnsBefore + 1);

    // The newest value of each field, through the store, a plain JSON parse (an older build's
    // read) and SQLite's JSON functions.
    const last = Object.assign({}, ...Array.from({ length: 4 }, (_, i) => hotUpdate(4 + N - 4 + i))) as Partial<SessionRecord>;
    const rec = await getSessionByClaudeId('s1');
    expect(rec).toMatchObject(last);
    expect(rec!.tools).toHaveLength(900);
    expect(JSON.parse(storedPayload('s1'))).toMatchObject(last);
    const sql = getDb()!.prepare(`SELECT json_valid(payload) AS ok, json_extract(payload, '$.consumedOffset') AS offset, json_extract(payload, '$.summary') AS summary
      FROM sessions WHERE claude_session_id = ?`).get('s1');
    expect(sql).toEqual({ ok: 1, offset: last.consumedOffset, summary: last.summary });
  });

  it('a column that changes its size leaves the payload where it is (2026-12-22)', async () => {
    inTx(() => putSessionRow(getDb()!, record('s1')));
    await updateSessionRecord('s1', { activity: 'reading' });
    walFrames(true);
    const resizedBefore = sessionRowWriteStats().payloadResized;
    const N = 40;
    const columnsBefore = sessionRowWriteStats().columnsResized;
    for (let n = 0; n < N; n++) await updateSessionRecord('s1', { activity: `running ${'a test '.repeat(n % 9)}`, status_reason: n % 2 ? 'turn_completed' : 'turn' });
    expect(sessionRowWriteStats().columnsResized - columnsBefore).toBeGreaterThan(N / 2);
    expect(sessionRowWriteStats().payloadResized).toBe(resizedBefore);
    // The row's leaf, a page of the payload's end and the time index's entry. Before: 10, the whole payload.
    expect(walFrames()).toBeLessThanOrEqual(N * 3);
    const text = storedPayload('s1');
    expect(text.startsWith(' ')).toBe(true);
    expect(JSON.parse(text).tools).toHaveLength(900);
    expect(getDb()!.prepare(`SELECT json_valid(payload) AS ok, json_extract(payload, '$.tools[0]') AS tool FROM sessions`).get()).toEqual({ ok: 1, tool: 'mcp__server__tool_number_0' });
  });

  it('a row an older build wrote is read whole, padded on its next write, then written in place', async () => {
    const legacy = record('s1', { summary: 'old summary', consumedOffset: 5 } as Partial<SessionRecord>);
    inTx(() => putSessionRow(getDb()!, legacy));
    // An older build's text: JSON.stringify in the order the fields came, small ones first, no trailing spaces.
    // The value a write changes moves behind the tools: from then on it changes in the tail.
    const payload = { consumedOffset: 5, summary: 'old summary', tools: legacy.tools };
    getDb()!.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run(JSON.stringify(payload), 's1');
    expect(storedPayload('s1').indexOf('"tools"')).toBeGreaterThan(storedPayload('s1').indexOf('"consumedOffset"'));
    expect((await getSessionByClaudeId('s1'))).toMatchObject({ summary: 'old summary', consumedOffset: 5 });

    await updateSessionRecord('s1', { consumedOffset: 6 });
    const laidOut = storedPayload('s1');
    expect(laidOut.endsWith(' ')).toBe(true);
    expect(laidOut.indexOf('"tools"')).toBeLessThan(laidOut.indexOf('"consumedOffset"'));
    const resized = sessionRowWriteStats().payloadResized;
    for (let n = 7; n < 30; n++) await updateSessionRecord('s1', { consumedOffset: n * 1_111 });
    expect(sessionRowWriteStats().payloadResized).toBe(resized);
    expect(Buffer.byteLength(storedPayload('s1'))).toBe(Buffer.byteLength(laidOut));
    expect((await getSessionByClaudeId('s1'))!.consumedOffset).toBe(29 * 1_111);
  });

  it('a write that changes nothing is no write, whatever spaces the stored payload ends in', async () => {
    inTx(() => putSessionRow(getDb()!, record('s1', { summary: 'x' } as Partial<SessionRecord>)));
    const text = storedPayload('s1');
    expect(text.endsWith(' ')).toBe(true);
    const before = sessionRowWriteStats();
    for (const spaces of [0, 1, 3_000]) {
      getDb()!.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run(' '.repeat(spaces) + text.trim() + ' '.repeat(spaces), 's1');
      inTx(() => putSessionRow(getDb()!, record('s1', { summary: 'x' } as Partial<SessionRecord>)));
      expect(Buffer.byteLength(storedPayload('s1'))).toBe(Buffer.byteLength(text.trim()) + 2 * spaces);
    }
    expect(sessionRowWriteStats()).toMatchObject({ writes: before.writes, rowsSame: before.rowsSame + 3 });
  });

  it('leaves the copy hash of a row as it was: the padding and a value that moved change no other key', async () => {
    const hash = (r: SessionRecord | null) => sessionCopyHash(projectSession(r!));
    inTx(() => putSessionRow(getDb()!, record('s1', { summary: 'kept', consumedOffset: 5 } as Partial<SessionRecord>)));
    // An older build's text, its keys in an order of their own.
    const payload = { consumedOffset: 5, contextTokens: 10, summary: 'kept', tools: record('s1').tools };
    getDb()!.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run(JSON.stringify(payload), 's1');
    const before = hash(await getSessionByClaudeId('s1'));
    // A value the hash leaves out (volatile) changes: the row is padded and that key moves, the hash stays.
    await updateSessionRecord('s1', { contextTokens: 20 } as Partial<SessionRecord>);
    expect(storedPayload('s1').endsWith(' ')).toBe(true);
    const after = await getSessionByClaudeId('s1');
    expect(hash(after)).toBe(before);
    // Another server that stores the record it is sent decodes it with the same hash.
    const sent = JSON.parse(JSON.stringify(after)) as SessionRecord;
    getDb()!.prepare('DELETE FROM sessions WHERE claude_session_id = ?').run('s1');
    _resetSessionTrackerForTesting();
    inTx(() => putSessionRow(getDb()!, sent));
    expect(hash(await getSessionByClaudeId('s1'))).toBe(before);
  });
});

describe('the payload layout', () => {
  it('moves only the values a patch changes to the end of the record', () => {
    const rec: Record<string, unknown> = { a: 1, tools: ['x'], b: { v: 1 }, c: 'same' };
    assignToTail(rec, { a: 2, b: { v: 1 }, c: 'same', d: 4 });
    expect(Object.keys(rec)).toEqual(['tools', 'b', 'c', 'a', 'd']);
    expect(rec).toEqual({ a: 2, tools: ['x'], b: { v: 1 }, c: 'same', d: 4 });
  });

  it('keeps a stored length that fits', () => {
    const text = JSON.stringify({ big: 'b'.repeat(5_000), small: 1 });
    const size = Buffer.byteLength(text);
    // A small payload stays on its page whatever its size: no spaces.
    expect(paddedPayload('{"a":1}', { bytes: 100, lead: 0 })).toBe('{"a":1}');
    const padded = paddedPayload(text, null);
    expect(padded.trim()).toBe(text);
    const stored = { bytes: padded.length, lead: padded.indexOf('{') };
    expect(stored.lead).toBeGreaterThan(0);
    expect(padded.length).toBeGreaterThan(size + stored.lead);
    // Shorter or a little longer: the stored length. Far longer, or far shorter: a new length.
    expect(paddedPayload(text.replace('"small":1', '"small":12345'), stored)).toHaveLength(padded.length);
    expect(paddedPayload(text, { bytes: size + 200, lead: 0 })).toHaveLength(size + 200);
    // Almost no room left: fresh headroom now, not at the next byte.
    expect(paddedPayload(text, { bytes: size + 8, lead: 0 }).length).toBe(padded.length);
    expect(paddedPayload(text, { bytes: padded.length + 100_000, lead: 0 }).length).toBe(padded.length);
    // The columns before it 10 bytes longer: 10 spaces fewer in front, none taken at the end. Shorter: more.
    for (const shift of [10, -10]) {
      const moved = paddedPayload(text, stored, shift);
      expect(moved.indexOf('{')).toBe(stored.lead - shift);
      expect(moved).toHaveLength(padded.length - shift);
    }
    // More than the spaces in front hold: a new place with fresh ones.
    expect(paddedPayload(text, stored, stored.lead + 1).indexOf('{')).toBe(stored.lead);
  });
});

describe('the indexes on payload fields', () => {
  it('hold no row that lacks the field, so a payload write of such a row touches none of them', () => {
    inTx(() => putSessionRow(getDb()!, record('plain')));
    const indexes = getDb()!.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions' AND sql LIKE '%payload%'`).all() as Array<{ name: string; sql: string }>;
    expect(indexes.length).toBeGreaterThanOrEqual(3);
    for (const ix of indexes) {
      // Every index whose expression or condition reads the payload: its WHERE leaves the plain row out.
      const where = ix.sql.split(/\bWHERE\b/i)[1];
      expect(where, `${ix.name} holds every row`).toBeTruthy();
      const member = getDb()!.prepare(`SELECT coalesce((${where}), 0) AS m FROM sessions WHERE claude_session_id = 'plain'`).get() as { m: number };
      expect(Number(member.m), `${ix.name} holds a row without its field`).toBe(0);
    }
  });

  it('a store an older build left with only its wide indexes gets the narrow ones, and the wide ones go', async () => {
    inTx(() => putSessionRow(getDb()!, record('s1', { lane: 'chat:general:c1', stopRequest: { id: 'r', requestedAt: at(1), state: 'pending' } } as Partial<SessionRecord>)));
    inTx(() => putSessionRow(getDb()!, record('s2', { taskCompleteStop: { at: at(2), state: 'turn_end' } } as Partial<SessionRecord>)));
    inTx(() => putSessionRow(getDb()!, record('s3')));
    const old = ['sessions_payload_lane', 'sessions_payload_stop_request', 'sessions_payload_task_complete_stop'];
    const exprs = ["json_extract(payload, '$.lane')", "json_extract(payload, '$.stopRequest.state')", "json_extract(payload, '$.taskCompleteStop.state')"];
    // The file as an older build leaves it: its own indexes, none of this build's.
    for (const name of old) getDb()!.exec(`DROP INDEX IF EXISTS ${name}_set`);
    old.forEach((name, i) => getDb()!.exec(`CREATE INDEX IF NOT EXISTS ${name} ON sessions(${exprs[i]}) WHERE json_valid(payload)`));
    closeDb();
    _resetSessionTrackerForTesting();
    getDb();
    await buildLateIndexesNow();
    const names = (getDb()!.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions'`).pluck().all() as string[]);
    for (const name of old) expect(names).not.toContain(name);
    for (const name of old) expect(names).toContain(`${name}_set`);
    // The store's own queries of these fields find the same rows, each through a narrow index.
    const db = getDb()!;
    const seen: string[] = [];
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { seen.push(sql); return prepare(sql); }) as typeof db.prepare);
    expect((await listPendingSessionStops()).map((s) => s.claudeSessionId)).toEqual(['s1']);
    expect((await listTaskCompleteStops({ state: 'turn_end' })).map((s) => s.claudeSessionId)).toEqual(['s2']);
    expect((await getSessionByLane('chat:general:c1'))?.claudeSessionId).toBe('s1');
    expect((await listSessionsByLane('chat:general:c1')).map((s) => s.claudeSessionId)).toEqual(['s1']);
    expect((await listChatLaneSessions()).map((s) => s.claudeSessionId)).toEqual(['s1']);
    vi.restoreAllMocks();
    const reads = seen.filter((sql) => /^\s*SELECT/i.test(sql) && sql.includes('json_extract(payload'));
    expect(reads.length).toBeGreaterThanOrEqual(5);
    for (const sql of reads) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((p) => p.detail).join(' ');
      expect(plan, sql).toMatch(/USING INDEX sessions_payload_[a-z_]+_set\b/);
    }
  });
});
