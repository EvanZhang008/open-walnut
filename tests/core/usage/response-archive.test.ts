/**
 * Old days of response_usage move to usage-archive.sqlite, and no number changes: not on the overview, not in the
 * per-day sums, not after the sums are rebuilt, an old transcript is read again, or a file is lost.
 * Each case compares with a twin store that got the same imports and never archived.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ResponseUsageStore, type UsageEvidence } from '../../../src/core/usage/response-store.js';
import { archiveOldResponses, type ArchiveRoundOpts } from '../../../src/core/usage/response-archive-round.js';
import { RESPONSE_COLUMNS, responseDigest } from '../../../src/core/usage/response-archive.js';
import { reconcileUsage, type ProxyUsageRecord } from '../../../src/providers/usage-reconcile-core.js';
import type { CanonicalUsageRecord } from '../../../src/providers/usage-scan-core.js';

const NOW = Date.parse('2026-12-31T12:00:00Z');
const DAY = 86_400_000;
let root = '';
const open: ResponseUsageStore[] = [];
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'usage-archive-')); });
afterEach(() => { open.splice(0).forEach(s => s.close()); rmSync(root, { recursive: true, force: true }); });

function storeAt(name: string): ResponseUsageStore {
  const s = new ResponseUsageStore(path.join(root, `${name}.sqlite`), path.join(root, `${name}-archive.sqlite`));
  open.push(s);
  return s;
}
function closeStore(s: ResponseUsageStore): void { open.splice(open.indexOf(s), 1); s.close(); }

function record(id: string, at: string, over: Partial<CanonicalUsageRecord> = {}): CanonicalUsageRecord {
  return { responseId: `msg_${id}`, sessionId: 'session-one', model: 'claude-opus-5-5', timestamp: at,
    input_tokens: 2, output_tokens: 1711, cache_creation_input_tokens: 460039, cache_read_input_tokens: 100_000,
    cache_creation: { ephemeral_5m_input_tokens: 39, ephemeral_1h_input_tokens: 460000 }, complete: true,
    speed: 'standard', inference_geo: '', service_tier: 'standard', pricing_context_complete: true, ...over };
}
function evidence(records: CanonicalUsageRecord[]): UsageEvidence {
  const upstream: ProxyUsageRecord[] = records.filter(r => r.complete).map(r => ({ ...r, source: 'proxy', requestId: r.responseId,
    model: r.model, requestedModel: r.model, responseModel: r.model, forwardedModel: `global.anthropic.${r.model}`,
    startedMs: Date.parse(r.timestamp) - 1000, finishedMs: Date.parse(r.timestamp), usagePresent: true, fileIndex: 0, lineNumber: 1 }));
  return { canonical: { records, diagnostics: {} as UsageEvidence['canonical']['diagnostics'], costStates: [] },
    upstream: { records: upstream, diagnostics: [], coverage: {} as UsageEvidence['upstream']['coverage'] },
    reconciliation: reconcileUsage(records, upstream), until: '2026-12-31T00:00:00Z' };
}
const owners = [{ sessionId: 'session-one', title: "Review the change, it's long", taskId: 'task-one', project: 'Example' }, { sessionId: 'session-two', title: 'Another' }];

/** Four old days and a recent one, with every form a stored row takes. */
const OLD: CanonicalUsageRecord[] = [
  record('a1', '2026-08-01T12:00:00.123Z'), record('a2', '2026-08-01T12:00:01Z', { output_tokens: 5 }),
  record('a3', '2026-08-01T13:00:00.000Z', { input_tokens: null, complete: false }),
  record('b1', '2026-08-02T12:00:00.500Z', { sessionId: 'session-two', agentId: 'helper' }), record('b2', '2026-08-02T12:10:00.500Z', { cache_read_input_tokens: 10 }),
  record('c1', '2026-08-05T12:00:00.500Z', { cache_creation: undefined }), record('d1', '2026-08-06T12:00:00.500Z', { model: 'claude-sonnet-5-5' }),
];
const RECENT = [record('z1', '2026-12-30T12:00:00.500Z'), record('z2', '2026-12-30T12:00:02.500Z', { sessionId: 'session-two' })];

