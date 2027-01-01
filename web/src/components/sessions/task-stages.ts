/**
 * The stretches ("stages") a task's conversation ran in, and where each one stands in the chat of one
 * of its sessions. A task that goes Claude Code, Codex, Claude Code holds two sessions and three stages:
 * the second Claude Code stage goes on in the first one's session. So in that session's chat the Codex
 * stage stands between its words before it was left and those after it came back, and every stage before
 * the session's own start stands above its first message.
 *
 * Told from the records of the switches (TaskSessionRow) and the times of the chat's own rows. Pure.
 */
import type { TaskSessionRow } from '@/api/engine-switch';

/** How a stage began: the task's first session, a new session a switch started, or an earlier one taken up again. */
export interface StageEntry {
  kind: 'first' | 'started' | 'resumed';
  at: string;
  /** The session it took over from. */
  from?: { session_id: string; engine: string };
  /** What of the conversation the session got: all of it, a summary, its newest part, or (`known`) all its predecessor
   *  knew, which began at a summary; null when not known. */
  carried?: 'whole' | 'summary' | 'part' | 'known' | null;
  /** `resumed`: the turns it was told it had missed. */
  missed?: number;
  /** `started`: the oldest turns left out to fit. */
  trimmed?: number;
  /** The turns of the stage before this one, null when not known. */
  fromTurns?: number | null;
}

export interface Stage {
  row: TaskSessionRow;
  /** One per stage of the task: a session taken up again has several. */
  key: string;
  start: number;
  entry: StageEntry;
  /** The turns said in it, null when not known. */
  turns: number | null;
  /** The part of its session's transcript that is this stage's: rows from `from` on, before `to`. Null: no bound. */
  from: number | null;
  to: number | null;
}

/** Other sessions' stages that stand together in the chat: nothing of this session is between them. */
export interface StageGroup {
  key: string;
  /** Those with something to read, in time order. */
  stages: Stage[];
  /** How this session went on after them; absent when it has not (they are the newest). */
  back?: StageEntry;
  /** This session went on after them and nothing was said in it since: the newest of them ends with the last words of the task. */
  newest?: true;
}

/** A row of the chat, as much as its place is told from. */
export interface StageRowLike { role: string; timestamp?: string; hints?: readonly { kind: string }[] }

/** The hint a switch puts on the message that brings the turns a session missed (src/core/sessions/engine-switch-context.ts). */
const SWITCH_HINT = 'engine-switch';
/** A row's time is its own machine's: this far from the switch's it is still taken for the same moment. */
const SAME_MOMENT_MS = 120_000;

const ms = (at: string | null | undefined): number => (at ? Date.parse(at) : NaN);
const between = (a: number, b: number): number => a + (b - a) / 2;

/** Every stage of the task, in the order they ran. */
export function taskStages(rows: readonly TaskSessionRow[]): Stage[] {
  const stages: Stage[] = [];
  for (const row of rows) {
    const s = row.switched_from;
    const starts = [ms(s?.at), ms(row.started_at)].filter(Number.isFinite);
    if (starts.length === 0) continue;
    const add = (start: number, entry: StageEntry) => stages.push({
      row, key: `${row.session_id}:${start}`, start, entry, turns: null, from: null, to: null,
    });
    // The switch is noted once its session runs, so its first rows may be a moment older than the note.
    add(Math.min(...starts), s
      ? { kind: 'started', at: s.at, from: s, carried: s.carried ?? null, trimmed: s.trimmed_turns, fromTurns: s.from_turns ?? null }
      : { kind: 'first', at: row.started_at! });
    for (const r of row.resumes ?? (row.resumed ? [row.resumed] : [])) {
      if (Number.isFinite(ms(r.at))) add(ms(r.at), { kind: 'resumed', at: r.at, from: r, missed: r.carried_turns, fromTurns: r.from_turns ?? null });
    }
  }
  // All that a session knew is the whole conversation only when that session was given the whole too, and none on the
  // way was compacted. What the nearest one that was not given it all got says what there was.
  const byId = new Map(rows.map((r) => [r.session_id, r]));
  const given = (row: TaskSessionRow | undefined, hops = 0): StageEntry['carried'] => {
    const s = row?.switched_from;
    if (!s || hops > rows.length) return 'whole';
    if (s.carried === 'part') return 'part';
    if (s.carried === 'summary' || s.compacted) return 'known';
    return s.carried === 'whole' ? given(byId.get(s.session_id), hops + 1) : 'whole';
  };
  for (const { row, entry } of stages) if (entry.kind === 'started' && entry.carried === 'whole') entry.carried = given(row);
  stages.sort((a, b) => a.start - b.start);
  stages.forEach((stage, i) => {
    const next = stages[i + 1];
    if (stage.row.no_turns) stage.turns = 0;
    else if (next?.entry.from?.session_id === stage.row.session_id) {
      stage.turns = next.entry.fromTurns
        // Told before each stage's turns were kept: a session that missed this one stage was given its turns.
        ?? (next.entry.kind === 'resumed' && stages[i - 1]?.row === next.row ? next.entry.missed ?? null : null);
    }
    // Its session's own next stage: the rows between them are split half way between leaving and coming back.
    const again = stages.findIndex((x, k) => k > i && x.row === stage.row);
    if (again < 0) return;
    const at = again === i + 1 ? stages[again].start : between(stages[i + 1].start, stages[again].start);
    stage.to = at;
    stages[again].from = at;
  });
  return stages;
}

