/**
 * A made-up file as the store would keep it: every request numbered, every reply filed under it
 * (thread-requests-write.ts withRequests), so a rule that asks each message's own status reads it as it does live.
 * A file built by hand with answer slots alone has no such message. `read`: threads whose replies his reaction at that
 * time read, each marked as the store marks one he reacted to.
 */
import { emptyThreads, mergeThreads, type MergeOptions, type OrgThread, type ThreadsFile, type ThreadWriter } from '../../src/core/org/threads-model.js'
import { asStored } from '../../src/core/org/thread-merge-keeps.js'
import { statusItemsOf, messageStatus, type Status5Thread } from '../../src/core/org/thread-status5.js'
import { FIRST_MARKS, withRequests } from '../../src/core/org/thread-requests-write.js'
import { replyCardRead, setReadsNothingRead } from '../../src/core/org/reads-nothing.js'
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

/** The merge of `from` into `into` as the store writes it: both numbered before (`file` as it is when it is numbered already), every message of the kept card filed after. */
export function mergeStored(file: ThreadsFile, from: string, into: string, by: ThreadWriter, at: string, opts?: MergeOptions): { file: ThreadsFile; thread: OrgThread } {
  const before = file.threads.every((t) => t.tno !== undefined) ? file : numbered(file, at)
  const stored = asStored(before, mergeThreads(before, from, into, by, at, opts).file, Date.parse(at))
  return { file: stored, thread: stored.threads.find((t) => t.id === into)! }
}

/** Every message of the node on `t`, as its words and its status at `now`: what he is asked to read, and what he is done with. */
export const messagesOn = (t: OrgThread, now: string): Array<[words: string, status: string]> =>
  statusItemsOf(t as unknown as Status5Thread).flatMap((x) => (x.reply ? [[x.reply.r.text, messageStatus(x.item, Date.parse(now))] as [string, string]] : []))

/**
 * What a browser test writes as a node's threads file, as JSON: a hand-made file as the store would keep it (`numbered`). A thread
 * written with numbers of its own is the store's form already and stays as it is. What he has read is asked with the reply as
 * the card, as the server has it (reads-nothing.ts): without it his next question reads the answer before it.
 */
export const storedThreads = (file: { version: number; taskId: string; threads: readonly unknown[] }): string => {
  const all = file as unknown as ThreadsFile
  const kept = (t: OrgThread): boolean => t.messages.some((m) => (m as { req?: number }).req !== undefined)
  const was = replyCardRead()
  setReadsNothingRead(() => true)
  try {
    const made = numbered({ ...all, threads: all.threads.filter((t) => !kept(t)) }, new Date().toISOString())
    const byId = new Map(made.threads.map((t) => [t.id, t]))
    return JSON.stringify({ ...made, threads: all.threads.map((t) => byId.get(t.id) ?? t) })
  } finally { setReadsNothingRead(() => was) }
}
