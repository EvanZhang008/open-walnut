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
import { createHash } from 'node:crypto';
import { log } from '../../logging/index.js';
import { registerMemoryHolder } from '../observability/memory-ledger.js';
import { CREDENTIAL_MASK, isBareCredentialLine, maskCredentialsUntold } from '../credential-text.js';
import type { Task } from '../types.js';
import { readCleanKeys, writeCleanKeys } from './exit-clean-kept.js';
import { mergeExitEcho } from './exit-echo-merge.js';
import { HERE_ONLY_FIELDS, syncTaskView } from './sync-task-fields.js';

/** The fields masked at the sync exit. */
export const EXIT_MASKED_FIELDS = ['note', 'summary', 'conversation_log'] as const;
export type ExitMaskedField = typeof EXIT_MASKED_FIELDS[number];
type ExitFields = Partial<Pick<Task, ExitMaskedField>>;

/**
 * Masked copies by a hash of their text. A sync poll hands the plugin every task it can see, every 30 s, and the
 * rule's regexes over every note, summary and log cost 1.4 to 1.9 s of loop per poll on a real install (2026-12-08:
 * 8,788 tasks, 31 M characters, a stall every 30 to 35 s while the experiment was on). The rule is fixed for the
 * process, so a text masks the same way every time: only a text not seen yet runs it. The key is the text's length
 * and a 64-bit hash, never the text itself (31 M characters held twice would cost the server 60 MB or more); the
 * value is the masked copy, or null when the rule left the text alone, which is nearly every text.
 */
const exitCache = new Map<string, string | null>();
export const EXIT_CACHE_ENTRIES = 50_000;
/** Characters the cache holds (keys and masked copies), for the memory ledger. */
let exitCacheChars = 0;
registerMemoryHolder({
  name: 'sync-exit-mask.exitCache',
  // 50,000 keys of about 20 characters (2 MB) and the few masked copies a store has.
  budgetBytes: 8 * 1024 * 1024,
  read: () => ({ entries: exitCache.size, chars: exitCacheChars }),
});
const entryChars = (key: string, value: string | null): number => key.length + (value?.length ?? 0);
let ruleRuns = 0;
/** How many times the rule ran (tests: a text already masked never runs it again). */
export const exitRuleRuns = (): number => ruleRuns;

const textKey = (text: string): string => {
  const bun = (globalThis as { Bun?: { hash: (s: string) => number | bigint } }).Bun;
  return bun
    ? `${text.length}:${bun.hash(text).toString(36)}`
    : `${text.length}:${createHash('sha1').update(text).digest('base64')}`;
};

const keepAnswer = (key: string, value: string | null): void => {
  exitCache.set(key, value);
  exitCacheChars += entryChars(key, value);
  if (exitCache.size > EXIT_CACHE_ENTRIES) {
    const oldest = exitCache.keys().next().value as string;
    exitCacheChars -= entryChars(oldest, exitCache.get(oldest) ?? null);
    exitCache.delete(oldest);
  }
};

/**
 * The whole of what the exit does to a text: a line that is nothing but a credential becomes the mask, then the
 * rule's mask. Every step stays in here: the kept list of clean texts holds for this function's own text, and a
 * guard test finds a call of the rule made outside it.
 */
function exitRule(text: string): string {
  const bare = text.split('\n').map((line) => (isBareCredentialLine(line) ? CREDENTIAL_MASK : line)).join('\n');
  return maskCredentialsUntold(bare);
}

/**
 * The texts an earlier run found clean (exit-clean-kept.ts), taken before the first poll, and the list written again
 * once a poll found this many new ones: a restart then runs the rule over at most that many texts and the few that
 * hold a credential, and a day of ordinary edits writes the list a few times. Never twice within the gap, so a store
 * with more texts than the cache holds, which judges them all again each poll, does not write at each poll too.
 */
const CLEAN_KEPT_AFTER = 200;
const CLEAN_KEPT_GAP_MS = 10 * 60_000;
let keptTaken: Promise<void> | null = null;
let cleanUnkept = 0;
const takeKeptClean = (): Promise<void> => (keptTaken ??= readCleanKeys(String(exitRule)).then((keys) => {
  for (const key of keys) if (!exitCache.has(key)) keepAnswer(key, null);
}));
let keepingClean: Promise<void> | null = null;
let cleanKeptAt = -Infinity;
/** Starts the write and leaves it: a poll never waits for it (a pull that holds the write gate can take 30 s). */
function keepClean(): void {
  if (cleanUnkept < CLEAN_KEPT_AFTER || keepingClean || performance.now() - cleanKeptAt < CLEAN_KEPT_GAP_MS) return;
  cleanKeptAt = performance.now();
  const held = cleanUnkept;
  keepingClean = writeCleanKeys(String(exitRule), [...exitCache].filter(([, masked]) => masked === null).map(([key]) => key))
    .then((wrote) => { if (wrote) cleanUnkept -= held; })
    .finally(() => { keepingClean = null; });
}
/** Tests: the write a poll started is done. */
export const exitCleanSettled = async (): Promise<void> => { await keepingClean; };

