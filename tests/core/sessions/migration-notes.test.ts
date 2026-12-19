/**
 * Migration notes (src/core/sessions/migration-notes.ts): a session running on Threads rules older than
 * an experiment that changed them hears once, in plain words, what changed and what to do about its
 * existing threads, inside the instruction notice and ahead of the changed rules.
 *
 * - an old-prompt session with the experiment on gets the note once, before the rules, recorded in the
 *   notice's own told record; again only after a new compaction boundary;
 * - a session spawned on the new rules never gets it, even when another rule is due;
 * - with no note due the notice is byte for byte as before;
 * - two notes due: both, in registry order, and the restatement after a compaction still fits its room.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-migration-notes'));
import { WALNUT_HOME } from '../../../src/constants.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { addTask } from '../../../src/core/task-manager.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js';
import { markProcessing, removeProcessed, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { notePlaceCompaction } from '../../../src/core/sessions/place-notice.js';
import { buildSessionContext } from '../../../src/core/sessions/session-context.js';
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js';
import { instructionNoticeFor, instructionRestatementParts } from '../../../src/core/sessions/instruction-notice.js';
import { dueChanges, parseInstructions, renderDue } from '../../../src/core/sessions/instruction-diff.js';
import { MIGRATION_NOTES, migrationNotesDue } from '../../../src/core/sessions/migration-notes.js';
import { AGENT_OPENS_MARK, AGENT_OPENS_TAG_RULE, ONE_MATTER_TAG_RULE, SAID_RULE } from '../../../src/core/org/thread-rules.js';
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js';
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js';
import type { Config } from '../../../src/core/types.js';

const note = (id: string) => MIGRATION_NOTES.find((n) => n.id === id)!.text;
/** His chat stays chat, a thread opened by one call (once threads_explicit_open): everyone's with Threads on since 2026-12-19. */
const OPEN = note('threads_explicit_open');
const REQUESTS = note('threads_requests');
/** The card-line Threads rules every case here runs on. */
const BASE = { task_threads: true, threads_one_matter: true, threads_reply_tag: true, threads_reply_is_card: true };
const REQUESTS_ON = { threads_requests: true, threads_reply_said: true };
/** A charter line, to make a notice due on a prompt that holds the new Threads rules. */
/** The last words of the notice's opening sentence, which the notes follow. */
const OPENING_END = 'This notice itself starts no work.\n\n';
const FORWARD = TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith("- A message of the user's that belongs to another task"))!;

async function flags(on: Record<string, boolean>): Promise<void> {
  await updateConfig({ experimental: on } as Partial<Config>);
  await refreshPromptInputs();
}
const promptOf = async (taskId: string) => (await buildSessionContext(taskId)).systemPrompt;

/**
 * The prompt a session spawned before 2026-12-19 holds: the one-matter card rule where his chat's rule
 * stands now (session-context.ts withAgentFiles), under another version of its block.
 */
function older(prompt: string): string {
  const version = /Threads, the user's setting for your task \((v[0-9a-f]{8})\)/.exec(prompt)?.[1];
  expect(version).toBeTruthy();
  expect(prompt).toContain(AGENT_OPENS_TAG_RULE);
  return prompt.split(AGENT_OPENS_TAG_RULE).join(ONE_MATTER_TAG_RULE).split(version!).join('v00000000');
}

/** A session of a task that keeps Threads, spawned on the prompt `before` builds (`old`: as an older release built it). */
async function seed(before: Record<string, boolean>, old = false, title = 'Work') {
  await flags(before);
  const { task } = await addTask({ title, project: 'marina', threads_on: true });
  const sid = randomUUID();
  await createSessionRecord(sid, task.id, task.project, WALNUT_HOME);
  const built = await promptOf(task.id);
  const prompt = old ? older(built) : built;
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: prompt });
  return { sid, task, prompt };
}

/** One line through the queue to the CLI: what it carried, then recorded as told. */
async function deliver(sid: string, text: string): Promise<string> {
  await sendMessageToSession(sid, text);
  const [line] = await markProcessing(sid);
  await removeProcessed(sid, [line!.id]);
  return line!.message;
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
});
afterEach(async () => { await flags({}); });

