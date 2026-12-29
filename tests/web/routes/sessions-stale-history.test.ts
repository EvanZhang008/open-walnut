/**
 * REGRESSION: SSH-down window must degrade to cached history, not a blank
 * "Failed to load history" screen (inc-1783406628291).
 *
 * Incident chain: fd leak → every ssh spawn fails EBADF → daemon reconnect
 * stuck → remote JSONL read times out (30s) → the history route 502'd → the
 * UI showed an error over hours-old streaming blocks.
 *
 * Contract pinned here:
 *   · full fetch + read failure + cache available → 200 { stale: true,
 *     staleReason } serving the last-good parse;
 *   · full fetch + read failure + NO cache → 502 (unchanged — nothing to serve);
 *   · ?since= delta + read failure → 502 even WITH cache (a stale total would
 *     corrupt the client's delta cursor);
 *   · ?since= delta while the host is not reachable now → 503 host_reconnecting,
 *     the degraded answer every other host read gives (gate links F9);
 *   · the same delta from a client that takes a stale one (`staleOk=1`) → 200
 *     { stale, no rows, no cursor }: every leader restart re-read each open
 *     remote session as a delta before the link came back (218 such 503s on
 *     2026-11-27); the client keeps its cursor and re-reads in full.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

// Controllable history source: per-sid messages, per-sid failure, per-sid cache.
const historyBySid = new Map<string, unknown[]>();
const failingSids = new Set<string>();
const cacheBySid = new Map<string, unknown[]>();
const loadingSids = new Set<string>();
const reconnectingSids = new Set<string>();
const signedOutSids = new Set<string>();
const damagedSids = new Set<string>();
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>();
  const { HostReconnectingError, HostStillLoadingError } = await import('../../../src/core/hosts/remote-read-bound.js');
  return {
    ...actual,
    readSessionHistory: async (sessionId: string) => {
      if (loadingSids.has(sessionId)) throw new HostStillLoadingError('clouddev', 'Dev box');
      if (reconnectingSids.has(sessionId)) throw new HostReconnectingError('clouddev', 'Dev box');
      if (damagedSids.has(sessionId)) throw new Error('Remote read failed (clouddev): h/k.gz in remote storage does not match what was uploaded');
      if (signedOutSids.has(sessionId)) throw new Error('Remote read failed (clouddev): could not read h/k.gz from remote storage: Remote history storage could not get its credentials: cookie is invalid or expired');
      if (failingSids.has(sessionId)) throw new Error('Remote read failed (clouddev): Session file read timeout (30s)');
      return historyBySid.get(sessionId) ?? [];
    },
    getCachedSessionHistory: (sessionId: string) => cacheBySid.get(sessionId),
  };
});

import { HISTORY_STORAGE_SIGNED_OUT } from '../../../src/core/history-remote/stored-history-words.js';
import express from 'express';
import request from 'supertest';
import { sessionsRouter } from '../../../src/web/routes/sessions.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js';
import { WALNUT_HOME } from '../../../src/constants.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sessions', sessionsRouter);
  app.use(errorHandler);
  return app;
}

function msg(text: string): unknown {
  return { role: 'assistant', text };
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  historyBySid.clear();
  failingSids.clear();
  cacheBySid.clear();
  loadingSids.clear();
  reconnectingSids.clear();
  signedOutSids.clear();
  damagedSids.clear();
});

afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

async function seedRemoteSession(sid: string): Promise<void> {
  await createSessionRecord(sid, `task-${sid}`, 'proj');
  await updateSessionRecord(sid, { host: 'clouddev' } as never);
}

describe('GET /:sessionId/history — degraded mode on live-read failure', () => {
  it('read failure + cache → 200 stale payload (the incident fix)', async () => {
    await seedRemoteSession('sid-stale');
    failingSids.add('sid-stale');
    cacheBySid.set('sid-stale', [msg('cached-1'), msg('cached-2')]);
    const app = createApp();

    const res = await request(app).get('/api/sessions/sid-stale/history');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(true);
    expect(res.body.staleReason).toContain('timeout');
    expect(res.body.messages.map((m: { text: string }) => m.text)).toEqual(['cached-1', 'cached-2']);
  });

  it('a page that shows its copy already (`rowsHeld=1`) is told the host is away with no rows, from memory and from disk, and gets every row once it can be read', async () => {
    await seedRemoteSession('sid-held');
    const { writeHistoryCache } = await import('../../../src/core/history-disk-cache.js');
    const app = createApp();
    const ask = async (q: string) => (await request(app).get(`/api/sessions/sid-held/history?tail=400&turns=10${q}`)).body as { messages: unknown[]; total?: number; stale?: boolean; staleReason?: string };
    failingSids.add('sid-held');
    cacheBySid.set('sid-held', [msg('cached-1'), msg('cached-2')]);
    const memory = await ask('&rowsHeld=1');
    expect(memory).toMatchObject({ messages: [], total: 2, stale: true });
    expect(memory.staleReason).toBe((await ask('')).staleReason);

    cacheBySid.clear();
    writeHistoryCache('sid-held', [msg('disk-1'), msg('disk-2'), msg('disk-3')] as never);
    await vi.waitFor(async () => expect((await ask('')).messages).toHaveLength(3));
    expect(await ask('&rowsHeld=1')).toMatchObject({ messages: [], total: 3, stale: true });

    failingSids.clear();
    historyBySid.set('sid-held', [msg('live-1')]);
    const live = await ask('&rowsHeld=1');
    expect(live.stale).toBeUndefined();
    expect(live.messages).toHaveLength(1);
  });

  it('read failure + NO cache → 502 (unchanged)', async () => {
    await seedRemoteSession('sid-nocache');
    failingSids.add('sid-nocache');
    const app = createApp();

    const res = await request(app).get('/api/sessions/sid-nocache/history');
    expect(res.status).toBe(502);
  });

  it('read failure + ?since delta → 502 even with cache (never corrupt the cursor)', async () => {
    await seedRemoteSession('sid-delta');
    failingSids.add('sid-delta');
    cacheBySid.set('sid-delta', [msg('cached-1')]);
    const app = createApp();

    const res = await request(app).get('/api/sessions/sid-delta/history?since=1');
    expect(res.status).toBe(502);
    expect(res.body.stale).toBeUndefined();
  });

  it('a ?since delta cut while the host still sends: 503 with `loading`, so the client says loading (not the stale banner) and joins the full read', async () => {
    await seedRemoteSession('sid-delta-loading');
    loadingSids.add('sid-delta-loading');
    cacheBySid.set('sid-delta-loading', [msg('cached-1')]);
    const app = createApp();

    const res = await request(app).get('/api/sessions/sid-delta-loading/history?since=1');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'Still loading from Dev box. Try again in a moment.', code: 'host_reconnecting', loading: { from: 'Dev box' } });
    // Any other failure of a delta carries no `loading`.
    failingSids.add('sid-delta');
    cacheBySid.set('sid-delta', [msg('cached-1')]);
    await seedRemoteSession('sid-delta');
    const other = await request(app).get('/api/sessions/sid-delta/history?since=1');
    expect(other.status).toBe(502);
    expect(other.body.loading).toBeUndefined();
    expect(other.body.code).toBeUndefined();
  });

  it('a ?since delta while the host reconnects: 503 host_reconnecting with the plain sentence, never a 502', async () => {
    await seedRemoteSession('sid-delta-reconnecting');
    reconnectingSids.add('sid-delta-reconnecting');
    cacheBySid.set('sid-delta-reconnecting', [msg('cached-1')]);
    const app = createApp();

    const res = await request(app).get('/api/sessions/sid-delta-reconnecting/history?since=1');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'Reconnecting to Dev box', code: 'host_reconnecting' });
    // A designed answer, not an endpoint incident card.
    expect(res.headers['x-walnut-handled-failure']).toBe('1');
    // The full read of the same session still serves its cache, stale.
    const full = await request(app).get('/api/sessions/sid-delta-reconnecting/history');
    expect(full.status).toBe(200);
    expect(full.body.stale).toBe(true);
  });

  it('a ?since delta while the host reconnects, from a client that takes a stale one: 200 stale with no rows and no cursor', async () => {
    await seedRemoteSession('sid-delta-staleok');
    reconnectingSids.add('sid-delta-staleok');
    cacheBySid.set('sid-delta-staleok', [msg('cached-1')]);
    const app = createApp();

    const res = await request(app).get('/api/sessions/sid-delta-staleok/history?since=7&staleOk=1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ messages: [], delta: true, stale: true, staleReason: 'Reconnecting to Dev box' });
    // Only the host being away: a read that failed for itself, or a host still sending, answers as before.
    failingSids.add('sid-delta-staleok-failed');
    await seedRemoteSession('sid-delta-staleok-failed');
    expect((await request(app).get('/api/sessions/sid-delta-staleok-failed/history?since=1&staleOk=1')).status).toBe(502);
    loadingSids.add('sid-delta-staleok-loading');
    await seedRemoteSession('sid-delta-staleok-loading');
    const loading = await request(app).get('/api/sessions/sid-delta-staleok-loading/history?since=1&staleOk=1');
    expect(loading.status).toBe(503);
    expect(loading.body.loading).toEqual({ from: 'Dev box' });
  });

  it('history storage signed out: 200 stale with its one sentence, with and without a copy, so the page asks again by itself', async () => {
    await seedRemoteSession('sid-signed-out');
    signedOutSids.add('sid-signed-out');
    const app = createApp();

    const empty = await request(app).get('/api/sessions/sid-signed-out/history');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ messages: [], stale: true, staleReason: HISTORY_STORAGE_SIGNED_OUT });
    expect((await request(app).get('/api/sessions/sid-signed-out/history?since=1&staleOk=1')).body)
      .toEqual({ messages: [], delta: true, stale: true, staleReason: HISTORY_STORAGE_SIGNED_OUT });
    cacheBySid.set('sid-signed-out', [msg('cached-1')]);
    const kept = await request(app).get('/api/sessions/sid-signed-out/history');
    expect(kept.body).toMatchObject({ stale: true, staleReason: HISTORY_STORAGE_SIGNED_OUT });
    expect(kept.body.messages).toHaveLength(1);
  });

  it('any other failure of the storage says so with its reason, never an error page or an empty chat', async () => {
    await seedRemoteSession('sid-damaged');
    damagedSids.add('sid-damaged');
    const res = await request(createApp()).get('/api/sessions/sid-damaged/history');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ messages: [], stale: true });
    expect(res.body.staleReason).toMatch(/^Walnut could not read this from your history storage\. .*does not match/);
  });

  it('healthy read never reports stale', async () => {
    await seedRemoteSession('sid-ok');
    historyBySid.set('sid-ok', [msg('live-1')]);
    cacheBySid.set('sid-ok', [msg('old-cached')]); // cache present but must not be used
    const app = createApp();

    const res = await request(app).get('/api/sessions/sid-ok/history');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBeUndefined();
    expect(res.body.messages.map((m: { text: string }) => m.text)).toEqual(['live-1']);
  });
});
