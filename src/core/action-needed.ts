/**
 * Action needed: every open thing a task asks of the user, one list per task. An ask does not have
 * to block the session: it shows on the task's panel, where the user can approve or decide directly,
 * and each ask can be snoozed by itself.
 *
 * A task's own state (Working, Waiting, ...) stays what it is; its open asks ride beside it as
 * `user_status.actions`: an approval its session asked for, a prompt its session waits on, a
 * decision letter it sent, a Board choice about it, or its own report's ask. Each is answered where
 * it lives (the approval's answer, the session's permission answer, the letter's answer, the Board
 * choice, a message to its session), and each can be snoozed on its own (`Task.action_snoozes`)
 * without snoozing the task.
 *
 * The state rule (applyActions): a task with an open action that is not snoozed reads Needs you,
 * with `working` set when its turn still runs, so every surface counts it once and its row still
 * says Working. When every action that made it Needs you is snoozed, it reads Waiting / snoozed
 * until the earliest one comes back, the same shape a task's own snooze has (snooze.ts), so every
 * reminder path that honours `snoozed` honours this too.
 * The one exception: the task's own question and Board choice while a turn runs that is no answer of his ride along and leave the
 * state Working (asks-through-turn.ts), so they stay where he reads them and the task counts as at work.
 *
 * ACTION_KIND_OF_SOURCE maps every place a Needs you can come from (UserStatus.source) to its kind,
 * or null with why it is no answerable item; tests/core/action-needed-ratchet.test.ts fails when a
 * new source, a new kind or a surface that answers them is not wired in.
 *
 * Pure and browser-safe: the server derives it (user-status-sync.ts) and the web imports the types.
 */
import type { StatusDecision } from './ask-decision.js';
import type { AskForm, AskOption, StatusReport, UserStatus } from './user-status.js';

/** In the order a row draws them: what blocks a session first. */
export type ActionKind = 'question' | 'permission' | 'approval' | 'letter' | 'choice' | 'ask';
export const ACTION_KINDS: readonly ActionKind[] = ['question', 'permission', 'approval', 'letter', 'choice', 'ask'];

/** The word that leads an item on every surface. */
export const ACTION_KIND_LABELS: Record<ActionKind, string> = {
  question: 'Question', permission: 'Permission', approval: 'Approval', letter: 'Letter', choice: 'Choice', ask: 'Ask',
};

/** Where a Needs you lives (UserStatus.source) and the action kind it is, or null and why not. */
export const ACTION_KIND_OF_SOURCE: Record<NonNullable<UserStatus['source']>, ActionKind | 'prompt' | null> = {
  // A session's live prompt: AskUserQuestion is a question, any other tool a permission (promptKind).
  prompt: 'prompt',
  letter: 'letter',
  choice: 'choice',
  session: 'ask',
  approval: 'approval',
  // A failure is no ask with an answer: its row offers Retry or Open (the session's error banner).
  error: null,
  // Main's or a lead's Threads: answered in the thread itself (Org page), never on a task row.
  thread: null,
};

export interface ActionItem {
  kind: ActionKind;
  /** Its own id where it lives: `apr-...`, a prompt's request id, `lt-...`, a Board choice id, an ask id. */
  id: string;
  /** One line, the thing asked. */
  summary: string;
  /** A line or two of why, under it (a letter's preview, an ask's more, an approval's summary). */
  detail?: string;
  /** When it was asked (ISO). */
  at?: string;
  /** The session that asks (a prompt, an ask) or that asked (an approval). */
  sessionId?: string;
  /** The session waits on it and does nothing until it is answered (a live prompt). */
  blocking?: true;
  /** One-click answers: a letter's actions, a one-question prompt's options, an ask's options. */
  options?: AskOption[];
  /** A question prompt that takes several picks. */
  multi?: true;
  /** A one-question prompt: its question word for word, the key its answer is sent under. */
  question?: string;
  /** An ask from its report in its one-click shape. */
  form?: AskForm;
  /** A Board choice: the Board (its owner task) it is on. */
  board?: string;
  /** Snoozed by the user until this time (ISO); absent when it is not. */
  snoozedUntil?: string;
  /** A thing a close left for him (sessions/hold-box.ts), the question of its report too: the id his words in its box name, so they speak to it alone. */
  hold?: string;
  /** The question of the task's report: when it began to be asked without a break (StatusReport.ask_since). Later than it was: asked anew, in the same words too. */
  since?: string;
  /** The question of the task's report, or one a close left: its decision id, while `id` is made of its words (no card holds its place yet), so the card that asks it is known as the same one. */
  decision?: string;
  /** A close left it for him (the letter or the Board choice it is included): what the task asks beside its own question (wholeAskOf). */
  left?: true;
  /** What else a close left for him while this question waits: read here, answered once the question is over (withLeftToo). Its `detail` ends with them too. */
  also?: string[];
  /** An ask whose place is a thread of the task (experiment ask_threads, org/ask-threads.ts): that thread's id, so a row draws its card. */
  threadId?: string;
}

