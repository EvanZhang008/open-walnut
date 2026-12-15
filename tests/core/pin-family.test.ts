/**
 * The family of a pin (src/core/pin-family.ts): which subtasks go where a task goes when it
 * is pinned, unpinned or moved to another tier. One rule for the server's pin writes and the
 * page's instant move.
 *
 * 2026-12-07, the user: "if the parent is moved all the children also moved". A leader taken
 * out of Focus from the task menu had left its workers in Focus.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pinFollowers, type PinFamilyRow } from '../../src/core/pin-family.js';

const row = (id: string, fields: Partial<PinFamilyRow> = {}): PinFamilyRow => ({ id, ...fields });
const pinned = { pinned: true };
const ids = (rows: PinFamilyRow[]) => rows.map((t) => t.id);

describe('pinFollowers', () => {
  it('takes every pinned subtask, at every depth, a parent before its own subtasks', () => {
    const tasks = [
      row('leader', pinned),
      row('grandchild', { ...pinned, parent_task_id: 'child-a' }),
      row('child-a', { ...pinned, parent_task_id: 'leader' }),
      row('child-b', { ...pinned, parent_task_id: 'leader' }),
      row('stranger', pinned),
    ];
    expect(ids(pinFollowers(tasks, ['leader']))).toEqual(['child-a', 'grandchild', 'child-b']);
  });

  it('follows an unpinned leader too: the state the user was in when he asked', () => {
    const tasks = [row('leader'), row('child', { ...pinned, parent_task_id: 'leader' })];
    expect(ids(pinFollowers(tasks, ['leader']))).toEqual(['child']);
  });

  it('never takes a subtask that is off the board, and still reaches what is under it', () => {
    const tasks = [
      row('leader', pinned),
      row('unpinned', { parent_task_id: 'leader' }),
      row('under-unpinned', { ...pinned, parent_task_id: 'unpinned' }),
    ];
    expect(ids(pinFollowers(tasks, ['leader']))).toEqual(['under-unpinned']);
  });

  it('never moves the parent or a sibling of the task that moves', () => {
    const tasks = [row('leader', pinned), row('child', { ...pinned, parent_task_id: 'leader' }), row('sibling', { ...pinned, parent_task_id: 'leader' })];
    expect(pinFollowers(tasks, ['child'])).toEqual([]);
  });

  it('never returns a root, also one that sits under another root', () => {
    const tasks = [
      row('leader', pinned),
      row('child', { ...pinned, parent_task_id: 'leader' }),
      row('grandchild', { ...pinned, parent_task_id: 'child' }),
    ];
    expect(ids(pinFollowers(tasks, ['leader', 'child']))).toEqual(['grandchild']);
    expect(ids(pinFollowers(tasks, ['child', 'leader']))).toEqual(['grandchild']);
  });

  it('ends on a loop of parents and ignores a task that names itself', () => {
    const tasks = [row('a', { ...pinned, parent_task_id: 'b' }), row('b', { ...pinned, parent_task_id: 'a' }), row('self', { ...pinned, parent_task_id: 'self' })];
    expect(ids(pinFollowers(tasks, ['a']))).toEqual(['b']);
    expect(pinFollowers(tasks, ['self'])).toEqual([]);
  });

  it('resolves a parent named by the start of its id, the exact id first', () => {
    const tasks = [
      row('lead1234-ab12', pinned),
      row('short-ref', { ...pinned, parent_task_id: 'lead1234' }),
      // `lead` is another task's whole id: the reference names that task, not the longer id.
      row('lead', pinned),
      row('exact-ref', { ...pinned, parent_task_id: 'lead' }),
    ];
    expect(ids(pinFollowers(tasks, ['lead1234-ab12']))).toEqual(['short-ref']);
    expect(ids(pinFollowers(tasks, ['lead']))).toEqual(['exact-ref']);
  });

  it('returns nothing for an id no task has', () => {
    expect(pinFollowers([row('a', pinned)], ['missing'])).toEqual([]);
  });
});

/**
 * The class guard: a code path that moves a task on the pinned board must take its family
 * along, so the move goes through task-manager's pin writes (togglePin, setFocusTier,
 * setPinTierBulk, followPinMove). A NEW file, or a new function of the task store, that sets
 * a task's `pinned` or `focus_tier` itself fails here: route it through those, or add it
 * below with the reason its family stays.
 */
