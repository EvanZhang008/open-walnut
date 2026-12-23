/**
 * What a team's guidance has no place for now, kept in a file of its own beside it (guidance-more.md) and never lost
 * (2026-12-23, the user's lead, for the user: "a new lesson is no longer lost because the file is full; a guidance its
 * lead tidied is not put back; not one of the user's words or rules goes missing"):
 *
 * - The lessons that wait for a place: guidance.md holds its most lines, and the merge into one of them failed. Written
 *   there the pass they were learned, newest first; the team's sessions read the newest of them in the team-guidance hint
 *   from then on (GUIDANCE_WAITING_ROOM, team-guidance-hint.ts), and each leaves the file when the backfill places it
 *   (guidance-merge.ts). On 12-21 and 12-22 five lessons of one lead stood only in its day records as "not added
 *   (file_full)", which no session reads, and one of the mistakes was made again the next day.
 * - What a rewrite by the node took out of guidance.md, word for word (state.ts setAside, guidance-lost.ts): the rewrite
 *   stands, and nothing it dropped is gone.
 *
 * Written from the reflection's own state and day records each pass, so an edit of this file changes nothing: a line is
 * put in guidance.md, or deleted there.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Task } from '../../types.js';
import { readOrgRules } from '../org-rules-store.js';
import { droppedLessons, type DroppedLesson } from './guidance-merge.js';
import { normalizeForQuote } from './judge.js';
import { ASIDE_HEAD, nearlySame, readGuidance, WAITING_HEAD, waitingFileOf } from './records.js';
import { readReflectionState, updateReflectionState } from './state.js';
import { checkCached, checkStepOf, verdictOf, type StepCheck } from './step-gate.js';

/** Waiting lessons checked for a step and listed a pass (guidance-tidy.ts asks the same ones what says them already). */
export const WAITING_READ_MAX = 80;
/** The waiting lessons no line says yet, each once (the newest wording kept). Pure. */
export function distinctWaiting(waiting: readonly string[], lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of [...waiting].reverse()) {
    if (lines.some((l) => nearlySame(l, w)) || out.some((o) => nearlySame(o, w))) continue;
    out.unshift(w);
  }
  return out;
}

/**
 * The lessons that wait for a place now: every one the day records hold as not added that is not placed (added, merged),
 * deleted by someone, said elsewhere already (guidance-tidy.ts settleCovered) or held by the step check. Each once.
 */
export async function waitingLessons(nodeId: string, texts: readonly string[], deps: { checkStep?: StepCheck }, nowMs: number): Promise<DroppedLesson[]> {
  const state = await readReflectionState(nodeId, nowMs);
  // A lesson the backfill gave up on still waits. State from before backfillGaveUp kept no such list: there
  // a backfilled lesson neither written nor merged was given up.
  const merged = new Set((state.mergedLessons ?? []).map((m) => m.lesson));
  const gaveUp = new Set(state.backfillGaveUp ?? (state.backfilled ?? []).filter((k) => !state.written.includes(k) && !merged.has(k)));
  const done = new Set([...(state.backfilled ?? []).filter((k) => !gaveUp.has(k)), ...state.removed, ...merged, ...(state.covered ?? []), ...(state.stepHeld ?? [])]);
  // Counted once each: a lesson a line already says, or one said again in other words, is not waiting
  // (2026-11-24 audit: "80 wait" counted the same lesson from several tasks and days).
  const open = (await droppedLessons(nodeId, nowMs)).filter((l) => !done.has(normalizeForQuote(l.text)));
  const distinct = distinctWaiting(open.map((l) => l.text), texts).map((t) => open.find((l) => l.text === t)!);
  // Listed only when the step check passed it (each asked about once): the node may write a listed one, and sessions
  // read it. Only so many a pass: the backlog no longer leaves by age, and asking for each of hundreds would spend a
  // call apiece after a gate version reset (review of the 12-18 diff). The newest are read first.
  const read = [...distinct].sort((a, b) => b.date.localeCompare(a.date)).slice(0, WAITING_READ_MAX);
  const passed = new Set<DroppedLesson>();
  for (const l of read) {
    const g = await checkCached(nodeId, l.text, checkStepOf(deps), nowMs).catch(() => null);
    // A held one is only not listed: the backfill holds it, rewrites it or writes his words, and says why
    // (guidance-merge.ts holdLesson; 11-27 audit: a hold here wrote no reason and skipped the rewrite).
    if (g && verdictOf(g) === 'pass') passed.add(l);
  }
  return distinct.filter((l) => passed.has(l));
}

/** The file's text. Pure. */
export function renderWaiting(nodeName: string, waiting: readonly DroppedLesson[], aside: ReadonlyArray<{ at: string; text: string }>): string {
  const newest = [...waiting].sort((a, b) => b.date.localeCompare(a.date));
  return [
    `# More guidance: ${nodeName}`, '',
    'Written by Walnut at each reflection: an edit here changes nothing. guidance.md is the list every session of the team reads.', '',
    ...(newest.length ? [WAITING_HEAD, '', 'The team\'s sessions read the newest of these too. Each goes into guidance.md as soon as a line can take it, and leaves this list then.', '',
      ...newest.map((l) => `- ${l.text}  (from reflection, ${l.date})`), ''] : []),
    ...(aside.length ? [ASIDE_HEAD, '', 'No line of guidance.md says these now. The rewrite stands; put back there, in its own words or shorter, what still holds.', '',
      ...[...aside].reverse().map((x) => `- ${x.text}  (from guidance.md, ${x.at.slice(0, 10)})`), ''] : []),
  ].join('\n');
}

/**
 * The file as the pass leaves it: what waits and what a rewrite took out, less what guidance.md (or the node's ORG
 * rules) says again and what the user deleted himself. Written only when it changed; none left, no file.
 */
export async function writeWaitingFile(node: Task, nodeName: string, deps: { checkStep?: StepCheck }, nowMs: number): Promise<{ waiting: number; aside: number }> {
  const texts = (await readGuidance(node.id)).map((l) => l.text);
  const waiting = await waitingLessons(node.id, texts, deps, nowMs);
  let aside = (await readReflectionState(node.id, nowMs)).setAside ?? [];
  if (aside.length) {
    const org = await readOrgRules(node.id).then((d) => [...d.rules, ...d.memory].map((r) => r.text)).catch(() => [] as string[]);
    const file = normalizeForQuote([...texts, ...org].join('\n'));
    aside = await updateReflectionState(node.id, (s) => {
      const his = new Set(s.userRemoved ?? []);
      const keep = (s.setAside ?? []).filter((x) => !file.includes(normalizeForQuote(x.text)) && !his.has(normalizeForQuote(x.text)));
      if (keep.length) s.setAside = keep; else delete s.setAside;
      return keep;
    }, nowMs);
  }
  const file = waitingFileOf(node.id);
  const had = await fsp.readFile(file, 'utf-8').catch(() => null);
  if (!waiting.length && !aside.length) {
    if (had !== null) await fsp.rm(file, { force: true });
    return { waiting: 0, aside: 0 };
  }
  const text = renderWaiting(nodeName, waiting, aside);
  if (text !== had) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, text, 'utf-8');
    await fsp.rename(tmp, file);
  }
  return { waiting: waiting.length, aside: aside.length };
}
