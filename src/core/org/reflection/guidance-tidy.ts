/**
 * A guidance that fills what the sessions read is the node's to tidy (2026-11-23 audit: with the
 * hint's room spent, every new lesson of a day was dropped as "not added" and nobody heard). Once a
 * day, while lessons wait for room, the node is told which ones and where its file is; it merges or
 * deletes lines with the work's context, and the waiting lessons go in on the next passes
 * (guidance-merge.ts backfillDropped). The reflection never rewrites the file wholesale itself: a
 * model rewriting many lines at once changed their meaning (guidance-align.ts).
 *
 * Since 2026-11-30 the guidance is a short list of general rules (guidance-budget.ts: one node's had grown
 * to 41 lines and 15.6 KB, of which sessions read the first 3,600 characters): the node is asked to say
 * lines as the general rule they state, not to keep every example, and a waiting lesson that is one more
 * case of a rule already stated needs no room.
 */
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { normalizeForQuote } from './judge.js';
import { droppedLessons, quotesSomeone, reflectionsOwn } from './guidance-merge.js';
import { GUIDANCE_LINES_MAX, GUIDANCE_QUOTED_ROOM } from './guidance-budget.js';
import { checkCached, checkStepOf, stepWords, verdictOf, type StepCheck } from './step-gate.js';
import { sessionNowOf } from './candidates.js';
import { guidanceFileOf, nearlySame, readGuidance } from './records.js';
import { localDate, readReflectionState, updateReflectionState } from './state.js';
import { guidanceRoomLeft, orgSkills, quotedLinesCut, quotedRoomLeft } from './team-guidance-hint.js';
import type { CallModel } from './judge.js';

/** Below this much free room a waiting lesson cannot go in (a line is at most GUIDANCE_LINE_MAX, 160 characters). */
export const TIDY_ROOM_MIN = 200;
/** Waiting lessons named in one note. */
const TIDY_LISTED_MAX = 8;

export interface TidyDeps {
  send: (task: Task, text: string, title: string) => Promise<boolean>;
  confirmSend?: (node: Task, task: Task, sessionId: string) => Promise<boolean | string>;
  currentSession?: (task: Task) => Promise<string>;
  /** For settleCovered: the model, his standing rules and the org's skills (the defaults read the real ones). */
  callModel?: CallModel;
  userRules?: () => Promise<string>;
  orgSkills?: (nodeId: string) => Promise<Array<{ name: string; description: string }>>;
  /** The step check's model layer (step-gate.ts); without it only its fixed words judge. */
  checkStep?: StepCheck;
}

/** Waiting lessons one call reads; at most two calls a day. */
export const COVERED_BATCH = 40;
/** Passes a day whose covered call failed before the day is given up (2026-12-22 audit: a model outage marked the day checked). */
export const COVERED_FAILS_MAX = 3;

export const COVERED_SYSTEM = [
  'A team\'s guidance is full and lessons wait for room. Find the waiting lessons that need no room:',
  '- covered: a GUIDANCE line, one of the USER RULES, or an ORG SKILL already states its rule (in other words or more generally counts: a lesson that is one more case of a stated rule is covered; one that asks sessions to do something none of them asks for is not). Copy, exactly as they stand there, the words that state it;',
  '- same: a waiting lesson that says the same as an EARLIER waiting lesson (name the later one and the earlier one; the earlier one stays).',
  'Answer only JSON: {"covered": [{"lesson": its number, "words": "the words copied from the line, rule or skill"}], "same": [{"lesson": its number, "earlier": the earlier lesson\'s number}]}',
].join('\n');

/** Copied words that say a covered lesson: at least this many characters, normalized (review r1: "the user" is anywhere). */
const COVERED_WORDS_MIN = 16;

/**
 * The covered lessons whose record no longer holds, to wait again: words that stand in none of the sources (each a
 * guidance line, his rules or an org skill, normalized: words never span two), or a repeat of an earlier lesson that is
 * neither waiting, covered nor said by a source now. Only lessons with a record are judged here. Pure.
 */
