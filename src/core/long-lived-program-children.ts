/**
 * Every way a process runs Walnut's own program file, and, for each that can outlive a deploy, how it
 * moves to the new build.
 *
 * A deploy replaces the program file: a host's Walnut server renames a new stable copy over
 * `<daemon dir>/bin/walnut-core`, and on the Mac a deploy sweeps the stage it ran from. A process still
 * running the old file keeps its blocks on disk (or its stage from being swept) until it exits: on
 * 2026-12-14 the Mac's sessions' `walnut mcp-server` processes held 5 deleted builds (0.76 GB) and
 * clouddev's 25 servers and a plugin worker held 7 (1.2 GB), some for 2 days.
 *
 * `call`: ends by itself, bounded by its own deadline or its caller's (nothing to move).
 * `long-lived`: may live across deploys; `movesBy` names the file and the function that restarts it onto
 * the build its host runs now.
 * `until-respawn`: may live across deploys and cannot be moved while it runs; `movesBy` names the function
 * that gives the next process of it the build that runs then. tests/core/long-lived-program-children-ratchet.test.ts fails on a way of
 * starting the program that is not listed here, and on a `movesBy` that names nothing.
 */

export type ProgramChildLifetime =
  | { kind: 'call'; why: string }
  | { kind: 'long-lived'; movesBy: { file: string; fn: string }; why: string }
  | { kind: 'until-respawn'; movesBy: { file: string; fn: string }; why: string }

export interface ProgramChild {
  /** What starts it: a `walnut` CLI keyword (wn-cli.ts runWalnutCli), a daemon program (`walnutCliArgv` + its args), or a mount. */
  id: string
  lifetime: ProgramChildLifetime
}

export const PROGRAM_CHILDREN: readonly ProgramChild[] = [
  // ── `walnut <keyword>` (the PATH shim runs `<walnut-core> walnut <keyword> ...`, wn-cli.ts runWalnutCli) ──
  {
    id: 'cli:mcp-server',
    lifetime: {
      kind: 'long-lived',
      movesBy: { file: 'src/providers/claude-code-session.ts', fn: 'restartStaleWalnutServer' },
      why: 'a session\'s Walnut MCP server lives as long as its Claude Code process; restarted (mcp_reconnect) at a turn end or, idle, by the stale-build sweep (core/sessions/stale-build-sweep.ts)',
    },
  },
  {
    id: 'cli:plugin-job',
    lifetime: {
      kind: 'long-lived',
      movesBy: { file: 'src/providers/plugin-jobs-core.ts', fn: 'moveToThisBuild' },
      why: 'a long-running plugin job outlives the Walnut server that started it; an adopted run of another build is started again by the new Walnut server (an every run ends within its timeout)',
    },
  },
  { id: 'cli:daemon', lifetime: { kind: 'call', why: 'installs, starts or stops the service and exits (`walnut daemon ...`)' } },
  { id: 'cli:screen-gate', lifetime: { kind: 'call', why: 'decides one helper script\'s screen gate and exits' } },
  { id: 'cli:share-checkout', lifetime: { kind: 'call', why: 'shares one new checkout\'s files with its source and exits, within its own time limit (checkout-share.ts)' } },
  { id: 'cli:search-web', lifetime: { kind: 'call', why: 'one web search from this machine, answered on its output (`walnut search-web "<query>"`, providers/search-web.ts)' } },
  { id: 'cli:mcp', lifetime: { kind: 'call', why: 'one call to an MCP server a plugin registered (`walnut mcp <server> tools ...`)' } },
  // Every other keyword (`walnut tools call`, `walnut wait`, ...) is one gateway request, bounded by its wait.
  // ── Programs a host's Walnut server starts from `walnutCliArgv` (daemon-standalone.ts) ──
  {
    id: 'program:walnut plugin-job',
    lifetime: {
      kind: 'long-lived',
      movesBy: { file: 'src/providers/plugin-jobs-core.ts', fn: 'moveToThisBuild' },
      why: 'the plugin job supervisor\'s program (cli:plugin-job)',
    },
  },
  { id: 'program:--wait-matcher', lifetime: { kind: 'call', why: 'host_exec wait_for\'s matcher, ended with its wait (at most a run\'s 2 h) and with the server that started it' } },
  { id: 'program:--archive-worker', lifetime: { kind: 'call', why: 'the low-priority half of one session history archive pass (at most its 10-minute budget and the session at work then), ended with the pass and with the server that started it' } },
  // ── Walnut MCP mounts a Claude Code process is started with ──
  {
    id: 'mount:hostWalnutMcpServer',
    lifetime: {
      kind: 'long-lived',
      movesBy: { file: 'src/providers/claude-code-session.ts', fn: 'restartStaleWalnutServer' },
      why: 'runs `walnut mcp-server` through the stable shim, so a restart starts the new build (cli:mcp-server)',
    },
  },
  {
    id: 'mount:walnutMcpProfile',
    lifetime: {
      kind: 'until-respawn',
      movesBy: { file: 'src/core/sessions/walnut-mcp-mount.ts', fn: 'currentHubMounts' },
      why: 'the hub\'s own `open-walnut mcp` for the Personal AI\'s lanes on the Mac: it names its stage\'s file, which a deploy keeps while it runs (scripts/dev-prod.sh sweep_old_stages) and a later deploy sweeps; each spawn of the process names the install it runs now. A running one cannot be moved live: Claude Code 2.1.322 leaves the old server running when mcp_set_servers changes its config, and mcp_toggle writes disabledMcpServers to ~/.claude.json',
    },
  },
]