describe('pin writes take the family (class guard)', () => {
  const ROOT = path.resolve(__dirname, '../..');
  const WRITE = /\b[A-Za-z_]\w*\.(?:pinned|focus_tier)\s*=[^=]|delete\s+\w+\.(?:pinned|focus_tier)\b/;
  // Each file that assigns one of the two fields, and why that is right.
  const FILES: Record<string, string> = {
    'src/core/task-manager.ts': 'the pin writes themselves (its functions are listed below)',
    'src/core/offline-merge/pin-fields.ts': 'the queued row write; apply-fields.ts calls followPinMove after it',
    'src/providers/offline-host-core.ts': 'the slice a phone reads while the leader is away; the drain replays the move through setFocusTier',
    'src/core/task-db.ts': 'the row codec: reads and writes the columns, moves nothing',
    'src/replica/write-port.ts': 'drops a custom tier from a copy of a patch before checking it; writes no task',
    'src/replica/ask-launch.ts': 'the fields of a task about to be created: it has no subtasks',
    'src/core/org/threads-model.ts': 'a thread\'s retired `pinned` field, not a task\'s',
    'src/core/human-inbox/store.ts': 'a letter\'s pin, not a task\'s',
    'src/core/conversations.ts': 'a chat conversation\'s pin, not a task\'s',
    'src/core/companion-conversations.ts': 'a chat conversation\'s pin, not a task\'s',
    'src/core/host-slice-pieces.ts': 'builds the copy of a task a host reads; writes no task',
    'src/core/task-bulk-get.ts': 'builds an answer row; writes no task',
    'src/ops/tasks.ts': 'builds an answer row; writes no task',
  };
  // The task store's functions that assign them, and how each keeps the family together.
  const STORE_FUNCTIONS: Record<string, string> = {
    pinMoves: 'the one mover: its `follow` takes the family',
    togglePin: 'calls moves.follow',
    setFocusTier: 'calls moves.follow',
    deleteCustomTier: 'every member of a deleted tier lands in Satellite: nobody moved a parent',
    fileTasksLocked: 'a plugin filing names each task its own place',
  };

  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) sourceFiles(full, out);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
    }
    return out;
  }
  const store = fs.readFileSync(path.join(ROOT, 'src/core/task-manager.ts'), 'utf8');

  it('no file outside the list assigns a pin field', () => {
    const writers = sourceFiles(path.join(ROOT, 'src'))
      .filter((file) => WRITE.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .sort();
    expect(writers).toEqual(Object.keys(FILES).sort());
  });

  it('no function of the task store outside the list assigns a pin field', () => {
    const lines = store.split('\n');
    const writers = new Set<string>();
    let current = '';
    for (const line of lines) {
      const fn = line.match(/^(?:export )?(?:async )?function (\w+)/);
      if (fn) current = fn[1];
      if (WRITE.test(line)) writers.add(current);
    }
    expect([...writers].sort()).toEqual(Object.keys(STORE_FUNCTIONS).sort());
  });

  it('every pin write of the task store, and the drain, takes the family', () => {
    const body = (name: string) => {
      const at = store.indexOf(`export async function ${name}(`);
      expect(at, name).toBeGreaterThan(-1);
      return store.slice(at, store.indexOf('\nexport ', at + 1));
    };
    for (const name of ['togglePin', 'setFocusTier', 'setPinTierBulk', 'followPinMove']) {
      expect(body(name), name).toContain('moves.follow(');
    }
    const drain = fs.readFileSync(path.join(ROOT, 'src/core/offline-merge/apply-fields.ts'), 'utf8');
    expect(drain).toContain('tm.followPinMove(taskId)');
  });
});
