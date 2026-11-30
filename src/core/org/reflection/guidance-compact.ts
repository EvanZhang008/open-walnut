/**
 * A full team guidance is made room in by the reflection itself (2026-11-26, Walnut VP: with the hint's
 * room spent, lessons waited and the VPs compacted the file by hand every day, one for the third time).
 * One model call proposes edits to the lines the reflection wrote (never a line the user wrote himself):
 * lines on one subject (two or more) said as ONE general rule, or one long line said as the rule it
 * states. Since 2026-11-30 an edit generalizes instead of keeping everything (the user: "You must
 * generalize it"; one node's list had grown to 41 lines and 15.6 KB, of which sessions read the first
 * 3,600 characters, because each edit had to keep every point, example, name and number): the
 * incident's detail goes, the rule stays. It also runs with no lesson waiting whenever the list is over
 * what the sessions read, so a long file comes down within a few days without a person.
 * Each edit is checked on its own: by rule (it frees room, shares words with each old line above a low
 * floor, same language, the injection screen) and by a second call that names an edit a reader would
 * follow against an old rule, one that drops a distinct rule, or one that joins rules of no common
 * subject (a model rewriting many lines at once changed their meaning, guidance-align.ts); dropped
 * examples and detail are no loss. A refused edit is named with its reason in the next call. The old
 * lines are kept in the day record, the undo; waiting lessons then go in by the backfill. At most
 * COMPACT_CALLS_PER_DAY_MAX edit calls a day, each with one check call. A new line passes the step check
 * as any line the reflection writes.
 */
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { normalizeForQuote } from './judge.js';
import { screenSkillWrite } from '../../memory-safety.js';
import { appendDayNote, readGuidance, replaceGuidanceLines, type GuidanceLine } from './records.js';
import { localDate, readReflectionState, updateReflectionState } from './state.js';
import { checkCached, checkStepOf, verdictOf } from './step-gate.js';
import { guidanceRoomLeft } from './team-guidance-hint.js';
import { kept, mostlyCjk, reflectionsOwn, type MergeDeps } from './guidance-merge.js';
import { GUIDANCE_LINE_MAX } from './guidance-budget.js';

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
 * the meaning is held by the check call (COMPACT_CHECK_SYSTEM).
 */
export const KEEP_COMPACT_MIN = 0.4;

export const COMPACT_SYSTEM = [
  'You keep a team\'s guidance: a short list of general rules, one a line, that every session of the team reads. It is longer than what the sessions read, so the same rules must be said in fewer characters.',
  `Propose up to ${COMPACT_EDITS_MAX} edits, each line in at most one edit, never a line marked (the user's own):`,
  `- lines on one subject (two or more, up to ${COMPACT_EDIT_LINES_MAX}) said as ONE general rule, or`,
  '- one long line said as the general rule it states.',
  `A line states the general rule its cases share, in one sentence: drop the incident's detail, examples, dates, names and numbers unless the rule cannot be followed without them. Keep the rules that prevent the costliest or most repeated mistakes and let lesser ones go; never reverse what an old line tells a reader to do, and never join rules that share no subject. At most ${GUIDANCE_LINE_MAX} characters, no line breaks, clearly shorter than the old line(s), in the language the lines are written in. Edits listed under REFUSED BEFORE failed for the reason given: fix that or pick other lines.`,
  'Answer only JSON: {"edits": [{"lines": [<number>, ...], "text": "<the new line>"}]}',
].join('\n');

export const COMPACT_CHECK_SYSTEM = [
  'Each numbered edit below replaces one or more rules of a team\'s guidance with one shorter, more general line. The list is kept short on purpose: every session reads it, so it holds the few rules that matter most, and the old lines stay in the day\'s record.',
  'An edit LOSES only when a reader following the new line would act AGAINST what an old line tells them to do, or when it joins rules that share no subject (a reader looking for one would not find the other). A dropped example, detail, name, date or number is no loss; nor is a lesser rule of an old line that the general line no longer states, nor a rule said in more general words.',
  'Answer only JSON: {"lost": [<edit numbers>], "why": {"<edit number>": "<what the new line contradicts or wrongly joins>"}}',
].join('\n');

