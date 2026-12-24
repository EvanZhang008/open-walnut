/**
 * A sentence its author marked as only reworded (src/core/sessions/instruction-changes.ts) is told to no
 * running session, and nothing else is ever left unsaid: the comparison, on a small prompt of invented
 * rules, from every wording a session may still hold.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-instruction-wording'));
import type { InstructionChange } from '../../../src/core/sessions/instruction-changes.js';
const changes = vi.hoisted(() => ({ list: [] as InstructionChange[] }));
vi.mock('../../../src/core/sessions/instruction-changes.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/sessions/instruction-changes.js')>()), INSTRUCTION_CHANGES: changes.list,
}));
import { dueChanges, hash, parseInstructions, renderDue, savedWordingOf, versionedBlock, viewsAfter, wordingMarksOf, type Due } from '../../../src/core/sessions/instruction-diff.js';
import { formMarkHash, readMark, markText, sentenceHash as h, wordingOf } from '../../../src/core/sessions/instruction-wording.js';

const mark = (from: string, to: string) => changes.list.push({ on: '2026-12-24', wording: [from.split(' | ').map(h).join('+'), to.split(' | ').map(h).join('+')] });
const meaning = (to: string, why: string) => changes.list.push({ on: '2026-12-24', meaning: h(to), why });
beforeEach(() => { changes.list.length = 0; });

const KEEP = 'Every morning the ferns on the north shelf are watered before the doors open, and the count of the jugs used is written in the book by the sink, which hangs beside the door to the potting room and is read by whoever opens the house on the next day.';
const A = 'Close the gate when the last visitor leaves.';
const B = 'When the last visitor has left, close the gate.';
const C = 'Close the gate after the last visitor is out.';
const M = 'Close the gate at noon, whoever is still inside.';
const line = (s: string, tail = '') => `- ${KEEP} ${s}${tail ? ` ${tail}` : ''}`;
const OTHER = '- Sweep the path on Fridays.';
const text = (...lines: string[]) => `## Rules\n\n${[OTHER, ...lines].join('\n')}\n`;
/** What a session on `prompt`, told `told` since (newest first), is due now. */
const due = (now: string, prompt: string, told: string[] = []): Due | null =>
  dueChanges(parseInstructions(now), parseInstructions(prompt), new Set(told.map(hash)), {}, {}, told);
const body = (d: Due | null) => (d ? renderDue(d) : '');

