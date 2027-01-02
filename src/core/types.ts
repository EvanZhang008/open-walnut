export { EXPERIMENTAL_FEATURES, EXPERIMENT_CATEGORIES, EVERY_EXPERIMENT, everyExperimentOn, experimentalEnabled, experimentCategory, experimentSummary, needsThreads, runExperimentIds, THREADS_EXPERIMENT, threadsExperimentOn } from './experimental.js';
export type { ExperimentalFlags, ExperimentalFeatureId } from './experimental.js';
export { INBOX_PROJECT, isInboxProject, projectOrInbox } from './inbox-project.js';
import { SESSION_EFFORT_IDS, type SessionEffort } from './session-effort.js';
import type { StatusReport, TaskBrief, UserStatus } from './user-status.js';
import type { TaskResultReport, TaskReviewScore } from './peers/structured-reply.js';
import type { AskAnswer, AskAnswerWithdrawal } from './same-ask.js';
import type { EndCause } from './sessions/end-cause.js';
export type TaskStatus = 'todo' | 'in_progress' | 'done';
/**
 * The one state field. WAITING (added 0.5.2) is a task set aside until something
 * happens: a trigger fire, a message, or its optional `wait_until` time. Any new
 * turn on it goes IN_PROGRESS and hands back as usual; the turn that set it ends
 * without a hand-back. It is a status, not a board tier: the task stays where it
 * is pinned. Older clients must treat an unknown phase as TODO (`status` is the
 * stable 3-state projection and says 'todo' for it).
 */
export type TaskPhase =
  | 'TODO'
  | 'WAITING'
  | 'IN_PROGRESS'
  | 'NEED_ACTION'
  | 'COMPLETE';
/**
 * How long a task waits when it enters WAITING without a `wait_until` of its
 * own: a snooze is never silent forever by default, so a trigger that never
 * fires still hands the task back. An explicit time (shorter or longer) or an
 * explicit empty value (wait until something happens) wins. Shared with the
 * web through the `@open-walnut/core` alias so the optimistic row shows the
 * same clock the server stores.
 * The default is short because a new trigger is unproven, and the clock is what
 * finds out when it does not work. Four hours, not a day or more: a pipeline, a
 * deploy or a review mostly lands within hours, a park that was wrong is back on
 * the user's list the same half day, and it matches the 4-hour re-check of an
 * ask (sessions/needs-recheck.ts).
 */
export const DEFAULT_WAIT_HOURS: number = 4;
export const DEFAULT_WAIT_MS = DEFAULT_WAIT_HOURS * 3_600_000;
/** The default clock in words, for labels ("4 hours"). */
export const DEFAULT_WAIT_LABEL = `${DEFAULT_WAIT_HOURS} hour${DEFAULT_WAIT_HOURS === 1 ? '' : 's'}`;
export function defaultWaitUntil(nowMs: number = Date.now()): string {
  return new Date(nowMs + DEFAULT_WAIT_MS).toISOString();
}
export type TaskPriority = 'immediate' | 'important' | 'backlog' | 'none';
/** One pin of a task to an Org node (Task.org_pins). */
export interface OrgPin {
  /** `main`, or `project:<key>` for a VP's node (the Org page's row key). */
  node: string;
  at: string;
  by?: 'human' | 'agent' | `task:${string}`;
  by_name?: string;
}

/** A task's place in the org above the work (Task.org_role). */
export type OrgRole = 'main' | 'lead' | 'router';
/** The user's choice of whether a task is a Director under its VP on the Org page (Task.director). */
export type DirectorChoice = 'yes' | 'no';
/** Canonical list of valid priority values — use for runtime validation. */
export const VALID_PRIORITIES: readonly TaskPriority[] = ['immediate', 'important', 'backlog', 'none'] as const;

/**
 * Tag on every task the external-session importer minted for a session that was
 * started outside Walnut. It is the task's "imported" TYPE, not a label: the UI
 * shows it as an Imported pill, the import tick auto-completes such a task once
 * its session has been idle for a while, and the first message anyone sends to
 * the session removes the tag (the task is adopted and leaves the imported type).
 * Shared with the web through the `@open-walnut/core` alias.
 */
export const EXTERNAL_SESSION_IMPORT_TAG = 'walnut:external-sessions';

/** True for a task the importer still owns (see EXTERNAL_SESSION_IMPORT_TAG). */
export function isExternalImportTask(task: { tags?: string[] | undefined }): boolean {
  return (task.tags ?? []).includes(EXTERNAL_SESSION_IMPORT_TAG);
}

/**
 * Tag on an imported task whose session a plugin named as a run of its own program (plugin API
 * `sessionImports.include`), while nobody has written to it. The run is that program's work and
 * nobody asked for it: with no real ask it reads Waiting on the program, never To read or Needs
 * you (user-status.ts), and no VP or Main hears its edges (sessions/org-follow.ts). The tag is the
 * fact, so a claim that ends or a restart changes nothing; a person's message into the session
 * removes it with EXTERNAL_SESSION_IMPORT_TAG (adoptImportedTask), and from then on it is a regular
 * task, while any other message Walnut runs the session for takes the run over and keeps it the
 * program's (PLUGIN_RUN_TAG; phase.ts adoptOnInput). It counts only beside EXTERNAL_SESSION_IMPORT_TAG (isProgramRunTask): a task whose
 * importer tag went another way (a tag list replaced by hand) is a regular task, and a leftover
 * PROGRAM_RUN_TAG alone is inert. A `walnut:*` machine tag: no pill on any client (tag-display-rules.ts).
 */
export const PROGRAM_RUN_TAG = 'walnut:program-run';

/**
 * Tag on a task a plugin's job runs as its own program's run inside Walnut, while nobody but that
 * program has written to it: the job creates the task with it in `tags` (a caller that is not a
 * session; sessions/plugin-run.ts). It reads and reports exactly like an imported program run
 * (isProgramRunTask). Only a person's own message removes it (phase.ts inputAdoptsPluginRun);
 * another task's message, Walnut's own sends and the program's own sends do not. Only the create and
 * those paths change it: every other tag write (task_update tags, a set_tags replay) keeps it as it
 * was (keepPluginRunMarker). A `walnut:*` machine tag: no pill on any client (tag-display-rules.ts).
 */
export const PLUGIN_RUN_TAG = 'walnut:plugin-run';

/** The tag sets that mark a program's run (isProgramRunTask): a task carrying every tag of one is one.
 *  One kind per entry; the importer's idle sweep queries each (external-session-import.ts). */
export const PROGRAM_RUN_MARKERS: ReadonlyArray<readonly string[]> = [
  [PLUGIN_RUN_TAG],
  [PROGRAM_RUN_TAG, EXTERNAL_SESSION_IMPORT_TAG],
];

/** True for a program's run nobody else has written to: an imported one (PROGRAM_RUN_TAG beside
 *  EXTERNAL_SESSION_IMPORT_TAG) or one a plugin's job runs in Walnut (PLUGIN_RUN_TAG). Every reader
 *  asks this one helper, which reads PROGRAM_RUN_MARKERS only. */
export function isProgramRunTask(task: { tags?: string[] | undefined }): boolean {
  const tags = task.tags ?? [];
  return PROGRAM_RUN_MARKERS.some((marker) => marker.every((tag) => tags.includes(tag)));
}

/** True for a task that carries PLUGIN_RUN_TAG (a program run a plugin's job runs in Walnut). */
export function isPluginRunTask(task: { tags?: string[] | undefined }): boolean {
  return (task.tags ?? []).includes(PLUGIN_RUN_TAG);
}

/**
 * `after` (a tag write's result) with PLUGIN_RUN_TAG as it was in `before`: a tag write never puts
 * the marker on or takes it off (only a program's create, its takeover and adoption do, with their own permit).
 */
export function keepPluginRunMarker(before: readonly string[] | undefined, after: readonly string[] | undefined): string[] {
  return withPluginRunMarker(after, (before ?? []).includes(PLUGIN_RUN_TAG));
}

/** `tags` with PLUGIN_RUN_TAG present exactly when `on`. */
export function withPluginRunMarker(tags: readonly string[] | undefined, on: boolean): string[] {
  const rest = (tags ?? []).filter((t) => t !== PLUGIN_RUN_TAG);
  return on ? [...rest, PLUGIN_RUN_TAG] : rest;
}
export type TaskSource = string;

/** Outcome of one quick-parse leg: answered, errored or timed out, or not run at all. */
export type LegStatus = 'ok' | 'failed' | 'skipped';

/**
 * Which quick-parse legs answered. `classify` is the fast classifier leg (tier,
 * priority, project); `dates` is the LLM leg (dates, and tier/priority when the
 * classifier is not configured). Additive: a client that sees no `legs` must never
 * read a missing field as "Walnut changed its mind", because a failed leg still
 * answers 200 with fewer fields.
 */
export interface QuickTaskParseLegs {
  classify: LegStatus;
  dates: LegStatus;
}

export interface QuickTaskParse {
  title: string;
  due_date?: string;
  start_date?: string;
  /** End of the working block ("3-5pm" → start+end). Only meaningful with start_date. */
  end_date?: string;
  pinTier?: string;  // built-in 'focus' | 'satellite' | 'wait', or a custom tier id ('ct_*')
  priority?: Exclude<TaskPriority, 'none'>;
  /** Target project. Omitted/empty = Inbox. */
  project?: string;
  /** True when `project` is a name the model invented (not in the known list) —
   *  the confirm UI badges it so the user knows a new project will be created. */
  project_is_new?: boolean;
  /** Per-leg outcome of this parse (see QuickTaskParseLegs). Omitted by older servers. */
  legs?: QuickTaskParseLegs;
}

// ── Pin tier routing policy ───────────────────────────────────────────────
// What belongs in which tier. Single source of truth: the quick-task PROMPT
// builds its pinTier rule from this, and the UI shows the same wording as the
// tier tooltips — so the AI's guess and the human's mental model can't drift.
//
// The deliberate asymmetry: only urgent/soon work gets pinned at all. The
// pinned area is a small working set the user actually looks at, so anything
// low-priority or far-off stays OUT of it (no tier) and lives in the task list
// below. Over-pinning is what made the old Focus tier useless.
export interface PinTierPolicyEntry {
  tier: 'focus' | 'satellite' | 'wait';
  /** Short label shown in pickers. */
  label: string;
  /** One-line "what goes here", shown as the tier's tooltip. */
  guidance: string;
}

export const PIN_TIER_POLICY: readonly PinTierPolicyEntry[] = [
  {
    tier: 'focus',
    label: 'Focus',
    guidance: 'Super important and urgent — work on it now.',
  },
  {
    tier: 'satellite',
    label: 'Satellite',
    guidance: 'Needs doing soon — lower priority than Focus, or due within about a week.',
  },
  {
    tier: 'wait',
    label: 'Parked',
    guidance: 'Parked — pinned but set aside for now: someday work, or work waiting on something. A board shelf, not a status: a Waiting task stays in its own section.',
  },
] as const;

/** The "leave it unpinned" half of the policy — no tier is a real answer. */
export const PIN_TIER_NONE_GUIDANCE =
  'Not worth tracking in the pinned working set at all — leave it unpinned.';

/**
 * Built-in tiers that no longer exist, each with the tier that took its place.
 * `backlog` (2026-08 to 2026-10) was "someday work you still want pinned", which
 * is what Parked holds now. The value still arrives from stored rows written
 * before the one-time migration (task-db.ts v13), from a replica or a plugin
 * pull on an older build, from a phone app that has not updated, and from a
 * session whose prompt still names it, so every reader and writer folds it
 * through migrateFocusTier instead of treating it as unknown.
 */
export const RETIRED_PIN_TIERS: Readonly<Record<string, 'focus' | 'satellite' | 'wait'>> = {
  backlog: 'wait',
};

/** A stored or requested tier with retired names folded onto their successors. */
export function migrateFocusTier<T extends string | undefined | null>(tier: T): T | 'focus' | 'satellite' | 'wait' {
  if (typeof tier !== 'string') return tier;
  return RETIRED_PIN_TIERS[tier] ?? tier;
}

/**
 * Built-in tier ids no surface offers or draws any more, though every reader, writer and the
 * wire still accept and store them for backward compatibility. The board offers only Focus and
 * Satellite; retired from display are Parked (`wait`), plus every name RETIRED_PIN_TIERS
 * folds into it. Older clients, the phone app, plugins and agents may keep writing `wait`, so
 * PIN_TIER_POLICY, RETIRED_PIN_TIERS and migrateFocusTier keep it; only what is RECOMMENDED
 * (the quick-task prompt and classifier) and what a board DRAWS read the two exports below.
 * This is the board shelf, never the WAITING phase.
 */
export const DISPLAY_RETIRED_PIN_TIERS: ReadonlySet<string> = new Set(['wait', ...Object.keys(RETIRED_PIN_TIERS)]);

/** The built-in tiers offered and recommended: PIN_TIER_POLICY less the display-retired ones. */
export const OFFERED_PIN_TIER_POLICY: readonly PinTierPolicyEntry[] =
  PIN_TIER_POLICY.filter((entry) => !DISPLAY_RETIRED_PIN_TIERS.has(entry.tier));

/** The tier a stored or proposed tier is drawn in: a display-retired one reads Satellite. */
export function displayPinTier<T extends string | undefined | null>(tier: T): T | 'satellite' {
  return typeof tier === 'string' && DISPLAY_RETIRED_PIN_TIERS.has(tier) ? 'satellite' : tier;
}

// ── Session model registry ────────────────────────────────────────────────
// Single source of truth for the set of selectable Claude Code session models.
// Both backend (CLI --model mapping, web RPC allowlist) and frontend (picker,
// settings dropdown) derive from this — adding a new model means one edit here.
//
// Walnut passes only the SHORT alias (e.g. 'fable', 'fable[1m]') to `claude
// --model`; the CLI resolves it to a full Bedrock ID via ~/.claude/settings.json.
// NOTE: opus/sonnet/haiku are built-in CLI aliases that resolve unconditionally.
// `fable` is NOT built-in — it resolves only because ANTHROPIC_DEFAULT_FABLE_MODEL
// is set in settings.json. If that env var is missing on a host (e.g. a remote
// daemon host), `fable` will fail there while the other three keep working.
export type SessionModelFamily = 'opus' | 'sonnet' | 'haiku' | 'fable';
export interface SessionModelEntry {
  /** Picker / config alias, e.g. 'fable-1m'. */
  id: string;
  /** Display label, e.g. 'Fable 1M'. */
  label: string;
  /** Dropdown description. */
  description: string;
  /** Value passed to `claude --model`, e.g. 'fable[1m]'. */
  cliModel: string;
  family: SessionModelFamily;
  /** Whether this entry uses the 1M extended context window. */
  is1m: boolean;
}
export const SESSION_MODELS: readonly SessionModelEntry[] = [
  { id: 'opus',      label: 'Opus',      description: 'Most capable',      cliModel: 'opus',       family: 'opus',   is1m: false },
  { id: 'opus-1m',   label: 'Opus 1M',   description: '1M context window', cliModel: 'opus[1m]',   family: 'opus',   is1m: true  },
  { id: 'sonnet',    label: 'Sonnet',    description: 'Balanced',          cliModel: 'sonnet',     family: 'sonnet', is1m: false },
  { id: 'sonnet-1m', label: 'Sonnet 1M', description: '1M context window', cliModel: 'sonnet[1m]', family: 'sonnet', is1m: true  },
  { id: 'haiku',     label: 'Haiku',     description: 'Fastest',           cliModel: 'haiku',      family: 'haiku',  is1m: false },
  { id: 'fable',     label: 'Fable',     description: 'Fast & capable',    cliModel: 'fable',      family: 'fable',  is1m: false },
  { id: 'fable-1m',  label: 'Fable 1M',  description: '1M context window', cliModel: 'fable[1m]',  family: 'fable',  is1m: true  },
] as const;
/** alias id → CLI --model value. Derived from SESSION_MODELS. */
export const SESSION_MODEL_CLI_MAP: Record<string, string> =
  Object.fromEntries(SESSION_MODELS.map((m) => [m.id, m.cliModel]));
/** Set of valid picker/config alias ids — use for runtime allowlist validation. */
export const VALID_SESSION_MODEL_IDS: ReadonlySet<string> =
  new Set(SESSION_MODELS.map((m) => m.id));
/** Distinct model families — used by raw-model-string parsers (formatModelName, etc.). */
export const SESSION_MODEL_FAMILIES: readonly SessionModelFamily[] = ['opus', 'sonnet', 'haiku', 'fable'] as const;
// NOTE: there is intentionally NO default session/CLI model constant. "Auto" means
// Walnut passes no --model and Claude Code resolves its own settings-layer default.
// A session's model is a runtime (picker) choice, never a Walnut config-time default.

// NOTE: Codex (engine='codex') has NO hard-coded model catalog by design —
// models/modes are discovered at runtime from ACP capabilities. See
// docs/plan/coding-agent-acp-provider.md.

// ── Reasoning effort: the registry lives in session-effort.ts (no imports, so the
// history parser can read it without types.ts joining its version closure).
export {
  SESSION_EFFORTS, SESSION_EFFORT_IDS, VALID_SESSION_EFFORT_IDS, DEFAULT_SESSION_EFFORT,
} from './session-effort.js';
export type { SessionEffort, SessionEffortEntry } from './session-effort.js';

// ── Session permission-mode registry ──────────────────────────────────────
// Single source of truth for the modes Walnut exposes. `SessionMode` (declared
// further down, next to the other session-record types) is the Walnut id; the
// entries here carry the CLI vocabulary + display metadata so the picker, the
// spawn args, the live `set_permission_mode` switch, and the daemon's
// auto-respond policy all derive from ONE table.

export interface SessionModeEntry {
  /** Walnut id — what lands in `record.mode` and rides the wire. */
  id: SessionMode;
  /** Value passed to `claude --permission-mode` / `set_permission_mode`. */
  cli: string;
  /** Pill / picker label. */
  label: string;
  /** Tooltip: what the mode actually does to tool calls. */
  description: string;
  /** A few muted words beside the label in the mode menu (2 to 4 words). */
  hint: string;
}

/**
 * Ordered safest → loosest. Verified against `claude --permission-mode` on CLI
 * 2.1.199 / 2.1.214 / 2.1.220 (all six accepted at spawn AND echoed back by a
 * live `set_permission_mode` control_request).
 *
 * Note the CLI renamed its own spelling of the 'default' choice to `manual` in
 * 2.1.214+, but still accepts `default` as an alias (both resolve to
 * permissionMode=default in the init event) — so `default` stays our wire value
 * and keeps working on older CLIs too.
 */
export const SESSION_MODES: readonly SessionModeEntry[] = [
  { id: 'plan',    cli: 'plan',              label: 'Plan',     hint: 'reads, changes nothing',     description: 'Explore and plan only: no file edits and no commands' },
  { id: 'default', cli: 'default',           label: 'Default',  hint: 'asks before risky steps',    description: 'Ask before anything sensitive' },
  { id: 'dontAsk', cli: 'dontAsk',           label: "Don't Ask", hint: 'never asks, denies the rest', description: 'Never ask: run what is pre-approved and deny everything else' },
  { id: 'accept',  cli: 'acceptEdits',       label: 'Accept',   hint: 'edits files freely',         description: 'Accept file edits without asking, still ask for everything else' },
  { id: 'auto',    cli: 'auto',              label: 'Auto',     hint: 'a checker allows safe steps', description: 'A checker reviews each step and allows the safe ones without asking' },
  { id: 'bypass',  cli: 'bypassPermissions', label: 'Bypass',   hint: 'allows every action without asking', description: 'Full trust: never ask, allow everything, skip every permission check' },
] as const;

/** Ordered mode ids (safest → loosest) — the default toggle cycle order. */
export const SESSION_MODE_IDS: readonly SessionMode[] = SESSION_MODES.map((m) => m.id);

/**
 * The historical Walnut posture for ACP starts and old spawn templates.
 * Native Claude starts resolve the engine's own settings, else Auto when supported
 * (providers/claude-launch-mode.ts); this constant is not their default.
 */
export const DEFAULT_SESSION_MODE: SessionMode = 'bypass';

/** Runtime allowlist for route/relay validation. */
export const VALID_SESSION_MODE_IDS: ReadonlySet<string> = new Set(SESSION_MODE_IDS);

/** Walnut id → CLI `--permission-mode` value. */
export const SESSION_MODE_CLI_MAP: Readonly<Record<SessionMode, string>> =
  Object.fromEntries(SESSION_MODES.map((m) => [m.id, m.cli])) as Record<SessionMode, string>;

/** Walnut id → display label. */
export const SESSION_MODE_LABELS: Readonly<Record<SessionMode, string>> =
  Object.fromEntries(SESSION_MODES.map((m) => [m.id, m.label])) as Record<SessionMode, string>;

/** CLI permissionMode string → Walnut id. Unknown values return null (never
 *  guess: a mode we don't model must not silently masquerade as another). */
export function sessionModeFromCli(cliMode: string): SessionMode | null {
  return SESSION_MODES.find((m) => m.cli === cliMode || (m.id === 'default' && cliMode === 'manual'))?.id ?? null;
}

// ── Session output-mode registry ───────────────────────────────────────────
// How the model is asked to FORMAT its replies: 'markdown' (default) is plain
// markdown, 'rich' lets it write HTML the client renders natively. Unlike a
// permission mode there is no control channel for this — the CLI only learns
// about it through the conversation, so the instruction rides the next message
// after a CHANGE and never again (src/core/sessions/output-mode.ts).

export type SessionOutputMode = 'markdown' | 'rich';

/** Runtime allowlist for route/patch validation. */
export const SESSION_OUTPUT_MODE_IDS: readonly SessionOutputMode[] = ['markdown', 'rich'] as const;

/** Last-resort default: what a session means when NEITHER the record nor
 *  `config.session.output_mode` states a preference. Rich, because the console
 *  renders HTML natively and a plain-markdown answer is never WORSE for it —
 *  resolve through resolveEffectiveOutputMode(), never by reading this alone. */
export const DEFAULT_SESSION_OUTPUT_MODE: SessionOutputMode = 'rich';

// ── Message hints (src/core/hints/) ──────────────────────────────────────────

/** When a message hint is sent (src/core/hints/hint-schedule.ts). Any one that holds sends it. */
export type MessageHintTrigger =
  | 'every_turn' | 'every_n_turns' | 'session_start' | 'after_compaction' | 'on_change' | 'on_request';

/** Who a message hint is for, by the session's task. */
export type MessageHintRole = 'main' | 'lead' | 'worker' | 'ask' | 'other';

/** A user's or agent's settings for one message hint kind (config `session.hints`). */
export interface MessageHintSettings {
  enabled?: boolean;
  /** Shown in Settings; custom hints only (a built-in keeps its own). */
  label?: string;
  /** The hint's text: required for a custom hint, ignored for a built-in. */
  text?: string;
  triggers?: MessageHintTrigger[];
  /** For `every_n_turns`: send it again after this many messages. */
  every_turns?: number;
  placement?: 'before' | 'after';
  /** Empty or unset fields mean everyone. */
  audience?: { roles?: MessageHintRole[]; agents?: string[]; sessions?: string[] };
}

/** The place a session was last told (place-notice.ts). */
export interface SessionPlaceNoted {
  promptHash: string; compactUuid?: string; byHookAt?: string; project: string; folderId?: string; folder?: string; leaderId?: string; leader?: string;
  /** A hook statement measured against the running CLI's launch prompt (sessions/running-prompt.ts, hook-statement.ts LAUNCH_STATEMENT_MS). */
  onLaunch?: true;
  /** On a hook statement: what was told before it, which still counts when the statement was a fork's (hook-statement.ts). */
  prior?: Omit<SessionPlaceNoted, 'prior'>;
}

/** The changed default instructions a session was told (instruction-notice.ts). */
export interface SessionInstructionsNoted {
  version: string; promptHash: string; compactUuid?: string; byHookAt?: string; lines?: string[];
  /** As SessionPlaceNoted.onLaunch. */
  onLaunch?: true;
  /** The version of each versioned block (the user's profile, core instructions) the session holds, by block id (instruction-diff.ts). */
  blocks?: Record<string, { version: string; words: string[]; form?: string; gone?: true; at?: string; restoredAt?: string }>;
  /** When the last notice reached it: the next waits for NOTICE_GAP_MS (USER_WORDS_GAP_MS for the user's own words, instruction-held.ts noticeGapFor; none for at-once-rules.ts), so changes close together go out as one. */
  toldAt?: string;
  /** The plain lines it was told, in full words, newest first (up to 30K characters): the base when one of them is reworded again (instruction-diff.ts). */
  texts?: string[];
  /** The migration notes it was told (sessions/migration-notes.ts ids), on this prompt and boundary. */
  notes?: string[];
  /** On a hook statement: what was told before it, which still counts when the statement was a fork's (hook-statement.ts). */
  prior?: Omit<SessionInstructionsNoted, 'prior'>;
}

/** One hint kind as this session was last told it. */
export interface SessionHintTold {
  /** The session's send counter when it went out. */
  send: number;
  /** What it said (its identity): `on_change` compares the current one with this. */
  hash: string;
  at: string;
  /** The compaction boundary it was told after (`lastCompactUuid` then). */
  compact?: string;
  /** Stated by the post-compaction hook at this time. */
  byHookAt?: string;
  /**
   * What the conversation held before a hook's statement replaced it. A fork of the conversation
   * (the turn-end report, a subagent) runs the same hooks when IT compacts; its statement is void
   * (sessions/hook-statement.ts) and the conversation still holds this one.
   */
  prior?: Omit<SessionHintTold, 'prior'>;
  /**
   * Of the user's own words (`user-words`): what the conversation `sid` was given of his messages, by id (the key of
   * its matter then, or that it was left out), and how many in-place rewinds it had (sessions/words-told.ts).
   */
  readBack?: { sid: string; ids: Record<string, string>; rewinds?: number };
}

/** One input of his to a session (SessionRecord.personInputs): `row`, the queue row his message was filed under; `chat`, typed into the chat;
 *  `to`, the one thing it speaks to where he typed it in the box of something a close left him (sessions/hold-box.ts). */
export interface PersonInput { at: string; row?: string; chat?: true; to?: string }

/** One Ask here question as it was sent (SessionRecord.asksSent). */
export interface SessionAskSent {
  /** Its thread id, the `thread` of its `<walnut-ask>` tag: `6`, or a path when nested (`6.1.2`). */
  thread: string;
  name: string;
  /** The start of its words. */
  preview: string;
  at: string;
}

/** A trigger's prompt, as a session was last told it whole by a fire (routines/trigger-fire-text.ts). */
export interface TriggerPromptTold {
  /** Of the prompt's text. */
  hash: string;
  at: string;
  /** Fires since that carried one line in its place. */
  repeats: number;
  /** The queue row that carried it. */
  row: string;
  /** That row was found read (the delivery ledger), so it is not looked up again. */
  ran?: true;
  /** The conversation it went into: `lastCompactUuid` and how many in-place rewinds, then. */
  compact?: string;
  rewinds?: number;
}

export interface SessionHintState {
  /** Messages that went through the hint pipeline. */
  sends: number;
  told: Record<string, SessionHintTold>;
}

/**
 * Reasoning-effort capability of a model: whether it accepts an effort level at
 * all, and whether it accepts the higher `xhigh` / top `max` levels specifically.
 * Nesting: max ⊇ xhigh ⊇ effort (a model with `max` always has `xhigh` + `effort`).
 */
export interface ModelEffortCapability {
  /** Accepts an effort parameter (low/medium/high) at all. */
  effort: boolean;
  /** Accepts the `xhigh` effort level (extended exploration). */
  xhigh: boolean;
  /** Accepts the top `max` effort level. */
  max: boolean;
}

/**
 * Per-FAMILY defaults — the fallback a model inherits when no explicit
 * per-model override matches. This is what makes the map forward-compatible:
 * a brand-new version (e.g. a surprise "opus-4-9") automatically inherits its
 * series' capabilities without a code change. Keyed by SessionModelFamily.
 *
 * Verified by decompiling the real CLI binary (2.1.170) — the two allowlists are:
 *  - xhigh (`XJH`, label "Fable 5, Opus 4.8/4.7 only"):
 *      opus-4-8, opus-4-7, fable-5, sonnet-5 (+ mythos-5) → true; everything else false.
 *  - max   (`gNH`, label "Fable 5, Opus 4.6+, Sonnet 4.6"):
 *      opus-4-6/4-7/4-8, sonnet-4-6, fable-5 (+ mythos-5) → true; else false.
 *
 * Family defaults chosen to match the FLAGSHIP/latest member of each family so a
 * surprise future version is covered generously (per-model overrides below pin
 * older members that deviate):
 *  - opus:   effort + xhigh + max (4.7/4.8 have all three; 4.6 lacks xhigh — see override).
 *  - sonnet: effort + max, xhigh only on Sonnet 5 (4.6 has max but not xhigh — see override).
 *  - fable:  effort + xhigh + max (Fable 5 has all three).
 *  - haiku:  effort + xhigh + max since Haiku 5.5 (2026-10-07: CLI 2.1.284 ran
 *            --effort low/high/max on it end to end). Haiku 4.5 has none (see override).
 */
export const MODEL_EFFORT_FAMILY_DEFAULTS: Record<SessionModelFamily, ModelEffortCapability> = {
  opus:   { effort: true,  xhigh: true,  max: true  },
  sonnet: { effort: true,  xhigh: true,  max: true  },
  fable:  { effort: true,  xhigh: true,  max: true  },
  haiku:  { effort: true,  xhigh: true,  max: true  },
};

/**
 * Per-MODEL overrides — ONLY list a specific version here when it deviates from
 * its family default above. Matched by case-insensitive substring against the
 * model id/string, most-specific first. Empty by default: today every shipped
 * version matches its family default, so the family table alone is correct.
 * (This is the escape hatch for "version X of family Y behaves differently" —
 * e.g. if a future Sonnet gained `max`, add `{ match: 'sonnet-4-9', max: true }`.)
 */
export const MODEL_EFFORT_OVERRIDES: ReadonlyArray<{ match: string } & Partial<ModelEffortCapability>> = [
  // Older shipping members that deviate from their family flagship (verified
  // against binary 2.1.170's XJH/gNH allowlists). Matched most-specific first.
  // Opus 4.6: has `max` but was released before `xhigh` existed.
  { match: 'opus-4-6', xhigh: false },
  // Sonnet 4.6: has `max`, no `xhigh` (xhigh arrived with Sonnet 5).
  { match: 'sonnet-4-6', xhigh: false },
  // Legacy Claude 4 pre-effort models: no xhigh, no max (only base effort, if any).
  { match: 'opus-4-5',   xhigh: false, max: false },
  { match: 'opus-4-1',   xhigh: false, max: false },
  { match: 'opus-4-0',   xhigh: false, max: false },
  { match: 'sonnet-4-5', xhigh: false, max: false },
  { match: 'sonnet-4-0', xhigh: false, max: false },
  // Haiku 4.5 predates effort on the Haiku tier.
  { match: 'haiku-4-5',  effort: false, xhigh: false, max: false },
];

/** Resolve a model string/alias to which SessionModelFamily it belongs to. */
function effortFamilyOf(model: string): SessionModelFamily | undefined {
  const m = model.toLowerCase();
  if (m.includes('haiku')) return 'haiku';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('fable')) return 'fable';
  if (m.includes('opus')) return 'opus';
  return undefined;
}

/**
 * Full effort capability of a model (picker alias id OR raw model string).
 * Resolution order: explicit per-model override → per-family default → a
 * permissive fallback for unrecognized first-party strings (matches the CLI,
 * which defaults unknown 1P models to effort-capable). This is the single
 * source of truth behind both modelSupportsEffort and modelSupportsMaxEffort.
 */
export function modelEffortCapability(model?: string): ModelEffortCapability {
  if (!model) return { effort: true, xhigh: false, max: false };
  const m = model.toLowerCase();
  // 1) Most-specific: an explicit per-model override wins.
  const override = MODEL_EFFORT_OVERRIDES.find((o) => m.includes(o.match.toLowerCase()));
  const family = effortFamilyOf(m);
  const base: ModelEffortCapability = family
    ? MODEL_EFFORT_FAMILY_DEFAULTS[family]
    // 2) Unknown family → permissive effort (CLI defaults unknown 1P to true), no xhigh/max.
    : { effort: true, xhigh: false, max: false };
  return {
    effort: override?.effort ?? base.effort,
    xhigh: override?.xhigh ?? base.xhigh,
    max: override?.max ?? base.max,
  };
}

/**
 * Whether a model supports the effort parameter at all. Thin wrapper over the
 * capability map so the picker grey-out logic reads clearly.
 */
export function modelSupportsEffort(model?: string): boolean {
  return modelEffortCapability(model).effort;
}

/**
 * Whether a model supports the `xhigh` effort level (extended exploration).
 * Per binary 2.1.170: Fable 5, Opus 4.7/4.8, Sonnet 5 (+ Mythos 5).
 */
export function modelSupportsXhighEffort(model?: string): boolean {
  return modelEffortCapability(model).xhigh;
}

/**
 * Whether a model supports the top `max` effort level specifically. `max` is a
 * strict subset of `effort` (a model with max always has effort). We grey `max`
 * out in the picker for models whose capability map says max=false.
 */
export function modelSupportsMaxEffort(model?: string): boolean {
  return modelEffortCapability(model).max;
}

