/**
 * The changed default instructions are restated right after a compaction, in hooks of their own,
 * before the session's next model call (2026-11-18: a worker on an old prompt ran 74 s with none of
 * its rules after a compaction mid-turn, while the restatement waited for its next message). Only a
 * restatement no hooks could carry still waits for the next message.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-instruction-hook-parts'));
// The argv of a process this server adopted, read through its host's daemon: null, no answer.
const probeArgs = vi.hoisted(() => vi.fn(async (_host: string, _sid: string): Promise<string[] | null> => null));
vi.mock('../../../src/providers/daemon-connection.js', async (original) => ({ ...await original<object>(), probeDaemonSessionArgs: probeArgs }));
import { USER_FILE, WALNUT_HOME } from '../../../src/constants.js';
import { addTask, getTask } from '../../../src/core/task-manager.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js';
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js';
import { WALNUT_PROMPT_MARK, defaultInstructions } from '../../../src/core/sessions/session-context.js';
import { enqueueMessage, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js';
import { HOOK_CONTEXT_MAX, collectOpenItems } from '../../../src/core/sessions/open-items.js';
import { notePlaceCompaction } from '../../../src/core/sessions/place-notice.js';
import { INSTRUCTION_HOOK_PARTS, _resetPartsServed, notePartServed, splitAtLines } from '../../../src/core/sessions/instruction-hook-parts.js';
import { MORE_HOOK_PARTS } from '../../../src/core/sessions/restatement-parts.js';
import { WORDS_HOOK_PARTS } from '../../../src/core/sessions/user-words-readback.js';
import { compactOpenItemsHooks } from '../../../src/providers/compact-open-items-hook.js';
import { hash, parseInstructions, renderDue, type Due } from '../../../src/core/sessions/instruction-diff.js';
import { onRunningPrompt, setRunnerLaunchReader } from '../../../src/core/sessions/running-prompt.js';
import { instructionRestatementParts } from '../../../src/core/sessions/instruction-notice.js';
import { launchPromptOf } from '../../../src/core/sessions/host-lifecycle.js';
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js';
import { hostCallAllowed } from '../../../src/core/session-channel/host-calls.js';
import { _resetRemoteJudgedSessionsForTesting, setRemoteJudgedCaller } from '../../../src/providers/remote-judged-session.js';
import { _resetUserProfileForTesting, refreshUserProfile } from '../../../src/core/sessions/user-profile-context.js';
import type { Task } from '../../../src/core/types.js';
import { getOp } from '../../../src/ops/index.js';

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _resetPartsServed();
  setRunnerLaunchReader(null);
  probeArgs.mockReset().mockResolvedValue(null);
});

const FORWARD = TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith("- A message of the user's that belongs to another task"))!;
const NOTICE = 'Walnut changed your default instructions';

/** A worker's session from long ago: its prompt holds only Walnut's identity line, so every rule is due. */
async function oldSession(role?: 'lead') {
  const { task } = await addTask({ title: 'Worker', project: 'marina', ...(role ? { org_role: role } : {}) });
  const keep = defaultInstructions(task).split('\n').find((l) => l.includes(WALNUT_PROMPT_MARK)) ?? WALNUT_PROMPT_MARK;
  const sid = randomUUID();
  await createSessionRecord(sid, task.id, task.project, WALNUT_HOME);
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: keep });
  return { sid, task };
}
async function line(sid: string, text: string): Promise<string> {
  await enqueueMessage(sid, text);
  const batch = await markProcessing(sid);
  await removeProcessed(sid, batch.map((r) => r.id));
  return batch.map((r) => r.message).join('\n\n');
}
/** One part's hook, served as the route serves it: what it gave counts once the answer went out. */
async function part(sid: string, i: number, of = INSTRUCTION_HOOK_PARTS) {
  const items = await collectOpenItems(sid, Date.now(), { afterCompaction: true, part: i, of });
  await items.delivered?.();
  return items;
}
const bodyOf = (text: string) => text.replace(/^<walnut-message[^>]*>\n?/, '').replace(/\n?<\/walnut-message>$/, '').replace(/^Walnut restates[^\n]*\n\n/, '');

