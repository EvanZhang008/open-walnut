/**
 * The Mac app's dictation key (the one that starts and stops dictation from any app), read and
 * changed from Settings > Voice. The app owns it (desktop/DictationBridge.swift,
 * desktop/DictationShortcut.swift): the page posts `{op}` to the `walnutDictation` handler and
 * gets a promise. A browser, and a Mac app from before 2026-12-04, has no such handler, and the
 * row does not show.
 *
 * The page keeps the last answer (here and in localStorage), so the row draws at once and the
 * Keyboard shortcuts rows know which key dictation holds without asking first.
 */
import { macAppHandlers } from '@/utils/mac-app';

export interface DictationKey {
  /** The key now, as keyboard/chords.ts writes a chord: "Cmd+Ctrl+Alt+D". */
  chord: string;
  defaultChord: string;
  isDefault: boolean;
  /** False when macOS did not give the app the key. */
  registered: boolean;
  /** Why the last change was refused; `chord` is then the key that still works. */
  error?: string;
}

export type DictationKeyRequest =
  | { op: 'get' }
  /** One key press: its chord, and the physical key (`KeyboardEvent.code`) the app registers. */
  | { op: 'set'; chord: string; code: string }
  | { op: 'reset' };

interface Handler { postMessage(message: DictationKeyRequest): Promise<unknown> }

/** The key every Mac app has until the person sets another (DictationShortcut.standard). */
const DEFAULT_CHORD = 'Cmd+Ctrl+Alt+D';
const LAST_KEY = 'walnut:dictation-key';
let known: DictationKey | null = null;

function handler(): Handler | null {
  // No window (a unit test, a worker): no app to ask.
  if (typeof window === 'undefined') return null;
  return (macAppHandlers()?.walnutDictation as Handler | undefined) ?? null;
}

/** This page runs in a Mac app that lets the dictation key be set. */
export function hasDictationKey(): boolean {
  return handler() !== null;
}

function isDictationKey(v: unknown): v is DictationKey {
  const k = v as Partial<DictationKey> | null;
  return !!k && typeof k.chord === 'string' && typeof k.defaultChord === 'string'
    && typeof k.isDefault === 'boolean' && typeof k.registered === 'boolean';
}

function lastRead(): DictationKey | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null');
    return isDictationKey(v) ? v : null;
  } catch { return null; }
}

function remember(key: DictationKey): void {
  // The refusal belongs to the request that got it, not to the key.
  known = { chord: key.chord, defaultChord: key.defaultChord, isDefault: key.isDefault, registered: key.registered };
  try { localStorage.setItem(LAST_KEY, JSON.stringify(known)); } catch { /* private mode */ }
}

/**
 * The dictation key as the app last said it, or null where there is no app to hold one. Before
 * the first answer of this page it is the last one any page got, else the key every app starts with.
 */
export function dictationKeyNow(): DictationKey | null {
  if (!hasDictationKey()) return null;
  return known ?? lastRead() ?? { chord: DEFAULT_CHORD, defaultChord: DEFAULT_CHORD, isDefault: true, registered: true };
}

/** Asks the app; rejects when there is no app to ask or its answer is not a key. */
export async function askDictationKey(request: DictationKeyRequest): Promise<DictationKey> {
  const h = handler();
  if (!h) throw new Error('The dictation shortcut is set in the Walnut Mac app.');
  const answer = await h.postMessage(request);
  if (!isDictationKey(answer)) throw new Error('The Mac app did not answer with a shortcut.');
  remember(answer);
  return answer;
}

/** Tests: forget what the app said. */
export function resetDictationKeyForTest(): void {
  known = null;
}
