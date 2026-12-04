/**
 * A session's error card retires when its task completes, even when its producer did not name
 * the task (2026-12-04: a parked delivery's card carried only its session id, so the sender
 * closing that task retired nothing and the sessions health alarm stayed red).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createSessionErrorCards } from '../../../src/core/notifications/session-error-cards.js';

function setup(tasks: Record<string, string> = {}, done: string[] = []) {
  const recovered: string[][] = [];
  const taskOfSession = vi.fn(async (sid: string) => tasks[sid] ?? null);
  const cards = createSessionErrorCards({
    taskOfSession,
    taskDone: async (tid) => done.includes(tid),
    publishRecovery: (keys) => { recovered.push(keys); },
  });
  return { cards, recovered, taskOfSession };
}

describe('session error cards', () => {
  it('a card raised without its task is retired by that task completing (the task is read from the session)', async () => {
    const { cards, recovered, taskOfSession } = setup({ 'sid-a': 'task-1' });
    expect(await cards.markFailing(cards.keyOf('sid-a'))).toEqual({ taskId: 'task-1', stands: true });
    expect(taskOfSession).toHaveBeenCalledWith('sid-a');
    cards.recover(undefined, 'task-1', { taskMovedOn: true });
    expect(recovered).toEqual([['session:sid-a']]);
    expect(cards.isFailing('session:sid-a')).toBe(false);
  });

  it('a producer that names the task is not looked up', async () => {
    const { cards, recovered, taskOfSession } = setup();
    expect(await cards.markFailing('session:sid-b', 'task-2')).toEqual({ taskId: 'task-2', stands: true });
    expect(taskOfSession).not.toHaveBeenCalled();
    cards.recover(undefined, 'task-2', { taskMovedOn: true });
    expect(recovered).toEqual([['session:sid-b']]);
  });

  it('a clean result of the session itself retires it, and the task completing later retires nothing twice', async () => {
    const { cards, recovered } = setup({ 'sid-c': 'task-3' });
    await cards.markFailing('session:sid-c');
    cards.recover('sid-c', 'task-3');
    cards.recover(undefined, 'task-3', { taskMovedOn: true });
    expect(recovered).toEqual([['session:sid-c']]);
  });

  it('a clean result that lands during the task lookup: the card does not stand (not published) and no link is left', async () => {
    let release: (v: string) => void = () => {};
    const cards = createSessionErrorCards({
      taskOfSession: () => new Promise<string>((r) => { release = r; }),
      taskDone: async () => false,
      publishRecovery: () => {},
    });
    const marking = cards.markFailing('session:sid-d');
    cards.recover('sid-d', undefined);
    release('task-4');
    expect(await marking).toEqual({ taskId: 'task-4', stands: false });
    expect(cards.sessionsOf('task-4')).toBeUndefined();
  });

  it('a card raised after its task already completed does not stand: its completion retire ran before it existed', async () => {
    const { cards } = setup({ 'sid-f': 'task-6' }, ['task-6']);
    expect(await cards.markFailing('session:sid-f')).toEqual({ taskId: 'task-6', stands: false });
    expect(cards.isFailing('session:sid-f')).toBe(false);
    expect(cards.sessionsOf('task-6')).toBeUndefined();
  });

  it('a task-keyed start failure retires on its task moving on, with no lookup', async () => {
    const { cards, recovered, taskOfSession } = setup();
    expect(await cards.markFailing('task:task-5')).toEqual({ taskId: undefined, stands: true });
    expect(taskOfSession).not.toHaveBeenCalled();
    cards.recover(undefined, 'task-5', { taskMovedOn: true });
    expect(recovered).toEqual([['task:task-5']]);
  });

  it('a lookup that fails leaves the card failing for its own next clean result', async () => {
    const cards = createSessionErrorCards({ taskOfSession: async () => { throw new Error('db'); }, taskDone: async () => false, publishRecovery: () => {} });
    expect(await cards.markFailing('session:sid-e')).toEqual({ taskId: undefined, stands: true });
    expect(cards.isFailing('session:sid-e')).toBe(true);
  });
});

describe('ratchet: every session card in the server goes through session-error-cards', () => {
  // A second tracker or a hand-kept task map for session keys is how a card lost its task before:
  // any new place that marks a `session:` / `task:` key failing must call sessionErrorCards.
  const src = fs.readFileSync(path.join(__dirname, '../../../src/web/server.ts'), 'utf8');
  it('no session or task key is observed outside sessionErrorCards', () => {
    const offenders = src.split('\n').filter((l) =>
      /startsWith\('(session|task):'\)/.test(l) && /\.observe\(/.test(l) && !/sessionErrorCards\./.test(l));
    expect(offenders).toEqual([]);
    expect(src).not.toMatch(/failingSessionsByTask/);
  });
});
