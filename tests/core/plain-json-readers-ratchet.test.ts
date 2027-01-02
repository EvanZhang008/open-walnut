/**
 * A store file that looking readers read often is parsed once per version of it (utils/json-kept.ts
 * readJsonFileKept), never once per read (utils/fs.ts readJsonFile).
 *
 * 2026-11-21: session-requests.json (0.6 MB) was parsed about 1,000 times in ten minutes. 2026-12-15,
 * the Mac after a wake: approvals.json (0.8 MB) 64 times for 6 writes, 50 MB of text turned into
 * objects that were garbage a moment later while the collector was held off. Each was one more
 * module that read its whole store with a plain readJsonFile on every look.
 *
 * Two guards, on the TypeScript syntax tree (a generic of any depth, a call through a namespace):
 *   - the stores the memory burst lines named read their own file only through the kept read: no
 *     plain readJsonFile of it and no JSON.parse of a readFile;
 *   - every file's plain readJsonFile calls are exactly the count below, so a new one anywhere fails
 *     (also beside a removed one elsewhere). A new one: use readJsonFileKept for a reader that only
 *     looks (it hands out a shared, frozen value: copy what you hand on), or, for a small file read
 *     rarely, add it here with why in the commit. A removed one: lower its count.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const SRC = path.resolve(__dirname, '../../src')
/** Where readJsonFile and the kept read live: their own calls are the definition. */
const OWN = new Set(['utils/fs.ts', 'utils/json-kept.ts'])
/** The stores a memory burst line named among its biggest files, and the plain reads each keeps (none of its store). */
const KEPT_STORES: Record<string, number> = {
  'core/approvals/store.ts': 0,
  // Its alive clock (a few bytes), never the requests file.
  'core/session-requests.ts': 1,
}
/** Every file's plain readJsonFile calls (2026-12-15, after the approvals store moved to the kept read). */
const PLAIN_READS: Record<string, number> = {
  'core/agents/engine-split.ts': 1,
  'core/approvals/held-asks.ts': 5,
  'core/approvals/led-mirrors.ts': 1,
  'core/approvals/led-state.ts': 1,
  'core/artifacts/migrate.ts': 3,
  'core/artifacts/rollback.ts': 1,
  'core/boards/board-store.ts': 1,
  'core/browser-control/agent-actions.ts': 1,
  'core/browser-control/sites.ts': 1,
  'core/chat-history.ts': 1,
  'core/conversations.ts': 5,
  'core/cron/store.ts': 2,
  'core/focus-spaces/active.ts': 1,
  'core/focus-spaces/store.ts': 1,
  'core/hosts/host-auth-alert.ts': 1,
  'core/hosts/local-network-alert.ts': 1,
  'core/battery-alert.ts': 1,
  'core/hosts/ssh-cert-expiry-alert.ts': 1,
  'core/human-inbox/complete-archive.ts': 1,
  'core/human-inbox/item-ledger.ts': 1,
  'core/notifications/companion-feed.ts': 1,
  'core/notifications/store.ts': 2,
  'core/observability/incidents.ts': 1,
  'core/org/held-threads.ts': 2,
  'core/org/morning-report.ts': 1,
  'core/org/reflection/state.ts': 1,
  'core/org/thread-numbers.ts': 1,
  // Its own state, read once a start (org/threads-old-reads.json), and for cards put back by hand.
  'core/org/thread-node-steps.ts': 2,
  // The write under way, with every card's hash: read by the next such run, which stops when it cannot be read.
  // The notes of the cards put back by hand (org/threads-before-wip/swept-back).
  'core/org/thread-swept-back.ts': 3,
  'core/org/thread-one-shape-counts.ts': 1,
  'core/org/thread-one-shape-notes.ts': 1,
  'core/org/thread-one-shape-run.ts': 1,
  // Its own state, read once a start (org/threads-shapes.json).
  'core/org/thread-shapes.ts': 1,
  // A node as its file holds it, for that same run (storedThreads).
  'core/org/threads-store.ts': 1,
  'core/plugin-sources.ts': 1,
  'core/plugins/boot-sentinel.ts': 1,
  'core/plugins/plugin-storage.ts': 4,
  // Read once in a process's life, before the first sync poll.
  'core/private-tasks/exit-clean-kept.ts': 1,
  'core/push/quiet-hold.ts': 1,
  'core/quiet/quiet-state.ts': 1,
  'core/replication/kinds/conversations.ts': 1,
  'core/replication/kinds/prefs.ts': 1,
  'core/router/reconcile.ts': 1,
  'core/router/simplify-migration.ts': 2,
  // Its told record (one small entry per silenced job), read once per 5-minute sweep.
  'core/routines/host-away.ts': 1,
  'core/routines/trigger-completion-pause.ts': 1,
  'core/routines/trigger-state.ts': 1,
  'core/session-db-migration.ts': 1,
  'core/session-queue-store.ts': 3,
  'core/session-requests.ts': 1,
  'core/sessions/ask-walnut-launch.ts': 1,
  'core/sessions/machine-stop.ts': 1,
  'core/sessions/op-call-log.ts': 1,
  'core/sessions/saved-messages.ts': 1,
  'core/sessions/user-asks.ts': 1,
  'core/side-questions.ts': 8,
  'core/source-task-claims.ts': 1,
  'core/stt/media-hold.ts': 1,
  'core/task-db-migration.ts': 1,
  'core/topics/topics-store.ts': 3,
  'core/triage/state.ts': 1,
  // A few KB, read to be changed, every five minutes.
  'core/watch-guard/told.ts': 1,
  'integrations/jira/sync.ts': 1,
  'integrations/mail/intake-pending.ts': 1,
  'integrations/microsoft-todo.ts': 8,
  'web/routes/drafts.ts': 1,
  'web/routes/ui-prefs.ts': 1,
}

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sources(p, out)
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

