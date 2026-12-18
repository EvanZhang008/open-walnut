/**
 * Undoable task actions: complete / reopen, snooze, pin / unpin / tier, delete. Each one
 * writes through the shared stores as before (optimistic, the same frame on every
 * surface) and pushes an entry on the app's undo stack (undo-stack.ts). Only a change that takes
 * its task out of sight (`result: 'hidden'`: a delete, a completion, a snooze) shows a 5 second
 * Undo toast; one the person sees where they made it (a pin, a tier, a reopen) shows none (the UI
 * standard's toast rule, standard.md "Toasts"). mod+z takes back the newest one from anywhere in
 * the app, except while the caret is in a field with text of its own to undo (see
 * `historyKeyApplies`); mod+shift+z (ctrl+y off the Mac) does it again (undo-stack.ts).
 *
 * A delete is a hard delete on the server, so it is held: the row is hidden at once and
 * the DELETE goes out when the window closes (or at once when the page goes, as one batch
 * POST with keepalive). An Undo inside the window shows the row again with nothing sent.
 *
 * The other Undos outlive a reload inside their window (undo-persist.ts): each names a kind
 * and the data to rebuild it from, and the page that comes back revives it for the time left.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { Task } from '@open-walnut/core';
import { useTasksContext } from '@/contexts/TasksContext';
import { startDateMs } from '@open-walnut/user-status';
import { useFocusBarContext } from '@/contexts/FocusBarContext';
import { useNotificationActions, type NotificationInput } from '@/contexts/notifications';
import type { FocusTier } from '@/api/focus';
import { pinRestoreOrder, pinRestoreWrites, type PinSnapshot } from './pin-restore';
import { tierLabelOf } from '@/components/sessions/task-meta-constants';
import { createUndoStack, UNDO_WINDOW_MS, type Settled, type UndoStack } from './undo-stack';
import { historyKeyApplies, undoKeyLabel } from './undo-key';
import { formatSnoozeDate } from './undo-labels';
import { hasActiveModalOverlay } from '@/hooks/useModalOverlay';
import { hasOpenOverlayLayer } from '@/hooks/useOverlayLayer';
import { batchDeleteTasks, cancelScheduledDeletes } from '@/api/tasks';
import { MIN_REVIVE_LEFT_MS, RETURN_WITHIN_MS, saveUndos, takeUndos, type PersistedUndo } from './undo-persist';

export interface UndoablePush {
  key: string;
  /** What the change does to what the person sees. 'hidden': it takes its object out of sight
   *  (a delete, a completion), so its Undo is offered on a toast. 'visible': the person sees the
   *  change where they made it (a pin, a move), so no toast: mod+z still takes it back. */
  result: 'hidden' | 'visible';
  title: string;
  body?: string;
  /** False when it no longer applies (changed elsewhere since): nothing is taken back. */
  undo: () => void | boolean;
  /** Does the action again through the call that did it first (it pushes its own entry with this
   *  key; a promise while that push may still come); without one, an Undo of it cannot be redone. */
  redo?: () => void | Promise<unknown>;
  commit?: () => void;
  /** The second half of one gesture: keep the replaced entry's undo (undo-stack.ts). */
  merge?: boolean;
  /** Called when the entry leaves the stack without being undone. */
  onExpired?: () => void;
  /** How a reload inside the window rebuilds it: a reviver's kind (`registerReviver`) and
   *  plain data for it. Without one the Undo ends with the page. */
  revive?: { kind: string; data: unknown };
  /** The window, when not the full one (a revived Undo has only what was left). */
  windowMs?: number;
}

/** What a task's phase was, for putting it back. */
export type PhaseSnapshot = Pick<Task, 'phase' | 'wait_until' | 'phase_changed_at' | 'unread'>;
export const phaseSnapshot = (t: Task): PhaseSnapshot => ({ phase: t.phase, wait_until: t.wait_until, phase_changed_at: t.phase_changed_at, unread: t.unread });

/** Rebuilds a saved Undo after a reload: its undo (and commit), or null when it no longer applies. */
export type UndoReviver = (data: unknown) => Pick<UndoablePush, 'undo' | 'commit' | 'onExpired'> | null;

