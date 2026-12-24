/**
 * promptInputsKey (sessions/prompt-inputs.ts) names every input of the default instructions that is
 * not on the task row. The notice diff keeps the parsed instructions of a task row while that key
 * and the row stand (sessions/current-instructions.ts), so a prompt input the key misses would
 * leave a notice stale for as long as the row lives.
 *
 * - the class, from the source: every reader session-context.ts calls beside the task is read in the
 *   key, so a NEW reader fails here until it is;
 * - the behaviour: over a set of states of those inputs, one key never stands for two different
 *   default instructions of a sample task.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-prompt-inputs-key'));
import { WALNUT_HOME, USER_FILE } from '../../../src/constants.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { INSTRUCTION_TASK_FIELDS, defaultInstructions, type InstructionTask } from '../../../src/core/sessions/session-context.js';
import { promptInputsKey, refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js';
import type { Config } from '../../../src/core/types.js';

const ROOT = path.resolve(__dirname, '../../..');
const fs0 = (file: string): string => fsSync.readFileSync(file, 'utf8');
const read = (rel: string): string => fsSync.readFileSync(path.join(ROOT, rel), 'utf8');

/** The key function's own text: what it reads. */
const keyBody = (): string => {
  const src = read('src/core/sessions/prompt-inputs.ts');
  return src.slice(src.indexOf('export function promptInputsKey'));
};

/** The relative imports of a source file: each imported name with the module it comes from. */
function importsOf(src: string): Array<{ name: string; from: string }> {
  const out: Array<{ name: string; from: string }> = [];
  for (const m of src.matchAll(/^import (?:type )?\{([^}]+)\} from '(\.[^']+)'/gm)) {
    for (const raw of m[1]!.split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop()!.trim();
      if (name && !name.startsWith('type ')) out.push({ name, from: m[2]! });
    }
  }
  return out;
}

/** Imported functions that are no input of the prompt: they refresh the inputs, they do not read one. */
const NOT_READERS = new Set(['refreshPromptInputs']);

/**
 * Every sync reader of module state session-context.ts calls beside the task row: any imported function
 * it calls with no arguments (a function of nothing but module state), whatever its name or module.
 */
function readers(): string[] {
  const src = read('src/core/sessions/session-context.ts');
  return importsOf(src).filter((i) => !NOT_READERS.has(i.name) && new RegExp(`\\b${i.name}\\(\\)`).test(src)).map((i) => i.name);
}

/** Modules the prompt builder imports that keep state they never read through a no-argument call, and why that is no input. */
const STATE_NOT_AN_INPUT: Record<string, string> = {
  '../../lib/turn-end-marker.js': 'a constant set of tool names',
  '../org/thread-done-kind.js': 'withDoneKinds takes its switch as an argument (settleNow, which the key reads)',
  './instruction-diff.js': 'constant word lists of the parser',
  './prompt-inputs.js': 'the key itself',
  '../../logging/index.js': 'the logger: it writes lines, never words of a prompt',
};

describe('promptInputsKey reads what the prompt builder reads', () => {
  const body = keyBody();
  it('finds the readers', () => {
    expect(readers()).toEqual(expect.arrayContaining(['threadsKeptNow', 'settleNow', 'currentReplyLanguage', 'currentUserProfile', 'promptRollback']));
  });
  it.each(readers())('%s', (name) => {
    // A new reader in the prompt builder: read it in promptInputsKey (the key of every kept prompt).
    expect(body, `${name} is read by session-context.ts and not by promptInputsKey`).toMatch(new RegExp(`\\b${name}\\(`));
  });
  it('every module the prompt builder imports that keeps state is read by the key, or is no input', () => {
    const dir = path.join(ROOT, 'src/core/sessions');
    const keyImports = importsOf(read('src/core/sessions/prompt-inputs.ts')).map((i) => i.from);
    const stateful = [...new Set(importsOf(read('src/core/sessions/session-context.ts')).map((i) => i.from))].filter((from) => {
      const file = path.join(dir, from.replace(/\.js$/, '.ts'));
      return fsSync.existsSync(file) && /^(?:let|var) |^const \w+ = (?:new (?:Map|Set|WeakMap)|experimentCache)/m.test(fs0(file));
    });
    expect(stateful.length).toBeGreaterThan(8);
    for (const from of stateful) {
      if (STATE_NOT_AN_INPUT[from]) continue;
      // A new module with state in the prompt builder: read it in promptInputsKey (and import it there), or say why it is no input.
      expect(keyImports, `${from} keeps state and promptInputsKey does not read it`).toContain(from);
    }
  });
  it('covers the switches the prompt reads through keepsThreads and threadsOnlyFor', () => {
    expect(body).toContain('threadsOnNow()');
    expect(body).toContain('threadsForEveryTask()');
    expect(body).toContain('threadsModesOn()');
  });
});

