/** What a reader is told of a pod that is down. No imports: the page words its line by these too (web stale-banner-text.ts). */

/** Something only the pod itself can do or show. */
export const POD_ASLEEP = 'This task\'s pod is asleep or only just waking. A message to the task wakes it.'

const UNREAD = 'This task\'s pod is asleep or only just waking, and newer messages may be on it.'
/** Its conversation, when no whole copy of it is here (asleep-copy.ts): what is shown may lack the newest. `readAt`: when that was read. */
export function podAsleepUnread(readAt?: string): string {
  const at = new Date(readAt ?? '')
  const when = Number.isNaN(at.getTime()) ? '' : ` Shown as last read on ${at.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`
  return `${UNREAD}${when} A message to the task wakes it, and the rest shows once it is awake.`
}
export const saysPodAsleepUnread = (reason: string): boolean => reason.startsWith(UNREAD)

/** A file that is in no copy, as the viewer says it. */
export const POD_ASLEEP_FILE = 'This file is only on the task\'s pod, which is asleep or only just waking. A message to the task wakes it, and then the file opens.'
