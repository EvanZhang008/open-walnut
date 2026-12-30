/**
 * POST /api/browser-logs: the REST path the browser logger uses as its
 * page-unload fallback, and the path the Mac app shell uses for its
 * page-process footprint samples (desktop/WebContentWatchdog.swift).
 *
 * The subsystem tag is what makes those entries findable
 * (`walnut-logs.sh desktop`), so this pins: `desktop` is honoured, everything
 * else (absent, unknown, an attempt to impersonate the server's own
 * subsystems) lands as `browser`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const written: Array<Record<string, unknown>> = [];
vi.mock('../../../src/logging/logger.js', () => ({
  writeLogEntry: (entry: Record<string, unknown>) => { written.push(entry); },
}));

import { browserLogsRouter } from '../../../src/web/routes/browser-logs.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/browser-logs', browserLogsRouter);
  return app;
}

beforeEach(() => { written.length = 0; });

describe('POST /api/browser-logs', () => {
  it('writes browser entries under subsystem=browser by default', async () => {
    const res = await request(createApp()).post('/api/browser-logs').send({
      entries: [{ time: '2026-09-02T18:00:00.000Z', level: 'warn', message: 'chunk failed', url: '/x' }],
    });
    expect(res.status).toBe(204);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ subsystem: 'browser', level: 'warn', message: 'chunk failed', url: '/x' });
  });

  it('tags the Mac app shell entries as subsystem=desktop, args preserved', async () => {
    const args = JSON.stringify({ footprintMB: '2310', level: 'critical', pid: '4242' });
    const res = await request(createApp()).post('/api/browser-logs').send({
      entries: [{
        time: '2026-09-02T18:00:00.000Z', level: 'error', subsystem: 'desktop',
        message: '[webcontent] page process footprint 2310MB (critical)', args,
      }],
    });
    expect(res.status).toBe(204);
    expect(written[0]).toMatchObject({ subsystem: 'desktop', level: 'error', args });
  });

  it('refuses to file an entry under an arbitrary subsystem (falls back to browser)', async () => {
    await request(createApp()).post('/api/browser-logs').send({
      entries: [
        { time: 't', level: 'info', message: 'a', subsystem: 'session' },
        { time: 't', level: 'info', message: 'b', subsystem: '' },
      ],
    });
    expect(written.map((e) => e.subsystem)).toEqual(['browser', 'browser']);
  });

  it('a body with the page\'s speed budgets writes one `client budgets` line', async () => {
    const res = await request(createApp()).post('/api/browser-logs').send({
      entries: [],
      budgets: {
        windowMs: 60_400, client: 'mac-app', engine: 'webkit', tab: 'ab12cd34',
        stats: {
          key: { n: 40, p50: 9, p95: 31, max: 64, over: 1, sum: 480, hist: { 10: 30, 15: 9, 18: 1 } },
          send: { n: 2, p50: 120, p95: 260, max: 260, over: 1, sum: 380, hist: { 21: 1, 24: 1 } },
          bogus: { n: 1, p50: 1, p95: 1, max: 1, over: 0, sum: 1, hist: {} },
        },
      },
    });
    expect(res.status).toBe(204);
    expect(written).toHaveLength(1);
    expect(written[0]).toEqual(expect.objectContaining({
      subsystem: 'browser', level: 'info', message: 'client budgets', client: 'mac-app', engine: 'webkit', tab: 'ab12cd34', windowSec: 60,
      key: { budget: 50, n: 40, p50: 9, p95: 31, max: 64, over: 1 },
      send: { budget: 200, n: 2, p50: 120, p95: 260, max: 260, over: 1 },
    }));
    expect(written[0]).not.toHaveProperty('bogus');
  });

  it('the budgets line says which boxes were scrolled, by fixed name and numbers only', async () => {
    const chat = { n: 2, over: 1, max: 130, longFrames: 2, frames: 80, ms: 1_300 };
    await request(createApp()).post('/api/browser-logs').send({
      entries: [],
      budgets: {
        windowMs: 60_000,
        stats: { scroll: { n: 2, p50: 18, p95: 130, max: 130, over: 1, sum: 148, hist: { 12: 1, 20: 1 } } },
        scrolls: { chat: { ...chat, title: 'words' }, 'a list of mine': chat },
      },
    });
    expect(written[0]).toMatchObject({ message: 'client budgets', scroll: { budget: 50, n: 2, p50: 18, p95: 130, max: 130, over: 1 } });
    expect(written[0]!.scrollBoxes).toEqual({ chat });
  });

  it('the budgets line names the engine a page gave, and leaves out one it does not know', async () => {
    const stats = { key: { n: 1, p50: 9, p95: 9, max: 9, over: 0, sum: 9, hist: { 9: 1 } } };
    const app = createApp();
    for (const engine of ['blink', 'gecko', 'trident', 7]) await request(app).post('/api/browser-logs').send({ entries: [], budgets: { windowMs: 60_000, engine, stats } });
    expect(written.map((e) => [e.client, e.engine])).toEqual([['browser', 'blink'], ['browser', 'gecko'], ['browser', undefined], ['browser', undefined]]);
  });

  it('every line names which Mac app drew the page, and no app it does not know', async () => {
    const stats = { key: { n: 1, p50: 9, p95: 9, max: 9, over: 0, sum: 9, hist: { 9: 1 } } };
    const app = createApp();
    const shells = ['swift', 'electron-preview', 'electron', 'tauri', 7, undefined];
    for (const shell of shells) {
      await request(app).post('/api/browser-logs').send({
        entries: [{ time: 't', level: 'info', message: '[session-open] current', client: 'mac-app', shell }],
        budgets: { windowMs: 60_000, client: 'mac-app', shell, stats },
      });
    }
    for (const line of ['[session-open] current', 'client budgets']) {
      expect(written.filter((e) => e.message === line).map((e) => e.shell)).toEqual(['swift', 'electron-preview', 'electron', undefined, undefined, undefined]);
    }
  });

  it('the REST path takes a few budget windows per 10 s, not a flood', async () => {
    const app = createApp();
    const body = { entries: [], budgets: { windowMs: 60_000, stats: { key: { n: 1, p50: 9, p95: 9, max: 9, over: 0, sum: 9, hist: { 9: 1 } } } } };
    for (let i = 0; i < 30; i++) expect((await request(app).post('/api/browser-logs').send(body)).status).toBe(204);
    expect(written.length).toBeGreaterThan(0);
    expect(written.length).toBeLessThanOrEqual(20);
  });

  it('budgets that are not a report write nothing', async () => {
    await request(createApp()).post('/api/browser-logs').send({ entries: [], budgets: { stats: { key: { n: 'x' } } } });
    await request(createApp()).post('/api/browser-logs').send({ entries: [], budgets: 'nope' });
    expect(written).toHaveLength(0);
  });

  it('rejects a body without an entries array', async () => {
    const res = await request(createApp()).post('/api/browser-logs').send({ entries: 'nope' });
    expect(res.status).toBe(400);
    expect(written).toHaveLength(0);
  });
});
