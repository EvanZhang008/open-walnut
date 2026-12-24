/**
 * What a running session hears of a day of deploys (2026-12-24: 97 sessions got 156 notices, about
 * 480,000 characters, in 12 hours, most for rewordings that changed no rule):
 *  - a marked rewording is told by no path: the next message, the host's slice, the restatement after a
 *    compaction, the size a prompt refresh is judged by; and it leaves the told record as it was;
 *  - changes of meaning go together, at most once a day, but one of what a session may do without the
 *    user's yes (at-once-rules.ts) goes with the next message and takes the waiting ones along;
 *  - on a prompt of real size, many rewordings and one change cost one sentence.
 *
 * The charter is the real one, reworded between "deploys" through a live binding.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-instruction-daily'));
import type { InstructionChange } from '../../../src/core/sessions/instruction-changes.js';
const changes = vi.hoisted(() => ({ list: [] as InstructionChange[] }));
vi.mock('../../../src/core/sessions/instruction-changes.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/sessions/instruction-changes.js')>()), INSTRUCTION_CHANGES: changes.list,
}));
const charter = vi.hoisted(() => ({ text: '' }));
vi.mock('../../../src/core/team-charter.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/team-charter.js')>();
  if (!charter.text) charter.text = real.TEAM_CHARTER_WORKER;
  return { ...real, get TEAM_CHARTER_WORKER() { return charter.text; } };
});
import { WALNUT_HOME } from '../../../src/constants.js';
import { addTask, getTask } from '../../../src/core/task-manager.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js';
import { enqueueMessage, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js';
import { NOTICE_GAP_MS, hostNoticeHeldUntil, instructionNoticeFor, instructionNoticeForHost, instructionRestatementParts } from '../../../src/core/sessions/instruction-notice.js';
import { dueChanges, parseInstructions, renderDue } from '../../../src/core/sessions/instruction-diff.js';
import { sentenceHash } from '../../../src/core/sessions/instruction-wording.js';
import { promptDebtBytes } from '../../../src/core/sessions/prompt-refresh.js';
import { buildSessionContext } from '../../../src/core/sessions/session-context.js';
import { atOnceSentence, bulletSentences, plainSentences } from '../../helpers/at-once-sentences.js';
import { seedFixtureHome } from '../../helpers/prompt-size-fixture.js';

const NOTICE = 'Walnut changed your default instructions';
let REAL = '';

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await seedFixtureHome(WALNUT_HOME);
  resetCache();
  REAL ||= charter.text;
  charter.text = REAL;
  changes.list.length = 0;
});

/** A deploy: the charter's sentence `from` now reads `to`, marked as only reworded, as changed for `why`, or not at all. */
function deploy(from: string, to: string, mark?: 'wording' | { why: string }) {
  expect(charter.text.split(from).length - 1, from).toBe(1);
  charter.text = charter.text.replace(from, () => to);
  if (mark === 'wording') changes.list.push({ on: '2026-12-24', wording: [sentenceHash(from), sentenceHash(to)] });
  else if (mark) changes.list.push({ on: '2026-12-24', meaning: sentenceHash(to), why: mark.why });
}

async function session(threads = false) {
  const { task } = await addTask({ title: 'Worker', project: 'orchard' });
  if (threads) await (await import('../../../src/core/task-manager.js')).updateTask(task.id, { threads_on: true } as never);
  const sid = randomUUID();
  await createSessionRecord(sid, task.id, task.project, WALNUT_HOME);
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: (await buildSessionContext(task.id)).systemPrompt });
  return { sid, taskId: task.id };
}
async function line(sid: string, text: string): Promise<string> {
  await enqueueMessage(sid, text);
  const batch = await markProcessing(sid);
  await removeProcessed(sid, batch.map((r) => r.id));
  return batch.map((r) => r.message).join('\n\n');
}
const noted = async (sid: string) => (await getSessionByClaudeId(sid))!.taskRoutingNoted;
/** Time passes: the last notice was told `ms` earlier. */
async function later(sid: string, ms: number) {
  const n = (await noted(sid))!;
  await updateSessionRecord(sid, { taskRoutingNoted: { ...n, toldAt: new Date(Date.parse(n.toldAt!) - ms).toISOString() } });
}

