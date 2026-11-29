/**
 * The files that run ssh, and why: the SSH route's own transports (tier 2 and tier 4 of
 * tests/core/hosts/link-ratchet.test.ts, which fails on a file that runs ssh and is not here).
 * tests/core/leader/switch/trial-dials-no-host.test.ts reads them too: each must say what keeps a
 * trial start from dialling through it.
 */
/** Files that may spawn ssh, and why. */
export const SSH_SPAWN_ALLOWED: Record<string, string> = {
  'src/providers/daemon-connection.ts': 'the SSH route: the tunnel and its probes',
  'src/providers/stream-lane.ts': 'the SSH route: the stream lane beside the tunnel',
  'src/web/terminal/spawn.ts': 'the terminal\'s pty for a host with an SSH route (`ssh -tt`); every other host\'s rides the link (link-pty.ts)',
}

/** Files that hand ssh or scp to a process (tier 4), and why. A host on the host network has no SSH route. */
export const SSH_PROCESS_ALLOWED: Record<string, string> = {
  ...SSH_SPAWN_ALLOWED,
  'src/providers/remote-sh.ts': 'the SSH route: its one-shots',
  'src/providers/transfer-core.ts': 'on a host\'s daemon, the direct copy from a peer over SSH; never offered for a net host (transfer/workspace.ts sshTargetOf)',
  'src/web/terminal/host-shell.ts': 'the terminal\'s scripts (dtach, its lifecycle) on a host with an SSH route; every other host\'s go through runScriptOnHost (resolveTerminalRoute decides)',
  'src/core/hosts/ssh-cert-expiry-alert.ts': 'does an SSH host\'s sign-in work (net hosts are filtered out)',
  'src/providers/ssh-credential-evidence.ts': '`ssh -G`: this machine\'s ssh config, no connection',
  'src/core/hosts/ssh-key-of.ts': '`ssh -G`: this machine\'s ssh config, no connection',
  'src/core/hosts/ssh-resolve.ts': '`ssh -G`: this machine\'s ssh config, no connection',
}