/** Two stores with the same imports; the first archives. */
async function pair() {
  const s = storeAt('usage'), twin = storeAt('twin');
  for (const one of [s, twin]) {
    one.rollup.setThresholds([200_000]);
    await one.rollup.backfill();
    await one.importHost('box', evidence([...OLD, ...RECENT]), owners);
    // A row from before ids began with the time, and one whose time moved after it was stored.
    one.database.prepare('UPDATE response_usage SET id=? WHERE response_id=?').run(responseDigest('box', 'claude-opus-5-5', 'msg_a1'), 'msg_a1');
    one.database.prepare("UPDATE response_usage SET timestamp='2026-08-02T12:11:00.000Z' WHERE response_id='msg_b2'").run();
  }
  return { s, twin };
}
const round = (s: ResponseUsageStore, over: ArchiveRoundOpts = {}) => archiveOldResponses(s, { now: NOW, daysLimit: 100, force: true, ...over });
const sums = (s: ResponseUsageStore) => s.database.prepare('SELECT * FROM usage_rollup ORDER BY date, host, session_id, model, agent, band').all();
const live = (s: ResponseUsageStore) => (s.database.prepare('SELECT response_id id FROM response_usage ORDER BY id').all() as { id: string }[]).map(r => r.id);
const whole = async (s: ResponseUsageStore) => {
  const o = await s.getOverview({});
  // The overview's id of an archived row is the provider's (making the stored one takes a hash).
  // Rows of one cost come in any order, and a cost adds up in any order.
  const list = (rows: readonly object[]) => rows.map(r => JSON.stringify(r, (k, v: unknown) => /cost|percentage/.test(k) ? Number(v).toFixed(9) : v)).sort();
  return { ...o, summary: list([o.summary]), sessions: list(o.sessions), byModel: list(o.byModel), byAgent: list(o.byAgent), bySource: list(o.bySource), daily: list(o.daily),
    recent: list(o.recent.map(({ id: _id, ...r }) => r)) };
};
async function same(s: ResponseUsageStore, twin: ResponseUsageStore) {
  expect(await whole(s)).toEqual(await whole(twin));
  expect(sums(s)).toEqual(sums(twin));
}

