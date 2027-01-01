export type * from './shared.js'
export type * from './inbox-items.js'
import type { InboxLetterItem } from './inbox-items.js'
export { WalnutPluginError } from './shared.js'

import type {
  AiService,
  Disposable,
  PluginLogger,
  TaskPhase,
  TaskPriority,
  WalnutTask,
  WalnutTaskSummary,
} from './shared.js'

export interface TaskListFilter {
  status?: 'todo' | 'in_progress' | 'done'
  phase?: TaskPhase | TaskPhase[]
  project?: string
  source?: string
  parentTaskId?: string
  limit?: number
}

export interface TaskQueryInput {
  completion?: Array<'todo' | 'in_progress' | 'complete'>
  phases?: TaskPhase[]
  projects?: string[]
  priorities?: TaskPriority[]
  sources?: string[]
  sprints?: string[]
  tagsAny?: string[]
  tagsAll?: string[]
  pinned?: boolean
  unread?: boolean
  blocked?: boolean
  parentTaskId?: string
  groupId?: string
  time?: {
    basis: 'created' | 'updated' | 'created_or_updated'
    last?: { value: number; unit: 'hours' | 'days' }
    from?: string
    until?: string
  }
  sort?: 'updated_desc' | 'created_desc' | 'completed_desc' | 'priority' | 'title_asc'
  limit?: number
}

export interface TaskCreateInput {
  title: string
  description?: string
  priority?: TaskPriority
  phase?: TaskPhase
  project?: string
  parentTaskId?: string
  dependsOn?: string[]
  tags?: string[]
  dueDate?: string
  startDate?: string
  endDate?: string
  idempotency_key?: string
}

export interface TaskPatch {
  title?: string
  description?: string
  note?: string
  priority?: TaskPriority
  phase?: TaskPhase
  project?: string
  dependsOn?: string[]
  /** Replaces every tag. To change one tag, use `addTags` / `removeTags`. */
  tags?: string[]
  /** Added to the tags the task has AT WRITE TIME, so a tag someone else changes in
   *  the meantime survives. Idempotent. Ignored when `tags` is also given. */
  addTags?: string[]
  /** Removed from the tags the task has at write time. Ignored when `tags` is given. */
  removeTags?: string[]
  dueDate?: string | null
  startDate?: string | null
  endDate?: string | null
  sprint?: string | null
}

/** A folder inside a project. Folders nest; `parentId` names the enclosing one. */
export interface TaskFolder {
  id: string
  label: string
  /** The project the folder belongs to; the Inbox is the project `Inbox` (a folder an older Walnut made may still say ''). */
  project: string
  parentId?: string
  /** Tasks filed directly in this folder. */
  memberCount: number
}

export interface TaskFolderCreateInput {
  label: string
  /** `Inbox` for the Inbox ('' is still accepted and means the same). */
  project: string
  /** Nest inside this folder, which must belong to the same project. */
  parentId?: string
}

export interface TaskService {
  get(id: string): Promise<WalnutTask | null>
  list(filter?: TaskListFilter): Promise<WalnutTaskSummary[]>
  query(query: TaskQueryInput): Promise<WalnutTaskSummary[]>
  children(id: string): Promise<WalnutTaskSummary[]>
  create(input: TaskCreateInput): Promise<WalnutTask>
  /** Moving a task to another project drops its folder: a folder never follows a task
   *  across projects. File it again with `fileIntoFolder`. */
  update(id: string, patch: TaskPatch): Promise<WalnutTask>
  /** Keep these tasks to this plugin's own view (`keep` true, the default), or give back to
   *  the board the ones it keeps (`false`). For a plugin whose manifest says
   *  `"taskVisibility": "plugin"`, whose new tasks are kept already: this is how it brings
   *  in tasks made before it switched, and how it releases them when it switches back. A
   *  task another plugin keeps is skipped; a kept task is unpinned, and its sync is left as it
   *  is. Throws for
   *  `keep` on a plugin without the manifest option. Not available on a replica; an older
   *  Walnut has no `keepInPlugin`, so feature-check it. */
  keepInPlugin?(ids: string[], keep?: boolean): Promise<TaskKeepResult>
  appendNote(id: string, markdown: string): Promise<void>
  appendLog(id: string, entry: string): Promise<void>
  complete(id: string): Promise<WalnutTask>
  delete(id: string): Promise<void>
  /** Every folder, empty ones included. A plugin that syncs gets `label: ''` for a folder that holds a
   *  task kept local, or no task: its name can be that task's title. */
  folders(): Promise<TaskFolder[]>
  /** Creates the project too (a local one) when the board has none by that name, and
   *  refuses a project the user deleted. Not available on a replica. */
  createFolder(input: TaskFolderCreateInput): Promise<TaskFolder>
  /** File tasks into a folder: each one moves into the folder's project when it is
   *  elsewhere, joins the folder, and takes the given tags and title. The batch is
   *  written as a few row updates, where `update` rewrites the task store once per
   *  task, so this is the call for dozens or thousands of tasks.
   *
   *  A task another service syncs is only filed, and only when it already sits in the
   *  folder's project: moving, retagging or renaming it would have to reach that
   *  service, which is `update`'s job. It is skipped otherwise, as is a missing task, a
   *  task whose new title the owning plugin rejects, and one that no longer matches
   *  `expectProject` / `expectTitle`. A task already filed as asked is in neither list.
   *  Not available on a replica. */
  fileIntoFolder(folderId: string, items: TaskFilingInput[]): Promise<TaskFilingResult>
  /** `fileIntoFolder` for a project with no folder: each task moves into the project when
   *  it is elsewhere and lands at its top level, then takes the given tags and title. A
   *  task already in the project keeps the folder it sits in there, unless its item says
   *  `topLevel`. The project is created
   *  (local) when the board has none by that name; a deleted one is refused. Same skips,
   *  same batch cost. Not available on a replica. */
  fileIntoProject(project: string, items: TaskFilingInput[]): Promise<TaskFilingResult>
  /** Delete an EMPTY folder (no tasks, no folders inside), such as one this plugin made and
   *  has since moved everything out of. Refuses a folder that still holds anything: the
   *  user may have filed their own work there. Not available on a replica. */
  deleteFolder(folderId: string): Promise<void>
  /** The board's pin groups (the user's custom tiers beside Focus, Satellite and Parked),
   *  in board order. A group's `id` is what `pinTier` takes. */
  pinGroups(): Promise<PinGroup[]>
  /** The pin group with this name, created when the board has none (names are compared
   *  case-insensitively, so a group the user made by that name is reused). The group is the
   *  user's from then on: renaming or deleting it is theirs, and this call never does
   *  either. A name a built-in tier uses, or a reserved one, refuses. Not available on a
   *  replica. */
  ensurePinGroup(label: string): Promise<PinGroup>
}

/** What `keepInPlugin` changed. A task already as asked is in neither list. */
export interface TaskKeepResult {
  changed: string[]
  skipped: Array<{ id: string; reason: 'missing' | 'other-plugin' }>
}

/** A custom tier on the pinned board. */
export interface PinGroup {
  /** `ct_` + 8 characters, stable across renames. */
  id: string
  label: string
}

export interface TaskFilingInput {
  id: string
  /** Plain tags, added to the ones the task has at write time. */
  addTags?: string[]
  /** Tags to take off; one the task does not carry is ignored. Removals apply before
   *  additions, so one item can swap a tag for another. */
  removeTags?: string[]
  title?: string
  /** File only if the task is still in this project (what you planned from). */
  expectProject?: string
  /** Rename only if the title is still this one; the rest of the item still applies. */
  expectTitle?: string
  /** `fileIntoProject` only: a task already in the project leaves its folder too. */
  topLevel?: boolean
  /** Where the task is pinned. A tier (`focus`, `satellite`, `wait` (Parked), or a pin
   *  group id) pins an open task there: one not pinned yet joins the pinned order at the
   *  bottom (or the top, see `pinAt`), one pinned elsewhere moves tier and keeps its place
   *  in the order. `null` unpins. Omitted, pins are left alone. A completed task is never
   *  pinned; an unknown tier refuses the call. Decide for yourself when a pin is yours to
   *  move: Walnut does not know whether the user placed it. */
  pinTier?: string | null
  /** The pin's place in the pinned order, with `pinTier`. `bottom` follows the user's own
   *  pins, `top` leads them; item order is kept either way, so a batch filed newest-first
   *  ends with its newest item on top. A new pin goes to the bottom when this is omitted,
   *  and a pin that already exists keeps its place unless this is given (so a plugin can
   *  re-sort pins it owns). */
  pinAt?: 'top' | 'bottom'
  /** Set when the work really began (ISO 8601, not in the future), for a task whose
   *  `createdAt` is only when Walnut first saw it: an imported run of a ticket opened a
   *  week earlier sorts and filters by the ticket's date once this is set. Ignored when it
   *  is not a valid time. */
  createdAt?: string
}

export interface TaskFilingResult {
  /** Tasks this call changed. */
  filed: string[]
  skipped: Array<{ id: string; reason: 'missing' | 'synced' | 'rejected' | 'changed' }>
}

/** A host from Settings, Hosts, or this machine. */
export interface HostInfo {
  /** The host's name in Settings, Hosts. This machine is `__local__`. */
  alias: string
  label?: string
  local: boolean
  /** False when the user hid the host from the session path picker. */
  enabled: boolean
  /** True on a machine that runs no session (the controller of a cluster of task pods, a pod that
   *  only runs tests): scripts of many tasks may run there under one account, so a plugin that sets
   *  up each new machine leaves no key on it. Absent on every other host, and on a Walnut older
   *  than 2027-01-01. */
  noSessions?: true
  hostname?: string
  user?: string
  port?: number
  /** What the host runs, in the names release builds use, so a plugin picks the right binary
   *  without running uname: from what Walnut already knows (this machine's own, the host's last
   *  probe or preflight). `get` asks a connected host Walnut has not heard yet (at most 5 s);
   *  null while unknown (a host that never connected). Absent on a Walnut older than 2026-11-20. */
  platform?: HostPlatform | null
  /** The ports of this Walnut's own loopback that `net.hub_ports` or a plugin's grant
   *  (`allowHubPort`) opens to this host (hub forwards), each with whether the host's forward is
   *  up, when it last connected and who allowed it. Absent when none is open to the host. */
  hub?: HostHubPort[]
  /** The host's own hub forwards file, as its daemon named it (with `hub`, once its daemon
   *  answered): the file a plugin writes there with `run` to name the host's forwards. */
  hubForwardsFile?: string
}

/** A host's operating system and processor, as Go and most release builds name them. */
export interface HostPlatform {
  /** `darwin`, `linux`, `windows`, or the host's own word for another. */
  os: 'darwin' | 'linux' | 'windows' | (string & {})
  /** `arm64`, `amd64`, `386`, `arm`, or the host's own word for another. */
  arch: 'arm64' | 'amd64' | '386' | 'arm' | (string & {})
}

/** Who allowed a host on a hub port: config.yaml (`net.hub_ports`) or a plugin's grant. */
export type HubPortAllowance = { kind: 'config' } | { kind: 'plugin'; pluginId: string }

/** One port of this Walnut's loopback a host reaches through its hub forward. */
export interface HostHubPort {
  /** The port on this Walnut's 127.0.0.1. */
  port: number
  /** Walnut's link to the host is up. */
  linked: boolean
  /** The host's own forward to this port, as its daemon says; null while not known. `waiting`
   *  says why it does not listen although nothing is wrong (no link of Walnut's would take its
   *  connections, so its port refuses them); null from an older daemon. */
  forward: { localPort: number; listening: boolean; error: string | null; waiting: string | null } | null
  /** The host's Walnut daemon is older than hub forwards: it needs an update first. */
  needsUpdate: boolean
  /** Who allowed the host on this port (both when config.yaml lists it and a plugin granted it).
   *  Absent on a Walnut older than 2026-11-20, where only config.yaml could. */
  allowedBy?: HubPortAllowance[]
  /** Linked and the host's forward listens: a connection there reaches this port now. */
  up: boolean
  /** Streams of the host open to the port now, opened and refused since this server started. */
  active: number
  opened: number
  refused: number
  /** When a stream of the host last reached the port, in ms since the epoch. */
  lastConnectedAt: number | null
  lastRefusedAt: number | null
  lastError: string | null
}

