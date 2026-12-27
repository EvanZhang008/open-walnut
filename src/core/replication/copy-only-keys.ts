/**
 * Config keys only the leader's config copy says (replication/config-allowlist.ts makes them from
 * other sections): a host replica reads them in its copy, the leader never honours one in its own
 * config.yaml. The leader's config read leaves them out and its config write ignores them, so a
 * stray key there (a hand edit, a PUT /api/config) changes nothing.
 *
 *   hosts_run_sessions   the hosts whose own `hosts.<name>.runs_sessions` is true (switch.ts)
 *   leader_capabilities  what the leader's build speaks (old-leader-watch.ts LEADER_CHANNEL_CAP)
 *   host_engines         each host's own `hosts.<name>.engines` (providers/codex-engine-source.ts)
 *   leader_machine       the leader's platform where it is not a Mac (replication/leader-words.ts)
 *   leader_name          the leader machine's name after a leader switch (hosts/own-host-row.ts)
 *   user_languages       the user's Reply language and language for other people (sessions/reply-language-context.ts)
 *   codex_provider_guard `session.codex_provider_guard` while it is on (providers/codex-provider-guard-hook.ts)
 *   codex_default_mode   `session.codex_default_mode` where it is set (providers/codex-launch-mode.ts)
 */
export const COPY_ONLY_CONFIG_KEYS: readonly string[] = ['hosts_run_sessions', 'leader_capabilities', 'host_engines', 'leader_machine', 'leader_name', 'user_languages', 'codex_provider_guard', 'codex_default_mode']

const COPY_ONLY = new Set(COPY_ONLY_CONFIG_KEYS)

export function isCopyOnlyConfigKey(key: string): boolean {
  return COPY_ONLY.has(key)
}

/** `config` without the copy-only keys (in place; the same object back). */
export function dropCopyOnlyConfigKeys<T extends object>(config: T): T {
  for (const key of COPY_ONLY_CONFIG_KEYS) delete (config as Record<string, unknown>)[key]
  return config
}
