/**
 * Integration Plugin System — Type Definitions
 *
 * Every integration plugin implements these interfaces.
 * Core never references specific integrations — only talks through the registry.
 */

import type { HubPortDeclaration } from './hosts/hub-port-manifest.js';
import type { PluginJobDeclaration } from './plugin-jobs/manifest.js';
import type { Task, TaskPhase, TaskPriority } from './types.js';
import type { SubsystemLogger } from '../logging/index.js';
import type { Router } from 'express';
import type { PluginCategory } from './plugins/plugin-category.js';

// ── RemoteSyncItem: standardized representation of a remote task for reconciliation ──

export interface RemoteSyncItem {
  /** Join key — must match what extractRemoteId() returns for local tasks. */
  remoteId: string;
  /** Title for logging and fallback matching. */
  title: string;
  /** ISO timestamp — framework uses this to decide who is newer. */
  remoteUpdatedAt: string;
  /** True if the remote item was deleted/archived. */
  deleted?: boolean;
  /**
   * The item exists remotely, but this pull does not import or update it (its
   * list was skipped: not ours to import, or unreadable right now). It still
   * counts as present, so a local task joined to it is never removed as gone.
   * A pull that leaves an existing item out entirely tells the reconciler it was
   * deleted (2026-10-11: 1,087 tasks removed when 13 lists were skipped).
   */
  seenOnly?: boolean;
  /** Mapped local fields (including ext) — ready to merge into a Task. */
  fields: Partial<Task>;
}

// ── ExtData: plugin-specific fields written to task.ext ──

export interface ExtData {
  [key: string]: unknown;
}

// ── SyncPollContext: passed to plugins during periodic sync ──

export interface SyncPollContext {
  getTasks(): Task[];
  updateTask(id: string, updates: Partial<Task>): Promise<Task>;
  addTask(data: Omit<Task, 'id'>): Promise<Task>;
  deleteTask(id: string): Promise<void>;
  emit(event: string, data: unknown): void;
}

// ── PushResult: server-side timestamp for echo detection ──

/** Push response — plugins MUST return server-side timestamp for echo detection. */
export interface PushResult {
  /** Server-side last-modified timestamp (ISO string) from the push API response.
   *  Framework stores this as _syncedAt for echo detection on pull. */
  serverTimestamp: string;
  /** Plugin-specific ext data updates (optional). */
  ext?: Record<string, unknown>;
}

// ── IntegrationSync: strict plugin sync interface ──
// Every method is REQUIRED. Plugin maps Walnut's features to platform capabilities.
// Phase is the only status concept — plugins map 7 phases to whatever the platform supports.

export interface IntegrationSync {
  // ── Task Lifecycle ──
  createTask(task: Task): Promise<ExtData | null>;
  deleteTask(task: Task): Promise<void>;

  // ── Field Updates (called individually per mutation) ──
  updateTitle(task: Task, title: string): Promise<void>;
  updateDescription(task: Task, description: string): Promise<void>;
  updateSummary(task: Task, summary: string): Promise<void>;
  updateNote(task: Task, note: string): Promise<void>;
  updateConversationLog(task: Task, log: string): Promise<void>;
  updatePriority(task: Task, priority: TaskPriority): Promise<void>;
  updatePhase(task: Task, phase: TaskPhase): Promise<void>;
  updateDueDate(task: Task, date: string | null): Promise<void>;
  /** The task moved to a different project (the single grouping layer). */
  updateProject(task: Task, project: string): Promise<void>;
  updateDependencies(task: Task, dependsOn: string[]): Promise<void>;

  // ── Subtask Relationship (child tasks are full Tasks with parent_task_id) ──
  associateSubtask(parentTask: Task, childTask: Task): Promise<void>;
  disassociateSubtask(parentTask: Task, childTask: Task): Promise<void>;

  // ── Content Validation (optional — reject content before store write) ──
  /** Return error string to reject, null to accept. */
  validateContent?(task: Task, field: string, value: string): string | null;