export interface HostRunInput {
  /** A POSIX sh script, fed to `sh -s` on stdin. At most 1 MB. */
  script: string
  /** Positional arguments ($1, $2, …), passed as literal strings: no quoting needed. */
  args?: string[]
  /** Default 60 s, at most 10 minutes. */
  timeoutMs?: number
  /** Stdout past this ends the run with `truncated`. Default 8 MB, at most 64 MB. */
  maxOutputBytes?: number
}

export interface HostRunResult {
  /** The script's exit code; null when it never ran to an exit (timeout, cap, spawn failure). */
  code: number | null
  stdout: string
  /** The last 4,000 characters. */
  stderr: string
  timedOut: boolean
  truncated: boolean
}

export interface HostPushInput {
  /** A file in your plugin's own data dir (`walnut.storage.dataDir`): a path relative to it, or
   *  an absolute one inside it. A path that leads out of it (`..`, a link) is refused. */
  file?: string
  /** The file's bytes instead of `file` (give exactly one). */
  bytes?: Uint8Array
  /** Where it lands on the host: a file path (not a folder), absolute or `~/...`. Missing
   *  folders are made. */
  to: string
  /** Its permission bits, 0 to 0o777: 0o755 for a program. Default 0o644. */
  mode?: number
  /** Default 10 minutes, at most an hour. */
  timeoutMs?: number
}

export interface HostPushResult {
  /** Where it landed, as the host resolves it (the real paths of its folders). */
  path: string
  bytes: number
  /** The sha256 of what landed, checked by the host before it replaced anything. */
  sha256: string
  mode: number
  /** A file was there and was replaced. */
  replaced: boolean
}

export interface HostService {
  /** This machine first, then every host in Settings, Hosts. */
  list(): Promise<HostInfo[]>
  get(alias: string): Promise<HostInfo | null>
  /** Run a short script on a host: on another host through Walnut's link to its daemon, as
   *  host_exec runs a command (a host on the host network works like an SSH one; it never
   *  prompts), directly for this machine. The only output is what comes back; a host Walnut
   *  cannot reach now, or one that could not run it, is `code` 255 with the reason in `stderr`;
   *  on another host stdout is kept up to 12 MB.
   *  Throws for a host Walnut does not know. Not available on a replica. */
  run(alias: string, input: HostRunInput): Promise<HostRunResult>
  /** Put one file (at most 256 MB) onto a host, through Walnut's link to its daemon as host_copy
   *  does (no port, no ssh of yours): in parts, its size and sha256 checked there, then given
   *  `mode` and renamed over `to` in one step, so `to` is the old file or the whole new one,
   *  never a part. `__local__` works too. Never writes credentials (~/.ssh, ~/.aws, ...), Walnut's
   *  own data, a host's hub forwards file, or a place macOS guards on a Mac (Desktop, Documents,
   *  Downloads, ...); a Windows host is refused (`unsupported_platform`). Rejects
   *  with an Error whose `code` says why (`host_offline` for a host Walnut cannot reach now, at
   *  most 15 s after the call; `protected_path`, `may_prompt`, `outside_data_dir`,
   *  `is_directory`, `too_large`, `checksum_mismatch`, `busy`, ...); a failure leaves `to` as it
   *  was. At most 2 pushes of a plugin at once; stopped when your plugin stops. Not available on
   *  a replica. Absent on a Walnut older than 2026-11-20: check it exists. */
  push?(alias: string, input: HostPushInput): Promise<HostPushResult>
  /** Let `alias`'s hub forward reach `port` on this Walnut's 127.0.0.1, as your plugin's grant
   *  (docs/reference/host-network.md, "Reaching a port on the primary"), with no edit of
   *  config.yaml. Only a port your manifest declares in `hubPorts`; never Walnut's own ports;
   *  never this machine (`__local__`). In force while your plugin runs (switched off, its grants
   *  stop letting streams in; removed, they are dropped). Resolves whether the grant is new.
   *  The host still names its own forward in its own file (`hubForwardsFile`): write it there with
   *  `run`. Absent on a Walnut older than 2026-11-20. */
  allowHubPort?(alias: string, port: number): Promise<{ added: boolean }>
  /** Take your grant back: the host's next stream to the port is refused (one open now runs to
   *  its end). Resolves whether there was one. */
  revokeHubPort?(alias: string, port: number): Promise<{ removed: boolean }>
  /** Hear each time Walnut's link to a host in Settings, Hosts comes up: its first connect after it
   *  was added, and every reconnect (a restart of either side, a sleep, a network change), so a
   *  plugin sets up a new machine without polling. May fire more than once for one connect: make
   *  the handler idempotent. Only links that come up after the call: at activation, go through
   *  `list()` once for the hosts already connected. Never for this machine; only on the primary.
   *  Released when your plugin stops. Absent on a Walnut older than 2026-11-20. */
  onConnect?(handler: (host: { alias: string }) => void | Promise<void>): Disposable
  /** Hear a host removed from Settings, Hosts for good (a task's pod deleted with its disk, too): take
   *  back what your plugin gave that machine, such as a key. Never for one that is only turned off or
   *  asleep: it comes back. Told once, while your plugin runs: at activation, also compare what you
   *  keep with `list()`, for hosts removed while it did not. Only on the primary. Released when your
   *  plugin stops. Absent on a Walnut older than 2027-01-01. */
  onRemove?(handler: (host: { alias: string }) => void | Promise<void>): Disposable
}

/** Walnut's importer, which files every outside session (one started in a terminal, or by
 *  another tool) as one task under a project per host. */
export interface SessionImportsService {
  /** The tag on every task the importer made and still owns. The first message a person
   *  sends into the session removes it: from then on the task is theirs. */
  readonly tag: string
  /** The project the importer files a host's sessions under ("Imported from <host>"). */
  projectFor(host: string): string
  /** Called after each importer run that changed the board (once per run, not per task). */
  onRun(handler: () => void | Promise<void>): Disposable
  /** Days an imported session may sit idle before the importer completes its task; 0 never. */
  autoCompleteAfterDays(): Promise<number>
  /** Keep the importer's lifecycle on imported tasks you file into `project`: one still
   *  carrying `tag` (nobody has written to it) is completed once its session has been idle
   *  `autoCompleteAfterDays()`, exactly as in the importer's own project. Without it, moving
   *  an import out takes it out of that sweep. Released when your plugin stops. */
  extendTo(project: string): Disposable
  /** The importer files only sessions a person started (a terminal, the desktop app, an IDE);
   *  a program's runs (`claude -p`, an Agent SDK app) are that program's work and stay out. A
   *  plugin that owns such a program names its runs here: these session ids on `host` (an alias
   *  from the hosts settings, `__local__` for this machine) are filed like any import, under
   *  `projectFor(host)` with `tag`, on the importer's next run. Each call replaces your earlier
   *  list for that host, so pass every run you still want on the board; ids already on the board
   *  are skipped. Answers how many ids it kept (malformed ones are dropped). An older Walnut has
   *  no `include` and imports program runs itself. Released when your plugin stops. Such a task also
   *  carries `walnut:program-run`: it is your program's work, so with nothing really asked it reads
   *  Waiting on that program (never "to read" or Needs you), filed read, and no VP or Main hears its
   *  turns; the first message anyone sends into the session removes both tags. */
  include(host: string, sessionIds: string[]): number
}

/** shown: the pill reads the whole tag; value: only the text after its key (a ticket id without
 *  `ticket:`), the whole tag in its tooltip; hidden: no pill. */
export type TagDisplay = 'shown' | 'value' | 'hidden'

export interface TagDisplayRule {
  /** One tag, or `<key>:*` for every tag starting `<key>:`. */
  pattern: string
  display: TagDisplay
  source: 'builtin' | 'default' | 'user' | 'plugin'
  pluginId?: string
  pluginName?: string
}

/** How a task's tags show as pills. Every tag is key:value (Walnut stores a plain word as
 *  `label:<word>`) and stays an ordinary tag (searched, filtered, editable); showing is display
 *  only. */
export interface TagService {
  /** How your own tags show by default, for one tag or `<key>:*`. The user's rule for the same
   *  tags wins; `walnut:*` is Walnut's own. An older Walnut knows only shown and hidden and throws
   *  on value: catch it and set shown instead. Released when your plugin stops. */
  setDefaultDisplay(pattern: string, display: TagDisplay): Disposable
  /** Every rule in force: Walnut's, the user's, and plugin defaults. */
  displayRules(): Promise<TagDisplayRule[]>
  /** What a pill of your own tags opens, for one tag or `<key>:*`: an http(s) URL with `{value}`
   *  where the tag's value goes (URL-encoded), like `https://tracker.example.com/{value}` for
   *  `ticket:*`. The user's link for the same tags wins (their empty link means none). Absent on
   *  a Walnut older than 2026-10: check it exists before calling. Released when your plugin stops. */
  setDefaultLink?(pattern: string, link: string): Disposable
  /** Every link in force: the user's, then plugin defaults. */
  linkRules?(): Promise<TagLinkRule[]>
}

export interface TagLinkRule {
  /** One tag, or `<key>:*`. */
  pattern: string
  /** A URL with `{value}`; the user's `''` means no link. */
  link: string
  source: 'user' | 'plugin'
  pluginId?: string
  pluginName?: string
}

export interface ConfigService {
  get<T extends Record<string, unknown> = Record<string, unknown>>(): Promise<T>
  patch(partial: Record<string, unknown>): Promise<void>
  onChange(handler: (config: Record<string, unknown>) => void | Promise<void>): Disposable
}

export interface PluginNotice {
  title: string
  body?: string
  severity?: 'info' | 'success' | 'warning' | 'error'
  dedupKey: string
  taskId?: string
  sessionId?: string
  /**
   * `error()` only: true when only the person can fix it (sign in again, finish setup).
   * Such an error toasts and stays in the notification center. Without it the error is
   * Walnut's to retry and is listed in Settings > Walnut Health, never shown as a toast.
   */
  needsYou?: boolean
}

/**
 * One button on a notice: exactly one of `op` or `dialog`, both LOCAL names owned by
 * your plugin. An op POSTs `args`; a dialog opens your `target: 'dialog'` slot.
 * Notice args are stored with the notice: pass identifiers, never passwords or codes.
 */
export type PluginNoticeAction = {
  label: string
  args?: Record<string, unknown>
  /**
   * Epoch milliseconds: the button means something only until then (a break's "End break" at
   * the break's end). Past it the console leaves the button out and the notice reads as history.
   */
  expiresAt?: number
} & (
  | { op: string; dialog?: never }
  | { dialog: string; op?: never }
)

/**
 * `kind: 'reminder'` is a timed prompt for the human (a stand-up nudge, a focus block
 * ending): it toasts for two minutes, plays a soft chime, and raises a browser
 * notification when the tab is hidden, none of which happens in quiet mode. Re-firing a
 * reminder under the same dedupKey REPLACES the previous one (it alerts again). The
 * default kind, 'skill', keeps first-write-wins: a key still in the feed is a no-op.
 */
export interface PluginNotifyInput extends PluginNotice {
  kind?: 'skill' | 'reminder'
  /**
   * `kind: 'reminder'` only: revise the reminder still in the feed under this dedupKey in place
   * (new title, body, buttons) without alerting again: the same notice, changed (a break that got
   * longer moves its "End break" expiresAt). Does nothing when the person already dismissed it.
   * An older Walnut ignores the flag and re-fires the reminder (it alerts again).
   */
  update?: boolean
  /** At most three, primary first. */
  actions?: PluginNoticeAction[]
}

/** One reason Walnut is quiet. `until` and `since` are epoch milliseconds. */
export interface QuietHold {
  /** `user` (the human's toggle) or `plugin:<pluginId>`. */
  source: string
  until?: number
  reason?: string
  since: number
  /** When the outside state the hold follows began (QuietInput.outsideSince). */
  outsideSince?: number
}

/**
 * Walnut-level do not disturb. `active` while any hold is live. `allowPermissions` is true
 * unless a live hold turned it off: a permission prompt blocks an agent, so it still
 * toasts during quiet by default. The same shape arrives as the `quiet:changed` event.
 */
export interface QuietState {
  active: boolean
  allowPermissions: boolean
  holds: QuietHold[]
}