// ── Per-session model catalog (from the CLI `initialize` control request) ──
// The CLI's initialize control_response carries `models[]` — the session's TRUE
// selectable catalog: already filtered by the host's availableModels allowlist
// and already mapped through modelOverrides. Each row's `value` is the ONLY
// universally-safe string to send to set_model / --model (aliases get rejected
// under an allowlist; canonical short IDs pass validation but 400 at the wire).
// SESSION_MODELS above remains the FALLBACK for old CLIs (no initialize answer),
// the create-time picker (no session exists yet), and cron/routines (session-less).
export interface SessionModelCatalogEntry {
  /** Model identifier to switch to — send VERBATIM to set_model / --model. */
  value: string;
  /** Canonical wire model id this row's value resolves to (active-row matching). */
  resolvedModel?: string;
  /** Human-readable display name (e.g. "Fable", "Opus 4.6 (1M context)"). */
  displayName: string;
  /** Capability description shown under the name. */
  description?: string;
  /** Visible but not selectable (e.g. excluded by org policy). */
  disabled?: boolean;
  /** Whether this model accepts effort levels at all. */
  supportsEffort?: boolean;
  /** Exact effort levels the model accepts — drives the picker's effort buttons. */
  supportedEffortLevels?: SessionEffort[];
}

export function normalizeSessionModelCatalogId(model: string): string {
  return model.toLowerCase().replace(/\[1m\]$/, '').replace(/[-_]v\d+(:\d+)?$/, '');
}

/** Find the catalog row for a runtime model id. Match ORDER is load-bearing:
 *  exact value → concrete row by resolvedModel → 'default' row by resolvedModel
 *  → a legacy picker alias by its CLI value → normalized (strips '[1m]' +
 *  provider version suffixes, which the CLI's runtime id carries but catalog
 *  values may not). A concrete row must beat the 'default' row that shares its
 *  resolvedModel — 'default' means "CLI picks", and reporting it as the active
 *  row would hide the real row's effort capabilities. The alias step must run
 *  before the normalized one: the fallback catalog's 'sonnet-1m' row runs as
 *  'sonnet[1m]', and stripping '[1m]' first lands on the plain 'sonnet' row, so
 *  a 1M pick read back as the 200K model. Reordering these steps selects the
 *  wrong active picker row. */
export function matchSessionModelCatalogEntry(
  models: SessionModelCatalogEntry[],
  model?: string | null,
): SessionModelCatalogEntry | null {
  if (!model) return null;
  const exact = models.find((entry) => entry.value === model);
  if (exact) return exact;
  const resolved = models.find((entry) => entry.value !== 'default' && entry.resolvedModel === model);
  if (resolved) return resolved;
  const defaultEntry = models.find((entry) => entry.value === 'default' && entry.resolvedModel === model);
  if (defaultEntry) return defaultEntry;
  const alias = models.find((entry) => SESSION_MODEL_CLI_MAP[entry.value] === model);
  if (alias) return alias;
  const needle = normalizeSessionModelCatalogId(model);
  return models.find((entry) =>
    normalizeSessionModelCatalogId(entry.value) === needle
    || (entry.resolvedModel ? normalizeSessionModelCatalogId(entry.resolvedModel) === needle : false),
  ) ?? null;
}

/**
 * SESSION_MODELS rendered in catalog shape — the degraded-mode source when the
 * CLI can't answer initialize (old build / dead session / timeout). `value` is
 * the LEGACY PICKER ALIAS (e.g. 'sonnet-1m'), NOT cliModel: a fallback-mode
 * switch must round-trip through the existing alias path in
 * resolveModelSwitchValue untouched, byte-identical to today's behavior.
 */
export function sessionModelsAsCatalog(): SessionModelCatalogEntry[] {
  return SESSION_MODELS.map((m) => {
    const cap = modelEffortCapability(m.cliModel);
    const levels: SessionEffort[] = cap.effort
      ? SESSION_EFFORT_IDS.filter((e) =>
          (e !== 'xhigh' || cap.xhigh) && (e !== 'max' || cap.max))
      : [];
    return {
      value: m.id,
      displayName: m.label,
      description: m.description,
      supportsEffort: cap.effort,
      supportedEffortLevels: levels,
    };
  });
}

/**
 * Resolve a user/UI-supplied model switch value to the string handed to
 * applyModel / persisted as record.cliModel — the ONE validator shared by the
 * HTTP route (POST /:id/model) and the WS RPC (session:send). Returns null for
 * garbage (caller decides 400 vs silent-drop).
 *  - Legacy picker alias ('sonnet-1m') → its CLI mapping ('sonnet[1m]'), exactly
 *    as today, so the fallback picker and older UIs keep working.
 *  - Anything catalog-value-shaped (a CLI-provided ModelInfo.value like
 *    'global.anthropic.claude-fable-5[1m]' or 'default') → passthrough verbatim.
 *    Shape check only — the CLI is the authority on whether it's allowed; it
 *    lands in apply_flag_settings JSON and later in `--model` argv on a cold
 *    resume, hence the conservative charset.
 *
 * ── WHICH STRING TO SEND — the CLI's model-resolution pipeline in one place ──
 * (verified against CLI 2.1.199/2.1.208 binaries + live stream-json probes;
 * this is why the catalog `value` is the ONLY universally-safe switch string)
 *
 * The CLI resolves models through a 5-layer pipeline:
 *   L1 hardcoded model registry  — per-model provider IDs, e.g. opus-4-8 has
 *      bedrock:"us.anthropic.claude-opus-4-8" (only us.*; global.* cross-region
 *      profiles do NOT exist in the registry — that's what modelOverrides add)
 *   L2 picker-row generation     — rows are GENERATED from the registry (incl.
 *      which models get a "(1M context)" row via a per-model flag); a model can
 *      be switchable yet have NO row (upstream registry gaps)
 *   L3 settings.modelOverrides   — rewrites each row's value string; keys MUST
 *      exactly match the registry's first-party canonical ID (usually undated
 *      like "claude-opus-4-8", but haiku is DATED: "claude-haiku-4-5-20251001").
 *      A mismatched key is SILENTLY ignored — no error, no warning.
 *   L4 settings.availableModels  — pure FILTER over generated rows: can only
 *      remove rows, never add. An allowlist entry for a row that was never
 *      generated (L2) does nothing.
 *   L5 output                    — /model menu = initialize response models[]
 *      = what Walnut's catalog shows. set_model/--model validation is a
 *      SEPARATE path that checks the raw string against the same allowlist,
 *      so "menu lacks the row but switching works" is normal.
 *
 * THREE NAMESPACES — each settings field accepts exactly ONE form, mismatches
 * are silently ignored (no error, no warning):
 *   ┌──────────────────────────┬──────────────┬───────────────────────────────┐
 *   │ string form              │ example      │ valid in                      │
 *   ├──────────────────────────┼──────────────┼───────────────────────────────┤
 *   │ family alias             │ fable        │ model / --model / set_model   │
 *   │                          │              │ (BEST: full pipeline resolve) │
 *   │ canonical first-party ID │ claude-      │ modelOverrides KEY only       │
 *   │                          │ fable-5      │ (⚠️ haiku's is DATED; [1m]-   │
 *   │                          │              │ suffixed keys are invalid)    │
 *   │ full provider ID         │ global.anth… │ modelOverrides VALUE, and     │
 *   │                          │ fable-5[1m]  │ direct model/--model input    │
 *   └──────────────────────────┴──────────────┴───────────────────────────────┘
 *
 * Therefore a raw model string must be an ALIAS or the FINAL provider-ready ID:
 *   ✅ the modelOverrides VALUE when overrides are configured
 *      ("global.anthropic.claude-fable-5[1m]")
 *   ✅ the registry's native provider ID when they aren't
 *      ("us.anthropic.claude-opus-4-8")
 *   ⚠️ NEVER the canonical short ID ("claude-fable-5[1m]") — it passes the
 *      allowlist AND acks success AND echoes in get_settings, but goes to the
 *      wire verbatim, 400s at the provider, and silently falls back to another
 *      model ("three layers lie"). Ground truth is the assistant message's
 *      `model` field / the read-back in refreshAppliedSettings.
 * Catalog rows' `value` is already the post-override final ID — sending it
 * verbatim can never hit these traps.
 *
 * 1M-CONTEXT GOTCHAS (registry flags, verified on Bedrock 2.1.208):
 *   - `native_1m` alone only applies to the first-party API. A model is 1M on
 *     Bedrock/Vertex only with `native_1m_3p` (sonnet-5 has it; fable-5 does
 *     NOT — plain fable-5 on Bedrock is 200K, the [1m] suffix is REQUIRED).
 *   - Only models with `supports_1m_suffix` grow a "(1M context)" menu row
 *     (opus-4-x, sonnet-4-x families; fable-5/sonnet-5 don't) — so fable-1m is
 *     switchable but has NO row. Recommended user config when only the 1M
 *     variant is wanted: point the BASE key at the 1M value
 *     ("claude-fable-5": "global.anthropic.claude-fable-5[1m]") — every path
 *     (alias, menu row, default) then lands on 1M with a clean display name.
 *
 * KNOWN UPSTREAM CLI BUGS Walnut deliberately does NOT paper over (we mirror
 * the CLI's catalog truthfully; the picker's custom-ID input is the escape
 * hatch, with explicit ack errors + read-back as the safety net):
 *   1. Registry gaps → switchable models with no menu row (fable-1m above).
 *   2. Allowlist prefix-matching never strips provider prefixes, so rows whose
 *      value is an alias (Haiku's is "haiku") resolve to "us.anthropic.…" and
 *      fail entries like "claude-haiku-4-5" → row wrongly filtered. Workaround
 *      in user config: use the bare family alias ("haiku") as the entry.
 *   3. modelOverrides key mismatches are silently ignored (dated haiku key,
 *      [1m]-suffixed keys).
 * Net guarantee: Walnut's menu is exactly as correct as the customer's CLI —
 * that ceiling is structural — and the custom input + read-back cover
 * everything above it.
 */
