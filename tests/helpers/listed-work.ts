/**
 * Detached work as a service lists it (src/providers/detached-registry.ts), for the launcher's
 * tests: a process of its own group with its registry entry, and the real stop script beside it.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { installStopScript, processStart, registryFile, registryText, type DetachedKind } from '../../src/providers/detached-registry.js'

export interface ListedWork {
  /** Starts one listed piece of work; resolves with its pid. */
  start(kind: DetachedKind, id: string): Promise<number>
  /** The pid still runs the work started here. */
  runs(pid: number): boolean
  /** Ends what is left of it (only the children this helper started). */
  end(): void
}

export async function listedWork(registry: string): Promise<ListedWork> {
  fs.mkdirSync(registry, { recursive: true, mode: 0o700 })
  await installStopScript(registry)
  const children = new Map<number, ChildProcess>()
  return {
    async start(kind, id) {
      const child = spawn('/bin/sleep', ['600'], { stdio: 'ignore', detached: true })
      const pid = child.pid!
      children.set(pid, child)
      const lstart = await processStart(pid)
      if (!lstart) throw new Error(`no start time for pid ${pid}`)
      fs.writeFileSync(registryFile(registry, kind, id), registryText({ kind, id, pid, pgid: pid, lstart }))
      return pid
    },
    runs: (pid) => { const c = children.get(pid); return !!c && c.exitCode === null && c.signalCode === null },
    end: () => { for (const c of children.values()) c.kill('SIGKILL') },
  }
}

/** The kinds a stub version says it takes over before it is ready, one per line, as a service writes them. */
export const adoptsText = (kinds: readonly DetachedKind[]): string => kinds.map((k) => `${k}\n`).join('')

export const registryOf = (state: string): string => path.join(state, 'detached')
