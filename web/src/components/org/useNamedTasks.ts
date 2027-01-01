/**
 * The rows of the tasks a thread card names (its node, its chips, its deadline, their links), for a
 * card that must not read the whole task list: that list changes on every task write anywhere
 * (tests/web/tasks-context-readers-ratchet.test.ts). Read by the card above a chat (TopThread) and
 * by each card's artifacts (components/artifacts/useArtifacts.ts).
 */
import type { Task } from '@open-walnut/core';
import { useStoreTasks } from '@/contexts/TasksContext';

const NO_IDS: readonly string[] = [];

/** Re-renders only when one of the named rows changes (the same array is kept otherwise). */
export function useNamedTasks(ids: readonly string[] | undefined): readonly Task[] {
  return useStoreTasks(ids ?? NO_IDS);
}