export function resolveModelSwitchValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (VALID_SESSION_MODEL_IDS.has(trimmed)) return SESSION_MODEL_CLI_MAP[trimmed];
  if (!trimmed || trimmed.length > 256) return null;
  // Reject whitespace, quotes and control chars (shell-argv + JSON safety);
  // allow the charset real provider IDs use: letters, digits, . _ : / - [ ]
  if (!/^[A-Za-z0-9._:/\-[\]]+$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Whether `raw` names a Claude model: a picker alias (opus, sonnet-1m), its CLI form (opus[1m]), or
 * a full id that names a Claude family (claude-opus-5-5, global.anthropic.claude-opus-5-5, a Bedrock
 * ARN). Claude Code gives no error for a name it does not know: through Bedrock it answers on its
 * default model (2026-11-16, `claude -p --model no-such-model-smoke` answered on Opus, is_error
 * false), so a caller that asks for a model must be refused here, before anything starts.
 */
export function isClaudeModelName(raw: string): boolean {
  const m = raw.trim();
  if (VALID_SESSION_MODEL_IDS.has(m) || Object.values(SESSION_MODEL_CLI_MAP).includes(m)) return true;
  if (resolveModelSwitchValue(m) === null) return false;
  return /claude[-._]?(?:\d[\w.-]*[-._])?(?:opus|sonnet|haiku|fable)/i.test(m) || /^arn:aws[\w-]*:bedrock:/i.test(m);
}

/** Settings > Sessions, "When it is out of usage": the engine (and model) a new task starts on. */
export interface FallbackEngineSetting {
  engine: SessionEngine;
  /** That engine's model id; absent = the engine's own default. */
  model?: string;
  /** The model's name as Settings listed it ("Sonnet", "GPT-5.5"), for the words. */
  model_label?: string;
}

/** Why a task's session runs on the fallback engine (Task.engine_fallback). */
export interface EngineFallbackNote {
  /** The default engine that was out of usage, or (`why: 'mac_away'`) that could not run there. */
  from: SessionEngine;
  /** Not a limit: the host started the task itself while the Mac was away, where nothing said that `from` runs. */
  why?: 'mac_away';
  /** The engine the task started on instead, and its model when the setting names one. */
  to: SessionEngine;
  model?: string;
  /** The model's display name, from the setting. */
  model_label?: string;
  /** The limit that stopped the default ('five_hour', 'seven_day', ...), when known. */
  window?: string;
  /** When that limit resets (ISO), when known. */
  resets_at?: string;
  /** Where resets_at came from: a session's limit event, its words, or the host's last reading. */
  resets_from?: 'event' | 'text' | 'host';
  /** The host it was limited on; absent = this machine. */
  host?: string;
  at: string;
}

/** A queued start (Task.start_queue, src/core/sessions/start-queue.ts). */
export interface StartQueueEntry {
  at: string;
  /** The task that asked for the start (the caller session's task). */
  parent_id: string;
  /** The session that asked for the start: the replay runs as its start. */
  caller_sid: string;
  /** Its host's daemon could not prove `caller_sid` (lib/caller-unproven.ts): the replay's ceiling
   *  reads an outside caller. An older Walnut ignores it; the stored mode was capped already. */
  caller_unproven?: true;
  /** The outside program that asked it, proved by its sender key (core/program-owner.ts): its key's
   *  hash only. The replay's first message is that program's if it owns the task. */
  caller_program?: { label: string; host: string; key_hash: string };
  /** The host it waits for now ('__local__' = this Mac); placed again when it starts, it may run on another with room. Older entries have none. */
  host?: string;
  /** Why that host has no room, in words that stay the same while it waits ("all 24 slots taken"). */
  reason?: string;
  /** A new automatic wait for capacity; older entries retain their one-shot replay. */
  wait_for_slot?: true;
  /** A wait for a machine that has what a `@tag` start asks for while every one is out of reach
   *  (sessions/capable-host-wait.ts): `host` and `params.host` hold the selector. An older Walnut
   *  replays it once, and refuses it while those machines are still away. */
  wait_for_host?: true;
  /** It waits for its own pod to be ready (core/pods/start.ts); the pod's own words are on `task.pod`.
   *  An older Walnut replays it once, on an ordinary host. */
  wait_for_pod?: true;
  /** It waits until the cloud companion's machine said whether it started the task while this Mac was away
   *  (offline-merge/companion-start-wait.ts). An older Walnut replays it once. */
  wait_for_companion?: true;
  /** Why the work waits for a Mac in particular (hosts/mac-tools-place.ts macToolsNeed: "it is tagged
   *  mac-only"): the status and task_get's execution say it. An older Walnut ignores it. */
  mac_why?: string;
  /** Not a start: a resume Walnut held for a Mac (sessions/mac-resume-hold.ts), of this session of the
   *  task. Its messages wait in its queue; a Mac that is back takes the task (a move), a person's
   *  message continues it here. An older Walnut's replay continues the session where it is, as that
   *  version resumes any, and the start clears the entry. */
  held_session?: string;
  /** With `held_session`: the resume waits for room on its own host (sessions/resume-pace.ts), not for a
   *  Mac. Only shown: the wait is read from the session's queue. An older Walnut reads it as a hold for a
   *  Mac, finds none is needed and delivers the messages. */
  paced?: true;
  /** A system-owned start with no asking session keeps its original source on replay. */
  source?: string;
  /** A routine run keeps its persona and original launch while waiting for capacity. */
  routine?: RoutineLaunch;
  routine_session_id?: string;
  /** The start as asked (SessionStartParams fields, minus the task and the caller). */
  params: {
    message?: string;
    /** `message` as a draft's start built it (its cards, hints and images): what the session is sent. An older Walnut sends `message`. */
    builtMessage?: string;
    cwd?: string;
    host?: string;
    model?: string;
    mode?: string;
    effort?: SessionEffort;
    engine?: SessionEngine;
    userRequest?: string;
    createCwd?: boolean;
    workspace?: { provider: string; inputs?: unknown };
    /** The start opted out of a code task's default workspace (an older Walnut ignores it). */
    noWorkspace?: boolean;
    /** A wait for a machine (wait_for_host): its folder was chosen by its asker, not defaulted. */
    cwdChosen?: boolean;
    expectReply?: boolean;
    replyTimeoutSecs?: number;
    handsOn?: string;
  };
}

/** The roles a subtask can be made with (Task.role). */
export const TASK_ROLES = ['reviewer'] as const;
export type TaskRole = (typeof TASK_ROLES)[number];
export const isTaskRole = (v: unknown): v is TaskRole => (TASK_ROLES as readonly unknown[]).includes(v);

export interface Task {
  id: string;
  title: string;
  /** @internal Derived 3-state projection of `phase` — NOT a second source of
   *  truth and NOT part of any API surface (2026-09-01: dropped from every tool
   *  and REST response; `phase` is the one field callers read and write).
   *
   *  It survives as a persisted column only because the SQLite layer indexes and
   *  filters on it and the plugin/remote sync protocols still speak it. Every
   *  write goes through `applyPhase()`, which derives it from `phase` — never
   *  assign it directly.
   *
   *  It is lossy by construction: IN_PROGRESS and NEED_ACTION both collapse to
   *  'in_progress', erasing exactly the distinction that matters most ("running"
   *  vs "waiting on the human"). That is why no reader should use it. */
  status: TaskStatus;
  priority: TaskPriority;
  /** The task's single grouping layer. Optional — '' or absent means Inbox.
   *  Readers should treat `undefined` and `''` identically (`task.project || ''`). */
  project?: string;
  /** @deprecated Backward-compat legacy field. Before the 2-slot model, a task could
   *  accumulate unbounded session IDs. Now we use plan_session_id + exec_session_id
   *  as the source of truth (one slot per type). This array is kept for migration
   *  compatibility but is NOT actively used — do not rely on it for new features. */
  session_ids: string[];
  /** Single session slot — replaces plan_session_id + exec_session_id. */
  session_id?: string;
  /** Sessions this task held before one-session-per-task (2026-10-21). They are
   *  no longer linked to it (each carries `legacyTaskId`); kept so the task can
   *  still list its old conversations. Read-only history, never a link. */
  legacy_session_ids?: string[];
  /** The task this one was transferred from (another engine or host). */
  transferred_from?: string;
  /** The task this one was transferred to. */
  transferred_to?: string;
  /**
   * A Claude to Claude transfer that made this task: `pending` until its fork is
   * confirmed (the CLI's init, the new transcript holding the source's leaf), then
   * `done`. Never the task's phase. A `pending` task with no live transfer job (a
   * restart, a failure after staging) reads as unconfirmed; nothing completes or
   * removes it on its own.
   */
  transfer_state?: 'pending' | 'done';
  /** That transfer's id and where its private transcript stage is (kept, never auto-removed). */
  transfer?: { id: string; stage?: { host: string; path: string }; error?: string };
  /** The latest engine switch inside this task (sessions/engine-switch.ts): pending until the
   *  running turn ends, then switching, then done (or failed, with the old session restored). */
  engine_switch?: EngineSwitchState;
  /** The person's engine picks made while another switch of the task runs, oldest first, each with the message sent
   *  with it (sessions/engine-switch-picks.ts): the newest runs next, with the words of all. An older Walnut ignores them. */
  engine_picks?: WaitingEnginePick[] | null;
  /** This task's session started on the fallback engine because the default engine was out of
   *  usage (core/agents/fallback-engine.ts); cleared by a switch of its engine or the user. */
  engine_fallback?: EngineFallbackNote | null;
  /** The host this task is to relieve while it is overloaded (task_start `fixes_host`, sessions/host-relief.ts):
   *  its start and its messages wait for no room there. `slot`: it started on that full host through the
   *  host's one reserved slot, which it holds while its session lives. */
  relief?: { host: string; slot?: true } | null;
  /** Where the task's first session starts: chosen by a move of a task with no conversation yet
   *  (core/transfer/move-unstarted.ts), or named by a start that did not run (core/sessions/kept-start.ts; `cwd`:
   *  the folder it named there). Its start that names no place goes there whatever its load, and
   *  `note` (what went along, what did not) leads its first message. `copy_of`: its folder there is empty until
   *  its first session sets the repository up; this is the folder it is to be a copy of. Gone once it started. */
  start_host?: { host: string; at: string; cwd?: string; by?: string; note?: string; copy_of?: { host: string; cwd: string } } | null;
  /** What else that start named (engine, model, effort, permission mode, workspace choice), for the next one that
   *  names none of it (core/sessions/kept-start.ts). Gone once the task has its session. */
  start_choices?: import('./sessions/task-record-types.js').StartChoices | null;
  /** Such a move asked for and not over: its files are being copied, or it waits its turn in a team move.
   *  A restart runs it again (engine-switch-watch.ts); no start of the task begins while they are copied. */
  start_move?: {
    host: string; at: string; by?: string;
    /** Asked for over what the look at the new host warned of (transfer/move-check.ts). */
    override_readiness?: true;
    /** What a run a server stop cut short had set up there, or was setting up (transfer/move-resume.ts). */
    applied?: import('./transfer/carry-types.js').MovedPiece[]; in_doubt?: Array<{ kind: string; source: string; dest: string }>;
  } | null;
  /** The engine split's pick for this task's first start (core/agents/engine-split.ts). */
  engine_pick?: { key: string; engine: SessionEngine; model?: string; subagent_model?: string; at: string };
  /** Starts of this task that failed (last_start keeps only the latest attempt). */
  start_failures?: number;
  /** How many times the task was reopened after it was completed (more work sent to it). */
  reopens?: number;
  /** When the task was first completed; completed_at is cleared by a reopen and set again by the next completion. */
  first_completed_at?: string;
  /** Each time the task entered COMPLETE, earliest first, the first COMPLETIONS_KEPT (phase.ts). */
  completions?: string[];
  /** Where its session's engine, model and permission mode came from at its last new start: the
   *  launch itself, its project's defaults, the global default or the fallback engine
   *  (sessions/project-launch-defaults.ts). Local-only, payload blob. */
  launch_source?: import('./sessions/task-record-types.js').LaunchSourceRecord | null;
  /** The last launch Walnut itself asked for. NOT a substitute for the session's process state. */
  last_start?: {
    id: string;
    at: string;
    state: 'starting' | 'started' | 'failed' | 'unconfirmed';
    runtime_id?: string;
    host?: string;
    engine?: SessionEngine;
    session_id?: string;
    error?: string;
  };
  /**
   * The routine run that made this task, until its session is confirmed up
   * (src/core/routines/run-start.ts). `launch` is kept only while `starting`, so
   * a restart can retry the run; it is dropped once the run settles.
   */
  routine_start?: RoutineStart;
  session_history_count?: number;
  session_status_unavailable?: boolean;
  /** Enrichment-only (not stored): live status of the linked session. */
  session_status?: {
    startedAt?: string;
    process_status: ProcessStatus;
    status_reason?: StatusReason;
    pid?: number;
    errorMessage?: string;
    activity?: string;
    mode?: SessionMode;
    provider?: SessionProvider;
    engine?: SessionEngine;
    planCompleted?: boolean;
    /** Pending permission/AskUserQuestion tool name — the CLI is blocked on a
     *  human click; drives the red waiting circle/pill in task lists. */
    pendingPermissionTool?: string;
  };
  /** @deprecated Use session_id instead. Kept for backward compat during migration. */
  plan_session_id?: string;
  /** @deprecated Use session_id instead. Kept for backward compat during migration. */
  exec_session_id?: string;
  /** @deprecated Use session_status instead. Kept for backward compat during migration. */
  plan_session_status?: { process_status: ProcessStatus; activity?: string; mode?: SessionMode; provider?: SessionProvider; engine?: SessionEngine; planCompleted?: boolean };
  /** @deprecated Use session_status instead. Kept for backward compat during migration. */
  exec_session_status?: { process_status: ProcessStatus; activity?: string; mode?: SessionMode; provider?: SessionProvider; engine?: SessionEngine };
  parent_task_id?: string;     // If set, this is a child task of the parent
  /** Local-only FOLDER membership (formerly "virtual group"). Tasks sharing a
   *  group_id render inside ONE folder in the list — this is NOT a parent/subtask
   *  relationship: the tasks stay flat and fully independent (separate
   *  lifecycles). A folder belongs to exactly one project (schema v10 enforces
   *  this: joining a folder requires the same project, and moving a task to
   *  another project auto-clears its group_id). Never pushed to external sync
   *  backends; round-trips via the SQLite `payload` blob (not a dedicated
   *  column). The folder record (label, project, parent) lives in
   *  TaskStore.task_groups. */
  group_id?: string;
  /** The folder caller placement made for this task and its subtasks (or found
   *  holding only them). While the task sits in it, the subtasks it files join
   *  it whatever else landed there since: a fork of a subtask, a task the user
   *  dropped in. Without it each newcomer pushed the whole family into a new
   *  subfolder, one level deeper per newcomer (2026-10-06: five levels). Rides
   *  the payload blob like group_id; local-only. */
  family_group_id?: string;
  depends_on?: string[];       // Full IDs of tasks that must complete before this one
  description: string;
  /** DERIVED short text — auto-extracted from the note's "## Executive Summary"
   *  section by the turn-complete self-report flow. Kept because list views,
   *  search, sync and the frozen iOS /api/v1 contract consume a short field.
   *  Never author it directly; edit the note instead. */
  summary: string;
  /** Writer session of `summary` (turn-end hook only; other writes clear it); absent = unknown. */
  summary_session_id?: string;
  /** The task's single AI-maintained living document (sections: Executive
   *  Summary / User Request / Context / Progress / References / Work Log —
   *  References is the optional external-artifact index: ids + titles as
   *  markdown links). See session-hooks/builtins.ts. */
  note: string;
  conversation_log?: string;  // Append-only markdown log of user↔agent interactions
  // `milestones` was removed 2026-07-18 — the note's Work Log section replaced it.
  // Old data still carries the key harmlessly inside the payload blob.
  phase: TaskPhase;
  phase_changed_at?: string;
  sprint?: string;
  tags?: string[];
  /** Links Walnut tagged on its own (link-tags-apply.ts), canonical URLs: a URL here is never
   *  tagged again, so a link tag the user removed or relabelled stays as they left it. */
  auto_links?: string[];
  /** The names sessions gave the task's links (target to 1 to 3 words, link-tags.ts), which a
   *  link pill reads instead of one made from its file name. */
  link_names?: Record<string, string>;
  /** Every link the task made or was given, with how and when (link-record.ts): kept after its tag
   *  is dropped, so a review still says which task made it. Written by updateTask alone. */
  link_record?: import('./link-tags.js').LinkRecord[];
  /** Live status of the pull requests the task links (its `pr:` link tags a provider reads),
   *  keyed by URL: written only by the pull request watcher (core/pull-requests/pr-watch.ts). */
  pr_status?: Record<string, import('./pull-requests/model.js').PrSnapshot>;
  /** Live status of the task's change links (`pr:`, `mr:`, `cr:`, `commit:` ... a change provider
   *  reads), keyed by URL: written only by the change watcher (core/changes/watch.ts). */
  change_status?: Record<string, import('./changes/model.js').ChangeSnapshot>;
  /** Complete this task when its pull request merges. Unset = the config default (on). */
  pr_auto_complete?: boolean;
  /** Wake this task's session when a check fails, someone comments or reviews, or the branch
   *  conflicts. Unset = the config default (on). */
  pr_wake?: boolean;
  /** The user turned Threads on (true) or off (false) for this task (its ⋮ menu): his messages to
   *  it are filed one thread per subject, as Main's and a lead's are (core/org/keeps-threads.ts).
   *  Unset = off, or on under the experiment task_threads; Main and the leads always keep Threads. */
  threads_on?: boolean;
  /** The user set this task to Threads only (the + menu's Threads row, experiment threads_modes;
   *  core/org/keeps-threads.ts threadsOnlyFor): its session page is its threads and he talks to them
   *  only. Read only while it keeps Threads; an older Walnut ignores it and shows the task as On. */
  threads_only?: boolean;
  /** Pure leader for this task (the + menu's Pure leader row, also offered when a task is made;
   *  experiment pure_leader; core/org/pure-leader.ts): true On, false Off, absent Auto, on while it
   *  has 3 or more open subtasks. A Pure leader plans, splits and hands the work he gave it to
   *  subagents and subtasks, runs no command and draws no conclusion of its own, reminded and never
   *  stopped. Never read on an org node or an ask; a Walnut older than Auto reads only true. */
  pure_leader?: boolean;
  /** A Director under its VP on the Org page (src/core/org/org-tree.ts isDirector): 'yes' even
   *  with no team, 'no' for a leader that is not one. Absent = auto: a task with an open subtask
   *  is a Director. Stored only as yes or no; never on an org node (Main, a VP, a router). */
  director?: DirectorChoice;
  source: TaskSource;
  external_url?: string;
  created_at: string;
  updated_at: string;
  /**
   * When each queueable field last changed (ISO), written by every task write that
   * changes it (task-field-times.ts) and by a host journal replay with the record's
   * shifted time. The offline drain judges "newer" per field with it, falling back to
   * `updated_at` (docs/plan/walnut-replica-servers-impl.md section 7).
   */
  field_at?: Record<string, string>;
  /** The op id of the write that created the task (a replica's create replayed on the Mac). */
  created_by_op?: string;
  /**
   * The last host journal writes merged into this task (`<host>|<opId>|<rev>`), written in
   * the same row write as their fields, so a replay after a crash before the ledger row is a
   * no-op even where a text merge would not be (offline-merge/apply-v2.ts).
   */
  applied_ops?: string[];
  completed_at?: string;
  /**
   * The person closed it themself (a write that carried person proof), kept until it reopens. The
   * health monitor never reopens such an owner task for an alarm: it asks the task's lead instead.
   */
  completed_by_person?: boolean;
  /** When they closed it (ISO), set and cleared with it: a close another writer made since moves the
   *  phase's own time (`field_at.phase`), never this one (sessions/person-delivery.ts). */
  person_closed_at?: string;
  /** When they parked it themself (ISO), kept while it stays WAITING: a message they sent before that and
   *  delivered after it does not wake it (sessions/person-delivery.ts hisChoiceStands). */
  person_parked_at?: string;
  /**
   * The person's newest message that reached its session while no leader answered (`at`, when they sent
   * it), so a close of an earlier time that drains after it reopens nothing they wrote
   * (sessions/person-delivery.ts closeStands). `took`: when the leader heard of the message that made a
   * plugin's program run theirs; what closed the run before then did not know they had written.
   */
  person_wrote?: { at: string; took?: string };
  /**
   * Kept while the task stands handed back by its session's turn's end: when that turn ended, and since when the
   * phase it ended had stood. A phase read later from a journal of an absence is judged against these, not against
   * when the end was heard (offline-merge/phase-under-turn-end.ts). Any other move of the phase drops it.
   */
  turn_end?: { at: string; under: string };
  due_date?: string;
  /** When to START working on the task (ISO date or datetime). Drives the "Now"
   *  view: a task with a future start_date is deferred (hidden) until that time
   *  arrives. due_date is the deadline; start_date is the activation time. */
  start_date?: string;
  /** When the working block ENDS (ISO date or datetime). Paired with start_date
   *  it gives the task a duration on calendar surfaces; independent of due_date
   *  (the deadline). Meaningless without a start_date. */
  end_date?: string;
  pinned?: boolean;
  pin_order?: number;  // lower = higher in list, undefined = not pinned
  focus_tier?: string;  // undefined = satellite (default); 'focus' | 'wait' built-ins, or a custom tier id ('ct_*'); the retired 'backlog' reads as 'wait' (migrateFocusTier)
  /**
   * UNREAD marker — the read/unread lifecycle for agent work. The ONE field for
   * this; read it directly (`task.unread`), never re-derive it from `phase`.
   *
   * Semantics: "the agent produced something the human has not looked at yet".
   * Set true by the phase machine whenever a session hands work back
   * (NEED_ACTION — turn finished, errored, or needs a decision). Set false the
   * moment the human OPENS the task — that IS the read event — and on
   * IN_PROGRESS / WAITING / COMPLETE. See readMarkerForPhase in phase.ts.
   *
   * Absent means READ, which is why the field is `unread` and not `is_read`: a
   * missing value has to mean "no dot", and `is_read: undefined` would mean the
   * opposite (every pre-existing task would light up).
   *
   * This is a marker about the VIEWER, not task content: writing it must never
   * bump `updated_at` (see updateTask's onlyReadMarker check), or merely
   * selecting a task would reorder every updated_at-sorted list.
   */
  unread?: boolean;
  /** Last sync error message — set on push failure, cleared on success. */
  sync_error?: string;
  /** ISO timestamp — last session interaction (start/resume). Drives "Recent" sort in sidebar. */
  last_session_update?: string;
  /** One-line "what this task is about" label for the recent-task ledger
   *  (task-ledger.ts). Generated once at creation by a cheap Haiku-tier call
   *  (task-ledger-desc.ts); distinct from `summary`, which triage overwrites
   *  with "what the session did". Local-only, never pushed to sync backends;
   *  rides the SQLite `payload` blob (no dedicated column). */
  ledger_desc?: string;
  /** Born from an "Ask Walnut" launch: the linked session runs the Personal AI
   *  profile. THE marker task lists key the amber title on — deliberately
   *  per-task, never derived from project/cwd (an ordinary dev task filed under
   *  the same project is NOT a Personal-AI task). Local-only; rides the SQLite
   *  payload blob (no dedicated column), never pushed to sync backends. */
  walnut_agent?: boolean;
  /** Which console agent a `walnut_agent` task speaks to when it is not the
   *  Personal AI ('mentor', 'note-agent', a config-defined id). Absent = the
   *  general agent. Read by the chat slot's drawer (whose asks are these) and
   *  the persona drift repair (which persona to rebuild). Same storage rules as
   *  walnut_agent: payload blob, local-only. */
  agent_id?: string;
  /** What a subtask is to its parent, said by whoever makes it (task_create `role`): 'reviewer' checks
   *  the parent's work (agents/reviewer-task.ts). Absent = work of its own. Payload blob, local-only. */
  role?: TaskRole;
  /** The task is a node of the org above the work (src/core/org/org-tree.ts):
   *  'main' is the user's one main agent (an Ask Walnut task), 'lead' a project's
   *  lead (its VP), made by Walnut on the project's first contact. Both are hidden
   *  from the task lists; the org chart and the chat slot show them. Payload blob,
   *  local-only, never pushed to sync backends. */
  org_role?: OrgRole;
  router_area_id?: string;
  router_links?: string[];
  router_paused?: boolean;
  /** A task the person (or an agent for them) listed among the Org page's routers because it
   *  routes or watches by itself: its own session, triggers and loops, on its own host
   *  (src/core/router/self-router.ts). Walnut adds no area, wake, profile or pause to it and
   *  never starts, stops or changes its session; the mark only lists it there, with the VPs it
   *  works with (`links`) and its name on the page (`name`, else its title). It stays work of its
   *  project. Payload blob, local-only. */
  self_router?: { links: string[]; at: string; by: string; name?: string } | null;
  /** A lead only: the other projects it leads, put under it by the user in the
   *  org chart (setProjectVp in src/core/org/org-store.ts). Each stays its own
   *  project with its own tasks; this lead is its contact. Payload blob,
   *  local-only, never pushed to sync backends. */
  org_leads?: string[];
  /** Main or a lead only: its standing instructions as written on the Org page or through the org
   *  ops (src/core/org/org-node-edit.ts), by the user or an agent (`by`: 'human' | 'agent' |
   *  `task:<id>`, with `by_name` as the user reads it; no `by` = the user; `for_user`: an agent wrote
   *  them at the user's request, so they count as the user's; `wording`: marks of edits that only
   *  reworded them, src/core/sessions/saved-wording.ts). Its session prompt
   *  carries them after its role line (session-context.ts), and a running session hears an edit
   *  through the instruction notice. `text` '' = cleared. Payload blob, local-only, never pushed to
   *  sync backends; an older Walnut ignores it and its extra fields. */
  org_instructions?: { text: string; at: string; by?: 'human' | 'agent' | `task:${string}`; by_name?: string; for_user?: boolean; wording?: string[] };
  /** A lead the user made as a VP to put projects under (the org chart's "New VP"): its own
   *  project is only its home, so the chart lists that project only while it has open work.
   *  Payload blob, local-only; an older Walnut ignores it. */
  org_vp_only?: boolean;
  /** Main or a lead only: its duty switches (src/core/org/duties/), by duty id. No row, or
   *  on:false, is off. Payload blob, local-only; an older Walnut ignores it. */
  org_duties?: Record<string, { on: boolean; at: string; by?: 'human' | 'agent' | `task:${string}`; by_name?: string }>;
  /** A lead only: the VP's name the user gave it on the Org page, when not its project's. The
   *  title stays the session's own (its turn-end topic may grow it), so the chart and the Org list
   *  read this instead (orgDisplayTitle). Payload blob, local-only; an older Walnut ignores it. */
  org_name?: string;
  /** The avatar the user or an agent chose for this task on the Org page (src/core/org/avatars/):
   *  a preset ("<character>:<colour>"), or a picture of its own (SVG text, or a PNG/JPEG/WebP data
   *  URL), with who set it and when. No row: the default the org hands out. Payload blob,
   *  local-only; an older Walnut ignores it. */
  org_avatar?: { preset?: string; svg?: string; image?: string; at: string; by?: string } | null;
  /** Main or a lead only: Walnut's own background start of its first session
   *  (src/core/org/org-autostart.ts), so the Org page can say it is starting, or why it could not
   *  start and offer Retry. Cleared once the node has a session. Payload blob, local-only; an
   *  older Walnut ignores it. */
  org_start?: { state: 'starting' | 'failed'; at: string; error?: string; attempts?: number };
  /** An automatic start of this task that waits for a free slot on a host
   *  (src/core/sessions/start-queue.ts): when it was queued, the task and session that asked,
   *  the host it would run on and why it waits, and the start as asked, so Walnut replays it by
   *  itself once a host that can run it has room. Cleared by any start of the task; null clears it.
   *  Payload blob, local-only, never pushed to sync backends; an older Walnut ignores it. */
  start_queue?: StartQueueEntry | null;
  /** The Org nodes this task is pinned to (src/core/org/org-pins.ts): the user's focus on that node,
   *  apart from the board's pins. One entry per node (`main`, or `project:<key>` for a VP), with who
   *  pinned it and when. Payload blob, local-only, never pushed to sync backends; an older Walnut
   *  ignores it. */
  org_pins?: OrgPin[];
  /** The plugin (its id) whose own view is the only place this task shows: a plugin whose
   *  manifest says `taskVisibility: "plugin"` stamps the tasks its agents run in. Hidden from
   *  the board, the task lists, default search, the Org page and every needs-you count, and
   *  never reported to a lead or Main (isPluginOnlyTask in src/core/org/org-tree.ts). Payload
   *  blob, local-only, never pushed to sync backends; an older Walnut ignores it and shows
   *  the task as before. */
  plugin_only?: string;
  /** The outside program that created this task with a sender key (core/program-owner.ts): its
   *  label, host and the key's hash. Its later messages into this task read as its instructions.
   *  Set only by a create; no update writes it. Payload blob, local-only; an older Walnut ignores it. */
  program_owner?: import('./sessions/task-record-types.js').ProgramOwner;
  /** Why a task in a project that syncs to an outside service is kept local
   *  (src/core/private-tasks/): the Walnut-side gate holds it while the small model judges it
   *  (`checking`), after it or the user's private words found it private (`private`), when the
   *  model could not answer (`unjudged`), or because someone chose Local (`chosen`). The task's `source` is 'local' meanwhile, so an older
   *  Walnut never pushes it either. Payload blob, local-only, never pushed. */
  sync_hold?: SyncHold;
  /** WAITING only: when the wait ends by itself (ISO datetime). At that time the
   *  task's session is woken like a trigger fire (src/core/task-wait-until.ts);
   *  with no session the task comes back as NEED_ACTION. A task entering WAITING
   *  without one gets `defaultWaitUntil()` (4 hours out); an explicit empty value
   *  waits until something else happens. Cleared by every move out of WAITING.
   *  Local-only, payload blob; never pushed to sync backends. */
  wait_until?: string;
  /** WATCH: when the user started watching the task (ISO datetime); absent = not watched.
   *  A watched task stays in front of the user in a Watching section at the top of the
   *  home task panel whatever its phase (an open, waiting or completed task alike). It
   *  changes nothing else: not the phase, the board tier, the pin or the read marker.
   *  Set by the user or an agent (`task_update`), '' clears it. Local-only, payload blob,
   *  never pushed to sync backends; an older Walnut keeps it in the payload and ignores it. */
  watched_at?: string;
  /** BACKGROUND: when the task was put in the Background group of the home task list (ISO
   *  datetime); absent = not in it. It is for long-running work, such as a recurring job, that should
   *  not surface on each status change. An open task in Background is drawn in
   *  that group only, whatever its user status: never under Needs you, Working or Waiting; a
   *  completed one goes under Completed like any other. It is not a status and changes nothing
   *  else (phase, tier, pin, user_status). Placed by a person or an agent (`task_update`), never
   *  by a rule; '' takes it out. Putting a task in Background ends its watch, and watching it
   *  takes it out. Local-only, payload blob, never pushed to sync backends; an older Walnut
   *  keeps it in the payload and ignores it. */
  background_at?: string;
  /** The session's own plain-words report of its last turn for the user (the self-report's
   *  FOR_USER_* lines): state, ask, what it waits on, now, next, when. Local-only, payload blob. */
  status_report?: StatusReport;
  /** Its question to the user that a lead, VP or Main answered in the user's place (task_send
   *  answers_ask, sessions/ask-answer.ts): while it asks the same, it is not Needs you
   *  (same-ask.ts answeredAbove). Local-only, payload blob. */
  ask_answered?: AskAnswer;
  /** Every such answer still kept, oldest first, at most ASKS_ANSWERED_MAX (same-ask.ts): a second
   *  answer no longer takes the first one's place. Local-only, payload blob. */
  asks_answered?: AskAnswer[];
  /** Answers for the user that were taken back (sessions/ask-withdraw.ts), oldest first, at most
   *  ASKS_WITHDRAWN_MAX: which ask, whose answer, who withdrew it and why, and whether the task was
   *  told (one still to tell rides its next message). Local-only, payload blob. */
  asks_withdrawn?: AskAnswerWithdrawal[];
  /** The ONE status the user sees (src/core/user-status.ts), derived on the server from the
   *  phase, the live session, open letters, Board choices, reply requests, triggers and
   *  `status_report`, and kept current by user-status-sync.ts. Every surface (Board, Org, task
   *  list, iOS) reads this instead of the phase. Local-only, payload blob. */
  user_status?: UserStatus;
  /** The user's snoozes of single items it asks (action-needed.ts): an approval, a prompt, a letter,
   *  a choice or its ask, each until a time, without snoozing the task. Local-only, payload blob. */
  action_snoozes?: import('./action-needed.js').ActionSnooze[];
  /** Main's or a lead's Brief: the short letter to the user its session edits itself
   *  (brief_write, sessions/brief-write.ts), shown above its chat on the Org page. Local-only, payload blob. */
  brief?: TaskBrief;
  /** The last refresh turn Walnut asked of Main or a lead because the user opened it while its
   *  Brief was stale (src/core/sessions/brief-refresh.ts). Local-only, payload blob. */
  brief_refresh?: import('./sessions/brief-fresh.js').BriefRefreshRecord | null;
  /** Its latest result (src/core/peers/structured-reply.ts): from its session's reply to a request
   *  (`task_send` with `in_reply_to`) or from the call that completed it, with `result` / `evidence`
   *  / `not_done`. A non-empty `not_done` not yet taken up or dropped reads as Partial on the Board,
   *  in the Brief and in its parent's open items. Local-only, payload blob. */
  result_report?: TaskResultReport;
  /** A reviewer task's latest score out of 10 (function / UX / UI), from a reply's or a completion's
   *  `score` (peers/structured-reply.ts). Kept apart from result_report, which a later reply or close
   *  replaces: a review's verdict stays. Usage & Costs' engine comparison reads it. Local-only, payload blob. */
  review_score?: TaskReviewScore;
  /** What a team stop turned off under this task (sessions/team-stop.ts); team_resume turns it back on. */
  team_stop?: import('./sessions/task-record-types.js').TeamStopRecord | null;
  /** The last team move asked of this task: each member's step (sessions/team-move.ts). */
  team_move?: import('./sessions/task-record-types.js').TeamMoveRecord | null;
  /** What it left on a host that could not be reached, and whether it came (transfer/fetch-left-work.ts).
   *  Its own field: a later move or switch replaces engine_switch while the files are still owed. */
  owed_files?: import('./sessions/task-record-types.js').OwedFiles | null;
  /** The last re-check Walnut asked of a "needs you" nobody checks by script
   *  (sessions/needs-recheck.ts); null clears it. */
  needs_recheck?: import('./sessions/task-record-types.js').NeedsRecheck | null;
  /** Other teams' news on the matter of its open asks already brought in (sessions/matter-news.ts),
   *  one entry per ask. */
  matter_news?: import('./sessions/task-record-types.js').MatterNews[] | null;
  /** Its asks of the user it was told another place asks already (sessions/standing-asks.ts), one
   *  entry per pair. */
  standing_asks?: import('./sessions/task-record-types.js').StandingAsk[] | null;
  /** Up to which answer of the user's (its time) its status question listed them (recent-answers.ts). */
  answers_listed_at?: string | null;
  /** Cards it pointed its decision at and was told of: his later words there reach it too
   *  (sessions/card-answered.ts). */
  card_follows?: import('./sessions/task-record-types.js').CardFollow[] | null;
  /** His answers to questions of its own on another task's card that it was told (sessions/card-answered.ts toldOf). */
  answers_told?: import('./sessions/task-record-types.js').AnswerTold[] | null;
  /** Cards it was told his pick on, whichever way: told again when another pick stands there
   *  (sessions/pick-follow.ts). */
  pick_follows?: import('./sessions/task-record-types.js').PickFollow[] | null;
  /** Letters whose answer, told to it, a task gave in the user's place: his own reaches it too, once
   *  (sessions/letter-answered.ts). */
  letter_follows?: string[] | null;
  /** Triggers its session armed to watch its ask of the user or one of its letters
   *  (trigger_create `watches`): the 4-hour re-checks skip what a live one watches
   *  (sessions/recheck-watch.ts). */
  recheck_watch?: import('./sessions/task-record-types.js').RecheckWatch[] | null;
  /** A watch on this task (task_watch): who hears where it stands, and how often at least
   *  (src/core/sessions/task-watch.ts). Every status it gives restarts the clock; a completion ends it. */
  watch?: import('./sessions/task-record-types.js').TaskWatch | null;
  /** Walnut's read of where its last turn stopped, for a hand-back with no report of its own
   *  (src/core/sessions/last-words.ts): the status shows these words as its ask. Local-only. */
  last_words?: import('./sessions/task-record-types.js').LastWords | null;
  /** What the task said of its work while at it, between two turn ends (sessions/working-status.ts). */
  work_words?: import('./sessions/task-record-types.js').WorkWords | null;
  /** When a person (a request with no caller session) set this task to NEED_ACTION: their own
   *  ask, which reads Needs you while that phase stands (src/core/sessions/person-needs.ts). */
  needs_marked_at?: string | null;
  /** Task-level working directory override. Takes precedence over project default_cwd in session resolution. */
  cwd?: string;
  /**
   * Where `cwd` lives: the folder as it was recorded and its host (a host alias as config.hosts
   * names it, or '__local__' for the machine the leading Walnut server runs on, named as the leader
   * names hosts, as `workspace.host` is; a leader switch swaps the two machines' names:
   * leader/switch/task-hosts.ts). Written with every write of `cwd` (sessions/folder-record.ts
   * folderRecord; ratchet tests/core/sessions/task-cwd-host-guard.test.ts) and read only through
   * its twin recordedFolderHost: the host is trusted only while `cwd_place.cwd` is still
   * `cwd` (trailing slashes aside) and the host is still configured, and a '__local__' only on the
   * machine that wrote it (`cwd_place.machine`, its stable id, task-manager.ts placeOf): a leader
   * switch made by an older Walnut, which moves no host, leaves '__local__' naming another machine
   * than the one that recorded it, and such a place reads as not known. Otherwise, and on a row with no
   * place (an older Walnut's, or a folder a person picked with no host), the host is not known and a
   * start finds it exactly as before (sessions/launch-place.ts: where the task's sessions ran in the
   * folder, else the project's default host). Payload blob, local-only, never pushed to sync backends.
   *
   * An older Walnut keeps the field (the payload round-trips) but never reads it, and reads `cwd` as
   * it always did: a task moved to another host (its `cwd` now that host's folder) resolves by where
   * its sessions ran, so a start naming that host takes the folder, one naming no host gives way to
   * the project's default folder, and the console's Start (folder, no host) is refused by the spawn's
   * folder check on this machine ("Working directory no longer exists"; the session panel then
   * offers the task's own directory). A folder the older version writes into `cwd` (a routine run
   * placed on another host, a folder change after a move) no longer matches `cwd_place.cwd`, so after
   * an upgrade the old host is not paired with it; only the very same path on another host would
   * still read as the recorded host's.
   */
  cwd_place?: import('./sessions/folder-record.js').FolderPlace;
  /**
   * Where a VP, lead or router node itself runs (org-own-folder.ts runsInOwnFolder): its own task
   * directory on this host ('__local__' stamped with the machine that wrote it, as cwd_place is).
   * Apart from `cwd`, which stays the folder its subtasks inherit. Written on a move
   * (engine-switch-place.ts takeoverPlace) and on its starts; its next start that names no host
   * runs there (task-launch-plan.ts, the console's Start). Read only through recordedNodeHost
   * (sessions/folder-record.ts): a host Settings removed or turned off is not known. Never inherited.
   * Swapped at a leader switch (leader/switch/task-host-fields.ts). Payload blob, local-only; an
   * older Walnut ignores it and starts the node on its folder's host, as before.
   */
  node_place?: import('./sessions/folder-record.js').NodePlace;
  /** Set by the cwd rename detector / turn-end check when task.cwd no longer exists on disk.
   *  UI surfaces a warning; cleared when cwd is updated to a valid path. */
  cwd_missing?: boolean;
  /** The task's isolated workspace, when it asked for one (src/core/workspaces/).
   *  Records its host. Local-only, payload blob; never pushed to sync backends. */
  workspace?: import('./workspaces/types.js').TaskWorkspace;
  /** The Kubernetes pod made for this task (core/pods/types.ts). */
  pod?: import('./pods/types.js').TaskPod | null;
  /** ISO timestamp — server-side lastModified from last successful push response.
   *  Used for echo detection on pull. Local-only, never pushed to remote. */
  _syncedAt?: string;
  /** Plugin-specific extension data. Keys are plugin IDs (e.g. 'ms-todo', 'plugin-a'). */
  ext?: Record<string, unknown>;
}

/**
 * The task fields that are read markers rather than content. A patch touching
 * ONLY these must not bump `updated_at` — see updateTask and the web optimistic
 * layer's applyFieldUpdate, which share this one definition.
 *
 * A list (not a bare string) because "is this patch only marker keys?" is the
 * question both call sites ask, and a second viewer-state field would join here
 * rather than duplicating the check.
 */
export const READ_MARKER_KEYS: readonly string[] = ['unread'] as const;

/**
 * A row of the `task_projects` registry — the single grouping layer.
 *
 * `source` is the sync-claim point (one provider per project at most; Inbox —
 * the empty project — has no row and can never be claimed). `metadata` holds
 * everything the retired `.metadata_project` sentinel task used to carry:
 * default_cwd, default_host, summary, summary_task_count, plus migration
 * bookkeeping (legacy_category) and the MS To-Do remote list alias (remote_list).
 */
export interface ProjectRecord {
  source: TaskSource;
  order_index?: number;
  metadata?: Record<string, unknown>;
}

export interface TaskStore {
  /** Legacy on-disk version marker. Preserved for existing tasks.json files
   *  and tests; no live code reads it. */
  version?: 1 | 2 | 3 | 4;
  tasks: Task[];
  /** Project registry, keyed by project name (case-insensitive identity — the
   *  SQLite PK is COLLATE NOCASE). Never contains a '' (Inbox) key. */
  projects?: Record<string, ProjectRecord>;
  /** Folder registry: group_id → { label, project, parent_id, hidden }. Maps the
   *  local-only Task.group_id to a per-project folder (nestable via parent_id).
   *  Folders are never auto-pruned — an empty folder is valid (create first, drag
   *  tasks in later); only an explicit deleteFolder removes one. Local-only;
   *  never synced. */
  task_groups?: Record<string, TaskGroupRecord>;
  /** User-defined focus tiers (ordered). Ids are `ct_` + 8 base36 chars; a task's
   *  focus_tier may reference one. Tasks pointing at a deleted/unknown tier
   *  self-heal to satellite. Local-only; never synced. */
  custom_tiers?: CustomTierRecord[];
}

export interface CustomTierRecord {
  /** Stable id (`ct_` + 8 lowercase base36 chars), stored in Task.focus_tier. */
  id: string;
  /** Display name shown in pickers and Settings. */
  label: string;
}

export interface TaskGroupRecord {
  /** Human-readable folder name (AI-generated on creation; user-renamable). */
  label: string;
  /** The project this folder belongs to ('' = Inbox). Every member task must be
   *  in the same project; backfilled by the v10 migration (majority project wins,
   *  minority members leave the folder). Optional in the type only for
   *  pre-migration snapshots — post-v10 it is always present. */
  project?: string;
  /** Parent folder id (nesting). Must reference another folder in the SAME
   *  project; cycles rejected, depth capped (see FOLDER_MAX_DEPTH). Absent =
   *  top-level folder directly under the project. */
  parent_id?: string;
  /** When true, the folder is collapsed/hidden from the Focus (pinned) area — its
   *  members and membership are untouched, only the pinned rendering skips them.
   *  The folder still renders normally elsewhere; unhide via a member's
   *  kebab menu. Local-only, never synced. */
  hidden?: boolean;
}

export type ContextSourceId =
  | 'task_details' | 'project_memory' | 'project_task_list'
  | 'global_memory' | 'daily_log' | 'session_history' | 'conversation_log'
  | 'main_global_memory' | 'main_daily_log'
  | 'journal_recent'
  | 'working_memory';

export interface ContextSourceConfig {
  id: ContextSourceId;
  enabled: boolean;
  token_budget?: number;  // override default budget
}

/**
 * An agent is a persona for a Claude Code session (an Ask lane, a subagent-runner
 * dispatch, a hook's run_agent): its name, prompt and context. Every run is a
 * normal session, so the session decides model, tools and directory. Older
 * definitions may still carry runner, model, provider, region, max_tokens,
 * max_tool_rounds, allowed_tools, denied_tools, working_directory, skills or
 * stateful (fields of the removed in-process agent loop): they load and are
 * ignored (agent-registry.ts, LIVE_AGENT_FIELDS).
 */
export interface AgentDefinition {
  id: string;
  name: string;
  description?: string;
  system_prompt?: string;
  /** Context sources to inject when invoked with a task. */
  context_sources?: ContextSourceConfig[];
  /** True for agents that appear in the main chat console (AgentSwitcher). */
  console?: boolean;
  source: 'builtin' | 'config' | 'plugin';
  /** True when a config entry overrides (shadows) a builtin agent with the same ID. */
  overrides_builtin?: boolean;
}

export type AgentRunStatus = 'queued' | 'running' | 'completed' | 'error';

export interface AgentRun {
  runId: string;
  agentId: string;
  task: string;
  taskId?: string;
  runner: 'embedded' | 'cli';
  status: AgentRunStatus;
  startedAt: string;
  completedAt?: string;
  result?: string;
  error?: string;
  usage?: { input_tokens: number; output_tokens: number };
  history?: unknown[];
}

export interface AgentConfig {
  // Retired and read by nothing: `region`, `maxTokens`, `available_models` (the
  // agent form's model list). Older config.yaml files and an older leader's
  // config copy still carry them (replication/config-allowlist.ts admits them).
  agents?: Omit<AgentDefinition, 'source'>[];
  /**
   * Triage throttling. Turn-complete triage trailing-debounces by `debounce_minutes`
   * (default 4) so a burst of interactive turns collapses into one end-of-interaction
   * triage. `notify_mode` gates the expensive home-chat notification:
   *   - 'off' (default): never wake the home chat; task.summary still updates (poll model)
   *   - 'buffered': an older value (it nudged the heartbeat, which is gone); acts as 'off'
   *   - 'realtime': enqueue a home-chat turn immediately on each Outcome-B milestone
   */
  triage?: {
    debounce_minutes?: number;
    notify_mode?: 'off' | 'buffered' | 'realtime';
  };
  /** Default reasoning-effort passed as --effort to claude CLI sessions (low/medium/high/max).
   *  Unset = let the CLI/API pick its default (resolves to 'high'). */
  session_effort?: SessionEffort;
  /** Model ID for the main AI agent. Defaults to DEFAULT_MODEL. */
  main_model?: string;
  /** Model ID for cheap background parses (quick-task parse, fork/conversation titles); unset = first haiku in the provider catalog. */
  fast_model?: string;
  /**
   * Opt IN to the composers' background natural-language parse (the draft column's
   * launch pills and quick-add's date/project guesses). DEFAULT OFF, and it stays
   * off until someone asks for it, because the feature's cost is paid on the one
   * resource the whole UI shares. On a CLI provider `fast_model` resolves to the
   * catalog's `claude_cli` haiku, so every parse spawns a whole `claude -p`
   * process; measured 2026-09-17, all 144 of them blew the 10s abort in
   * quick-task-parse.ts (a bare spawn is ~5s before any prompt), so the feature
   * returned nothing but burned ten seconds a call. Each call is a POST, and
   * client.ts prioritises non-GETs, so those ten-second no-ops took all six
   * connection slots ahead of the GETs the user was waiting on. Turning this on
   * without also setting `fast_model` to a DIRECT-API model re-creates that.
   */
  quick_parse?: boolean;
  /** File a quick-start session's new task into the best-matching project
   *  (session-organize.ts). Unset = on; `false` leaves every such task in the
   *  Inbox. Settings › Tasks › Smart task creation. */
  session_organize?: boolean;
  /** Preferred language for AI-generated UI text (diff summaries etc.), ISO
   *  639-1 (e.g. 'zh'). Unset = follow the browser locale, else English. */
  language?: string;
  /** Default provider name for the main agent. Maps to config.providers[name]. */
  main_provider?: string;
}

/** What a replica keeps a read copy of (hosts.<key>.keep, cloud_bridge.keep; core/host-replica.ts).
 *  Each is on unless set false (a host added now is written with `notes: false`, and one
 *  that says nothing keeps no notes: core/hosts/new-host-keep.ts); a kind turned off is removed from the replica, and what is
 *  not kept is answered by this Mac. A host's own work (its sessions, their tasks, triggers,
 *  the team Board, replies) is always kept. */
export interface ReplicaKeepConfig {
  notes?: boolean;
  /** Vault folders, or single notes (with or without `.md`), never copied to this replica. */
  notes_exclude?: string[];
  memory?: boolean;
  skills?: boolean;
  /** The pictures and files in the notes (core/attachment-replica.ts), on every
   *  replica whose daemon keeps them. On unless set false, and only while `notes` is kept. */
  attachments?: boolean;
}

/** The kinds this Mac copies to a replica (docs/plan/walnut-replica-servers-impl.md, WP4).
 *  Unset keys keep the default, the same for every replica: every kind on. */
export interface ReplicaCopiesConfig {
  sessions?: boolean;
  requests?: boolean;
  boards?: boolean;
  inbox?: boolean;
  inbox_bodies?: boolean;
  routines?: boolean;
  conversations?: boolean;
  prefs?: boolean;
  config?: boolean;
  /** The Ask personas, so a new ask starts on the host while the Mac is away (WP12). */
  personas?: boolean;
  /** Each recent conversation's messages. */
  conversation_bodies?: boolean;
}

/** Every kind of Task.sync_hold (its `state`). A path that clears holds names the kinds it owns
 *  (private-tasks/hold-owner.ts); tests/core/private-tasks/hold-owner.test.ts walks this list. */
export const SYNC_HOLD_STATES = ['checking', 'private', 'unjudged', 'chosen'] as const;
export type SyncHoldState = typeof SYNC_HOLD_STATES[number];

/** A task's free-text fields: what an outside service receives of it, and what its content
 *  rules and the private-task checks read (push-check.ts, task-manager.ts pluginContentRefusal). */
export type TaskTextField = 'title' | 'description' | 'note' | 'summary';
export const TASK_TEXT_FIELDS: readonly TaskTextField[] = ['title', 'description', 'note', 'summary'];

/** See Task.sync_hold. */
export interface SyncHold {
  /** The outside service the task would sync to (its project's source); `local` while its project
   *  syncs nowhere: the task was made private there, and the hold names a service once it has one. */
  target: TaskSource;
  /** `checking` = the model is judging it; `private` = the user's words or the model found it
   *  private; `unjudged` = the model could not answer; `chosen` = a person or an agent made it
   *  local (at its create, or by turning a synced task local). */
  state: SyncHoldState;
  /** What decided: the user's words, the model, a person or an agent. */
  by?: 'words' | 'model' | 'user';
  /** `project`: made by a project-level step that only stops syncing (a project made local, a
   *  task moved into another service's project), so that project going local clears it. Absent:
   *  the task's own hold, which no project change clears (hold-owner.ts). An older Walnut ignores it. */
  via?: 'project';
  /** `unknown`: whether its maker asked for local only is not known (AddTaskInput localUnknown): only a
   *  person sends it. `private`: its maker said so (AddTaskInput private_asked), not a launch's default;
   *  the companion writes it so the primary keeps the hold in a project that syncs nowhere too. */
  asked?: 'unknown' | 'private';
  /** Local was its create's plain choice (a launch's default, the Local pick), not a decision about its
   *  text. Dropped by any later decision. Absent on holds an older Walnut wrote. A hold is about
   *  syncing out, whatever made it. */
  at_birth?: true;
  /** Taken from its parent, which was kept local, not decided for this task: it lasts only while
   *  the parent is kept local, then the task is judged on its own (hold-tending.ts). Absent on
   *  holds an older Walnut wrote. */
  from_parent?: true;
  /** Stored by an older Walnut on a hold whose choice only followed its parent; nothing writes it now. Read as it was
   *  where a move or a freed parent treats the hold (private-tasks/agents-kept.ts, hold-owner.ts readsAsInherited). */
  follows_parent?: true;
  /** Stored by an older Walnut when the task's own session said it holds nothing private; nothing writes it now. Read as
   *  it was where a move treats the hold (private-tasks/agents-kept.ts). It never let the task out to an outside
   *  service. A new judgment drops it (ownHold). */
  outside_only?: { at: string; sid: string; hash: string };
  /** `unjudged` because the model gave no answer (a timeout, an error), this many times in a row:
   *  the check runs again later (hold-tending.ts). Absent when asking again would change nothing
   *  (its text breaks the service's content rule) and on holds an older Walnut wrote. */
  no_answer?: number;
  /** One line the user reads on the task. */
  reason?: string;
  /** ISO time of the last change. */
  at: string;
  /** The decision letter that asks the user, while it is open. */
  letter_id?: string;
  /** What the user read of this task in the letter that asks to send it (private-tasks/ask-to-send.ts):
   *  their press sends it only to that service, from that project; `text` is the hash of its text then,
   *  and a text changed since is checked before it goes. */
  asked_send?: { letter: string; target: TaskSource; project: string; text: string };
  /** How many times the gate judged it (a text that changed while it was judged is judged again). */
  tries?: number;
  /** A synced task turned local: its copy in the outside service, so a later "archive" or
   *  "neutralize" still reaches it and "Sync to …" links it again instead of making a second one.
   *  `ext` is the remote identity it had; `state` what was done to the copy since. */
  outside?: { source: TaskSource; ext: Record<string, unknown>; state: 'kept' | 'archived' | 'neutralized';
    /** The hash of each text the copy held when the task stopped syncing: closing the copy later sends
     *  nothing the task says since (push-check.ts textHeldOutside). Absent on an older Walnut's holds. */
    said?: Partial<Record<TaskTextField | 'conversation_log', string>> };
}

/** Private tasks (Settings › Task providers): what keeps a task out of an outside service. */
export interface PrivateTasksConfig {
  /** The rules of each task provider, by plugin id (src/core/private-tasks/provider-rules.ts). */
  providers?: Record<string, ProviderSyncRules>;
  /** Hard rules a provider without its own list uses: words or `/patterns/`, one per entry
   *  (private-words.ts). Older Walnut versions read only this list. */
  words?: string[];
  /** The AI rule's default switch for a provider that sets none (default true). Older Walnut
   *  versions read only this switch. */
  model_check?: boolean;
  /** Earlier form of a provider's `check` (2026-11-01): `self` = off, `shared` = on. Read only. */
  audience?: Record<string, SyncAudience>;
}

/** What a task must pass before it syncs to one task provider. */
export interface ProviderSyncRules {
  /** Check tasks before they sync here. Unset = the plugin manifest's `syncAudience`: off for a
   *  service only the user reads, on for one others read (and for a plugin that says nothing). */
  check?: boolean;
  /** Hard rules: words or `/patterns/`; a task that matches one fails. Unset = `words` above. */
  words?: string[];
  /** Run the AI rule (default: `model_check`, else true). */
  ai?: boolean;
  /** The AI rule in the user's words: what to keep out of this service. Unset = the default rule. */
  ai_rule?: string;
}

/** Who reads a sync service, as a plugin manifest declares it (`syncAudience`). */
export type SyncAudience = 'self' | 'shared';

/** `session.history_remote`: where old session history is kept off this machine. */
export interface HistoryRemoteConfig {
  enabled?: boolean;
  /** Days after which compressed history goes to the bucket; 0 = off. Default 180. */
  days?: number;
  bucket?: string;
  region?: string;
  /** An S3-compatible endpoint (Cloudflare R2, MinIO, ...); empty = AWS S3. */
  endpoint?: string;
  /** Path-style addressing, which most S3-compatible stores want. Default: true with an endpoint. */
  force_path_style?: boolean;
  /** Object names start with this. Default 'walnut-history'. */
  prefix?: string;
  /** Where the credentials come from: the AWS chain (env, default profile, SSO, instance role) or a named profile. */
  auth?: { method?: 'aws_chain' | 'profile'; profile?: string };
}

export interface Config {
  /** Optional experiments. Each missing flag reads its registry default. */
  experimental?: Record<string, boolean>;
  /**
   * When an experiment came on for this install, written by the server only (an ISO time per id):
   * `threads_holding_ack` (core/org/holding-ack-switch.ts) reads holding words filed before it as read.
   * Taken off when the experiment is no longer in force, so turning it on again moves it forward.
   */
  experimental_on?: Record<string, string>;
  version: 1;
  user: { name?: string };
  /** The org's own names, set on the Org page (src/core/org/org-settings.ts): the org's name
   *  (default "Org") and the user's role at the top of the org chart (default "Founder"). */
  /** The org above the work (src/core/org/org-settings.ts): its name, the user's role on the chart,
   *  and `enabled`: `false` turns the whole org off (no Main or VP session started, none of the
   *  org's own messages; org-enabled.ts). Absent = on, so an install that never set it keeps it. */
  /** The org's own settings (core/org/org-settings.ts). `directors_layout` / `directors_projects`: how
   *  the Org page lists Directors (default 'fold' / true; only the other value is written). */
  org?: {
    name?: string; founder_title?: string; enabled?: boolean; directors_layout?: 'fold' | 'sections'; directors_projects?: boolean;
    /** His own version of an Organize action's prompt, per action id (org/organize/prompts.ts); absent: the action's default. */
    organize_prompts?: Record<string, { text: string; at: string; by?: string }>;
  };
  /** Whether an agent's step waits for the person's yes (core/approvals/ask-me.ts). `ask_me`
   *  absent or false: none of Walnut's own steps waits (a post, a send, a browser step), each is
   *  recorded as done without asking; true: every one asks. A script's `walnut approve` asks
   *  either way. Only a person changes it (routes/config.ts). */
  approvals?: { ask_me?: boolean };
  /** Outward text (core/outbound/sensitive-hold.ts): `sensitive_check: false` turns the personal-matter hold off; `sensitive_phrases` adds the person's own phrases. */
  outbound?: { sensitive_check?: boolean; sensitive_phrases?: string[] };
  /** Passwords (core/vault/). `unlock_for`: "Keep Passwords unlocked" (core/vault/unlock-length.ts:
   *  idle, 1h, 12h, 48h (default), restart, always). `auto_lock_minutes`: the idle choice's minutes
   *  (default 15, at most 720); a config with only it reads `idle`. `bitwarden_daily`: sync from
   *  Bitwarden every day at 04:00 (core/vault/sources/bitwarden/run.ts), off unless set. `sources`: the
   *  sync sources the person added in Settings (core/vault/sources/index.ts), e.g. ['bitwarden']. */
  passwords?: { auto_lock_minutes?: number; unlock_for?: 'idle' | '1h' | '12h' | '48h' | 'restart' | 'always'; bitwarden_daily?: boolean; sources?: string[] };
  /**
   * The Claude Code model and reasoning effort a task's session spawns with when nobody picked
   * one for it (Settings > Sessions; core/sessions/claude-launch-defaults.ts). Unset = none: no
   * --model / --effort, so Claude Code's own settings decide. A pick at create, the session's
   * own (a switch in it) and the project's default_effort win over these. Its own top-level key
   * (not under `defaults`) so a replica that predates it refuses only this row of the copy.
   */
  launch_defaults?: { model?: string; effort?: SessionEffort };
  defaults: {
    priority: TaskPriority;
    /** Default platform/source for new tasks created via quick-add. Unset = 'local'
     *  (created locally, never blocks on an external sync round-trip). User picks this
     *  in Settings → General. */
    platform?: TaskSource;
    /** Optional default project for new quick-add tasks. Unset/'' = Inbox. */
    project?: string;
    /**
     * Coding-agent engine every Walnut-initiated session inherits when the
     * launch names none (Ask Walnut, AI actions, triage runs, routines). Unset
     * or unknown = 'claude' — the default lives at the READER
     * (core/agents/default-engine.ts), never in DEFAULT_CONFIG. A launch that
     * picks its own engine still wins.
     */
    engine?: SessionEngine;
    /**
     * Where a new task starts while the default engine is out of usage on its host
     * (core/agents/fallback-engine.ts). Absent = off: it starts on the default engine,
     * which waits for the reset. Only launches that name neither an engine nor a model use it.
     */
    fallback_engine?: FallbackEngineSetting;
    /**
     * Share new task work between engines (core/agents/engine-split.ts): a task start that
     * names no engine, model or effort takes the entry furthest below its weight's share of
     * the last 14 days' picks, among those its host can run. Two or more entries turn it on.
     */
    engine_split?: EngineSplitEntry[];
    /** The split's switch: true keeps `engine_split` as it is but shares nothing (Settings' off switch). */
    engine_split_off?: boolean;
    /**
     * The projects the split shares (task `project` names, case-insensitive). Absent or empty =
     * every project; a task in any other project runs on the default engine as if the split were off.
     */
    engine_split_projects?: string[];
  };
  provider: {
    type: string;
    model?: string;
    bedrock_region?: string;
    bedrock_bearer_token?: string;
  };
  /** Multi-provider configuration. Each key is a provider name, value is protocol + auth config.
   *  When absent, auto-synthesized from legacy `provider.*` fields + env var auto-detection. */
  providers?: Record<string, import('../model/providers/types.js').ProviderConfig>;
  /** Per-engine settings, keyed by engine id (`custom`, `codex`, ...). */
  engines?: Record<string, EngineConfigEntry>;
  usage?: {
    proxy_log_dirs?: Record<string, string>;
    /** Your own per-model rates (USD per million tokens); they win over every other price source. */
    prices?: Record<string, import('./usage/price-resolve.js').UserPriceRates>;
  };
  agent?: AgentConfig;
  /** Private tasks: kept local in projects that sync to an outside service (PrivateTasksConfig). */
  private_tasks?: PrivateTasksConfig;
  /** Plugin configurations. Keys are plugin IDs (e.g. 'ms-todo'). Each plugin defines its own config schema. */
  plugins?: Record<string, Record<string, unknown> & { enabled?: boolean }>;
  /** Per-plugin AI switch and monthly budget for `walnut.ai.run` (src/core/ai/ai-policy.ts). Kept
   *  out of `plugins.<id>` on purpose: a plugin may patch its own section, never its own budget. */
  plugin_ai?: Record<string, { enabled?: boolean; monthly_usd?: number }>;
  /** Where each plugin's jobs run (src/core/plugin-jobs/): `run_on` is a host key, or unset /
   *  `__local__` for this computer. Kept out of `plugins.<id>` for the same reason as
   *  `plugin_ai`: a plugin may patch its own section, never move its own code. */
  plugin_jobs?: Record<string, { run_on?: string }>;
  /** External calendar display (EventKit — all macOS system-account calendars).
   *
   *  LEGACY as of the calendar becoming a plugin: the live section is `plugins.calendar`
   *  (`CalendarPluginConfig` in src/integrations/calendar/service.ts, where `enabled` is
   *  spelled `source_enabled`). `migrateConfigToPlugins` COPIES this key rather than moving
   *  it so a rollback still finds it; delete this whole block, that copy block and the
   *  plugin's `mergeCalendarConfig` fallback together once 0.4.6 has shipped. */
  calendar?: {
    /** Master toggle. Default: true (source still reports unavailable off-macOS). */
    enabled?: boolean;
    /** Calendar ids the user hid in Settings → Calendar. */
    hidden_calendar_ids?: string[];
    /** When set, ONLY these calendar ids are visible — every other calendar
     *  (including ones added to the Mac later) stays hidden. Stronger than the
     *  denylist for kiosk/demo/shared-screen setups; hidden_calendar_ids still
     *  applies on top. */
    visible_calendar_ids?: string[];
    /** Background poll interval: how often cached windows are re-read so open
     *  views hear about changes nobody asked for. Default: 15. This is NOT the
     *  read staleness bound — see read_ttl_seconds. */
    refresh_minutes?: number;
    /** How stale a served read may be before it re-reads the calendar. Default:
     *  60. Re-reading a month window costs ~0.25s, so keep this small; 0 means
     *  never serve from cache. */
    read_ttl_seconds?: number;
  };
  /** Where to install plugins from ("plugin store"). Two kinds, one list:
   *  a git repo `{url, ref?, enabled?}` (cloned) or an npm registry package
   *  `{type: 'npm', spec, enabled?}` (installed with --ignore-scripts). Both land
   *  under ~/.open-walnut/plugin-stores/<slug>/ and are scanned for plugin dirs
   *  (manifest.json). Legacy git entries have no `type`, so an old config keeps
   *  working unchanged. Only the url/spec the user asked for is recorded here —
   *  the resolved version, integrity and errors are runtime state in
   *  plugin-stores/sources.json. */
  plugin_sources?: Array<
    | { url: string; ref?: string; enabled?: boolean; auto_update?: boolean }
    | { type: 'npm'; spec: string; enabled?: boolean }
  >;
  favorites?: {
    projects?: string[];
    /** Vault-relative note paths (WITH .md), e.g. "PARA/foo.md". Toggled from the notes editor/tree. */
    notes?: string[];
  };
  ordering?: {
    /** Flat project display order (single grouping layer). */
    projects?: string[];
    /** Hand-placed divider lines inside the pinned tier lists (see
     *  `TierSeparator` in web/src/components/tasks/tier-separators.ts). Purely
     *  visual: a separator carries no tasks and no behaviour, it just splits a
     *  tier (or one project run inside it) into bands the user can name in
     *  their head. Anchored to the task ids ABOVE and BELOW it — never to an
     *  index — so a reorder or a completed task moves the line with its
     *  neighbours instead of stranding it. */
    separators?: Array<{
      /** `sep_<random>` — stable across reorders, so a drag is an update. */
      id: string;
      /** Tier it belongs to: 'focus' | 'satellite' | 'wait' | `ct_*`. */
      tier: string;
      /** Which tier view mode shows it. The two modes are independent orders,
       *  so a line placed in one is meaningless in the other. */
      mode: 'project' | 'custom';
      /** Optional heading text ("Now", "Next"…). A named line renders as a
       *  section heading; an unnamed one stays a plain divider. Layout-only
       *  either way — no task ever references it. */
      label?: string;
      /** mode 'custom': task id directly ABOVE the line ('' = top of the list). */
      after?: string;
      /** mode 'custom': task id directly BELOW the line ('' = bottom of the list). */
      before?: string;
      /** mode 'project': the FOLDER directly above the line ('' = Inbox, a real
       *  folder). In this mode a folder is one whole unit, so a line sits between
       *  two folders and never inside one. Absent = top of the tier. */
      afterProject?: string;
      /** mode 'project': the folder directly below the line. Absent = tier bottom. */
      beforeProject?: string;
      /** LEGACY, read-only: the run a project-mode line used to sit INSIDE, from
       *  before a folder was atomic. Read as `beforeProject`; never written. */
      project?: string;
    }>;
  };
  session_server?: {
    /** Whether to use the SDK session server instead of CLI sessions. Default: false. */
    enabled?: boolean;
    /** Port for the local session server. Default: 7890. */
    port?: number;
  };
  /** The user's own capability tags for THIS machine (`__local__`), as `hosts.<alias>.capabilities`
   *  is for another host (core/hosts/capabilities.ts). */
  local_capabilities?: string[];
  /** The host network (core/net/net-mac.ts): on once the user made the first invite;
   *  `removing` lists machines whose Remove has started (finished by the next sync). */
  net?: {
    enabled?: boolean;
    removing?: string[];
    /** How machines reach each other when not directly (Settings): own (the companion's relay), public (n0), none. */
    relay?: 'own' | 'public' | 'none';
    /** With no companion: the machines that joined this Mac, by network id. */
    joined?: Record<string, { name: string; platform?: string; addedAt: number }>;
    /** Where this Mac last reached each machine, by network id (src/core/net/net-where.ts). */
    where?: Record<string, { addrs?: string[]; relay?: string }>;
    /** The ports on this Walnut's own 127.0.0.1 a machine's hub forward may reach, and which
     *  hosts (aliases) may (src/core/hosts/hub-ports.ts). None: no machine reaches any. */
    hub_ports?: Array<{ port: number; hosts: string[] }>;
  };
  hosts?: Record<string, {
    hostname: string;
    user?: string;
    port?: number;
    label?: string;
    /** How this Mac reaches the host's daemon: SSH (absent or 'ssh'), or the host network
     *  ('net': walnut-net, direct or through the user's relay; no SSH at all, docs/reference/host-network.md),
     *  or only the door the host dials into this Walnut ('door': no daemon link of its own, core/hosts/link.ts
     *  DOOR_TRANSPORT; the old leader's machine after a switch, leader/switch/machine-facts.ts). */
    transport?: 'ssh' | 'net' | 'door';
    /** With `transport: net`: the machine's host network id (its public key, 64 hex). */
    endpoint?: string;
    /** Shell snippet run before claude on remote sessions (e.g. 'source $HOME/.nvm/nvm.sh').
     *  Use to set up PATH for node managers (nvm, fnm, volta, asdf) or other env. */
    shell_setup?: string;
    /** Whether this host is enabled (shown in session path selector). The user
     *  can toggle it off to hide it. A found host (`discovered`) that has not had
     *  the user's yes (`connect`) reads as off (core/hosts/found-hosts.ts). */
    enabled?: boolean;
    /** Whether this host was auto-discovered from SSH config (vs manually added). */
    discovered?: boolean;
    /** A found host's answer to "Connect to it?" (core/hosts/found-hosts.ts): `ask`
     *  (listed, never dialled, Remote Hosts asks), `yes` (a normal host), `not_now`
     *  (listed, never dialled, not asked again). Absent on a found host: not decided
     *  yet (an older Walnut wrote the row); the server decides it at start from what
     *  Walnut recorded. Read only on a found host. */
    connect?: 'ask' | 'yes' | 'not_now';
    /** Who gave `connect`: absent for the person, `walnut` for an older row Walnut decided
     *  from what it recorded. Walnut's own yes dials the host when used, never at every start. */
    connect_by?: 'walnut';
    /** What Walnut learned that keeps a found host from being offered (core/hosts/found-host-offer.ts):
     *  its SSH probe said it is not Linux, on `target` (and it is off). Additive: an older Walnut
     *  reads past it. */
    not_offered?: { reason: 'not_linux'; os?: string; target?: { hostname: string; user?: string; port?: number }; at: string };
    /** Automatic host fixes after a preflight (install the native Claude Code,
     *  gcc under passwordless sudo, build dtach). Default on; `false` turns them
     *  off for this host. WALNUT_HOST_AUTOFIX=0 turns them off for every host. */
    autofix?: boolean;
    /** Placement by load (core/hosts/placement.ts) may start a task here when the host
     *  a start would use is overloaded. Default on for an enabled host; `false` keeps it
     *  out (work still starts here when someone names this host). */
    place?: boolean;
    /** The user's own capability tags for this host (lower case: "gpu", "cloud",
     *  "always-on"), added to what its probes find (core/hosts/capabilities.ts) and
     *  matched by `@tag` host selectors (host: "@gpu"). */
    capabilities?: string[];
    /** Set only on the row config-manager injects for the paired cloud box
     *  (core/hosts/cloud-box-host.ts). Never written to config.yaml. */
    cloud_box?: boolean;
    /** This row is a task's own pod, or the controller of a pod backend: the pickers, placement and the
     *  host lists leave it out (core/pods/rows.ts), and Walnut alone turns it on and off. */
    pod?: { backend: string; task?: string; controller?: boolean };
    /** What this host keeps a read copy of, for its sessions to read while this
     *  Mac cannot answer (core/host-replica.ts). Each is on unless set false; a
     *  kind turned off is removed from the host. Its own work (sessions, their
     *  tasks, triggers, the team Board, replies) is always kept. */
    keep?: ReplicaKeepConfig;
    /** A Walnut server this Mac keeps running on the host, following it
     *  (core/host-server/, docs/plan/walnut-servers-everywhere.md). */
    server?: {
      /** The person's own switch: written only when they flip it. Unset: on for a host Walnut
       *  manages (core/host-server/follower-default.ts), when it has the room (eligibility.ts). */
      enabled?: boolean;
      // `build_env` is retired (a host server is the compiled walnut file, nothing is
      // built on the host). Older configs carry it; its secrets stay masked (config-redact.ts).
      /** The host's own tunnel, so a browser anywhere can open it. */
      expose?: {
        enabled?: boolean;
        provider?: string;
        options?: Record<string, string>;
      };
      /** What the Mac copies to this host's replica (docs/plan/walnut-replica-servers-impl.md, WP4).
       *  Unset keys keep the default, the same for every replica: every kind on. */
      copies?: ReplicaCopiesConfig;
      /** A new ask on this host while the Mac is away may start in bypassPermissions
       *  (docs/plan/walnut-replica-servers-impl.md section 8). Off: the host default is
       *  `default` (the CLI asks), and plan. */
      ask_bypass?: boolean;
    };
    /** Which program that server is: 'replica' runs the full Walnut server as this
     *  host's replica (docs/plan/walnut-replica-servers-impl.md) where the host's
     *  daemon can; unset or 'host-server' keeps the plain host server. */
    server_program?: 'replica' | 'host-server';
    /** Does this host's own service run and judge the sessions started on it
     *  (session-channel/switch.ts)? true: new starts there go to its service (when it names
     *  session-judge-v1) even with the experiment `host_runs_sessions` off; false: never, even with
     *  it on; absent: the experiment decides. Sessions a host already runs keep reporting either way.
     *  Config only (no Settings control). An older Walnut reads past it. */
    runs_sessions?: boolean;
    /** Is this host offered its one Walnut service (src/providers/service-launcher-flag.ts
     *  serviceOfferFor)? false: it keeps the session daemon and its Walnut server as two programs
     *  (one that runs as the service is switched back at its next update); true: offered even when a
     *  `host_service_offer` list leaves it out; absent: offered unless such a list leaves it out.
     *  Config only (no Settings control). An older Walnut reads past it. */
    service_offer?: boolean;
    /** This host's own engine settings, over the global `engines` for a session that runs here.
     *  Only `codex.provider` today (src/providers/codex-engine-config.ts codexProviderForPlace,
     *  docs/reference/codex-engine.md): a host whose model endpoint is not the global one's
     *  (the global one names another machine's 127.0.0.1, say). An older Walnut reads past it. */
    engines?: { codex?: { provider?: EngineProviderEntry } };
  }>;
  /** Only in a host replica's config copy, never in config.yaml: the hosts whose `runs_sessions` is
   *  true in the leader's config (replication/config-allowlist.ts derives it), so a host's service
   *  reads "on for any host" without `hosts.*.runs_sessions`, which the copy leaves out. */
  hosts_run_sessions?: string[];
  /** Only in a host replica's config copy, never in config.yaml: each host's own `hosts.<name>.engines`
   *  (replication/config-allowlist.ts derives it), which the copy's hosts row leaves out. */
  host_engines?: Record<string, { codex?: { provider?: EngineProviderEntry } }>;
  /** Only in a host replica's config copy, never in config.yaml: what the leader's build speaks that
   *  a host must know before it acts (`session-channel-v1`: the session channel, so a host never takes
   *  this leader for an older one; session-channel/old-leader-watch.ts). Said while the switch is on. */
  leader_capabilities?: string[];
  /** Only in a host replica's config copy, never in config.yaml: the leader's platform where it is
   *  not a Mac (replication/leader-words.ts), so the replica says "Walnut's leader", not "your Mac". */
  leader_machine?: { platform: string };
  /** Only in a host replica's config copy, never in config.yaml: the leader machine's name after a leader switch
   *  (hosts/own-host-row.ts ownMachineLabelOf), so a window there names `__local__` by it (web/server-machine.ts). */
  leader_name?: string;
  /** Only in a replica's config copy, never in config.yaml: the user's Reply language and his language for
   *  other people (`session.reply_language`, `session.outward_language`), which the copy's session row
   *  leaves out, so a host's sessions hear a change of them (sessions/reply-language-context.ts). */
  user_languages?: { reply_language?: string; outward_language?: OutwardLanguageSetting };
  /** Only in a replica's config copy, never in config.yaml: `session.codex_provider_guard` while it is on, so a
   *  host that starts its own sessions gives them the hook too. */
  codex_provider_guard?: boolean;
  /** Only in a replica's config copy, never in config.yaml: `session.codex_default_mode` where it is set. */
  codex_default_mode?: 'read-only' | 'agent' | 'agent-full-access';
  /** Startup warmup of every explicitly configured host's session daemon.
   *  On by default: without it the FIRST folder-picker open on a host pays the
   *  whole first-connect cost (runtime install + daemon upload, minutes).
   *  Set `enabled: false` to keep connects strictly on demand. */
  hosts_warmup?: {
    enabled?: boolean;
  };
  /** Kept from when the one Walnut service went to chosen hosts only (src/providers/service-launcher-flag.ts
   *  serviceOfferFor): while a list is here, only the hosts it names (keys of `hosts`) are offered it, and
   *  [] offers none. Absent: every host is, except one whose `hosts.<name>.service_offer` is false.
   *  Temporary, until the old two-program path on a host is removed. */
  host_service_offer?: string[];
  /** Found hosts (core/hosts/found-hosts.ts): set once the server decided the found
   *  hosts an older Walnut left; from then on a newly found host waits for the
   *  user's yes. */
  hosts_found?: {
    /** When Walnut started asking (ISO time). */
    asking_since?: string;
    /** Where every host connected when `new_hosts_keep_no_notes` was turned on: those machines keep the copies
     *  they had, and what a row of any other machine leaves unsaid is off (core/hosts/new-host-keep.ts).
     *  Gone with the experiment. */
    kept_as_before?: Array<{ hostname?: string; port?: number; user?: string; endpoint?: string }>;
  };
  /** First-run setup (core/first-run.ts): written once, into the config.yaml a fresh
   *  install creates. A config without it (every install from before) is never asked. */
  first_run?: {
    /** When the install created its config (ISO time). */
    at?: string;
    /** The questions this install asks, fixed at creation, so a question added in a
     *  later release never reaches an install that already finished its setup. */
    steps?: string[];
    /** Step id -> when the person answered it (Done or Not now; ISO time). */
    answered?: Record<string, string>;
  };
  /** Files a login command writes outside ~/.ssh (an SSH proxy's own sign-in, a
   *  token file; a directory counts by its newest file, `~/` is expanded). While
   *  a host waits on a login (an expired certificate, the proxy's login), a
   *  change to one of them redials it at once. ~/.ssh is always watched
   *  (core/hosts/host-credential-signal.ts). */
  ssh_login_files?: string[];
  /** What to tell the user when SSH refuses this machine's sign-in to a host
   *  (an expired certificate or login): a short clause such as "run <your
   *  login command> on this Mac". It finishes the sentence of the one inbox
   *  letter Walnut sends (core/hosts/host-auth-alert.ts); unset reads
   *  "refresh your login credentials". */
  ssh_login_hint?: string;
  /** Machines one command signs in to together: every sign-in letter and the sign-in card then ask for
   *  that one step first, and each machine's own step is the backup (human-inbox/walnut-letters/
   *  sign-in-together.ts). `machines`: their keys or labels in Settings (`__local__` is this one);
   *  `run`: the command; `on`: where to run it (this machine when absent); `steps`: what to do while it
   *  runs, in order; `note`: one more line. With this machine in the list, a new SSH certificate here
   *  counts as its whole sign-in renewed. */
  sign_in_together?: Array<{ machines: string[]; run: string; on?: string; steps?: string[]; note?: string }>;
  /** false: another reminder owns this machine's SSH certificate expiry (a plugin that warns and
   *  signs in itself), so Walnut sends no certificate letter of its own and archives an open one
   *  (core/hosts/ssh-cert-expiry-alert.ts). The sign-in letter for a refused login still goes out.
   *  Unset or true: Walnut warns ahead of it (core/hosts/cert-warning-time.ts). */
  ssh_cert_letter?: boolean;
  /** Sign-ins the trigger checks read through (core/routines/trigger-sign-ins.ts): while one is out,
   *  a check whose run line or script files name one of its `uses` words and that does not fire is
   *  reported as "could not read", whatever the script printed. `check` is a shell line run on the
   *  check's host: exit 0 signed in, 1 signed out, anything else unknown. `hosts`: the hosts it is
   *  on, by their key in trigger_list (`__local__` for this machine; none named: not used); `except`: trigger ids that name its words without reading through it
   *  (its own watcher). */
  trigger_sign_ins?: Array<{ name: string; check: string; uses: string[]; hosts: string[]; except?: string[] }>;
  /** The health monitor (core/health-monitor/): what an alarm that needs code work does.
   *  `record` (default): it files one "fix Walnut" task with the evidence, no session runs;
   *  `start`: it also starts that task's session (one AI run per alarm episode, at most
   *  5 new ones a day); `off`: it only shows on the Health page. */
  /** Walnut's health monitor (core/health-monitor/): what an alarm does, and the person's own command metrics. */
  health_monitor?: { fix_tasks?: 'record' | 'start' | 'off'; metrics?: unknown[] };
  /** Per-host maximum concurrent CLI session limits.
   *  'local' key = sessions without a host.
   *  Other keys = host aliases from config.hosts (e.g. 'box-one', 'box-two').
   *  Default: local=7, remote hosts=20. */
  session_limits?: Record<string, number>;
  /** Machines other people use too, by host key: `true` marks one (core/hosts/shared-host.ts). A task kept
   *  local is not moved there without the user's words, and its text stays off that machine's copies. Read through
   *  `marksOf` (core/hosts/shared-marks.ts): only `false` is off, and a value written by hand that is not understood is a mark. */
  shared_hosts?: Record<string, boolean>;
  /** How much placement by load prefers each host when the default one is over a cap
   *  (core/hosts/placement.ts), in four steps: 100 prefer, 50 normal (the default),
   *  25 less often, 0 never (as `hosts[x].place: false`). Keys: 'local' (this Mac) or a
   *  host alias. */
  placement_weights?: Record<string, number>;
  /** Free disk (GB) under which a host takes no new work (core/hosts/placement.ts
   *  placeMinDiskBytes). Default 3; 0 turns the floor off. */
  placement_min_disk_gb?: number;
  external_session_import?: {
    excluded_cwds?: Record<string, string[]>;
    /** Days an imported session may sit idle before its task is auto-completed
     *  by the import tick (rolling: a task crossing the line on a later tick is
     *  completed then). Default 7. 0 disables the sweep. A task someone has sent
     *  a message to is adopted (tag removed) and never swept. */
    auto_complete_after_days?: number;
  };
  session?: {
    /** Cron scheduling policy for Walnut-managed CLI sessions.
     *  - 'unrestricted' (default): sessions may create any cron the CLI allows,
     *    including durable ones (persisted to {cwd}/.claude/scheduled_tasks.json).
     *  - 'session-only': Walnut enforces session-scoped crons — durable
     *    CronCreate is denied (or corrected in bypass mode), and a dying
     *    session's durable rows are stripped from scheduled_tasks.json. Guards
     *    against the directory-scoped scheduler lock: a durable job whose
     *    creator died is adopted and executed by ANY other session sharing the
     *    directory, delivered as if the user had typed it. Enable this if you
     *    run multiple sessions in shared project directories. */
    cron_policy?: 'unrestricted' | 'session-only';

    /** Tag every model request of a session Walnut starts with `x-walnut-session: <task id>`
     *  and `x-walnut-project: <the task's project, percent-encoded>` (Claude Code through ANTHROPIC_CUSTOM_HEADERS, Codex through its provider's
     *  http_headers), so a proxy in front of the provider can tell Walnut's sessions from
     *  the user's other ones. Default off (src/core/sessions/request-tag.ts). */
    tag_requests?: boolean;

    /** Engines the model picker's engine rail shows, in registry order (Settings, Sessions).
     *  Unset: DEFAULT_PICKER_ENGINES. The engine a session runs on always shows. */
    picker_engines?: SessionEngine[];

    /** Characters of each skill's description a Claude Code session's skill listing keeps
     *  (an integer 40..1536, sent as the CLI's `skillListingMaxDescChars` setting). Unset:
     *  nothing is sent and Claude Code keeps its own default (providers/claude-scope-settings.ts). */
    skill_listing_desc_chars?: number;

    /** Days a Claude Code session's history stays as it is: a session nobody touched
     *  for longer is compressed in place on its host and comes back the moment it is
     *  opened (src/core/transcript-archive-sweep.ts). Default 60; 0 turns it off. */
    history_compress_days?: number;

    /** Session history older than `days` (default 180) that the archive already compressed
     *  goes to an S3-compatible bucket and leaves this machine; opening such a session fetches
     *  it back (src/core/history-remote/). Off until a bucket is set and `enabled` is true.
     *  Credentials are never here: the standard AWS chain or a named profile of ~/.aws. */
    history_remote?: HistoryRemoteConfig;

    /** Reply STYLE every session starts on: 'rich' lets the model answer in HTML
     *  the console renders natively, 'markdown' keeps replies plain. A session's
     *  own `output_mode` (the composer pill) overrides this; a session that never
     *  overrode it follows this value LIVE, so flipping it here moves them all.
     *  Unset ⇒ DEFAULT_SESSION_OUTPUT_MODE. Resolution:
     *  resolveEffectiveOutputMode() in core/sessions/output-mode.ts. */
    output_mode?: SessionOutputMode;

    /** One sentence saying which language to answer the user in (e.g. "Reply in
     *  French; keep code and file names in English").
     *  Every session's system prompt carries it (src/core/sessions/reply-language-context.ts);
     *  a change reaches a running session as a changed default instruction. Empty/unset =
     *  nothing said about language. Walnut's own letters follow it too. */
    reply_language?: string;

    /** Words other people read (code reviews, tickets, chat and mail to colleagues, commits): the
     *  language they go out in, and where Walnut holds that at the send step
     *  (src/lib/outward-language.ts). `language` alone adds a line to every session's prompt;
     *  `tools` (Claude Code tool names, as regular expressions) and `commands` (regular expressions
     *  on a Bash command) name the steps whose words others read, and a hook refuses one whose words
     *  are in another language. Unset = nothing said or held. */
    outward_language?: OutwardLanguageSetting;

    /** `true`: a hook refuses a session's Codex model run (`codex exec`, `codex review`) that names no
     *  `-c model_provider=<name>` (src/providers/codex-provider-guard-hook.ts), for setups where
     *  a session must name its model provider explicitly. Unset = off. */
    codex_provider_guard?: boolean;

    /** The approval preset a Codex start that names no mode takes where the host's own config.toml
     *  names none (src/providers/codex-launch-mode.ts): 'read-only', 'agent' (writes inside the
     *  folder, asks for the rest) or 'agent-full-access' (no sandbox, never asks). Unset = 'agent'. */
    codex_default_mode?: 'read-only' | 'agent' | 'agent-full-access';

    /** Message hints (src/core/hints/): per kind, the user's or an agent's change to a
     *  built-in hint (question, rich-output, voice-reply, ...), or a whole
     *  custom hint (a kind that is not built in, with `text`). Read and written through
     *  `GET/PUT/DELETE /api/v1/hints`; unset fields keep the built-in default. */
    hints?: Record<string, MessageHintSettings>;

    /** `false`: a machine no longer asks its own guards (the PreToolUse hooks of its Claude Code
     *  settings) before a command, an MCP tool, a trigger's check or a project's script Walnut runs
     *  there (src/providers/host-guards-core.ts). Unset = on. Sent to every host with turn_snapshots. */
    host_guards?: boolean;

    /** Per-turn working-tree snapshots: at every turn end of a session whose
     *  cwd is in a git repository, the session daemon records the tree under a
     *  hidden ref (refs/walnut/turns/<sessionId>/<n>) without touching the
     *  index, HEAD, branches or files. Backs the Changed tab's Turns view, its
     *  restore, and the rewind guard. Pushed to every connected daemon on
     *  connect and on change (src/core/turn-snapshots/settings-push.ts). */
    turn_snapshots?: {
      /** Default true. `false` stops new snapshots (existing refs stay). */
      enabled?: boolean;
      /** Snapshots kept per session, oldest deleted first. Default 100. */
      keep?: number;
    };

    /** Auto-retry a turn that died to a TRANSIENT upstream failure (API timeout,
     *  stalled stream, mid-response 5xx). Enforced by the SESSION DAEMON, so it
     *  keeps retrying while this Mac is asleep or the SSH tunnel is down — the
     *  overnight window an unattended run actually needs to survive.
     *
     *  Only errors positively identified as transient are retried; anything
     *  unrecognized (and every model refusal, auth failure, context overflow or
     *  user abort) is terminal. See daemon-core.ts classifyTurnError.
     *
     *  Read at daemon spawn → a change applies on the next daemon restart. */
    turn_retry?: {
      /** Default false. Opt-in: this spends tokens without a human present. */
      enabled?: boolean;
      /** Wall-clock budget for ONE failure streak, in hours. Default 12.
       *  A successful turn resets the streak, so this bounds one outage, not
       *  the session's lifetime. */
      budget_hours?: number;
      /** Hard attempt cap inside the budget (backstop against a fast-fail
       *  loop). Default 200. */
      max_attempts?: number;
      /** First backoff, in seconds; doubles per attempt. Default 30. */
      backoff_seconds?: number;
      /** Backoff ceiling, in seconds. Default 600 (10 min). */
      backoff_max_seconds?: number;
    };
    /** Mount the walnut MCP server (`open-walnut mcp`) into ACP/Codex sessions
     *  so they can call walnut task tools. Default false: the provider spawns
     *  the mount on the EXECUTION host, where `open-walnut` may not be on PATH. */
    acp_walnut_mcp?: boolean;
    /** Which Walnut tools that mount lists: 'core' (the most used ones, plus tool_help and
     *  tool_call for the rest) or 'all'. Default 'core' on every engine, Codex included: the full
     *  list is about 220 KB of schemas sent on every model call, which a local model on
     *  OpenCode reads in full each turn (src/providers/acp-worker/protocol.ts walnutMcpToolSet). */
    acp_walnut_tools?: 'core' | 'all';
    /** Compact an idle Claude Code session close to compacting by itself shortly before its
     *  prompt cache expires (src/core/sessions/idle-compaction.ts), so the next message reads a
     *  small summary instead of writing the whole context to the cache again. */
    idle_compaction?: {
      /** Default true. */
      enabled?: boolean;
      /** Compact a session at this share (%) of where it compacts by itself: its auto-compaction
       *  window, else its model's window (never when neither is known). Default 80; 50 to 99. */
      limit_percent?: number | null;
    };
    /** How many minutes an idle FIFO session stays alive before being auto-killed.
     *  Set to 0 to disable idle timeout entirely. Default: 30. */
    idle_timeout_minutes?: number;
    /** Minutes a session on this machine whose turn is over may stay quiet before its process
     *  exits (the next message resumes it). Default 30, 0 = off. Not for a session whose own work
     *  runs on, one at a permission prompt, Main or a VP, or one the user is in now
     *  (src/core/sessions/live-sessions.ts). */
    local_idle_exit_minutes?: number;
    /** Live Claude Code processes on this machine before the longest-quiet idle ones exit and
     *  automatic starts wait. Default one per 2.4 GB of memory (4 to 64), 0 = no limit. */
    local_live_limit?: number;
    /** The leader's door addresses its hosts dial (experiment host_runs_sessions;
     *  core/session-channel/door-wire.ts): each wss://, or ws:// to a loopback or private-network
     *  address, path /host-door. Handed to each host with its door credential. Empty: hosts do not
     *  dial, the leader dials them as before. */
    host_door_urls?: string[];
    /** Maximum number of idle sessions per host before evicting the oldest.
     *  Default: local=30, remote=40. Set to 0 to disable idle limit. */
    max_idle?: number;
    /** Enable --permission-prompt-tool stdio for local sessions.
     *  When enabled, Walnut intercepts permission prompts from Claude Code
     *  (sensitive file writes, AskUserQuestion) and handles them:
     *  - Bypass mode + auto_approve_bypass: auto-approves all requests
     *  - Other modes: forwards to UI for user decision
     *  Default: true. */
    permission_prompt?: boolean;
    /** Auto-approve all permission prompts in bypass mode.
     *  Bypass = full trust: Claude can write files, run commands, etc. without asking.
     *  Default: true. Set to false to manually review every permission even in bypass. */
    auto_approve_bypass?: boolean;
    /** Which session modes are available in the mode toggle cycle.
     *  Default: ALL of SESSION_MODE_IDS (plan, default, dontAsk, accept, auto,
     *  bypass — safest → loosest). Set to e.g. ['bypass', 'plan'] to only cycle
     *  between those two. Unknown ids are ignored by the UI. */
    enabled_modes?: SessionMode[];
    /** Pass --include-partial-messages to `claude -p` so the CLI emits
     *  Anthropic SSE stream_event records (token-level deltas). With this on,
     *  assistant text streams into the UI character-by-character instead of
     *  appearing all at once when the message completes.
     *  Default: true. Set to false to fall back to per-message delivery. */
    stream_partial_messages?: boolean;
    /** Mount the Walnut MCP tools into every new Claude Code session
     *  (`--mcp-config`): the host daemon's own `walnut mcp-server`, which relays
     *  each call through the same gateway as the `walnut` CLI, on any host.
     *  Default: true. Claude Code defers the tools, so they cost about 2K tokens
     *  at session start (src/core/sessions/walnut-mcp-mount.ts). false turns it off.
     *  With a daemon too old to serve it, only an explicit true mounts the hub's
     *  `open-walnut mcp`, and only for a session on this machine. */
    premount_walnut_mcp?: boolean;
  };
  /** Inbox Triage — batched mail/Slack triage. Opt-in; every default lives at
   *  the reader (src/core/triage/config.ts), never in DEFAULT_CONFIG. */
  triage?: import('./triage/types.js').TriageConfig;
  /** S3 backup of the data dir — see src/core/backup/. Primary box only. */
  backup?: import('./backup/types.js').BackupConfig;
  /** The standby copy of this Walnut's data folder (experiment `switchable_leader`): src/core/standby/. */
  standby?: {
    /** The target folder (on `host` when set, else on this machine). Required: with none set, nothing runs. */
    dir?: string;
    /** A host Walnut knows to keep the standby on, reached through its daemon (src/core/standby/remote-transport.ts). */
    host?: string;
    /** The walnut program on that host: a path, or a program and its arguments (default `walnut`). */
    walnut?: string | string[];
    /** Seconds between batches (default 30, at least 5). */
    interval_seconds?: number;
  };
  /**
   * A switchable leader (experiment `switchable_leader`): the witnesses of the write
   * permission and the machines the lead moves between (src/core/leader/switch/settings.ts,
   * docs/reference/leader-switch.md). Off, or absent, nothing of it runs.
   */
  leader_switch?: {
    /**
     * The FIXED witness list: `dir` (a directory on this computer), or a witness kept by a machine:
     * `machine` (a caller on it opens the record itself), `url` (a direct door), `host` (the leader's
     * link to its service), and `key`, the witness's own, minted by `walnut leader witnesses init`
     * (sensitive: masked in every client view, config-redact.ts; never in a host's config copy).
     */
    witnesses?: { id: string; dir?: string; machine?: string; host?: string; url?: string; key?: string }[];
    machines?: { id: string; home: string; standby_dir: string; port: number; start_command?: string[]; env?: Record<string, string> }[];
    /** `walnut leader switch --back` is offered this long after a switch (default 168). */
    back_window_hours?: number;
  };
  /** Keep the Mac awake (lid closed included) while local sessions run.
   *  Advanced, opt-in, macOS console only — see src/core/keep-awake.ts. */
  keep_awake?: import('./keep-awake-types.js').KeepAwakeConfig;
  /** Time tracking. The human/agent lanes are always on (they cost nothing but
   *  data Walnut already has); `outside` samples which OTHER Mac app you are in,
   *  so it is opt-in and defaults to DISABLED. See src/core/time-tracking/. */
  time?: {
    outside?: {
      /** Master switch for outside-activity sampling. Default: false. */
      enabled?: boolean;
    };
    /**
     * Apple Screen Time for your OTHER devices (the iPhone's per-app numbers that
     * macOS already holds once "Share Across Devices" is on). Opt-in and DISABLED
     * by default, because reading it needs Full Disk Access, which cannot be
     * requested programmatically and has to be granted by hand exactly once.
     * See src/core/time-tracking/screentime-reader.ts.
     */
    screentime?: {
      /** Master switch for reading Apple's Screen Time store. Default: false. */
      enabled?: boolean;
      /**
       * Also keep and show THIS Mac's rows from Apple's store. Default: false.
       * Walnut samples the Mac itself at 5-second resolution, so Apple's
       * hour-resolution Mac row is a second, coarser answer to the same question:
       * useful for cross-checking, confusing as a default.
       */
      include_this_mac?: boolean;
    };
    /**
     * The user's work hours, local time: every time report shows the whole day AND
     * these hours (src/core/time-tracking/work-hours.ts). Default 09:00-18:00,
     * Monday to Friday. `days` takes weekday names (mon … sun).
     */
    work_hours?: {
      start?: string;
      end?: string;
      days?: Array<string | number>;
    };
    /**
     * Calls on this Mac, from the power assertions a call app holds while a call
     * runs (src/core/time-tracking/calls.ts). On while `outside` is on; kept on
     * this Mac only.
     */
    calls?: {
      /** Default: true (follows `outside.enabled`). */
      enabled?: boolean;
      /** More call apps, by process name as macOS shows it (`pmset -g assertions`). */
      apps?: string[];
      /** More call sites (hosts, subdomains included) for calls in a browser tab. */
      sites?: string[];
    };
    /** Meetings the time review leaves out of plan checks: title words or phrases, case-insensitive. */
    meetings?: {
      ignore?: string[];
    };
  };
  search?: import('./embedding/types.js').EmbeddingConfig;
  /** @deprecated Superseded by `hooks`. `session_hooks.overrides` is still
   *  honored (merged UNDER `hooks.overrides` — the new key wins on conflict).
   *  The `session_hooks.hooks` array was never read and stays inert. */
  session_hooks?: import('./session-hooks/types.js').SessionHooksConfig;
  /** Unified hook system (session + task + cron lifecycle). */
  hooks?: {
    /** Master switch. Default: true. */
    enabled?: boolean;
    /** Per-hook overrides, keyed by hook id — works for builtins, file hooks,
     *  and config defs alike. */
    overrides?: Record<string, { enabled?: boolean; priority?: number; timeoutMs?: number }>;
    /** Declarative hook definitions. `on` = hook points (onTaskPhaseChanged,
     *  onTurnComplete, onCronFired, …); `action` = what to do (see
     *  core/hooks/actions.ts — send_message_to_session | notify | run_agent |
     *  log; there is deliberately NO shell action). Malformed defs are dropped
     *  with a warning, never fatal. */
    defs?: Array<{
      id: string;
      name?: string;
      description?: string;
      on: string[];
      filter?: {
        modes?: string[];
        projects?: string[];
        phases?: string[];
        fromPhases?: string[];
        sources?: string[];
        requiresSession?: boolean;
      };
      action: { type: string; [key: string]: unknown };
      enabled?: boolean;
      priority?: number;
      timeoutMs?: number;
    }>;
  };
  /** "Ask AI to fix" on an error notification starts a coding session in
   *  Walnut's own source. Resolution order: the checkout the server runs from,
   *  then this directory, then `~/open-walnut` (cloned on first use when it
   *  does not exist). Set this when Walnut is an npm install and you already
   *  keep a clone somewhere else. Also honoured as env WALNUT_SOURCE_DIR. */
  self_repair?: {
    source_dir?: string;
  };
  /** Updates of Walnut itself (src/core/self-update). */
  updates?: {
    /** `open-walnut web` installs a newer published release before it starts, when this
     *  is an npm install whose directory the process can write. Default: true. The
     *  running server never replaces its own files; it only reports (see the System card). */
    auto?: boolean;
  };
  ui?: {
    /** How many session panels to show side-by-side: 'auto' (breakpoint-driven) or
     *  an explicit count as a decimal string — the UI offers '1'..'5'. Default: '2'.
     *  Out-of-range or non-numeric values are ignored by the client, which falls
     *  back to auto rather than rendering a broken strip. */
    session_panels?: 'auto' | `${number}`;
    /** Show the task priority (!! / ! / ~) on rows, cards, detail views, menus
     *  and filters. Default: false. Priority stays stored and sortable either way;
     *  this only decides whether the UI draws it. */
    show_priority?: boolean;
    /** Show what Walnut added to a message (its notes in front, its hints, the context
     *  it prepended) in the chat at all times. Default: true, so
     *  what Walnut adds is visible; false hides them behind each message's footer
     *  "Walnut added" control, which shows them for that message. */
    show_walnut_additions?: boolean;
    /** The session chat shows, folded under each reply, the lines Walnut hid from it (its status
     *  lines: src/lib/internal-lines.ts). Settings > Advanced. Unset: on where Walnut runs from its
     *  own source checkout (a developer), off for everyone else. */
    show_hidden_lines?: boolean;
    /** With hidden parts shown in session chats (experiment chat_hidden_parts): also the engine's
     *  own lines (a turn's duration, hook summaries, request copies, background task notices),
     *  not only what Walnut hides. Settings > Experimental, under that experiment. Default: true
     *  (everything is shown); false shows only what Walnut hides. */
    hidden_parts_engine?: boolean;
    /** With the engine's own lines shown there: also the ones the model does not see (request
     *  copies, a turn's duration, hook summaries), drawn duller. Settings > Experimental, under
     *  that switch. Default: true; false hides them. */
    hidden_parts_unseen?: boolean;
    /** Completing a task from its session column (or with the keyboard) goes on to the next
     *  task that needs the person: its column opens and takes the caret. Default: true. */
    next_after_complete?: boolean;
    /** The app's bottom taskbar is not drawn while it would hold only Recent (no minimized
     *  session). Default: true. */
    taskbar_hide_recent_only?: boolean;
    /** Where a session that leaves Home's strip without a Minimize goes: 'recent' (the Recent
     *  end of the taskbar, the default) or 'chips' (a chip like a minimized one). */
    taskbar_leaving?: 'recent' | 'chips';
    /** The keys a person gave the keyboard commands (web/src/keyboard/commands.ts), per place
     *  ('mac-app', 'mac-browser', 'other'): command id → chord ("Cmd+J"), '' for no key. A
     *  command left out keeps its default. Settings > Keyboard shortcuts writes it. */
    shortcuts?: Record<string, Record<string, string>>;
  };
  /** How a task's tags show (core/tag-display-rules.ts): a tag (`label:urgent`) or a key
   *  (`ticket-id:*`) to `shown` (whole), `value` (the text after the key) or `hidden`. Display
   *  only: a hidden tag is still searched, filtered and listed in the tag editor. Overrides a
   *  plugin's default and Walnut's for the same tags. */
  tag_display?: Record<string, 'shown' | 'value' | 'hidden'>;
  /** What a tag's pill opens (core/tag-display-rules.ts): a tag or a key (`ticket:*`) to an
   *  http(s) URL with `{value}` where the tag's value goes; `''` takes a plugin's link away. */
  tag_links?: Record<string, string>;
  /** Link patterns (core/link-tags.ts): a tag key to a regex whose whole match is a link's URL
   *  (`cr: 'https://reviews\.example\.com/r/\d+'` in config.yaml). A URL a person sends into a session that a
   *  pattern matches becomes a `<key>:<url>` tag on its task. Adds to Walnut's own patterns
   *  (GitHub, GitLab, Jira, Linear); an entry replaces Walnut's for the same key, `''` turns it off. */
  link_tags?: Record<string, string>;
  /** The pull request watcher (core/pull-requests/pr-watch.ts): a task's linked GitHub pull
   *  requests show their checks, review and state, news wakes its session, and a merge completes
   *  it. Each switch defaults to on; a task's own `pr_wake` / `pr_auto_complete` wins over it. */
  pull_requests?: {
    /** Read linked pull requests at all (default true). */
    watch?: boolean;
    /** Complete a task when its pull request merges (default true). */
    auto_complete_on_merge?: boolean;
    /** Wake the task's session on a failed check, a comment or review, or a conflict (default true). */
    wake_agent?: boolean;
  };
  /** Task workspaces (src/core/workspaces/). */
  workspaces?: {
    /**
     * Check a workspace kept for unmerged commits again every 6 hours for 14 days, fetching
     * its repositories' remotes in the background, and remove it once an exact check proves
     * its commits merged (merge-recheck.ts). Default true; false: nothing fetches or looks again.
     */
    merge_recheck?: boolean;
  };
  /** Pods of a Kubernetes cluster that coding tasks run in, one each (core/pods/types.ts, docs/reference/kubernetes-pods.md). */
  pods?: import('./pods/types.js').PodsConfig;
  /** Audio capture configuration (system audio recording) */
  audio?: {
    /** Bundle IDs of apps to exclude from recording (e.g. 'com.spotify.client') */
    exclude_apps?: string[];
    /** How often to refresh the app list during recording, in seconds (default: 60) */
    refresh_interval_sec?: number;
    /** Delete WAV after successful transcription. Default: true */
    delete_after_transcription?: boolean;
    /** Auto-delete recordings older than N days. 0 = keep forever. Default: 7 */
    retention_days?: number;
  };
  /**
   * Known speech mishearings, by the term the user said: `{ clouddev: ['Cloud Deep'] }`.
   * Its terms join the speech engine's context (user-terms.ts); the text is never
   * rewritten with it (2026-11-09: the engine's words are the text). Its own key, not
   * under `stt`, so a replica older than it still takes the `stt` row.
   */
  stt_corrections?: Record<string, string[]>;
  /**
   * Text-to-speech for voice mode: the voice that reads a reply aloud
   * (src/core/tts/). Unset engine = the client's own system voice. ElevenLabs is sent
   * the text of the answers, so only `elevenlabs` here (or in `zh_engine`, for Chinese)
   * uses it, never the key alone.
   */
  tts?: {
    engine?: 'elevenlabs' | 'device';
    /** ElevenLabs API key (a literal, ${env:NAME} or ${file:name}); masked in every client view. */
    elevenlabs_api_key?: string;
    /** Default: eleven_flash_v2_5 (about 200 ms to first audio, half a credit per character). */
    elevenlabs_model?: string;
    /** Default: a premade voice that reads Chinese and English. Reads every language that has no voice of its own. */
    elevenlabs_voice_id?: string;
    /** The voice for Chinese answers (zh*); unset: `elevenlabs_voice_id` reads them too. */
    elevenlabs_voice_id_zh?: string;
    /**
     * The engine for Chinese pieces (zh*), only while the `local_chinese_voice`
     * experiment is on. Unset with the experiment on: `qwen` on an Apple Silicon
     * Mac, else `engine`. `qwen` is Qwen3-TTS run on this Mac (src/core/tts/engine-qwen.ts).
     */
    zh_engine?: 'qwen' | 'elevenlabs' | 'device';
    /** Qwen3-TTS speaker. Default: Uncle_Fu (a male standard Mandarin voice); another one is read by the CustomVoice model, Chinese only. */
    qwen_voice?: string;
    /** Qwen3-TTS model (an mlx-community repo). Default: the 0.6B Base 8-bit model, after a fixed recording of Uncle_Fu. */
    qwen_model?: string;
    /** How fast answers are read: 0.5 to 1.5, 1 (the default) as the voice makes it; the pitch stays (src/core/tts/speed.ts). */
    speed?: number;
    /** The local voice daemon's port (default 7895), for an opted-in isolated server kept apart. */
    qwen_port?: number;
  };
  /** Speech-to-text configuration for voice input */
  stt?: {
    /**
     * `qwen` is Qwen3-ASR with the runtime this platform runs (MLX on an Apple
     * Silicon Mac, llama.cpp on Linux), set up by the server itself
     * (src/core/stt/auto-setup.ts). Unset = the server installs and picks `qwen`.
     */
    engine?: 'qwen' | 'sherpa-onnx' | 'openai' | 'whisper-cpp' | 'whisper-server' | 'mlx';
    /**
     * Optional shadow engine for A/B comparison during an engine transition.
     * Runs AFTER the primary engine answers (never blocks the response); its
     * text lands in the recording's metadata and shows in the mic dropdown.
     * Reuses the same per-engine config fields as `engine`.
     */
    secondary_engine?: 'qwen' | 'sherpa-onnx' | 'openai' | 'whisper-cpp' | 'whisper-server' | 'mlx';
    /** qwen on Linux: model size (default: 1.7B with 4+ cores and 16 GB, else 0.6B). */
    qwen_size?: '0.6B' | '1.7B';
    /** ISO 639-1 language hint (e.g. zh, en). Empty = auto-detect. */
    language?: string;
    /**
     * Voice recordings this server keeps (phone takes and dictation together,
     * kept for accuracy work, never synced): past either limit the oldest are
     * removed. Default 1000 recordings and 1024 MB (voice-retention.ts).
     */
    keep_recordings?: { max_count?: number; max_mb?: number };
    /**
     * Voice Accuracy (experimental `stt_compare`, src/core/stt/compare/): which
     * engines hear the user's takes again for comparison, and their consent.
     * An engine that sends audio or text anywhere runs only with `allow_upload`.
     */
    compare?: {
      engines?: Record<string, { enabled?: boolean; allow_upload?: boolean }>;
      /** Compare the last day's takes at 03:00 local time. */
      nightly?: boolean;
      /** A `${file:...}` reference (PUT /api/stt/compare/settings writes the file). */
      elevenlabs_api_key?: string;
      /** Default scribe_v3. */
      elevenlabs_model?: string;
      /** Default https://api.elevenlabs.io (tests point it at a local server). */
      elevenlabs_base_url?: string;
    };
    /**
     * Qwen3-ASR hears the English words the user mixes into Chinese task titles
     * as context (user-terms.ts). Default on; false keeps only the vocab file and
     * the correction list's terms.
     */
    auto_context?: boolean;
    /**
     * Pause what plays on this Mac (Spotify, Music, a video in a browser, Rhythm's focus
     * music) while voice input listens, and play it again after (src/core/stt/media-hold.ts).
     * Default: true (unset = on).
     */
    pause_media?: boolean;
    // sherpa-onnx — local (SenseVoice / Whisper / Paraformer / other ONNX models)
    sherpa_model_dir?: string;
    sherpa_model_type?: 'sense_voice' | 'whisper' | 'paraformer';
    // OpenAI-compatible, cloud (OpenAI, Groq, Fireworks): sent recordings only while an engine above names `openai`, never for the key alone
    openai_api_key?: string;
    openai_base_url?: string;
    openai_model?: string;
    // whisper.cpp — local CLI (cold start each call)
    whisper_cpp_path?: string;
    whisper_cpp_model?: string;
    whisper_cpp_vad_model?: string;
    whisper_cpp_prompt?: string;
    // whisper-server — local HTTP daemon (model stays in memory)
    whisper_server_path?: string;
    whisper_server_model?: string;
    whisper_server_vad_model?: string;
    whisper_server_prompt?: string;
    whisper_server_port?: number;
    /** Idle TTL in minutes — server auto-shuts after inactivity (default: 10) */
    whisper_server_idle_ttl_minutes?: number;
    // mlx — local daemon on Apple Silicon (mlx-audio ASR models, e.g. Qwen3-ASR)
    /** Python interpreter with mlx-audio installed (venv path) */
    mlx_python_path?: string;
    /** HF model id or local path (default: mlx-community/Qwen3-ASR-1.7B-8bit) */
    mlx_model?: string;
    mlx_port?: number;
    /** Idle TTL in minutes — daemon auto-shuts after inactivity (default: 10) */
    mlx_idle_ttl_minutes?: number;
    // cleanup (polish) — local mlx_lm text daemon that strips fillers/stutters
    // from transcripts; shares mlx_python_path (pip install mlx-lm there)
    /** HF model id (default: mlx-community/Qwen3-4B-Instruct-2507-4bit) */
    cleanup_model?: string;
    cleanup_port?: number;
    /** Load the STT models at server startup instead of on the first dictation.
     *  Daemon engines (mlx, whisper-server) pay their 5-15s model load once per
     *  boot; prewarming moves that off the user's first utterance. A boot while
     *  the person is away (no activity for the away age) loads them at their
     *  first activity instead (core/stt/boot-prewarm.ts). Costs the models' RAM
     *  even if dictation is never used (idle TTL still frees them). Default: false. */
    prewarm_on_start?: boolean;
  };
  /**
   * Jev (TypeSafe System One) decision model — optional backend for Walnut's
   * small structured decisions (quick-start project placement, quick-parse
   * classification fields). NOT a chat model: one call carries a text state
   * plus typed questions and returns choices/scores with calibrated
   * confidence, in ~100-400ms for ~$0.00002. Unset = every call site keeps
   * its existing fast-model/heuristic path.
   */
  jev?: {
    /** API key. Supports literal, `${env:VAR}`, bare ENV_VAR_NAME, and
     *  `${file:~/path}` (keep real keys under `~/.open-walnut/secrets/`,
     *  which git-sync excludes — never a literal key in this synced file). */
    api_key?: string;
    /** Full decisions endpoint URL. Default: the first-party API
     *  (https://api.typesafe.ai/v1/systemone). Gateways mirror the request
     *  shape — e.g. OpenRouter's is https://openrouter.ai/api/alpha/decisions. */
    endpoint?: string;
    /** Model id the endpoint expects. Default 'jev-latest' (first-party);
     *  gateways use their own ids (OpenRouter: 'typesafe/jev-1.13'). */
    model?: string;
    /** Per-decision opt-outs. Every decision defaults ON once Jev is
     *  configured; `false` returns that one call site to its pre-Jev path. */
    decisions?: {
      /** Quick-add note classification (pinTier / priority / project). */
      quick_parse?: boolean;
      /** Quick-start session auto-filing into a project. */
      session_organize?: boolean;
    };
  };
  /** API keys for remote client authentication (iOS app, etc.) */
  api_keys?: ApiKeyEntry[];
  /** Registered push notification tokens for mobile clients */
  push_tokens?: PushTokenEntry[];
  /** Push delivery settings. The APNs private KEY is never stored here — only a
   *  path to it, because config can be copied between machines and a signing key
   *  that can push to every paired device should not travel by accident. */
  push?: {
    apns?: {
      /** APNs auth key id (NOT the App Store Connect API key id). */
      key_id?: string;
      /** Apple developer team id. */
      team_id?: string;
      /** Absolute path to the AuthKey_<id>.p8 file. */
      key_path?: string;
      /** Defaults to the app's bundle id. */
      topic?: string;
      /** `production` (default, TestFlight/App Store) or `sandbox` (Xcode debug builds). */
      environment?: 'production' | 'sandbox';
    };
  };
  /** Daemon → cloud bridge. Default: derived from the data repo's `cloud`
   *  git remote (zero-config when cloud sync is set up). Set enabled:false
   *  to opt out; url overrides the derived wss endpoint. */
  cloud_bridge?: {
    enabled?: boolean;
    url?: string;
    /** Let the cloud companion lead this Walnut's hosts while this Mac is away
     *  (asleep, offline): it routes messages between hosts and answers what a
     *  host cannot answer itself, until this Mac is back and takes the lead
     *  again. Default on; false keeps every host to what it can do alone.
     *  See docs/plan/walnut-control-plane.md. */
    backup_leader?: boolean;
    /** Keep the cloud companion on this Mac's build: the Mac installs its
     *  own build there whenever the companion runs another one. Default on;
     *  false leaves the companion on the build it has.
     *  See docs/plan/walnut-companion-unified-replica.md, stage 1. */
    auto_update?: boolean;
    /** A later pipeline stage for those updates: the companion takes this Mac's build only once
     *  this file (a path, `~` allowed) names its commit on a line of its own, as a test run that
     *  passed that commit writes it. Unset: the companion follows every build of this Mac. */
    update_gate_file?: string;
    /** What the cloud companion keeps a copy of: the same switches and defaults as a
     *  host's (hosts.<key>.keep), every one on unless set false. What it does not keep
     *  is answered by this Mac (docs/plan/walnut-companion-unified-replica.md, 4f). */
    keep?: ReplicaKeepConfig;
    /** The kinds this Mac copies to the companion, as hosts.<key>.server.copies. */
    copies?: ReplicaCopiesConfig;
  };
  /** Open this server from a browser anywhere through a tunnel it runs
   *  (docs/plan/walnut-servers-everywhere.md). Off unless enabled. */
  expose?: {
    enabled?: boolean;
    /** `command`, or a provider a plugin registered. */
    provider?: string;
    /** Values for the provider's options (a tunnel name, say). */
    options?: Record<string, string>;
    /** The loopback port tunnels connect to. Default: a free port picked at start. */
    port?: number;
    /** Where the tunnel runs: `here`, or a host key (that host's Walnut server runs it).
     *  Unset: an always-on host the provider names, else here (src/core/expose/placement.ts). */
    run_on?: string;
    /**
     * The built-in `command` provider: `{port}` in args is the tunnel port; `url_pattern` finds the
     * address in its output, `ready_pattern` (optional) the line that says it is up.
     */
    command?: { command?: string; args?: string[]; url_pattern?: string; ready_pattern?: string };
  };
  /** Cloud-companion-only settings (ignored on the primary box). */
  cloud?: {
    /** Let the cloud companion RUN sessions itself instead of only relaying
     *  them to the primary, so the phone still works while the Mac is asleep.
     *  See src/core/cloud-exec.ts for the transport/auth/ownership model.
     *
     *  OFF by default, and enabling it needs BOTH `enabled: true` and at least
     *  one absolute `cwd_roots` entry: the box is internet-facing, so becoming
     *  an execution host is an explicit operator decision with an explicit
     *  directory sandbox, never an implicit consequence of deploying. */
    exec?: {
      enabled?: boolean;
      /** Absolute directory roots a cloud session may run inside (`~` ok).
       *  A launch whose cwd falls outside every root is refused. Entries must
       *  contain no symlink pointing out of the root — containment is a pure
       *  path check (no realpath I/O on the request path). */
      cwd_roots?: string[];
      /** Max concurrent CLI sessions here. Default 2 — the reference companion
       *  is a 2-vCPU/2GB box and shares it with the HTTP API. */
      max_sessions?: number;
    };
  };
  /** Data-sync transition knobs (Phase 3 of the data-architecture plan). */
  sync?: {
    /** While true, the projection exporters also write the legacy git-tracked
     *  files (sessions/projection.json, tasks/projection.json,
     *  sessions/transcripts/) alongside the non-git cache/ copies, so a cloud
     *  box still running pre-cache code keeps working off git-sync. Off by
     *  default (stage 4d of the companion plan: a current companion reads its
     *  copies and the pushed cache; projection-cache.ts). */
    legacy_projection_files?: boolean;
  };
}

export interface ApiKeyEntry {
  name: string;
  key: string;
  created_at: string;
  /**
   * The paired device that made it (POST /api/auth/keys on a cloud companion,
   * by its owner): the key works only while that device stays paired. Absent =
   * made by this machine itself (the console, or written into config.yaml).
   */
  device_id?: string;
}

export interface PushTokenEntry {
  /** APNs device token (raw hex) or a legacy `ExponentPushToken[...]`. */
  token: string;
  /** Platform: ios or android */
  platform: 'ios' | 'android';
  /**
   * Which push service this token belongs to, as recorded at registration. A
   * label for the status readout only: delivery routes on the token's shape
   * (core/push/send.ts `tokenKind`), so a label that disagrees with its token can
   * never send an APNs token, and the notification text, to Expo.
   */
  kind?: 'apns' | 'expo';
  /**
   * APNs environment this token was minted in. A sandbox (development-build)
   * token rejected by the production gateway looks exactly like a bad token, so
   * the app reports which one it registered against.
   */
  environment?: 'production' | 'sandbox';
  /** Name of the API key / device this token is bound to */
  key_name: string;
  /**
   * Which box authenticated `key_name`: `local` = paired with this box, `relay` =
   * paired with a replica that forwarded the registration. Device names are only
   * unique WITHIN a box, so name alone cannot tell two phones apart once one
   * store holds both name spaces. Absent = `local` (rows written before the
   * relay existed). See core/push/registry.ts.
   */
  origin?: 'local' | 'relay';
  /** Registration timestamp */
  registered_at: string;
  /**
   * Per-device notification mode. `always` (default) pushes every letter;
   * `when-inactive` stays quiet while this device reports itself foregrounded.
   */
  mode?: 'always' | 'when-inactive';
  /**
   * Epoch ms of this device's last "I am in the foreground" report. Treated as a
   * short LEASE, not a latch — see core/push/letter-push-policy.ts.
   */
  active_at?: number;
  /**
   * Letter types this device accepts. Absent = all. A visible user choice, so a
   * chatty `info` letter can be muted without the server guessing.
   */
  letter_types?: string[];
  /**
   * Relayed rows only: one-way markers of the registrations that wrote this row,
   * so the companion can take back exactly its own write. See core/push/claims.ts.
   */
  claims?: string[];
  /**
   * The lock-screen work card this device shows now (an ActivityKit Live Activity,
   * core/push/work-card.ts): the push token iOS minted for that one card, which takes
   * only silent content updates. Cleared when the card ends.
   */
  work_card?: {
    /** The card's own APNs push token (hex), not the device token. */
    token: string;
    /** ActivityKit's id for the card, so a late write for an older card is ignored. */
    activity_id: string;
    registered_at: string;
  };
  /** The last few cards that ended on this device: a late write of one never comes back. */
  work_card_ended?: string[];
}

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string | AgentContentBlock[];
}

