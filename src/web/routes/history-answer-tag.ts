/**
 * A page that kept the rows of a whole history answer names that answer (`have=<tag>`), and gets
 * `unchanged` with no rows when the answer it would get now is the same one. An open of a chat nothing
 * was written in then crosses, parses and compares no row it already holds; the read behind it, its
 * host's word included, is the read it always was.
 *
 * The tag is the hash of the answer's JSON as it leaves (thread lines placed, raw fields taken off), so
 * `unchanged` is true by content whatever was asked with it: another tail, a row changed in place, a
 * thread that moved. What is left to the page is to name an answer only while it holds that answer's
 * rows as they came (web/src/hooks/history-answer-tag.ts).
 *
 * `have=` with nothing asks for the tag alone. A client that says nothing of it pays for no hash.
 *
 * The hash is answerDigest: the text's length and 64 bits of XXH3. A changed answer passes for the one
 * named only when both agree, by chance 1 in 2^64 (5e-20) for each open of a chat that changed. It is no
 * defence against words written to collide, which would only hide themselves from an open.
 */
import type { Response } from 'express'
import { answerDigest } from './threads-known-digest.js'

/** `res.json(answer)`, with its tag; or, when it is the answer `have` names, everything of it but its rows. */
export function jsonUnlessHeld<A extends { messages: unknown[] }>(res: Response, answer: A, have: string | undefined): void {
  if (have !== undefined) {
    const send = res.send.bind(res)
    // Express's json() writes the text and hands it to send(): hashed there, it is written once.
    res.send = ((body: unknown) => {
      res.send = send
      if (typeof body !== 'string' || !body.endsWith('}')) return send(body)
      const tag = answerDigest(body)
      return send(tag === have ? JSON.stringify({ ...answer, messages: [], unchanged: true, tag }) : `${body.slice(0, -1)},"tag":"${tag}"}`)
    }) as Response['send']
  }
  res.json(answer)
}
