/**
 * Task workspaces: the shapes the server, the web client and the task row share.
 * Pure types (the web build imports this file through src/core/types.ts).
 *
 * A task's workspace is an isolated working copy made for it on ONE host: a git
 * worktree on its own branch (built-in `git-worktree`), or whatever a plugin
 * provider builds (for a monorepo tool, a folder holding several package
 * repositories). The daemon on that host does the work (workspace-core.ts); the
 * server only decides and records (manager.ts).
 */

/**
 * requested  asked for, nothing started yet (a start will create it first)
 * creating   the host is making it (`job_id` names the daemon job)
 * ready      made; sessions of the task run in `cwd`
 * failed     creation failed; `error` says why, Retry starts over
 * removing   the host is removing it
 * removed    gone (the record stays so the task can say what it had)
 * kept       a cleanup decided not to remove it; `kept_reason` says why. It still
 *            exists and sessions still run in it.
 */
export type WorkspaceState = 'requested' | 'creating' | 'ready' | 'failed' | 'removing' | 'removed' | 'kept'

export interface TaskWorkspaceRepo {
  path: string
  name?: string
  branch?: string
}

/** A launch waiting for the workspace: replayed once it is ready. */
export interface WorkspacePendingStart {
  via: 'quick-start' | 'task-start'
  message: string
  messagePrefix?: string
  model?: string
  mode?: string
  /** Reasoning effort (an older Walnut replaying the start ignores it). */
  effort?: string
  engine?: string
  /** The engine was decided at the click (the project's default or a pick, Claude Code included):
   *  the replay keeps it instead of inheriting the global default again. */
  engine_decided?: boolean
  /** The client-owned session id of a draft launch (quick-start only). */
  session_id?: string
  caller_sid?: string
  /** The plugin job `caller_sid: external` was, vouched for by its host when the start was asked
   *  (plugin-jobs/job-caller.ts): the replay's mode ceiling. An older Walnut ignores it and caps the replay. */
  caller_job?: { plugin: string; job: string; host: string }
  /** The outside program that asked the start, proved by its sender key when it was asked
   *  (core/program-owner.ts): the replay's first message is that program's if it owns the task.
   *  Its key's hash only, never the key. An older Walnut ignores it and frames the replay as Walnut's. */
  caller_program?: { label: string; host: string; key_hash: string }
  /** Its host's daemon could not prove `caller_sid` (lib/caller-unproven.ts): the replay's ceiling
   *  reads an outside caller. An older Walnut ignores it and caps the replay by that sid's mode. */
  caller_unproven?: true
  /** The user's words a deferred task-start was asked with (subtask-limits.ts). */
  user_request?: string
  expect_reply?: boolean
  reply_timeout_secs?: number
  /** rq-… a request the caller handed to this task (task_start hands_on). */
  hands_on?: string
  source?: string
  at: string
}

export interface TaskWorkspace {
  provider: string
  provider_name?: string
  /** The host the workspace lives on: '__local__' or a config.hosts key. */
  host: string
  /**
   * The Walnut that made it: the realpath of its WALNUT_HOME. A server with another
   * home (a test server over copied data, with the real HOME) never resumes, launches,
   * cleans up or removes it; starting a new session in it is ordinary use.
   */
  home?: string
  /** The folder it was made from (the task's cwd at the time). */
  anchor: string
  /**
   * The task no longer runs in it (2026-12-18/19): a move to another host (its work went along) or a
   * transfer to a folder outside it on the same host (sessions/engine-switch-place.ts). No start,
   * placement or prompt reads it any more (`leftWorkspace`; the console's isWorkspaceStartPlace). It stays on its host as
   * it was, and the task's completion cleans it up by the usual rules. An older Walnut ignores it.
   */
  left?: { to_host: string; at: string }
  root?: string
  /** Where sessions start: the root, or the anchor's sub-folder inside it. */
  cwd?: string
  branch?: string
  base_ref?: { name?: string; sha?: string }
  /** git-worktree: the main checkout that owns the worktree. */
  source_repo?: string
  repos: TaskWorkspaceRepo[]
  /** The provider's input fields as the user filled them. */
  inputs?: Record<string, unknown>
  state: WorkspaceState
  error?: string
  error_code?: string
  progress?: string
  kept_reason?: string
  /** When a cleanup kept it (an older Walnut ignores it). */
  kept_at?: string
  /** When its build output was last cleared while kept (build-prune.ts); a later `kept_at` asks again. */
  builds_pruned_at?: string
  /**
   * Kept only for commits not merged or pushed yet: Walnut fetches and checks again every
   * few hours (merge-recheck.ts) and removes it once they are merged, by content too, until
   * 14 days after `kept_at`. `next_at`: the next check; `last`: what the newest check found.
   * Absent: nothing looks again. An older Walnut keeps the field and never acts on it.
   */
  merge_recheck?: { next_at: string; last_at?: string; last?: string }
  /** The branch a removal left behind because it holds commits found nowhere else. */
  branch_kept?: boolean
  /** Why the removal left the branch (a branch merged only as rebased copies keeps the originals). */
  branch_kept_reason?: string
  job_id?: string
  /** The name the folder and branch are derived from, fixed at the first request so a retry finds the same place. */
  name?: string
  /** While `removing`: what asked, and the state to go back to if the host refuses. */
  removal?: { trigger: 'manual' | 'complete'; from: 'ready' | 'kept'; recheck?: true }
  pending_start?: WorkspacePendingStart
  /**
   * Made again because a session of the task still had its folder in the one a cleanup
   * removed (remake.ts). `from`: the removed one's created_at (the session hears about it
   * once per removal); `root`: the folder it is made at again; `ready_at`: when it was
   * ready, which holds the completion cleanup off a little while the session starts;
   * `resume`: sessions wait in the queue for it, and its end sends what waited. `pressed`: the
   * sessions whose Continue a person pressed while it was on its way: its end sends everything
   * that waited on their folder, as the press does (folder-gone.ts, folder-wait.ts 'all').
   */
  /** `repo`: the git repository the removed workspace was made in (a remake looks there first for its branch). */
  remade?: { from: string; root: string; at: string; repo?: string; ready_at?: string; resume?: boolean; pressed?: string[] }
  /**
   * Walnut made it because the task is a code task (default-isolation.ts), not because
   * someone asked: a creation that fails then starts the waiting session in the anchor
   * folder instead of leaving the task waiting for a Retry.
   */
  by_default?: boolean
  /** The workspace is ready but the session waiting for it could not start (Retry starts it again). */
  launch_error?: string
  /** The setup script run after it was made (scripts.ts). */
  setup?: WorkspaceScriptRun
  /** The teardown script run when the task completed. */
  teardown?: WorkspaceScriptRun
  created_at?: string
  updated_at?: string
}

