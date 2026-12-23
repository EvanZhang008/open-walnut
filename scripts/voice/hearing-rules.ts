/**
 * The numbers that decide what voice mode hears while it reads an answer aloud, and the record
 * of the silent self-test they were last tried with (scripts/voice/heard.json).
 *
 * On 2026-12-22 a change of these rules was to be accepted by asking the person to open a page
 * and talk at it for two minutes. Recordings and simulated rooms try the same thing with no
 * sound and nobody's time, so that is how a change of them is tried: README.md, "What voice
 * mode hears".
 */
import { readFileSync } from 'node:fs';

/** The modules (web/src/voice/<name>.ts) whose constants are the rules. */
export const HEARING_MODULES = ['voice-activity', 'answer-duck', 'echo-subtract', 'stop-word'] as const;
export type HearingModule = (typeof HEARING_MODULES)[number];

/**
 * How a run may be made. None of them plays a sound anyone hears, opens the person's own
 * microphone or takes their time:
 *  - simulated-room: made-up speech through rooms made of numbers (hear-check.ts);
 *  - recorded-sound-card: takes recorded earlier on a virtual sound card, run through the modules;
 *  - real-page-sound-card: the real page in a headless browser whose speaker and microphone are
 *    one virtual sound card.
 */
export const SILENT_WAYS = ['simulated-room', 'recorded-sound-card', 'real-page-sound-card'] as const;

export interface HeardRun {
  /** What was tried, in a few words ("a lone Stop. over the answer", "nobody talks"). */
  what: string;
  how: string;
  covers: string[];
  /** A person's voice sounded in each take. Without one the run is a control: nothing may be heard. */
  said: boolean;
  takes: number;
  /** Takes in which the voice was heard (a control: takes in which the answer was stopped). */
  heard: number;
  /** The day it ran and the commit it ran on. */
  date: string;
  commit: string;
}

export interface HeardRecord {
  rules: Record<string, Record<string, string>>;
  runs: HeardRun[];
  /** What the runs could not reach, in plain words: it is said, never left out. */
  notTested: string[];
}

const source = (module: string): string => readFileSync(new URL(`../../web/src/voice/${module}.ts`, import.meta.url), 'utf8');

/** Each module's top-level constants (UPPER_CASE names) with their values as written, comments and spacing left out. */
export function hearingRules(read: (module: HearingModule) => string = source): Record<string, Record<string, string>> {
  const rules: Record<string, Record<string, string>> = {};
  for (const module of HEARING_MODULES) {
    // Comments out first, whole lines and the ends of lines alike (a `//` with no space before it is part of a value).
    const code = read(module).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    const found: Record<string, string> = {};
    for (const m of code.matchAll(/^(?:export )?const ([A-Z][A-Z0-9_]*)(?::[^=\n]+)? = ([\s\S]*?);\s*$/gm)) {
      found[m[1]!] = m[2]!.replace(/\s+/g, ' ').trim();
    }
    rules[module] = found;
  }
  return rules;
}

/** The names of the constants that differ between two sets of rules, as `module.NAME`. */
export function changedRules(now: HeardRecord['rules'], kept: HeardRecord['rules']): string[] {
  const names = new Set<string>();
  for (const module of new Set([...Object.keys(now), ...Object.keys(kept)])) {
    for (const name of new Set([...Object.keys(now[module] ?? {}), ...Object.keys(kept[module] ?? {})])) {
      if (now[module]?.[name] !== kept[module]?.[name]) names.add(`${module}.${name}`);
    }
  }
  return [...names].sort();
}

/** Why a set of runs is no self-test of the rules; empty when it is one. */
export function notASelfTest(runs: HeardRun[], notTested: unknown): string[] {
  const wrong: string[] = [];
  if (!Array.isArray(notTested) || notTested.some((line) => typeof line !== 'string' || line.trim() === '')) {
    wrong.push('notTested must list, in words, what the runs could not reach (an empty list when nothing)');
  }
  for (const run of runs) {
    const name = `"${run.what}"`;
    if (!(SILENT_WAYS as readonly string[]).includes(run.how)) {
      wrong.push(`${name} was made by "${run.how}": only ${SILENT_WAYS.join(', ')} count. A run never uses the person's microphone, speaker or time`);
    }
    if (!(run.takes >= 3)) wrong.push(`${name} has ${run.takes} takes: at least 3`);
    if (!(run.heard >= 0 && run.heard <= run.takes)) wrong.push(`${name} heard ${run.heard} of ${run.takes} takes`);
    if (!run.said && run.heard > 0) wrong.push(`${name} is a control (nobody's voice in it) and the answer was stopped in ${run.heard} of ${run.takes} takes`);
    if (run.said && run.heard === 0) wrong.push(`${name} heard the voice in none of ${run.takes} takes: that is a finding to write in notTested, not a test of the rules`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(run.date ?? '') || !/^[0-9a-f]{7,40}$/.test(run.commit ?? '')) wrong.push(`${name} needs the day it ran and the commit it ran on`);
    for (const module of run.covers ?? []) {
      if (!(HEARING_MODULES as readonly string[]).includes(module)) wrong.push(`${name} covers "${module}", which is none of ${HEARING_MODULES.join(', ')}`);
    }
  }
  for (const module of HEARING_MODULES) {
    const of = runs.filter((run) => run.covers?.includes(module));
    if (!of.some((run) => run.said)) wrong.push(`${module}: no run in which a voice sounded`);
    if (!of.some((run) => !run.said)) wrong.push(`${module}: no control (a run with nobody's voice, where nothing may be heard)`);
  }
  return wrong;
}
