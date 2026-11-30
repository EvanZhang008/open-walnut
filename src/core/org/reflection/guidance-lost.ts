/**
 * What a team guidance lost outside the reflection's own writes, said back to its node once (2026-11-30 audit: a VP
 * kept a line the step check had named, and about 16 hours later a subagent it sent to shorten the file dropped
 * it with nobody judging). The mark is the file as a pass last saw it, with the reflection's own writes applied
 * as they happen (state.ts applyOwnGuidanceWrite): what else left was rewritten away by the node, an agent of its
 * or the user. Who it was is not known, so nothing is put back: the node is told which sentences no line holds now
 * (agent-memory-keep.ts rewriteLeft: a line merged or said shorter still holds its sentence). Lines the reflection
 * asked the node to change (the step check, the alignment with his rules) are never asked back.
 */
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { rewriteLeft } from '../../sessions/agent-memory-keep.js';
import { sessionNowOf } from './candidates.js';
import { normalizeForQuote } from './judge.js';
import { gatedByWords } from './step-gate.js';
import { guidanceFileOf, readGuidanceStrict } from './records.js';
import { readReflectionState, updateReflectionState } from './state.js';
import type { TidyDeps } from './guidance-tidy.js';

/** Lines kept as the mark. */
const SEEN_LINES_MAX = 200;

/** The file as this pass leaves it becomes the mark the next pass compares with. */
export async function markGuidanceSeen(nodeId: string, nowMs: number): Promise<void> {
  const lines = await readGuidanceStrict(nodeId);
  // A file that cannot be read now says nothing: the mark stays as it was.
  if (!lines) return;
  await updateReflectionState(nodeId, (s) => {
    s.guidanceSeen = { at: new Date(nowMs).toISOString(), lines: lines.slice(0, SEEN_LINES_MAX).map((l) => l.text) };
  }, nowMs);
}

/** The note that names what left: `named` are lines the step check had named, never to come back as they were. Pure. */
export function lostNote(file: string, since: string, left: readonly string[], named: readonly string[] = []): string {
  return [
    ...(left.length ? [
      `Since ${since}, your team guidance lost ${left.length === 1 ? 'this sentence' : 'these sentences'}, and not by the reflection (no line of it holds ${left.length === 1 ? 'it' : 'them'} now):`,
      ...left.map((x) => `- ${x}`),
      `If a rewrite of yours (or a subagent shortening the file) left out one that is still valid, put it back in ${file}. One you or the user dropped on purpose stays out.`,
    ] : []),
    ...(named.length ? [
      `${left.length ? 'It also lost' : `Since ${since}, your team guidance lost`} ${named.length === 1 ? 'a line' : 'lines'} the step check had named to you: ${named.map((x) => `"${x}"`).join('; ')}. ${named.length === 1 ? 'It stays' : 'They stay'} out as written; if its rule is still wanted, write it again within the user's own rules.`,
    ] : []),
    'This is your team\'s routine upkeep: do it yourself, and do not report it to the user. No reply is needed.',
  ].join('\n');
}

/**
 * At a pass's start: tell the node what its guidance lost since the mark. The mark moves to the file as it is
 * once told, or when nothing left; a note that could not go is tried again on the next pass. True when told.
 */
export async function tellLostGuidance(node: Task, deps: Pick<TidyDeps, 'send' | 'confirmSend' | 'currentSession'>, nowMs: number): Promise<boolean> {
  const state = await readReflectionState(node.id, nowMs);
  const seen = state.guidanceSeen;
  const lines = await readGuidanceStrict(node.id);
  if (!lines) return false;
  if (!seen) { await markGuidanceSeen(node.id, nowMs); return false; }
  // A line the step check named is never asked back as it was: its leaving is said apart. One the alignment
  // with his rules asked the node to change is not named at all.
  const toldHeld = new Set(state.linesHeldTold ?? []);
  const aligned = new Set((state.alignLog ?? []).map((a) => normalizeForQuote(a.line)));
  const isHeld = (t: string) => toldHeld.has(normalizeForQuote(t)) || !!gatedByWords(t);
  const kept = new Set(lines.map((l) => normalizeForQuote(l.text)));
  const before = seen.lines.filter((t) => !aligned.has(normalizeForQuote(t)));
  const out = rewriteLeft(before.filter((t) => !isHeld(t)).join('\n'), lines.map((l) => l.text).join('\n'));
  // A line with his own words that left is named whole (rewriteLeft guards it apart from the sentences).
  const left = [...out.guarded.map((g) => g.replace(/^[-*]\s+/, '')), ...out.dropped];
  const named = before.filter((t) => isHeld(t) && !kept.has(normalizeForQuote(t))).map((t) => t.slice(0, 240));
  if (!left.length && !named.length) { await markGuidanceSeen(node.id, nowMs); return false; }
  const sessionId = await sessionNowOf(node, deps);
  if (deps.confirmSend && !['ok', 'session_changed', true].includes(await deps.confirmSend(node, node, sessionId).catch(() => false))) return false;
  const ok = await deps.send(node, lostNote(guidanceFileOf(node.id), seen.at, left, named), `Team guidance: ${left.length + named.length} line(s) left it`).catch(() => false);
  // Said once: the mark moves to the file as it is now, so the same loss is not named again.
  if (ok) {
    await markGuidanceSeen(node.id, nowMs);
    log.task.info('reflection: the node was told what its guidance lost', { nodeId: node.id, left: left.length, named: named.length });
  }
  return ok;
}
