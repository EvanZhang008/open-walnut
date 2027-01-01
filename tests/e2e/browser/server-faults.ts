/**
 * A spec that allows its page no server fault: every 5xx answer goes on `found`, and the function it
 * gets back waits until each one is judged (await it before reading `found`).
 *
 * One answer is no fault: a server that just started indexes the notes, and tells a page that asks
 * meanwhile so with a 503 of its own code (src/core/notes-index-errors.ts); the page asks again. How
 * fast the first page opens decides whether it meets one (2026-12-27, the nightly run). Only that code,
 * read in the body. `expected`: what else the spec's own fixture answers by design.
 */
import type { Page, Response } from '@playwright/test'
import { NOTES_INDEX_BUILDING } from '../../../src/core/notes-index-errors'
import { errorBodyCode } from '../../../web/src/api/coming-back-codes'

export function watchServerFaults(page: Page, found: string[], expected: (status: number, path: string) => boolean = () => false): () => Promise<void> {
  const reads: Promise<void>[] = []
  page.on('response', (response) => {
    const status = response.status()
    const at = new URL(response.url()).pathname
    if (status < 500 || expected(status, at)) return
    const fault = () => { found.push(`${status} ${at}`) }
    reads.push(isNotesIndexBuilding(response).then((building) => { if (!building) fault() }))
  })
  return async () => { await Promise.all(reads) }
}

/** Whether this answer is the server saying the notes are still being indexed, and nothing else. */
export async function isNotesIndexBuilding(response: Response): Promise<boolean> {
  if (response.status() !== 503 || !new URL(response.url()).pathname.startsWith('/api/notes-v2')) return false
  return errorBodyCode(await response.json().catch(() => null)) === NOTES_INDEX_BUILDING
}
