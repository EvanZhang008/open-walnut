/**
 * A task's pinned subtasks go where it goes (src/core/pin-family.ts), through every pin write
 * of the task store: togglePin, setFocusTier, setPinTierBulk and followPinMove (the drain of
 * a queued write). Behind the `pin_family_moves` experiment: off, only the task named moves.
 *
 * 2026-12-07: a leader unpinned from the task menu left its three open workers in Focus.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import {
  addTask, getTask, togglePin, setFocusTier, completeTask, getTierSplit,
  createCustomTier, setPinTierBulk, followPinMove,
  _resetForTesting as resetTaskManager,
} from '../../src/core/task-manager.js';
import { updateConfig } from '../../src/core/config-manager.js';
import { closeDb } from '../../src/core/task-db.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { WALNUT_HOME } from '../../src/constants.js';

async function rmWalnutHome(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    try {
      await fs.rm(WALNUT_HOME, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

async function setSwitch(on: boolean): Promise<void> {
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  await updateConfig({ experimental: { pin_family_moves: on } } as never);
}

beforeEach(async () => {
  closeDb();
  resetTaskManager();
  await rmWalnutHome();
  await setSwitch(true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  bus.clear();
  closeDb();
  await rmWalnutHome();
});

async function make(title: string, parent?: string): Promise<string> {
  const { task } = await addTask({ title, project: 'Marina', ...(parent ? { parent_task_id: parent } : {}) });
  return task.id;
}

/** Where a task sits: 'unpinned', or its stored tier ('satellite' when none). */
async function place(id: string): Promise<string> {
  const task = await getTask(id);
  return task.pinned ? task.focus_tier ?? 'satellite' : 'unpinned';
}

/** A leader in Focus with two workers and a worker's worker there too. */
async function focusFamily() {
  const leader = await make('Leader');
  const workerA = await make('Worker A', leader);
  const workerB = await make('Worker B', leader);
  const deep = await make('Deep worker', workerA);
  await setPinTierBulk([leader, workerA, workerB, deep], 'focus', { family: false });
  return { leader, workerA, workerB, deep };
}

