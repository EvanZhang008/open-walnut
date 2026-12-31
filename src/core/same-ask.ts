/**
 * One decision, asked once. Without this, a lead and its subtask can both sit in Needs you with the
 * same question, and someone has to merge them by hand, though one answer settles both.
 *
 * When two tasks of one team ask the user the same decision, the user sees it once. A task and a task
 * above or below it: from the task closest to the work (the deepest). Two tasks side by side under
 * one lead or VP (siblings, cousins, which can ask the same decision with opposite picks): from the
 * one that asked first. Two halves:
 *  - the shown status (user-status-sync.ts statusOf): an ancestor whose own ask is the same decision as one
 *    its subtree carries up (rollUpAsks) reads Waiting on that subtask (`sameAsk` on its status), so
 *    every surface reading `user_status` (Home's Needs you rows, the Org Task view, a VP's or Main's
 *    rolled asks, the Brief, the phone) lists it once; answering the subtask settles both while the
 *    ancestor holds the same report, and its next status question says where the answer went;
 *  - the turn-end status question (same-ask-tree.ts) lists the tree's open asks, so a session
 *    reads that its subtask already asked and says FOR_USER_ASK_SAME instead of asking again.
 *
 * Two tasks' asks are one decision only when both hold the same decision id, or when a session says so
 * itself (FOR_USER_ASK_SAME: <id>, `same_as`). Their words are never compared, by code or by a model: equal
 * words of two tasks are often two decisions ("Merge it now?"), and a question hidden or refused for them is
 * one the user never sees. With no id and no word, the user sees both. Within ONE task too: an id, or
 * the very same words where a side has none (askedInWords); how alike two questions read says nothing. Only a session's
 * own question and a Board choice fold; the fold outlives the deeper ask only while that task still
 * holds it, or on evidence the user answered it there (a person's message to it after the fold).
 * Pure functions here; the tree reads are in same-ask-tree.ts.
 */
import { isLocalDraftAsk } from './org/user-kind.js';
import type { RolledAsk, StatusReport, UserStatus } from './user-status.js';
import { statusReportAt } from './report-written.js';

/**
 * Needs sources an ask can be folded from: a session's own question and a Board choice. Not a live
 * prompt or a failed session (the task's own state), not a person's own mark (no source: the user
 * set it, and two marks share one fixed sentence), and not a decision letter (the inbox is where the
 * user answers it; a later letter of the tree asking the same is refused instead).
 */
export const FOLDABLE_SOURCES: ReadonlySet<NonNullable<UserStatus['source']>> = new Set(['session', 'choice']);

/** The fold an ancestor's status carries: whose ask it is shown as, and what it remembers. */
export interface SameAskFold {
  /** The task that asks it (the deepest owner, or the teammate that asked first). */
  id: string;
  /** That task is beside this one in its team (task-tree-index.ts teamKeysOf), not below it. */
  team?: true;
  title: string;
  /** Its ask, as the user reads it there. */
  ask: string;
  /** This task's own ask (exactWords; by an older Walnut, some of its words), and the record it came from (stampOf), which alone ties the fold to it. */
  key: string;
  stamp: string;
  /** When it was first folded (ISO): a person's message to the deeper task after this is the answer. */
  at: string;
  /** The user wrote to the deeper task after the fold, and it asks no more: the answer went there. */
  answered?: true;
  /** Written by an older Walnut, which folded two teams' asks that named one ticket: the key both named. No reason to fold any more (foldRests). */
  matter?: string;
  /** The task gave way to another team's place (sessions/standing-pointer.ts): its pointer alone
   *  says whether the fold holds, and one note tells the task how it ends (sessions/standing-asks.ts). */
  elsewhere?: true;
  /** `id` is a letter's (sessions/letter-pointer.ts): `elsewhere` too, and its own note tells the end. */
  letter?: true;
  /** Written by an older Walnut: folded behind a question that nobody had read as this one. No evidence of
   *  anything: such a fold is dropped, and this task's own ask is on him. */
  unread?: true;
  /** With `answered`: he wrote at the place it gave way to and named no decision. It is told to read
   *  that first, and to a task that waits on this one it is no answer. */
  spoke?: true;
  /** Folded by an id both hold, a shared matter or a session's own word, the only ways there are. Absent: by an older
   *  Walnut, which folded equal words too, so it holds only while the records still show one of those (foldRests). */
  said?: true;
  /** The id of the decision it folded under, which the holder may carry on a
   *  needs thread of its own later (org/thread-held-decision.ts). Absent with the experiment off. */
  decision?: string;
}

