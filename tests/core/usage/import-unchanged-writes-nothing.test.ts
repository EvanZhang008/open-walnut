/**
 * An import of responses already stored with the same values writes nothing (response-store.ts importHost).
 *
 * 2026-12-09: the live server wrote 89 GiB to disk in a day with its files no larger. usage.sqlite
 * took 34 MiB of it in ten minutes: every half hour an import reads again from two hours before the
 * last one ended, and each response it found was written again as it stood, its (session, day) sums
 * deleted and inserted again after it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Database from '../../../src/lib/sqlite.js';
import { ResponseUsageStore, type UsageEvidence } from '../../../src/core/usage/response-store.js';
import { reconcileUsage, type ProxyUsageRecord } from '../../../src/providers/usage-reconcile-core.js';
import type { CanonicalUsageRecord } from '../../../src/providers/usage-scan-core.js';

const roots: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => { closers.splice(0).forEach(c => c()); roots.splice(0).forEach(r => rmSync(r, { recursive: true, force: true })); });

/** A store with its sums built, and a second connection that sees whether the file changed. */
async function store() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'usage-unchanged-')); roots.push(root);
  const file = path.join(root, 'usage.sqlite');
  const s = new ResponseUsageStore(file); closers.push(() => s.close());
  await s.rollup.backfill();
  const other = new Database(file, { readonly: true }); closers.push(() => other.close());
  // PRAGMA data_version moves on a connection when ANOTHER connection commits a change to the file.
  const version = () => Number(other.pragma('data_version', { simple: true }));
  const changes = () => (s.database.prepare('SELECT total_changes() n').get() as { n: number }).n;
  return { s, version, changes };
}
function record(id: string, over: Partial<CanonicalUsageRecord> = {}): CanonicalUsageRecord {
  return { responseId: id, sessionId: 'session-one', model: 'claude-opus-5-5', timestamp: '2026-10-13T12:00:00Z',
    input_tokens: 2, output_tokens: 1711, cache_creation_input_tokens: 460039, cache_read_input_tokens: 0,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 460039 }, complete: true,
    speed: 'standard', inference_geo: '', service_tier: 'standard', pricing_context_complete: true, ...over };
}
function evidence(canonical: CanonicalUsageRecord[], match = true): UsageEvidence {
  const upstream: ProxyUsageRecord[] = match ? canonical.map(r => ({ ...r, source: 'proxy', requestId: r.responseId,
    model: r.model, requestedModel: r.model, responseModel: r.model, forwardedModel: `global.anthropic.${r.model}`,
    startedMs: Date.parse(r.timestamp) - 1000, finishedMs: Date.parse(r.timestamp), usagePresent: true,
    fileIndex: 0, lineNumber: 1 })) : [];
  return { canonical: { records: canonical, diagnostics: {} as UsageEvidence['canonical']['diagnostics'], costStates: [] },
    upstream: { records: upstream, diagnostics: [], coverage: {} as UsageEvidence['upstream']['coverage'] },
    reconciliation: reconcileUsage(canonical, upstream), until: '2026-10-14T00:00:00Z' };
}
const owners = [{ sessionId: 'session-one', title: 'Review the change', taskId: 'task-one', project: 'Example' }];
const sums = (s: ResponseUsageStore) => s.database.prepare("SELECT rowid, calls, output FROM usage_rollup WHERE engine='claude' ORDER BY rowid").all() as { rowid: number; calls: number; output: number }[];

