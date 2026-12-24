/**
 * What a session may do without the user's yes is told at once, not with the day's one notice
 * (src/core/sessions/at-once-rules.ts): each declared opening is one sentence of today's instructions,
 * so a rule whose opening is reworded cannot leave the list unseen.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-at-once-rules'));
import { AT_ONCE_BLOCKS, AT_ONCE_RULES, opensWith, toldAtOnce } from '../../../src/core/sessions/at-once-rules.js';
import { BLOCK_KIND_IDS, dueChanges, parseInstructions, versionedBlock } from '../../../src/core/sessions/instruction-diff.js';
import { PRIVATE_TASK_RULE } from '../../../src/core/private-tasks/rule.js';
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js';
import { approvalsLine } from '../../../src/core/sessions/reply-language-context.js';
import { defaultInstructions } from '../../../src/core/sessions/session-context.js';
import { INSTRUCTION_ROLES, instructionSentences } from '../../helpers/instruction-sentences.js';
import { atOnceSentence, atOnceSentences, plainSentences, repoint } from '../../helpers/at-once-sentences.js';

const PROMPTS = INSTRUCTION_ROLES.map(([label, t]) => [label, defaultInstructions(t)] as const);
const sentences = [...instructionSentences().values()].map((s) => s.text);

describe('the rules told at once', () => {
  it.each(AT_ONCE_RULES.map((r) => [r.id, r] as const))('%s finds its sentence in the default instructions, one in any prompt', (id, rule) => {
    expect(sentences.some((s) => opensWith(s, rule)), repoint(id)).toBe(true);
    for (const [label, prompt] of PROMPTS) expect(atOnceSentences(prompt, id).length, label).toBeLessThanOrEqual(1);
  });
  it('the blocks told at once are kinds Walnut writes', () => {
    expect([...AT_ONCE_BLOCKS].filter((id) => !BLOCK_KIND_IDS.includes(id))).toEqual([]);
  });
});

const due = (now: string, before: string) => dueChanges(parseInstructions(now), parseInstructions(before), new Set(), {})!;

describe('a change of one of them, and of nothing else, waits for no gap', () => {
  // Each sentence is taken from the instructions as they read today, by the entry that declares it.
  const FILLER = 'Every morning the ferns on the north shelf are watered before the doors open, and the count of the jugs used is written in the book by the sink, beside the door to the potting room.';
  const TAIL = 'The book is read at night.';
  const reads = (sentence: string, tail = TAIL) => `Start.\n- ${FILLER} ${sentence} ${tail}\n`;
  /** A sentence as an editor changes it: at its end, or in its opening words. */
  const longer = (s: string) => `${s.replace(/[.:]$/, '')}, and say so.`;
  const reopened = (s: string) => `As ever, whatever else is asked, ${s.split(' ').slice(3).join(' ')}`;

  it.each(AT_ONCE_RULES.map((r) => [r.id, r] as const))('%s: changed, its opening reworded, or new', (_id, rule) => {
    const now = sentences.find((s) => opensWith(s, rule))!.replace(/^- /, '');
    expect(toldAtOnce(due(reads(longer(now)), reads(now)))).toBe(true);
    expect(toldAtOnce(due(reads(reopened(now)), reads(now)))).toBe(true);
    expect(toldAtOnce(due(reads(now), 'Start.\n'))).toBe(true);
    // Another sentence of its line: only where the whole line is the rule.
    expect(toldAtOnce(due(reads(now, 'The book is read at noon.'), reads(now)))).toBe(rule.line === true);
  });

  it('in the charter as it stands: each of them at once, every other sentence not, but in a line that is one whole', () => {
    const swap = (from: string, to: string) => TEAM_CHARTER_WORKER.replace(from, () => to);
    const own = AT_ONCE_RULES.flatMap((r) => atOnceSentences(TEAM_CHARTER_WORKER, r.id));
    expect(own.length).toBeGreaterThan(3);
    for (const s of own) expect(toldAtOnce(due(swap(s, longer(s)), TEAM_CHARTER_WORKER)), s).toBe(true);
    const plain = plainSentences(TEAM_CHARTER_WORKER);
    expect(plain.length).toBeGreaterThan(3);
    for (const s of plain) expect(toldAtOnce(due(swap(s, longer(s)), TEAM_CHARTER_WORKER)), s).toBe(false);
  });

  it.each(['main', 'lead'] as const)('which decisions are the user\'s, as a %s reads it', (org_role) => {
    const prompt = defaultInstructions({ id: 'x', project: 'marina', org_role, ...(org_role === 'main' ? { walnut_agent: true } : {}) });
    const from = atOnceSentence(prompt, 'users-kinds');
    // A new version of the block, as a change of the default makes.
    const now = prompt.replace(from, () => longer(from)).replace(/(core instructions[^\n]*This version \()v[0-9a-f]{8}/, '$1v0badcafe');
    const d = due(now, prompt);
    expect(d.blocks.map((b) => b.block.id)).toEqual(['core-instructions']);
    expect(toldAtOnce(d)).toBe(true);
  });

  it('a block told whole for a new head is no change of the rules in it; one of them new or gone in it is', () => {
    const block = (v: string, head: string, ...rules: string[]) => `Start.\n\n${versionedBlock(`Your core instructions: ${head} (${v}).`, v, rules.join('\n'))}`;
    const [OWN, SHIP] = [`${AT_ONCE_RULES.find((r) => r.id === 'users-kinds')!.opening}: spending and credentials.`, 'Ship weekly.'];
    const held = block('v00000001', 'the default', OWN);
    const now = (...rules: string[]) => due(block('v00000002', 'the default, then more', ...rules), held);
    expect(now(OWN, SHIP).blocks[0]!.whole).toBe(true);
    expect(toldAtOnce(now(OWN, SHIP))).toBe(false);
    expect(toldAtOnce(now(OWN.replace('spending and ', ''), SHIP))).toBe(true);
    expect(toldAtOnce(now(SHIP))).toBe(true);
    // A session that holds none of the block hears it at once.
    expect(toldAtOnce(due(block('v00000002', 'the default', OWN), 'Start.\n'))).toBe(true);
  });

  it('the line of the setting that is off, and the private-task rule, when a session lacks them', () => {
    expect(toldAtOnce(due(`Start.\n${approvalsLine(false)}`, 'Start.\n'))).toBe(true);
    expect(toldAtOnce(due(`Start.\n${PRIVATE_TASK_RULE}\n`, 'Start.\n'))).toBe(true);
  });

  it('the language for other people, changed or gone', () => {
    const block = (v: string, rule: string) => `Start.\n\n${versionedBlock(`Language for other people, the user's setting (${v}): what others read.`, v, rule)}`;
    expect(toldAtOnce(due(block('v00000002', 'Words other people read are in French.'), block('v00000001', 'Words other people read are in German.')))).toBe(true);
    expect(toldAtOnce(due('Start.\n', block('v00000001', 'Words other people read are in German.')))).toBe(true);
  });
});
