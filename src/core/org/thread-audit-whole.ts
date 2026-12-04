/**
 * The thread check's read of the cards already waiting on him (thread-audit.ts, finding `offcard`):
 * a card a node wrote before the write-time check (card-whole.ts), or one that passed it while the
 * model gave no answer, may refer to content that is not on it. Each open card of the node's own in
 * needs is judged by the same function, its verdict kept by the card's signature in the node's
 * record (`NodeAudit.whole`), so an unchanged card costs no second call; at most WHOLE_PER_PASS
 * calls a pass, the rest wait for the next. The card's own mark (`OrgThread.askRead`, card-owed.ts)
 * counts as this read's: one verdict and one telling per card version, whichever reader comes first
 * (the owed read takes this record's verdict and told the same way: card-owed-doors.ts threadMark).
 * The node is told with the call that rewrites the card; the check never rewrites it itself. Only
 * while the experiment threads_card_whole is on.
 */
import type { OrgThread } from './threads-model.js';
import { snoozedNow } from './thread-view.js';
import { cardWholeOn, judgeCardWhole, threadFace, wholeSig } from './card-whole.js';
import { isOpen, notItsWords, TELL_AGAIN_MS, type AuditFinding } from './thread-audit-rules.js';

/** Model calls one pass makes for this read. */
export const WHOLE_PER_PASS = 4;

/** One card's kept verdict: its signature, when, and what it refers to that is not on it (none: whole). */
export interface WholeMark { sig: string; at: string; missing?: string }

/** A kept mark as read, or null when malformed. Pure. */
export function normalizeWholeMark(raw: unknown): WholeMark | null {
  const m = raw as WholeMark | null;
  if (!m || typeof m !== 'object' || typeof m.sig !== 'string' || typeof m.at !== 'string' || Number.isNaN(Date.parse(m.at))) return null;
  return { sig: m.sig, at: m.at, ...(typeof m.missing === 'string' && m.missing ? { missing: m.missing } : {}) };
}

/** The node's cards this read judges: its own words, open, waiting on him, not put aside now. Pure. */
export function waitingCards(own: readonly OrgThread[], now: number): OrgThread[] {
  return own.filter((t) => isOpen(t) && t.state === 'needs' && !notItsWords(t) && !snoozedNow(t, now));
}

/**
 * The `offcard` findings of one node, the marks to keep (only its cards still waiting), and the
 * calls made. `mayCall`: asked before each call (a leader switch's stop ends the read). Never throws.
 */
export async function wholeFindings(own: readonly OrgThread[], taskId: string, kept: Readonly<Record<string, WholeMark>> | undefined, now: number, mayCall: () => boolean = () => true): Promise<{ findings: AuditFinding[]; marks: Record<string, WholeMark>; unjudged: Set<string>; calls: number; ms: number }> {
  const findings: AuditFinding[] = [];
  const marks: Record<string, WholeMark> = {};
  // Finding keys of cards this pass could not judge: a finding told on them is neither found again nor fixed.
  const unjudged = new Set<string>();
  let calls = 0;
  let ms = 0;
  const at = new Date(now).toISOString();
  // Off (experiment threads_card_whole): no card is read and nothing is found.
  if (!(await cardWholeOn())) return { findings, marks, unjudged, calls, ms };
  for (const t of waitingCards(own, now)) {
    // The plain face, no extras: the audit judges with the plain rules, which do not name them.
    const face = threadFace(t);
    const sig = wholeSig(face);
    // The card's own mark (ask-read-mark.ts: its door's read, or the owed read of card-owed.ts), one per
    // card version for both readers: told there, it is neither called nor told again here.
    const own = t.askRead?.sig === sig ? t.askRead : undefined;
    if (own?.verdict === 'missing' && own.told) { unjudged.add(`offcard:${t.id}`); continue; }
    const had = kept?.[t.id]?.sig === sig ? kept[t.id] : undefined;
    let mark = had && now - Date.parse(had.at) < TELL_AGAIN_MS ? had : undefined;
    // Its WHOLE (under either rules: the stricter ones pass less) or its plain MISSING is this read's verdict too: no second call.
    if (!mark && own && (own.verdict === 'whole' || (own.verdict === 'missing' && !own.full))) mark = { sig, at: own.at, ...(own.missing ? { missing: own.missing } : {}) };
    if (!mark && calls < WHOLE_PER_PASS && mayCall()) {
      const j = await judgeCardWhole(face, taskId, now).catch(() => null);
      if (j?.called) { calls++; ms += j.ms; }
      if (j && j.verdict !== 'unknown') mark = { sig, at, ...(j.missing ? { missing: j.missing } : {}) };
    }
    // No new verdict: the one kept for the card as it reads now still stands.
    mark ??= had;
    if (!mark) { unjudged.add(`offcard:${t.id}`); continue; }
    marks[t.id] = mark;
    if (mark.missing) findings.push({ kind: 'offcard', key: `offcard:${t.id}`, thread: { id: t.id, title: t.title, state: t.state, taskId }, why: mark.missing });
  }
  return { findings, marks, unjudged, calls, ms };
}

/**
 * The `offcard` findings about to be told whose card's own mark now says this version was told
 * (card-owed.ts told its writer while this pass ran its calls: the pass read the threads at its start).
 * One read of the node's threads, only when such a finding is about to go. Never throws.
 */
export async function offcardToldMeanwhile(taskId: string, toTell: readonly AuditFinding[], marks: Readonly<Record<string, WholeMark>>): Promise<Set<string>> {
  const out = new Set<string>();
  if (!toTell.some((f) => f.kind === 'offcard')) return out;
  const { readThreads } = await import('./threads-store.js');
  const now = new Map((await readThreads(taskId).catch(() => ({ threads: [] as OrgThread[] }))).threads.map((t) => [t.id, t] as const));
  for (const f of toTell) {
    const mark = f.kind === 'offcard' ? now.get(f.thread.id)?.askRead : undefined;
    if (mark?.verdict === 'missing' && mark.told && mark.sig === marks[f.thread.id]?.sig) out.add(f.key);
  }
  return out;
}

