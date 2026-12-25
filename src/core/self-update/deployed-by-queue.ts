/**
 * Whether a source checkout's Walnut goes live through the deploy queue
 * (scripts/lib/deploy-queue.sh): each deploy replaces the running server, so the person
 * has nothing to pull. The queue writes the time of its last deploy that served; one in
 * the last 30 days counts. A checkout run with `bun run dev:prod` by hand has none.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const RECENT_MS = 30 * 24 * 3600_000

export async function deployedByQueue(env: Record<string, string | undefined> = process.env, now = Date.now()): Promise<boolean> {
  const dir = env.WALNUT_DEPLOY_QUEUE_DIR || path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), '.local', 'state'), 'open-walnut', 'deploy-queue')
  const at = Number((await fs.readFile(path.join(dir, 'last-restart'), 'utf8').catch(() => '')).trim()) * 1000
  return at > 0 && now - at < RECENT_MS
}
