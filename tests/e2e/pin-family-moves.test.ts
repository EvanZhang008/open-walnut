/**
 * A task's pinned subtasks go where it goes, through every HTTP door, on a real server.
 *
 * 2026-12-07: a leader taken out of Focus from the task menu left its workers in Focus.
 * The rule (src/core/pin-family.ts) now sits in the task store's pin writes, so the web
 * routes, the PATCH an agent's task_update sends, and the phone's /api/v1 routes all take
 * every pinned subtask along. Behind the `pin_family_moves` experiment.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import fs from 'node:fs/promises';

import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';

let server: HttpServer;
let port: number;

async function api(method: string, path: string, body?: unknown) {
  const opts: RequestInit = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const r = await fetch(`http://localhost:${port}${path}`, opts);
  return { status: r.status, data: await r.json() };
}

async function setSwitch(on: boolean) {
  expect((await api('PUT', '/api/config', { experimental: { pin_family_moves: on } })).status).toBe(200);
}

async function make(title: string, parent?: string): Promise<string> {
  const r = await api('POST', '/api/tasks', { title, project: 'Marina', ...(parent ? { parent_task_id: parent } : {}) });
  expect(r.status, JSON.stringify(r.data).slice(0, 200)).toBeLessThan(300);
  return r.data.task.id as string;
}

/** Put exactly these tasks in a tier (null unpins), no family. */
async function placeExactly(ids: string[], tier: string | null) {
  const r = await api('POST', '/api/focus/batch', { task_ids: ids, tier, family: false });
  expect(r.status).toBe(200);
  expect(r.data.failed).toEqual([]);
}

/** tier name per id: 'unpinned', 'focus', 'satellite' or a custom id. */
async function places(ids: string[]): Promise<string[]> {
  const split = (await api('GET', '/api/focus/tasks')).data as {
    pinned_tasks: string[]; focus_tasks: string[]; custom_tier_tasks: Record<string, string[]>;
  };
  return ids.map((id) => {
    if (!split.pinned_tasks.includes(id)) return 'unpinned';
    if (split.focus_tasks.includes(id)) return 'focus';
    const custom = Object.entries(split.custom_tier_tasks).find(([, members]) => members.includes(id));
    return custom ? custom[0] : 'satellite';
  });
}

/** A leader in Focus with two workers there, one worker's own worker, one worker placed in Satellite, and one off the board. */
async function family() {
  const leader = await make('Leader');
  const workerA = await make('Worker A', leader);
  const workerB = await make('Worker B', leader);
  const deep = await make('Deep worker', workerA);
  const placed = await make('Placed worker', leader);
  const off = await make('Unpinned worker', leader);
  await placeExactly([leader, workerA, workerB, deep], 'focus');
  await placeExactly([placed], 'satellite');
  await placeExactly([off], null);
  const all = [leader, workerA, workerB, deep, placed, off];
  expect(await places(all)).toEqual(['focus', 'focus', 'focus', 'focus', 'satellite', 'unpinned']);
  return { leader, workerA, workerB, deep, placed, off, all };
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  server = await startServer({ port: 0, dev: true });
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
  await setSwitch(true);
}, 30_000);

