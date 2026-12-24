/**
 * heldAndDue (sessions/instruction-held.ts) keeps its answer per parsed prompt, parsed current
 * instructions and the record fields heldNoted reads. A field it misses leaves a session's notice
 * stale: after takeSeedBack moves a row from a host's judgement to the leader's (session-tracker.ts),
 * the leader's copy of what was told stops counting, and a memo that ignored `judge` kept counting it
 * (review of 2026-12-05).
 *
 * - the class, from the source: every field the told-record readers look at is in HELD_FIELDS;
 * - the behaviour: moving each field alone, on one prompt and one set of instructions, gives the new
 *   answer, never the remembered one.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { hash, parseInstructions } from '../../../src/core/sessions/instruction-diff.js';
import { HELD_FIELDS, heldAndDue, type NoticeRecord } from '../../../src/core/sessions/instruction-held.js';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** The record fields read between `from` and the end of the function body that starts at it. */
function fieldsRead(rel: string, from: string): string[] {
  const src = read(rel);
  const at = src.indexOf(from);
  expect(at, `${from} in ${rel}`).toBeGreaterThanOrEqual(0);
  const body = src.slice(at, src.indexOf('\n}', at));
  return [...new Set([...body.matchAll(/\b(?:row|record)\.(\w+)/g)].map((m) => m[1]!))];
}

describe('HELD_FIELDS names every record field the told-record readers read', () => {
  const readers = [
    fieldsRead('src/core/sessions/told-copies.ts', 'const copiesCount'),
    fieldsRead('src/core/sessions/told-copies.ts', 'export function instructionsToldCopies'),
    fieldsRead('src/core/sessions/hook-statement.ts', 'export function hookStatementVoid'),
    fieldsRead('src/core/sessions/instruction-held.ts', 'export function sameBase'),
  ].flat();
  it('finds the reads', () => {
    expect(readers).toEqual(expect.arrayContaining(['judge', 'taskRoutingNoted', 'taskRoutingNotedByLeader', 'lastCompactAt', 'lastCompactUuid']));
  });
  it.each([...new Set(readers)])('%s', (field) => {
    // The prompt is the memo's other key (the parse of it), so its text is no field here.
    if (field === 'appliedAppendSystemPrompt') return;
    expect(HELD_FIELDS as readonly string[], `${field} is read to tell what a session holds and is not in HELD_FIELDS`).toContain(field);
  });
});

const RULE = 'A rule the session may or may not have been told, worded the way real ones are.';
const SHARED = 'A rule the spawn prompt already has, in its own words.';
const WALNUT = 'You are Walnut, the personal AI.';
const current = parseInstructions(`${WALNUT}\n\n${SHARED}\n\n${RULE}\n`);
const promptText = `${WALNUT}\n\n${SHARED}\n`;
const prompt = parseInstructions(promptText);
const base: NoticeRecord = { appliedAppendSystemPrompt: promptText } as NoticeRecord;
const told = (extra: Record<string, unknown> = {}) => ({
  version: 'v1', promptHash: hash(promptText), lines: [hash(RULE)], blocks: {}, toldAt: '2026-12-05T01:00:00.000Z', ...extra,
}) as never;
const due = (r: NoticeRecord) => (heldAndDue(r, current, prompt, false, undefined).found?.plain ?? []).map((c) => c.line);

describe('each field moved alone gives the new answer on the same prompt', () => {
  it('nothing told: the rule is due', () => {
    expect(due(base)).toEqual([RULE]);
  });

  it('taskRoutingNoted', () => {
    expect(due({ ...base })).toEqual([RULE]);
    expect(due({ ...base, taskRoutingNoted: told() })).toEqual([]);
  });

  it('judge: the leader\'s copy counts only while a host judges the row, in both directions', () => {
    const leaders = { ...base, taskRoutingNotedByLeader: told() };
    expect(due(leaders)).toEqual([RULE]);
    expect(due({ ...leaders, judge: 'host' })).toEqual([]);
    expect(due(leaders)).toEqual([RULE]);
    // The reverse: counted first, then the row is the leader's own again.
    const hosted = { ...base, taskRoutingNotedByLeader: told(), judge: 'host' as const };
    expect(due(hosted)).toEqual([]);
    expect(due({ ...hosted, judge: undefined })).toEqual([RULE]);
  });

  it('taskRoutingNotedByLeader', () => {
    const hosted = { ...base, judge: 'host' as const };
    expect(due(hosted)).toEqual([RULE]);
    expect(due({ ...hosted, taskRoutingNotedByLeader: told() })).toEqual([]);
  });

  it('lastCompactUuid: what was told on another boundary is not held', () => {
    const noted = told({ compactUuid: 'c1' });
    expect(due({ ...base, taskRoutingNoted: noted, lastCompactUuid: 'c1' })).toEqual([]);
    expect(due({ ...base, taskRoutingNoted: noted, lastCompactUuid: 'c2' })).toEqual([RULE]);
    expect(due({ ...base, taskRoutingNoted: noted, lastCompactUuid: 'c1' })).toEqual([]);
  });

  it('toldOnHash: where the launch prompt stands in for the row\'s, a told record names the row\'s', () => {
    const noted = told({ promptHash: hash('the prompt of the row') });
    expect(due({ ...base, taskRoutingNoted: noted })).toEqual([RULE]);
    expect(due({ ...base, taskRoutingNoted: noted, toldOnHash: hash('the prompt of the row') })).toEqual([]);
    expect(due({ ...base, taskRoutingNoted: noted })).toEqual([RULE]);
  });

  it('lastCompactAt: a hook statement counts only near the boundary it answered', () => {
    const noted = told({ byHookAt: '2026-12-05T01:00:00.000Z' });
    expect(due({ ...base, taskRoutingNoted: noted })).toEqual([RULE]);
    expect(due({ ...base, taskRoutingNoted: noted, lastCompactAt: '2026-12-05T01:00:01.000Z' })).toEqual([]);
    expect(due({ ...base, taskRoutingNoted: noted, lastCompactAt: '2026-12-04T01:00:00.000Z' })).toEqual([RULE]);
  });
});