export type AgentContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export interface DashboardData {
  urgent_tasks: Task[];
  today_tasks: Task[];
  recent_tasks: Task[];
  recent_sessions: SessionSummary[];
  stats: { total: number; todo: number; in_progress: number; done: number };
}

export interface SessionSummary {
  id: string;
  project: string;
  slug: string;
  summary: string;
  status: string;
  date: string;
  task_ids: string[];
}

export interface GlobalOptions {
  json: boolean;
}

export interface DisplayMessageBlock {
  type: 'thinking' | 'tool_call' | 'text';
  content?: string;
  name?: string;
  input?: Record<string, unknown>;
  result?: string;
  status?: 'calling' | 'done';
}

export interface DisplayMessage {
  role: 'user' | 'assistant';
  content: string;
  blocks?: DisplayMessageBlock[];
  timestamp: string;
  source?: 'cron' | 'triage' | 'session' | 'session-error' | 'agent-error' | 'subagent' | 'compaction' | 'heartbeat' | 'quick-start';
  cronJobName?: string;
  notification?: boolean;
  taskId?: string;
}

/**
 * Unified chat entry — single source of truth replacing parallel apiMessages/displayMessages.
 * - tag 'ai': model-facing message (Anthropic ContentBlock[] format). Included in model context unless compacted.
 * - tag 'ui': display-only message (notifications, cron, session results). Never sent to model.
 */
