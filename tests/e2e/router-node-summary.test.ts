/**
 * GET /api/v1/router/nodes/:id/summary: what a router's Org page shows above its chat (2026-11-11,
 * the person, on a router page that said only "No conversation history found": "why it is empty
 * that is weird it is not working or what"). Counts and the newest route's target only, never an
 * item's words; a session caller is refused like every other read of an area.
 */
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('walnut-router-summary'));
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { ensureProjectLead } from '../../src/core/org/org-store.js';
import { addTask } from '../../src/core/task-manager.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js';
import { isHistoryStartupWindow } from '../../src/core/sessions/session-lifecycle.js';
import { routerAreaProfile } from '../../src/core/router/session-policy.js';
import { DaemonFileReader } from '../../src/core/daemon-file-reader.js';
import { routerStore } from '../../src/core/router/runtime.js';
import { routerKey, routerMessageId } from '../../src/core/router/store.js';
import type { RouterItem, RouterSource } from '../../src/core/router/types.js';
import { routerAreasPath } from '../../src/core/router/areas.js';
import path from 'node:path';

let base = '';
let vpId = '';
beforeAll(async () => {
  const server = await startServer({ port: 0, dev: true });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vpId = (await ensureProjectLead('Garden')).id;
});
afterAll(async () => { await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

async function createRouter(area: string): Promise<string> {
  const response = await fetch(`${base}/api/v1/org/routers`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `${area} router`, area_id: area, area_name: area === 'garden' ? 'Garden' : area, host: '__local__', links: [vpId], sources: [] }) });
  expect(response.status).toBe(201);
  return (await response.json()).task.id as string;
}
async function summary(id: string, headers: Record<string, string> = {}) {
  return fetch(`${base}/api/v1/router/nodes/${encodeURIComponent(id)}/summary`, { headers });
}
const mail = (message: string): RouterSource => ({ kind: 'mail', account: 'router-fixture@example.com', message });
const item = (source: RouterSource): RouterItem => ({ source, key: routerKey(source), sender: 'pat@marina-desk.example.invalid', subject: 'Dock schedule' });