export interface QuietInput {
  /** Epoch ms. Absent = until you clear it, or until your plugin is disabled or reloaded. */
  until?: number
  /**
   * For a hold with no `until` that follows a state outside Walnut (a macOS Focus): epoch ms when
   * that state began. Walnut then holds the person's phone pushes for it at most 12 hours from
   * then, so a Focus left on for days does not silence the phone for days; the hold itself (quiet
   * on this machine) stays. Leave it out for a hold the person started in your plugin.
   */
  outsideSince?: number
  reason?: string
  /** Default true. */
  allowPermissions?: boolean
  /**
   * Task ids this hold lets through (their subtasks too): a focus block on one task keeps the
   * rest quiet and lets that task's replies and pushes reach the person. Honoured while the
   * person has focus spaces on (experimental `focus_workspace`); otherwise the hold silences
   * every task, as before.
   */
  allowTasks?: string[]
  /**
   * With `allowTasks`: also show only those tasks in the person's windows (a focus space of
   * them, ending with this hold), while focus spaces are on. Never takes the place of a focus
   * space the person chose themselves.
   */
  showOnly?: boolean
}

/** The focus space the person is in, as your App should treat it. */
export interface PluginFocus {
  /** The saved space, when the focus is one: key your own per-space state by it. */
  spaceId?: string
  name: string
  /** What the focus shows: project names and task ids (their subtasks too). */
  scope: { projects?: readonly string[]; tasks?: readonly string[] }
  /**
   * How your App works in it: `isolated` (fresh: keep your own state under `spaceId`), `inherit`
   * (the same data and sessions as Main), `off` (your App is hidden there). From the space's own
   * choice, else your manifest's `focusSpaces` (`scoped` reads `isolated`, `shared` reads
   * `inherit`, none reads `off`).
   */
  mode: 'inherit' | 'isolated' | 'off'
}

export interface FocusService {
  /** null when the person is in no focus space, or focus spaces are off. */
  current(): Promise<PluginFocus | null>
}

/** Your plugin's ONE quiet hold (source `plugin:<pluginId>`). `set` replaces it. */
export interface QuietService {
  get(): Promise<QuietState>
  set(input?: QuietInput): Promise<void>
  clear(): Promise<void>
}

export interface NotificationService {
  notify(notice: PluginNotifyInput): Promise<void>
  error(notice: PluginNotice): Promise<void>
  recover(): Promise<void>
  /** Remove your notice by the dedupKey you gave `notify`. Resolves even when it is already gone. */
  dismiss(dedupKey: string): Promise<void>
  readonly quiet: QuietService
}

// ── Sidebar status items ──
//
// A small live item at the bottom of the console's left rail, above Voice: a ring that
// counts down (or fills up) on its own, a short label, and a popover with a few buttons.
// It is DATA, not a component: the host draws it, ticks the ring from `timer` without any
// message from the plugin, and removes it when the plugin is disabled, reloaded or
// uninstalled. Publish what is true now; call `set` again when it changes.

/** `neutral` is the quiet default; `warning` is for "this needs you now". */
export type StatusItemTone = 'neutral' | 'accent' | 'success' | 'warning'

/** Drawn in the ring's centre instead of the minutes left. */
export type StatusItemGlyph = 'check' | 'alert' | 'stand' | 'pause'

export interface StatusItemTimer {
  /** Epoch ms. */
  startedAt: number
  /** Epoch ms, after `startedAt`. */
  endsAt: number
  /** `drain` (default) empties the ring as time runs out; `fill` fills it up. */
  mode?: 'fill' | 'drain'
}

/** A popover button. `op` is one of YOUR ops by its local name; the host prefixes it. */
export interface StatusItemAction {
  label: string
  op: string
  args?: Record<string, unknown>
  /** The one filled button. At most one action may set it. */
  primary?: boolean
}

export interface StatusItemState {
  /**
   * The rail label and the popover title, at most 80 characters. `{remaining}` is
   * replaced with the live time left on `timer` ("12 min", "1 h 5 min"), so
   * `'Stand up in {remaining}'` stays current without another `set`.
   */
  title: string
  /** One line under the title in the popover, at most 200 characters. */
  detail?: string
  tone?: StatusItemTone
  /** Without one, the ring is drawn full. */
  timer?: StatusItemTimer
  glyph?: StatusItemGlyph
  /** At most three, primary first. */
  actions?: StatusItemAction[]
  /** Local id of your App that the popover's footer link opens. Default: your first App. */
  app?: string
}

export interface StatusItemHandle extends Disposable {
  /** Show the item, or replace what it shows. Throws on an invalid state. */
  set(state: StatusItemState): void
  /** Hide it until the next `set`. */
  clear(): void
}

export interface UiService {
  /**
   * One status item per `id` (1-40 of `a-z 0-9 - _`), at most two per plugin. `order`
   * sorts items from different plugins, lower first (default 500).
   */
  statusItem(options: { id: string; order?: number }): StatusItemHandle
}

// ── Presence and quiet events ──
//
// `walnut.events.on(name, handler)` delivers these to a server entry. They are what a
// timer plugin (a stand-up reminder, a pomodoro) reads instead of polling the time
// routes: the human's attention arrives as it is banked, and Walnut's quiet state
// arrives as it changes. Names are stable; `event.data` has the shape named here.

/**
 * `'time:banked'`: attention the console (or the phone app) just recorded. Each record is a
 * window the person was interacting, `ts` its ISO start. `kind` is `session`, `chat` or
 * `triage`; `source` is absent for the browser and `ios` for the phone. Agent time never
 * arrives here. Fired per heartbeat batch, roughly once a minute while someone is present.
 */
export interface TimeBankedEvent {
  records: Array<{
    ts: string
    durationMs: number
    kind: string
    source?: string
    taskId?: string
    sessionId?: string
  }>
}

/**
 * `'time:outside'`: attention in another Mac app, from the optional frontmost-app sampler
 * (off until the user turns it on in the Time App). Aggregated to at most one event per
 * 30 seconds; a locked screen or an idle stretch never arrives.
 */
export interface TimeOutsideEvent {
  ts: string
  durationMs: number
  bundleId?: string
  idleSecs?: number
}

/** `'quiet:changed'`: the full QuietState, whenever any hold starts, changes or ends. */
export type QuietChangedEvent = QuietState

// ── Session hook contexts ──
//
// The shape `registry.hook` handlers receive for the turn points. Typed here so a plugin
// that waits for a natural pause (a turn ending) does not have to sniff fields. Every
// context carries the session; a turn end carries `result`, a failure carries `error`.

export interface PluginSessionHookContext {
  sessionId: string
  taskId?: string
  /** ISO time the hook fired. */
  timestamp: string
}

/** `onTurnStart`: the first response after a send. */
export interface PluginTurnStartContext extends PluginSessionHookContext {
  turnIndex: number
}

/** `onTurnComplete`: the turn ended cleanly. `result` may be empty when the text is unknown. */
export interface PluginTurnCompleteContext extends PluginSessionHookContext {
  result: string
  turnIndex: number
  totalCost?: number
  duration?: number
}

/** `onTurnError`: the turn failed. */
export interface PluginTurnErrorContext extends PluginSessionHookContext {
  error: string
}

/** One tappable decision on a letter. Buttons are what make a letter a question. */
export interface LetterActionInput {
  id: string
  label: string
  description?: string
}

/** One machine's sign-in a letter asks the person to renew (`LetterSendInput.credential_ask`). */
export interface LetterSignIn {
  /** The machine that holds the credential, where the renewal runs; `__local__` is the one Walnut runs on. */
  host: string
  kind: 'ssh-certificate' | 'login-cookie' | 'login'
  /** When the sign-in runs out, in epoch milliseconds, if known. */
  expiresAt?: number
  /** What stops then, a noun phrase of at most 120 characters: the sign-in card says it first, with the time. */
  stops?: string
}

export interface LetterSendInput {
  subject: string
  /** The document. Exactly one of `markdown` or `html`. */
  markdown?: string
  html?: string
  /** A short plain preview for the envelope row and the phone push. Derived when absent. */
  text?: string
  /** Present makes this a decision the human must answer; absent makes it a document. */
  actions?: LetterActionInput[]
  items?: InboxLetterItem[]
  taskRefs?: string[]
  pin?: boolean
  /**
   * A document (no `actions`) reaches the inbox only when it is a report the person set up or asked
   * for: a digest they turned on, a "send it now". Say so with `true`. Without it the letter
   * becomes a notice of your plugin in the notification center (same subject and preview; a tap
   * opens the first of `taskRefs`), and `send` answers `outcome: 'notice'`. A new-message count
   * or an FYI is a notice. Ignored on a letter with actions.
   */
  userAsked?: boolean
  /**
   * A letter that asks the person to sign in names the machine and what to renew (up to 8 more
   * machines in `also`), so one sign-in is one letter: it joins an open one about the same machine
   * (`LetterSendResult.joined`). Walnut never reads this from the words: without it the letter
   * stands alone. An older host ignores it.
   */
  credential_ask?: LetterSignIn & { also?: LetterSignIn[] }
}

/** Where a sent letter went. Absent fields on an older host: it was a letter. */
export interface LetterSendResult {
  /** The letter's id; empty when it became a notice. */
  letterId: string
  /** `letter`: in the inbox. `notice`: a document nobody asked for, in the notification center instead. */
  outcome?: 'letter' | 'notice'
  /** The notice's id, when it became one. */
  noticeId?: string
  /**
   * Set when no new letter was made: this ask joined an open letter asking the same thing (one
   * machine's sign-in is asked in one letter). `letterId` is then that letter's id. When `yours` is
   * false it is another sender's letter: its answer goes to that sender, not to your `onAnswered`.
   * Absent on an older host.
   */
  joined?: { letterId: string; yours: boolean; sentBy: string; turnAdded: boolean }
}

export interface LetterAnswerRecord {
  actionId: string
  label: string
  freeText?: string
  at: number
}

export interface LetterState {
  letterId: string
  subject: string
  actions: LetterActionInput[]
  /** Present once the letter has been answered, which can happen exactly once. */
  answered?: LetterAnswerRecord
}

export interface LetterAnsweredEvent {
  letterId: string
  actionId: string
  label: string
  freeText?: string
  answeredAt: number
  /** Which edge recorded it. `'plugin'` is your own `withdraw`. */
  source: 'web' | 'phone' | 'relay' | 'plugin'
  pluginId?: string
}

/**
 * Letters: ask the one human a question, wherever they are, and hear the answer back.
 *
 * A letter is a document in the human inbox with optional one-tap actions, rendered by the
 * console and by the phone. It is the host's approval object: a plugin that must not act
 * without a human decision sends a letter with actions and does nothing until `onAnswered`
 * fires. There is no origin session behind a plugin letter, so that event is the return path.
 *
 * At most 30 letters per plugin per minute; over that, `send` rejects with a plain-words
 * error. A letter badges the bell and pushes to the phone, so roll a batch into one letter.
 * The inbox holds only what needs the person: a decision (actions) or a report they asked for
 * (`userAsked`); any other document becomes a notice (`LetterSendInput.userAsked`).
 */
export interface LettersService {
  /**
   * Whether a step you would ask about waits for the person now: their one Approvals switch
   * (Settings, off by default). `false`: do the step now, record it where they read it later, and
   * send no approval letter. Absent on a host older than the switch: ask (`?.() ?? true`).
   */
  asksPerson?(): Promise<boolean>
  /**
   * List a step that went ahead because approvals are off (a post, a send) where the person reads
   * what went ahead unasked (Settings, General). One plain sentence in `what`, the sent text in
   * `detail`. Absent on an older host: skip it. Never throws.
   */
  recordUnasked?(input: { what: string; detail?: string }): Promise<void>
  /**
   * Whether an outward text looks personal or sensitive (promotion, performance, pay, health,
   * immigration, family, a job search): ask the person even with the switch off, with the reason
   * at the top of the letter. Null: nothing found. Absent on an older host: skip it.
   */
  sensitiveHold?(text: string): Promise<{ reason: string } | null>
  send(input: LetterSendInput): Promise<LetterSendResult>
  /** Add a turn to the letter's thread, so the human sees what happened after they answered. */
  reply(letterId: string, input: { markdown?: string; html?: string; text?: string; items?: InboxLetterItem[] }): Promise<void>
  /**
   * Take the question back: the letter is answered server-side with the action id
   * `withdrawn` and your note, and nothing is delivered. Use it the moment the thing the
   * letter asked about changes, so a stale approval can never be tapped. Idempotent on a
   * letter the human already answered.
   */
  withdraw(letterId: string, input: { note: string }): Promise<void>
  /** The letter's current state, with no document read. `null` when the id is unknown. */
  get(letterId: string): Promise<LetterState | null>
  /** Answers to letters THIS plugin sent, and nothing else. */
  onAnswered(handler: (event: LetterAnsweredEvent) => void | Promise<void>): Disposable
}

