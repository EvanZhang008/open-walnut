/**
 * A click on a thread opens it in the place that was clicked, never in the task that owns it
 * (experiment threads_ref_cards, 2026-12-22): going to the owning task is a separate, explicit move. One
 * opener per window (org/ThreadPeek.tsx) takes every click no closer surface took: a chat row opens
 * it under its message (sessions/ChatThreadRefs.tsx), a Threads list goes to a card it has
 * (org/thread-link-in-list.ts). None set (the switch off): the caller opens it as before.
 */
export type OpenHere = (threadId: string, from: HTMLElement | null) => void;
let opener: OpenHere | null = null;

export function setThreadOpenHere(fn: OpenHere | null): void { opener = fn; }

/** Opened where `from` is; false: nothing takes it, open it as before. */
export function openThreadHere(threadId: string, from: HTMLElement | null = null): boolean {
  if (!opener) return false;
  opener(threadId, from);
  return true;
}
