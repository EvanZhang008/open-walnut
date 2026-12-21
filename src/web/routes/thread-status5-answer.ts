/**
 * The ONE serializer of `status5` (threads_conversation_status; core/org/thread-status5.ts): every
 * answer of the threads routes that carries a thread (`thread`) or a list of them (`threads`) gets each
 * thread's five-status and each message's, judged once on the thread as it is answered. Mounted on the
 * threads routes' paths (org-threads-v1.ts, thread-items-v1.ts), so every read and every write answers
 * alike: a client that replaces its copy with a write's answer keeps the served word. Runs at res.json,
 * before res.send, so the list's `?known=` digest (threads-known-digest.ts) reads the bytes with it.
 * Off: the answers as before.
 */
import type { RequestHandler, Response } from 'express'
import { status5Served, type Status5Field } from '../../core/org/thread-status5-served.js'

type ThreadShape = { id: string; messages: unknown[] }
const isThread = (v: unknown): v is ThreadShape => !!v && typeof v === 'object' && typeof (v as ThreadShape).id === 'string' && Array.isArray((v as ThreadShape).messages)

/** `body` with `status5` on its thread and on each thread of its list; `body` itself when it carries none. Pure but for `add`. */
export function withStatus5Answer(body: unknown, add: (t: object) => Status5Field): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  const b = body as Record<string, unknown>
  const one = isThread(b.thread) ? { thread: { ...b.thread, ...add(b.thread) } } : null
  const many = Array.isArray(b.threads) && b.threads.some(isThread) ? { threads: b.threads.map((t) => (isThread(t) ? { ...t, ...add(t) } : t)) } : null
  return one || many ? { ...b, ...one, ...many } : body
}

/** The middleware: reads the switch once for the request, then serializes every answer through withStatus5Answer. */
export const status5Answers: RequestHandler = (_req, res, next) => {
  status5Served().then((add) => {
    if (add) {
      const json = res.json.bind(res)
      res.json = ((body?: unknown) => json(withStatus5Answer(body, add))) as Response['json']
    }
    next()
  }, () => next())
}