/** What a fold reads of the tasks around it. */
export interface FoldContext {
  /** The report whose ask is shown (its stamp, and its own word on sameness). */
  report?: Pick<StatusReport, 'at' | 'same_as' | 'ask_distinct' | 'decision_owner'> | null;
  /** The status it holds now (a fold it made before). */
  prev?: UserStatus | null;
  /** The asking task's own word, from its current report while its ask is that report's (same_as,
   *  ask_distinct); null otherwise. */
  declared?: (taskId: string) => Pick<StatusReport, 'same_as' | 'ask_distinct' | 'decision_owner'> | null | undefined;
  /** Explicit owner reference after team and open-decision validation. */
  decisionOwner?: RelativeAsk;
  /** The task its report left the decision to asks him another question now (another id, or other words
   *  with none): what he writes in that chat may be to that one, so it is no answer to this ask. */
  ownerAsksOther?: boolean;
  /** The task its report left the decision to, once this one was told that he answered there (decision-owner.ts toldAnswered): holds with no fold left to say so, while that task does not ask it again. */
  toldAnswered?: RelativeAsk;
  /** The report points at a card and that card was read: it alone says whether the fold holds. */
  cardPointer?: boolean;
  /** When a person last wrote to that task's sessions (ISO): the evidence an answer went there. */
  personInputAt?: (taskId: string, decision?: string) => string | null | undefined;
  /** Whether that task still holds this ask while it is not shown (its turn runs on it, its report
   *  is on the way, or it is snoozed with it, or a needs thread of its own carries the decision,
   *  `decision` the id the fold keeps): the fold stays as it is. */
  stillAsks?: (taskId: string, ask: string, decision?: string) => boolean;
  /** When the user last wrote on that task's thread that carries this decision
   *  (org/thread-held-decision.ts repliedOnThread): like a person's message to it, the evidence. */
  repliedThere?: (taskId: string, ask: string, decision?: string) => string | null | undefined;
  /** A fold keeps the id of the decision it folds under (SameAskFold.decision). */
  foldsDecision?: boolean;
  /** Now (ISO), for a new fold's `at`. */
  nowIso?: string;
  /** The open asks of its teammates beside it (never above or below it), each shown as Needs you
   *  now, the first asked first (same-ask-tree.ts relativesOf). */
  relatives?: readonly RelativeAsk[];
  /** When this task was made (ISO): two teammates that both show the ask keep the older one's. */
  selfCreatedAt?: string;
  /** When a lead, VP or Main answered that task's `ask` for the user (Task.ask_answered, ISO; `decision` the
   *  id the fold keeps, whatever words it was asked in): like a person's message, the evidence the answer reached it. */
  answeredAt?: (taskId: string, ask: string, decision?: string) => string | null | undefined;
  /** That task's own status reads the ask answered (a fold of its own that was answered, or an answer
   *  above it): the answer travels along a chain of folds. */
  answeredThere?: (taskId: string) => boolean;
  /** When an answer to one of `asks` given there for the user was taken back (withdrawnAtOf): what it
   *  answered before then is no evidence any more. */
  withdrawnAt?: (taskId: string, asks: readonly string[], decision?: string) => string | null | undefined;
  /** Those words are what that task left for him at its close (UserStatus.heldAsk), so no question another one can share. */
  isHold?: (taskId: string, ask: string) => boolean;
}

/** A teammate's open ask, as a fold reads it. */
export interface RelativeAsk extends RolledAsk {
  createdAt?: string;
  /** A lead, VP or Main already answered it there for the user (Task.ask_answered): a teammate
   *  asking the same reads it answered at once, never as a new Needs you. */
  answered?: true;
  /** Another team's place this task gave way to (sessions/standing-pointer.ts): no word of its question. */
  elsewhere?: true;
  /** A letter it left its decision to (sessions/letter-pointer.ts): `elsewhere` too. */
  letter?: true;
  /** With `answered`: SameAskFold.spoke. */
  spoke?: true;
}

/** Of two teammates that both show the same ask, the one whose shows: the older task, then the lower id. */
function ranksFirst(a: { id: string; createdAt?: string }, b: { id: string; createdAt?: string }): boolean {
  // A task with no time recorded counts as the newest.
  const ta = a.createdAt || '\uffff';
  const tb = b.createdAt || '\uffff';
  return ta !== tb ? ta < tb : a.id < b.id;
}

/** The record a fold is tied to: the ask's own report by its time, a Board choice by its id; else the source and the words. */
function stampOf(status: UserStatus, report: FoldContext['report']): string {
  if (status.source === 'session' && report?.at) return `report:${report.at}`;
  if (status.source === 'choice' && status.choice) return `choice-id:${status.choice.board}/${status.choice.id}`;
  return `${status.source ?? 'none'}:${exactWords(status.ask)}`;
}

/**
 * Whether the fold in `prev` was made for the question asked now: by the record it is tied to, never by the words it keeps.
 * An older Walnut kept a question's words with some left out, so they equal none of today's. Where its stamp holds words too, the report's time on the status it
 * stored tells (`at`); a Board choice is the one it folded when nothing was written on it since (`checkedAt`; no time: it was written before times were kept).
 */