/** One snooze of one item (Task.action_snoozes). */
export interface ActionSnooze { id: string; until: string; at: string; by?: string }
/** How many a task keeps: a snooze of an item that is gone is dropped at the next write. */
export const ACTION_SNOOZES_MAX = 40;

export function promptKind(toolName: string | null | undefined): 'question' | 'permission' {
  return toolName === 'AskUserQuestion' ? 'question' : 'permission';
}

/** The status source an item answers as. */
export function sourceOfKind(kind: ActionKind): NonNullable<UserStatus['source']> {
  return kind === 'question' || kind === 'permission' ? 'prompt' : kind === 'ask' ? 'session' : kind;
}

/** The snooze in effect on an item now (its until, ISO), or undefined. */
export function snoozeOfItem(snoozes: readonly ActionSnooze[] | null | undefined, id: string, nowMs = Date.now()): string | undefined {
  const s = (snoozes ?? []).find((x) => x.id === id);
  if (!s) return undefined;
  const at = Date.parse(s.until);
  return Number.isFinite(at) && at > nowMs ? s.until : undefined;
}

/** The items with their snoozes marked, in draw order. Pure. */
export function markSnoozes(items: readonly ActionItem[], snoozes: readonly ActionSnooze[] | null | undefined, nowMs = Date.now()): ActionItem[] {
  const order = (k: ActionKind) => ACTION_KINDS.indexOf(k);
  return items
    .map((it) => { const until = snoozeOfItem(snoozes, it.id, nowMs); const { snoozedUntil: _old, ...rest } = it; return until ? { ...rest, snoozedUntil: until } : rest; })
    .sort((a, b) => order(a.kind) - order(b.kind) || (a.at ?? '').localeCompare(b.at ?? ''));
}

/** The snooze list after one write: `until` null takes it off; expired and unknown ones are dropped. */
export function writeSnooze(
  prev: readonly ActionSnooze[] | null | undefined, id: string, until: string | null, nowMs = Date.now(), by?: string,
): ActionSnooze[] {
  const kept = (prev ?? []).filter((s) => s.id !== id && Date.parse(s.until) > nowMs);
  if (until) kept.push({ id, until, at: new Date(nowMs).toISOString(), ...(by ? { by } : {}) });
  return kept.slice(-ACTION_SNOOZES_MAX);
}

/**
 * What a write of `report` changes of the task's snoozes: one he set on the question while its item went by its words
 * (ownItemOf: the report that asks it was from before the phase's last move) goes by the question's id from this report on,
 * as its item does, or a question he put aside comes back by itself. Nothing for another question or other words. Pure.
 */
export function askSnoozeCarried(cur: { status_report?: StatusReport; action_snoozes?: ActionSnooze[] }, report: StatusReport): { action_snoozes?: ActionSnooze[] } {
  const was = cur.status_report, id = report.ask_id, by = report.ask ? wordsItemId(report.ask) : '';
  if (!id || report.state !== 'needs' || was?.ask_id !== id || was.ask !== report.ask || !cur.action_snoozes?.some((s) => s.id === by)) return {};
  return { action_snoozes: cur.action_snoozes.filter((s) => s.id !== id).map((s) => (s.id === by ? { ...s, id } : s)) };
}

