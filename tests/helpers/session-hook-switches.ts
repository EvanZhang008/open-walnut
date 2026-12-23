/**
 * Every environment switch that turns one of a Claude Code session's hooks off (`WALNUT_X=0`; the
 * Codex provider guard is off already unless `=1` or its setting turns it on),
 * in one list for the tests that turn them all off and expect no `--settings` at all
 * (session-walnut-api-env.test.ts, spawn-template-parity.test.ts). A hand-kept list in each of
 * them missed the readback check on 2026-12-04; tests/providers/session-hook-switches.test.ts
 * fails when a hook that sessionSettingsHooks() mounts reads a switch this list lacks.
 */
export const SESSION_HOOK_SWITCHES = [
  'WALNUT_COMPACT_OPEN_ITEMS',
  'WALNUT_COMPACT_SUMMARY_RULE',
  'WALNUT_TMP_GIT_GUARD',
  'WALNUT_APPROVALS_GUARD',
  'WALNUT_TMP_WRITE_NOTE',
  'WALNUT_CLONE_IDENTITY',
  'WALNUT_SHELL_DOLLAR_GUARD',
  'WALNUT_PATTERN_KILL_GUARD',
  'WALNUT_SOUND_GUARD',
  'WALNUT_TYPECHECK_GUARD',
  'WALNUT_CODEX_PROVIDER_GUARD',
  'WALNUT_STOP_UNANSWERED',
  'WALNUT_SUBAGENT_WAIT',
  'WALNUT_LINK_NOTE',
  'WALNUT_REPLY_LANGUAGE_GATE',
  'WALNUT_ORG_WORK_GUARD',
  'WALNUT_TRANSCRIPT_READ_GUARD',
  'WALNUT_USER_DATA_EXPORT_GUARD',
] as const

export type SessionHookSwitch = (typeof SESSION_HOOK_SWITCHES)[number]

/** Every hook switch set to '0': spread it into an env. */
export const ALL_SESSION_HOOKS_OFF: Record<SessionHookSwitch, '0'> = Object.fromEntries(SESSION_HOOK_SWITCHES.map((k) => [k, '0'])) as Record<SessionHookSwitch, '0'>

/** Unset every hook switch in process.env (a test's cleanup). */
export function clearSessionHookSwitches(): void {
  for (const k of SESSION_HOOK_SWITCHES) delete process.env[k]
}