function madeFor(prev: UserStatus | null | undefined, status: UserStatus, report: FoldContext['report']): boolean {
  const stamp = prev?.sameAsk?.stamp, at = report?.at ?? statusReportAt(status);
  if (!stamp || stamp === stampOf(status, report)) return !!stamp;
  if (status.source === 'session') return stamp.startsWith('session:') && !!at && statusReportAt(prev) === at;
  return stamp.startsWith('choice:') && !(Date.parse(status.checkedAt ?? '') > Date.parse(prev!.sameAsk!.at));
}

/** The fold `f` was made for the report of `at` (stampOf): what it says of the place it names is of that report's question. Pure. */
export const foldOfReport = (f: Pick<SameAskFold, 'stamp'> | undefined, at: string): boolean => f?.stamp === `report:${at}`;

/** Whether the fold `f` rests on what makes two asks one decision: a pointer or a word of either task, or one id on both. One an older version made because both named one ticket is none. Pure. */
function foldRests(selfId: string, f: SameAskFold, derived: UserStatus, own: FoldContext['report'], ctx: FoldContext): boolean {
  return (!!f.said && !f.matter) || !!own?.decision_owner || own?.same_as === f.id || ctx.declared?.(f.id)?.same_as === selfId
    || (!!f.decision && f.decision === derived.decision?.id);
}

/** Its wait in words, as every surface prints it after "Waiting on": what it is first, since a row
 *  shows one line (2026-11-05 UI review: the title first left "same decision" cut off). */
export function foldWords(f: Pick<SameAskFold, 'title' | 'ask' | 'answered' | 'team' | 'matter' | 'elsewhere' | 'letter'>): string {
  const title = f.title.replace(/\s+/g, ' ').slice(0, 80);
  if (f.letter) return `the same decision, ${f.answered ? 'answered' : 'asked'} in the letter "${title}"`;
  if (f.elsewhere) return `the same decision, ${f.answered ? 'answered' : 'asked'} in "${title}", another team`;
  const where = f.matter ? `"${title}", another team` : f.team ? `"${title}", beside it in its team` : `its subtask "${title}"`;
  return f.answered
    ? `the same decision, answered in ${where}`
    : `the same decision in ${where}: ${f.ask.replace(/\s+/g, ' ').slice(0, 160)}`;
}

/**
 * The status the user is shown for a task whose own ask its subtree already asks: Waiting on the
 * deepest task that asks it, its own words kept. Any other status as derived, a stale fold dropped.
 * `asks` are the questions its subtree carries up (rollUpAsks), nearest first. Pure.
 *
 * Once the deeper task asks no more, the fold stays only on evidence that the user answered it
 * there (a message from a person to it after the fold) and only while this task holds the same
 * report; anything else (the subtask moved away, snoozed, asks something else) brings this task's
 * own ask back, so an ask is never hidden on a guess. While the deeper task asks another question
 * (`ownerAsksOther`), the pointed one is answered only by a record of an answer to it: the user's words in
 * that chat may be to the other one, or may ask back. When the user asks back and the task asks again in
 * other words, the one waiting on it must not be told that the ask is answered.
 *
 * What a task left for the user at its close (heldAsk) neither folds nor is folded under: user-status-sync.ts shownStatusOf.
 */
