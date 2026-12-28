/**
 * The tasks a node's Threads read, and no others: each task a thread names anywhere (the task below
 * that owns it, the tasks it was handed to, the task it was asked in, a writer, a task pill in its
 * words), by its id or one of its sessions; and each task from an approval's asker up to the highest
 * named one above it, which is how a card finds the approvals its work waits on (thread-approvals.ts
 * walks that chain). Known limit: a string is read for names up to TEXT_SCAN_CAP characters, so a
 * task named only past that point of one long text shows by its id there.
 *
 * Why (2026-12-10, the Mac app's log): the Threads list took the whole task list, so every task
 * write anywhere (an agent's status line, about one every few seconds while agents work) drew the
 * list and every card again: OrgThreads was drawn in 54 of the 253 main-thread blocks of two
 * hours, 260 to 360 ms each. With this, a write of a task no thread names leaves the list as it
 * was (the same array), and the list draws only for one it names.
 */
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { useMemo, useRef } from 'react';
import { useTaskListSelect } from '@/contexts/TasksContext';
import { useApprovals } from '@/components/approvals/approvals-store';

/** A text this long is read for names up to here (a reply's words; a task name is near its pill). */
const TEXT_SCAN_CAP = 20_000;

/** The words of one thread, kept per thread object: a read that changed one thread walks only that one. */
export const wordsOf = new WeakMap<OrgThread, readonly string[]>();

function wordsOfThread(t: OrgThread): readonly string[] {
  const kept = wordsOf.get(t);
  if (kept) return kept;
  const out = new Set<string>();
  const seen = new Set<unknown>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (v.length <= 200 && !/\s/.test(v)) out.add(v);
      for (const w of v.slice(0, TEXT_SCAN_CAP).split(/[^\w-]+/)) if (w.length >= 3) out.add(w);
      return;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    for (const x of Object.values(v as Record<string, unknown>)) walk(x);
  };
  walk(t);
  const words = [...out];
  wordsOf.set(t, words);
  return words;
}

/** Every word of the threads that could name a task: whole short strings, and each word of a text. */
export function threadTaskWords(threads: readonly OrgThread[] | null | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const t of threads ?? []) for (const w of wordsOfThread(t)) out.add(w);
  return out;
}

/** The words name the task: by its id, or by one of its sessions. */
export const taskNamed = (t: Task, words: ReadonlySet<string>): boolean =>
  words.has(t.id) || (!!t.session_id && words.has(t.session_id)) || (t.session_ids ?? []).some((s) => words.has(s));

/**
 * The tasks of `tasks` the words name, and each task from an asker (`askers`, the tasks approvals
 * came from) up to the highest named task above it, in the list's order: `prev` itself when it
 * holds the same ones. A chain that meets no named task adds nothing (no card would show its
 * approval), so an approval elsewhere never brings in the roots above it, the busiest writers.
 */
export function tasksNamed(tasks: readonly Task[], words: ReadonlySet<string>, prev: readonly Task[] | undefined, askers: readonly string[] = []): readonly Task[] {
  let chain: Set<string> | null = null;
  if (askers.length) {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    chain = new Set();
    for (const a of askers) {
      const path: string[] = [];
      const seen = new Set<string>();
      // Up to the highest named task on the chain: a card's own walk (thread-approvals.ts) stops
      // only at a task its thread's work fields name, which may sit above one a reply's pill names.
      let upTo = -1;
      for (let id: string | undefined = a; id && !seen.has(id); id = byId.get(id)?.parent_task_id ?? undefined) {
        seen.add(id);
        const t = byId.get(id);
        if (t && taskNamed(t, words)) upTo = path.length;
        path.push(id);
      }
      for (let i = 0; i < upTo; i++) chain.add(path[i]!);
    }
  }
  const next = tasks.filter((t) => chain?.has(t.id) || taskNamed(t, words));
  return prev && prev.length === next.length && prev.every((t, i) => t === next[i]) ? prev : next;
}

const NONE: readonly Task[] = [];

/** The tasks `threads` read (see the top of this file), the same array until one of them changes or another is named. */
export function useThreadTasks(threads: readonly OrgThread[] | null | undefined): readonly Task[] {
  const words = useMemo(() => threadTaskWords(threads), [threads]);
  const { items, done } = useApprovals();
  // The answered ones too: a card shows one a moment after his answer (ThreadApprovals.tsx `done`).
  const askersKey = useMemo(() => {
    const ids = new Set<string>();
    for (const a of [...items.values(), ...Object.values(done)]) if (a.requester.taskId) ids.add(a.requester.taskId);
    return [...ids].sort().join('\u0001');
  }, [items, done]);
  const last = useRef<readonly Task[] | undefined>(undefined);
  return useTaskListSelect(({ tasks }) => {
    const value = tasksNamed(tasks, words, last.current, askersKey ? askersKey.split('\u0001') : []);
    last.current = value;
    return value;
  }, [words, askersKey]) ?? NONE;
}
