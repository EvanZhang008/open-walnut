/**
 * What is left of a parent's subtasks, for its subtask notices (2026-10-28, from the
 * multi-agent tracking research, point 1: "how many are left, and wake me once when all
 * are in").
 *
 *  1. Every `completed` notice says how many of the parent's subtasks are still open and
 *     names them with their status (`remainingLine`), so the parent never counts by hand
 *     (2026-09-30: a parent lost a subtask that way).
 *  2. A parent whose turn is over is woken ONCE, when its team settles, not per completion:
 *     a completion while another subtask is still Working is HELD (`holdNotices`), and goes
 *     out with the edge that leaves no subtask working (the last completion, an error, a
 *     stop, a park), or rides the parent's next turn when something else starts one
 *     (subtask-notices.ts). Settled means not Working: a subtask waiting on the user, a
 *     clock or its lead has nothing more to send on its own, and a standing routine (parked
 *     on a trigger for good) must never keep its leader from hearing the rest.
 *
 * Errors, replies and the request fallback keep their own rules (subtask-notices.ts header).
 * A stop past the limit of subtask-notices.ts (STOPS_MAX) is held here too, until its window opens.
 * Held notices are kept on disk (WALNUT_HOME/subtask-notices-held.json), so a restart
 * delivers them instead of losing them.
 */
import path from 'node:path';
import fsp from 'node:fs/promises';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { fallbackUserState, stateWord, storedUserState, wholeAskOf, workStatusOf, type UserStatus } from '../user-status.js';
import type { Task } from '../types.js';

/** One open subtask as a notice names it. */
export interface OpenSibling {
  id: string;
  title: string;
  state: 'needs' | 'read' | 'working' | 'waiting';
  /** The status's words: what the user must do, on what it waits. */
  why?: string;
  /** Its start date is still to come. */
  snoozed?: boolean;
  /** Its work goes on beside a question to the user it asked earlier (turn-said.ts): not settled. */
  atWork?: boolean;
}

/** Names shown in one notice; the rest are counted. */
const NAMES_MAX = 8;
const WHY_MAX = 90;

function isOpen(t: Pick<Task, 'phase' | 'status'>): boolean {
  return t.phase !== 'COMPLETE' && t.status !== 'done';
}

function stateOf(t: Task): OpenSibling['state'] {
  const s: UserStatus | undefined = t.user_status;
  const state = s?.state ?? fallbackUserState(t.phase, t.status);
  const read = storedUserState({ state, ...(s ? { toRead: s.toRead, snoozed: s.snoozed } : {}) });
  return read === 'done' ? 'waiting' : read;
}

function whyOf(t: Task, state: OpenSibling['state']): string | undefined {
  const s = t.user_status;
  if (!s || s.state !== state) return undefined;
  const raw = state === 'needs' ? wholeAskOf(s, WHY_MAX) : state === 'waiting' || state === 'read' ? s.waitingOn : undefined;
  const text = raw?.replace(/\s+/g, ' ').trim().replace(/[.;:]+$/, '');
  if (!text) return undefined;
  const chars = Array.from(text);
  return chars.length > WHY_MAX ? `${chars.slice(0, WHY_MAX - 1).join('')}…` : text;
}

/**
 * The parent's direct subtasks that are still open, leaving out `exclude` (the batch's own).
 * Null when they could not be read: the notices then go as they did before (no count, no hold).
 */
export async function openSiblings(parentTaskId: string, exclude: ReadonlySet<string> = new Set()): Promise<OpenSibling[] | null> {
  let children: Task[];
  try {
    const { getChildTasks } = await import('../task-manager.js');
    const read = await getChildTasks(parentTaskId);
    if (!Array.isArray(read)) return null;
    children = read;
  } catch {
    return null;
  }
  return children
    .filter((t) => isOpen(t) && !exclude.has(t.id))
    .map((t) => {
      const state = stateOf(t);
      const why = whyOf(t, state);
      return { id: t.id, title: t.title || 'untitled', state, ...(why ? { why } : {}), ...(t.user_status?.snoozed ? { snoozed: true } : {}), ...(state !== 'working' && workStatusOf(t)?.state === 'working' ? { atWork: true } : {}) };
    });
}

const ORDER: Record<OpenSibling['state'], number> = { needs: 0, read: 1, working: 2, waiting: 3 };

/**
 * "Still open: 2 of your subtasks: "Bench Mac" (id, Working), "Bench iOS" (id, Needs you: approve the
 * TestFlight build)." or the line saying this was the last one.
 */