/** What there is to read of `stages`: those known to hold nothing go, and the two of one session such a one stood between are one. */
function toRead(stages: readonly Stage[]): Stage[] {
  const out: Stage[] = [];
  for (const stage of stages) {
    if (stage.turns === 0) continue;
    const before = out[out.length - 1];
    if (before?.row !== stage.row) { out.push(stage); continue; }
    out[out.length - 1] = { ...before, to: stage.to, turns: before.turns === null || stage.turns === null ? null : before.turns + stage.turns };
  }
  return out;
}

/**
 * Where the other sessions' stages stand in the chat of `sessionId`, whose loaded rows are `messages`:
 * `top`, above everything of its own, and `at`, before the row of that index (the number of rows: after
 * the last one). `fromStart`: the rows begin where the session's transcript does. A stage whose place is
 * in rows not loaded yet is in neither, so it comes with them.
 */
export function placeStages(
  stages: readonly Stage[], sessionId: string, messages: readonly StageRowLike[], fromStart: boolean,
): { top: StageGroup | null; at: ReadonlyMap<number, StageGroup> } {
  const at = new Map<number, StageGroup>();
  const own = stages.filter((s) => s.row.session_id === sessionId);
  if (own.length === 0 || own.length === stages.length) return { top: null, at };
  let last = -1;
  const time = messages.map((m) => { const t = ms(m.timestamp); return Number.isFinite(t) ? (last = t) : last; });
  const firstAtOrAfter = (t: number): number => { let i = messages.length; while (i > 0 && time[i - 1] >= t) i--; return i; };
  // The messages that brought a switch's turns along, each for the nearest of this session's own stages.
  const brought = new Map<Stage, number>();
  messages.forEach((m, i) => {
    if (m.role !== 'user' || !m.hints?.some((h) => h.kind === SWITCH_HINT)) return;
    const near = own.reduce((a, b) => (Math.abs(b.start - time[i]) < Math.abs(a.start - time[i]) ? b : a));
    if (Math.abs(near.start - time[i]) <= SAME_MOMENT_MS && !brought.has(near)) brought.set(near, i);
  });
  const top: Stage[] = [];
  let run: Stage[] = [];
  const runs: { stages: Stage[]; index: number; back?: Stage }[] = [];
  const put = (group: Stage[], index: number | undefined, back?: Stage) => {
    if (group.length === 0 || index === undefined) return;
    const before = runs[runs.length - 1];
    // Nothing of this session between two runs: one.
    if (before && before.index === index) { before.stages.push(...group); before.back = back; } else runs.push({ stages: [...group], index, ...(back ? { back } : {}) });
  };
  const placeOf = (threshold: number, back?: Stage): number | undefined => {
    const known = back && brought.get(back);
    if (known !== undefined) return known;
    const i = firstAtOrAfter(threshold);
    return i === 0 && !fromStart && messages.length > 0 ? undefined : i;
  };
  let started = false;
  stages.forEach((stage, i) => {
    if (stage.row.session_id === sessionId) {
      if (started && run.length) put(run, placeOf(between(run[0].start, stage.start), stage), stage);
      started = true;
      run = [];
      return;
    }
    if (!started) { top.push(stage); return; }
    run.push(stage);
    // The same session twice in a row: an older Walnut kept only the newest resume, so one between them is
    // not on record. The rows say where it was.
    if (stages[i + 1]?.row === stage.row) { put(run, placeOf(run[0].start)); run = []; }
  });
  // Nothing of this session after them: after its last row, or by their time for a session the task still runs in.
  if (run.length) put(run, own[0].row.active ? placeOf(run[0].start) : messages.length);
  const groupOf = (list: Stage[], index: number, back?: Stage): StageGroup => ({
    key: `stages:${list[0].key}`, stages: toRead(list), ...(back ? { back: back.entry, ...(index === messages.length ? { newest: true as const } : {}) } : {}),
  });
  // Nothing of this session between what stands above it and the first run: one.
  const first = top.length && fromStart && runs[0]?.index === 0 ? runs.shift() : undefined;
  for (const r of runs) {
    const group = groupOf(r.stages, r.index, r.back);
    // Nothing was said there: this session's own words just go on.
    if (group.stages.length) at.set(r.index, group);
  }
  return { top: top.length ? groupOf([...top, ...(first?.stages ?? [])], 0, first ? first.back : own[0]) : null, at };
}
