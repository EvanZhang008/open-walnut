import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getEntityLabelsVersion,
  lookupSessionTitle,
  lookupTaskByRef,
  lookupTaskLabel,
  peekTaskLabel,
  resolveTaskToken,
  registerSessionTitle,
  resetEntityLabelsForTesting,
  sessionRecordTitle,
  shownTaskTitle,
  subscribeEntityLabels,
  syncTasks,
} from '@/stores/entity-label-store';
import { orgDisplayTitle } from '../../src/core/org/org-tree';

/**
 * Contract tests for the entity-label store — the id→title source of truth
 * behind <task-ref/> pill rendering. The load-bearing invariants:
 *
 * 1. Version bumps are gated on OBSERVED ids: task churn that never rendered
 *    a pill must not invalidate the markdown LRU (render-storm protection).
 * 2. Render-path lookups never notify (an emit during render is a loop).
 * 3. Unchanged labels keep object identity across syncs, or useTaskLabel's
 *    useSyncExternalStore snapshot would thrash.
 */

describe('entity-label-store', () => {
  beforeEach(() => {
    resetEntityLabelsForTesting();
  });

  it('rename of an UNOBSERVED id does not bump the version', () => {
    syncTasks([{ id: 't-1', title: 'Old' }]);
    const v = getEntityLabelsVersion();
    syncTasks([{ id: 't-1', title: 'New' }]);
    expect(getEntityLabelsVersion()).toBe(v);
    // The data still updated — only the notification was suppressed.
    expect(peekTaskLabel('t-1')?.title).toBe('New');
  });

  it('rename of an OBSERVED id bumps the version and notifies', () => {
    syncTasks([{ id: 't-1', title: 'Old' }]);
    expect(lookupTaskLabel('t-1')?.title).toBe('Old');
    const v = getEntityLabelsVersion();
    let notified = 0;
    const unsub = subscribeEntityLabels(() => notified++);
    syncTasks([{ id: 't-1', title: 'New' }]);
    unsub();
    expect(getEntityLabelsVersion()).toBe(v + 1);
    expect(notified).toBe(1);
  });

  it('boot race: an observed-but-missing id arriving later bumps the version', () => {
    expect(lookupTaskLabel('t-late')).toBeUndefined(); // pill rendered before task fetch
    const v = getEntityLabelsVersion();
    syncTasks([{ id: 't-late', title: 'Arrived' }]);
    expect(getEntityLabelsVersion()).toBe(v + 1);
    expect(lookupTaskLabel('t-late')?.title).toBe('Arrived');
  });

  it('lookup misses never notify (render-path safety)', () => {
    let notified = 0;
    const unsub = subscribeEntityLabels(() => notified++);
    lookupTaskLabel('t-miss');
    lookupSessionTitle('s-miss');
    unsub();
    expect(notified).toBe(0);
  });

  it('no-op sync keeps version AND label object identity', () => {
    syncTasks([{ id: 't-1', title: 'Same', project: 'P' }]);
    lookupTaskLabel('t-1');
    const v = getEntityLabelsVersion();
    const before = peekTaskLabel('t-1');
    // Fresh array + fresh task objects, identical content (the WS echo shape).
    syncTasks([{ id: 't-1', title: 'Same', project: 'P' }]);
    expect(getEntityLabelsVersion()).toBe(v);
    expect(peekTaskLabel('t-1')).toBe(before);
  });

  it('deletion sweep drops ids missing from the incoming list (+bump when observed)', () => {
    syncTasks([{ id: 't-1', title: 'A' }, { id: 't-2', title: 'B' }]);
    lookupTaskLabel('t-2');
    const v = getEntityLabelsVersion();
    syncTasks([{ id: 't-1', title: 'A' }]);
    expect(getEntityLabelsVersion()).toBe(v + 1);
    expect(peekTaskLabel('t-2')).toBeUndefined();
  });

  it('deletion sweep still runs when skipped (titleless) rows pad the list length', () => {
    syncTasks([{ id: 't-1', title: 'A' }, { id: 't-2', title: 'B' }]);
    lookupTaskLabel('t-2');
    // t-2 deleted; two titleless rows keep tasks.length above the map size.
    syncTasks([{ id: 't-1', title: 'A' }, { id: 't-x', title: '' }, { id: 't-y', title: '' }]);
    expect(peekTaskLabel('t-2')).toBeUndefined();
  });

  it('tasks without id or title are ignored', () => {
    syncTasks([{ id: '', title: 'No id' }, { id: 't-ok', title: 'OK' }, { id: 't-no-title', title: '' }]);
    expect(peekTaskLabel('t-ok')?.title).toBe('OK');
    expect(peekTaskLabel('t-no-title')).toBeUndefined();
  });

  it('registerSessionTitle: same title is a no-op, observed change bumps', () => {
    registerSessionTitle('s-1', 'Title');
    expect(lookupSessionTitle('s-1')).toBe('Title');
    const v = getEntityLabelsVersion();
    registerSessionTitle('s-1', 'Title');
    expect(getEntityLabelsVersion()).toBe(v);
    registerSessionTitle('s-1', 'Renamed');
    expect(getEntityLabelsVersion()).toBe(v + 1);
    expect(lookupSessionTitle('s-1')).toBe('Renamed');
  });

  it('sessionRecordTitle: a title the store was told after the record was fetched is the one shown', () => {
    // 2026-12-22: a popped-out chat's window and a session finder's row hold a record from one
    // fetch, and the record's own title won, so a rename never reached them.
    const record = { claudeSessionId: 's-1', title: 'Morning round' };
    // The store knows no title: the record's own.
    expect(sessionRecordTitle(record)).toBe('Morning round');
    // The fetch that brought the record told the store the same title.
    registerSessionTitle('s-1', 'Morning round');
    expect(sessionRecordTitle(record)).toBe('Morning round');
    // A rename, or a later fetch of the record: who holds the old record is told, and reads the new name.
    const v = getEntityLabelsVersion();
    registerSessionTitle('s-1', 'Evening round');
    expect(getEntityLabelsVersion()).toBe(v + 1);
    expect(sessionRecordTitle(record)).toBe('Evening round');
    // A record with no title of its own reads the store's, as before.
    expect(sessionRecordTitle({ claudeSessionId: 's-1' })).toBe('Evening round');
    // An ask's placeholder, named after its project, still reads as the project's display name.
    registerSessionTitle('s-ask', 'Ask Walnut');
    expect(sessionRecordTitle({ claudeSessionId: 's-ask', title: 'Ask Walnut', project: 'Ask Walnut' })).toBe('Quick question');
  });

  it('registerSessionTitle ignores empty/missing titles', () => {
    registerSessionTitle('s-1', '');
    registerSessionTitle('s-2', undefined);
    expect(lookupSessionTitle('s-1')).toBeUndefined();
    expect(lookupSessionTitle('s-2')).toBeUndefined();
  });

  it('resetEntityLabelsForTesting clears everything and bumps', () => {
    syncTasks([{ id: 't-1', title: 'A' }]);
    registerSessionTitle('s-1', 'S');
    const v = getEntityLabelsVersion();
    resetEntityLabelsForTesting();
    expect(getEntityLabelsVersion()).toBe(v + 1);
    expect(peekTaskLabel('t-1')).toBeUndefined();
    expect(lookupSessionTitle('s-1')).toBeUndefined();
  });
});