export type OpResult<T = unknown> =
  | { ok: true; result: T }
  /** A refusal carries the `code` and `status` it was thrown with; `message` opens with `Walnut API error (<code>): `. */
  | { ok: false; message: string; code?: string; status?: number }

export interface OpSummary {
  name: string
  title: string
  readonly: boolean
  /**
   * `'core'` for a built-in op, otherwise the id of the plugin that declared it.
   * Always present from a server-side `walnut.ops.list()`; absent only when a web
   * App's list came through the cloud relay from a primary too old to send it.
   */
  owner?: string
}

export interface OpsService {
  call<T = unknown>(name: string, args?: Record<string, unknown>): Promise<OpResult<T>>
  unwrap<T>(result: OpResult<T>): T
  list(): Promise<OpSummary[]>
}

/**
 * A capability another plugin can call: a plain object whose own properties are all
 * functions. Not a class instance, an EventEmitter or a Promise — a consumer's handle is
 * resolved per key, per access, so anything carrying identity or internal state would go
 * stale the moment you republished it. Close over your state in the functions instead.
 */
export type ServiceApi = Record<string, (...args: any[]) => unknown>

export interface ServiceChange {
  /** `<publisherPluginId>:<name>`, or `core:<name>` for a host capability. */
  key: string
  pluginId: string
  action: 'published' | 'replaced' | 'removed'
}

/**
 * Services are how a plugin builds on another plugin. The publisher exports the api's TYPE
 * from its own `api.ts` and the consumer takes it as an `import type`, so the shape travels
 * at build time only and never through this package: Walnut's kernel does not know what a
 * mail or a calendar looks like, and it must stay that way.
 *
 * Everything here is SYNCHRONOUS, deliberately. A plugin that declared `dependencies` in
 * its manifest is loaded after those plugins activated, so a declared service is already
 * there when your `activate` runs; an awaitable `get` could only ever wait for something
 * that is never coming.
 *
 * `get` returns a live handle, not a snapshot: hold it for the plugin's lifetime, and it
 * follows the publisher through a republish or a reload. Once the publisher is gone, every
 * property access throws instead of answering `undefined`.
 */
export interface ServicesService {
  /**
   * Publish `api` as `<yourPluginId>:<name>`. `name` matches `/^[a-z0-9][a-z0-9_-]*$/` and
   * may not contain `:`; the host owns the prefix, so two plugins can never collide.
   * Publishing the same name twice replaces the earlier value. Publish synchronously inside
   * `activate`, so a plugin that depends on you can call the service during its own.
   *
   * The constraint says "every property of `api` is a function", which an `interface` and a
   * `type` alias both satisfy. The class-instance and thenable cases it cannot express are
   * refused at runtime.
   */
  publish<T extends Record<keyof T, (...args: any[]) => unknown>>(name: string, api: T): Disposable
  /**
   * A LAZY live handle to `key`: nothing is resolved until you call a method, so you may
   * take one for a key a peer publishes later in its own `activate`. Throws when your
   * manifest does not declare the publishing plugin in `dependencies`, because a declared
   * dependency is what makes the load order a guarantee. `core:` keys are exempt: those are
   * gated by `engines.walnut`.
   */
  get<T = ServiceApi>(key: string): T
  /**
   * Like `get`, and it additionally asserts that a publisher exists right now, so a typo'd
   * key throws inside your `activate` instead of at the first call. The name to use when the
   * point is "I declared this dependency, hand it over".
   */
  require<T = ServiceApi>(key: string): T
  /**
   * The plugin id of whoever is calling the service method you are running RIGHT NOW, or
   * `undefined` when the host called you or when nobody is inside a service call.
   *
   * Only meaningful inside the SYNCHRONOUS body of one of your own published methods. The
   * host sets it for the duration of `method.apply` and restores the previous value straight
   * after, so a nested service call sees its own caller and an `await` inside your method
   * loses it: read it on the first line and keep the value.
   *
   * What it is for: a capability plugin that hands out registrations (a provider, a source, a
   * transport) can record WHO registered each one, so it can drop them when that plugin goes
   * away instead of keeping a row it cannot attribute to anybody.
   */
  caller(): string | undefined
  /** Told when any service is published, replaced or removed, including your own. */
  onChange(handler: (change: ServiceChange) => void | Promise<void>): Disposable
}

export interface PluginEvent<T = unknown> {
  name: string
  data: T
  timestamp: number
  traceId?: string
  source?: string
}

export interface EventApi {
  on(
    names: string | string[],
    handler: (event: PluginEvent) => void | Promise<void>,
  ): Disposable
  emit(name: string, data: unknown): void
}

export interface PluginRequest {
  method: string
  path: string
  query: Record<string, string | string[]>
  headers: Record<string, string>
  /** Present on hosts that cancel streams when the browser disconnects. */
  signal?: AbortSignal
  json<T = unknown>(): Promise<T>
  text(): Promise<string>
}

export interface PluginReply {
  status?: number
  headers?: Record<string, string>
  json?: unknown
  text?: string
  /** Binary response or lazy byte chunks; available on hosts with http.streams === true. */
  body?: Uint8Array | AsyncIterable<Uint8Array>
  /** Deadline for lazy response chunks. Default 60 seconds, maximum ten minutes. */
  timeoutMs?: number
}

export type PluginRouteHandler = (request: PluginRequest) => PluginReply | Promise<PluginReply>

export interface PluginFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
  timeoutMs?: number
  /**
   * One stable key of this logical send (a task id, a message key). Where the plugin's backend runs
   * on another machine than Walnut's leader, the leader counts each write under it once and a write
   * with none is refused there; everywhere else it is ignored. Older hosts ignore it too.
   */
  sendId?: string
}

export interface PluginFetchResponse {
  ok: boolean
  status: number
  headers: Record<string, string>
  text(): Promise<string>
  json<T = unknown>(): Promise<T>
}

export interface HttpService {
  /** Feature-detect before returning binary or streamed route bodies. */
  readonly streams?: boolean
  route(method: string, path: string, handler: PluginRouteHandler): Disposable
  fetch(url: string, init?: PluginFetchInit): Promise<PluginFetchResponse>
}

export type SqlValue = string | number | bigint | Uint8Array | null
export type SqlParams = Record<string, SqlValue> | SqlValue[]

export interface SqlRunResult {
  changes: number
  lastInsertRowid: number | bigint
}

export interface SqlStatement {
  sql: string
  params?: SqlParams
}

export interface PluginDatabase {
  exec(sql: string): Promise<void>
  run(sql: string, params?: SqlParams): Promise<SqlRunResult>
  get<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined>
  all<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]>
  migrate(migrations: Array<{ version: number; sql: string }>): Promise<number>
  /**
   * Runs every statement with `run`, in order, inside ONE transaction, and answers one
   * result per statement. Any failure rolls the whole batch back and rejects with an
   * error naming the zero-based index of the failing statement. No other call of this
   * plugin runs in the middle of a batch. A later statement may read an earlier one's
   * row id with SQLite's `last_insert_rowid()`. An empty array answers `[]`.
   */
  batch(statements: SqlStatement[]): Promise<SqlRunResult[]>
}

/**
 * A file area beside the machine-local storage: `walnut.storage.files` (synced) or
 * `walnut.storage.tmp` (scratch). Each is declared in manifest.json under `storage`;
 * an undeclared area throws on use. Names are relative paths inside the area; `..`
 * and absolute paths are refused, and in the synced area hidden names and
 * node_modules/ folders too.
 */
export interface PluginFileArea {
  /** The area's absolute folder, to hand a path to a session or a tool. Write through the methods: they keep the rules. */
  readonly dir: string
  readText(name: string): Promise<string | null>
  writeText(name: string, value: string): Promise<void>
  readJson<T>(name: string, fallback: T): Promise<T>
  writeJson(name: string, value: unknown): Promise<void>
  delete(name: string): Promise<void>
  list(prefix?: string): Promise<string[]>
}

/**
 * `WALNUT_HOME/plugin-files/<id>/`: small text files that ride the data folder's git to
 * every box and the backup. Text only, with a lower-case extension (.md .markdown .txt
 * .json .yaml .yml .csv .toml), at most 1 MiB a file, 1,000 files, and 5 MiB in all
 * unless `storage.files.maxBytes` asks for up to 20 MiB. A write is kept at once and
 * read back at once, but reaches the folder (and git) at most once every five minutes,
 * and when the plugin stops. Read-only on a replica.
 */
export interface SyncedFileArea extends PluginFileArea {
  /** Publish pending writes now instead of within five minutes; at most once a minute (a sooner call waits for the minute). */
  flush(): Promise<void>
}

export interface StorageService {
  /** Machine-local: `WALNUT_HOME/plugin-data/<id>/`, never in git, any size and format. */
  readonly dataDir: string
  readJson<T>(name: string, fallback: T): Promise<T>
  writeJson(name: string, value: unknown): Promise<void>
  updateJson<T>(name: string, fallback: T, update: (current: T) => T | Promise<T>): Promise<T>
  readText(name: string): Promise<string | null>
  writeText(name: string, value: string): Promise<void>
  delete(name: string): Promise<void>
  list(prefix?: string): Promise<string[]>
  readonly database: PluginDatabase
  /** Synced text files (manifest `"storage": { "files": true }`). */
  readonly files: SyncedFileArea
  /** Scratch, never in git, removed after `storage.tmp.ttlHours` (24 by default) (manifest `"storage": { "tmp": true }`). */
  readonly tmp: PluginFileArea
}

/** One entry of `walnut.notes.list`: a note (`.md`), another file (an attachment) or a folder. */
export interface NoteEntry {
  /** Vault-relative, forward slashes; a note keeps its `.md`. */
  path: string
  type: 'note' | 'file' | 'folder'
  size?: number
  modifiedAt?: string
}

/**
 * The person's notes vault (`WALNUT_HOME/notes`), for a plugin that brings notes in from
 * somewhere else or keeps a folder of its own. Paths are vault-relative (`Folder/Note.md`; a note
 * path may leave out `.md`); `..` and absolute paths are refused. Writes go through the notes
 * routes' own path, so a note gets its `id` frontmatter stamped, the tree, search and every open
 * editor hear about it, and `expectedHash` refuses to overwrite a note that changed since it was
 * read (`write` then rejects with `code: 'note_conflict'` and `currentHash`) and refuses to bring back
 * a note deleted since it was read (`code: 'note_deleted'`, read it again: it is null). Change only what your
 * plugin made or the person asked it to: everything here is the person's own writing. Absent on an
 * older Walnut: check `walnut.notes` before use. On a replica every write rejects.
 */
export interface NotesService {
  /** The vault's absolute folder, to hand to an AI run (`ai.run` needs.cwd). Write through the methods. */
  readonly dir: string
  /** Every folder, note and file under `folder` (the whole vault when absent), depth first. Hidden names are left out. */
  list(folder?: string): Promise<NoteEntry[]>
  read(path: string): Promise<{ path: string; content: string; hash: string } | null>
  /**
   * `expectedHash`: fail (code `note_conflict`) when the note changed since it was read, or
   * (code `note_deleted`) when it was deleted since: a write naming a hash never recreates a note.
   * `createOnly`: only make a new note; fail (code `note_exists`) when one is already there.
   */
  write(path: string, content: string, options?: { expectedHash?: string; createOnly?: boolean }): Promise<{ path: string; hash: string; id: string; created: boolean }>
  readFile(path: string): Promise<Uint8Array | null>
  /** An attachment beside notes: png, jpg, gif, webp, heic, pdf and office files, at most 50 MB. Other types reject with `code: 'unsupported_type'`. */
  writeFile(path: string, bytes: Uint8Array): Promise<{ path: string }>
  mkdir(path: string): Promise<void>
  /** Rename or move a note or a file; refuses to overwrite. */
  move(from: string, to: string): Promise<void>
  /** Delete the note, file or whole folder at exactly this path (a note by its `.md` path). A missing path is not an error. */
  remove(path: string): Promise<void>
}