export function foldSameAsk(selfId: string, derived: UserStatus, asks: readonly RolledAsk[], ctx: FoldContext = {}): UserStatus {
  if (derived.state !== 'needs' || !derived.ask || derived.heldAsk || !derived.source || !FOLDABLE_SOURCES.has(derived.source)) return derived;
  const own = ctx.report ?? null;
  const key = exactWords(derived.ask);
  const stamp = stampOf(derived, own);
  const pointer = own?.decision_owner;
  // One an older Walnut made by equal words is no fold: this task's own question is on him again (2026-12-28).
  const prev = ctx.prev?.sameAsk && !ctx.prev.sameAsk.unread && foldRests(selfId, ctx.prev.sameAsk, derived, own, ctx) ? ctx.prev.sameAsk : undefined;
  // With a stored pointer, it alone says whether the task it names is asked the same.
  const named = pointer && !ctx.decisionOwner ? undefined : own?.same_as;
  const draftContext = { more: derived.askForm?.more, kind: derived.askForm?.kind, options: derived.askForm?.options };
  const draftStillLocal = (ask: string): boolean => !isLocalDraftAsk(ask) || localDraftContext(derived.ask!, draftContext);
  const sameId = (a: RolledAsk): boolean => !!derived.decision?.id && derived.decision.id === a.decision?.id;
  const same = (a: RolledAsk): boolean => {
    if (!draftStillLocal(a.ask) || ctx.isHold?.(a.id, a.ask)) return false;
    const theirs = ctx.declared?.(a.id);
    if (theirs?.decision_owner?.taskId === selfId) return false;
    // Hard identity cannot be waived by a model's generic "different" label.
    if (sameId(a)) return true;
    if (theirs?.ask_distinct) return false;
    return named === a.id || theirs?.same_as === selfId;
  };
  const pick = (): { hit: RolledAsk; team?: true } | undefined => {
    if (ctx.decisionOwner) return { hit: ctx.decisionOwner, team: true };
    // "Different" protects genuinely different decisions, not one under one id.
    if (own?.ask_distinct && !asks.some(sameId) && !(ctx.relatives ?? []).some(sameId)) return undefined;
    // Below it first: the deepest task shows it.
    const below = asks.find(same);
    if (below) return { hit: below };
    // Beside it: the older task keeps it (a fixed order, so two teammates never trade it as their
    // turns come and go), one answered there already takes it, and a fold made before stays where it
    // is (its holder still shows it: a teammate folded under another is never a holder).
    const self = { id: selfId, createdAt: ctx.selfCreatedAt };
    const beside = (ctx.relatives ?? []).find((r) => same(r) && (r.answered || prev?.id === r.id || ranksFirst(r, self)));
    return beside ? { hit: beside, team: true } : undefined;
  };
  const picked = pick();
  let fold: SameAskFold | null = null;
  const under = ({ hit, team }: { hit: RolledAsk; team?: true }): SameAskFold => {
    const kept = prev && prev.id === hit.id && (prev.key === key || madeFor(ctx.prev, derived, own));
    const at = kept && prev.at ? prev.at : (ctx.nowIso ?? new Date().toISOString());
    const decision = ctx.foldsDecision ? hit.decision?.id ?? (kept ? prev.decision : undefined) : undefined;
    return {
      id: hit.id, title: hit.title, ask: hit.ask, key, stamp, at, said: true,
      ...(team ? { team: true as const } : {}), ...((hit as RelativeAsk).answered ? { answered: true as const } : {}),
      ...((hit as RelativeAsk).elsewhere ? { elsewhere: true as const } : {}),
      ...((hit as RelativeAsk).letter ? { letter: true as const } : {}),
      ...((hit as RelativeAsk).spoke ? { spoke: true as const } : {}),
      ...(decision ? { decision } : {}),
    };
  };
  if (picked) {
    fold = under(picked);
  } else if (!ctx.cardPointer && !prev?.elsewhere && (!prev || draftStillLocal(prev.ask))) {
    // An answer given there for the user that was taken back since the fold (sessions/ask-withdraw.ts):
    // only what reached that task after it counts (2026-11-09 review: a teammate read the withdrawn
    // answer as answered for good).
    // The words that task asks it in may be known by its pointer alone (decision-owner.ts toldAnswered).
    const left = pointer?.taskId === prev?.id ? pointer : undefined;
    const takenAt = prev?.at ? Date.parse(ctx.withdrawnAt?.(prev.id, [prev.ask, ...(left ? [left.askKey] : [])], left?.decisionId ?? prev.decision) ?? '') : NaN;
    const takenBack = Number.isFinite(takenAt) && takenAt >= Date.parse(prev!.at);
    const kept = !!prev?.at && madeFor(ctx.prev, derived, own);
    if (prev && kept && (!prev.answered || takenBack) && !ctx.ownerAsksOther && ctx.stillAsks?.(prev.id, prev.ask, prev.decision)) {
      const { answered: _answered, ...open } = prev;
      fold = { ...open, key, stamp };
    } else if (prev && kept) {
      // The answer reached that task: a person wrote to it, or a lead, VP or Main answered it there.
      const since = takenBack ? takenAt : Date.parse(prev.at);
      const reached = (...at: Array<string | null | undefined>) => at.some((v) => Date.parse(v ?? '') >= since);
      const recorded = reached(ctx.answeredAt?.(prev.id, prev.ask, prev.decision), ctx.repliedThere?.(prev.id, prev.ask, prev.decision));
      const stands = !!prev.answered && !takenBack;
      const words = stands || reached(ctx.personInputAt?.(prev.id, prev.decision)) || !!ctx.answeredThere?.(prev.id);
      // Told already (a pointer with no time: by an older Walnut), or its next ask was read as another decision.
      const settled = stands && !!pointer && (!!pointer.told_at || !pointer.at || !!pointer.answered_at);
      // Neither words of his in that chat nor how that task's own ask of now stands say anything of the pointed one while it asks another.
      if (recorded || settled || (!ctx.ownerAsksOther && words)) fold = { ...prev, key, stamp, answered: true };
    }
  }
  // Asked there again, that ask was picked above.
  if (!fold && !prev && ctx.toldAnswered) fold = under({ hit: ctx.toldAnswered, team: true });
  if (!fold) return derived;
  const out: UserStatus = {
    state: 'waiting', kind: 'task', waitingOn: foldWords(fold), sameAsk: fold,
    ...(derived.now ? { now: derived.now } : {}),
    ...(derived.next ? { next: derived.next } : {}),
    ...(derived.now || derived.next ? reportSource(derived) : {}),
    ...(derived.at ? { at: derived.at } : {}),
    ...(derived.stale ? { stale: derived.stale } : {}),
    ...(derived.due ? { due: derived.due } : {}),
    ...(derived.asks ? { asks: derived.asks } : {}),
  };
  return out;
}

