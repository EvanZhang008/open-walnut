/** Test helper: a message the companion holds (core/send-queue.ts), as it stands some seconds later. */
import path from 'node:path'

/** The held message was accepted `ms` earlier than it was: long enough that a wait on a copy at the Mac is said (core/send-wait.ts SOON_MS). */
export async function ageHeldSend(messageId: string, ms?: number): Promise<void> {
  const { bankedSendFor } = await import('../../src/core/send-queue.js')
  const { SOON_MS } = await import('../../src/core/send-wait.js')
  const { writeJsonFile } = await import('../../src/utils/fs.js')
  const { SEND_QUEUE_DIR } = await import('../../src/constants.js')
  const row = await bankedSendFor(messageId)
  if (!row) throw new Error(`no held send ${messageId}`)
  await writeJsonFile(path.join(SEND_QUEUE_DIR, `${row.opId}.json`), { ...row, acceptedAt: (row.acceptedAt ?? Date.parse(row.at)) - (ms ?? SOON_MS) })
}
