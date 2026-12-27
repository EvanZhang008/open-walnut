/**
 * Where a finding lands besides the correction: the node's team guidance (one line a lesson, read
 * by the sessions it manages), its day's reflection record, and, for a lesson that needs steps, a
 * skill in Walnut's org skill registry (2026-11-19, the user: "let's do this in walnut as it is
 * shared across different agents").
 *
 * Files are plain Markdown under the node's folder of Walnut's artifacts
 * (`WALNUT_HOME/artifacts/nodes/<nodeTaskId>/`), so the user can read and edit them as notes:
 *   guidance.md               "- <rule>  (from <task>, <date>)" one line a lesson
 *   reflections/<date>.md     the day's findings, appended: each says the rule it became and the
 *                             task its correction went to
 *   reflections/<date>.json   the same entries as JSON (DayFile, schemaVersion 1), for scripts
 *                             and the nightly note; a day before it has only the Markdown
 * A guidance line the user deletes stays deleted: its text is kept in the node's reflection
 * state (state.ts `removed`) and never written again. The file holds at most GUIDANCE_LINES_MAX lines
 * (15 since 2026-11-30, 40 before; guidance-budget.ts says why).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { nodeArtifactsDir } from '../../artifacts/paths.js';
import { withFileLock } from '../../../utils/file-lock.js';
import { normalizeForQuote, type Finding } from './judge.js';
import type { ReflectionSignal } from './signals.js';
import { GUIDANCE_LINES_MAX } from './guidance-budget.js';
import { applyOwnGuidanceWrite, LEFT_WAIT_MAX_MS } from './state.js';
import { log } from '../../../logging/index.js';
import { noteDiskAppend } from '../../observability/disk-writes.js';
import { fileStamp, sameStamp, stampSettled, type FileStamp } from '../../file-stamp.js';

/** New lines a day (a merge is none): more than a few a day churns what every session reads. */
export const GUIDANCE_NEW_PER_DAY_MAX = 6;
/** Places of the org skill registry the reflection leaves to the nodes themselves. */
const SKILL_ROOM_KEPT = 5;
export const guidanceFileOf = (nodeId: string): string => path.join(nodeArtifactsDir(nodeId), 'guidance.md');
export const reflectionDayFileOf = (nodeId: string, date: string): string => path.join(nodeArtifactsDir(nodeId), 'reflections', `${date}.md`);

/** Why a correction was not sent, as the day record says it. */
const NOT_SENT_WHY: Record<NonNullable<DayEntry['notSent']>, string> = {
  no_session: 'no known session to send to', task_done: 'the task is complete', not_managed: 'the task is not in this node\'s team now',
  duty_off: 'the node\'s reflection switch is off', org_off: 'the org is off', gone: 'the task or the node is gone', off: 'cause not recorded',
  card_corrected: 'the same ask or card got a correction a short while ago, and he wrote nothing about it since',
  handled_since: 'what it is about was done or answered since (his words were hours old, or the card he reads now has it)',
  said_before: 'its correction reached the session with an earlier finding of the same complaint',
  restart_cut: 'a restart cut the pass after its verdict, before its record: it may have gone, so it is not sent again',
  late: `judged late: it waited past ${LEFT_WAIT_MAX_MS / 3600_000} awake hours for a judge call, or was over two days old, so only its lesson was kept`,
};

export interface GuidanceLine { text: string; from?: string; date?: string }

const LINE_RE = /^- (.+?)(?:\s{2}\(from (.+), (\d{4}-\d{2}-\d{2})\))?\s*$/;

/** The guidance lines of a guidance.md text: every "- " line, its source note split off. Pure. */
export function parseGuidance(text: string): GuidanceLine[] {
  const out: GuidanceLine[] = [];
  for (const raw of text.split('\n')) {
    const m = LINE_RE.exec(raw.trimEnd());
    if (!m) continue;
    out.push({ text: m[1].trim(), ...(m[2] ? { from: m[2], date: m[3] } : {}) });
  }
  return out;
}

export function renderGuidance(nodeName: string, lines: readonly GuidanceLine[]): string {
  return [
    `# Team guidance: ${nodeName}`,
    '',
    'One rule a line. The sessions this node manages read them. Written by its reflection; edit or delete any line, keeping the "(from ...)" note of a line you rewrite: a line without one is read as the user\'s own, which the reflection never merges into.',
    '',
    ...lines.map((l) => `- ${l.text}${l.from ? `  (from ${l.from}, ${l.date})` : ''}`),
    '',
  ].join('\n');
}

export async function readGuidance(nodeId: string): Promise<GuidanceLine[]> {
  return parseGuidance(await fsp.readFile(guidanceFileOf(nodeId), 'utf-8').catch(() => ''));
}

