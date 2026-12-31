/**
 * What moved in a lead's teams, told before its next message, so that a lead reliably has the
 * current state of its teams' tasks. Workers are told not to send their lead
 * progress reports, so a lead that waits for one never hears. This note is built from
 * Walnut's own data only: each team task's status (src/core/user-status.ts) and its phase.
 *
 * Same shape as the main agent's org update (org-store.ts pendingOrgDigest): it rides the next
 * message that goes into the lead anyway, in the same row, so it never costs a turn. What needs
 * the user is the user's to see (the Org page shows it the moment the status says so,
 * team-news.ts); the lead hears it with its next message. Two things do wake the lead: a task
 * whose own status says it waits on this lead, or one that is stuck, is the lead's work, so
 * lead-waits.ts delivers the note then (2026-10-26: three workers waited 21 hours on a lead that
 * never heard; 2026-11-13: a stopped worker whose status still said its tests ran).
 *
 *   first message   where its teams stand now: the projects it leads, what needs the user,
 *                   what waits on it, the newest news
 *   later           what moved since the last note: a project it now leads or no longer does,
 *                   a new ask for the user, a task that now waits on it, a task the machine
 *                   stopped, a task stuck, an ask that came into a team task from outside the
 *                   team (team-asks.ts: the user, the main agent, another team), a task done.
 *                   Nothing moved, no note.
 *
 * Paced like the main agent's update (2026-10-31, the org's reflection: the Walnut lead got 80
 * notes in 12 hours, about 200K characters, more than all its workers' replies, most of them
 * "(working, 3 min ago): running type check"). A worker's progress words and a new task are no
 * longer news: the lead reads those on the Org page or with task_get when it needs them. And a
 * later note goes out at most once per TEAM_NOTE_GAP_MS, except when it carries something the lead
 * must act on now (a task waiting on it, or stuck): that one goes at once and takes everything else
 * held with it; a wait the worker told the lead in its own message is no news (lead-traffic.ts:
 * 2026-11-01, 23 notes in 4 hours, each for a worker that had just sent its land request). A task the
 * machine stopped waits for the hour too: Walnut resumes it by itself, and
 * the lead's part is only a stop that lasts, which the next note still lists (2026-10-31, the first
 * six hours after the change: 13 of 24 notes went out at once for stops Walnut was resuming after
 * deploys, three of them in one minute).
 */

import path from 'node:path';
import fs from 'node:fs/promises';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { isProgramRunTask, type Task } from '../types.js';
import { workStatusOf } from '../user-status.js';
import { createEnvelopeKit } from '../peers/envelope-kit.js';
import { buildOrgTree, projectKey, type OrgTaskNode } from './org-tree.js';
import { newsItem, shortTitle, teamNews, type TeamNewsItem, type TeamNewsTask } from './team-news.js';
import { askKey, readAsk } from './team-asks.js';
import { leadQuestionOf, toldSameWait } from './own-turns.js';
import { statusReportAt } from '../report-written.js';

const kit = createEnvelopeKit();

/** What the lead was last told: when, each open team task's fingerprint then, and the projects it led. */
export interface TeamNoteState {
  at: string;
  seen: Record<string, string>;
  /** Project names ('Inbox' for ''); absent in a state an older Walnut wrote. */
  led?: string[];
  /** The fingerprint's form (TEAM_NOTE_FORM); absent when an older Walnut wrote it (words were in it). */
  form?: number;
  /** The user's unanswered messages (sessions/user-asks.ts) the lead was ever told of, by ask id, newest last
   *  (OWED_TOLD_MAX): one that stops being owed and comes back is no news a second time. */
  owedTold?: string[];
}

/** A team task that still owes the user an answer to his message in its own chat (sessions/user-asks.ts). */
export interface TeamOwed {
  taskId: string;
  title: string;
  asks: Array<{ id: string; at: string; text: string }>;
}

/** The fingerprint's form: 2 = without the session's progress words. */
export const TEAM_NOTE_FORM = 2;

/** Least time between two notes that carry nothing the lead must act on now. */
export const TEAM_NOTE_GAP_MS = 60 * 60_000;

/** An ask that went into a team task from outside the team (team-asks.ts). */
export interface TeamAsk {
  id: string;
  taskId: string;
  title: string;
  /** Who asked: "the user", or the asking task's title. */
  from: string;
  /** A person or another task; absent in a row an older Walnut wrote (from "the user" = a person). */
  by?: 'user' | 'peer';
  /** One line of what was asked: a question's own words. '' when the words are not known. */
  gist: string;
  at: string;
  /** The number of the task's question it is about (`[Question Q<n>]`), when it is in one, and the
   *  session that numbered it (each session numbers its own). */
  question?: number;
  sessionId?: string;
  /** `gist` is the question's own words, as its thread keeps them. */
  questionWords?: boolean;
  /** The newest message's words, when it is not the first (a person's chat). */
  latest?: string;
  /** Messages it stands for, when more than one: the same question or chat again. */
  count?: number;
  /** When the latest of them came. */
  lastAt?: string;
  /** The queue row it came in: a resend with the same id is the same ask. */
  messageId?: string;
  /** The rows of the later messages counted on it. */
  messageIds?: string[];
}

/** One line of the note: the pending asks that are one (team-asks.ts askKey), told once. */
export interface TeamAskLine extends TeamAsk {
  /** Every row it stands for, with the messages it counted on each, cleared once told. */
  rows: { id: string; count: number }[];
  count: number;
  lastAt: string;
}