/**
 * A task's ask that a lead, a VP or Main answered for the user (2026-11-04, a VP's reflection: Main
 * had decided six questions for the user and written them into the lead's record, and the lead
 * still waited on him with them). Recorded on the asking task when one of them answers it with
 * `task_send answers_ask` (sessions/ask-answer.ts), whose message tells the asker once.
 */
export interface AskAnswer {
  /** The ask it answered: its words, folded (exactWords) and as written. */
  key: string;
  ask: string;
  /** Its answer, cut to a line or two. */
  text: string;
  /** Who answered: a task id, or `human`, and the name the user reads. */
  by: string;
  byTitle: string;
  at: string;
  /** The user's own words it acts on, for an ask of a kind only they approve (APPROVAL_KINDS). */
  userWords?: string;
  /** Answering task's session, from the resolved caller; absent = a person or unknown. */
  sessionId?: string;
  /** The decision the ask carried when it was answered (ask-decision.ts): the same decision asked
   *  again in other words is still answered. Absent on an answer recorded before decisions had ids. */
  askId?: string;
  /** Its decision key then (id, revision, deadline, links): a new fact named since is asked again. */
  decisionKey?: string;
  /** The user withdrew the ask for good (task_send answers_ask with withdraw_ask, on their own words):
   *  it holds past ASK_ANSWER_HOLD_MS. Another decision still comes back, by the same rules. */
  withdrawn?: true;
  /** It waited beside another question of the task, on no card: its record as the report kept it (org/ask-taken-report.ts AskTaken).
   *  The answer took it off the report for good; taken back, the report keeps it again. */
  waited?: { thread: string; at: string; ask: Partial<StatusReport>; asked_at?: string; next_at?: string };
}

/** The writer of a status's now/next, kept when a fold or an answer rebuilds it (user-status.ts reportSourceOf). */
function reportSource(s: Pick<UserStatus, 'reportBy' | 'reportSessionId'>): Pick<UserStatus, 'reportBy' | 'reportSessionId'> {
  return { ...(s.reportBy ? { reportBy: s.reportBy } : {}), ...(s.reportSessionId ? { reportSessionId: s.reportSessionId } : {}) };
}

/** Where the question of a task's report waits, or was answered: the fold its status keeps, also while it shows what a close left for him (heldFold, with none of the words). THE one reader of it. Pure. */
export const foldOf = (s: Pick<UserStatus, 'sameAsk' | 'heldFold'> | null | undefined): (Omit<SameAskFold, 'ask'> & { ask?: string }) | undefined => s?.sameAsk ?? s?.heldFold;

/** An answer for the user that was taken back (sessions/ask-withdraw.ts), kept on the task as a record. */
export interface AskAnswerWithdrawal {
  key: string;
  ask: string;
  /** The answer that was taken back: its words, who gave it and when. */
  text: string;
  answeredBy: string;
  answeredByTitle: string;
  answeredAt: string;
  /** The decision that answer was to (AskAnswer.askId). Absent when it had none, or taken back by an older Walnut. */
  askId?: string;
  /** Who took it back: a task id, or `human`, and the name the user reads. */
  by: string;
  byTitle: string;
  at: string;
  reason?: string;
  /** Its report still asked it then, so it went back on the user's Needs you. */
  needsAgain: boolean;
  /** Told to a teammate whose same ask was folded under that task and read answered there. */
  via?: { id: string; title: string };
  /** How the task hears it: told, with its next message (session-message-queue.ts), or not at all (complete, no session). */
  told: 'now' | 'next_message' | 'not';
}

/** The withdrawals a task keeps (Task.asks_withdrawn), oldest first. */
export const ASKS_WITHDRAWN_MAX = 8;

/**
 * When an answer to `ask` was last taken back on that task (Task.asks_withdrawn), or null: by the decision id when the
 * record and the asker (`decision`) both have one, else word for word or by the key a pointer keeps (recordOfAsk), never by
 * close words or a part of them. Several: any of the words the one decision is known by. Pure.
 */
export function withdrawnAtOf(list: readonly AskAnswerWithdrawal[] | null | undefined, ask: string | readonly string[] | null | undefined, decision?: string): string | null {
  // With no words, its id alone still says it.
  const asks = typeof ask === 'string' ? [ask] : ask?.length ? ask : [''];
  let best: string | null = null;
  for (const w of list ?? []) {
    if (w.via) continue;
    if (asks.some((a) => recordOfAsk(w, a, decision)) && (!best || w.at > best)) best = w.at;
  }
  return best;
}

/** An answer above holds this long: a much later ask in the same words is a new decision. */
export const ASK_ANSWER_HOLD_MS = 7 * 24 * 60 * 60_000;

/** The answers a task keeps (Task.asks_answered); Task.ask_answered, the last one, for a record written before. */
export const ASKS_ANSWERED_MAX = 8;

/** What answerHolds knows of the ask now: its decision (ask-decision.ts) and when a person last wrote
 *  in the task (SessionRecord.humanInputAt), which lifts a withdrawal made before it. */