describe('a plain rule', () => {
  it('unmarked, a rewording is told: the new sentence, never the old one', () => {
    const out = body(due(text(line(B)), text(line(A))));
    expect(out).toContain(`each sentence below replaces its older wording:\n"${B}"`);
    expect(out).not.toContain(A);
    expect(out).not.toContain('Why:');
  });

  it('A to B to C, each only a rewording: a session on any of them hears nothing', () => {
    mark(A, B);
    mark(B, C);
    for (const held of [A, B, C]) {
      expect(due(text(line(C)), text(line(held)))).toBeNull();
      // The same for one that was told that wording after its spawn.
      expect(due(text(line(C)), text(), [line(held)])).toBeNull();
    }
    // A server still on B tells a session on C the wording it has: it cannot know who put B there.
    expect(body(due(text(line(B)), text(line(C))))).toContain(`"${B}"`);
  });

  it('an earlier wording put back unmarked is told: the mark that led away from it counts no more', () => {
    const [FULL, SHORT] = ['Close the gate when the last visitor leaves, and lock it with both keys.', 'Close the gate when the last visitor leaves, and lock it.'];
    mark(FULL, SHORT);
    expect(body(due(text(line(FULL)), text(line(SHORT))))).toContain(`"${FULL}"`);
    expect(due(text(line(FULL)), text(line(FULL)))).toBeNull();
    // The same for a run of sentences, whole in one line or not at all.
    mark('Rake the leaves. | Burn them in autumn.', 'Rake the leaves and burn them.');
    expect(body(due(text(line('Rake the leaves. Burn them in autumn.')), text(line('Rake the leaves and burn them.'))))).toContain('Burn them in autumn.');
    expect(due(text(line('Rake the leaves and burn them.')), text(line('Rake the leaves. Burn them in autumn.')))).toBeNull();
  });

  it('a later entry that says the rule changed cancels a mark that named that sentence', () => {
    mark(A, B);
    meaning(B, 'the gate is closed by the last one out');
    expect(body(due(text(line(B)), text(line(A))))).toContain(`"${B}"\nWhy: the gate is closed by the last one out`);
    changes.list.length = 0;
    // The other order: changed first, then reworded.
    meaning(B, 'x');
    mark(A, B);
    expect(due(text(line(B)), text(line(A)))).toBeNull();
  });

  it('a rewording, then a change of meaning: told from either wording, with its reason', () => {
    mark(A, B);
    meaning(M, 'the last visitors stayed past dark');
    for (const held of [A, B]) {
      expect(body(due(text(line(M)), text(line(held))))).toContain(`this was added:\n"${M}"\nWhy: the last visitors stayed past dark\nNo longer applies: "${held}"`);
    }
  });

  it('a change of meaning, then a rewording of it: a session from before hears the new words, one that has it nothing', () => {
    const M2 = 'At noon the gate closes, whoever is still inside.';
    meaning(M, 'the last visitors stayed past dark');
    mark(M, M2);
    // With the reason given for the change it comes from.
    expect(body(due(text(line(M2)), text(line(A))))).toContain(`"${M2}"\nWhy: the last visitors stayed past dark`);
    expect(due(text(line(M2)), text(line(M)))).toBeNull();
  });

  it('a rewording put back, marked both ways, is told from neither side', () => {
    mark(A, B);
    mark(B, A);
    for (const held of [A, B]) expect(due(text(line(A)), text(line(held)))).toBeNull();
  });

  it('a changed rule put back in other words is told, though its prompt still reads like it', () => {
    // Its prompt says A; a notice told it M; now the rule is A again, worded B.
    mark(A, B);
    expect(body(due(text(line(B)), text(line(A)), [line(M)]))).toContain(`"${B}"`);
    // The same when what it was told is too far from the line to be paired with it: said whole then.
    const far = 'Nobody locks anything at all.';
    expect(body(due(text(B), text(A), [far]))).toContain(B);
  });

  it('a told line the record cannot name leaves nothing for held: said again, never left out', () => {
    mark(A, B);
    const unknown = dueChanges(parseInstructions(text(line(B))), parseInstructions(text(line(A))), new Set(['0123456789abcdef']), {}, {}, []);
    expect(body(unknown)).toContain(B);
  });

  it('beside a real change in the same line, only that one is told', () => {
    mark(A, B);
    const out = body(due(text(line(B, 'Ring the bell twice.')), text(line(A, 'Ring the bell once.'))));
    expect(out).toContain('each sentence below replaces its older wording:\n"Ring the bell twice."');
    expect(out).not.toContain('gate');
  });

  it('one sentence split in two is marked as a run', () => {
    const joined = 'Close the gate and ring the bell.';
    mark(joined, 'Close the gate. | Ring the bell.');
    expect(due(text(line('Close the gate. Ring the bell.')), text(line(joined)))).toBeNull();
    // One of the two alone is not the pair: told.
    expect(body(due(text(line('Close the gate.')), text(line(joined))))).toBeTruthy();
  });

  it('an added and a removed sentence are told whatever is marked around them; an empty side is no mark', () => {
    changes.list.push({ on: '2026-12-24', wording: ['', h('Ring the bell twice.')] }, { on: '2026-12-24', wording: [h(A), ''] });
    expect(body(due(text(line(A, 'Ring the bell twice.')), text(line(A))))).toContain('"Ring the bell twice."');
    expect(body(due(text(line('Ring the bell twice.')), text(line(`${A} Ring the bell twice.`))))).toContain(`No longer applies: "${A}"`);
  });

  it('a line told whole names the sentence gone from it too', () => {
    const short = '- Bring the ferns in before the first frost and put them on the north shelf, with a plate under each, in the order they had outside, tallest first and smallest last.';
    expect(body(due(text(short), text(`${short} ${A}`)))).toBe(`## Rules\n\n${short}\nNo longer applies: "${A}"`);
  });

  it('a long line cut to a short one is told whole, with each sentence it lost', () => {
    const was = `- ${KEEP} ${A} Ring the bell twice.`;
    for (const held of [[text(was), []], [text(), [was]]] as const) {
      const out = body(due(text(`- ${A} Ring the bell twice.`), held[0], [...held[1]]));
      expect(out).toContain(`- ${A} Ring the bell twice.\nNo longer applies: "${KEEP.slice(0, 80).trimEnd()}..."`);
    }
  });

  it('a sentence moved to another line is not told as gone', () => {
    const out = body(due(text(line(A), `${OTHER} Ring the bell twice.`), text(line(A, 'Ring the bell twice.'))));
    expect(out).toContain('Now in another line only: "Ring the bell twice."');
    expect(out).not.toContain('No longer applies');
  });

  it('a new rule told whole carries its reason under it', () => {
    meaning('Feed the cat at six.', 'it was fed twice');
    expect(body(due(text('- Feed the cat at six.'), text()))).toBe('## Rules\n\n- Feed the cat at six.\nWhy: it was fed twice');
  });
});