/** One edit: the line numbers it replaces (one or more) and the new line. */
export type CompactEdit = { lines: number[]; text: string };
export type CompactRefusal = { lines: number[]; why: string };
export type CompactResult = { kind: 'read'; edits: CompactEdit[]; refused: CompactRefusal[] } | { kind: 'failed'; why: string };

/** One edit checked against the lines by rule: why it is refused, or '' when it holds. Pure. */
function editRefusal(nums: readonly number[], text: string, lines: readonly GuidanceLine[], targets: ReadonlySet<number>): string {
  if (!nums.length || nums.length > COMPACT_EDIT_LINES_MAX || new Set(nums).size !== nums.length || nums.some((n) => !lines[n - 1])) return `not 1 to ${COMPACT_EDIT_LINES_MAX} different lines of the list`;
  if (nums.some((n) => !targets.has(n))) return 'a line the user wrote himself';
  const old = nums.map((n) => lines[n - 1]!.text);
  if (!text || text.length > GUIDANCE_LINE_MAX) return `no line, or one over ${GUIDANCE_LINE_MAX} characters`;
  if (text.length > old.reduce((s, l) => s + l.length, 0) - FREES_MIN) return 'the line frees no room';
  for (const l of old) if (mostlyCjk(l) !== mostlyCjk(text)) return 'the lines are in another language than the rewrite';
  // The rewrite is drawn from the old lines: most of its words are theirs. Measured against them together, since
  // one general line said for six shares few words with each (2026-11-30 replay on a real 37-line list: a
  // per-line floor refused 6 of 8 edits a round and the list never shrank). Whether they share a subject is the check call's.
  if (kept(text, old.join(' ')) < KEEP_COMPACT_MIN) return 'the rewrite is not drawn from the old lines';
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

/** The check call's answer read: the edits (1-based, in `edits`' order) it says lost a point, with why. Null when unreadable. Pure. */
export function readCompactCheck(raw: string, count: number): Map<number, string> | null {
  let a: { lost?: unknown; why?: unknown };
  try { a = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { return null; }
  if (!Array.isArray(a.lost)) return null;
  const why = a.why && typeof a.why === 'object' ? a.why as Record<string, unknown> : {};
  const out = new Map<number, string>();
  for (const n of a.lost) if (Number.isInteger(n) && n >= 1 && n <= count) out.set(n, typeof why[n] === 'string' ? `it loses ${why[n]}` : 'it loses a point of a line');
  return out;
}

function checkPrompt(edits: readonly CompactEdit[], lines: readonly GuidanceLine[]): string {
  return edits.map((e, i) => [`EDIT ${i + 1}:`, ...e.lines.map((n) => `OLD: ${lines[n - 1]!.text}`), `NEW: ${e.text}`].join('\n')).join('\n\n');
}

/**
 * Make room when little is left and lessons wait, or when the list is over what the sessions read with
 * none waiting (2026-11-30: a 41-line file never came down while no lesson waited), up to today's calls.
 * `waiting` says how many lessons wait (guidance-merge.ts backfillDropped counts them). Answers the edits made.
 */
export async function compactGuidance(node: Task, nodeName: string, waiting: number, deps: Pick<MergeDeps, 'callModel' | 'checkStep'>, nowMs: number): Promise<number> {
  const check = checkStepOf(deps);
  const date = localDate(nowMs);
  let made = 0;
  let refusedBefore: string[] = [];
  let over = false;
  for (;;) {
    const lines = await readGuidance(node.id);
    const room = guidanceRoomLeft(nodeName, lines.map((l) => l.text));
    // Over the room, the pass makes the same headroom a waiting lesson would: the next lesson then fits.
    over ||= room < 0;
    if (room >= COMPACT_ROOM_MIN || (!waiting && !over)) break;
    const state = await readReflectionState(node.id, nowMs);
    // A line with its source note, or one the reflection remembers writing, is the reflection's; the rest are the user's.
    const written = new Set(state.written);
    const targets = new Set(lines.flatMap((l, i) => (reflectionsOwn(l, written) ? [i + 1] : [])));
    if (!targets.size) break;
    // The user's own lines alone fill the room: no edit of the reflection's can make it (no call spent on it).
    if (guidanceRoomLeft(nodeName, lines.filter((_, i) => !targets.has(i + 1)).map((l) => l.text)) < COMPACT_ROOM_MIN) break;
    const took = await updateReflectionState(node.id, (s) => {
      const c = s.compacts?.date === date ? s.compacts : { date, count: 0, freed: 0 };
      if (c.count >= COMPACT_CALLS_PER_DAY_MAX) return false;
      s.compacts = { ...c, count: c.count + 1 };
      return true;
    }, nowMs);
    if (!took) break;
    const prompt = [
      `NEEDED: at least ${COMPACT_ROOM_MIN - room} characters fewer in all (at most ${GUIDANCE_LINE_MAX} characters a line).`, '',
      'THE LINES:', ...lines.map((l, i) => `${i + 1}. ${l.text}${targets.has(i + 1) ? '' : ' (the user\'s own)'}`),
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
      continue;
    }
    const refused = [...r.refused];
    let edits = r.edits;
    if (edits.length) {
      // The meaning check: an unreadable answer takes no edit (a lost rule costs more than a day's wait).
      let checked: string;
      try { checked = await deps.callModel(COMPACT_CHECK_SYSTEM, checkPrompt(edits, lines), node.id); } catch (err) { await failedCall(err); break; }
      const lost = readCompactCheck(checked, edits.length);
      if (!lost) {
        log.task.warn('reflection: the guidance edits could not be checked', { nodeId: node.id, answer: checked.slice(0, 200) });
        continue;
      }
      refused.push(...edits.flatMap((e, i) => (lost.has(i + 1) ? [{ lines: e.lines, why: lost.get(i + 1)! }] : [])));
      edits = edits.filter((_, i) => !lost.has(i + 1));
    }
    // Named by their words, so the next call (with new numbers) can be told what failed.
    refusedBefore = refused.slice(0, COMPACT_EDITS_MAX).map((x) => `- ${x.lines.map((n) => `"${lines[n - 1]?.text.slice(0, 60) ?? n}..."`).join(' with ')}: ${x.why}`);
    for (const e of edits) {
      const old = e.lines.map((n) => lines[n - 1]!);
      // The first line's source and date stay: an edit is no new line of today (records.ts day cap counts dates).
      const next = { text: e.text, from: old[0]!.from, date: old[0]!.date };
      // The new line is checked for a step as any line the reflection writes (review of 57063edbcd).
      const g = await checkCached(node.id, e.text, check, nowMs);
      if (verdictOf(g) !== 'pass') {
        refusedBefore.push(`- ${old.map((l) => `"${l.text.slice(0, 60)}..."`).join(' with ')}: the new line was held by the step check`);
        // Said where the audit reads it (2026-11-28 audit: held edits left no reason anywhere).
        log.task.info('reflection: a guidance edit was held by the step check', { nodeId: node.id, verdict: verdictOf(g), steps: g.steps, why: g.why.slice(0, 200), text: e.text.slice(0, 200) });
        continue;
      }
      const keys = old.map((l) => normalizeForQuote(l.text));
      const into = normalizeForQuote(e.text);
      // The new line is the reflection's before it is in the file: cut off between the two, the old lines
      // are still in `written` and the file, never read as deleted by the user (review of 57063edbcd).
      await updateReflectionState(node.id, (s) => { if (!s.written.includes(into)) s.written.push(into); }, nowMs);
      const done = await replaceGuidanceLines(node.id, nodeName, old.map((l) => l.text), next);
      if (done === 'gone') continue;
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
      made++;
    }
    if (refused.length) log.task.warn('reflection: guidance edits refused', { nodeId: node.id, refused: refused.map((x) => x.why) });
  }
  if (made) log.task.info('reflection: guidance said shorter to make room', { nodeId: node.id, made, waiting, over });
  return made;
}
