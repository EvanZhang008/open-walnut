/**
 * A seeded usage ledger for the cost report's tests: coding-session sums, chat sums, an import (a bill that covers
 * some days), run origins, and the live tracker's rows, with the odd cases each part has (an unpriced model, a bare
 * alias, a call that reported only a cost, a day an import covers, rows either side of a local midnight).
 * Deterministic, so one seed gives one report: tests/fixtures/usage/cost-report-*.json hold what the report
 * built from the table with the SQL on the loop thread (the code before the reads moved to a worker) said about it.
 */
import type { ResponseUsageStore } from '../../../src/core/usage/response-store.js';
import { priceThresholds } from '../../../src/core/usage/price-book.js';
import type { PriceSnapshot } from '../../../src/core/usage/price-data.js';

export const SEED_SNAPSHOT: PriceSnapshot = {
  source: 'litellm', url: '', fetchedAt: '2026-10-20T00:00:00.000Z',
  models: {
    'claude-opus-5-5': { provider: 'anthropic', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
    'claude-sonnet-5': { provider: 'anthropic', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
    'claude-haiku-5': { provider: 'anthropic', input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 },
    'gpt-6.1-sol': { provider: 'openai', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5,
      threshold: 272_000, long: { input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 } },
  },
};
export const SEED_TIME_ZONE = 'America/Los_Angeles';
export const SEED_START = '2026-10-10';

export function seededRandom(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

export const SEED_SOURCES = ['title', 'summary', 'triage', 'heartbeat', 'plugin', 'quick-parse', 'task-hook', 'session', 'chat', 'unknown-feature'];
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5', 'claude-haiku-5', 'global.anthropic.claude-opus-5-5', 'haiku', 'gpt-6.1-sol', 'internal-model-x'];

/** The live tracker's table, as tracker.ts makes it. */
export function createTrackerTable(store: ResponseUsageStore): void {
  store.database.exec(`CREATE TABLE IF NOT EXISTS usage (id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, date TEXT NOT NULL, source TEXT NOT NULL, model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_input_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, task_id TEXT, session_id TEXT, run_id TEXT,
    external_cost_usd REAL, duration_ms INTEGER, parent_source TEXT, agent_id TEXT, ttft_ms INTEGER, generation_ms INTEGER)`);
}

/** Fills the store's tables: `tracker` rows of the live tracker and `sessions` coding sessions, over the 12 days from SEED_START. */
export function seedLedger(store: ResponseUsageStore, opts: { tracker?: number; sessions?: number } = {}): void {
  const rnd = seededRandom(20261130);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  const db = store.database;
  const dayOf = (n: number) => new Date(Date.parse(`${SEED_START}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  createTrackerTable(store);
  const ins = db.prepare(`INSERT INTO usage (id,timestamp,date,source,model,input_tokens,output_tokens,cache_creation_input_tokens,cache_read_input_tokens,cost_usd,external_cost_usd,agent_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    for (let i = 0; i < (opts.tracker ?? 1500); i++) {
      const ts = new Date(Date.parse(`${SEED_START}T00:00:00Z`) + rnd() * 12 * 86_400_000).toISOString();
      const heavy = rnd() < 0.08, costOnly = rnd() < 0.05;
      ins.run(`u${i}`, ts, ts.slice(0, 10), pick(SEED_SOURCES), pick(MODELS),
        costOnly ? 0 : Math.floor(rnd() * (heavy ? 400_000 : 3_000)), costOnly ? 0 : Math.floor(rnd() * 800), costOnly ? 0 : Math.floor(rnd() * 2000),
        costOnly ? 0 : Math.floor(rnd() * 60_000), Math.round(rnd() * 1e4) / 1e6, rnd() < 0.15 ? Math.round(rnd() * 2e4) / 1e6 : null,
        pick([null, null, 'main', 'plugin:calendar', 'plugin:mail', 'a1']));
    }
    // Rows either side of a Pacific midnight (07:00Z in October), and on a day the import covers.
    for (const [k, ts] of ['2026-10-15T06:59:00.000Z', '2026-10-15T07:00:00.000Z', '2026-10-13T12:00:00.000Z'].entries()) {
      ins.run(`edge${k}`, ts, ts.slice(0, 10), 'title', 'claude-opus-5-5', 100_000, 1_000, 0, 0, 0, null, null);
    }
  })();
  const roll = db.prepare('INSERT OR IGNORE INTO usage_rollup VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const engines = ['claude', 'claude', 'claude', 'codex', 'opencode'], hosts = ['__local__', 'clouddev', 'devbox', 'devbox-alias'];
  const origin = db.prepare('INSERT OR REPLACE INTO usage_rollup_origin VALUES (?,?,?,?,?,?,?,?,?)');
  db.transaction(() => {
    for (let s = 0; s < (opts.sessions ?? 120); s++) {
      const start = Math.floor(rnd() * 10), span = 1 + Math.floor(rnd() * 3), host = pick(hosts), engine = pick(engines);
      const task = rnd() < 0.8 ? `task-${s % 30}` : null, sid = `sess-${s}`;
      for (let d = start; d < Math.min(start + span, 12); d++) {
        for (const model of MODELS.slice(0, 2 + Math.floor(rnd() * 4))) {
          roll.run(dayOf(d), host, 'session', engine, sid, task, model, pick(['main', 'main', 'subagent']), rnd() < 0.15 ? 1 : 0,
            1 + Math.floor(rnd() * 300), Math.floor(rnd() * 4e5), Math.floor(rnd() * 5e4), Math.floor(rnd() * 4e6), Math.floor(rnd() * 5e4), Math.floor(rnd() * 1e4), Math.floor(rnd() * 3));
        }
      }
      if (engine === 'codex') origin.run(host, sid, pick(['codex_exec', 'codex_cli_rs', 'Codex Desktop']), pick(['openai', 'amazon-bedrock', '']), '/work/proj', rnd() < 0.5 ? 1 : 0, rnd() < 0.5 ? 1 : 0, '2026-10-10T00:00:00Z', '2026-10-12T00:00:00Z');
    }
    for (let d = 0; d < 12; d++) for (const h of hosts.slice(0, 2)) roll.run(dayOf(d), h, 'chat', 'walnut', 'chat', null, 'claude-opus-5-5', 'main', 0, 30, 1e6, 1e5, 1e7, 1e5, 0, 0);
    // A bill covering two days (a day it covers counts nothing else) and a model it has no price for.
    for (const d of [2, 3]) {
      roll.run(dayOf(d), 'aws-bill', 'import', 'imported', '', null, 'claude-opus-5-5', 'imported', 0, 0, 3e6, 4e5, 9e6, 1e5, 0, 0);
      roll.run(dayOf(d), 'aws-bill', 'import', 'imported', '', null, 'internal-model-x', 'imported', 0, 0, 1e6, 1e5, 0, 0, 0, 0);
    }
  })();
  // Marks the sums as built from the responses, so a report starts no backfill (it would find no responses and empty them).
  store.rollup.setThresholds(priceThresholds());
  const meta = db.prepare('INSERT OR REPLACE INTO usage_rollup_meta VALUES (?,?)');
  meta.run('claude_built', store.rollup.key); meta.run('responses_deduped', '1');
}
