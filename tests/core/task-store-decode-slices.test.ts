/**
 * The boot load's decode (task-store-load.ts decodeTaskRowsInSlices) lets the loop's timers and I/O
 * run before its first slice: the callback that brought the rows (the read's last part and its
 * join) decodes none, and a timer due by then fires before the first row is decoded.
 *
 * 2026-12-15, the boot load of 8,853 tasks (tests/core/task-store-boot-load-budget.test.ts, its turns
 * labelled): that turn and the first slice together were the load's longest hold, up to 39 ms of
 * loop CPU against 4 ms slices. One immediate between them was not enough: set from an I/O callback
 * it runs in the same iteration's check phase, so a timer still waited for both.
 */
import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-decode-slices'));

import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { decodeTaskRowsInSlices, type TaskRow } from '../../src/core/task-store-load.js';

let filled: Promise<unknown> | null = null;
async function storeRows(): Promise<TaskRow[]> {
  filled ??= tm.addTasksBulk(Array.from({ length: 40 }, (_, i) => ({ title: `Task ${i}`, project: 'Acme', note: `note ${i}` })) as never);
  await filled;
  return taskDb.getDb()!.prepare('SELECT * FROM tasks ORDER BY id').all() as TaskRow[];
}

/** The rows, telling `onRead` at each row read. */
function counted(rows: TaskRow[], onRead: () => void): TaskRow[] {
  return new Proxy(rows, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) onRead();
      return Reflect.get(target, key, receiver);
    },
  });
}

describe('the boot load\'s decode', () => {
  it('decodes no row in the turn that called it, then every row in order', async () => {
    const rows = await storeRows();
    expect(rows).toHaveLength(40);
    let read = 0;
    const decoding = decodeTaskRowsInSlices(counted(rows, () => { read++; }), false);
    expect(read, 'rows decoded in the turn that called the decode').toBe(0);
    const { tasks } = await decoding;
    expect(read).toBe(rows.length);
    expect(tasks.map((t) => t.id)).toEqual(rows.map((r) => String(r.id)));
  });

  it('called from an I/O callback, as the read\'s last part is, lets a due timer fire before its first row', async () => {
    const rows = await storeRows();
    const seen: string[] = [];
    const channel = new MessageChannel();
    const done = new Promise<void>((resolve, reject) => {
      // A worker's message, as readTaskRowsOffThread's parts come: this callback runs in the poll phase.
      channel.port2.once('message', () => {
        setTimeout(() => { seen.push('timer'); }, 0);
        // Due by the loop's next timers phase, whatever the host's speed: a timer runs only once its
        // 1 ms has passed by the loop's clock, read again before that phase.
        const at = performance.now();
        while (performance.now() - at < 3) { /* the read's tail holding the loop */ }
        decodeTaskRowsInSlices(counted(rows, () => { if (!seen.includes('first row')) seen.push('first row'); }), false)
          .then(() => { resolve(); }, reject);
      });
    });
    channel.port1.postMessage('rows');
    try {
      await done;
    } finally {
      channel.port1.close();
    }
    expect(seen).toEqual(['timer', 'first row']);
  });
});
