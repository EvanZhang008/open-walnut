/**
 * What the reflection remembers per node, so a restart never judges a message twice and the day's
 * budget holds: `WALNUT_HOME/org-reflection/<nodeTaskId>.json`, written under the file lock. Only
 * the primary keeps it (a replica runs no duty).
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../../constants.js';
import { readJsonFile, updateJsonFile } from '../../../utils/fs.js';
import { TASK_ID_RE } from '../../artifacts/paths.js';
import { normalizeForQuote, type Finding } from './judge.js';
import type { ReflectionSignal } from './signals.js';

export interface ReflectionState {
  version: 1;
  /** His messages (and asks) older than this are not looked at: set when the switch is first seen on. */
  since: string;
  /**
   * Candidate keys judged, with when and the verdict, kept SEEN_KEEP_MS; a claim keeps when its moment ended
   * (`momentAt`): a restart's cut claim is aged by it (cutClaims).
   */
  seen: Record<string, { at: string; verdict: string; momentAt?: string }>;
  /**
   * Today (the server's local date; the whole object resets when the date changes):
   * - `calls`: judge calls spent, `asks` of them on asks that wait on him (DAILY_ASKS_MAX); the rest on his own words.
   * - `budgetLeft`: keys of the moments that wait for a judge call now (at most BUDGET_LEFT_KEPT; `budgetLeftCount`
   *   counts them all, `leftSaid` is what the day's record says of them). They stay unseen until a pass judges them:
   *   none is dropped for its age (2026-12-23; before, one past MOMENT_MAX_AGE_MS by the next day was).
   * - `chatSends`: on a Main or lead task's own state, the corrections sent to its chat today (the
   *   user's own chat), from any node's reflection: at most CHAT_SENDS_PER_DAY_MAX, one an hour.
   */
  day: { date: string; calls: number; asks?: number; budgetLeft?: string[]; budgetLeftCount?: number; leftSaid?: string; chatSends?: number; /** Calls that read his messages for what they mean (words-read.ts). */ reads?: number; readNote?: boolean };
  /** His messages from here on are read for what they mean (words-read.ts): a day before the first pass that did it, never moved. */
  wordsFrom?: string;
  /** What one no word list picked read as, by its candidate key: read once. */
  wordsRead?: Record<string, { at: string; as: import('./words-read.js').ReadAs }>;
  /** Guidance lines the reflection wrote (normalized text), to see which ones the user deleted since. */
  written: string[];
  /** Guidance lines someone removed: never written again (normalized text). */
  removed: string[];
  /** Skills written today: at most SKILLS_PER_DAY_MAX. */
  skills: { date: string; count: number };
  /** The last local date whose record went to the node's own session (nightly.ts). */
  nightly?: string;
  /** The pain registry's part of the last nightly note that carried one (a hash): an unchanged part is not sent again. */
  painsNote?: string;
  /** Lessons a full day or file once dropped that were taken up again (guidance-merge.ts), normalized: each once. */
  /** Of `backfilled`, the lessons its tries gave up on: never placed, so they wait for the node's tidy. */
  backfillGaveUp?: string[];
  backfilled?: string[];
  /** Today's merge calls (guidance-merge.ts): at most MERGE_CALLS_PER_DAY_MAX. */
  merges?: { date: string; count: number };
  /** Today's guidance edit calls (guidance-compact.ts), the edits they made, and the refusals the next call is told. */
  compacts?: { date: string; count: number; freed: number; refused?: string[] };
  /** Lessons merged into a line (guidance-merge.ts), normalized, and the line that holds each now: the same lesson again needs no call. */
  mergedLessons?: Array<{ lesson: string; line: string }>;
  /** Failed tries of a dropped lesson the backfill has not settled yet (normalized lesson: count). */
  backfillTries?: Record<string, number>;
  /**
   * Of `backfillGaveUp`, the local date each was given up on (normalized lesson: date). One given up on an earlier
   * day waits again and is tried anew (2026-12-18, a lead: a lesson given up after two tries was never tried again).
   */
  backfillGaveUpOn?: Record<string, string>;
  /** Days each waiting lesson was given up on so far (normalized lesson: count): the ones given up least go first. */
  backfillRetried?: Record<string, number>;
  /**
   * Waiting lessons older than the day records the backfill reads every pass, kept here whole until placed, held or
   * said elsewhere (2026-12-18, a lead: lessons fell out of the backlog unplaced after 7 days while the file was full).
   */
  backfillCarried?: Array<{ text: string; date: string; own: boolean; said?: { quote: string; at?: string; task: string; thread?: string } }>;
  /**
   * Lines (normalized) the compaction said as a shorter rule while lessons waited, and when: put back word for word
   * within PUT_BACK_UNHELD_MS, such a line gets no hold of the node's (2026-12-18, Walnut VP: a full file must make room,
   * and a put-back must not undo it every day).
   */
  compactedAway?: Array<{ key: string; at: string }>;
  /** The user's standing rules (USER.md) the guidance was last checked against, line by line (guidance-align.ts). */
  aligned?: { rules: string[]; short?: number };
  /** Today's align calls: at most ALIGN_CALLS_PER_DAY_MAX. */
  aligns?: { date: string; count: number };
  /** Guidance lines named to the node as going against a changed rule of his, newest last. */
  alignLog?: Array<{ at: string; line: string; rule: string }>;
  /** The local date the node was last asked to tidy a full guidance (guidance-tidy.ts): once a day. */
  tidyAsked?: string;
  /** When the node's high judge days began (dailyCallsMax). */
  callsFrom?: string;
  /** Corrections this node held for a later send (one a pass per task, a lead chat's spacing), oldest first (held-corrections.ts). */
  held?: HeldCorrection[];
  /** On a Main or lead task's own state: when a reflection's correction last went to its chat. */
  lastChatSendAt?: string;
  /** The step check's verdicts by text hash (step-gate.ts checkCached): a text is asked about once. */
  stepChecked?: Record<string, { steps: string[]; why: string; settled?: Array<{ step: string; rule: string }>; against?: string[]; asked?: Array<{ step: string; words: string }> }>;
  /** Waiting lessons the step check held (normalized): never written, listed or taken up again. */
  stepHeld?: string[];
  /** The step check's version its verdicts and held lessons were judged by (step-gate.ts GATE_VERSION). */
  gateVersion?: number;
  /** Held lessons with his own words, rewritten to ask first (step-gate.ts askFirstLesson), by the held one's normalized text: rewritten once. */
  askFirst?: Record<string, string>;
  /** Guidance lines the step check held that the node was told about (normalized), once each. */
  linesHeldTold?: string[];
  /** When each moment the day's judge budget left first waited (by key), until it is judged: never dropped (candidates.ts reads one past the window too). */
  leftAt?: Record<string, string>;
  /** Held lessons said in the day's record, by lesson and reason (hashed): each said once, a new gate version too. */
  heldNoted?: string[];
  /** Judge calls that got no verdict (failed, or cut by a restart), by key: judged again until JUDGE_TRIES_MAX. */
  judgeTries?: Record<string, number>;
  /** When a pass last read the team's messages through (kept to the hour): the next one reads back from there, however long nothing ran. */
  readTo?: string;
  /** The model's last answers on what a rewrite dropped (guidance-lost.ts askedOnce), by question: the same one is not asked every pass. */
  lostAsks?: Record<string, { key: string; at: string; value: unknown }>;
  /** Passes in a row whose question on what the lost lines forbid had no readable answer (guidance-lost.ts LIMITS_UNREAD_MAX). */
  limitsUnread?: number;
  /** When each moment's session first could not be read (by key), until it can be: UNREAD_WAIT_MAX_MS counts from here. */
  unreadSince?: Record<string, string>;
  /** When a judge call last failed: the node judges nothing for JUDGE_PAUSE_MS after it. */
  judgeFailedAt?: string;
  /** The guidance as the reflection last saw it, its own writes applied (guidance-lost.ts): what else leaves it is named to the node. */
  /** `his`: the lines (normalized) that were the user's own: no source note, or one that names him, kept with it. */
  guidanceSeen?: { at: string; lines: string[]; his?: Array<{ key: string; from?: string; date?: string }> };
  /** Sentences the node was told its guidance lost (guidance-lost.ts), each named once more a day later if still gone (`again`). */
  lostTold?: Array<{ at: string; text: string; again?: boolean }>;
  /**
   * Guidance lines (normalized) that came into the file since the reflection last saw it, not by its own writes:
   * the node or the user wrote or put them back (guidance-lost.ts). The reflection's compaction leaves them as
   * they are for TEAM_LINE_KEPT_MS (guidance-compact.ts).
   */
  teamWrote?: Array<{ key: string; at: string }>;
  /**
   * Guidance lines (normalized) the reflection itself wrote or rewrote (a lesson added, a merge, a compaction's edit),
   * stamped as written (applyOwnGuidanceWrite): the compaction leaves them as they are for OWN_LINE_KEPT_MS.
   */
  ownWrote?: Array<{ key: string; at: string }>;
  /** The local date the guidance lines were last run through the step check (guidance-tidy.ts tellHeldLines): once a day. */
  linesChecked?: string;
  /**
   * Quoted lines the hint leaves out that the node was told of (guidance-tidy.ts tellQuotedOver), normalized: told
   * once each, at most once a day.
   */
  quotedCutTold?: string[];
  quotedCutAt?: string;
  /** Waiting lessons a guidance line, his rules or an org skill already says (guidance-tidy.ts settleCovered), normalized: never waiting again. */
  covered?: string[];
  /**
   * What says each covered lesson (key: the lesson normalized): the words, as they stand in a guidance line, his rules or
   * an org skill, or `same:` and the earlier waiting lesson it repeats. A covered lesson with none, or whose words are no
   * longer there, waits again (2026-12-20 audit: lessons read as covered that nothing said).
   */
  coveredBy?: Record<string, string>;
  /** The local date settleCovered last ran: once a day. */
  coveredChecked?: string;
  /** Passes of that day whose covered call failed: the day is marked only after COVERED_FAILS_MAX of them (2026-12-22 audit). */
  coveredFailed?: { date: string; n: number };
  /** When an ask or card correction last went to a task, by `<task>:<thread, decision or 'ask'>` (CARD_CORRECTION_GAP_MS). */
  cardCorrected?: Record<string, string>;
  /** The last correction each card got (its words) and how many it got within the gap (pipeline.ts). */
  /** `told`: the node heard that its corrections did not put the card right (follow-up.ts). */
  cardCorrection?: Record<string, { text: string; n: number; card?: string; told?: true; /** Only the step check's note went. */ gated?: true }>;
  /**
   * The finding of a moment judged with a lesson, kept from its verdict until its record is written (pipeline.ts): a
   * restart that cuts the pass in between leaves its lesson here for the backfill (2026-12-15 audit: two such lessons
   * were lost for good).
   */
  judgedFindings?: Record<string, JudgedFinding>;
  /** Corrections that went in the last day, each looked at again (follow-up.ts). */
  sent?: SentCorrection[];
  /** The user's guidance lines (normalized) put back once after a rewrite dropped them (guidance-lost.ts): never twice. */
  limitsRestored?: string[];
  /** Lines put back whose note to the node did not go (guidance-lost.ts): said on the next pass. */
  limitsToTell?: string[];
  /** Lines and sentences a rewrite by the node took out of its guidance, word for word (guidance-waiting.ts), until a line says them again. */
  setAside?: Array<{ at: string; text: string; /** What of it is gone, when the guidance says the rest (guidance-lost.ts). */ part?: string; /** One of the user's own lines or words: never dropped by a mark. */ his?: boolean; /** Dropped by the reflection's own rewrite and not named to the node yet (guidance-own-loss.ts). */ untold?: true }>;
  /** Old lines the reflection's own merges and compactions replaced, until what they lost is weighed (guidance-own-loss.ts). */
  ownRewrote?: Array<{ at: string; text: string; /** The line that says it now, normalized. */ into?: string }>;
  /** Passes in a row whose question on them had no readable answer. */
  ownLossUnread?: number;
  /** Rules its own rewrites dropped in the last OWN_DROPPED_KEPT_MS: one the lead puts back is not dropped again. */
  ownDropped?: Array<{ at: string; text: string }>;
  /** The local date the day records past the ones read every pass were last read for lessons that stand nowhere (guidance-merge.ts carryLost). */
  lessonsSwept?: string;
  /** Every lesson and line placed or deleted so far, by a short hash: the lists that name them keep only the newest. */
  lessonsPlaced?: string[];
  /** Rules the node dropped on purpose, with its reason (guidance-dropped.ts): never put back, named or taught again. */
  droppedOnPurpose?: Array<{ at: string; /** The rules still dropped. */ text: string; why: string; /** The line as marked, once guidance.md says one of its rules again. */ line?: string }>;
  /** Facts told to him and taken back later, counted once a day (told-wrong.ts): `from`..`to` read, `unread` replies the calls did not reach, `cut` older ones no page held, `failed` a day not counted. */
  toldWrong?: Array<{ date: string; from: string; to: string; replies: number; items: Array<{ at: string; where: string; words: string; was: string }>; unread?: number; cut?: true; failed?: true }>;
  toldWrongFailed?: { date: string; n: number };
  /** Pains with no rule and the local date the model last found none for them (pain-coverage.ts). */
  painsAsked?: Record<string, string>;
  /** The calls that reading took on a local date, a failed one included. */
  painCalls?: { date: string; n: number };
  /** Guidance lines (normalized) the user himself deleted in Walnut's editor (guidance-user-edit.ts): never put back. */
  userRemoved?: string[];
}

