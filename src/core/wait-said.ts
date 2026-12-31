/**
 * The kind word that starts a wait ("lead: the merge"), the format a status answer writes `waiting_on` in (the status lines of
 * session-hooks/builtins.ts): THE one reading of it, for each writer of a report. Its colon may be full-width when the words are CJK. Pure.
 */
import type { WaitKind } from './user-status.js';

const KIND_PREFIX_RE = /^(outside|own|task|time|machine|you|user|lead|other)\s*[:\uff1a]\s*(.+)$/i;

/** The kind `text` starts with, and what follows it; with none, the text alone. */
export function waitSaid(text: string): { kind?: WaitKind; on: string } {
  const m = KIND_PREFIX_RE.exec(text);
  if (!m) return { on: text };
  const kind = m[1]!.toLowerCase();
  return { kind: (kind === 'user' ? 'you' : kind) as WaitKind, on: m[2]!.trim() };
}

/** On whom a report waits: the kind it names, else the one its words start with (a report an older Walnut stored as written). */
export const waitKindOf = (r: { waiting_kind?: WaitKind; waiting_on?: string }): WaitKind | undefined => r.waiting_kind ?? waitSaid(r.waiting_on ?? '').kind;
