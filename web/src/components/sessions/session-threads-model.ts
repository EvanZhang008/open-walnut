/**
 * Whether a session offers a task's Threads, and the switch that turns them on or off
 * (Task.threads_on, src/core/org/keeps-threads.ts). Kept apart from SessionThreadsPane so the
 * panel reads it without loading the pane.
 */
import type { Task } from '@open-walnut/core';
import { keepsThreads, threadsOnNow } from '@open-walnut/keeps-threads';
import { useSyncExternalStore } from 'react';
import { apiPatch } from '@/api/client';
import type { TaskStoreActions } from '@/contexts/TasksContext';
import { log } from '@/utils/log';
import type { PlusMenuChoice } from '@/components/chat/plus-menu-actions';
import { THREADS_ICON } from './SessionMenuRow';
import type { ChatCardsView } from './chat-cards-mode';

/** A session menu's Threads rows (the desktop Open group, the phone's rows): off, the row turns them on and opens them; on, it opens or closes them, and a second row turns them off.
 *  `only`: the task keeps Threads only (threadsModeOf): the first row shows or hides its chat instead.
 *  `off`: Threads are off as a whole (the experiment threads) for a task he had them on for: the one row says so and opens Settings. */
export interface ThreadsMenu { on: boolean; onOpen: () => void; onTurnOff: () => void; only?: { chatShown: boolean; onShowChat: () => void }; off?: true }

/** Where the switch of Threads as a whole is: Settings, Experimental, scrolled to its row (settings-routing.ts ROW_TARGETS). */
export const THREADS_SWITCH_PATH = '/settings#experimental-threads';

/** The menu row's words: Threads, the turn-on, or that they are off as a whole. */
export function threadsRowLabel(menu: Pick<ThreadsMenu, 'on' | 'off'>): string {
  return menu.off ? 'Threads are off: open Settings' : menu.on ? 'Threads' : 'Turn on Threads';
}

/** The three Threads modes of the + menu's Threads row (experiment threads_modes; 2026-11-30, the user: "off ... on hybrid ... thread only mode"). */
export type ThreadsMode = 'off' | 'on' | 'only';

/** A task's Threads mode as its session shows it: Only once set and it keeps Threads, under threads_modes (src/core/org/keeps-threads.ts threadsOnlyFor). */
export function threadsModeOf(task: Pick<Task, 'org_role' | 'threads_on' | 'threads_only'> | null | undefined, everyTask = false, modes = false): ThreadsMode {
  // Main or a lead too: under threads_modes the user can turn theirs off (keeps-threads.ts).
  if (!keepsThreads(task, everyTask, modes)) return 'off';
  return modes && task?.threads_only === true ? 'only' : 'on';
}

/** A pick of the + menu's Threads row: a mode, or "On, as cards" (`cards`: Threads On, the chat drawing thread cards). */
export type ThreadsPick = ThreadsMode | 'cards';

/**
 * The + menu's Threads row (PlusMenuChoiceRow): its value now and the modes, each with what it does.
 * `cards`: the task's chat choice (chat-cards-mode.ts), or null where "On, as cards" is not offered
 * (experiment threads_chat_cards off); it is offered between On and Threads only.
 * `modes` false (experiment threads_modes off, the task keeps Threads): the row holds only the chat's
 * two readings, On and "On, as cards", so the cards choice is reachable without the other experiment.
 */
export function threadsModeChoice(mode: ThreadsMode, onPick: (pick: ThreadsPick) => void, cards: ChatCardsView | null = null, modes = true): PlusMenuChoice {
  const asCards = mode === 'on' && cards === 'cards';
  return {
    id: 'threads', label: 'Threads', icon: THREADS_ICON,
    valueLabel: mode === 'off' ? 'Off' : asCards ? 'Cards' : mode === 'on' ? 'On' : 'Only',
    options: [
      ...(modes ? [{ id: 'off', label: 'Off', hint: 'Chat only. Your threads are kept.', picked: mode === 'off' }] : []),
      { id: 'on', label: 'On', hint: 'Chat and threads. The chat reads as before.', picked: mode === 'on' && !asCards },
      ...(cards ? [{ id: 'cards', label: 'On, as cards', hint: 'Chat and threads. A reply\'s part for a thread is drawn as that thread\'s card.', picked: asCards }] : []),
      ...(modes ? [{ id: 'only', label: 'Threads only', hint: 'Experimental. You talk in threads: the box files each message under its subject.', picked: mode === 'only' }] : []),
    ],
    onPick: (id) => onPick(id as ThreadsPick),
  };
}