/** What a cut pass needs to keep a judged moment's lesson: its day entry's own fields. */
/**
 * A verdict kept until its record is written. `correction`: 'open' while its correction may still go (kept by this
 * build only); 'decided' once it was sent or found not to be sent. A restart that cut the pass with it open left it
 * unsent: it is held for the task's next send (2026-12-17 audit). Absent (an older build's, or a lesson only): never
 * sent after a cut, as it may have gone.
 */
export interface JudgedFinding { at: string; signal: ReflectionSignal; task: { id: string; title: string }; finding: Finding; saidAt?: string; correction?: 'open' | 'decided' }

/** One correction held for a later send: its task, its day entry (date and time) and the point it makes. */
export interface HeldCorrection {
  taskId: string; at: string; date: string; entryAt: string; text: string;
  /** Entries whose point this one makes too (the same point held again): marked with it. */
  merged?: Array<{ date: string; entryAt: string }>;
  /** Its text passed the step check already (step-gate.ts); one kept before the check is checked at its send. */
  checked?: true;
  /** When he wrote the words it is about (moment-age.ts): its send says it, and what was done since counts from it. */
  saidAt?: string;
  /** His own messages in the task, for its check at the send (step-asked.ts): one held unchecked is checked with them. */
  asked?: string[];
  /** It is about a card he reads (SentCorrection.card). */
  card?: SentCorrection['card'];
  /** Its text is the step check's note, none of the correction: nothing to look at again. */
  gated?: true;
  /** It tells the node of a correction its task did not carry out (follow-up.ts), by which one: not looked at again itself. */
  followUp?: string;
}

