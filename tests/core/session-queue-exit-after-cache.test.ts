/**
 * A row's exit (SESSION_QUEUE_LEFT) is told only once the queue's cache holds the write that made it.
 *
 * 2026-12-08, on production: a message to a reopened task was parked on its gone folder, which Walnut
 * was bringing back. The exit's reader (sessions/undelivered-tell.ts) read the row from the cache
 * while the cache still held it as 'processing', so it did not see a row waiting on its folder and
 * told the asker "not delivered"; the message went a moment later.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-queue-exit-after-cache'));

import { enqueueMessage, getQueue, markProcessing, parkMessages, resetCache } from '../../src/core/session-message-queue.js';
import { WALNUT_HOME } from '../../src/constants.js';
import { bus, EventNames } from '../../src/core/event-bus.js';

const SID = 'queue-exit-after-cache';

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
});

afterEach(async () => {
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('a queue exit is told after the cache holds its write', () => {
  it('a reader of a park reads the row parked, never still processing', async () => {
    await enqueueMessage(SID, 'Is the hedge trimmed?');
    const batch = await markProcessing(SID);
    expect(batch).toHaveLength(1);

    const seen: string[] = [];
    const told = new Promise<void>((resolve) => {
      bus.subscribe('test-exit-after-cache', async (event) => {
        if (event.name !== EventNames.SESSION_QUEUE_LEFT) return;
        const d = event.data as { sessionId: string; messageIds: string[] };
        if (d.sessionId !== SID) return;
        // Read at once, as the delivery ledger and the undelivered tell do.
        for (const m of await getQueue(SID)) if (d.messageIds.includes(m.id)) seen.push(m.status);
        resolve();
      }, { global: true, interest: [EventNames.SESSION_QUEUE_LEFT] });
    });
    try {
      await parkMessages(batch, 'Working directory no longer exists: /tmp/hedge');
      // Told before the park's write resolves its caller.
      await Promise.race([told, new Promise((_, reject) => setTimeout(() => reject(new Error('the park told no exit')), 5_000))]);
      expect(seen).toEqual(['parked']);
    } finally {
      bus.unsubscribe('test-exit-after-cache');
    }
  });
});
