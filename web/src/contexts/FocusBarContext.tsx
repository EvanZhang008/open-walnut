import { createContext, use, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useFocusBar, type UseFocusBarReturn } from '@/hooks/useFocusBar';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import type { FocusTier } from '@/api/focus';

const FocusBarContext = createContext<UseFocusBarReturn | null>(null);

/**
 * The focus bar as last committed, for a reader that shows ONE task's pin: it hears every change
 * and draws only when its own task's answer changed.
 *
 * FocusBarContext's value is new on every pin, unpin, move between tiers and change of the tier
 * list, and React draws every reader of it: each open chat panel shows its own task's pin in its
 * header, so one pin ran the body of every one of them (2026-12-17). One object for the
 * provider's life, moved in the commit that changes the bar (a layout effect), so a reader that
 * does draw draws before that frame is painted.
 */
interface FocusPins {
  /** The task's tier while it is pinned, else null. */
  tierOf(taskId: string): FocusTier | null;
  subscribe(fn: () => void): () => void;
  set(bar: UseFocusBarReturn): void;
}

function createFocusPins(first: UseFocusBarReturn): FocusPins {
  let bar = first;
  const listeners = new Set<() => void>();
  return {
    tierOf: (taskId) => (bar.isPinned(taskId) ? bar.tierOf(taskId) : null),
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    set(next) {
      if (next === bar) return;
      bar = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

const FocusPinsContext = createContext<FocusPins | null>(null);

/** The bar's writes a task's own surface makes, as one object for the provider's life. */
export type FocusBarActions = Pick<UseFocusBarReturn, 'pin' | 'unpin' | 'setTier'>;
const FocusBarActionsContext = createContext<FocusBarActions | null>(null);

export function FocusBarProvider({ children }: { children: ReactNode }) {
  // useFocusBar derives everything from TasksContext — task objects' pinned /
  // focus_tier / pin_order fields are the single client-side source of truth.
  const focusBar = useFocusBar();
  // Stabilize context value: only update when focus bar STATE changes (IDs or visibility),
  // NOT when task data changes. Task[] arrays (pinnedTasks, focusTasks, etc.) always get
  // new references when `tasks` changes, which would cause a double-trigger cascade:
  // task:updated → TasksContext change → MainPage render AND FocusBarContext change →
  // MainPage render again → TodoPanel filtered recalc → setSortOrder → exceeds max depth.
  // The ID arrays are identity-stable (useStableIds), so pin/tier/order changes —
  // and only those — refresh the context. Consumers that need fresh task data
  // already get it from TasksContext.
  const value = useMemo<UseFocusBarReturn>(() => focusBar,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only IDs + tier defs + visible trigger context update
    [focusBar.pinnedIds, focusBar.focusIds, focusBar.satelliteIds,
     focusBar.customTiers, focusBar.customTiersLoaded, focusBar.customTierIds,
     focusBar.visible]);
  const [pins] = useState(() => createFocusPins(value));
  useLayoutEffect(() => { pins.set(value); }, [pins, value]);
  // The latest bar's writes behind one identity (each call runs the bar as last committed).
  const latest = useCommittedRef(focusBar);
  const [actions] = useState<FocusBarActions>(() => ({
    pin: (...a) => latest.current.pin(...a),
    unpin: (...a) => latest.current.unpin(...a),
    setTier: (...a) => latest.current.setTier(...a),
  }));
  return (
    <FocusBarActionsContext.Provider value={actions}>
      <FocusPinsContext.Provider value={pins}>
        <FocusBarContext.Provider value={value}>{children}</FocusBarContext.Provider>
      </FocusPinsContext.Provider>
    </FocusBarActionsContext.Provider>
  );
}

/**
 * One task's tier while it is pinned (undefined: not pinned, or no task), read without the bar's
 * whole value: the caller draws only when this answer changes (FocusPins above).
 */
export function useTaskPinTier(taskId: string | null | undefined): FocusTier | undefined {
  const pins = useContext(FocusPinsContext);
  if (!pins) throw new Error('useTaskPinTier must be used within FocusBarProvider');
  const read = () => (taskId ? pins.tierOf(taskId) : null);
  return useSyncExternalStore(pins.subscribe, read, read) ?? undefined;
}

/** The bar's pin, unpin and setTier, for a component that shows none of its state: it never draws for it. */
export function useFocusBarActions(): FocusBarActions {
  const actions = useContext(FocusBarActionsContext);
  if (!actions) throw new Error('useFocusBarActions must be used within FocusBarProvider');
  return actions;
}

export function useFocusBarContext(): UseFocusBarReturn {
  const ctx = useContext(FocusBarContext);
  if (!ctx) throw new Error('useFocusBarContext must be used within FocusBarProvider');
  return ctx;
}

/**
 * Null-tolerant variant for deep/shared components (kebab menus, pickers) that
 * may render outside the provider (e.g. isolated pages/tests) — they degrade to
 * "no custom tiers" instead of crashing.
 */
export function useFocusBarContextSafe(): UseFocusBarReturn | null {
  return useContext(FocusBarContext);
}

/**
 * useFocusBarContextSafe only while `shown` (a menu open on screen): `use` reads a context only in
 * the renders that call it, so closed, its component does not draw for a pin, an unpin or a tier
 * change (BulkTaskSettings, mounted in every project header of the task list).
 */
export function useFocusBarContextWhile(shown: boolean): UseFocusBarReturn | null {
  return shown ? use(FocusBarContext) : null;
}