afterAll(async () => {
  await stopServer();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('every pinned subtask goes where its leader goes', () => {
  it('DELETE /api/focus/tasks/:id (the menu\'s Unpin)', async () => {
    const f = await family();
    const r = await api('DELETE', `/api/focus/tasks/${f.leader}`);
    expect(r.status).toBe(200);
    expect(await places(f.all)).toEqual(['unpinned', 'unpinned', 'unpinned', 'unpinned', 'unpinned', 'unpinned']);
  });

  it('the state the user was in: the leader already off the board, then Pin to Satellite', async () => {
    const f = await family();
    await placeExactly([f.leader], null);
    expect(await places(f.all)).toEqual(['unpinned', 'focus', 'focus', 'focus', 'satellite', 'unpinned']);
    const r = await api('POST', '/api/focus/batch', { task_ids: [f.leader], tier: 'satellite' });
    expect(r.status).toBe(200);
    expect(r.data.changed).toEqual([f.leader, f.workerA, f.deep, f.workerB]);
    // The worker that was off the board is never pinned by the move.
    expect(await places(f.all)).toEqual(['satellite', 'satellite', 'satellite', 'satellite', 'satellite', 'unpinned']);
  });

  it('PUT /api/focus/tasks/:id/tier (a drag in the list)', async () => {
    const f = await family();
    const tier = (await api('POST', '/api/focus/tiers', { label: 'Later' })).data.tier.id as string;
    const r = await api('PUT', `/api/focus/tasks/${f.leader}/tier`, { tier });
    expect(r.status).toBe(200);
    expect(await places(f.all)).toEqual([tier, tier, tier, tier, tier, 'unpinned']);
  });

  it('PATCH /api/tasks/:id focus_tier and pinned:false (an agent\'s task_update)', async () => {
    const f = await family();
    expect((await api('PATCH', `/api/tasks/${f.leader}`, { focus_tier: 'satellite' })).status).toBe(200);
    expect(await places(f.all)).toEqual(['satellite', 'satellite', 'satellite', 'satellite', 'satellite', 'unpinned']);
    expect((await api('PATCH', `/api/tasks/${f.leader}`, { pinned: false })).status).toBe(200);
    expect(await places(f.all)).toEqual(['unpinned', 'unpinned', 'unpinned', 'unpinned', 'unpinned', 'unpinned']);
  });

  it('the phone\'s /api/v1 routes: unpin, pin, move', async () => {
    const f = await family();
    expect((await api('DELETE', `/api/v1/focus/tasks/${f.workerA}`)).status).toBe(200);
    expect(await places(f.all)).toEqual(['focus', 'unpinned', 'focus', 'unpinned', 'satellite', 'unpinned']);
    // Pinned again (in Satellite): nothing under it is on the board, so nothing follows.
    expect((await api('POST', `/api/v1/focus/tasks/${f.workerA}`)).status).toBe(200);
    expect(await places(f.all)).toEqual(['focus', 'satellite', 'focus', 'unpinned', 'satellite', 'unpinned']);
    expect((await api('PUT', `/api/v1/focus/tasks/${f.leader}/tier`, { tier: 'satellite' })).status).toBe(200);
    expect(await places(f.all)).toEqual(['satellite', 'satellite', 'satellite', 'unpinned', 'satellite', 'unpinned']);
  });

  it('moving a subtask moves what is under it, never its leader or its siblings', async () => {
    const f = await family();
    await api('POST', '/api/focus/batch', { task_ids: [f.workerA], tier: null });
    expect(await places(f.all)).toEqual(['focus', 'unpinned', 'focus', 'unpinned', 'satellite', 'unpinned']);
  });

  it('family:false moves only the tasks named, and a bad value is refused', async () => {
    const f = await family();
    const r = await api('POST', '/api/focus/batch', { task_ids: [f.leader], tier: null, family: false });
    expect(r.data.changed).toEqual([f.leader]);
    expect(await places(f.all)).toEqual(['unpinned', 'focus', 'focus', 'focus', 'satellite', 'unpinned']);
    const bad = await api('POST', '/api/focus/batch', { task_ids: [f.leader], tier: 'focus', family: 'no' });
    expect(bad.status).toBe(400);
    expect(bad.data.error).toMatch(/family must be a boolean/);
  });
});

describe('experiment off', () => {
  it('only the task named moves, as before', async () => {
    await setSwitch(false);
    try {
      const f = await family();
      await api('DELETE', `/api/focus/tasks/${f.leader}`);
      expect(await places(f.all)).toEqual(['unpinned', 'focus', 'focus', 'focus', 'satellite', 'unpinned']);
      await api('POST', '/api/focus/batch', { task_ids: [f.workerA], tier: 'satellite' });
      expect(await places(f.all)).toEqual(['unpinned', 'satellite', 'focus', 'focus', 'satellite', 'unpinned']);
    } finally {
      await setSwitch(true);
    }
  });
});
