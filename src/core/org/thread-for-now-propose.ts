/**
 * Walnut's read that a thread of his message is an open thread's subject (the status answer:
 * thread-for-now.ts proposeRead) is a proposal to the session, never a merge (2026-12-16: a wrong SAME merged his new question
 * into another open thread 54 seconds after it was filed, with no word from the session, and the
 * session's own title and apart then landed on the wrong thread; his rule: the chat agent files his
 * messages, Walnut only proposes, unsure is never a merge).
 *
 * Walnut tells the session which thread it filed his message in, which open thread it reads it as
 * the subject of, and the two lines that answer it (proposalWords). The words ride the session's
 * next message (status-riding.ts rideLine, one item per thread under the key the old "told
 * afterwards" line used) as a line that asks its word: under their own head after the status note's
 * close, so "nothing above asks you to act" stays true of the status lines (review 2026-12-16: under
 * that close a session could read the proposal as news). Nothing starts a turn. The session's answer
 * goes through the doors that already exist: its thread_update merge_into joins it; its line
 * with apart="<why>" keeps it apart, and the reason is recorded on the thread
 * (thread-for-now.ts apartOverWalnut reads proposalOf). Until then, and if it never answers, his
 * message stays its own card. A line of the session that places the thread takes the proposal back
 * (settleProposals), so a session that already placed it is told nothing more.
 *
 * Proposals live in memory for three days (an unread riding item's age): after a restart an apart line answering one is not
 * recorded as the thread's reason (the card stays its own all the same; a merge line still joins).
 */
import { CARD_STATES, cardTagLine, type CardState, type CardTag } from '../../lib/card-tag.js';
import { joinWords } from './thread-agent-files-switch.js';
import type { OrgThread } from './threads-model.js';

/** The longest reason a proposal carries. */
export const PROPOSAL_WHY_MAX = 160;

/** The riding item of one proposal: one per thread, so a session is told once per thread. */
export const proposalKey = (threadId: string): string => `thread-for-now:${threadId}`;

interface Proposal { into: string; sid: string; at: number }
const proposals = new Map<string, Proposal>();
const keyOf = (taskId: string, threadId: string): string => `${taskId}\n${threadId}`;
/** As long as an unread riding item is kept (status-riding.ts RIDE_MAX_MS). */
const KEEP_MS = 3 * 24 * 60 * 60_000;

/**
 * What the session reads: the thread Walnut filed his message in, the open thread it reads it as
 * the subject of (with its reason), and the two ways that answer it. Pure.
 */
export function proposalWords(t: Pick<OrgThread, 'id' | 'title' | 'state'>, into: Pick<OrgThread, 'id' | 'title'>, why = ''): string {
  const state: CardState = (CARD_STATES as readonly string[]).includes(t.state) && t.state !== 'needs' ? t.state as CardState : 'answered';
  const line = cardTagLine(t.id, state);
  const join = joinWords(t.id, into.id, true);
  // Replaced by function, so the text goes in literally (tests/unit/literal-replacement-ratchet.test.ts).
  const apart = line.replace(/\/>$/, () => ' apart="<why>"/>');
  const reason = why.trim().replace(/\s+/g, ' ').slice(0, PROPOSAL_WHY_MAX);
  const head = `- Walnut filed his message in ${t.id} ${JSON.stringify(t.title)}; its check reads it as the subject of the open thread ${into.id} ${JSON.stringify(into.title)}${reason ? ` (${reason})` : ''}. It stays its own card until you say. `;
  // The join is a call, never words of the reply (joinWords).
  return `${head}The same subject: call ${join}; another subject: ${apart}.`;
}

/** Tell the session what Walnut read, riding its next message as a line that asks its word; remember it for the session's answer. Answers whether it rides. */
export async function proposeJoin(taskId: string, sessionId: string, t: OrgThread, into: OrgThread, why = '', now = Date.now()): Promise<boolean> {
  const { rideLine } = await import('../sessions/status-riding.js');
  if (!rideLine(sessionId, proposalKey(t.id), proposalWords(t, into, why), now, undefined, undefined, undefined, true)) return false;
  proposals.set(keyOf(taskId, t.id), { into: into.id, sid: sessionId, at: now });
  return true;
}

/** The open thread Walnut proposed `threadId` join, while the proposal stands. */
export function proposalOf(taskId: string, threadId: string, now = Date.now()): string | undefined {
  const k = keyOf(taskId, threadId);
  const p = proposals.get(k);
  if (p && now - p.at > KEEP_MS) { proposals.delete(k); return undefined; }
  return p?.into;
}

/**
 * After a turn end read the session's lines (`lines`, as they name threads now) and wrote what they
 * placed: a proposal whose thread a line placed (its merge, its under=, its apart with a reason) or
 * that is no longer an open card of its own is answered; its words, if not told yet, are taken
 * back. Never throws.
 */
export async function settleProposals(taskId: string, lines: readonly CardTag[], threads: readonly OrgThread[], placed: (c: CardTag) => boolean): Promise<void> {
  const mine = [...proposals].filter(([k]) => k.startsWith(`${taskId}\n`));
  if (!mine.length) return;
  const { unrideLine } = await import('../sessions/status-riding.js');
  for (const [k, p] of mine) {
    const id = k.slice(taskId.length + 1);
    const t = threads.find((x) => x.id === id);
    const gone = !t || !!t.closed || !!t.mergedInto || !!t.movedTo;
    if (!gone && !lines.some((c) => c.thread === id && placed(c))) continue;
    proposals.delete(k);
    unrideLine(p.sid, proposalKey(id));
  }
}

/** Tests: forget every proposal. */
export function resetProposalsForTests(): void {
  proposals.clear();
}
