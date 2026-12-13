/**
 * A full team guidance is made room in by the reflection itself (2026-11-26, Walnut VP: with the hint's
 * room spent, lessons waited and the VPs compacted the file by hand every day, one for the third time).
 * One model call proposes edits to the lines the reflection wrote (never a line the user wrote himself, one
 * quoting him, one the node wrote or put back in the last week, or one the reflection itself wrote or rewrote in the
 * last day: state.ts teamKeptLines, ownRecentLines; so its own line is said shorter at most once a day, and never an
 * edit's output again in the same pass):
 * lines on one subject (two or more) said as ONE general rule, or one long line said as the rule it
 * states. Since 2026-11-30 an edit generalizes instead of keeping everything (the user: "You must
 * generalize it"; one node's list had grown to 41 lines and 15.6 KB, of which sessions read the first
 * 3,600 characters, because each edit had to keep every point, example, name and number): the
 * incident's detail and lesser rules go, the rules that matter most stay.
 *
 * When it runs: while lessons wait and less than COMPACT_ROOM_MIN is left or the file holds
 * GUIDANCE_LINES_MAX lines, and with none waiting whenever the list is over what the sessions read (then
 * until it fits), so a long file comes down within a few days without a person. A pass ends after a call
 * that made no edit; what was refused is kept for the next pass's call (state.ts compacts.refused). It
 * makes no call when the user's own lines alone leave the goal out of reach.
 *
 * Each edit is checked on its own. By rule: it frees room; most of the new line's words come from the old
 * lines together (KEEP_COMPACT_MIN), and every old line it names shares at least SHARED_TOKENS_MIN words
 * with it (so an edit naming six lines that restates one is a deletion, refused); same language; the
 * injection screen; and the new line reads as no other line of the file. Then by the check call
 * (guidance-check.ts), which refuses only a new line a reader would follow against an old one, or one that
 * joins rules of no common subject, or drops two or more steps of one rule; dropped examples and one lesser rule are no loss. The old lines are kept
 * in the day record, the undo; waiting lessons then go in by the backfill. At most
 * COMPACT_CALLS_PER_DAY_MAX edit calls a day, each with one check call. A new line passes the step check
 * as any line the reflection writes.
 */
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { normalizeForQuote } from './judge.js';
import { screenSkillWrite } from '../../memory-safety.js';
import { appendDayNote, readGuidance, replaceGuidanceLines, type GuidanceLine } from './records.js';
import { localDate, ownRecentLines, readReflectionState, teamKeptLines, updateReflectionState } from './state.js';
import { checkCached, checkStepOf, verdictOf } from './step-gate.js';
import { guidanceRoomLeft } from './team-guidance-hint.js';
import { contentTokens, kept, mostlyCjk, reflectionsOwn, rewritable, type MergeDeps } from './guidance-merge.js';
import { GUIDANCE_LINE_MAX, GUIDANCE_LINES_MAX } from './guidance-budget.js';
import { EDIT_CHECK_SYSTEM, editCheckPrompt, readEditCheck } from './guidance-check.js';

/**
 * Edit calls a day. 12 since 2026-11-30 (4 before): with each edit call making up to COMPACT_EDITS_MAX
 * edits, a 41-line file comes inside the hint in about three days even when most edits are refused.
 */
export const COMPACT_CALLS_PER_DAY_MAX = 12;
/** Room below this, with lessons waiting or the list over the room, is made (the tidy's own threshold, guidance-tidy.ts TIDY_ROOM_MIN). */
export const COMPACT_ROOM_MIN = 200;
/** Edits one call may propose (2026-11-26 replay on the real files: the fullest was 450 over, and a pair freed 7 to 35 characters). */
export const COMPACT_EDITS_MAX = 8;
/** Lines one edit may say as one general rule. */
export const COMPACT_EDIT_LINES_MAX = 6;
/**
 * The edit call's answer room: up to COMPACT_EDITS_MAX lines of up to GUIDANCE_LINE_MAX characters (2026-11-26 on
 * production: at the default 3000 tokens, eight Chinese edits were cut off and the answer read as no JSON).
 */
export const COMPACT_MAX_TOKENS = 8000;
/** An edit frees at least this many characters, or it is no room made. */
const FREES_MIN = 12;
/**
 * The share of the new line's content words found in the old lines together (guidance-merge.ts `kept`).
 * A general rule keeps few of each case's words, so this only refuses a line drawn from somewhere else;
 * the meaning is held by the check call (guidance-check.ts EDIT_CHECK_SYSTEM).
 */
