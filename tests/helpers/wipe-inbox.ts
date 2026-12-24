/**
 * An empty home with no letter in it, for a test of the letter store (tests/core/*letter*, sign-in*).
 *
 * A write the last test's events started (a reply's delivery, the notification of a letter) can still
 * be going when the home is wiped, and it puts that test's letters back: the next test's send then
 * reads as one sent before. A wait for the store's queue before the wipe does not hold it, since the
 * write may join the queue after. So the home is wiped until the store itself reads empty.
 */
import fs from 'node:fs/promises'
import { listLetters } from '../../src/core/human-inbox/store.js'

export async function wipeInbox(home: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await listLetters().catch(() => {})
    await fs.rm(home, { recursive: true, force: true })
    await fs.mkdir(home, { recursive: true })
    const [open, closed] = await Promise.all([listLetters(), listLetters({ archived: true })])
    if (!open.letters.length && !closed.letters.length) return
  }
  throw new Error('letters of the last test are back after each of five wipes')
}
