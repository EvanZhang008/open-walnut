/**
 * A made-up file as the store would keep it: every request numbered, every reply filed under it
 * (thread-requests-write.ts withRequests), so a rule that asks each message's own status reads it as it does live.
 * A file built by hand with answer slots alone has no such message. `read`: threads whose replies his reaction at that
 * time read, each marked as the store marks one he reacted to.
 */
import { emptyThreads, mergeThreads, normalizeThreads, type MergeOptions, type OrgThread, type ThreadsFile, type ThreadWriter } from '../../src/core/org/threads-model.js'
import { asStored } from '../../src/core/org/thread-merge-keeps.js'
import { statusItemsOf, messageStatus, type Status5Thread } from '../../src/core/org/thread-status5.js'
import { FIRST_MARKS, withRequests } from '../../src/core/org/thread-requests-write.js'
import { replyCardRead, setReadsNothingRead } from '../../src/core/org/reads-nothing.js'
import { oldReadsOf, withReads } from '../../src/core/org/thread-old-reads.js'
import { named } from '../../src/core/org/which-message-name.js'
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
 * the card, as the server has it (reads-nothing.ts). A server's start gives older cards the marks of what he had read
 * (thread-old-reads.ts) and the ids of the messages its words are, and a test writes under a server that started already: so they are given here, the same way.
 */
export const storedThreads = (file: { version: number; taskId: string; threads: readonly unknown[] }): string => {
  const all = file as unknown as ThreadsFile
  const kept = (t: OrgThread): boolean => t.messages.some((m) => (m as { req?: number }).req !== undefined)
  return asServerReads(() => {
    const made = numbered({ ...all, threads: all.threads.filter((t) => !kept(t)) }, new Date().toISOString())
    const byId = new Map(made.threads.map((t) => [t.id, t]))
    const threads = all.threads.map((t) => byId.get(t.id) ?? t), now = Date.now(), since = new Date(now).toISOString()
    const reads = new Map(normalizeThreads(JSON.parse(JSON.stringify({ ...made, threads })), all.taskId).threads.map((t) => [t.id, oldReadsOf(t, since, now)]))
    return JSON.stringify({ ...made, threads: threads.map((t) => { const m = reads.get(t.id), is = named(t); return m ? withReads(is, m) : is }) })
  })
}

/** The same for a stored file (`was`, as JSON) that one more write made `next`: an answer the write put on his message is filed under it as the store files it. */
export const storedNext = (was: string, next: { version: number; taskId: string; threads: readonly unknown[] }): string => {
  const cur = JSON.parse(was) as ThreadsFile, more = cur.threads.flatMap((t) => t.messages).length + cur.threads.length + 1
  return asServerReads(() => JSON.stringify(withRequests(cur, next as unknown as ThreadsFile, { node: cur.taskId, marks: { req: more, thread: more }, at: new Date().toISOString() }).file))
}

function asServerReads<T>(run: () => T): T {
  const was = replyCardRead()
  setReadsNothingRead(() => true)
  try { return run() } finally { setReadsNothingRead(() => was) }
}

/** What numbering writes on a thread and on its messages (thread-requests-write.ts withRequests), beside everything else they hold. */
const HEAD_NUMBERS = ['n', 'req', 'round', 'replies', 'answerFiled', 'in'] as const
const THREAD_NUMBERS = ['tno', 'nextN', 'reqs'] as const
const without = <T extends object>(o: T, keys: readonly string[]): T => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))) as T

/** `t` without its numbers and its filed replies: a card as it stood before numbers, and what a test compares when it means the rest. */
export function unnumbered<T extends { messages: readonly object[] }>(t: T): T {
  const opener = (t as { opener?: object }).opener
  return { ...without(t, THREAD_NUMBERS), messages: t.messages.map((m) => without(m, HEAD_NUMBERS)), ...(opener ? { opener: without(opener, HEAD_NUMBERS) } : {}) }
}

/** The node's stored threads changed as they lie, by no write that numbers or files anything (threads-store.ts rewriteThreads). */
async function restore(node: string, change: (t: OrgThread) => OrgThread): Promise<void> {
  const { rewriteThreads } = await import('../../src/core/org/threads-store.js')
  await rewriteThreads(node, (stored) => {
    const file = stored as ThreadsFile
    return { file: { ...file, threads: file.threads.map(change) }, ids: new Set(file.threads.map((t) => t.id)) }
  })
}

/** The node's stored threads as a Walnut from before numbers left them. */
export const storeBeforeNumbers = (node: string): Promise<void> => restore(node, unnumbered)

/** The stored card with no reply that holds `text`: words the card shows and no message says, as an older Walnut left them. */
export const storeUnheld = (node: string, threadId: string, text: string): Promise<void> => {
  const drop = <M extends object>(m: M): M => ((m as Head).replies ? { ...m, replies: (m as Head).replies!.filter((r) => r.text !== text) } : m)
  return restore(node, (t) => (t.id === threadId ? { ...t, messages: t.messages.map(drop), ...(t.opener ? { opener: drop(t.opener) } : {}) } as OrgThread : t))
}

/** The node's stored threads numbered as its next write leaves them: a file a test wrote by hand, then compared with what a write left alone. */
export async function storeNumbered(node: string): Promise<void> {
  const { writeThreadsFor } = await import('../../src/core/org/threads-store.js')
  await writeThreadsFor(node, (cur) => ({ file: { ...cur }, out: null }))
}