/** The pending asks as the note tells them: one line per ask, in the order of its latest message. */
export function groupTeamAsks(asks: readonly TeamAsk[]): TeamAskLine[] {
  const lines = new Map<string, TeamAskLine>();
  for (const raw of asks) {
    const a = readAsk(raw);
    const key = askKey(a);
    const lastAt = a.lastAt ?? a.at;
    const line = lines.get(key);
    const count = a.count ?? 1;
    if (!line) { lines.set(key, { ...a, rows: [{ id: a.id, count }], count, lastAt }); continue; }
    line.rows.push({ id: a.id, count });
    line.count += count;
    if (a.questionWords && !line.questionWords) { line.gist = a.gist; line.questionWords = true; }
    else if (!line.gist && a.gist) line.gist = a.gist;
    else if (!line.question && lastAt >= line.lastAt && (a.latest || a.gist)) line.latest = a.latest || a.gist;
    if (lastAt > line.lastAt) line.lastAt = lastAt;
  }
  return [...lines.values()].sort((x, y) => x.lastAt.localeCompare(y.lastAt));
}

/** Everything asked of one task, as one line of the note (2026-10-27, the org's reflection: a
 *  task the user talks with filled the section one message a line). */
export interface TeamAskTaskLine {
  taskId: string;
  title: string;
  /** The user's messages in its chat, its questions included: how many, the latest, its words. */
  user?: { count: number; lastAt: string; words: string };
  /** Each other sender: how many messages, the latest, and what each ask said. */
  peers: { from: string; count: number; lastAt: string; gists: string[] }[];
  rows: { id: string; count: number }[];
  lastAt: string;
}

/** The asks, one line per task, in the order of each task's latest message. */
export function groupAsksByTask(lines: readonly TeamAskLine[]): TeamAskTaskLine[] {
  const out = new Map<string, TeamAskTaskLine>();
  for (const l of lines) {
    const g = out.get(l.taskId) ?? { taskId: l.taskId, title: l.title, peers: [], rows: [], lastAt: l.lastAt };
    out.set(l.taskId, g);
    g.rows.push(...l.rows);
    if (l.lastAt > g.lastAt) { g.lastAt = l.lastAt; g.title = l.title; }
    const words = l.question ? l.gist : l.latest || l.gist;
    if (l.by === 'user' || (!l.by && l.from === 'the user')) {
      const u = g.user ?? { count: 0, lastAt: '', words: '' };
      u.count += l.count;
      // The newest message's words; an older one's only while the newest says none.
      if (l.lastAt >= u.lastAt) { u.lastAt = l.lastAt; if (words) u.words = words; }
      else if (!u.words && words) u.words = words;
      g.user = u;
      continue;
    }
    let p = g.peers.find((x) => x.from === l.from);
    if (!p) { p = { from: l.from, count: 0, lastAt: l.lastAt, gists: [] }; g.peers.push(p); }
    p.count += l.count;
    if (l.lastAt > p.lastAt) p.lastAt = l.lastAt;
    if (l.gist && !p.gists.includes(l.gist)) p.gists.push(l.gist);
  }
  return [...out.values()].sort((x, y) => x.lastAt.localeCompare(y.lastAt));
}

/** The task lines a note shows (the newest), and so the asks it clears once told. */
export function shownAskTasks(asks: readonly TeamAskLine[]): TeamAskTaskLine[] {
  return groupAsksByTask(asks).slice(-TEAM_NOTE_MAX.asks);
}

/** A team task that waits on this lead, with what it waits for, in its status's words. */
export interface LeadWait extends TeamNewsItem {
  waitingOn: string;
}

export interface TeamNotePlan {
  /** 'none' = nothing moved; 'now' = the first note, where things stand; 'moved' = what changed. */
  kind: 'none' | 'now' | 'moved';
  needs: TeamNewsItem[];
  waits: LeadWait[];
  /** Team tasks the machine stopped, newly: Walnut resumes them, the lead restarts what it cannot. */
  machine: LeadWait[];
  /** The first note: the newest own words (where things stand). Later: the tasks newly stuck. */
  moved: TeamNewsItem[];
  done: string[];
  asks: TeamAskLine[];
  /** Team tasks that owe the user an answer; `owedNew` counts the asks the lead was not told of yet. */
  owed?: TeamOwed[];
  owedNew?: number;
  /** The projects the lead leads now; and, against the last note, the ones it took over or let go. */
  led: string[];
  ledAdded: string[];
  ledRemoved: string[];
  next: TeamNoteState;
}

/** A later note that may wait for the gap: nothing in it is the lead's to act on now (a task
 *  waiting on it, or stuck). */
export function canWait(plan: Pick<TeamNotePlan, 'kind' | 'waits' | 'moved' | 'owedNew'>): boolean {
  return plan.kind === 'moved' && plan.waits.length === 0 && plan.moved.length === 0 && !plan.owedNew;
}

/** The note may go now: the first one, one the lead must act on, or the gap since the last has passed. */
export function noteDue(plan: Pick<TeamNotePlan, 'kind' | 'waits' | 'moved' | 'owedNew'>, prevAt: string | undefined, nowMs: number, gapMs = TEAM_NOTE_GAP_MS): boolean {
  if (!canWait(plan)) return true;
  const last = Date.parse(prevAt ?? '');
  // A last note "after" now (the clock went back) never holds one.
  return !Number.isFinite(last) || nowMs < last || nowMs - last >= gapMs;
}

