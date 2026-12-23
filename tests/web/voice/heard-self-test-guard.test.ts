/**
 * A change of what voice mode hears while it reads an answer aloud ships only with a silent
 * self-test of it on record (scripts/voice/heard.json).
 *
 * On 2026-12-22 a change of the talk-over rules was to be accepted by asking the person to open
 * a page and talk at it for two minutes. Recordings and simulated rooms try the same with no
 * sound and nobody's time. The class this guards: a rule of hearing changed (a threshold, a
 * time, a filter step, a stop phrase, a new rule) with no run made a silent way on record.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { changedRules, HEARING_MODULES, hearingRules, notASelfTest, type HeardRecord, type HeardRun } from '../../../scripts/voice/hearing-rules.js';

const kept = JSON.parse(readFileSync(new URL('../../../scripts/voice/heard.json', import.meta.url), 'utf8')) as HeardRecord;
const TRY = 'what voice mode hears changed: try it again a silent way and keep the runs (scripts/voice/README.md, "What voice mode hears"); never edit heard.json by hand, never ask the person to talk at it';

describe('what voice mode hears is what was tried, silently', () => {
  it('the rules are those of the kept self-test', () => {
    expect(changedRules(hearingRules(), kept.rules), TRY).toEqual([]);
  });

  it('the kept runs are a self-test: silent ways only, a voice and a control for every module, no control stopped', () => {
    expect(notASelfTest(kept.runs, kept.notTested)).toEqual([]);
  });

  it('a changed number, phrase or new rule asks for a new self-test; a comment or a moved line does not', () => {
    const real = hearingRules();
    const withChange = (module: (typeof HEARING_MODULES)[number], from: RegExp, to: string) => hearingRules((m) => {
      const code = readFileSync(new URL(`../../../web/src/voice/${m}.ts`, import.meta.url), 'utf8');
      if (m !== module) return code;
      expect(code).toMatch(from);
      return code.replace(from, to);
    });
    expect(changedRules(withChange('echo-subtract', /^const MU = .*/m, 'const MU = 0.3;'), real)).toEqual(['echo-subtract.MU']);
    expect(changedRules(withChange('voice-activity', /minSpeechRms: 0\.035/, 'minSpeechRms: 0.03'), real)).toContain('voice-activity.BARGE_IN_OPTIONS');
    expect(changedRules(withChange('stop-word', /'stop', /, "'stop', 'halt', "), real)).toEqual(['stop-word.STOP_PHRASES']);
    expect(changedRules(withChange('stop-word', /^const MIN_BLOCKS = .*/m, 'const MIN_BLOCKS = 3;\nconst NEW_RULE = 2;'), real)).toEqual(['stop-word.NEW_RULE']);
    expect(changedRules(withChange('answer-duck', /^export const DUCK_UP_S = .*/m, ''), real)).toEqual(['answer-duck.DUCK_UP_S']);
    expect(changedRules(withChange('stop-word', /^const MIN_BLOCKS = 3;/m, '/** Other words. */\nconst MIN_BLOCKS =   3; // three'), real)).toEqual([]);
    expect(changedRules(withChange('echo-subtract', /^const MU = (.*);$/m, '\n\nconst MU = $1;'), real)).toEqual([]);
  });

  it('runs that are no self-test are refused: the person asked to talk, no control, a control that stopped, too few takes, nothing said of what was not reached', () => {
    const base = { how: 'simulated-room', covers: [...HEARING_MODULES], takes: 6, date: '2026-12-23', commit: 'abcdef1' };
    const voice: HeardRun = { ...base, what: 'a word over the answer', said: true, heard: 5 };
    const control: HeardRun = { ...base, what: 'nobody talks', said: false, heard: 0 };
    expect(notASelfTest([voice, control], [])).toEqual([]);
    expect(notASelfTest([voice, control], ['a real room'])).toEqual([]);
    const refused = (runs: HeardRun[], notTested: unknown = []) => notASelfTest(runs, notTested).join('\n');
    expect(refused([{ ...voice, how: 'the person talked at a test page' }, control])).toMatch(/never uses the person's microphone, speaker or time/);
    expect(refused([voice])).toMatch(/no control/);
    expect(refused([control])).toMatch(/no run in which a voice sounded/);
    expect(refused([voice, { ...control, heard: 1 }])).toMatch(/the answer was stopped in 1 of 6 takes/);
    expect(refused([{ ...voice, takes: 2, heard: 2 }, control])).toMatch(/at least 3/);
    expect(refused([{ ...voice, heard: 0 }, control])).toMatch(/none of 6 takes/);
    expect(refused([{ ...voice, covers: ['stop-word'] }, control])).toMatch(/voice-activity: no run in which a voice sounded/);
    expect(refused([voice, control], null)).toMatch(/notTested must list/);
    expect(refused([voice, control], ['', 'a real room'])).toMatch(/notTested must list/);
    expect(refused([{ ...voice, commit: '' }, control])).toMatch(/the commit it ran on/);
    expect(refused([])).toMatch(/no run in which a voice sounded/);
  });
});
