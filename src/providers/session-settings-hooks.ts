/**
 * The hooks every Claude Code session gets in its `--settings` JSON. Called only by
 * claude-session-settings.ts, which both send() (claude-code-session.ts) and the host spawn
 * template (spawn-template.ts) use.
 * The CLI merges them with the user's own settings hooks.
 */
import { compactOpenItemsHooks } from './compact-open-items-hook.js'
import { compactSummaryHooks } from './compact-summary-hook.js'
import { gitTmpGuardHooks } from './git-tmp-guard-hook.js'
import { approvalsGuardHooks } from './approvals-guard-hook.js'
import { tmpWriteNoteHooks } from './tmp-write-note-hook.js'
import { cloneIdentityHooks } from './clone-identity-hook.js'
import { stopUnansweredHooks } from './stop-unanswered-hook.js'
import { shellDollarGuardHooks } from './shell-dollar-guard-hook.js'
import { patternSignalGuardHooks } from './pattern-kill-guard-hook.js'
import { codexProviderGuardHooks } from './codex-provider-guard-hook.js'
import { soundGuardHooks } from './sound-guard-hook.js'
import { typecheckGuardHooks } from './typecheck-guard-hook.js'
import { orgWorkGuardHooks } from './org-work-guard-hook.js'
import { ownReadbackHooks } from './own-readback-hook.js'
import { subagentWaitHooks } from './subagent-wait-hook.js'
import { askLinksHooks } from './ask-links-hook.js'
import { replyLanguageHooks } from './reply-language-hook.js'
import { transcriptReadGuardHooks } from './transcript-read-guard-hook.js'
import { userDataExportGuardHooks } from './user-data-export-guard-hook.js'
import { groupBashGuards, type HookGroup } from './guard-group.js'
import { createHash } from 'node:crypto'
import { OWN_READBACK_MARK } from '../core/sessions/own-readback-mark.js'
import type { OrgRole } from '../core/types.js'
import type { OutwardSetting } from '../lib/outward-language.js'

/**
 * `pureLeader`: the session's prompt holds its task's Pure leader block (core/org/pure-leader.ts), which
 * adds the same work reminder in a Pure leader's words; an org role wins over it.
 * `orgRole`: the session is Main's or a VP's (core/org/org-prompt-role.ts), which adds the hooks that
 * remind it at its few commands of its own in a turn (org-work-guard-hook.ts; it never refuses one), and
 * the one that reads back what it keeps across conversations (own-readback-hook.ts), when `prompt`,
 * its own, says so.
 * The host spawn template starts asks only, never an org node, so it passes none.
 * `codexProvider`: the user turned the Codex provider guard on (config `session.codex_provider_guard`).
 * `subagent`: the session is a subagent's (its lane), which reads no open items of its own.
 */
export function sessionSettingsHooks(env: NodeJS.ProcessEnv = process.env, opts: { orgRole?: OrgRole; pureLeader?: boolean; prompt?: string; subagent?: boolean; outward?: OutwardSetting | null; codexProvider?: boolean } = {}): Record<string, unknown> | null {
  const hooks: Record<string, unknown[]> = {}
  // A subagent's session (subagent_run host, core/subagents/on-host.ts) acts as its caller: what is
  // open "for it" (open_items) is its caller's, so the hooks that read that are not its own. Its
  // guards (git, /tmp, sound, approvals, ...) are the same as every session's.
  const own = !opts.subagent
  // Concatenate per event, so two sources on the same event never drop one.
  for (const part of [own ? compactOpenItemsHooks(env) : null, compactSummaryHooks(env), gitTmpGuardHooks(env), approvalsGuardHooks(env), tmpWriteNoteHooks(env), cloneIdentityHooks(env), shellDollarGuardHooks(env), patternSignalGuardHooks(env), soundGuardHooks(env), typecheckGuardHooks(env), codexProviderGuardHooks(env, opts.codexProvider), own ? stopUnansweredHooks(env) : null, subagentWaitHooks(env), askLinksHooks(env), replyLanguageHooks(env, opts.outward ?? null), orgWorkGuardHooks(opts.orgRole === 'router' ? undefined : opts.orgRole ?? (opts.pureLeader ? 'leader' : undefined), env), ownReadbackHooks(opts.orgRole, opts.prompt ?? '', env), transcriptReadGuardHooks(env), userDataExportGuardHooks(env)]) {
    for (const [event, groups] of Object.entries(part ?? {})) hooks[event] = [...(hooks[event] ?? []), ...(groups as unknown[])]
  }
  // The guards of a Bash call share one shell: a program each was 25 processes before every command.
  if (hooks.PreToolUse) hooks.PreToolUse = groupBashGuards(hooks.PreToolUse as HookGroup[])
  return Object.keys(hooks).length > 0 ? hooks : null
}

let hooksVersion: string | undefined
/**
 * The hooks this build gives a session, as one short hash: every role, with every hook on. A session
 * whose spawn recorded another (SessionRecord.appliedHooksVersion) runs an older set, since the CLI
 * reads its hooks once at start. Its next compaction respawns it on this one
 * (sessions/prompt-refresh-respawn.ts): 2026-12-04, a VP whose CLI had run since the day before kept
 * working without a hook that had gone live hours earlier.
 */
export function sessionHooksVersion(): string {
  if (hooksVersion) return hooksVersion
  const sets = ([undefined, 'main', 'lead', 'router'] as Array<OrgRole | undefined>).flatMap((orgRole) =>
    [false, true].map((subagent) => sessionSettingsHooks({}, { orgRole, subagent, codexProvider: true, prompt: OWN_READBACK_MARK })))
  // A Pure leader's (core/org/pure-leader.ts): the work reminder in its own words.
  sets.push(sessionSettingsHooks({}, { pureLeader: true, prompt: OWN_READBACK_MARK }))
  hooksVersion = createHash('sha256').update(JSON.stringify(sets)).digest('hex').slice(0, 16)
  return hooksVersion
}
