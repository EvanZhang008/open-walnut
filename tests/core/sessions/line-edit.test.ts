/**
 * A reworded line told as its changed parts, old → new (src/core/sessions/line-edit.ts, 2026-12-11).
 * The edit must be exact: replacing each old part in the session's wording, once, gives the new line
 * word for word. Checked on hand cases and on every rule line of every role's instructions, with a
 * word changed, a clause dropped and a sentence added.
 */
import { describe, expect, it } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { vi } from 'vitest';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-edit'));
import { EDIT_MIN_CHARS, lineEdit, lineEditText } from '../../../src/core/sessions/line-edit.js';
import { defaultInstructions, type InstructionTask } from '../../../src/core/sessions/session-context.js';
import { dueChanges, parseInstructions, renderDue } from '../../../src/core/sessions/instruction-diff.js';

/** The session's wording with each edit made: each old part must occur once, and in order. */
function applied(was: string, parts: Array<{ old: string; now: string }>): string {
  let out = '';
  let rest = was;
  for (const p of parts) {
    expect(was.split(p.old).length - 1, `"${p.old}" names one place`).toBe(1);
    const at = rest.indexOf(p.old);
    expect(at).toBeGreaterThanOrEqual(0);
    out += rest.slice(0, at) + p.now;
    rest = rest.slice(at + p.old.length);
  }
  return out + rest;
}

const BASE = 'Your Threads (shown beside your chat) are the user\'s requests to you, one per subject; a note on each of his messages names its thread. '
  + 'Write each line bare. thread_update: split, move, tidy; close one that is over (close_why). '
  + 'Hand his ask to a task with its thread (thread on task_create, task_send or task_start).';

describe('lineEdit', () => {
  it('one word changed: only its clause, old → new', () => {
    const now = BASE.replace('that is over', 'that is done');
    expect(lineEdit(BASE, now)).toEqual([{ old: 'close one that is over (close_why).', now: 'close one that is done (close_why).' }]);
    const text = lineEditText(BASE, now)!;
    expect(text).toContain('"close one that is over (close_why)." → "close one that is done (close_why)."');
    expect(text.length).toBeLessThan(now.length);
  });

  it('a clause dropped, a sentence added at the end or the start: each exact', () => {
    for (const now of [BASE.replace('; a note on each of his messages names its thread', ''), `${BASE} One more sentence.`, `A first sentence. ${BASE}`]) {
      const parts = lineEdit(BASE, now)!;
      expect(parts.length).toBe(1);
      expect(applied(BASE, parts)).toBe(now);
    }
  });

  it('a clause the line holds twice is named with enough words around it to be one place', () => {
    const was = `${BASE} Keep it short, keep it plain. Then keep it short, keep it plain, and send it.`;
    const now = was.replace('Then keep it short, keep it plain, and send', 'Then keep it short, keep it plain, and post');
    const parts = lineEdit(was, now)!;
    expect(applied(was, parts)).toBe(now);
  });

  it('a long clause with one word changed names a few words around it, never the whole clause', () => {
    const clause = 'Gather only the understanding you need to decide who should do the work and to write a clear hand-over to the one who will';
    const was = `${BASE} ${clause}, then stop.`;
    const now = was.replace('decide who', 'choose who');
    const [part] = lineEdit(was, now)!;
    expect(part.old).toContain('decide who');
    expect(part.old.length).toBeLessThan(60);
    expect(applied(was, [part])).toBe(now);
  });

  it('Chinese, written without spaces: the changed characters, exact', () => {
    // "Reply in Chinese with the conclusion and the next step" in two wordings, repeated to be long enough.
    const was = `${BASE} \u6bcf\u6b21\u56de\u590d\u90fd\u7528\u4e2d\u6587\u5199\u6e05\u695a\u7ed3\u8bba\u548c\u4e0b\u4e00\u6b65\u3002`;
    const now = `${BASE} \u6bcf\u6b21\u56de\u590d\u90fd\u7528\u4e2d\u6587\u5199\u6e05\u7ed3\u8bba\u4e0e\u4e0b\u4e00\u6b65\u3002`;
    expect(applied(was, lineEdit(was, now)!)).toBe(now);
  });

  it('a line that repeats one clause hundreds of times is told whole after a few words of widening (review: 2.3 s)', () => {
    // The 300th of 600 identical clauses changed: no few words around it name one place.
    const rep = Array.from({ length: 600 }, (_, i) => (i === 299 ? 'keep it plain, ' : 'keep it short, ')).join('');
    const was = `${BASE} ${'keep it short, '.repeat(600)}and send it.`;
    const now = `${BASE} ${rep}and send it.`;
    // The widening stops at UNIQUE_STEPS words each side instead of walking the whole line: told whole.
    expect(lineEdit(was, now)).toBeNull();
    // Near an end a few words do name one place: exact.
    const late = was.replace('keep it short, keep it short, and send', 'keep it short, keep it plain, and send');
    expect(applied(was, lineEdit(was, late)!)).toBe(late);
  });

  it('a long old part whose start the line holds twice is quoted whole, never as "start ... end"', () => {
    const head = 'When a rule with a long common opening phrase is quoted in the notice it must name one place';
    const was = `${head} only. ${head} and then a second, different, long clause follows with words that change here at the end.`;
    const now = was.replace('words that change here at the end.', 'other words entirely, and a tail.');
    const text = lineEditText(was, now);
    if (text) expect(text).not.toMatch(/ \.\.\. /);
  });

  it('a short line, or a rewrite of most of it, is told whole (null)', () => {
    expect(lineEditText('Keep the notes short and send them on Friday.', 'Keep the notes short and send them on Monday.')).toBeNull();
    const rewrite = 'An entirely different rule about something else that shares no clause with the first one at all, written for this test. '
      + 'It goes on for a while so that it is long enough to be told as an edit, and still says nothing the old one said.';
    expect(lineEditText(BASE, rewrite)).toBeNull();
  });
});

