/**
 * A lesson that finds the team guidance full (the day's new lines spent, or the file at its cap) is
 * merged into the existing line closest to it instead of being dropped (2026-11-21, the Walnut VP: on
 * 11-20 another VP's reflection dropped 14 lessons as "not added (day_full)", and the same mistakes
 * came back that day). One model call rewrites that line as the general rule the line and the lesson
 * share, in one sentence (2026-11-30, the user: the guidance "keeps adding and adding, so it gets
 * longer and longer. You must generalize it"; it had grown to 41 lines and 15.6 KB, of which sessions
 * read the first 3,600 characters, because every merge had to keep every point, example and number of
 * the old line). The incident's detail, examples, names and numbers go; a lesson a line already covers
 * in general changes nothing. The rewrite is checked before it is written: by rule, a low floor only
 * (it shares words with the old line and the lesson, so an unrelated line is refused and a more general
 * one passes; it is not the old line again, it is in the line's language and at most GUIDANCE_LINE_MAX
 * characters, and it stays inside the hint the sessions read), and by a second call that refuses a
 * rewrite a reader would follow against the old line (guidance-check.ts; an unreadable answer writes
 * nothing). Only a line the reflection wrote is rewritten (rewritable): never one the user wrote himself, one
 * quoting him, or one the node wrote or put back lately; the old
 * text is kept in the day record (`was`, or a note for a backfilled lesson), the undo. A lesson merged
 * once is known after that without another call.
 *
 * When a merge cannot be made, the day record says why. The lessons a full day dropped (before this
 * existed, or when a merge failed) are taken up again from the day records (backfillDropped), a few
 * each pass, at most BACKFILL_TRIES_MAX tries each, from their own share of the day's merge calls.
 * A merge never grows the lines past what the sessions' hint shows (team-guidance-hint.ts
 * guidanceRoomLeft): when that room is spent, the record says so, for the user to tidy the file.
 */
import crypto from 'node:crypto';
import { answerObject } from './answer-json.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { normalizeForQuote, type CallModel } from './judge.js';
import { screenSkillWrite } from '../../memory-safety.js';
import { addGuidance, appendDayNote, dayNoteSaid, readDayEntries, readGuidance, reflectionDayFileOf, replaceGuidanceLines, ruleLine, withoutDropped, type DayEntry, type GuidanceLine } from './records.js';
import { keptAgain, noteOwnRewrite } from './own-rewrites.js';
import { EDIT_CHECK_SYSTEM, editCheckPrompt, readEditCheck } from './guidance-check.js';
import { GUIDANCE_LINE_MAX, GUIDANCE_LINES_MAX, lineMaxFor, quotesSomeone } from './guidance-budget.js';
import { BACKFILL_CARRIED_MAX, localDate, readReflectionState, teamKeptLines, updateReflectionState, type ReflectionState } from './state.js';
import { guidanceRoomLeft, quotedRoomLeft } from './team-guidance-hint.js';
import { fromHim, userName } from './his-lines.js';
import { contentTokens, kept } from './words.js';
import { readOrgRules } from '../org-rules-store.js';
import { ASK_FIRST_CONFLICTS, askFirstLesson, checkCached, checkStepOf, stepCheckKey, verdictOf, type StepCheck } from './step-gate.js';

/**
 * Merge calls a node may spend a day (apart from the judge's budget), and the backfill's share of them. 48 and 24 since
 * 2026-12-18 (12 and 6 before): a node with a full file judged 28 to 42 moments a day and 5 to 16 lessons a day waited,
 * while the day's calls merged one (a lead, 12-11 to 12-17); 45 lessons waited when the fix went live, and at 6 a day
 * the newest would have waited a week. Two calls of the small model a merge, about 3,000 tokens each.
 */
export const MERGE_CALLS_PER_DAY_MAX = 48;
export const BACKFILL_CALLS_PER_DAY_MAX = 24;
/** Calls one merge takes from them: the rewrite and its meaning check (one given back when no check is needed). */
export const MERGE_CALLS_EACH = 2;
/**
 * Days of the records the backfill reads in Markdown (a day with no JSON), lessons it takes up a pass, and tries one
 * lesson gets a day. A lesson never leaves the backlog by age or by its tries (2026-12-18, a lead: four lessons of
 * 12-17 read "file full, not added", and lessons of a full week fell out unplaced): one past the days read every
 * pass is carried on the state (state.ts backfillCarried), and one given up is tried again on a later day.
 */
export const BACKFILL_DAYS = 7;
/**
 * Days of day records read every pass, for every lesson (his own words since 2026-11-25, all since 2026-12-18):
 * a waiting lesson older than this is read from the state (backfillCarried). His own words are taken up first.
 */
export const BACKFILL_OWN_WORDS_DAYS = 30;
export const BACKFILL_PER_PASS = 4;
export const BACKFILL_TRIES_MAX = 2;
/**
 * Floors of the words the rewrite shares with the old line and with the lesson (`shared`: of the shorter
 * text's words). Low on purpose since 2026-11-30: a general rule drops most of a case's words, so only
 * an unrelated rewrite is refused by rule (before, 0.75 and 0.35 of the old line's and the lesson's own
 * words made every merge keep every example, and the lines grew to 900 characters).
 */
export const KEEP_OLD_MIN = 0.3;
export const KEEP_LESSON_MIN = 0.2;

export const MERGES_SPENT = 'today\'s merges are spent';
export const ROOM_SPENT = 'the guidance fills what the sessions read: a line would fall out of their hint';
/**
 * A full hint and a rewrite longer than its line: a try of that lesson, so the backfill goes on to the next one (review
 * of the 12-14 diff: kept at the head of the queue, one lesson took every merge of the day).
 */
export const ROOM_TIGHT = 'the hint is full and the rewrite is longer than the line it replaces';
/** A full hint and a lesson in another language than every line it could join: that lesson waits, the next one is tried. */
export const ROOM_OTHER_LANGUAGE = 'the hint is full and the lesson is in another language than the lines it could join';
export const NO_LINE = 'no line to merge into';
export const NO_OWN_LINE = 'no line the reflection may rewrite (the user\'s own, lines quoting him, or lines the team wrote or put back lately)';
/**
 * The failures that are the guidance's or the day's, not the lesson's: every lesson behind this one meets the
 * same, so the backfill stops for the pass and spends no lesson's try (2026-11-30: a VP rewrote its guidance by
 * hand without the lines' source notes, every line read as the user's own, and each pass gave up 4 lessons with
 * a warning apiece, 32 in an hour). Every failure mergeGuidance returns before its model call is one of them
 * (guard: tests/core/org/reflection-guidance-merge.test.ts).
 */