  /** Human-readable content rule for a field (e.g. "Titles must be in
   *  English"). AI content generators (session auto-title, …) ship it in
   *  their FIRST generation prompt so content is born compliant, instead of
   *  being rejected by validateContent after the fact and regenerated.
   *  Plugins enforcing a rule should implement BOTH: this to prevent,
   *  validateContent to enforce. Return null when the field has no rule. */
  contentRequirement?(field: string): string | null;

  // ── Full Push (single-call push with server timestamp for echo detection) ──
  /** Push all mutable fields to remote. Returns server-side timestamp for echo detection.
   *  Framework calls this for existing tasks instead of individual update* methods.
   *  Plugins MUST capture the server's lastModified from the API response. */
  pushTask(task: Task): Promise<PushResult>;

  // ── Defaults for a task entering this plugin's domain (optional) ──

  /**
   * Called once when a task enters this plugin's domain: created in, or moved into, a
   * project the plugin claims (never for tasks the plugin imported from the remote).
   * Runs after the row is written and before its first push, outside the store lock, so
   * it may do I/O but should be quick: the push waits for it. Returns the fields the
   * plugin wants as defaults. The core applies only fields the task has no value for
   * yet, and only from the defaultable set (sprint, priority, due_date, start_date,
   * end_date, tags); anything else is dropped with a warning. A tracker uses this to
   * put a new task in the current sprint; a plugin that has no defaults omits it.
   *
   * A throwing hook is logged at warn and ignored: it can never fail a task create.
   */
  prepareNewTask?(task: Task, ctx: { reason: 'created' | 'moved' }): Promise<Partial<Task> | undefined> | Partial<Task> | undefined;

  // ── Pull (periodic sync from remote) ──
  syncPoll(ctx: SyncPollContext): Promise<void>;

  // ── Project (grouping container) lifecycle — optional ──
  // A project is Walnut's single grouping layer; providers map it to whatever
  // container they have (MS To-Do: a list; tag-based platforms: a task tag).
  // These hooks let core rename/delete the CONTAINER once instead of touching
  // N tasks — and they are the only sanctioned way core reaches a provider's
  // container (core never imports a specific integration).

  /** Rename the remote container that backs a project.
   *  `oldRemoteName` is the container's CURRENT remote name — the registry's
   *  `remote_list` alias when set (legacy "Cat / Proj" lists), else the old
   *  project name. Called only for a plain rename (not a merge — a merge's
   *  target container already exists and tasks genuinely move via
   *  updateProject). Throw to make core fall back to per-task pushes. */
  renameProjectRemote?(args: { oldRemoteName: string; newName: string }): Promise<void>;

  /** Delete the remote side of a project (cascade delete). Called BEFORE any
   *  local mutation — a throw aborts the cascade with local state untouched.
   *  Must be idempotent (an already-missing container is success, so a retry
   *  after a partial failure converges).
   *
   *  `tasks` are the project's tasks with ext intact, so the plugin can
   *  register deletion tombstones that stop a mid-flight pull re-importing
   *  the twins.
   *
   *  The RESULT tells core what happened to the remote twins — the two
   *  container models genuinely diverge here and core must not guess:
   *   - `{ outcome: 'container-deleted' }` — the remote container AND the twins
   *     in it are gone (MS To-Do: the list was deleted). Core detaches the
   *     local tasks (source='local', ext cleared, project='Inbox'): data
   *     preserved, binding honest.
   *   - `{ outcome: 'grouping-removed', fallbackProject }` — the platform has
   *     no container; only the grouping marker was removed and the remote
   *     tasks SURVIVE (tag-based platforms: the project tag was stripped).
   *     Core moves the local tasks to `fallbackProject` KEEPING their provider
   *     binding — that must be the same project the plugin's own pull mapper
   *     falls back to for an unmarked task, so the next pull is a no-op
   *     instead of a duplicate-import. */
  deleteProjectRemote?(args: { project: string; remoteList?: string; tasks: Task[] }): Promise<
    | { outcome: 'container-deleted' }
    | { outcome: 'grouping-removed'; fallbackProject: string }
  >;

  // ── Full Reconciliation (optional — enables framework-driven full sync) ──

