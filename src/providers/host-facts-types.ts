/**
 * What a host's Walnut server reports of its machine (host-facts-core.ts reads it).
 */

export interface HostFacts {
  os: { platform: string; release: string; distroId?: string; distroVersion?: string; prettyName?: string }
  arch: string
  cpus: number
  memBytes: number
  home: string
  shell?: string
  diskFreeBytes?: number | null
  fqdn?: string
  proxyEnv: { http?: boolean; https?: boolean; noProxy?: boolean }
  /** null when skipped ({network:false}) or out of time. */
  cloud: { imds: boolean; provider?: 'aws'; instanceType?: string; region?: string; hasPublicIpv4?: boolean } | null
  /** github: true when github.com answered over HTTPS, false when it did not. null when skipped. */
  internet: { github?: boolean } | null
  tools: Record<string, string | null>
  /**
   * What this host can do beyond its toolchain ('host-caps-v1'); absent from an older
   * daemon. iOS: macOS only, the full Xcode (not the command line tools) and its
   * simulator runtimes; null on any other system or without Xcode.
   */
  ios?: { xcode: string; runtimes: string[] } | null
  /** Chromium-family browsers with the Walnut browser extension's native host registered (it drives the user's own browser). */
  browsers?: Array<{ name: string; relay: boolean }>
  /**
   * The Claude Code MCP servers configured for this account, by NAME only: never a
   * command line, environment or header, which carry credentials. `plugin` names the
   * Claude Code plugin that brings it; user-scope servers have none. `offered` marks one
   * the user offers only to other hosts (~/.open-walnut/local/host-mcp.json, host-mcp-core.ts),
   * with the one word it may name for what it does.
   */
  mcp?: Array<{ name: string; plugin?: string; offered?: boolean; capability?: string }> | null
  uptimeSec: number
  probedAt: string
}

/**
 * What the account on a host is set up with for its agent sessions ('host-setup-v1',
 * `host.facts {setup: true, cwd?}` answers `{setup}` alone, with no toolchain or network probe):
 * a move compares it on both hosts (core/transfer/setup-diff.ts). Names only, never a value: no
 * command line, environment value, header, token or file content leaves the host; an
 * instructions file is its size and a hash. A part that could not be read is absent.
 */
export interface HostSetup {
  claude?: {
    /** ~/.claude/CLAUDE.md; null when there is none. */
    memory: { sha: string; bytes: number } | null
    /** ~/.claude/rules/*.md */
    rules: string[]
    /** settings.json hooks: the event and the script's file name ('command' when the line names none). */
    hooks: Array<{ event: string; name: string }>
    plugins: string[]
    skills: string[]
    agents: string[]
    commands: string[]
    /** Names of the variables settings.json sets. */
    env: string[]
    mcp: Array<{ name: string; plugin?: string }>
    /** MCP servers added for the asked folder alone (`claude mcp add`'s default scope). */
    folderMcp: string[]
  }
  codex?: { memory: { sha: string; bytes: number } | null; mcp: string[] }
  /** Command line tools that keep a sign-in on the host: true when that file is there. */
  logins: Record<string, boolean>
  /** Command line tools on the PATH its sessions get. */
  tools: string[]
}
