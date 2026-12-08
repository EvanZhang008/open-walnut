/**
 * A task's note, summary and conversation log at the sync exit (experiment sync_masks_credentials).
 *
 * Walnut keeps them as a person or an agent wrote them (credential-originals.ts: only the lines that
 * came masked, the self-report's, stay masked), and masks only at the exits. Sync is the exit that
 * copies them out by itself: a service others read (its check is on, provider-rules.ts) gets them
 * with every code, password and key masked and every line that is nothing but one replaced by the
 * mask (exitMaskedText: the line count stays, and no store hears of the copy). A service only the
 * user reads gets them as written: it is his own copy, as his own backups are.
 *
 *   out   sync-guard.ts hands every write method of every plugin's sync the masked view (and copies
 *         back what the plugin wrote on it, its remote ids); the pull context and api.tasks.get show
 *         such a plugin the same view
 *   back  a pull or a plugin's write that brings masked lines back (the echo of what went out) is
 *         merged line by line with the local text (exit-echo-merge.ts): kept lines get their local
 *         lines back, edits are taken; when that cannot be done safely the local field stays whole and
 *         the user is told (reportExitConflict): the mask never replaces his words.
 *
 * The title is masked in the store already (task-manager.ts), and the description is the request the
 * task starts from, which a pull writes back whole (sync-reconciler.ts): neither is changed here.
 */
import { log } from '../../logging/index.js';
import { CREDENTIAL_MASK, isBareCredentialLine, maskCredentialsUntold } from '../credential-text.js';
import type { Task } from '../types.js';
import { mergeExitEcho } from './exit-echo-merge.js';

/** The fields masked at the sync exit. */
export const EXIT_MASKED_FIELDS = ['note', 'summary', 'conversation_log'] as const;
export type ExitMaskedField = typeof EXIT_MASKED_FIELDS[number];
type ExitFields = Partial<Pick<Task, ExitMaskedField>>;

/** The text a service others read gets: a line that is nothing but a credential becomes the mask, then the rule's mask. */
export function exitMaskedText(text: string): string {
  if (typeof text !== 'string' || !text) return text;
  const bare = text.split('\n').map((line) => (isBareCredentialLine(line) ? CREDENTIAL_MASK : line)).join('\n');
  return maskCredentialsUntold(bare);
}

/** The task as a service others read gets it: a copy with its exit fields masked, or the task itself when nothing changes. */
export function exitMaskedTask<T extends ExitFields>(task: T): T {
  let out = task;
  for (const f of EXIT_MASKED_FIELDS) {
    const text = task[f];
    if (typeof text !== 'string' || !text) continue;
    const masked = exitMaskedText(text);
    if (masked === text) continue;
    if (out === task) out = { ...task };
    out[f] = masked as T[typeof f];
  }
  return out;
}

/**
 * What a plugin wrote on the masked copy it was handed (`task.ext = {...}`, a remote id), put on the task its
 * caller holds; the masked fields are never carried back.
 */
export function carryPluginWrites(original: Record<string, unknown>, copy: Record<string, unknown>): void {
  if (original === copy) return;
  const skip = new Set<string>(EXIT_MASKED_FIELDS);
  for (const key of Object.keys(copy)) if (!skip.has(key) && copy[key] !== original[key]) original[key] = copy[key];
  for (const key of Object.keys(original)) if (!skip.has(key) && !(key in copy)) delete original[key];
}

/** True when `text` holds a mask, so it may be the echo of an exit copy (a caller reads the local text only then). */
export function mayBeExitEcho(text: string): boolean {
  return typeof text === 'string' && text.includes(CREDENTIAL_MASK);
}

/**
 * `incoming` (what a service sent back) merged with `local`, the text whose masked copy went out (exit-echo-merge.ts):
 * the lines the service kept get the local lines they were masked from, its edits are taken. Null when that cannot be
 * done safely; the caller keeps the local text and tells the user (reportExitConflict).
 */
export function restoreExitEcho(given: string, local: string | undefined): string | null {
  if (typeof given !== 'string' || !given.includes(CREDENTIAL_MASK) || !local) return given;
  // A service that writes its line ends as CRLF sent back the same lines.
  const incoming = local.includes('\r') ? given : given.replace(/\r\n/g, '\n');
  const sent = exitMaskedText(local);
  if (incoming === sent) return local;
  return mergeExitEcho(incoming, local, sent, exitMaskedText);
}

/**
 * A patch a service sent back, its exit fields merged with the local text; a field that cannot be merged safely is
 * left out of the patch (the local text stays whole) and named to `onConflict`.
 */
export function restoreExitEchoes<T extends ExitFields>(
  patch: T, local: (ExitFields & { id?: string }) | undefined, onConflict?: (field: ExitMaskedField) => void,
): T {
  let out = patch;
  for (const f of EXIT_MASKED_FIELDS) {
    const incoming = patch[f];
    if (typeof incoming !== 'string') continue;
    const back = restoreExitEcho(incoming, local?.[f]);
    if (back === incoming) continue;
    if (out === patch) out = { ...patch };
    if (back === null) {
      delete out[f];
      onConflict?.(f);
    } else out[f] = back as T[typeof f];
  }
  return out;
}

/** Conflicts told this run, so a pull every tick does not tell the same one again. */
const told = new Set<string>();

/**
 * Tells the user (an error card) that an edit made on the service was not taken: the text holds hidden lines Walnut
 * could not match, so his own text stays and the edit must be copied by hand before the next push replaces it.
 */
export function reportExitConflict(pluginId: string, taskId: string | undefined, field: ExitMaskedField): void {
  const key = `${pluginId}\u0000${taskId ?? ''}\u0000${field}`;
  if (told.has(key)) return;
  if (told.size >= 1000) told.clear();
  told.add(key);
  log.task.error(`Task ${taskId ?? '(unknown)'}: an edit of its ${field === 'conversation_log' ? 'log' : field} made in ${pluginId} was not taken`, {
    pluginId, taskId, field,
    reason: 'the text came back with hidden codes or passwords Walnut could not match to its own lines',
    remedy: `Walnut kept its own ${field}. Copy the edit from ${pluginId} into the task by hand: the next push of the task replaces the copy there.`,
  });
}

/** Whether the exit masks anywhere: then a text a plugin brings back may hold masked lines of what went out. */
export async function exitEchoGuardOn(): Promise<boolean> {
  const { getConfig } = await import('../config-manager.js');
  const { experimentalEnabled } = await import('../experimental.js');
  return experimentalEnabled((await getConfig()).experimental, 'sync_masks_credentials');
}

/** Whether `pluginId`'s service gets the masked view: the experiment is on and its check is on (others read it). */
export async function exitMasksFor(pluginId: string): Promise<boolean> {
  if (!pluginId || pluginId === 'local' || !(await exitEchoGuardOn())) return false;
  const { getConfig } = await import('../config-manager.js');
  const { syncRulesFor } = await import('./provider-rules.js');
  return (await syncRulesFor(await getConfig(), pluginId)).check;
}
