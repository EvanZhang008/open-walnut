/**
 * What an import of new responses costs the disk, and that a row's id (its time first since
 * 2026-12-22) still names one response once: whatever build stored it, whichever way it moved.
 *
 * 2026-12-22: usage.sqlite took 1.5 GB of writes a day. A response's id was a hash, so each of 45,000
 * new rows a day took a page of the id index for itself: 919 of the 1,496 pages in its live WAL.
 */
import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ResponseUsageStore, type UsageEvidence } from '../../../src/core/usage/response-store.js';
import { reconcileUsage } from '../../../src/providers/usage-reconcile-core.js';
import type { CanonicalUsageRecord } from '../../../src/providers/usage-scan-core.js';
import { UsageTracker } from '../../../src/core/usage/tracker.js';
import { walCost, walReset } from '../../helpers/wal-cost.js';

const roots: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => { closers.splice(0).forEach(c => c()); roots.splice(0).forEach(r => rmSync(r, { recursive: true, force: true })); });

async function store() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'usage-cost-')); roots.push(root);
  const file = path.join(root, 'usage.sqlite');
  const s = new ResponseUsageStore(file); closers.push(() => s.close());
  await s.rollup.backfill();
  return { s, file };
}
function record(id: string, over: Partial<CanonicalUsageRecord> = {}): CanonicalUsageRecord {
  return { responseId: id, sessionId: 'session-one', model: 'claude-opus-5-5', timestamp: '2026-10-13T12:00:00Z',
    input_tokens: 2, output_tokens: 100, cache_creation_input_tokens: 40, cache_read_input_tokens: 0,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 40 }, complete: true,
    speed: 'standard', inference_geo: '', service_tier: 'standard', pricing_context_complete: true, ...over };
}
function evidence(canonical: CanonicalUsageRecord[]): UsageEvidence {
  return { canonical: { records: canonical, diagnostics: {} as UsageEvidence['canonical']['diagnostics'], costStates: [] },
    upstream: { records: [], diagnostics: [], coverage: {} as UsageEvidence['upstream']['coverage'] },
    reconciliation: reconcileUsage(canonical, []), until: '2026-10-14T00:00:00Z' };
}
const digest = (host: string, r: CanonicalUsageRecord) => crypto.createHash('sha256').update(`${host}\0${r.model}\0${r.responseId}`).digest('hex');
const rows = (s: ResponseUsageStore) => s.database.prepare('SELECT id, response_id r, session_id s, date d FROM response_usage ORDER BY rowid').all() as { id: string; r: string; s: string; d: string }[];
const counted = (s: ResponseUsageStore) => (s.database.prepare("SELECT COALESCE(SUM(calls), 0) n FROM usage_rollup WHERE engine='claude'").get() as { n: number }).n;
/** Rows as the builds before 2026-12-22 stored them: the digest is the id. */
const asOlderBuild = (s: ResponseUsageStore, host: string, records: CanonicalUsageRecord[]) => {
  const put = s.database.prepare('UPDATE response_usage SET id=? WHERE response_id=?');
  for (const r of records) put.run(digest(host, r), r.responseId);
};