/** The text a service others read gets (exitRule), each text judged once. */
export function exitMaskedText(text: string): string {
  if (typeof text !== 'string' || !text) return text;
  const key = textKey(text);
  const hit = exitCache.get(key);
  if (hit !== undefined) {
    exitCache.delete(key);
    exitCache.set(key, hit);
    return hit ?? text;
  }
  ruleRuns++;
  const masked = exitRule(text);
  const value = masked === text ? null : masked;
  if (value === null) cleanUnkept++;
  keepAnswer(key, value);
  return masked;
}

/**
 * The view of each task a plugin gets (masked, or `view`), built before a poll hands them over, giving the loop back every ~20 ms
 * (`breathe`), so the first poll after a start, when no text is cached yet, never holds it either.
 */
export async function buildExitViews<T extends ExitFields>(
  tasks: readonly T[], breathe: () => Promise<void>, view: (task: T) => T = exitMaskedTask,
): Promise<WeakMap<T, T>> {
  const views = new WeakMap<T, T>();
  await takeKeptClean();
  for (const t of tasks) {
    if (!t || views.has(t)) continue;
    views.set(t, view(t));
    await breathe();
  }
  keepClean();
  return views;
}

/**
 * The task as a service others read gets it: a copy with its exit fields masked and without what stays
 * in Walnut (sync-task-fields.ts), or the task itself when nothing changes.
 */
export function exitMaskedTask<T extends ExitFields>(task: T): T {
  let out = syncTaskView(task);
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

/** What a task copy held when it went to a plugin, key by key (an object value as its JSON). */
export type SentSnapshot = Map<string, { json: string } | { value: unknown }>;

export function snapshotSent(copy: Record<string, unknown>): SentSnapshot {
  const out: SentSnapshot = new Map();
  for (const key of Object.keys(copy)) {
    const v = copy[key];
    out.set(key, v !== null && typeof v === 'object' ? { json: jsonOf(v) } : { value: v });
  }
  return out;
}

/**
 * What a plugin wrote on the copy it was handed (`task.ext = {...}`, a remote id set in place), put
 * on the task its caller holds: only the keys the plugin changed since the copy went out (`sent`),
 * so a field the caller changed meanwhile is never put back. The masked fields are never carried
 * back when the copy was masked, and what stays in Walnut (sync-task-fields.ts), which the copy never
 * held, is neither written nor deleted.
 *
 * With no `sent` (WALNUT_STORE_FREEZE=0: the plugin got the caller's task itself, or only a masked
 * shallow copy), every key that differs from the caller's is carried, as before the frozen store.
 */
export function carryPluginWrites(original: Record<string, unknown>, copy: Record<string, unknown>, sent?: SentSnapshot, masked = true): void {
  if (original === copy) return;
  const skip = new Set<string>(masked ? [...HERE_ONLY_FIELDS, ...EXIT_MASKED_FIELDS] : HERE_ONLY_FIELDS);
  if (sent === undefined) {
    for (const key of Object.keys(copy)) if (!skip.has(key) && copy[key] !== original[key]) original[key] = copy[key];
    for (const key of Object.keys(original)) if (!skip.has(key) && !(key in copy)) delete original[key];
    return;
  }
  for (const key of Object.keys(copy)) {
    if (skip.has(key)) continue;
    const was = sent.get(key);
    const v = copy[key];
    const unchanged = was !== undefined && ('json' in was
      ? v !== null && typeof v === 'object' && jsonOf(v) === was.json
      : v === was.value);
    if (!unchanged) original[key] = v;
  }
  for (const key of sent.keys()) if (!skip.has(key) && !(key in copy)) delete original[key];
}

function jsonOf(v: unknown): string {
  try { return JSON.stringify(v) ?? ''; } catch { return '\u0000unserializable'; }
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
  return experimentalEnabled((await getConfig({ view: true })).experimental, 'sync_masks_credentials');
}

/** Whether `pluginId`'s service gets the masked view: the experiment is on and its check is on (others read it). */
export async function exitMasksFor(pluginId: string): Promise<boolean> {
  if (!pluginId || pluginId === 'local' || !(await exitEchoGuardOn())) return false;
  const { getConfig } = await import('../config-manager.js');
  const { syncRulesFor } = await import('./provider-rules.js');
  return (await syncRulesFor(await getConfig(), pluginId)).check;
}
