/**
 * The code that decides what voice mode hears while it reads an answer aloud, and the record
 * of the silent self-test it was last tried with (scripts/voice/heard.json).
 *
 * On 2026-12-22 a change of these rules was to be accepted by asking the person to open a page
 * and talk at it for two minutes. Recordings and simulated rooms try the same thing with no
 * sound and nobody's time, so that is how a change of them is tried: README.md, "What voice
 * mode hears".
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/** The parts of hearing a run covers, and the files (web/src/voice/<name>.ts) each is made of. */
export const HEARING_FILES = {
  'voice-activity': ['voice-activity'],
  'answer-duck': ['answer-duck'],
  'echo-subtract': ['echo-subtract', 'echo-delay', 'echo-before'],
  'stop-word': ['stop-word', 'stop-word-reader', 'stop-word-listener', 'stop-word.worker', 'stop-word.worklet'],
} as const;
export type HearingModule = keyof typeof HEARING_FILES;
export const HEARING_MODULES = Object.keys(HEARING_FILES) as HearingModule[];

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

const source = (file: string): string => readFileSync(new URL(`../../web/src/voice/${file}.ts`, import.meta.url), 'utf8');

/** The tokens of a piece of code, in order: no comment, no spacing, no comma before a closing bracket. */
function tokens(node: ts.Node, file: ts.SourceFile, out: string[] = []): string[] {
  const children = node.getChildren(file);
  if (children.length === 0) {
    const text = node.getText(file);
    if (text === '') return out;
    if (/^[\])}]$/.test(text) && out.at(-1) === ',') out.pop();
    out.push(text);
    return out;
  }
  for (const child of children) if (!ts.isJSDoc(child)) tokens(child, file, out);
  return out;
}

/** What a top-level statement declares: a function's, class's or enum's name, a `const`'s names. */
function declared(statement: ts.Statement): string | null {
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.map((d) => d.name.getText()).join('+');
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) return statement.name?.text ?? null;
  return null;
}

/**
 * Each part's code as it runs: every top-level statement of its files under the name it
 * declares, as a short hash of its tokens. A comment, spacing, a line wrapped another way or a
 * declaration moved up or down the file change nothing; a number, a condition, a new or removed
 * statement do. Imports and types are left out: they decide nothing that is heard.
 */
export function hearingRules(read: (file: string) => string = source): Record<string, Record<string, string>> {
  const rules: Record<string, Record<string, string>> = {};
  for (const module of HEARING_MODULES) {
    const found: Record<string, string> = {};
    for (const name of HEARING_FILES[module]) {
      const file = ts.createSourceFile(`${name}.ts`, read(name), ts.ScriptTarget.Latest, true);
      for (const statement of file.statements) {
        if (ts.isImportDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) continue;
        const hash = createHash('sha256').update(tokens(statement, file).join(' ')).digest('hex').slice(0, 12);
        let key = `${name === module ? '' : `${name}:`}${declared(statement) ?? `statement ${hash}`}`;
        // Two statements of one name (overloads): each counts.
        while (found[key] !== undefined) key += "'";
        found[key] = hash;
      }
    }
    rules[module] = found;
  }
  return rules;
}

/** The declarations that differ between two sets of rules, as `module.NAME`. */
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
