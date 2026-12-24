/**
 * A part of the changed instructions counts as told only when its answer left the server
 * (GET /api/v1/me/open?hook=compact&part=i). The route gives up on a slow read (OPEN_ITEMS_MS) while the
 * read goes on: recorded then, a rule the session never got named the prompt its row moves to at the
 * boundary, and was not told again until the next compaction.
 *
 * Real startServer and route; the deadline is shortened, and the argv probe of the session's process
 * (its launch prompt) answers when the test lets it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-me-open-late-part'));
const seam = vi.hoisted(() => ({ ms: 8_000, reads: [] as Array<Promise<unknown>>, probe: async (): Promise<string[] | null> => null }));
vi.mock('../../../src/core/sessions/hook-checks-within.js', async (original) => {
  const real = await original<typeof import('../../../src/core/sessions/hook-checks-within.js')>();
  const checksWithin: typeof real.checksWithin = (what, checks, _ms, now) => real.checksWithin(what, Object.fromEntries(
    Object.entries(checks).map(([name, read]) => [name, () => { const run = read(); seam.reads.push(run); return run; }]),
  ) as typeof checks, seam.ms, now);
  return { ...real, checksWithin };
});
vi.mock('../../../src/providers/daemon-connection.js', async (original) => ({ ...await original<object>(), probeDaemonSessionArgs: () => seam.probe() }));

import { WALNUT_HOME } from '../../../src/constants.js';
import { startServer, stopServer } from '../../../src/web/server.js';
import { addTask } from '../../../src/core/task-manager.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js';
import { enqueueMessage, markProcessing, removeProcessed } from '../../../src/core/session-message-queue.js';
import { WALNUT_PROMPT_MARK, defaultInstructions } from '../../../src/core/sessions/session-context.js';
import { notePlaceCompaction } from '../../../src/core/sessions/place-notice.js';
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js';

const FORWARD = TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith("- A message of the user's that belongs to another task"))!;
let server: HttpServer;
let port: number;

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  server = await startServer({ port: 0, dev: true });
  port = (server.address() as { port: number }).port;
}, 60_000);
afterAll(async () => {
  await stopServer();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});
beforeEach(() => { seam.ms = 8_000; seam.reads = []; });

/** A session on an old prompt whose CLI was launched on all of today's rules but one. */
async function resumed() {
  const { task } = await addTask({ title: 'Worker', project: 'marina' });
  const sid = randomUUID();
  await createSessionRecord(sid, task.id, task.project, WALNUT_HOME);
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: `${WALNUT_PROMPT_MARK} (old rules)` });
  const launch = [WALNUT_PROMPT_MARK, ...defaultInstructions(task).split('\n').filter((l) => l !== FORWARD)].join('\n');
  return { sid, launch };
}
async function hookPart(sid: string): Promise<{ text: string; late?: boolean; instructionPart?: unknown }> {
  const res = await fetch(`http://localhost:${port}/api/v1/me/open?hook=compact&part=1&of=4`, { headers: { 'x-walnut-caller-sid': sid } });
  expect(res.status).toBe(200);
  return await res.json() as never;
}
async function nextLine(sid: string): Promise<string> {
  await enqueueMessage(sid, 'After the compaction');
  const batch = await markProcessing(sid);
  await removeProcessed(sid, batch.map((r) => r.id));
  return batch.map((r) => r.message).join('\n\n');
}

describe('a part of the changed instructions, through the route', () => {
  it('in time: told once its answer went out, and not again after the row moved to the launch prompt', async () => {
    const { sid, launch } = await resumed();
    seam.probe = async () => ['claude', '--append-system-prompt', launch];
    const answer = await hookPart(sid);
    expect(answer.instructionPart).toEqual({ part: 1, of: 1 });
    expect(answer.text).toContain(FORWARD);
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))!.taskRoutingNoted?.onLaunch).toBe(true), { timeout: 10_000 });
    await notePlaceCompaction(sid, 'b1', Date.now(), launch);
    expect(await nextLine(sid)).toBe('After the compaction');
  });

  it('past the deadline: nothing is told, so the next message carries the rule', async () => {
    const { sid, launch } = await resumed();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    seam.probe = async () => { await held; return ['claude', '--append-system-prompt', launch]; };
    seam.ms = 100;
    const answer = await hookPart(sid);
    expect(answer.late).toBe(true);
    expect(answer.text).not.toContain(FORWARD);
    // The read the route left behind goes on to its end.
    release();
    const [left] = await Promise.all(seam.reads) as Array<{ text: string }>;
    expect(left.text).toContain(FORWARD);
    expect((await getSessionByClaudeId(sid))!.taskRoutingNoted).toBeUndefined();
    await notePlaceCompaction(sid, 'b1', Date.now(), launch);
    expect((await getSessionByClaudeId(sid))!.appliedAppendSystemPrompt).toBe(launch);
    expect(await nextLine(sid)).toContain(FORWARD);
  });
});