/** How many leads' guidance texts readGuidanceKept keeps: the one read longest ago goes first. */
export const GUIDANCE_TEXTS_KEPT = 64;
/**
 * A guidance file larger than this is read every time, never kept: a person may paste a long text into
 * it (the reflection keeps its own lines short, a hand edit need not). The kept texts so hold at most
 * GUIDANCE_TEXTS_KEPT x this many bytes on disk (about twice that as strings).
 */
export const GUIDANCE_TEXT_KEPT_MAX_BYTES = 64 * 1024;
/** Each file's text as read, under the stamp taken before the read (file-stamp.ts). */
const guidanceTextCache = new Map<string, { stamp: FileStamp; text: string }>();

/** Forget every kept guidance text (tests only). */
export function _resetGuidanceTextsForTest(): void {
  guidanceTextCache.clear();
}

/**
 * readGuidance for the team-guidance hint a send shows (team-guidance-hint.ts), and only for it: the
 * file's text is kept while the file is the same file, unchanged (file-stamp.ts), so a warm send stats
 * it and reads nothing; an edit, a replace or a delete is seen by the next read. Every reader that
 * writes the file after (the reflection) reads it with readGuidance. Before, the hint opened the file
 * on every send, which on NFS also revalidates its attributes; a path stat may be answered from NFS's
 * attribute cache, so an edit made on another machine can show up to about 60 s late, and on sshfs a
 * same-size in-place edit that keeps the mtime is not seen until the next real edit (file-stamp.ts).
 */
export async function readGuidanceKept(nodeId: string): Promise<GuidanceLine[]> {
  return parseGuidance(await readTextKept(guidanceFileOf(nodeId)) ?? '');
}

/** One file of a node's guidance for the hint, its text kept as readGuidanceKept says; null when it cannot be read. */
export async function readTextKept(file: string): Promise<string | null> {
  const readAt = Date.now();
  const stamp = await fileStamp(file);
  const kept = guidanceTextCache.get(file);
  guidanceTextCache.delete(file);
  if (stamp === null) return null;
  if (kept && sameStamp(kept.stamp, stamp)) {
    guidanceTextCache.set(file, kept);
    return kept.text;
  }
  const text = await fsp.readFile(file, 'utf-8').catch(() => null);
  if (text === null) return null;
  if (stamp !== 'unreadable' && Buffer.byteLength(text, 'utf8') <= GUIDANCE_TEXT_KEPT_MAX_BYTES && stampSettled(stamp, readAt)) {
    guidanceTextCache.set(file, { stamp, text });
    for (const old of guidanceTextCache.keys()) {
      if (guidanceTextCache.size <= GUIDANCE_TEXTS_KEPT) break;
      guidanceTextCache.delete(old);
    }
  }
  return text;
}

/** What the guidance has no place for now (guidance-waiting.ts writes it; read here, as the hint loads no more than this file). */
export const waitingFileOf = (nodeId: string): string => path.join(nodeArtifactsDir(nodeId), 'guidance-more.md');
export const WAITING_HEAD = '## New lessons, waiting for a place in guidance.md';
export const ASIDE_HEAD = '## Taken out of guidance.md by a rewrite, kept word for word';
/** Always under ASIDE_HEAD: an older build reads the waiting lessons up to that head. */
export const DROPPED_HEAD = '## Dropped on purpose, never put back';
/** How a node says a rule was dropped on purpose, at the end of its line (guidance-dropped.ts). */
export const DROPPED_FORM = '(dropped on purpose: <why>)';
const DROPPED_RE = /^\s*[-*]\s+(.+?)\s*[(\uff08]\s*dropped on purpose\s*[:\uff1a]?\s*(.*?)\s*[)\uff09]\s*[.\u3002]?$/i;
const FROM_RE = /\s*\(from [^)]*\)\s*$/;

/** The rules marked as dropped on purpose, anywhere in guidance-more.md. Pure. */
export function parseDropped(text: string): Array<{ text: string; why: string }> {
  return text.split('\n').flatMap((raw) => {
    const m = DROPPED_RE.exec(raw.trimEnd().replace(FROM_RE, '').trimEnd());
    return m ? [{ text: m[1]!.replace(FROM_RE, '').trim(), why: m[2]! }] : [];
  });
}
const unmarked = (text: string): string => text.split('\n').filter((l) => !parseDropped(l).length).join('\n');

/** The rules of a line, each with the mark that ends it (split where agent-memory-keep.ts splits a lost line's sentences). Pure. */
export const rulesOf = (text: string): string[] => text.split(/(?<=[;\uff1b\u3002\uff01\uff1f])|(?<=[.!?]\s)/).filter((x) => ruleKey(x));
export const ruleKey = (rule: string): string => normalizeForQuote(rule.replace(/[.,;:!?\s\u3002\uff0c\uff1b\uff01\uff1f]+$/, ''));