  /** Pull ALL remote items matching this plugin's scope (no date filter).
   *  Framework calls this periodically to detect drift, deletions, and unassignments.
   *  Return undefined/null to skip reconciliation for this tick. */
  fullPull?(ctx: SyncPollContext): Promise<RemoteSyncItem[] | undefined | null>;

  /** Merge pulled tags with the current stored row under the write lock. */
  mergePulledTags?(current: Readonly<Task>, incoming: readonly string[]): string[];

  /** Extract the remote ID from a local task's ext data.
   *  Used to join local tasks with fullPull results. */
  extractRemoteId?(task: Task): string | undefined;

  /** FORMER remote ids this task was known by (e.g. ms-todo re-keys an item on
   *  list migration and records the old id in ext previous_ids). The
   *  reconciler joins these too, so a re-keyed remote item is ADOPTED by the
   *  task that owned it instead of imported as a duplicate. Return [] / omit
   *  when the platform's ids are stable. */
  extractRemoteIdAliases?(task: Task): string[];

  /** Confirm one remote item is gone (used to retry unacknowledged deletions).
   *  MUST resolve true when the item is verified deleted (including "already
   *  404"), false to retry next tick. Omit → deletions are considered
   *  confirmed at local-delete time (pre-ledger behavior). */
  confirmRemoteDeleted?(remoteId: string, remoteList?: string | null): Promise<boolean>;
}

// ── ProjectClaimFn: determines if a plugin owns a project ──
// A project is the single grouping layer and carries at most one provider claim.
// Never called for the Inbox (`Inbox`, or '' on older data), which is structurally unclaimable.

export type ProjectClaimFn = (project: string) => boolean | Promise<boolean>;

// ── DisplayMeta: UI rendering metadata for a plugin ──

export interface DisplayMeta {
  badge: string;
  badgeColor: string;
  externalLinkLabel: string;
  getExternalUrl(task: Task): string | null;
  isSynced(task: Task): boolean;
  syncTooltip?(task: Task): string;
  /** Language hint for triage agents (e.g. 'en', 'zh'). Plugins set this so core prompts can choose the right language without hardcoding plugin IDs. */
  languageHint?: string;
}

// ── PluginConnection: a plugin's link to the account it syncs with ──
// A sync plugin holds credentials for somebody's account (an OAuth refresh
// token, an API key). Renewal is the plugin's job and must never need a human;
// what the human owns is the ONE step no software can do for them: signing in.
// This contract exists so the console can show where that link stands and
// offer the sign-in right there, and so core can tell "the provider did not
// answer" (retry, stay quiet) from "the account must sign in again" (tell the
// human once, with a button) without knowing any provider's error shapes.

export type PluginConnectionState =
  /** Credentials present and usable; renewal happens on its own. */
  | 'connected'
  /** A sign-in is in progress: `signIn` carries the prompt the human must finish. */
  | 'signing-in'
  /** The provider refused the stored credential; only a new sign-in fixes this. */
  | 'sign-in-required'
  /** The provider could not be reached; the credential itself is not known to be bad. */
  | 'unreachable'
  /** Required config (client id, host…) is missing, so there is nothing to sign in to. */
  | 'not-configured';

/** What the human has to do to finish a device-code (or similar) sign-in. */
export interface PluginSignInPrompt {
  /** Code to type on the provider's page. */
  userCode: string;
  /** Page to type it on. */
  verificationUri: string;
  /** Provider's own instruction sentence, when it gives one. */
  message?: string;
  /** ISO time after which the code is dead and a new sign-in must start. */
  expiresAt: string;
  /** ISO time the prompt was issued. */
  startedAt: string;
}

export interface PluginConnectionStatus {
  state: PluginConnectionState;
  /** Who is signed in (an email, a username), when known. */
  account?: string;
  /** One human sentence about the current state (why sign-in is needed, what failed). */
  detail?: string;
  /** ISO expiry of the short-lived credential in hand. Informational: renewal is automatic. */
  credentialExpiresAt?: string;
  /** Present while `state` is 'signing-in'. */
  signIn?: PluginSignInPrompt;
  /** ISO time the last failed attempt to reach the provider happened, when one is remembered. */
  lastFailureAt?: string;
}

