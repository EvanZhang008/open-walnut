/**
 * The boot load's decode (task-store-load.ts decodeTaskRowsInSlices) gives the loop a turn before
 * its first slice: the turn that brought the rows (the read's last part and its join) decodes none.
 *
 * 2026-12-15, the boot load of 8,853 tasks (tests/core/task-store-boot-load-budget.test.ts, its turns
 * labelled): that turn and the first slice together were the load's longest hold, up to 39 ms of
 * loop CPU against 4 ms slices.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-decode-slices'));

import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { decodeTaskRowsInSlices, type TaskRow } from '../../src/core/task-store-load.js';

describe('the boot load\'s decode', () => {
  it('decodes no row in the turn that called it, then every row in order', async () => {
    await tm.addTasksBulk(Array.from({ length: 40 }, (_, i) => ({ title: `Task ${i}`, project: 'Acme', note: `note ${i}` })) as never);
    const rows = taskDb.getDb()!.prepare('SELECT * FROM tasks ORDER BY id').all() as TaskRow[];
    expect(rows).toHaveLength(40);
    let read = 0;
    const counted = new Proxy(rows, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) read++;
        return Reflect.get(target, key, receiver);
      },
    });
    const decoding = decodeTaskRowsInSlices(counted, false);
    expect(read, 'rows decoded in the turn that called the decode').toBe(0);
    const { tasks } = await decoding;
    expect(read).toBe(rows.length);
    expect(tasks.map((t) => t.id)).toEqual(rows.map((r) => String(r.id)));
  });
});