describe('archive of old responses', () => {
  it('its samples hold what the numbers rest on: a verified cost, an incomplete row, every form of id', async () => {
    const { s } = await pair();
    expect((await s.getOverview({})).summary).toMatchObject({ api_calls: 9, total_cost: expect.any(Number), token_counts_complete: false });
    expect((await s.getOverview({})).summary.total_cost).toBeGreaterThan(0);
  });

  it('moves whole days, keeps every value, and no number changes at any step', async () => {
    const { s, twin } = await pair();
    const rows = s.database.prepare(`SELECT ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE date < '2026-10' ORDER BY date, rowid`).all();
    expect(await round(s)).toEqual({ moved: [{ date: '2026-08-01', rows: 3 }, { date: '2026-08-02', rows: 2 }, { date: '2026-08-05', rows: 1 }, { date: '2026-08-06', rows: 1 }], removed: [], refused: [] });
    // Moved: the originals still lie beside their copies, counted once.
    expect(live(s)).toHaveLength(9);
    await same(s, twin);
    expect(s.archive.page(0, 100)!.rows).toEqual(rows);

    expect((await round(s, { now: NOW + DAY }))!.removed).toHaveLength(4);
    expect(live(s)).toEqual(['msg_z1', 'msg_z2']);
    await same(s, twin);
    expect(s.archive.page(0, 100)!.rows).toEqual(rows);
    expect(s.hasSession('session-two')).toBe(true);
  });

  it('moves the oldest days first, no more than the limit, once a day, and none that is not old', async () => {
    const { s } = await pair();
    expect((await round(s, { daysLimit: 1 }))!.moved.map(d => d.date)).toEqual(['2026-08-01']);
    expect((await round(s, { daysLimit: 1 }))!.moved).toEqual([]);
    expect(await round(s, { force: false, now: NOW + 60_000 })).toBeNull();
    expect((await round(s, { daysLimit: 9 }))!.moved.map(d => d.date)).toEqual(['2026-08-02', '2026-08-05', '2026-08-06']);
  });

  it.each([['with the originals still there', 0], ['with the originals gone', DAY]])('new price thresholds rebuild the old days from the archive, %s', async (_name, later) => {
    const { s, twin } = await pair();
    await round(s);
    if (later) await round(s, { now: NOW + later });
    for (const one of [s, twin]) {
      one.rollup.setThresholds([100_000, 500_000]);
      expect(one.rollup.isReady()).toBe(false);
      await one.rollup.backfill();
    }
    expect(sums(twin).some(r => (r as { band: number }).band === 2)).toBe(true);
    await same(s, twin);
  });

  it.each([['with the originals still there', 0], ['with the originals gone', DAY]])('an old transcript read again adds nothing, %s; a response never seen on an archived day counts', async (_name, later) => {
    const { s, twin } = await pair();
    await round(s);
    if (later) await round(s, { now: NOW + later });
    const before = live(s), built = sums(s);
    await s.importHost('box', evidence(OLD), owners);
    // Under another name of the machine, and with a time that moved into a recent day.
    await s.importHost('box-alias', evidence([OLD[0]]), owners);
    await s.importHost('box', evidence([{ ...OLD[0], timestamp: '2026-12-30T01:00:00.000Z' }]), owners);
    expect(live(s)).toEqual(before);
    expect(sums(s)).toEqual(built);

    const late = record('late', '2026-08-01T15:00:00.000Z');
    for (const one of [s, twin]) await one.importHost('box', evidence([late]), owners);
    expect(live(s)).toEqual([...before, 'msg_late'].sort());
    await same(s, twin);
    s.rollup.redoSums(); await s.rollup.backfill();
    await same(s, twin);
    // Later rounds leave it where it is.
    expect(await round(s, { now: NOW + 2 * DAY })).toMatchObject({ moved: [], refused: [] });
    expect(live(s)).toContain('msg_late');
    await same(s, twin);
  });

  it('with the archive gone no sum of its days is lost, no empty file takes its place, and the next round stops', async () => {
    const { s } = await pair();
    await round(s); await round(s, { now: NOW + DAY });
    const old = (one: ResponseUsageStore) => one.database.prepare("SELECT * FROM usage_rollup WHERE date < '2026-10' ORDER BY rowid").all();
    const before = old(s);
    closeStore(s);
    for (const end of ['', '-wal', '-shm']) rmSync(path.join(root, `usage-archive.sqlite${end}`), { force: true });
    const again = storeAt('usage');
    again.rollup.setThresholds([100_000]);
    await again.rollup.backfill();
    await again.importHost('box', evidence([record('late', '2026-08-01T15:00:00.000Z')]), owners);
    expect(old(again)).toEqual(before);
    expect((await again.getOverview({})).summary.api_calls).toBe(3);
    expect((await round(again))!.refused).toHaveLength(4);
    expect(existsSync(path.join(root, 'usage-archive.sqlite'))).toBe(false);
  });

  it('a copy cut short is not counted, and the next round writes the day whole', async () => {
    const { s, twin } = await pair();
    await round(s, { daysLimit: 1 });
    s.archive.append([{ ...s.archive.page(0, 1)!.rows[0], response_id: 'msg_half', date: '2026-08-02' }], new Map());
    await same(s, twin);
    await round(s);
    await same(s, twin);
    expect(s.archive.page(0, 100, 1e9)!.rows.map(r => r.response_id)).not.toContain('msg_half');
  });

  it('a usage.sqlite that was wiped, or put back from before the move, takes the archived days in again', async () => {
    const { s, twin } = await pair();
    await round(s); await round(s, { now: NOW + DAY });
    // Put back: the rows are there and it knows of no archived day.
    s.database.exec('DELETE FROM usage_archived_days');
    await s.importHost('box', evidence(OLD.slice(0, 3)), owners);
    expect((await round(s))!.moved).toEqual([]);
    await s.rollup.backfill();
    expect(live(s)).toEqual(['msg_z1', 'msg_z2']);
    await same(s, twin);
    // Wiped.
    closeStore(s);
    for (const end of ['', '-wal', '-shm']) rmSync(path.join(root, `usage.sqlite${end}`), { force: true });
    const fresh = storeAt('usage');
    fresh.rollup.setThresholds([200_000]);
    await fresh.rollup.backfill();
    await fresh.importHost('box', evidence(RECENT), owners);
    await round(fresh); await fresh.rollup.backfill();
    await same(fresh, twin);
  });

  it('a day whose rows and sums disagree stays in usage.sqlite', async () => {
    const { s } = await pair();
    s.database.prepare("UPDATE usage_rollup SET output = output + 1 WHERE date = '2026-08-02' AND session_id = 'session-two'").run();
    const r = await round(s);
    expect(r!.refused).toEqual([{ date: '2026-08-02', why: expect.stringContaining('output') }]);
    expect(r!.moved.map(d => d.date)).toEqual(['2026-08-01', '2026-08-05', '2026-08-06']);
    await round(s, { now: NOW + DAY });
    expect(live(s)).toEqual(['msg_b1', 'msg_b2', 'msg_z1', 'msg_z2']);
  });

  it('sums an older build rebuilt without the archive are found and built again', async () => {
    const { s, twin } = await pair();
    await round(s); await round(s, { now: NOW + DAY });
    s.database.exec("DELETE FROM usage_rollup WHERE engine = 'claude' AND date < '2026-10'"); // what its rebuild leaves
    expect((await round(s))!.refused.every(d => d.why === 'sums')).toBe(true);
    expect(s.rollup.isReady()).toBe(false);
    await s.rollup.backfill();
    await same(s, twin);
  });

  it('an archive that lost rows removes no original', async () => {
    const { s, twin } = await pair();
    await round(s);
    s.archive.open()!.exec('DELETE FROM archived_response WHERE n = 2');
    expect((await round(s, { now: NOW + DAY }))!).toMatchObject({ removed: [], refused: [{ date: '2026-08-01', why: 'rows' }] });
    expect(live(s)).toHaveLength(9);
    expect(live(twin)).toHaveLength(9);
  });
});
