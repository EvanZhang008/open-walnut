/**
 * He sent the card on himself: since the row `was` a message of his came onto the thread that nothing answers yet, or his
 * Acknowledge, and it waits on its task now. Read from the thread, so any way his words go counts: a card's own Send goes
 * over the chat's socket, the phone's and another tab's never pass this page (2026-12-24: only this page's HTTP writes
 * were known, and the card he had answered stayed under Needs you, saying "Working"). A card that comes back to him
 * (`needs`, `answered`) is its task's doing. A message a merge or a split brought, or one filed here only for its time, is
 * not his word on this card. Pure.
 */
import { uncheckedJoin } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';

export function sentOnSince(was: OrgThread, now: OrgThread): boolean {
  if (was === now || now.state === 'needs' || now.state === 'answered') return false;
  if (now.ackedAt && now.ackedAt !== was.ackedAt) return true;
  const had = new Set(was.messages.map((m) => m.id));
  return now.messages.some((m) => !had.has(m.id) && !m.answer && !m.mergedFrom && m.via !== 'split' && !uncheckedJoin(m));
}