export interface PluginConnection {
  /** Must not hit the network: it answers from what the plugin already knows. */
  status(): Promise<PluginConnectionStatus>;
  /**
   * Start an interactive sign-in. Resolves as soon as the prompt exists (not when the
   * human finishes); completion is observed through `status()`. Calling it again while
   * a prompt is still valid returns that same prompt instead of issuing a new one.
   * Absent when the plugin's credential is config-only (an API key) and there is nothing
   * interactive to start.
   */
  signIn?(): Promise<PluginSignInPrompt>;
}

// A plugin says WHY a call failed by putting `authKind` on the error it throws.
// Duck-typed on purpose: an external plugin need not import anything to speak
// it, and core never has to learn a provider's own error classes.
// A sync method's reaches plugin-sync-health.ts; an op handler's, the op executor (signInFailureOf).
export type PluginAuthFailureKind = 'sign-in-required' | 'unreachable' | 'not-configured';

export interface PluginAuthFailure {
  authKind: PluginAuthFailureKind;
  /** The provider's own error code (`invalid_grant`, `ECONNRESET`…), for the log line. */
  authCode?: string;
  /**
   * One sentence on how the person signs in again, for a plugin whose sign-in Walnut
   * cannot run itself (a command in their terminal). Shown on the sign-in card.
   */
  authHint?: string;
}

/**
 * A sign-in that ran out, as the error itself says (`authKind: 'sign-in-required'`): its words and
 * the machine whose sign-in it is (`authHost`, set when another machine's answer is passed on; else
 * this one). Null for every other error, its words never read.
 */
export function signInFailureOf(err: unknown): { message: string; host: string } | null {
  const auth = pluginAuthFailureOf(err);
  if (auth?.authKind !== 'sign-in-required') return null;
  const host = (err as { authHost?: unknown }).authHost;
  return { message: auth.message, host: typeof host === 'string' && host ? host : '__local__' };
}

const AUTH_FAILURE_KINDS = new Set<string>(['sign-in-required', 'unreachable', 'not-configured']);

/** The auth classification an error carries, or null when it says nothing about auth. */
export function pluginAuthFailureOf(err: unknown): (PluginAuthFailure & { message: string }) | null {
  if (!err || typeof err !== 'object') return null;
  const kind = (err as { authKind?: unknown }).authKind;
  if (typeof kind !== 'string' || !AUTH_FAILURE_KINDS.has(kind)) return null;
  const code = (err as { authCode?: unknown }).authCode;
  const hint = (err as { authHint?: unknown }).authHint;
  const message = err instanceof Error ? err.message : String((err as { message?: unknown }).message ?? kind);
  return {
    authKind: kind as PluginAuthFailureKind,
    ...(typeof code === 'string' && code ? { authCode: code } : {}),
    ...(typeof hint === 'string' && hint.trim() ? { authHint: hint.replace(/\s+/g, ' ').trim().slice(0, 300) } : {}),
    message,
  };
}

// ── TaskFieldSpec: plugin-declared task fields (manifest `taskFields`) ──
// A plugin can expose extra per-task fields (e.g. a tracker's sprint) that the
// console renders generically — a picker in the task kebab menu + a pill on the
// card — without core or the frontend knowing the field exists. Values live in
// task.ext.<pluginId>.<key> unless the spec binds an existing core column via
// `coreField` (sprint predates this system and stays a core field).

export interface TaskFieldOption {
  /** Value stored on the task (and shown unless label is set). */
  value: string;
  label?: string;
  /** Extra context rendered dim next to the label (e.g. sprint date range). */
  hint?: string;
}

export interface TaskFieldSpec {
  /** Field key — storage subkey inside ext.<pluginId> (or the coreField name). [a-z0-9_]+ */
  key: string;
  /** Display name for menus and pills (e.g. "Sprint"). */
  label: string;
  /** v1 supports single-choice enums only; other types are reserved. */
  type: 'enum';
  /** Plugin HTTP route (relative to /api/plugins/<id>) returning
   *  { options: TaskFieldOption[], current?: string|null } — `current` marks
   *  the suggested default (e.g. the active sprint). Options are fetched
   *  lazily when the picker opens, never cached by core. */
  optionsRoute: string;
  /** Allow clearing the value (adds a "None" row). Default true. */
  clearable?: boolean;
  /** Bind to an existing core Task column instead of ext.<pluginId>.<key>.
   *  Only 'sprint' is honored — it predates taskFields as a core field. */
  coreField?: 'sprint';
}

