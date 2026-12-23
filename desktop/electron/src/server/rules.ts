/**
 * The server's plain rules, with no Electron in them: when it is started again, and what the person
 * reads when it is not. They are the Swift app's (desktop/DesktopDiagnostics.swift, named by each).
 */
import fs from 'node:fs'
import path from 'node:path'

/** ServerRestartPolicy: the waits before it is started again; a server that ran two minutes starts them over. */
export class RestartPolicy {
  static readonly delays = [1, 2, 4, 8, 16]
  attempts = 0

  next(healthyForMs: number | null): number | null {
    if (healthyForMs !== null && healthyForMs >= 120_000) this.attempts = 0
    return this.attempts < RestartPolicy.delays.length ? RestartPolicy.delays[this.attempts++] : null
  }
  reset(): void { this.attempts = 0 }
}

/** ServerLoginSession.endedSessionProblems, from GET /api/config: none when it has none or cannot be read. */
export function endedSessionProblems(config: string): string[] {
  try {
    const problems = (JSON.parse(config) as { loginSession?: { problems?: unknown } }).loginSession?.problems
    return Array.isArray(problems) ? problems.filter((p) => p === 'user_lookup' || p === 'dns_config') as string[] : []
  } catch { return [] }
}

/**
 * The server that stopped said another one takes its place: it left `local/last-planned-stop.json`
 * (src/core/planned-restart.ts), or whoever stopped it left the plan. Two minutes: no start takes longer.
 */
export function comesBack(home: string, now = Date.now()): boolean {
  return [['last-planned-stop.json', 'takenAt'], ['planned-restart.json', 'at']].some(([file, time]) => {
    try {
      const plan = JSON.parse(fs.readFileSync(path.join(home, 'local', file), 'utf8')) as Record<string, unknown>
      return plan.reason === 'deploy' && Math.abs(now - new Date(plan[time] as string | number).getTime()) < 120_000
    } catch { return false }
  })
}

export const portInUse = (output: string): boolean => /eaddrinuse|address already in use/i.test(output)

const lastLines = (text: string, count: number): string => text.split('\n').slice(-count).join('\n')
const cut = (line: string): string => (line.length <= 300 ? line : line.slice(0, 300) + '...')
export const tail = (output: string): string => lastLines(output.trim(), 15)

/** StartupExitText: the line that says why first, then the last few, each cut short. */
export function exitWords(code: number | string, output: string, hint: string): string {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean)
  const exit = [...lines].reverse().find((l) => l.includes('SERVER EXIT')) ?? lines.at(-1)
  let why = exit && cut(exit)
  try {
    const detail = exit && (JSON.parse(exit.slice(exit.indexOf('{'))) as { detail?: unknown }).detail
    if (typeof detail === 'string' && detail) why = cut(detail)
  } catch { /* the line itself */ }
  const end = lastLines(output.trim(), 8).split('\n').map(cut).join('\n')
  return `The Walnut server exited during startup (exit code ${code}).${why ? `\n\n${why}` : ''}\n\nLast output:\n${end || 'No output was captured.'}\n\n${hint}`
}

/** StartupFailureText. */
export function timeoutWords(seconds: number, output: string): string {
  const said = output.trim()
  // The 0.6.x server's line before its npm install; a later one names when it starts anyway.
  const installing = said.includes('installing it before starting') && !said.includes('Installed Open Walnut') && !said.includes('is still installing')
  return `The Walnut server did not become ready within ${seconds} seconds.${installing ? ' It was still installing a Walnut update before starting, which took longer than that.' : ''}\n\n${tail(output) || 'No output was captured.'}`
}

/** RunningServerWait: the server that holds the data folder has not answered yet. */
export const busyWords = (pid: number, port: number | null): string => `Walnut is already running${port ? ` on port ${port}` : ''} (pid ${pid}). Waiting for it to answer...`
export const gaveUpWords = (pid: number, port: number | null, minutes: number): string => (
  `Walnut is already running (pid ${pid}${port ? `, port ${port}` : ''}) but has not answered for ${minutes} minutes.\n\n`
  + `It may be stuck. Retry waits for it again. To start over, stop it in Terminal with:\n    kill ${pid}\nthen choose Retry.`)