/** A correction that went, to be looked at again (follow-up.ts): what it asked, of which task, and how often it was looked at. */
export interface SentCorrection {
  taskId: string; title: string; at: string; text: string; looks: number;
  /** It was about a card he reads: the task's own ask, or a card of its thread. */
  card?: { thread?: { id: string } };
}

/** Longer than the user's messages are kept (user-asks: open 7 days, then closed 30), so one is never judged twice. */
export const SEEN_KEEP_MS = 45 * 24 * 3600_000;
/** What a message of his read as is kept past the judging window (candidates.ts MOMENT_MAX_AGE_MS, and a server that stood still): it is read once, and one that waits for the judge keeps its signal. */
export const WORDS_READ_KEPT_MS = 14 * 24 * 3600_000;
export const SKILLS_PER_DAY_MAX = 1;
/**
 * Judge calls one node may spend in a day once it is settled; past it the rest wait for a later pass. 64 since 2026-12-18
 * (40 before): a lead's budget was spent the whole of a day's window, 6 moments were dropped unjudged and 13 judged late.
 * 128 since 2026-12-23: on a day he wrote a lot one lead spent 60 by 15:00 with 11 moments waiting.
 */
export const DAILY_CALLS_MAX = 128;
/**
 * A node starts with more: DAILY_CALLS_START a day, falling evenly to DAILY_CALLS_MAX over
 * DAILY_CALLS_EASE_DAYS from `callsFrom` (the first pass that read this rule; 2026-11-23, the user:
 * "At elast for now we need to do it more frequence over time cna be slower"). Raise or lower both
 * here; a node's `callsFrom` set again starts its high days over.
 */
export const DAILY_CALLS_START = 160;
export const DAILY_CALLS_EASE_DAYS = 28;

/** Today's judge calls for a node whose high days began at `fromIso`. Pure. */
export function dailyCallsMax(fromIso: string | undefined, nowMs: number): number {
  const from = fromIso ? Date.parse(fromIso) : NaN;
  if (!Number.isFinite(from)) return DAILY_CALLS_START;
  const days = Math.max(0, (nowMs - from) / (24 * 3600_000));
  if (days >= DAILY_CALLS_EASE_DAYS) return DAILY_CALLS_MAX;
  return Math.round(DAILY_CALLS_START - (DAILY_CALLS_START - DAILY_CALLS_MAX) * (days / DAILY_CALLS_EASE_DAYS));
}
/**
 * Of those, the calls for asks waiting on him that he wrote nothing about; the rest are for his own words (anger,
 * corrections, asks made again, defects he names), judged first (2026-12-23, the user's lead, for the user). Each kind
 * is counted on its own, so neither takes the other's: on 12-22 a lead's asks took 33 of 64 calls while his angriest
 * stretch waited, and on 12-23, one count for both, his own words passed the asks' limit and one ask was judged all day.
 */
export const DAILY_ASKS_MAX = 32;
/** From this local hour on, calls the asks have not used and no waiting ask needs go to his own words (spareAskCalls). */
export const ASKS_LEND_FROM_HOUR = 20;
/** Asks' calls never lent, for an ask that comes later that evening. */
export const ASKS_KEPT_IN_EVENING = 4;
/**
 * Calls of the asks' share his own words may use now: none before ASKS_LEND_FROM_HOUR, then what is left of it past the
 * asks waiting (ASKS_KEPT_IN_EVENING at least). 2026-12-24 audit: a lead's 96 calls for his words were spent at 23:31 with 12 of his moments waiting,
 * while 16 of the 32 for asks went unused. Pure.
 */
export function spareAskCalls(day: ReflectionState['day'], waitingAsks: number, nowMs: number): number {
  return new Date(nowMs).getHours() < ASKS_LEND_FROM_HOUR ? 0 : Math.max(0, DAILY_ASKS_MAX - (day.asks ?? 0) - Math.max(waitingAsks, ASKS_KEPT_IN_EVENING));
}
/**
 * The day's calls open by the hour, not all at midnight: by local hour h, the share (h + 1 + PACE_AHEAD_HOURS) / 24 of
 * them (2026-12-12 audit: one node spent its day's calls by 08:00 and judged nothing for 16 hours; the next day 13 of
 * the 14 moments it judged were fixed already). A quiet night leaves room to catch up, a busy morning no longer takes
 * the evening's calls.
 */
export const PACE_AHEAD_HOURS = 6;
/** Of `full` calls a day, those open by `nowMs` on the server's clock. Pure. */
export function pacedCalls(full: number, nowMs: number): number {
  const d = new Date(nowMs);
  const hours = d.getHours() + d.getMinutes() / 60;
  return Math.max(0, Math.min(full, Math.ceil(full * (hours + 1 + PACE_AHEAD_HOURS) / 24)));
}
/**
 * Corrections a Main or lead task's chat (the user's own) may get a day from reflections, at most one
 * an hour; what waits is held and goes with the next one (held-corrections.ts). 2026-11-24 audit: at
 * 2 a day, 14 of 16 different corrections about the lead's own chat in 35 minutes were never sent.
 */
export const CHAT_SENDS_PER_DAY_MAX = 12;
export const CHAT_SEND_GAP_MS = 60 * 60_000;
/**
 * One ask or card corrected again only after this long, unless he wrote about it since (2026-11-25 audit:
 * one card was corrected 7 times in 7 hours for the same missing parts, most of them there by then).
 */
