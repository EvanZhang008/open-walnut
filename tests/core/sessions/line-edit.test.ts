/**
 * A changed line told as the sentences that now hold in it (src/core/sessions/line-edit.ts): each new
 * sentence whole and never beside its old wording, and a sentence gone with nothing in its place named
 * by its start. Checked on hand cases and on every rule line of every role's instructions.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-edit'));
import { EDIT_MIN_CHARS, sentenceEdit, sentenceEditText, sentencesOf } from '../../../src/core/sessions/line-edit.js';
import { sentenceHash, wordingOf } from '../../../src/core/sessions/instruction-wording.js';
import { defaultInstructions, type InstructionTask } from '../../../src/core/sessions/session-context.js';
import { dueChanges, parseInstructions, renderDue } from '../../../src/core/sessions/instruction-diff.js';

const RAW = wordingOf();
const edit = (was: string, now: string) => sentenceEdit(was, now, RAW);
const told = (was: string, now: string, wording = RAW) => {
  const e = sentenceEdit(was, now, wording);
  return e && sentenceEditText(was, now, e, wording);
};

const BASE = 'Your Threads (shown beside your chat) are the user\'s requests to you, one per subject; a note on each of his messages names its thread. '
  + 'Write each line bare. Close a thread that is over with its reason. '
  + 'Hand his ask to a task with its thread (thread on task_create, task_send or task_start).';

describe('sentenceEdit', () => {
  it('one word changed: its sentence as it reads now, never the old one', () => {
    const now = BASE.replace('that is over', 'that is done');
    expect(edit(BASE, now)).toEqual({ now: ['Close a thread that is done with its reason.'], replaces: ['Close a thread that is done with its reason.'], gone: [], moved: [], lost: ['Close a thread that is over with its reason.'] });
    expect(told(BASE, now)).toBe('In your line that starts "Your Threads (shown beside your chat) are the user\'s requests...", each sentence below replaces its older wording:\n'
      + '"Close a thread that is done with its reason."');
  });

  it('a sentence added at the end or the start is told alone', () => {
    expect(edit(BASE, `${BASE} One more sentence.`)).toEqual({ now: ['One more sentence.'], replaces: [], gone: [], moved: [], lost: [] });
    expect(told(BASE, `${BASE} One more sentence.`)).toContain('this was added:\n"One more sentence."');
    expect(edit(BASE, `A first sentence. ${BASE}`)).toEqual({ now: ['A first sentence.'], replaces: [], gone: [], moved: [], lost: [] });
  });

  it('a sentence taken out is named by its start: unsaid, it would stay in force', () => {
    const long = 'Ring the bell at noon on every day of the week except on the day the gardener rests, and never twice in one morning.';
    const was = `${BASE} ${long}`;
    expect(edit(was, BASE)).toEqual({ now: [], replaces: [], gone: [long], moved: [], lost: [long] });
    const text = told(was, BASE)!;
    expect(text).toContain('", a sentence was taken out:\nNo longer applies: "Ring the bell at noon on every day of the week except on');
    expect(text).not.toContain('never twice in one morning');
  });

  it('two sentences made one: the closest is replaced, the other is named as gone', () => {
    const was = `${BASE} Water the ferns on Monday. Lock the gate at night.`;
    const now = `${BASE} Water the ferns on Friday.`;
    expect(edit(was, now)).toMatchObject({ now: ['Water the ferns on Friday.'], gone: ['Lock the gate at night.'] });
  });

  it('a sentence in place of one it shares no word with replaces nothing: the old one is named as gone', () => {
    const was = `${BASE} Lock the gate at night.`;
    expect(edit(was, `${BASE} Water ferns weekly.`)).toMatchObject({ now: ['Water ferns weekly.'], gone: ['Lock the gate at night.'] });
  });

  it('a replaced and an added sentence stand under two leads, so the session knows which older one still holds', () => {
    const rest = 'The rest of this line stays as it was for as long as the test needs it to be longer than what is told of it, which takes a good many words.';
    const now = `${BASE.replace('that is over', 'that is done')} ${rest} Water the ferns on Monday.`;
    const lead = 'In your line that starts "Your Threads (shown beside your chat) are the user\'s requests...", ';
    expect(told(`${BASE} ${rest}`, now)).toBe(`${lead}each sentence below replaces its older wording:\n"Close a thread that is done with its reason."\n`
      + `${lead}this was added:\n"Water the ferns on Monday."`);
  });

  it('a new rule that only shares some words with the old one does not replace it: the old one is named as gone', () => {
    const e = edit(`${BASE} Ask the user before a deploy to prod.`, `${BASE} Deploy to prod when the tests pass.`)!;
    expect(e).toMatchObject({ now: ['Deploy to prod when the tests pass.'], replaces: [], gone: ['Ask the user before a deploy to prod.'] });
  });

  it('a sentence that left the line for another one is said to stand there, never to be gone', () => {
    const e = sentenceEdit(`${BASE} Lock the gate at night.`, BASE, RAW, (s) => s === 'Lock the gate at night.')!;
    expect(e).toMatchObject({ now: [], gone: [], moved: ['Lock the gate at night.'] });
    expect(sentenceEditText(`${BASE} Lock the gate at night.`, BASE, e, RAW)).toMatch(/a sentence was taken out:\nNow in another line only: "Lock the gate at night\."$/);
  });

  it('a sentence only moved in the line is told where it stands, never as gone', () => {
    const [a, b, c, d] = sentencesOf(BASE);
    expect(edit(BASE, [a, c, b, d].join(' '))!.gone).toEqual([]);
  });

  it('a gone sentence whose start another sentence shares is named whole', () => {
    const start = 'When you report to the user about a long piece of work that spans several days, always';
    const was = `${start} name the task and the day you checked it. ${start} give the link to the board. ${BASE}`;
    const now = `${start} name the task and the day you checked it. ${BASE}`;
    expect(told(was, now)).toContain(`No longer applies: "${start} give the link to the board."`);
  });

  it('the same line, or one whose changed sentences are marked as the same, is no edit', () => {
    expect(edit(BASE, BASE)).toBeNull();
    const now = BASE.replace('that is over', 'that has ended');
    const marks = wordingOf([[sentenceHash('Close a thread that is over with its reason.'), sentenceHash('Close a thread that has ended with its reason.')]]);
    expect(sentenceEdit(BASE, now, marks)).toBeNull();
    // Beside a real change only that one is told.
    expect(sentenceEdit(BASE, now.replace('Write each line bare.', 'Write each line in full.'), marks)!.now).toEqual(['Write each line in full.']);
  });

  it('a short line, or an edit as long as the line, is told whole (null)', () => {
    expect(told('Keep the notes short and send them on Friday.', 'Keep the notes short and send them on Monday.')).toBeNull();
    const rewrite = 'An entirely different rule about something else that shares no sentence with the first one at all, written for this test and '
      + 'going on for a while so that it is long enough to be told as an edit.';
    expect(told(BASE, rewrite)).toBeNull();
  });
});

describe('every rule line of every role: a change is told as exactly its sentence', () => {
  const ROLES: InstructionTask[] = [
    { id: 'w', project: 'marina' },
    { id: 't', project: 'marina', threads_on: true },
    { id: 'l', project: 'marina', org_role: 'lead' },
    { id: 'm', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' },
  ];
  const lines = [...new Set(ROLES.flatMap((t) => defaultInstructions(t).split('\n')).map((l) => l.trimEnd()).filter((l) => l.length >= EDIT_MIN_CHARS && !l.endsWith(':')))];
  it('has lines to check', () => expect(lines.length).toBeGreaterThan(20));
  it.each(lines.map((l) => [l.slice(0, 60), l]))('"%s..."', (_n, line) => {
    const sentences = sentencesOf(line);
    sentences.forEach((s, i) => {
      const word = [...s.matchAll(/[A-Za-z]{5,}/g)][1];
      if (!word) return;
      const old = `${s.slice(0, word.index)}Zebrafish${s.slice(word.index! + word[0].length)}`;
      const was = sentences.map((x, j) => (i === j ? old : x)).join(' ');
      // The word may have made or unmade a sentence end: then two sentences read as one.
      if (sentencesOf(was).length !== sentences.length) return;
      const e = edit(was, line)!;
      expect(e.now).toEqual([s]);
      // The old wording is told nowhere, but as the start that names the line.
      expect((told(was, line) ?? '').split('\n').slice(1).join('\n')).not.toContain('Zebrafish');
    });
    expect(edit(`${line} A sentence only the old version had.`, line)).toMatchObject({ now: [], gone: ['A sentence only the old version had.'] });
  });
});

describe('pairing a reworded block line (review 2026-12-11)', () => {
  const block = (v: string, lines: string[]) => `Your user's profile and standing rules, from memory/USER.md (${v}): who they are. `
    + `This version (${v}) is the lines below, up to the next blank line:\n${lines.join('\n')}\n\n`;
  const stem = '- When you report to the user about a long piece of work that spans days, ';
  const cut = `${stem}name the task and say what changed since the last report, with the time you checked it and the link.`;
  const fresh = `${stem}give the link to the board and the time you checked it, kept short, in one plain line for him to read.`;

  it('a line the budget cut is still in force: a new line with its opening words is new, never its edit', () => {
    const prompt = parseInstructions(block('v11111111', ['- Rule one.', cut]));
    const current = parseInstructions(block('v22222222', ['- Rule one.', fresh]));
    const body = renderDue(dueChanges(current, prompt, new Set(), {}, { 'user-profile': new Set([cut]) })!);
    expect(body).toContain(`New:\n${fresh}`);
    expect(body).not.toContain('In your line');
    expect(body).not.toContain('Removed');
  });

  it('the same lines with nothing cut: told as the edit', () => {
    const prompt = parseInstructions(block('v11111111', ['- Rule one.', cut]));
    const current = parseInstructions(block('v22222222', ['- Rule one.', fresh]));
    const body = renderDue(dueChanges(current, prompt, new Set(), {})!);
    expect(body).toContain('Reworded:');
  });
});
