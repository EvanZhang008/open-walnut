/**
 * A save of the user's own text marked `wording_only` (src/core/sessions/saved-wording.ts): running
 * sessions are not told the lines it only reworded, are told every rule it added or removed, and the
 * marks stay with the text: in USER.md's frontmatter, in the role's stored instructions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-saved-wording'));
import { USER_FILE, WALNUT_HOME } from '../../../src/constants.js';
import { addTask, getTask } from '../../../src/core/task-manager.js';
import { editOrgNode, type OrgNodeSaid } from '../../../src/core/org/org-node-edit.js';
import { SAVED_MARKS_MAX, fileMarks, joinMarks, saveUserWording } from '../../../src/core/sessions/saved-wording.js';
import { markText, sentenceHash } from '../../../src/core/sessions/instruction-wording.js';
import { currentUserProfile, refreshUserProfile, userProfileText } from '../../../src/core/sessions/user-profile-context.js';
import { defaultInstructions, type InstructionTask } from '../../../src/core/sessions/session-context.js';
import { instructionNoticeFor } from '../../../src/core/sessions/instruction-notice.js';
import { promptDebtBytes } from '../../../src/core/sessions/prompt-refresh.js';
import { writeMemoryDoc } from '../../../src/web/routes/memory.js';

const RULES = [
  'Never post to the shared calendar on a weekend: no invites, no reminders, no time changes at all.',
  'Sort every seed packet on the garden shelf yourself, and ask him only for the ones that need his own memory, like a name.',
  'Archive only notes that are older than a year and were never opened, never the ones he pinned.',
];
const SHORTER = [
  'Never post to the shared calendar on weekends: no invites, no reminders, no time changes.',
  'Sort every seed packet on the garden shelf yourself; ask him only for the ones that need his memory, like a name.',
  'Archive only notes over a year old and never opened, never the ones he pinned.',
];
const ADDED = 'Tasks run on the default engine; another one only when he names it.';
const USER = (rules: string[], front = 'name: User Profile\n') => `---\n${front}---\n\n# USER.md\n\n## Standing rules\n\n${rules.map((r) => `- ${r}`).join('\n')}\n`;
const task: InstructionTask = { id: 'w', project: 'lagoon' };
const notice = (prompt: string, t = task) => instructionNoticeFor({ appliedAppendSystemPrompt: prompt }, t);

async function save(text: string, wordingOnly = false) {
  // A new mtime per save, as two real saves have.
  await new Promise((r) => setTimeout(r, 15));
  const answer = await writeMemoryDoc('user', text, undefined, wordingOnly);
  await refreshUserProfile();
  return answer;
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(path.dirname(USER_FILE), { recursive: true });
  await save(USER(RULES));
});

describe('USER.md saved with wording_only', () => {
  it('its reworded lines reach no running session, and the answer lists them', async () => {
    const before = defaultInstructions(task);
    const answer = await save(USER(SHORTER), true);
    expect(defaultInstructions(task)).toContain(SHORTER[0]);
    expect(notice(before)).toBeNull();
    // The restatement after a compaction and the size a refresh is judged by agree.
    expect(instructionNoticeFor({ appliedAppendSystemPrompt: before }, task, { ignoreTold: true })).toBeNull();
    expect(promptDebtBytes({ appliedAppendSystemPrompt: before }, task)).toBe(0);
    expect(answer.note).toMatch(/^Running sessions are not told 3 line\(s\) this save only reworded: "- Never post to the shared calendar on weekends/);
    expect(answer.note).not.toContain('Still told');
  });

  it('the same save without it is told, and its answer names the flag', async () => {
    const before = defaultInstructions(task);
    const answer = await save(USER(SHORTER));
    expect(notice(before)).toContain(SHORTER[0]);
    expect(answer.note).toContain('pass wording_only: true');
  });

  it('a rule added or removed in the same save is told all the same', async () => {
    const before = defaultInstructions(task);
    const answer = await save(USER([SHORTER[0]!, SHORTER[1]!, ADDED]), true);
    const out = notice(before)!;
    expect(out).toContain(`New:\n## Standing rules\n- ${ADDED}`);
    expect(out).toContain('Removed, no longer in force:\n- Archive only notes');
    for (const s of SHORTER) expect(out).not.toContain(s);
    expect(answer.note).toContain(`Still told, as they add, remove or change a rule or their marks could not be kept: "- ${ADDED}"`);
  });

  it('a rule shortened with the flag, then restored in full without it: a session on the short one is told the full one', async () => {
    const [full, short] = ['Never post to the shared calendar on a weekend, and never on a holiday of any country he lists.', 'Never post to the shared calendar on a weekend, never on a holiday he lists.'];
    await save(USER([full, RULES[1]!]));
    const onFull = defaultInstructions(task);
    const answer = await save(USER([short, RULES[1]!]), true);
    expect(answer.note).toContain('are not told 1 line(s)');
    const onShort = defaultInstructions(task);
    expect(notice(onFull)).toBeNull();
    await save(USER([full, RULES[1]!]));
    expect(notice(onShort)).toContain(full);
    expect(notice(onFull)).toBeNull();
    // The spent mark is gone, so the short one saved again with no flag is told too.
    expect(currentUserProfile().wording ?? []).toEqual([]);
    await save(USER([short, RULES[1]!]));
    expect(notice(onFull)).toContain(short);
    // Restored as a rewording: the author said so, both ways.
    await save(USER([full, RULES[1]!]), true);
    expect(notice(onShort)).toBeNull();
  });

  it('a file with Windows line endings takes no marks: sessions are told, and the answer says so', async () => {
    const crlf = (t: string) => t.replace(/\n/g, '\r\n');
    await save(crlf(USER(RULES)));
    const before = defaultInstructions(task);
    const answer = await save(crlf(USER(SHORTER)), true);
    expect(notice(before)).toContain(SHORTER[0]);
    expect(answer.note).toMatch(/^wording_only left nothing unsaid\. Still told, [^:]*their marks could not be kept: "- Never post/);
  });

  it('a later save says nothing again of the earlier rewording, and tells its own change', async () => {
    const before = defaultInstructions(task);
    await save(USER(SHORTER), true);
    // This writer rewrote the whole file from an older copy of its head: the marks stay.
    await save(USER([...SHORTER, ADDED]));
    const out = notice(before)!;
    expect(out).toContain(ADDED);
    for (const s of SHORTER) expect(out).not.toContain(s);
    expect(currentUserProfile().wording).toHaveLength(3);
  });

  it('the marks live in the frontmatter, so no session reads them', async () => {
    await save(USER(SHORTER), true);
    const raw = await fs.readFile(USER_FILE, 'utf-8');
    expect(raw).toMatch(/^---\nname: User Profile\nwording_only: [0-9a-f]{12}>[0-9a-f]{12} [^\n]+\n---\n\n# USER\.md/);
    expect(userProfileText(raw)).toBe(userProfileText(USER(SHORTER)));
    expect(defaultInstructions(task)).not.toContain('wording_only');
    expect(fileMarks(raw)).toHaveLength(3);
  });

  it('a save with nothing marked writes the text exactly as given', async () => {
    for (const text of [USER(SHORTER), '## Rules\n\n- One.\n', '']) {
      await save(text);
      expect(await fs.readFile(USER_FILE, 'utf-8')).toBe(text);
    }
  });
});

describe('where the marks go in the file', () => {
  const lines = (raw: string) => userProfileText(raw).split('\n').filter((l) => l.trim());
  const flagged = (before: string, after: string) => saveUserWording(before, after, lines, true).text;
  const body = (rules: string[]) => `## Standing rules\n\n${rules.map((r) => `- ${r}`).join('\n')}\n`;

  it('a file with no frontmatter gets one; prose between two rules of dashes is not taken for it', () => {
    expect(flagged(body(RULES), body(SHORTER))).toMatch(/^---\nwording_only: [^\n]+\n---\n\n## Standing rules/);
    const prose = `---\nA note he wrote.\n---\n\n`;
    expect(flagged(prose + body(RULES), prose + body(SHORTER))).toMatch(/^---\nwording_only: [^\n]+\n---\n\n---\nA note he wrote\.\n---\n/);
  });

  it('a frontmatter an editor flattened is left for the memory store to heal: nothing is marked', () => {
    const flat = '## name: User Profile description: who he is\n\n';
    expect(flagged(flat + body(RULES), flat + body(SHORTER))).toBe(flat + body(SHORTER));
    expect(saveUserWording(flat + body(RULES), flat + body(SHORTER), lines, true).saved).toMatchObject({ silenced: [] });
  });

  it(`the newest ${SAVED_MARKS_MAX} are kept`, () => {
    const mark = (i: number) => [sentenceHash(`Old ${i}.`), sentenceHash(`New ${i}.`)] as const;
    const kept = joinMarks(Array.from({ length: 60 }, (_, i) => markText(mark(i))), [mark(60)], []);
    expect(kept).toHaveLength(SAVED_MARKS_MAX);
    expect(kept.at(-1)).toBe(markText(mark(60)));
  });
});

describe('a role\'s instructions edited with wording_only', () => {
  it('its lead is not told the reworded line, is told the added one, and the answer lists both', async () => {
    // His profile says none of it: a sentence that still stands in it is no reworded one.
    await save(USER(['Water the ferns on Mondays.']));
    const { task: lead } = await addTask({ title: 'Lead', project: 'lagoon', org_role: 'lead' });
    await editOrgNode(lead.id, { instructions: RULES.join('\n') });
    const before = defaultInstructions((await getTask(lead.id))!);
    const said: OrgNodeSaid = {};
    await editOrgNode(lead.id, { instructions: SHORTER.join('\n'), wordingOnly: true }, undefined, said);
    expect(said.note).toMatch(/^Running sessions are not told 3 line\(s\)/);
    const now = (await getTask(lead.id))!;
    expect(now.org_instructions!.wording).toHaveLength(3);
    expect(notice(before, now)).toBeNull();
    // The next edit keeps the marks, and only its own line is told.
    await editOrgNode(lead.id, { instructions: [...SHORTER, ADDED].join('\n') });
    const out = notice(before, (await getTask(lead.id))!)!;
    expect(out).toContain(ADDED);
    for (const s of SHORTER) expect(out).not.toContain(s);
  });
});
