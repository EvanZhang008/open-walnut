/**
 * The per-session notice of a host copy is worked out again only when an input of it changed
 * (src/core/sessions/current-instructions.ts). A build runs every few seconds for every connected
 * host, and for 105 active sessions each one built, hashed and parsed the session's default
 * instructions again: 17 of the 35 MB a build allocated (2026-12-05).
 *
 * - an unchanged build builds no default instructions again, and its slice is the same;
 * - a changed input gives the new notice at the next build: a profile edit, a switch, the task row,
 *   a compaction, a new spawn prompt; and a notice a host told is recorded from a build that hit the memo.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-slice-notice-memo'));
import { USER_FILE, WALNUT_HOME } from '../../src/constants.js';
import { addTask, updateTask } from '../../src/core/task-manager.js';
import { updateConfig } from '../../src/core/config-manager.js';
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { buildHostSlice } from '../../src/core/host-slice.js';
import { _currentInstructionsBuiltForTesting } from '../../src/core/sessions/current-instructions.js';
import { NOTICE_GAP_MS, _hostPlansComputedForTesting, instructionNoticeForHost, noteInstructionNoticeToldByHost } from '../../src/core/sessions/instruction-notice.js';
import { notePlaceCompaction } from '../../src/core/sessions/place-notice.js';
import { buildSessionContext } from '../../src/core/sessions/session-context.js';
import { refreshUserProfile } from '../../src/core/sessions/user-profile-context.js';
import { TEAM_CHARTER_WORKER } from '../../src/core/team-charter.js';
import type { Config } from '../../src/core/types.js';

const FORWARD = TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith("- A message of the user's that belongs to another task"))!;
const current = async (taskId: string) => (await buildSessionContext(taskId)).systemPrompt;
const withoutRelay = async (taskId: string) => (await current(taskId)).split('\n').filter((l) => l !== FORWARD).join('\n');

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

/** Sessions on `n` tasks, each spawned on today's instructions but for one rule (so a notice is due), alive and running. */
async function sessions(n: number): Promise<Array<{ sid: string; taskId: string }>> {
  const out: Array<{ sid: string; taskId: string }> = [];
  for (let i = 0; i < n; i++) {
    const { task } = await addTask({ title: `Worker ${i}`, project: 'Mobile' });
    const sid = randomUUID();
    await createSessionRecord(sid, task.id, task.project, WALNUT_HOME, { pid: process.pid });
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: await withoutRelay(task.id), process_status: 'running' });
    out.push({ sid, taskId: task.id });
  }
  return out;
}
const rowOf = async (sid: string) => (await buildHostSlice('__local__')).sessions.find((s) => s.sid === sid);
const built = _currentInstructionsBuiltForTesting;

