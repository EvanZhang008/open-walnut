/**
 * The last check before a task reaches a sync plugin: every plugin's `sync` is wrapped here when
 * it registers (integration-registry.ts), so no call site, today's or a future one, hands a
 * plugin a task Walnut keeps local.
 *
 *   - A task argument that is local, or held (`sync_hold`), is refused: nothing of it is sent.
 *   - Text about to go out to a provider whose check is on (provider-rules.ts; a create or full
 *     push: title, description, note, summary; a field update: that field) that matches one of the user's private words, or that the fast model
 *     judges private or cannot judge (push-check.ts), is refused, and the task is turned local
 *     (edit-stop.ts; sync-gate.ts tells the user and Main): the edit never leaves Walnut.
 *
 * A refusal throws PrivateTaskBlockedError, which the push paths read as "kept local", not as a
 * failed push. What passes goes out to a service others read with its note, summary and log masked
 * (sync-exit-mask.ts, experiment sync_masks_credentials); the check above judged the whole words.
 * No plugin gets the status, asks and last words kept on the row (sync-task-fields.ts).
 */
import { log } from '../../logging/index.js';
import { accountDoorsGuarded, assertOutwardDoor, replicaSendPathInstalled } from '../leader/switch/doors.js';
import type { IntegrationSync } from '../integration-types.js';
import type { Task } from '../types.js';
import { matchPrivateWords } from './private-words.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import { acceptedWords, checkPushText, isNeutralText, type PushText } from './push-check.js';
import { carryPluginWrites, exitMaskedTask, exitMaskedText, exitMasksFor, snapshotSent, type SentSnapshot } from './sync-exit-mask.js';
import { syncTaskView } from './sync-task-fields.js';
import { noteFrozenWriteError, pluginTaskCopy, STORE_FREEZE_ENABLED } from '../task-cache-rows.js';
import { trackInFlight } from '../../utils/in-flight.js';

export class PrivateTaskBlockedError extends Error {
  readonly code = 'private_task';
  constructor(readonly taskId: string, readonly why: 'local' | 'words' | 'model', readonly entry?: string) {
    super(why === 'local'
      ? `Task ${taskId} is kept local: nothing of it is sent to an outside service`
      : why === 'words'
        ? `Task ${taskId} matches the private word "${entry}": it was kept local, nothing was sent`
        : `Task ${taskId} did not pass Walnut's check before the push: it was kept local, nothing was sent`);
    this.name = 'PrivateTaskBlockedError';
  }
}

/** True for the guard's refusal (a push path reads it as "kept local"). */
export function isPrivateTaskBlocked(err: unknown): err is PrivateTaskBlockedError {
  return err instanceof PrivateTaskBlockedError
    || (!!err && typeof err === 'object' && (err as { code?: unknown }).code === 'private_task');
}

const TEXT_FIELD_METHODS: Partial<Record<keyof IntegrationSync, true>> = {
  updateTitle: true, updateDescription: true, updateSummary: true, updateNote: true, updateConversationLog: true,
};
const FULL_TEXT_METHODS: Partial<Record<keyof IntegrationSync, true>> = { createTask: true, pushTask: true };
/** Methods whose arguments are tasks (associate/disassociate take two). */
export const TASK_ARG_METHODS = new Set<string>([
  'createTask', 'deleteTask', 'pushTask', 'prepareNewTask', 'associateSubtask', 'disassociateSubtask',
  'updateTitle', 'updateDescription', 'updateSummary', 'updateNote', 'updateConversationLog',
  'updatePriority', 'updatePhase', 'updateDueDate', 'updateProject', 'updateDependencies',
]);

/**
 * Methods that take a task but send nothing of it: each runs in Walnut, synchronously, on fields
 * Walnut already holds. A new method that takes a task goes in TASK_ARG_METHODS or here, with why
 * (tests/core/private-tasks/sync-guard-ratchet.test.ts).
 */
export const LOCAL_ONLY_TASK_METHODS: Readonly<Record<string, string>> = {
  validateContent: 'checks a value before it is written; synchronous, sends nothing',
  mergePulledTags: 'merges tags a pull brought in; synchronous, sends nothing',
  extractRemoteId: 'reads the remote id from ext; synchronous, sends nothing',
  extractRemoteIdAliases: 'reads remote id aliases from ext; synchronous, sends nothing',
};

/** A project deletion's task list: the tasks Walnut keeps local are left out (nothing of them is sent). */
export const TASK_LIST_METHODS = new Set<string>(['deleteProjectRemote']);

