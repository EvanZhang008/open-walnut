/**
 * A node's threads as the Threads database's load in place read them before the boot read existed
 * (src/core/org/threads-db.ts loadNode at 92f50686c6, 2026-12-17), kept here line for line so that
 * it does not move with the product: what the boot read's answer is compared with
 * (tests/core/org/threads-boot-read*.test.ts). It reads on a connection of its own, so nothing it
 * does is counted as the store's.
 */
import Database from '../../src/lib/sqlite.js'
import { CLOSED_KEEP_MS, liftLegacyWatch, withoutErrorAnswer, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../src/core/org/threads-model.js'
import { withoutOpeningTagsIn } from '../../src/core/org/thread-open-tags.js'
import { withLiveRe } from '../../src/core/org/thread-box-follow-up.js'
import { expandAnswerRefs } from '../../src/core/org/thread-answer-refs.js'

export interface BaseLoad { file: ThreadsFile; pos: number[]; texts: string[] }

/** `file`: the database's path. Every node asked for, each as that load read it at `now`. */
export function baseLoadNodes(file: string, nodes: readonly string[], now = Date.now()): Map<string, BaseLoad> {
  const h = new Database(file, { readonly: true })
  try {
    const from = now - CLOSED_KEEP_MS
    const out = new Map<string, BaseLoad>()
    for (const node of nodes) {
      const heads = h.prepare(`SELECT id, pos, body FROM threads WHERE node = ? AND (closed = 0 OR closed_at IS NULL OR closed_at >= ?) ORDER BY pos`)
        .all(node, from) as Array<{ id: string; pos: number; body: string }>
      if (!heads.length) { out.set(node, { file: { version: 1, taskId: node, threads: [] }, pos: [], texts: [] }); continue }
      const msgs = h.prepare(`SELECT m.thread_id AS tid, m.body AS body FROM thread_messages m
        JOIN threads t ON t.node = m.node AND t.id = m.thread_id
        WHERE m.node = ? AND (t.closed = 0 OR t.closed_at IS NULL OR t.closed_at >= ?) ORDER BY m.thread_id, m.seq`)
        .all(node, from) as Array<{ tid: string; body: string }>
      const byThread = new Map<string, string[]>()
      for (const m of msgs) {
        const list = byThread.get(m.tid)
        if (list) list.push(m.body); else byThread.set(m.tid, [m.body])
      }
      const threads: OrgThread[] = []
      for (const r of heads) {
        const thread = liftLegacyWatch(JSON.parse(r.body) as OrgThread)
        const texts = byThread.get(r.id) ?? []
        thread.messages = expandAnswerRefs(texts.map((t) => JSON.parse(t) as ThreadMessage)).map(withoutErrorAnswer)
        withoutOpeningTagsIn(thread)
        const live = withLiveRe(thread)
        if (live !== thread) thread.messages = live.messages
        threads.push(thread)
      }
      // The text a write compares with, as the cache kept it after that load (threads-sync.ts keepCache).
      out.set(node, { file: { version: 1, taskId: node, threads }, pos: heads.map((r) => r.pos), texts: threads.map((t) => JSON.stringify(t)) })
    }
    return out
  } finally {
    h.close()
  }
}
