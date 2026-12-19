/**
 * Ratchet: every write of a task's folder records the host it lives on (Task.cwd_host), through the
 * one helper (src/core/sessions/folder-record.ts folderRecord) or a `cwd_host` key of its own.
 * 2026-12-19: a move of a task to another host could not say "this folder on that host", so the
 * task's next fresh start went back to the old host's folder; a new writer of `cwd` alone would
 * bring that back for its tasks. The scan (tests/helpers/task-cwd-writes.ts) reads src/ for
 * addTask / updateTask / updateTaskRaw patches naming `cwd`, create inputs built before the call,
 * and task-manager's own `task.cwd =` writes.
 */
import { describe, it, expect } from 'vitest';
import { cwdWrites, cwdWritesIn, patchKeys } from '../../helpers/task-cwd-writes';

/** Every writer today, by file and call: a new one fails here until it is decided. */
const KNOWN = [
  'src/core/offline-merge/apply-session.ts updateTaskRaw',
  'src/core/routines/run-start-deps.ts updateTaskRaw',
  'src/core/session-hooks/builtins.ts updateTask',
  'src/core/sessions/adopt-search-session.ts addTask',
  'src/core/sessions/engine-switch-resume.ts updateTaskRaw',
  'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
  'src/core/sessions/engine-switch.ts updateTaskRaw',
  'src/core/sessions/external-session-import.ts addTask',
  'src/core/sessions/folder-gone.ts updateTask',
  'src/core/sessions/lane-ask-link.ts addTask',
  'src/core/sessions/quick-start.ts addTask',
  'src/core/sessions/quick-start.ts updateTask',
  'src/core/task-manager.ts addTask row',
  'src/core/task-manager.ts task.cwd =',
];

describe('every write of a task folder names its host', () => {
  const writes = cwdWrites();

  it('finds exactly the known writers', () => {
    expect(writes.map((w) => `${w.file} ${w.fn}`).sort()).toEqual([...KNOWN].sort());
  });

  it('each names cwd_host or goes through folderRecord', () => {
    expect(writes.filter((w) => !w.hosted).map((w) => `${w.file}:${w.line} ${w.fn}`)).toEqual([]);
  });

  it('catches a planted write of the folder alone, in each shape', () => {
    const planted = [
      "await updateTask(id, { cwd: next }, { source: 'x' })",
      'await updateTaskRaw(id, (cur) => ({ phase: cur.phase, cwd }), { source: "x" })',
      'await updateTaskRaw(id, (cur) => { if (!cur) return null; return { start_queue: null, cwd: a.cwd } })',
      'await addTask({ title, ...(dir ? { cwd: dir } : {}) })',
      'const createInput = { title, cwd: dir }',
    ];
    for (const code of planted) {
      const found = cwdWritesIn('src/core/planted.ts', code);
      expect(found, code).toHaveLength(1);
      expect(found[0].hosted, code).toBe(false);
    }
    // The same writes with the host pass.
    expect(cwdWritesIn('src/core/planted.ts', "await updateTask(id, folderRecord(next, host), { source: 'x' })")[0].hosted).toBe(true);
    expect(cwdWritesIn('src/core/planted.ts', 'await addTask({ title, cwd: dir, cwd_host: host })')[0].hosted).toBe(true);
    // A task-manager row write with no host beside it.
    const tm = cwdWritesIn('src/core/task-manager.ts', 'function f(task) {\n  task.cwd = next;\n  return task;\n}');
    expect(tm).toMatchObject([{ fn: 'task.cwd =', hosted: false }]);
  });

  it('a cwd that is no key of the task patch is no write', () => {
    // A nested value (a queued start's own params), a string, a comment, a call's argument.
    expect(cwdWritesIn('src/core/planted.ts', "await updateTaskRaw(id, { start_queue: { params: { cwd: x } } }, { source: 'x' })")).toEqual([]);
    expect(cwdWritesIn('src/core/planted.ts', "await updateTask(id, { note: 'cwd: here' }) // cwd: there")).toEqual([]);
    expect(cwdWritesIn('src/core/planted.ts', 'await updateTask(id, { title: name(a, cwd) })')).toEqual([]);
    expect([...patchKeys('{ a, ...(x ? { cwd } : {}), b: { cwd: 1 } }')].sort()).toEqual(['a', 'b', 'cwd']);
  });
});