const calleeName = (e: ts.Expression): string => ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ''

/** A call of readFile or readFileSync anywhere under `node`. */
function readsAFile(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && /^readFile(Sync)?$/.test(calleeName(node.expression))) return true
  return !!ts.forEachChild(node, (c) => (readsAFile(c) ? true : undefined))
}

/** In one file's text: its plain readJsonFile calls, and its JSON.parse calls of a file read (`JSON.parse(await fs.readFile(...))`). */
export function readsOf(text: string, file = 'x.ts'): { plain: number; parsedReads: number } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  let plain = 0
  let parsedReads = 0
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (calleeName(callee) === 'readJsonFile') plain++
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'parse' && ts.isIdentifier(callee.expression)
        && callee.expression.text === 'JSON' && node.arguments.some(readsAFile)) parsedReads++
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { plain, parsedReads }
}

describe('plain JSON store reads', () => {
  const counts = new Map<string, { plain: number; parsedReads: number }>()
  for (const file of sources(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/')
    if (OWN.has(rel)) continue
    counts.set(rel, readsOf(fs.readFileSync(file, 'utf8'), file))
  }

  it('the counter finds calls of any generic, through a namespace, and skips comments, strings, imports and the kept read', () => {
    expect(readsOf([
      "import { readJsonFile } from './fs.js'",
      '// readJsonFile(file) in a comment',
      '/* readJsonFile<X>(file) */',
      "const s = 'readJsonFile(file)'",
      'const a = await readJsonFile<Store>(file, EMPTY)',
      'const b = await readJsonFile(file, null)',
      'const c = await readJsonFileKept(file, EMPTY)',
      "const d = await (await import('./fs.js')).readJsonFile(file, EMPTY)",
      'const e = await readJsonFile<Record<string, Row>>(file, {})',
      'const f = await readJsonFile<Partial<Store> | null>(file, null)',
      'const g = await readJsonFile<Map<string, Array<Record<string, number>>>>(file, null)',
    ].join('\n')).plain).toBe(6)
    expect(readsOf([
      "const a = JSON.parse(await fs.readFile(file, 'utf8'))",
      "const b = JSON.parse(fs.readFileSync(file, 'utf8')) as Store",
      'const c = JSON.parse(text)',
    ].join('\n')).parsedReads).toBe(2)
  })

  it('the stores the burst lines named read their own file only through the kept read', () => {
    for (const [store, kept] of Object.entries(KEPT_STORES)) {
      expect(counts.has(store), store).toBe(true)
      expect(counts.get(store)!.plain, `${store} reads its store with a plain readJsonFile: use readJsonFileKept`).toBeLessThanOrEqual(kept)
      expect(counts.get(store)!.parsedReads, `${store} parses a file it read itself: use readJsonFileKept`).toBe(0)
    }
  })

  it('every file keeps exactly its plain readJsonFile calls', () => {
    const now = Object.fromEntries([...counts].filter(([, c]) => c.plain > 0).map(([f, c]) => [f, c.plain]))
    expect(now, 'a plain readJsonFile was added (use readJsonFileKept for a looking reader) or removed (lower its count here)').toEqual(PLAIN_READS)
  })
})