describe('the family follows a pin write', () => {
  it('togglePin: unpinning a leader unpins its pinned subtasks and compacts the rest', async () => {
    const other = await make('Other');
    await setPinTierBulk([other], 'focus');
    const { leader, workerA, workerB, deep } = await focusFamily();
    const after = await make('After');
    await setPinTierBulk([after], 'focus');

    const result = await togglePin(leader);

    expect(result.pinned).toBe(false);
    for (const id of [leader, workerA, workerB, deep]) expect(await place(id)).toBe('unpinned');
    expect(result.pinned_tasks).toEqual([other, after]);
    expect((await getTask(other)).pin_order).toBe(0);
    expect((await getTask(after)).pin_order).toBe(1);
  });

  it('the state the user was in: a leader off the board, pinned again, brings its Focus workers to its tier', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();
    await setPinTierBulk([leader], null, { family: false });
    const unpinned = await make('Unpinned worker', leader);

    const result = await togglePin(leader);

    // A plain pin lands in Satellite, and the workers that were in Focus come with it.
    for (const id of [leader, workerA, workerB, deep]) expect(await place(id)).toBe('satellite');
    // A worker that was off the board is never pinned by the move.
    expect(await place(unpinned)).toBe('unpinned');
    expect(result.pinned_tasks.sort()).toEqual([leader, workerA, workerB, deep].sort());
  });

  it('setFocusTier: every pinned subtask goes to the new tier, whatever tier it sat in', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();
    const custom = (await createCustomTier('Later')).tier.id;
    await setPinTierBulk([workerB], custom, { family: false });
    const unpinned = await make('Unpinned worker', leader);

    const split = await setFocusTier(leader, 'satellite');

    for (const id of [leader, workerA, workerB, deep]) expect(await place(id)).toBe('satellite');
    expect(await place(unpinned)).toBe('unpinned');
    expect(split.focus_tasks).toEqual([]);
    expect(split.custom_tier_tasks[custom]).toEqual([]);
  });

  it('setPinTierBulk: one write moves the task and its family, and reports them changed', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();
    const emit = vi.spyOn(bus, 'emit');

    const { changed, failed } = await setPinTierBulk([leader], null);

    expect(failed).toEqual([]);
    expect(changed.map((t) => t.id)).toEqual([leader, workerA, deep, workerB]);
    // One pin-scoped event per task that moved: the page and a replica hear of each.
    const updates = emit.mock.calls.filter(([name]) => name === EventNames.TASK_UPDATED);
    expect(updates.map(([, data]) => (data as { task: { id: string } }).task.id)).toEqual([leader, workerA, deep, workerB]);
    for (const [, data] of updates) expect((data as { fields: string[] }).fields).toEqual(['pinned', 'pin_order', 'focus_tier']);
    expect((await getTierSplit()).pinned_tasks).toEqual([]);
  });

  it('a completed subtask that is still pinned goes along: its card never stays behind', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();
    await completeTask(workerA);

    await setFocusTier(leader, 'satellite');
    for (const id of [leader, workerA, workerB, deep]) expect(await place(id)).toBe('satellite');

    await setPinTierBulk([leader], null);
    for (const id of [leader, workerA, workerB, deep]) expect(await place(id)).toBe('unpinned');
    // Off the board it cannot be pinned again (no new pin on a completed task): an Undo
    // names it and hears that, and the rest still go back.
    const undo = await setPinTierBulk([leader, workerA, deep, workerB], 'satellite', { family: false });
    expect(undo.failed).toEqual([{ id: workerA, ok: false, error: 'complete' }]);
    expect(await place(workerA)).toBe('unpinned');
    for (const id of [leader, workerB, deep]) expect(await place(id)).toBe('satellite');
  });

  it('a write that leaves the task where it is moves nobody', async () => {
    const { leader, workerA, workerB } = await focusFamily();
    const custom = (await createCustomTier('Later')).tier.id;
    await setPinTierBulk([workerA], custom, { family: false });
    const emit = vi.spyOn(bus, 'emit');

    // The same tier again: a folder's "pin all to Focus" on a task already there, an agent
    // writing its own tier twice, the tier write of a drag inside the tier.
    expect((await setPinTierBulk([leader], 'focus')).changed).toEqual([]);
    await setFocusTier(leader, 'focus');
    expect(await place(workerA)).toBe(custom);
    expect(await place(workerB)).toBe('focus');

    // An unpin of a task that is off the board already.
    const lone = await make('Off the board');
    const kid = await make('Its pinned subtask', lone);
    await setPinTierBulk([kid], 'focus');
    emit.mockClear();
    expect((await setPinTierBulk([lone], null)).changed).toEqual([]);
    expect(await place(kid)).toBe('focus');
    expect(emit.mock.calls.filter(([name]) => name === EventNames.TASK_UPDATED)).toEqual([]);
  });

  it('moving a subtask moves what is under it, never its parent or its siblings', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();

    await setPinTierBulk([workerA], 'satellite');

    expect(await place(workerA)).toBe('satellite');
    expect(await place(deep)).toBe('satellite');
    expect(await place(leader)).toBe('focus');
    expect(await place(workerB)).toBe('focus');
  });

  it('a named task that cannot be pinned takes no family along', async () => {
    const leader = await make('Leader');
    const worker = await make('Worker', leader);
    await setPinTierBulk([worker], 'satellite');
    await completeTask(leader);

    const { changed, failed } = await setPinTierBulk([leader], 'focus');

    expect(failed).toEqual([{ id: leader, ok: false, error: 'complete' }]);
    expect(changed).toEqual([]);
    expect(await place(worker)).toBe('satellite');
  });

  it('family:false moves exactly the tasks named', async () => {
    const { leader, workerA, workerB } = await focusFamily();

    await setPinTierBulk([leader, workerA], 'satellite', { family: false });

    expect(await place(leader)).toBe('satellite');
    expect(await place(workerA)).toBe('satellite');
    expect(await place(workerB)).toBe('focus');
  });

  it('a move and its Undo: each subtask goes back to the tier it was in', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();
    const custom = (await createCustomTier('Later')).tier.id;
    await setPinTierBulk([workerB], custom, { family: false });

    const { changed } = await setPinTierBulk([leader], 'satellite');
    expect(changed.map((t) => t.id)).toEqual([leader, workerA, deep, workerB]);
    // Undo, as the page sends it: one exact write per place the tasks came from.
    await setPinTierBulk([leader, workerA, deep], 'focus', { family: false });
    await setPinTierBulk([workerB], custom, { family: false });

    for (const id of [leader, workerA, deep]) expect(await place(id)).toBe('focus');
    expect(await place(workerB)).toBe(custom);
  });

  it('followPinMove: a write that moved the task itself brings the family after', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();
    // The drain of a queued write moved the leader's own row.
    await setPinTierBulk([leader], null, { family: false });

    const followers = await followPinMove(leader);

    expect(followers.map((t) => t.id)).toEqual([workerA, deep, workerB]);
    for (const id of [workerA, workerB, deep]) expect(await place(id)).toBe('unpinned');
    // Nothing left to follow: a second call changes nothing.
    expect(await followPinMove(leader)).toEqual([]);
  });
});

describe('experiment off: only the task named moves', () => {
  beforeEach(async () => { await setSwitch(false); });

  it('togglePin, setFocusTier and setPinTierBulk leave the family', async () => {
    const { leader, workerA, workerB, deep } = await focusFamily();

    await setFocusTier(leader, 'satellite');
    expect(await place(workerA)).toBe('focus');
    await setPinTierBulk([leader], 'focus');
    await togglePin(leader);
    expect(await place(leader)).toBe('unpinned');
    for (const id of [workerA, workerB, deep]) expect(await place(id)).toBe('focus');

    expect(await followPinMove(leader)).toEqual([]);
    for (const id of [workerA, workerB, deep]) expect(await place(id)).toBe('focus');
  });
});
