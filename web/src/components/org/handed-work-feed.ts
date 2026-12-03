/**
 * The web's reader of the handed work (core/org/thread-at-work.ts setHandedWorkRead; review round 2,
 * F1): every reader of the reply clock on this page that holds no list of tasks (the lists' sight
 * rule, the counts, the top of a chat) asks the task store's list as it is on screen, through the
 * one rule, handedWorkOf. The lookup is built once per list. Mounted by the task store's provider.
 */
import { useEffect } from 'react';
import { handedWorkOf, setHandedWorkRead, type HandedWorkOf } from '@open-walnut/thread-groups';
import type { Task } from '@open-walnut/core';

export function useHandedWorkFeed(rows: { latest: readonly Task[] }): void {
  useEffect(() => {
    let built: { from: readonly Task[]; work: HandedWorkOf } | null = null;
    setHandedWorkRead(() => {
      if (built?.from !== rows.latest) built = { from: rows.latest, work: handedWorkOf(rows.latest) };
      return built.work;
    });
    return () => setHandedWorkRead(() => undefined);
  }, [rows]);
}
