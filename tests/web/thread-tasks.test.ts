/**
 * The Threads list is given only the tasks its threads name (web/src/components/org/thread-tasks.ts):
 * a task a thread names anywhere (an id field, a session, a pill in its words) is in, any other is
 * out, and a write of a task no thread names hands back the very same array, so the list (memo)
 * does not draw again. Before (2026-12-10) it took the whole list, and every task write anywhere
 * drew it and every card. An approval's asker and each task above it are in too: a card finds the
 * approvals its work waits on by walking up from the asker (thread-approvals.ts).
 */
import { describe, expect, it } from 'vitest';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '../../web/src/api/org-threads';
import { tasksNamed, threadTaskWords, wordsOf } from '../../web/src/components/org/thread-tasks';
import { threadApprovals } from '../../web/src/components/approvals/thread-approvals';
import type { Approval } from '../../web/src/api/approvals';

const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: `Title of ${id}`, ...extra }) as Task;
const thread = (t: Record<string, unknown>): OrgThread => ({ id: 'th-1', title: 'A thread', ...t }) as unknown as OrgThread;

describe('threadTaskWords + tasksNamed', () => {
  const threads = [
    thread({ id: 'th-1', tasks: ['mabcdefg-1a2b'], owner: { task_id: 'pw-task-below' } }),
    thread({ id: 'th-2', askedIn: { task: 'asked-in-task' }, reply: 'Done. See [the fix](task:linked-task-9) and the notes.' }),
    thread({ id: 'th-3', entries: [{ from: { session: 'sess-777' } }] }),
  ];
  const words = threadTaskWords(threads);
  const all = [
    task('mabcdefg-1a2b'), task('pw-task-below'), task('asked-in-task'), task('linked-task-9'),
    task('by-session', { session_ids: ['sess-777'] }), task('unrelated-1'), task('unrelated-2', { session_id: 'sess-other' }),
  ];

  it('holds every task a thread names, by id, session or a pill in its words, and no other', () => {
    expect(tasksNamed(all, words, undefined).map((t) => t.id)).toEqual(['mabcdefg-1a2b', 'pw-task-below', 'asked-in-task', 'linked-task-9', 'by-session']);
  });

  it('a write of a task no thread names gives back the same array', () => {
    const first = tasksNamed(all, words, undefined);
    const written = all.map((t) => (t.id === 'unrelated-1' ? { ...t, title: 'Status: step 4' } : t));
    expect(tasksNamed(written, words, first)).toBe(first);
  });

  it('a write of a task a thread names gives a new array holding the new task', () => {
    const first = tasksNamed(all, words, undefined);
    const fresh = { ...all[1]!, title: 'Renamed' };
    const next = tasksNamed(all.map((t) => (t.id === fresh.id ? fresh : t)), words, first);
    expect(next).not.toBe(first);
    expect(next).toContain(fresh);
  });

  it('no threads name nothing', () => {
    expect(tasksNamed(all, threadTaskWords(null), undefined)).toEqual([]);
  });

  it('an approval asked by a task below a named one: the asker and each task up to it are in, so its card finds it', () => {
    // A thread handed to mabcdefg-1a2b; its child's child asks for an approval.
    const tree = [
      ...all,
      task('child-of-handed', { parent_task_id: 'mabcdefg-1a2b' }),
      task('grandchild-asker', { parent_task_id: 'child-of-handed' }),
      task('sibling-not-asking', { parent_task_id: 'mabcdefg-1a2b' }),
    ];
    const approval = { id: 'ap-1', requester: { taskId: 'grandchild-asker' } } as unknown as Approval;
    const withAsk = tasksNamed(tree, words, undefined, ['grandchild-asker']);
    expect(withAsk.map((t) => t.id)).toEqual(expect.arrayContaining(['mabcdefg-1a2b', 'child-of-handed', 'grandchild-asker']));
    expect(withAsk.map((t) => t.id)).not.toContain('sibling-not-asking');
    // What the card does with them: the approval lands on th-1, as it does with the whole list.
    expect(threadApprovals(threads, [approval], withAsk).get('th-1')).toEqual([approval]);
    expect(threadApprovals(threads, [approval], tree).get('th-1')).toEqual([approval]);
    // Without the chain (the first version of this file) the walk stops at the asker and the card shows none.
    expect(threadApprovals(threads, [approval], tasksNamed(tree, words, undefined)).get('th-1')).toBeUndefined();
  });

  it('a chain through a task only a reply names reaches the task the thread was handed: its card still finds the approval', () => {
    // th-2's reply names linked-task-9; th-1 was handed mabcdefg-1a2b. The chain: asker < linked < middle < handed.
    const tree = all.map((t) => (t.id === 'linked-task-9' ? { ...t, parent_task_id: 'middle-task' } : t)).concat([
      task('middle-task', { parent_task_id: 'mabcdefg-1a2b' }),
      task('deep-asker', { parent_task_id: 'linked-task-9' }),
    ]);
    const approval = { id: 'ap-2', requester: { taskId: 'deep-asker' } } as unknown as Approval;
    const kept = tasksNamed(tree, words, undefined, ['deep-asker']);
    expect(kept.map((t) => t.id)).toEqual(expect.arrayContaining(['deep-asker', 'linked-task-9', 'middle-task', 'mabcdefg-1a2b']));
    expect(threadApprovals(threads, [approval], kept).get('th-1')).toEqual(threadApprovals(threads, [approval], tree).get('th-1'));
    expect(threadApprovals(threads, [approval], kept).get('th-1')).toEqual([approval]);
  });

  it('an approval asked under no named task adds nothing: not the roots above it, so their writes leave the array', () => {
    const tree = [
      ...all,
      task('org-root'),
      task('vp-elsewhere', { parent_task_id: 'org-root' }),
      task('far-asker', { parent_task_id: 'vp-elsewhere' }),
    ];
    const first = tasksNamed(tree, words, undefined);
    expect(tasksNamed(tree, words, first, ['far-asker'])).toBe(first);
    const rootWritten = tree.map((t) => (t.id === 'org-root' ? { ...t, title: 'Status: busy' } : t));
    expect(tasksNamed(rootWritten, words, first, ['far-asker'])).toBe(first);
  });

  it('the words of a thread are read once per thread object, and again for a changed one', () => {
    const t = thread({ id: 'th-9', tasks: ['kept-task-1'] });
    expect(threadTaskWords([t]).has('kept-task-1')).toBe(true);
    const kept = wordsOf.get(t);
    expect(kept).toBeDefined();
    threadTaskWords([t]);
    expect(wordsOf.get(t)).toBe(kept);
    const changed = { ...t, tasks: ['kept-task-2'] } as OrgThread;
    expect(threadTaskWords([changed]).has('kept-task-2')).toBe(true);
    expect(threadTaskWords([changed]).has('kept-task-1')).toBe(false);
  });
});