export const KEEP_COMPACT_MIN = 0.4;
/**
 * Content words (Latin words of 4+ letters, CJK character pairs) every old line an edit names shares with
 * the new line, at least: a count, not a share (a share per line refused real general edits, above), so a
 * line the new one does not touch at all is not silently deleted.
 */
export const SHARED_TOKENS_MIN = 2;
/** Refusals kept for the next pass's call. */
const REFUSED_KEPT = COMPACT_EDITS_MAX;
/**
 * A line that ends as a sentence ends (Latin or CJK stop, question or exclamation mark, a closing quote or bracket):
 * a rewrite of lines any of which ends so, that does not, is cut off (2026-12-09 audit: an edit ended on half a word).
 */
const SENTENCE_END_RE = /[.!?\u3002\uff01\uff1f\u2026"'`\u201d\u2019\u300d\u300f\u3011\u300b)\]\uff09]$/;

export const COMPACT_SYSTEM = [
  'You keep a team\'s guidance: a short list of general rules, one a line, that every session of the team reads. It is longer than what the sessions read, so the same rules must be said in fewer characters.',
  `Propose up to ${COMPACT_EDITS_MAX} edits, each line in at most one edit, never a line marked (kept as it is):`,
  `- lines on one subject (two or more, up to ${COMPACT_EDIT_LINES_MAX}) said as ONE general rule, or`,
  '- one long line said as the general rule it states.',
  `A line states the general rule its cases share, in one sentence: drop the incident's detail, examples, dates, names and numbers unless the rule cannot be followed without them. Keep the rules that prevent the costliest or most repeated mistakes and let lesser ones go; never reverse what an old line tells a reader to do, and never join rules that share no subject. At most ${GUIDANCE_LINE_MAX} characters, no line breaks, clearly shorter than the old line(s), in the language the lines are written in. Edits listed under REFUSED BEFORE failed for the reason given: fix that or pick other lines.`,
  'Answer only JSON: {"edits": [{"lines": [<number>, ...], "text": "<the new line>"}]}',
].join('\n');

/** One edit: the line numbers it replaces (one or more) and the new line. */
export type CompactEdit = { lines: number[]; text: string };
export type CompactRefusal = { lines: number[]; why: string };
export type CompactResult = { kind: 'read'; edits: CompactEdit[]; refused: CompactRefusal[] } | { kind: 'failed'; why: string };

/**
 * The limits a line sets, each as its core: the negation and what it negates (in English up to three words after it,
 * in Chinese "bu" and up to four characters after it, its other negations read as "bu"). A freedom is no limit ("no
 * need to ask", "not only", "no longer", "without asking"; Chinese "no need", "not", "others", "especially").
 * Said shorter, a limit keeps its core; dropped or turned into a permission, it does not. Pure.
 */
const ZH_NEG_RE = /(?:\u4e0d\u8981|\u4e0d\u80fd|\u4e0d\u5f97|\u4e0d\u518d|\u4e0d\u8bb8|\u522b\u518d|\u5207\u52ff|\u7981\u6b62|\u4e25\u7981|\u6ca1\u6709|\u6ca1|(?<!\u7279)\u522b(?![\u7684\u4eba])|\u52ff)/g;
const ZH_NOT_RE = /(?<!\u8981)\u4e0d(?![\u540c\u65ad\u5c11\u4e45\u8fc7\u4ec5\u4f46\u7136\u7ba1\u8bba\u6b62\u662f\u7528\u5fc5\u8981])([\u4e00-\u4e0c\u4e0e-\u9fff]{1,4})/g;
const EN_NEG = String.raw`(?:never|not|no|don't|do not|nor|cannot|can't|won't|shouldn't|mustn't|must not)`;
const EN_NOT_RE = new RegExp(String.raw`\b${EN_NEG}\s+(?!(?:only|just|longer|matter|need|more than)\b)((?:[\w'-]+\s*){1,4})`, 'gi');
/** Small words a limit's core leaves out. */
const EN_SMALL = new Set('to be the a an it its him his her them they he she you your ever on in of for at by and or with any'.split(' '));
export function limitCoresOf(line: string): string[] {
  const zh = line.replace(ZH_NEG_RE, '\u4e0d');
  const en = [...line.matchAll(EN_NOT_RE)].map((m) => m[1]!.toLowerCase().split(/\s+/).filter((w) => w.length >= 3 && !EN_SMALL.has(w)).slice(0, 3))
    .filter((ws) => ws.length).map((ws) => `not ${ws.join(' ')}`);
  return [...[...zh.matchAll(ZH_NOT_RE)].map((m) => m[0]), ...en];
}
/**
 * Whether a rewrite keeps a limit's core: in English one of its words with a negation at most three words before it
 * in one clause;
 * in Chinese a negation of the same first character, or of two characters of it in a row (review of the 12-13 diff: a
 * negation anywhere in the line, or one character shared, let "never do X" become "do X only when needed"). Pure.
 */
export function keepsLimit(core: string, text: string): boolean {
  // English: in one clause of the rewrite, a negation with one of the core's words at most three words after it.
  if (core.startsWith('not ')) {
    const words = core.slice(4).split(' ');
    return text.split(/[;,.:!?]/).some((cl) => words.some((w) => new RegExp(String.raw`\b${EN_NEG}\s+(?:\S+\s+){0,2}["'(]?${w.replace(/[^\w'-]/g, '')}`, 'i').test(cl)));
  }
  const want = core.slice(1);
  const pairs = [...want].slice(0, -1).map((ch, k) => ch + want[k + 1]!);
  return [...text.replace(ZH_NEG_RE, '\u4e0d').matchAll(ZH_NOT_RE)].some((m) => m[1]![0] === want[0] || pairs.some((p) => m[1]!.includes(p)));
}

/** One edit checked against the lines by rule: why it is refused, or '' when it holds. Pure. */
function editRefusal(nums: readonly number[], text: string, lines: readonly GuidanceLine[], targets: ReadonlySet<number>): string {
  if (!nums.length || nums.length > COMPACT_EDIT_LINES_MAX || new Set(nums).size !== nums.length || nums.some((n) => !lines[n - 1])) return `not 1 to ${COMPACT_EDIT_LINES_MAX} different lines of the list`;
  if (nums.some((n) => !targets.has(n))) return 'a line kept as it is: the user wrote it, it holds his words, or it was written lately';
  const old = nums.map((n) => lines[n - 1]!.text);
  if (!text || text.length > GUIDANCE_LINE_MAX) return `no line, or one over ${GUIDANCE_LINE_MAX} characters`;
  if (text.length > old.reduce((s, l) => s + l.length, 0) - FREES_MIN) return 'the line frees no room';
  if (old.some((l) => SENTENCE_END_RE.test(l.trim())) && !SENTENCE_END_RE.test(text)) return 'the rewrite does not end as a sentence: it reads as cut off';
  for (const l of old) if (mostlyCjk(l) !== mostlyCjk(text)) return 'the lines are in another language than the rewrite';
  // The rewrite is drawn from the old lines: most of its words are theirs. Measured against them together, since
  // one general line said for six shares few words with each (2026-11-30 replay on a real 37-line list: a
  // per-line floor refused 6 of 8 edits a round and the list never shrank). Whether they share a subject is the check call's.
  if (kept(text, old.join(' ')) < KEEP_COMPACT_MIN) return 'the rewrite is not drawn from the old lines';
  // Each named line is touched by the rewrite: naming a line the new one shares nothing with deletes it.
  const words = contentTokens(text);
  for (const [i, l] of old.entries()) {
    const own = contentTokens(l);
    let n = 0;
    for (const t of own) if (words.has(t)) n++;
    if (n < Math.min(SHARED_TOKENS_MIN, own.size)) return `the rewrite says nothing of line ${nums[i]}`;
  }
  // A clause that sets a limit (never, not, don't, no need) is never dropped by rule: a reader following the new line
  // would do what the old one forbade (2026-12-13 audit: "do not play it to him" left a line and the check let it go).
  for (const [i, l] of old.entries()) {
    const lost = limitCoresOf(l).find((c) => !keepsLimit(c, text));
    if (lost) return `the rewrite drops a limit of line ${nums[i]}: "${lost}"`;
  }
  if (screenSkillWrite(text, 'reflection guidance compact')) return 'the rewrite was refused by the injection screen';
  return '';
}

/** The edit objects written out whole in an answer that does not parse (one cut off by its token limit). Pure. */
function completeEdits(raw: string): unknown[] {
  const out: unknown[] = [];
  for (const m of raw.matchAll(/\{\s*"lines"\s*:\s*\[[\d\s,]*\]\s*,\s*"text"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}/g)) {
    try { out.push(JSON.parse(m[0])); } catch { /* not whole */ }
  }
  return out;
}

/** The model's answer read and each edit checked by rule; `targets` are the lines it may change. Pure. */
export function readCompact(raw: string, lines: readonly GuidanceLine[], targets: ReadonlySet<number>): CompactResult {
  let a: { edits?: unknown; merges?: unknown; lines?: unknown; text?: unknown };
  try { a = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch {
    // An answer cut off mid-way still holds the edits written out whole before the cut.
    const whole = completeEdits(raw);
    if (!whole.length) return { kind: 'failed', why: 'the answer is not JSON' };
    a = { edits: whole };
  }
  const list = Array.isArray(a.edits) ? a.edits : Array.isArray(a.merges) ? a.merges : a.lines ? [a] : [];
  const edits: CompactEdit[] = [];
  const refused: CompactRefusal[] = [];
  const used = new Set<number>();
  for (const m of list.slice(0, COMPACT_EDITS_MAX) as Array<{ lines?: unknown; text?: unknown }>) {
    const nums = Array.isArray(m?.lines) ? m.lines.filter((n): n is number => Number.isInteger(n)) : [];
    if (!nums.length) continue;
    const text = typeof m.text === 'string' ? m.text.replace(/\s+/g, ' ').trim() : '';
    const why = nums.some((n) => used.has(n)) ? 'a line already in another edit' : editRefusal(nums, text, lines, targets);
    if (why) { refused.push({ lines: nums, why }); continue; }
    nums.forEach((n) => used.add(n));
    edits.push({ lines: nums, text });
  }
  if (!edits.length && !refused.length) return { kind: 'failed', why: 'no edit in the answer' };
  return { kind: 'read', edits, refused };
}

/**
 * Make room when lessons wait and little room is left or the file is at its line cap, or when the list is
 * over what the sessions read with none waiting (2026-11-30: a 41-line file never came down while no lesson
 * waited), up to today's calls. `waiting` says how many lessons wait (guidance-merge.ts backfillDropped
 * counts them). Answers the edits made.
 */
export async function compactGuidance(node: Task, nodeName: string, waiting: number, deps: Pick<MergeDeps, 'callModel' | 'checkStep'>, nowMs: number): Promise<number> {
  const check = checkStepOf(deps);
  const date = localDate(nowMs);
  // A waiting lesson needs headroom and a free line; with none waiting, the list need only fit.
  const roomGoal = waiting ? COMPACT_ROOM_MIN : 0;
  let made = 0;
  // The lines this pass's edits made: never an edit's input again in the same pass (2026-12-09 audit), whatever the stamps say.
  const madeNow = new Set<string>();
  for (;;) {
    const lines = await readGuidance(node.id);
    const room = guidanceRoomLeft(nodeName, lines.map((l) => l.text));
    const fewer = waiting && lines.length >= GUIDANCE_LINES_MAX ? lines.length - GUIDANCE_LINES_MAX + 1 : 0;
    if (room >= roomGoal && !fewer) break;
    const state = await readReflectionState(node.id, nowMs);
    // A line with its source note, or one the reflection remembers writing, is the reflection's; the rest are the user's.
    const written = new Set(state.written);
    // A line the step check let through only by his own rule keeps its words: said shorter, it lost the scope his rule
    // gave it (2026-12-03 audit: a compaction dropped the list of automated sources from his CR rule).
    // Judged now when no verdict is kept (a version reset empties them; review of the v8 diff): one that cannot be judged is no target.
    const verdicts = await Promise.all(lines.map((l) => (reflectionsOwn(l, written) ? checkCached(node.id, l.text, check, nowMs).catch(() => null) : null)));
    // A line holding his own words, or one written lately, stays as it is (2026-12-08 audit: a line quoting him was
    // said as a paraphrase, and lessons a node had just put back were said shorter again; 2026-12-09 audit: one pass
    // merged its own merges twice more, and a lesson written 35 minutes before was said shorter).
    const teamKept = new Set([...teamKeptLines(state, nowMs, lines.map((l) => l.text)), ...ownRecentLines(state, nowMs), ...madeNow]);
    const targets = new Set(lines.flatMap((l, i) => (rewritable(l, written, teamKept) && verdicts[i] && verdictOf(verdicts[i]!) !== 'failed' && !verdicts[i]!.settled?.length ? [i + 1] : [])));
    if (!targets.size) {
      // Said where the audit reads it: every line is the user's, quotes him, or was written lately.
      log.task.info('reflection: no guidance line to make room in: every line is kept as it is', { nodeId: node.id, lines: lines.length });
      break;
    }
    // Out of reach even with the reflection's lines said as one: the user's own lines alone fill the room or
    // the line cap. No call is spent on it.
    const own = lines.filter((_, i) => !targets.has(i + 1)).map((l) => l.text);
    if (guidanceRoomLeft(nodeName, own) < roomGoal || (fewer && own.length + 1 >= GUIDANCE_LINES_MAX)) {
      // Said where the audit reads it (review of the 12-09 fix): the lines kept as they are leave no room to make.
      log.task.info('reflection: no guidance room to make: the lines kept as they are fill it', { nodeId: node.id, lines: lines.length, kept: own.length });
      break;
    }
    const took = await updateReflectionState(node.id, (s) => {
      const c = s.compacts?.date === date ? s.compacts : { date, count: 0, freed: 0 };
      if (c.count >= COMPACT_CALLS_PER_DAY_MAX) return false;
      s.compacts = { ...c, count: c.count + 1 };
      return true;
    }, nowMs);
    if (!took) break;
    const told = state.compacts?.date === date ? state.compacts.refused : undefined;
    const refusedBefore = Array.isArray(told) ? told.filter((x): x is string => typeof x === 'string') : [];
    const needed = [
      ...(room < roomGoal ? [`at least ${roomGoal - room} characters fewer in all`] : []),
      ...(fewer ? [`at least ${fewer} line${fewer === 1 ? '' : 's'} fewer`] : []),
    ];
    const prompt = [
      `NEEDED: ${needed.join(', and ')} (at most ${GUIDANCE_LINE_MAX} characters a line).`, '',
      'THE LINES:', ...lines.map((l, i) => `${i + 1}. ${l.text}${targets.has(i + 1) ? '' : ' (kept as it is)'}`),
      ...(refusedBefore.length ? ['', 'REFUSED BEFORE:', ...refusedBefore] : []),
    ].join('\n');
    // A call that fails (no answer, a throttle, a timeout) gives the day's call back and ends the pass: a later
    // pass tries again (2026-11-28 audit: four failed calls on a loaded Mac read as "not JSON" spent the day).
    const failedCall = async (error: unknown): Promise<void> => {
      await updateReflectionState(node.id, (s) => {
        if (s.compacts?.date === date && s.compacts.count > 0) s.compacts = { ...s.compacts, count: s.compacts.count - 1 };
      }, nowMs);
      log.task.warn('reflection: the guidance edit call failed, tried again on a later pass', { nodeId: node.id, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
    };
    let raw: string;
    try { raw = await deps.callModel(COMPACT_SYSTEM, prompt, node.id, { maxTokens: COMPACT_MAX_TOKENS }); } catch (err) { await failedCall(err); break; }
    const r = readCompact(raw, lines, targets);
    if (r.kind === 'failed') {
      log.task.warn('reflection: no guidance edit to make room', { nodeId: node.id, why: r.why, answer: raw.slice(0, 200) });
      break;
    }
    const refused = [...r.refused];
    let edits = r.edits;
    if (edits.length) {
      // The meaning check: an unreadable answer takes no edit (a lost rule costs more than a day's wait).
      let checked: string;
      try { checked = await deps.callModel(EDIT_CHECK_SYSTEM, editCheckPrompt(edits.map((e) => ({ old: e.lines.map((n) => lines[n - 1]!.text), text: e.text }))), node.id); } catch (err) { await failedCall(err); break; }
      const lost = readEditCheck(checked, edits.length);
      if (!lost) {
        log.task.warn('reflection: the guidance edits could not be checked', { nodeId: node.id, answer: checked.slice(0, 200) });
        break;
      }
      refused.push(...edits.flatMap((e, i) => (lost.has(i + 1) ? [{ lines: e.lines, why: lost.get(i + 1)! }] : [])));
      edits = edits.filter((_, i) => !lost.has(i + 1));
    }
    // Named by their words, so the next call (with new numbers) can be told what failed.
    const named = (old: readonly GuidanceLine[], why: string) => `- ${old.map((l) => `"${l.text.slice(0, 60)}..."`).join(' with ')}: ${why}`;
    const nextRefused = refused.map((x) => named(x.lines.map((n) => lines[n - 1] ?? { text: String(n) }), x.why));
    let applied = 0;
    for (const e of edits) {
      const old = e.lines.map((n) => lines[n - 1]!);
      // The first line's source and date stay: an edit is no new line of today (records.ts day cap counts dates).
      const next = { text: e.text, from: old[0]!.from, date: old[0]!.date };
      // The new line is checked for a step as any line the reflection writes (review of 57063edbcd).
      const g = await checkCached(node.id, e.text, check, nowMs);
      // A new line that passes only by his rule is a step said in fewer words than his: never written by an edit.
      if (verdictOf(g) !== 'pass' || g.settled?.length) {
        nextRefused.push(named(old, verdictOf(g) !== 'pass' ? 'the new line was held by the step check' : 'the new line rests on the user\'s own rule, so it keeps the old lines\' words'));
        // Said where the audit reads it (2026-11-28 audit: held edits left no reason anywhere).
        log.task.info('reflection: a guidance edit was held by the step check', { nodeId: node.id, verdict: verdictOf(g), steps: g.steps, why: g.why.slice(0, 200), text: e.text.slice(0, 200) });
        continue;
      }
      const keys = old.map((l) => normalizeForQuote(l.text));
      const into = normalizeForQuote(e.text);
      // The new line is the reflection's before it is in the file: cut off between the two, the old lines
      // are still in `written` and the file, never read as deleted by the user (review of 57063edbcd).
      const had = (await readReflectionState(node.id, nowMs)).written.includes(into);
      if (!had) await updateReflectionState(node.id, (s) => { if (!s.written.includes(into)) s.written.push(into); }, nowMs);
      const done = await replaceGuidanceLines(node.id, nodeName, old, next, nowMs);
      if (done !== 'replaced') {
        // Not written: the new line is not the reflection's after all, and the next call hears why.
        if (!had) await updateReflectionState(node.id, (s) => { s.written = s.written.filter((k) => k !== into); }, nowMs);
        nextRefused.push(named(old, done === 'gone' ? 'a line changed in the file meanwhile' : 'the new line reads as another line already in the list'));
        continue;
      }
      await updateReflectionState(node.id, (s) => {
        // The old lines leave `written`, and say they live on in the new one: a user who deletes it later
        // deletes them too, and they never come back as lessons (review of 57063edbcd).
        s.written = [...s.written.filter((k) => !keys.includes(k) && k !== into), into];
        const moved = (s.mergedLessons ?? []).map((x) => (keys.includes(x.line) ? { ...x, line: into } : x));
        s.mergedLessons = [...moved.filter((x) => !keys.includes(x.lesson)), ...keys.map((k) => ({ lesson: k, line: into }))].slice(-500);
        if (s.compacts?.date === date) s.compacts = { ...s.compacts, freed: s.compacts.freed + 1 };
      }, nowMs);
      const was = old.map((l) => `"${l.text}"`).join(' and ');
      const why = waiting ? 'for waiting lessons' : 'to fit what the sessions read';
      await appendDayNote(node.id, nodeName, date, `Guidance made room ${why}: ${old.length > 1 ? `${old.length} lines said as one rule` : 'a line said as its general rule'}, "${e.text}" (was ${was}).`, nowMs).catch(() => {});
      madeNow.add(into);
      made++;
      applied++;
    }
    await updateReflectionState(node.id, (s) => { if (s.compacts?.date === date) s.compacts = { ...s.compacts, refused: nextRefused.slice(0, REFUSED_KEPT) }; }, nowMs);
    if (refused.length) log.task.warn('reflection: guidance edits refused', { nodeId: node.id, refused: refused.map((x) => x.why) });
    // A call that made no edit ends the pass: the next one, with these refusals named, is a later pass's.
    if (!applied) break;
  }
  if (made) log.task.info('reflection: guidance said shorter to make room', { nodeId: node.id, made, waiting });
  return made;
}
