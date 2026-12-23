/**
 * A change of what voice mode hears while it reads an answer aloud ships only with a silent
 * self-test of it on record (scripts/voice/heard.json).
 *
 * On 2026-12-22 a change of the talk-over rules was to be accepted by asking the person to open
 * a page and talk at it for two minutes. Recordings and simulated rooms try the same with no
 * sound and nobody's time. The class this guards: the code of hearing changed (a threshold, a
 * time, a filter step, a stop phrase, a condition, a statement) with no run made a silent way on
 * record. A comment, the layout or a declaration moved within its file is no change.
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

  it('a changed number, phrase, condition or statement asks for a new self-test; a comment, the layout or a moved declaration does not', () => {
    const real = hearingRules();
    const withChange = (file: string, from: RegExp, to: string | ((found: string) => string)) => hearingRules((f) => {
      const code = readFileSync(new URL(`../../../web/src/voice/${f}.ts`, import.meta.url), 'utf8');
      if (f !== file) return code;
      expect(code).toMatch(from);
      return typeof to === 'string' ? code.replace(from, to) : code.replace(from, '') + to(from.exec(code)![0]);
    });
    // Numbers, phrases, rules that come or go.
    expect(changedRules(withChange('echo-subtract', /^const MU = .*/m, 'const MU = 0.3;'), real)).toEqual(['echo-subtract.MU']);
    expect(changedRules(withChange('voice-activity', /minSpeechRms: 0\.035/, 'minSpeechRms: 0.03'), real)).toContain('voice-activity.BARGE_IN_OPTIONS');
    expect(changedRules(withChange('stop-word', /'stop', /, "'stop', 'halt', "), real)).toEqual(['stop-word.STOP_PHRASES']);
    expect(changedRules(withChange('stop-word', /^const MIN_BLOCKS = .*/m, 'const MIN_BLOCKS = 3;\nconst NEW_RULE = 2;'), real)).toEqual(['stop-word.NEW_RULE']);
    expect(changedRules(withChange('answer-duck', /^export const DUCK_UP_S = .*/m, ''), real)).toEqual(['answer-duck.DUCK_UP_S']);
    // The logic with every number as it was.
    expect(changedRules(withChange('echo-subtract', /this\.power > taps \* SILENT_POWER/, 'this.power >= taps * SILENT_POWER'), real)).toEqual(['echo-subtract.EchoSubtractor']);
    expect(changedRules(withChange('stop-word', /count < MIN_BLOCKS \|\| count > MAX_BLOCKS/, 'count < MIN_BLOCKS && count > MAX_BLOCKS'), real)).toEqual(['stop-word.ShortSoundFinder']);
    expect(changedRules(withChange('voice-activity', /^export class VoiceActivity \{/m, 'export class VoiceActivity {\n  private extra = 0;'), real)).toEqual(['voice-activity.VoiceActivity']);
    expect(changedRules(withChange('stop-word-listener', /listening\.onStop\(\);/, ''), real)).toEqual([expect.stringMatching(/^stop-word\.stop-word-listener:/)]);
    expect(changedRules(withChange('stop-word.worklet', /$/, '\nconsole.log(1);'), real)).toEqual([expect.stringMatching(/^stop-word\.stop-word\.worklet:statement /)]);
    // What changes nothing that is heard.
    expect(changedRules(withChange('stop-word', /^const MIN_BLOCKS = 3;/m, '/** Other words. */\nconst MIN_BLOCKS =   3; // three'), real)).toEqual([]);
    expect(changedRules(withChange('echo-subtract', /const e = m - y;/, 'const e = m -\n          y; // what is left'), real)).toEqual([]);
    expect(changedRules(withChange('stop-word', /\{ under: 3, keepMs: 60 \}\];/, '{ under: 3, keepMs: 60 },\n];'), real)).toEqual([]);
    expect(changedRules(withChange('echo-subtract', /^const MU = .*\n/m, (line) => `\n${line}`), real)).toEqual([]);
    expect(changedRules(withChange('stop-word', /^import (.*)\n/m, 'import $1\nimport type { Unused } from \'./unused\';\ninterface Other { n: number }\n'), real)).toEqual([]);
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
