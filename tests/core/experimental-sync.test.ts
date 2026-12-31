import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('experimental-sync'));
import { WALNUT_HOME } from '../../src/constants.js';
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js';
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { updateConfig } from '../../src/core/config-manager.js';
import { _readSwitchesForTesting, syncUserStatuses, stopUserStatusSync } from '../../src/core/user-status-sync.js';
import { switchEpoch } from '../../src/core/switch-epoch.js';
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental.js';

beforeEach(async () => { stopUserStatusSync(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });
afterAll(async () => { stopUserStatusSync(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

async function team() {
  const p = (await addTask({ title: 'Leader' })).task;
  const m = (await addTask({ title: 'Nested leader', parent_task_id: p.id })).task;
  const w = (await addTask({ title: 'Worker', parent_task_id: m.id })).task;
  for (const t of [p, m, w]) {
    const sid = `session-${t.id}`;
    await createSessionRecord(sid, t.id);
    await updateTaskRaw(t.id, { phase: 'IN_PROGRESS', session_id: sid }, { emitEvent: false, push: false });
    await updateSessionRecord(sid, { process_status: t.id === w.id ? 'running' : 'idle' });
  }
  return { p, m, w };
}

describe('experimental stored status across a tree', () => {
  it('the same pass updates every ancestor, and disabling restores the old rule', async () => {
    const { p, m, w } = await team();
    await syncUserStatuses(null);
    expect((await getTask(p.id)).user_status?.state).toBe('waiting');
    await updateConfig({ experimental: { leader_status_follows_workers: true } });
    await syncUserStatuses(new Set([w.id]));
    for (const t of [p, m, w]) expect((await getTask(t.id)).user_status?.state).toBe('working');
    await updateSessionRecord(`session-${w.id}`, { process_status: 'idle' });
    await updateTask(w.id, { phase: 'WAITING', wait_until: new Date(Date.now() + 60_000).toISOString() });
    await syncUserStatuses(new Set([w.id]));
    for (const t of [p, m, w]) expect((await getTask(t.id)).user_status?.state).toBe('waiting');
    await updateConfig({ experimental: { leader_status_follows_workers: false } });
    await updateSessionRecord(`session-${w.id}`, { process_status: 'running' });
    await syncUserStatuses(null);
    expect((await getTask(w.id)).user_status?.state).toBe('working');
    expect((await getTask(p.id)).user_status?.state).toBe('waiting');
  });

  it('with the experiment off a pass reads the statuses as they were before it, as today', async () => {
    const { p, m, w } = await team();
    await syncUserStatuses(null);
    await updateSessionRecord(`session-${w.id}`, { process_status: 'idle' });
    await updateTaskRaw(w.id, { phase: 'NEED_ACTION', status_report: { state: 'needs', ask: 'Approve the post', at: new Date().toISOString() } }, { emitEvent: false, push: false });
    await syncUserStatuses(null);
    expect((await getTask(w.id)).user_status?.state).toBe('needs');
    // One level per pass (rollUpAsks reads the stored child): the leader above has no ask yet.
    expect((await getTask(m.id)).user_status?.asks ?? []).toEqual([]);
    await syncUserStatuses(null);
    expect((await getTask(m.id)).user_status?.asks).toEqual([expect.objectContaining({ id: w.id })]);
    expect((await getTask(p.id)).user_status?.asks ?? []).toEqual([]);
  });

  it('asks propagate with their owner and completion becomes a result to read', async () => {
    const { p, m, w } = await team();
    await updateConfig({ experimental: { leader_status_follows_workers: true } });
    await updateSessionRecord(`session-${w.id}`, { process_status: 'idle' });
    await updateTaskRaw(w.id, { phase: 'NEED_ACTION', status_report: { state: 'needs', ask: 'Approve the post', at: new Date().toISOString() } }, { emitEvent: false, push: false });
    await syncUserStatuses(new Set([w.id]));
    for (const t of [p, m]) {
      const status = (await getTask(t.id)).user_status;
      expect(status?.state).toBe('needs');
      expect(status?.asks).toEqual([expect.objectContaining({ id: w.id, ask: 'Approve the post' })]);
    }
    await updateTask(w.id, { phase: 'COMPLETE' });
    await syncUserStatuses(new Set([w.id]));
    expect((await getTask(m.id)).user_status).toMatchObject({ state: 'waiting', kind: 'lead' });
    expect((await getTask(p.id)).user_status).toMatchObject({ state: 'read', toRead: 'result', category: 'close' });
    expect((await getTask(p.id)).phase).toBe('IN_PROGRESS');
  });
});

describe('the switch epoch on a config change', () => {
  beforeEach(async () => { await fs.mkdir(WALNUT_HOME, { recursive: true }); });

  it('a change that moves no switch keeps every kept view, one that does drops them', async () => {
    await updateConfig({ experimental: { threads_feed_stable: false } });
    await _readSwitchesForTesting();
    const before = switchEpoch();
    await updateConfig({ favorites: { projects: ['garden'] } } as never);
    await _readSwitchesForTesting();
    await _readSwitchesForTesting();
    expect(switchEpoch()).toBe(before);
    // Its setter (org/thread-feed-switch.ts) does not move the epoch itself: the sync's reading must.
    await updateConfig({ experimental: { threads_feed_stable: true } });
    await _readSwitchesForTesting();
    expect(switchEpoch()).toBeGreaterThan(before);
    const on = switchEpoch();
    await updateConfig({ experimental: { threads_feed_stable: false } });
    await _readSwitchesForTesting();
    expect(switchEpoch()).toBeGreaterThan(on);
  });

  it('with every experiment on, the same config read again moves nothing', async () => {
    await updateConfig({ experimental: Object.fromEntries(EXPERIMENTAL_FEATURES.map((f) => [f.id, true])) as never });
    // The first readings record the moments a switch came on (experimental_on), a change of their own.
    for (let i = 0; i < 3; i++) await _readSwitchesForTesting();
    const before = switchEpoch();
    for (let i = 0; i < 3; i++) await _readSwitchesForTesting();
    expect(switchEpoch()).toBe(before);
  });

  it('the sync reads its switches from the fields the epoch compares, and no other', async () => {
    const src = await fs.readFile(new URL('../../src/core/user-status-sync.ts', import.meta.url), 'utf8');
    const start = src.indexOf('export async function syncHoldingAck(');
    const end = src.indexOf('switchesReadFrom(JSON.stringify(', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const fields = new Set([...src.slice(start, end).replace(/\/\/.*$/gm, '').matchAll(/\bconfig\??\.(\w+)/g)].map((m) => m[1]));
    // A switch read from another field: add that field to what switchesReadFrom is given, then here.
    expect([...fields].sort()).toEqual(['experimental', 'experimental_on']);
  });
});