/**
 * Every IntegrationSync method, by what it does to the plugin's service, for the outward door
 * (src/core/leader/switch/doors.ts): a `write` changes something there and passes the door
 * first; a `read` only reads it (a pull writes into Walnut, through its context); a `local`
 * runs in Walnut and reaches no service. The type lists every method, so a new one does not
 * compile until it is placed (and tests/core/leader/switch/outward-doors-ratchet.test.ts reads
 * the interface for it too).
 */
export const SYNC_METHOD_DOORS: Readonly<Record<keyof IntegrationSync, 'write' | 'read' | 'local'>> = {
  createTask: 'write', deleteTask: 'write', pushTask: 'write',
  updateTitle: 'write', updateDescription: 'write', updateSummary: 'write', updateNote: 'write',
  updateConversationLog: 'write', updatePriority: 'write', updatePhase: 'write', updateDueDate: 'write',
  updateProject: 'write', updateDependencies: 'write',
  associateSubtask: 'write', disassociateSubtask: 'write',
  renameProjectRemote: 'write', deleteProjectRemote: 'write',
  // Retries a remote delete (Graph DELETE): a write.
  confirmRemoteDeleted: 'write',
  syncPoll: 'read', fullPull: 'read',
  // A new task's defaults: may read the service, sends nothing of the task.
  prepareNewTask: 'read',
  validateContent: 'local', contentRequirement: 'local', mergePulledTags: 'local',
  extractRemoteId: 'local', extractRemoteIdAliases: 'local',
};

const writesOut = (prop: string): boolean => (SYNC_METHOD_DOORS as Record<string, string>)[prop] === 'write';

const isTask = (v: unknown): v is Task => !!v && typeof v === 'object' && typeof (v as Task).id === 'string' && 'source' in (v as object);

type WordsReader = () => Promise<readonly string[] | undefined>;
/** Why a push was stopped, as the task's hold records it. */
export interface PushStop {
  state: 'private' | 'unjudged';
  by: 'words' | 'model';
  reason: string;
  entry?: string;
  /** How many checks of such text in a row had no answer (push-check.ts), when this one had none. */
  misses?: number;
}
type OnStop = (task: Task, stop: PushStop) => void;