describe('the class: the notice builds no default instructions of its own', () => {
  it('instruction-notice.ts reads them through current-instructions.ts only', () => {
    const src = fsSync.readFileSync(path.resolve(__dirname, '../../src/core/sessions/instruction-notice.ts'), 'utf8');
    expect(src).not.toMatch(/import \{[^}]*\bdefaultInstructions\b/);
    expect(src).not.toMatch(/\bdefaultInstructions\(/);
    expect(src).toMatch(/currentInstructionsOf\(/);
  });
});

describe('an unchanged build', () => {
  it('builds no default instructions again, and sends the same slice', async () => {
    const list = await sessions(4);
    const first = await buildHostSlice('__local__');
    expect(first.sessions.filter((s) => s.taskRoutingPolicy)).toHaveLength(4);
    const after = built();
    const plans = _hostPlansComputedForTesting();
    expect(after).toBeGreaterThan(0);
    expect(plans).toBeGreaterThanOrEqual(4);
    const second = await buildHostSlice('__local__');
    const third = await buildHostSlice('__local__');
    expect(built()).toBe(after);
    // Nor is what is due worked out again, or its notice rendered again.
    expect(_hostPlansComputedForTesting()).toBe(plans);
    expect(second.hash).toBe(first.hash);
    expect(third.hash).toBe(first.hash);
    expect(second.sessions.find((s) => s.sid === list[0]!.sid)?.taskRoutingPolicy).toContain(FORWARD);
  });
});

describe('the clock is still asked at every build', () => {
  it('a notice held back by the gap after the last one comes out once the gap is over, from the same plan', async () => {
    const [s] = await sessions(1);
    const row = async (now?: number) => (await buildHostSlice('__local__', now)).sessions.find((r) => r.sid === s!.sid);
    // Told on today's prompt by its host.
    const due = (await row())!.taskRoutingDue!;
    await noteInstructionNoticeToldByHost(s!.sid, due);
    expect(await row()).not.toHaveProperty('taskRoutingPolicy');
    // The user's profile gains a rule: due, but inside the gap after the notice just told.
    await fs.mkdir(path.dirname(USER_FILE), { recursive: true });
    await fs.writeFile(USER_FILE, '---\nname: User Profile\n---\n\n## Standing rules\n- A rule the user gave a minute ago, worded like a real one.\n');
    // A later mtime, set rather than waited for: the profile's cache keys on the file's stat.
    { const edited = new Date(Date.now() + 5_000); await fs.utimes(USER_FILE, edited, edited); }
    await refreshUserProfile();
    expect(await row()).not.toHaveProperty('taskRoutingPolicy');
    const plans = _hostPlansComputedForTesting();
    const later = await row(Date.now() + NOTICE_GAP_MS + 60_000);
    expect(later?.taskRoutingPolicy).toContain('A rule the user gave a minute ago');
    expect(_hostPlansComputedForTesting()).toBe(plans);
    // And inside the gap again (an earlier clock): nothing, from the same plan.
    expect(await row()).not.toHaveProperty('taskRoutingPolicy');
    expect(_hostPlansComputedForTesting()).toBe(plans);
  });
});

describe('a changed input gives the new notice at the next build', () => {
  const RULE = 'A rule the user gave while the session ran, worded the way real ones are.';
  const user = async (rules: string[]) => {
    await fs.mkdir(path.dirname(USER_FILE), { recursive: true });
    await fs.writeFile(USER_FILE, `---\nname: User Profile\n---\n\n## Standing rules\n${rules.map((r) => `- ${r}`).join('\n')}\n`);
    // A later mtime, set rather than waited for: the profile's cache keys on the file's stat.
    { const edited = new Date(Date.now() + 5_000); await fs.utimes(USER_FILE, edited, edited); }
    await refreshUserProfile();
  };

  it('a profile edit', async () => {
    const [s] = await sessions(1);
    await user(['Standing rule one, kept as it is.']);
    await updateSessionRecord(s!.sid, { appliedAppendSystemPrompt: await current(s!.taskId) });
    expect(await rowOf(s!.sid)).not.toHaveProperty('taskRoutingPolicy');
    const before = built();
    await user(['Standing rule one, kept as it is.', RULE]);
    const row = await rowOf(s!.sid);
    expect(row?.taskRoutingPolicy).toContain(RULE);
    expect(built()).toBeGreaterThan(before);
    // And the edit is the base now: the same build again hits.
    const settled = built();
    expect((await rowOf(s!.sid))?.taskRoutingDue).toBe(row?.taskRoutingDue);
    expect(built()).toBe(settled);
  });

  it('a switch flipped in the config', async () => {
    const [s] = await sessions(1);
    await updateSessionRecord(s!.sid, { appliedAppendSystemPrompt: await current(s!.taskId) });
    expect(await rowOf(s!.sid)).not.toHaveProperty('taskRoutingPolicy');
    await updateConfig({ experimental: { task_threads: true } } as Partial<Config>);
    const row = await rowOf(s!.sid);
    expect(row?.taskRoutingPolicy, 'every task keeps Threads now: its prompt has the rules a session spawned before lacks').toBeTruthy();
    // Flipped back: nothing is due again.
    await updateConfig({ experimental: { task_threads: false } } as Partial<Config>);
    expect(await rowOf(s!.sid)).not.toHaveProperty('taskRoutingPolicy');
  });

  it('a task row written since', async () => {
    const [s] = await sessions(1);
    await updateSessionRecord(s!.sid, { appliedAppendSystemPrompt: await current(s!.taskId) });
    expect(await rowOf(s!.sid)).not.toHaveProperty('taskRoutingPolicy');
    const before = built();
    await updateTask(s!.taskId, { threads_on: true });
    expect((await rowOf(s!.sid))?.taskRoutingPolicy, 'the task keeps Threads now').toBeTruthy();
    expect(built()).toBeGreaterThan(before);
  });

  it('a new spawn prompt, and a told notice recorded from a build that hit the memo', async () => {
    const [s] = await sessions(1);
    const first = await rowOf(s!.sid);
    expect(first?.taskRoutingDue).toBeTruthy();
    const warm = built();
    // A build that hits the memo still leaves the notice for the host to report as told.
    const again = await rowOf(s!.sid);
    expect(built()).toBe(warm);
    expect(again?.taskRoutingDue).toBe(first?.taskRoutingDue);
    await noteInstructionNoticeToldByHost(s!.sid, again!.taskRoutingDue!);
    expect(await rowOf(s!.sid)).not.toHaveProperty('taskRoutingPolicy');
    // A compaction makes it due again, from the memo, under a new key.
    await notePlaceCompaction(s!.sid, 'boundary-1');
    const restated = await rowOf(s!.sid);
    expect(restated?.taskRoutingDue).toBeTruthy();
    expect(restated?.taskRoutingDue).not.toBe(first?.taskRoutingDue);
    // A respawn on today's prompt: nothing is due.
    await updateSessionRecord(s!.sid, { appliedAppendSystemPrompt: await current(s!.taskId) });
    expect(await rowOf(s!.sid)).not.toHaveProperty('taskRoutingPolicy');
    expect(built()).toBe(warm);
  });
});

describe('rows trusted as read only are checked', () => {
  const live = (prompt: string) => ({
    claudeSessionId: 's-edit', appliedAppendSystemPrompt: prompt, process_status: 'running' as const, lastActiveAt: new Date().toISOString(),
    engine: undefined, lastCompactUuid: undefined, lastCompactAt: undefined, taskRoutingNoted: undefined,
  });
  it('a task edited in place gets the new notice, never the remembered one', async () => {
    const { task } = await addTask({ title: 'Edited in place', project: 'Mobile' });
    const row = { ...task };
    const record = live(await current(task.id));
    const ask = () => instructionNoticeForHost(record, row, Date.now(), { rowsAreReadOnly: true });
    expect(ask()).toBeNull();
    row.threads_on = true;
    expect(ask()?.policy, 'the task keeps Threads now').toBeTruthy();
  });
  it('a session row edited in place gets the new notice, never the remembered one', async () => {
    const { task } = await addTask({ title: 'Row edited in place', project: 'Mobile' });
    const record = live(await withoutRelay(task.id));
    const ask = () => instructionNoticeForHost(record, task, Date.now(), { rowsAreReadOnly: true });
    expect(ask()?.policy).toContain(FORWARD);
    record.appliedAppendSystemPrompt = await current(task.id);
    expect(ask()).toBeNull();
  });
});