describe('usage import: what new responses cost', () => {
  it('new rows share the id index\'s pages, whatever the older rows\' ids are', async () => {
    const { s, file } = await store();
    const old = s.database.prepare(`INSERT INTO response_usage (id, host, response_id, timestamp, date, source, model, session_id, verification, pricing_version)
      VALUES (?, 'local', ?, '2026-10-01T00:00:00.000Z', '2026-10-01', 'session', 'claude-opus-5-5', ?, 'verified', 'v')`);
    for (let i = 0; i < 60_000; i += 3_000) s.database.transaction(() => {
      for (let k = i; k < i + 3_000; k++) old.run(crypto.randomBytes(32).toString('hex'), `old-${k}`, `old-session-${k % 300}`);
    })();
    s.finishHost('local', '2026-10-13T11:00:00.000Z', []);
    walReset(s.database);
    const start = Date.parse('2026-10-13T12:00:00Z');
    const fresh = Array.from({ length: 500 }, (_, i) => record(crypto.randomBytes(13).toString('hex'), { sessionId: `session-${i % 20}`, timestamp: new Date(start + i * 2_000).toISOString() }));
    await s.importHost('local', evidence(fresh), []);
    // A row is about 300 bytes; keyed by a digest it took over 20,000.
    expect(walCost(s.database).bytes / fresh.length).toBeLessThan(6_000);
    expect(counted(s)).toBe(500);

    // The same evidence with one more reply: its row, and its pair's one sum in place.
    const sums = () => s.database.prepare("SELECT rowid, session_id, calls FROM usage_rollup WHERE engine='claude' ORDER BY rowid").all() as { rowid: number; session_id: string; calls: number }[];
    const before = sums();
    await s.importHost('local', evidence([...fresh, record('one-more', { sessionId: 'session-3', timestamp: new Date(start + 2_000_000).toISOString() })]), []);
    expect(sums()).toEqual(before.map(r => (r.session_id === 'session-3' ? { ...r, calls: r.calls + 1 } : r)));

    const t = new UsageTracker(file); closers.push(() => t.close());
    const turns = Array.from({ length: 5 }, () => t.record({ source: 'session', model: 'claude-opus-5-5' }).id);
    expect(turns.map(id => parseInt(id.replace('-', '').slice(0, 12), 16)).every(ms => Math.abs(ms - Date.now()) < 60_000)).toBe(true);
  });

  it('a sum whose model is gone from its pair goes, and the others keep their rows', async () => {
    const { s } = await store();
    await s.importHost('local', evidence([record('a'), record('b', { model: 'claude-haiku-4-5' })]), []);
    expect(counted(s)).toBe(2);
    s.database.prepare("DELETE FROM response_usage WHERE response_id='b'").run();
    await s.rollup.refreshPairs([{ sessionId: 'session-one', date: rows(s)[0]!.d }]);
    expect(s.database.prepare("SELECT model, calls FROM usage_rollup WHERE engine='claude'").all()).toEqual([{ model: 'claude-opus-5-5', calls: 1 }]);
  });
});

describe('usage import: one response is one row', () => {
  const moves: Array<[string, Partial<CanonicalUsageRecord>]> = [
    ['the same again', {}],
    ['in another session', { sessionId: 'session-two' }],
    ['an earlier copy of it turned up, on another day', { timestamp: '2026-10-11T12:00:00Z' }],
    ['its first copy went, and a later one in another session is left', { sessionId: 'session-two', timestamp: '2026-10-13T12:30:00Z' }],
    ['its first copy went, and one of another day after the last pass is left', { sessionId: 'session-two', timestamp: '2026-10-15T09:00:00Z' }],
    ['an earlier copy of it turned up, in another session on another day', { sessionId: 'session-two', timestamp: '2026-10-09T03:00:00Z' }],
  ];
  for (const build of ['this build', 'an older build'] as const) for (const pass of ['no pass finished yet', 'a pass finished since'] as const) {
    it.each(moves)(`stored by ${build}, ${pass}: %s`, async (_name, over) => {
      const { s } = await store();
      const first = [record('reply-1'), record('reply-2', { timestamp: '2026-10-13T12:00:05Z' })];
      await s.importHost('local', evidence(first), []);
      if (build === 'an older build') asOlderBuild(s, 'local', first);
      if (pass === 'a pass finished since') s.finishHost('local', '2026-10-13T13:00:00.000Z', []);
      const stored = rows(s);
      const moved = record('reply-1', over);
      await s.importHost('local', evidence([moved, first[1]!]), []);
      expect(rows(s).map(r => r.id)).toEqual(stored.map(r => r.id));
      expect(rows(s)[0]).toMatchObject({ r: 'reply-1', s: moved.sessionId });
      expect(counted(s)).toBe(2);
    });
  }

  it('a response an import names twice is one row', async () => {
    const { s } = await store();
    await s.importHost('local', evidence([record('reply-1'), record('reply-1', { sessionId: 'session-two', timestamp: '2026-10-14T12:00:00Z' })]), []);
    expect(rows(s)).toHaveLength(1);
    expect(counted(s)).toBe(1);
  });

  it('two hosts\' rows of one response id stay two rows', async () => {
    const { s } = await store();
    await s.importHost('one', evidence([record('reply-1')]), []);
    await s.importHost('two', evidence([record('reply-1', { sessionId: 'session-two' })]), []);
    expect(rows(s)).toHaveLength(2);
  });
});
