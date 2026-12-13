/**
 * src/core/task-cache-rows.ts on its own: what a frozen cached task refuses, the cache's copy of a
 * written task, and the one log line a write to a frozen task leaves in production.
 */
import { describe, it, expect, vi } from 'vitest';
import { log } from '../../src/logging/index.js';
import {
  cachedCopyOf, cloneOf, freezeCachedTask, isFrozenWriteError, noteFrozenWriteError, sameShallow, sourceOf, unchangedFingerprint,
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

  it('a value that came in frozen on the outside only is frozen all the way down', () => {
    // Object.isFrozen says nothing of the children: a shallow-frozen ext with a mutable child
    // once kept that child writable while the task was judged by identity.
    const svc = { n: 1 };
    const t = freezeCachedTask({ ...task(), ext: Object.freeze({ svc }) } as unknown as Task, ['fp']);
    expect(() => { svc.n = 2; }).toThrow(TypeError);
    expect((t as unknown as { ext: { svc: { n: number } } }).ext.svc.n).toBe(1);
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

describe('the wording of a write to a frozen object', () => {
  // Written down from `bun -e` on Bun 1.4.4 (JavaScriptCore, what production runs) and Node 24 (V8),
  // for: assign to a field (an array slot; push, sort, splice, reverse, fill are the same), add a
  // property, delete one (pop), set an array's length, redefine a property.
  const BUN = [
    'Attempted to assign to readonly property.',
    'Attempting to define property on object that is not extensible.',
    'Unable to delete property.',
    'Array length is not writable',
    'Attempting to change value of a readonly property.',
  ];
  const V8 = [
    "Cannot assign to read only property 'a' of object '#<Object>'",
    "Cannot assign to read only property '0' of object '[object Array]'",
    'Cannot add property b, object is not extensible',
    'Cannot add property 1, object is not extensible',
    "Cannot delete property 'a' of #<Object>",
    "Cannot delete property '1' of [object Array]",
    "Cannot assign to read only property 'length' of object '[object Array]'",
    'Cannot redefine property: a',
  ];

  it('is recognized in both engines\' words, and only in a TypeError', () => {
    for (const message of [...BUN, ...V8]) expect(isFrozenWriteError(new TypeError(message)), message).toBe(true);
    for (const message of ['x is not a function', "Cannot read properties of undefined (reading 'tags')", 'the cache dir is not writable']) {
      expect(isFrozenWriteError(new TypeError(message)), message).toBe(false);
    }
    expect(isFrozenWriteError(new Error(BUN[0]))).toBe(false);
  });

  it('is recognized as this engine throws it, for every kind of write', () => {
    const thrown = (write: () => void): unknown => { try { write(); } catch (e) { return e; } return undefined; };
    // Two tags out of order: sorting one frozen element writes nothing, and so throws nothing.
    const t = freezeCachedTask({ ...task(), tags: ['label:b', 'label:a'] } as unknown as Task, undefined) as unknown as { title: string; tags: string[]; ext: Record<string, unknown>; extra?: number };
    for (const write of [
      () => { t.title = 'b'; }, () => t.tags.push('y'), () => t.tags.sort(), () => t.tags.splice(0, 1), () => t.tags.pop(),
      () => { t.tags.length = 0; }, () => { t.extra = 1; }, () => { delete (t as { ext?: unknown }).ext; }, () => { t.ext.y = 1; },
      () => Object.assign(t.ext, { y: 1 }), () => Object.defineProperty(t, 'title', { value: 'c' }),
    ]) {
      const err = thrown(write);
      expect(isFrozenWriteError(err), String(err)).toBe(true);
    }
  });
});

describe('the named line', () => {
  it('is logged once per error, whichever catches pass it on, naming the line that wrote', () => {
    const spy = vi.spyOn(log.task, 'error').mockImplementation(() => {});
    let err: unknown;
    try { (freezeCachedTask(task(), undefined).tags as string[]).push('x'); } catch (e) { err = e; }
    expect(noteFrozenWriteError(err, 'the write lock')).toBe(true);
    expect(noteFrozenWriteError(err, 'the route')).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    const meta = spy.mock.calls[0]![1] as { where: string; frame: string };
    expect(meta.where).toBe('the write lock');
    expect(meta.frame).toContain('task-cache-rows.test');
    spy.mockRestore();
  });

  it('comes from a warn or error line that carries only the message (a tick\'s catch), once', () => {
    const spy = vi.spyOn(log.task, 'error').mockImplementation(() => {});
    let err: unknown;
    // A property added: wording no test above has logged an error with (a minute's worth is remembered).
    try { (freezeCachedTask(task(), undefined) as { extra?: number }).extra = 1; } catch (e) { err = e; }
    const message = (err as Error).message;
    // A tick's catch that logged only the words.
    log.web.warn('a watcher tick failed', { error: `while filing: ${message}` });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]![0])).toMatch(/^frozen task store:/);
    expect((spy.mock.calls[0]![1] as { where: string }).where).toBe('web: a watcher tick failed');
    // An Error in the meta is that error, named once.
    log.web.error('another tick failed', { err });
    expect(spy).toHaveBeenCalledTimes(2);
    log.web.error('and again', { err });
    expect(spy).toHaveBeenCalledTimes(2);
    // Unrelated lines are left alone.
    log.web.warn('a tick failed', { error: 'x is not a function' });
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe('sameShallow', () => {
  it('reads a clone of a frozen task as it, either way round, and a changed or renamed field as not', () => {
    const source = freezeCachedTask(task(), ['fp']);
    const clone = cloneOf(source);
    expect(sameShallow(clone, source)).toBe(true);
    expect(sameShallow(source, clone)).toBe(true);
    (clone as { title: string }).title = 'b';
    expect(sameShallow(clone, source)).toBe(false);
    const plain = { a: 1, b: [1] };
    expect(sameShallow({ ...plain }, plain)).toBe(true);
    expect(sameShallow({ b: plain.b, a: 1 }, plain)).toBe(true); // no frozen shape: key order is free
    expect(sameShallow({ ...plain, c: 1 }, plain)).toBe(false);
  });
});