export interface TaskUndo {
  /** Push any undoable action (with its toast when its result is hidden; the column completion
   *  uses this). Returns what
   *  takes this one entry away again (its write was refused), and no newer one with its key. */
  push: (entry: UndoablePush) => () => void;
  /** Take a key's entry and toast away without undoing it (the server refused the action). */
  drop: (key: string) => void;
  /** An Undo that ran later (after the write it takes back) found its target changed elsewhere
   *  and left it: say so in place of its "Undone" line. */
  notUndone: (title: string, body?: string) => void;
  /** An Undo or Redo that cannot run now (what it needs is away, calendar-rest.ts): say why, in
   *  place of its "Undone" line. The Undo returns false, so no Redo stands for a change never made. */
  notNow: (title: string, why: string, which: 'undo' | 'redo') => void;
  /** `ring`: the completion ring clicked again, a reopen that takes a fresh completion back. */
  setPhase: (id: string, phase: string, opts?: { ring?: boolean }) => void;
  /** Put a task's phase back as it was (every Undo of a phase goes through here): a
   *  NEED_ACTION that came from its session is not written back as the person's own ask. */
  restorePhase: (id: string, before: PhaseSnapshot) => Promise<boolean>;
  /** How Undos of `kind` come back after a reload. Returns the unregister. */
  registerReviver: (kind: string, reviver: UndoReviver) => () => void;
  /** A task is being completed by a path that writes the phase itself (a column's ring): a
   *  reopen right after takes it back to this, as an Undo does, not to TODO. */
  noteCompleted: (t: Task) => void;
  toggleComplete: (id: string, drawnDone: boolean) => void;
  setStartDate: (id: string, date: string | null) => void;
  pin: (id: string) => Promise<void>;
  /** Pin and select a tier in one request, with one Undo. */
  pinToTier: (id: string, tier: FocusTier) => Promise<void>;
  unpin: (id: string) => Promise<void>;
  setTier: (id: string, tier: FocusTier, newPinnedOrder?: string[]) => Promise<void>;
  deleteTask: (id: string, opts?: { force?: boolean }) => void;
  /** The task's delete is held for its undo window (its row is hidden): leave it alone. */
  isDeleteHeld: (id: string) => boolean;
  /** `hook` runs as a task is deleted; what it returns puts back what went with it, told why:
   *  the person's Undo, or the server refusing the delete. */
  onDelete: (hook: (id: string) => ((why: 'undo' | 'refused') => void) | void) => () => void;
}

const TaskUndoContext = createContext<TaskUndo | null>(null);

const isDone = (t: Pick<Task, 'status' | 'phase'>) => t.status === 'done' || t.phase === 'COMPLETE';