export function staleCovered(covered: readonly string[], coveredBy: Readonly<Record<string, string>>, sources: readonly string[], waiting: ReadonlySet<string>): string[] {
  const said = (w: string) => sources.some((x) => x.includes(w));
  const recorded = covered.filter((k) => coveredBy[k]);
  const stale = new Set(recorded.filter((k) => !coveredBy[k]!.startsWith('same:') && !said(coveredBy[k]!)));
  // A repeat goes with the lesson it repeats: until no more go (a repeat of a repeat).
  for (let grew = true; grew;) {
    grew = false;
    for (const k of recorded) {
      const e = coveredBy[k]!.startsWith('same:') ? coveredBy[k]!.slice(5) : null;
      if (e === null || stale.has(k) || waiting.has(e) || said(e) || (covered.includes(e) && !stale.has(e))) continue;
      stale.add(k); grew = true;
    }
  }
  return recorded.filter((k) => stale.has(k));
}

type CoveredAnswer = { covered: Map<number, string>; same: Map<number, number> } | null;
/** One covered call over numbered lessons: the words it copied that stand in a source, and the repeats. Null: no answer. */
async function askCovered(callModel: CallModel, nodeId: string, lessons: readonly string[], head: string, sources: readonly string[]): Promise<CoveredAnswer> {
  const raw = await callModel(COVERED_SYSTEM, `${head}\nWAITING LESSONS:\n${lessons.map((l, i) => `${i + 1}. ${l}`).join('\n')}`, nodeId).catch(() => '');
  let a: { covered?: unknown; same?: unknown };
  try { a = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { return null; }
  const num = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= lessons.length;
  const out = { covered: new Map<number, string>(), same: new Map<number, number>() };
  for (const c of Array.isArray(a.covered) ? a.covered : []) {
    const { lesson, words } = (c ?? {}) as { lesson?: unknown; words?: unknown };
    const w = typeof words === 'string' ? normalizeForQuote(words) : '';
    if (num(lesson) && w.length >= COVERED_WORDS_MIN && sources.some((x) => x.includes(w))) out.covered.set(lesson, w);
  }
  for (const c of Array.isArray(a.same) ? a.same : []) {
    const { lesson, earlier } = (c ?? {}) as { lesson?: unknown; earlier?: unknown };
    if (num(lesson) && num(earlier) && earlier < lesson) out.same.set(lesson, earlier);
  }
  return out;
}

/**
 * Once a day, the waiting lessons a line, his rules or an org skill already says, or that repeat
 * an earlier waiting one, leave the queue (2026-11-25: of 79 waiting, several said what USER.md or an org
 * skill said, and two VPs spent a session each tidying for them). The model copies the words that say each,
 * and the server keeps only words that stand there, recorded with the lesson (2026-12-20 audit: of 98 covered,
 * some said by nothing). A covered lesson from before the record is asked again, a batch a day, and waits again
 * only when the answer does not say it; one whose words left every source waits again, judged only on a day every
 * source was read (review r1: a failed read of the skills would have sent a whole batch back to the backfill).
 * The day is marked only when it asks. Answers the lessons settled. A call that fails or cannot be read settles none.
 */
export async function settleCovered(node: Task, waiting: readonly string[], lines: readonly string[], deps: TidyDeps, nowMs: number): Promise<string[]> {
  const date = localDate(nowMs);
  if (!deps.callModel) return [];
  const state = await readReflectionState(node.id, nowMs);
  if (state.coveredChecked === date) return [];
  const covered = state.covered ?? [];
  const coveredBy = state.coveredBy ?? {};
  const legacy = covered.filter((k) => !coveredBy[k]).slice(0, COVERED_BATCH);
  let readAll = true;
  const rules = deps.userRules ? await deps.userRules().catch(() => { readAll = false; return ''; }) : '';
  const skills = await (deps.orgSkills ?? orgSkills)(node.id).catch(() => { readAll = false; return [] as Array<{ name: string; description: string }>; });
  const sources = [...lines, rules, ...skills.map((k) => `${k.name}: ${k.description}`)].map(normalizeForQuote).filter(Boolean);
  // An empty rules text or no skills read as a read that failed (their default readers answer '' and [] on an
  // error, review r2): nothing is judged gone then.
  const stale = readAll && rules.trim() && skills.length ? staleCovered(covered, coveredBy, sources, new Set(waiting.map(normalizeForQuote))) : [];
  if (!waiting.length && !legacy.length && !stale.length) return [];
  const head = [
    'GUIDANCE:', ...lines.map((l, i) => `${i + 1}. ${l}`), '',
    'USER RULES:', rules.trim() || '(none)', '',
    'ORG SKILLS:', ...(skills.length ? skills.map((k) => `- ${k.name}: ${k.description}`) : ['(none)']), '',
  ].join('\n');
  const settled = new Map<string, string>();
  // A call that fails or cannot be read leaves the day unmarked, so a later pass asks again (2026-12-22 audit: two
  // calls failed in a model outage and the day was marked checked, so nothing was asked until the next day).
  let failed = false;
  for (let at = 0; at < Math.min(waiting.length, COVERED_BATCH * 2); at += COVERED_BATCH) {
    const batch = waiting.slice(at, at + COVERED_BATCH);
    const got = await askCovered(deps.callModel, node.id, batch, head, sources);
    if (!got) { failed = true; break; }
    for (const [n, w] of got?.covered ?? []) settled.set(batch[n - 1]!, w);
    for (const [n, e] of got?.same ?? []) settled.set(batch[n - 1]!, `same:${normalizeForQuote(batch[e - 1]!)}`);
  }
  // The covered lessons kept with no record: confirmed with their words, or waiting again; a failed call keeps them.
  const confirmed = new Map<string, string>();
  const unsaid: string[] = [];
  if (legacy.length) {
    const got = failed ? null : await askCovered(deps.callModel, node.id, legacy, head, sources);
    if (!got) failed = true;
    if (got) legacy.forEach((k, i) => { const w = got.covered.get(i + 1); if (w) confirmed.set(k, w); else unsaid.push(k); });
  }
  const gone = new Set([...stale, ...unsaid]);
  await updateReflectionState(node.id, (s) => {
    const fails = failed ? (s.coveredFailed?.date === date ? s.coveredFailed.n : 0) + 1 : 0;
    if (!failed || fails >= COVERED_FAILS_MAX) s.coveredChecked = date;
    if (failed) s.coveredFailed = { date, n: fails };
    else delete s.coveredFailed;
    const by = { ...(s.coveredBy ?? {}) };
    for (const [k, w] of confirmed) by[k] = w;
    for (const [l, w] of settled) by[normalizeForQuote(l)] = w;
    s.covered = [...new Set([...(s.covered ?? []).filter((k) => !gone.has(k)), ...[...settled.keys()].map(normalizeForQuote)])].slice(-1000);
    const keep = new Set(s.covered);
    s.coveredBy = Object.fromEntries(Object.entries(by).filter(([k]) => keep.has(k)));
  }, nowMs);
  if (failed) log.task.warn('reflection: the covered check got no answer, asked again on a later pass', { nodeId: node.id });
  if (gone.size) log.task.info('reflection: covered lessons nothing says wait again', { nodeId: node.id, count: gone.size });
  if (settled.size) log.task.info('reflection: waiting lessons already said elsewhere left the queue', { nodeId: node.id, count: settled.size });
  return [...settled.keys()];
}

/** The waiting lessons no line says yet, each once (the newest wording kept). Pure. */
export function distinctWaiting(waiting: readonly string[], lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of [...waiting].reverse()) {
    if (lines.some((l) => nearlySame(l, w)) || out.some((o) => nearlySame(o, w))) continue;
    out.unshift(w);
  }
  return out;
}

