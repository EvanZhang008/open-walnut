/**
 * The commands a Walnut server answers that are the same done twice: a read, a wait on a run, a
 * poll, or a whole setting pushed again. Each with why.
 *
 * Two places read them:
 *  - the leader sends any of them again when the link closed under it during a swap of the Walnut
 *    server there (daemon-drain-resend.ts RESEND_AFTER_LOST);
 *  - that Walnut server's pause for an update does not wait for a read still open
 *    (REPEATABLE_READS, daemon-command-drain.ts `passes`): it gets a few seconds to finish, then
 *    the shutdown after the pause ends it, and its caller asks the next Walnut server. A push still
 *    holds the pause (it writes a file, and is over in milliseconds), and so does anything else
 *    open: a command a person or an agent started (an MCP call, a git commit, a oneshot run).
 *
 * 2026-12-10: a dev host's update was refused as busy ("open there: 1 to 5 requests") on try after
 * try for hours, and landed only when forced over its work: the requests open were the leader's own
 * reads and waits (history reads, polls of host_exec runs), of which a busy pair always has one.
 * Not an upload part: an old Walnut server may still be appending a part whose reply was lost, and a
 * second writer would interleave with it. tests/providers/daemon-update-busy-commands.test.ts names
 * every other command a pause waits for, with why, so a new command must be put on one side.
 */
/** The event a host's Walnut server sends the servers linked to it as it goes for its update, before it closes anything: a link lost from here on is that swap (daemon-drain-resend.ts expectDaemonSwap). */
export const SWAP_AHEAD_EVENT = 'swap-ahead'

/** The reads, waits and polls: nothing of the host changes when one runs twice, or is ended halfway. */
export const REPEATABLE_READS: Readonly<Record<string, string>> = {
  'fs.ls': 'read', 'fs.stat': 'read', 'fs.read': 'read', 'fs.readRange': 'read', 'fs.readBounded': 'read',
  'fs.readImage': 'read', 'fs.find': 'read', 'fs.grep': 'read', 'fs.resolvePath': 'read',
  'git.status': 'read', 'git.diff': 'read', 'git.refs': 'read', 'git.fileShow': 'read', 'git.fileLog': 'read',
  'changes.compute': 'read', 'changes.file': 'read', 'ledger.scan': 'read', getState: 'read', status: 'read', list: 'read',
  'host.slice': 'read', 'host.vitals': 'read', 'host.oldPrograms': 'read', 'host.facts': 'read', 'host.load': 'read',
  'exec.list': 'read', 'exec.read': 'read', 'jobs.status': 'read', 'net.status': 'read', 'server.status': 'read',
  'replica.status': 'read', 'triggers.state.snapshot': 'read', 'taskdir.list': 'read', 'taskdir.sizes': 'read', 'cli.holder': 'read',
  'usage.scan': 'read', 'usage.sessionCost': 'read', 'usage.costState': 'read', 'usage.budget.get': 'read',
  'usage.budget.list': 'read', 'usage.codexOutside': 'read', 'net.identity': 'read', 'jobs.logs': 'read', 'host.preflight': 'read',
  'read-history': 'read', 'history.readyView': 'read', 'history.readyKeys': 'read', 'markers.find': 'read',
  'turns.list': 'read', 'turns.diff': 'read', 'mcp.list': 'read', 'transfer.recent': 'read', 'transfer.scan': 'read',
  'transfer.reach': 'read', 'transfer.realpath': 'read', 'workspace.job': 'a job poll', 'acpState': 'read', 'agent.state': 'read',
  'hub.status': 'read', 'bridge.status': 'read', 'vscode.status': 'read', 'desktop.updateStatus': 'read',
  'attachments.status': 'read', 'follower.status': 'read', 'ports.list': 'read', 'secrets.list': 'the names only, read',
  'net.probe': 'a probe of the network, read', 'logs.tail': 'read', 'follower.sessions': 'read', 'follower.slice': 'read', 'leader.sessions': 'read',
}