/**
 * What a pick does: the Threads mode to save on the task (null: it is that already), and the task's
 * chat choice (`cards` true sets cards, false sets plain, undefined leaves it). On sets plain, "On,
 * as cards" sets cards and turns Threads on where they are not; Off and Threads only leave the choice.
 */
export function threadsPickEffect(mode: ThreadsMode, pick: ThreadsPick): { save: ThreadsMode | null; cards: boolean | undefined } {
  if (pick === 'cards' || pick === 'on') return { save: mode === 'on' ? null : 'on', cards: pick === 'cards' };
  return { save: pick, cards: undefined };
}

/** Set a task's Threads mode: Off and On clear Threads only, Only keeps Threads on. True when it saved. */
export async function setTaskThreadsMode(taskId: string, mode: ThreadsMode, store?: TaskStoreActions | null): Promise<boolean> {
  const patch = { threads_on: mode !== 'off', threads_only: mode === 'only' ? true : null };
  try {
    const ok = store?.has(taskId)
      ? await store.update(taskId, patch)
      : await apiPatch(`/api/tasks/${encodeURIComponent(taskId)}`, patch).then(() => true);
    if (ok) log.info('session-threads', 'threads mode set', { taskId, mode });
    return ok;
  } catch (err) {
    log.warn('session-threads', 'threads mode did not save', { taskId, mode, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** Does this task's session offer Threads in its menu? A leader (a task with a Board tab), one already on, or any task under the experiment task_threads; never Main or a lead, whose Threads are on the Org page, and no task while Threads are off as a whole (the experiment threads). */
export function threadsOffered(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, leads: boolean, everyTask = false, on = threadsOnNow()): boolean {
  return on && !!task && !task.org_role && (leads || everyTask || task.threads_on === true);
}

/** Does the task keep Threads by the user's switch (Main and the leads keep theirs on the Org page)?
 *  The server's own rule (src/core/org/keeps-threads.ts): under the experiment task_threads every
 *  task does unless the user turned them off for it. */
export function threadsKeptBy(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, everyTask = false): boolean {
  return !!task && !task.org_role && keepsThreads(task, everyTask);
}

/** Turn a task's Threads on or off: through the task list when it holds the row (it shows at once), else PATCH /api/tasks/:id. True when it saved. */
export async function setTaskThreads(taskId: string, on: boolean, store?: TaskStoreActions | null): Promise<boolean> {
  try {
    const ok = store?.has(taskId)
      ? await store.update(taskId, { threads_on: on })
      : await apiPatch(`/api/tasks/${encodeURIComponent(taskId)}`, { threads_on: on }).then(() => true);
    if (ok) log.info('session-threads', on ? 'threads turned on' : 'threads turned off', { taskId });
    return ok;
  } catch (err) {
    log.warn('session-threads', 'threads switch did not save', { taskId, on, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * A link that opens a task's Threads (`/tasks/<id>?view=threads`, the phone buzz of a thread that waits
 * on him: src/core/push/thread-push.ts): the task's panel opens the view once it shows that task.
 * Kept a short while, so a panel that mounts after the link still takes it.
 */
const THREADS_VIEW_ASK_MS = 30_000;
const threadsViewAsks = new Map<string, number>();
const askListeners = new Set<() => void>();
let askTick = 0;

export function askThreadsView(taskId: string, now = Date.now()): void {
  threadsViewAsks.set(taskId, now);
  askTick += 1;
  for (const l of askListeners) l();
}

/** Changes with every new ask, so a panel already on screen looks again (useSyncExternalStore). */
export function useThreadsViewAskTick(): number {
  return useSyncExternalStore(
    (l) => { askListeners.add(l); return () => { askListeners.delete(l); }; },
    () => askTick,
  );
}

/** True once for a task whose Threads a link asked for (and forgets the ask). */
export function takeThreadsViewAsk(taskId: string | undefined, now = Date.now()): boolean {
  if (!taskId) return false;
  const at = threadsViewAsks.get(taskId);
  if (at === undefined) return false;
  threadsViewAsks.delete(taskId);
  return now - at < THREADS_VIEW_ASK_MS;
}
