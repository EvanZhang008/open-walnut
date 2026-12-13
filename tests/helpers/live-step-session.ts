/**
 * A session of a live e2e world whose agent runs real commands (tests/helpers/live-step-cli.cjs):
 * the test names a command, the session's CLI starts it as its own child with the environment its
 * daemon gave the session, and the test reads its output and its exit code. What a session's Bash
 * tool does, with nothing but the CLI a mock: a `walnut` the command runs is the one on the
 * session's PATH, and the daemon sees the command inside the session.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { LiveDaemon } from './live-daemon.js'

const STEP_CLI = path.resolve(import.meta.dirname, 'live-step-cli.cjs')

/** Where a test's step CLI lives (its own copy, so a process is proven by this base's path). */
export const liveStepCliOf = (base: string): string => path.join(base, 'step-cli.cjs')

export function writeLiveStepCli(base: string): string {
  const file = liveStepCliOf(base)
  fs.copyFileSync(STEP_CLI, file)
  return file
}

export interface LiveStepExit { code: number | null; signal: string | null; error?: string }

/** One command a session ran. */
export interface LiveStep {
  name: string
  argv: string[]
  /** How it ended, or null while it runs. */
  exit(): LiveStepExit | null
  /** Its stdout and stderr so far. */
  output(): string
  /** What the CLI recorded when it started it: its pid and the session variables it runs with. */
  started(): { pid: number | null; env: Record<string, string> } | null
}

const stepsDirOf = (d: LiveDaemon, sid: string): string => path.join(d.dir, `${sid}.steps`)

/** Have session `sid` on `d` run `argv` (the session runs the step CLI). `name`: the step's own, once per session. */
export function runLiveStep(d: LiveDaemon, sid: string, name: string, argv: string[]): LiveStep {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`a step's name is lowercase letters, digits and dashes: ${name}`)
  const dir = stepsDirOf(d, sid)
  fs.mkdirSync(dir, { recursive: true })
  const file = (ext: string) => path.join(dir, name + ext)
  if (fs.existsSync(file('.json'))) throw new Error(`session ${sid} already ran a step named ${name}`)
  // Written aside, then renamed: the CLI reads a whole file or none.
  fs.writeFileSync(file('.json.tmp'), JSON.stringify({ argv }) + '\n')
  fs.renameSync(file('.json.tmp'), file('.json'))
  const json = <V>(ext: string): V | null => { try { return JSON.parse(fs.readFileSync(file(ext), 'utf8')) as V } catch { return null } }
  return {
    name, argv,
    exit: () => {
      const e = json<Partial<LiveStepExit>>('.exit')
      return e ? { code: e.code ?? null, signal: e.signal ?? null, ...(e.error ? { error: e.error } : {}) } : null
    },
    output: () => { try { return fs.readFileSync(file('.out'), 'utf8') } catch { return '' } },
    started: () => json<{ pid: number | null; env: Record<string, string> }>('.started'),
  }
}

/** Every file the steps of `sid` left (their commands, outputs and exits), for a run's evidence. */
export function liveStepFiles(d: LiveDaemon, sid: string): string[] {
  try { return fs.readdirSync(stepsDirOf(d, sid)).map((n) => path.join(stepsDirOf(d, sid), n)) } catch { return [] }
}
