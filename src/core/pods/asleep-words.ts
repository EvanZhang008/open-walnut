/** What a reader is told of a pod that is down. Only leaf imports: the page words its line by these too (web stale-banner-text.ts). */
import { pointInTime } from '../time-words.js'

/** Something only the pod itself can do or show. */
export const POD_ASLEEP = 'This task\'s pod is asleep or only just waking. A message to the task wakes it.'

const UNREAD = 'This task\'s pod is asleep or only just waking, and newer messages may be on it.'
/** Its conversation, when no whole copy of it is here (asleep-copy.ts): what is shown may lack the newest. `readAt`: when that was read. */
export function podAsleepUnread(readAt?: string): string {
  const when = pointInTime(readAt ?? '', { dated: true })
  return `${UNREAD}${when && ` Shown as last read on ${when}.`} A message to the task wakes it, and the rest shows once it is awake.`
}
/** The same once the pod is gone: no copy of it can be read now, and no message brings back what none holds. */
export const POD_GONE_UNREAD = 'This task\'s pod is gone, and the copy of this conversation cannot be read now. What Walnut read of it before is shown.'
/** One of the two sentences above: whole as it is, with nothing reconnecting. */
export const saysPodUnread = (reason: string): boolean => reason.startsWith(UNREAD) || reason === POD_GONE_UNREAD

/** A file that is in no copy, as the viewer says it. */
export const POD_ASLEEP_FILE = 'This file is only on the task\'s pod, which is asleep or only just waking. A message to the task wakes it, and then the file opens.'
