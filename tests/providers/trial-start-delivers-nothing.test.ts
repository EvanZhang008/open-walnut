/**
 * A trial start delivers no queued message (the trial column, src/core/boot-policy.ts): the session runner's startup
 * recovery leaves every pending row for the server that leads. 2026-11-29: a leader switch's trial on the new
 * machine sent the lead's queued message to the old machine's daemon before the switch declared its home move
 * there; that daemon then kept the new home as a Walnut of its own and refused the new leader's stops of the
 * sessions it held (`not_owned`, `other_walnut`), so the org nodes could not move.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-trial-delivers-nothing'));

import { SessionRunner } from '../../src/providers/claude-code-session.js';
import { WALNUT_HOME } from '../../src/constants.js';
import { enqueueMessage, getQueue, resetCache } from '../../src/core/session-message-queue.js';
import { setBootMode } from '../../src/core/boot-policy.js';
import { endKeptWork } from '../helpers/end-kept-work.js';

beforeEach(async () => {
  await endKeptWork();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
});

afterEach(async () => {
  await endKeptWork();
  setBootMode('normal');
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

async function bootWithAPendingRow(): Promise<{ sent: string[]; sid: string }> {
  const sid = 'trial-pending-session';
  await enqueueMessage(sid, 'Sent before the switch.', { source: 'test' } as never);
  resetCache();
  const runner = new SessionRunner();
  const sent: string[] = [];
  vi.spyOn(runner as unknown as { processNext: (s: string) => Promise<void> }, 'processNext').mockImplementation(async (s: string) => { sent.push(s); });
  runner.init();
  await runner.startupRecoveryDone;
  return { sent, sid };
}

describe('a trial start delivers nothing', () => {
  it('the startup recovery of a trial leaves the pending rows where they are', async () => {
    setBootMode('trial', 'leader-switch');
    const { sent, sid } = await bootWithAPendingRow();
    expect(sent).toEqual([]);
    resetCache();
    expect((await getQueue(sid)).map((r) => r.status)).toEqual(['pending']);
  });

  it('a normal boot delivers them as before', async () => {
    setBootMode('normal');
    const { sent, sid } = await bootWithAPendingRow();
    expect(sent).toContain(sid);
  });
});
