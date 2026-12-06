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