describe('what a session was told stays what it was really told', () => {
  it('a dropped rewording is in no due, so nothing records it, and the next real change of it is told against what the session holds', () => {
    mark(A, B);
    // Another rule changes at the same time: only that one is due, so only that one is recorded.
    const d = due(text(line(B), '- Feed the cat at six.'), text(line(A)))!;
    expect(d.plain.map((c) => c.line)).toEqual(['- Feed the cat at six.']);
    const next = due(text(line(M), '- Feed the cat at six.'), text(line(A)), ['- Feed the cat at six.'])!;
    expect(next.plain).toHaveLength(1);
    expect(next.plain[0]).toMatchObject({ line: line(M), was: line(A), edit: { now: [M] } });
  });
});

describe('a versioned block', () => {
  const HEAD = 'Your user\'s profile and standing rules, from memory/USER.md (V): who they are.';
  const block = (v: string, lines: string[], head = HEAD) => `## Your user\n\n${versionedBlock(head.replace('V', v), v, lines.join('\n'))}`;
  const blockDue = (now: string, prompt: string, views = {}) => dueChanges(parseInstructions(now), parseInstructions(prompt), new Set(), views);

  it('its reworded lines and sub-headings are left out, its changed ones told; the version held stays the one it was given', () => {
    mark(A, B);
    mark('## The garden', '## Garden');
    const old = block('v00000001', ['## The garden', `- ${A}`, '- Feed the cat.', `- ${KEEP}`]);
    expect(blockDue(block('v00000002', ['## Garden', `- ${B}`, '- Feed the cat.', `- ${KEEP}`]), old)).toBeNull();
    const latest = block('v00000003', ['## Garden', `- ${B}`, '- Feed the cat.', `- ${KEEP}`, '- Feed the dog.']);
    const d = blockDue(latest, old)!;
    expect(d.blocks[0]!.added.map((l) => l.word)).toEqual(['- Feed the dog.']);
    expect(d.blocks[0]!.removed).toEqual([]);
    expect(d.blocks[0]!.from).toBe('v00000001');
    // Told, it holds that version: nothing more is due.
    expect(blockDue(latest, old, viewsAfter({}, d))).toBeNull();
  });

  it('a rewording it was not told is not what it holds: removed later, it is named in the words it read', () => {
    const [LONG_A, LONG_B] = [`- ${KEEP} ${A} Ring the bell once.`, `- ${KEEP} ${B} Ring the bell twice, slowly.`];
    mark(A, B);
    mark('## The garden', '## Garden');
    const v1 = block('v00000001', ['## The garden', `- ${A}`, '- Feed the cat.', LONG_A]);
    const v2 = block('v00000002', ['## Garden', `- ${B}`, '- Feed the cat.', '- Feed the dog.', LONG_B]);
    const views = viewsAfter({}, blockDue(v2, v1)!);
    const words = Object.values(views)[0]!.words;
    expect(words).toEqual(['## The garden', `- ${A}`, '- Feed the cat.', '- Feed the dog.', `- ${KEEP} ${A} Ring the bell twice, slowly.`]);
    // It holds that version all the same: nothing is due, now or when only a line is added.
    expect(blockDue(v2, v1, views)).toBeNull();
    const out = body(blockDue(block('v00000003', ['## Garden', '- Feed the cat.', '- Feed the dog.', LONG_B]), v1, views));
    expect(out).toContain(`Removed, no longer in force:\n- ${A}`);
    expect(out).not.toContain(B);
  });

  it('a head put back in its earlier words brings the block again', () => {
    const [first, second] = [block('v00000001', [`- ${A}`]), block('v00000002', [`- ${A}`], HEAD.replace('who they are', 'who the user is'))];
    const form = (t: string) => formMarkHash([...parseInstructions(t).blocks.values()][0]!.form);
    changes.list.push({ on: '2026-12-24', wording: [form(first), form(second)] });
    expect(blockDue(block('v00000003', [`- ${A}`]), second)!.blocks[0]!.whole).toBe(true);
  });

  it('a head reworded: unmarked it brings the whole block again, marked nothing', () => {
    const now = block('v00000002', [`- ${A}`], HEAD.replace('who they are', 'who the user is'));
    const old = block('v00000001', [`- ${A}`]);
    expect(blockDue(now, old)!.blocks[0]!.whole).toBe(true);
    const form = (t: string) => formMarkHash([...parseInstructions(t).blocks.values()][0]!.form);
    changes.list.push({ on: '2026-12-24', wording: [form(old), form(now)] });
    expect(blockDue(now, old)).toBeNull();
  });
});

