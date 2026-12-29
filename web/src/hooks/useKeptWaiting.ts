import { useSyncExternalStore } from 'react';
import { keptWaiting, onKeptChange } from '@/api/kept-writes';

/**
 * Whether something he pressed or wrote waits for Walnut to be back (api/kept-writes.ts). A card shows a pick, a reply or a
 * Snooze as done at his press, so the lines that stand still over the cards say it is not there yet: the page's own line that
 * Walnut is not answering (layout/ConnectionLine.tsx, PhoneStatusRow.tsx) and a task's Threads bar, which a full-screen task
 * keeps in view while it covers that line.
 */
export const useKeptWaiting = (): boolean => useSyncExternalStore(onKeptChange, keptWaiting);