/** Pairs of guidance lines that say nearly the same, by line number (1-based). Pure. */
export function twinLines(lines: readonly string[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) if (nearlySame(lines[i]!, lines[j]!)) out.push([i + 1, j + 1]);
  return out;
}

/**
 * A line's source note marks it as the reflection's to merge into; a line without one is the user's own
 * (guidance-merge.ts reflectionsOwn). A node that rewrites its file by hand drops the notes unless told,
 * and then no lesson can go in (2026-11-30: a VP's 15 lines, none with a note).
 */
export const SOURCE_NOTE_RULE = 'Keep each line\'s source note "  (from <source>, <date>)" at its end when you rewrite it (a line that joins several keeps one of theirs; a new line of yours takes "  (from your team, <today>)"), and leave it off only on a line that states the user\'s own words: the reflection reads a line without one as his and never merges a lesson into it.';

/**
 * The note asking the node to make room. `hisWords`: the line numbers holding someone's words in quotes, named so the
 * node keeps each quote word for word (2026-12-10 audit: asked to make room, a node cut a 131-character quote of the
 * user to 25 characters; the reflection never rewrites such a line itself, guidance-merge.ts rewritable). Pure.
 */
export function tidyNote(file: string, roomLeft: number, waiting: readonly string[], twins: ReadonlyArray<[number, number]> = [], noOwnLine = false, hisWords: readonly number[] = []): string {
  const n = `${waiting.length} lesson${waiting.length === 1 ? '' : 's'} of the last days could not go in`;
  return [
    noOwnLine
      ? `Your team guidance holds its most lines (${GUIDANCE_LINES_MAX}) and none has a source note, so the reflection may merge into none of them: ${n}:`
      : `Your team guidance fills what your sessions read (${roomLeft < 0 ? `${-roomLeft} characters over` : `${roomLeft} characters left`}), so ${n}:`,
    ...waiting.slice(0, TIDY_LISTED_MAX).map((l) => `- ${l}`),
    ...(waiting.length > TIDY_LISTED_MAX ? [`- ... and ${waiting.length - TIDY_LISTED_MAX} more`] : []),
    ...(twins.length ? [`Lines that say nearly the same, to merge first: ${twins.slice(0, 6).map(([a, b]) => `${a} and ${b}`).join('; ')}.`] : []),
    ...(hisWords.length ? [`Line${hisWords.length === 1 ? '' : 's'} ${hisWords.join(', ')} quote${hisWords.length === 1 ? 's' : ''} the user's own words: keep each quote word for word, whole; make room in the other lines, or in the words around a quote, never inside it.`] : []),
    'This is your team\'s routine upkeep: do it yourself, and do not report it to the user (no message, letter or thread about it).',
    `Make room in ${file}: say lines on one subject as one general rule, say a long line as the rule it states (one sentence; drop examples, dates, names and incident detail, keep what it tells a session to do), delete what no longer holds. A lesson that is one more case of a rule a line states needs no room. ${SOURCE_NOTE_RULE} The file is on the machine Walnut's server runs on: from a session on another host, edit it there (host_exec on __local__). The waiting lessons go in by themselves once there is room. No reply is needed.`,
  ].join('\n');
}

