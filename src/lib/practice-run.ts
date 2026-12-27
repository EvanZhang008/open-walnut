/**
 * A practice session's `walnut` calls say themselves that they are a test run.
 *
 * 2026-12-26: a session tried out a prompt on `claude -p`, and took every WALNUT_ variable out of its
 * environment to keep it apart. The practice agent ran `walnut`, which found the host's own connection by
 * its default path: 49 thread_create calls for a made-up task reached the user's Walnut, and nothing in
 * them said they were practice. So a call made inside Claude Code that names no session, while a process
 * above it holds one, is labelled `practice-in-<session>`: the user's own Walnut then refuses its writes
 * as any test run's (core/test-run.ts). A Claude Code the user started in a terminal has no Walnut session
 * above it, and a session's own calls name theirs: neither is touched.
 *
 * Read by the walnut commands at their start (cli.ts, cli-fast.ts, wn-cli.ts), never by a server.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { psProgram } from '../utils/ps-program.js'

export const PRACTICE_LABEL = 'practice-in-'
const MAX_DEPTH = 40
const SID = /^[A-Za-z0-9._:-]{4,80}$/

export interface ParentProcess { ppid: number; sid?: string }
export type ReadProcess = (pid: number) => Promise<ParentProcess | null>

async function readLinux(pid: number): Promise<ParentProcess | null> {
  const stat = await readFile(`/proc/${pid}/stat`, 'latin1')
  // The name in parentheses may hold spaces and parentheses: the parent is the second field after the last one.
  const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
  // Another user's process shows no environment: it is no session of this one.
  const env = await readFile(`/proc/${pid}/environ`, 'latin1').catch(() => '')
  const sid = env.split('\0').find((v) => v.startsWith('WALNUT_SESSION_ID='))?.slice('WALNUT_SESSION_ID='.length)
  return { ppid, ...(sid ? { sid } : {}) }
}

function readPs(pid: number): Promise<ParentProcess | null> {
  return new Promise((resolve) => {
    execFile(psProgram(), ['-Eww', '-o', 'ppid=', '-o', 'command=', '-p', String(pid)], { timeout: 2_000, maxBuffer: 4 << 20 }, (err, out) => {
      if (err) { resolve(null); return }
      const sid = / WALNUT_SESSION_ID=(\S+)/.exec(out)?.[1]
      resolve({ ppid: Number.parseInt(out.trim(), 10), ...(sid ? { sid } : {}) })
    })
  })
}

const readProcess: ReadProcess = process.platform === 'linux' ? readLinux : readPs

/** The label of a practice session's call, or undefined for any other call. */
export async function practiceLabelOf(env: NodeJS.ProcessEnv, parent: number, read: ReadProcess = readProcess): Promise<string | undefined> {
  const has = (name: string): boolean => !!(env[name] ?? '').trim()
  if (!has('CLAUDECODE') || has('WALNUT_SESSION_ID') || has('WALNUT_TEST_RUN') || has('WALNUT_CHECK_TOKEN')) return undefined
  let pid = parent
  for (let i = 0; i < MAX_DEPTH && pid > 1; i++) {
    const p = await read(pid).catch(() => null)
    if (!p) return undefined
    if (p.sid && SID.test(p.sid)) return `${PRACTICE_LABEL}${p.sid.slice(0, 8)}`
    pid = p.ppid
  }
  return undefined
}

/** Puts the label where every walnut command reads it (`WALNUT_TEST_RUN`), once at its start. */
export async function markPracticeRun(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const label = await practiceLabelOf(env, process.ppid)
  if (label) env.WALNUT_TEST_RUN = label
}