describe('usage import: rows already stored', () => {
  it('the same evidence again changes no page of the file, and answers the same counts', async () => {
    const { s, version, changes } = await store();
    const three = [record('reply-1'), record('reply-2', { output_tokens: 5 }), record('reply-3', { input_tokens: null, complete: false })];
    const first = await s.importHost('local', evidence(three), owners);
    const built = sums(s);
    expect(built.reduce((n, r) => n + r.calls, 0)).toBe(3);
    const v = version(), c = changes();

    const again = await s.importHost('local', evidence(three), owners);
    expect(again).toEqual(first);
    expect(version()).toBe(v);
    expect(changes()).toBe(c);
    // The sums are the rows they were: not deleted and inserted again.
    expect(sums(s)).toEqual(built);
  });

  it('a changed token count writes its row and builds its pair again; the rows beside it stay', async () => {
    const { s, version, changes } = await store();
    await s.importHost('local', evidence([record('reply-1'), record('reply-2', { sessionId: 'session-two' })]),
      [...owners, { sessionId: 'session-two', title: 'Another', taskId: 'task-two', project: 'Example' }]);
    const v = version(), c = changes();
    const other = () => s.database.prepare("SELECT rowid FROM usage_rollup WHERE session_id='session-two'").all();
    const untouched = other();

    await s.importHost('local', evidence([record('reply-1', { output_tokens: 2000 }), record('reply-2', { sessionId: 'session-two' })]),
      [...owners, { sessionId: 'session-two', title: 'Another', taskId: 'task-two', project: 'Example' }]);
    expect(version()).not.toBe(v);
    expect(changes()).toBeGreaterThan(c);
    expect(s.database.prepare("SELECT output_tokens n FROM response_usage WHERE response_id='reply-1'").get()).toEqual({ n: 2000 });
    expect(s.database.prepare("SELECT SUM(output) n FROM usage_rollup WHERE session_id='session-one'").get()).toEqual({ n: 2000 });
    // The pair nothing changed in keeps its rows.
    expect(other()).toEqual(untouched);
  });

  it('a row priced under another pricing version is written again', async () => {
    const { s, changes } = await store();
    await s.importHost('local', evidence([record('reply-1')]), owners);
    s.database.prepare("UPDATE response_usage SET pricing_version='older'").run();
    const c = changes();
    await s.importHost('local', evidence([record('reply-1')]), owners);
    expect(changes()).toBeGreaterThan(c);
    expect(s.database.prepare('SELECT pricing_version v FROM response_usage').get()).not.toEqual({ v: 'older' });
  });

  it('a new owner or a null that became a value is a change', async () => {
    const { s } = await store();
    await s.importHost('local', evidence([record('reply-1')]), []);
    expect(s.database.prepare('SELECT task_id t, title FROM response_usage').get()).toEqual({ t: null, title: null });
    await s.importHost('local', evidence([record('reply-1')]), owners);
    expect(s.database.prepare('SELECT task_id t, title FROM response_usage').get()).toEqual({ t: 'task-one', title: 'Review the change' });
    expect(s.database.prepare("SELECT task_id t FROM usage_rollup WHERE session_id='session-one'").get()).toEqual({ t: 'task-one' });
  });

  it('a response that moved to another day leaves no sums on its old day', async () => {
    const { s } = await store();
    await s.importHost('local', evidence([record('reply-1')]), owners);
    await s.importHost('local', evidence([record('reply-1', { timestamp: '2026-10-11T12:00:00Z' })]), owners);
    const days = s.database.prepare("SELECT DISTINCT date FROM usage_rollup WHERE engine='claude'").all() as { date: string }[];
    expect(days).toEqual([s.database.prepare("SELECT date FROM response_usage WHERE response_id='reply-1'").get()]);
  });
  it('an import cut off before its sums were built is put right by the next import of the same rows', async () => {
    // A deploy or a crash between the rows' commit and the sums: the next import finds every row
    // stored already and writes none, so the pairs are kept as owed with the rows that changed them.
    const { s } = await store();
    const two = [record('reply-1'), record('reply-2', { output_tokens: 5 })];
    const refresh = s.rollup.refreshPairs.bind(s.rollup);
    s.rollup.refreshPairs = async () => { throw new Error('stopped'); };
    await expect(s.importHost('local', evidence(two), owners)).rejects.toThrow('stopped');
    expect(sums(s)).toEqual([]);
    s.rollup.refreshPairs = refresh;
    await s.importHost('local', evidence(two), owners);
    expect(sums(s).reduce((n, r) => n + r.calls, 0)).toBe(2);
    expect((s.database.prepare('SELECT COUNT(*) n FROM usage_pairs_owed').get() as { n: number }).n).toBe(0);
  });

  it('a pair another import came to owe while this one built its sums stays owed', async () => {
    const { s } = await store();
    await s.importHost('local', evidence([record('reply-1')]), owners);
    const refresh = s.rollup.refreshPairs.bind(s.rollup);
    s.rollup.refreshPairs = async (pairs) => {
      const later = await refresh(pairs);
      // Another host's import commits a row of the same pair after these sums were read.
      s.database.prepare("INSERT INTO usage_pairs_owed (session_id, date) VALUES ('session-one', ?)").run([...pairs][0]!.date);
      return later;
    };
    await s.importHost('local', evidence([record('reply-1', { output_tokens: 9 })]), owners);
    s.rollup.refreshPairs = refresh;
    expect((s.database.prepare('SELECT COUNT(*) n FROM usage_pairs_owed').get() as { n: number }).n).toBe(1);
    await s.importHost('local', evidence([record('reply-1', { output_tokens: 9 })]), owners);
    expect((s.database.prepare('SELECT COUNT(*) n FROM usage_pairs_owed').get() as { n: number }).n).toBe(0);
  });

  it('a pair is owed once a batch of rows, so one paid between two batches is owed again by the later one', async () => {
    const { s } = await store();
    const many = Array.from({ length: 250 }, (_, i) => record(`reply-${i}`));
    s.rollup.refreshPairs = async () => { throw new Error('stopped'); };
    await expect(s.importHost('local', evidence(many), owners)).rejects.toThrow('stopped');
    // Three batches of a hundred rows, all of one pair.
    expect(s.database.prepare('SELECT COUNT(*) n FROM usage_pairs_owed').get()).toEqual({ n: 3 });
  });

  it('a file from a build without the owed table has the sums of its last days built once, at the next import', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'usage-unchanged-')); roots.push(root);
    const file = path.join(root, 'usage.sqlite');
    const now = new Date().toISOString();
    const old = new ResponseUsageStore(file);
    await old.rollup.backfill();
    await old.importHost('local', evidence([record('reply-new', { timestamp: now }), record('reply-old', { sessionId: 'session-two' })]), owners);
    // As the build before left it after an import cut off: the rows stored, their sums not built, no owed table.
    old.database.exec('DELETE FROM usage_rollup; DROP TABLE usage_pairs_owed');
    old.close();

    const s = new ResponseUsageStore(file); closers.push(() => s.close());
    const owed = s.database.prepare('SELECT session_id s FROM usage_pairs_owed').all();
    expect(owed).toEqual([{ s: 'session-one' }]);
    await s.importHost('local', evidence([record('reply-new', { timestamp: now })]), owners);
    expect(sums(s).reduce((n, r) => n + r.calls, 0)).toBe(1);
    expect(s.database.prepare('SELECT COUNT(*) n FROM usage_pairs_owed').get()).toEqual({ n: 0 });
    // Opened again: nothing owed a second time.
    s.close(); closers.pop();
    const third = new ResponseUsageStore(file); closers.push(() => third.close());
    expect(third.database.prepare('SELECT COUNT(*) n FROM usage_pairs_owed').get()).toEqual({ n: 0 });
  });
});