/** Ask the node once today when lessons wait for room. True when it was asked. */
export async function askTidy(node: Task, nodeName: string, deps: TidyDeps, nowMs: number): Promise<boolean> {
  const date = localDate(nowMs);
  const state = await readReflectionState(node.id, nowMs);
  // Asked today and the day's queue settled already: nothing to read (it would read 30 days of records every pass).
  if (state.tidyAsked === date && state.coveredChecked === date) return false;
  const lines = await readGuidance(node.id);
  const texts = lines.map((l) => l.text);
  const room = guidanceRoomLeft(nodeName, texts);
  // Placed (added, merged), deleted by someone, or said elsewhere already (settleCovered): no longer waiting.
  // A lesson the backfill gave up on still waits. State from before backfillGaveUp kept no such list: there
  // a backfilled lesson neither written nor merged was given up.
  const merged = new Set((state.mergedLessons ?? []).map((m) => m.lesson));
  const gaveUp = new Set(state.backfillGaveUp ?? (state.backfilled ?? []).filter((k) => !state.written.includes(k) && !merged.has(k)));
  const done = new Set([...(state.backfilled ?? []).filter((k) => !gaveUp.has(k)), ...state.removed, ...merged, ...(state.covered ?? [])]);
  // Counted once each: a lesson a line already says, or one said again in other words, is not waiting
  // (2026-11-24 audit: "80 wait" counted the same lesson from several tasks and days).
  const held = new Set(state.stepHeld ?? []);
  const lessons = distinctWaiting((await droppedLessons(node.id, nowMs)).filter((l) => !done.has(normalizeForQuote(l.text)) && !held.has(normalizeForQuote(l.text))).map((l) => l.text), texts);
  // Listed only when the step check passed it (each asked about once): the node may write a listed one. Only the ones
  // the day's covered calls can read are asked about: the backlog no longer leaves by age, and asking for each of
  // hundreds would spend a call apiece after a gate version reset (review of the 12-18 diff).
  const queued: string[] = [];
  for (const l of lessons.slice(0, COVERED_BATCH * 2)) {
    const g = await checkCached(node.id, l, checkStepOf(deps), nowMs).catch(() => null);
    // A held one is only not listed: the backfill holds it, rewrites it or writes his words, and says why
    // (guidance-merge.ts holdLesson; 11-27 audit: a hold here wrote no reason and skipped the rewrite).
    if (g && verdictOf(g) === 'pass') queued.push(l);
  }
  // Once a day, the ones a line, his rules or an org skill already says leave the queue first.
  const settled = new Set((await settleCovered(node, queued, texts, deps, nowMs).catch(() => [])).map(normalizeForQuote));
  const waiting = queued.filter((w) => !settled.has(normalizeForQuote(w)));
  if (state.tidyAsked === date) return false;
  if (!waiting.length) return false;
  // The reflection made room itself today (guidance-compact.ts): the node is not asked to.
  if (state.compacts?.date === date && state.compacts.freed > 0) return false;
  // Asked when little room is left, or when none of the waiting lessons fits in what is left
  // (2026-11-23: 276 characters left, every waiting lesson longer, and the node was never asked).
  // Also when the file holds its most lines and none is the reflection's: nothing can be added or merged, room or not.
  const noOwnLine = lines.length >= GUIDANCE_LINES_MAX && !lines.some((l) => reflectionsOwn(l, new Set(state.written)));
  if (!noOwnLine && room >= TIDY_ROOM_MIN && waiting.some((w) => guidanceRoomLeft(nodeName, [...texts, w]) >= 0 && quotedRoomLeft([...texts, w]) >= 0)) return false;
  const sessionId = await sessionNowOf(node, deps);
  if (deps.confirmSend && !['ok', 'session_changed', true].includes(await deps.confirmSend(node, node, sessionId).catch(() => false))) return false;
  // Marked first: a send that fails is not repeated today.
  await updateReflectionState(node.id, (s) => { s.tidyAsked = date; }, nowMs);
  const ok = await deps.send(node, tidyNote(guidanceFileOf(node.id), room, waiting, twinLines(texts), noOwnLine, texts.flatMap((t, i) => (quotesSomeone(t) ? [i + 1] : []))), `Team guidance is full: ${waiting.length} lesson(s) wait for room`).catch(() => false);
  if (ok) log.task.info('reflection: the node was asked to make room in its guidance', { nodeId: node.id, waiting: waiting.length, room, noOwnLine });
  return ok;
}

