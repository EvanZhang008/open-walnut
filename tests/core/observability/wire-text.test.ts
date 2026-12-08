import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_LABELS, SQL_CALLER_EVERY, WIRE_TEXT_WINDOW_MS, _resetWireTextForTesting, noteSqliteRows, sqliteCallersTop, noteWireText, rowTextChars, wireTextTop, wireTextTotals } from '../../../src/core/observability/wire-text.js';
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../../src/core/blocking-calls.js';
import Database from '../../../src/lib/sqlite.js';
import os from 'node:os';

const MB = 1048576;

describe('wire text meter', () => {
  afterEach(() => _resetWireTextForTesting());

  it('names the wires and labels that moved the most text, biggest first', () => {
    const t = 1_800_000_000_000;
    noteWireText('daemon-in', 'clouddev reply:history.readyView', 3 * MB, t);
    noteWireText('daemon-in', 'clouddev reply:history.readyView', 2 * MB, t + 1000);
    noteWireText('http-out', 'GET /api/tasks', 1 * MB, t + 2000);
    noteWireText('daemon-out', 'clouddev replica.put', 0.5 * MB, t + 3000);
    const top = wireTextTop(10, t + 4000);
    expect(top[0]).toEqual({ wire: 'daemon-in', label: 'clouddev reply:history.readyView', n: 2, mb: 5 });
    expect(top.map((r) => r.wire)).toEqual(['daemon-in', 'http-out', 'daemon-out']);
    expect(wireTextTotals(t + 4000)).toEqual({ 'daemon-in': 5, 'http-out': 1, 'daemon-out': 0.5 });
  });

  it('forgets what is older than the window', () => {
    const t = 1_800_000_000_000;
    noteWireText('daemon-in', 'old', MB, t);
    noteWireText('daemon-in', 'new', MB, t + WIRE_TEXT_WINDOW_MS + 120_000);
    expect(wireTextTop(10, t + WIRE_TEXT_WINDOW_MS + 120_000).map((r) => r.label)).toEqual(['new']);
  });

  it('keeps a bucket to MAX_LABELS labels and counts the rest under other', () => {
    const t = 1_800_000_000_000;
    for (let i = 0; i < MAX_LABELS + 50; i++) noteWireText('http-out', `GET /r${i}`, 10, t);
    const top = wireTextTop(MAX_LABELS + 10, t);
    expect(top).toHaveLength(MAX_LABELS + 1);
    expect(top.find((r) => r.label === 'other')?.n).toBe(50);
  });

  it('counts the string and blob columns of the rows a read hands back, sampled on big reads', () => {
    expect(rowTextChars([{ a: 'xx', b: 3, c: null, d: new Uint8Array(5) }])).toBe(7);
    const rows = Array.from({ length: 1000 }, () => ({ body: 'y'.repeat(100), n: 1 }));
    expect(rowTextChars(rows)).toBe(100_000);
    const t = 1_800_000_000_000;
    noteSqliteRows('SELECT   body\n FROM t', '/x/y/sessions.sqlite', rows, t);
    expect(wireTextTop(5, t)[0]).toMatchObject({ wire: 'sqlite', label: 'sessions.sqlite SELECT body FROM t', n: 1 });
  });

  it('a real SQLite read through lib/sqlite.ts reaches the meter', () => {
    installBlockingCallTiming();
    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-text-'));
      const db = new Database(path.join(dir, 'm.sqlite'));
      db.exec('CREATE TABLE t (body TEXT)');
      const ins = db.prepare('INSERT INTO t (body) VALUES (?)');
      for (let i = 0; i < 50; i++) ins.run('z'.repeat(200));
      db.prepare('SELECT body FROM t').all();
      db.prepare('SELECT body FROM t LIMIT 1').get();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
      const top = wireTextTop(10).filter((r) => r.wire === 'sqlite');
      expect(top.map((r) => r.label)).toEqual(['m.sqlite SELECT body FROM t', 'm.sqlite SELECT body FROM t LIMIT 1']);
    } finally {
      _resetBlockingCallsForTesting();
    }
  });

  // Guard: every place this server parses a daemon or channel frame, or sends one, notes its text.
  // A new JSON.parse of a link frame without a meter is a source of big strings nobody can see.
  it('every link frame parse and send in the server notes the wire meter', () => {
    const root = path.resolve(__dirname, '../../../src');
    const dc = fs.readFileSync(path.join(root, 'providers/daemon-connection.ts'), 'utf8');
    const parses = dc.split('\n').filter((l) => /JSON\.parse\((raw|typeof data)/.test(l)).length;
    expect(parses).toBe(2);
    expect((dc.match(/noteWireText\('daemon-in'/g) ?? []).length).toBe(parses);
    expect((dc.match(/noteWireText\('daemon-out'/g) ?? []).length).toBeGreaterThanOrEqual(3);
    const ls = fs.readFileSync(path.join(root, 'core/session-channel/leader-side.ts'), 'utf8');
    expect(ls).toContain("noteWireText('channel-in'");
    const rl = fs.readFileSync(path.join(root, 'web/middleware/request-logger.ts'), 'utf8');
    expect(rl).toContain("noteWireText('http-out'");
  });

  it('names the caller behind a one-line session lookup, not the lookup itself', () => {
    installBlockingCallTiming();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-thin-'));
    const db = new Database(path.join(dir, 'c.sqlite'));
    try {
      db.exec("CREATE TABLE t (id TEXT, body TEXT)");
      db.prepare('INSERT INTO t VALUES (?, ?)').run('a', 'y'.repeat(10_000));
      const stmt = db.prepare('SELECT body FROM t WHERE id = ? AND 1 = 1');
      // Named as the session lookups are: a caller's frames come after them.
      // Not a tail call (the engine drops a frame that returns a call): the lookups decode the row.
      function getSessionsForTaskSync(): unknown { const row = stmt.get('a'); return row ? { row } : null; }
      function statusPassWantsTasks(): void { getSessionsForTaskSync(); }
      statusPassWantsTasks();
      const row = sqliteCallersTop(10).find((r) => r.label.includes('AND 1 = 1'));
      expect(row?.caller, row?.caller).toMatch(/^getSessionsForTaskSync:statusPassWantsTasks/);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
      _resetBlockingCallsForTesting();
    }
  });

  it('names who read the SQLite text, through a real statement: the first read for itself, one in SQL_CALLER_EVERY after it for that many', () => {
    installBlockingCallTiming();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-callers-'));
    const db = new Database(path.join(dir, 'c.sqlite'));
    try {
      db.exec("CREATE TABLE t (id TEXT, body TEXT)");
      db.prepare('INSERT INTO t VALUES (?, ?)').run('a', 'x'.repeat(10_000));
      const stmt = db.prepare('SELECT body FROM t WHERE id = ?');
      function boardWantsBodies(): void { for (let i = 0; i < 2 * SQL_CALLER_EVERY; i++) stmt.get('a'); }
      function oneQuietRead(): void { stmt.all('a'); }
      boardWantsBodies();
      oneQuietRead();
      const top = sqliteCallersTop(5);
      const board = top.find((r) => r.caller.startsWith('boardWantsBodies'));
      // Reads 1, 17: the first for itself, the second for the 16 after it; read 32 is not sampled yet.
      expect(board?.n).toBe(1 + SQL_CALLER_EVERY);
      // A statement run once counts once, not SQL_CALLER_EVERY times.
      const once = db.prepare('SELECT id, body FROM t');
      function bootReadsAll(): void { once.all(); }
      bootReadsAll();
      expect(sqliteCallersTop(10).find((r) => r.caller.startsWith('bootReadsAll'))?.n).toBe(1);
      expect(board?.label).toContain('SELECT body FROM t');
      expect(top[0]!.caller.startsWith('boardWantsBodies')).toBe(true);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
      _resetBlockingCallsForTesting();
    }
  });
});
