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
 * - What the node dropped on purpose, with its reason (guidance-dropped.ts).
 *
 * Written from the reflection's own state and day records each pass, so an edit of this file changes nothing but one: a
 * line the node ends with DROPPED_FORM is taken as dropped on purpose. A line is put in guidance.md, or deleted there.
 */
import fsp from 'node:fs/promises';
import type { Task } from '../../types.js';
import { writeTextFile } from '../../../utils/fs.js';
import { readOrgRules } from '../org-rules-store.js';
import { takeDropped, type DroppedRule } from './guidance-dropped.js';
import { droppedLessons, lessonKeys, lessonLeft, type DroppedLesson } from './guidance-merge.js';
import { normalizeForQuote } from './judge.js';
import { ASIDE_HEAD, charPairs, DROPPED_FORM, DROPPED_HEAD, nearlySamePairs, parseAside, parseWaitingLines, readGuidance, ruleKey, rulesOf, WAITING_HEAD, waitingFileOf, withoutDropped } from './records.js';
import { readReflectionState, SET_ASIDE_MAX, updateReflectionState } from './state.js';
import { checkCached, checkStepOf, verdictOf, type StepCheck } from './step-gate.js';

/** Waiting lessons checked for a step and listed, the newest (guidance-tidy.ts asks the same ones what says them already). */
export const WAITING_READ_MAX = 80;
/** Step checks that may fail in one listing before it is given up: a model that is down is not asked for each lesson. */
const CHECK_FAILS_MAX = 3;

/** When a lesson was learned, to the second when known. */
const learned = (l: Pick<DroppedLesson, 'date' | 'at'>): string => l.at ?? l.date;
const newestFirst = <T extends Pick<DroppedLesson, 'date' | 'at'>>(list: readonly T[]): T[] => [...list].sort((a, b) => learned(b).localeCompare(learned(a)));

/** The waiting lessons no line says yet, each once (the newest wording kept), at most `max`. Pure. */
export function distinctWaiting(waiting: readonly string[], lines: readonly string[], max = Infinity): string[] {
  const said = lines.map(charPairs);
  const out: string[] = [];
  for (const w of [...waiting].reverse()) {
    if (out.length >= max) break;
    const p = charPairs(w);
    if (said.some((x) => nearlySamePairs(x, p))) continue;
    said.push(p);
    out.unshift(w);
  }
  return out;
}

export interface WaitingNow {
  /** The newest waiting lessons the step check passed, newest first. */
  lessons: DroppedLesson[];
  /** Older ones past WAITING_READ_MAX: they wait in the day records and are taken up in turn. */
  older: number;
  /** False when the step check gave no answer for several: the list is not all of them. */
  complete: boolean;
  /** Those the step check held now. */ held: string[] }

/**
 * The lessons that wait for a place now: every one the day records hold as not added that is not placed (added, merged),
 * deleted by someone, said elsewhere already (guidance-tidy.ts settleCovered) or held by the step check. Each once.
 */
export async function waitingLessons(nodeId: string, texts: readonly string[], deps: { checkStep?: StepCheck }, nowMs: number): Promise<WaitingNow> {
  const state = await readReflectionState(nodeId, nowMs);
  // A lesson the backfill gave up on still waits. State from before backfillGaveUp kept no such list: there
  // a backfilled lesson neither written nor merged was given up.
  const merged = new Set((state.mergedLessons ?? []).map((m) => m.lesson));
  const gaveUp = new Set(state.backfillGaveUp ?? (state.backfilled ?? []).filter((k) => !state.written.includes(k) && !merged.has(k)));
  const done = new Set([...(state.backfilled ?? []).filter((k) => !gaveUp.has(k)), ...state.removed, ...merged, ...(state.covered ?? []), ...(state.stepHeld ?? [])]);
  // Counted once each: a lesson a line already says, or one said again in other words, is not waiting
  // (2026-11-24 audit: "80 wait" counted the same lesson from several tasks and days).
  const open = newestFirst((await droppedLessons(nodeId, nowMs)).filter((l) => !lessonKeys(l, state.droppedOnPurpose).some((k) => done.has(k))));
  const distinct = distinctWaiting([...open].reverse().map((l) => l.text), texts, WAITING_READ_MAX);
  const of = new Map(open.map((l) => [l.text, l]));
  const lessons: DroppedLesson[] = [];
  const held: string[] = [];
  let fails = 0;
  // Listed only when the step check passed it (each asked about once): the node may write a listed one, and sessions
  // read it. Only so many: the backlog no longer leaves by age, and asking for each of hundreds would spend a call
  // apiece after a gate version reset (review of the 12-18 diff).
  for (const text of distinct.reverse()) {
    const g = await checkCached(nodeId, text, checkStepOf(deps), nowMs).catch(() => null);
    // A held one is only not listed: the backfill holds it, rewrites it or writes his words, and says why
    // (guidance-merge.ts holdLesson; 11-27 audit: a hold here wrote no reason and skipped the rewrite).
    if (g && verdictOf(g) === 'pass') lessons.push({ ...of.get(text)!, text: lessonLeft(of.get(text)!, state.droppedOnPurpose) });
    else if (g && verdictOf(g) === 'held') held.push(...lessonKeys(of.get(text)!, state.droppedOnPurpose));
    else if ((!g || verdictOf(g) === 'failed') && ++fails >= CHECK_FAILS_MAX) break;
  }
  return { lessons, older: distinct.length < WAITING_READ_MAX ? 0 : Math.max(0, open.length - WAITING_READ_MAX), complete: fails < CHECK_FAILS_MAX, held };
}