export interface SecretService {
  get(name: string): Promise<string | undefined>
  set(name: string, value: string): Promise<void>
  delete(name: string): Promise<void>
  keys(): Promise<string[]>
}

export interface TimerService {
  timeout(handler: () => void | Promise<void>, delayMs: number): Disposable
  interval(handler: () => void | Promise<void>, intervalMs: number): Disposable
}

export interface PluginSyncTask extends Record<string, unknown> {
  id: string
  title: string
  description: string
  summary: string
  priority: TaskPriority
  phase: TaskPhase
  project?: string
  note?: string
  conversation_log?: string
  due_date?: string
  depends_on?: string[]
  parent_task_id?: string
  ext?: Record<string, unknown>
}

export interface PluginSyncPollContext {
  getTasks(): PluginSyncTask[]
  updateTask(id: string, updates: Partial<PluginSyncTask>): Promise<PluginSyncTask>
  addTask(data: Omit<PluginSyncTask, 'id'>): Promise<PluginSyncTask>
  deleteTask(id: string): Promise<void>
  emit(event: string, data: unknown): void
}

export interface PluginSyncPushResult {
  serverTimestamp: string
  ext?: Record<string, unknown>
}

export interface PluginRemoteSyncItem {
  remoteId: string
  title: string
  remoteUpdatedAt: string
  deleted?: boolean
  /** Exists remotely but this pull does not import it: its local twin is kept, never removed. */
  seenOnly?: boolean
  fields: Partial<PluginSyncTask>
}

export interface PluginIntegrationSync {
  createTask(task: PluginSyncTask): Promise<Record<string, unknown> | null>
  deleteTask(task: PluginSyncTask): Promise<void>
  updateTitle(task: PluginSyncTask, title: string): Promise<void>
  updateDescription(task: PluginSyncTask, description: string): Promise<void>
  updateSummary(task: PluginSyncTask, summary: string): Promise<void>
  updateNote(task: PluginSyncTask, note: string): Promise<void>
  updateConversationLog(task: PluginSyncTask, log: string): Promise<void>
  updatePriority(task: PluginSyncTask, priority: TaskPriority): Promise<void>
  updatePhase(task: PluginSyncTask, phase: TaskPhase): Promise<void>
  updateDueDate(task: PluginSyncTask, date: string | null): Promise<void>
  updateProject(task: PluginSyncTask, project: string): Promise<void>
  updateDependencies(task: PluginSyncTask, dependsOn: string[]): Promise<void>
  associateSubtask(parentTask: PluginSyncTask, childTask: PluginSyncTask): Promise<void>
  disassociateSubtask(parentTask: PluginSyncTask, childTask: PluginSyncTask): Promise<void>
  validateContent?(task: PluginSyncTask, field: string, value: string): string | null
  contentRequirement?(field: string): string | null
  pushTask(task: PluginSyncTask): Promise<PluginSyncPushResult>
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
  prepareNewTask?(task: PluginSyncTask, context: { reason: 'created' | 'moved' }): Promise<Partial<PluginSyncTask> | undefined> | Partial<PluginSyncTask> | undefined
  syncPoll(context: PluginSyncPollContext): Promise<void>
  renameProjectRemote?(args: { oldRemoteName: string; newName: string }): Promise<void>
  deleteProjectRemote?(args: { project: string; remoteList?: string; tasks: PluginSyncTask[] }): Promise<
    | { outcome: 'container-deleted' }
    | { outcome: 'grouping-removed'; fallbackProject: string }
  >
  fullPull?(context: PluginSyncPollContext): Promise<PluginRemoteSyncItem[] | undefined | null>
  extractRemoteId?(task: PluginSyncTask): string | undefined
  extractRemoteIdAliases?(task: PluginSyncTask): string[]
  confirmRemoteDeleted?(remoteId: string, remoteList?: string | null): Promise<boolean>
}

/**
 * Where a plugin's link to its account stands. A sync plugin renews its own
 * credentials without a human; the ONE step it cannot do alone is the sign-in,
 * and this is how it hands that step to the console (Settings shows the state
 * and a Sign in button) and to the notification feed (a card with that button
 * when the account must sign in again).
 */
export type PluginConnectionState =
  | 'connected'
  | 'signing-in'
  | 'sign-in-required'
  | 'unreachable'
  | 'not-configured'

export interface PluginSignInPrompt {
  userCode: string
  verificationUri: string
  message?: string
  /** ISO time after which the code is dead and a new sign-in must start. */
  expiresAt: string
  startedAt: string
}

export interface PluginConnectionStatus {
  state: PluginConnectionState
  account?: string
  detail?: string
  /** ISO expiry of the short-lived credential in hand; renewal is automatic. */
  credentialExpiresAt?: string
  /** Present while `state` is 'signing-in'. */
  signIn?: PluginSignInPrompt
  lastFailureAt?: string
}

export interface PluginConnection {
  /** Answer from what you already know; never hit the network here. */
  status(): Promise<PluginConnectionStatus>
  /**
   * Start an interactive sign-in and resolve as soon as the prompt exists; the human
   * finishing it is observed through `status()`. Return the SAME prompt while one is
   * still valid. Omit when the credential is config-only (an API key).
   */
  signIn?(): Promise<PluginSignInPrompt>
}

/**
 * Put `authKind` on an error you throw from a sync method and Walnut reacts to the
 * class, not the text: 'sign-in-required' tells the human once, with a Sign in button;
 * 'unreachable' is retried quietly; 'not-configured' points at Settings.
 *
 * On an error an op's handler throws, 'sign-in-required' answers the caller
 * `sign_in_required` in your words, and Walnut counts it with the sign-in the human is
 * already asked for, never as your tool being broken.
 */
export type PluginAuthFailureKind = 'sign-in-required' | 'unreachable' | 'not-configured'

export interface PluginAuthFailure {
  authKind: PluginAuthFailureKind
  /** The provider's own error code, for the log line. */
  authCode?: string
}

export interface PluginDisplayMeta {
  badge: string
  badgeColor: string
  externalLinkLabel: string
  getExternalUrl(task: PluginSyncTask): string | null
  isSynced(task: PluginSyncTask): boolean
  syncTooltip?(task: PluginSyncTask): string
  languageHint?: string
}

export interface PluginExtIndexSpec {
  source: string
  paths: Array<{ key: string; json: string }>
}

export type PluginMigration = (
  tasks: PluginSyncTask[],
) => PluginSyncTask[] | Promise<PluginSyncTask[]>

export interface PluginToolSpec {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
  /**
   * Your result already frames the outside text it carries (an `<external-content
   * trust="untrusted">` block, as the mail plugin's reads do). Left out, the host frames the
   * whole result as outside data before a model reads it. Ignored by a host older than 2026-11-26.
   */
  framesOwnAnswer?: boolean
  execute(input: Record<string, unknown>, meta?: { toolUseId?: string; source?: string; callerSid?: string; callerKind?: 'person' | 'agent' }): unknown | Promise<unknown>
}

/**
 * An operation ("op") this plugin adds to the host's op catalogue, so anything that calls
 * ops by name can call this one: another plugin's `walnut.ops.call`, this plugin's own web
 * App, and `POST /api/plugin-runtime/<pluginId>/ops/<opName>`. Use it for a stable named
 * capability other code should be able to invoke; use `tool` when the audience is the
 * Personal AI's tool list.
 *
 * `name` is local and lowercase; the host names the op `<normalized_plugin_id>_<name>`, so
 * a plugin called `mail` declaring `search` becomes `mail_search`. A final name that
 * collides with a built-in op is refused rather than allowed to shadow it. `inputSchema` is
 * a JSON Schema object: `type`, `enum`, `array`, nested `object`, `required`, and
 * `description` are honoured, `default` is ignored. There is no HTTP binding, because a
 * plugin op runs in the host process; `ctx.call` reaches a Walnut API route when you need one.
 *
 * Know the reach before you declare one. As soon as the plugin activates, the op is callable
 * from `walnut.ops.call`, the plugin runtime HTTP routes, an action card, and, when `remote`
 * is `'allow'`, from `walnut tools call` inside EVERY Walnut-managed session on every host
 * (those run through the gateway, which resolves against this process's catalogue). Only two
 * surfaces are blind to plugin ops: a standalone `walnut …` command that talks HTTP from its
 * own process, and the stdio MCP server. So a read-only op, which defaults to
 * `remote: 'allow'`, is reachable by any agent in any session — pass `remote: 'deny'` when
 * that is not what you want.
 */
export interface PluginOpDefinition {
  name: string
  title: string
  description: string
  /** JSON Schema object. Default `{ type: 'object', properties: {} }`. */
  inputSchema?: Record<string, unknown>
  readonly: boolean
  /**
   * `'allow'` lets `walnut tools call <op>` inside any Walnut-managed session, local or
   * remote, reach this op through the gateway. `'deny'` keeps it to in-process callers:
   * `walnut.ops.call`, the plugin runtime routes, and action cards. Default:
   * `readonly ? 'allow' : 'deny'`.
   */
  remote?: 'allow' | 'deny'
  destructive?: boolean
  /** Deadline for EACH `ctx.call` request, not for the handler as a whole. */
  timeoutMs?: number
  /**
   * A plugin's data comes from outside Walnut (an event an organizer wrote, a ticket a colleague
   * wrote), so a caller a model may read for (a session, `walnut tools call` in a script, your op's
   * route `POST /api/plugin-runtime/<id>/ops/<op>` with a session's or a script's headers) reads
   * your answer inside an envelope `{ external_content: { source, trust: 'untrusted', data }, note }`,
   * your value under `external_content.data`. A person (your App), your own code (`walnut.ops.call`)
   * and a trigger check script read it as it is. Set this when your answer already frames its
   * outside text itself, so it is not framed twice. Ignored by a host older than 2026-11-26.
   */
  framesOwnAnswer?: boolean
  /**
   * Return a value (object or array). A string holding JSON (a tool's text result reused
   * here) is parsed by the host, so every surface shows the object, not escaped text.
   */
  handler(
    args: Record<string, unknown>,
    ctx: {
      callerSid?: string
      callerKind?: 'person' | 'agent'
      call(
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        path: string,
        body?: unknown,
      ): Promise<unknown>
    },
  ): Promise<unknown>
}

export interface CronActionResult {
  status: 'ok' | 'error'
  summary?: string
  error?: string
  data?: unknown
}

export type PluginHookPoint =
  | 'onSessionStart' | 'onMessageSend' | 'onTurnStart' | 'onToolUse'
  | 'onToolResult' | 'onPlanComplete' | 'onModeChange' | 'onTurnComplete'
  | 'onTurnError' | 'onSessionWillReap' | 'onTaskCreated' | 'onTaskUpdated'
  | 'onTaskPhaseChanged' | 'onTaskCompleted' | 'onCronFired'

export type PluginSessionMode = 'bypass' | 'accept' | 'default' | 'plan' | 'auto' | 'dontAsk'

export interface PluginHookFilter {
  modes?: PluginSessionMode[]
  projects?: string[]
  phases?: TaskPhase[]
  fromPhases?: TaskPhase[]
  sources?: string[]
  requiresSession?: boolean
  predicate?: (context: unknown) => boolean
}

export interface PluginHookDefinition {
  id: string
  point?: PluginHookPoint
  points?: PluginHookPoint[]
  priority?: number
  enabled?: boolean
  timeoutMs?: number
  filter?: PluginHookFilter
  handler(context: unknown): unknown | Promise<unknown>
}

export type PluginContextSourceId =
  | 'task_details' | 'project_memory' | 'project_task_list'
  | 'global_memory' | 'daily_log' | 'session_history' | 'conversation_log'
  | 'main_global_memory' | 'main_daily_log' | 'journal_recent' | 'working_memory'

export interface PluginAgentDefinition {
  id: string
  name: string
  description?: string
  runner: 'embedded' | 'cli'
  model?: string
  provider?: string
  region?: string
  max_tokens?: number
  max_tool_rounds?: number
  system_prompt?: string
  denied_tools?: string[]
  allowed_tools?: string[]
  working_directory?: string
  context_sources?: Array<{ id: PluginContextSourceId; enabled: boolean; token_budget?: number }>
  stateful?: { memory_project: string; memory_budget_tokens?: number; memory_source?: string }
  skills?: string[]
  console?: boolean
}