export interface ChatEntry {
  tag: 'ai' | 'ui';
  role: 'user' | 'assistant';
  content: unknown;           // Full Anthropic ContentBlock[] for 'ai', string for 'ui'
  timestamp: string;
  // For AI user messages where displayed text differs from model content (e.g. context prefix stripped)
  displayText?: string;
  // UI metadata (present on both tags, optional)
  source?: 'cron' | 'triage' | 'session' | 'session-error' | 'agent-error' | 'subagent' | 'compaction' | 'heartbeat' | 'quick-start';
  cronJobName?: string;
  notification?: boolean;
  taskId?: string;
  sessionId?: string;          // Linked session ID (e.g. embedded triage run ID)
  // Compaction marker
  compacted?: boolean;         // true = excluded from model context, kept for scroll-back
  // Per-field content hashes for task context dedup (keys like "note:{taskId}", "pm:life/tax")
  contextHashes?: Record<string, string>;
  // Unique turn ID for eager-persist dedup (prevents double-write on error paths)
  turnId?: string;
  // The client's own id for a user message (the phone's chat `messageId`), so a
  // client can match its pending copy to this row by id, not by its words.
  messageId?: string;
}

export interface ChatHistoryStore {
  version: 1 | 2;
  lastUpdated: string;
  compactionCount: number;
  compactionSummary: string | null;
  // v1 fields (kept for migration detection)
  apiMessages?: unknown[];
  displayMessages?: DisplayMessage[];
  // v2 field
  entries?: ChatEntry[];
  /** Old notification cards moved to the archive beside the store (chat-archive.ts). */
  archive?: ChatArchiveMark;
}