export function remainingLine(open: readonly OpenSibling[] | null, told?: ReadonlyMap<string, string>): string | undefined {
  if (!open) return undefined;
  if (open.length === 0) return 'None of your subtasks is still open: this was the last one.';
  const sorted = [...open].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const count = open.length === 1 ? '1 of your subtasks' : `${open.length} of your subtasks`;
  const names = (list: readonly OpenSibling[]) => {
    const shown = list.slice(0, NAMES_MAX).map((s) => `"${s.title}" (${s.id}, ${stateWord(s.state, s.snoozed)}${s.why ? `: ${s.why}` : ''})`);
    const more = list.length - shown.length;
    return `${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
  };
  // `told`: where the team stood at the parent's last line (id → siblingFingerprint). Only a subtask
  // new or changed since is named (2026-11-12, the org reflection: every completion a VP read named
  // the same eight of 42).
  if (told && told.size > 0) {
    const changed = sorted.filter((s) => told.get(s.id) !== siblingFingerprint(s));
    if (changed.length === 0) return `Still open: ${count}, none changed since your last notice.`;
    return `Still open: ${count}; changed since your last notice: ${names(changed)}.`;
  }
  return `Still open: ${count}: ${names(sorted)}.`;
}

/** What a "Still open" line says about one subtask: a change in it is news to the parent. */
export function siblingFingerprint(s: OpenSibling): string {
  return `${s.state}|${s.snoozed ? 1 : 0}|${s.why ?? ''}`;
}

/** No subtask left Working: the team has settled for now. */
export function teamSettled(open: readonly OpenSibling[] | null): boolean {
  return !open || !open.some((s) => s.state === 'working' || s.atWork);
}

// ── Held notices ──

const FILE = () => path.join(WALNUT_HOME, 'subtask-notices-held.json');
/** A held notice older than this goes out at the next sweep whatever the team does. */
export const HOLD_MAX_MS = 24 * 60 * 60_000;
/** An idle parent session held this long is woken with what it holds: the daemon reaps an idle
 *  session after 2 h (SESSION_IDLE_KILL_MS), and a reaped one would never hear them. */
export const RELEASE_BEFORE_REAP_MS = 100 * 60_000;

export interface HeldEntry<N> { notices: N[]; since: string }
type HeldFile<N> = Record<string, HeldEntry<N>>;

let cache: HeldFile<unknown> | null = null;
let loading: Promise<HeldFile<unknown>> | null = null;
let writing: Promise<void> = Promise.resolve();

/** One read, shared by every caller that arrives before it lands (a boot resume racing a flush). */
async function load(): Promise<HeldFile<unknown>> {
  if (cache) return cache;
  loading ??= (async () => {
    let read: HeldFile<unknown> = {};
    try {
      const parsed = JSON.parse(await fsp.readFile(FILE(), 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) read = parsed as HeldFile<unknown>;
    } catch { /* none yet */ }
    cache ??= read;
    loading = null;
    return cache;
  })();
  return loading;
}

/** Written behind the in-memory copy, never awaited by a notice: a slow disk never holds one up. */
function save(): Promise<void> {
  const snapshot = JSON.stringify(cache ?? {});
  writing = writing.then(async () => {
    const { writeJsonFile } = await import('../../utils/fs.js');
    await writeJsonFile(FILE(), JSON.parse(snapshot));
  }).catch((err) => {
    log.session.warn('held subtask notices: write failed', { error: err instanceof Error ? err.message : String(err) });
  });
  return writing;
}

/** Keep notices for a parent until its team settles. */
export async function holdNotices<N>(parentTaskId: string, notices: readonly N[], now = Date.now()): Promise<void> {
  const file = await load();
  const prev = file[parentTaskId] as HeldEntry<N> | undefined;
  file[parentTaskId] = { notices: [...(prev?.notices ?? []), ...notices], since: prev?.since ?? new Date(now).toISOString() };
  void save();
}

/** Take (and forget) what is held for a parent, or only the notices `which` names. */
export async function takeHeld<N>(parentTaskId: string, which: (n: N) => boolean = () => true): Promise<N[]> {
  const file = await load();
  const entry = file[parentTaskId] as HeldEntry<N> | undefined;
  const taken = entry?.notices.filter(which) ?? [];
  if (!entry || taken.length === 0) return [];
  const left = entry.notices.filter((n) => !taken.includes(n));
  if (left.length > 0) file[parentTaskId] = { ...entry, notices: left };
  else delete file[parentTaskId];
  void save();
  return taken;
}

/** What is held for a parent, left where it is. */
export async function heldNotices<N>(parentTaskId: string): Promise<readonly N[]> {
  return ((await load())[parentTaskId] as HeldEntry<N> | undefined)?.notices ?? [];
}

/** Drop what is held for a parent (it completed: a closed leader hears nothing). */
export async function dropHeld(parentTaskId: string): Promise<number> {
  const file = await load();
  const n = (file[parentTaskId] as HeldEntry<unknown> | undefined)?.notices.length ?? 0;
  if (!n) return 0;
  delete file[parentTaskId];
  void save();
  return n;
}

/** Drop what was queued HOLD_MAX_MS ago or earlier; what stays is as old as its own oldest. Returns how many went. */
export async function dropHeldOld(parentTaskId: string, now = Date.now()): Promise<number> {
  const file = await load();
  const held = (file[parentTaskId] as HeldEntry<{ queuedAt?: number }> | undefined)?.notices ?? [];
  const left = held.filter((n) => n.queuedAt !== undefined && now - n.queuedAt < HOLD_MAX_MS);
  if (!left.length) return dropHeld(parentTaskId);
  file[parentTaskId] = { notices: left, since: new Date(Math.min(...left.map((n) => n.queuedAt!))).toISOString() };
  void save();
  return held.length - left.length;
}

export async function heldParents(): Promise<{ parentTaskId: string; since: string; count: number }[]> {
  const file = await load();
  return Object.entries(file).map(([parentTaskId, e]) => ({ parentTaskId, since: e.since, count: e.notices.length }));
}

export async function hasHeld(parentTaskId: string): Promise<boolean> {
  return !!(await load())[parentTaskId];
}

/** Test seam. */
export async function resetHeld(): Promise<void> {
  await writing;
  cache = {};
  loading = null;
  await fsp.rm(FILE(), { force: true }).catch(() => {});
}