describe('splitAtLines', () => {
  it('keeps every line, in order, each chunk within its room, cut at a line end', () => {
    const body = Array.from({ length: 300 }, (_, i) => (i % 20 === 19 ? '' : `- Rule line ${i}: a sentence of a real length for a rule.`)).join('\n');
    const chunks = splitAtLines(body, 2_000);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(2_000);
    expect(chunks.join('\n').replace(/\n+/g, '\n')).toBe(body.trim().replace(/\n+/g, '\n'));
    for (const c of chunks) expect(c).not.toMatch(/^\s|\s$/);
    expect(splitAtLines('short', 100)).toEqual(['short']);
  });

  it('keeps a nested line\'s indent, and cuts a line longer than the room at a space, never mid-word', () => {
    const body = ['- A rule of its own here.', ...Array.from({ length: 4 }, (_, i) => `  - nested point ${i} under it`)].join('\n');
    const chunks = splitAtLines(body, 60);
    expect(chunks.join('\n')).toBe(body);
    expect(chunks.slice(1).some((c) => c.startsWith('  - nested'))).toBe(true);
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    const cut = splitAtLines(long, 50);
    for (const c of cut) expect(c.length).toBeLessThanOrEqual(50);
    expect(cut.join(' ')).toBe(long);
  });
});

describe('a part opens with the headings and labels its lines sit under', () => {
  // The shape renderDue gives: a heading, then items split by blank lines; an item is a head line, list
  // labels and the block's lines (a sub-heading among them), with no blank line inside.
  const removed = Array.from({ length: 60 }, (_, i) => `- Removed rule number ${i}, which no longer holds at all.`);
  const body = [
    '## How we work', '',
    'Your user\'s profile (v2). Only what changed since the version you hold (v1) is below, up to the next blank line, as version v2.',
    'New:', '## Standing rules', '- A new rule that holds now.',
    'Removed, no longer in force:', ...removed, '',
    '- A plain rule after the block, under the same heading.',
  ].join('\n');

  it('a list cut in two keeps its label, its item and its heading in the next part', () => {
    const chunks = splitAtLines(body, 1_500);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks.slice(1)) {
      expect(c.startsWith('## How we work\n')).toBe(true);
      expect(c.length).toBeLessThanOrEqual(1_500);
      if (c.includes('Removed rule number')) {
        expect(c).toContain('(Continued from the part before) Your user\'s profile');
        // The label right above the first removed line it holds, never the "New:" sub-heading.
        const lines = c.split('\n');
        const first = lines.findIndex((l) => l.includes('Removed rule number'));
        expect(lines[first - 1]).toBe('Removed, no longer in force:');
        expect(lines.slice(0, first)).not.toContain('## Standing rules');
      }
    }
    // The plain rule after the block never reads under the block's "Removed" label.
    const last = chunks.find((c) => c.includes('- A plain rule after the block'))!;
    const tail = last.slice(0, last.indexOf('- A plain rule after the block'));
    if (!tail.includes('Removed rule number')) expect(tail).not.toContain('Removed, no longer in force:');
    // Every line of the body is in some part, in order.
    const given = chunks.flatMap((c) => c.split('\n')).filter((l) => removed.includes(l));
    expect(given).toEqual(removed);
  });

  it('an edit cut in two repeats the line it changes over its sentences, their reasons and what is gone (review 2026-12-11)', () => {
    const edits = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? `"The sentence number ${i} of this long rule as it reads now."` : i % 3 === 1 ? `Why: the reason of number ${i}, in one clause of its own.` : `No longer applies: "The sentence number ${i} that is gone from this rule."`));
    const lead = 'In your line that starts "- A very long rule of the profile that changed in many places...", each sentence below replaces its older wording:';
    const text = ['Your user\'s profile (v2): Only what changed since the version you hold (v1) is below.', 'Reworded:', '## Standing rules', lead, ...edits].join('\n');
    const chunks = splitAtLines(text, 1_200);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks.slice(1)) {
      const lines = c.split('\n');
      const first = lines.findIndex((l) => edits.includes(l));
      expect(lines[first - 1]).toBe(lead);
    }
  });

  // renderDue keeps a block or a gone part apart from the plain rule before it by a blank line, so a
  // cut inside it repeats its own head and label over the rest of its lines, never the plain rule.
  it('a block or a gone part right after a plain rule, as renderDue writes it, keeps its head and its Removed label', () => {
    const heading = '## How we work';
    const lines = removed.map((word) => ({ word }));
    const head = 'Your user\'s profile (v2). They replace every earlier version. This version (v2) is the lines below, up to the next blank line:';
    const block = { id: 'user-profile', heading, head, form: '', version: 'v2', words: ['- A new rule that holds now.'], tagged: [] };
    const cases: Array<[string, Due]> = [
      ['A part of your instructions (v1) is gone', { plain: [{ line: '- A changed plain rule.', heading }], blocks: [], gone: [{ id: 'user-profile', heading, from: 'v1', removed: lines }] }],
      ['Your user\'s profile (v2)', { plain: [{ line: '- A changed plain rule.', heading }], blocks: [{ block, whole: false, from: 'v1', added: [{ word: '- A new rule that holds now.' }], removed: lines }], gone: [] }],
    ];
    for (const [opening, due] of cases) {
      const shaped = renderDue(due);
      expect(shaped).toContain(`- A changed plain rule.\n\n${opening}`);
      const chunks = splitAtLines(shaped, 1_200);
      expect(chunks.length).toBeGreaterThan(2);
      for (const c of chunks.slice(1)) {
        expect(c).toContain(`(Continued from the part before) ${opening}`);
        expect(c).not.toContain('A changed plain rule');
        if (due.blocks.length) {
          const ls = c.split('\n');
          expect(ls[ls.findIndex((l) => l.includes('Removed rule number')) - 1]).toBe('Removed, no longer in force:');
        }
      }
      expect(chunks.flatMap((c) => c.split('\n')).filter((l) => removed.includes(l))).toEqual(removed);
    }
  });

  it('a lead\'s author line survives a rule that ends in a colon', () => {
    const lead = ['Your lead\'s instructions (v2):', 'Added by Lead Alice:', 'When you start a task:',
      ...Array.from({ length: 50 }, (_, i) => `- Lead rule ${i} of a real length for one line here.`)].join('\n');
    const chunks = splitAtLines(lead, 1_000);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks.slice(1)) expect(c.split('\n').slice(0, 2)).toEqual(['(Continued from the part before) Your lead\'s instructions (v2):', 'Added by Lead Alice:']);
  });

  it('a run of plain rules repeats only its heading, never its first rule', () => {
    const plain = ['## Tasks', '', ...Array.from({ length: 80 }, (_, i) => `- Plain rule ${i} of a real length for one rule line.`)].join('\n');
    const chunks = splitAtLines(plain, 1_200);
    for (const c of chunks.slice(1)) {
      expect(c.split('\n')[0]).toBe('## Tasks');
      expect(c).not.toContain('Continued');
    }
  });
});