// Sentences of the charter as it reads today: any four a session may hear a day later, and one it hears at once.
const [FILE, SHIP, SHOWN, SHORT] = plainSentences(charter.text) as [string, string, string, string];
const ROLE = atOnceSentence(charter.text, 'broader-role');
const again = (s: string) => `As said, ${s.slice(0, -1)}, as ever.`;
/** How a gone sentence is named: by its start. */
const gone = (s: string) => `No longer applies: "${s.slice(0, 60)}`;

describe('a rewording is told by no path', () => {
  it('no notice, no host notice, no restatement, no debt, no record', async () => {
    const { sid, taskId } = await session();
    deploy(SHIP, again(SHIP), 'wording');
    deploy(SHORT, again(SHORT), 'wording');
    expect(await line(sid, 'Hello')).toBe('Hello');
    const [rec, task] = [(await getSessionByClaudeId(sid))!, (await getTask(taskId))!];
    expect(rec.taskRoutingNoted).toBeUndefined();
    expect(instructionNoticeForHost({ ...rec, process_status: 'running' }, task)).toBeNull();
    expect(instructionNoticeFor(rec, task, { ignoreTold: true })).toBeNull();
    expect(instructionRestatementParts(rec, task, 9_500)).toBeNull();
    expect(promptDebtBytes(rec, task)).toBe(0);
  });

  it('beside a change of meaning, every path tells that change alone, with its reason', async () => {
    const { sid, taskId } = await session();
    deploy(SHIP, again(SHIP), 'wording');
    deploy(FILE, 'Spell out a code name every time.', { why: 'readers join a thread in its middle' });
    const [rec, task] = [(await getSessionByClaudeId(sid))!, (await getTask(taskId))!];
    const texts = [
      instructionNoticeForHost({ ...rec, process_status: 'running' }, task)!.policy,
      instructionNoticeFor(rec, task, { ignoreTold: true })!,
      instructionRestatementParts(rec, task, 9_500)!.parts.join('\n'),
      await line(sid, 'Hello'),
    ];
    for (const t of texts) {
      expect(t).toContain('this was added:\n"Spell out a code name every time."\nWhy: readers join a thread in its middle\n'
        // Too far from the sentence it stands for to be sure: that one is named as gone.
        + gone(FILE));
      expect(t).not.toContain(again(SHIP));
    }
    expect(promptDebtBytes(rec, task)).toBeLessThan(400);
  });

  it('it leaves the told record as it was, so the next real change of that sentence is told', async () => {
    const { sid } = await session();
    deploy(FILE, 'Spell out a code name every time.', { why: 'readers join a thread in its middle' });
    expect(await line(sid, 'First')).toContain(NOTICE);
    const before = await noted(sid);
    deploy('Spell out a code name every time.', 'Every time, spell out a code name.', 'wording');
    await later(sid, NOTICE_GAP_MS + 60_000);
    const told = await noted(sid);
    expect(await line(sid, 'Second')).toBe('Second');
    expect(await noted(sid)).toEqual(told);
    expect(told!.lines).toEqual(before!.lines);
    expect(told!.texts).toEqual(before!.texts);
    deploy('Every time, spell out a code name.', 'Use no code name at all.', { why: 'nobody looked them up' });
    const third = await line(sid, 'Third');
    expect(third).toContain('"Use no code name at all."\nWhy: nobody looked them up');
    // Named in the words it was told, not in the rewording it was never given.
    expect(third).toContain('No longer applies: "Spell out a code name every time."');
    expect(third).not.toContain('Every time, spell out');
  });
});