export interface PluginProviderCallOptions {
  providerConfig: Record<string, unknown>
  model: string
  maxTokens: number
  system: unknown
  messages: unknown[]
  tools?: unknown[]
  signal?: AbortSignal
  compat?: Record<string, unknown>
  betas?: string[]
  thinking?: unknown
}

export interface PluginProviderResult {
  content: unknown[]
  stopReason: string | null
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_creation_input_tokens?: number
    cache_read_input_tokens?: number
    model?: string
  }
  aborted?: boolean
}

export interface PluginProviderAdapter {
  sendMessage(options: PluginProviderCallOptions): Promise<PluginProviderResult>
  sendMessageStream(
    options: PluginProviderCallOptions & { onTextDelta?: (delta: string) => void },
  ): Promise<PluginProviderResult>
  resetClient?(): void
}

/**
 * A slash command contributed by a plugin. The host names it `<pluginId>:<id>`, so it
 * can never collide with a user or built-in command; `content` is the instruction text
 * sent to the agent when the command runs. Read-only from the API and UI: editing it
 * means editing the plugin.
 */
export interface PluginCommandDefinition {
  id: string
  description: string
  content: string
}

/** One input a trigger template asks for ("channel"). Values are always strings. */
export interface PluginTriggerTemplateParam {
  key: string
  label: string
  description?: string
  required?: boolean
  placeholder?: string
  /** The template answers `options(key, query)` for this param, so a picker can list choices. */
  options?: boolean
}

export interface PluginTriggerTemplateOption {
  value: string
  label: string
  hint?: string
}

/**
 * A ready-made trigger a plugin offers, e.g. "a new message in a Slack channel".
 * The host names it `<pluginId>:<id>`. Arming one stores an ordinary trigger whose
 * check runs on this machine's daemon on an interval and calls `check` once per run;
 * the daemon keeps the dedup set (item ids), the fire budget and the error reporting,
 * so `check` only answers "what is new since `state`" in the trigger check contract.
 */
export interface PluginTriggerTemplateDefinition {
  id: string
  title: string
  description: string
  params?: PluginTriggerTemplateParam[]
  /** Default interval ("5m"). */
  every?: string
  /** Default fire budget per day; a chat source checked every 5 minutes wants 288. */
  maxFiresPerDay?: number
  examples?: string[]
  /**
   * A session on another host may arm and run it. Off by default: the items reach the session that
   * armed it, so turn it on only when the plugin's own read ops already answer remote sessions.
   */
  remote?: boolean
  /**
   * Validate and normalize params (e.g. "#name" to an id). Throw an Error with a plain message to refuse.
   * `description` says what is watched and what the session gets; leave the interval out, the host adds the one the user picked.
   */
  prepare(params: Record<string, string>): Promise<{
    params: Record<string, string>
    label: string
    description: string
    prompt: string
  }> | { params: Record<string, string>; label: string; description: string; prompt: string }
  options?(key: string, query: string): Promise<PluginTriggerTemplateOption[]> | PluginTriggerTemplateOption[]
  /**
   * One run. First run has `state: null`: record a cursor and answer `fire: false`, so arming a
   * trigger never replays history. Each item needs a stable `id` (the dedup key).
   */
  check(
    params: Record<string, string>,
    input: { state: unknown; lastFireAt: string | null; now: string },
  ): Promise<{
    fire: boolean
    items?: Array<{ id: string; title?: string; [key: string]: unknown }>
    input?: string
    state?: unknown
  }>
}

/**
 * A directory of skills contributed by a plugin. `directory` is an ABSOLUTE path
 * holding one or more skills in the standard layout (`<directory>/<name>/SKILL.md`, or
 * `<directory>/<category>/<name>/SKILL.md`). It joins skill discovery as the
 * lowest-priority search root, so a workspace or user skill of the same name still
 * wins, and it disappears again when the plugin is disabled or reloaded.
 */
export interface PluginSkillDefinition {
  id: string
  directory: string
}

/**
 * One more source for the day timeline (`time_timeline`): where the user's time went,
 * for minutes the host cannot see itself (a fitness app, a car, a desk sensor). The host
 * names it `<pluginId>:<id>`, runs `segments(range)` under a deadline whenever a timeline
 * is built, merges what it returns with Walnut's own sources, and lists it in the
 * answer's `sources[]` (a throw or a late answer shows there as unavailable, never as
 * zero). For every minute the highest priority wins: Walnut attention 100, Mac apps 90,
 * sleep 70, workouts 60, calendar 50; a plugin source defaults to 40 and is capped at 80.
 * `place` segments say where the user was and never compete with activity.
 */
export interface PluginTimelineSegment {
  /** ISO-8601 instant or epoch ms. */
  start: string | number
  end: string | number
  /** e.g. `workout`, `drive`, `meeting`: shown as given. */
  kind: string
  /** A few words a person reads: "Morning run", "Office". */
  label: string
  /** `measured` (a sensor saw it), `planned`, or `inferred` (worked out). */
  confidence: 'measured' | 'planned' | 'inferred'
  lane?: 'activity' | 'place'
  /** Small facts only (ids, a category); never raw samples or coordinates. At most 8 keys. */
  detail?: Record<string, string | number | boolean | null>
  /** Warnings a report must repeat. At most 4. */
  flags?: string[]
}

export interface PluginTimelineSourceDefinition {
  /** Local id; the host prefixes the plugin id. */
  id: string
  label: string
  lane: 'activity' | 'place'
  /** 1..80, default 40. */
  priority?: number
  segments(range: {
    /** First and last local date (YYYY-MM-DD), inclusive. */
    from: string
    to: string
    /** [startMs, endMs): local midnight of `from` to local midnight after `to`. */
    startMs: number
    endMs: number
    tz: string
  }): Promise<{
    segments: PluginTimelineSegment[]
    /** `available: false` = this source could not see the range (off, signed out). `note` says why. */
    coverage?: { available: boolean; note?: string }
  }>
}

/** One row a plugin's "@" source offers the composer's picker. */
export interface PluginMentionItem {
  /** The source's own handle for the row (`user:U123`, a message id). Comes back to resolve(). */
  ref: string
  title: string
  /** One line under the title: who, where, when. */
  subtitle?: string
  /** What the row is (`person`, `channel`, `message`), for the icon. */
  kind?: string
  /** Other exact names the row answers to (a handle, an address). A row the query names
   *  exactly goes first among the source's rows. */
  keys?: string[]
}

/** One ref a `git push` moved, as git printed it (see PluginLinkKindDefinition.made). */
export interface PluginGitPush {
  /** The remote as git printed it after "To " (`github.com:acme/app.git`, `ssh://host/pkg/App`). */
  remote: string
  branch: string
  /** The commit it moved to (short, as printed), and from when git said. */
  to: string
  from?: string
  /** The branch is the remote's main line (main, master, mainline, trunk). */
  main: boolean
}

/**
 * One kind of link a task can hold, under a tag key: your service's code reviews (`cr`), its
 * commits (`commit`), its tickets. `match` recognises its URLs wherever a person pastes one or a
 * session names one; `made` reads the Bash commands a session runs (your review tool's CLI, a
 * `git push` to the main line) and names the URLs each one made, so the task is linked to what it
 * changed without the session saying so. Its links share the task's three places with the rest;
 * the session's turn-end LINKS list decides which stay. Absent on Walnut before 2026-11-17: call it as
 * `registry.linkKind?.(...)`.
 */
export interface PluginLinkKindDefinition {
  /** A local id the host prefixes with the plugin id. */
  id: string
  /** The tag key its links get: lowercase, like `cr`. */
  key: string
  /** A regex source whose whole match is one of its URLs (case-insensitive, anchored at a URL). */
  match?: string
  made?: {
    /** A regex source over a Bash command line: only these runs are read. */
    command: string
    /** The URLs the run made, from its command, its output and the git pushes Walnut read there. */
    links(run: { command: string; output: string; pushes: PluginGitPush[] }): readonly string[] | null | undefined
  }
}

/** A change link a task holds (`cr:https://review.acme.dev/r/1001`): its tag key and URL. */
export interface PluginChangeLink {
  key: string
  url: string
}

export type PluginChangeStageStatus = 'done' | 'running' | 'waiting' | 'blocked' | 'failed' | 'pending'

/** Why a stage is not moving. `bake` and `window` end by themselves and never wake the session. */
export interface PluginChangeBlocker {
  kind: 'bake' | 'window' | 'approval' | 'alarm' | 'failure' | 'hold'
  /** In your service's words, one line. */
  text: string
  /** ISO time it ends by itself, when known: the next read is then. */
  until?: string
}

/** What a read found for one change. Walnut adds the provider, the URL and the read times. */
export interface PluginChangeSnapshot {
  /** What the pill reads (`CR-1001`). */
  label: string
  title?: string
  review?: {
    state: 'draft' | 'open' | 'approved' | 'changes_requested' | 'merged' | 'closed'
    revision?: number
    approvals?: { got: number; need?: number }
    approvedBy?: string[]
    /** `failed` holds real failures only (it wakes the session): a check that waits, or one in a
     *  state you do not know, is `pending`. `failing` names the failed ones. */
    checks?: { passed: number; failed: number; pending: number; failing?: string[] }
    waitingOn?: string
  }
  deploy?: {
    pipeline: string
    url?: string
    commit?: string
    /** Every stage in pipeline order, at most 60. */
    stages: Array<{ name: string; target?: string; status: PluginChangeStageStatus; at?: string; note?: string; blocker?: PluginChangeBlocker; prod?: boolean }>
    last?: string
    next?: string
    /** It reached the end: Walnut reads it no more. */
    done: boolean
  }
}

export type PluginChangeReadResult =
  | { ok: true; snapshot: PluginChangeSnapshot; nextInMs?: number }
  | { ok: false; code: 'signed-out' | 'not-found' | 'unreachable' | 'failed'; message: string }

/**
 * A service whose changes (code reviews, commits) Walnut follows in the task's link pills.
 * `handles` picks the links it reads (cheap, synchronous); `read` answers many at once, one result
 * per link URL, before `ctx.signal` aborts (90 s); `stageDetail` answers one stage's steps when the
 * card opens it (15 s). Walnut reads each change when it is due (a review every 10 minutes, a deploy
 * every 15, a blocker's `until`, or your `nextInMs`), stores only what changed, and tells the task's
 * session on news. Absent on Walnut before 2026-11-17: call it as `registry.changeProvider?.(...)`.
 */
export interface PluginChangeProviderDefinition {
  /** A local id the host prefixes with the plugin id. */
  id: string
  handles(link: PluginChangeLink): boolean
  read(links: ReadonlyArray<PluginChangeLink & { prev?: unknown }>, ctx: { signal: AbortSignal }): Promise<Map<string, PluginChangeReadResult>>
  stageDetail?(link: PluginChangeLink, stage: string, ctx: { signal: AbortSignal }): Promise<{
    stage: string
    steps: Array<{ name: string; status: PluginChangeStageStatus; note?: string; url?: string }>
    blockers: PluginChangeBlocker[]
    url?: string
  } | null>
}

/**
 * A source for the composer's "@" picker: its own tab ("@<keyword> " jumps to it), and a
 * few rows in the mixed "All" view, under tasks, notes and files, added when it answers.
 * Walnut debounces the calls, runs search under `timeoutMs` and caches answers, so search
 * can be a plain lookup. resolve() turns a picked row into the text the model receives
 * with the message, after Walnut's own head naming your source's label, the row's kind,
 * its title and its ref (one short paragraph: what else it is, and which op reads more).
 */
export interface PluginMentionSourceDefinition {
  /** The plugin id, or a local id the host prefixes with it. */
  id: string
  label: string
  /** Lowercase letters and digits; a keyword another source owns is dropped. */
  keyword: string
  aliases?: string[]
  kinds?: string[]
  /** Tab order, lower first (core notes is 10, default 50). */
  order?: number
  /** Shortest query searched; 0 (default) = an empty query asks for your defaults. */
  minChars?: number
  /** 200..8000 ms, default 3000. */
  timeoutMs?: number
  /** @deprecated Ignored since 2026-10-31: the mixed "All" view searches every source. */
  inAll?: boolean
  /** The kind of a ref (`person`, `channel`) for the card's head when the row was not
   *  searched in this server process (a restart between pick and send). Optional: a
   *  source with one kind needs none. */
  kindOf?(ref: string): string | undefined
  search(q: string, ctx: { limit: number; signal: AbortSignal }): Promise<PluginMentionItem[]>
  resolve(ref: string, ctx: { signal: AbortSignal }): Promise<string | null>
}