/** What the archive of a store holds, written in the store (`archive`). */
export interface ChatArchiveMark {
  /** Bytes of the archive that belong to it; more on disk is a crashed roll's leftover. */
  bytes: number;
  /** Entries in it. */
  count: number;
  /** Its triage cards, in all and by task (a task's triage history total without reading it). */
  triage: number;
  triageByTask: Record<string, number>;
  /** Timestamp of its newest entry: store entries after it come after the whole archive. */
  newestAt: string;
}

/**
 * Metadata for one conversation under an agent. The conversation's actual
 * messages live in a separate ChatHistoryStore file ({conversationId}.json);
 * this is the lightweight registry entry used for listing/sorting/distill.
 */
export interface ConversationMeta {
  id: string;                          // 'conv-<uuid>'
  agentId: string;
  title: string;                       // auto from 1st user msg (≤60 chars), renameable
  createdAt: string;                   // ISO
  lastMessageAt: string;               // ISO — sort key (desc)
  messageCount: number;                // logical message count (approx, for display)
  pinned?: boolean;
  /** Exactly ONE conversation per agent is the "main" one (invariant). It receives
   *  background/system notifications (cron, heartbeat, triage, subagent results) and
   *  cannot be deleted via the UI. */
  isMain?: boolean;
  /** LEGACY (distiller removed 2026-07): kept for on-disk index.json compatibility; always null/0 for new data. */
  lastDistilledAt: string | null;
  lastDistilledMessageCount: number;
  /** True once the title has been set by the LLM auto-titler OR by a manual rename.
   *  Gates one-shot auto-titling so we neither re-label nor clobber a user's title. */
  titleAutoGenerated?: boolean;
  /** When a person last renamed this chat (ISO). Never set by an automatic title: the
   *  Mac judges a rename made on the cloud companion against it (apply-conversation-edit.ts). */
  titleSetAt?: string;
  /** True when this row was rebuilt from an orphaned conversation file (index
   *  self-heal after a sync merge dropped it). Its createdAt is derived from
   *  file content and can predate everything else, so recovered rows are
   *  excluded from the oldest-is-main self-heal — a recovered thread must
   *  never silently capture the notification/cron stream. */
  recovered?: boolean;
  /** Legacy stored preference; the linked session owns the active model. */
  model?: string;
  /** Legacy stored preference; the linked session owns the active effort. */
  effort?: string;
  /** The ask task this chat is (sessions/lane-ask-link.ts): every chat with a
   *  session is listed with the agent's asks on every surface. Set once, and kept
   *  after the task is deleted, so a deleted ask is never minted again. */
  askTaskId?: string;
  /** The title was copied from the ask (its name is the user's or the ask's own
   *  titler's), so an automatic chat title must not replace the ask's. */
  titleFromAsk?: boolean;
}

/** Per-agent conversation registry, persisted as _index.json. */
export interface ConversationIndex {
  version: 1;
  activeConversationId: string | null; // currently-selected conversation for this agent
  conversations: ConversationMeta[];   // sorted lastMessageAt desc by convention
}

export type ProcessStatus = 'running' | 'idle' | 'stopped' | 'error';
/**
 * Permission mode of a session. One Walnut id per Claude Code permission mode —
 * the CLI's full set, not a subset (verified against `claude --permission-mode`
 * on 2.1.199/2.1.214/2.1.220):
 *
 *   bypass → bypassPermissions   accept → acceptEdits   plan → plan
 *   default → default            auto   → auto          dontAsk → dontAsk
 *
 * 'auto' classifies each tool call and auto-allows the safe ones (the CLI's
 * "safer YOLO"); 'dontAsk' never prompts and DENIES anything not pre-approved.
 * Both are spawn-time AND live-switchable (set_permission_mode echoes them).
 *
 * See SESSION_MODE_CLI_MAP for the id → CLI-vocabulary mapping.
 */
export type SessionMode = 'bypass' | 'accept' | 'default' | 'plan' | 'auto' | 'dontAsk';
export type SessionProvider = 'cli' | 'sdk' | 'embedded';
/**
 * One engine's settings (`engines.<id>`), read where the engine starts:
 * `adapter_cmd` by src/core/agents/engine-probe.ts and src/providers/acp-session.ts,
 * `env` by `engineEnvOverlayFromConfig` (src/providers/acp-session.ts). Client
 * views mask `env` by the shape of its keys (core/config-redact.ts), since it
 * holds the engine's API keys.
 */
/** One entry of `defaults.engine_split`. */
export interface EngineSplitEntry {
  engine: SessionEngine;
  /** A Claude Code model id (for example a model another company makes, served through a proxy). */
  model?: string;
  /**
   * Claude Code only: a model every Agent-tool subagent of a task on this entry runs on (`sonnet`, `opus`,
   * `fable`, or a full id a proxy serves). Its key is `engine[:model]>subagent_model` (engine-split.ts).
   */
  subagent_model?: string;
  /** Relative share (default 1). */
  weight?: number;
}

export interface EngineConfigEntry {
  /** argv of the ACP adapter, for an engine whose adapter comes from config (`engines.custom.adapter_cmd`). */
  adapter_cmd?: string[];
  /** Variables set for the engine's process; `null` removes an inherited one. */
  env?: Record<string, string | null>;
  /** Codex only: route every Codex spawn through this OpenAI-compatible endpoint
   *  (src/providers/codex-engine-config.ts, docs/reference/codex-engine.md). */
  provider?: EngineProviderEntry;
  /** Codex only: default model for a session that names none (a pick still wins). */
  model?: string;
  /** Codex only: default reasoning effort for a session that names none. */
  effort?: string;
  /** Codex only: `acp` runs Codex through the codex-acp adapter; anything else (the default) runs
   *  Walnut's own client for Codex's app-server (src/providers/codex-app-server/transport.ts). */
  transport?: string;
}

/** `engines.codex.provider`: an OpenAI-compatible endpoint Codex sends its requests to. */
export interface EngineProviderEntry {
  base_url: string;
  /** The provider id Codex knows it by (letters, digits, `-`, `_`); default `walnut-provider`. */
  name?: string;
  /** `responses` (default) or `chat`. */
  wire_api?: string;
  /** The NAME of the environment variable that holds the endpoint's API key; none = no sign-in. */
  env_key?: string;
  /** Prefix the endpoint's model ids carry that Codex's own model list does not (`vendor.`). */
  model_prefix?: string;
  /** Never written by a person: a replica's config copy marks a provider the Mac could not copy
   *  (it held a credential) this way, and a Codex start there refuses (codex-engine-source.ts). */
  withheld?: boolean;
}

/**
 * All registered coding-agent engines. Order = presentation preference.
 * Capabilities per engine live in src/core/agents/engine-registry.ts.
 */
export const SESSION_ENGINE_IDS = ['claude', 'codex', 'antigravity', 'gemini', 'opencode', 'goose', 'pi', 'dsh', 'custom'] as const;
/** Which coding-agent CLI binary backs a 'cli' session (claude-code vs codex vs future engines). */
export type SessionEngine = (typeof SESSION_ENGINE_IDS)[number];
/** The engines the model picker's engine rail shows when `session.picker_engines` names none.
 *  The rest are turned on in Settings, Sessions; the engine a session runs on always shows. */
export const DEFAULT_PICKER_ENGINES: readonly SessionEngine[] = ['claude', 'codex', 'opencode', 'pi'];
export type SessionType = 'interactive' | 'triage' | 'hook' | 'cron' | 'subagent';

/**
 * Structured cause class for a session 'error' status.
 *   'infra'    — the execution substrate died under a healthy session (host
 *                rebooted, daemon restarted, ssh tunnel dropped, transient
 *                upstream error). The work is resumable and safe to auto-resume.
 *   'terminal' — the work itself ended the session (model refusal, auth/account
 *                failure, context overflow, a stop the user asked for). Resuming
 *                re-asks the same failing question; never auto-resume.
 * Absent means unknown, which is deliberately NOT the same as 'infra'.
 */
export type SessionErrorKind = 'infra' | 'terminal';

/**
 * A session whose turn ended because its machine could not reach the model endpoint (a refused,
 * unresolved or unreachable connection: sessions/endpoint-unreachable.ts). Walnut probes the
 * endpoint through the host's daemon and sends one "continue" once it answers.
 *   waiting  probing; the task reads Waiting on its machine
 *   resumed  a continue went out; its turn's end closes the wait or opens it again
 *   gave_up  6 hours without an answer, or 3 continues that failed the same way: Needs you
 */
export interface SessionEndpointWait {
  state: 'waiting' | 'resumed' | 'gave_up';
  /** The first turn end of this outage (ISO). */
  since: string;
  /** The session's host alias, and the machine in a person's words ("this Mac", "clouddev"). */
  host: string;
  where: string;
  /** The endpoint origin the probe found (from Claude Code's settings and environment). */
  url?: string;
  /** What was probed when a proxy stands in front of it. */
  probed?: string;
  /** The turn's error text, and the probe's last connection error (ECONNREFUSED, ...). */
  error?: string;
  probeError?: string;
  checkedAt?: string;
  /** Continues sent after the probe said it answers. */
  resumes: number;
  /** Continues sent on a timer (a daemon that cannot probe). */
  blindTries?: number;
  resumedAt?: string;
  gaveUpAt?: string;
  gaveUpWhy?: 'time' | 'resumes';
  /** 'outdated': the installed one is new enough now, and only the session's restart onto it is left. */
  updated?: true;
  /** 'outdated': restarts onto it that failed in a row, and the last one's error. */
  respawnFails?: number;
  respawnError?: string;
  /** Why the turn ended: the endpoint was never reached (absent, older records), the connection dropped
   *  mid-request, or the machine's Claude Code is older than its model needs ('outdated'). */
  cause?: 'unreachable' | 'dropped' | 'outdated';
  /** An 'outdated' wait: the version the refusal asked for, the one that was refused, and the one installed at the last look. */
  needs?: string;
  ran?: string;
  installed?: string;
  /** When the latest dropped turn ended: the next try of a dropped wait counts from it. */
  droppedAt?: string;
  /** Tries of a dropped wait so far (its place on ENDPOINT_BLIND_TRIES_MS). */
  dropTries?: number;
}

/**
 * A session whose turn the subscription's usage limit stopped (Claude Code's 5-hour or weekly
 * window, Codex's usage limit). Walnut continues it once the window resets
 * (sessions/usage-limit-wait.ts):
 *   waiting  until the reset; the task reads Waiting, "Limited · resets 3:00 PM"
 *   resumed  its continue went out; its turn's end closes the wait or opens it again
 *   off      the user turned auto-continue off for this stop: Needs you, with Continue now
 *   gave_up  the continues kept hitting a limit whose reset Walnut could not read: Needs you
 */
export interface SessionUsageLimit {
  state: 'waiting' | 'resumed' | 'off' | 'gave_up';
  /** The engine whose limit it is ('claude', 'codex', ...). */
  engine: string;
  /** The window that limits ('five_hour', 'seven_day', 'seven_day_opus', 'overage', ...). */
  window?: string;
  /** The first stop of this limit (ISO). */
  since: string;
  /** When the window resets (ISO); absent = the CLI did not say. */
  resetsAt?: string;
  /** Where resetsAt came from: the CLI's own limit event, its words, or the host's last reading. */
  resetsFrom?: 'event' | 'text' | 'host';
  /** The CLI's own words (at most 300 characters). */
  text?: string;
  /** Continues sent for this limit. */
  resumes: number;
  /** Continues that hit the limit again with no later reset to wait for. */
  tries: number;
  /** When Walnut continues it (ISO), while waiting. */
  dueAt?: string;
  resumedAt?: string;
  /** Who sent the continue: Walnut at the reset, or the user's Continue now. */
  resumedBy?: 'walnut' | 'user';
  /** The user's Continue now went in before the reset while Walnut would have continued it there. */
  resumedEarly?: boolean;
  offAt?: string;
  gaveUpAt?: string;
}

/** Walnut continued the session by itself after a usage limit reset, and that turn ran: the panel
 *  says so (a person coming back later reads why it went on) until someone sends it a message or
 *  the user dismisses it. */
export interface SessionUsageLimitContinued {
  at: string;
  /** Walnut at the reset, the user's Continue now, or a new message into the waiting session
   *  (`your-message`: a person typed it; `message`: another task, a trigger, a Retry). */
  by?: 'walnut' | 'user' | 'your-message' | 'message';
  /** A new message ended a wait Walnut would have continued at the reset. */
  autoCancelled?: boolean;
  engine: string;
  window?: string;
  resetsAt?: string;
}

/** Persisted auto-recover budget for one session. */
export interface SessionAutoRecoverState {
  /** Auto-resumes fired inside the rolling window since the session last got anywhere (session-auto-recover.ts). */
  attempts: number;
  /** When each resume of that window fired, those that held for a while included: a machine its own work brings down ends somewhere. */
  resumedAt?: string[];
  /** ISO timestamp of the most recent fire — the window anchor. */
  lastAt: string;
  /** status_reason that triggered the most recent fire (post-mortem). */
  cause?: StatusReason;
}

/** What killed a session process that restart recovery is looking at. */
/**
 * start_died: the session's process ended before it read its first line (killed while
 * it booted on a loaded machine, or its start never reached a host that could not be
 * reached), so the line it carried never ran. Restart recovery sends that line again
 * (`resend`) instead of the resume note (2026-11-05).
 */
export type RestartLossCause = 'machine_reboot' | 'server_restart' | 'host_restart' | 'start_died' | 'leader_switch';

/**
 * A session in the leader's data home at a leader switch (core/leader/switch/home-sessions.ts). The old leader writes it
 * at its switch stop, before its final batch: whether the session moves with the leader (`move`: the new leader runs it
 * on its own machine, in the same place of its home) or ends there (`end`, with `why`), and how its CLI was stopped.
 */
export interface LeaderSwitchSessionStamp {
  switchId: string;
  plan: 'move' | 'end';
  /** Plain words: why it ends (plan 'end'), or what kept it from moving after all. */
  why?: string;
  /** Where it ran: the old leader's machine id, its data home, the session's folder (under that home). */
  from: { machine: string; home: string; cwd: string };
  /** The folder relative to the home ('' is the home itself). */
  rel: string;
  /** What its CLI was doing when the stop ended it: a turn (resumed after, as after a restart), idle, or not running. */
  stopped: 'turn' | 'idle' | 'none';
  /** Its daemon supervised a session cron of it (daemon-cron-runtime.ts): the new leader starts it even when idle. */
  supervised?: boolean;
  /** The stop's own id at the daemon (the same for a stop asked again); no fence: the handed-over home refuses starts. */
  stopRequestId?: string;
  /** The engine's folder of its records on the old machine (Claude Code: projects/<name>/, of its real cwd): where the new leader takes them from. */
  engineFolder?: string;
  /** Whether the old machine's engine kept a transcript of it at the stop (the new leader then checks it placed one). */
  transcript?: boolean;
  at: string;
  /** The new leader's side, set at its promotion and once the records are in place. */
  moved?: { machine: string; home: string; cwd: string; at: string; records?: 'pending' | 'placed' | 'missing'; carry?: { standbyDir: string; homeFolder: string; batch?: number } };
  /** This switch rolled back and the session was settled again on the old leader. */
  rolledBack?: string;
}

/** Work the dead process was carrying, read from the stream fold at its death. */
export type RestartLostWork = 'turn' | 'background' | 'wakeup' | 'cron' | 'team';

/**
 * Restart recovery's verdict on one lost session (src/core/sessions/restart-loss.ts).
 *   resume       — work was in flight (a turn, a background command, an armed
 *                  wakeup/cron) and the task still expects it: resume.
 *   waiting_user — a permission prompt was open: the human answers first.
 *   settled      — the last turn had finished and nothing was pending.
 *   wait_held    — the task is WAITING on something that outlives the process
 *                  (its clock, a trigger, a peer).
 *   handed_back  — the task was already NEED_ACTION / TODO / COMPLETE.
 *   cwd_missing  — the working directory is gone (a reboot cleared /tmp).
 */
export type RestartLossVerdict = 'resume' | 'waiting_user' | 'settled' | 'wait_held' | 'handed_back' | 'cwd_missing';

/**
 * The durable record of a process lost to a restart. Lives in its own field so
 * a later status write (the daemon's snapshot projection rewrites status_reason)
 * can never erase the fact that a restart, not the work, ended it: on
 * 2026-10-26 that rewrite made every queued recovery read as "not infra" and
 * abort, and every interrupted task was handed back as if it waited on the user.
 */
/**
 * A routine's declaration that its runs are server API work (routines/run-placement.ts): a run
 * whose host is full may start on another host with room that carries every capability tag,
 * in that host's Walnut home. Absent: its runs keep their host.
 */
export interface RoutinePlacement {
  portable: true;
  /** Fleet capability tags the host must carry (hosts/capabilities.ts), normalized. */
  capabilities?: string[];
}

/** What a routine run asked for, enough to start the same session again. */
export interface RoutineLaunch {
  /** May start on another host when its own is full (RoutinePlacement). */
  placement?: RoutinePlacement;
  /**
   * The routine's own instructions, when the message carries more (an init processor's batch,
   * with its mail and history): what placement reads for host-only needs. Absent: the message.
   */
  requirementsText?: string;
  message: string;
  cwd: string;
  host?: string;
  model?: string;
  taskTitle?: string;
  sessionTitle?: string;
  jobId?: string;
  project?: string;
  walnutAgent?: boolean;
  agentId?: string;
  /** The launch's event-bus source ('routine', 'cron-isolated'). */
  source: string;
}

/** A routine run's start, stored on the task it made (Task.routine_start). */
export interface RoutineStart {
  job_id: string;
  job_name: string;
  /** ISO time the run was dispatched (the routine's lastRunAtMs). */
  run_at: string;
  /** 1 = the run's own start, 2 = the one retry. */
  attempt: 1 | 2;
  /** ISO time this attempt was launched. */
  attempt_at: string;
  /** The attempt's session id (absent for an engine that issues its own). */
  session_id?: string;
  state: 'starting' | 'started' | 'failed';
  /** Capacity waiting is not a stale missed run and never consumes its spawn retry. */
  waited_for_slot?: true;
  error?: string;
  launch?: RoutineLaunch;
}

/** Why Walnut continues a session's turn by itself (sessions/turn-run.ts TURN_RETRY_REASONS). */
export type TurnRetryReason = 'usage_limit' | 'endpoint_wait' | 'restart_recovery' | 'auto_continue' | 'safeguard_switch' | 'context_recovery';

/** One continue Walnut sent for a session's turn. */
export interface TurnAttempt {
  reason: TurnRetryReason;
  /** When it was sent (ISO). */
  at: string;
}

/**
 * A session's current turn, as far as Walnut retried it (sessions/turn-run.ts): the continues it sent
 * after the message that started the turn. A send by anyone but a retrier starts a new turn and clears it.
 */
export interface SessionTurn {
  /** The first continue of this turn (ISO). */
  since: string;
  attempts: TurnAttempt[];
}

export interface SessionRestartLoss {
  /** Since when it waits for room on a full host (sessions/resume-pace.ts), and how long it did before: neither counts as time it could not start. */
  roomSince?: string;
  roomMs?: number;
  /** Who carries the session on: its pod's own recovery (core/pods/sessions-back.ts). Absent: restart recovery. */
  by?: 'pod';
  /** ISO time the loss was observed (server boot, host reconnect). */
  at: string;
  cause: RestartLossCause;
  /** ISO boot time of the host, when known (machine_reboot). */
  bootAt?: string;
  /** Work in flight at death; empty when the last turn had settled. */
  lost: RestartLostWork[];
  /** Its last turn had ended on this error, which cut it off (sessions/unheard-failed-turn.ts). */
  turnError?: string;
  /** Background commands still running at death. */
  backgroundCount?: number;
  /** Task phase when the loss was classified. */
  phaseAtLoss?: TaskPhase | null;
  /** Absent until classified. */
  verdict?: RestartLossVerdict;
  /**
   * pending  — observed, not yet classified;
   * queued   — waiting for its turn in the resume queue;
   * sent     — the resume message is in the session's queue (delivery owns it now);
   * resumed  — the session came back;
   * skipped  — not resumed (see verdict / reason);
   * gave_up  — resume failed after the attempt budget, or the host never returned.
   */
  state: 'pending' | 'queued' | 'sent' | 'resumed' | 'skipped' | 'gave_up';
  reason?: string;
  /** The session has been told about the restart (rides the next message once). */
  told?: boolean;
  cwd?: string;
  cwdMissing?: boolean;
  /** The task's durable directory on the session's host (src/core/sessions/task-dir-place.ts), when known. */
  taskDir?: string;
  /** The record's statusRevision when decided: a later status change means a
   *  later life (and maybe a new loss), the same one means the same death. */
  revision?: number;
  /** The record as it stood before the loss was written (every later write
   *  moves lastActiveAt and the status), kept so a restart in the middle of
   *  classification still decides on the facts of the death. */
  before?: {
    status?: string; lastActiveAt?: string; permission?: boolean;
    /** How far the leader had read its stream (bytes): a stream that ends before it is of an earlier state. */
    readTo?: number;
    /** The stream file `readTo` counts in. */
    readEpoch?: string;
    /** start_died: the start went out and its answer was lost, so its machine is asked whether it has it before it goes out again. */
    startSent?: true;
  };
  /** ISO time the resume message went out (state 'sent'). */
  sentAt?: string;
  /** start_died: the held rows this recovery released (still its own until the session is back; a give-up parks those still queued). */
  releasedIds?: string[];
  /**
   * The resume could not be delivered because the host's session daemon could
   * not take it (it could not start, or did not answer: on a Mac, the window
   * after the user's login ended and before the new login's daemon serves). The
   * message waits in the session's queue, which the daemon's reconnect delivers;
   * recovery holds the task meanwhile and spends no attempt on it.
   */
  waitingHost?: { since: string; error: string; /** The queued resume, removed if recovery gives up. */ messageId?: string };
}

export type StatusReason =
  /** Record seeded by a start route before the CLI process exists (its id was
   *  pre-assigned so the UI can open the real panel immediately). Marks the row
   *  as "no pid YET" so liveness checks don't mistake it for a dead process. */
  | 'awaiting_spawn'
  | 'session_started'
  | 'turn_completed'
  | 'message_sent'
  | 'normal_completion'
  | 'idle_timeout'
  | 'idle_eviction'
  | 'server_restart'
  | 'process_exited_no_result'
  | 'remote_unreachable'
  | 'api_error'
  | 'liveness_check_failed'
  | 'orphan_no_pid'
  | 'daemon_reported_exit'
  | 'daemon_reconnected'
  | 'retry_reconnect'
  /** A spawn's daemon `start` command timed out or hit a dead connection — the
   *  command may STILL execute daemon-side once the connection recovers, so the
   *  outcome is UNKNOWN, not a confirmed failure. Recovery loops must probe. */
  | 'spawn_outcome_unknown'
  | 'reconciled_authoritative'
  | 'streaming_evidence_self_heal'
  | 'turn_interrupted'
  /** The host refused to run the session (another process holds it there): the
   *  message waits parked, nothing ran (providers/delivery-failure.ts). */
  | 'message_not_delivered'
  | 'user_stopped'
  | 'user_terminated'
  /** A death WE requested (task done, capacity eviction, idle timeout) — daemon exit
   *  code is irrelevant; not an error. */
  | 'expected_teardown'
  | 'restart_reinitialize'
  | 'auto_recovered'
  | 'auto_recovered_dead'
  /** C2 snapshot projection wrote the status (docs/plan/session-snapshot-source-of-truth.md §5). */
  | 'snapshot_projection';

export type StatusChangedBy =
  | 'health-monitor'
  | 'reconciler'
  | 'session-runner'
  | 'subagent-runner'
  | 'daemon'
  | 'user'
  | 'system'
  /** C2 snapshot projection (docs/plan/session-snapshot-source-of-truth.md §5). */
  | 'snapshot';

/** One live CLI cron job as the CLI reported it (CronCreate result / CronList
 *  row). Every field except `id` may be unknown when the job was only seen in
 *  a list the daemon could not pair with its creation. */
export interface SessionCronJob {
  id: string;
  /** Raw five-field expression, as passed to CronCreate. */
  cron: string | null;
  /** The CLI's own wording, e.g. "Every day at 9:23 AM". */
  schedule: string | null;
  /** Bounded to SESSION_CRON_PROMPT_LIMIT characters; see `promptTruncated`. */
  prompt: string | null;
  promptTruncated: boolean;
  recurring: boolean;
  durable: boolean;
  /** When the daemon watched the create succeed; null for jobs it only listed. */
  createdAt: number | null;
  /** Next scheduled minute by the CLI's local-calendar rule, or null when the
   *  expression could not be evaluated on the host. */
  nextRunAt: number | null;
  /** When the CLI will drop the job on its own (recurring auto-expiry or a
   *  one-shot's run time); null when it has no known end. */
  expiresAt: number | null;
}

export const SESSION_CRON_PROMPT_LIMIT = 2000;
export const SESSION_CRON_JOB_LIMIT = 32;

/**
 * Shape-checks a daemon-reported job list for the server store and the browser
 * store alike. `undefined` in → `undefined` out (a daemon that predates job
 * reporting); anything malformed → `null`, so the caller can keep the
 * presence fields and drop only the details.
 */
export function normalizeSessionCronJobs(raw: unknown): SessionCronJob[] | null | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > SESSION_CRON_JOB_LIMIT) return null;
  const jobs: SessionCronJob[] = [];
  const ids = new Set<string>();
  // Empty text is "not reported", the same thing the daemon sends as null.
  const optionalText = (value: unknown, limit: number): string | null | false =>
    value === null || value === '' ? null : typeof value === 'string' && value.length <= limit ? value : false;
  const optionalTime = (value: unknown): number | null | false =>
    value === null ? null : typeof value === 'number' && Number.isFinite(value) ? value : false;
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const job = entry as Record<string, unknown>;
    if (typeof job.id !== 'string' || !job.id || job.id.length > 64 || ids.has(job.id)) return null;
    const cron = optionalText(job.cron, 128);
    const schedule = optionalText(job.schedule, 200);
    const prompt = optionalText(job.prompt, SESSION_CRON_PROMPT_LIMIT);
    const createdAt = optionalTime(job.createdAt);
    const nextRunAt = optionalTime(job.nextRunAt);
    const expiresAt = optionalTime(job.expiresAt);
    if (cron === false || schedule === false || prompt === false
      || createdAt === false || nextRunAt === false || expiresAt === false
      || typeof job.promptTruncated !== 'boolean'
      || typeof job.recurring !== 'boolean' || typeof job.durable !== 'boolean') return null;
    ids.add(job.id);
    jobs.push({
      id: job.id, cron, schedule, prompt, promptTruncated: job.promptTruncated,
      recurring: job.recurring, durable: job.durable, createdAt, nextRunAt, expiresAt,
    });
  }
  return jobs;
}

export interface SessionCronMetadata {
  sessionId: string;
  epoch: string;
  revision: number;
  presence: 'active' | 'inactive' | 'unknown';
  source: 'cron' | 'wakeup' | null;
  known: boolean;
  stale: boolean;
  observedAt: number;
  validUntil: number | null;
  /** The jobs behind `presence: 'active'`. Absent when the host daemon predates
   *  job reporting; empty when nothing is active. */
  jobs?: SessionCronJob[];
}

export interface StatusTransition {
  timestamp: string;
  process_status: ProcessStatus;
  reason: StatusReason;
  changed_by: StatusChangedBy;
  message?: string | null;
  /** A confirmed stop no person asked for: who asked, and why (SessionRecord.endCause). */
  endCause?: EndCause;
}

/**
 * Complete, versioned session status projection.
 *
 * `sessionId` is the provider session ID (`claudeSessionId` on SessionRecord).
 * Every session:status-changed event and status hydration response carries this
 * full shape so clients can compare revisions instead of merging partial state.
 */
export interface SessionStatusSnapshot {
  sessionId: string;
  taskId: string | null;
  process_status: ProcessStatus;
  activity: string | null;
  mode: SessionMode;
  planCompleted: boolean;
  archived: boolean;
  errorMessage: string | null;
  provider: SessionProvider;
  engine: SessionEngine;
  /** Tool name of the pending permission/AskUserQuestion prompt the CLI is
   *  paused on, or null. ADDITIVE to the frozen v1 contract (old clients
   *  ignore it). This is what lets EVERY status consumer (task-list pills,
   *  iOS) derive the red "Waiting" display — before this, only the session
   *  panel (which reads the full record) could see it, so list surfaces
   *  showed a calm blue for sessions blocked on a human click. */
  pendingPermissionTool: string | null;
  statusRevision: number;
  statusUpdatedAt: string;
}

/**
 * One message the human pinned in a session transcript. The timeline's table of
 * contents is built from these — pins are the ONLY thing in it, so an empty list
 * means no TOC at all.
 *
 * Stored on the session record (payload spill, no schema migration) rather than
 * in browser storage: a pin is user content, and it must survive a new browser,
 * another device, and the phone.
 */
/** Fingerprint of one JSONL line (length + first/last 64 chars) — cheap
 *  identity check that survives huge lines without hashing them. Mirrors
 *  session-history's incremental-read line check. */
export interface JsonlLineCheck {
  len: number;
  head: string;
  tail: string;
}

/**
 * One committed IN-PLACE rewind, recorded while the CLI is stopped and the
 * transcript is quiet. Minimal on purpose: both anchors are transcript line
 * uuids, resolved to line indices FRESH at every read (transcript-chain.ts
 * computeRewindDeadSet), so a file rewrite (tombstone, preserved-segment
 * compact) can never desync them — a missing anchor degrades to serving that
 * region unfiltered. The record is the persisted form of the CLI's own runtime
 * disambiguation (`--resume-session-at` argv): the file alone cannot tell a
 * rewind branch from an innocent fork.
 */
export interface InPlaceRewindCut {
  /** Rewind point: uuid of the transcript line the session resumed at. */
  uuid: string;
  /** Uuid of the LAST tree line in the file at commit time — the inclusive end
   *  of the abandoned region. Lines appended after the commit sit past it. */
  lastUuidAtCommit: string;
  /** ISO commit time — for humans/logs only, never for filtering. */
  at: string;
  /** Identity keys (`queueEnqueueKey`) of the queue-operation enqueue lines the
   *  abandoned branch owns but no uuid-anchored region can reach, captured at
   *  commit and unioned into the read-time dead keys. Queue lines carry no uuid,
   *  so both groups fall outside the region: the ones sitting AFTER
   *  `lastUuidAtCommit` (a message queued mid-turn, rewound before the CLI
   *  drained it) and the echo of the rewound message ITSELF, which the CLI logged
   *  when the message arrived and therefore sits BEFORE the cut
   *  (transcript-rewind-core.ts targetQueueKeys). Without them the rewound-away
   *  message re-renders as a phantom Pattern-B row. */
  trailingQueueKeys?: string[];
}

export interface SessionPinnedMessage {
  /** Stable message id = SessionHistoryMessage.msgId (the API `message.id` for
   *  assistant rows, the JSONL line uuid for user rows). Identity, not position:
   *  the transcript's indices shift under /compact and windowed tail reads. */
  msgId: string;
  /** Short label for the TOC row (first line of the message, trimmed). */
  label: string;
  role: 'user' | 'assistant' | 'system';
  /** The message's own timestamp (ISO), so the TOC can sort in transcript order
   *  even when pins were added out of order. */
  timestamp?: string;
  /** When the human pinned it (ISO). */
  pinnedAt: string;
  /** Stable pin identity, client-generated (crypto.randomUUID()). Needed once a
   *  message can hold SEVERAL pins: msgId no longer identifies one row. Legacy
   *  entries without an id are whole-message pins, identified by msgId. */
  id?: string;
  /** Present = a QUOTE pin: a passage inside the message, addressed as a W3C
   *  TextQuoteSelector over the message's rendered plain text. Absent = the
   *  whole message is pinned (the original behaviour). */
  quote?: SessionPinnedQuote;
}

/** W3C TextQuoteSelector: the passage plus a little context on either side, so
 *  a repeated phrase still resolves to the occurrence the human picked. */
export interface SessionPinnedQuote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

/**
 * A passage the human quoted or commented on from the transcript's selection pill.
 * The comment stays marked on the words it was left on, and the composer lists the
 * pending ones above it, never as text. Anchored like a
 * quote pin; `sentAt` is set once the message carrying it was accepted, after
 * which it stays as a mark on the passage.
 */
export interface SessionPassageComment {
  /** Client-minted identity (a uuid). */
  id: string;
  /** The message holding the passage. */
  msgId: string;
  role: 'user' | 'assistant' | 'system';
  /** Where it is: the anchor over the message's plain text (no block breaks). */
  quote: SessionPinnedQuote;
  /** The passage as the human selected it, line breaks kept: what the model reads. */
  text: string;
  /** The human's words about the passage; '' for a plain Quote. */
  comment: string;
  createdAt: string;
  /** Last edit (a later one wins when two copies of the list meet). */
  updatedAt?: string;
  /** When the message that carried it to the model was accepted. */
  sentAt?: string;
  /** Taken out (by the user, or a plain Quote once sent). Kept as a mark of its own
   *  for a day so a stale copy of the list cannot bring it back. */
  removedAt?: string;
  /** Set when it is about a passage of a document, not of this transcript: the
   *  comment itself lives in the document's sidecar file (`<name>.comments.md`),
   *  and this entry only carries it to the model with the next message. */
  doc?: SessionPassageCommentDoc;
  /** The question it was made on in Tree Mode (that question's head id; absent =
   *  the main conversation): it waits for, and is sent with, that question's next
   *  message. */
  thread?: string;
}