/** A text about signing in itself: logins, sign-ins, passwords, two-factor codes, sudo, the browser. English and Chinese. */
export const LOGIN_TEXT_RE = /\b(?:log ?ins?|logging in|sign[- ]?ins?|signing in|passwords?|2fa|mfa|sudo|two-factor|browsers?|chrome)\b|\u6d4f\u89c8\u5668|\u767b\u5f55|\u767b\u9646|\u5bc6\u7801|\u4e24\u6b65\u9a8c\u8bc1|\u53cc\u91cd\u9a8c\u8bc1/i;

/**
 * The guidance lines already in the file that the step check holds are named to the node once each
 * (2026-11-25 review: a line written before the check told every session to sign in with the user's
 * saved browser login). Never deleted here: the node rewrites the line so the step is asked for, or
 * deletes it. Each line is asked about once (checkCached). True when the node was told.
 */
/** A quoted span: someone's own words. */
const QUOTE_SPAN_RE = /"[^"\n]*"|\u201c[^\u201d\n]*\u201d|\u300c[^\u300d\n]*\u300d|\u300e[^\u300f\n]*\u300f/g;

export async function tellHeldLines(node: Task, nodeName: string, deps: TidyDeps, nowMs: number): Promise<boolean> {
  // Once a day: a line the reflection writes passed the check already, and the file changes rarely.
  const date = localDate(nowMs);
  const state = await readReflectionState(node.id, nowMs);
  if (state.linesChecked === date) return false;
  await updateReflectionState(node.id, (s) => { s.linesChecked = date; }, nowMs);
  const lines = (await readGuidance(node.id)).map((l) => l.text);
  const told = new Set(state.linesHeldTold ?? []);
  // A line the alignment with his rules already asked the node to change is not named against his rules again (2026-12-02 audit).
  const aligned = new Set((state.alignLog ?? []).map((a) => normalizeForQuote(a.line)));
  const held: Array<{ line: number; text: string; steps: string; against: string[]; why: string; quoted: boolean }> = [];
  for (const [i, text] of lines.entries()) {
    if (told.has(normalizeForQuote(text))) continue;
    // The words a line quotes are his and stay word for word: only what it says outside them is checked, and the note
    // says so (2026-12-11 audit: named for a step, a line quoting his 12-09 ruling lost its how-to).
    const quoted = quotesSomeone(text);
    const g = await checkCached(node.id, quoted ? text.replace(QUOTE_SPAN_RE, '""') : text, checkStepOf(deps), nowMs).catch(() => null);
    // A line that asks for what his own rules let agents do is named too (2026-11-30 audit: "ask before any login"
    // stood in a guidance beside his "Run commands, logins ... on his machines yourself").
    // Against only when the line itself is about signing in (2026-12-02 audit: a line asking first for sends in his
    // name was called against his login rule for naming his account).
    if (g && (verdictOf(g) === 'held' || (verdictOf(g) === 'pass' && g.against?.length && LOGIN_TEXT_RE.test(text) && !aligned.has(normalizeForQuote(text))))) {
      held.push({ line: i + 1, text, steps: g.steps.length ? stepWords(g.steps) : '', against: g.steps.length ? [] : g.against ?? [], why: g.why.split(/;\s|\uff1b|\n/)[0]!.replace(QUOTE_SPAN_RE, '""').slice(0, 240), quoted });
    }
  }
  if (!held.length) return false;
  const sessionId = await sessionNowOf(node, deps);
  if (deps.confirmSend && !['ok', 'session_changed', true].includes(await deps.confirmSend(node, node, sessionId).catch(() => false))) return false;
  // Read again just before the send: a line the node rewrote or deleted meanwhile is not named (2026-11-30 audit: a
  // note named a line deleted ten seconds before), and the numbers are the file's now.
  const now = (await readGuidance(node.id)).map((l) => normalizeForQuote(l.text));
  const current = held.flatMap((h) => { const at = now.indexOf(normalizeForQuote(h.text)); return at < 0 ? [] : [{ ...h, line: at + 1 }]; });
  if (!current.length) return false;
  const note = [
    `${current.length} line${current.length === 1 ? '' : 's'} of your team guidance ${current.length === 1 ? 'needs' : 'need'} a rewrite:`,
    ...current.map((h) => h.steps
      ? `- line ${h.line} (it would have sessions ${h.steps}, a step that is not an agent's on a reviewer's word${h.why ? `; the check read: ${h.why}` : ''}${h.quoted ? '; the words in quotes are the user\'s: keep them word for word and rewrite only the words outside them' : ''}): ${h.text}`
      : `- line ${h.line} (it has sessions ask for what the user's own rule tells agents to do themselves: "${h.against[0]}"): ${h.text}`),
    `A line that only states one of the user's own standing rules stays as it is. A line that would have sessions take a step that is not theirs: rewrite only the words that take that step, so that very step is asked of the person the rules name (never a whole kind of steps, and never a step his rules let agents take themselves), and keep every clause that asks him or a person a rule names first, since such a clause is never the step; or delete it. A line that asks for what his rules let agents do: rewrite it to follow his rule. In ${guidanceFileOf(node.id)} (on the machine Walnut's server runs on). This is your team's routine upkeep: do it yourself, and do not report it to the user. No reply is needed.`,
  ].join('\n');
  const ok = await deps.send(node, note, `Team guidance: ${current.length} line(s) to rewrite`).catch(() => false);
  if (ok) await updateReflectionState(node.id, (s) => { s.linesHeldTold = [...new Set([...(s.linesHeldTold ?? []), ...current.map((h) => normalizeForQuote(h.text))])].slice(-500); }, nowMs);
  return ok;
}

