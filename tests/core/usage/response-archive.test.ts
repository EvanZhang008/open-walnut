/**
 * Old days of response_usage move to usage-archive.sqlite, and no number changes: not on the overview, not in the
 * per-day sums, not after the sums are rebuilt, an old transcript is read again, or a file is lost.
 * Each case compares with a twin store that got the same imports and never archived.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ResponseUsageStore, type UsageEvidence } from '../../../src/core/usage/response-store.js';
import { UsageTracker } from '../../../src/core/usage/tracker.js';
import Database from '../../../src/lib/sqlite.js';
import { vacuumOffThread, vacuumRunning } from '../../../src/lib/sqlite-vacuum.js';
import { archiveOldResponses, checkArchive, type ArchiveRoundOpts } from '../../../src/core/usage/response-archive-round.js';
import { RESPONSE_COLUMNS, responseDigest, type ResponseRow } from '../../../src/core/usage/response-archive.js';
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
/** A round at NOW copies; one a day later moves. */
const round = (s: ResponseUsageStore, over: ArchiveRoundOpts = {}) => archiveOldResponses(s, { now: NOW, ...over });
async function archived(s: ResponseUsageStore): Promise<void> {
  expect(await round(s)).toMatchObject({ moved: 0, copied: 7 });
  expect(await round(s, { now: NOW + DAY })).toEqual({ moved: 7, copied: 0, through: '2026-08-06' });
}
/** What a pass does first. */
const check = (s: ResponseUsageStore) => checkArchive(s);
const file = (name: string) => path.join(root, name);
function remove(name: string): void { for (const end of ['', '-wal', '-shm']) rmSync(file(name) + end, { force: true }); }
/** The files as they are on the disk now, put back by `restore`. */
function keep(name: string): () => void {
  for (const end of ['', '-wal', '-shm']) if (existsSync(file(name) + end)) cpSync(file(name) + end, `${file(name)}.kept${end}`);
  return () => { remove(name); for (const end of ['', '-wal', '-shm']) if (existsSync(`${file(name)}.kept${end}`)) cpSync(`${file(name)}.kept${end}`, file(name) + end); };
}
/** A build from before the archive on the same file: it stores what it reads and sums what usage.sqlite holds. */
function older(use: (s: ResponseUsageStore) => Promise<void>): Promise<void> {
  const s = new ResponseUsageStore(file('usage.sqlite'));
  // It knows no archive: its own state says nothing is archived, and is put back as it leaves.
  // (`checked` stays: the trigger that keeps it right is in the file, whichever build deletes.)
  const state = s.database.prepare("SELECT * FROM usage_archive_state WHERE key != 'checked'").all() as { key: string; value: string }[];
  s.database.exec("DELETE FROM usage_archive_state WHERE key != 'checked'");
  s.rollup.setThresholds([200_000]);
  return use(s).finally(() => { for (const r of state) s.archive.set(r.key, r.value); s.close(); });
}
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

  it('moves old rows with every value kept, and no number changes at any step', async () => {
    const { s, twin } = await pair();
    const rows = s.database.prepare(`SELECT ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE date < '2026-10' ORDER BY date, rowid`).all();
    expect(await round(s)).toEqual({ moved: 0, copied: 7, through: '' });
    // Copied: the originals still count, and the copies do not.
    expect(live(s)).toHaveLength(9);
    await same(s, twin);
    expect(await round(s, { now: NOW + DAY / 2 })).toBeNull();

    expect(await round(s, { now: NOW + DAY })).toEqual({ moved: 7, copied: 0, through: '2026-08-06' });
    expect(live(s)).toEqual(['msg_z1', 'msg_z2']);
    await same(s, twin);
    expect(s.archive.page(0, 100)!.rows).toEqual(rows);
    expect(s.hasSession('session-two')).toBe(true);
    // A filter that starts after the archived days reads usage.sqlite alone.
    expect(await s.readsArchive({ startDate: '2026-08-07' })).toBe(false);
    expect((await s.getOverview({ startDate: '2026-08-02', endDate: '2026-08-05' })).summary).toEqual((await twin.getOverview({ startDate: '2026-08-02', endDate: '2026-08-05' })).summary);
    await check(s);
    await same(s, twin);
  });

  it('only days up to the one it is given, and none that is not old', async () => {
    const { s, twin } = await pair();
    const three = { until: '2026-08-05' };
    expect(await round(s, three)).toMatchObject({ copied: 6 });
    expect(await round(s, { ...three, now: NOW + DAY })).toMatchObject({ moved: 6, copied: 0, through: '2026-08-05' });
    expect(await round(s, { ...three, now: NOW + 2 * DAY })).toMatchObject({ moved: 0, copied: 0 });
    expect(live(s)).toEqual(['msg_d1', 'msg_z1', 'msg_z2']);
    await same(s, twin);
    expect(await round(s, { now: NOW + 2 * DAY })).toMatchObject({ copied: 1 });
  });

  it('new price thresholds rebuild the old days from the archive', async () => {
    const { s, twin } = await pair();
    await archived(s);
    for (const one of [s, twin]) {
      one.rollup.setThresholds([100_000, 500_000]);
      expect(one.rollup.isReady()).toBe(false);
      await one.rollup.backfill();
    }
    expect(sums(twin).some(r => (r as { band: number }).band === 2)).toBe(true);
    await same(s, twin);
  });

  it('an old transcript read again adds nothing; a response never seen on an archived day counts, and is archived later', async () => {
    const { s, twin } = await pair();
    await archived(s);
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
    expect(await round(s, { now: NOW + 2 * DAY })).toMatchObject({ copied: 1 });
    expect(await round(s, { now: NOW + 3 * DAY })).toMatchObject({ moved: 1 });
    expect(live(s)).toEqual(before);
    await same(s, twin);
  });

  it('an original that changed after its copy is not moved: the copies are made again from it', async () => {
    const { s, twin } = await pair();
    await round(s);
    // A recent response whose time moved back onto an old day, and an incomplete one completed.
    for (const one of [s, twin]) await one.importHost('box', evidence([{ ...RECENT[0], timestamp: '2026-08-01T18:00:00.000Z' }, { ...OLD[2], input_tokens: 700, complete: true }]), owners);
    expect(await round(s, { now: NOW + DAY })).toMatchObject({ moved: 0, refused: expect.stringContaining('differs') });
    expect(live(s)).toHaveLength(9);
    await same(s, twin);
    expect(await round(s, { now: NOW + 2 * DAY })).toMatchObject({ copied: 8 });
    expect(await round(s, { now: NOW + 3 * DAY })).toMatchObject({ moved: 8 });
    await same(s, twin);
  });

  it('a day whose rows and page disagree is not moved, and its sums are built again', async () => {
    const { s, twin } = await pair();
    await round(s);
    s.database.prepare("UPDATE usage_rollup SET output = output + 1 WHERE date = '2026-08-02' AND session_id = 'session-two'").run();
    expect(await round(s, { now: NOW + DAY })).toMatchObject({ moved: 0, refused: expect.stringContaining('output of 2026-08-02') });
    await s.rollup.backfill();
    await same(s, twin);
  });

  it('a copy cut short is not counted, and is made again whole', async () => {
    const { s, twin } = await pair();
    await round(s, { until: '2026-08-01' }); await round(s, { until: '2026-08-01', now: NOW + DAY });
    s.archive.copyDone(0);
    s.archive.append([s.database.prepare(`SELECT ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE response_id = 'msg_d1'`).get() as ResponseRow], new Map());
    await same(s, twin);
    expect(await s.archive.whole(true)).toBe(true);
    expect(await round(s)).toMatchObject({ moved: 0, copied: 4 });
    await round(s, { now: NOW + DAY });
    await same(s, twin);
    expect(s.archive.page(0, 100)!.rows.filter(r => r.response_id === 'msg_d1')).toHaveLength(1);
  });

  it.each<[string, (s: ResponseUsageStore) => void]>([
    ['gone', () => remove('usage-archive.sqlite')],
    ['short of a row', () => { const db = new Database(file('usage-archive.sqlite')); db.exec('DELETE FROM archived_response WHERE n = 2'); db.close(); }],
    ['empty', () => { remove('usage-archive.sqlite'); writeFileSync(file('usage-archive.sqlite'), ''); }],
    ['no database', () => { remove('usage-archive.sqlite'); writeFileSync(file('usage-archive.sqlite'), 'x'.repeat(9000)); }],
  ])('with the archive %s: nothing fails, no sum of its days is lost, and all is right once it is back', async (_name, damage) => {
    const { s, twin } = await pair();
    await archived(s);
    closeStore(s);
    const back = keep('usage-archive.sqlite');
    damage(s);
    let again = storeAt('usage');
    const old = (one: ResponseUsageStore) => one.database.prepare("SELECT date, calls, input, output, band FROM usage_rollup WHERE date < '2026-10' ORDER BY rowid").all();
    const before = old(again);
    again.rollup.setThresholds([100_000]); twin.rollup.setThresholds([100_000]);
    await check(again); await again.rollup.backfill(); await twin.rollup.backfill();
    // A late response, one read again, and a recent one: collection goes on.
    const more = [record('late', '2026-08-01T15:00:00.000Z'), OLD[1], record('new', '2026-12-30T13:00:00.500Z')];
    await again.importHost('box', evidence(more), owners); await twin.importHost('box', evidence(more), owners);
    expect(old(again)).toEqual(before);
    expect(again.rollup.isReady()).toBe(true);
    expect((await again.getOverview({ startDate: '2026-12-01' })).summary.api_calls).toBe(3);
    await again.getOverview({});
    expect(await round(again)).toBeNull();
    closeStore(again);
    back();
    again = storeAt('usage');
    again.rollup.setThresholds([100_000]);
    await check(again);
    expect(live(again)).toEqual(['msg_late', 'msg_new', 'msg_z1', 'msg_z2']);
    await same(again, twin);
  });

  it('a usage.sqlite that was wiped, or put back from before the move, takes the archive up again', async () => {
    const { s, twin } = await pair();
    await round(s);
    const back = keep('usage.sqlite');
    await round(s, { now: NOW + DAY });
    closeStore(s);
    back();
    const old = storeAt('usage');
    old.rollup.setThresholds([200_000]);
    expect(live(old)).toHaveLength(9);
    await check(old);
    expect(live(old)).toEqual(['msg_z1', 'msg_z2']);
    await same(old, twin);
    // Wiped, then everything read again, one response with a time that moved.
    closeStore(old);
    remove('usage.sqlite');
    const fresh = storeAt('usage');
    fresh.rollup.setThresholds([200_000]);
    await check(fresh);
    await fresh.importHost('box', evidence([...OLD.slice(1), { ...OLD[0], timestamp: '2026-12-30T01:00:00.000Z' }, ...RECENT]), owners);
    await fresh.rollup.backfill();
    await same(fresh, twin);
  });

  it('an archive put back from before the move, but after the copy, serves as well as the later one', async () => {
    const { s, twin } = await pair();
    await round(s);
    const copied = keep('usage-archive.sqlite');
    await round(s, { now: NOW + DAY });
    closeStore(s);
    copied();
    const again = storeAt('usage');
    again.rollup.setThresholds([200_000]);
    await check(again);
    await same(again, twin);
  });

  it('what an older build did in between is put right by the next pass', async () => {
    const { s, twin } = await pair();
    await archived(s);
    closeStore(s);
    const more = [record('late1', '2026-08-01T15:00:00.000Z'), record('late2', '2026-08-01T16:00:00.000Z')];
    // It reads old transcripts again, beside two it had not seen: its sums of that day are of what it stored alone.
    await older(async (o) => { await o.importHost('box', evidence([OLD[0], OLD[3], ...more]), owners); });
    await twin.importHost('box', evidence(more), owners);
    let again = storeAt('usage');
    again.rollup.setThresholds([200_000]);
    await check(again);
    expect(live(again)).toEqual(['msg_late1', 'msg_late2', 'msg_z1', 'msg_z2']);
    await same(again, twin);
    // It builds every sum again without the archived rows.
    closeStore(again);
    await older(async (o) => { o.rollup.redoSums(); await o.rollup.backfill(); });
    again = storeAt('usage');
    again.rollup.setThresholds([200_000]);
    await check(again);
    await same(again, twin);
  });

  it('rowids given again hide nothing: old transcripts an older build reads again and again count once', async () => {
    const { s, twin } = await pair();
    await round(s, { until: '2026-08-01' }); await round(s, { until: '2026-08-01', now: NOW + DAY });
    await check(s);
    // The other old days go: the last rowids are free, and the older build's rows take them.
    await round(s); await round(s, { now: NOW + DAY });
    await same(s, twin);
    let now = s;
    for (let i = 0; i < 2; i++) {
      closeStore(now);
      await older(async (o) => { await o.importHost('box', evidence([...OLD, ...RECENT]), owners); });
      now = storeAt('usage');
      now.rollup.setThresholds([200_000]);
      await check(now);
      expect(live(now)).toEqual(['msg_z1', 'msg_z2']);
      await same(now, twin);
    }
    await round(now, { now: NOW + 2 * DAY });
    expect(now.archive.lastN()).toBe(7);
  });

  it('a response stored twice before there was an archive counts as it did', async () => {
    const { s, twin } = await pair();
    for (const one of [s, twin]) {
      one.database.exec(`INSERT INTO response_usage SELECT 'again', host, response_id, '2026-12-30T02:00:00.000Z', '2026-12-30', source, model, session_id, task_id, project, title, agent_id,
        input_tokens, output_tokens, cache_read_tokens, cache_write_5m, cache_write_1h, estimate_usd, verification, pricing_version, cache_creation_tokens FROM response_usage WHERE response_id = 'msg_c1'`);
      one.rollup.redoSums(); await one.rollup.backfill();
    }
    await archived(s);
    await check(s);
    await same(s, twin);
  });

  it.each<[string, boolean]>([['the archive back only once the pass began', false], ['a move cut off before its end', true]])('no copy that is the only one left is dropped: usage.sqlite wiped, and %s', async (_name, cut) => {
    const { s, twin } = await pair();
    await archived(s);
    if (cut) { s.archive.open()!.exec("UPDATE archive_state SET value = 7 WHERE key = 'last_n'"); s.archive.set('last_n', 5); }
    closeStore(s);
    remove('usage.sqlite');
    const back = keep('usage-archive.sqlite');
    if (!cut) remove('usage-archive.sqlite');
    const fresh = storeAt('usage');
    fresh.rollup.setThresholds([200_000]);
    await check(fresh);
    await fresh.importHost('box', evidence(RECENT), owners);
    await fresh.rollup.backfill();
    if (!cut) back();
    await round(fresh, { now: NOW + 2 * DAY });
    await check(fresh);
    await same(fresh, twin);
  });

  it('a move cut off by a restart goes on at the next pass, and no number moves on the way', async () => {
    const { s, twin } = await pair();
    const many = Array.from({ length: 150 }, (_, i) => record(`m${i}`, `2026-08-03T12:00:00.${String(i).padStart(3, '0')}Z`));
    for (const one of [s, twin]) {
      await one.importHost('box', evidence(many), owners);
      // One response stored twice before there was an archive, which counts twice.
      one.database.exec(`INSERT INTO response_usage SELECT 'again', host, response_id, '2026-12-30T02:00:00.000Z', '2026-12-30', source, model, session_id, task_id, project, title, agent_id,
        input_tokens, output_tokens, cache_read_tokens, cache_write_5m, cache_write_1h, estimate_usd, verification, pricing_version, cache_creation_tokens FROM response_usage WHERE response_id = 'msg_c1'`);
      one.rollup.redoSums(); await one.rollup.backfill();
    }
    await round(s);
    const taken = s.archive.take.bind(s.archive);
    let takes = 0;
    s.archive.take = (limit, waiting) => { if (++takes > 1) throw new Error('the server stops here'); return taken(limit, waiting); };
    await expect(round(s, { now: NOW + DAY })).rejects.toThrow('stops here');
    closeStore(s);
    const again = storeAt('usage');
    again.rollup.setThresholds([200_000]);
    expect(again.archive.lastN()).toBe(50);
    await same(again, twin);
    // One of those left changed since: it is not moved, and nothing after it.
    for (const one of [again, twin]) one.database.exec("UPDATE response_usage SET estimate_usd = 9 WHERE response_id = 'msg_m120'");
    await check(again);
    expect(again.archive.lastN()).toBeGreaterThan(50);
    expect(again.archive.lastN()).toBeLessThan(157);
    await same(again, twin);
    await round(again, { now: NOW + 2 * DAY }); await round(again, { now: NOW + 3 * DAY }); await round(again, { now: NOW + 4 * DAY });
    expect(again.archive.lastN()).toBe(157);
    await check(again);
    await same(again, twin);
  });

  it('an overview read beside a pass keeps its view of the archive', async () => {
    const { s, twin } = await pair();
    await archived(s);
    const own = s.ownReader(), views: number[] = [];
    let pass: Promise<void> | undefined;
    const o = await s.getOverview({}, 100, { reader: () => ({ get: own.get, all: async (sql, args) => { pass ??= check(s); views.push(s.archive.viewSql().length); return own.all(sql, args); } }) });
    await pass;
    expect(o.summary).toEqual((await twin.getOverview({})).summary);
    expect(new Set(views)).toEqual(new Set([2]));
  });

  it('a waiting copy whose original went is kept, and nothing more is moved', async () => {
    const { s } = await pair();
    await round(s);
    s.database.exec("DELETE FROM response_usage WHERE response_id = 'msg_c1'");
    s.rollup.redoSums(); await s.rollup.backfill();
    for (const day of [1, 2]) expect(await round(s, { now: NOW + day * DAY })).toMatchObject({ moved: 0, copied: 0, refused: expect.stringContaining('no longer holds') });
    expect(s.archive.page(0, 100, 100)!.rows.map(r => r.response_id)).toContain('msg_c1');
    expect(live(s)).toHaveLength(8);
  });

  it('once the last old rows moved, the room they left goes back to the disk, and what is recorded meanwhile is kept', async () => {
    const { s, twin } = await pair();
    const many = Array.from({ length: 900 }, (_, i) => record(`m${i}`, `2026-08-03T12:00:00.${String(i).padStart(3, '0')}Z`));
    for (const one of [s, twin]) await one.importHost('box', evidence(many), owners);
    const tracker = new UsageTracker(file('usage.sqlite'), file('usage-aside.sqlite'));
    const recorded = { source: 'chat', model: 'claude-opus-5-5', input_tokens: 1, output_tokens: 1 } as const;
    tracker.record(recorded);
    const pages = () => s.database.pragma('page_count', { simple: true }) as number;
    const before = pages(), shrink = { emptyBytes: 1, freeBytes: 0 };
    await round(s, { rows: 500, shrink });
    // More old rows wait: not yet.
    await round(s, { rows: 500, shrink, now: NOW + DAY });
    expect(pages()).toBe(before);
    // Too little free disk space: not at all.
    await round(s, { shrink: { emptyBytes: 1, freeBytes: Number.MAX_SAFE_INTEGER }, now: NOW + 2 * DAY });
    expect(pages()).toBe(before);
    await s.importHost('box', evidence([record('late', '2026-08-03T15:00:00.000Z')]), owners); await twin.importHost('box', evidence([record('late', '2026-08-03T15:00:00.000Z')]), owners);
    await round(s, { shrink, now: NOW + 3 * DAY });
    const last = round(s, { shrink, now: NOW + 4 * DAY });
    await vi.waitFor(() => expect(vacuumRunning(file('usage.sqlite'))).not.toBeNull(), { interval: 1 });
    tracker.record(recorded);
    // It is on the disk already: another server finds it, had this one stopped here.
    const aside = new Database(file('usage-aside.sqlite'), { readonly: true });
    expect(aside.prepare('SELECT COUNT(*) n FROM usage_aside').get()).toEqual({ n: 1 });
    aside.close();
    await last;
    expect(pages()).toBeLessThan(before / 2);
    await vi.waitFor(() => expect(s.database.prepare('SELECT COUNT(*) n FROM usage').get()).toEqual({ n: 2 }));
    tracker.close();
    s.database.exec('DELETE FROM usage');
    await check(s);
    await same(s, twin);
  });

  it('a record made while the file was written anew, and never taken back, is in it at the next open, once', async () => {
    const { s } = await pair();
    await archived(s);
    const usage = () => s.database.prepare('SELECT COUNT(*) n, SUM(input_tokens) input FROM usage').get();
    const a = new UsageTracker(file('usage.sqlite'), file('usage-aside.sqlite'));
    a.record({ source: 'chat', model: 'claude-opus-5-5', input_tokens: 1 });
    const work = vacuumOffThread(file('usage.sqlite'));
    a.record({ source: 'chat', model: 'claude-opus-5-5', input_tokens: 10 });
    a.close();
    const left = new Database(file('usage-aside.sqlite'));
    const row = left.prepare('SELECT * FROM usage_aside').get() as { id: string; record: string };
    await work;
    await vi.waitFor(() => expect(usage()).toEqual({ n: 2, input: 11 }));
    // As a server that stopped between the two writes left it.
    left.prepare('INSERT INTO usage_aside VALUES (?, ?)').run(row.id, row.record);
    const b = new UsageTracker(file('usage.sqlite'), file('usage-aside.sqlite'));
    b.record({ source: 'chat', model: 'claude-opus-5-5', input_tokens: 100 });
    expect(usage()).toEqual({ n: 3, input: 111 });
    expect(left.prepare('SELECT COUNT(*) n FROM usage_aside').get()).toEqual({ n: 0 });
    left.close(); b.close(); a.close();
  });

  it('with a file for records put aside that cannot be read, they are written all the same, in a rewrite too', async () => {
    const { s } = await pair();
    writeFileSync(file('usage-aside.sqlite'), 'x'.repeat(9000));
    const tracker = new UsageTracker(file('usage.sqlite'), file('usage-aside.sqlite'));
    const recorded = { source: 'chat', model: 'claude-opus-5-5', input_tokens: 1 } as const;
    tracker.record(recorded);
    expect(() => tracker.record({ ...recorded, input_tokens: NaN })).toThrow(/NOT NULL/); // no row is no silence
    expect(tracker.getSummary('all').api_calls).toBe(1);
    const work = vacuumOffThread(file('usage.sqlite'));
    tracker.record(recorded);
    await work;
    await vi.waitFor(() => expect(s.database.prepare('SELECT COUNT(*) n FROM usage').get()).toEqual({ n: 2 }));
    tracker.close();
  });

  it("the tracker puts records aside in a file of its own: closing the archive's would copy its whole log on the loop", async () => {
    const { usageTracker } = await import('../../../src/core/usage/index.js');
    const { USAGE_ASIDE_FILE, USAGE_ARCHIVE_FILE } = await import('../../../src/constants.js');
    expect((usageTracker as unknown as { asidePath: string }).asidePath).toBe(USAGE_ASIDE_FILE);
    expect(USAGE_ASIDE_FILE).not.toBe(USAGE_ARCHIVE_FILE);
  });

  it('sums built again write only the rows that differ', async () => {
    const { s, twin } = await pair();
    s.database.exec("DELETE FROM usage_rollup WHERE date = '2026-12-30' AND session_id = 'session-two'");
    s.database.exec("UPDATE usage_rollup SET calls = calls + 1 WHERE date = '2026-08-05'");
    s.database.exec("INSERT INTO usage_rollup SELECT '2026-08-09', host, source, engine, session_id, task_id, model, agent, band, calls, input, output, cache_read, cache_w5m, cache_w1h, unknown FROM usage_rollup WHERE date = '2026-08-05'");
    const written = () => (s.database.prepare('SELECT total_changes() n').get() as { n: number }).n;
    s.rollup.redoSums();
    const before = written();
    await s.rollup.backfill();
    // One put back, one put right, one taken out, and the marks that say so.
    expect(written() - before).toBeLessThanOrEqual(3 + 2);
    await same(s, twin);
  });

  it('a log that grew big gives its room back once it was copied', async () => {
    const { s } = await pair();
    s.database.pragma('journal_size_limit = 100000');
    const log = () => statSync(`${file('usage.sqlite')}-wal`).size;
    s.database.exec('CREATE TABLE filler (b BLOB); INSERT INTO filler WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) SELECT randomblob(4000) FROM n');
    expect(log()).toBeGreaterThan(800_000);
    s.database.pragma('wal_checkpoint(PASSIVE)');
    s.database.exec('DELETE FROM filler WHERE rowid = 1');
    expect(log()).toBeLessThanOrEqual(100_000);
    // The store's own bound.
    expect(new ResponseUsageStore(file('twin.sqlite')).database.pragma('journal_size_limit', { simple: true })).toBe(64 * 1024 * 1024);
  });

  it("the archive's log stays small while rows are copied, and one that an older build left big is emptied at the next pass", async () => {
    const { s } = await pair();
    const log = () => statSync(`${file('usage-archive.sqlite')}-wal`).size;
    await s.importHost('box', evidence(Array.from({ length: 900 }, (_, i) => record(`m${i}`, `2026-08-03T12:00:00.${String(i).padStart(3, '0')}Z`))), owners);
    let most = 0;
    const look = setInterval(() => { most = Math.max(most, existsSync(`${file('usage-archive.sqlite')}-wal`) ? log() : 0); }, 0);
    expect(await round(s, { logRows: 100, logBytes: 50_000 })).toMatchObject({ copied: 907 });
    clearInterval(look);
    expect(log()).toBeLessThanOrEqual(50_000);
    expect(most).toBeLessThan(400_000); // 680 KB without it
    s.archive.open()!.exec('CREATE TABLE filler (x); WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 300) INSERT INTO filler SELECT zeroblob(3000) FROM c; DROP TABLE filler');
    expect(log()).toBeGreaterThan(500_000);
    expect(await round(s, { logBytes: 50_000, now: NOW + 1000 })).toBeNull(); // the copies wait for their day
    expect(log()).toBe(0);
  });

  it('an archive from before a batch was made again is not taken for the later one', async () => {
    const { s, twin } = await pair();
    await round(s);
    const early = keep('usage-archive.sqlite');
    for (const one of [s, twin]) await one.importHost('box', evidence([{ ...OLD[2], input_tokens: 700, complete: true }]), owners);
    expect(await round(s, { now: NOW + DAY })).toMatchObject({ refused: expect.any(String) });
    await round(s, { now: NOW + 2 * DAY }); await round(s, { now: NOW + 3 * DAY });
    await same(s, twin);
    closeStore(s);
    early();
    const again = storeAt('usage');
    again.rollup.setThresholds([200_000]);
    expect(await again.archive.whole()).toBe(false);
    await check(again);
    expect(live(again)).toEqual(['msg_z1', 'msg_z2']);
    expect(sums(again)).toEqual(sums(twin));
  });

  it('an archive replaced under a running store is read from the new file', async () => {
    const { s, twin } = await pair();
    await round(s, { until: '2026-08-01' }); await round(s, { until: '2026-08-01', now: NOW + DAY });
    await same(s, twin); // its connections are open
    s.archive.open()!.pragma('wal_checkpoint(TRUNCATE)');
    const back = keep('usage-archive.sqlite');
    back();
    await check(s);
    await round(s); await round(s, { now: NOW + DAY });
    expect(s.archive.lastN()).toBe(7);
    await same(s, twin);
  });

  it('an overview read while the first rows move counts each response once in every part', async () => {
    const { s, twin } = await pair();
    await round(s);
    const own = s.ownReader();
    let moved = false;
    const o = await s.getOverview({}, 100, { reader: () => moved ? undefined : { get: async (sql, args) => { const r = await own.get(sql, args); if (!moved) { moved = true; await round(s, { now: NOW + DAY }); } return r; }, all: own.all } });
    expect(o.summary).toEqual((await twin.getOverview({})).summary);
    expect(o.byModel.reduce((n, m) => n + m.api_calls, 0)).toBe(9);
  });

  it('thresholds that change and change back leave no response off the sums', async () => {
    const { s, twin } = await pair();
    const late = evidence([record('late', '2026-12-30T15:00:00.000Z')]);
    s.rollup.setThresholds([100_000]);
    await s.importHost('box', late, owners); await twin.importHost('box', late, owners);
    s.rollup.setThresholds([200_000]);
    await s.payOwed();
    await same(s, twin);
  });

  it('once a day every day is counted against its sums, archived or not', async () => {
    const { s, twin } = await pair();
    s.database.exec("DELETE FROM usage_rollup WHERE date = '2026-12-30' AND session_id = 'session-two'");
    await check(s);
    await same(s, twin);
  });

  it('a rebuild that starts in the middle of a move counts each response once', async () => {
    const { s, twin } = await pair();
    const many = Array.from({ length: 900 }, (_, i) => record(`m${i}`, `2026-08-03T12:00:00.${String(i % 1000).padStart(3, '0')}Z`));
    for (const one of [s, twin]) await one.importHost('box', evidence(many), owners);
    await round(s);
    const moving = round(s, { now: NOW + DAY });
    for (let i = 0; i < 40; i++) await new Promise(setImmediate);
    s.rollup.redoSums();
    await Promise.all([moving, s.rollup.backfill()]);
    await round(s, { now: NOW + 2 * DAY }); await round(s, { now: NOW + 3 * DAY });
    expect(live(s)).toEqual(['msg_z1', 'msg_z2']);
    await same(s, twin);
  });
});