export interface SessionPassageCommentDoc {
  /** The document's absolute path. */
  path: string;
  /** The host it is on; absent = this machine. */
  host?: string;
  /** The comment's id in the sidecar (`c-…`). */
  commentId: string;
  /** A reply of the user's in that comment's thread, not the comment itself. */
  reply?: boolean;
}

/**
 * One "ask about this" link: a user message hangs off a passage of an earlier
 * reply, so the UI can draw a navigation tree over ONE linear transcript.
 *
 * `msgId` is the user line's transcript uuid, PRE-ASSIGNED at send time (the
 * stream-json `uuid` the CLI persists the line under) — that is what lets an
 * anchor be keyed before the line exists, with zero text matching. Anchors whose
 * `msgId`/`parent` aren't in the loaded rows are ignored by the client, never an
 * error: this is Walnut-owned navigation metadata, not transcript truth.
 */
export interface SessionThreadAnchor {
  /** The USER message's transcript uuid (pre-assigned at send). */
  msgId: string;
  /** msgId of the reply this question hangs off; or `file:<absolute path>` for a
   *  question about a passage of a file open in the Files tab (no reply row). */
  parent: string;
  /** The passage inside `parent` the question is about. Absent = the whole reply. */
  quote?: SessionPinnedQuote;
  /** File anchors: the 1-based line the passage starts on, when the view knew it. */
  line?: number;
  /** How the anchor was created: a fresh text selection, the composer's sticky
   *  carry-over of the previous anchor, or a rail/manual pick. */
  source: 'selection' | 'sticky' | 'manual';
  /** When the anchor was recorded (ISO). */
  at: string;
}

/** Persisted question status. `older` = a question created before meta existed
 *  (or lazily titled later): shown, never counted as open. `suggested` (a model's
 *  "looks answered") is no longer written; a stored one reads as `open`. */
export type SessionThreadStatus = 'open' | 'suggested' | 'resolved' | 'older';

/**
 * Per-question navigation metadata, keyed by the question's HEAD user row msgId
 * (the anchor's `msgId`). Walnut-owned, merged by headId on every PATCH (upsert,
 * never a whole-list replace), so a server AI title and a client Done can write
 * the same entry concurrently without one erasing the other.
 */
export interface SessionThreadMeta {
  /** The question's first user row msgId (= that anchor's msgId), <= 128 chars. */
  headId: string;
  status: SessionThreadStatus;
  /** <= 120 chars. */
  title?: string;
  titleSource?: 'ai' | 'user';
  titleState?: 'pending' | 'done' | 'failed' | 'unavailable';
  /** First 400 chars of the head question as typed, without the quote block. */
  question?: string;
  /** <= 280 chars. */
  takeaway?: string;
  /** `fallback` = the answer's own sentence; `ai` = a model's, no longer written. */
  takeawaySource?: 'fallback' | 'user' | 'ai';
  /** Retired with the model's takeaway; stored rows may hold it. */
  takeawayState?: 'pending' | 'done' | 'failed';
  /** Hides this question AND its subtree from the stack and the tree. */
  hidden?: boolean;
  /** Retired with `suggested`; stored rows may hold it. */
  suggestDismissed?: boolean;
  /** ISO; the one refine call on the first answer already ran. */
  refinedAt?: string;
  /** The question's number (1..), given when it is asked and never changed:
   *  the sidebar shows it, and the model's reply opens with `[Q<seq>]`. */
  seq?: number;
  /** Its thread id, given when it is asked and never changed: `seq` on the main
   *  conversation, a path below the question it was asked in when nested (`6.1`,
   *  `6.1.2`). The send's `<walnut-ask thread=...>` and the answer's tag name it.
   *  Absent on questions from before it: their id is their `seq`. */
  thread?: string;
  /** ISO, stamped by the server on every write to this entry. */
  updatedAt: string;
}

type Nullable<T> = { [K in keyof T]?: T[K] | null };

/** A raw write's patch (task-manager updateTaskRaw): listed fields overwrite, `null` clears the
 *  field, an undefined or unlisted one stays as it is. */
export type TaskRawPatch = Nullable<Task>;

/** One upsert entry: listed fields overwrite, `null` clears, unlisted stay. */
export type SessionThreadMetaPatch = { headId: string } & Nullable<Omit<SessionThreadMeta, 'headId'>>;

/** Stable subset of ACP initialize capabilities used by routes and UI guards. */
export interface AcpSessionCapabilities {
  loadSession: boolean;
  promptImages: boolean;
  promptAudio: boolean;
  promptEmbeddedContext: boolean;
  listSessions: boolean;
  deleteSession: boolean;
  additionalDirectories: boolean;
  forkSession: boolean;
  resumeSession: boolean;
  closeSession: boolean;
  /** Adapter advertises mid-turn steering (`_meta.steering.supported`). Absent
   *  on records persisted before the steering feature — treat as false. */
  steering?: boolean;
  /** It also promises a steer never starts a turn of its own (`_meta.steering.injectOnly`); only
   *  then is it steered. Absent from older workers' snapshots — treat as false. */
  steeringInjectOnly?: boolean;
}

