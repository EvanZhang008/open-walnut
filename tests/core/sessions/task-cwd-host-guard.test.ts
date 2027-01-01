/**
 * Ratchet: every write of a task's folder records the host it lives on (Task.cwd_place), in the
 * same object: through the one helper (src/core/sessions/folder-record.ts folderRecord, a host
 * named) or a `cwd_place` key of its own. 2026-12-19: a move of a task to another host could not
 * say "this folder on that host", so the task's next fresh start went back to the old host's
 * folder; a new writer of `cwd` alone would bring that back for its tasks. The scan
 * (tests/helpers/task-cwd-writes.ts) reads src/ for the task writers' patches (addTask,
 * addTaskIdempotently, addTaskFull, addTasksBulk, updateTask, updateTaskRaw, updateTasksBulk), the variables and
 * helpers those patches are built from, create inputs and typed patches, and task-manager's own
 * `task.cwd =` writes.
 */
import { describe, it, expect } from 'vitest';
import { cwdWrites, cwdWritesIn, patchKeys } from '../../helpers/task-cwd-writes';

/** Every writer today, by file and call: a new one fails here until it is decided. */
const KNOWN = [
  'src/core/offline-merge/apply-session.ts updateTaskRaw',
  'src/core/routines/run-start-deps.ts updateTaskRaw',
  'src/core/session-hooks/builtins.ts updateTask',
  'src/core/sessions/adopt-search-session.ts addTask',
  'src/core/sessions/caller-placement.ts addTask via input via stampedFolder via createTimeFolder() from src/core/offline-merge/apply-v2.ts',
  'src/core/sessions/caller-placement.ts addTaskIdempotently via createInput via stampedFolder via createTimeFolder() from src/web/routes/api-v1.ts',
  'src/core/sessions/engine-switch-resume.ts updateTaskRaw',
  'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
  'src/core/sessions/engine-switch.ts updateTaskRaw',
  // A task with no session yet: its folder on the host it was moved to (folderRecord).
  'src/core/transfer/move-unstarted.ts updateTaskRaw',
  'src/core/sessions/external-session-import.ts addTask',
  'src/core/sessions/folder-gone.ts updateTask',
  'src/core/sessions/lane-ask-link.ts addTask',
  'src/core/sessions/lane-ask-link.ts addTasksBulk via creates',
  'src/core/sessions/quick-start.ts addTaskIdempotently',
  'src/core/sessions/quick-start.ts updateTask',
  'src/core/task-manager.ts addTask row',
  'src/core/task-manager.ts task.cwd =',
];

const planted = (code: string) => cwdWritesIn('src/core/planted.ts', code);

