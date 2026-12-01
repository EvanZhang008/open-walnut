/**
 * Threads only (experiment threads_modes; ThreadsOnlyView): what the bottom box just sent, so the
 * view can fly each message into the thread Walnut filed it under (2026-11-30, the user: "when I
 * talk it creates a thread ... ideally with an animation, merged straight into another one"). The
 * box never names a thread: every message is filed by subject, and a decision card is answered only
 * by its own controls (2026-11-20, the user: plain typing is never an answer to a thread).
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
  /** The threads that were there when it was sent: a thread not among them is a new one. */
  known: ReadonlySet<string>;
}

let nextId = 1;
let sends: readonly OnlySend[] = [];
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

/** The sends as they are now (outside React: a view's cleanup). */
export function onlySendsNow(): readonly OnlySend[] {
  return sends;
}

export function useOnlySends(): readonly OnlySend[] {
  return useSyncExternalStore(subscribe, () => sends);
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The thread a send was filed under, once the list shows it: the one holding its words, filed after it was sent. */
export function filedUnder<T extends { id: string; opener?: unknown; messages: readonly { text: string; at: string; via?: string }[] }>(send: OnlySend, threads: readonly T[]): T | null {
  const words = norm(send.text);
  if (!words) return null;
  for (const t of threads) {
    if (t.messages.some((m) => norm(m.text) === words && Date.parse(m.at) >= send.at - 30_000)) return t;
  }
  // Filed with words Walnut wrapped on the way (a quote, an attachment line): a thread that was not
  // there when it was sent, opened by his chat message from then that holds these words. Never
  // another send's thread, nor one a mail or the node opened (2026-12-01 review: a second send matched
  // the first one's new thread and lost its card).
  for (const t of threads) {
    const first = t.messages[0];
    if (send.known.has(t.id) || t.opener || !first || first.via !== 'chat' || Date.parse(first.at) < send.at - 30_000) continue;
    const had = norm(first.text);
    if (had.includes(words)) return t;
  }
  return null;
}