/** The whole settings pushed again: the same done twice, but each writes a file, so a pause waits for it. */
export const REPEATABLE_PUSHES: Readonly<Record<string, string>> = {
  'triggers.configure': 'the whole rule set, or a delta its Walnut server checks against the set it holds, pushed again', 'hooks.configure': 'the whole rule set, pushed again',
  'leader.configure': 'the whole setting, pushed again', 'net.configure': 'the whole setting, pushed again',
  'turns.configure': 'the whole setting, pushed again', 'workspace.configure': 'the whole setting, pushed again',
  'jobs.configure': 'the whole job list, pushed again', 'bridge.configure': 'the whole setting, pushed again',
  'server.configure': 'the whole setting, pushed again', 'usage.budget.configure': 'the whole budget, pushed again',
  'session.left': 'the same session taken out of the copy held there, as of the same time',
  'triggers.state.seed': 'never overwrites: a second seed of the same state finds its own file and answers seeded',
}

export const REPEATABLE_COMMANDS: Readonly<Record<string, string>> = { ...REPEATABLE_READS, ...REPEATABLE_PUSHES }

/**
 * The sweeps of task directories and kept workspaces: each works through a list, one directory,
 * repo or build folder at a time, and stops at the next of those checkpoints when an update's pause
 * asks (daemon-command-drain.ts `yields`), answering what it did; the rest waits for the next round.
 * So an open sweep never refuses an update (2026-12-12: four of them, each 20 minutes long, refused a
 * dev host's update for an hour). What a checkpoint leaves is whole: a directory either went, marker
 * last, or stays to be asked again (task-dir-core.ts removeDir).
 */
export const SWEEP_YIELDS: Readonly<Record<string, string>> = {
  'taskdir.remove': 'stops between directories', 'taskdir.prune': 'stops between directories, repos and build folders',
  'taskdir.pruneBuilds': 'stops between directories and build folders', 'taskdir.pruneRepos': 'stops between directories and repos', 'taskdir.packFiles': 'stops between files',
  'taskdir.pruneCaches': 'stops between cache entries', 'workspace.pruneBuilds': 'stops between workspaces and build folders',
}

/** A command that stops at its next checkpoint when an update's pause asks (daemon-command-drain.ts `yields`). */
export function yieldsToUpdatePause(cmd: string): boolean {
  return Object.hasOwn(SWEEP_YIELDS, cmd)
}

/**
 * A command whose work is a cleanup's, in a budget of awake time (task-dir-sweep-gate.ts): it goes on
 * where it was after a sleep of any length, so the wait for it on this same machine has no wall clock
 * ceiling (lib/awake-deadline.ts wallCeiling); another host does not sleep with this one. 2026-12-31: a laptop that woke for seconds every quarter of an
 * hour would have given up on a step that was still at work, and skipped the steps after it.
 */
export function waitsOutSleep(cmd: string): boolean {
  return yieldsToUpdatePause(cmd) || cmd === 'taskdir.sizes'
}

/** A command an update's pause does not wait for (daemon-command-drain.ts `passes`). */
export function passesUpdatePause(cmd: string): boolean {
  return Object.hasOwn(REPEATABLE_READS, cmd)
}

/**
 * A read that only waits for something to happen: a poll of a host_exec run its asker told to hold (`wait` in
 * ms, `by`: daemon-drain-resend.ts HELD_FOR_FIELDS). It is open because there is nothing to answer yet, so a
 * pause gives it no grace: the shutdown answers it at once and its caller asks the next Walnut server, with
 * what is left of its wait. 2026-12-27: two such polls, 55 s each, made a dev host's update refuse every
 * command for the whole 3 s of grace, with nothing else to wait for.
 */
export function waitsForNews(cmd: Record<string, unknown>): boolean {
  if (cmd.cmd !== 'exec.read') return false
  return [cmd.wait, cmd.by].some((v) => typeof v === 'number' && v > 0)
}