describe('every rule line of every role: an edit gives back the new line exactly', () => {
  const ROLES: InstructionTask[] = [
    { id: 'w', project: 'marina' },
    { id: 't', project: 'marina', threads_on: true },
    { id: 'l', project: 'marina', org_role: 'lead' },
    { id: 'm', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' },
  ];
  const lines = [...new Set(ROLES.flatMap((t) => defaultInstructions(t).split('\n')).map((l) => l.trimEnd()).filter((l) => l.length >= EDIT_MIN_CHARS))];
  it('has lines to check', () => expect(lines.length).toBeGreaterThan(20));
  it.each(lines.map((l) => [l.slice(0, 60), l]))('"%s..."', (_n, line) => {
    const words = [...line.matchAll(/[A-Za-z]{5,}/g)];
    const pick = words[Math.floor(words.length / 3)];
    const variants = [
      pick ? line.slice(0, pick.index) + 'Zebrafish' + line.slice(pick.index! + pick[0].length) : null,
      `${line} A sentence added at the end of this rule.`,
      line.replace(/, [^,;.]{10,60}(?=[,;.])/, ''),
    ].filter((v): v is string => !!v && v !== line);
    for (const was of variants) {
      // The session holds `was`; the current line is `line`.
      const parts = lineEdit(was, line);
      if (!parts) continue;
      expect(applied(was, parts)).toBe(line);
    }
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
    expect(body).not.toContain(' → ');
    expect(body).not.toContain('Removed');
  });

  it('the same lines with nothing cut: told as the edit', () => {
    const prompt = parseInstructions(block('v11111111', ['- Rule one.', cut]));
    const current = parseInstructions(block('v22222222', ['- Rule one.', fresh]));
    const body = renderDue(dueChanges(current, prompt, new Set(), {})!);
    expect(body).toContain('Reworded:');
  });
});
