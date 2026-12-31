/**
 * Whoever changes a sentence of the default instructions says whether it changed a rule
 * (src/core/sessions/instruction-changes.ts): most of what running sessions were told changed none.
 *
 * - every sentence Walnut's code puts into any role's instructions, under the experiments, is compared
 *   with the committed snapshot; a difference is printed with the entries to choose from (a hint: an
 *   unmarked change is told as a change of meaning, so this never fails for a missing mark);
 * - each entry is well formed, so no mark can pass a rule added or dropped for a rewording;
 * - the class: every block of the session context and every versioned block kind says where its text
 *   comes from (instruction-sources.ts), and the code's own is in the snapshot, so a new block is too.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-instruction-changes-guard'));
import { INSTRUCTION_CHANGES, WHY_MAX_BYTES, type InstructionChange } from '../../../src/core/sessions/instruction-changes.js';
import { INSTRUCTION_SOURCES } from '../../../src/core/sessions/instruction-sources.js';
import { BLOCK_KIND_IDS } from '../../../src/core/sessions/instruction-diff.js';
import { sentenceHash } from '../../../src/core/sessions/instruction-wording.js';
import { PROMPT_BLOCKS } from '../../../src/core/sessions/prompt-blocks.js';
import { PROMPT_SWITCHES, SNAPSHOT_FILE, changesReport, instructionSentences, snapshotOf } from '../../helpers/instruction-sentences.js';

const ROOT = path.resolve(__dirname, '../../..');
const snapshot = fs.readFileSync(path.join(ROOT, SNAPSHOT_FILE), 'utf8');
const sentences = instructionSentences();

describe('the sentences of the default instructions', () => {
  // A hint, never a failure: an unmarked change is told as a change of meaning, so nothing is lost
  // without a mark; a red main for a missing registration caught no fault.
  it('a changed one is printed with the entries to choose from; unmarked, it is told as a changed rule', () => {
    const report = changesReport(sentences, snapshot);
    if (report) console.warn(`A sentence of the default instructions changed. To keep a rewording from every running session, add one entry per sentence in src/core/sessions/instruction-changes.ts, then run: bun scripts/instruction-changes.ts --write\n${report}`);
    else if (snapshotOf(sentences) !== snapshot) console.warn('The sentence snapshot is behind: bun scripts/instruction-changes.ts --write');
    expect(typeof report).toBe('string');
  });

  it('a changed sentence is reported with both entries ready to paste, against the sentence it was', () => {
    const [first] = [...sentences.values()].filter((s) => s.blocks.has('how-we-work') && s.text.length > 60);
    const text = `${first!.text.slice(0, -1)}, as ever.`;
    const changed = new Map([...sentences].filter(([k]) => k !== first!.hash));
    changed.set(sentenceHash(text), { hash: sentenceHash(text), text, blocks: new Set(['how-we-work']) });
    // Against the sentences as they are now, not the committed file: one behind (a hint above, never a failure) is another change.
    const report = changesReport(changed, snapshotOf(sentences), '2026-01-02');
    expect(report).toContain(`{ on: '2026-01-02', wording: ['${first!.hash}', '${sentenceHash(text)}'] },`);
    expect(report).toContain(`{ on: '2026-01-02', meaning: '${sentenceHash(text)}', why: '' },`);
    expect(report).not.toContain('gone:');
    // Whole, not its two ends: which words changed is what the author reads it for.
    expect(report).toContain(`was "${first!.text.replace(/\s+/g, ' ')}"`);
    expect(report).not.toContain('Several sentences changed');
  });

  it('with several changed at once, the report says its pairs are guesses', () => {
    const two = [...sentences.values()].filter((s) => s.blocks.has('how-we-work') && s.text.length > 60).slice(0, 2);
    const changed = new Map([...sentences].filter(([k]) => !two.some((s) => s.hash === k)));
    for (const s of two) { const text = `${s.text.slice(0, -1)}, as ever.`; changed.set(sentenceHash(text), { hash: sentenceHash(text), text, blocks: new Set(['how-we-work']) }); }
    expect(changesReport(changed, snapshotOf(sentences))).toContain('may be the wrong one');
  });

  it('are read under every experiment the prompt builder reads', () => {
    const inputs = fs.readFileSync(path.join(ROOT, 'src/core/sessions/prompt-inputs.ts'), 'utf8');
    const key = inputs.slice(inputs.indexOf('export function promptInputsKey'));
    const ids = PROMPT_SWITCHES.map((s) => s.id);
    // Each switch in the key of the prompt's inputs, but the settings and the rollback, which are no experiments.
    const readers = [...key.slice(0, key.indexOf('].map')).matchAll(/\b(\w+(?:Now|ModesOn|ForEveryTask))\(\)/g)].map((m) => m[1]);
    const setters = [...inputs.matchAll(/set\w+\(experimentalEnabled\(flags, '(\w+)'\)\)/g)].map((m) => m[1]!);
    expect(readers).toHaveLength(ids.length);
    expect(ids.filter((id) => !setters.includes(id))).toEqual([]);
  });
});

/** Entries that name a sentence an earlier line names with a later day. */
function outOfOrder(list: readonly InstructionChange[]): string[] {
  const last = new Map<string, string>();
  return list.flatMap((c) => {
    const names = 'wording' in c ? c.wording.flatMap((side) => side.split('+')) : [c.meaning];
    const late = names.some((h) => (last.get(h) ?? '') > c.on);
    for (const h of names) if ((last.get(h) ?? '') < c.on) last.set(h, c.on);
    return late ? [JSON.stringify(c)] : [];
  });
}