describe('migration notes ride the instruction notice', () => {
  it('the cases below run on prompts with and without the new rules', async () => {
    const { prompt } = await seed(BASE);
    expect(prompt).toContain(AGENT_OPENS_TAG_RULE);
    expect(older(prompt)).not.toContain(AGENT_OPENS_MARK);
    expect(prompt).not.toContain(SAID_RULE);
    const { prompt: now } = await seed({ ...BASE, ...REQUESTS_ON });
    expect(now).toContain(AGENT_OPENS_TAG_RULE);
    expect(now).toContain(SAID_RULE);
  });

  it('an old-prompt session gets the note once, before the changed rules; again after a new compaction boundary', async () => {
    const { sid } = await seed(BASE, true);
    const first = await deliver(sid, 'First message');
    expect(first.split(OPEN).length - 1).toBe(1);
    // Ahead of the rules: right after the notice's opening, the changed rules after it, his words last.
    expect(first).toContain(`${OPENING_END}${OPEN}\n\n`);
    expect(first.indexOf(OPEN)).toBeLessThan(first.indexOf("Threads, the user's setting for your task"));
    expect(first.indexOf(OPEN)).toBeLessThan(first.indexOf('First message'));
    expect((await getSessionByClaudeId(sid))?.taskRoutingNoted?.notes).toEqual(['threads_explicit_open']);

    // Told on this prompt and boundary: the next line carries neither the notice nor the note.
    const second = await deliver(sid, 'Second message');
    expect(second).not.toContain(OPEN);

    // A compaction may drop it: due again on the new boundary, once.
    await notePlaceCompaction(sid, 'boundary-1');
    const third = await deliver(sid, 'After compaction');
    expect(third.split(OPEN).length - 1).toBe(1);
    expect(await deliver(sid, 'Later')).not.toContain(OPEN);
  });

  it('a note told on this boundary is not told again when the same rule is due again', async () => {
    const { sid, task } = await seed(BASE, true);
    await deliver(sid, 'First message');
    // The record forgets the rule's line (as a later rewording of it would make it due) but keeps the note.
    const record = (await getSessionByClaudeId(sid))!;
    const noted = record.taskRoutingNoted!;
    const fresh = { ...record, taskRoutingNoted: { ...noted, lines: [], blocks: {}, texts: [], toldAt: new Date(0).toISOString() } };
    const again = instructionNoticeFor(fresh, task);
    expect(again).toBeTruthy();
    expect(again).not.toContain(OPEN);
  });

  it('a session spawned on the new rules never gets it, even when another rule is due', async () => {
    const { sid, task, prompt } = await seed(BASE);
    // Another change is due (a charter line it lacks): the notice goes, without the note.
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: prompt.split('\n').filter((l) => l !== FORWARD).join('\n') });
    const line = await deliver(sid, 'Hello');
    expect(line).toContain(FORWARD);
    expect(line).not.toContain(OPEN);
    expect((await getSessionByClaudeId(sid))?.taskRoutingNoted).not.toHaveProperty('notes');
    expect(instructionNoticeFor((await getSessionByClaudeId(sid))!, task)).toBeNull();
  });

  it('a later rewording of the rule never makes the note due again: its marker stays (review N4)', async () => {
    await flags(BASE);
    expect(AGENT_OPENS_TAG_RULE.startsWith(AGENT_OPENS_MARK)).toBe(true);
    // A notice that carries the rule as changed, as a rewording of the rest makes it.
    const due = { plain: [{ line: `- ${AGENT_OPENS_TAG_RULE}` }], blocks: [], gone: [] };
    // Spawned on an older wording: the same marker, other words after it. Not due.
    expect(migrationNotesDue(`Threads: ${AGENT_OPENS_MARK} an older wording of the rest.`, due, () => [])).toEqual([]);
    // Spawned before the rule existed: due.
    expect(migrationNotesDue('Threads: a note on each of his messages names its thread.', due, () => [])).toEqual(['threads_explicit_open']);
  });

  it('with no note due the notice is byte for byte as before', async () => {
    // Spawned on the new rules; a charter line it lacks makes a notice due, and no note is.
    const { sid, task, prompt } = await seed(BASE);
    const held = prompt.split('\n').filter((l) => l !== FORWARD).join('\n');
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: held });
    const record = (await getSessionByClaudeId(sid))!;
    const notice = instructionNoticeFor(record, task)!;
    expect(notice).toBeTruthy();
    const due = dueChanges(parseInstructions(await promptOf(task.id), true), parseInstructions(held), new Set(), {})!;
    const intro = 'Walnut changed your default instructions after this session started. Below is each rule that changed, '
      + 'in its current wording or as its changed parts (old → new); where your system prompt or an earlier summary says '
      + 'otherwise, these win. Follow them from now on. This notice itself starts no work.\n\n';
    const before = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'task-routing-policy', note: 'current default instructions, not a work request' }, body: intro + renderDue(due) });
    expect(notice).toBe(before);
    await deliver(sid, 'Hello');
    expect((await getSessionByClaudeId(sid))?.taskRoutingNoted).not.toHaveProperty('notes');
  });

  it('two notes due go together, in registry order, ahead of the rules; the restatement parts keep their room', async () => {
    const { sid, task } = await seed(BASE, true);
    await flags({ ...BASE, ...REQUESTS_ON });
    const line = await deliver(sid, 'Both');
    expect(line).toContain(`${OPENING_END}${OPEN}\n\n${REQUESTS}\n\n`);
    expect(line.split(REQUESTS).length - 1).toBe(1);
    expect((await getSessionByClaudeId(sid))?.taskRoutingNoted?.notes).toEqual(['threads_explicit_open', 'threads_requests']);

    // After a compaction the hook restates in parts of at most `room` characters: the notes lead part 1.
    const room = 4_000;
    const parts = instructionRestatementParts((await getSessionByClaudeId(sid))!, task, room)!;
    expect(parts.parts.length).toBeGreaterThan(0);
    for (const p of parts.parts) expect(p.length).toBeLessThanOrEqual(room);
    const all = parts.parts.join('\n');
    expect(all.indexOf(OPEN)).toBeGreaterThan(-1);
    expect(all.indexOf(REQUESTS)).toBeGreaterThan(all.indexOf(OPEN));
    expect(parts.parts[0]).toContain(OPEN);
  });
});