export interface AnswerDecision {
  id?: string; key?: string; said?: boolean; personAt?: string;
  /** The id the writer itself wrote on this ask, also when it is another card's decision (the report then gets an id of its own). */
  names?: string;
  more?: string; kind?: string; options?: readonly unknown[];
}

/** The one local-only boundary for answers and folds, including the ask's hidden details. */
function localDraftContext(ask: string, context?: AnswerDecision | null): boolean {
  return isLocalDraftAsk(ask, context?.more) && !context?.options?.length
    && (!context?.kind || context.kind === 'yes_no' || context.kind === 'text');
}

/** Both are there and name two decisions: whatever the words, one is not the other. */
const idsDiffer = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && a.toLowerCase() !== b.toLowerCase();

/** The words of a question, letter case and runs of white space set aside: what a record keeps to know it by where there is no id. Pure. */
export const exactWords = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * THE one reading of words: `a` and `b` are the same question, or the same words, to the letter (exactWords), where no id says so. Never a word more or
 * fewer, never a wording like it: the task then asks two things, and both are before him. Either may be the words a record keeps (exactWords). Pure.
 */
export function askedInWords(a: string | null | undefined, b: string | null | undefined): boolean {
  const words = exactWords(a);
  return !!words && words === exactWords(b);
}

/** Two of ONE task's records (an answer, one taken back) are of one decision: by their ids when both have one, else word for word. Pure. */
export const sameAnswered = (a: Pick<AskAnswer, 'ask' | 'askId'>, b: Pick<AskAnswer, 'ask' | 'askId'>): boolean =>
  (a.askId && b.askId ? !idsDiffer(a.askId, b.askId) : askedInWords(a.ask, b.ask));

/** `r` (an answer, or one taken back) is of the question `ask` of that task, known there by `id`: by the ids when both have one, else word
 *  for word (`ask` may be the words a pointer keeps, those an older Walnut kept too). Pure. */
export const recordOfAsk = (r: Pick<AskAnswer, 'key' | 'ask' | 'askId'>, ask: string, id?: string): boolean =>
  (r.askId && id ? !idsDiffer(r.askId, id) : (!!r.key && r.key === ask) || askedInWords(r.ask, ask));

/**
 * Whether `answer` still answers `ask` now, inside the hold (past it, for an ask the user withdrew):
 * the decision the session itself named, unchanged (`said` with the id and decision key it had when it
 * was answered, so a new fact, deadline, option or link the session named is asked again: ask-decision.ts),
 * or the task's same question word for word (askedInWords). Other words are another question, however close,
 * a part of the answered one too: he may be asked twice, and an answer to one matter never hides another
 * (2026-12-28). An id Walnut kept from the words alone never holds it by itself: hiding an ask
 * needs more than keeping it quiet (2026-11-10, a review: a shared-word rule hid "delete production"
 * under an answer about staging). Two ids that differ are two decisions, and no words are read then
 * (2026-12-28: a lead answered "Merge it?" once, and the same question about a second change was hidden as answered). Pure.
 */
export function answerHolds(
  answer: AskAnswer | null | undefined, ask: string | null | undefined, nowMs = Date.now(),
  decision?: AnswerDecision | null,
): boolean {
  if (!answer || !ask) return false;
  // A local draft and its later publication are different steps, even if the session reuses
  // its decision id or the sending question is a subset of the draft question's words.
  if (isLocalDraftAsk(answer.ask) && !localDraftContext(ask, decision)) return false;
  const at = Date.parse(answer.at);
  // A withdrawal holds for good until the user writes in the task after it: then they brought it up.
  const withdrawn = !!answer.withdrawn && !(decision?.personAt && decision.personAt > answer.at);
  if (!Number.isFinite(at) || (!withdrawn && nowMs - at > ASK_ANSWER_HOLD_MS)) return false;
  const theirs = answer.askId, sameId = !!decision?.id && !!theirs;
  if (idsDiffer(decision?.id, theirs)) return false;
  // The same decision with a new fact since (a revision, deadline, option or link): asked again,
  // whatever its words.
  if (sameId && decision!.key && answer.decisionKey && decision!.key !== answer.decisionKey) return false;
  if (sameId && decision!.said && (!decision!.key || decision!.key === answer.decisionKey)) return true;
  return askedInWords(answer.ask, ask);
}

/** The answers recorded for the decision `id`; none with no id. Pure. */
export const answersToDecision = (answers: readonly AskAnswer[], id: string | undefined): AskAnswer[] =>
  (id ? answers.filter((a) => a.askId?.toLowerCase() === id.toLowerCase()) : []);

/** The answer of `answers` that still answers `ask` now, or null. Pure. */
export function answerFor(
  answers: readonly (AskAnswer | null | undefined)[], ask: string | null | undefined, nowMs = Date.now(),
  decision?: AnswerDecision | null,
): AskAnswer | null {
  for (const a of answers) if (answerHolds(a, ask, nowMs, decision)) return a!;
  return null;
}