describe('INSTRUCTION_TASK_FIELDS names every field of InstructionTask', () => {
  it('the list and the type agree', () => {
    const src = read('src/core/sessions/session-context.ts');
    const type = src.slice(src.indexOf('export type InstructionTask = {'), src.indexOf('\n}', src.indexOf('export type InstructionTask = {')));
    const declared = [...type.matchAll(/(?:^|[;{]\s*)(\w+)\??:/gm)].map((m) => m[1]!).filter((n) => n !== 'text' && n !== 'at' && n !== 'by' && n !== 'by_name' && n !== 'for_user' && n !== 'wording');
    expect([...INSTRUCTION_TASK_FIELDS].sort()).toEqual([...new Set(declared)].sort());
  });
});

const SAMPLE: InstructionTask[] = [
  { id: 'w1', project: 'Garden' },
  { id: 'w2', project: 'Garden', threads_on: true },
  { id: 'w3', project: 'Garden', threads_on: true, threads_only: true },
  { id: 'p1', project: 'Garden', pure_leader: true },
  { id: 'l1', project: 'Garden', org_role: 'lead' },
  { id: 'm1', project: 'Inbox', org_role: 'main' },
  { id: 'a1', project: 'Ask Gardener', walnut_agent: true },
];

describe('one key never stands for two different default instructions', () => {
  const EXPERIMENTS = [
    'task_threads', 'threads_modes', 'threads_kept_by_walnut', 'threads_reply_tag', 'threads_reply_is_card',
    'threads_one_matter', 'ask_threads', 'threads_close_settled', 'brief_off', 'threads_layers', 'real_use_watch', 'pure_leader',
  ];
  const states: Array<{ name: string; set: () => Promise<void> }> = [
    { name: 'the base', set: async () => {} },
    ...EXPERIMENTS.map((id) => ({ name: id, set: async () => { await updateConfig({ experimental: { [id]: true } } as Partial<Config>); } })),
    // Together: a switch read through another (threads_reply_is_card reads the reply tag and one matter).
    { name: 'threads and the reply card', set: async () => { await updateConfig({ experimental: { task_threads: true, threads_reply_tag: true, threads_reply_is_card: true } } as Partial<Config>); } },
    // The line's word on its reply: its sentence needs the card rules of one matter, the reply as the card and numbered requests.
    { name: 'the reply card, one matter, requests', set: async () => { await updateConfig({ experimental: { task_threads: true, threads_reply_tag: true, threads_reply_is_card: true, threads_one_matter: true, threads_requests: true } } as Partial<Config>); } },
    // The card read: the card rules leave out what it catches (thread-rules.ts withCardRead).
    { name: 'the reply card, one matter, the card read', set: async () => { await updateConfig({ experimental: { task_threads: true, threads_reply_tag: true, threads_reply_is_card: true, threads_one_matter: true, threads_card_full: true } } as Partial<Config>); } },
    { name: 'the same with the line\'s word on its reply', set: async () => { await updateConfig({ experimental: { task_threads: true, threads_reply_tag: true, threads_reply_is_card: true, threads_one_matter: true, threads_requests: true, threads_reply_said: true } } as Partial<Config>); } },
    { name: 'the same with his repeated questions grouped', set: async () => { await updateConfig({ experimental: { task_threads: true, threads_reply_tag: true, threads_reply_is_card: true, threads_one_matter: true, threads_requests: true, threads_reply_said: true, threads_request_response: true } } as Partial<Config>); } },
    { name: 'a reply language', set: async () => { await updateConfig({ session: { reply_language: 'Dutch' } } as Partial<Config>); } },
    { name: 'another reply language', set: async () => { await updateConfig({ session: { reply_language: 'Polish' } } as Partial<Config>); } },
    { name: 'an outward language', set: async () => { await updateConfig({ session: { outward_language: { language: 'Japanese' } } } as Partial<Config>); } },
    { name: 'a profile', set: async () => { await fs.writeFile(USER_FILE, '# USER.md\n\n- I like tea.\n'); } },
    { name: 'an edited profile', set: async () => { await fs.writeFile(USER_FILE, '# USER.md\n\n- I like coffee.\n'); } },
  ];

  beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

  it('over the switches, the languages and the profile', async () => {
    const seen = new Map<string, string>();
    const texts: string[] = [];
    for (const state of states) {
      // Each state alone from the base: a fresh config and profile.
      await fs.rm(WALNUT_HOME, { recursive: true, force: true });
      await fs.mkdir(path.dirname(USER_FILE), { recursive: true });
      await state.set();
      await refreshPromptInputs();
      const key = promptInputsKey();
      const text = JSON.stringify(SAMPLE.map((t) => defaultInstructions(t)));
      expect(seen.get(key) ?? text, `state "${state.name}" shares a key with another and builds other instructions`).toBe(text);
      seen.set(key, text);
      texts.push(text);
    }
    // The states differ in what they build, so the test bites.
    expect(new Set(texts).size).toBeGreaterThan(8);
    expect(seen.size).toBeGreaterThanOrEqual(new Set(texts).size);
  });
});