// ── UiAppCapability: plugin-declared embedded app (manifest `capabilities.ui`) ──
// A plugin may ship a small static HTML surface Walnut embeds in a sandboxed
// iframe. The files live in `<pluginDir>/app/` and are served read-only under
// /plugin-apps/<pluginId>/app/… — nothing else in the plugin directory is
// reachable, so plugin server code, manifests and configs stay private.

export interface UiAppSpec {
  /** Sidebar / page title. Required, non-empty, ≤64 chars. */
  title: string;
  /** Entry page, relative to the plugin's `app/` dir. Default `index.html`.
   *  An explicit `app/` prefix is accepted and normalized away. */
  entry?: string;
  /** Icon (png/svg) relative to the plugin's `app/` dir. Same rules as entry. */
  icon?: string;
}

export interface UiAppCapability {
  app?: UiAppSpec;
}

/** Validated ui app, as stored on RegisteredPlugin. Paths are plugin-dir
 *  relative and always start with `app/`. */
export interface RegisteredUiApp {
  title: string;
  /** e.g. `app/index.html` — resolve against the plugin dir. */
  entry: string;
  /** e.g. `app/icon.svg`, when declared. */
  icon?: string;
}

// ── PluginToolSpec: plugin-contributed Personal AI tool (capability `tools`) ──
// Structurally compatible with src/model/tools.ts ToolDefinition. Declared here
// rather than imported so core keeps no dependency (not even a type one) on the
// agent layer — integration-types.ts is a leaf that task-manager and the whole
// core tree import.

