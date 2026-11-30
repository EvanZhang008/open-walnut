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

/**
 * Words with no subject of their own ("ok", "thanks", "好的，就这么办"): every piece of it, split at
 * its punctuation, is a plain yes, no or thanks. Never a question, a / command or anything longer:
 * Chinese has no spaces, so a word count would take a whole new ask for a remark (review, 2026-11-30).
 */
const ACKS = new Set([
  'ok', 'okay', 'k', 'yes', 'yep', 'yeah', 'no', 'nope', 'sure', 'thanks', 'thank you', 'thx', 'ty', 'got it', 'sounds good',
  'go ahead', 'do it', 'agreed', 'fine', 'great', 'perfect', 'ok thanks', 'okay thanks', 'yes please', 'no thanks',
  '\u597d', '\u597d\u7684', '\u597d\u5427', '\u53ef\u4ee5', '\u884c', '\u55ef', '\u5bf9', '\u662f', '\u662f\u7684', '\u540c\u610f', '\u6536\u5230', '\u8c22\u8c22',
  '\u4e0d\u7528', '\u4e0d\u8981', '\u4e0d\u884c', '\u5c31\u8fd9\u4e48\u529e', '\u5c31\u8fd9\u6837', '\u6ca1\u95ee\u9898', '\u53bb\u505a\u5427', '\u505a\u5427',
])
export function isShortRemark(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || t.startsWith('/') || /[?\uff1f]/.test(t) || t.length > 40) return false;
  const pieces = t.split(/[\s]*[,.!;:\u3002\uff0c\uff01\uff1b\u3001~]+[\s]*/).map((x) => x.trim()).filter(Boolean);
  return pieces.length > 0 && pieces.every((x) => ACKS.has(x.replace(/\s+/g, ' ')));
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