/**
 * `text` without what `dropped` took out: as it stands when that is nothing, '' when nothing else is left. A mark of
 * several rules (`line`, as it was marked) takes them out of a line that holds them all, the one it was on, never one
 * of them out of another line: only a rule marked alone goes from every line. Pure.
 */
export function withoutDropped(text: string, dropped: ReadonlyArray<{ text: string; line?: string }>): string {
  if (!dropped.length) return text;
  const rules = rulesOf(text);
  const here = new Set(rules.map(ruleKey));
  const gone = new Set(dropped.map((d) => rulesOf(d.line ?? d.text).map(ruleKey)).filter((ks) => ks.length && ks.every((k) => here.has(k))).flat());
  if (!gone.size) return text;
  return rules.filter((x) => !gone.has(ruleKey(x))).join('').trim().replace(/[;\uff1b]$/, (m) => (m === ';' ? '.' : '\u3002'));
}

/** The waiting lessons of the file's text, newest first; what a rewrite took out is no lesson for a session. Pure. */
export const parseWaiting = (text: string): string[] => parseWaitingLines(text).map((l) => l.text);
/** The same lines with the day each was learned. Pure. */
export function parseWaitingLines(text: string): Array<{ text: string; date: string; own: boolean }> {
  const from = text.indexOf(WAITING_HEAD);
  if (from < 0) return [];
  const to = text.indexOf(ASIDE_HEAD, from);
  return parseGuidance(unmarked(text.slice(from, to < 0 ? undefined : to))).map((l) => ({ text: l.text, date: l.date ?? '', own: false }));
}

/** What a rewrite took out, as the file's text lists it, oldest first. Pure. */
export function parseAside(text: string): Array<{ at: string; text: string }> {
  const from = text.indexOf(ASIDE_HEAD);
  return from < 0 ? [] : parseGuidance(unmarked(text.slice(from))).map((l) => ({ at: l.date ?? '', text: l.text })).reverse();
}

/** The waiting lessons for the hint a send shows, read from the kept text while the file is unchanged. */
export const readWaitingKept = async (nodeId: string): Promise<string[]> => parseWaiting(await readTextKept(waitingFileOf(nodeId)) ?? '');