/**
 * The answers a task keeps once `answer` is recorded (Task.asks_answered, oldest first): it replaces an
 * earlier answer to the same decision (sameAnswered: in other words too, or the earlier one would hold it again once this
 * one is taken back; never one with another id, which would come back to him unanswered), the newest ASKS_ANSWERED_MAX of them kept, except that an ask the
 * user withdrew for good stays withdrawn: a later plain answer to it never replaces that record, and
 * nothing pushes it out (one per ask: a withdrawal of the same ask replaces it). Pure.
 */
export function keptAnswers(prev: readonly AskAnswer[], answer: AskAnswer): AskAnswer[] {
  const others = prev.filter((a) => !sameAnswered(a, answer) || (a.withdrawn && !answer.withdrawn));
  const all = [...others, answer];
  const plain = all.filter((a) => !a.withdrawn).slice(-ASKS_ANSWERED_MAX);
  return all.filter((a) => a.withdrawn || plain.includes(a));
}

/** Every answer recorded on a task, newest first. */
export function answersOf(t: { ask_answered?: AskAnswer | null; asks_answered?: AskAnswer[] | null } | null | undefined): AskAnswer[] {
  const list = [...(t?.asks_answered ?? [])].reverse();
  if (t?.ask_answered && !list.some((a) => a.key === t.ask_answered!.key && a.at === t.ask_answered!.at)) list.unshift(t.ask_answered);
  return list;
}

/** Ask kinds only the user may approve (approval-kinds.ts, one list with the Approvals switch). */
export { APPROVAL_KINDS } from './approval-kinds.js';

/** Walnut's line at the head of the answering message: the one time the asker is told. */
export function askAnswerLine(ask: string, byTitle: string): string {
  return `[Walnut: ${byTitle.replace(/\s+/g, ' ').slice(0, 80)} answers here, in the user's place, the ask you put to the user: "${ask.replace(/\s+/g, ' ').slice(0, 200)}". `
    + 'Walnut took it off the user\'s Needs you. Act on this answer and do not ask the user it again; if it leaves a different decision open, ask that one in its own words.]';
}

/** Its wait in words, after "Waiting on": its own next step, and who answered in the user's place, first. */
export function answeredWords(a: Pick<AskAnswer, 'byTitle' | 'text'>): string {
  return `its next step, answered by ${a.byTitle.replace(/\s+/g, ' ').slice(0, 80)} for you: ${a.text.replace(/\s+/g, ' ').slice(0, 160)}`;
}

/**
 * The status shown for a task whose own question a lead, VP or Main already answered for the user
 * (`answer`, Task.ask_answered): Waiting on itself to act on the answer, never Needs you, while it
 * asks the same, by its id or word for word (answerHolds). Any other status as derived; one that shows what it left for him at its close
 * (heldAsk) only by an answer to those very words, never by one to a question it shares words with. Only the session's own question
 * (in its report, or an org node's in its chat): a Board choice, a letter and a prompt are settled
 * where they live (ask-answer.ts settles them there), so they leave by themselves. Pure.
 */
export function answeredAbove(
  derived: UserStatus, answers: AskAnswer | readonly AskAnswer[] | null | undefined, nowMs = Date.now(), personAt?: string,
): UserStatus {
  // An org node's own question reads Waiting on the user in its chat (user-status.ts asOrgNode): answered the same way.
  const chat = derived.state === 'waiting' && derived.kind === 'you' && !!derived.chatAsk && !derived.chatAskFrom;
  if (!answers || !(chat || (derived.state === 'needs' && derived.source === 'session' && derived.ask))) return derived;
  const asked = chat ? derived.chatAsk! : derived.ask!;
  const given = Array.isArray(answers) ? answers as readonly AskAnswer[] : [answers as AskAnswer];
  const answer = answerFor(derived.heldAsk ? given.filter((a) => askedInWords(a.ask, asked)) : given, asked, nowMs, { ...derived.decision,
    more: derived.askForm?.more, kind: derived.askForm?.kind, options: derived.askForm?.options,
    ...(personAt ? { personAt } : {}),
  });
  if (!answer) return derived;
  return {
    state: 'waiting', kind: 'task', waitingOn: answeredWords(answer),
    answeredFor: { by: answer.by, byTitle: answer.byTitle, at: answer.at, ask: answer.ask, ...(answer.sessionId ? { sessionId: answer.sessionId } : {}) },
    ...(derived.now ? { now: derived.now } : {}),
    ...(derived.next ? { next: derived.next } : {}),
    ...(derived.now || derived.next ? reportSource(derived) : {}),
    ...(derived.at ? { at: derived.at } : {}),
    ...(derived.stale ? { stale: derived.stale } : {}),
    ...(derived.due ? { due: derived.due } : {}),
    ...(derived.asks ? { asks: derived.asks } : {}),
  };
}

