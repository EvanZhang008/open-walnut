/**
 * WALNUT_REHEARSAL_OFFLINE=1: a leader-switch rehearsal's machine B, nothing else.
 *
 * Only the rehearsal sets it (scripts/leader-switch/mac-dial.ts agentEnvFor, which real-world.ts passes on to B's daemon and
 * servers). B runs in a sandbox that refuses the keychain program and every outward connection (run c7a0ba: B's daemon was
 * denied /usr/bin/security and *:443). With it set, Walnut asks no keychain and probes nothing outside the host:
 *  - the Claude Code sign-in check (providers/claude-check-core.ts keychainHas) and the subscription probe
 *    (core/claude-cli-detect.ts probeKeychain) give no keychain answer and run no program;
 *  - host.facts runs as `{network:false}`, and host.endpoint answers without connecting: it ASSUMES the model endpoint is
 *    reachable (`reachable: true` with `notProbed`), which is what a rehearsal's stand-in sessions need (providers/host-facts-core.ts).
 * The self-contained factories (the *-core.ts files) test the same name on their own `deps.env`. A real user never has it set,
 * so nothing changes for them. tests/utils/rehearsal-offline-ratchet.test.ts keeps every keychain program call of src behind it.
 */
export const REHEARSAL_OFFLINE_ENV = 'WALNUT_REHEARSAL_OFFLINE'

export function rehearsalOffline(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[REHEARSAL_OFFLINE_ENV] === '1'
}