/** The ask a status shows as its own item (a report's ask or a Board choice it already reads). */
export function ownItemOf(s: UserStatus, sessionId?: string): ActionItem | null {
  if (s.state !== 'needs' || !s.ask) return null;
  if (s.source === 'session') {
    const id = s.decision?.id ?? wordsItemId(s.ask);
    return strip<ActionItem>({ kind: 'ask', id, summary: s.askForm?.summary ?? s.ask, ...(detailOf(s.askForm?.more, s.askForm?.summary ?? s.ask, WHOLE)), sessionId: s.askSessionId ?? sessionId, ...(s.askForm ? { form: s.askForm, options: s.askForm.options } : {}), at: s.checkedAt });
  }
  if (s.source === 'choice' && s.choice) return { kind: 'choice', id: s.choice.id, summary: s.ask, board: s.choice.board };
  return null;
}

/**
 * An item's detail: its words on one line, cut at `max` (240, a letter's preview or an approval's
 * summary, whose whole text opens where it lives), and none when they only repeat its summary.
 * An ask keeps its whole why (WHOLE: askFormFrom already cut it at ASK_MORE_MAX, at a word): its
 * card cuts it to two lines and Show more opens it whole there (actions/AskCard.tsx); a cut here
 * ended a long why mid-word with no way to read the rest.
 */