describe('the parts of one compaction count together, never with another one\'s', () => {
  it('a fork\'s round of parts and the real compaction\'s are two rounds: three of one and one of the other make no set', () => {
    const t0 = 1_000_000;
    expect(notePartServed('s', 'k', 1, 4, t0)).toBe(false);
    expect(notePartServed('s', 'k', 2, 4, t0 + 1)).toBe(false);
    expect(notePartServed('s', 'k', 3, 4, t0 + 2)).toBe(false);
    // The real compaction minutes later: its part 4 alone completes nothing.
    expect(notePartServed('s', 'k', 4, 4, t0 + 5 * 60_000)).toBe(false);
    for (const i of [1, 2, 3]) expect(notePartServed('s', 'k', i, 4, t0 + 5 * 60_000 + i)).toBe(i === 3);
  });

  it('a second compaction soon after a complete one is told again, as its own round', () => {
    const t0 = 2_000_000;
    expect(notePartServed('s', 'k', 1, 2, t0)).toBe(false);
    expect(notePartServed('s', 'k', 2, 2, t0)).toBe(true);
    expect(notePartServed('s', 'k', 2, 2, t0 + 120_000)).toBe(false);
    expect(notePartServed('s', 'k', 1, 2, t0 + 120_001)).toBe(true);
  });

  it('two sessions with the same restatement never share a round', () => {
    expect(notePartServed('a', 'k', 1, 2)).toBe(false);
    expect(notePartServed('b', 'k', 2, 2)).toBe(false);
  });
});

