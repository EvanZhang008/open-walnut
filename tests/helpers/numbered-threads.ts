/**
 * A made-up file as the store would keep it: every request numbered, every reply filed under it
 * (thread-requests-write.ts withRequests), so a rule that asks each message's own status reads it as it does live.
 * A file built by hand with answer slots alone has no such message. `read`: threads whose replies his reaction at that
 * time read, each marked as the store marks one he reacted to.
 */
import { emptyThreads, type OrgThread, type ThreadsFile } from '../../src/core/org/threads-model.js'
import { FIRST_MARKS, withRequests } from '../../src/core/org/thread-requests-write.js'
import type { ThreadReply } from '../../src/core/org/thread-requests.js'

type Head = { replies?: ThreadReply[] }

/** `file` with every reply up to that time on the threads named in `read` marked as one his reaction read. */
export function readUpTo(file: ThreadsFile, read: Record<string, string>): ThreadsFile {
  const seen = <M extends object>(m: M, upTo: string): M => ((m as Head).replies
    ? { ...m, replies: (m as Head).replies!.map((r) => (r.acted || r.kind === 'ask' || r.at > upTo ? r : { ...r, acted: { at: upTo, how: 'reaction' } })) } : m)
  return { ...file, threads: file.threads.map((t) => (read[t.id] ? { ...t, messages: t.messages.map((m) => seen(m, read[t.id]!)), ...(t.opener ? { opener: seen(t.opener, read[t.id]!) } : {}) } as OrgThread : t)) }
}

export const numbered = (file: ThreadsFile, at: string, read: Record<string, string> = {}): ThreadsFile =>
  readUpTo(withRequests(emptyThreads(file.taskId), file, { node: file.taskId, marks: FIRST_MARKS, at }).file, read)
