/**
 * The settings of the JavaScript engine a Walnut server starts with.
 *
 * The engine lets its heap grow to about three times what is live before it collects
 * (heapGrowthMaxIncrease, 2 by default: live plus twice live). With more than 1 GB live that is
 * several GB of garbage held for nothing, and a memory reading that climbs and falls all day. Measured (2026-12-23, 1.3 GB live, about 45 MB of answers made a second): peak
 * 2,975 MB by default, 2,790 at 1, 2,110 at 0.75; CPU 11.0, 14.5 and 17.3 s in 66 s; the longest
 * hold of the loop about 100 ms with each. Lower costs too much: 0.35 took five times the CPU.
 *
 * The engine reads these from the environment before any code runs, so whoever starts the server
 * sets them, and it refuses to start on a name it does not know. So the program about to be started
 * is asked first (`walnut __engine-env`): it starts itself once with the settings and prints them
 * only when that worked. A version without the command, or an engine that dropped a setting, prints
 * none, and the server starts as it always did.
 *
 * They are the server's own: takeServerEngineEnv removes them at its start, so no session, tool or
 * daemon it starts inherits them (other programs run on the same engine too).
 */

import { execFile } from './spawn-off-thread.js'

export const SERVER_ENGINE_ENV: Readonly<Record<string, string>> = { BUN_JSC_heapGrowthMaxIncrease: '0.75' }

/** How long the asked program may take; a slow answer means no settings. */
const ASK_MS = 20_000

type Env = Record<string, string | undefined>
/** Runs a program: its output, or null when it failed or took too long. */
export type RunProgram = (file: string, args: string[], env: Env) => Promise<string | null>

const runProgram: RunProgram = (file, args, env) => new Promise((resolve) => {
  execFile(file, args, { env: env as NodeJS.ProcessEnv, timeout: ASK_MS, encoding: 'utf8' }, (e, stdout) => resolve(e ? null : String(stdout)))
})

/** Remove the settings from this server's environment, before it starts anything. */
export function takeServerEngineEnv(env: Env = process.env): void {
  for (const key of Object.keys(SERVER_ENGINE_ENV)) delete env[key]
}

/** `walnut __engine-env`: the settings this file's own engine starts with, one NAME=value a line; nothing when it does not. */
export async function engineEnvLines(self: string, env: Env = process.env, run: RunProgram = runProgram): Promise<string[]> {
  const lines = Object.entries(SERVER_ENGINE_ENV).map(([k, v]) => `${k}=${v}`)
  return (await run(self, ['--version'], { ...env, ...SERVER_ENGINE_ENV })) === null ? [] : lines
}

/** The settings the program `file ...args` asks its server to start with; none when it cannot say. */
export async function askEngineEnv(file: string, args: string[], env: Env, run: RunProgram = runProgram): Promise<Record<string, string>> {
  const out = await run(file, [...args, '__engine-env'], env)
  const found: Record<string, string> = {}
  for (const line of (out ?? '').split('\n')) {
    const m = /^(BUN_JSC_[A-Za-z]+)=([\w.]+)$/.exec(line.trim())
    if (m) found[m[1]!] = m[2]!
  }
  return found
}