describe('a long restatement rides the hooks of its own, right after the compaction', () => {
  it('the main hook leaves it out and says so; each part names itself and fits; all of them hold every rule', async () => {
    const { sid } = await oldSession();
    const main = await collectOpenItems(sid, Date.now(), { afterCompaction: true, parts: INSTRUCTION_HOOK_PARTS });
    expect(main.text).not.toContain(NOTICE);
    expect(main.text).not.toContain(FORWARD);
    expect(main.text).toMatch(/restates your changed default instructions right beside this, in \d parts? of their own/);
    expect(main.text).not.toContain('front of your next message');
    const parts = await Promise.all(Array.from({ length: INSTRUCTION_HOOK_PARTS }, (_, i) => part(sid, i + 1)));
    const given = parts.filter((p) => p.text);
    const n = given.length;
    expect(n).toBeGreaterThan(1);
    given.forEach((p, i) => {
      expect(p.text.length).toBeLessThanOrEqual(HOOK_CONTEXT_MAX);
      expect(p.instructionPart).toEqual({ part: i + 1, of: n });
      expect(p.text).toContain(`part ${i + 1} of ${n}`);
      // A later part opens under the heading its lines sit under.
      if (i > 0) expect(bodyOf(p.text)).toMatch(/^(#|\(Continued from the part before\))/);
    });
    // A part past the restatement's own count gives nothing.
    expect(parts.slice(n).every((p) => !p.text)).toBe(true);
    const all = given.map((p) => bodyOf(p.text)).join('\n');
    expect(all).toContain(FORWARD);
    // The rules it holds are the ones the next message would have carried, none left out.
    const before = await line((await oldSession()).sid, 'probe');
    for (const rule of before.split('\n').filter((l) => l.startsWith('- ') && l.length > 30)) expect(all).toContain(rule);
  });

  it('counts as told once every part reached the session, in any order: the next message carries none', async () => {
    const { sid } = await oldSession();
    const n = (await part(sid, INSTRUCTION_HOOK_PARTS)).instructionPart!.of;
    // The last part first, the first part last, and all at once.
    await part(sid, n);
    await Promise.all(Array.from({ length: n - 2 }, (_, i) => part(sid, i + 2)));
    expect((await getSessionByClaudeId(sid))!.taskRoutingNoted).toBeUndefined();
    await part(sid, 1);
    expect((await getSessionByClaudeId(sid))!.taskRoutingNoted?.byHookAt).toBeTruthy();
    await notePlaceCompaction(sid, 'c1');
    expect(await line(sid, 'After the compaction')).toBe('After the compaction');
  });

  it('a part that never came (an older walnut on the host) leaves it due: the next message carries it whole', async () => {
    const { sid } = await oldSession();
    const n = (await part(sid, 1)).instructionPart!.of;
    for (let i = 2; i < n; i++) await part(sid, i);
    expect((await getSessionByClaudeId(sid))!.taskRoutingNoted).toBeUndefined();
    await notePlaceCompaction(sid, 'c1');
    expect(await line(sid, 'After')).toContain(FORWARD);
  });

  it('longer than all the hooks together: the hooks give what they hold, and the next message carries it whole', async () => {
    const { sid } = await oldSession();
    const main = await collectOpenItems(sid, Date.now(), { afterCompaction: true, parts: 1 });
    expect(main.text).toContain('come in full in front of your next message too');
    expect((await part(sid, 1, 1)).text).toContain('part 1 of');
    expect((await part(sid, 2, 1)).text).toBe('');
    expect((await getSessionByClaudeId(sid))!.taskRoutingNoted).toBeUndefined();
    await notePlaceCompaction(sid, 'c1');
    expect(await line(sid, 'After')).toContain(FORWARD);
  });

  it('a lead\'s core instructions still lead the main hook; the changed rules go to the parts', async () => {
    const { sid } = await oldSession('lead');
    const main = await collectOpenItems(sid, Date.now(), { afterCompaction: true, parts: INSTRUCTION_HOOK_PARTS });
    // Only the one line on tools to load again stands ahead of them (loaded-tools.ts).
        expect(main.text.replace(/^Tools: [^\n]*\n\n/, '')).toMatch(/^<system-reminder>\nWalnut \(role-rules\): Restated after the compaction, first because/);
    expect(main.text).not.toContain(FORWARD);
    expect(main.text.length).toBeLessThanOrEqual(HOOK_CONTEXT_MAX);
  });

  it('without part hooks (a session spawned before them) the main hook works as before', async () => {
    const { sid } = await oldSession();
    const main = await collectOpenItems(sid, Date.now(), { afterCompaction: true });
    expect(main.text).toContain('come in full in front of your next message');
  });
});

describe('the restatement is measured against the prompt the running CLI was launched on', () => {
  afterEach(() => _resetUserProfileForTesting());

  const PLANTS = '- Water the balcony plants on Fridays.';
  /** A session whose conversation still sends a prompt from long ago, with a profile in the current instructions. */
  async function profiled() {
    await fs.mkdir(path.dirname(USER_FILE), { recursive: true });
    await fs.writeFile(USER_FILE, `---\nname: User Profile\n---\n\n## Standing rules\n${PLANTS}\n`);
    await refreshUserProfile();
    const { sid, task } = await oldSession();
    return { sid, task, current: currentPrompt(task) };
  }
  const currentPrompt = (task: Task) => `${WALNUT_PROMPT_MARK}\n${defaultInstructions(task)}`;
  const without = (prompt: string, gone: (line: string) => boolean) => prompt.split('\n').filter((l) => !gone(l)).join('\n');
  const allParts = async (sid: string) => (await Promise.all(Array.from({ length: INSTRUCTION_HOOK_PARTS }, (_, i) => part(sid, i + 1)))).map((p) => p.text);
  const main = (sid: string) => collectOpenItems(sid, Date.now(), { afterCompaction: true, parts: INSTRUCTION_HOOK_PARTS });

  it('launched on the current instructions: nothing is restated, and the main hook names no parts', async () => {
    const { sid, current } = await profiled();
    // The row alone would have it all restated.
    expect((await allParts(sid)).join('\n')).toContain(PLANTS);
    setRunnerLaunchReader((s) => (s === sid ? current : undefined));
    expect(await allParts(sid)).toEqual(['', '', '', '']);
    expect((await main(sid)).text).not.toContain('restates your changed default instructions');
    expect(probeArgs).not.toHaveBeenCalled();
    // The row itself moves only where the boundary is read.
    expect((await getSessionByClaudeId(sid))!.appliedAppendSystemPrompt).not.toBe(current);
  });

  it('a block changed after the launch is restated whole, and only that', async () => {
    const { sid, current } = await profiled();
    const profile = parseInstructions(current).blocks.get('user-profile')!;
    const launch = without(current, (l) => l === profile.head || profile.words.includes(l));
    expect(launch).not.toContain(PLANTS);
    setRunnerLaunchReader(() => launch);
    const [first, ...rest] = await allParts(sid);
    expect(first).toContain('part 1 of 1');
    expect(bodyOf(first).split('\n')).toEqual(expect.arrayContaining([profile.head, ...profile.words]));
    expect(first).not.toContain(FORWARD);
    expect(rest).toEqual(['', '', '']);
    expect((await main(sid)).text).toContain('in 1 part of their own');
  });

  it('launched with no Walnut prompt: the rules are still restated, against the row', async () => {
    const { sid } = await profiled();
    const before = await allParts(sid);
    for (const launch of ['', 'You are a reviewer. A caller\'s own prompt.']) {
      setRunnerLaunchReader(() => launch);
      expect(await allParts(sid)).toEqual(before);
      expect((await main(sid)).text).toContain('restates your changed default instructions right beside this');
    }
    // An adopted process whose argv holds no append prompt reads the same.
    setRunnerLaunchReader(() => undefined);
    probeArgs.mockResolvedValue(['claude', '--resume', sid]);
    expect(await allParts(sid)).toEqual(before);
    expect(probeArgs).toHaveBeenCalledTimes(1);
  });

  it('a full read, made at any time, is still measured against the row', async () => {
    const { sid, current } = await profiled();
    setRunnerLaunchReader(() => current);
    expect((await collectOpenItems(sid, Date.now(), { afterCompaction: true, full: true })).text).toContain(FORWARD);
  });

  it('launch unknown: as before, against the row', async () => {
    const { sid, current } = await profiled();
    const before = await allParts(sid);
    expect(before[0]).toContain('part 1 of');
    setRunnerLaunchReader(() => undefined);
    expect(await allParts(sid)).toEqual(before);
    expect(probeArgs).toHaveBeenCalled();
  });

  it('a row its host judges: that host is asked, once for all the hooks; one that cannot answer leaves it as before', async () => {
    const { sid, current } = await profiled();
    const before = await allParts(sid);
    const row = { ...(await getSessionByClaudeId(sid))!, judge: 'host' as const, host: 'devbox' };
    const ask = vi.fn(async (_host: string, _body: unknown, _ms?: number): Promise<unknown> => current);
    noteHostJudged(sid, 'devbox');
    setRemoteJudgedCaller(ask);
    try {
      // A runner here from before the host took the session over says nothing of the process there.
      setRunnerLaunchReader(() => 'an older launch');
      const all = await Promise.all([onRunningPrompt(row), onRunningPrompt(row), onRunningPrompt(row)]);
      for (const r of all) expect(r).toMatchObject({ appliedAppendSystemPrompt: current, toldOnHash: hash(row.appliedAppendSystemPrompt!) });
      expect(ask.mock.calls).toEqual([['devbox', { sid, target: 'lifecycle', member: 'launchPromptOf', args: [] }, 3_000]]);
      expect(probeArgs).not.toHaveBeenCalled();
      expect(instructionRestatementParts(all[0], (await getTask(row.taskId!))!, HOOK_CONTEXT_MAX)).toBeNull();
      // An older Walnut there, or no link.
      setRunnerLaunchReader(() => 'an older launch');
      ask.mockRejectedValue(new Error('launchPromptOf on devbox: not_allowed'));
      const kept = await onRunningPrompt(row);
      expect(kept).toBe(row);
      expect(instructionRestatementParts(kept, (await getTask(row.taskId!))!, HOOK_CONTEXT_MAX)!.parts).toEqual(before.filter(Boolean));
    } finally {
      setRemoteJudgedCaller(null);
      _resetJudgeOfForTesting();
      _resetRemoteJudgedSessionsForTesting();
    }
  });

  it('the host answers with its runner\'s launch prompt, else with the argv its daemon keeps inline, else nothing', async () => {
    const { sid, current } = await profiled();
    expect(hostCallAllowed('lifecycle', 'launchPromptOf')).toBe(true);
    setRunnerLaunchReader(() => current);
    expect(await launchPromptOf(sid)).toBe(current);
    setRunnerLaunchReader(() => undefined);
    // The registry keeps the text though the process runs `--append-system-prompt-file` (cli-argv-files-core.ts).
    probeArgs.mockResolvedValue(['claude', '--resume', sid, '--append-system-prompt', current]);
    expect(await launchPromptOf(sid)).toBe(current);
    probeArgs.mockResolvedValue(null);
    expect(await launchPromptOf(sid)).toBeNull();
    expect(await launchPromptOf('no-such-session')).toBeNull();
  });

  it('an adopted process: the hooks of one compaction share one argv probe, those of the next ask again', async () => {
    const { sid, current } = await profiled();
    setRunnerLaunchReader(() => undefined);
    probeArgs.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      // A second probe would answer otherwise, and its part would be cut from another text.
      return probeArgs.mock.calls.length === 1 ? ['claude', '--append-system-prompt', current] : null;
    });
    const [head, parts] = await Promise.all([main(sid), allParts(sid)]);
    expect(parts).toEqual(['', '', '', '']);
    expect(head.text).not.toContain('restates your changed default instructions');
    expect(probeArgs).toHaveBeenCalledTimes(1);
    await notePlaceCompaction(sid, 'c1');
    await part(sid, 1);
    expect(probeArgs).toHaveBeenCalledTimes(2);
  });

  it('a process respawned since is asked again, on the same boundary', async () => {
    const { sid, current } = await profiled();
    const row = (await getSessionByClaudeId(sid))!;
    setRunnerLaunchReader(() => undefined);
    probeArgs.mockResolvedValueOnce(['claude', '--append-system-prompt', `${current}\n- An older rule.`]).mockResolvedValue(['claude', '--append-system-prompt', current]);
    expect((await onRunningPrompt({ ...row, pid: 101 })).appliedAppendSystemPrompt).toContain('An older rule');
    expect((await onRunningPrompt({ ...row, pid: 202 })).appliedAppendSystemPrompt).toBe(current);
  });

  it('a part told gone that still applies is corrected, though the launch prompt holds it', async () => {
    const { sid, current } = await profiled();
    const profile = parseInstructions(current).blocks.get('user-profile')!;
    const row = (await getSessionByClaudeId(sid))!;
    await updateSessionRecord(sid, { taskRoutingNoted: {
      version: 'x', promptHash: hash(row.appliedAppendSystemPrompt!), lines: [],
      blocks: { 'user-profile': { version: profile.version, words: [], gone: true } }, toldAt: new Date().toISOString(),
    } });
    setRunnerLaunchReader(() => current);
    const [first, ...rest] = await allParts(sid);
    expect(first).toContain('It was not: it still applies');
    expect(first).toContain(PLANTS);
    expect(first).not.toContain(FORWARD);
    expect(rest).toEqual(['', '', '']);
  });
});