export interface TeamNoteContext {
  /** The lead the note is for: a task waiting on its leader waits on this lead when it is its leader. */
  leadId?: string;
  /** The projects it leads ('Inbox' for ''). */
  led?: readonly string[];
  /** Asks into its teams from outside them, not told yet. */
  asks?: readonly TeamAsk[];
  /** The task told the lead itself, in a message newer than the lead's last to it (lead-traffic.ts):
   *  its wait on the lead is no news. */
  toldLead?: (taskId: string) => boolean;
  /** Tasks whose own notice the lead already reads (sessions/status-riding.ts noticeKeysSince):
   *  the note does not tell their move again, and records them as told. */
  told?: ReadonlySet<string>;
  /** Is the wait told under this time the one the task is in, its own trigger's or clock's turns since (own-turns.ts)? */
  toldSameWait?: (taskId: string, told: string, now: string | undefined) => boolean;
  /** Team tasks that still owe the user an answer (sessions/user-asks.ts staleOwedOf). */
  owed?: readonly TeamOwed[];
}

/** The task's own status says it waits on its leader, and its leader is this lead: its work's, whatever it asks the user beside (workStatusOf). */
export function waitsOnLead(t: TeamNewsTask, leadId: string | undefined): boolean {
  const work = workStatusOf(t);
  return !!leadId && t.parent_task_id === leadId && work?.state === 'waiting' && work.kind === 'lead';
}

/** A seen value: the news fingerprint, marked while the task waits on this lead with when that
 *  wait began and which question waits, so the same worker waiting again after another turn is a new wait, unless that turn was
 *  its own trigger's or clock's (own-turns.ts): then a wait told before stays told. Another question in the same wait
 *  (a report that came late, or a second one with no turn between; 2026-12-26: the lead never heard of it) is told too. */
const LEAD_MARK = '+lead@', QUESTION_MARK = '?';
function seenOf(t: TeamNewsTask, leadId: string | undefined, before?: string, same?: TeamNoteContext['toldSameWait']): string {
  const told = splitSeen(before)[1];
  const now = waitsOnLead(t, leadId) ? waitMark(t, told) : undefined;
  // Kept inside such a turn too, while the row reads working.
  const mark = told !== undefined && same?.(t.id, waitTime(told), t.phase_changed_at) && (now === undefined || waitTime(told) !== waitTime(now)) ? told : now;
  return teamFingerprint(t) + (mark === undefined ? '' : `${LEAD_MARK}${mark}`);
}
const waitTime = (mark: string): string => mark.split(QUESTION_MARK)[0]!;
/** The wait `t` is in now, as its mark says it. What was `told` of it stands while its question is not known, and where an older Walnut's mark names none. */
function waitMark(t: TeamNewsTask, told: string | undefined): string {
  const time = t.phase_changed_at ?? statusReportAt(t.user_status) ?? '', question = leadQuestionOf(t);
  if (told !== undefined && waitTime(told) === time && (question === undefined || !told.includes(QUESTION_MARK))) return told;
  return `${time}${QUESTION_MARK}${question ? hashKey(question) : ''}`;
}
/** [fingerprint, the wait it marks (undefined: not waiting on the lead)]. */
function splitSeen(v: string | undefined): [string | undefined, string | undefined] {
  if (v === undefined) return [undefined, undefined];
  const at = v.indexOf(LEAD_MARK);
  return at < 0 ? [v, undefined] : [v.slice(0, at), v.slice(at + LEAD_MARK.length)];
}
const clean = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** Stuck: it meant to carry on and nothing will wake it, so it is its lead's to unblock. */
export function isStuck(t: TeamNewsTask): boolean {
  const work = workStatusOf(t);
  return work?.state === 'waiting' && work.kind === 'stuck';
}

/** Stopped by the machine (user-status.ts machineStop), or waiting on it by its own report: Walnut
 *  resumes it once the cause clears, and the lead is the one to restart it when that fails. The
 *  user is not told (2026-10-28: a host drop listed two tasks under "Needs the user now"). */
export function isMachineStop(t: TeamNewsTask): boolean {
  const s = workStatusOf(t);
  return !!s && s.state !== 'needs' && (s.stoppedBy === 'machine' || (s.state === 'waiting' && s.kind === 'machine'));
}

/** What a lead is told about: an ask for the user, being stuck, or a stop by the machine.
 *  A worker's progress words ("running the type check"), a turn that only started or ended,
 *  or what Walnut says a task waits on after a phase move ("Its worker (1 open)") is not news. */
function newsKey(t: TeamNewsTask): string {
  const item = newsItem(t);
  if (item.state === 'needs') return `needs|${item.words}`;
  return `|${stopKey(t)}`;
}
const stopKey = (t: TeamNewsTask): string => `${isStuck(t) ? 'stuck' : ''}${isMachineStop(t) ? `|machine:${clean(workStatusOf(t)?.waitingOn)}` : ''}`;

/** The task as its work stands, with no question of its own to the user: itself when its status says both; null when only the question is known. */
function workNewsOf(item: TeamNewsItem, t: TeamNewsTask): TeamNewsItem | null {
  if (item.state !== 'needs') return item;
  const { ask: _ask, source: _source, work, ...rest } = t.user_status ?? { state: 'needs' as const };
  return work ? newsItem({ ...t, user_status: { ...rest, kind: undefined, waitingOn: undefined, ...work } }) : null;
}