export type PluginToolTextBlock = { type: 'text'; text: string };
export type PluginToolImageBlock = { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
/** Plain string, or content blocks (text + image). Mirrors ToolResultContent. */
export type PluginToolResult = string | Array<PluginToolTextBlock | PluginToolImageBlock>;

/** Mirrors ToolExecuteMeta — correlation id + the calling turn's source. */
export interface PluginToolMeta {
  toolUseId?: string;
  source?: string;
  callerSid?: string;
  callerKind?: 'person' | 'agent';
}

export interface PluginToolSpec {
  /** [a-z0-9_]+. The loader prefixes it with the plugin id unless already prefixed. */
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments (object schema). */
  input_schema: Record<string, unknown>;
  execute(params: Record<string, unknown>, meta?: PluginToolMeta): Promise<PluginToolResult>;
  /** The result already frames the outside text it carries (the mail plugin's wrapUntrusted):
   *  the host does not frame it again. Left out, the host frames it (plugins/plugin-tools.ts). */
  framesOwnAnswer?: boolean;
}

// ── HttpRoute: plugin-registered HTTP routes ──

export interface HttpRoute {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  handler: Router;
}

// ── MigrateFn: one-time data migration function ──

export type MigrateFn = (tasks: Task[]) => Promise<Task[]> | Task[];

// ── ExtIndexSpec: plugin-declared SQLite indexes over task.ext ──
// Plugins own a JSON subkey inside `ext` (e.g. `ext.jira`, `ext['ms-todo']`).
// To support O(log N) lookup by ext-id during sync ticks, each plugin declares
// the json_extract paths it wants indexed; core opens the index on its behalf.

export interface ExtIndexPath {
  /** Stable name for this path — used in the index name + prepared-stmt cache key.
   *  Allowed chars: [a-z0-9_]. e.g. 'id', 'short_id', 'issue_key'. */
  key: string;
  /** SQLite json_extract path inside the `ext` column.
   *  e.g. '$.jira.issue_key' or '$."ms-todo".id'. */
  json: string;
  /**
   * Open this index as UNIQUE, so two local tasks can never hold the same remote
   * id for this source. Defaults to TRUE for the FIRST path in `paths` (the
   * primary identity path) and false for the rest — a secondary path like
   * `short_id` may legitimately repeat.
   *
   * Why a default and not opt-in: "one remote item maps to at most one local
   * task" is a FRAMEWORK invariant (see task-remote-links.ts), so a plugin that
   * never thought about it still gets the guarantee. Three rounds of the
   * task-forking bug (Apr 2026, Aug 2026, Sep 2026) all came from enforcing this
   * with a racy read instead of a constraint. Set `unique: false` to opt out.
   */
  unique?: boolean;
}

export interface ExtIndexSpec {
  /** Must equal the plugin's manifest.id and the value written into Task.source. */
  source: string;
  /** Indexes to open. findTaskByExtId tries paths in order until one matches.
   *  paths[0] is the primary identity path and is UNIQUE unless opted out. */
  paths: ExtIndexPath[];
}

// ── PluginApi: the registration interface passed to plugin entry points ──

export interface PluginApi {
  id: string;
  name: string;
  config: Record<string, unknown>;
  logger: SubsystemLogger;

  /** Required only when the plugin's effective capabilities include `sync`
   *  (which is the case whenever `capabilities` is absent — every pre-v2
   *  manifest is a sync plugin). A ui/tools/skills-only plugin omits it. */
  registerSync(sync: IntegrationSync): void;
  registerSourceClaim(fn: ProjectClaimFn, opts?: { priority?: number }): void;
  registerDisplay(meta: DisplayMeta): void;
  /** Tell the console where this plugin's account link stands and, when the
   *  credential is interactive, how to sign in from there. At most once. */
  registerConnection(connection: PluginConnection): void;
  /** @deprecated No consumer: a session reads skills, so this text reaches no
   *  model. Register a skill instead. The loader logs one warning per plugin. */
  registerAgentContext(snippet: string): void;
  registerMigration(fn: MigrateFn): void;
  registerHttpRoute(route: HttpRoute): void;
  /** Contribute a tool to the Personal AI's tool set (capability `tools`).
   *  Names are namespaced `<pluginId>_<name>` so two plugins can't collide;
   *  a built-in tool of the same name always wins. */
  registerTool(tool: PluginToolSpec): void;
  /** Declare ext-id indexes the plugin wants opened on the tasks table.
   *  spec.source must equal the plugin id. May be called at most once. */
  registerExtIndex(spec: ExtIndexSpec): void;
}

// ── RegisteredPlugin: aggregated result after plugin registration ──

export interface RegisteredPlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  apiVersion?: number;
  serverEntry?: string;
  webEntry?: string;
  config: Record<string, unknown>;
  /**
   * The plugin's sync implementation.
   *
   * ALWAYS present so the dozens of `registry.get(task.source)!.sync.xxx()` call
   * sites stay total. For a plugin WITHOUT the `sync` capability (ui/tools/skills
   * only) this is an inert stub and `hasSync` is false — read `hasSync`, never
   * the presence of this field, when deciding whether a plugin syncs anything.
   */
  sync: IntegrationSync;
  /** False only for a plugin without the `sync` capability (ui/tools/skills
   *  only): its `sync` is an inert stub, it must not be polled, and it must
   *  never be offered as a task source. ABSENT is read as `true` so any
   *  hand-constructed registration (tests, the local fallback) keeps working. */
  hasSync?: boolean;
  /** Effective capability names (absent manifest capabilities ⇒ ['sync']). */
  capabilities?: string[];
  claim?: { fn: ProjectClaimFn; priority: number };
  display?: DisplayMeta;
  /** Account-link status + sign-in, when the plugin registered one. */
  connection?: PluginConnection;
  /** @deprecated Collected but read by nothing — see registerAgentContext. */
  agentContext?: string;
  migrations: MigrateFn[];
  httpRoutes: HttpRoute[];
  extIndex?: ExtIndexSpec;
  /** Manifest configSchema/uiHints — drives the data-driven Settings → Integrations form. */
  configSchema?: Record<string, unknown>;
  uiHints?: Record<string, { label?: string; help?: string }>;
  /** Manifest settingsIn: `'app'` when the plugin's own App draws the generated form. */
  settingsIn?: PluginSettingsHome;
  /** Manifest focusSpaces, when valid: how its App works inside a focus space. */
  focusSpaces?: 'scoped' | 'shared';
  /** Manifest category: the Apps page group (absent = derived from what it does). */
  category?: PluginCategory;
  /** Manifest requires: what its backend needs of the machine it runs on (plugin-requires.ts). */
  requires?: string[];
  /** Manifest syncAudience, when valid: who reads what this plugin syncs. */
  syncAudience?: 'self' | 'shared';
  /** Manifest taskFields — plugin-declared per-task fields the console renders generically. */
  taskFields?: TaskFieldSpec[];
  /** Tools contributed via registerTool (capability `tools`), names already
   *  namespaced with the plugin id. */
  tools?: PluginToolSpec[];
  /** Validated manifest `capabilities.ui.app` (capability `ui`). */
  uiApp?: RegisteredUiApp;
  /** Absolute path of the plugin's directory on disk. Needed to serve its app
   *  files and to find its `skills/` dir. */
  pluginDir?: string;
  /** True when `<pluginDir>/skills/` exists (capability `skills`) — the skill
   *  loader appends it as a lowest-priority discovery source. */
  hasSkills?: boolean;
  /** True when this plugin has at least one directory in the runtime skill registry
   *  (`registry.skill`). Separate signal from hasSkills: a conditional skill has no
   *  `skills/` dir and no manifest capability, yet is live and in the prompt index. */
  registeredSkills?: boolean;
}