export const CARD_CORRECTION_GAP_MS = 6 * 3600_000;
/** Corrections one card gets within the gap: the first, and one more when it was rewritten and still lacks it. */
export const CARD_CORRECTIONS_MAX = 2;
/** Lines kept that a rewrite took out of a guidance. */
export const SET_ASIDE_MAX = 400;
/** How long a rule the reflection's own rewrite dropped is remembered, so one the lead put back stays. */
export const OWN_DROPPED_KEPT_MS = 30 * 24 * 3600_000;
/** Waiting moments remembered (`leftAt`), oldest first to go: far past what a day leaves. */
export const LEFT_KEPT = 2000;
/** Keys of `budgetLeft` kept. */
export const BUDGET_LEFT_KEPT = 200;
/**
 * How long a moment the day's budget left may wait for a call and still get its correction: past it, anger or a long
 * talk is judged for its lesson only (2026-12-13 audit: of
 * the ten one node judged 8 hours or more after they waited, nine were fixed already, each a call spent for nothing,
 * while newer moments waited behind them).
 */
export const LEFT_WAIT_MAX_MS = 8 * 3600_000;
/**
 * A moment whose judge call got no verdict is judged again, at most this many times in all (2026-12-14 audit: three
 * moments whose calls a restart cut were never judged, one of them his anger, so neither corrected nor learned from).
 */
export const JUDGE_TRIES_MAX = 5;
/** Calls his own words get when the judge's answer is refused (unreadable, or quoting what no record holds). */
export const REFUSED_TRIES_MAX = 2;
/**
 * How long a moment waits for its session to be read (its host is offline, its history is not there yet): it costs no
 * try and no call, and past this it is named in the day's record as not judged (review of the 2026-12-23 change: one
 * failed read marked the moment done, without a word).
 */
export const UNREAD_WAIT_MAX_MS = 72 * 3600_000;
/**
 * After a judge call failed, the node judges nothing this long: a model that is down costs a try and a call each
 * JUDGE_PAUSE_MS, never one a pass (review of the 12-14 diff: two hours down spent a day's calls and five moments).
 */
export const JUDGE_PAUSE_MS = 30 * 60_000;
/** A claim still pending this long was cut off (a restart): no pass takes this long. */
export const PENDING_STALE_MS = 15 * 60_000;
/** The verdict a claim reads once its judge call answered: never released, so a restart never acts on it twice. */
export const JUDGED = 'judged';

/**
 * Give a moment whose judge call got no verdict back to later passes, or, past JUDGE_TRIES_MAX,
 * keep it judged as unverified. Answers whether it goes back. `failed`: the model gave no answer. `unread`: its session
 * could not be read, so no call was made: the call is given back and no try counted, for UNREAD_WAIT_MAX_MS.
 */
export async function releaseClaim(nodeId: string, key: string, nowMs = Date.now(), opts: { failed?: boolean; modelDown?: boolean; unread?: boolean; ask?: boolean; max?: number } = {}): Promise<boolean> {
  return updateReflectionState(nodeId, (s) => {
    // A call that failed pauses the node's judging (JUDGE_PAUSE_MS); a claim a restart cut does not.
    if (opts.failed) s.judgeFailedAt = new Date(nowMs).toISOString();
    if (opts.unread) {
      s.day.calls = Math.max(0, s.day.calls - 1);
      if (opts.ask) s.day.asks = Math.max(0, (s.day.asks ?? 0) - 1);
      const since = ((s.unreadSince ??= {})[key] ??= new Date(nowMs).toISOString());
      if (nowMs - Date.parse(since) > UNREAD_WAIT_MAX_MS) { delete s.unreadSince[key]; return false; }
      delete s.seen[key];
      (s.leftAt ??= {})[key] ??= new Date(nowMs).toISOString();
      return true;
    }
    // While every model call fails (model-health.ts), the moment is not what fails: its try is not counted, so a long
    // outage drops no moment unjudged (2026-12-22 audit: nine hours of failed calls left 27 moments on their tries).
    const tries = (s.judgeTries?.[key] ?? 0) + (opts.modelDown ? 0 : 1);
    if (tries >= (opts.max ?? JUDGE_TRIES_MAX)) { if (s.judgeTries) delete s.judgeTries[key]; return false; }
    (s.judgeTries ??= {})[key] = tries;
    // The call stays spent: a call a restart cut may have been billed (review of the 12-14 diff).
    delete s.seen[key];
    // It waits from here, so its age never takes it (candidates.ts reads a waiting moment past the window).
    (s.leftAt ??= {})[key] ??= new Date(nowMs).toISOString();
    return true;
  }, nowMs);
}

/**
 * Claims a restart cut off past PENDING_STALE_MS: `pending` ones (their call never answered) for the pass to release
 * (releaseClaim), `judged` ones (cut after their verdict, before their record) to be said and kept as unverified, and
 * `old` ones, pending since before `tooOldMs` ago: their moment is past the judging window, so a release would judge
 * nothing (2026-12-15 audit: 21 claims an older build left pending since 11-20 were "judged again" and never were).
 */
export async function cutClaims(nodeId: string, nowMs = Date.now(), tooOldMs = Infinity): Promise<{ pending: string[]; judged: string[]; old: string[] }> {
  const s = await readReflectionState(nodeId, nowMs);
  const stale = (verdict: string) => Object.entries(s.seen).filter(([, v]) => v.verdict === verdict && nowMs - Date.parse(v.at) > PENDING_STALE_MS);
  const pending = stale('pending');
  // Aged by its moment when the claim kept it: a moment past the window is never collected again, so one released
  // would be judged by no pass and recorded by none (2026-12-15 audit: released claims never judged again).
  // One the budget left waiting is read however old it is (candidates.ts), so it is given back at any age (review of the
  // 2026-12-23 change: a restart lost a moment that had waited four days).
  const old = (k: string, v: { at: string; momentAt?: string }) => !s.leftAt?.[k] && !(nowMs - Date.parse(v.momentAt ?? v.at) <= tooOldMs);
  return { pending: pending.filter(([k, v]) => !old(k, v)).map(([k]) => k), judged: stale(JUDGED).map(([k]) => k), old: pending.filter(([k, v]) => old(k, v)).map(([k]) => k) };
}

export const stateFileOf = (nodeId: string): string => {
  if (!TASK_ID_RE.test(nodeId)) throw new Error(`Invalid node id: ${nodeId}`);
  return path.join(WALNUT_HOME, 'org-reflection', `${nodeId}.json`);
};

export const localDate = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const datedTexts = (raw: readonly unknown[]): Array<{ at: string; text: string }> =>
  raw.filter((x): x is { at: string; text: string } => !!x && typeof (x as { at?: unknown }).at === 'string' && typeof (x as { text?: unknown }).text === 'string');