/** The channels the inbound router routes from. */
export type PluginRouterSourceKind = 'mail' | 'slack' | 'wechat'

/** One inbound item's identity: the channel, the exact account (never folded), the message id in it. */
export interface PluginRouterSource {
  kind: PluginRouterSourceKind
  account: string
  message: string
  /** Cache-owned delivery identity, for a message handle that a later reply can point at. */
  version?: string
}

/** An inbound item as the router sees it, read from your own cache. */
export interface PluginRouterItem {
  /** Exactly the source Walnut asked for: a different kind, account or message is refused. */
  source: PluginRouterSource
  /** The exact cached item's delivery identity (one router row per key). */
  key: string
  /** Optional identity shared by copies, used only to restrict access, never to grant another body. */
  scopeKey?: string
  threadKey?: string
  sender: string
  subject: string
  preview?: string
  /** One line the receiver runs or opens to read the whole original (a tool call, a permalink). */
  reference?: string
}

/** An item's cached content. Attachments are metadata only; their bytes are never read. */
export interface PluginRouterItemContent {
  item: PluginRouterItem
  body: { text?: string; html?: string } | null
  bodyAvailable: boolean
  attachments: Array<{ filename?: string; mimeType?: string; bytes?: number }>
  attachmentsAvailable: false
}

/**
 * A cache-only source for the inbound router. Both calls answer from what your plugin already
 * stored, for the exact item named: never fetch from the remote service, send, or mark anything
 * read, and throw when the item is not cached. Walnut treats the returned text as untrusted
 * outside content, runs each call under a 3 s deadline, and refuses an answer whose
 * `source` is not exactly the one it asked for.
 */
export interface PluginRouterSourceAdapter {
  resolve(source: PluginRouterSource): Promise<PluginRouterItem>
  read?(source: PluginRouterSource): Promise<PluginRouterItemContent>
  /** Cache-only batch check: return the given sources that are still the current cached delivery. */
  currentSources?(sources: readonly PluginRouterSource[]): Promise<PluginRouterSource[]>
  /** As read, but may fetch a body the cache does not hold yet (read only, never marking it read). */
  readForDelivery?(source: PluginRouterSource): Promise<PluginRouterItemContent>
  /**
   * What your source saw arrive for one account between two times, from your own record, with the
   * labels router.intake would have given each: Walnut's hourly check enters what never reached the router. Absent on Walnut before 2026-11-16.
   */
  recent?(account: string, sinceMs: number, untilMs: number): Promise<Array<PluginRouterSource & { labels?: string[] }>>
}

/** One new arrival of an account, with the labels a router's filter can name ("dm", "mention"). */
export interface PluginRouterArrival {
  message: string
  version?: string
  labels?: string[]
}

export type PluginRouterIntakeResult =
  /** `skipped`: the message ids the account's filter leaves out; handle those your own way. */
  | { taken: true; areaId: string; entered: number; filtered: number; skipped: string[] }
  /** `off`: the person has not turned the router on for chats; `closed`: its router task is closed. */
  | { taken: false; reason: 'off' | 'replica' | 'test_run' | 'choose' | 'none' | 'closed' }

/** The inbound router. Absent on Walnut before 2026-11-16: call it as `walnut.router?.intake(...)`. */
export interface RouterService {
  /**
   * Enter one account's new arrivals into the person's router (the one that reads mail), bound on
   * the first call. Walnut resolves and reads each through your registry.routerSource adapter.
   * WeChat is the exception: its accounts get a WeChat router of their own, made by the first call
   * (an empty list too), never the mail router. Each kind has its own switch in Settings ›
   * Experimental; `off` while that one is off.
   * `taken: false` with `none`: there is no router to join, keep your own handling. Register
   * `registry.routerSource` for the kind first: only the plugin serving a kind may enter it.
   */
  intake(kind: PluginRouterSourceKind, account: string, arrivals: PluginRouterArrival[]): Promise<PluginRouterIntakeResult>
}

export interface RegistryService {
  sync(adapter: PluginIntegrationSync): Disposable
  sourceClaim(
    claim: (project: string) => boolean | Promise<boolean>,
    options?: { priority?: number },
  ): Disposable
  display(meta: PluginDisplayMeta): Disposable
  /** Show the account link in Settings and let the human sign in from there. At most one. */
  connection(link: PluginConnection): Disposable
  migration(migrate: PluginMigration): Disposable
  extIndex(spec: PluginExtIndexSpec): Disposable
  tool(spec: PluginToolSpec): Disposable
  op(definition: PluginOpDefinition): Disposable
  /** Add a source to the day timeline (see PluginTimelineSourceDefinition). */
  timelineSource(definition: PluginTimelineSourceDefinition): Disposable
  /** Add a source to the composer's "@" picker (see PluginMentionSourceDefinition). Absent on
   *  Walnut before 2026-10-31: call it as `registry.mentionSource?.(...)`. */
  mentionSource?(definition: PluginMentionSourceDefinition): Disposable
  /** Add a kind of link tasks hold (see PluginLinkKindDefinition). Absent on Walnut before
   *  2026-11-17: call it as `registry.linkKind?.(...)`. */
  linkKind?(definition: PluginLinkKindDefinition): Disposable
  /** Follow your service's changes in the task's link pills (see PluginChangeProviderDefinition).
   *  Absent on Walnut before 2026-11-17: call it as `registry.changeProvider?.(...)`. */
  changeProvider?(definition: PluginChangeProviderDefinition): Disposable
  /** Serve one channel's items to the inbound router (see PluginRouterSourceAdapter). The
   *  latest registration of a kind answers; disposing an earlier one leaves it in place.
   *  Absent on Walnut before 2026-11-07: call it as `registry.routerSource?.(...)`. */
  routerSource?(kind: PluginRouterSourceKind, adapter: PluginRouterSourceAdapter): Disposable
  wsMethod(id: string, handler: (payload: unknown) => unknown | Promise<unknown>): Disposable
  agent(definition: PluginAgentDefinition): Disposable
  provider(id: string, adapter: PluginProviderAdapter): Disposable
  cronAction(
    id: string,
    description: string,
    handler: (params: Record<string, unknown>) => Promise<CronActionResult>,
  ): Disposable
  hook(definition: PluginHookDefinition): Disposable
  /**
   * @deprecated No consumer: a session reads skills, so this text reaches no
   * model. Ship a `skill` instead. Still accepted (and still collected) so a
   * plugin that calls it keeps loading.
   */
  agentContext(text: string): Disposable
  command(definition: PluginCommandDefinition): Disposable
  /** Offer a ready-made trigger (see PluginTriggerTemplateDefinition). */
  triggerTemplate(definition: PluginTriggerTemplateDefinition): Disposable
  skill(definition: PluginSkillDefinition): Disposable
}

export type AppStateMode = 'passive' | 'proactive'

export interface AppStatePublishOptions {
  /**
   * `passive` (default): nothing is sent now; the next message into the task's session
   * (the person typing, a peer, a trigger) carries what changed, in the same turn.
   * `proactive`: that note also starts a turn of its own, debounced (2 s) and at most one
   * a minute per plugin and task. Use it for a change the AI should react to unasked.
   */
  mode?: AppStateMode
  /** Name on the card and in the AI's note. Default: the plugin's name. */
  label?: string
  /** One sentence the AI reads with the whole state: what it is, what is left out on purpose. */
  note?: string
}

/**
 * Share what your App shows with the AI working on a task, without an MCP server or a
 * tool call: Walnut keeps the latest JSON object per task and plugin, and the session
 * reads it as a `<walnut-message kind="app-state">` note. The first note holds the whole
 * object; later ones only what changed since that session last read it (one line per
 * changed value, a line patch for an edited text). The session can read all of it any
 * time with `walnut tools call app_state`.
 *
 * Publish as often as the state changes (each call replaces the last; only the latest
 * is ever sent). Keep it a status: a plain JSON object of at most 64 KB. Leave out what
 * the AI must not see (an answer key): everything published is readable by that session.
 * In memory on the primary Walnut: a restart forgets it, and on a replica `publish`
 * answers `kept: false`. Everything this plugin published goes away when it is disabled
 * or reloaded.
 */
export interface AppStateService {
  /** `taskId` is the task whose session reads it, usually one your plugin started. Throws for an unknown task or a state that is not small JSON. */
  publish(taskId: string, state: Record<string, unknown>, options?: AppStatePublishOptions): Promise<{ version: number; kept: boolean }>
  /** Stop sharing with that task. */
  clear(taskId: string): Promise<void>
  /**
   * Give the AI on `taskId` background that is for it only (the rubric it grades by, notes behind
   * the task, a reference to guide toward): Walnut tells the text whole, once per session, ahead
   * of the next message (the first message of a session Walnut starts included), and again after
   * each compaction (the compaction hook says it is coming);
   * a new text is told again, only its added part when it extends the old one; the same text is
   * never told twice. Every view a person reads (the session timeline on the web and the phone)
   * shows a fold, never the text, and `app_state` names it without its text, so show the person
   * what you decide, when you decide. At most
   * 48 KB, always told whole; an empty text clears it. Server side only: the App in the browser
   * can neither set nor read it. In memory on the primary Walnut, like `publish`: set it again
   * when your App opens. Absent on a Walnut older than this API.
   */
  setBrief?(taskId: string, text: string, options?: { label?: string }): Promise<{ version: number; kept: boolean }>
  /** Stop briefing that task. */
  clearBrief?(taskId: string): Promise<void>
}

/**
 * One short text answer from the host's own configured model, on its fast tier.
 *
 * The host picks the provider (always the user's configured main one) and the model; a plugin
 * cannot name either, so whatever it sends never leaves the provider the user chose.
 */
export interface ModelService {
  fastText(request: {
    system: string
    messages: Array<{ role: 'user' | 'assistant'; content: string }>
    maxTokens: number
    signal?: AbortSignal
  }): Promise<string>
}

export interface UnsafeServerHost {
  readonly database: unknown
  readonly bus: unknown
  readonly walnutHome: string
  readonly host: unknown
}

export interface FullDiskAccessUse {
  /** Completes "Lets Walnut …" in Settings, e.g. "mirror your Mac's Focus into quiet mode". */
  reason: string
  /** One absolute path the plugin reads, which lets that row check the grant. */
  probe?: string
}

/**
 * The Mac's privacy walls, through Walnut's own grants. Mac only: on another platform, on a
 * replica, or on a test server with a temporary data dir, reads reject with `ENOTSUP`.
 */
export interface MacosService {
  /**
   * Say why this plugin reads files macOS keeps behind Full Disk Access, for as long as it
   * does. Settings, macOS Access, Full Disk Access names every reason Walnut's one grant is
   * used for, and `readProtectedFile` refuses a plugin that has not said. Released on dispose
   * or when the plugin stops.
   */
  useFullDiskAccess(use: FullDiskAccessUse): Disposable
  /**
   * Read a file macOS keeps behind Full Disk Access (for example `~/Library/DoNotDisturb/DB/`),
   * through Walnut's one grant for it, so the person grants Walnut once instead of whichever
   * program runs the server. Like `fs.readFile(path, 'utf8')`: a refused read rejects with
   * code `EPERM`, a missing file (or one that is not a regular file) with `ENOENT`, a file
   * over `maxBytes` (default 1 MB, at most 16 MB) with `EFBIG`, and a plugin with no live
   * `useFullDiskAccess` with `EACCES`. Absolute paths only; read-only by construction.
   */
  readProtectedFile(path: string, options?: { maxBytes?: number }): Promise<string>
  /** What the person adds in System Settings, Full Disk Access, for those reads (usually
   *  `/Applications/Walnut.app`), or null when there is nothing to add on this host. */
  fullDiskAccessTarget(): Promise<string | null>
}

/** What a session, the CLI or the Personal AI may call on a server (see `McpServerDefinition`). */
export type McpSessionAccess = 'read-only' | 'all' | 'none'

