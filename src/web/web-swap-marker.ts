/**
 * Which commit's web app this server serves. A full deploy builds the server and its web app from
 * one commit (build-info.json's `commit`), but a deploy that changes only the web app swaps it under
 * the running server (scripts/deploy-web.sh, scripts/web-swap.mjs) and leaves the server's build as
 * it was. That swap leaves a marker in the static dir naming the web app's commit; /api/config
 * reports it as build.webCommit, so a reader of `build` sees both (2026-12-02: build.commit still
 * said 627ee6654 while the web app served was 69f296b82c, and a task judged production by it).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { bundleIdInHtml } from './static-mirror.js'

/** The marker's name: the same as scripts/web-swap.mjs MARKER (tests/web/web-swap-marker.test.ts). */
export const WEB_SWAP_MARKER = '.walnut-web-swap'

/** The commit a web swap left in `staticDir` (12 hex), or null: none, unreadable, or not a commit. */
export async function swappedWebCommit(staticDir: string | null | undefined): Promise<string | null> {
  if (!staticDir) return null
  try {
    const s = (await fsp.readFile(path.join(staticDir, WEB_SWAP_MARKER), 'utf8')).trim()
    return /^[0-9a-f]{7,40}$/.test(s) ? s : null
  } catch {
    return null
  }
}

/**
 * `build` as /api/config and /api/health report it: the server's own build, and in webCommit the
 * commit of the web app it serves (the swap's marker, else the server's commit).
 */
export async function buildWithWebCommit<B extends { commit: string | null }>(build: B, staticDir: string | null | undefined): Promise<B & { webCommit: string | null }> {
  return { ...build, webCommit: (await swappedWebCommit(staticDir)) ?? build.commit ?? null }
}

/**
 * The entry bundle `staticDir` serves now, read off its index.html (the server's own copy of it is
 * refreshed only every 60 s, and a swap is read right after it lands); null when it cannot be read.
 */
export async function servedBundleNow(staticDir: string | null | undefined): Promise<string | null> {
  if (!staticDir) return null
  try {
    return bundleIdInHtml(await fsp.readFile(path.join(staticDir, 'index.html'), 'utf8'))
  } catch {
    return null
  }
}
