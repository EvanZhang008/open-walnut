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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-row-hot-field-writes'));

import { WALNUT_HOME } from '../../src/constants.js';
import { _resetSessionRowWriteStatsForTesting, closeDb, getDb, putSessionRow, sessionRowWriteStats } from '../../src/core/session-db.js';
import { _resetSessionTrackerForTesting, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js';
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js';
import { paddedPayload, payloadText } from '../../src/core/session-payload-layout.js';
import type { SessionRecord } from '../../src/core/types.js';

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

  it('a row an older build wrote is read whole, laid out on its next write, then written in place', async () => {
    const legacy = record('s1', { summary: 'old summary', consumedOffset: 5 } as Partial<SessionRecord>);
    inTx(() => putSessionRow(getDb()!, legacy));
    // An older build's text: JSON.stringify in the order the fields came, small ones first, no trailing spaces.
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
      getDb()!.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run(text.trimEnd() + ' '.repeat(spaces), 's1');
      inTx(() => putSessionRow(getDb()!, record('s1', { summary: 'x' } as Partial<SessionRecord>)));
      expect(Buffer.byteLength(storedPayload('s1'))).toBe(Buffer.byteLength(text.trimEnd()) + spaces);
    }
    expect(sessionRowWriteStats()).toMatchObject({ writes: before.writes, rowsSame: before.rowsSame + 3 });
  });
});

describe('the payload layout', () => {
  it('is the same JSON, largest values first, and keeps a stored length that fits', () => {
    const p = { small: 1, big: 'b'.repeat(5_000), mid: ['m'.repeat(300)], gone: undefined };
    const text = payloadText(p);
    expect(JSON.parse(text)).toEqual({ small: 1, big: p.big, mid: p.mid });
    expect(Object.keys(JSON.parse(text))).toEqual(['big', 'mid', 'small']);
    expect(payloadText({ b: 1, a: 2 })).toBe(payloadText({ a: 2, b: 1 }));
    // A small payload stays on its page whatever its size: no spaces.
    expect(paddedPayload('{"a":1}', 100)).toBe('{"a":1}');
    const padded = paddedPayload(text, null);
    expect(padded.trimEnd()).toBe(text);
    expect(padded.length).toBeGreaterThan(text.length);
    // Shorter or a little longer: the stored length. Far longer, or far shorter: a new length.
    expect(paddedPayload(text.replace('"small":1', '"small":12345'), padded.length)).toHaveLength(padded.length);
    expect(paddedPayload(text + ' '.repeat(0), padded.length + 10)).toHaveLength(padded.length + 10);
    expect(paddedPayload(text, padded.length + 100_000).length).toBeLessThan(padded.length + 100_000);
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

  it('the wide indexes an older build made are dropped once the narrow ones are built', async () => {
    inTx(() => putSessionRow(getDb()!, record('s1', { lane: 'chat:general:c1', stopRequest: { id: 'r', requestedAt: at(1), state: 'pending' } } as Partial<SessionRecord>)));
    inTx(() => putSessionRow(getDb()!, record('s2')));
    const old = ['sessions_payload_lane', 'sessions_payload_stop_request', 'sessions_payload_task_complete_stop'];
    const exprs = ["json_extract(payload, '$.lane')", "json_extract(payload, '$.stopRequest.state')", "json_extract(payload, '$.taskCompleteStop.state')"];
    old.forEach((name, i) => getDb()!.exec(`CREATE INDEX IF NOT EXISTS ${name} ON sessions(${exprs[i]}) WHERE json_valid(payload)`));
    closeDb();
    _resetSessionTrackerForTesting();
    getDb();
    await buildLateIndexesNow();
    const names = (getDb()!.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions'`).pluck().all() as string[]);
    for (const name of old) expect(names).not.toContain(name);
    for (const name of old) expect(names).toContain(`${name}_set`);
    // Each shape the store's queries of these fields take (session-tracker.ts): a literal, a bound value, a range.
    const shapes: Array<[string, unknown[], string]> = [
      [`json_valid(payload) AND ${exprs[1]} = 'pending'`, [], 'stop_request'],
      [`payload IS NOT NULL AND json_valid(payload) AND ${exprs[2]} = ?`, ['turn_end'], 'task_complete_stop'],
      [`payload IS NOT NULL AND payload != '' AND json_valid(payload) AND ${exprs[0]} = ? AND (archived IS NULL OR archived = 0)`, ['chat:general:c1'], 'lane'],
      [`payload IS NOT NULL AND payload != '' AND json_valid(payload) AND ${exprs[0]} >= 'CHAT:' AND ${exprs[0]} < 'chat;' AND ${exprs[0]} LIKE 'chat:%'`, [], 'lane'],
    ];
    for (const [where, args, name] of shapes) {
      const plan = getDb()!.prepare(`EXPLAIN QUERY PLAN SELECT claude_session_id FROM sessions WHERE ${where}`).all(...args) as Array<{ detail: string }>;
      expect(plan.map((p) => p.detail).join(' '), where).toMatch(new RegExp(`USING INDEX sessions_payload_${name}_set`));
    }
    expect(getDb()!.prepare(`SELECT claude_session_id FROM sessions WHERE json_valid(payload) AND ${exprs[0]} = ?`).pluck().all('chat:general:c1')).toEqual(['s1']);
  });
});
