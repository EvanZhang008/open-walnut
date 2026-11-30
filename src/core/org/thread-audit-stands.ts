/**
 * Whether a finding of the thread check (thread-audit.ts) still stands: every card it names is open
 * as itself now. One decision, shared by every way a finding reaches a node: a pass's new note, a
 * note told again, and a note already on its way that is reviewed (thread-audit-outstanding.ts).
 *
 * 2026-11-30, real use: a note built while two cards were open waited eleven hours in the queue of
 * the host that runs the node's session, and reached it after the node had merged the two. It told
 * the node to merge a thread into an id that was that same thread. A card stands while its file
 * holds it open under its own id and no other open card took that id in (OrgThread.was); a repeat
 * stands while its two cards are two threads. Pure.
 */
import { threadIdNow, type ThreadsFile } from './threads-model.js';
import { isOpen, type AuditCard, type AuditFinding } from './thread-audit-rules.js';

/** The thread files a decision reads, by task id (a file not read is not in it). */
export type ThreadFiles = ReadonlyMap<string, Pick<ThreadsFile, 'threads'>>;

declare const STANDS: unique symbol;
/** Findings `standing` let through, against the files as read: the only findings a note is built from (thread-audit-tell.ts tell). */
export type Standing = readonly AuditFinding[] & { readonly [STANDS]: true };

/** The cards a finding names: its card, and a repeat's other one. */
export const cardsOf = (f: Pick<AuditFinding, 'thread' | 'other'>): AuditCard[] => (f.other ? [f.thread, f.other] : [f.thread]);

/** Some open card of these files lists `id` among the ids merged into it, other than a card that is `id` itself. */
function takenIn(id: string, files: ThreadFiles): boolean {
  for (const file of files.values()) {
    if (file.threads.some((t) => t.id !== id && isOpen(t) && Array.isArray(t.was) && t.was.includes(id))) return true;
  }
  return false;
}

/** One card: open as itself (true), closed, merged, moved or gone (false), or its file not read (null). */
export function cardStands(card: Pick<AuditCard, 'id' | 'taskId'>, files: ThreadFiles): boolean | null {
  const file = files.get(card.taskId);
  if (!file) return null;
  if (!file.threads.some((t) => t.id === card.id && isOpen(t))) return false;
  // Its id names another thread of its file now (a merge kept it as a record there).
  if (threadIdNow(file, card.id) !== card.id) return false;
  return !takenIn(card.id, files);
}

/** A finding: true while every card it names stands (and a repeat's two are two threads), false once one does not, null when a file was not read. */
export function findingStands(f: Pick<AuditFinding, 'kind' | 'thread' | 'other'>, files: ThreadFiles): boolean | null {
  if (f.kind === 'repeat' && (!f.other || f.other.id === f.thread.id)) return false;
  let unknown = false;
  for (const card of cardsOf(f)) {
    const s = cardStands(card, files);
    if (s === false) return false;
    if (s === null) unknown = true;
  }
  return unknown ? null : true;
}

/** The findings split by findingStands: `stand` may be told, `gone` never again, `unknown` waits for a read of its file. */
export function standing(findings: readonly AuditFinding[], files: ThreadFiles): { stand: Standing; gone: AuditFinding[]; unknown: AuditFinding[] } {
  const stand: AuditFinding[] = [];
  const gone: AuditFinding[] = [];
  const unknown: AuditFinding[] = [];
  for (const f of findings) {
    const s = findingStands(f, files);
    (s === true ? stand : s === false ? gone : unknown).push(f);
  }
  return { stand: stand as unknown as Standing, gone, unknown };
}