/** Tests replace the hard rules; null = the provider's own (provider-rules.ts). */
let readWords: WordsReader | null = null;
/** Stops started by a refused push, until they finish (edit-stop.ts settleEditStops waits on them). */
export const startingStops = new Set<Promise<unknown>>();
const defaultOnStop: OnStop = (task, stop) => {
  const p = import('./edit-stop.js').then((m) => m.stopSyncedTask(task.id, stop)).catch((err) =>
    log.task.warn('private tasks: edit stop failed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }));
  trackInFlight(startingStops, p);
};
let onStop: OnStop = defaultOnStop;
let modelCheck = true;

/** Tests: replace where the words come from, what a refusal does, and whether the model check
 *  runs at all in the guard. */
export function setSyncGuardHooksForTest(hooks: { readWords?: WordsReader; onStop?: OnStop; modelCheck?: boolean } | null): void {
  if (!hooks) {
    readWords = null;
    onStop = defaultOnStop;
    modelCheck = true;
    return;
  }
  if (hooks.readWords) readWords = hooks.readWords;
  if (hooks.onStop) onStop = hooks.onStop;
  if (hooks.modelCheck !== undefined) modelCheck = hooks.modelCheck;
}

const FIELD_OF: Partial<Record<keyof IntegrationSync, keyof PushText>> = {
  updateTitle: 'title', updateDescription: 'description', updateSummary: 'summary', updateNote: 'note',
};

async function check(pluginId: string, method: string, args: unknown[]): Promise<void> {
  for (const arg of args) {
    if (isTask(arg) && (arg.source === 'local' || arg.sync_hold)) {
      log.task.warn('private tasks: a local task was refused before it reached a plugin', { pluginId, method, taskId: arg.id });
      throw new PrivateTaskBlockedError(arg.id, 'local');
    }
  }
  const task = args[0];
  if (!isTask(task)) return;
  const m = method as keyof IntegrationSync;
  const full = !!FULL_TEXT_METHODS[m];
  const fieldText = TEXT_FIELD_METHODS[m] && typeof args[1] === 'string' ? args[1] : null;
  if (!full && fieldText === null) return;
  // The text that goes out: the whole task, or the one field (an emptied or neutral field
  // carries nothing of the task).
  if (!full && isNeutralText(fieldText!)) return;
  await refuseWhenHeldNow(pluginId, method, task.id);
  // A provider whose check is off (provider-rules.ts): nothing is checked. A task Walnut keeps
  // local is still refused above, whatever the provider.
  const { getConfig } = await import('../config-manager.js');
  const { syncRulesFor } = await import('./provider-rules.js');
  const rules = await syncRulesFor(await getConfig(), pluginId);
  if (!rules.check) return;
  const field = FIELD_OF[m];
  const outgoing: PushText = { title: task.title, description: task.description, note: task.note, summary: task.summary };
  if (field) (outgoing as unknown as Record<string, string>)[field] = fieldText!;
  // A whole task carries its conversation log too.
  const talk = m === 'updateConversationLog' ? fieldText! : full && task.conversation_log?.trim() ? task.conversation_log : undefined;
  const texts = full ? [outgoing.title, outgoing.description, outgoing.note, outgoing.summary, talk] : [fieldText!];

  const accepted = new Set(await acceptedWords(task.id, pluginId).catch(() => [] as readonly string[]));
  const words = ((readWords ? await readWords().catch(() => undefined) : undefined) ?? rules.words).filter((w) => !accepted.has(w));
  const entry = matchPrivateWords(words, texts);
  if (entry) {
    log.task.warn('private tasks: a push matching a private word was stopped', { pluginId, method, taskId: task.id, entry });
    const { wordsReason } = await import('./birth.js');
    onStop(task, { state: 'private', by: 'words', reason: wordsReason(entry), entry });
    throw new PrivateTaskBlockedError(task.id, 'words', entry);
  }

  if (!modelCheck) return;
  const { privacyJudgeAvailable, serviceName } = await import('./sync-gate.js');
  if (!privacyJudgeAvailable(rules)) return;
  const opts = { service: await serviceName(pluginId), target: pluginId, rule: rules.aiRule };
  let verdict = m === 'updateConversationLog' ? { ok: true as const } : await checkPushText(task, outgoing, opts);
  if (verdict.ok && talk !== undefined) verdict = await checkPushText(task, outgoing, { ...opts, log: talk });
  // The model took seconds, and another push of the task may have been stopped in them.
  if (verdict.ok) return refuseWhenHeldNow(pluginId, method, task.id);
  // Which plugin and call it was, and the task's own service: a push to a plugin that is not
  // the task's service, or to one whose check is off, is a bug this line names.
  log.task.warn('private tasks: a push was stopped by the AI rule', { pluginId, method, taskId: task.id, taskSource: task.source, state: verdict.state });
  onStop(task, { state: verdict.state, by: 'model', reason: verdict.reason, ...(verdict.misses ? { misses: verdict.misses } : {}) });
  throw new PrivateTaskBlockedError(task.id, 'model');
}

/**
 * Refuse a push of a task that is kept local by now: the caller's copy was read before, while it
 * still synced. A hold that only a move between projects made (`via`) lets the old copy be marked
 * as moved.
 */
async function refuseWhenHeldNow(pluginId: string, method: string, taskId: string): Promise<void> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const hold = tasksByIdOf(await taskStoreSnapshot()).get(taskId)?.sync_hold;
  if (!hold || hold.via === 'project') return;
  log.task.warn('private tasks: a push of a task kept local meanwhile was refused', { pluginId, method, taskId });
  throw new PrivateTaskBlockedError(taskId, 'local');
}

/** The field updates whose text argument is masked at the exit (sync-exit-mask.ts EXIT_MASKED_FIELDS). */
const EXIT_FIELD_METHODS: Partial<Record<keyof IntegrationSync, true>> = { updateNote: true, updateSummary: true, updateConversationLog: true };

/** The masked view of a write's arguments (sync-exit-mask.ts): each task, and the text a field update of an exit field sends. */
function exitMaskedArgs(method: string, args: unknown[]): unknown[] {
  const fieldUpdate = !!EXIT_FIELD_METHODS[method as keyof IntegrationSync];
  return args.map((arg, i) => {
    if (isTask(arg)) return exitMaskedTask(arg);
    if (i === 1 && typeof arg === 'string' && fieldUpdate) return exitMaskedText(arg);
    return arg;
  });
}

/**
 * Carry what a plugin wrote on its copy back to the caller's task, never failing the call: this runs
 * in the call's `finally`, so a throw here (the caller's task frozen, a cached object handed in by
 * mistake) would replace the plugin's own result; a push that succeeded would read as failed and its
 * retry could create a second remote item. Logged instead, as the frozen task store's one line when
 * it is one.
 */
function carryBack(pluginId: string, method: string, original: unknown, copy: unknown, sent: SentSnapshot | undefined, masked: boolean): void {
  try {
    carryPluginWrites(original as Record<string, unknown>, copy as Record<string, unknown>, sent, masked);
  } catch (err) {
    if (!noteFrozenWriteError(err, `plugin ${pluginId} ${method}: carrying its writes back`)) {
      log.task.error('plugin sync: its writes on the task copy could not be carried back', {
        pluginId, method, taskId: isTask(original) ? original.id : undefined, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

const GUARDED = Symbol('private-task-guard');

/** The plugin's sync with every task-carrying method checked first. Idempotent. */
const views = new WeakMap<IntegrationSync, IntegrationSync>();

export function guardSync(pluginId: string, sync: IntegrationSync): IntegrationSync {
  if ((sync as unknown as Record<symbol, unknown>)[GUARDED]) return sync;
  const seen = views.get(sync);
  if (seen) return seen;
  const wrapped = new Proxy(sync, {
    get(target, prop, receiver) {
      if (prop === GUARDED) return true;
      const value = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      // The outward door, before anything reaches the plugin: a machine without the write
      // permission changes nothing at the plugin's service. The push paths stamp the task for the
      // sync loop's retry (task-manager.ts); a remote delete stays pending in the ledger.
      // On a host replica that runs the plugin for its leader the door is not asked here: this one
      // cannot ask the leader, and the plugin's writes themselves go only inside a send the leader
      // counted under the plugin's own send id (plugins/outward-send.ts, copy-network-guard.ts).
      const door = (args: unknown[]) => {
        if (accountDoorsGuarded() && !replicaSendPathInstalled() && writesOut(prop)) {
          assertOutwardDoor('task-sync', `${pluginId}:${prop}:${isTask(args[0]) ? args[0].id : ''}`);
        }
      };
      if (TASK_LIST_METHODS.has(prop)) {
        return async (args: { tasks?: unknown[] } & Record<string, unknown>, ...rest: unknown[]) => {
          door([]);
          const tasks = Array.isArray(args?.tasks)
            ? args.tasks.filter((t) => !(isTask(t) && (t.source === 'local' || t.sync_hold)))
              // The plugin's own copies while the cached tasks are frozen (task-cache-rows.ts).
              .map((t) => (!isTask(t) ? t : STORE_FREEZE_ENABLED ? pluginTaskCopy(syncTaskView(t)) : syncTaskView(t)))
            : args?.tasks;
          return (value as (...a: unknown[]) => unknown).apply(target, [{ ...args, tasks }, ...rest]);
        };
      }
      if (TASK_ARG_METHODS.has(prop)) {
        return async (...args: unknown[]) => {
          door(args);
          await check(pluginId, prop, args);
          // What goes out to a service others read: the note and the summary with codes and passwords masked.
          const masked = writesOut(prop) && await exitMasksFor(pluginId) ? exitMaskedArgs(prop, args) : args;
          const handed = masked.map((arg) => (isTask(arg) ? syncTaskView(arg) : arg));
          // The plugin's own copy of each task, nested values too: a cached task is frozen
          // (task-cache-rows.ts), and a plugin writes its remote ids into `task.ext` in place.
          // One copy per task the caller passed, however many arguments name it.
          // WALNUT_STORE_FREEZE=0: the view itself, or the caller's task when nothing of it was left out.
          const copies = new Map<unknown, { copy: Task; sent: SentSnapshot }>();
          const sent = !STORE_FREEZE_ENABLED ? handed : handed.map((arg, i) => {
            if (!isTask(arg)) return arg;
            let own = copies.get(args[i]);
            if (!own) {
              const copy = pluginTaskCopy(arg);
              copies.set(args[i], own = { copy, sent: snapshotSent(copy as unknown as Record<string, unknown>) });
            }
            return own.copy;
          });
          const views = STORE_FREEZE_ENABLED ? [] : handed.map((arg, i) => (arg !== args[i] ? snapshotSent(arg as Record<string, unknown>) : undefined));
          try {
            return await (value as (...a: unknown[]) => unknown).apply(target, sent);
          } finally {
            // What the plugin wrote on its copy (its remote ids in ext) reaches the task its caller holds.
            const carried = new Set<unknown>();
            sent.forEach((arg, i) => {
              if (arg === args[i] || !isTask(arg)) return;
              if (!STORE_FREEZE_ENABLED) { carryBack(pluginId, prop, args[i], arg, views[i], masked[i] !== args[i]); return; }
              const own = copies.get(args[i]);
              if (!own || own.copy !== arg || carried.has(args[i])) return;
              carried.add(args[i]);
              carryBack(pluginId, prop, args[i], arg, own.sent, masked[i] !== args[i]);
            });
          }
        };
      }
      if (!writesOut(prop)) return value;
      return async (...args: unknown[]) => {
        door(args);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  views.set(sync, wrapped);
  return wrapped;
}