describe('every write of a task folder names its host', () => {
  const writes = cwdWrites();

  it('finds exactly the known writers', () => {
    expect(writes.map((w) => `${w.file} ${w.fn}`).sort()).toEqual([...KNOWN].sort());
  });

  it('each names cwd_place or goes through folderRecord with a host', () => {
    expect(writes.filter((w) => !w.hosted).map((w) => `${w.file}:${w.line} ${w.fn}`)).toEqual([]);
  });

  it('catches a planted write of the folder alone, in each shape', () => {
    const shapes = [
      "await updateTask(id, { cwd: next }, { source: 'x' })",
      'await updateTaskRaw(id, (cur) => ({ phase: cur.phase, cwd }), { source: "x" })',
      'await updateTaskRaw(id, (cur) => { if (!cur) return null; return { start_queue: null, cwd: a.cwd } })',
      'await addTask({ title, ...(dir ? { cwd: dir } : {}) })',
      'const createInput = { title, cwd: dir }',
      // The other writers.
      'await addTaskFull({ title, cwd: dir })',
      'await addTasksBulk([{ title, cwd: dir }])',
      'await tm.updateTasksBulk([{ id, patch: { cwd: dir } }])',
      // A patch built before the call: a variable, a typed patch, rows pushed, a helper, a spread.
      'const patch = { cwd: dir };\nawait updateTask(id, patch);',
      'const updates: UpdateTaskInput = { cwd: dir, title };',
      'const rows: Array<{ meta: M; task: T }> = [];\nfor (const m of all) rows.push({ meta: m, task: { title: m.t, cwd: m.dir } });\nawait tm.addTasksBulk(rows.map((r) => r.task));',
      'function patchFor(dir: string) { return { cwd: dir, note: "" } }\nawait updateTask(id, patchFor(d));',
      'const p = { cwd: d };\nawait updateTask(id, { ...p, title });',
      'const patch: Record<string, unknown> = {};\npatch.cwd = dir;\nawait updateTask(id, patch);',
      // A host that is no host: undefined, or a read of the row's own place.
      'await updateTask(id, folderRecord(next, undefined))',
      'await updateTask(id, { ...folderRecord(next, undefined), title })',
      'await updateTaskRaw(id, (cur) => ({ cwd, note: cur.cwd_place }))',
    ];
    for (const code of shapes) {
      const found = planted(code);
      expect(found, code).toHaveLength(1);
      expect(found[0].hosted, code).toBe(false);
    }
  });

  it('passes the same writes when the same object names the host', () => {
    const shapes = [
      "await updateTask(id, folderRecord(next, host), { source: 'x' })",
      "await updateTask(id, { ...folderRecord(next, '__local__'), cwd_missing: null })",
      'await addTask({ title, cwd: dir, cwd_place: place })',
      'await addTask({ title, ...(dir ? folderRecord(dir, host) : {}) })',
      'await addTasksBulk([{ title, ...folderRecord(dir, host) }])',
      "const patch = { ...folderRecord(dir, '__local__') };\nawait updateTask(id, patch);",
      'const patch: Record<string, unknown> = {};\npatch.cwd = dir;\npatch.cwd_place = { host, cwd: dir };\nawait updateTask(id, patch);',
      'function patchFor(dir: string) { return folderRecord(dir, host) }\nawait updateTask(id, patchFor(d));',
      'await updateTaskRaw(id, (cur) => ({ ...takeoverPlace(state, cur, folder) }))',
    ];
    for (const code of shapes) {
      const found = planted(code);
      expect(found, code).toHaveLength(1);
      expect(found[0].hosted, code).toBe(true);
    }
    // A task-manager row write with no place beside it, and one with it.
    expect(cwdWritesIn('src/core/task-manager.ts', 'function f(task) {\n  task.cwd = next;\n  return task;\n}')).toMatchObject([{ fn: 'task.cwd =', hosted: false }]);
    expect(cwdWritesIn('src/core/task-manager.ts', 'function f(task) {\n  task.cwd = next;\n  if (x) y(task.cwd_place);\n}')).toMatchObject([{ fn: 'task.cwd =', hosted: false }]);
    expect(cwdWritesIn('src/core/task-manager.ts', 'function f(task) {\n  task.cwd = next;\n  task.cwd_place = p;\n}')).toMatchObject([{ fn: 'task.cwd =', hosted: true }]);
  });

  it('a cwd that is no key of the task patch is no write', () => {
    // A nested value (a queued start's own params), a string, a comment, a call's argument.
    expect(planted("await updateTaskRaw(id, { start_queue: { params: { cwd: x } } }, { source: 'x' })")).toEqual([]);
    expect(planted("await updateTask(id, { note: 'cwd: here' }) // cwd: there")).toEqual([]);
    expect(planted('await updateTask(id, { title: name(a, cwd) })')).toEqual([]);
    // An object with a folder that no write takes, and a helper that only reads one.
    expect(planted('const launch = { cwd: dir, host };\nawait updateTask(id, { title });')).toEqual([]);
    expect(planted('function where(t) { return { cwd: t.cwd } }\nawait updateTask(id, { title: where(t).cwd });')).toEqual([]);
    expect([...patchKeys('{ a, ...(x ? { cwd } : {}), b: { cwd: 1 } }')].sort()).toEqual(['a', 'b', 'cwd']);
  });
});