/**
 * A named command of a project or a repository (scripts.ts). It runs in a
 * shell on the folder's host: as `setup` right after an isolated workspace is
 * made, or as `teardown` when its task completes.
 */
export interface ProjectScript {
  id: string
  name: string
  command: string
  /** Runs when a new workspace is made for a task. */
  setup?: boolean
  /** With setup: the task's first session waits for it (default true). */
  wait?: boolean
  /** Runs in the task's workspace when the task completes, before the cleanup check. */
  teardown?: boolean
  /** Setup / teardown deadline (default 900, at most 3600). */
  timeout_sec?: number
}

/** Where a script came from: the project's own list, or a file in the repository. */
export type ProjectScriptSource = 'project' | 'walnut.json'

export interface ResolvedProjectScript extends ProjectScript {
  source: ProjectScriptSource
}

/** One setup or teardown run, as the task row keeps it. */
export interface WorkspaceScriptRun {
  name: string
  command: string
  source: ProjectScriptSource
  /** running: the host runs it; skipped: it could not run at all (`error` says why). */
  state: 'running' | 'done' | 'failed' | 'skipped'
  /** Setup only: the first session waits for it. */
  wait?: boolean
  job_id?: string
  exit_code?: number | null
  timed_out?: boolean
  error?: string
  /** The last line it printed, while it runs. */
  progress?: string
  /** The end of its output (at most a few KB). */
  output?: string
  started_at: string
  ended_at?: string
  /** Teardown only: the completion it ran for (the task's completed_at), so a later pass does not run it again. */
  for_completion?: string
  /** Skipped because it comes from a walnut.json the user has not allowed yet. */
  untrusted?: boolean
  /** The file's content hash when it was skipped: "Allow and run" runs only that version. */
  file_hash?: string
  /** A failed waiting setup: the user chose to start the session anyway. */
  proceed?: boolean
}

/** One provider the UI can offer for a folder. */
export interface WorkspaceCandidate {
  provider: string
  displayName: string
  priority: number
  builtin: boolean
  /** The provider recognizes the folder (a git repository; a plugin's marker). */
  claimed: boolean
  root?: string
  branch?: string
  reason?: string
  /** The inputs its detect step suggests for this folder (a plugin's: the package it belongs to, say). */
  inputs?: Record<string, unknown>
  inputSchema?: WorkspaceInputSchema
}

/** The subset of JSON Schema a provider's input fields may use. */
export interface WorkspaceInputSchema {
  type?: 'object'
  properties?: Record<string, WorkspaceInputField>
  required?: string[]
}

export interface WorkspaceInputField {
  type: 'string' | 'boolean' | 'array'
  title?: string
  description?: string
  /** For a string: a fixed list of choices. */
  enum?: string[]
  default?: unknown
  /** For an array: its items are strings. */
  items?: { type: 'string' }
  placeholder?: string
}

/** What the probe found, in the words a confirm dialog or a task note can use. */
export interface WorkspaceProbeSummary {
  rootExists: boolean
  clean: boolean
  merged: boolean
  problems: string[]
  repos: Array<{
    path: string; name?: string; dirty: boolean; changes: number; unreadable: boolean; merged: boolean | null; exists: boolean
    /** Entries git ignores (the first few) and how many: a removal deletes them too. */
    ignored?: string[]; ignoredCount?: number
    /** A stash, or a detached HEAD no ref holds: work a removal would lose. */
    stashed?: boolean; lostHead?: boolean
  }>
  branch?: string
  branchMerged?: boolean | null
  /** The branch is merged only as rebased copies (a re-check): a removal keeps the branch. */
  branchMergedByContent?: boolean
  /** Repositories under the root nobody listed. */
  unlisted?: string[]
  /** Not clean only because the provider's listing failed or a folder scan was cut short. */
  blocked?: boolean
  /** The host did the re-check asked for (fetched, then judged merged by content too). */
  rechecked?: boolean
  /** Repositories whose fetch failed in that re-check. */
  fetchFailed?: string[]
}