function normalize(raw: unknown, nowMs: number): ReflectionState {
  const r = (raw ?? {}) as Partial<ReflectionState>;
  const today = localDate(nowMs);
  return {
    version: 1,
    since: typeof r.since === 'string' ? r.since : new Date(nowMs).toISOString(),
    seen: r.seen && typeof r.seen === 'object' ? r.seen : {},
    ...(Array.isArray(r.limitsToTell) ? { limitsToTell: r.limitsToTell.filter((x): x is string => typeof x === 'string').slice(-50) } : {}),
    ...(Array.isArray(r.limitsRestored) ? { limitsRestored: r.limitsRestored.filter((x): x is string => typeof x === 'string').slice(-500) } : {}),
    ...(Array.isArray(r.setAside) ? { setAside: r.setAside.filter((x: unknown): x is { at: string; text: string } => !!x && typeof (x as { at?: unknown }).at === 'string' && typeof (x as { text?: unknown }).text === 'string').slice(-SET_ASIDE_MAX) } : {}),
    ...(Array.isArray(r.ownRewrote) ? { ownRewrote: datedTexts(r.ownRewrote).slice(-200) } : {}),
    ...(Array.isArray(r.ownDropped) ? { ownDropped: datedTexts(r.ownDropped).slice(-100) } : {}),
    ...(Number.isInteger(r.ownLossUnread) ? { ownLossUnread: r.ownLossUnread } : {}),
    ...(typeof r.lessonsSwept === 'string' ? { lessonsSwept: r.lessonsSwept } : {}),
    ...(Array.isArray(r.lessonsPlaced) ? { lessonsPlaced: r.lessonsPlaced.filter((x): x is string => typeof x === 'string') } : {}),
    ...(Array.isArray(r.droppedOnPurpose) ? { droppedOnPurpose: r.droppedOnPurpose.filter((x: unknown): x is { at: string; text: string; why: string; line?: string } => !!x && ['at', 'text', 'why'].every((k) => typeof (x as Record<string, unknown>)[k] === 'string')) } : {}),
    ...(Array.isArray(r.toldWrong) ? { toldWrong: r.toldWrong.filter((x: unknown): x is NonNullable<ReflectionState['toldWrong']>[number] => !!x && ['date', 'from', 'to'].every((k) => typeof (x as Record<string, unknown>)[k] === 'string') && Array.isArray((x as { items?: unknown }).items)) } : {}),
    ...(r.painCalls && typeof r.painCalls.date === 'string' && Number.isFinite(r.painCalls.n) ? { painCalls: r.painCalls } : {}),
    ...(r.painsAsked && typeof r.painsAsked === 'object' ? { painsAsked: Object.fromEntries(Object.entries(r.painsAsked).filter((x): x is [string, string] => typeof x[1] === 'string')) } : {}),
    ...(r.toldWrongFailed && typeof r.toldWrongFailed.date === 'string' && Number.isFinite(r.toldWrongFailed.n) ? { toldWrongFailed: r.toldWrongFailed } : {}),
    ...(Array.isArray(r.userRemoved) ? { userRemoved: r.userRemoved.filter((x): x is string => typeof x === 'string').slice(-500) } : {}),
    ...(r.judgedFindings && typeof r.judgedFindings === 'object' ? { judgedFindings: Object.fromEntries(Object.entries(r.judgedFindings).filter(([, v]) => !!v && typeof v === 'object' && typeof (v as JudgedFinding).finding?.guidance === 'string' && typeof (v as JudgedFinding).task?.id === 'string')) as Record<string, JudgedFinding> } : {}),
    day: r.day?.date === today && Number.isFinite(r.day.calls) ? r.day : { date: today, calls: 0 },
    written: Array.isArray(r.written) ? r.written.filter((s): s is string => typeof s === 'string') : [],
    removed: Array.isArray(r.removed) ? r.removed.filter((s): s is string => typeof s === 'string') : [],
    skills: r.skills?.date === today && Number.isFinite(r.skills.count) ? r.skills : { date: today, count: 0 },
    ...(typeof r.nightly === 'string' ? { nightly: r.nightly } : {}),
    ...(typeof r.painsNote === 'string' ? { painsNote: r.painsNote } : {}),
    ...(Array.isArray(r.backfilled) ? { backfilled: r.backfilled.filter((s): s is string => typeof s === 'string').slice(-500) } : {}),
    ...(Array.isArray(r.backfillGaveUp) ? { backfillGaveUp: r.backfillGaveUp.filter((s): s is string => typeof s === 'string').slice(-500) } : {}),
    ...(r.merges?.date === today && Number.isFinite(r.merges.count) ? { merges: r.merges } : {}),
    ...(r.compacts?.date === today && Number.isFinite(r.compacts.count) && Number.isFinite(r.compacts.freed) ? { compacts: r.compacts } : {}),
    ...(Array.isArray(r.mergedLessons) ? { mergedLessons: r.mergedLessons.filter((m): m is { lesson: string; line: string } => !!m && typeof m.lesson === 'string' && typeof m.line === 'string').slice(-500) } : {}),
    ...(r.aligned && Array.isArray(r.aligned.rules) ? { aligned: { rules: r.aligned.rules.filter((k): k is string => typeof k === 'string').slice(0, 1000), ...(Number.isFinite(r.aligned.short) ? { short: r.aligned.short } : {}) } } : {}),
    ...(r.aligns?.date === today && Number.isFinite(r.aligns.count) ? { aligns: r.aligns } : {}),
    ...(Array.isArray(r.alignLog) ? { alignLog: r.alignLog.filter((x) => !!x && typeof x.line === 'string').slice(-50) } : {}),
    ...(typeof r.tidyAsked === 'string' ? { tidyAsked: r.tidyAsked } : {}),
    // Each verdict's shape checked: a broken one is dropped (asked again), never read as a pass.
    ...(r.stepChecked && typeof r.stepChecked === 'object' ? { stepChecked: Object.fromEntries(Object.entries(r.stepChecked as Record<string, unknown>).filter(([, v]) => {
      const x = v as { steps?: unknown; why?: unknown; settled?: unknown; against?: unknown; asked?: unknown };
      return !!x && Array.isArray(x.steps) && x.steps.every((st) => typeof st === 'string') && typeof x.why === 'string'
        && (x.asked === undefined || (Array.isArray(x.asked) && x.asked.every((y) => !!y && typeof (y as { step?: unknown }).step === 'string' && typeof (y as { words?: unknown }).words === 'string')))
        && (x.against === undefined || (Array.isArray(x.against) && x.against.every((y) => typeof y === 'string')))
        && (x.settled === undefined || (Array.isArray(x.settled) && x.settled.every((y) => !!y && typeof (y as { step?: unknown }).step === 'string' && typeof (y as { rule?: unknown }).rule === 'string')));
    })) as ReflectionState['stepChecked'] } : {}),
    ...(Array.isArray(r.stepHeld) ? { stepHeld: r.stepHeld.filter((s): s is string => typeof s === 'string').slice(-1000) } : {}),
    ...(Number.isInteger(r.gateVersion) ? { gateVersion: r.gateVersion } : {}),
    ...(r.askFirst && typeof r.askFirst === 'object' ? { askFirst: Object.fromEntries(Object.entries(r.askFirst as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string').slice(-300)) } : {}),
    ...(typeof r.linesChecked === 'string' ? { linesChecked: r.linesChecked } : {}),
    ...(Array.isArray(r.quotedCutTold) ? { quotedCutTold: r.quotedCutTold.filter((k: unknown): k is string => typeof k === 'string').slice(-200) } : {}),
    ...(typeof r.quotedCutAt === 'string' ? { quotedCutAt: r.quotedCutAt } : {}),
    ...(r.guidanceSeen && typeof r.guidanceSeen.at === 'string' && Array.isArray(r.guidanceSeen.lines) ? { guidanceSeen: { at: r.guidanceSeen.at, lines: r.guidanceSeen.lines.filter((x: unknown): x is string => typeof x === 'string').slice(0, 200), ...(Array.isArray(r.guidanceSeen.his) ? { his: r.guidanceSeen.his.filter((x: unknown): x is { key: string; from?: string; date?: string } => !!x && typeof (x as { key?: unknown }).key === 'string').slice(0, 200) } : {}) } } : {}),
    ...(Array.isArray(r.teamWrote) ? { teamWrote: stampsOf(r.teamWrote) } : {}),
    ...(Array.isArray(r.ownWrote) ? { ownWrote: stampsOf(r.ownWrote) } : {}),
    ...(Array.isArray(r.lostTold) ? { lostTold: r.lostTold.filter((t: unknown): t is { at: string; text: string; again?: boolean } => !!t && typeof (t as { at?: unknown }).at === 'string' && typeof (t as { text?: unknown }).text === 'string').slice(-100) } : {}),
    ...(Array.isArray(r.linesHeldTold) ? { linesHeldTold: r.linesHeldTold.filter((s): s is string => typeof s === 'string').slice(-500) } : {}),
    ...(r.leftAt && typeof r.leftAt === 'object' ? { leftAt: Object.fromEntries(Object.entries(r.leftAt as Record<string, unknown>)
      .filter((e): e is [string, string] => typeof e[1] === 'string' && nowMs - Date.parse(e[1]) < SEEN_KEEP_MS).slice(-LEFT_KEPT)) } : {}),
    ...(r.judgeTries && typeof r.judgeTries === 'object' ? { judgeTries: Object.fromEntries(Object.entries(r.judgeTries as Record<string, unknown>)
      .filter((e): e is [string, number] => Number.isInteger(e[1])).slice(-BUDGET_LEFT_KEPT)) } : {}),
    ...(typeof r.judgeFailedAt === 'string' ? { judgeFailedAt: r.judgeFailedAt } : {}),
    ...(r.unreadSince && typeof r.unreadSince === 'object' ? { unreadSince: Object.fromEntries(Object.entries(r.unreadSince as Record<string, unknown>)
      .filter((e): e is [string, string] => typeof e[1] === 'string' && nowMs - Date.parse(e[1]) < SEEN_KEEP_MS).slice(-LEFT_KEPT)) } : {}),
    ...(typeof r.readTo === 'string' && Number.isFinite(Date.parse(r.readTo)) ? { readTo: r.readTo } : {}),
    ...(Number.isInteger(r.limitsUnread) ? { limitsUnread: r.limitsUnread } : {}),
    ...(r.lostAsks && typeof r.lostAsks === 'object' ? { lostAsks: Object.fromEntries(Object.entries(r.lostAsks as Record<string, unknown>)
      .filter(([, v]) => !!v && typeof (v as { key?: unknown }).key === 'string' && typeof (v as { at?: unknown }).at === 'string' && Array.isArray((v as { value?: unknown }).value))) as ReflectionState['lostAsks'] } : {}),
    ...(Array.isArray(r.heldNoted) ? { heldNoted: r.heldNoted.filter((s): s is string => typeof s === 'string').slice(-1000) } : {}),
    ...(Array.isArray(r.covered) ? { covered: r.covered.filter((s): s is string => typeof s === 'string').slice(-1000) } : {}),
    ...(r.coveredBy && typeof r.coveredBy === 'object' ? { coveredBy: Object.fromEntries(Object.entries(r.coveredBy as Record<string, unknown>)
      .filter((e): e is [string, string] => typeof e[1] === 'string').slice(-1000)) } : {}),
    ...(typeof r.coveredChecked === 'string' ? { coveredChecked: r.coveredChecked } : {}),
    ...(r.coveredFailed && typeof r.coveredFailed === 'object' && typeof (r.coveredFailed as { date?: unknown }).date === 'string' && Number.isInteger((r.coveredFailed as { n?: unknown }).n)
      ? { coveredFailed: { date: (r.coveredFailed as { date: string }).date, n: (r.coveredFailed as { n: number }).n } } : {}),
    ...(typeof r.callsFrom === 'string' ? { callsFrom: r.callsFrom } : {}),
    ...(Array.isArray(r.held) ? { held: r.held.filter((h): h is HeldCorrection => !!h && typeof h.taskId === 'string' && typeof h.at === 'string' && typeof h.text === 'string' && typeof h.date === 'string' && typeof h.entryAt === 'string').slice(-100) } : {}),
    ...(typeof r.wordsFrom === 'string' ? { wordsFrom: r.wordsFrom } : {}),
    ...(r.wordsRead && typeof r.wordsRead === 'object' ? { wordsRead: Object.fromEntries(Object.entries(r.wordsRead).filter(([, v]) => !!v && typeof v.as === 'string' && nowMs - Date.parse(v.at) < WORDS_READ_KEPT_MS)) } : {}),
    ...(Array.isArray(r.sent) ? { sent: (r.sent as SentCorrection[]).filter((x) => !!x && typeof x.taskId === 'string' && typeof x.title === 'string' && typeof x.at === 'string' && typeof x.text === 'string' && Number.isInteger(x.looks)) } : {}),
    ...(typeof r.lastChatSendAt === 'string' ? { lastChatSendAt: r.lastChatSendAt } : {}),
    ...(r.cardCorrection && typeof r.cardCorrection === 'object' ? { cardCorrection: Object.fromEntries(Object.entries(r.cardCorrection as Record<string, unknown>)
      .filter(([, v]) => !!v && typeof (v as { text?: unknown }).text === 'string' && Number.isFinite((v as { n?: unknown }).n)).slice(-200)) as ReflectionState['cardCorrection'] } : {}),
    ...(r.cardCorrected && typeof r.cardCorrected === 'object' ? { cardCorrected: Object.fromEntries(Object.entries(r.cardCorrected as Record<string, unknown>)
      .filter((e): e is [string, string] => typeof e[1] === 'string' && nowMs - Date.parse(e[1]) < CARD_CORRECTION_GAP_MS * 4)) } : {}),
    ...(r.backfillTries && typeof r.backfillTries === 'object' ? { backfillTries: Object.fromEntries(Object.entries(r.backfillTries).filter(([, n]) => Number.isFinite(n))) } : {}),
    ...(r.backfillGaveUpOn && typeof r.backfillGaveUpOn === 'object' ? { backfillGaveUpOn: Object.fromEntries(Object.entries(r.backfillGaveUpOn as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string').slice(-500)) } : {}),
    ...(r.backfillRetried && typeof r.backfillRetried === 'object' ? { backfillRetried: Object.fromEntries(Object.entries(r.backfillRetried as Record<string, unknown>).filter((e): e is [string, number] => Number.isFinite(e[1])).slice(-500)) } : {}),
    ...(Array.isArray(r.compactedAway) ? { compactedAway: stampsOf(r.compactedAway) } : {}),
    ...(Array.isArray(r.backfillCarried) ? { backfillCarried: (r.backfillCarried as unknown[]).filter((x): x is NonNullable<ReflectionState['backfillCarried']>[number] => !!x && typeof (x as { text?: unknown }).text === 'string' && typeof (x as { date?: unknown }).date === 'string' && typeof (x as { own?: unknown }).own === 'boolean'
      && ((x as { said?: unknown }).said === undefined || (typeof (x as { said: { quote?: unknown } }).said.quote === 'string' && typeof (x as { said: { task?: unknown } }).said.task === 'string'))).slice(-2 * BACKFILL_CARRIED_MAX) } : {}),
  };
}

export async function readReflectionState(nodeId: string, nowMs = Date.now()): Promise<ReflectionState> {
  return normalize(await readJsonFile<unknown>(stateFileOf(nodeId), null), nowMs);
}

/** Read-modify-write under the file lock; old seen keys are dropped. Returns what `fn` returned. */
export async function updateReflectionState<T>(nodeId: string, fn: (s: ReflectionState) => T, nowMs = Date.now()): Promise<T> {
  let out!: T;
  await updateJsonFile<unknown>(stateFileOf(nodeId), null, (raw) => {
    const s = normalize(raw, nowMs);
    for (const [k, v] of Object.entries(s.seen)) if (nowMs - Date.parse(v.at) > SEEN_KEEP_MS) delete s.seen[k];
    out = fn(s);
    return s;
  });
  return out;
}

/** Today's judge calls spent on his own words. Pure. */
export const hisCalls = (day: ReflectionState['day']): number => Math.max(0, day.calls - (day.asks ?? 0));

/**
 * Claim one candidate before judging it, in one write: one call from today's budget of its kind (`ask`), and the key
 * marked seen (`pending`), so a pass that fails or a restart after the send never judges or sends it
 * again. 'seen' when another pass claimed it, 'budget' when today's calls are spent.
 */
export async function claimCandidate(
  nodeId: string, key: string, nowMs = Date.now(), max = DAILY_CALLS_MAX, opts: { free?: boolean; ask?: boolean; momentAt?: string; folded?: readonly string[] } = {},
): Promise<'ok' | 'seen' | 'budget'> {
  return updateReflectionState(nodeId, (s) => {
    if (s.seen[key]) return 'seen';
    // A check with no model call (wrong_language) spends nothing of the budget.
    if (!opts.free) {
      if ((opts.ask ? s.day.asks ?? 0 : hisCalls(s.day)) >= max) return 'budget';
      s.day.calls++;
      if (opts.ask) s.day.asks = (s.day.asks ?? 0) + 1;
    }
    s.seen[key] = { at: new Date(nowMs).toISOString(), verdict: 'pending', ...(opts.momentAt ? { momentAt: opts.momentAt } : {}) };
    // The messages judged with it in the same call are claimed with it.
    for (const k of opts.folded ?? []) s.seen[k] ??= { ...s.seen[key]! };
    // `leftAt` stays until the verdict is recorded: a call that fails or is cut gives the moment back as one that waits.
    return 'ok';
  }, nowMs);
}

/**
 * The moments this pass leaves unjudged for want of a call, as they stand now (`day.budgetLeft`): each stays unseen and
 * keeps when it first waited (`leftAt`), so a later pass judges it, however old it gets. `said` is what the day's record
 * says of them; answers whether that changed since it was last said today. `cleared`: moments an earlier pass left are
 * judged now, which is said on a day whose record named none yet too.
 */
export async function recordBudgetLeft(nodeId: string, left: readonly string[], said: string, nowMs = Date.now(), cleared = false): Promise<boolean> {
  const had = (await readReflectionState(nodeId, nowMs)).day;
  if (!left.length && !had.budgetLeftCount && !had.leftSaid) return cleared;
  return updateReflectionState(nodeId, (s) => {
    s.day.budgetLeft = left.slice(0, BUDGET_LEFT_KEPT);
    s.day.budgetLeftCount = left.length;
    if (left.length) for (const k of left) (s.leftAt ??= {})[k] ??= new Date(nowMs).toISOString();
    const changed = (s.day.leftSaid ?? '') !== said;
    if (said) s.day.leftSaid = said; else delete s.day.leftSaid;
    return changed;
  }, nowMs);
}

/** Mark keys seen with no judge call (a candidate the second look dropped). */
export async function markSeen(nodeId: string, keys: readonly string[], verdict: string, nowMs = Date.now()): Promise<void> {
  if (!keys.length) return;
  await updateReflectionState(nodeId, (s) => {
    for (const k of keys) s.seen[k] ??= { at: new Date(nowMs).toISOString(), verdict };
  }, nowMs);
}

/** Take one of today's corrections to a Main or lead task's chat, kept on that task's own state; false when spent or sent less than an hour ago. */
export async function takeChatSend(targetId: string, nowMs = Date.now(), max = CHAT_SENDS_PER_DAY_MAX): Promise<boolean> {
  return updateReflectionState(targetId, (s) => {
    if ((s.day.chatSends ?? 0) >= max) return false;
    if (s.lastChatSendAt && nowMs - Date.parse(s.lastChatSendAt) < CHAT_SEND_GAP_MS) return false;
    s.day.chatSends = (s.day.chatSends ?? 0) + 1;
    s.lastChatSendAt = new Date(nowMs).toISOString();
    return true;
  }, nowMs);
}

/** A chat send taken at `nowMs` that did not go: given back, so the chat's next correction need not wait the hour. */
export async function giveBackChatSend(targetId: string, nowMs: number): Promise<void> {
  await updateReflectionState(targetId, (s) => {
    if (s.lastChatSendAt !== new Date(nowMs).toISOString()) return;
    delete s.lastChatSendAt;
    s.day.chatSends = Math.max(0, (s.day.chatSends ?? 1) - 1);
  }, nowMs);
}

/** Take one of today's skill writes; false when spent. */
export async function takeSkillWrite(nodeId: string, nowMs = Date.now()): Promise<boolean> {
  return updateReflectionState(nodeId, (s) => {
    if (s.skills.count >= SKILLS_PER_DAY_MAX) return false;
    s.skills.count++;
    return true;
  }, nowMs);
}

/**
 * The reflection's own write moves the guidance mark with it (records.ts addGuidance, replaceGuidanceLines): what
 * it took out itself is never named to the node as lost (guidance-lost.ts). No mark yet: nothing to move. The line it
 * wrote is stamped (`ownWrote`), so its compaction does not say it shorter again within OWN_LINE_KEPT_MS (2026-12-09
 * audit: one pass merged a merge's output twice more, and a lesson written 35 minutes before was said shorter).
 */
export async function applyOwnGuidanceWrite(nodeId: string, removed: readonly string[], added: readonly string[], nowMs = Date.now()): Promise<void> {
  const norm = (t: string) => t.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const out = new Set(removed.map(norm));
  // No state yet: nothing to move or stamp, nothing written.
  if (!(await readJsonFile<unknown>(stateFileOf(nodeId), null))) return;
  // Only these fields, the rest of the file as it is: a write here runs no day's normalization (which would reset a
  // day's counters by another clock).
  await updateJsonFile<unknown>(stateFileOf(nodeId), null, (raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const r = raw as { guidanceSeen?: { at?: unknown; lines?: unknown }; ownWrote?: unknown };
    const at = new Date(nowMs).toISOString();
    const gone = new Set(removed.map(normalizeForQuote));
    const keys = added.map(normalizeForQuote);
    const live = stampsOf(Array.isArray(r.ownWrote) ? r.ownWrote : []).filter((x) => Date.parse(x.at) > nowMs - OWN_LINE_KEPT_MS && !gone.has(x.key) && !keys.includes(x.key));
    r.ownWrote = [...live, ...keys.map((key) => ({ key, at }))].slice(-200);
    const seen = r.guidanceSeen;
    if (seen && Array.isArray(seen.lines)) {
      const lines = seen.lines.filter((l): l is string => typeof l === 'string');
      const kept = lines.filter((l) => !out.has(norm(l)));
      // A line the mark holds already is not added twice (a put-back line: review of the 12-15 diff).
      const had = new Set(kept.map(norm));
      r.guidanceSeen = { ...seen, lines: [...kept, ...added.filter((l) => !had.has(norm(l)))].slice(-200) };
    }
    return raw;
  });
}

/** Stamped keys as a state file holds them, the malformed left out. Pure. */
function stampsOf(raw: readonly unknown[]): Array<{ key: string; at: string }> {
  return raw.filter((t): t is { key: string; at: string } => !!t && typeof (t as { key?: unknown }).key === 'string' && typeof (t as { at?: unknown }).at === 'string').slice(-200);
}

/**
 * How long a line the node wrote or put back is left as it is by the reflection's compaction and merges: as long as a
 * waiting lesson is kept for room (guidance-merge.ts BACKFILL_DAYS), so no lesson falls out while a kept line holds the room.
 */
export const TEAM_LINE_KEPT_MS = 7 * 24 * 3600_000;
/**
 * The hold of a merge while the file holds its most lines (records.ts GUIDANCE_LINES_MAX), and of the compaction while
 * lessons wait: two hours, enough not to undo a tidy still under way. A full file takes no new line, so a lesson goes
 * in only by a merge; a
 * week's hold on every line the node touched left no line to merge into (2026-12-18, a lead: the node's daily tidy
 * stamped 13 of 15 lines, and every lesson of the week was not added). Lines holding the user's own words, his own
 * lines (no source note) and lines his rule let through stay as they are whatever the hold. It was a day at first: on the
 * lead's live file the node's daily tidy wrote six lines again each morning before the day had passed, so no line was
 * ever free (2026-12-18, after the fix went live).
 */
export const TEAM_LINE_KEPT_FULL_MS = 2 * 3600_000;
/**
 * How long a line the compaction said shorter for waiting lessons is no node's line when put back word for word: the
 * node may write it again, but it buys no hold, so the next pass may say it shorter again (2026-12-18, Walnut VP:
 * "a compacted line is not put back as it was for a while"). A node that puts back a line in other words holds it.
 */
export const PUT_BACK_UNHELD_MS = 14 * 24 * 3600_000;
/**
 * Waiting lessons kept whole on the state past the records read every pass (backfillCarried): guidance-merge.ts
 * carryWaiting trims to it, his words kept first, and says so; reading the state bounds it only at twice that.
 */
export const BACKFILL_CARRIED_MAX = 300;

/**
 * Lines the node wrote or put back (normalized), stamped now. A key already noted keeps its first time: the same
 * line noted pass after pass (a note that could not go leaves the mark where it was) is no new write (review).
 */
export async function noteTeamWrote(nodeId: string, keys: readonly string[], nowMs: number): Promise<void> {
  const at = new Date(nowMs).toISOString();
  await updateReflectionState(nodeId, (s) => {
    const live = (s.teamWrote ?? []).filter((x) => Date.parse(x.at) > nowMs - TEAM_LINE_KEPT_MS);
    const known = new Set(live.map((x) => x.key));
    s.teamWrote = [...live, ...keys.filter((k) => !known.has(k)).map((key) => ({ key, at }))].slice(-200);
  }, nowMs);
}

/**
 * The lines (normalized) the node wrote or put back in the last TEAM_LINE_KEPT_MS, and, given the file's lines now,
 * those that came in since the mark (a line put back during this pass, before the next pass notes it; review).
 * The reflection's own writes move the mark as they happen (applyOwnGuidanceWrite), so they are never among them. Pure.
 */
export function teamKeptLines(s: Pick<ReflectionState, 'teamWrote' | 'guidanceSeen' | 'compactedAway'>, nowMs: number, lines: readonly string[] = [], full = false): Set<string> {
  const hold = full ? TEAM_LINE_KEPT_FULL_MS : TEAM_LINE_KEPT_MS;
  const out = new Set((s.teamWrote ?? []).filter((x) => Date.parse(x.at) > nowMs - hold).map((x) => x.key));
  if (s.guidanceSeen) {
    const seen = new Set(s.guidanceSeen.lines.map(normalizeForQuote));
    for (const l of lines) if (!seen.has(normalizeForQuote(l))) out.add(normalizeForQuote(l));
  }
  // A line the compaction said shorter, put back word for word lately, holds nothing (PUT_BACK_UNHELD_MS).
  for (const x of s.compactedAway ?? []) if (Date.parse(x.at) > nowMs - PUT_BACK_UNHELD_MS) out.delete(x.key);
  return out;
}

/**
 * How long a line the reflection itself wrote or rewrote is left as it is by its compaction: a day, so a line is said
 * shorter at most once a day. Not a week as a node's own line: the reflection writes up to six lines and a dozen edits
 * a day into a list of fifteen, and a week's hold would leave the compaction nothing to make room in (review of the
 * 12-09 fix: on the audited node at least 11 of 15 lines would have been held while 17 lessons waited).
 */
export const OWN_LINE_KEPT_MS = 24 * 3600_000;

/** The lines (normalized) the reflection wrote or rewrote in the last OWN_LINE_KEPT_MS: its compaction leaves them as they are. Pure. */
export function ownRecentLines(s: Pick<ReflectionState, 'ownWrote'>, nowMs: number): Set<string> {
  return new Set((s.ownWrote ?? []).filter((x) => Date.parse(x.at) > nowMs - OWN_LINE_KEPT_MS).map((x) => x.key));
}

/** Kept per node: past it the oldest are looked at no more. */
const SENT_KEPT = 60;
/** Keep corrections that went, to be looked at again (follow-up.ts). */
export async function noteSent(nodeId: string, items: readonly Omit<SentCorrection, 'looks'>[], nowMs: number): Promise<void> {
  if (items.length) await updateReflectionState(nodeId, (s) => { s.sent = [...(s.sent ?? []), ...items.map((x) => ({ ...x, looks: 0 }))].slice(-SENT_KEPT); }, nowMs);
}

/** A card's place, by which its corrections are counted (cardCorrected, cardCorrection): its task and its thread. */
export const cardKeyOf = (taskId: string, threadId?: string): string => `${taskId}:${threadId ?? ''}`;