describe('the hooks and the op agree', () => {
  const op = getOp('open_items')!;
  const args = (command: string) => JSON.parse(/open_items '(\{[^']*\})'/.exec(command)![1]) as Record<string, unknown>;

  it('every compaction hook\'s arguments are ones open_items takes, and the main hook falls back to the old call', () => {
    const groups = (compactOpenItemsHooks({})!.SessionStart as Array<{ matcher: string; hooks: Array<{ command: string }> }>);
    const commands = groups.flatMap((g) => g.hooks.map((h) => h.command));
    expect(commands).toHaveLength(1 + INSTRUCTION_HOOK_PARTS + WORDS_HOOK_PARTS + MORE_HOOK_PARTS);
    for (const c of commands) expect(z.object(op.input).strict().safeParse(args(c)).success, c).toBe(true);
    // Each fallback asks for less: a host with an older `walnut` refuses what it does not know.
    const calls = [...commands[0].matchAll(/open_items '(\{[^']*\})'/g)].map((m) => Object.keys(JSON.parse(m[1])));
    expect(calls).toEqual([['hook', 'parts', 'words_parts', 'more_parts'], ['hook', 'parts', 'words_parts'], ['hook', 'parts'], ['hook']]);
    expect(commands[0]).toMatch(/2>\/dev\/null \|\| true$/);
    const numbers = (key: string) => commands.slice(1).map((c) => args(c)[key]).filter((n) => n !== undefined);
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    expect(numbers('part')).toEqual(upTo(INSTRUCTION_HOOK_PARTS));
    expect(numbers('words_part')).toEqual(upTo(WORDS_HOOK_PARTS));
    expect(numbers('more_part')).toEqual(upTo(MORE_HOOK_PARTS));
  });

  it('a part hook prints only the part the server names: an older server\'s whole readback prints nothing', () => {
    const map = (body: unknown, a: Record<string, unknown>) => op.mapResult!({ body, args: a } as never);
    expect(map({ text: 'the whole readback' }, { hook: 'compact', part: 2, of: 4 })).toEqual({});
    expect(map({ text: 'part two', instructionPart: { part: 2, of: 3 } }, { hook: 'compact', part: 2, of: 4 }))
      .toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'part two' } });
    // A server from before them answers a read of his words with the open list: never passed on as his words.
    expect(JSON.stringify(map({ text: 'the open list' }, { words: 'all' }))).not.toContain('the open list');
    expect(JSON.stringify(map({ words: 'all', text: 'his words' }, { words: 'all' }))).toContain('his words');
    // So does a hook of the user's words, on a server from before them.
    expect(map({ text: 'the whole readback' }, { hook: 'compact', words_part: 1, words_of: 3 })).toEqual({});
    expect(map({ text: 'his words', wordsPart: { part: 1, of: 1 } }, { hook: 'compact', words_part: 1, words_of: 3 }))
      .toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'his words' } });
    // And a hook of what the main one had no room for.
    expect(map({ text: 'the whole readback' }, { hook: 'compact', more_part: 1, more_of: 4 })).toEqual({});
    expect(map({ text: 'the ORG rules', morePart: { part: 1, of: 2 } }, { hook: 'compact', more_part: 1, more_of: 4 }))
      .toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'the ORG rules' } });
    expect(map({ text: '', instructionPart: { part: 4, of: 3 } }, { hook: 'compact', part: 4, of: 4 })).toEqual({});
  });
});
