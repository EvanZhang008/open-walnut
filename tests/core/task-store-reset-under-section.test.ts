/**
 * A store reset under a write still in flight (a test's `_resetForTesting` while the test before
 * it left a write on the lock) never leaves the write lock waiting for itself.
 *
 * The write took its place on the lock before the reset; its body runs after it, on a store that
 * is not initialized, and its first read asks for the init. The init's own locked steps wait for
 * the lock, which that write holds: when the write waited for the shared init there, each waited
 * for the other, and every reader and writer after them waited too (2026-12-14: 46 tests of
 * tests/providers/claude-code-session.test.ts timed out behind one such write, on 4 of 5 runs).
 * Now a write section's body runs the init itself, its locked steps under the lock it holds
 * (task-manager.ts ensureInit, initLocked).
 *
 * A wait for itself shows here as a test that never ends (the runner's timeout): nothing in this
 * file waits on a clock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-reset-under-section'));

import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';

/** What a test does between two tests: the connection closed, the store's state forgotten. */
function resetStore(): void {
  taskDb.closeDb();
  tm._resetForTesting();
}

const titles = async (): Promise<string[]> => (await tm.listTasks()).map((t) => t.title).sort();

describe('a store reset while a write section is in flight', () => {
  beforeEach(async () => {
    resetStore();
    // A store that was initialized once, with nothing left on the lock, then reset: what a test starts on.
    for (const t of await tm.listTasks()) await tm.deleteTask(t.id);
    resetStore();
  });

  it('a write placed on the lock before the reset ends, and so does the next writer', async () => {
    const { task } = await tm.addTask({ title: 'first' });
    // The test before left this write in flight: its place on the lock is taken now, its body runs after the reset.
    const stray = tm.updateTask(task.id, { title: 'second' });
    resetStore();
    const next = tm.addTask({ title: 'third' });

    await Promise.all([stray, next]);

    expect(await titles()).toEqual(['second', 'third']);
    expect(tm._initializedForTesting()).toBe(true);
    // Self-check: the write's body did ask for the init from inside its section (else this test
    // shows nothing about a section that meets a store not initialized).
    expect(tm._storeStatsForTesting().initsInsideSection).toBeGreaterThanOrEqual(1);
  });

  it('several writes in flight and several writers after the reset all end, in their order on the lock', async () => {
    const made = await Promise.all(['a', 'b', 'c'].map((title) => tm.addTask({ title })));
    const strays = made.map(({ task }, i) => tm.updateTask(task.id, { title: `stray ${i}` }));
    resetStore();
    const after = ['x', 'y'].map((title) => tm.addTask({ title }));

    await Promise.all([...strays, ...after]);

    expect(await titles()).toEqual(['stray 0', 'stray 1', 'stray 2', 'x', 'y']);
  });

  it('a second reset under the writes the first one left still ends them all', async () => {
    const { task } = await tm.addTask({ title: 'first' });
    const stray = tm.updateTask(task.id, { title: 'second' });
    resetStore();
    const between = tm.addTask({ title: 'between' });
    resetStore();
    const last = tm.addTask({ title: 'last' });

    await Promise.all([stray, between, last]);

    expect(await titles()).toEqual(['between', 'last', 'second']);
  });

  it('every read a section placed before the reset makes in its body ends', async () => {
    const { task } = await tm.addTask({ title: 'kept' });
    const read: string[] = [];
    // Placed now, its body runs after the reset: each of these asks for the init first.
    const stray = tm._writeSectionForTesting(async () => {
      read.push((await tm.getTask(task.id)).title);
      read.push(...(await titles()));
    });
    resetStore();

    await stray;

    expect(read).toEqual(['kept', 'kept']);
    expect(tm._storeStatsForTesting().initsInsideSection).toBeGreaterThanOrEqual(1);
  });

  it('reads side by side in one section share one init: its locked steps never run two at once', async () => {
    const { task } = await tm.addTask({ title: 'kept' });
    let read: [string, string[], string[]] | undefined;
    const stray = tm._writeSectionForTesting(async () => {
      read = await Promise.all([tm.getTask(task.id).then((t) => t.title), titles(), titles()]);
    });
    resetStore();

    await stray;

    expect(read).toEqual(['kept', ['kept'], ['kept']]);
    expect(tm._storeStatsForTesting().initsInsideSection).toBe(1);
  });

  it('work a section started and did not wait for is outside it once its body ended: it shares the init', async () => {
    await tm.addTask({ title: 'kept' });
    let go!: () => void;
    const gate = new Promise<void>((resolve) => { go = resolve; });
    let left!: Promise<string[]>;
    // Started in the section's body, run after it: it carries the section's context, not its lock.
    await tm._writeSectionForTesting(async () => { left = gate.then(() => titles()); });
    resetStore();
    go();

    expect(await left).toEqual(['kept']);
    // An init of its own there would run its locked steps with no lock.
    expect(tm._storeStatsForTesting().initsInsideSection).toBe(0);
  });

  it('with no reset under a write, no section runs the init: a writer waits for it before its section', async () => {
    // The first writer on a store not initialized, and readers beside it.
    const writes = [tm.addTask({ title: 'one' }), tm.addTask({ title: 'two' })];
    const reads = [tm.listTasks(), tm.listTasks()];
    await Promise.all([...writes, ...reads]);

    expect(await titles()).toEqual(['one', 'two']);
    expect(tm._storeStatsForTesting().initsInsideSection).toBe(0);
  });
});
