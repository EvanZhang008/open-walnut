/**
 * Identity-preserving refetch merge (2026-08-23 UI-freeze fix).
 *
 * A background refetch used to replace the whole tasks array with ~6k FRESH
 * objects, re-rendering every memoized row even when nothing changed. The merge
 * must (a) reuse the previous object for visibly-unchanged tasks, (b) return
 * the previous ARRAY when nothing changed at all, and (c) still adopt fetched
 * content, order, additions and removals.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Task } from '@open-walnut/core';
import { mergeFetchedTasks, listRowEqual } from '@/hooks/task-list-merge';

let seq = 0;
function task(over: Partial<Task> = {}): Task {
  seq++;
  return {
    id: over.id ?? `t-${seq}`,
    title: `Task ${seq}`,
    status: 'todo',
    phase: 'TODO',
    priority: 'none',
    project: '',
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-01T00:00:00Z',
    ...over,
  } as Task;
}

describe('mergeFetchedTasks', () => {
  it('returns the previous ARRAY identity when nothing changed', () => {
    const a = task({ id: 'a' });
    const b = task({ id: 'b' });
    const prev = [a, b];
    const fetched = [{ ...a }, { ...b }];
    expect(mergeFetchedTasks(prev, fetched)).toBe(prev);
  });

  it('reuses previous objects for unchanged tasks, adopts the changed one', () => {
    const a = task({ id: 'a' });
    const b = task({ id: 'b' });
    const prev = [a, b];
    const bChanged = { ...b, title: 'renamed', updated_at: '2026-08-02T00:00:00Z' };
    const next = mergeFetchedTasks(prev, [{ ...a }, bChanged]);
    expect(next).not.toBe(prev);
    expect(next[0]).toBe(a); // identity preserved → memoized row skips
    expect(next[1]).toBe(bChanged); // fresh object carries the change
  });

  it('adopts the fetched ORDER even when every task is individually unchanged', () => {
    const a = task({ id: 'a' });
    const b = task({ id: 'b' });
    const next = mergeFetchedTasks([a, b], [{ ...b }, { ...a }]);
    expect(next.map((t) => t.id)).toEqual(['b', 'a']);
    expect(next[0]).toBe(b);
    expect(next[1]).toBe(a);
  });

  it('drops removed tasks and inserts new ones', () => {
    const a = task({ id: 'a' });
    const b = task({ id: 'b' });
    const c = task({ id: 'c' });
    const next = mergeFetchedTasks([a, b], [{ ...a }, c]);
    expect(next.map((t) => t.id)).toEqual(['a', 'c']);
    expect(next[0]).toBe(a);
    expect(next[1]).toBe(c);
  });

  it('first load (empty prev) returns fetched as-is', () => {
    const fetched = [task(), task()];
    expect(mergeFetchedTasks([], fetched)).toBe(fetched);
  });

  it('detects changes in list-payload extras outside the shallow-equal core', () => {
    const a = task({ id: 'a' });
    const prev = [a];
    const withNote = { ...a, has_note: true } as Task;
    const next = mergeFetchedTasks(prev, [withNote]);
    expect(next[0]).toBe(withNote); // has_note flip must not be swallowed
  });

  it('detects a change of the task workspace, whose writes leave updated_at alone', () => {
    const ws = { provider: 'git-worktree', host: '__local__', anchor: '/r/app', repos: [], state: 'creating' as const, progress: 'Starting', updated_at: '2026-10-02T10:00:00Z' };
    const a = task({ id: 'a', workspace: ws });
    expect(listRowEqual(a, { ...a, workspace: { ...ws } } as Task)).toBe(true);
    expect(listRowEqual(a, { ...a, workspace: { ...ws, progress: 'Cloning alpha' } } as Task)).toBe(false);
    expect(listRowEqual(a, { ...a, workspace: { ...ws, state: 'failed', error: 'no network' } } as Task)).toBe(false);
    const b = task({ id: 'b' });
    expect(listRowEqual(b, { ...b, workspace: ws } as Task)).toBe(false);
    const next = mergeFetchedTasks([a], [{ ...a, workspace: { ...ws, state: 'ready' as const } } as Task]);
    expect(next[0].workspace?.state).toBe('ready');
  });

  it('detects a pull request status change and either PR switch, written raw (every pr_ field of Task)', () => {
    const snap = {
      provider: 'github', url: 'https://github.com/acme/app/pull/4', repo: 'acme/app', number: 4, state: 'open' as const,
      checks: { total: 2, passed: 1, failed: 0, pending: 1, skipped: 0, items: [{ name: 'test', status: 'pending' as const }] }, checkedAt: '2026-11-04T10:00:00Z',
    };
    const a = task({ id: 'a', pr_status: { [snap.url]: snap } });
    expect(listRowEqual(a, { ...a, pr_status: { [snap.url]: { ...snap } } } as Task)).toBe(true);
    const failed = { ...snap, checks: { ...snap.checks, failed: 1, pending: 0, items: [{ name: 'test', status: 'failed' as const }] } };
    expect(listRowEqual(a, { ...a, pr_status: { [snap.url]: failed } } as Task)).toBe(false);
    expect(mergeFetchedTasks([a], [{ ...a, pr_status: { [snap.url]: failed } } as Task])[0].pr_status?.[snap.url]?.checks.failed).toBe(1);
    // Every pr_ field the Task type declares counts: a new one the pill draws cannot be forgotten here.
    const declared = [...fs.readFileSync(path.resolve(__dirname, '../../src/core/types.ts'), 'utf8').matchAll(/^ {2}(pr_\w+)\?:/gm)].map((m) => m[1]!);
    expect(declared.length).toBeGreaterThanOrEqual(3);
    const sample: Record<string, unknown> = { pr_status: { [snap.url]: failed }, pr_auto_complete: false, pr_wake: false };
    const b = task({ id: 'b' });
    for (const key of declared) {
      expect(sample[key], `give ${key} a sample value here`).toBeDefined();
      expect(listRowEqual(b, { ...b, [key]: sample[key] } as Task), key).toBe(false);
    }
  });

  it('detects a rewritten Brief, whose write leaves updated_at alone', () => {
    const brief = { text: 'Nothing needs you.', at: '2026-10-26T10:00:00Z' };
    const a = task({ id: 'a', brief });
    expect(listRowEqual(a, { ...a, brief: { ...brief } } as Task)).toBe(true);
    expect(listRowEqual(a, { ...a, brief: { text: 'Pick a supplier.', at: '2026-10-26T10:05:00Z' } } as Task)).toBe(false);
    const b = task({ id: 'b' });
    expect(listRowEqual(b, { ...b, brief } as Task)).toBe(false);
  });

  it('adopts a stored writer change even when the words and timestamps stay the same', () => {
    const a = task({ summary: '/tmp/report.txt', summary_session_id: 'old-writer' });
    expect(listRowEqual(a, { ...a, summary_session_id: 'new-writer' })).toBe(false);
    const old = { text: '/tmp/report.txt', at: '2026-11-07T10:00:00Z', session_id: 'old-writer' };
    const b = task({ last_words: old as Task['last_words'] });
    expect(listRowEqual(b, { ...b, last_words: { ...old, session_id: 'new-writer' } as Task['last_words'] })).toBe(false);
    const spans = [{ start: 0, end: 15, by: 'agent' as const, sessionId: 'old-writer' }];
    const brief = { text: '/tmp/report.txt', at: old.at, text_sources: spans };
    const c = task({ brief });
    expect(listRowEqual(c, { ...c, brief: { ...brief, text_sources: [{ ...spans[0]!, sessionId: 'new-writer' }] } })).toBe(false);
  });

  it('detects an engine switch moving on (pending, done), whose writes leave updated_at alone', () => {
    const sw = { id: 'es-1', state: 'pending', at: '2026-10-29T10:00:00Z', from_session_id: 's1', to: { engine: 'codex' }, message: 'go' };
    const a = task({ id: 'a', engine_switch: sw } as never);
    expect(listRowEqual(a, { ...a, engine_switch: { ...sw } } as Task)).toBe(true);
    expect(listRowEqual(a, { ...a, engine_switch: { ...sw, state: 'done', session_id: 's2', message: undefined } } as Task)).toBe(false);
    expect(listRowEqual(task({ id: 'b' }), { ...task({ id: 'b' }), engine_switch: sw } as Task)).toBe(false);
    // Each step it names has a line of its own ("Writing a summary...", with Cancel).
    expect(listRowEqual(a, { ...a, engine_switch: { ...sw, step: 'writing_summary' } } as Task)).toBe(false);
  });

  it('detects a Partial result, its settle, and a team stop or resume, whose writes leave updated_at alone', () => {
    const a = task({ id: 'a' });
    const partial = { via: 'complete', at: '2026-10-28T10:00:00Z', not_done: ['iOS'] } as Task['result_report'];
    expect(listRowEqual(a, { ...a, result_report: partial } as Task)).toBe(false);
    const p = { ...a, result_report: partial } as Task;
    expect(listRowEqual(p, { ...p, result_report: { ...partial!, not_done: ['iOS'] } } as Task)).toBe(true);
    expect(listRowEqual(p, { ...p, result_report: { ...partial!, settled: { at: '2026-10-28T11:00:00Z', by: 'human', how: 'taken' } } } as Task)).toBe(false);
    const stop = { at: '2026-10-28T12:00:00Z', by: 'human', when: 'now', members: [] } as Task['team_stop'];
    expect(listRowEqual(a, { ...a, team_stop: stop } as Task)).toBe(false);
    const st = { ...a, team_stop: stop } as Task;
    expect(listRowEqual(st, { ...st, team_stop: null } as Task)).toBe(false);
  });

  it('detects a VP renamed, instructed or given a project on the Org page, whose writes leave updated_at alone', () => {
    const lead = task({ id: 'l', org_role: 'lead', project: 'Garden' } as Partial<Task>);
    const same = { ...lead } as Task;
    expect(listRowEqual(lead, same)).toBe(true);
    expect(listRowEqual(lead, { ...lead, org_name: 'Green Thumb' } as Task)).toBe(false);
    expect(listRowEqual(lead, { ...lead, org_vp_only: true } as Task)).toBe(false);
    expect(listRowEqual(lead, { ...lead, org_leads: ['Seeds'] } as Task)).toBe(false);
    const said = { text: 'Water before nine.', at: '2026-10-27T10:00:00Z' };
    const told = { ...lead, org_instructions: said } as Task;
    expect(listRowEqual(told, { ...told, org_instructions: { ...said } } as Task)).toBe(true);
    expect(listRowEqual(told, { ...told, org_instructions: { text: '', at: '2026-10-27T10:05:00Z' } } as Task)).toBe(false);
  });

  it('detects a change of every org_ field of Task, each written raw (a new org_ field fails here until compared)', () => {
    // One changed value per org_ field; the list is checked against the Task type itself.
    const probes: Record<string, unknown> = {
      org_role: 'router', org_name: 'Seed crew', org_vp_only: true, org_leads: ['Seeds'],
      org_instructions: { text: 'Water.', at: '2026-10-27T10:00:00Z' },
      org_duties: { reflection: { on: true } }, org_start: { state: 'starting', at: '2026-10-27T10:00:00Z' },
      org_pins: [{ node: 'n1', at: '2026-10-27T10:00:00Z' }],
      org_avatar: { preset: 'owl:8', at: '2026-10-27T10:00:00Z' },
    };
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/core/types.ts'), 'utf8');
    const body = src.slice(src.indexOf('export interface Task {'));
    const fields = [...new Set([...body.slice(0, body.indexOf('\n}\n')).matchAll(/^ {2}(org_[a-z_]+)\??:/gm)].map((m) => m[1]))].sort();
    expect(fields).toEqual(Object.keys(probes).sort());
    const base = task({ id: 'n', project: 'Garden' } as Partial<Task>);
    for (const [k, v] of Object.entries(probes)) expect(listRowEqual(base, { ...base, [k]: v } as Task), k).toBe(false);
  });

  it('detects every router setting even when updated_at is unchanged', () => {
    const a = task({ id: 'r', org_role: 'router', router_area_id: 'personal', router_links: ['vp-a', 'vp-b'], router_paused: true });
    expect(listRowEqual(a, { ...a, router_links: [...a.router_links!] })).toBe(true);
    for (const patch of [{ router_area_id: 'work' }, { router_links: ['vp-a'] }, { router_links: [] }, { router_paused: false }]) {
      const changed = { ...a, ...patch };
      expect(listRowEqual(a, changed)).toBe(false);
      expect(mergeFetchedTasks([a], [changed])[0]).toBe(changed);
    }
  });

  it('detects is_blocked flips (blocked badge must heal on refetch)', () => {
    const a = task({ id: 'a' });
    const blocked = { ...a, is_blocked: true } as unknown as Task;
    expect(listRowEqual(a, blocked)).toBe(false);
    expect(listRowEqual(blocked, { ...blocked } as Task)).toBe(true);
  });

  it('detects session_ids changes (search-results join key)', () => {
    const a = { ...task({ id: 'a' }), session_ids: ['s1'] } as unknown as Task;
    const same = { ...a, session_ids: ['s1'] } as unknown as Task;
    const grown = { ...a, session_ids: ['s1', 's2'] } as unknown as Task;
    const swapped = { ...a, session_ids: ['s2'] } as unknown as Task;
    expect(listRowEqual(a, same)).toBe(true);
    expect(listRowEqual(a, grown)).toBe(false);
    expect(listRowEqual(a, swapped)).toBe(false);
  });

  it('detects milestones changes (deep compare, not identity)', () => {
    const withM = { ...task({ id: 'a' }), milestones: [{ label: 'x', done: false }] } as unknown as Task;
    const sameM = { ...withM, milestones: [{ label: 'x', done: false }] } as unknown as Task;
    const doneM = { ...withM, milestones: [{ label: 'x', done: true }] } as unknown as Task;
    expect(listRowEqual(withM, sameM)).toBe(true);
    expect(listRowEqual(withM, doneM)).toBe(false);
  });
});

describe('mergeFetchedTasks with tasks inserted after the snapshot was taken', () => {
  // Live repro (2026-09-11): the first list fetch of ~6.4k tasks took 5.9s; an
  // Ask Walnut launched meanwhile arrived over WS, then the stale snapshot
  // landed and deleted it. The slot re-resolved onto an OLDER ask and, since
  // that pick is persisted, stayed there.
  it('keeps a retained task the fetched list does not know about, at the head', () => {
    const old = task({ id: 'old' });
    const fresh = task({ id: 'fresh' });
    const prev = [fresh, old];
    const next = mergeFetchedTasks(prev, [{ ...old }], new Set(['fresh']));
    expect(next.map((t) => t.id)).toEqual(['fresh', 'old']);
    expect(next[0]).toBe(fresh);
    expect(next[1]).toBe(old);
  });

  it('a retained task the fetched list DOES carry is adopted from the fetch when the fetch is newer', () => {
    const old = task({ id: 'old' });
    const fresh = task({ id: 'fresh', updated_at: '2026-09-11T00:00:00Z' });
    const freshFromServer = { ...fresh, title: 'server title', updated_at: '2026-09-11T00:00:01Z' };
    const next = mergeFetchedTasks([fresh, old], [freshFromServer, { ...old }], new Set(['fresh']));
    expect(next.map((t) => t.id)).toEqual(['fresh', 'old']);
    expect(next[0]).toBe(freshFromServer);
  });

  it('a retained task keeps its WS state when the snapshot carries an OLDER row', () => {
    // The snapshot was taken between the create and the session link: it has the
    // task but no session_id. Adopting it blanked the slot's panel until the next
    // event ("no session yet" card for ~7s in the live repro).
    const old = task({ id: 'old' });
    const linked = task({ id: 'fresh', session_id: 'sid-1', updated_at: '2026-09-11T00:00:02Z' });
    const snapshotRow = { ...linked, session_id: undefined, updated_at: '2026-09-11T00:00:01Z' };
    const next = mergeFetchedTasks([linked, old], [snapshotRow, { ...old }], new Set(['fresh']));
    expect(next[0]).toBe(linked);
    expect(next[0].session_id).toBe('sid-1');
  });

  it('a task that is NOT retained never uses the updated_at tie-break (the fetch is authoritative)', () => {
    const newerLocally = task({ id: 'a', title: 'optimistic', updated_at: '2026-09-11T00:00:05Z' });
    const snapshotRow = { ...newerLocally, title: 'server', updated_at: '2026-09-11T00:00:01Z' };
    const next = mergeFetchedTasks([newerLocally], [snapshotRow]);
    expect(next[0]).toBe(snapshotRow);
  });

  it('a task NOT retained is still dropped when the fetch lacks it (a deletion must win)', () => {
    const old = task({ id: 'old' });
    const gone = task({ id: 'gone' });
    const next = mergeFetchedTasks([gone, old], [{ ...old }], new Set(['somebody-else']));
    expect(next.map((t) => t.id)).toEqual(['old']);
  });

  it('preserves a confirmed tier removal when an earlier group snapshot arrives last', () => {
    const confirmed = task({ id: 'moved', pinned: true, focus_tier: undefined, updated_at: '2026-09-22T00:00:02Z' });
    const earlier = { ...confirmed, focus_tier: 'focus', updated_at: '2026-09-22T00:00:01Z' };
    expect(mergeFetchedTasks([confirmed], [earlier], new Set(['moved']))[0]).toBe(confirmed);
    const later = { ...earlier, focus_tier: 'wait', updated_at: '2026-09-22T00:00:03Z' };
    expect(mergeFetchedTasks([confirmed], [later], new Set(['moved']))[0]).toBe(later);
  });

  it('accepts server corrections with equal timestamps even for a retained task', () => {
    const local = task({ id: 'moved', pinned: true, focus_tier: 'focus' });
    const fetched = { ...local, focus_tier: undefined };
    expect(mergeFetchedTasks([local], [fetched], new Set(['moved']))[0]).toBe(fetched);
  });

  it('an empty retain set behaves exactly like no retain set', () => {
    const a = task({ id: 'a' });
    const prev = [a];
    expect(mergeFetchedTasks(prev, [{ ...a }], new Set())).toBe(prev);
  });
});

describe('tasksShallowEqual and task.wait_until', () => {
  it('a change to a Waiting task\'s clock alone is a visible change', async () => {
    const { tasksShallowEqual } = await import('@/hooks/task-list-merge');
    const a = task({ id: 'w', phase: 'WAITING', wait_until: '2026-10-02T16:00:00.000Z' });
    expect(tasksShallowEqual(a, { ...a })).toBe(true);
    // Cleared (same phase and updated_at: the write need not bump it).
    const { wait_until: _gone, ...cleared } = a;
    expect(tasksShallowEqual(a, cleared as Task)).toBe(false);
    // Moved to another time.
    expect(tasksShallowEqual(a, { ...a, wait_until: '2026-10-03T16:00:00.000Z' })).toBe(false);
    // Set on a Waiting task that had none.
    expect(tasksShallowEqual(cleared as Task, a)).toBe(false);
  });
});

describe('overlayLaterEdits (a refetch that left before a drop)', () => {
  it('lays the fields written after the request left over its answer, and only those', async () => {
    const { overlayLaterEdits } = await import('@/hooks/task-list-merge');
    const moved = task({ id: 'moved', group_id: 'g-old', pin_order: 7 });
    const other = task({ id: 'other', pin_order: 3 });
    const edits = new Map([['moved', { at: 200, fields: { group_id: 'g-new', pin_order: 1 } }]]);
    const out = overlayLaterEdits([moved, other], edits, 100);
    expect(out.find((t) => t.id === 'moved')).toMatchObject({ group_id: 'g-new', pin_order: 1, title: moved.title });
    expect(out.find((t) => t.id === 'other')).toBe(other);
    // Still newer than this answer: the next answer that left before it gets it too.
    expect(edits.has('moved')).toBe(true);
  });

  it('adopts an answer that left after the edit as is, and forgets the edit', async () => {
    const { overlayLaterEdits } = await import('@/hooks/task-list-merge');
    const fetched = [task({ id: 'moved', group_id: 'g-server' })];
    const edits = new Map([['moved', { at: 100, fields: { group_id: 'g-local' } }]]);
    expect(overlayLaterEdits(fetched, edits, 150)).toBe(fetched);
    expect(edits.size).toBe(0);
  });

  it('a cleared field stays cleared (an ungroup written after the request left)', async () => {
    const { overlayLaterEdits } = await import('@/hooks/task-list-merge');
    const edits = new Map([['m', { at: 200, fields: { group_id: undefined } }]]);
    const [out] = overlayLaterEdits([task({ id: 'm', group_id: 'g' })], edits, 100);
    expect(out.group_id).toBeUndefined();
  });
});

describe('overlayLaterEdits and an edit still waiting for its write', () => {
  it('keeps laying a pending edit over answers that left after it, until it is answered', async () => {
    const { overlayLaterEdits } = await import('@/hooks/task-list-merge');
    const edits = new Map([['m', { at: 100, fields: { group_id: 'g-new' }, pending: 1 }]]);
    // Left after the edit but read before its write reached the server.
    const [out] = overlayLaterEdits([task({ id: 'm', group_id: 'g-old' })], edits, 150);
    expect(out.group_id).toBe('g-new');
    expect(edits.has('m')).toBe(true);
    // Answered: the next answer that left after it is taken as is.
    edits.get('m')!.pending = 0;
    const fetched = [task({ id: 'm', group_id: 'g-server' })];
    expect(overlayLaterEdits(fetched, edits, 200)).toBe(fetched);
    expect(edits.size).toBe(0);
  });
});

describe('overlayLaterEdits and a write answered after the request left', () => {
  // 2026-10-17: a rename on a host replica. Its list read left 2 ms after the write,
  // was answered at once from the copy (the old title), while the write waited on the
  // host's journal; the rename's own echo is eaten by the echo guard, so the old title
  // stayed until the next refetch.
  it('keeps the edit over an answer that left before the write was answered, and only that', async () => {
    const { overlayLaterEdits } = await import('@/hooks/task-list-merge');
    // Made at 100, the list request left at 102, the write answered at 140.
    const edits = new Map([['r', { at: 100, fields: { title: 'Renamed' }, pending: 0, settledAt: 140 }]]);
    const [out] = overlayLaterEdits([task({ id: 'r', title: 'Old' })], edits, 102);
    expect(out.title).toBe('Renamed');
    expect(edits.has('r')).toBe(true);
    // A request that left after the answer holds the write: taken as is, the edit forgotten.
    const fetched = [task({ id: 'r', title: 'Renamed on the server' })];
    expect(overlayLaterEdits(fetched, edits, 150)).toBe(fetched);
    expect(edits.size).toBe(0);
  });

  it('an edit without a settle time keeps the old rule (made before the request left, answered: dropped)', async () => {
    const { overlayLaterEdits } = await import('@/hooks/task-list-merge');
    const edits = new Map([['r', { at: 100, fields: { title: 'Local' }, pending: 0 }]]);
    const fetched = [task({ id: 'r', title: 'Server' })];
    expect(overlayLaterEdits(fetched, edits, 102)).toBe(fetched);
    expect(edits.size).toBe(0);
  });
});

describe('changedFields (what a one-row optimistic write holds)', () => {
  it('names the changed fields, keeps a cleared one as undefined, and is empty for no change', async () => {
    const { changedFields } = await import('@/hooks/task-list-merge');
    const before = task({ id: 'c', title: 'A', phase: 'TODO', group_id: 'g' });
    const after = { ...before, title: 'B', phase: 'COMPLETE', group_id: undefined } as Task;
    const f = changedFields(before, after);
    expect(f).toEqual({ title: 'B', phase: 'COMPLETE', group_id: undefined });
    expect('group_id' in f).toBe(true);
    expect(changedFields(before, { ...before })).toEqual({});
  });
});

describe('a host replica\'s mark on a row (WP10, replica_sync)', () => {
  it('a refetch whose only change is the mark is not row equal, coming or going; rows without it still are', () => {
    const a = task({ id: 'a' })
    const marked = { ...a, replica_sync: 'pending' } as Task
    expect(listRowEqual(a, marked)).toBe(false)
    expect(listRowEqual(marked, { ...marked })).toBe(true)
    expect(listRowEqual(marked, { ...a, replica_sync: 'awaiting' } as Task)).toBe(false)
    expect(listRowEqual(marked, a)).toBe(false)
    const prev = [a]
    const next = mergeFetchedTasks(prev, [marked])
    expect((next[0] as { replica_sync?: string }).replica_sync).toBe('pending')
    // The Mac's rows never carry it: identity kept as before.
    expect(mergeFetchedTasks(prev, [{ ...a }])).toBe(prev)
  })
})

describe('every Task field is compared or listed as not drawn', () => {
  it('decides each field: a new one written without updated_at is never dropped as "equal" by default', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const { UNCOMPARED_TASK_FIELDS } = await import('../../web/src/hooks/task-list-merge')
    const root = path.resolve(import.meta.dirname, '../..')
    const types = fs.readFileSync(path.join(root, 'src/core/types.ts'), 'utf8')
    const start = types.indexOf('export interface Task {')
    let depth = 0
    let end = start
    for (let i = start; i < types.length; i++) {
      if (types[i] === '{') depth++
      else if (types[i] === '}' && --depth === 0) { end = i; break }
    }
    const keys = [...types.slice(start, end).matchAll(/^ {2}([a-z_][a-z0-9_]*)\??:/gm)].map((m) => m[1]!)
    expect(keys.length).toBeGreaterThan(50)
    const merge = fs.readFileSync(path.join(root, 'web/src/hooks/task-list-merge.ts'), 'utf8')
    // The code only: a field named in a comment is not compared.
    const body = merge.slice(merge.indexOf('export function tasksShallowEqual'), merge.indexOf('export function mergeFetchedTasks'))
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const undecided = keys.filter((k) => !new RegExp(`['.]${k}\\b`).test(body) && !(k in UNCOMPARED_TASK_FIELDS))
    expect(undecided, 'compare it in tasksShallowEqual, or list it in UNCOMPARED_TASK_FIELDS with why').toEqual([])
    // The list names only real fields.
    expect(Object.keys(UNCOMPARED_TASK_FIELDS).filter((k) => !keys.includes(k))).toEqual([])
  })

  it('a pin added or taken off is a visible change', async () => {
    const { tasksShallowEqual } = await import('../../web/src/hooks/task-list-merge')
    const a = task({ id: 'p' })
    const pinned = { ...a, org_pins: [{ node: 'main', at: '2026-10-31T10:00:00Z' }] } as Task
    expect(tasksShallowEqual(a, pinned)).toBe(false)
    expect(tasksShallowEqual(pinned, { ...pinned, org_pins: [...pinned.org_pins!] } as Task)).toBe(true)
  })
})