export const GUIDANCE_BLOCKED: ReadonlySet<string> = new Set([MERGES_SPENT, ROOM_SPENT, NO_LINE, NO_OWN_LINE]);
/** Failures before the model call that are about one lesson: it waits, no try spent, and the backfill goes on to the next. */
export const LESSON_WAITS: ReadonlySet<string> = new Set([ROOM_OTHER_LANGUAGE]);

export type MergeResult =
  | { kind: 'merged'; line: number; text: string; was: string }
  | { kind: 'same'; line: number; text: string }
  | { kind: 'failed'; why: string };

export const MERGE_SYSTEM = [
  'You keep a team\'s guidance: a short list of general rules, one a line, that every session of the team reads. The list is full, and a new lesson arrived.',
  'When a numbered line already covers the lesson in general (the lesson is one more case of the rule it states), answer {"same": <its number>}: nothing changes.',
  `Otherwise pick the ONE line closest in subject to the lesson and rewrite it as the general rule the line and the lesson share: one sentence, no line breaks, at most ${GUIDANCE_LINE_MAX} characters (a line longer than that already may stay as long as it is, never longer), in the language the reply-language line names. Keep every limit the line sets (each "never", "do not", "only"). State the rule, not the incident: drop examples, dates, names and numbers unless the rule cannot be followed without them. Keep what the old line tells a reader to do, and never reverse it. Never rewrite a line marked (kept as it is).`,
  'Answer {"line": <number>, "text": "<the rewritten line>"}, or {"same": <number>}. One JSON object, nothing else.',
].join('\n');

export function mergePrompt(lines: readonly GuidanceLine[], lesson: string, replyLanguage: string | null, ownLines: ReadonlySet<number> = new Set(), roomLeft?: number, refused?: string): string {
  return [
    `REPLY LANGUAGE: ${replyLanguage ?? 'the language the lines are written in'}`,
    ...(roomLeft === 0 ? ['ROOM: the sessions read these lines in a hint that is full: the rewritten line may be no longer than the line it replaces; say the line and the lesson together more generally and more tightly.']
      : roomLeft !== undefined ? [`ROOM: the rewritten line may be at most ${roomLeft} characters longer than the line it replaces; when the lesson needs more, state the rule more generally.`] : []),
    '', 'THE LINES:', ...lines.map((l, i) => `${i + 1}. ${l.text}${ownLines.has(i + 1) ? ' (kept as it is)' : ''}`),
    '', 'THE NEW LESSON:', lesson,
    ...(refused ? ['', `REFUSED BEFORE: your last answer was not taken: ${refused}. Fix that, or join the lesson to another line.`] : []),
  ].join('\n');
}

// The content-word measures live in words.ts (step-gate.ts uses them too, and imports nothing of this file).
export { contentTokens, kept };

/**
 * The share of the shorter text's content words that the other has too (0 when either has none). Pure.
 * A short general line drawn from a long one is measured by its own words, so stating a rule in general
 * is no loss; a line about something else shares few.
 */
export function shared(a: string, b: string): number {
  const [p, q] = [contentTokens(a), contentTokens(b)];
  const [small, big] = p.size <= q.size ? [p, q] : [q, p];
  if (!small.size) return 0;
  let n = 0;
  for (const x of small) if (big.has(x)) n++;
  return n / small.size;
}

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** Whether a text is written mostly in CJK characters (a lesson and its line can be in two languages). */
export const mostlyCjk = (t: string): boolean => (t.match(CJK_RE)?.length ?? 0) * 2 >= (t.match(/\p{L}/gu)?.length ?? 0);

/**
 * The answer's JSON. A model that quotes a line holding straight double quotes often leaves them
 * unescaped (2026-11-21, a real VP's line with "..." in it): the line number and the text are then
 * read from the answer as written.
 */