/** The file's text. Pure. */
export function renderWaiting(nodeName: string, waiting: readonly DroppedLesson[], aside: ReadonlyArray<{ at: string; text: string }>, older = 0, dropped: readonly DroppedRule[] = []): string {
  const newest = newestFirst(waiting);
  return [
    `# More guidance: ${nodeName}`, '',
    `Written by Walnut at each reflection, so an edit here is written over, but for one: when you took a rule out of guidance.md on purpose, end its line here with ${DROPPED_FORM}, or add a line with only that rule, word for word, ended so. It then never comes back and is never named again; the rest of a line it was in stays. A line of the user's own takes no such mark. guidance.md is the list every session of the team reads.`, '',
    ...(newest.length ? [WAITING_HEAD, '', 'The team\'s sessions read the newest of these too. Each goes into guidance.md as soon as a line can take it, and leaves this list then.', '',
      ...newest.map((l) => `- ${l.text}  (from reflection, ${l.date})`), ...(older ? ['', `About ${older} older ones wait in the day records (reflections/) and are taken up in turn.`] : []), ''] : []),
    ...(aside.length || dropped.length ? [ASIDE_HEAD, '', aside.length ? 'No line of guidance.md says these now. The rewrite stands; put back there, in its own words or shorter, what still holds.' : 'None now.', '',
      ...[...aside].reverse().map((x) => `- ${x.text}  (from guidance.md, ${x.at.slice(0, 10)})`), ...(aside.length ? [''] : [])] : []),
    ...(dropped.length ? [DROPPED_HEAD, '', 'A rule of the user\'s own is his to withdraw, so none stands here. One written in guidance.md again leaves this list.', '',
      ...[...dropped].reverse().map((x) => `- ${x.line ?? x.text}  (dropped on purpose: ${x.why || 'no reason given'})`), ''] : []),
  ].join('\n');
}

/**
 * The file as the pass leaves it: what waits and what a rewrite took out, less what guidance.md (or the node's ORG
 * rules) says again and what the user deleted himself. Written only when it changed; none left, no file.
 */
export async function writeWaitingFile(node: Task, nodeName: string, deps: { checkStep?: StepCheck }, nowMs: number): Promise<{ waiting: number; aside: number }> {
  const texts = (await readGuidance(node.id)).map((l) => l.text);
  const file = waitingFileOf(node.id);
  // Read once: a mark written after this is in the text the end compares with, and waits for the next pass.
  const had = await fsp.readFile(file, 'utf-8').catch(() => null);
  const dropped = await takeDropped(node, nodeName, nowMs, { file: had ?? '', last: true });
  const now = await waitingLessons(node.id, texts, deps, nowMs);
  // The step check gave no answer: the lessons listed stay as they are, so no session is told the list changed;
  // one it held before it failed leaves.
  const waiting = now.complete ? now.lessons : parseWaitingLines(had ?? '').filter((l) => !now.held.includes(normalizeForQuote(l.text)));
  let aside = (await readReflectionState(node.id, nowMs)).setAside ?? [];
  // An older build that ran in between dropped the state's list; the file still holds the lines. Taken together at every
  // pass, not only when the list is empty: what a rewrite dropped since has filled it again (review of the 2026-12-23
  // change). A line that left for good is in guidance.md, the ORG rules or userRemoved, and goes again just below.
  const keys = new Set(aside.map((x) => normalizeForQuote(x.text)));
  // Only a line Walnut wrote there (its day read back): one typed in by hand came back longer at every pass (review).
  // Nor a line with some of its rules cut out there: all it says is kept already, and it was listed twice (2026-12-24).
  const rules = (t: string) => rulesOf(t).map(ruleKey);
  const keptRules = new Set(aside.flatMap((x) => rules(x.text)));
  const onFile = had ? parseAside(had).map((x) => ({ ...x, text: withoutDropped(x.text, dropped) })).filter((x) => !!x.text && /^\d{4}-\d\d-\d\d/.test(x.at) && !keys.has(normalizeForQuote(x.text)) && !rules(x.text).every((k) => keptRules.has(k))) : [];
  if (onFile.length) {
    aside = await updateReflectionState(node.id, (s) => {
      const now = new Set((s.setAside ?? []).map((x) => normalizeForQuote(x.text)));
      return s.setAside = [...onFile.filter((x) => !now.has(normalizeForQuote(x.text))), ...(s.setAside ?? [])].slice(-SET_ASIDE_MAX);
    }, nowMs);
  }
  if (aside.length) {
    const org = await readOrgRules(node.id).then((d) => [...d.rules, ...d.memory].map((r) => r.text)).catch(() => [] as string[]);
    const said = normalizeForQuote([...texts, ...org].join('\n'));
    aside = await updateReflectionState(node.id, (s) => {
      const his = new Set(s.userRemoved ?? []);
      // Two lines that differed by a rule dropped since say the same now: listed once.
      const listed = new Set<string>();
      const once = (k: string) => !listed.has(k) && !!listed.add(k);
      const keep = (s.setAside ?? []).filter((x) => !said.includes(normalizeForQuote(x.text)) && !his.has(normalizeForQuote(x.text)) && once(normalizeForQuote(x.text)));
      if (keep.length) s.setAside = keep; else delete s.setAside;
      return keep;
    }, nowMs);
  }
  // Written while this pass worked: the node's edit is read by the next pass, never deleted or written over unread.
  if (!waiting.length && !aside.length && !dropped.length) {
    if (had !== null && had === await fsp.readFile(file, 'utf-8').catch(() => null)) await fsp.rm(file, { force: true });
    return { waiting: 0, aside: 0 };
  }
  const text = renderWaiting(nodeName, waiting, aside, now.complete ? now.older : 0, dropped);
  if (text !== had && had === await fsp.readFile(file, 'utf-8').catch(() => null)) {
    await writeTextFile(file, text);
  }
  return { waiting: waiting.length, aside: aside.length };
}
