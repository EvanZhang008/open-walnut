/**
 * The prompt of each Organize action (experiment threads_organize): the default is code, in the
 * action's own file; his own version is kept in the config (`org.organize_prompts.<action>`), the way
 * a message hint keeps its override (core/hints/hint-registry.ts effectiveHints, routes/hints-v1.ts).
 *
 *   effectivePrompt(id)   what a run uses and the prompt screen shows: his version when he saved one,
 *                         else the default, with when and by whom it was saved;
 *   savePrompt(id, text)  an empty text, or one equal to the default, takes his version off (the
 *                         default is in force again); longer than ORGANIZE_PROMPT_MAX is refused;
 *   resetPrompt(id)       takes his version off.
 *
 * The prompt is what the agent that keeps the cards is asked to judge. What a write may never do is code
 * (thread-owed.ts, threads-model.ts), so no wording here can close or merge a decision of his.
 *
 * A version saved before 2026-12-28 for compact, close or merge was written for a small model that
 * answered in a format of its own, so it is not sent to an agent: a row says whom it was written for
 * (`for`), and one of those three without it counts as none (it stays in the config until he saves one).
 */
import type { ThreadWriter } from '../threads-model.js';
import { organizeAction } from './registry.js';
import type { OrganizeActionId } from './types.js';

export const ORGANIZE_PROMPT_MAX = 4000;

/** His version of one action's prompt, as the config keeps it. */
export interface StoredPrompt { text: string; at: string; by?: string; for?: 'agent' }

/** The prompt in force for one action. `default`: the action's own text; `at` / `by`: when and who saved his version. */
export interface EffectivePrompt { text: string; default: string; overridden: boolean; at?: string; by?: string }

export class OrganizePromptError extends Error {
  readonly code = 'bad_prompt';
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'OrganizePromptError';
  }
}

const same = (a: string, b: string): boolean => a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

/** A stored row as read: its text and time, or none when it is malformed, empty or says the default. Pure. */
export function storedPrompt(raw: unknown, def: string): StoredPrompt | undefined {
  const x = raw as Partial<StoredPrompt> | null | undefined;
  if (!x || typeof x !== 'object' || typeof x.text !== 'string' || !x.text.trim() || same(x.text, def)) return undefined;
  return { text: x.text.slice(0, ORGANIZE_PROMPT_MAX), at: typeof x.at === 'string' ? x.at : '', ...(typeof x.by === 'string' ? { by: x.by } : {}) };
}

/** The stored row when it was written for the agent (a stale row always was), else none. Pure. */
export function writtenForAgent(id: OrganizeActionId, raw: unknown): unknown {
  return id === 'stale' || (raw as Partial<StoredPrompt> | null | undefined)?.for === 'agent' ? raw : undefined;
}

/** The prompt in force, from the action's default and the stored row. Pure. */
export function promptOf(def: string, raw: unknown): EffectivePrompt {
  const own = storedPrompt(raw, def);
  if (!own) return { text: def, default: def, overridden: false };
  return { text: own.text, default: def, overridden: true, ...(own.at ? { at: own.at } : {}), ...(own.by ? { by: own.by } : {}) };
}

/** What a save stores: the text, or null when it takes his version off (empty, or the default again). Throws for a text that is no string or too long. Pure. */
export function promptToStore(raw: unknown, def: string): string | null {
  if (typeof raw !== 'string') throw new OrganizePromptError('text must be the prompt as a string; an empty one restores the default.');
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (text.length > ORGANIZE_PROMPT_MAX) throw new OrganizePromptError(`The prompt is ${text.length} characters; at most ${ORGANIZE_PROMPT_MAX} fit.`);
  return !text || same(text, def) ? null : text;
}

function defaultOf(id: OrganizeActionId): string {
  const action = organizeAction(id);
  if (!action) throw new OrganizePromptError(`No Organize action "${id}".`);
  return action.promptDefault;
}

async function storedRows(): Promise<Record<string, unknown>> {
  const { getConfig } = await import('../../config-manager.js');
  const rows = (await getConfig().catch(() => null))?.org?.organize_prompts;
  return rows && typeof rows === 'object' ? rows as Record<string, unknown> : {};
}

/** The prompt in force for one action, read from the config now. */
export async function effectivePrompt(id: OrganizeActionId): Promise<EffectivePrompt> {
  return promptOf(defaultOf(id), writtenForAgent(id, (await storedRows())[id]));
}

/** Read-modify-write `org.organize_prompts[id]` under the config lock; `next` undefined takes the row off. */
async function writeRow(id: OrganizeActionId, next: StoredPrompt | undefined): Promise<void> {
  const [{ modifyConfigDoc }, { EventNames, bus }] = await Promise.all([import('../../config-store.js'), import('../../event-bus.js')]);
  const wrote = await modifyConfigDoc((doc) => {
    const org = doc.org && typeof doc.org === 'object' ? { ...(doc.org as Record<string, unknown>) } : {};
    const rows = org.organize_prompts && typeof org.organize_prompts === 'object' ? { ...(org.organize_prompts as Record<string, unknown>) } : {};
    if (next === undefined) {
      if (!(id in rows)) return { write: false, result: false };
      delete rows[id];
    } else rows[id] = next;
    if (Object.keys(rows).length) org.organize_prompts = rows;
    else delete org.organize_prompts;
    if (Object.keys(org).length) doc.org = org;
    else delete doc.org;
    return { write: true, result: true };
  });
  if (wrote) bus.emit(EventNames.CONFIG_CHANGED, { key: 'org' }, ['web-ui'], { source: 'api' });
}

/** Save his version of one action's prompt (an empty text or the default takes it off). Returns the prompt in force after. */
export async function savePrompt(id: OrganizeActionId, raw: unknown, by: ThreadWriter): Promise<EffectivePrompt> {
  const text = promptToStore(raw, defaultOf(id));
  await writeRow(id, text === null ? undefined : { text, at: new Date().toISOString(), by, for: 'agent' });
  return effectivePrompt(id);
}

/** Take his version off: the default is in force again. */
export async function resetPrompt(id: OrganizeActionId): Promise<EffectivePrompt> {
  await writeRow(id, undefined);
  return effectivePrompt(id);
}