/** An open ask in a task's tree, as a write is checked against it (same-ask-tree.ts). */
export interface TreeAsk {
  taskId: string;
  title: string;
  ask: string;
  /** Where it lives: the task's status (its own question, a Board choice), an open decision letter,
   *  or a card waiting on him on the Threads of a task around it (tree-cards.ts). */
  where: 'status' | 'letter' | 'thread';
  letterId?: string;
  /** where 'thread': the card's id and title. */
  threadId?: string;
  threadTitle?: string;
  /** When it was asked or last written (ISO), where known. */
  at?: string;
  /** where 'letter' or 'thread': when it began to wait on him (ISO), whatever was written to it since. */
  since?: string;
  /** What he reads under the question (a report's ask_more, a card's reply). */
  detail?: string;
  /** The tasks it lists beside its own: those its card or its letter names. Whether its words may be told is asked of them too. */
  lists?: readonly string[];
  /** Where that task stands to the writer's task. */
  relation: 'ancestor' | 'descendant' | 'team' | 'elsewhere';
  /** Another team's: the ticket or issue both name (ask-matter.ts). Told to the writer as a fact, never read as one ask. */
  matter?: string;
}

/** The reason given for asking again anyway (one line), or ''. */
export function sameAskReasonOf(input: { same_ask_reason?: unknown; sameAskReason?: unknown } | null | undefined): string {
  const raw = input?.same_ask_reason ?? input?.sameAskReason;
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

/** `ask` for a reader that may not be told its words (sessions/card-end.ts mayBeToldIn): its ids alone. A refusal then gives the call that reads it. Pure. */
export function askByIds(ask: TreeAsk): TreeAsk {
  const { detail: _detail, ...rest } = ask;
  return { ...rest, title: '', ask: '', ...(ask.threadTitle ? { threadTitle: '' } : {}) };
}
/** A task by its title and id, or by its id alone when its title may not be told ('' : askByIds). */
export const taskNamed = (title: string, id: string): string => (title ? `"${title.replace(/\s+/g, ' ').slice(0, 100)}" (${id})` : `the task ${id}`);
/** The words of an ask, or the call that reads them when they may not be told (''). */
const wordsOr = (ask: string, call: string): string => (ask ? `: "${ask.replace(/\s+/g, ' ').slice(0, 200)}"` : ` (${call} reads it)`);

/** The call that reads the place `hit` as written: any session's to make, also one that may not be told its words. */
export const readsPlace = (hit: Pick<TreeAsk, 'where' | 'taskId' | 'letterId' | 'threadId'>): string =>
  (hit.where === 'letter' ? `human_inbox_get {"id":"${hit.letterId}"}` : hit.where === 'thread' ? `thread_get {"id":"${hit.threadId}","task":"${hit.taskId}"}` : `task_get {"id":"${hit.taskId}"}`);

/** The refusal's words for an ask a lead, VP or Main already answered for the user. `apart`: the task it was answered to, whose words the reader may not be told. */
export function answeredAskMessage(answer: AskAnswer, what: AskOutlet, apart?: string): string {
  const verb = outletVerb(what);
  if (apart) {
    return `${verb}: the task ${apart} has this already answered for the user (${answer.at.slice(0, 16).replace('T', ' ')} UTC; task_get {"id":"${apart}","fields":["ask_answered","asks_answered"]} reads it). `
      + `If it leaves a different decision open, ask that one in its own words, or pass same_ask_reason: one line saying why it is not answered.`;
  }
  return `${verb}: ${answer.byTitle.replace(/\s+/g, ' ').slice(0, 80)} already answered this for the user (${answer.at.slice(0, 16).replace('T', ' ')} UTC), `
    + `when you asked "${answer.ask.replace(/\s+/g, ' ').slice(0, 160)}": "${answer.text.replace(/\s+/g, ' ').slice(0, 240)}". `
    + `Act on that answer. If it leaves a different decision open, ask that one in its own words, or pass same_ask_reason: one line saying why it is not answered.`;
}

/** The refusal's words for a decision letter from a task whose own status asks the user already. */
export function ownAskMessage(ownAsk: string): string {
  return `${outletVerb('letter')}: your own status already asks the user on his Needs you${wordsOr(ownAsk, 'task_get')}. `
    + 'One task asks the user one thing, in one place: a letter would put a second one before him. '
    + 'If the letter says it better (a new fact, a button), put that in your status ask instead (task_report_set, or your turn-end report). '
    + `If it really is a separate decision he must also make, pass same_ask_reason: one line saying why.`;
}

/** Where a new ask of the user is being put: a decision letter, a status report, a Board choice. */
export type AskOutlet = 'letter' | 'report' | 'choice';

/** How a refusal of it starts. */
export function outletVerb(what: AskOutlet): string {
  return what === 'letter' ? 'Not sent' : what === 'choice' ? 'Choice not added' : 'Not put on the user';
}

export class SameAskError extends Error {
  readonly code = 'same_ask';
  readonly status = 409;
  constructor(message: string, readonly hit: TreeAsk) {
    super(message);
    this.name = 'SameAskError';
  }
}