function parseAnswer(raw: string): { line?: unknown; text?: unknown; same?: unknown } | null {
  const body = answerObject(raw);
  try { return JSON.parse(body); } catch { /* read it as written below */ }
  const same = /"same"\s*:\s*(\d+)/.exec(body);
  if (same) return { same: Number(same[1]) };
  const line = /"line"\s*:\s*(\d+)/.exec(body);
  const text = /"text"\s*:\s*"([\s\S]*)"\s*\}\s*$/.exec(body);
  return line && text ? { line: Number(line[1]), text: text[1].replace(/\\"/g, '"') } : null;
}

/** The model's answer read and checked against the lines; `targets` are the lines it may rewrite. Pure. */
export function readMerge(raw: string, lines: readonly GuidanceLine[], lesson: string, targets?: ReadonlySet<number>): MergeResult {
  const a = parseAnswer(raw);
  if (!a) return { kind: 'failed', why: 'the answer is not JSON' };
  const n = Number.isInteger(a.same) ? a.same as number : Number.isInteger(a.line) ? a.line as number : 0;
  const old = lines[n - 1];
  if (!old) return { kind: 'failed', why: `no line ${n}` };
  if (Number.isInteger(a.same)) return { kind: 'same', line: n, text: old.text };
  if (targets && !targets.has(n)) return { kind: 'failed', why: `line ${n} is kept as it is` };
  const text = typeof a.text === 'string' ? a.text.replace(/\s+/g, ' ').trim() : '';
  const max = lineMaxFor([old.text]);
  if (!text || text.length > max) return { kind: 'failed', why: `no rewritten line, or one over ${max} characters` };
  if (normalizeForQuote(text) === normalizeForQuote(old.text)) return { kind: 'failed', why: 'the rewrite adds nothing to the line' };
  if (mostlyCjk(old.text) !== mostlyCjk(text)) return { kind: 'failed', why: 'the rewrite is in another language than the line' };
  // A floor, not a word count: the rewrite is still about the old line's subject.
  if (shared(old.text, text) < KEEP_OLD_MIN) return { kind: 'failed', why: 'the rewrite drops what the line said' };
  // The lesson is in it: some of its words the old line lacked are. A lesson in another language than the
  // line is translated into it: its words cannot be matched, so the rewrite must at least have grown by a
  // part of it (Chinese takes about a third of English's characters).
  const [oldWords, lessonWords] = [contentTokens(old.text), contentTokens(lesson)];
  const fresh = [...contentTokens(text)].some((t) => !oldWords.has(t) && lessonWords.has(t));
  const addsLesson = mostlyCjk(lesson) === mostlyCjk(text) ? fresh && shared(lesson, text) >= KEEP_LESSON_MIN : text.length - old.text.length >= lesson.length * 0.15;
  if (!addsLesson) return { kind: 'failed', why: 'the rewrite leaves out the lesson' };
  if (screenSkillWrite(text, 'reflection guidance merge')) return { kind: 'failed', why: 'the rewrite was refused by the injection screen' };
  return { kind: 'merged', line: n, text, was: old.text };
}

export interface MergeDeps {
  callModel: CallModel; replyLanguage: () => Promise<string | null>;
  /** The step check (step-gate.ts): a lesson kept before it existed passes it before the backfill writes it. */
  checkStep?: StepCheck;
  /** Make room in a full guidance, or one over what the sessions read (guidance-compact.ts compactGuidance); answers the edits made. */
  makeRoom?: (waiting: number) => Promise<number>;
  /** The user's standing rules (USER.md): a rewrite to ask first never asks for what they let agents do. */
  userRules?: () => Promise<string>;
}

/** The line a lesson merged before now sits in (its number), or 0 when none holds it any more. */
function mergedLineOf(s: ReflectionState, key: string, lines: readonly GuidanceLine[]): number {
  const into = (s.mergedLessons ?? []).find((m) => m.lesson === key)?.line;
  return into ? lines.findIndex((l) => normalizeForQuote(l.text) === into) + 1 : 0;
}

/**
 * Refusals of an answer that a second try, told why, can mend (2026-12-22 audit: five lessons waited after one try each,
 * for a dropped limit or a few characters too many, and the next try a day later was told nothing of it).
 */
const MENDABLE_RE = /^(?:the rewrite (?!could not be checked|reads as)|no rewritten line|no line \d|line \d+ is kept|the hint is full and the rewrite)/;

/** Merge one lesson, once more with the reason when the first answer was refused for one it can mend. */
export async function mergeGuidance(
  node: Task, nodeName: string, lesson: GuidanceLine, deps: MergeDeps, nowMs: number, budget = MERGE_CALLS_PER_DAY_MAX,
): Promise<MergeResult> {
  const first = await tryMerge(node, nodeName, lesson, deps, nowMs, budget);
  if (first.kind !== 'failed' || !MENDABLE_RE.test(first.why)) return first;
  const second = await tryMerge(node, nodeName, lesson, deps, nowMs, budget, first.why);
  return second.kind === 'failed' ? first : second;
}

/**
 * Merge one lesson into the closest line the reflection wrote: one model call for the rewrite and one for
 * its meaning check (guidance-check.ts: the rewrite must not tell a reader to act against the old line;
 * 2026-11-30 review: "ask the user before you deploy" became "deploy yourself" past every rule check),
 * both counted in today's merge calls under `budget` (the backfill passes its smaller share, so fresh
 * lessons keep the rest). An unreadable check writes nothing.
 */
async function tryMerge(
  node: Task, nodeName: string, lesson: GuidanceLine, deps: MergeDeps, nowMs: number, budget: number, refused?: string,
): Promise<MergeResult> {
  const lines = await readGuidance(node.id);
  if (!lines.length) return { kind: 'failed', why: NO_LINE };
  const key = normalizeForQuote(lesson.text);
  const state = await readReflectionState(node.id, nowMs);
  // The same lesson again (a second finding of the day, a backfill of one merged already): known, no call.
  const at = mergedLineOf(state, key, lines);
  if (at) return { kind: 'same', line: at, text: lines[at - 1].text };
  // A line with its source note, or one the reflection remembers writing, is the reflection's; the rest are the user's.
  const written = new Set(state.written);
  // A full file holds the node's lines two hours, not a week: a lesson then goes in only by a merge (state.ts TEAM_LINE_KEPT_FULL_MS).
  // A line merged into is the reflection's after that (written, ownWrote), so its compaction too holds it only a day.
  const teamKept = teamKeptLines(state, nowMs, lines.map((l) => l.text), lines.length >= GUIDANCE_LINES_MAX);
  // A line the step check let through only by his own rule keeps its words, as in the compaction: judged now when no
  // verdict is kept (a gate version reset empties them), and one that cannot be judged is no target (review of the 12-18 diff).
  const check = checkStepOf(deps);
  const name = await userName();
  const verdicts = await Promise.all(lines.map((l) => (rewritable(l, written, teamKept, name) ? checkCached(node.id, l.text, check, nowMs).catch(() => null) : null)));
  const targets = new Set(lines.flatMap((_, i) => (verdicts[i] && verdictOf(verdicts[i]!) !== 'failed' && !verdicts[i]!.settled?.length ? [i + 1] : [])));
  if (!targets.size) return { kind: 'failed', why: NO_OWN_LINE };
  const own = new Set(lines.map((_, i) => i + 1).filter((i) => !targets.has(i)));
  // The sessions read the lines in a hint of fixed size: a merge never pushes a line out of it (team-guidance-hint.ts).
  // A full hint still takes a lesson said in no more characters than the line it joins (2026-12-14 audit: a node's
  // hint stayed full for days and 36 lessons waited, none merged, as a full hint refused every merge before its call).
  const roomLeft = Math.max(0, guidanceRoomLeft(nodeName, lines.map((l) => l.text)));
  // A lesson in another language than every line it could join must grow the line it is translated into (readMerge),
  // which a full hint never lets it: it waits, no call spent (review of the 12-14 diff).
  if (!roomLeft && ![...targets].some((n) => mostlyCjk(lines[n - 1]!.text) === mostlyCjk(lesson.text))) return { kind: 'failed', why: ROOM_OTHER_LANGUAGE };
  const date = localDate(nowMs);
  // Both calls are taken at once (the rewrite and its check), so a rewrite never waits for a check the day has no call for.
  const took = await updateReflectionState(node.id, (s) => {
    const m = s.merges?.date === date ? s.merges : { date, count: 0 };
    if (m.count + MERGE_CALLS_EACH > budget) return false;
    s.merges = { date, count: m.count + MERGE_CALLS_EACH };
    return true;
  }, nowMs);
  if (!took) return { kind: 'failed', why: MERGES_SPENT };
  const raw = await deps.callModel(MERGE_SYSTEM, mergePrompt(lines, lesson.text, await deps.replyLanguage(), own, roomLeft, refused), node.id).catch((err) => `${err}`);
  const r = readMerge(raw, lines, lesson.text, targets);
  if (r.kind !== 'merged') {
    // No check call is needed: it goes back to the day.
    await updateReflectionState(node.id, (s) => { if (s.merges?.date === date && s.merges.count > 0) s.merges = { date, count: s.merges.count - 1 }; }, nowMs);
    if (r.kind === 'failed') return r;
  }
  const into = normalizeForQuote(r.text);
  if (r.kind === 'merged') {
    const old = lines[r.line - 1];
    // A rewrite that comes to quote someone moves into the quoted lines' own room: it may push none of them out.
    const quotedOver = quotesSomeone(r.text) && !quotesSomeone(old.text) && quotedRoomLeft(lines.map((l, i) => (i === r.line - 1 ? r.text : l.text))) < 0;
    if (r.text.length - old.text.length > roomLeft || quotedOver) {
      // No check call was made: it goes back to the day.
      await updateReflectionState(node.id, (s) => { if (s.merges?.date === date && s.merges.count > 0) s.merges = { date, count: s.merges.count - 1 }; }, nowMs);
      return { kind: 'failed', why: roomLeft ? 'the rewrite would push a line out of the sessions\' hint' : ROOM_TIGHT };
    }
    // What the line forbids is kept too, as in the compaction (review of the 12-14 diff: a merge at no room is where a
    // line is most often squeezed): the check names each limit lost, so a second try mends them together.
    const asked = [{ old: [old.text], text: r.text }];
    const checked = readEditCheck(await deps.callModel(EDIT_CHECK_SYSTEM, editCheckPrompt(asked, keptAgain(state, nowMs)), node.id).catch(() => ''), asked);
    if (!checked) return { kind: 'failed', why: 'the rewrite could not be checked' };
    const loss = checked.get(1);
    if (loss) return { kind: 'failed', why: loss.startsWith('the rewrite drops') ? loss : `the rewrite acts against the line: ${loss}` };
    // The new line is the reflection's before it is in the file: cut off between the two, it is never read
    // as a line the user wrote (guidance-compact.ts does the same).
    // So is the old line noted first: a restart between the two leaves no rule of it unweighed.
    const had = state.written.includes(into);
    await updateReflectionState(node.id, (s) => { if (!s.written.includes(into)) s.written.push(into); noteOwnRewrite(s, [r.was], into, nowMs); }, nowMs);
    // The old line's source and date stay: a merge is no new line of today (records.ts day cap counts dates).
    const done = await replaceGuidanceLines(node.id, nodeName, [old], { text: r.text, from: old.from, date: old.date }, nowMs);
    if (done !== 'replaced') {
      if (!had) await updateReflectionState(node.id, (s) => { s.written = s.written.filter((k) => k !== into); }, nowMs);
      return { kind: 'failed', why: done === 'gone' ? 'the line changed meanwhile' : 'the rewrite reads as another line already' };
    }
  }
  await updateReflectionState(node.id, (s) => {
    if (r.kind === 'merged') {
      // The merged line is the reflection's own now: a user who deletes it later is remembered (state.ts written).
      const was = normalizeForQuote(r.was);
      s.written = [...s.written.filter((k) => k !== was && k !== into), into];
      s.mergedLessons = (s.mergedLessons ?? []).map((m) => (m.line === was ? { ...m, line: into } : m));
      // What the line does not say of the lesson is weighed too: the lesson is settled from here on.
      noteOwnRewrite(s, [lesson.text], into, nowMs);
    }
    s.mergedLessons = [...(s.mergedLessons ?? []).filter((m) => m.lesson !== key), { lesson: key, line: into }].slice(-500);
  }, nowMs);
  return r;
}

// restart_cut: a lesson whose pass a restart cut after its verdict (pipeline.ts keepCutLessons, 2026-12-15 audit).
const DROPPED_TEXT_RE = /^not added \((?:day_full|file_full|step_check_failed|step_check_held|restart_cut)\b/;
const DROPPED_MD_RE = /^- Rule: none \(not added \((?:day_full|file_full)(?:; not merged: .*?)?\): (.+)\)(?: It waits for a place in [^)]*)?\s*$/;

/**
 * The lessons a full day or file dropped: those of the last BACKFILL_DAYS days, and those holding his own
 * words (the finding quoted him) of the last BACKFILL_OWN_WORDS_DAYS; his own first, each oldest first.
 */
/**
 * The only way a lesson is held for a step: kept out of the queue AND said in the day's record the node
 * reads, so none is held silently (11-27 audit: the tidy's own hold wrote no reason). Guard:
 * tests/core/org/reflection-audit6.test.ts (no other file writes stepHeld).
 */
export async function holdLesson(node: Task, nodeName: string, key: string, why: string, nowMs: number): Promise<void> {
  // Said once for a lesson and its reason: a new gate version judges it again, and the same hold is not said again
  // (2026-12-13 audit: the same four held lessons were said at two gate versions two hours apart).
  const noted = crypto.createHash('sha256').update(`${key}\n${why}`).digest('hex').slice(0, 16);
  const fresh = await updateReflectionState(node.id, (s) => {
    s.stepHeld = [...new Set([...(s.stepHeld ?? []), key])].slice(-1000);
    return !s.heldNoted?.includes(noted);
  }, nowMs);
  if (!fresh) return;
  // Marked said only once it is in the record: a write that failed is said on a later hold.
  if (await appendDayNote(node.id, nodeName, localDate(nowMs), why, nowMs).then(() => true, () => false))
    await updateReflectionState(node.id, (s) => { s.heldNoted = [...new Set([...(s.heldNoted ?? []), noted])].slice(-1000); }, nowMs);
}

/**
 * His words are in these lines: whole, or without a short lead-in clause ("actually, ...") that a node quoting them
 * left out, the rest being most of them. Pure.
 */
export function wordsPlaced(quote: string, lines: readonly string[]): boolean {
  const text = normalizeForQuote(lines.join('\n'));
  const q = normalizeForQuote(quote);
  // Too short to be his words for sure ("ok", "ship it").
  if (q.length < 8) return false;
  const tail = q.replace(/^[^,\uff0c]{1,15}[,\uff0c]\s*/, '');
  return text.includes(q) || (tail !== q && tail.length >= q.length * 0.7 && text.includes(tail));
}

/** A line the reflection may rewrite: one with its source note or one it remembers writing, never a line the user wrote. Pure. */
export function reflectionsOwn(l: GuidanceLine, written: ReadonlySet<string>): boolean {
  return !!l.from || written.has(normalizeForQuote(l.text));
}

/**
 * A line of the reflection's it may say in other words (a merge, a compaction): never one holding the user's own
 * words, nor one the node wrote or put back lately (`teamKept`, guidance-lost.ts teamKeptLines). 2026-12-08 audit:
 * a line quoting him became a paraphrase, and lessons a node had just put back were said shorter again. Nor one whose
 * source note names him (`name`, his-lines.ts): his rule in his words. Pure.
 */
export function rewritable(l: GuidanceLine, written: ReadonlySet<string>, teamKept: ReadonlySet<string>, name = ''): boolean {
  return reflectionsOwn(l, written) && !fromHim(l.from, name) && !quotesSomeone(l.text) && !teamKept.has(normalizeForQuote(l.text));
}

/** A line quoting someone's words (the rule lives with the room his words take in the hint). */
export { quotesSomeone } from './guidance-budget.js';

/** A lesson the day records hold as not added: its text, its day, and the user's words it quotes with where and when he wrote them. */
/** `md`: read from a day's Markdown (no JSON that day), which the backfill reads only BACKFILL_DAYS days back. */
/** `at`: when it was learned (its entry's time), to tell the newest of a day; none on a carried or Markdown one. */
export interface DroppedLesson { text: string; date: string; at?: string; own: boolean; said?: { quote: string; at?: string; task: string; thread?: string }; md?: boolean }

/**
 * The user's own words the node's day records quote, each checked against his record when it was judged (judge.ts
 * quoteHolds), over BACKFILL_OWN_WORDS_DAYS days: what a guidance line's quote can be checked against.
 */
export async function hisRecordedWords(nodeId: string, nowMs: number): Promise<string[]> {
  const out = new Set<string>();
  for (let i = 0; i < BACKFILL_OWN_WORDS_DAYS; i++) {
    for (const e of (await readDayEntries(nodeId, localDate(nowMs - i * 24 * 3600_000))) ?? []) {
      const q = e.finding?.user_quote?.trim();
      if (q) out.add(q);
    }
  }
  return [...out];
}

/** A waiting lesson less what the node dropped on purpose: one that quotes the user stays whole. Pure. */
export const lessonLeft = (l: Pick<DroppedLesson, 'text' | 'own'>, dropped: ReflectionState['droppedOnPurpose']): string => (l.own ? l.text : withoutDropped(l.text, dropped ?? []));
/** The keys a waiting lesson is settled under: its own words, and those left of it. Pure. */
export const lessonKeys = (l: Pick<DroppedLesson, 'text' | 'own'>, dropped: ReflectionState['droppedOnPurpose']): string[] => [normalizeForQuote(l.text), normalizeForQuote(lessonLeft(l, dropped))];

/**
 * Every lesson the day records hold as not added, his own words first. One the node dropped on purpose is none any more
 * (state.ts droppedOnPurpose), but for those that quote the user: his are his to withdraw.
 */
/** The lesson of a day entry that was not added, with the user's words it quotes; null when it has none. Pure. */
function lessonOf(e: DayEntry, date: string): DroppedLesson | null {
  if (e.rule.kind !== 'none' || !DROPPED_TEXT_RE.test(e.rule.text) || !e.finding?.guidance?.trim()) return null;
  const quote = e.finding.user_quote?.trim();
  return { text: e.finding.guidance.trim(), date, own: !!quote, ...(e.at ? { at: e.at } : {}),
    ...(quote ? { said: { quote, ...(e.saidAt ? { at: e.saidAt } : {}), task: e.task.id, ...(e.thread?.id ? { thread: e.thread.id } : {}) } } : {}) };
}

export async function droppedLessons(nodeId: string, nowMs: number): Promise<DroppedLesson[]> {
  const out: DroppedLesson[] = [];
  const at = new Map<string, DroppedLesson>();
  const push = (text: string, date: string, own: boolean, said?: DroppedLesson['said'], md = false, learnedAt?: string) => {
    const t = text.trim();
    if (!t) return;
    const key = normalizeForQuote(t);
    const had = at.get(key);
    if (!had) {
      const one: DroppedLesson = { text: t, date, own, ...(learnedAt ? { at: learnedAt } : {}), ...(said ? { said } : {}), ...(md ? { md } : {}) };
      at.set(key, one);
      out.push(one);
      return;
    }
    if (own) { had.own = true; had.said ??= said; }
    if (learnedAt) had.at = learnedAt;
  };
  for (let i = BACKFILL_OWN_WORDS_DAYS - 1; i >= 0; i--) {
    const date = localDate(nowMs - i * 24 * 3600_000);
    const recent = i < BACKFILL_DAYS;
    // The day's JSON holds the lesson whole; the Markdown is read only for a day without one.
    const entries = await readDayEntries(nodeId, date);
    if (entries) {
      for (const e of entries) {
        const l = lessonOf(e, date);
        if (l) push(l.text, date, l.own, l.said, false, l.at);
      }
      continue;
    }
    if (!recent) continue;
    const md = await fsp.readFile(reflectionDayFileOf(nodeId, date), 'utf-8').catch(() => '');
    for (const raw of md.split('\n')) {
      const m = DROPPED_MD_RE.exec(raw.trim());
      if (m) push(m[1], date, false, undefined, true);
    }
  }
  // The ones past the records read every pass, kept on the state until placed (backfillDropped carries them).
  const { backfillCarried: carried = [], droppedOnPurpose = [] } = await readReflectionState(nodeId, nowMs);
  const known = new Set(out.map((l) => normalizeForQuote(l.text)));
  const old = carried.filter((l) => !known.has(normalizeForQuote(l.text)));
  const wanted = (l: DroppedLesson) => !l.own && lessonLeft(l, droppedOnPurpose) !== '';
  return [...old.filter((l) => l.own), ...out.filter((l) => l.own), ...old.filter(wanted), ...out.filter(wanted)];
}

/**
 * The waiting lessons the day records read every pass will soon no longer reach are kept whole on the state
 * (backfillCarried), so none leaves the backlog by age; the settled ones leave it. Past BACKFILL_CARRIED_MAX the
 * oldest lessons without his words go first, said once a day in the day's record.
 */
async function carryWaiting(node: Task, nodeName: string, todo: readonly DroppedLesson[], nowMs: number): Promise<void> {
  // Carried before the records read every pass no longer reach it: a JSON day's lesson in the last week of the 30 days,
  // a Markdown day's on the last day of the week those are read (review of the 12-18 diff: carrying every lesson from
  // the sixth day put the list over its cap on a busy node and trimmed lessons still in the records every pass).
  const jsonEdge = localDate(nowMs - (BACKFILL_OWN_WORDS_DAYS - BACKFILL_DAYS) * 24 * 3600_000);
  const mdEdge = localDate(nowMs - (BACKFILL_DAYS - 1) * 24 * 3600_000);
  const waiting = new Set(todo.map((l) => normalizeForQuote(l.text)));
  let over = 0;
  const changed = await updateReflectionState(node.id, (s) => {
    const had = s.backfillCarried ?? [];
    const keep = had.filter((l) => waiting.has(normalizeForQuote(l.text)));
    const known = new Set(keep.map((l) => normalizeForQuote(l.text)));
    const add = todo.filter((l) => l.date <= (l.md ? mdEdge : jsonEdge) && !known.has(normalizeForQuote(l.text))).map((l) => ({ text: l.text, date: l.date, own: l.own, ...(l.said ? { said: l.said } : {}) }));
    if (!add.length && keep.length === had.length) return false;
    let all = [...keep, ...add].sort((a, b) => a.date.localeCompare(b.date));
    if (all.length > BACKFILL_CARRIED_MAX) {
      const own = all.filter((l) => l.own).slice(-BACKFILL_CARRIED_MAX);
      const rest = all.filter((l) => !l.own);
      const room = BACKFILL_CARRIED_MAX - own.length;
      const kept = [...own, ...rest.slice(Math.max(0, rest.length - room))].sort((a, b) => a.date.localeCompare(b.date));
      over = all.length - kept.length;
      // Said below that they left it: never found again as lost (carryLost).
      s.lessonsPlaced = [...new Set([...(s.lessonsPlaced ?? []), ...all.filter((l) => !kept.includes(l)).map((l) => placedKey(normalizeForQuote(l.text)))])];
      all = kept;
    }
    s.backfillCarried = all;
    return true;
  }, nowMs);
  const date = localDate(nowMs);
  if (!changed || !over) return;
  log.task.warn('reflection: waiting lessons over the backlog left it unplaced', { nodeId: node.id, over });
  if (!await dayNoteSaid(node.id, date, 'Lessons over the backlog'))
    await appendDayNote(node.id, nodeName, date, `Lessons over the backlog's ${BACKFILL_CARRIED_MAX}: the ${over} oldest without the user's own words left it unplaced (the day records hold their words).`, nowMs).catch(() => {});
}

const placedKey = (k: string): string => crypto.createHash('sha256').update(k).digest('hex').slice(0, 16);

/**
 * Once a day, a lesson in the day records past the ones read every pass that stands nowhere (not in the guidance or
 * merged into it, not said elsewhere, held, deleted or dropped on purpose, and not carried) is carried again, so it waits
 * like any other. A lesson is settled by its key alone, so one let go of after its record left the 30 days read every
 * pass was in no list (2026-12-24 audit: "said elsewhere" was taken back for 13 lessons of a month before, and those
 * went nowhere; 23 stood nowhere in two leads' records). Read again the same day once settleCovered lets one go.
 */
async function carryLost(nodeId: string, nowMs: number): Promise<void> {
  const today = localDate(nowMs);
  const state = await readReflectionState(nodeId, nowMs);
  if (state.lessonsSwept === today) return;
  const edge = localDate(nowMs - (BACKFILL_OWN_WORDS_DAYS - 1) * 24 * 3600_000);
  const days = (await fsp.readdir(path.dirname(reflectionDayFileOf(nodeId, today))).catch(() => [] as string[]))
    .flatMap((f) => /^(\d{4}-\d\d-\d\d)\.json$/.exec(f)?.[1] ?? []).filter((d) => d < edge).sort();
  const gaveUp = new Set(state.backfillGaveUp ?? []);
  // Placed, or deleted by someone: for good, kept by a short hash past the lists' own caps, or a lesson placed long ago
  // would be taken for a lost one and merged again, every day (review of this change).
  const settled = new Set(state.lessonsPlaced ?? []);
  for (const k of [...(state.backfilled ?? []).filter((x) => !gaveUp.has(x)), ...state.removed, ...state.written, ...(state.mergedLessons ?? []).map((m) => m.lesson)]) settled.add(placedKey(k));
  const placed = new Set([...(state.covered ?? []), ...(state.stepHeld ?? []), ...(state.backfillCarried ?? []).map((l) => normalizeForQuote(l.text)), ...(await readGuidance(nodeId)).map((l) => normalizeForQuote(l.text))]);
  const lost = new Map<string, DroppedLesson>();
  for (const date of days) for (const e of (await readDayEntries(nodeId, date)) ?? []) {
    const l = lessonOf(e, date);
    if (!l || lessonKeys(l, state.droppedOnPurpose).some((k) => !k || placed.has(k) || settled.has(placedKey(k)))) continue;
    const had = lost.get(normalizeForQuote(l.text));
    // The user's words of any day it was learned stay with it.
    lost.set(normalizeForQuote(l.text), had?.own ? had : l);
  }
  await updateReflectionState(nodeId, (s) => {
    s.lessonsSwept = today;
    s.lessonsPlaced = [...settled];
    const had = new Set((s.backfillCarried ?? []).map((l) => normalizeForQuote(l.text)));
    const add = [...lost].filter(([k]) => !had.has(k)).map(([, l]) => ({ text: l.text, date: l.date, own: l.own, ...(l.said ? { said: l.said } : {}) }));
    // Within the backlog's cap, his own words first: the rest are found again on a later day.
    const room = Math.max(0, BACKFILL_CARRIED_MAX - (s.backfillCarried ?? []).length);
    if (add.length) s.backfillCarried = [...add.sort((a, b) => Number(b.own) - Number(a.own)).slice(0, room), ...(s.backfillCarried ?? [])];
  }, nowMs);
  if (lost.size) log.task.info('reflection: lessons that stood nowhere wait again', { nodeId, count: lost.size });
}

/**
 * A lesson given up on an earlier day waits again (2026-12-18, a lead: given up after two tries, it was never tried
 * again while the file stayed full): its tries start anew, and it goes after the lessons given up fewer days.
 */
async function retryGivenUp(nodeId: string, nowMs: number): Promise<void> {
  const date = localDate(nowMs);
  await updateReflectionState(nodeId, (s) => {
    const on = s.backfillGaveUpOn ?? {};
    // One given up before the date was kept (an older build) counts as given up on an earlier day.
    const again = (s.backfillGaveUp ?? []).filter((k) => on[k] !== date);
    if (!again.length) return false;
    const back = new Set(again);
    s.backfillGaveUp = (s.backfillGaveUp ?? []).filter((k) => !back.has(k));
    s.backfilled = (s.backfilled ?? []).filter((k) => !back.has(k));
    const left = Object.fromEntries(Object.entries(on).filter(([k]) => !back.has(k)));
    if (Object.keys(left).length) s.backfillGaveUpOn = left; else delete s.backfillGaveUpOn;
    if (s.backfillTries) for (const k of again) delete s.backfillTries[k];
    return true;
  }, nowMs);
}

/**
 * Take up again, a few a pass, the lessons a full day dropped: added where there is room, else merged.
 * One that fails is tried again on a later pass, BACKFILL_TRIES_MAX times in all, and never holds up
 * the ones behind it; the backfill stops only when its share of today's merge calls is spent.
 */
export async function backfillDropped(node: Task, nodeName: string, deps: MergeDeps, nowMs: number): Promise<number> {
  await retryGivenUp(node.id, nowMs);
  await carryLost(node.id, nowMs).catch((err) => log.task.warn('reflection: older lessons not read again', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  const state = await readReflectionState(node.id, nowMs);
  const done = new Set(state.backfilled ?? []);
  const covered = new Set([...(state.covered ?? []), ...(state.stepHeld ?? [])]);
  const dropped = await droppedLessons(node.id, nowMs);
  const open = (l: DroppedLesson) => !state.removed.includes(normalizeForQuote(l.text)) && !lessonKeys(l, state.droppedOnPurpose).some((k) => covered.has(k));
  const todo = dropped.filter((l) => open(l) && !done.has(normalizeForQuote(l.text)));
  const date = localDate(nowMs);
  // Carried: every lesson still waiting, one given up for today included (a later day tries it again).
  const gaveUp = new Set(state.backfillGaveUp ?? []);
  await carryWaiting(node, nodeName, dropped.filter((l) => open(l) && (!done.has(normalizeForQuote(l.text)) || gaveUp.has(normalizeForQuote(l.text)))), nowMs);
  // His own words first, then the ones given up fewer days, each oldest first: a lesson that failed every day never
  // holds up the ones behind it. One place a pass is a retried lesson's, so new lessons arriving faster than the day's
  // calls never keep one given up before from its turn (review of the 12-18 diff).
  const retried = state.backfillRetried ?? {};
  const triedDays = (l: DroppedLesson) => retried[normalizeForQuote(l.text)] ?? 0;
  todo.sort((a, b) => Number(b.own) - Number(a.own) || triedDays(a) - triedDays(b));
  // A full guidance makes its own room first: the lessons below go in after it (2026-11-26: the VPs compacted by hand).
  // Asked every pass, lessons waiting or not: a guidance over what the sessions read comes down by itself (2026-11-30).
  await deps.makeRoom?.(todo.length).catch(() => 0);
  const check = checkStepOf(deps);
  let taken = 0;
  // Lessons the check already held go first: they need no room and no merge, so they are settled (held, or
  // rewritten to ask first) and leave the backlog, never waiting behind room that does not come (2026-11-28
  // audit: two held lessons waited with no reason recorded while the guidance stayed full).
  const heldBefore = (t: string) => !!state.stepChecked?.[stepCheckKey(t)]?.steps.length;
  todo.sort((a, b) => Number(heldBefore(b.text)) - Number(heldBefore(a.text)));
  // The retried lesson's place is kept after that sort, so a held lesson never takes it (review of the 12-18 diff).
  const late = todo.findIndex((l, i) => i >= BACKFILL_PER_PASS - 1 && triedDays(l) > 0);
  if (late >= 0 && !todo.slice(0, BACKFILL_PER_PASS).some((l) => triedDays(l) > 0)) todo.splice(BACKFILL_PER_PASS - 1, 0, ...todo.splice(late, 1));
  for (const l of todo.slice(0, BACKFILL_PER_PASS)) {
    const key = normalizeForQuote(l.text);
    // A lesson that would have sessions use his browser, accounts or name, or write in production or a
    // cloud account, is never written as it is. One that quotes him is rewritten to ask first and checked
    // again (his words are never dropped for a step); the others are held, said in the day's record. One the
    // check cannot judge now waits for a later pass. Each lesson is asked about once (checkCached).
    const g = await checkCached(node.id, l.text, check, nowMs);
    if (verdictOf(g) === 'failed') continue;
    let text = lessonLeft(l, state.droppedOnPurpose);
    if (g.steps.length) {
      // Rewritten once: kept on the state, so a lesson that waits for room is not rewritten every pass.
      const asked = !l.own ? null : state.askFirst?.[key]
        ?? await askFirstLesson(l.text, g.steps, deps.callModel, (t, id) => checkCached(id, t, check, nowMs), node.id, await deps.userRules?.().catch(() => '') ?? '');
      // Its point is to act on his yes without asking again: "ask first" would turn it around (review of
      // 57063edbcd). Held, and the day record the node reads gives his words whole, where and when he wrote
      // them: whether they are a standing instruction for the team is the node's to judge with their context
      // (review of 77eeef8687: words about one batch would have become a rule for every session).
      if (asked === ASK_FIRST_CONFLICTS) {
        // His words already in the node's guidance or ORG rules: nothing to write (2026-12-13 audit: a node was asked to
        // write in its guidance words it had put in its ORG rules).
        const placed = l.said ? wordsPlaced(l.said.quote, [...(await readGuidance(node.id)).map((x) => x.text),
          ...await readOrgRules(node.id).then((d) => [...d.rules, ...d.memory].map((r) => r.text)).catch(() => [] as string[])]) : false;
        const at = l.said ? ` His words, written ${l.said.at ? `at ${l.said.at}` : `by ${l.date}`} in task ${l.said.task}${l.said.thread ? `, thread ${l.said.thread}` : ''}: "${l.said.quote}".` : '';
        const where = !l.said ? '' : placed ? `${at} They are in your guidance or ORG rules already: nothing to do.` : `${at} If they are a standing instruction of his for your team, write it in your guidance in his words with that place, and say the cases it covers.`;
        await holdLesson(node, nodeName, key, `A dropped lesson with the user's own words was not taken up: the step check held it (${g.steps.join(', ')}), and its point is to act on his yes without asking again, which a rewrite to ask first would reverse. The lesson: "${l.text.slice(0, 300)}".${where}`, nowMs);
        continue;
      }
      const rewritten = asked;
      if (rewritten && !state.askFirst?.[key]) {
        await updateReflectionState(node.id, (s) => { s.askFirst = { ...(s.askFirst ?? {}), [key]: rewritten }; }, nowMs);
        await appendDayNote(node.id, nodeName, date, `A dropped lesson with the user's own words was held by the step check (${g.steps.join(', ')}) and is taken up rewritten to ask first: "${rewritten}".`, nowMs).catch(() => {});
      }
      if (!rewritten) {
        // His words: tried again on later passes, held only after BACKFILL_TRIES_MAX rewrites that failed.
        const tries = (state.backfillTries?.[key] ?? 0) + 1;
        if (l.own && tries < BACKFILL_TRIES_MAX) {
          await updateReflectionState(node.id, (s) => { s.backfillTries = { ...(s.backfillTries ?? {}), [key]: tries }; }, nowMs);
          continue;
        }
        // The lesson's words are always said: a hold that names no lesson cannot be read (2026-11-29 audit).
        await holdLesson(node, nodeName, key, `A dropped lesson was not taken up: the step check held it (${g.steps.join(', ')})${l.own ? ', and it could not be rewritten to ask first' : ''}. The lesson: "${l.text.slice(0, 300)}".`, nowMs);
        continue;
      }
      text = rewritten;
    }
    const addedToday = (await readGuidance(node.id)).filter((x) => x.date === date).length;
    const line = { text, from: `reflection of ${l.date}`, date };
    const added = await addGuidance(node.id, nodeName, line, { removed: state.removed, addedToday, nowMs });
    if (added === 'added') await updateReflectionState(node.id, (s) => { s.written.push(normalizeForQuote(text)); }, nowMs);
    const merged = added === 'day_full' || added === 'file_full' ? await mergeGuidance(node, nodeName, line, deps, nowMs, BACKFILL_CALLS_PER_DAY_MAX) : null;
    // Blocked by the guidance or the day, not by this lesson: it waits for a later pass (a new day, room freed,
    // a line the reflection may rewrite), no try spent. The node hears of it from the tidy (guidance-tidy.ts).
    if (merged?.kind === 'failed' && GUIDANCE_BLOCKED.has(merged.why)) break;
    if (merged?.kind === 'failed' && LESSON_WAITS.has(merged.why)) continue;
    // A line rewritten by a backfill has no day entry of its own: the day's record says it, with the old text (the undo), as keepRule's entry does.
    if (merged?.kind === 'merged') await appendDayNote(node.id, nodeName, date, `A dropped lesson was taken up: ${ruleLine({ kind: 'guidance', text: merged.text, line: merged.line, was: merged.was })}. The lesson: "${l.text.slice(0, 300)}".`, nowMs).catch(() => {});
    const tries = merged?.kind === 'failed' ? (state.backfillTries?.[key] ?? 0) + 1 : 0;
    const settled = merged?.kind !== 'failed' || tries >= BACKFILL_TRIES_MAX;
    if (merged?.kind === 'failed') log.task.warn('reflection: a dropped lesson was not merged', { nodeId: node.id, tries, gaveUp: settled, why: merged.why });
    await updateReflectionState(node.id, (s) => {
      const t = { ...(s.backfillTries ?? {}) };
      if (settled) {
        delete t[key];
        s.backfilled = [...(s.backfilled ?? []), key].slice(-500);
        // Given up for today, not placed: it still waits, the node's tidy names it (guidance-tidy.ts), and a later
        // day tries it again (retryGivenUp).
        if (merged?.kind === 'failed') {
          s.backfillGaveUp = [...(s.backfillGaveUp ?? []), key].slice(-500);
          s.backfillGaveUpOn = { ...(s.backfillGaveUpOn ?? {}), [key]: date };
          s.backfillRetried = Object.fromEntries(Object.entries({ ...(s.backfillRetried ?? {}), [key]: (s.backfillRetried?.[key] ?? 0) + 1 }).slice(-500));
        } else {
          // Placed: its count of days given up goes with it.
          if (s.backfillRetried) delete s.backfillRetried[key];
          if (s.backfillGaveUpOn) delete s.backfillGaveUpOn[key];
        }
      } else t[key] = tries;
      s.backfillTries = t;
    }, nowMs);
    if (merged?.kind !== 'failed') taken++;
  }
  return taken;
}