describe('changes of meaning go together, at most once a day', () => {
  it('three deploys in a day are one notice a day after the last one', async () => {
    const { sid, taskId } = await session();
    deploy(FILE, 'Spell out a code name every time.', { why: 'one' });
    expect(await line(sid, 'First')).toContain(NOTICE);
    deploy(SHIP, 'Ship within the hour.', { why: 'two' });
    await later(sid, 8 * 60 * 60_000);
    expect(await line(sid, 'After 8 hours')).toBe('After 8 hours');
    deploy(SHOWN, 'A look new to the user waits for his word.', { why: 'three' });
    await later(sid, 15 * 60 * 60_000);
    expect(await line(sid, 'After 23 hours')).toBe('After 23 hours');
    // The host's slice holds it on the same clock.
    const [rec, task] = [(await getSessionByClaudeId(sid))!, (await getTask(taskId))!];
    const row = { ...rec, process_status: 'running' as const };
    expect(instructionNoticeForHost(row, task, Date.now(), { rowsAreReadOnly: true })).toBeNull();
    expect(hostNoticeHeldUntil(row)).toBe(Date.parse(rec.taskRoutingNoted!.toldAt!) + NOTICE_GAP_MS);
    await later(sid, 60 * 60_000 + 60_000);
    const out = await line(sid, 'After a day');
    expect(out.split(NOTICE)).toHaveLength(2);
    expect(out).toContain('"Ship within the hour."\nWhy: two');
    expect(out).toContain('"A look new to the user waits for his word."\nWhy: three');
    expect(out).not.toContain('Why: one');
    expect(await line(sid, 'Next')).toBe('Next');
  });

  it('what a session may do without the user\'s yes goes at once, with all that was waiting, and starts the day again', async () => {
    const { sid } = await session();
    deploy(FILE, 'Spell out a code name every time.');
    expect(await line(sid, 'First')).toContain(NOTICE);
    deploy(SHIP, 'Ship within the hour.');
    expect(await line(sid, 'Waiting')).toBe('Waiting');
    const role = `${ROLE.slice(0, -1)}, and undo what it did.`;
    deploy(ROLE, role, { why: 'a stopped step had left its trace' });
    const out = await line(sid, 'At once');
    // By its sentence or in its whole line, whichever is shorter.
    expect(out).toContain(role);
    expect(out).toContain('\nWhy: a stopped step had left its trace');
    expect(out).toContain('"Ship within the hour."');
    deploy(SHOWN, 'A look new to the user waits for his word.');
    await later(sid, NOTICE_GAP_MS - 60_000);
    expect(await line(sid, 'Inside the new day')).toBe('Inside the new day');
    await later(sid, 2 * 60_000);
    expect(await line(sid, 'After it')).toContain('"A look new to the user waits for his word."');
  });

  it('only a rewording of such a rule is told to nobody', async () => {
    const { sid } = await session();
    deploy(ROLE, again(ROLE), 'wording');
    expect(await line(sid, 'Hello')).toBe('Hello');
  });
});

describe('a prompt of real size, many rewordings and one change', () => {
  /** A sentence with a word swapped and its last clause said first or in other words, as an editor tunes it. */
  const said = (s: string) => {
    const words = s.slice(0, -1).split(' ');
    const at = Math.floor(words.length / 2);
    return `${[...words.slice(0, at), 'then,', ...words.slice(at)].join(' ')}, as said.`;
  };

  it('the notice holds the one change; without the marks it held them all', async () => {
    const { sid, taskId } = await session(true);
    const rec = (await getSessionByClaudeId(sid))!;
    const prompt = rec.appliedAppendSystemPrompt!;
    expect(Buffer.byteLength(prompt)).toBeGreaterThan(20_000);
    const picked = bulletSentences(charter.text).filter((s) => s !== FILE && s.length > 60).slice(0, 10);
    expect(picked.length).toBeGreaterThan(5);
    for (const s of picked) deploy(s, said(s), 'wording');
    deploy(FILE, 'Spell out a code name every time.', { why: 'readers join a thread in its middle' });

    const task = (await getTask(taskId))!;
    const now = (await buildSessionContext(taskId)).systemPrompt;
    const notice = instructionNoticeFor(rec, task)!;
    const [current, held] = [parseInstructions(now), parseInstructions(prompt)];
    const after = renderDue(dueChanges(current, held, new Set(), {})!);
    const marks = changes.list.splice(0);
    const before = renderDue(dueChanges(current, held, new Set(), {})!);
    changes.list.push(...marks);

    expect(notice).toContain('"Spell out a code name every time."\nWhy: readers join a thread in its middle');
    for (const s of picked) {
      expect(notice).not.toContain(said(s));
      expect(before).toContain(said(s));
    }
    // The heading, the line it is in, the sentence and its reason, the one it was.
    expect(after.split('\n').filter(Boolean)).toHaveLength(5);
    expect(Buffer.byteLength(after)).toBeLessThan(400);
    expect(Buffer.byteLength(after) * 4).toBeLessThan(Buffer.byteLength(before));
    console.log(`replay: a ${Buffer.byteLength(prompt)} byte prompt; the rules told are ${Buffer.byteLength(before)} bytes with no marks, ${Buffer.byteLength(after)} with them (the whole notice ${Buffer.byteLength(notice)})`);
  });
});
