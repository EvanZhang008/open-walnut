/**
 * The kept verdicts on cards already waiting on him (`NodeAudit.whole`): whether a card carries what
 * it refers to, kept by its signature. The retired thread check wrote them; the owed read takes such a
 * verdict as its own for that card version (card-owed-doors.ts threadMark). And which of a node's
 * cards wait on him (waitingCards), the cards the owed read reads.
 */
import type { OrgThread } from './threads-model.js';
import { snoozedNow } from './thread-view.js';
import { isOpen, notItsWords } from './thread-audit-rules.js';

/** One card's kept verdict: its signature, when, and what it refers to that is not on it (none: whole). */
export interface WholeMark { sig: string; at: string; missing?: string }

/** A kept mark as read, or null when malformed. Pure. */
export function normalizeWholeMark(raw: unknown): WholeMark | null {
  const m = raw as WholeMark | null;
  if (!m || typeof m !== 'object' || typeof m.sig !== 'string' || typeof m.at !== 'string' || Number.isNaN(Date.parse(m.at))) return null;
  return { sig: m.sig, at: m.at, ...(typeof m.missing === 'string' && m.missing ? { missing: m.missing } : {}) };
}

/** The node's cards waiting on him: its own words, open, in needs, not put aside now. Pure. */
export function waitingCards(own: readonly OrgThread[], now: number): OrgThread[] {
  return own.filter((t) => isOpen(t) && t.state === 'needs' && !notItsWords(t) && !snoozedNow(t, now));
}