const WHOLE = Number.POSITIVE_INFINITY;
export function detailOf(words: string | null | undefined, summary: string, max = 240): { detail?: string } {
  const d = (words ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const same = (x: string) => x.replace(/[\s.。!！?？]+$/g, '').trim();
  return d && same(d) !== same(summary.replace(/\s+/g, ' ')) ? { detail: d } : {};
}

/** What a thing a close left for him begins with, read by itself. */
export const LEFT_FOR_YOU = 'Left for you when this task was closed: ';
const LEFT_TOO = 'Also left for you when this task was closed: ';
/** What else a close left for him, as one line. Pure. */
export const leftTooLine = (also: readonly string[]): string => `${LEFT_TOO}${also.join('; ')}`;
/**
 * `words` (an item's detail, or what a card says for it) without the line of what else was left, which ends them (withLeftToo):
 * for a place that draws that line itself, while the question waits. A card he answered keeps the words it had, and each of those
 * things is an ask of its own by then, so the line is known by how it begins and not by a list the card has no more. Pure.
 */
export const withoutLeftToo = (words: string | undefined): string | undefined => {
  const at = words?.search(new RegExp(`(?:^|\\n)${LEFT_TOO}`)) ?? -1;
  return at < 0 ? words : words!.slice(0, at).trim() || undefined;
};
/**
 * A status whose own question waits, with what else a close left for him to read beside it, and no box for those: his words from
 * a box that names nothing (the phone, an older page) are a line in the chat, which ends none of them (sessions/hold-items.ts). Pure.
 */
export function withLeftToo(s: UserStatus, also: readonly string[]): UserStatus {
  if (!also.length || !s.actions?.some((i) => i.kind === 'ask' && !i.left)) return s;
  return { ...s, actions: s.actions.map((i) => (i.kind === 'ask' && !i.left ? { ...i, also: [...also], detail: [i.detail, leftTooLine(also)].filter(Boolean).join('\n\n') } : i)) };
}

/** What a status asks him beside its `ask`: the open things a close left for him. Pure. */
export function leftBeside(s: Pick<UserStatus, 'ask' | 'actions'> | null | undefined): string[] {
  let said = !!s?.ask?.startsWith(LEFT_FOR_YOU);
  const out = openActions(s).flatMap((i) => [...(i.left && i.summary !== s?.ask ? [i.summary] : []), ...(i.also ?? [])]).map((words) => {
    if (!words.startsWith(LEFT_FOR_YOU)) return words;
    // Where they come from is said once for the list.
    const plain = said ? words.slice(LEFT_FOR_YOU.length) : words;
    said = true;
    return plain;
  });
  return [...new Set(out)];
}
/** `s` with how many more questions wait on him for the task than the one its `ask` says (UserStatus.more): each its report asks beside its own on no card, and `cards`, the ones its cards ask him. What a close left is said in its words instead (leftBeside), one a card
 *  asks too (`onCards`, their ids) included. Pure. */
export function withMore(s: UserStatus, asked = 0, onCards?: ReadonlySet<string>): UserStatus {
  if (s.state !== 'needs') return s;
  const cards = Math.max(0, asked - openActions(s).filter((i) => i.kind === 'ask' && i.left && !!onCards?.has(i.decision ?? i.id)).length);
  const beside = openActions(s).filter((i) => i.kind === 'ask' && i.hold && !i.left && i.id !== s.decision?.id && i.summary !== s.ask).length;
  const more = beside + (s.source === 'thread' ? Math.max(0, cards - 1) : cards);
  return more ? { ...s, more } : s;
}
/** That number as every line says it after the question: " · 1 more", or nothing. Pure. */
export const moreWords = (s: Pick<UserStatus, 'more'> | null | undefined): string => (s?.more ? ` \u00b7 ${s.more} more` : '');

/** `words` of a status, then how many more wait. `max`: the length its reader cuts at, so the words give that number its room. Pure. */
export function saysMore(words: string, s: Pick<UserStatus, 'more'> | null | undefined, max = Number.POSITIVE_INFINITY): string {
  const more = moreWords(s), chars = more ? Array.from(words.replace(/\s+/g, ' ').trim()) : [];
  return chars.length + more.length > max ? `${chars.slice(0, max - more.length - 1).join('')}\u2026${more}` : words + more;
}

/** As many of them as the status of a task above carries, each at most as long as an ask of the hold; the rest is a number. */
export const LEFT_BELOW_MAX = 8;
const LEFT_BELOW_WORDS = 300;
/** leftBeside for the status of a task above, which every task up the tree stores again. Pure. */
export function leftBelow(s: Pick<UserStatus, 'ask' | 'actions' | 'more'>): string[] {
  const all = leftBeside(s).map((t) => { const chars = Array.from(t); return chars.length > LEFT_BELOW_WORDS ? `${chars.slice(0, LEFT_BELOW_WORDS - 1).join('')}\u2026` : t; });
  const kept = all.slice(0, LEFT_BELOW_MAX), more = all.length - kept.length + (s.more ?? 0);
  return more ? [...kept, `and ${more} more`] : kept;
}
/** All a status asks him, for whoever says it in words: its `ask`, then what a close left for him beside it, then how many more wait (saysMore). Its `ask` alone is one of them, the one shown first. Pure. */
export const wholeAskOf = (s: Pick<UserStatus, 'ask' | 'actions' | 'more'> | null | undefined, max?: number): string =>
  saysMore([s?.ask ?? '', ...leftBeside(s)].filter((x) => x.trim()).join('; '), s, max);

/** The id of the item of an ask its status has no decision for: a question that stands from an older report, on its card too. Pure. */
export const wordsItemId = (ask: string): string => `ask:${hashWords(ask)}`;

/** A short stable id for words (FNV-1a), for an ask that has no decision id. */
export function hashWords(words: string): string {
  let h = 0x811c9dc5;
  for (const ch of words.replace(/\s+/g, ' ').trim()) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/**
 * The status a task reads with its actions (see the header). `items` are the live facts (an
 * approval, a prompt, a letter) without the status's own ask, which this adds from the status.
 * `orgNode`: Main and a lead keep their own rule (their asks are in chat and Threads), so their
 * status carries the items but never changes for them. `heldId`: the id of the question a refused close asks alone (`heldAsk`), the
 * one it went by before, so what he put aside or typed there stays his. `decisionOf`: the decision of an item asked beside the status's own,
 * which comes with its choices once that item is the one asked. Pure.
 */
export function applyActions(
  s: UserStatus, items: readonly ActionItem[], snoozes: readonly ActionSnooze[] | null | undefined,
  opts: { orgNode?: boolean; held?: boolean; heldId?: string; sessionId?: string; nowMs?: number; decisionOf?: (id: string) => StatusDecision | null } = {},
): UserStatus {
  const nowMs = opts.nowMs ?? Date.now();
  if (s.state === 'done') return s;
  const it = ownItemOf(s, opts.sessionId), own = it && s.heldAsk && opts.heldId ? { ...it, id: opts.heldId } : it;
  // The prompt a status already names is the live item itself (`items` carries it).
  const all = markSnoozes(own && !items.some((i) => i.id === own.id) ? [own, ...items] : items, snoozes, nowMs);
  if (!all.length) return s;
  const out: UserStatus = { ...s, actions: all };
  // The items ride along and the state is as derived for: an org node (its asks are in its chat and
  // Threads), a task snoozed by its start date (snooze.ts), one held by its team's stop (`held`),
  // and an ask another task asks the same or a lead answered (same-ask.ts: one decision shows once), but for another
  // question the task asks beside it on no card (`hold`, org/ask-beside-ask.ts): that one is his still.
  const elsewhere = !!(s.sameAsk || s.answeredFor);
  const open = all.filter((i) => !i.snoozedUntil && (!elsewhere || (i.kind === 'ask' && !!i.hold)));
  if (opts.orgNode || opts.held || s.snoozed || (elsewhere && !open.length)) return out;
  const ownSource = s.state === 'needs' && s.source ? s.source : undefined;
  const ownIsItem = !!ownSource && ACTION_KIND_OF_SOURCE[ownSource] !== null;
  // A failure or a person's own mark speaks first; so does an ask whose item Walnut does not hold.
  if (s.state === 'needs' && (!ownIsItem || !all.some((i) => sourceOfKind(i.kind) === ownSource))) return out;
  if (open.length) {
    // The question it shows, put aside by him, gives way to another it asks beside it (what a close left: user-status-sync.ts askedToo).
    const aside = own?.kind === 'ask' && all.some((i) => i.id === own.id && !!i.snoozedUntil);
    if (s.state === 'needs' && !aside && open.some((i) => sourceOfKind(i.kind) === ownSource)) return out;
    // An approval is listed with its own buttons everywhere (the corner, the approvals line), so a
    // status that reads `approval` asks nothing else: another open item names the status first.
    const first = open.find((i) => i.kind !== 'approval') ?? open[0];
    const { kind: _k, waitingOn: _w, until: _u, toRead: _t, carriesOn: _c, choice: _ch, askForm: _f, decision: _d, ...rest } = out;
    // Its own item keeps the form and the decision it had; one asked beside it brings its own.
    const mine = first.id === own?.id, form = mine ? s.askForm : first.form, decision = mine ? s.askForm && s.decision : opts.decisionOf?.(first.id);
    return strip<UserStatus>({
      ...rest, state: 'needs', source: sourceOfKind(first.kind), ask: first.summary, category: 'decide',
      ...(first.kind === 'choice' && first.board ? { choice: { board: first.board, id: first.id } } : {}),
      ...(first.kind === 'ask' ? { ...(form ? { askForm: form } : {}), ...(decision ? { decision } : {}) } : {}),
      ...(s.state === 'working' ? { working: true as const } : {}),
    });
  }
  // Every item is snoozed: a status that asked the user through one of them sleeps until the first
  // comes back; a status that asked nothing of the user (working, waiting on others) is as it is.
  if (s.state !== 'needs') return out;
  const until = all.map((i) => i.snoozedUntil!).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return strip<UserStatus>({
    state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${until}`, until,
    now: s.now, next: s.next, at: s.at, reportAt: s.reportAt, line: s.line, stale: s.stale, due: s.due, threads: s.threads,
    ...(s.reportBy ? { reportBy: s.reportBy } : {}), ...(s.reportSessionId ? { reportSessionId: s.reportSessionId } : {}),
    ...(s.askBy ? { askBy: s.askBy, ...(s.askSessionId ? { askSessionId: s.askSessionId } : {}) } : {}),
    snoozed: { until, ...(s.ask ? { ask: s.ask } : {}) }, actions: all,
  });
}

/** The item a status's own needs line names (its source's item), when Walnut holds one. */
export function ownLineIsItem(s: Pick<UserStatus, 'state' | 'source' | 'actions'> | null | undefined): boolean {
  if (!s || s.state !== 'needs' || !s.source || ACTION_KIND_OF_SOURCE[s.source] === null) return false;
  return (s.actions ?? []).some((i) => sourceOfKind(i.kind) === s.source);
}

/** When a snooze of this one item ran out (ms), or NaN: a re-check counts from then (snooze.ts snoozeEndedMs). */
export function itemSnoozeEndedMs(snoozes: readonly ActionSnooze[] | null | undefined, id: string, nowMs = Date.now()): number {
  const at = Date.parse((snoozes ?? []).find((x) => x.id === id)?.until ?? '');
  return Number.isFinite(at) && at <= nowMs ? at : NaN;
}

/** The open (not snoozed) items of a status. */
export function openActions(s: Pick<UserStatus, 'actions'> | null | undefined): ActionItem[] {
  return (s?.actions ?? []).filter((i) => !i.snoozedUntil);
}

function strip<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}