function hashKey(raw: string): string {
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Between what a task asks the user and what stopped its work, when it has both: each is told when it moves, not the other again. */
const STOP_MARK = '~';
export function teamFingerprint(t: TeamNewsTask): string {
  const stop = t.user_status?.work && t.phase !== 'COMPLETE' ? stopKey(t) : '';
  return hashKey(newsKey(t)) + (stop ? `${STOP_MARK}${hashKey(stop)}` : '');
}
const askPrint = (print: string | undefined): string | undefined => print?.split(STOP_MARK)[0];

/** The fingerprint an older Walnut (form 1) wrote for the task as it is now: the words were in it. */
function formOneFingerprint(t: TeamNewsTask): string {
  const item = newsItem(t);
  if (item.state === 'needs') return hashKey(`needs|${item.words}`);
  return hashKey(`|${clean(t.user_status?.now)}|${isStuck(t) ? 'stuck' : ''}${isMachineStop(t) ? `|machine:${clean(t.user_status?.waitingOn)}` : ''}`);
}

/** Ask ids a lead's state keeps as told: far more than its teams ever owe at once (OPEN_MAX per task). */
export const OWED_TOLD_MAX = 300;

/** What the lead's next message carries, given what it was told and its teams now. */
export function planTeamNote(
  prev: TeamNoteState | undefined,
  given: readonly TeamNewsTask[],
  completed: readonly Pick<Task, 'id' | 'title'>[],
  now: string,
  ctx: TeamNoteContext = {},
): TeamNotePlan {
  // A task the status sync has not read yet (it does within 1.5 s of a move) says nothing: its
  // phase alone would read NEED_ACTION as "needs the user", which a turn that only ended is not.
  const open = given.map((t) => (t.user_status ? t
    : { ...t, user_status: { state: t.phase === 'IN_PROGRESS' ? 'working' as const : 'waiting' as const } }));
  const seen: Record<string, string> = {};
  for (const t of open) seen[t.id] = seenOf(t, ctx.leadId, prev?.seen[t.id], ctx.toldSameWait);
  // A state an older Walnut wrote had the words in each fingerprint. A task that stands as it was
  // told (its old fingerprint now is the stored one) is read in the new form, so the change of form
  // is no news; one that moved keeps the old value, so the move is still told. Marks of a wait on
  // the lead keep their meaning.
  if (prev && prev.form !== TEAM_NOTE_FORM) {
    const byIdNow = new Map(open.map((t) => [t.id, t] as const));
    const rebased: Record<string, string> = {};
    for (const [id, v] of Object.entries(prev.seen)) {
      const [was, mark] = splitSeen(v);
      const t = byIdNow.get(id);
      rebased[id] = t && was === formOneFingerprint(t) ? teamFingerprint(t) + (mark === undefined ? '' : `${LEAD_MARK}${mark}`) : v;
    }
    prev = { ...prev, seen: rebased, form: TEAM_NOTE_FORM };
  }
  const led = [...new Set(ctx.led ?? [])].sort((a, b) => a.localeCompare(b));
  const owed = (ctx.owed ?? []).filter((o) => o.asks.length);
  const owedIds = owed.flatMap((o) => o.asks.map((a) => a.id));
  const toldBefore = new Set(prev?.owedTold ?? []);
  const owedNew = owedIds.filter((id) => !toldBefore.has(id)).length;
  const owedPart = owed.length ? { owed, owedNew } : {};
  // Every id told stays told: an ask id is never reused, and one that went quiet and is owed again
  // (its status handed it back, then the session judged it owed once more) would re-notify the lead.
  const owedTold = [...[...toldBefore].filter((id) => !owedIds.includes(id)), ...owedIds].slice(-OWED_TOLD_MAX);
  const next: TeamNoteState = { at: now, seen, ...(ctx.led ? { led } : {}), form: TEAM_NOTE_FORM, ...(owedTold.length ? { owedTold } : {}) };
  // A task whose own notice the lead reads (its edge, org-follow.ts) is told there, not here again.
  const news = teamNews(open).filter((i) => !ctx.told?.has(i.taskId));
  const byId = new Map(open.map((t) => [t.id, t] as const));
  const waitOf = (i: TeamNewsItem): LeadWait => ({ ...i, waitingOn: clean(workStatusOf(byId.get(i.taskId) ?? {})?.waitingOn) });
  // Where each one's work stands, beside what it asks the user: one with both is told in both places.
  const works = news.flatMap((i) => workNewsOf(i, byId.get(i.taskId)!) ?? []);
  const markStuck = (i: TeamNewsItem): TeamNewsItem => (isStuck(byId.get(i.taskId)!) ? { ...i, stuck: true } : i);
  const waiting = (i: TeamNewsItem) => waitsOnLead(byId.get(i.taskId)!, ctx.leadId);
  const stopped = (i: TeamNewsItem) => isMachineStop(byId.get(i.taskId)!);
  const asks = groupTeamAsks(ctx.asks ?? []);
  const none = { done: [] as string[], ledAdded: [] as string[], ledRemoved: [] as string[] };
  if (!prev) {
    const needs = news.filter((i) => i.state === 'needs');
    const waits = works.filter(waiting).map(waitOf);
    const machine = works.filter((i) => !waiting(i) && stopped(i)).map(waitOf);
    // A stuck task is the lead's to unblock: always listed, and said to be stuck, whatever its old words claim.
    const stuckFirst = (a: TeamNewsItem, b: TeamNewsItem) => Number(isStuck(byId.get(b.taskId)!)) - Number(isStuck(byId.get(a.taskId)!));
    const moved = works.filter((i) => !waiting(i) && !stopped(i) && ((i.reported && !byId.get(i.taskId)!.user_status?.work) || isStuck(byId.get(i.taskId)!)))
      .sort(stuckFirst).slice(0, 5).map(markStuck);
    const any = needs.length + waits.length + machine.length + moved.length + asks.length + owed.length > 0;
    return { kind: any ? 'now' : 'none', needs, waits, machine, moved, asks, led, ...none, ...owedPart, next };
  }
  const key = (names: readonly string[]) => new Set(names.map(projectKey));
  const ledBefore = prev.led;
  const ledAdded = ctx.led && ledBefore ? led.filter((p) => !key(ledBefore).has(projectKey(p))) : [];
  const ledRemoved = ctx.led && ledBefore ? ledBefore.filter((p) => !key(led).has(projectKey(p))) : [];
  // A project it just took over is told as one line ("New to you"), not task by task.
  const fresh = key(ledAdded);
  const needs: TeamNewsItem[] = [];
  const waits: LeadWait[] = [];
  const machine: LeadWait[] = [];
  const moved: TeamNewsItem[] = [];
  const workOf = new Map(works.map((i) => [i.taskId, i] as const));
  for (const told of news) {
    const before = prev.seen[told.taskId];
    if (before === seen[told.taskId]) continue;
    const [was, wasWaiting] = splitSeen(before);
    const [is, isWaiting] = splitSeen(seen[told.taskId]);
    const t = byId.get(told.taskId)!;
    // What needs the user is said first, a new task's ask included.
    if (told.state === 'needs' && askPrint(was) !== askPrint(is)) needs.push(told);
    const item = workOf.get(told.taskId);
    if (!item) continue;
    // Then what now waits on this lead: its to act on, unless the worker said so to the lead itself.
    // A wait that ended is no news by itself.
    if (isWaiting !== undefined && isWaiting !== wasWaiting) { if (!ctx.toldLead?.(item.taskId)) waits.push(waitOf(item)); }
    // Then what the machine stopped: Walnut's to resume, the lead's when Walnut cannot.
    else if (isMachineStop(t)) { if (was !== is) machine.push(waitOf(item)); }
    // Then a task newly stuck: it meant to carry on and nothing will wake it. Progress is no news,
    // and neither is a new task by itself (the Org page lists it).
    else if (was !== is && isStuck(t) && !(before === undefined && fresh.has(projectKey(t.project || 'Inbox')))) moved.push(item);
  }
  const done = completed.filter((t) => prev!.seen[t.id] !== undefined && !ctx.told?.has(t.id)).map((t) => t.title);
  // Owed asks ride every note while they are open; a new one is news by itself.
  const any = needs.length + waits.length + machine.length + moved.length + done.length + asks.length
    + ledAdded.length + ledRemoved.length + owedNew > 0;
  return { kind: any ? 'moved' : 'none', needs, waits, machine, moved, done, asks, led, ledAdded, ledRemoved, ...owedPart, next };
}

/** Most lines a section carries; the rest are counted. */
export const TEAM_NOTE_MAX = { needs: 6, waits: 8, machine: 8, asks: 6, owed: 6, moved: 8, done: 6 } as const;
const WORDS_MAX = 240;

function ago(at: number, nowMs: number): string {
  if (!Number.isFinite(at) || !at) return '';
  const mins = Math.max(0, Math.round((nowMs - at) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

const STATE_WORD: Record<TeamNewsItem['state'], string> = { needs: 'needs the user', read: 'for the user to read', working: 'working', waiting: 'waiting', done: 'done' };

/** The note's text, inside a Walnut notification the lead reads as background. */
/** How a stuck task's line names its state: its own words may still claim work that has stopped. */
const STUCK_WORDS = 'stuck: it stopped, and nothing will wake it';

export function buildTeamNoteText(
  lead: Pick<Task, 'id' | 'title'>, plan: TeamNotePlan, prevAt: string | undefined, nowMs: number,
  projectOf: (taskId: string) => string = () => '',
): string {
  const label = (i: TeamNewsItem) => {
    const project = projectOf(i.taskId);
    return `${project ? `[${project}] ` : ''}"${shortTitle(i.title, 80)}"`;
  };
  const words = (i: TeamNewsItem) => (i.words ? `: ${shortTitle(i.words, WORDS_MAX)}` : '');
  const when = (i: TeamNewsItem) => [i.stuck ? STUCK_WORDS : STATE_WORD[i.state], ago(i.at, nowMs)].filter(Boolean).join(', ');
  const section = (head: string, items: readonly TeamNewsItem[], max: number, line: (i: TeamNewsItem) => string) => {
    if (!items.length) return '';
    const shown = items.slice(0, max).map((i) => `- ${line(i)}`);
    if (items.length > max) shown.push(`- and ${items.length - max} more`);
    return `${head}\n${shown.join('\n')}\n`;
  };
  const since = ago(Date.parse(prevAt ?? ''), nowMs);
  const names = (list: readonly string[]) => list.map((p) => `"${p}"`).join(', ');
  const ledLine = (plan.led.length ? `You lead ${names(plan.led)}.` : '')
    + (plan.ledAdded.length ? ` New to you: ${names(plan.ledAdded)}.` : '')
    + (plan.ledRemoved.length ? ` No longer yours: ${names(plan.ledRemoved)}.` : '');
  const head = (plan.kind === 'now' ? 'Your teams now, from their own status:\n'
    : `Team update${since ? ` (last note ${since})` : ''}, from your teams' own status:\n`)
    + (ledLine ? `${ledLine.trim()}\n` : '');
  const waitLine = (w: LeadWait) => `${label(w)} (${ago(w.at, nowMs) || 'waiting'})${w.waitingOn ? `: ${shortTitle(w.waitingOn, WORDS_MAX)}` : ''}`
    + (w.words ? `. It said: ${shortTitle(w.words, WORDS_MAX)}` : '');
  const count = (n: number, lastAt: string) => {
    const latest = ago(Date.parse(lastAt), nowMs) || 'just now';
    return n > 1 ? `${n} messages, the latest ${latest}` : latest;
  };
  const quoted = (w: string) => `"${shortTitle(w, WORDS_MAX)}"`;
  const READ_IT = 'read it in the task (task_history)';
  const askLine = (g: TeamAskTaskLine) => {
    const parts: string[] = [];
    if (g.user) parts.push(`the user is talking with it in its own chat (${count(g.user.count, g.user.lastAt)}): ${g.user.words ? quoted(g.user.words) : READ_IT}`);
    for (const p of g.peers) {
      const said = p.gists.slice(-3).map(quoted).join(', ') + (p.gists.length > 3 ? ` and ${p.gists.length - 3} more` : '');
      parts.push(`${p.from} added (${count(p.count, p.lastAt)}): ${said || READ_IT}`);
    }
    return `${projectOf(g.taskId) ? `[${projectOf(g.taskId)}] ` : ''}"${shortTitle(g.title, 80)}": ${parts.join('; ')}`;
  };
  const askTasks = groupAsksByTask(plan.asks);
  const asksSection = askTasks.length
    ? `Asked of your teams by others:\n${askTasks.slice(-TEAM_NOTE_MAX.asks).map((g) => `- ${askLine(g)}`).join('\n')}`
      + `${askTasks.length > TEAM_NOTE_MAX.asks ? `\n- and ${askTasks.length - TEAM_NOTE_MAX.asks} more tasks, in the next note` : ''}\n`
    : '';
  const owedSection = plan.owed?.length
    ? 'Owes the user an answer (he wrote in the task\'s own chat; its own status says it has not answered yet). See that it answers him: '
      + 'task_send it to answer now, or tell him where it stands:\n'
      + plan.owed.slice(0, TEAM_NOTE_MAX.owed).map((o) => `- ${label({ taskId: o.taskId, title: o.title } as TeamNewsItem)}: `
        + o.asks.slice(-3).map((a) => `${quoted(a.text)} (${ago(Date.parse(a.at), nowMs) || 'just now'})`).join(', ')).join('\n')
      + `${plan.owed.length > TEAM_NOTE_MAX.owed ? `\n- and ${plan.owed.length - TEAM_NOTE_MAX.owed} more tasks` : ''}\n`
    : '';
  const doneLine = plan.done.length
    ? `Done: ${plan.done.slice(0, TEAM_NOTE_MAX.done).map((t) => `"${shortTitle(t, 80)}"`).join(', ')}${plan.done.length > TEAM_NOTE_MAX.done ? ` and ${plan.done.length - TEAM_NOTE_MAX.done} more` : ''}\n`
    : '';
  const body = head
    + section('Needs the user:', plan.needs, TEAM_NOTE_MAX.needs, (i) => `${label(i)}${words(i)}`)
    + section('Waiting on you:', plan.waits, TEAM_NOTE_MAX.waits, (i) => waitLine(i as LeadWait))
    + section('Stopped by the machine, not the work (Walnut resumes these once the cause clears):', plan.machine ?? [], TEAM_NOTE_MAX.machine, (i) => waitLine(i as LeadWait))
    + owedSection
    + asksSection
    + section(plan.kind === 'now' ? 'Latest:' : 'Stuck (nothing will wake it):', plan.moved, TEAM_NOTE_MAX.moved, (i) => `${label(i)} (${when(i)})${words(i)}`)
    + doneLine
    + (plan.machine?.length
      ? 'A task the machine stopped is yours to bring back, not the user\'s: once its cause clears (the host answers, the disk has room), check it (task_get) and restart it (task_restart) or send it a message if Walnut has not. Tell the user only what you cannot fix yourself (a sign-in or a payment only they can give). '
      : '')
    + ((plan.kind === 'moved' && plan.moved.length) || plan.moved.some((i) => i.stuck)
      ? 'A stuck task stopped while its status still says it carries on, so nothing brings it back by itself: check it (task_get, task_history) and restart it (task_restart) or send it what it needs. '
      : '')
    + (plan.waits.length
      ? 'The tasks under "Waiting on you" wait for you: read each (task_get) and answer or close it. The rest is background. The user sees the same on the Org page.'
      : 'Background, not a request: use it when it matters to what you do next. The user sees the same on the Org page. Detail: org_get or task_get.');
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', about: kit.sessionHandle(lead.title, undefined) || 'lead', 'about-task': lead.id, outcome: 'org-update', note: 'automated Walnut status notice' },
    body,
  });
}

// ── State and the pending note ──

const NOTES_FILE = path.join(WALNUT_HOME, 'org', 'team-notes.json');

async function readAll(): Promise<Record<string, TeamNoteState>> {
  try {
    const all = JSON.parse(await fs.readFile(NOTES_FILE, 'utf8')) as Record<string, TeamNoteState>;
    return all && typeof all === 'object' ? all : {};
  } catch {
    return {};
  }
}

function validState(s: TeamNoteState | undefined): TeamNoteState | undefined {
  return s && typeof s.at === 'string' && s.seen && typeof s.seen === 'object' ? s : undefined;
}

/** Writes one lead's state at a time, so two leads told at once never drop each other's. */
let writing: Promise<unknown> = Promise.resolve();
function writeState(leadId: string, state: TeamNoteState | ((now: TeamNoteState | undefined) => TeamNoteState | null)): Promise<void> {
  const run = writing.then(async () => {
    const { writeFileAtomic } = await import('../config-manager.js');
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const all = await readAll();
    const next = typeof state === 'function' ? state(validState(all[leadId])) : state;
    if (!next) return;
    // A lead that is gone (completed, deleted) keeps nothing here; read now, not when the note was built.
    // The store's own rows, read only: a copy of every task per note recorded (2026-12-15).
    const live = new Set((await taskStoreSnapshot()).filter((t) => t.org_role === 'lead' && t.phase !== 'COMPLETE').map((t) => t.id));
    for (const id of Object.keys(all)) if (id !== leadId && !live.has(id)) delete all[id];
    all[leadId] = next;
    await fs.mkdir(path.dirname(NOTES_FILE), { recursive: true });
    await writeFileAtomic(NOTES_FILE, JSON.stringify(all, null, 2));
  });
  writing = run.catch(() => undefined);
  return run;
}

/**
 * The task waits on this lead again after turns of its own only (own-turns.ts): the wait told under
 * one of its `times` is told under the newest, on disk, so a restart does not tell it again. One not told
 * yet stays untold. Never throws.
 */
export async function keepToldWait(leadId: string, taskId: string, times: string[]): Promise<void> {
  await writeState(leadId, (s) => {
    const [print, mark] = splitSeen(s?.seen[taskId]);
    return s && mark !== undefined && times.includes(waitTime(mark)) ? { ...s, seen: { ...s.seen, [taskId]: `${print}${LEAD_MARK}${times.at(-1)}${mark.slice(waitTime(mark).length)}` } } : null;
  }).catch((err) => log.session.debug('team note: a told wait was not kept', { leadId, taskId, error: err instanceof Error ? err.message : String(err) }));
}

function sameSeen(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

function walk(nodes: readonly OrgTaskNode[], out: OrgTaskNode[] = []): OrgTaskNode[] {
  for (const n of nodes) { out.push(n); walk(n.workers, out); }
  return out;
}

/** Notes handed out but not yet recorded: two sends racing into one lead carry one note. */
const claims = new Map<string, number>();
const CLAIM_MS = 60_000;
let gapMs = TEAM_NOTE_GAP_MS;
/** Tests: change the gap between notes (no argument restores it). */
export function _setTeamNoteGapMsForTesting(ms?: number): void {
  gapMs = ms ?? TEAM_NOTE_GAP_MS;
}

export interface PendingTeamNote {
  text: string;
  /** How many tasks in it now wait on the lead (lead-waits.ts wakes the lead for those). */
  waits: number;
  /** Those tasks' ids. */
  waitIds: string[];
  /** Team tasks in it that are newly stuck (meant to carry on, nothing will wake them): lead-waits.ts
   *  wakes the lead for those too. */
  stuckIds: string[];
  markTold(): Promise<void>;
  /** Not delivered after all: the next message may carry it. */
  release(): void;
}

/** The team tasks that owe the user an answer a while now (sessions/user-asks.ts). Never throws. */
async function owedOfTeam(open: readonly Task[], nowMs: number): Promise<TeamOwed[]> {
  try {
    const { staleOwedOf } = await import('../sessions/user-asks.js');
    const byTask = await staleOwedOf(open, nowMs);
    return open.filter((t) => byTask.has(t.id))
      .map((t) => ({ taskId: t.id, title: t.title, asks: byTask.get(t.id)!.map((a) => ({ id: a.id, at: a.at, text: a.text })) }));
  } catch {
    return [];
  }
}

/**
 * The projects a lead leads, each team task's project, and the team tasks a note reads: its
 * projects' tasks and its own workers, wherever they live (what waits on it is its to hear).
 * A program's run (types.ts isProgramRunTask: imported, or a plugin's job's) is that program's work: no note lists it, open or
 * done (2026-11-19: the idle sweep closes them in bulk, and a VP's note read "Done: ..." for
 * them). The Org page still counts it (org-tree.ts).
 */
export function teamOf(lead: Pick<Task, 'id'>, tasks: readonly Task[], seen?: Readonly<Record<string, unknown>>): {
  led: ReturnType<typeof buildOrgTree>['projects']; projectById: Map<string, string>; open: Task[]; completed: Task[];
} {
  const led = buildOrgTree(tasks).projects.filter((p) => p.lead?.id === lead.id);
  const projectById = new Map<string, string>();
  for (const p of led) for (const n of walk(p.teams)) projectById.set(n.id, p.project);
  for (const t of tasks) {
    if (t.parent_task_id === lead.id && t.phase !== 'COMPLETE' && !t.plugin_only && !projectById.has(t.id)) projectById.set(t.id, t.project ?? '');
  }
  // Done here: told about before (in `seen`, the last note's), and finished in a project this lead still leads.
  const ledKeys = new Set(led.map((p) => projectKey(p.project)));
  const completed = seen
    ? tasks.filter((t) => t.phase === 'COMPLETE' && !t.plugin_only && !isProgramRunTask(t) && seen[t.id] !== undefined && ledKeys.has(projectKey(t.project)))
    : [];
  return { led, projectById, open: tasks.filter((t) => projectById.has(t.id) && !isProgramRunTask(t)), completed };
}

/** The note the next message into this lead's session carries, or null. Never throws. */
export async function pendingTeamNote(lead: Task, sessionId: string, nowMs = Date.now()): Promise<PendingTeamNote | null> {
  const claimedAt = claims.get(lead.id);
  if (claimedAt && nowMs - claimedAt < CLAIM_MS) return null;
  claims.set(lead.id, nowMs);
  let handedOut = false;
  try {
    // The store's own rows, read only: every send into a lead copied the whole board here (2026-12-15).
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const tasks = await taskStoreSnapshot();
    const prev = validState((await readAll())[lead.id]);
    const { led, projectById, open, completed } = teamOf(lead, tasks, prev?.seen);
    const { pendingTeamAsks, clearTeamAsks, answeredUserAsks } = await import('./team-asks.js');
    const pending = await pendingTeamAsks(lead.id);
    // What the user said in a task's own chat that the task already answered is no ask of the team.
    const answered = answeredUserAsks(tasks, pending);
    if (answered.length) await clearTeamAsks(lead.id, answered.map((a) => ({ id: a.id, count: a.count ?? 1 }))).catch(() => undefined);
    const gone = new Set(answered.map((a) => a.id));
    const asks = pending.filter((a) => !gone.has(a.id));
    const now = new Date(nowMs).toISOString();
    const { workerToldLead } = await import('./lead-traffic.js');
    // What its notices already tell (riding this message or told since the last note) is not said again.
    const { noticeKeysSince } = await import('../sessions/status-riding.js');
    const told = noticeKeysSince(sessionId, Date.parse(prev?.at ?? '') || 0);
    const owed = await owedOfTeam(open, nowMs);
    const plan = planTeamNote(prev, open, completed, now, {
      leadId: lead.id, led: led.map((p) => p.project || 'Inbox'), asks, toldLead: (id) => workerToldLead(id, lead.id), told, owed, toldSameWait,
    });
    // Held: the next message after the gap carries it, with whatever moved meanwhile. Nothing is
    // recorded, so the next plan still starts from what the lead was last told.
    if (plan.kind !== 'none' && !noteDue(plan, prev?.at, nowMs, gapMs)) return null;
    if (plan.kind === 'none') {
      // Nothing to say. A first look, or a team that changed only in ways that are no news (a task
      // left, words went away), is still recorded, so the next note starts from here.
      if (!prev || !sameSeen(prev.seen, plan.next.seen) || (prev.led ?? []).join('\n') !== (plan.next.led ?? []).join('\n')) {
        // A first look told nothing, so it starts no hour (noteDue reads '' as never told).
        await writeState(lead.id, { ...plan.next, at: prev ? prev.at : '' });
      }
      return null;
    }
    // One project needs no name on every line.
    const named = led.length > 1;
    handedOut = true;
    return {
      text: buildTeamNoteText(lead, plan, prev?.at, nowMs, (id) => (named ? projectById.get(id) || 'Inbox' : '')),
      waits: plan.waits.length,
      waitIds: plan.waits.map((w) => w.taskId),
      // A first note tells every stuck task where things stand; a later one only those newly stuck.
      stuckIds: plan.kind === 'now' ? open.filter((t) => isStuck(t)).map((t) => t.id)
        : plan.moved.map((m) => m.taskId).filter((id) => open.some((t) => t.id === id && isStuck(t))),
      markTold: async () => {
        await writeState(lead.id, plan.next).catch((err) => log.session.warn('team note: state not recorded', {
          sessionId, taskId: lead.id, error: err instanceof Error ? err.message : String(err),
        }));
        // Only the asks the note showed; the earlier ones ride the next note.
        if (plan.asks.length) await clearTeamAsks(lead.id, shownAskTasks(plan.asks).flatMap((g) => g.rows)).catch(() => undefined);
        claims.delete(lead.id);
        log.session.info('team note queued', {
          sessionId, taskId: lead.id, kind: plan.kind,
          needs: plan.needs.length, waits: plan.waits.length, asks: plan.asks.length, moved: plan.moved.length,
          done: plan.done.length, ledAdded: plan.ledAdded.length, ledRemoved: plan.ledRemoved.length,
        });
      },
      release: () => { claims.delete(lead.id); },
    };
  } catch (err) {
    log.session.warn('team note skipped', { sessionId, taskId: lead.id, error: err instanceof Error ? err.message : String(err) });
    return null;
  } finally {
    if (!handedOut) claims.delete(lead.id);
  }
}

/**
 * Where a lead's teams stand now, in full, told after a compaction (sessions/open-items.ts):
 * a summary drops what earlier notes said, and a lead asked about its projects must still know.
 * Changes nothing: the next note still tells only what moved since the last one. '' when there
 * is nothing to say. Never throws.
 */
export async function teamSnapshotText(lead: Task, nowMs = Date.now()): Promise<string> {
  try {
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const tasks = await taskStoreSnapshot();
    const { led, projectById, open } = teamOf(lead, tasks);
    const { pendingTeamAsks, answeredUserAsks } = await import('./team-asks.js');
    const pending = await pendingTeamAsks(lead.id);
    const gone = new Set(answeredUserAsks(tasks, pending).map((a) => a.id));
    const plan = planTeamNote(undefined, open, [], new Date(nowMs).toISOString(), {
      leadId: lead.id, led: led.map((p) => p.project || 'Inbox'), asks: pending.filter((a) => !gone.has(a.id)),
      owed: await owedOfTeam(open, nowMs),
    });
    if (!plan.led.length && plan.kind === 'none') return '';
    const named = led.length > 1;
    return buildTeamNoteText(lead, { ...plan, kind: 'now' }, undefined, nowMs, (id) => (named ? projectById.get(id) || 'Inbox' : ''));
  } catch {
    return '';
  }
}

/** Tests: forget the claims (a crashed send's claim expires by itself in production). */
export function _resetTeamNoteClaimsForTesting(): void {
  claims.clear();
}

