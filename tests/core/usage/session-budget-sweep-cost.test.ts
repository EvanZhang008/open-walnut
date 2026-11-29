/**
 * What one budget-letters pass costs the server's loop (sweepSessionBudgets, every 30 s; the Mac
 * runs the session daemon in the server's own process). 2026-11-28: a pause stays listed until its
 * limit changes, and every pass sent each listed pause through the letter path again, whose
 * duplicate check normalized the whole inbox: about 20 ms per paused budget per pass with 3,000
 * letters on clouddev, seconds of the loop on the loaded Mac. Counted here, not timed: the inbox
 * records normalized and the letter sends a pass makes when nothing changed since the last one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('session-budget-sweep-cost'));
const h = vi.hoisted(() => ({
  conn: null as unknown as { send: (...a: unknown[]) => Promise<unknown>; hasCapability: (c: string) => boolean },
  sessions: [] as Array<Record<string, unknown>>,
  normalized: 0,
  sends: 0,
}));
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (sid: string) => h.sessions.find(s => s.claudeSessionId === sid) ?? null,
  listNonTerminalSessions: async () => h.sessions.map(s => ({ ...s })),
}));
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: (host: string) => host === '__local__' ? h.conn : null }));
vi.mock('../../../src/core/human-inbox/normalize.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/human-inbox/normalize.js')>();
  return { ...real, normalizeStore: (raw: unknown) => {
    const letters = (raw as { letters?: unknown[] } | null)?.letters;
    h.normalized += Array.isArray(letters) ? letters.length : 0;
    return real.normalizeStore(raw);
  } };
});
vi.mock('../../../src/core/human-inbox/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/human-inbox/store.js')>();
  return { ...real, sendLetterOnce: (...a: Parameters<typeof real.sendLetterOnce>) => { h.sends += 1; return real.sendLetterOnce(...a); } };
});
import { WALNUT_HOME } from '../../../src/constants.js';
import { resetPriceBookForTests } from '../../../src/core/usage/price-book.js';
import { resetBudgetSweepForTests, sweepSessionBudgets } from '../../../src/core/usage/session-budget.js';
import { createUsageBudgetRuntime } from '../../../src/providers/usage-budget-runtime.js';
import { findLetterByOp } from '../../../src/core/human-inbox/store.js';

const LETTERS = 600;
const BUDGETS = 30;
const PAUSED = 8;
const INDEX = path.join(WALNUT_HOME, 'human-inbox', 'index.json');
const BUDGET_DIR = path.join(WALNUT_HOME, 'daemon-budgets');

function budgetFile(i: number, paused: boolean) {
  return { version: 2, sid: `s-${i}`, limitUsd: 10, spentUsd: paused ? 11 : 3, state: paused ? 'paused' : 'active', reason: paused ? 'limit' : null,
    revision: 1, updatedAt: null, responses: 5, unpricedResponses: 0, unpricedModel: null, checkError: null,
    pausedAt: paused ? '2026-11-01T00:00:00.000Z' : null, pauseId: paused ? `pause-${i}` : null, stopError: null, stopConfirmed: true,
    engine: 'claude', checkedAt: null, home: WALNUT_HOME };
}

/** The daemon's budgets behind a connection that answers usage.budget.list in the call, as the in-process daemon does. */
function daemonWith(paused: number) {
  fs.rmSync(BUDGET_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(BUDGET_DIR, 'v2'), { recursive: true });
  for (let i = 0; i < BUDGETS; i++) fs.writeFileSync(path.join(BUDGET_DIR, 'v2', `s-${i}.json`), JSON.stringify(budgetFile(i, i < paused)));
  const runtime = createUsageBudgetRuntime({ dir: BUDGET_DIR, projectsDir: BUDGET_DIR, pause: async () => {}, active: () => false, log: () => {},
    tickMs: 3_600_000, scan: async () => ({ found: true, pending: false, buckets: [], source: 'claude' }) as never });
  h.conn = {
    hasCapability: (c: string) => c === 'budget-v2',
    send: async (_cmd: unknown, params: unknown) => {
      const p = params as { runtimeIds?: Record<string, string>; home?: string; prices?: never };
      if (p.prices) await runtime.setPrices(p.prices);
      return { ok: true, result: { budgets: await runtime.list(p.runtimeIds, p.home), pricesHash: runtime.pricesHash() } };
    },
  };
  return runtime;
}