export function TaskUndoProvider({ children }: { children: ReactNode }) {
  const store = useTasksContext();
  const focusBar = useFocusBarContext();
  const { notify, dismissToast } = useNotificationActions();
  const stackRef = useRef<UndoStack | null>(null);
  if (!stackRef.current) stackRef.current = createUndoStack();
  const stack = stackRef.current;
  /** That an Undo took nothing back, its target having changed elsewhere since. What an Undo did
   *  take back is on screen (the row comes back, the pin goes), so that gets no line; its redo is
   *  mod+shift+z. */
  // One line at a time: each replaces the one before (a toast's dedup would drop a second one
  // while the first is up, so each has its own id).
  const undoneToast = useRef('');
  const undoneSeq = useRef(0);
  const sayUndoneLine = useLeanCallback((line: Omit<NotificationInput, 'id' | 'dedupKey'>) => {
    if (undoneToast.current) dismissToast(undoneToast.current);
    const id = `undo:done:${++undoneSeq.current}`;
    undoneToast.current = id;
    notify({ ...line, id, dedupKey: id });
  }, [notify, dismissToast]);
  const showUndone = useLeanCallback((undone: Pick<UndoablePush, 'title' | 'body'>, how: Settled | undefined) => {
    if (how !== 'stale') { if (undoneToast.current) dismissToast(undoneToast.current); return; }
    const body = undone.body ? `${undone.title}  \u00b7  ${undone.body}` : undone.title;
    sayUndoneLine({ kind: 'hint', severity: 'info', toastReason: 'failure', title: 'Not undone: it changed since', body, persistent: false, durationMs: 3000 });
  }, [sayUndoneLine, dismissToast]);
  const latest = useRef({ store, focusBar, notify, dismissToast, showUndone });
  latest.current = { store, focusBar, notify, dismissToast, showUndone };

  const row = (id: string) => latest.current.store.tasks.find((t) => t.id === id);
  /** The actions themselves, for a redo to do one again (each is defined below). */
  const again = useRef<Pick<TaskUndo, 'setPhase' | 'toggleComplete' | 'setStartDate' | 'pin' | 'pinToTier' | 'unpin' | 'setTier' | 'deleteTask'> | null>(null);

  const toastSeq = useRef(0);
  /** The live entries, by handle: what a reload saves, and when each was pushed. */
  const live = useRef(new Map<number, { entry: UndoablePush; pushedAt: number }>());
  /** How the entry undone last settled ('stale': it found its target changed and left it). */
  const lastUndo = useRef<Settled | undefined>(undefined);
  const push = useCallback((entry: UndoablePush) => {
    // Its own toast id each time: a replaced entry's toast is still going when this one comes.
    const toastId = `undo:${entry.key}:${++toastSeq.current}`;
    const windowMs = Math.min(entry.windowMs ?? UNDO_WINDOW_MS, UNDO_WINDOW_MS);
    let handle = 0;
    handle = stack.push({
      key: entry.key,
      undo: entry.undo,
      ...(entry.redo ? { redo: entry.redo } : {}),
      commit: entry.commit,
      merge: entry.merge,
      onSettled: (how) => {
        if (how === 'undone' || how === 'stale') lastUndo.current = how;
        live.current.delete(handle);
        latest.current.dismissToast(toastId);
        if (how === 'expired' || how === 'committed') entry.onExpired?.();
      },
    }, windowMs);
    live.current.set(handle, { entry, pushedAt: performance.now() });
    // A change the person sees where they made it gets no toast: mod+z is its Undo.
    if (entry.result === 'visible') return () => { stack.discard(handle); };
    latest.current.notify({
      kind: 'hint',
      severity: 'success',
      toastReason: 'undo-of-hidden',
      id: toastId,
      dedupKey: toastId,
      title: entry.title,
      ...(entry.body ? { body: entry.body } : {}),
      persistent: false,
      durationMs: windowMs,
      action: { label: 'Undo', kind: 'callback' },
      actionKeyHint: undoKeyLabel(),
      onAction: () => {
        // An Undo that said something itself (notNow) keeps its line.
        const said = undoneSeq.current;
        if (stack.undo(handle) && undoneSeq.current === said) latest.current.showUndone(entry, lastUndo.current);
      },
      // The stack's clock is the toast's: it stands still while the toast is out of sight.
      ownClock: true,
      timeLeftMs: () => stack.timeLeft(handle),
      onShownChange: (shown) => { if (shown) stack.resume(handle); else stack.pause(handle); },
    });
    return () => { stack.discard(handle); };
  }, [stack]);

  const drop = useCallback((key: string) => { stack.drop(key); }, [stack]);
  const notUndone = useLeanCallback((title: string, body?: string) => { showUndone({ title, ...(body ? { body } : {}) }, 'stale'); }, [showUndone]);
  const notNow = useLeanCallback((title: string, why: string, which: 'undo' | 'redo') => {
    sayUndoneLine({ kind: 'hint', severity: 'info', toastReason: 'failure', title: which === 'undo' ? 'Not undone' : 'Not redone', body: `${title}  \u00b7  ${why}`, persistent: false, durationMs: 4000 });
  }, [sayUndoneLine]);
  /** A write the server refused takes its Undo and toast down (the store says why). */
  const withdrawIfRefused = (write: Promise<boolean | void>, withdraw: () => void) => {
    void write.then((ok) => { if (ok === false) withdraw(); }, withdraw);
  };

  // ── Phase ──
  const restorePhase = useCallback((id: string, before: PhaseSnapshot): Promise<boolean> => {
    const { store: s } = latest.current;
    if (before.phase === 'WAITING') return s.update(id, { phase: 'WAITING', ...(before.wait_until ? { wait_until: before.wait_until } : {}) });
    // Put back as it was: a NEED_ACTION is the person's own ask only if it was one before (the
    // server reads its mark against this time; the list's rows do not carry the mark).
    // Its read marker comes back as it was too: NEED_ACTION alone would light the unread dot.
    if (before.phase === 'NEED_ACTION') return s.setPhase(id, before.phase, { undoOf: before.phase_changed_at ?? '', unread: !!before.unread });
    return s.setPhase(id, before.phase, { unread: !!before.unread });
  }, []);

  /** The Undo of a phase move to done or back, from its data (also after a reload). */
  const phaseUndo = useCallback((id: string, nowDone: boolean, before: PhaseSnapshot) => () => {
    const cur = row(id);
    // A refusal already put it back, or something newer moved it: nothing to undo.
    if (cur && isDone(cur) !== nowDone) return false;
    void restorePhase(id, before);
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restorePhase]);

  const pushPhaseUndo = useCallback((t: Task, nowDone: boolean, write: Promise<boolean>, redo: () => void) => {
    const before = phaseSnapshot(t);
    withdrawIfRefused(write, push({
      key: `phase:${t.id}`,
      // A completed task leaves the list; a reopened one is on screen where it was clicked.
      result: nowDone ? 'hidden' : 'visible',
      title: nowDone ? 'Task completed' : 'Task reopened',
      body: t.title,
      undo: phaseUndo(t.id, nowDone, before),
      redo,
      revive: { kind: 'phase', data: { id: t.id, nowDone, before } },
    }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [push, phaseUndo]);

  /** Completions made in the undo window: their phase before (a double click's second click
   *  lands on a ring that just completed). */
  const recentDone = useRef(new Map<string, { before: PhaseSnapshot; at: number }>());
  const noteCompleted = useCallback((t: Task) => {
    if (!isDone(t)) recentDone.current.set(t.id, { before: phaseSnapshot(t), at: Date.now() });
  }, []);
  /** A reopen of a task completed moments ago is that completion taken back: its own Undo when
   *  it is on screen (the column comes back too), else its phase as it was. Never TODO, which
   *  drops a task that needed the person out of Needs you. True when it was one. */
  const takeBackFreshCompletion = (id: string): boolean => {
    // The newest completion of it still on screen (a reopen's own Undo is not one).
    let found: number | undefined;
    for (const [handle, v] of live.current) {
      const done = v.entry.key === `column-done:${id}`
        || (v.entry.key === `phase:${id}` && (v.entry.revive?.data as { nowDone?: boolean } | undefined)?.nowDone === true);
      if (done) found = handle;
    }
    if (found !== undefined) { stack.undo(found); return true; }
    const recent = recentDone.current.get(id);
    recentDone.current.delete(id);
    if (recent && Date.now() - recent.at < UNDO_WINDOW_MS) { void restorePhase(id, recent.before); return true; }
    return false;
  };

  const setPhase = useCallback((id: string, phase: string, opts?: { ring?: boolean }) => {
    const t = row(id);
    // Only the ring's reopen takes a completion back: a phase picked by name (a menu's To do)
    // is the person's choice and is written.
    if (t && isDone(t) && opts?.ring && takeBackFreshCompletion(id)) return;
    if (t && phase === 'COMPLETE') noteCompleted(t);
    const write = latest.current.store.setPhase(id, phase);
    if (!t || t.phase === phase) return;
    const wasDone = isDone(t);
    const nowDone = phase === 'COMPLETE';
    if (wasDone !== nowDone) pushPhaseUndo(t, nowDone, write, () => again.current?.setPhase(id, phase));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushPhaseUndo]);

  // `drawnDone`: what the pressed row showed. The direction is the press's, not this list's: the
  // list a surface draws can be older than the store's (the store's toggleComplete).
  const toggleComplete = useCallback((id: string, drawnDone: boolean) => {
    const t = row(id);
    if (t && drawnDone && takeBackFreshCompletion(id)) return;
    if (t && !drawnDone) noteCompleted(t);
    const write = latest.current.store.toggleComplete(id, drawnDone);
    // Its redo goes to the state it went to, never a second toggle (which would flip it back
    // had it changed meanwhile).
    if (t) {
      const nowDone = !drawnDone;
      pushPhaseUndo(t, nowDone, write, () => {
        const cur = row(id);
        if (!cur || isDone(cur) === nowDone) return;
        if (nowDone) again.current?.setPhase(id, 'COMPLETE');
        else again.current?.toggleComplete(id, true);
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushPhaseUndo]);

  // ── Snooze (the task's start date) ──
  const setStartDate = useCallback((id: string, date: string | null) => {
    const t = row(id);
    const before = t?.start_date ?? '';
    const next = date ?? '';
    const write = latest.current.store.update(id, { start_date: next });
    if (!t || before === next) return;
    withdrawIfRefused(write, push({
      key: `snooze:${id}`,
      // A snoozed task leaves the list; one woken is back on screen.
      result: next ? 'hidden' : 'visible',
      title: next ? `Snoozed until ${formatSnoozeDate(next)}` : 'Snooze cleared',
      body: t.title,
      undo: () => {
        const written = latest.current.store.update(id, { start_date: before });
        // Its status before the snooze, at once and exactly: the store's own guess at a woken
        // status (predictedForStart) gives way to what this Undo remembers, until the server's
        // pass derives it again (a refused write puts the server's last word back).
        const was = t.user_status;
        if (was && !was.snoozed && !(startDateMs(before) > Date.now())) {
          const back = latest.current.store.predictStatus(id, () => was);
          void Promise.resolve(written).then((ok) => { if (!ok) back(); }, back);
        }
      },
      redo: () => again.current?.setStartDate(id, date),
      revive: { kind: 'snooze', data: { id, before } },
    }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [push]);

  // ── Pin ──
  /**
   * Where the pin was: unpinned, or its tier, and the whole pinned order. `family`: the pinned
   * subtasks about to go where the task goes (core/pin-family.ts), each with the tier it sits
   * in, so the Undo puts every one of them back where it was.
   */
  const pinSnapshot = (id: string): PinSnapshot => {
    const fb = latest.current.focusBar;
    const family = fb.familyOf([id]).map((other) => ({ id: other, tier: fb.tierOf(other) }));
    return fb.isPinned(id) ? { pinned: true, tier: fb.tierOf(id), order: [...fb.pinnedIds], family } : { pinned: false, family };
  };
  /** "Title", or "Title and 3 subtasks" when subtasks move with it to `to` (null: off the board). */
  const pinBody = (t: Task | undefined, snap: PinSnapshot, to: FocusTier | null) => {
    if (!t) return {};
    const n = (snap.family ?? []).filter((member) => member.tier !== to).length;
    return { body: n > 0 ? `${t.title} and ${n} ${n === 1 ? 'subtask' : 'subtasks'}` : t.title };
  };
  /** The pin write still out for a task: its Undo waits for it, since the server applies
   *  writes in the order they reach it and an Undo that got there first would undo nothing. */
  const pinWrites = useRef(new Map<string, Promise<unknown>>());
  const trackPinWrite = (id: string, write: Promise<unknown>) => {
    pinWrites.current.set(id, write);
    const clear = () => { if (pinWrites.current.get(id) === write) pinWrites.current.delete(id); };
    write.then(clear, clear);
  };
  // Exactly the tasks that moved go back, each to its own place (pin-restore.ts).
  const restorePin = (id: string, snap: PinSnapshot) => {
    void (async () => {
      await pinWrites.current.get(id)?.catch(() => {});
      // A completed task that is off the board now is never pinned again: left where it is.
      const canRestore = (taskId: string) => { const t = row(taskId); return latest.current.focusBar.isPinned(taskId) || !t || !isDone(t); };
      for (const write of pinRestoreWrites(id, snap, canRestore)) {
        await latest.current.focusBar.setTierBulk(write.ids, write.tier, undefined, { exact: true });
      }
      const order = snap.pinned ? pinRestoreOrder(id, snap, latest.current.focusBar.pinnedIds) : null;
      if (order) await latest.current.focusBar.reorder(order);
    })().catch(() => {});
  };
  const tierName = (tier: string) => tierLabelOf(tier, latest.current.focusBar.customTiers);
  /** Tasks pinned a moment ago: the tier picked right after ("Pin to Focus" is a pin, then a
   *  tier, TaskKebabMenu) still reads as that pin. Once only: a later tier pick is a move. */
  const PIN_THEN_TIER_MS = 1500;
  const freshPins = useRef(new Map<string, { until: number; snap: PinSnapshot }>());

  const pin = useCallback(async (id: string) => {
    const snap = pinSnapshot(id);
    const t = row(id);
    const done = latest.current.focusBar.pin(id);
    trackPinWrite(id, done);
    if (!snap.pinned && t && !isDone(t)) {
      freshPins.current.set(id, { until: Date.now() + PIN_THEN_TIER_MS, snap });
      withdrawIfRefused(done, push({ key: `pin:${id}`, result: 'visible', title: 'Pinned', ...pinBody(t, snap, 'satellite'), undo: () => restorePin(id, snap), redo: () => { void again.current?.pin(id); }, revive: { kind: 'pin', data: { id, snap } } }));
    }
    await done;
    // The tier pick follows the pin's answer: its moment starts now, however slow that was.
    const fresh = freshPins.current.get(id);
    if (fresh) fresh.until = Date.now() + PIN_THEN_TIER_MS;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [push]);

  const pinToTier = useCallback(async (id: string, tier: FocusTier) => {
    const snap = pinSnapshot(id);
    const t = row(id);
    if (t && !snap.pinned && isDone(t)) return;
    freshPins.current.delete(id);
    let pending = true;
    let undone = false;
    let settleUndo = () => {};
    const withdraw = push({
      key: `pin:${id}`, result: 'visible', title: `${snap.pinned ? 'Moved to' : 'Pinned to'} ${tierName(tier)}`,
      ...pinBody(t, snap, tier), undo: () => {
        if (pending) {
          undone = true;
          const back: Record<string, Partial<Task>> = { [id]: { pinned: snap.pinned, focus_tier: snap.pinned ? snap.tier : undefined } };
          for (const member of snap.family ?? []) back[member.id] = { focus_tier: member.tier };
          settleUndo = latest.current.store.patchTasksLocal(back, { pending: true });
        } else restorePin(id, snap);
      },
      redo: () => { void again.current?.pinToTier(id, tier); },
      revive: { kind: 'pin', data: { id, snap } },
    });
    try {
      await latest.current.focusBar.setTierBulk([id], tier, (message) => {
        withdraw();
        latest.current.notify({ title: 'Action failed', body: message, kind: 'operation-error', severity: 'error', toastReason: 'failure', persistent: false, dedupKey: `pin-failed:${id}` });
      });
    } catch { withdraw(); }
    finally {
      pending = false;
      settleUndo();
      // Undo cannot reach the server ahead of the write it undoes.
      if (undone) restorePin(id, snap);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [push]);

  const unpin = useCallback(async (id: string) => {
    const snap = pinSnapshot(id);
    const t = row(id);
    const done = latest.current.focusBar.unpin(id);
    trackPinWrite(id, done);
    freshPins.current.delete(id);
    if (snap.pinned) {
      // An unpinned task leaves the pinned list and the Focus views it sat in: its Undo stays on a toast.
      withdrawIfRefused(done, push({ key: `pin:${id}`, result: 'hidden', title: 'Unpinned', ...pinBody(t, snap, null), undo: () => restorePin(id, snap), redo: () => { void again.current?.unpin(id); }, revive: { kind: 'pin', data: { id, snap } } }));
    }
    await done;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [push]);

  const setTier = useCallback(async (id: string, tier: FocusTier, newPinnedOrder?: string[]) => {
    const snap = pinSnapshot(id);
    const t = row(id);
    const done = latest.current.focusBar.setTier(id, tier, newPinnedOrder);
    trackPinWrite(id, done);
    // A reorder inside the same tier is a drag, not an action to announce.
    if (!snap.pinned || snap.tier !== tier) {
      const pinned = freshPins.current.get(id);
      const fresh = !!pinned && pinned.until > Date.now();
      freshPins.current.delete(id);
      withdrawIfRefused(done, push({
        key: `pin:${id}`,
        result: 'visible',
        // Picking the group of a task just pinned is one gesture with the pin (TaskKebabMenu).
        merge: fresh,
        title: `${!snap.pinned || fresh ? 'Pinned to' : 'Moved to'} ${tierName(tier)}`,
        ...pinBody(t, snap, tier),
        undo: () => restorePin(id, snap),
        // A merged entry was a pin and its group: its redo is both again.
        // The pins' order as it is now, not as it was then (others may have moved since).
        redo: () => { void (fresh ? again.current?.pinToTier(id, tier) : again.current?.setTier(id, tier)); },
        // A merged entry undoes to before the pin (the stack keeps the pin's undo).
        revive: { kind: 'pin', data: { id, snap: fresh ? pinned!.snap : snap } },
      }));
    }
    await done;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [push]);

  // ── Delete (held for the undo window) ──
  /** The server's scheduled delete taken back, a few tries over a few seconds (the server
   *  deletes it about 30 s on): the person is told when it could not be. */
  const takeBackScheduledDelete = async (id: string, heldAt: number) => {
    // Until one gets through, a page that goes sends it again as it goes (onLeave).
    takingBack.current.set(id, heldAt);
    for (const wait of [0, 1000, 3000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (takingBack.current.get(id) !== heldAt) return;
      try { await cancelScheduledDeletes([id], heldAt); if (takingBack.current.get(id) === heldAt) takingBack.current.delete(id); return; } catch { /* try again */ }
    }
    if (takingBack.current.get(id) === heldAt) takingBack.current.delete(id);
    latest.current.notify({ kind: 'operation-error', severity: 'error', toastReason: 'failure', persistent: false, dedupKey: `undo-delete-failed:${id}`,
      title: 'Could not undo the delete', body: 'The server could not be reached, so it will still delete this task.' });
  };

  /** Undone deletes whose cancel has not reached the server yet (id -> its held_at). */
  const takingBack = useRef(new Map<string, number>());
  /** Held deletes and their options, until each is undone or sent. */
  const heldDeletes = useRef(new Map<string, { force?: boolean; heldAt: number }>());
  const isDeleteHeld = useCallback((id: string) => heldDeletes.current.has(id), []);
  const deleteHooks = useRef(new Set<(id: string) => ((why: 'undo' | 'refused') => void) | void>());
  const onDelete = useCallback((hook: (id: string) => ((why: 'undo' | 'refused') => void) | void) => {
    deleteHooks.current.add(hook);
    return () => { deleteHooks.current.delete(hook); };
  }, []);
  const deleteTask = useCallback((id: string, opts?: { force?: boolean }) => {
    const s = latest.current.store;
    // Already on its way out (a second menu on the hidden task): one DELETE, at the end.
    if (heldDeletes.current.has(id)) return;
    const t = row(id);
    if (!t) { void s.deleteTask(id, opts); return; }
    const heldAt = Date.now();
    heldDeletes.current.set(id, { ...opts, heldAt });
    takingBack.current.delete(id);
    s.hideTasks([id]);
    // The server holds it too, from now: a browser that quits or crashes inside the window (no
    // pagehide) still has it deleted, once the window and the time a reload takes are over.
    void batchDeleteTasks([id], { ...(opts?.force ? { force: true } : {}), delayMs: UNDO_WINDOW_MS + RETURN_WITHIN_MS, heldAt }).catch(() => {});
    const putBack = [...deleteHooks.current].map((hook) => hook(id)).filter((f): f is (why: 'undo' | 'refused') => void => typeof f === 'function');
    push({
      key: `delete:${id}`,
      result: 'hidden',
      title: 'Task deleted',
      body: t.title,
      // A reload keeps it held: the page hands it to the server as it goes (onLeave).
      revive: { kind: 'delete', data: { id, heldAt, ...(opts?.force ? { force: true } : {}) } },
      redo: () => again.current?.deleteTask(id, opts),
      undo: () => {
        heldDeletes.current.delete(id);
        latest.current.store.unhideTasks([id]);
        for (const f of putBack) f('undo');
        void takeBackScheduledDelete(id, heldAt);
      },
      // The row leaves the full list in the same frame as it stops being hidden; a
      // refusal (a live session's 409) refetches and the row comes back.
      commit: () => {
        heldDeletes.current.delete(id);
        // Refused (a live session's 409): the row comes back with the refetch, and what went
        // with it (its column) comes back too.
        // The server's own hold is taken back too: what is shown is what stays.
        void latest.current.store.deleteTask(id, opts).then((ok) => {
          if (ok) return;
          for (const f of putBack) f('refused');
          void takeBackScheduledDelete(id, heldAt);
        });
        latest.current.store.unhideTasks([id]);
      },
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [push]);

  // ── Reload: the Undos with a reviver come back for the time they had left ──
  const revivers = useRef(new Map<string, UndoReviver>());
  const waiting = useRef<PersistedUndo[]>([]);
  const reviveWaiting = useCallback(() => {
    const now = Date.now();
    waiting.current = waiting.current.filter((saved) => {
      const reviver = revivers.current.get(saved.kind);
      // A kind whose page part has not mounted yet waits for it, a while.
      if (!reviver) return now - saved.savedAt < RETURN_WITHIN_MS;
      const rebuilt = reviver(saved.data);
      if (rebuilt) {
        push({ key: saved.key, result: saved.result ?? 'hidden', title: saved.title, ...(saved.body ? { body: saved.body } : {}), ...rebuilt, revive: { kind: saved.kind, data: saved.data }, windowMs: saved.leftMs });
      }
      return false;
    });
  }, [push]);
  const registerReviver = useCallback((kind: string, reviver: UndoReviver) => {
    revivers.current.set(kind, reviver);
    reviveWaiting();
    return () => { if (revivers.current.get(kind) === reviver) revivers.current.delete(kind); };
  }, [reviveWaiting]);
  useEffect(() => {
    const builtIn: Array<[string, UndoReviver]> = [
      ['phase', (data) => {
        const d = data as { id?: string; nowDone?: boolean; before?: PhaseSnapshot };
        return d.id && d.before && typeof d.nowDone === 'boolean' ? { undo: phaseUndo(d.id, d.nowDone, d.before) } : null;
      }],
      ['snooze', (data) => {
        const d = data as { id?: string; before?: string };
        return d.id && typeof d.before === 'string' ? { undo: () => { void latest.current.store.update(d.id!, { start_date: d.before! }); } } : null;
      }],
      ['pin', (data) => {
        const d = data as { id?: string; snap?: PinSnapshot };
        return d.id && d.snap ? { undo: () => restorePin(d.id!, d.snap!) } : null;
      }],
      // A delete the page before handed to the server as it went: hidden again, the Undo takes
      // the server's delete back, and the end of the window sends it now.
      ['delete', (data) => {
        const d = data as { id?: string; force?: boolean; heldAt?: number };
        if (!d.id) return null;
        const id = d.id;
        const heldAt = typeof d.heldAt === 'number' ? d.heldAt : Date.now();
        const opts = d.force ? { force: true } : undefined;
        heldDeletes.current.set(id, { ...opts, heldAt });
        latest.current.store.hideTasks([id]);
        return {
          undo: () => {
            heldDeletes.current.delete(id);
            latest.current.store.unhideTasks([id]);
            void takeBackScheduledDelete(id, heldAt);
          },
          commit: () => {
            heldDeletes.current.delete(id);
            void latest.current.store.deleteTask(id, opts).then((ok) => { if (!ok) void takeBackScheduledDelete(id, heldAt); });
            latest.current.store.unhideTasks([id]);
          },
        };
      }],
    ];
    const off = builtIn.map(([kind, reviver]) => registerReviver(kind, reviver));
    return () => { for (const f of off) f(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registerReviver, phaseUndo]);

  // mod+z from anywhere, and the held deletes go out when the page does.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const chord = e.repeat ? null : historyKeyApplies(e, active);
      if (!chord) return;
      // A dialog or a menu over the page owns its keys: nothing is undone behind it.
      if (hasActiveModalOverlay() || hasOpenOverlayLayer() || document.querySelector('.wn-context-menu, .task-kebab-menu, [role="menu"]')) return;
      if (chord === 'redo') {
        if (!stack.hasRedo()) {
          const inText = !!active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT');
          if (!inText) latest.current.notify({ kind: 'hint', severity: 'info', toastReason: 'failure', title: 'Nothing to redo', dedupKey: 'undo:nothing', persistent: false, durationMs: 1800 });
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (undoneToast.current) latest.current.dismissToast(undoneToast.current);
        stack.redoLatest();
        return;
      }
      if (!stack.hasLive()) {
        // Outside any text box the key would do nothing at all: say so.
        const inText = !!active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT');
        if (!inText) {
          latest.current.notify({ kind: 'hint', severity: 'info', toastReason: 'failure', title: 'Nothing to undo', dedupKey: 'undo:nothing', persistent: false, durationMs: 1800 });
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      // What it took back is on screen; only an Undo that found its target changed says so.
      const newest = Math.max(...[...live.current.keys()]);
      const undone = live.current.get(newest)?.entry;
      const said = undoneSeq.current;
      if (stack.undoLatest() && undone && undoneSeq.current === said) latest.current.showUndone(undone, lastUndo.current);
    };
    const save = (): boolean => {
      const now = Date.now();
      return saveUndos(sessionStorageOrUndefined(), [...live.current.entries()]
        .map(([handle, v]) => ({ v, left: stack.timeLeft(handle) }))
        .filter(({ v, left }) => v.entry.revive && left > 0)
        .map(({ v, left }): PersistedUndo => ({
          kind: v.entry.revive!.kind, data: v.entry.revive!.data, key: v.entry.key, title: v.entry.title,
          result: v.entry.result, ...(v.entry.body ? { body: v.entry.body } : {}), leftMs: left, savedAt: now,
        })));
    };
    const revive = () => {
      waiting.current.push(...takeUndos(sessionStorageOrUndefined(), Date.now()));
      reviveWaiting();
    };
    revive();
    // Back from the page cache: the stack was emptied as the page went.
    const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) revive(); };
    const onLeave = () => {
      const kept = save();
      // The held deletes go to the server, which deletes them once their window (and the time
      // a reload takes) is over: a page that comes back revives their Undo and takes them back
      // or sends them at its end; a tab that never comes back loses nothing it was promised.
      // As batch POSTs: WebKit cancels a DELETE sent as the page goes, keepalive or not, while
      // a POST lives on (page-exit-writes.spec.ts).
      const left = (id: string) => {
        for (const [handle, v] of live.current) if (v.entry.key === `delete:${id}`) return stack.timeLeft(handle);
        return 0;
      };
      // One that will not come back (too little left to show, or nothing could be saved) goes now.
      const groups = new Map<string, { ids: string[]; force: boolean; heldAt: number; delayMs: number }>();
      for (const [id, o] of heldDeletes.current) {
        const l = left(id);
        const delayMs = kept && l >= MIN_REVIVE_LEFT_MS ? l + RETURN_WITHIN_MS : 0;
        const key = `${!!o.force}|${o.heldAt}|${delayMs}`;
        const g = groups.get(key) ?? { ids: [], force: !!o.force, heldAt: o.heldAt, delayMs };
        g.ids.push(id);
        groups.set(key, g);
      }
      for (const id of heldDeletes.current.keys()) stack.drop(`delete:${id}`);
      heldDeletes.current.clear();
      for (const g of groups.values()) {
        void batchDeleteTasks(g.ids, { ...(g.force ? { force: true } : {}), ...(g.delayMs ? { delayMs: g.delayMs } : {}), heldAt: g.heldAt }).catch(() => {});
      }
      // An Undo whose cancel has not got through: sent again now, as the page goes.
      for (const [id, heldAt] of takingBack.current) void cancelScheduledDeletes([id], heldAt).catch(() => {});
      takingBack.current.clear();
      stack.commitAll();
    };
    const onShown = () => { if (document.visibilityState === 'visible') stack.sweep(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onShown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onShown);
      // As when the page goes: the effect running again (StrictMode, a remount) revives them
      // rather than losing them to the commit, held deletes included.
      onLeave();
    };
  }, [stack, reviveWaiting]);

  again.current = { setPhase, toggleComplete, setStartDate, pin, pinToTier, unpin, setTier, deleteTask };

  const value = useMemo<TaskUndo>(
    () => ({ push, drop, notUndone, notNow, setPhase, restorePhase, registerReviver, noteCompleted, toggleComplete, setStartDate, pin, pinToTier, unpin, setTier, deleteTask, isDeleteHeld, onDelete }),
    [push, drop, notUndone, notNow, setPhase, restorePhase, registerReviver, noteCompleted, toggleComplete, setStartDate, pin, pinToTier, unpin, setTier, deleteTask, isDeleteHeld, onDelete],
  );
  return <TaskUndoContext.Provider value={value}>{children}</TaskUndoContext.Provider>;
}

function sessionStorageOrUndefined(): Storage | undefined {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage; } catch { return undefined; }
}

/** The undoable actions, or null outside the app shell (pop-out windows have none). */
export function useTaskUndo(): TaskUndo | null {
  return useContext(TaskUndoContext);
}

/** Complete, phase and delete for any surface that shows tasks: through the Undo stack in the
 *  app (each gets its toast and mod+z), straight to the store where there is none (a pop-out).
 *  A surface never takes these from the task store itself (tests/web/undo-surfaces-ratchet.test.ts). */
export function useUndoableTaskActions(): {
  toggleComplete: (id: string, drawnDone: boolean) => void;
  setPhase: (id: string, phase: string) => void;
  deleteTask: (id: string) => void;
} {
  const undo = useContext(TaskUndoContext);
  const store = useTasksContext();
  const toggleComplete = useCallback((id: string, drawnDone: boolean) => {
    if (undo) undo.toggleComplete(id, drawnDone); else void store.toggleComplete(id, drawnDone);
  }, [undo, store]);
  const setPhase = useCallback((id: string, phase: string) => {
    if (undo) undo.setPhase(id, phase); else void store.setPhase(id, phase);
  }, [undo, store]);
  const deleteTask = useCallback((id: string) => {
    if (undo) undo.deleteTask(id); else void store.deleteTask(id);
  }, [undo, store]);
  return useMemo(() => ({ toggleComplete, setPhase, deleteTask }), [toggleComplete, setPhase, deleteTask]);
}
