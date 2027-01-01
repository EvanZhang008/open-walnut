/**
 * Where a new task in a project that syncs to an outside service starts: always as a local task
 * first, which is then evaluated. If that hits an error, the user is always warned (2026-11-01).
 *
 * Every new task bound for an outside service is born LOCAL (`source: 'local'`, so nothing and
 * no older Walnut pushes it) with a `sync_hold` saying why and where it would go:
 *
 *   - its text matches one of the provider's hard rules: `private` (by words), final;
 *   - the creator chose Local: `chosen` (by user), final;
 *   - else, with the provider's AI rule on: `checking`, and sync-gate.ts asks the small model;
 *     only a task that passes gets its project's source and is pushed;
 *   - with the AI rule off (the user turned it off, or a test server with no model): the
 *     project's source at once, after the hard rules found nothing;
 *   - a provider whose check is off (provider-rules.ts): the project's source at once.
 *
 * A task whose maker said it is private (task_create `local: true`, AddTaskInput `private_asked`), or
 * whose parent is kept local, carries its hold in a project that syncs nowhere too (`target: 'local'`):
 * the mark is what every privacy rule reads (hosts' copies, a move to a new host). A task merely made
 * there, a launch's default Local included, says nothing about privacy and gets none.
 *
 * Pure: the caller (addTask, the cloud outbox's create) writes what this decides.
 */
import type { SyncHold, TaskSource } from '../types.js';
import type { SyncRules } from './provider-rules.js';
import { matchPrivateWords } from './private-words.js';

export interface BirthText {
  title: string;
  description?: string;
  note?: string;
}

export interface BirthDecision {
  source: TaskSource;
  hold?: SyncHold;
}

/** The hard rule (a words entry) a task's text matches, or null. */
export function privateWordIn(words: readonly string[] | undefined, text: BirthText): string | null {
  return matchPrivateWords(words, [text.title, text.description, text.note]);
}

/** The line a task kept local by the user's words shows. */
export function wordsReason(entry: string): string {
  return `It matches the hard rule "${entry}"`;
}

/** The hold of a task made while this computer was away of which nobody can say whether it was to stay local: only a person sends it. */
export function notSaidHold(target: TaskSource, at: string): SyncHold {
  return { target, state: 'unjudged', asked: 'unknown', reason: 'Made while this computer was away, and whether it was to stay local was not kept', at };
}

/**
 * The source and hold of a task about to be created with `target` as its project's outside
 * service ('local': it syncs nowhere). `explicitLocal`: the creator asked for Local. `privateAsked`: it
 * said the task is private, or its parent is kept local, which holds in every project. `canJudge`: the model check may run
 * (config on, and a model to ask).
 */
export function decideBirth(
  target: TaskSource,
  text: BirthText,
  /** The target provider's rules (provider-rules.ts): `check` off sends the task at once. */
  rules: Pick<SyncRules, 'check' | 'words'>,
  opts: { explicitLocal?: boolean; privateAsked?: boolean; canJudge: boolean; now?: string },
): BirthDecision {
  const at = opts.now ?? new Date().toISOString();
  const outside = !!target && target !== 'local';
  if (opts.privateAsked || (outside && opts.explicitLocal)) {
    return { source: 'local', hold: { target: outside ? target : 'local', state: 'chosen', by: 'user', ...(opts.privateAsked ? {} : { at_birth: true as const }), reason: 'Kept local when it was created', at } };
  }
  if (!outside) return { source: 'local' };
  // A provider whose check is off: nothing to keep from it but what the user chose.
  if (!rules.check) return { source: target };
  const entry = privateWordIn(rules.words, text);
  if (entry) return { source: 'local', hold: { target, state: 'private', by: 'words', reason: wordsReason(entry), at } };
  if (opts.canJudge) return { source: 'local', hold: { target, state: 'checking', reason: 'Walnut is checking whether it is private', at } };
  return { source: target };
}