/** The lines as the file holds them now, or null when it cannot be read (gone, a lock, a sync mid-write). */
export async function readGuidanceStrict(nodeId: string): Promise<GuidanceLine[] | null> {
  try {
    return parseGuidance(await fsp.readFile(guidanceFileOf(nodeId), 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Add one lesson unless an existing line or a removed one says it already (same text once
 * normalized; an existing line also when it says nearly the same, nearlySame), the day's new lines are spent, or the file is full. The line is appended: what the
 * user wrote in the file (a heading, notes, other lists) stays as it is.
 */
export async function addGuidance(
  nodeId: string, nodeName: string, line: GuidanceLine, opts: { removed: readonly string[]; addedToday: number; nowMs?: number },
): Promise<'added' | 'known' | 'removed' | 'day_full' | 'file_full'> {
  const key = normalizeForQuote(line.text);
  if (!key) return 'known';
  if (opts.removed.includes(key)) return 'removed';
  const file = guidanceFileOf(nodeId);
  return withFileLock(file, async () => {
    const had = await fsp.readFile(file, 'utf-8').catch(() => null);
    const lines = parseGuidance(had ?? '');
    // A line that says nearly the same is the lesson already (2026-11-24 audit: the backfill wrote two
    // near-identical lines on one day; lessons of several tasks said the same in other words).
    if (lines.some((l) => normalizeForQuote(l.text) === key || nearlySame(l.text, line.text))) return 'known';
    if (opts.addedToday >= GUIDANCE_NEW_PER_DAY_MAX) return 'day_full';
    if (lines.length >= GUIDANCE_LINES_MAX) return 'file_full';
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const row = renderGuidance(nodeName, [line]).split('\n').filter((l) => l.startsWith('- ')).join('\n');
    if (had === null) await fsp.writeFile(file, renderGuidance(nodeName, [line]), 'utf-8');
    else await fsp.appendFile(file, `${had.endsWith('\n') || !had ? '' : '\n'}${row}\n`, 'utf-8');
    await applyOwnGuidanceWrite(nodeId, [], [line.text], opts.nowMs).catch((err) => log.task.warn('reflection: the guidance mark did not take an own write', { nodeId, error: String(err) }));
    return 'added';
  });
}

/**
 * Put the user's own lines back word for word, appended, past the file's size: a rewrite dropped them (guidance-lost.ts).
 * Each with the source note it had, or none: without one it reads as his. One the file holds already is skipped.
 * Answers the texts put back.
 */
export async function restoreGuidanceLines(nodeId: string, nodeName: string, lines: readonly GuidanceLine[], nowMs = Date.now()): Promise<string[]> {
  const file = guidanceFileOf(nodeId);
  return withFileLock(file, async () => {
    const had = await fsp.readFile(file, 'utf-8').catch(() => null);
    if (had === null) return [];
    const have = new Set(parseGuidance(had).map((l) => normalizeForQuote(l.text)));
    const put = lines.filter((l, i) => l.text.trim() && !have.has(normalizeForQuote(l.text)) && lines.findIndex((x) => x.text === l.text) === i);
    const back = put.map((l) => l.text);
    if (!back.length) return [];
    const rows = renderGuidance(nodeName, put).split('\n').filter((l) => l.startsWith('- ')).join('\n');
    const added = `${had.endsWith('\n') || !had ? '' : '\n'}${rows}\n`;
    await fsp.appendFile(file, added, 'utf-8');
    noteDiskAppend(file, Buffer.byteLength(added));
    await applyOwnGuidanceWrite(nodeId, [], back, nowMs).catch((err) => log.task.warn('reflection: the guidance mark did not take an own write', { nodeId, error: String(err) }));
    return back;
  });
}

/** Two lessons that say much the same: of about one length, most of the shorter one's character pairs in the other (any script). */
export function nearlySame(a: string, b: string): boolean {
  return nearlySamePairs(charPairs(a), charPairs(b));
}

/** A text's character pairs, as nearlySame weighs it: built once by a caller that compares many. Pure. */
export function charPairs(t: string): Set<string> {
  const x = normalizeForQuote(t).replace(/\s+/g, '');
  const out = new Set<string>();
  for (let i = 0; i < x.length - 1; i++) out.add(x.slice(i, i + 2));
  return out;
}

/** nearlySame on texts' pairs. Pure. */
export function nearlySamePairs(p: ReadonlySet<string>, q: ReadonlySet<string>): boolean {
  if (!p.size || !q.size) return false;
  const [small, big] = p.size <= q.size ? [p, q] : [q, p];
  // Of about one length: a short lesson inside a long line is another lesson (2026-11-24 review: "Run the
  // tests before you land." read as said by a 260-character line).
  if (small.size / big.size < 0.5) return false;
  let hit = 0;
  for (const x of small) if (big.has(x)) hit++;
  return hit / small.size >= 0.6;
}

/**
 * Replace the lines `old` (as readGuidance gave them) with the one line `next`, put where the first of
 * them is (guidance-merge.ts: a lesson merged into one line; guidance-compact.ts: lines on one subject
 * said as one general rule). Each old line is matched to its own row by its text AND its source note, so
 * two lines that read the same are two rows, and a line the user wrote (no note) is never taken for a
 * reflection line of the same text. 'gone' when any of them is no longer in the file (the user edited or
 * deleted it meanwhile); 'exists' when another line already reads as `next` (two equal lines would match
 * one key ever after). Nothing is written then. Everything else in the file stays as it is.
 */
export async function replaceGuidanceLines(nodeId: string, nodeName: string, old: readonly GuidanceLine[], next: GuidanceLine, nowMs?: number): Promise<'replaced' | 'gone' | 'exists'> {
  const file = guidanceFileOf(nodeId);
  return withFileLock(file, async () => {
    const had = await fsp.readFile(file, 'utf-8').catch(() => null);
    if (had === null || !old.length) return 'gone';
    const rows = had.split('\n');
    const parsed = rows.map((raw) => LINE_RE.exec(raw.trimEnd()));
    const used = new Set<number>();
    for (const l of old) {
      const key = normalizeForQuote(l.text);
      const i = parsed.findIndex((m, j) => !!m && !used.has(j) && normalizeForQuote(m[1]) === key && m[2] === l.from && m[3] === l.date);
      if (i < 0) return 'gone';
      used.add(i);
    }
    const into = normalizeForQuote(next.text);
    if (parsed.some((m, j) => !!m && !used.has(j) && normalizeForQuote(m[1]) === into)) return 'exists';
    const at = [...used];
    rows[at[0]!] = renderGuidance(nodeName, [next]).split('\n').find((l) => l.startsWith('- '))!;
    // The others leave from the bottom up, so each index still points at its row.
    for (const i of at.slice(1).sort((a, b) => b - a)) rows.splice(i, 1);
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, rows.join('\n'), 'utf-8');
    await fsp.rename(tmp, file);
    await applyOwnGuidanceWrite(nodeId, old.map((l) => l.text), [next.text], nowMs).catch((err) => log.task.warn('reflection: the guidance mark did not take an own write', { nodeId, error: String(err) }));
    return 'replaced';
  });
}

/** Lines the reflection wrote before that are gone from the file now: the user deleted them. */
export function deletedSince(before: readonly string[], now: readonly GuidanceLine[]): string[] {
  const kept = new Set(now.map((l) => normalizeForQuote(l.text)));
  return before.filter((k) => !kept.has(k));
}

/**
 * The rule a finding became: a new guidance line (its number in the file), a skill (with the line
 * when one was added too), a line already listed, or none (and why, in `text`).
 */
export interface DayRule {
  kind: 'guidance' | 'skill' | 'existing' | 'none'; text: string; line?: number; name?: string;
  /** A lesson merged into a line (guidance-merge.ts): the line's text before, the undo. */
  was?: string;
}

export interface DayEntry {
  at: string;
  signal: ReflectionSignal;
  task: { id: string; title: string };
  /** The thread his message was filed in, when it was a thread message. */
  thread?: { id: string; title: string };
  finding: Finding;
  /** `held`: a real correction kept from the session (`held` says why), in the record and the nightly note only. */
  /** gated_note: the step check held the correction; the session got only the check's note to ask (never the correction). */
  corrected: 'sent' | 'gated_note' | 'already_fixed' | 'failed' | 'off' | 'held';
  /** own_cap: past a Main or lead chat's spacing; one_per_pass: its session got one this pass (both wait for a later send, held-corrections.ts); no_asking_session / no_session: no known session to send to. */
  held?: 'own_cap' | 'one_per_pass' | 'no_asking_session' | 'no_session' | 'check_failed' | 'restart_cut';
  /** A held correction sent later, with others held for the same task (held-corrections.ts): when. */
  sentLater?: string;
  /** A held correction never sent (it waited too long, or more waited for its task): when it was dropped. */
  heldDropped?: string;
  /** With `off`: why it was not sent (pipeline.ts SendCheck). */
  notSent?: 'no_session' | 'task_done' | 'not_managed' | 'duty_off' | 'org_off' | 'gone' | 'off' | 'card_corrected' | 'handled_since' | 'late' | 'restart_cut' | 'said_before';
  /** With `handled_since`: the words of what happened since that show it done, as the check quoted them. */
  handledQuote?: string;
  /** Sent to the task's session now, about a turn of an earlier one. */
  earlierSession?: boolean;
  rule: DayRule;
  /** Messages of his judged together in the one call (candidates.ts foldBursts), this one included. */
  together?: number;
  /**
   * The step check (step-gate.ts) held the finding's instruction back: it would have the session use the
   * user's browser, accounts or name, or write in production or a cloud account. The session got the
   * fixed note instead, and its lesson was not written.
   */
  gated?: { steps: string[]; why: string; by: 'words' | 'model' | 'failed' };
  /** The correction went without the step the check held (step-left-out.ts); before 12-23, only what went wrong or "the right way" was held. */
  partHeld?: { steps: string[]; why: string; by: 'words' | 'model' | 'failed' };
  /** Steps the check let through because a rule of his own (quoted) tells agents to take them. */
  settledBy?: Array<{ step: string; rule: string }>;
  /** When he wrote the words `finding.user_quote` is from (moment-age.ts quoteTimeOf). */
  saidAt?: string;
  /** The task its correction was sent to; absent when none was sent. */
  handedTo?: { taskId: string; title: string };
  /** The same complaint found again (repeats.ts): when it was looked at, his words then, and when he wrote them. */
  again?: Array<{ at: string; signal: ReflectionSignal; quote: string; saidAt?: string }>;
  /** This is the complaint of an earlier finding, kept for what that one lacked (its correction, a lesson, a pain): when that one was recorded. */
  repeats?: string;
  /** The pain registry entry his complaint went to (pains.ts), and whether it opened it. */
  pain?: { id: string; title: string; isNew: boolean } | { pending: true; title: string };
}

/** The day file's JSON twin: the entries for a script and the nightly note, no Markdown to parse. */
export const DAY_SCHEMA_VERSION = 1;
export interface DayFile {
  schemaVersion: 1; nodeId: string; nodeName: string; date: string; entries: DayEntry[];
  /** The day's notes (a spent judge budget): the same lines as the Markdown's "> Note:". */
  notes?: Array<{ at: string; text: string }>;
  /** The day's passes: how many, and the last one's counts, so a day with no finding still shows it ran. */
  passes?: { count: number; last: { at: string; candidates: number; judged: number; skipped: number } };
}
export const reflectionDayJsonOf = (nodeId: string, date: string): string => reflectionDayFileOf(nodeId, date).replace(/\.md$/, '.json');

const SIGNAL_LABEL: Record<ReflectionSignal, string> = {
  frustration: 'the user was frustrated', overruled: 'the user overruled the session',
  many_rounds: 'many rounds for one answer', needs_ask: 'an ask that reached Needs you',
  not_for_user: 'the user said the ask was not his to answer',
  unclear_ask: 'the user could not tell what an ask meant', unreviewed_design: 'the user said a design shown to him was not reviewed',
  regression: 'the user said something broke', built_different: 'the user said it is not what he asked for',
  duplicate_display: 'the user said something shows more than once', wrong_language: 'an answer in another language than his setting',
};

/** The rule as one line of text. Pure. */
export const WAITS_NOTE = ' It waits for a place in guidance-more.md, which the team\'s sessions read too.';
export function ruleLine(r: DayRule | undefined): string {
  if (!r) return 'none';
  switch (r.kind) {
    case 'guidance': return `guidance line ${r.line ?? '?'}${r.was ? ` (merged; was: ${r.was})` : ''}: ${r.text}`;
    case 'skill': return `skill ${r.name ?? '?'}${r.line ? ` and guidance line ${r.line}` : ''}: ${r.text}`;
    case 'existing': return `already listed (guidance line ${r.line ?? '?'})${r.text ? `: ${r.text}` : ''}`;
    // A full file keeps no lesson out: it waits beside it, and sessions read it there (guidance-waiting.ts).
    default: return `none${r.text ? ` (${r.text})` : ''}${/^not added \((?:day_full|file_full)\b/.test(r.text) ? WAITS_NOTE : ''}`;
  }
}

export const handedToLine = (e: Pick<DayEntry, 'handedTo' | 'held'>): string => (e.handedTo ? `${e.handedTo.title} (${e.handedTo.taskId})` : `none${e.held ? ` (${e.held})` : ''}`);

/** One finding as its day's record shows it. Pure. */
export function renderDayEntry(e: DayEntry): string {
  const f = e.finding;
  return [
    `## ${e.at.slice(11, 16)} ${e.task.title} (${e.task.id})`,
    `- Why looked: ${SIGNAL_LABEL[e.signal] ?? e.signal}. Kind: ${f.kind}.${e.together ? ` ${e.together} messages of his, minutes apart, judged together.` : ''}`,
    ...(e.thread ? [`- Thread: ${e.thread.title} (${e.thread.id})`] : []),
    ...(e.repeats ? [`- The same complaint as the finding of ${e.repeats.slice(0, 16).replace('T', ' ')} UTC, not another one.`] : []),
    `- The session said: "${f.session_quote}"`,
    ...(f.user_quote ? [`- The user said${e.saidAt ? ` (at ${e.saidAt.slice(0, 16).replace('T', ' ')} UTC)` : ''}: "${f.user_quote}"`] : []),
    ...(f.rule_quote ? [`- Rule quoted: "${f.rule_quote}"`] : []),
    `- What went wrong: ${f.what_went_wrong}`,
    `- The right way: ${f.correct_action}`,
    ...(e.partHeld ? [`- Step check: the correction went without one part, and without the two lines above (they would have the session ${e.partHeld.steps.join(', ')}: ${e.partHeld.why}).`] : []),
    ...(e.gated ? [`- Step check: the instruction above was held back and never sent (it would have the session ${e.gated.steps.join(', ')}: ${e.gated.why}); ${e.gated.steps.every((st) => st === 'involve_others') ? 'the session got a note to neither do it nor ask about it' : 'the session got a note to ask the person its rules name instead'}.`] : []),
    ...(e.settledBy?.length ? [`- Step check: let through by the user's own rule${e.settledBy.length > 1 ? 's' : ''}: ${e.settledBy.map((x) => `${x.step} ("${x.rule}")`).join('; ')}.`] : []),
    `- Correction: ${e.corrected === 'gated_note' ? `not sent: the step check held it, and the session got only the note ${e.gated?.steps.every((st) => st === 'involve_others') ? 'to neither do it nor ask about it' : 'to ask'}` : e.corrected === 'sent' ? (e.earlierSession ? 'sent to the task\'s current session (the turn was in an earlier one)' : 'sent to the session') : e.corrected === 'already_fixed' ? 'not sent, the session had already taken up the right way' : e.corrected === 'failed' ? 'could not be sent' : e.corrected === 'held' ? `held (${e.held ?? 'held'})` : `not sent (${NOT_SENT_WHY[e.notSent ?? 'off']})${e.handledQuote ? `: "${e.handledQuote}"` : ''}`}`,
    `- Rule: ${ruleLine(e.rule)}`,
    `- Handed to: ${handedToLine(e)}`,
    ...(e.pain ? ['pending' in e.pain ? `- Pain registry: waits to be filed (the registry cannot be read): ${e.pain.title}` : `- Pain registry: ${e.pain.isNew ? 'new pain' : 'added to'} ${e.pain.id} ${e.pain.title}`] : []),
    '',
  ].join('\n');
}

/** An entry read back from a day's JSON, older or hand-edited ones included: missing fields read as none. */
function normalizeEntry(raw: unknown): DayEntry | null {
  const e = raw as Partial<DayEntry> | null;
  if (!e || typeof e !== 'object' || typeof e.at !== 'string' || !e.finding || typeof e.finding !== 'object' || !e.task) return null;
  const rule = e.rule && typeof e.rule === 'object' && typeof e.rule.kind === 'string' ? e.rule : { kind: 'none' as const, text: '' };
  const { handedTo, ...rest } = e;
  return { ...rest, rule, ...(handedTo && typeof handedTo.taskId === 'string' ? { handedTo } : {}) } as DayEntry;
}

/** A day's JSON as read: missing, unreadable (not JSON, or no entries list), or its entries. */
type DayJson = { state: 'missing' } | { state: 'bad' } | { state: 'ok'; entries: DayEntry[]; notes?: DayFile['notes']; passes?: DayFile['passes'] };

async function readDayJson(nodeId: string, date: string): Promise<DayJson> {
  const raw = await fsp.readFile(reflectionDayJsonOf(nodeId, date), 'utf-8').catch(() => null);
  if (raw === null) return { state: 'missing' };
  try {
    const f = JSON.parse(raw) as Partial<DayFile>;
    return Array.isArray(f.entries) ? {
      state: 'ok', entries: f.entries.map(normalizeEntry).filter((x): x is DayEntry => !!x),
      ...(Array.isArray(f.notes) ? { notes: f.notes } : {}), ...(f.passes && typeof f.passes === 'object' ? { passes: f.passes } : {}),
    } : { state: 'bad' };
  } catch {
    return { state: 'bad' };
  }
}

/** The day's entries from its JSON, or null when it has none readable (a day before the JSON, no finding, a broken file). */
export async function readDayEntries(nodeId: string, date: string): Promise<DayEntry[] | null> {
  const day = await readDayJson(nodeId, date);
  return day.state === 'ok' ? day.entries : null;
}

/**
 * Append one finding to the day's Markdown and its JSON twin, both under the Markdown file's lock.
 * A JSON that no longer parses is kept aside as `<date>.json.bad` and the JSON starts again: the
 * entries it held are all in the Markdown, which the nightly note reads for whatever the JSON lacks
 * (nightly.ts dayLines), so none is dropped.
 */
export async function appendDayEntry(nodeId: string, nodeName: string, date: string, entry: DayEntry): Promise<string> {
  const file = reflectionDayFileOf(nodeId, date);
  await withFileLock(file, async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const had = await fsp.readFile(file, 'utf-8').catch(() => '');
    const head = had ? '' : `# Session reflection: ${nodeName}, ${date}\n\n`;
    await fsp.appendFile(file, head + renderDayEntry(entry), 'utf-8');
    await writeDayJson(nodeId, nodeName, date, (d) => { d.entries.push(entry); });
  });
  return file;
}

/** The same complaint found again, with nothing to add: its first entry says so, and the Markdown gets one line. False when that entry is gone. */
export async function addAgain(nodeId: string, nodeName: string, date: string, first: DayEntry, again: NonNullable<DayEntry['again']>[number]): Promise<boolean> {
  const file = reflectionDayFileOf(nodeId, date);
  const isFirst = (e: DayEntry) => e.at === first.at && e.task.id === first.task.id;
  return withFileLock(file, async () => {
    const read = await readDayJson(nodeId, date);
    if (read.state !== 'ok' || !read.entries.some(isFirst)) return false;
    await writeDayJson(nodeId, nodeName, date, (d) => { const e = d.entries.find(isFirst)!; e.again = [...(e.again ?? []), again]; });
    const line = `> Again at ${again.at.slice(11, 16)}: the complaint of ${first.at.slice(11, 16)} in ${first.task.title} (${first.task.id}).\n\n`;
    await fsp.appendFile(file, line, 'utf-8');
    noteDiskAppend(file, Buffer.byteLength(line));
    return true;
  });
}

/** One line about the pass itself (a spent budget) in the day's Markdown; the JSON keeps findings only. */
export async function appendDayNote(nodeId: string, nodeName: string, date: string, text: string, nowMs = Date.now()): Promise<void> {
  const file = reflectionDayFileOf(nodeId, date);
  const line = text.replace(/\s+/g, ' ').trim();
  await withFileLock(file, async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const had = await fsp.readFile(file, 'utf-8').catch(() => '');
    await fsp.appendFile(file, `${had ? '' : `# Session reflection: ${nodeName}, ${date}\n\n`}> Note: ${line}\n\n`, 'utf-8');
    // In the JSON too: an audit reads the JSON (2026-11-23: "the day's record says nothing of the budget");
    // never one that would start over a day the Markdown already holds (recordDayPass says why).
    if (had && (await readDayJson(nodeId, date)).state !== 'ok') return;
    await writeDayJson(nodeId, nodeName, date, (d) => { d.notes = [...(d.notes ?? []), { at: new Date(nowMs).toISOString(), text: line }]; });
  });
}

/**
 * The day's one note that starts with `prefix`, kept current: the one there is replaced where it stands, else added.
 * `text` starts with the prefix too.
 */
export async function setDayNote(nodeId: string, nodeName: string, date: string, prefix: string, text: string, nowMs = Date.now()): Promise<void> {
  const file = reflectionDayFileOf(nodeId, date);
  const line = text.replace(/\s+/g, ' ').trim();
  const replaced = await withFileLock(file, async () => {
    const rows = (await fsp.readFile(file, 'utf-8').catch(() => '')).split('\n');
    const at = rows.findIndex((r) => r.startsWith(`> Note: ${prefix}`));
    if (at < 0) return false;
    rows[at] = `> Note: ${line}`;
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, rows.join('\n'), 'utf-8');
    await fsp.rename(tmp, file);
    if ((await readDayJson(nodeId, date)).state === 'ok') await writeDayJson(nodeId, nodeName, date, (d) => {
      const note = { at: new Date(nowMs).toISOString(), text: line };
      const i = (d.notes ?? []).findIndex((x) => x.text.startsWith(prefix));
      d.notes = i < 0 ? [...(d.notes ?? []), note] : d.notes!.map((x, k) => (k === i ? note : x));
    });
    return true;
  });
  if (!replaced) await appendDayNote(nodeId, nodeName, date, line, nowMs);
}

/** Whether the day's record already holds a note that starts with `prefix` (its Markdown, which every note goes to). */
export async function dayNoteSaid(nodeId: string, date: string, prefix: string): Promise<boolean> {
  const text = await fsp.readFile(reflectionDayFileOf(nodeId, date), 'utf-8').catch(() => '');
  return text.includes(`> Note: ${prefix}`);
}

/** Held entries of a day sent later or dropped: each marked with when (its JSON; the Markdown gets a note). */
export async function markHeld(nodeId: string, nodeName: string, date: string, taskId: string, entryAts: readonly string[], how: 'sentLater' | 'heldDropped', nowMs = Date.now()): Promise<void> {
  const file = reflectionDayFileOf(nodeId, date);
  await withFileLock(file, async () => {
    if ((await readDayJson(nodeId, date)).state !== 'ok') return;
    await writeDayJson(nodeId, nodeName, date, (d) => {
      for (const e of d.entries) if (e.task.id === taskId && e.corrected === 'held' && entryAts.includes(e.at)) e[how] = new Date(nowMs).toISOString();
    });
  });
}

/** One pass of the day, counted in its JSON (no Markdown line: a pass with no finding adds nothing to read). */
export async function recordDayPass(nodeId: string, nodeName: string, date: string, counts: { candidates: number; judged: number; skipped: number }, nowMs = Date.now()): Promise<void> {
  const file = reflectionDayFileOf(nodeId, date);
  await withFileLock(file, async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    // A day whose Markdown holds entries its JSON does not (a broken JSON set aside, a day before the
    // JSON) is left as it is: a count alone would make the JSON the day's record and hide them.
    const read = await readDayJson(nodeId, date);
    if (read.state !== 'ok' && await fsp.access(file).then(() => true, () => false)) return;
    await writeDayJson(nodeId, nodeName, date, (d) => {
      d.passes = { count: (d.passes?.count ?? 0) + 1, last: { at: new Date(nowMs).toISOString(), ...counts } };
    });
  });
}

