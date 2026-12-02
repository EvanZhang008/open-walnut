/**
 * The script the user's Reply language setting asks for (GET /api/v1/me/reply-language,
 * src/web/routes/reply-language-v1.ts), null while the `reply_language_gate` experiment is off or
 * the setting names none. The live chat and voice mode hold a streaming reply that does not read in
 * it (src/lib/reply-language-live.ts), since the turn-end check may send that reply back.
 *
 * Read without waiting: a stream handler asks on every increment. One browser-wide copy, read
 * again in the background every few minutes; null (nothing held) until the first read lands.
 */
import { useSyncExternalStore } from 'react';
import { apiGet } from './client';
import type { Script } from '../../../src/lib/reply-language';

const REFRESH_MS = 5 * 60_000;
let script: Script | null = null;
let readAt = 0;
let reading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function refresh(): void {
  if (reading || (readAt && Date.now() - readAt < REFRESH_MS)) return;
  reading = apiGet<{ script?: Script | null; holdLive?: Script | null }>('/api/v1/me/reply-language')
    .then((r) => {
      // An older server has no holdLive: its gate's script.
      const next = (r && 'holdLive' in r ? r.holdLive : r?.script) ?? null;
      readAt = Date.now();
      if (next !== script) { script = next; for (const fn of listeners) fn(); }
    })
    .catch(() => { readAt = Date.now(); })
    .finally(() => { reading = null; });
}

/** The script to hold a streaming reply to, now (and a read in the background when the copy is old). */
export function replyHoldScript(): Script | null {
  refresh();
  return script;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The same, live in a component. */
export function useReplyHoldScript(): Script | null {
  return useSyncExternalStore(subscribe, replyHoldScript, replyHoldScript);
}

/** Test seam. */
export function setReplyHoldScriptForTest(next: Script | null): void {
  script = next;
  readAt = Date.now();
  for (const fn of listeners) fn();
}