describe('the entries of instruction-changes.ts', () => {
  const SIDE = /^[0-9a-f]{12}(\+[0-9a-f]{12})*$/;
  it('each names sentences on both sides, or a sentence and why', () => {
    for (const c of INSTRUCTION_CHANGES) {
      expect(c.on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if ('wording' in c) {
        expect(c.wording[0], JSON.stringify(c)).toMatch(SIDE);
        expect(c.wording[1], JSON.stringify(c)).toMatch(SIDE);
        expect(c.wording[0]).not.toBe(c.wording[1]);
      } else {
        expect(c.meaning, JSON.stringify(c)).toMatch(/^[0-9a-f]{12}$/);
        expect(c.why.trim(), `say why in one clause: ${JSON.stringify(c)}`).not.toBe('');
        expect(Buffer.byteLength(c.why), c.why).toBeLessThanOrEqual(WHY_MAX_BYTES);
      }
    }
  });
  it('of one same sentence are in order of time: a wording changed twice is applied as it happened', () => {
    expect(outOfOrder(INSTRUCTION_CHANGES)).toEqual([]);
  });
  it('of different sentences may stand in any order, so a merge that keeps both sides is right', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => x.repeat(12)) as [string, string, string, string];
    expect(outOfOrder([{ on: '2026-01-05', wording: [a, b] }, { on: '2026-01-02', wording: [c, d] }])).toEqual([]);
    expect(outOfOrder([{ on: '2026-01-05', wording: [b, c] }, { on: '2026-01-02', wording: [`${a}+${d}`, `${b}+${d}`] }])).toHaveLength(1);
    expect(outOfOrder([{ on: '2026-01-05', meaning: b, why: 'x' }, { on: '2026-01-02', wording: [a, b] }])).toHaveLength(1);
  });
});

describe('every part of the default instructions says where its text comes from', () => {
  const context = PROMPT_BLOCKS.filter((b) => b.part === 'context');
  const parts = [...new Set([...context.map((b) => b.id), ...BLOCK_KIND_IDS])];
  it('each block and each kind is named, and nothing else', () => {
    expect(Object.keys(INSTRUCTION_SOURCES).sort()).toEqual([...parts].sort());
    expect(Object.values(INSTRUCTION_SOURCES).filter((s) => !s.length)).toEqual([]);
  });
  it('what describes the task is state, and only that', () => {
    expect(parts.filter((id) => INSTRUCTION_SOURCES[id]!.includes('state')).sort()).toEqual(context.filter((b) => b.state).map((b) => b.id).sort());
  });
  it.each(parts.filter((id) => INSTRUCTION_SOURCES[id]?.includes('code')))('%s: its own sentences are read, so a mark can reach them', (id) => {
    expect([...sentences.values()].filter((s) => s.blocks.has(id)).length).toBeGreaterThan(0);
  });
});