describe('the router node summary', () => {
  it('says a new router is paused, has nothing assigned and has routed nothing', async () => {
    const id = await createRouter('garden');
    const response = await summary(id);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      areaId: 'garden', areaName: 'Garden', paused: true, sources: 0, assigned: 0, waiting: 0,
      counts: { routed: 0, not_routed: 0, routing: 0, failed: 0, unknown: 0, letters: 0 },
      session: { started: false },
    });
    expect(body.latest).toBeUndefined();
  });

  it('counts routes and names the newest one by its task title, never by the item words', async () => {
    const id = await createRouter('workshop');
    const target = await addTask({ title: 'Fix the dock schedule' });
    const ledger = routerStore('workshop', WALNUT_HOME);
    const first = await ledger.claim(item(mail('m1')), { status: 'routing', taskId: target.task.id, reason: 'thread match' }, 1_000);
    await ledger.claim(item(mail('m2')), { status: 'not_routed', reason: 'newsletter' }, 2_000);
    await ledger.settle(first.route.key, routerMessageId('workshop', first.route.key, target.task.id), { status: 'routed' }, 3_000);
    const body = await (await summary(id)).json();
    expect(body.counts).toEqual({ routed: 1, not_routed: 1, routing: 0, failed: 0, unknown: 0, letters: 0 });
    expect(body.latest).toEqual({ at: 3_000, status: 'routed', taskId: target.task.id, taskTitle: 'Fix the dock schedule' });
    const text = JSON.stringify(body);
    expect(text).not.toContain('Dock schedule');
    expect(text).not.toContain('marina-desk');
  });

  it('counts a not_routed item as a letter only once its letter is known', async () => {
    const id = await createRouter('pantry');
    const ledger = routerStore('pantry', WALNUT_HOME);
    const told = await ledger.claim(item(mail('p1')), { status: 'not_routed', reason: 'for the person', letter: true }, 1_000);
    await ledger.claim(item(mail('p2')), { status: 'not_routed', reason: 'newsletter' }, 2_000);
    // A letter still being written is not counted yet.
    expect((await (await summary(id)).json()).counts).toMatchObject({ not_routed: 2, letters: 0 });
    await ledger.noteLetter([told.route.key], 'letter-fixture-1');
    expect((await (await summary(id)).json()).counts).toMatchObject({ not_routed: 2, letters: 1 });
  });

  it('answers 404 not_router for a task that is no router, and refuses a session caller', async () => {
    const plain = await addTask({ title: 'Plain task' });
    const missing = await summary(plain.task.id);
    expect(missing.status).toBe(404);
    expect(JSON.stringify(await missing.json())).toContain('not_router');
    const id = await createRouter('kitchen');
    const refused = await summary(id, { 'x-walnut-caller-sid': 'session-of-another-task' });
    expect(refused.status).toBe(403);
  });

  it('a router session with no transcript yet reads as no conversation, never History unavailable', async () => {
    const id = await createRouter('cellar');
    // No startedIdle flag: the routers started before it was recorded (the prod Personal router).
    const sid = '7b0c9a1e-0000-4000-8000-00000000c111';
    await createSessionRecord(sid, id, '', WALNUT_HOME, { title: 'cellar router', initialProcessStatus: 'idle', profile: routerAreaProfile('cellar', 'router'), mode: 'dontAsk' });
    // Hours past the launch grace, as the prod router was.
    const old = new Date(Date.now() - 6 * 3600_000).toISOString();
    await updateSessionRecord(sid, { startedAt: old, last_status_change: old } as Parameters<typeof updateSessionRecord>[1]);
    // The launch grace is out of play: only the router rule can answer an empty history here.
    const stored = await getSessionByClaudeId(sid);
    expect(stored && isHistoryStartupWindow(stored)).toBe(false);
    // Its own path proves there is no transcript, so no read searches every transcripts
    // folder for it (2026-11-11: that search took the prod router's page past 30 s).
    // The own-path stat itself is pinned in history-not-written.test.ts; here it proves absence, as
    // on a machine whose transcripts root exists (a test HOME may have none, which proves nothing).
    const own = vi.spyOn(DaemonFileReader.prototype, 'ownSessionPath').mockResolvedValue(null);
    const find = vi.spyOn(DaemonFileReader.prototype, 'findSessionPath');
    try {
      for (const query of ['', '?tail=400&turns=10', '?source=streams&tail=400&turns=10', '?since=0']) {
        const response = await fetch(`${base}/api/sessions/${sid}/history${query}`);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.messages).toEqual([]);
        expect(body.historyUnavailable, query).toBeUndefined();
      }
      expect(own).toHaveBeenCalled();
      expect(find).not.toHaveBeenCalled();
    } finally {
      own.mockRestore();
      find.mockRestore();
    }
  });

  it('the catch-up answers counts for an area with no mail, and refuses a bad ask, an unknown area and an outside session', async () => {
    await createRouter('orchard');
    const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${base}/api/v1/router/catch-up`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const since = Date.now() - 86_400_000;
    const ok = await post({ area_id: 'orchard', since, dry_run: true });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ accounts: [], missing: [] });
    for (const bad of [{}, { area_id: 'orchard' }, { area_id: 'orchard', since: 'x' }, { area_id: 'orchard', since: Math.floor(since / 1000) }, { area_id: 'orchard', since, handled: [{ account: 'a', message: 'm', reason: 'r', at: Math.floor(since / 1000) }] }, { area_id: 'orchard', since, limit: 201 }, { area_id: 'orchard', since, handled: [{ account: 'a', message: 'm', reason: 'r' }] }, { area_id: 'orchard', since, handled: [null] }]) {
      expect((await post({ ...bad, dry_run: true })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await post({ area_id: 'nowhere', since, dry_run: true })).status).toBe(404);
    expect((await post({ area_id: 'orchard', since, dry_run: true }, { 'x-walnut-caller-sid': 'session-of-another-task' })).status).toBe(403);
  });

  it('a task says it read its own GitHub run; a person, an unknown session and any other address are refused', async () => {
    const { clearGithubRunCache, runReadBy } = await import('../../src/core/router/github-run-owner.js');
    clearGithubRunCache();
    const url = 'https://github.com/acme-labs/marina-app/actions/runs/701';
    const sid = '7b0c9a1e-0000-4000-8000-00000000c222';
    const waiter = await addTask({ title: 'Test the dock app' });
    await createSessionRecord(sid, waiter.task.id, '', WALNUT_HOME, { title: 'dock app', initialProcessStatus: 'idle' });
    const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${base}/api/v1/router/run-read`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    expect((await post({ url })).status).toBe(400);
    expect((await post({ url }, { 'x-walnut-caller-sid': 'no-such-session' })).status).toBe(400);
    expect((await post({ url: 'https://example.invalid/1' }, { 'x-walnut-caller-sid': sid })).status).toBe(400);
    expect(runReadBy(url)).toBeUndefined();
    const ok = await post({ url }, { 'x-walnut-caller-sid': sid });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(runReadBy(url)).toBe(waiter.task.id);
  });

  it('carries the last missed-message check as counts only, and none before the first', async () => {
    const id = await createRouter('checked');
    expect((await (await summary(id)).json()).reconcile).toBeUndefined();
    const report = {
      areaId: 'checked', at: Date.now() - 60_000, sinceMs: Date.now() - 86_400_000, untilMs: Date.now() - 360_000,
      accounts: [{ kind: 'slack', account: 'T0TEAM', saw: 12, filtered: 2, had: 11, missed: 1, entered: 1 }],
    };
    await fs.writeFile(path.join(path.dirname(routerAreasPath(WALNUT_HOME)), 'reconcile-checked.json'), JSON.stringify(report));
    const body = await (await summary(id)).json();
    expect(body.reconcile).toEqual({ at: report.at, sinceMs: report.sinceMs, accounts: report.accounts });
  });
});