describe('the marks of a save of the user\'s own text (wordingMarksOf)', () => {
  const RULES = [`- ${KEEP} ${A}`, '- Never lend the ladder to a neighbour without asking.', '- Feed the cat.'];
  const quiet = (had: string, now: string) => {
    const w = wordingOf(wordingMarksOf([had], [now]));
    return w.canon(had) === w.canon(now);
  };

  it('reworded lines are marked; a line added or removed in the same save is told', () => {
    const now = [`- ${KEEP} ${C}`, RULES[1]!, '- Feed the dog at six in the evening.'];
    const marks = wordingMarksOf(RULES, now);
    const saved = savedWordingOf(RULES, now, marks);
    expect(saved.silenced).toEqual([now[0]]);
    expect(saved.told).toEqual([now[2], RULES[2]]);
    expect(marks).toEqual([[h(A), h(C)]]);
    // With no mark kept, nothing is left unsaid.
    expect(savedWordingOf(RULES, now, [])).toEqual({ silenced: [], told: [now[0], now[2], RULES[2]] });
  });

  it('a sentence added to a reworded line is no rewording: the line is told', () => {
    for (const extra of ['Lock the shed too.', 'Give the key of the shed to the baker, who hangs it behind the oven for the night.']) {
      const now = [`${RULES[0]!.replace(A, C)} ${extra}`, ...RULES.slice(1)];
      const saved = savedWordingOf(RULES, now, wordingMarksOf(RULES, now));
      expect(saved.silenced, extra).toEqual([]);
      expect(saved.told, extra).toHaveLength(1);
    }
  });

  it('a "never" turned into an "always" inside a long line is caught, though the author called it a rewording', () => {
    const long = `- ${KEEP} ${KEEP.replace('ferns', 'mosses')} ${KEEP.replace('ferns', 'cacti')} Never open the vents in winter.`;
    expect(quiet(long, long.replace('Never open the vents in winter.', 'Always open the vents in winter.'))).toBe(false);
    expect(quiet(long, long.replace('Never open the vents in winter.', 'In winter never open the vents.'))).toBe(true);
  });

  it('a mark reads back from its text; anything else is none', () => {
    expect(readMark(markText([h(A), `${h(B)}+${h(C)}`]))).toEqual([h(A), `${h(B)}+${h(C)}`]);
    for (const bad of ['', '>', `${h(A)}>`, `>${h(A)}`, `${h(A)}>${h(A)}`, 'x>y', null, 3]) expect(readMark(bad)).toBeNull();
  });
});