/** Read, change and write the day's JSON whole (under the day file's lock): a broken one is set aside first. */
async function writeDayJson(nodeId: string, nodeName: string, date: string, change: (d: DayFile) => void): Promise<void> {
  const json = reflectionDayJsonOf(nodeId, date);
  const read = await readDayJson(nodeId, date);
  if (read.state === 'bad') await fsp.rename(json, `${json}.bad`).catch(() => {});
  const day: DayFile = {
    schemaVersion: DAY_SCHEMA_VERSION, nodeId, nodeName, date, entries: read.state === 'ok' ? read.entries : [],
    ...(read.state === 'ok' && read.notes ? { notes: read.notes } : {}), ...(read.state === 'ok' && read.passes ? { passes: read.passes } : {}),
  };
  change(day);
  const tmp = `${json}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(day, null, 2)}\n`, 'utf-8');
  await fsp.rename(tmp, json);
}

/** A finding's skill, written to the org registry unless one of that name exists already. Never throws. */
export async function writeFindingSkill(nodeId: string, nodeName: string, skill: NonNullable<Finding['skill']>): Promise<'written' | 'exists' | 'no_room' | 'refused'> {
  try {
    const { listAgentSkills, writeAgentSkill, AGENT_SKILLS_MAX } = await import('../../sessions/agent-skills.js');
    const org = await listAgentSkills('org', nodeId);
    if (org.some((s) => s.name === skill.name)) return 'exists';
    // The registry is the org's: the reflection never takes its last places from the nodes' own writes.
    if (org.length >= AGENT_SKILLS_MAX - SKILL_ROOM_KEPT) return 'no_room';
    await writeAgentSkill('org', nodeId, { name: skill.name, description: skill.description || `When: ${skill.name}`, content: skill.text },
      { by: `task:${nodeId}`, by_name: `${nodeName}'s reflection` });
    return 'written';
  } catch {
    return 'refused';
  }
}
