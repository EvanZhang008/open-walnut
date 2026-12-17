/**
 * Whether the task lists draw the cards under a row (RowAsks): its own module, so the Display menu
 * reads the switch without loading the cards.
 */
import type { Task } from '@open-walnut/core';
import { askThreadOf } from '@open-walnut/user-status';
import { useExperimental } from '@/hooks/useExperimental';
import { isBoolean, usePageView } from '@/utils/view-memory';

/**
 * Experiment task_list_cards_hidden (Evan, 2026-12-17: "shoudl be default hide ok, only if user
 * enable", "I thik it is so messy"): the lists show rows only until "Show thread cards" in the
 * Display menu is on. `available` says whether the menu offers the switch (the experiment is on);
 * with it off every row shows its cards, as before.
 */
export function useRowCardsSwitch(): { available: boolean; shown: boolean; setShown(on: boolean): void } {
  const available = useExperimental('task_list_cards_hidden');
  const [on, setOn] = usePageView('tasks', 'rowCards', false, isBoolean);
  return { available, shown: !available || on, setShown: setOn };
}

/** Whether the row has anything for the user under it (a done task has none). */
function hasAsks(task: Task, isDone: boolean): boolean {
  return !isDone && (!!task.user_status?.actions?.length || !!askThreadOf(task.user_status));
}

/**
 * Whether the row draws its asks under it: it has some, and the lists show cards. The only way a
 * list asks this (tests/web/row-cards-switch-guard.test.ts): a row whose cards are hidden reads
 * as a row with none, so its Needs you line comes back in their place.
 */
export function useRowHasAsks(task: Task, isDone: boolean): boolean {
  return useRowCardsSwitch().shown && hasAsks(task, isDone);
}