beforeEach(() => {
  resetBudgetSweepForTests();
  resetPriceBookForTests({ source: 'litellm', url: '', fetchedAt: '2026-11-01T00:00:00.000Z', models: {
    'claude-opus-5-5': { provider: 'anthropic', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 } } } as never);
  fs.writeFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\n');
  h.sessions = Array.from({ length: 100 }, (_, i) => ({ claudeSessionId: `s-${i}`, title: `Session ${i}`, taskId: `task-${i}`, engine: 'claude', cwd: '/w' }));
  // A busy inbox, with the letters of the first PAUSED pauses already in it (sent before this server started).
  const letters = Array.from({ length: LETTERS }, (_, i) => ({ id: `lt-${(1_700_000_000_000 + i).toString(36)}-${String(i).padStart(6, '0')}`,
    subject: `Subject ${i}`, type: i % 4 ? 'info' : 'review', bodyFormat: 'markdown', textPreview: 'preview '.repeat(30),
    sender: { sessionId: 'external', host: 'local' }, createdAt: 1_700_000_000_000 + i, read: i % 2 === 0, pinned: false, archived: i % 3 === 0,
    thread: [], taskRefs: [`task-${i}`], createdByOp: i < PAUSED ? `budget-paused:pause-${i}` : `op-${i}` }));
  fs.mkdirSync(path.join(WALNUT_HOME, 'human-inbox', 'bodies'), { recursive: true });
  fs.writeFileSync(INDEX, JSON.stringify({ version: 1, letters }));
  h.normalized = 0;
  h.sends = 0;
});

describe('budget-letters pass cost', () => {
  it('a pass with nothing new since the last one reads no inbox letter and sends nothing', async () => {
    const runtime = daemonWith(PAUSED);
    try {
      expect(await sweepSessionBudgets()).toMatchObject({ hosts: 1, paused: PAUSED, sent: 0 });
      // The first pass after a start asks the inbox about each pause, by its op key: never the whole inbox per pause.
      expect(h.normalized).toBeLessThanOrEqual(PAUSED);
      expect(h.sends).toBe(0);
      h.normalized = 0;
      for (let pass = 0; pass < 3; pass++) expect(await sweepSessionBudgets()).toMatchObject({ paused: PAUSED, sent: 0 });
      expect(h.normalized).toBe(0);
      expect(h.sends).toBe(0);
    } finally { runtime.close(); }
  });

  it('a new pause gets its one letter, kept across a restarted server', async () => {
    let runtime = daemonWith(PAUSED + 1);
    try {
      expect(await sweepSessionBudgets()).toMatchObject({ paused: PAUSED + 1, sent: 1 });
      expect(h.sends).toBe(1);
      expect((await findLetterByOp(`budget-paused:pause-${PAUSED}`))?.subject).toContain('Session 8');
      expect(await sweepSessionBudgets()).toMatchObject({ sent: 0 });
      expect(h.sends).toBe(1);
      // The server restarts (and the daemon with it, the pauses kept on disk): no second letter.
      runtime.close();
      resetBudgetSweepForTests();
      runtime = createUsageBudgetRuntime({ dir: BUDGET_DIR, projectsDir: BUDGET_DIR, pause: async () => {}, active: () => false, log: () => {},
        tickMs: 3_600_000, scan: async () => ({ found: true, pending: false, buckets: [], source: 'claude' }) as never });
      const restarted = runtime;
      h.conn = { hasCapability: () => true, send: async (_c: unknown, p: unknown) => ({ ok: true,
        result: { budgets: await restarted.list((p as { runtimeIds?: Record<string, string> }).runtimeIds, WALNUT_HOME), pricesHash: restarted.pricesHash() } }) };
      expect(await sweepSessionBudgets()).toMatchObject({ paused: PAUSED + 1, sent: 0 });
      expect(h.sends).toBe(1);
    } finally { runtime.close(); }
  });
});
