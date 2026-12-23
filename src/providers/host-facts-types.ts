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