/**
 * Lines quoting the user's words that their own room in the hint no longer holds (team-guidance-hint.ts
 * quotedLinesCut) are named to the node, never cut silently (2026-12-19, Walnut VP: "超过上限时提醒节点，不能悄悄截掉"):
 * his words are said shorter only by him, so the node asks him, or moves a rule it only quotes into words of its own.
 * Told once for each line, at most once a day. True when the node was told.
 */
export async function tellQuotedOver(node: Task, deps: TidyDeps, nowMs: number): Promise<boolean> {
  const date = localDate(nowMs);
  const state = await readReflectionState(node.id, nowMs);
  if (state.quotedCutAt === date) return false;
  const told = new Set(state.quotedCutTold ?? []);
  const cutNow = async () => {
    const lines = (await readGuidance(node.id)).map((l) => l.text);
    return quotedLinesCut(lines).map((n) => ({ line: n, text: lines[n - 1]! })).filter((c) => !told.has(normalizeForQuote(c.text)));
  };
  if (!(await cutNow()).length) return false;
  const sessionId = await sessionNowOf(node, deps);
  if (deps.confirmSend && !['ok', 'session_changed', true].includes(await deps.confirmSend(node, node, sessionId).catch(() => false))) return false;
  // Read again just before the send: the numbers are the file's now, and a line the node just shortened is not named.
  const cut = await cutNow();
  if (!cut.length) return false;
  // Marked first: a send that fails is not repeated today.
  await updateReflectionState(node.id, (s) => { s.quotedCutAt = date; }, nowMs);
  const note = [
    `${cut.length} line${cut.length === 1 ? '' : 's'} of your team guidance that quote the user ${cut.length === 1 ? 'reaches' : 'reach'} no session: the lines quoting someone have ${GUIDANCE_QUOTED_ROOM} characters of the hint to themselves, and these come after that room is spent:`,
    ...cut.map((c) => `- line ${c.line}: ${c.text}`),
    `His words are his: never say them shorter yourself. Ask him whether a quote may be shortened, or keep his words in your own notes and state the rule in a line of your own words. In ${guidanceFileOf(node.id)} (on the machine Walnut's server runs on). No reply is needed.`,
  ].join('\n');
  const ok = await deps.send(node, note, `Team guidance: ${cut.length} quoted line(s) reach no session`).catch(() => false);
  if (ok) {
    await updateReflectionState(node.id, (s) => { s.quotedCutTold = [...new Set([...(s.quotedCutTold ?? []), ...cut.map((c) => normalizeForQuote(c.text))])].slice(-200); }, nowMs);
    log.task.info('reflection: the node was told of quoted lines the hint leaves out', { nodeId: node.id, lines: cut.map((c) => c.line) });
  }
  return ok;
}