/** One MCP server mount, in `--mcp-config`'s stdio shape. */
export interface SessionMcpServer {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/**
 * A bundle of launch configuration a session carries — its IDENTITY, expanded
 * into `claude` CLI args at every spawn (fresh start AND cold `--resume`).
 *
 * Why a bundle rather than N loose params: the CLI flags below are only honored
 * at spawn time, so a session whose CLI was reaped (idle timeout, host reboot)
 * must have them re-applied from the persisted record or it silently comes back
 * as a plain session. Keeping them in one object means one field to persist and
 * one place to re-resolve (see resolveResumeArgs in claude-code-session.ts).
 *
 * Flag mapping (verified against CLI 2.1.220):
 *   systemPrompt + mode 'replace' → `--system-prompt`        (FULL replacement)
 *   systemPrompt + mode 'append'  → `--append-system-prompt` (default)
 *   mcpServers                    → `--mcp-config` (inline JSON)
 *   allowedTools                  → `--allowedTools` (comma-joined)
 *   tools                         → `--tools` (comma-joined)
 */
/**
 * A stub of one session prompt text (session-prompts.ts): its UTF-8 size and hash, and for a persona
 * whether it is blank. `sha256` is absent on a stub the cache scan made of an older row (SQLite
 * cannot hash): a reader that needs to compare texts reads the record whole.
 */
/** SessionRecord.appliedPromptLayers: a prompt's layer boundaries, nothing of its text. */
export interface SessionPromptLayers {
  /** The hash of the prompt the spans index (sessions/instruction-diff.ts hash). */
  promptHash: string;
  /** A layer id (prompt-layers.ts PROMPT_LAYERS, or 'caller'), and its [start, end) in characters.
   *  Empty when the writer kept none (a restart that rebuilt the prompt): the reader matches words. */
  spans: Array<{ layer: string; start: number; end: number }>;
  /** Which start stored the prompt: its first launch, or a restart that rebuilt it (a restart that
   *  replays the stored prompt writes nothing). Absent on a record from before Walnut kept it. */
  by?: 'launch' | 'restart';
  /** When that start stored it (ISO). */
  at?: string;
}

export interface SessionPromptRef {
  sha256?: string;
  bytes: number;
  blank?: boolean;
  /**
   * Written beside its text in the payload (release A). Found without its text, the text was
   * removed by a build that does not know stubs: the prompt is cleared, the table's copy is stale.
   */
  inline?: true;
}

export interface SessionProfile {
  areaId?: string;
  areaRole?: 'router' | 'work';
  areaPolicyVersion?: number;
  systemPrompt?: string;
  /**
   * The persona's stub (session-prompts.ts): present on a record read without its prompt texts (the
   * session store cache, a writer's own read), where `systemPrompt` is absent. A full read
   * (getSessionByClaudeId) carries `systemPrompt` instead and never this.
   */
  systemPromptRef?: SessionPromptRef;
  /** How `systemPrompt` is applied. Undefined = 'append' (the safe default). */
  systemPromptMode?: 'replace' | 'append';
  mcpServers?: Record<string, SessionMcpServer>;
  allowedTools?: string[];
  /** The built-in tools the session can SEE at all (`--tools`). Undefined = the
   *  CLI's full set. Unlike `allowedTools` (pre-approval), a tool left out of this
   *  list does not exist for the model, so no mode or auto-allow can reach it. */
  tools?: string[];
  /** Load none of the user's or the project's Claude Code settings (`--setting-sources ''`,
   *  `--strict-mcp-config`) and no Walnut session prompt: what the profile grants is all the
   *  session gets. Their env, model aliases and fallback models still apply. Local sessions only (an app's
   *  ai.run agent lane, src/core/ai/ai-agent.ts). */
  slim?: boolean;
}

/**
 * One turn's speed readout, measured on Walnut's own clock from the CLI's
 * partial-message stream (`--include-partial-messages`). Shown as the readout
 * row above a session's composer; the final copy of the last turn is kept on
 * the record so a reloaded page still shows it.
 *
 * Every duration is Walnut-side: `ttftMs` runs from the turn-start edge (the
 * FIFO write of the user's message) to the first visible content delta, and
 * `generationMs` sums, per API message, message_start → message_stop, so time
 * the CLI spends running tools between messages is NOT generation time while
 * thinking the model does before its first visible delta IS (those tokens are
 * in `outputTokens`; see turn-speed.ts). Token counts
 * are the CLI's own usage numbers, never a character heuristic: `outputTokens`
 * is the sum of `message_delta.usage.output_tokens` over finished messages
 * (equal to `result.usage.output_tokens` when the whole turn was observed).
 */
export interface SessionTurnSpeed {
  /** Epoch ms of the turn-start edge; absent when the turn began before this
   *  server saw the stream (attach after a restart). */
  startedAt?: number;
  /** Turn start → first content delta, ms. null until seen / never seen. */
  ttftMs: number | null;
  /** Summed generation windows of finished messages, ms. */
  generationMs: number;
  /** CLI-reported output tokens of finished messages. */
  outputTokens: number;
  /** API messages finished so far. */
  messages: number;
  /** Model of the turn's latest main-lane message: the one it runs on now. */
  model?: string;
  /** The turn's main-lane models in the order it ran on them, one entry per run
   *  of calls on one model (a switch and back reads A, B, A), so the last entry
   *  is `model`. Present only when the turn switched (a model switch mid-turn
   *  applies from the next call). Absent on a one-model turn and from older servers. */
  models?: string[];
  /** A message is streaming right now. */
  inFlight: boolean;
  /** Text/thinking characters streamed in the open message, for the client's
   *  interim "~" estimate; 0 when nothing is in flight. */
  inFlightChars: number;
  /** ms since the open message's message_start at snapshot time. */
  inFlightMs: number;
  /** ms since the open message's first visible delta (0 before it). The
   *  client's interim rate is inFlightChars over THIS window: characters seen
   *  say nothing about tokens decoded before the first one appeared. */
  inFlightVisibleMs: number;
  /** Characters ÷ 4 for messages that closed WITHOUT a CLI count (a Stop
   *  mid-stream ends the message before its message_delta arrives). Only ever
   *  shown with a "~"; absent when every message was counted. */
  estimatedTokens?: number;
  /** Per-turn cost in USD. Final: the CLI's own increment. Live: computed from the
   *  finished messages' usage with the pricing table (`costEstimated`). */
  costUsd?: number;
  costEstimated?: boolean;
  /** Turn wall time per the CLI's result (final only). */
  durationMs?: number;
  /** What the token counts cover. Absent = the whole turn. 'last-call': the
   *  engine reports only its LAST model call's usage (Codex over ACP), so on a
   *  turn with several calls the tokens, tok/s and cost describe that call alone. */
  tokenScope?: 'last-call';
  /** The counted call's input side, when the engine reports it (ACP usage). */
  inputTokens?: number;
  cachedInputTokens?: number;
  /** Reasoning tokens inside the output count, when the engine reports them. */
  reasoningTokens?: number;
  /** Whole-turn output tokens per the CLI's result (final only). */
  turnOutputTokens?: number;
  final: boolean;
  interrupted?: boolean;
  /** Walnut did not observe every message of the turn (attached mid-turn or
   *  replayed stream), so tok/s covers only what it saw. */
  partial?: boolean;
  /** Model calls whose answer arrived whole (the backend streamed nothing while
   *  decoding), so their time runs from the request (sessions/turn-speed.ts arrivedWhole). */
  wholeCalls?: number;
  /** Epoch ms when the final snapshot was taken. */
  endedAt?: number;
  /** The subagents (Claude Code's Agent tool) that worked in this turn, one
   *  entry per Agent call, in start order. See SessionTurnSpeedLane for what
   *  can and cannot be measured for one. Absent when the turn ran none. */
  lanes?: SessionTurnSpeedLane[];
}

/**
 * One model's speed totals over a session's turns (SessionRecord.speedTotals): the sums of the
 * counted turns' `outputTokens` and `generationMs`, so tokens ÷ time is the token-weighted
 * average tok/s. Only turns the readout gives a rate count (tokens > 0, a window of 500 ms or
 * more). A 'last-call' turn (Codex over ACP) adds its counted call, which keeps the ratio honest.
 */
export interface SessionSpeedTotal {
  outputTokens: number;
  generationMs: number;
  turns: number;
  /** Epoch ms the last counted turn on this model ended. The newest across models is the
   *  watermark: only a turn that ended after it counts (sessions/speed-totals.ts), and the oldest
   *  model goes first past the cap. */
  lastAt?: number;
  /** The counting rule these sums were made by (sessions/speed-totals.ts SPEED_TOTALS_RULE).
   *  Sums from an older rule are restarted at the next counted turn. */
  rule?: number;
}

/**
 * One subagent's part of a turn. The CLI streams no partial events for a
 * subagent: its lane (`parent_tool_use_id`) carries whole `assistant` messages
 * as they finish and the `user` tool results it is given, so what Walnut can
 * clock is each model call from the moment its input was complete (the lane's
 * previous tool result, or the Agent call itself) to the moment its message
 * arrived. That window includes the model's thinking, like the main lane's
 * message_start → message_stop, and excludes the subagent's own tool runs.
 * The CLI reports no output count for an agent: the lane's lines carry the
 * API's opening placeholder (an 8,000-character message reads "7 tokens"), and
 * the Agent result's `usage` is its last call's, placeholder included (a real
 * agent read "3 tokens" there, 2026-11-01). So an agent's tokens are always a
 * character estimate ("~"): its lane messages plus its final answer, which
 * arrives only as the Agent call's result, never as a lane line.
 */
export interface SessionTurnSpeedLane {
  /** The Agent tool_use id (the lane key in the stream). */
  id: string;
  /** The model that answered in this lane, from its first message. */
  model?: string;
  /** The Agent's subagent_type (or description) for a row before its first message. */
  label?: string;
  /** Epoch ms when the Agent call started (its tool_use, or task_started). */
  startedAt: number;
  /** Agent start → its first message, ms. null until seen. */
  firstReplyMs: number | null;
  /** Summed model-call windows of finished messages, ms. */
  generationMs: number;
  /** Messages the lane produced, its final answer (the Agent result) included. */
  messages: number;
  /** Characters ÷ 4 of the lane's messages (text, thinking, tool input) and
   *  of its final answer. The only token figure an agent has (see above). */
  estimatedTokens: number;
  /** A model call is in flight: its input was complete at `callStartedAt`. */
  callStartedAt?: number;
  status: 'running' | 'done' | 'failed' | 'stopped';
  /** Epoch ms when the agent ended (its result or terminal notification). */
  endedAt?: number;
  /** The CLI's own wall time for the agent, when its result reported one. */
  durationMs?: number;
}

/** One of Task.engine_picks: what a person asked for while another switch ran. */
export interface WaitingEnginePick {
  id: string;
  at: string;
  to: Pick<EngineSwitchState['to'], 'engine' | 'model' | 'effort' | 'permission_mode'>;
  source: string;
  when?: 'now' | 'turn_end';
  carry?: 'whole' | 'summary';
  brief?: true;
  message?: string;
  display_text?: string;
  dictation?: { ids: string[]; text?: string };
  file_words?: true;
  /** It is no pick any more: its words are on their way to this session, under its id, once (a boot sends them again). */
  send_to?: string;
}

/** Task.engine_switch: one switch of the task's engine, as the user (or an agent) asked for it. */
export interface EngineSwitchState {
  id: string;
  state: 'pending' | 'switching' | 'done' | 'failed';
  /** When it was asked for. */
  at: string;
  from_session_id: string;
  from_engine?: SessionEngine;
  /** `cwd`: the folder the new session runs in when the asker named one (a transfer to another
   *  directory); unset = the old session's folder, or where a move set the work up. */
  to: { engine: SessionEngine; model?: string; effort?: SessionEffort; permission_mode?: SessionMode; host?: string; cwd?: string };
  /** The new session starts from a handoff brief Walnut writes instead of the carried conversation (a transfer's "Start from a brief"). */
  brief?: true;
  /** `whole`: all of the conversation or no move. `summary`: nobody picked, so its session writes a summary first and the
   *  conversation goes whole when none could be written. Unset: a summary only when it does not fit (engine-switch-loss.ts). */
  carry?: 'whole' | 'summary';
  /** The try before could not continue the transcript itself after all (engine-switch-loss.ts fellThrough): this one is planned as text. */
  as_text?: true;
  /** What a switch that has begun does now, while it can still be called off: it reads the conversation and checks the
   *  engine (`reading`, on a `pending` one too when it waits for nothing), or the old session (or Walnut) writes the summary
   *  the new one starts from. Unset while `switching`: the new session is being started. */
  step?: 'reading' | 'writing_summary';
  /** What of the conversation went along (done): all of it, a summary and who wrote it, or (off a lost host only) its newest part. */
  carried?: { as: 'whole' | 'summary' | 'part'; by?: 'session' | 'walnut' };
  /** The message the new session starts with (the text the CLI receives), kept only while pending. */
  message?: string;
  /** The words the user typed, for the composer's pending row. */
  display_text?: string;
  /** The waiting picks (Task.engine_picks) whose words `message` holds: they leave that list as this state is written. */
  picks?: string[];
  /** `message` is the asker's own words, not Walnut's handoff for a move: an end without a new session says they
   *  reached nobody (sessions/switch-asker.ts). Unset on a move an older Walnut recorded. */
  typed?: true;
  /** Pending in a team's line: the move runs once those before it are over (engine-switch.ts runLine). An older
   *  Walnut that finds it at boot runs it as any pending one. */
  in_line?: true;
  /** His words start the new session: they are filed on the task's Threads with that session's id once
   *  it is known (sessions/engine-switch-words.ts). An older Walnut ignores it. */
  file_words?: true;
  /** The recordings dictated into those words and the composer's text (stt/dictation-ids.ts), kept with
   *  `message`: its delivery names them, so Voice Accuracy pairs them exactly. */
  dictation?: { ids: string[]; text?: string };
  /** A remote task moving to an engine only this Mac runs: the user confirmed the move. */
  confirm_move?: boolean;
  /** A move to another host (task_move): `to.host` is where the new session runs, and the
   *  task's own work goes with it (transfer/task-work.ts). Unset = a switch on the same host. */
  move?: boolean;
  /** The host and folder the move left (kept for the outcome and the session list). */
  from_host?: string;
  from_cwd?: string;
  /** A move from a host that could not be reached (sessions/host-lost.ts): the old session was
   *  stopped here, nothing of its work was copied, and the conversation came from Walnut's own
   *  copy of it. `error`: what the connect answered. */
  from_host_lost?: { at: string; error: string };
  /** What the move carried, one plain line per piece (describeMovedWork). */
  moved?: string[];
  /** The task's files as records: what the move carried and what stayed, with why (transfer/move-files.ts). */
  files?: import('./sessions/task-record-types.js').MoveFiles;
  /** The folders on the new host the work returned into, the copies it had left there (a move back). */
  returned_into?: string[];
  /** The move carries Claude Code's own records of the session's folder too (transfer/engine-records.ts):
   *  asked for by the move (an org node following a new leader), or the `move_carries_engine_data` experiment. */
  carry_records?: boolean;
  /** The move continues the same conversation or does not happen (EngineSwitchRequest sameConversation). An older Walnut
   *  ignores it: its move goes as text where it cannot continue it. */
  same_conversation?: true;
  /** The old session's queued messages go with it instead of holding it for their turn (EngineSwitchRequest
   *  queueRides: a resume held for a Mac). An older Walnut ignores it and waits for their turn, as for any switch. */
  queue_rides?: true;
  /** The asker goes ahead although the target reads signed out or out of disk (transfer/move-check.ts): kept for
   *  the look right before the old session stops. An older Walnut has no such look and ignores it. */
  override_readiness?: true;
  /** A move that leaves these folders of the task directory on the old host (paths relative to it). */
  leave?: string[];
  /** The run is starting the new session, or waits for its host's word on it: since when. A server that died then finds
   *  it at boot and takes the start as unconfirmed (engine-switch-watch.ts); a stop that is told writes `interrupted`. */
  starting_since?: string;
  /** A failed move that carried the records: its refusal's code (agents-follow.ts reads whether a try may pass). */
  error_code?: string;
  /** A failed run that had stopped the old session first (a move retires it before it prepares) and then put it back
   *  as the task's session; absent: the old session was never touched (refused before its stop). */
  old_stopped?: boolean;
  /** What of those records it carried, and what it did not (done). */
  records?: import('./transfer/carry-types.js').EngineRecordsCarry;
  /** The user's words asking for it, when an agent passed them on (task_move user_request). */
  user_words?: string;
  /** The session that took over (done). */
  session_id?: string;
  /** The session that took over is the task's earlier session on that engine, resumed
   *  with only the turns it missed (its history was still a prefix of the task's). */
  resumed?: boolean;
  carried_turns?: number;
  trimmed_turns?: number;
  transcript_path?: string;
  error?: string;
  /** Who asked: 'human', 'task:<id>', 'caller:<id>' or 'automation:<source>'. */
  by?: string;
  /** The asking task's title when an agent asked ("Walnut VP"), for the session's line. */
  by_name?: string;
  /** Why it was asked for, in a few words ("to run browser tests"), when the asker said. */
  reason?: string;
  /** It ran over background work the old session's finished turn left running (engine-switch-watch.ts). */
  background_cut?: boolean;
  /** What the old session had running right before it was stopped (sessions/left-running.ts), kept until the new
   *  session is told, so a restart half way loses none of it. */
  left_running?: LeftRunning;
  /** What of it a done move stopped or left behind, one by one (`moved` says the same in a line each). */
  running?: RunningItem[];
  /** Its running turn was stopped for it: the new session goes on from there. */
  turn_cut?: true;
  /** The old session waited for a person's answer (a question, a permission prompt) when it was stopped. */
  asked_person?: true;
  /** Queue rows taken off the old session while switching (a restart mid-switch puts them back). */
  held_rows?: unknown[];
  /** While switching back by resuming an earlier session: that session and its first
   *  message, so a restart before the message was queued still sends it. */
  resume_session_id?: string;
  resume_message?: string;
  /** What the new session, started idle for a person's Stop, was to start with, until it is queued there (person-stop.ts). */
  start_message?: string;
  /** This server's stop (a deploy, a restart) cut the switch short: it stays `switching` and the
   *  next boot runs it again (sessions/engine-switch-restart.ts); `error` says so in plain words. */
  interrupted?: EngineSwitchInterrupted;
}

/** EngineSwitchState.left_running: the background work the runner knew of, by the tool call that started it. */
export interface LeftRunning {
  at: string;
  tasks: Array<{ tool_use_id?: string; type?: string; description?: string; command?: string; started_at?: number }>;
}

/** One thing a move stops, takes on or leaves behind, for the move's preview and its outcome (sessions/left-running.ts). */
export interface RunningItem {
  kind: 'turn' | 'command' | 'subagent' | 'timer' | 'watch';
  name: string;
  /** The command as it was run (cut). */
  command?: string;
  /** A watch: its trigger's id. */
  id?: string;
  /** `goes_on`: the new session carries on with it. `stops`: it ends, and the new session is asked to start it again.
   *  `stays`: it goes on where it is until the new session moves it. */
  after: 'goes_on' | 'stops' | 'stays';
  /** One line to show as it is. */
  words: string;
}

/** EngineSwitchState.interrupted: what a run this server's stop cut short had reached. */
export interface EngineSwitchInterrupted {
  at: string;
  /** The stop in words ("a deploy", "an update"), or empty when its reason was not known. */
  by: string;
  cause: string;
  /** Pieces of the task's work the cut run set up on the target; the next run keeps each one
   *  only while this run's pack of it is the same, else sets the new pack up in it. */
  applied?: import('./transfer/carry-types.js').MovedPiece[];
  /** Pieces whose set-up was under way when the stop came: done or not is unknown. */
  in_doubt?: Array<{ kind: string; source: string; dest: string }>;
  /** A new session whose start never confirmed: it is stopped through its owner before the next
   *  run (its id when known; else every session of the task started since `since`). */
  unconfirmed_start?: { session_id?: string; since: string };
  /** The wait for that start's stop ran out (engine-switch-records.ts): why. The move does not run again; the old
   *  session is the task's, and the host still owes the stop. */
  start_owed?: string;
}

/** SessionRecord.contextRecovery: where Walnut's recovery from a full context stands. */
export interface ContextRecoveryState {
  /** compacting: the /compact is on its way or running; done: compacted and resent; failed: needs a person. */
  state: 'compacting' | 'done' | 'failed';
  /** When the state was set. */
  at: string;
  /** When the first message got "Prompt is too long" in this episode. */
  failedSince?: string;
  /** Every compaction Walnut started for it in the last hour (ISO times): a cap stops a loop. */
  attempts: string[];
  /** Messages resent after the compaction (state done). */
  resent?: number;
  /** Why it failed, in words the banner shows (state failed). */
  reason?: string;
  /**
   * The messages that got "Prompt is too long", kept while the recovery is not done (compacting,
   * failed): a restart forgets them in memory, and they are what the resend hands the session
   * (2026-11-06: a restart mid-compaction left a session owing two requests for six hours).
   */
  owed?: Array<{ id: string; text: string; at: string; sentBy?: 'person' | 'agent'; source?: string }>;
}

/** SessionRecord.safeguardSwitch: refused turns in a row, and the models Walnut moved the session to (sessions/safeguard-switch.ts). */
export interface SafeguardSwitchState {
  /** Turns the model's safeguards refused in a row since the last clean turn. */
  streak: number;
  /** When the first of them ended. */
  since?: string;
  /** The flag the last refusal named (`reasoning_extraction`). */
  category?: string;
  /** Model families this session ran on since it last worked (the first one included): never picked again. */
  tried?: string[];
  /** Each switch Walnut made (the last 10). */
  switches?: Array<{ at: string; from: string; to: string; toId: string; category?: string; resent: number }>;
  /** Every family on the menu refused too: Walnut stopped switching, the error is the user's. */
  gaveUpAt?: string;
  /** The words the refused turns got, until a clean turn (kept for a restart mid-switch). */
  owed?: Array<{ text: string; at: string; sentBy?: 'person' | 'agent' }>;
  /** A switch is under way since then: a restart runs it again. */
  switchingAt?: string;
  /** A restart ran this streak's switch once (it was left unswitched by an older server): never again. */
  rerunAt?: string;
  /** Families that refused this session lately (safeguard-switch.ts REFUSED_MEMORY_MS), kept across clean turns. */
  refused?: Array<{ family: string; at: string }>;
}

/**
 * The session runs on a model for one turn only (src/core/sessions/model-restore.ts): Walnut's
 * safeguard switch moved it, or an agent (its lead) switched it. After the next turn that ends
 * clean, Walnut puts it back on `from`. A person's own pick clears it.
 */
export interface TemporaryModel {
  /** The session's cliModel before the first temporary switch; null: the engine's default. */
  from: string | null;
  /** The model it was switched to. */
  to: string;
  by: 'safeguard-switch' | 'agent';
  /** When it was switched: only a turn that took a message after this is the temporary turn. */
  at: string;
}

/** Tools Auto mode refused in a turn. `unchecked`: those of them refused because auto mode's
 *  safety check could not run for them (Claude Code 2.1.339+), so they were not judged unsafe, with
 *  Claude Code's reason: 'no_check_in_session' (the check does not run in this session, e.g. behind
 *  a gateway that does not pass it through), 'no_verdict' (no verdict, as in an outage); new
 *  reasons may come. Walnut names two causes itself (auto-mode-check.ts): 'cli_too_old' (with that
 *  Claude Code's `version`) and 'other_model'. No tools: the whole request was refused. */
export interface AutoPermissionDenial {
  tools: string[];
  at: string;
  unchecked?: { tools: string[]; reason: string; version?: string };
}

/** One switch back to a session the task used before (SessionRecord.resumedBySwitch). */
export interface SwitchResume {
  fromSessionId: string; fromEngine?: SessionEngine; at: string;
  /** How many turns it was given that it had missed. */
  carriedTurns: number;
  /** As engineSwitch.fromTurns. */
  fromTurns?: number;
}

export interface SessionRecord {
  claudeSessionId: string;
  taskId: string;
  /** The task this session belonged to before one-session-per-task detached it
   *  (its task kept a newer session). History only: the session is not linked. */
  legacyTaskId?: string;
  project: string;
  process_status: ProcessStatus;
  mode: SessionMode;
  /** A person or an agent named `mode` (a start that named one, a mode change).
   *  ACP sessions read it: before 2026-11-05 an ACP start that named no mode
   *  recorded 'default', so an unmarked 'default' there is no choice
   *  (src/core/sessions/acp-recorded-mode.ts). */
  modeChosen?: boolean;
  /** True: `mode` is what an import of a session started outside Walnut wrote, nobody's choice, so
   *  a resume names no mode and the CLI reads the engine's settings. False once a mode is picked
   *  (src/core/sessions/imported-mode.ts). */
  modeFromImport?: boolean;
  /** True: a launch that named no mode settled `mode` (the host's settings, else Walnut's fallback),
   *  so nobody chose it and a resume decides again (src/core/sessions/imported-mode.ts). */
  modeFromLaunch?: boolean;
  /** Latest Auto turn that refused tools. Null clears it after a successful turn. */
  autoPermissionDenial?: AutoPermissionDenial | null;
  provider?: SessionProvider;
  /** Which coding-agent CLI backs this session. Only set when provider='cli'. Undefined = 'claude' (default). */
  engine?: SessionEngine;
  /** ACP sessions only: immutable runtime id keying the daemon worker + journal
   *  (claudeSessionId holds the provider's ACP session id, which is what
   *  session/load needs — both are required to re-attach after a restart). */
  acpRuntimeId?: string;
  /** ACP journal location on the execution host. Persisted because test/demo
   *  daemons may use an isolated streams directory instead of the default. */
  acpJournalPath?: string;
  /** Capability snapshot from the adapter's initialize response. */
  acpCapabilities?: AcpSessionCapabilities;
  /** A Walnut status question in this ACP thread ended before its answer (a stop, a timeout, a user
   *  prompt): the thread may hold it unanswered, so the next user prompt says so (acp-session.ts). */
  acpControlCut?: boolean;
  /** ACP engines with no instructions channel: the compaction (`lastCompactUuid`) after which a message carried the session context again. */
  acpContextAfterCompact?: string;
  /** ACP sessions only: current base model selected through session/set_config_option. */
  acpModel?: string;
  /** Provider-advertised display name for `acpModel`. Absent on records written
   *  before this field existed, and on any model the adapter advertised no real
   *  name for — readers fall back to prettifying the id. */
  acpModelName?: string;
  /** ACP sessions only: last values successfully applied through session/set_config_option. */
  acpConfig?: Record<string, string>;
  /** ACP sessions only: the adapter `mode` preset the start put it in (also written to
   *  acpConfig.mode). An acpConfig.mode other than this one was picked in the session. */
  acpStartMode?: string;
  /** Idempotency key of the most recently committed ACP prompt acceptance. */
  lastAcceptedAcpCommandId?: string;
  /** Session type — determines lifecycle and cleanup behavior. Undefined = 'interactive'. */
  type?: SessionType;
  activity?: string;
  last_status_change?: string;
  startedAt: string;
  lastActiveAt: string;
  messageCount: number;
  cwd?: string;
  host?: string;
  /** Full hostname resolved from config.hosts (for display tooltips). Not persisted. */
  hostname?: string;
  /** The host's label from config.hosts, for every sentence about the host
   *  (a companion has no config to read it from). Not persisted. */
  host_label?: string;
  title?: string;
  description?: string;
  pid?: number;
  outputFile?: string;
  planFile?: string;
  planCompleted?: boolean;
  fromPlanSessionId?: string;
  /** Source session ID when this session was forked from another session. */
  forkedFromSessionId?: string;
  /** Set on a session an engine switch started (sessions/engine-switch.ts): the session it took over from. */
  engineSwitch?: {
    fromSessionId: string; fromEngine?: SessionEngine; fromModel?: string; at: string;
    carriedTurns: number; trimmedTurns: number; compacted?: boolean; transcriptPath?: string;
    /** How the conversation came: the old transcript itself continued, its text in the first message, or a brief of it (absent: before this was kept). */
    carriedAs?: 'transcript' | 'text' | 'brief';
    /** With `brief`: no summary could be written, so only the newest part went along. */
    newestOnly?: true;
    /** The turns the session it took over from had of its own in that stretch (engine-switch-resume.ts ownTurns); absent when not known. */
    fromTurns?: number;
    /** The text it started from was not all of the old session's context (cut to fit, or its start could not be read). */
    partial?: true;
    /** Set when the switch moved the task to another host (task_move): where it ran before. */
    fromHost?: string; fromCwd?: string;
    /** A move: the task directory's repositories as they left `fromHost`, so a move back returns
     *  each into its copy there while it is unchanged (transfer/task-work.ts). */
    leftCopies?: Array<{ path: string; head: string; print?: string; to?: string; stayed?: string[] }>;
    /** Its row was given what a person left on the old one (pins, notes, reply style: sessions/takeover-settings.ts). */
    marks?: true;
  };
  /** Set on the session an engine switch replaced: the session that took over. */
  supersededBy?: string;
  /** Set when an engine switch replaced this session: a fingerprint of the context it held
   *  then. A later switch back resumes it only while that context is unchanged
   *  (sessions/engine-switch-resume.ts). */
  leftContext?: { fingerprint: string; messages: number; at: string };
  /** The messages a switch or a move took from this session unanswered, by every id a row of them can carry: the chat
   *  shows them in the session they went on to, and not here too (lib/went-on-rows.ts). */
  wentOn?: string[];
  /** Set when a switch back to this session's engine resumed it (the latest such resume):
   *  the session it took over from, and how many turns it was given that it had missed. */
  resumedBySwitch?: SwitchResume & {
    /** As engineSwitch.marks. */ marks?: true;
    /** The resumes before this one, oldest first: the chat shows each stretch on another engine where it happened. */
    earlier?: SwitchResume[];
  };
  /** Started with no message (an org router, an idle engine switch): its CLI writes no transcript
   *  until the first message reaches it, so a missing transcript reads as no conversation yet,
   *  never "History unavailable" (src/core/sessions/history-not-written.ts). */
  startedIdle?: boolean;
  /**
   * Set only on a session born from a REWIND: the parent message uuid its spawn
   * resumed at (`--resume-session-at`). Two consumers depend on it:
   *  - the history route, which truncates the prepended ANCESTOR transcript here
   *    (without the cut, the messages the human just rewound away come straight
   *    back from the parent's JSONL and the rewind looks like it did nothing);
   *    it finds the place by `rewoundAtRowId`;
   *  - the UI, which labels the boundary as a rewind rather than a plain fork.
   */
  rewoundAtMessageUuid?: string;
  /**
   * With `rewoundAtMessageUuid`: the id, among the parent's HISTORY ROWS, of the
   * last row this session keeps (`msgId`). The resume point names a line of the
   * transcript, and a row is not named by its line: an answer's row carries its
   * API message id, so a cut that looked for the line's uuid among the rows found
   * it only when the row before the message was one of the human's own. `none`
   * when it keeps none of them (it went back to before the first row). Absent
   * on a session rewound before this field (the uuid is looked for, as before).
   */
  rewoundAtRowId?: string;
  /**
   * IN-PLACE rewinds this session has committed, in commit order. The CLI keeps
   * both branches in ONE transcript (`--resume-session-at` without
   * `--fork-session` appends under the same session id), so the history parser
   * replays these cuts against the file at every read to hide the abandoned
   * region — the lines after `uuid` up to and including `lastUuidAtCommit`.
   * See transcript-chain.ts computeRewindDeadSet. Sessions without this field
   * are served unfiltered, always.
   */
  inPlaceRewinds?: InPlaceRewindCut[];
  /**
   * Set between an in-place rewind's commit and the FIRST completed turn after
   * it: the rewind point uuid that every cold `--resume` spawn must re-send as
   * `--resume-session-at`. Without it, a CLI death in that window (idle reap,
   * crash before the human's next message) would make the next plain --resume
   * pick up the ABANDONED branch tip — the model would see the turns the human
   * rewound away while the UI shows them gone. Pure spawn plumbing: display
   * filtering rides `inPlaceRewinds`, never this flag. Cleared on the first
   * turn result (once new-branch lines exist, a plain resume lands correctly,
   * and re-sending the flag would cut those new turns off).
   */
  pendingResumeSessionAt?: string;
  /**
   * The `--append-system-prompt` text this session's CLI sends (walnut gateway + task context, as
   * finally assembled in handleStart): its first spawn's, and after that the one its conversation
   * recorded, which a later launch changes only from the next compaction on
   * (sessions/cli-prompt-record.ts). A
   * side-thread fork re-sends this VERBATIM instead of building fresh context:
   * the system prompt is the first block of the API prefix, so one changed byte
   * there costs the entire parent prompt-cache (measured live 2026-09-01:
   * cache_read collapsed to the 15K shared base, 217K re-written).
   */
  appliedAppendSystemPrompt?: string;
  /**
   * Where each layer of `appliedAppendSystemPrompt` begins and ends (sessions/prompt-layers.ts), as
   * the spawn built it, and the hash of the prompt they belong to: a writer that replaces the prompt
   * without them (a refresh, a fork) leaves a hash that no longer matches, and the reader then names
   * only the parts it finds word for word. Absent on a session spawned before Walnut recorded it.
   */
  appliedPromptLayers?: SessionPromptLayers;
  /**
   * The hooks version (providers/session-settings-hooks.ts sessionHooksVersion) this session's last
   * spawn ran with; absent for a spawn before Walnut recorded it. Another than the build's: its next
   * compaction respawns it (sessions/prompt-refresh-respawn.ts).
   */
  appliedHooksVersion?: string;
  /** The spawn prompt's stub, on a record read without its texts (see SessionProfile.systemPromptRef). */
  appliedAppendSystemPromptRef?: SessionPromptRef;
  /**
   * The place (project, folder, leader) Walnut last told this session in a
   * place notice, and the hash of the prompt it ran on then
   * (src/core/sessions/place-notice.ts). A different prompt makes it void.
   */
  placeNoted?: SessionPlaceNoted;
  /**
   * The changed default-instruction lines this session was told (hashes), against
   * which prompt and compaction (src/core/sessions/instruction-notice.ts). Named for
   * the task routing rules, the first change it carried; a record from then has no
   * `lines` and is told again once.
   */
  taskRoutingNoted?: SessionInstructionsNoted;
  /** The leader's own copies of the told records above and of outputModeHookAt, on a host's row (sessions/told-copies.ts). */
  taskRoutingNotedByLeader?: SessionInstructionsNoted;
  placeNotedByLeader?: SessionPlaceNoted;
  outputModeHookAtByLeader?: string;
  workspaceToldByLeader?: string;
  /** The leader's own marks of what it told a host's session inside host fields (told-copies.ts LEADER_NESTED_TOLD):
   *  the `at` of the restart loss (restart-notice.ts), the reason and folder of a failed own-folder move (folder-gone.ts). */
  restartToldByLeader?: string;
  ownFolderMoveToldByLeader?: string;
  /**
   * The uuid of the last compaction boundary Walnut saw in this session's
   * stream. A place note given before it may be gone from the context, so it
   * no longer counts as told (place-notice.ts).
   */
  lastCompactUuid?: string;
  /** When Walnut read that boundary. */
  lastCompactAt?: string;
  /** Messages the human pinned, in pin order. Drives the timeline's TOC. */
  pinnedMessages?: SessionPinnedMessage[];
  /** Conversation-thread links over this session's ONE linear transcript, in the
   *  order they were recorded. Pure navigation metadata: the client builds the
   *  tree, the server only validates and stores (see SessionThreadAnchor). */
  threadAnchors?: SessionThreadAnchor[];
  /** Quotes and comments left on passages of this transcript, in the order they
   *  were added (see SessionPassageComment). */
  passageComments?: SessionPassageComment[];
  /** Per-question metadata (status, title, takeaway, hidden), keyed by head
   *  msgId and merged by headId on write (see SessionThreadMeta). */
  threadMeta?: SessionThreadMeta[];
  /** Ask here questions sent into this session (newest last, at most 40): what the
   *  Stop hook names when a turn ends with one still answered outside its tag
   *  (core/sessions/ask-unanswered.ts). Optional; older records have none. */
  asksSent?: SessionAskSent[];
  /**
   * Git commit SHAs this session produced (extracted from `git commit` tool
   * results by the session indexer, in commit order). The structured half of
   * the commit→session→task chain — searchable and API-visible, so "which
   * task made commit X?" is a lookup, not transcript archaeology.
   */
  commitShas?: string[];
  /**
   * MCP mount health as the CLI itself reported it in the `init` event, keyed by
   * server name. `'blocked'` is Walnut's own verdict for a server we passed in
   * `--mcp-config` that init never mentioned — the CLI only warns on stderr, so
   * without this the mount fails silently and the UI has to guess (it used to
   * hardcode "blocked on some hosts"). Other values are the CLI's own status
   * strings: connected | failed | needs-auth | pending | disabled.
   */
  mcpMountStatus?: Record<string, string>;
  human_note?: string;
  /** Reply-style preference the human picked in the composer. Undefined = follow
   *  `config.session.output_mode` (and that unset = DEFAULT_SESSION_OUTPUT_MODE),
   *  which is why an untouched session tracks a config change LIVE. */
  output_mode?: SessionOutputMode;
  /** The last output mode we actually TOLD the CLI about. Server-authoritative
   *  edge state: the full instruction is only prefixed when this differs from the
   *  EFFECTIVE mode, so a reload or a second device can't double-inject it.
   *  Undefined = nothing said yet, which is NOT the same as 'markdown' being
   *  chosen: a default-rich session must still receive the instruction once.
   *  A compaction boundary clears it (sessions/place-notice.ts). */
  output_mode_injected?: SessionOutputMode;
  /** What this session's model was told by each message hint (src/core/hints/). */
  hintState?: SessionHintState;
  /** The triggers whose prompt this session's model was told, by trigger id (routines/trigger-fire-text.ts; at most 50). */
  triggerPromptsTold?: Record<string, TriggerPromptTold>;
  /** When the post-compaction hook last restated the rich instruction. A boundary
   *  read right after it keeps `output_mode_injected`, since the hook already told
   *  the model about that compaction. */
  outputModeHookAt?: string;
  /** Claude model used by this session (e.g. "claude-opus-4-6"). Display only. */
  model?: string;
  /** CLI model string passed to --model (e.g. "opus[1m]"). Preserves [1m] suffix for resume. */
  cliModel?: string;
  /** REQUESTED reasoning-effort level (low/medium/high/xhigh/max) — what the user/config
   *  asked for. Set live via apply_flag_settings control_request; persisted for cold
   *  --resume --effort fallback. NOTE: this is intent, not ground truth — the CLI can
   *  silently override it (env CLAUDE_CODE_EFFORT_LEVEL) or downgrade an unsupported
   *  level to 'high', and still ACK success. For what the model ACTUALLY uses, see
   *  `effectiveEffort` below. */
  effort?: SessionEffort;
  /** The model every Agent-tool subagent of this session runs on, forced through the session's `--settings` env
   *  (the engine split's `subagent_model`, core/agents/engine-split.ts). Kept for every cold respawn. */
  subagentModel?: string;
  /** TRUE runtime effort as reported by the CLI's get_settings (`applied.effort`),
   *  read back at session start, each turn-end, and after every effort change. This is
   *  the authoritative value the model actually uses — it already reflects env overrides
   *  and model downgrades. The badge shows this (falling back to `effort`, then the API
   *  default). Undefined until the first successful read-back (or on an old CLI that
   *  doesn't answer get_settings). May legitimately differ from `effort` (= override). */
  effectiveEffort?: SessionEffort;
  /** The model's ABSOLUTE max context window (the context% denominator).
   *  Persisted so a freshly-loaded page can turn the last assistant message's
   *  token count into a percentage WITHOUT guessing from the model string: a
   *  custom proxy model (e.g. one served through a local Bedrock proxy) carries
   *  no `[1m]` marker, so the string tells the UI nothing and the badge would
   *  otherwise sit blank until the session's next turn. */
  modelMaxWindow?: number;
  /** Where modelMaxWindow came from (`ContextWindowSource` in src/providers/context-window.ts).
   *  Only the CLI's own reading is restored as exact on attach; anything else, or none (written by
   *  an older Walnut, its 200K guess included), is a hint the floor can lift. */
  modelMaxWindowSource?: 'cli-model-usage' | 'host-model-cache' | 'cli-context-usage' | 'engine' | 'env-max-tokens' | 'model-string' | 'record' | 'floor';
  /** The model modelMaxWindow is the window of (the session may have switched since it was stored):
   *  a window stored for another model is never restored. */
  modelMaxWindowModel?: string;
  /** Where this session will auto-compact (min(model window,
   *  CLAUDE_CODE_AUTO_COMPACT_WINDOW)), when that is BELOW modelMaxWindow.
   *  Reported next to the percentage rather than folded into it — a compaction
   *  setting is not a property of the model. */
  autoCompactAt?: number;
  /** Tokens in context at the last model call, for an engine that reports it as a
   *  number rather than in transcript usage (an ACP `usage_update`'s `used`). With
   *  modelMaxWindow it gives a reloaded page its context percentage. */
  contextTokens?: number;
  /** The prompt cache facts of the session's last main-loop request, written at each turn end
   *  (src/core/sessions/prompt-cache.ts): context size, cache lifetime, when it expires. The idle
   *  compaction and the "+" menu's token count read it. */
  promptCache?: import('./sessions/prompt-cache.js').PromptCacheFacts;
  /** Walnut's last idle compaction of this session (src/core/sessions/idle-compaction.ts). Its turn
   *  is quiet, so `priorTurnEnd` keeps when the session's last real turn ended. */
  idleCompaction?: {
    /** When the /compact was sent. */
    sentAt: string;
    /** last_status_change before it: the end of the last turn that was the task's work. */
    priorTurnEnd?: string;
    /** Context tokens it compacted. */
    tokens?: number;
    /** When its quiet turn ended (its result came, or something else took the session first). */
    endedAt?: string;
    /** The queue row that carries the /compact (QueuedMessage.id): a restart finds it still waiting. */
    rowId?: string;
  };
  /** Walnut's recovery of a conversation that no longer fit its context window ("Prompt is too
   *  long", src/core/sessions/context-full-recovery.ts): it compacts the session, then resends what
   *  got no answer. The error banner reads it. */
  contextRecovery?: ContextRecoveryState;
  /** Turns the model's safeguards refused in a row, and the models Walnut switched the session to
   *  (src/core/sessions/safeguard-switch.ts). */
  safeguardSwitch?: SafeguardSwitchState;
  /** A model that holds for one turn only; null or absent: the model is the session's own. */
  modelTemporary?: TemporaryModel | null;
  /** Where this session stops when Claude Code's auto-compact is off for it: the CLI refuses every
   *  request at this many context tokens (sessions/context-full.ts hardStopTokens). Absent while
   *  auto-compact is on or its state is unknown. The context percentage is measured against it. */
  contextStopsAt?: number;
  /** Why each recent idle compaction ran (the last 20), by its command line's uuid: its history row shows it. */
  idleCompactionLog?: Array<{
    lineUuid: string;
    sentAt: string;
    tokens: number;
    threshold: number;
    limitPercent: number;
    compactsAt: number;
    source: 'auto-compact' | 'model';
  }>;
  /** Walnut's last decision to move this session onto its current prompt after a compaction
   *  (src/core/sessions/prompt-refresh-respawn.ts): one per compaction boundary, so a decision is
   *  never tried twice on the same context. */
  promptRefresh?: {
    /** The compaction boundary it was decided after (`lastCompactUuid` then). */
    compactUuid: string;
    at: string;
    /** respawned: it was respawned (on the current prompt when one was built); current: its prompt
     *  lacked nothing; not-worth: a restatement below the threshold on a warm cache, left as text;
     *  not-rebuilt: behind, but the current prompt could not be built (over the spawn's cap, or not
     *  Walnut's), so it is restated at every compaction; failed: the respawn did not go through (the
     *  next boundary tries again). */
    outcome: 'respawned' | 'current' | 'not-worth' | 'not-rebuilt' | 'failed';
    /** Bytes of the default instructions the stored prompt lacked. */
    debtBytes: number;
    /** Context tokens the refresh writes again (0 when nothing read the context since the compaction). */
    rewriteTokens?: number;
    error?: string;
  };
  /** Archived — hidden from UI but data preserved. */
  archived?: boolean;
  /** Why this session was archived (e.g. "plan_executed", user-provided reason). */
  archive_reason?: string;
  /** Plan text stored on execution session (from the archived plan session). */
  planContent?: string;
  /** Session gist for search indexing. Backfilled for free from the task summary by
   *  turn-complete triage (the dedicated full-transcript LLM summarizer was removed). */
  summary?: string;
  /** ISO timestamp of last summary backfill. */
  summaryGeneratedAt?: string;
  /** ONE-LINE recap of the session's latest turn(s) — "what just happened here".
   *  Written by the turn-complete self-report (same pass as the note update, zero
   *  extra cost); shown as a small tip under the session in the UI so the user
   *  doesn't have to re-read a long transcript to re-orient. */
  recap?: string;
  /** ISO timestamp of the last recap update. */
  recapAt?: string;
  /** 1-2 sentences on the WHOLE session (what it is about, where it stands),
   *  the "overall" row of the same tip; written by the same self-report pass.
   *  Both tip fields follow config.agent.language; the task note does not. */
  overview?: string;
  /** ISO timestamp of the last overview update. */
  overviewAt?: string;
  /** Final speed readout of the most recent turn (see SessionTurnSpeed), so a
   *  reloaded page shows the last turn's numbers until the next turn streams.
   *  Written once per turn at its result. Spilled into `payload` (no column). */
  lastTurnSpeed?: SessionTurnSpeed;
  /** Running speed totals of the session's measured turns, per model id (the turn's `model`), so
   *  the readout can show a token-weighted average instead of one turn's swing. Folded in by
   *  session-tracker each time a later final `lastTurnSpeed` is written (sessions/speed-totals.ts),
   *  at most 8 models. Absent on records from before it and on sessions with no countable turn.
   *  Spilled into `payload` (no column). */
  speedTotals?: Record<string, SessionSpeedTotal>;
  /** ISO time the session's first model turn ran, written once by session-tracker from the first sign of
   *  a turn (its speed, prompt cache facts, an ACP turn's context); absent on records from before it.
   *  Spilled into `payload` (no column). */
  firstTurnAt?: string;
  /** Error message when process_status is 'error' — persisted for post-mortem display. */
  errorMessage?: string;
  /** STRUCTURED verdict on an 'error' status: is the cause infrastructure (host
   *  rebooted, daemon died, tunnel dropped) or the work itself (model refusal,
   *  auth failure, context overflow, user stop)?
   *
   *  Exists because recoverability used to be decided by matching the PROSE
   *  `errorMessage.includes('Connection lost')`. The C2 snapshot projection
   *  writes 'error' with no message at all, so every snapshot-projected error
   *  read as "a real user-visible error, don't auto-recover" and was skipped
   *  forever by both recovery paths (51 stuck sessions, 2026-08-22 incident
   *  inc-1787439819342). Classification belongs in a field, never in a string.
   *  Absent = unknown: recoverable enough to relabel, NOT enough to auto-resume. */
  errorKind?: SessionErrorKind;
  /** Auto-recover budget, persisted so a host in a reboot loop can't respawn a
   *  session forever (an in-memory counter resets with the server). */
  autoRecover?: SessionAutoRecoverState;
  /** Set when a restart (machine, server, host) killed this session's process. */
  restartLoss?: SessionRestartLoss;
  /** Its last turn could not reach the model endpoint: Walnut waits for it and continues (sessions/endpoint-wait.ts). No status write touches it. */
  endpointWait?: SessionEndpointWait;
  /** Walnut's continues of its current turn (sessions/turn-run.ts). No status write touches it. */
  turn?: SessionTurn;
  /** Its last turn hit the subscription's usage limit: Walnut continues it at the reset (sessions/usage-limit-wait.ts). No status write touches it. */
  usageLimit?: SessionUsageLimit;
  /** Walnut's continue after a usage limit reset ran (sessions/usage-limit-wait.ts); cleared by the next send. */
  usageLimitContinued?: SessionUsageLimitContinued;
  /** When a person (console, phone, CLI, a letter) last sent this session a message. */
  humanInputAt?: string;
  /** His last inputs, each with the queue row it went as: which decision each of them answers (sessions/person-inputs.ts). Absent on older records. */
  personInputs?: PersonInput[];
  /**
   * When this session's last two turns ended, as the server noted them at each turn's end
   * (sessions/turn-ends.ts): the start of a turn for the rule that a line yields to the session's own
   * op of that turn (org/reply-card-op.ts), after a restart too. Only a turn's end writes it, never a
   * report written mid-turn. Absent on a record written before 2026-12-02: the op stands.
   */
  turnEnds?: { last: string; prev?: string };
  /** Its latest ends that were read while background work was still open (sessions/turn-ends.ts OpenEnd): turns of their own for what a card line joins, after a restart too. Added 2026-12-28; a release from before keeps it unread. */
  openEnds?: Array<{ at: string; id?: string; since?: string }>;
  /**
   * When his newest message that this session's last ended turn read was
   * filed (org/reply-turn-read.ts), so after a restart the next turn starts at what that turn read,
   * never at when it ended. Written only by a turn's end with the switch in force, read only with it.
   * Additive: absent on older records (the start is unknown) and never read by an older release.
   */
  threadsReadAt?: string;
  /**
   * The Walnut MCP tools this session called, the last one first (sessions/loaded-tools.ts): the leader
   * notes them, and a host's own service that answers the compaction hook while the leader is away
   * reads them from its copy.
   */
  mcpToolsCalled?: string[];
  /** When a person last typed into this session's chat (console, phone, CLI; never a letter's answer):
   *  the user's presence in it (org/user-away.ts). */
  chatInputAt?: string;
  /** The last time the host refused to start this session because another process
   *  had it open (a terminal's `claude -r`, most often the user's; or another Walnut). */
  heldElsewhere?: { at: string; host: string; pid?: number; holder: 'terminal' | 'walnut' | 'leftover' };
  /** The session's working folder was gone when Walnut last tried to start or resume it
   *  (sessions/folder-gone.ts). `history`: whether its conversation history is still on the
   *  host ('found' = it can continue in a new folder with its history, 'missing' = only a new
   *  conversation can carry the work on). `newCwd`: the task's own directory it would move to. */
  cwdGone?: { cwd: string; at: string; history: 'found' | 'missing' | 'unknown'; newCwd?: string };
  /** The removal of its task's workspace this session was told about (workspaces/remake.ts): the removed one's created_at. */
  workspaceTold?: string;
  /** Walnut moved this session to another folder: out of one that was gone (sessions/folder-gone.ts),
   *  or, `why: 'own-folder'`, a VP's or lead's out of a repository into its own task directory
   *  (sessions/org-own-folder.ts). `told` once a message into the session has carried the notice. */
  folderMoved?: { from: string; to: string; at: string; by: string; told?: boolean; why?: 'gone' | 'own-folder' | 'leader-switch' | 'task-dir' | 'workspace'; detail?: string; fromMachine?: string; toMachine?: string };
  /** A leader switch's plan for this session, whose folder is in the leader's data home
   *  (core/leader/switch/home-sessions.ts): written by the old leader at its switch stop, carried by the final batch. */
  leaderSwitch?: LeaderSwitchSessionStamp;
  /** The folder a person named when starting this VP's or lead's session: kept by its later spawns,
   *  which otherwise move it to its own task directory (sessions/org-own-folder.ts). */
  cwdByPerson?: string;
  /** The last move to its own task directory that failed: no spawn tries it again for that folder
   *  for an hour (a CLI still running, no answer from the host), a day (the transcript missing, a
   *  daemon too old to say who holds it) or ever (`history-conflict`: two copies, `files`; the node
   *  is told once, `told`) (sessions/org-own-folder.ts). */
  ownFolderMove?: { from: string; why: string; at: string; files?: string[]; told?: boolean };
  /** Its first start was refused on its host before any CLI ran (the coding agent was not
   *  installed there yet, providers/claude-code-session.ts keepRefusedSession): no
   *  conversation exists under this id, so its next delivery starts it fresh under the same
   *  id (`--session-id`), never a `--resume` of a transcript that was never written (which a
   *  test server's or the Demo's session gate also refuses). Cleared once its CLI starts. */
  startRefused?: { at: string; kind: string };
  /** An engine switch started (or resumed) this session with no message: the context it carried,
   *  a hint block, rides the session's next message (sessions/engine-switch-io.ts). */
  switchContext?: { text: string; switchId: string; at: string };
  /** A person pressed Stop and nobody spoke to the session since (sessions/person-stop.ts): only a
   *  person's words start work in it again. `how`: the running turn, or the whole session; `by`
   *  'stand-in': a browser under automation or a test run pressed it. Written by the stop itself and
   *  cleared by a person's word, never by a status write, a snapshot or a turn's end. */
  personStop?: { id: string; at: string; by: 'person' | 'stand-in' | 'unknown'; how: 'turn' | 'session'; /** A whole-session stop pressed over a turn's: that one stands again if the host refuses this one. */ over?: { id: string; at: string; by: 'person' | 'stand-in' | 'unknown' } };
  /** The session was ended and no person asked for it: who did, and why (sessions/end-cause.ts). Beside
   *  status_reason 'expected_teardown'; gone once the session moves on. A person's end is 'user_terminated'. */
  endCause?: EndCause;
  /** The newest stop asked of it. `by`, `why`: who asked and why (EndCause); absent on one from before 2026-12-29. */
  stopRequest?: { id: string; requestedAt: string; state: 'pending' | 'confirmed' | 'failed'; /** The personStop it put on the session, which goes if it does not happen; absent when one stood before it. */ hold?: string; by?: string; why?: EndCause['why']; error?: string; /** On one an engine switch or a move asked: the stops before it (sessions/switch-stop.ts); null: there was none. */ over?: (string | null)[]; /** Failed because the host refused it (sessions/stop-refusals.ts): nothing was stopped. */ refused?: true; /** When it failed: said for a while from then, however long ago it was asked. */ failedAt?: string; /** While pending: asked for once more, when and by whom. Its host may have done it long ago, so what was started since is stopped under a new id (sessions/session-stop.ts stopWhatRunsNow). */ again?: { at: string; by?: string; why?: EndCause['why'] }; /** Taken from its host's journal: when that host carried it out, by this server's clock. */ doneAt?: string; /** While pending: the newest work the session was given without this server, by this server's clock, and how far off that may be (absent: the two clocks were never compared). See sessions/stop-press.ts. */ work?: { at: string; slackMs?: number } };
  /** The stop its completed task decided that has not reached its CLI yet (sessions/task-complete-stop.ts):
   *  'turn_end', it completed its own task mid-turn and is stopped when that turn ends (watched again
   *  after a restart, deadline from `at`); 'undelivered', its host's daemon was not connected, so the
   *  record keeps its state and the stop is sent when the host connects (`actor`: it was the session
   *  that completed the task, so it still waits for its turn's end). On a host-judged row the host
   *  writes it when its leader asks (sessions/host-judged-complete.ts), with `reopens`, the task's
   *  reopen count then: a task copy that counts more says the task was reopened since; `summary: false`,
   *  the leader said no summary of the last turn would come, so the host does not wait for one. */
  taskCompleteStop?: { at: string; state: 'turn_end' | 'undelivered'; actor?: boolean; reopens?: number; summary?: false };
  /** Its host could not be reached when it was stopped (sessions/host-lost.ts): stopped here at
   *  `at`, its stop request kept pending until the host reconnects and ends the process
   *  (`endedAt`). `by`: 'human' or 'task:<id>'; `why`: what the connect answered. */
  hostLost?: { at: string; host: string; why: string; by?: string; endedAt?: string };
  /** Its task moved off this session's host while that could not be reached, so its files stayed there: they are
   *  brought when the host answers (core/transfer/fetch-left-work.ts), then this goes. `copied`: it is
   *  there and only the word of it is still to go out. `unfinished`: folders a try that failed had begun. */
  workLeft?: {
    at: string;
    copied?: { host: string; dir?: string; words: string; text: string; message_id: string };
    unfinished?: Array<{ host: string; dir: string }>;
    /** When the memory of its folder was brought, or found to be none (core/transfer/left-memory.ts). */
    memory?: string;
  };
  /** The engine's folder that holds this session's memory, when it is not its own folder's (a worktree, a subfolder of
   *  a repository): written with the standby copy (leader/switch/session-carry.ts), so the copy can be read without its host. */
  memoryFolder?: string;
  /** Why the last process_status change happened (K8s condition style). */
  status_reason?: StatusReason;
  /** Who triggered the last process_status change. */
  status_changed_by?: StatusChangedBy;
  /** Recent status transitions, newest first. Max 10 entries. */
  status_history?: StatusTransition[];
  /** How many times the session entered 'error', kept past status_history's last ten moves. */
  errorCount?: number;
  /** Monotonic version of the canonical SessionStatusSnapshot projection. */
  statusRevision?: number;
  /** ISO timestamp at which statusRevision last changed. */
  statusUpdatedAt?: string;
  /** Pending permission request — persisted so it survives server crashes.
   *  Set when a provider asks for approval, cleared on resolve. */
  pendingPermission?: {
    requestId: string;
    subtype?: string;     // control_request subtype (e.g. 'can_use_tool')
    toolName?: string;
    input?: Record<string, unknown>;
    reason?: string;
    /** The prompt's choices: an ACP adapter's own, or a Claude prompt's remembering ones (claude-permission-options.ts). */
    acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
    /** Claude: the CLI's suggested rules and its no-standing-rule flag, so a restart offers the same choices. */
    permissionSuggestions?: unknown[];
    suppressAlwaysAllowRule?: boolean;
    /** The call it gates (Claude's tool_use_id): after a restart its row still reads as waiting. */
    toolUseId?: string;
    receivedAt: string;  // ISO timestamp — for stale detection
  };
  /** The person's answers to this session's tool prompts, by the call they gated
   *  (Claude's tool_use_id): the transcript records only the call, so the
   *  timeline reads which choice let it run (or stopped it) from here. Newest
   *  last, at most PERMISSION_DECISIONS_KEPT. */
  promptAnswerLines?: Array<{ toolUseId: string; line: string }>;
  /** Consumed-offset watermark: byte position (the daemon's `v`) of the last
   *  turn-lifecycle event this server PROCESSED (result handled / turn completed).
   *  Survives restarts so replay-vs-new is decided by position, not by a boolean:
   *  a replayed result with v > this was never processed and must go through
   *  (incident ab0007cd — the resultEmitted proxy lied and swallowed a real
   *  result forever). Monotonic: writes only ever advance it. Reset (cleared)
   *  on session-ID rename — the new stream file has its own coordinates.
   *  Number.MAX_SAFE_INTEGER is a transport-layer sentinel and must NEVER be
   *  persisted here. */
  consumedOffset?: number;

  /** The line (its stream `v`) of the last follow-up end the runner said with its words
   *  (ClaudeCodeSession announceFollowupEnd): a read of the same stream after a restart says none at
   *  or below it. Same coordinates and resets as consumedOffset; spilled into `payload` (no column). */
  followupSaidV?: number;

  /** Identity (dev:ino:birthtimeMs) of the stream FILE consumedOffset points
   *  into, stamped by the daemon on every snapshot. When a snapshot arrives
   *  with a DIFFERENT epoch, the file was recreated (reboot wiped /tmp, fresh
   *  spawn) and its byte coordinates restarted at 0 — the stored watermark is
   *  garbage from a dead file and MUST be reset instead of vetoing the new
   *  file's evidence (incident ab0001cd). Spilled into `payload` (no column). */
  streamEpoch?: string;

  /** Trusted for a matching PID; resumed processes restore the transcript cost-state baseline instead. */
  costWatermark?: number;
  costWatermarkPid?: number;
  /** The CLI process that reported its command queue (`command_lifecycle`):
   *  a server that re-attaches to that same process knows its queued lines wait
   *  for its word before it prints another frame. Spilled into `payload`. */
  lineLifecyclePid?: number;
  /** The CLI process seen naming a line `queued` as it took it: a restarted
   *  server re-attached to it watches the lines it has not named
   *  (send-lost-line-v1). Spilled into `payload`. */
  lineQueuedPid?: number;

  /** Launch-config bundle re-applied on every cold resume. Spawn-time CLI flags
   *  (system prompt / MCP mounts / allowedTools) are in-process only, so a
   *  reaped-and-resumed session rebuilds its identity from this field. Spilled
   *  into `payload` (no column). */
  profile?: SessionProfile;
  /** Bound to a UI conversation lane, not a normal session list entry; exempt
   *  from host capacity. Set for sessions that back a persistent surface (e.g.
   *  a chat lane) rather than a user-visible "session". Deliberately NOT a
   *  SessionType value: the retention reaper purges environment/triage records
   *  after 30 days, and a lane session must outlive that. Spilled into
   *  `payload` (no column). */
  lane?: string;
  /** 'host': the service of `host` assembles, runs and judges this session and writes its
   *  record; the leader keeps a copy and writes only its own fields
   *  (sessions/session-row-owner.ts). Absent: the leader runs it (every session today). */
  judge?: 'host';
}

/** config.session.outward_language (see there). */
export interface OutwardLanguageSetting {
  /** The language words for other people are written in ("English"). */
  language?: string;
  /** Tool names whose input other people read, as regular expressions (`mcp__chat__post_message`). */
  tools?: string[];
  /** Bash commands whose words other people read, as regular expressions (`\\bgh pr (create|comment)\\b`). */
  commands?: string[];
}

/** SessionRecord.startRefused `kind` of a fresh start whose `start` never reached its host (no CLI ran). */
export const START_NOT_SENT = 'start_not_sent';