describe('org names in labels', () => {
  it('shows Main as the CEO and a project lead as its VP, the same rule as the org tree', () => {
    resetEntityLabelsForTesting();
    syncTasks([
      { id: 'm', title: 'Main', org_role: 'main' },
      { id: 'l', title: 'Walnut lead', org_role: 'lead' },
      { id: 'r', title: 'My own lead name', org_role: 'lead' },
      { id: 't', title: 'Fix the lead pipe' },
    ]);
    expect(['m', 'l', 'r', 't'].map((id) => peekTaskLabel(id)?.title)).toEqual(['CEO', 'Walnut VP', 'My own lead name', 'Fix the lead pipe']);
    for (const t of [{ title: 'Main', org_role: 'main' }, { title: 'Marina lead', org_role: 'lead' }, { title: 'Marina lead', org_role: 'lead', org_name: 'Docs' }, { title: 'Ask Walnut', project: 'Ask Walnut' }, { title: 'Ask Mentor', project: 'Ask Mentor' }, { title: 'Ask Bob about the lease', project: 'Ask Walnut' }, { title: 'Garden lead' }, { title: 'x' }]) {
      expect(shownTaskTitle(t)).toBe(orgDisplayTitle(t));
    }
  });

  it('session labels follow org names but preserve real session titles', () => {
    resetEntityLabelsForTesting();
    registerSessionTitle('s-main', 'Main');
    registerSessionTitle('s-lead', 'Garden lead');
    registerSessionTitle('s-ask', 'Ask Walnut');
    registerSessionTitle('s-real', 'Ask Walnut greeting');
    registerSessionTitle('s-other', 'Release discussion');
    syncTasks([
      { id: 'm', title: 'Main', org_role: 'main', session_id: 's-main' },
      { id: 'l', title: 'Garden lead', org_role: 'lead', session_ids: ['s-lead'] },
      { id: 'a', title: 'Ask Walnut', project: 'Ask Walnut', session_id: 's-ask' },
      { id: 'r', title: 'Ask Walnut', project: 'Ask Walnut', session_id: 's-real' },
      { id: 'o', title: 'Fix release', session_id: 's-other' },
    ]);
    expect(['s-main', 's-lead', 's-ask', 's-real', 's-other'].map(lookupSessionTitle)).toEqual([
      'CEO', 'Garden VP', 'Quick question', 'Ask Walnut greeting', 'Release discussion',
    ]);
    syncTasks([
      { id: 'm', title: 'Main', org_role: 'main', session_id: 's-main' },
      { id: 'a', title: 'A chosen task name', project: 'Ask Walnut', session_id: 's-ask' },
    ]);
    expect(lookupSessionTitle('s-ask')).toBe('Quick question');
    const version = getEntityLabelsVersion();
    registerSessionTitle('s-main', 'Old coordinator');
    expect(lookupSessionTitle('s-main')).toBe('CEO');
    expect(getEntityLabelsVersion()).toBe(version);
  });

  it('late owner arrival and removal update an observed session without render-path notifications', () => {
    resetEntityLabelsForTesting();
    registerSessionTitle('s-main', 'Main');
    expect(lookupSessionTitle('s-main')).toBe('Main');
    const listener = vi.fn();
    const unsubscribe = subscribeEntityLabels(listener);
    const task = { id: 'm', title: 'Main', org_role: 'main', session_id: 's-main' };
    syncTasks([task]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(lookupSessionTitle('s-main')).toBe('CEO');
    expect(listener).toHaveBeenCalledTimes(1);
    syncTasks([task]);
    expect(listener).toHaveBeenCalledTimes(1);
    syncTasks([]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(lookupSessionTitle('s-main')).toBe('Main');
    unsubscribe();
  });

  it('a task rename updates its observed org session while ordinary session titles stay independent', () => {
    resetEntityLabelsForTesting();
    const lead = { id: 'l', title: 'Garden lead', org_role: 'lead', session_ids: ['s-lead'] };
    syncTasks([lead]);
    registerSessionTitle('s-lead', 'Garden lead');
    expect(lookupSessionTitle('s-lead')).toBe('Garden VP');
    const version = getEntityLabelsVersion();
    syncTasks([{ ...lead, org_name: 'Design' }]);
    expect(lookupSessionTitle('s-lead')).toBe('Design VP');
    expect(getEntityLabelsVersion()).toBe(version + 1);
  });

  it('old ask placeholder titles read as Quick question without changing a user title', () => {
    expect(shownTaskTitle({ title: 'Ask Walnut', project: 'Ask Walnut' })).toBe('Quick question');
    expect(shownTaskTitle({ title: 'Ask Mentor', project: 'Ask Mentor' })).toBe('Quick question · Mentor');
    expect(shownTaskTitle({ title: 'Ask Bob about the lease', project: 'Ask Walnut' })).toBe('Ask Bob about the lease');
  });

  it('a dependency token gets the display title and stays live when its stored title changes', () => {
    resetEntityLabelsForTesting();
    const task = { id: 'abcd1234-0010', title: 'Ask Walnut', project: 'Ask Walnut' };
    syncTasks([task]);
    expect(resolveTaskToken(task.id)?.label.title).toBe('Quick question');
    const version = getEntityLabelsVersion();
    const listener = vi.fn();
    const unsubscribe = subscribeEntityLabels(listener);
    syncTasks([{ ...task, title: 'Ask Bob about the lease' }]);
    unsubscribe();
    expect(getEntityLabelsVersion()).toBe(version + 1);
    expect(listener).toHaveBeenCalledOnce();
    expect(resolveTaskToken(task.id)?.label.title).toBe('Ask Bob about the lease');
    expect(task.title).toBe('Ask Walnut');
  });

  it('a send ref names its task by id, unique prefix or session id, and a late task renames its rows', () => {
    syncTasks([
      { id: 'abcd1234-0001', title: 'Brief task', session_id: '5e55a000-0001' },
      { id: 'abcd1234-0002', title: 'Status task', session_ids: ['5e55b000-0002'] },
    ]);
    expect(lookupTaskByRef('abcd1234-0001')?.label.title).toBe('Brief task');
    expect(lookupTaskByRef('abcd1234')).toBeUndefined(); // two tasks: names neither
    expect(lookupTaskByRef('5e55a000-0001')?.id).toBe('abcd1234-0001');
    expect(lookupTaskByRef('5e55b0')?.id).toBe('abcd1234-0002');
    expect(lookupTaskByRef('99887766-01')).toBeUndefined();
    const v = getEntityLabelsVersion();
    syncTasks([
      { id: 'abcd1234-0001', title: 'Brief task', session_id: '5e55a000-0001' },
      { id: 'abcd1234-0002', title: 'Status task', session_ids: ['5e55b000-0002'] },
      { id: '99887766-0100', title: 'Late task' },
    ]);
    expect(getEntityLabelsVersion()).toBeGreaterThan(v);
    expect(lookupTaskByRef('99887766-01')?.label.title).toBe('Late task');
  });
});