/** A stdio MCP server Walnut runs for a plugin. */
export interface McpServerDefinition {
  /** Unique across Walnut: lowercase letters, digits, `.`, `_`, `-`. */
  name: string
  command: string
  args?: string[]
  /**
   * Added to the environment the server starts with. That environment is an allowlist (HOME,
   * PATH, USER, SHELL, TMPDIR, locale, proxies), never the Walnut server's own: pass anything
   * else the server needs here.
   */
  env?: Record<string, string>
  cwd?: string
  /** Shown in Settings; defaults to the name. */
  title?: string
  /**
   * What callers other than plugins may call (`walnut mcp <name> tools call`, the `mcp_read` and
   * `mcp_call` ops). `read-only` (default): only tools the server marks `readOnlyHint`. `all`:
   * every tool, from this Mac only. `none`: plugins alone.
   */
  sessions?: McpSessionAccess
  /** Spawn + initialize budget. Default 60 s. */
  startupTimeoutMs?: number
  /** Default per-call deadline. Default 60 s. */
  callTimeoutMs?: number
  /** Close the process after this long without a call. Default 15 min; 0 keeps it open. */
  idleCloseMs?: number
}

export interface McpServerStatus {
  name: string
  title: string
  /** The plugin that registered it. */
  owner: string
  /** `idle`: no process (it starts on the next call). `failed`: the last start failed or it crashed. */
  state: 'idle' | 'starting' | 'ready' | 'failed'
  since: number
  sessions: McpSessionAccess
  toolCount?: number
  serverInfo?: { name: string; version: string }
  /** One plain sentence: why the last start failed, or why the process went away. */
  lastError?: string
}

export interface McpToolInfo {
  name: string
  title?: string
  description?: string
  readOnly: boolean
  destructive: boolean
  inputSchema: Record<string, unknown>
}

/** A tools/call answer as the server sent it. Structured content is passed through unvalidated. */
export interface McpCallResult {
  content: Array<Record<string, unknown>>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/**
 * What `call` rejects with (`error.name === 'McpCallError'`). `stage: 'before-call'` means the
 * request never reached the server, so it did not run; `after-call` (a timeout, the process died,
 * cancelled) means it may have run, and a write must not be retried blindly.
 */
export interface McpCallFailure extends Error {
  readonly failure: 'unavailable' | 'timeout' | 'closed' | 'aborted' | 'refused'
  readonly stage: 'before-call' | 'after-call'
}

export interface McpClient {
  readonly name: string
  /** `meta` rides the request as `_meta` (a trace id, a tag your own test server reads). */
  call(
    tool: string,
    args?: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal; meta?: Record<string, unknown> },
  ): Promise<McpCallResult>
  tools(options?: { refresh?: boolean }): Promise<McpToolInfo[]>
  /** Null while no server by this name is registered. */
  status(): McpServerStatus | null
  /**
   * Stop the process and start a fresh one (in-flight calls fail). At most one restart per server
   * every two minutes across all plugins: inside that window it answers `restarted: false` at once.
   * Absent on an older Walnut, so check before calling.
   */
  restart?(): Promise<{ restarted: boolean; status: McpServerStatus | null }>
}

/**
 * MCP servers Walnut runs as a client. Walnut starts a registered server on its first call, keeps
 * the one process for every later call, starts it again after a crash, and closes it when idle.
 * On a replica nothing starts: every call rejects `before-call`.
 */
export interface McpService {
  /** Registered until disposed or the plugin stops. A name another plugin holds throws. */
  register(definition: McpServerDefinition): Disposable
  /** A handle by name; it resolves the server on every call, so it may be taken before one registers. */
  client(name: string): McpClient
  list(): McpServerStatus[]
  onStatus(handler: (change: { name: string; status: McpServerStatus | null }) => void | Promise<void>): Disposable
}

/** One value the person sets for a tunnel provider (a tunnel name, say). Filled into `args` as `{key}`. */
export interface ExposeProviderOption {
  key: string
  label: string
  default?: string
  help?: string
  /** A regular expression (source text) the value must match in full. */
  pattern?: string
  /**
   * The provider fills it itself (`default`, a name it made for this machine, say), so the person
   * types nothing: Settings shows no field for it. A value saved before still wins.
   */
  hidden?: boolean
}

/**
 * A tunnel or reverse proxy that makes this Walnut reachable from a browser anywhere. It is data,
 * not code: Walnut runs the command with the tunnel port filled in, reads its output for the public
 * URL, restarts it after an exit and stops it on shutdown. Everything that arrives through it needs
 * a device token.
 */
export interface ExposeProviderDefinition {
  /** Unique across Walnut: lowercase letters, digits, `.`, `_`, `-`. `command` is taken. */
  id: string
  title: string
  description?: string
  /** Absolute, `~/`-relative, or a name on PATH. */
  command: string
  /** `{port}` is the tunnel port; `{<option key>}` an option's value. */
  args?: string[]
  /** Added to the allowlisted environment the command starts with (never the server's own). */
  env?: Record<string, string>
  options?: ExposeProviderOption[]
  /** A regular expression (source text); its first match in the output is the public URL. */
  urlPattern: string
  /**
   * A line that says the tunnel is ready (a regular expression, case-insensitive). When set, the
   * provider is connected once it printed both the URL and this; when not, the URL line is enough.
   */
  readyPattern?: string
  /** Lines that mean the sign-in expired (regular expressions, case-insensitive). */
  signInPatterns?: string[]
  /** One sentence for the person when a sign-in line shows up. */
  signInHint?: string
  /** One sentence for the person when the command is not installed. */
  installHint?: string
  /**
   * A shell command that installs the CLI. Walnut runs it once (`sh -c`, the tunnel's
   * environment) when the command is not found, on the machine that runs the tunnel, then
   * starts it; Retry runs it again. Unset: only `installHint` is shown.
   */
  installCommand?: string
  /** Check the URL answers every minute while connected and restart a silent tunnel. Default true. */
  probe?: boolean
  /**
   * A regular expression (case-insensitive) on a host's hostname in config.yaml: a matching host
   * stays on, so until the person picks where the tunnel runs it runs there (on that host's Walnut
   * server) and the address answers while this computer sleeps. Unset: it runs on this computer.
   */
  alwaysOnHostPattern?: string
}

export interface ExposeStatus {
  enabled: boolean
  provider: string | null
  providerTitle?: string
  state: 'off' | 'starting' | 'connected' | 'retrying' | 'needs-sign-in' | 'missing' | 'unavailable'
  since: number
  url?: string
  port?: number
  lastError?: string
  hint?: string
  nextRetryAt?: number
  /** Set while the tunnel runs on a host's Walnut server instead of this computer. */
  runsOn?: { hostKey: string; label: string; auto: boolean }
  /** What Walnut is doing for it right now (installing the CLI, say). */
  activity?: string
  /** The tunnel is moving to a host: it runs here until that host's is up. */
  movingTo?: { hostKey: string; label: string; note?: string }
}

export interface ExposeService {
  /** Registered until disposed or the plugin stops. An id another plugin holds throws. */
  register(definition: ExposeProviderDefinition): Disposable
  /** This server's tunnel right now. */
  status(): ExposeStatus
}

export interface WalnutServerApi {
  readonly pluginId: string
  readonly pluginName: string
  readonly walnutVersion: string
  /**
   * True on a cloud replica, false on the primary box.
   *
   * A plugin that owns an outside account (a mailbox, a chat workspace, any polled service)
   * must not poll from two boxes: the second one double-fetches, double-writes and doubles
   * the load the other end sees. Read this and step aside, rather than assuming there is only
   * ever one Walnut.
   */
  readonly replica: boolean
  /**
   * The label of the test run the request you are serving belongs to, or `undefined` for real
   * work (and outside any request: a timer, a poll, activation).
   *
   * A browser under automation on the person's own Walnut, or a client that sends
   * `x-walnut-test-run` (the `walnut` CLI with `WALNUT_TEST_RUN` over HTTP, the cloud
   * companion relaying such a request), is a test run. The host keeps its tasks and
   * preferences apart, but whatever your op does outside Walnut it does for real: a test run that started a focus
   * block silenced the person's notifications and turned their Mac's Do Not Disturb on. An op
   * that changes something of the person's that the host cannot keep apart (their Mac, an
   * outside account, a running timer of yours) should refuse when this is set.
   *
   * Unlike `services.caller()` it survives an `await` inside the request. Older hosts lack it:
   * call it as `walnut.testRun?.()`.
   */
  testRun?(): string | undefined
  readonly signal: AbortSignal
  readonly log: PluginLogger
  readonly tasks: TaskService
  readonly hosts: HostService
  readonly macos: MacosService
  readonly mcp: McpService
  readonly expose: ExposeService
  readonly sessionImports: SessionImportsService
  readonly tags: TagService
  readonly config: ConfigService
  readonly notifications: NotificationService
  /** The focus space the person is in (experiment focus_workspace). Absent on an older Walnut. */
  readonly focus?: FocusService
  readonly ui: UiService
  readonly appState: AppStateService
  readonly letters: LettersService
  /** The inbound router. Absent on Walnut before 2026-11-16: `walnut.router?.intake(...)`. */
  readonly router?: RouterService
  readonly ops: OpsService
  readonly services: ServicesService
  readonly events: EventApi
  readonly http: HttpService
  readonly storage: StorageService
  readonly secrets: SecretService
  /** The notes vault (absent on an older Walnut). */
  readonly notes?: NotesService
  readonly timers: TimerService
  readonly registry: RegistryService
  readonly model: ModelService
  /** The user's AI: one call, Walnut picks how to run it (added in 0.6). */
  readonly ai: AiService
  readonly unsafe: UnsafeServerHost
}

export interface WalnutServerPlugin {
  activate(walnut: WalnutServerApi): void | Disposable | Promise<void | Disposable>
  deactivate?(): void | Promise<void>
}

export function defineServerPlugin<T extends WalnutServerPlugin>(plugin: T): T {
  return plugin
}

/**
 * The `walnut` a plugin job gets: a small API of its own, not the server one, since a job
 * runs apart from the Walnut server, under the daemon of the machine it is placed on.
 * Declare jobs in the manifest (`"jobs": { "worker": { "kind": "long-running" } }`) and
 * export them from the server entry (`export const jobs: PluginJobs = { ... }`).
 */
export interface WalnutJobApi {
  readonly plugin: { id: string; version: string }
  readonly job: { name: string; kind: 'every' | 'long-running'; everyMs?: number }
  /** The machine it runs on, as Walnut names it (`__local__` for the Walnut computer itself). */
  readonly host: string
  /** The plugin's settings; on another machine, without its secrets. */
  readonly config: Record<string, unknown>
  /** Aborted when Walnut stops the run; it then has 8 s to return. */
  readonly signal: AbortSignal
  readonly log: {
    debug(message: string, data?: unknown): void
    info(message: string, data?: unknown): void
    warn(message: string, data?: unknown): void
    error(message: string, data?: unknown): void
  }
  /** Walnut's ops, as an outside caller of the Walnut that runs the job. */
  readonly ops: {
    call(name: string, args?: Record<string, unknown>): Promise<Record<string, unknown>>
    list(): Promise<unknown[]>
  }
  /** Numbers the plugin's page shows under the job. */
  readonly metrics: {
    set(name: string, value: number): void
    inc(name: string, by?: number): number
    get(name: string): number | undefined
    all(): Record<string, number>
  }
  /** The plugin's secrets on the machine the job runs on. */
  readonly secrets: {
    get(name: string): Promise<string | undefined>
    set(name: string, value: string): Promise<void>
    delete(name: string): Promise<void>
    keys(): Promise<string[]>
  }
  /**
   * The plugin's HTTP routes, for the job whose manifest entry says `"serves": true` (one
   * long-running job per plugin): the same `route` as the server half's, answering what the
   * server half does not. In any other job `route` throws. Bodies go whole (`streams` is false):
   * a request body at most 256 KB (an upload to the job's machine), a reply body at most 2 MB.
   */
  readonly http: Pick<HttpService, 'streams' | 'route'>
}

/** One job: runs until it returns (long-running jobs are started again) or its signal aborts. */
export type PluginJob = (walnut: WalnutJobApi, signal: AbortSignal) => void | Promise<void>

/** The `jobs` export of a server entry: one function per job the manifest declares. */
export type PluginJobs = Record<string, PluginJob>