/** Plugin discovered on disk but not loaded because required config is missing.
 *  Kept so the Settings UI can tell the user exactly what to fill in. */
export interface UnconfiguredPlugin {
  id: string;
  name: string;
  description?: string;
  missing: string[];
  configSchema?: Record<string, unknown>;
  uiHints?: Record<string, { label?: string; help?: string }>;
}

// ── Manifest: plugin manifest.json schema ──

/** See PluginManifest.settingsIn. */
export type PluginSettingsHome = 'plugins' | 'app';

/** See PluginManifest.storage. `true` takes the defaults. */
export interface PluginStorageDeclaration {
  /** `walnut.storage.files`: small text files in the data folder's git (plugin-files/<id>/). */
  files?: boolean | { maxBytes?: number };
  /** `walnut.storage.tmp`: scratch never in git, removed after `ttlHours` (tmp/plugins/<id>/). */
  tmp?: boolean | { ttlHours?: number };
}

export interface PluginManifest {
  id: string;
  name: string;
  description?: string;
  version?: string;
  /** Unified full-trust Plugin contract. Absent means the legacy loader. */
  apiVersion?: number;
  /** Enforced for apiVersion 1 before any Plugin code is imported. */
  engines?: { walnut?: string };
  /** Other Plugins this one needs: `{ "<pluginId>": "<semver range>" }`, matched
   *  against the dependency's own manifest `version`. Enforced before any Plugin code
   *  is imported; an unmet entry leaves this Plugin in `needs-dependency`. The `local`
   *  fallback is never gated, so a dependency block there is dropped with a warning. */
  dependencies?: Record<string, string>;
  /** Server and native Web entrypoints, relative to the Plugin root. */
  server?: string;
  web?: string;
  /** Optional sandboxed HTML surface retained for external/legacy content. */
  webview?: RegisteredUiApp;
  /** Capability declarations (manifest v2). ABSENT means { sync: {} } — every
   *  pre-v2 manifest is a sync plugin.
   *
   *  Implemented: `sync` (task provider), `ui` (an embedded app — see
   *  UiAppCapability), `tools` (Personal AI tools via api.registerTool),
   *  `skills` (a `<pluginDir>/skills/` dir folded into the skills index).
   *  Still reserved: `hooks`, `routines`. A manifest declaring ONLY
   *  unimplemented capabilities is reported as `unsupported` instead of being
   *  loaded (its code is never imported), so a plugin written for a future
   *  Walnut degrades gracefully here. */
  capabilities?: Record<string, Record<string, unknown>>;
  configSchema?: Record<string, unknown>;
  uiHints?: Record<string, { label?: string; help?: string }>;
  /** Where the generated Settings form for `plugins.<id>` is drawn. `'plugins'` (default):
   *  under Settings on the plugin's page in Apps. `'app'`: the plugin's own App renders it
   *  through `walnut.ui.views.PluginSettingsView`, and the plugin's page in Apps links to
   *  that App instead of drawing the form, so a plugin whose page IS its settings has one
   *  home, not two. */
  settingsIn?: PluginSettingsHome;
  /** How the plugin's App works inside a focus space (experiment focus_workspace): `'scoped'` keeps
   *  its own state per space (the host keeps its views and drafts per space; its server reads
   *  `walnut.focus.current()` for the rest), `'shared'` is the same everywhere. Absent: the App is
   *  hidden inside a space until the person shows it there (then it reads as Main's). */
  focusSpaces?: 'scoped' | 'shared';
  /** Which Apps page group the plugin is listed under; omitted = derived from what it does.
   *  One of PLUGIN_CATEGORIES (src/core/plugins/plugin-category.ts); junk is dropped. */
  category?: PluginCategory;
  /** Per-task fields this plugin exposes to the console (see TaskFieldSpec). */
  taskFields?: TaskFieldSpec[];
  /** Phases added after the plugin API's first release that this plugin understands
   *  (today: `WAITING`). A sync plugin that does not list one receives tasks in that
   *  phase folded onto the legacy bucket (WAITING reads as TODO), so a plugin compiled
   *  against the older closed set keeps working (see plugins/legacy-phase-sync.ts). */
  phases?: string[];
  /** Who reads what this plugin syncs (src/core/private-tasks/audience.ts): `"self"` for a
   *  service only the user reads (a personal list), where Walnut runs no privacy check, or
   *  `"shared"` for one others read too (a team tracker), where private tasks are kept out.
   *  Absent or junk = `"shared"`. The user can change it per service in Settings. */
  syncAudience?: 'self' | 'shared';
  /** How the Settings store describes a plugin that ships in the bundled `plugin-store/`
   *  folder: what installing it adds, and where to read about it. Descriptive only;
   *  junk values are dropped (src/core/plugins/bundled-store.ts parseManifestCatalog). */
  catalog?: { adds?: string[]; homepage?: string; docs?: string };
  /** File areas beyond the machine-local `walnut.storage` (plugin-data/<id>/), which every
   *  plugin has. An area left out here throws on use (src/core/plugins/plugin-file-area.ts). */
  storage?: PluginStorageDeclaration;
  /** Where the tasks this plugin's agents run in show. Absent (`"everywhere"`): ordinary tasks
   *  on the board. `"plugin"`: only in the plugin's own view; every task the plugin creates is
   *  stamped `plugin_only` (src/core/plugins/plugin-task-visibility.ts). */
  taskVisibility?: 'plugin';
  /** Ports of this Walnut's own loopback the plugin may open to a host's hub forward, with why
   *  (src/core/hosts/hub-port-manifest.ts). Declaring grants nothing: the plugin allows one
   *  host at a time (`walnut.hosts.allowHubPort`, src/core/hosts/hub-port-grants.ts). */
  hubPorts?: HubPortDeclaration[];
  /** Relative path of an `.svg` inside the plugin folder, drawn as the plugin's tile in
   *  Apps (src/core/plugins/plugin-icon.ts). An unusable value is dropped
   *  with a warning; the row then shows a monogram. */
  icon?: string;
  /** Compute Walnut keeps running (src/core/plugin-jobs/): each a function of the server
   *  module's `jobs` export, run every N or kept running, by the daemon of the machine
   *  `plugins.<id>.run_on` names (this computer when unset). A bad entry is dropped. */
  jobs?: Record<string, PluginJobDeclaration>;
  /** What the backend needs of the machine it runs on, in capability words (`["macos"]`):
   *  Walnut places it only on a machine that has every one (src/core/plugins/plugin-requires.ts,
   *  plugin-placement.ts). A word that is not a tag is dropped with a warning. */
  requires?: string[];
}
