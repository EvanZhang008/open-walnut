/**
 * src/core/task-cache-rows.ts on its own: what a frozen cached task refuses, the cache's copy of a
 * written task, and the one log line a write to a frozen task leaves in production.
 */
import { describe, it, expect, vi } from 'vitest';
import { log } from '../../src/logging/index.js';
import {
  cachedCopyOf, cloneOf, freezeCachedTask, isFrozenWriteError, noteFrozenWriteError, sourceOf, unchangedFingerprint,
} from '../../src/core/task-cache-rows.js';
import type { Task } from '../../src/core/types.js';

const task = (): Task => ({ id: 't1', title: 'a', tags: ['label:x'], ext: { svc: { n: 1 } }, session_ids: [] } as unknown as Task);

describe('a frozen cached task', () => {
  it('refuses every in-place change, top level and nested', () => {
    const t = freezeCachedTask(task(), ['fp']);
    expect(() => { (t as { title: string }).title = 'b'; }).toThrow(TypeError);
    expect(() => (t.tags as string[]).push('label:y')).toThrow(TypeError);
    expect(() => { ((t as { ext: { svc: { n: number } } }).ext.svc).n = 2; }).toThrow(TypeError);
    expect(() => { delete (t as { ext?: unknown }).ext; }).toThrow(TypeError);
    expect(() => Object.assign(t, { title: 'c' })).toThrow(TypeError);
  });

  it('a clone is unchanged only while every own field is the source\'s and the shadow names its fingerprint', () => {
    const fp = ['fp'];
    const source = freezeCachedTask(task(), fp);
    const clone = cloneOf(source);
    expect(sourceOf(clone)).toBe(source);
    expect(unchangedFingerprint(clone, fp)).toBe(fp);
    expect(unchangedFingerprint(clone, ['fp'])).toBeUndefined(); // another array: another commit
    (clone as { title: string }).title = 'a';
    expect(unchangedFingerprint(clone, fp)).toBe(fp);
    (clone as { title: string }).title = 'b';
    expect(unchangedFingerprint(clone, fp)).toBeUndefined();
    const added = cloneOf(source);
    (added as { extra?: number }).extra = 1;
    expect(unchangedFingerprint(added, fp)).toBeUndefined();
    expect(unchangedFingerprint({ ...source }, fp)).toBeUndefined(); // no clone source
    // A field renamed: its last key deleted and another added holding the very same value.
    const renamed = cloneOf(source) as unknown as Record<string, unknown>;
    const last = renamed.session_ids;
    delete renamed.session_ids;
    renamed.other_ids = last;
    expect(Object.values(renamed)).toEqual(Object.values(source));
    expect(unchangedFingerprint(renamed as unknown as Task, fp)).toBeUndefined();
  });

  it('a task holding a value freezing cannot hold still (a Date) is never judged unchanged', () => {
    const fp = ['fp']
    const source = freezeCachedTask({ ...task(), due: new Date(0) } as unknown as Task, fp)
    expect(unchangedFingerprint(cloneOf(source), fp)).toBeUndefined()
  })

  it('the cache\'s copy of a written task never freezes the caller\'s objects', () => {
    const mine = task();
    const copy = cachedCopyOf(mine, ['fp']);
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Object.isFrozen(copy.tags)).toBe(true);
    expect(copy.tags).not.toBe(mine.tags);
    (mine.tags as string[]).push('label:mine');
    expect(copy.tags).toEqual(['label:x']);
  });
});

describe('a write to a frozen task in production', () => {
  it('is logged as one line naming the frozen task store, with the stack', () => {
    const spy = vi.spyOn(log.task, 'error').mockImplementation(() => {});
    let err: unknown;
    try { (freezeCachedTask(task(), undefined).tags as string[]).push('x'); } catch (e) { err = e; }
    expect(isFrozenWriteError(err)).toBe(true);
    noteFrozenWriteError(err, 'test');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]![0])).toMatch(/^frozen task store:/);
    expect(String((spy.mock.calls[0]![1] as { stack: string }).stack)).toContain('task-cache-rows.test');
    noteFrozenWriteError(new TypeError('x is not a function'), 'test');
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
