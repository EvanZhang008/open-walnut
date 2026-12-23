/**
 * A session's kill guard (docs/reference/agent-guards.md, "A kill checks what it reaches before it signals") refuses a signal to a
 * process no session started. A rehearsal's servers and services are such: they start detached, with a machine's own clean env. The
 * guard's rule for a tool that stops processes by its own record is that it says so in its own text; each program of the rehearsal
 * that signals a process calls this first. What each one checks before a signal: the child it spawned, the server a rehearsal
 * home's own lock names, a process whose HOME or folder is under the run's root (world.ts stopLeftovers, real/mac/cleanup.ts), or a
 * recorded start that is still that process (machine-ops.ts stillOurs). The guard still refuses -1 and a machine's worth.
 */
export function declareOwnKills(env: NodeJS.ProcessEnv = process.env): void {
  env.WALNUT_KILL_OWN_CHECK = 'the rehearsal checks each process it stops by its own record'
}

/** The env of a `walnut` command the rehearsal runs: without the rehearsal's own declaration, so the command stands under the guard as an agent's does. */
export function withoutOwnKills(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { WALNUT_KILL_OWN_CHECK: _, ...rest } = env
  return rest
}
