/**
 * Threads only (experiment threads_modes; ThreadsOnlyView): what the bottom box just sent, so the
 * view can fly each message into the thread Walnut filed it under (2026-11-30, the user: "when I
 * talk it creates a thread ... ideally with an animation, merged straight into another one"), and
 * which thread the view has open, so a short remark answers the decision card he is looking at.
 * Pure but for the small store: the panel writes, the view reads.
 */
import { useSyncExternalStore } from 'react';

export interface OnlySend {
  id: number;
  sessionId: string;
  text: string;
  /** When it was sent (ms): a filed message at or after this (less a little clock skew) is it. */
  at: number;
  /** Where the bubble starts: the box's top edge, in the window. */
  from: { left: number; top: number; width: number } | null;
  /** Sent straight to this thread (a short remark on an open decision card): no guess needed. */
  threadId?: string;
  /** The threads that were there when it was sent: a thread not among them is a new one. */
  known: ReadonlySet<string>;
}

let nextId = 1;
let sends: readonly OnlySend[] = [];
const open = new Map<string, { id: string; needs: boolean } | null>();
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function noteOnlySend(send: Omit<OnlySend, 'id'>): void {
  sends = [...sends.filter((s) => Date.now() - s.at < 60_000), { ...send, id: nextId++ }];
  emit();
}

export function dropOnlySend(id: number): void {
  if (!sends.some((s) => s.id === id)) return;
  sends = sends.filter((s) => s.id !== id);
  emit();
}

export function useOnlySends(): readonly OnlySend[] {
  return useSyncExternalStore(subscribe, () => sends);
}

/** The thread the view shows on its right (or null): written by the view, read by the panel's send. */
export function setOnlyOpenThread(sessionId: string, t: { id: string; needs: boolean } | null): void {
  open.set(sessionId, t);
}
export function onlyOpenThread(sessionId: string): { id: string; needs: boolean } | null {
  return open.get(sessionId) ?? null;
}

/** Words with no subject of their own ("ok", "thanks", "好的，就这么办"): a few words, no question. */
export function isShortRemark(text: string): boolean {
  const t = text.trim();
  if (!t || /[?？]/.test(t) || t.length > 40) return false;
  return t.split(/\s+/).length <= 4;
}

/**
 * Where the bottom box sends a message: a short remark while the open card waits on his decision
 * answers that card (the design's one exception); anything else is filed by subject, as the chat's
 * box files it. Returns the thread id to send it under, or null.
 */
export function onlySendTarget(text: string, opened: { id: string; needs: boolean } | null): string | null {
  return opened?.needs && isShortRemark(text) ? opened.id : null;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The thread a send was filed under, once the list shows it: the thread it named, else the one holding its words. */
export function filedUnder<T extends { id: string; messages: readonly { text: string; at: string }[] }>(send: OnlySend, threads: readonly T[]): T | null {
  if (send.threadId) return threads.find((t) => t.id === send.threadId) ?? null;
  const words = norm(send.text);
  if (!words) return null;
  for (const t of threads) {
    if (t.messages.some((m) => norm(m.text) === words && Date.parse(m.at) >= send.at - 30_000)) return t;
  }
  return null;
}
