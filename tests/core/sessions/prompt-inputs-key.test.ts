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
import { defaultInstructions, type InstructionTask } from '../../../src/core/sessions/session-context.js';
import { promptInputsKey, refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js';
import type { Config } from '../../../src/core/types.js';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string): string => fsSync.readFileSync(path.join(ROOT, rel), 'utf8');

/** The key function's own text: what it reads. */
const keyBody = (): string => {
  const src = read('src/core/sessions/prompt-inputs.ts');
  return src.slice(src.indexOf('export function promptInputsKey'));
};

/** Every sync reader of module state session-context.ts calls beside the task row. */
function readers(): string[] {
  const src = read('src/core/sessions/session-context.ts');
  const names = new Set<string>();
  for (const m of src.matchAll(/^import \{([^}]+)\} from '\.\.\/org\/[\w-]+\.js'/gm)) {
    for (const raw of m[1]!.split(',')) {
      const name = raw.trim().split(/\s+as\s+/)[0]!.replace(/^type\s+/, '');
      if (/^[a-z]\w*Now$/.test(name) && new RegExp(`\\b${name}\\(\\)`).test(src)) names.add(name);
    }
  }
  for (const m of src.matchAll(/\b(current[A-Z]\w+|promptRollback|ownReadbackEnabled)\(/g)) names.add(m[1]!);
  return [...names];
}

describe('promptInputsKey reads what the prompt builder reads', () => {
  const body = keyBody();
  it('finds the readers', () => {
    expect(readers()).toEqual(expect.arrayContaining(['threadsKeptNow', 'settleNow', 'currentReplyLanguage', 'currentUserProfile', 'promptRollback']));
  });
  it.each(readers())('%s', (name) => {
    // A new reader in the prompt builder: read it in promptInputsKey (the key of every kept prompt).
    expect(body, `${name} is read by session-context.ts and not by promptInputsKey`).toMatch(new RegExp(`\\b${name}\\(`));
  });
  it('covers the switches the prompt reads through keepsThreads and threadsOnlyFor', () => {
    expect(body).toContain('threadsForEveryTask()');
    expect(body).toContain('threadsModesOn()');
  });
});

const SAMPLE: InstructionTask[] = [
  { id: 'w1', project: 'Garden' },
  { id: 'w2', project: 'Garden', threads_on: true },
  { id: 'w3', project: 'Garden', threads_on: true, threads_only: true },
  { id: 'l1', project: 'Garden', org_role: 'lead' },
  { id: 'm1', project: 'Inbox', org_role: 'main' },
  { id: 'a1', project: 'Ask Gardener', walnut_agent: true },
];

describe('one key never stands for two different default instructions', () => {
  const EXPERIMENTS = [
    'task_threads', 'threads_modes', 'threads_kept_by_walnut', 'threads_reply_tag', 'threads_reply_is_card', 'threads_each_question',
    'threads_one_matter', 'ask_threads', 'threads_close_settled', 'brief_off', 'threads_layers', 'real_use_watch',
  ];
  const states: Array<{ name: string; set: () => Promise<void> }> = [
    { name: 'the base', set: async () => {} },
    ...EXPERIMENTS.map((id) => ({ name: id, set: async () => { await updateConfig({ experimental: { [id]: true } } as Partial<Config>); } })),
    // Together: a switch read through another (threads_reply_is_card reads the reply tag and one matter).
    { name: 'threads and the reply card', set: async () => { await updateConfig({ experimental: { task_threads: true, threads_reply_tag: true, threads_reply_is_card: true } } as Partial<Config>); } },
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
