/**
 * Ratchet: a worker thread that opens SQLite holds no open connection when it posts its answer, and
 * has a close at all.
 *
 * The parent ends such a worker on its answer (`worker.terminate()` in checkpointOffThread,
 * readOffThread, the late index build, the pre-ledger owners read). A connection still open then is
 * torn down with the thread instead of closed by the worker. 2026-12-14, the leader start guard
 * (tests/core/task-store-leader-boot-budget.test.ts) with a probe on every connection of the task store:
 * right after the periodic checkpointer's PASSIVE checkpoint, whose worker closed its connection in a
 * `finally` after posting, the WAL was started again and truncated (its salt one up, 0 frames, the -wal
 * 0 bytes) within 2 ms, in 12 of 14 runs, with no other connection opened, written or checkpointed in
 * between, the worker's close cut short or never reached. Starting the WAL again moves
 * `PRAGMA data_version` on every other connection of the file, so the server's task store cache read it
 * as another connection's commit, dropped its 8,853 rows, and the next reader loaded them again in place
 * on the loop thread (138 ms). With the connection closed before the answer: 0 of 4, the WAL left as the
 * checkpoint left it. src/lib/sqlite-read-worker.ts closed its reads first for the same reason already.
 *
 * What is read: every string or template literal in src/ that is a worker's source opening SQLite (it
 * names `parentPort` and `new Database(`), and a `+` chain of literals, parsed as JavaScript (an
 * interpolated `${...}` reads as a value). It is walked in the order it runs, a connection open from a
 * `new Database(` to a close: a `.close(` call, or a call of a function of the source that makes one
 * (a `closeAll`). Refused:
 *  - a `postMessage(` while a connection may be open: after the open with no close between, in a
 *    `finally` after its try or catch posted, or in a `catch` entered from a throw while one was open
 *    (an empty catch after a close counts as closed: that close failed);
 *  - a worker source with no close at all.
 * A worker that answers messages (`parentPort.on('message', ...)`) holds its connection between
 * requests by design: only its close is required, which its parent asks for before it terminates it
 * (sqlite-read-worker.ts's kept reader, standby/sqlite-pin.ts, plugins/plugin-storage.ts).
 * Not seen: a worker that is its own module file (none in src/ opens SQLite today; this fails when one
 * appears, with `parentPort` imported from worker_threads and `new Database(`), and a source assembled
 * at run time from parts that are not literals.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { loadSources } from '../helpers/source-files.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

const isWorkerSource = (text: string) => text.includes('parentPort') && text.includes('new Database(')

/** What a worker source does wrong, one line each: an answer posted with a connection open, or no close at all. */
function workerProblems(workerSource: string): string[] {
  const sf = ts.createSourceFile('worker.js', workerSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const out: string[] = []
  const text = (n: ts.Node) => n.getText(sf).replace(/\s+/g, ' ').slice(0, 100)
  const longLived = /parentPort\.(?:on|once|addListener)\(\s*['"]message['"]/.test(workerSource)
  const any = (n: ts.Node | undefined, test: (m: ts.Node) => boolean): boolean => {
    let found = false
    const see = (m: ts.Node): void => { if (found) return; if (test(m)) { found = true; return } ts.forEachChild(m, see) }
    if (n) see(n)
    return found
  }
  // The source's own functions that close a connection (a `closeAll`): a call of one is a close.
  const closers = new Set<string>()
  const isClose = (n: ts.Node) => ts.isCallExpression(n) && ((ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'close') || (ts.isIdentifier(n.expression) && closers.has(n.expression.text)))
  const fnOf = (n: ts.Node): { name: string; body: ts.Node } | null => {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) return { name: n.name.text, body: n.body }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) return { name: n.name.text, body: n.initializer.body }
    return null
  }
  for (let grew = true; grew;) {
    grew = false
    const look = (n: ts.Node): void => {
      const fn = fnOf(n)
      if (fn && !closers.has(fn.name) && any(fn.body, isClose)) { closers.add(fn.name); grew = true }
      ts.forEachChild(n, look)
    }
    look(sf)
  }
  const isOpen = (n: ts.Node) => ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Database'
  const isPost = (n: ts.Node) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'postMessage'
  const isHandler = (n: ts.Node) => longLived && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
    && /^(?:on|once|addListener)$/.test(n.expression.name.text) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'parentPort'
  /** Whether a connection may be open after `n`, and whether a throw inside it can leave one open. */
  interface Flow { open: boolean; throwOpen: boolean }
  const walk = (n: ts.Node, open: boolean): Flow => {
    // A message handler holds its connection by design; a closer runs where it is called, not where it is made.
    if (isHandler(n)) return { open, throwOpen: false }
    const fn = fnOf(n)
    if (fn && closers.has(fn.name)) return { open, throwOpen: false }
    if (ts.isTryStatement(n)) {
      const t = walk(n.tryBlock, open)
      let end = t.open
      let throwOpen = t.throwOpen
      if (n.catchClause) {
        const c = walk(n.catchClause.block, open || t.throwOpen)
        // An empty catch after a close: the close failed, and nothing else is to be done about it.
        end = t.open || (n.catchClause.block.statements.length === 0 ? false : c.open)
        throwOpen = c.throwOpen
      }
      if (n.finallyBlock) {
        if (any(n.finallyBlock, isClose)) {
          if (any(n.tryBlock, isPost) || any(n.catchClause?.block, isPost)) out.push(`closes in a finally after it posted: ${text(n.finallyBlock)}`)
          return { open: false, throwOpen: false }
        }
        const f = walk(n.finallyBlock, end)
        return { open: f.open, throwOpen: throwOpen || f.throwOpen }
      }
      return { open: end, throwOpen }
    }
    if (ts.isIfStatement(n)) {
      const c = walk(n.expression, open)
      const a = walk(n.thenStatement, c.open)
      const b = n.elseStatement ? walk(n.elseStatement, c.open) : { open: c.open, throwOpen: false }
      return { open: a.open || b.open, throwOpen: c.throwOpen || a.throwOpen || b.throwOpen }
    }
    if (isPost(n) && open) out.push(`posts with a connection open: ${text(n)}`)
    let now = open
    let throwOpen = false
    let children = 0
    ts.forEachChild(n, (child) => {
      children++
      const f = walk(child, now)
      now = f.open
      throwOpen ||= f.throwOpen
    })
    if (isClose(n)) return { open: false, throwOpen }
    if (isOpen(n)) return { open: true, throwOpen }
    // A statement run while a connection is open can throw with it open.
    if (ts.isStatement(n) && !ts.isBlock(n) && open && children > 0) throwOpen = true
    return { open: now, throwOpen }
  }
  walk(sf, false)
  if (!any(sf, isClose)) out.push('never closes its connection')
  return out
}

/** The text of a literal, or of a `+` chain of literals, with `${...}` read as a value. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `undefined${span.literal.text}`).join('')
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = literalText(node.left)
    const b = literalText(node.right)
    return a !== null && b !== null ? a + b : a ?? b
  }
  return null
}

/** Every worker source in `file`'s text, as [line, source]: the outermost literal or `+` chain only. */
function workerSourcesIn(file: string, text: string): Array<[number, string]> {
  const out: Array<[number, string]> = []
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (node: ts.Node): void => {
    const literal = literalText(node)
    if (literal !== null && isWorkerSource(literal)) {
      out.push([sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, literal])
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

describe('a SQLite worker holds no open connection when it answers', () => {
  it('no worker source in src/ posts with a connection open, or never closes it', async () => {
    const sources = await loadSources(ROOT, ['src'])
    const workers = sources.filesWith(/parentPort/).filter((f) => sources.code(f).includes('new Database('))
    // The scan reads the worker sources it should: the checkpoint, read and late index workers among them.
    for (const f of ['src/core/sqlite-wal-checkpoint.ts', 'src/lib/sqlite-read-worker.ts', 'src/lib/sqlite-late-index.ts', 'src/core/pre-ledger-owners.ts']) expect(workers).toContain(f)
    // Read as written (the set strips comments, and a comment's text inside a worker source is code here).
    const texts = await Promise.all(workers.map((f) => fs.promises.readFile(path.join(ROOT, f), 'utf8')))
    const offenders: string[] = []
    const modules: string[] = []
    workers.forEach((file, i) => {
      const text = texts[i]!
      if (/import\s*\{[^}]*\bparentPort\b[^}]*\}\s*from\s*['"](?:node:)?worker_threads['"]/.test(text)) modules.push(file)
      for (const [line, source] of workerSourcesIn(file, text)) for (const p of workerProblems(source)) offenders.push(`${file}:${line}: ${p}`)
    })
    expect(modules, 'a worker module that opens SQLite: read it here first (its parent terminates it, so it must close before it answers)').toEqual([])
    expect(offenders, 'close the connection, then post the answer: the parent ends the worker on it, and a connection torn down with the thread can start the WAL again, which every other connection reads as a commit').toEqual([])
  })

  it('finds each shape of a connection open at the answer, and lets the closed ones through', () => {
    const bad: Record<string, string> = {
      'a close in a finally after the post': `
        let db
        try { db = new Database(f); parentPort.postMessage({ ok: true, rows: db.query('SELECT 1').all() }) }
        catch (error) { parentPort.postMessage({ ok: false }) }
        finally { try { db && db.close() } catch {} }`,
      'a post, then a close, no finally': `
        const db = new Database(f)
        const rows = db.query('SELECT 1').all()
        parentPort.postMessage({ ok: true, rows })
        db.close()`,
      'a post in a catch before its close': `
        let db
        try { db = new Database(f); const rows = db.query('SELECT 1').all(); db.close(); db = null; parentPort.postMessage({ ok: true, rows }) }
        catch (error) { parentPort.postMessage({ ok: false }); try { db && db.close() } catch {} }`,
      'never closed': `
        const db = new Database(f)
        parentPort.postMessage({ ok: true, rows: db.query('SELECT 1').all() })`,
      'a close through a helper, after the post': `
        const open = []
        const closeAll = () => { for (const db of open.splice(0)) db.close() }
        try { const db = new Database(f); open.push(db); parentPort.postMessage({ ok: true }) } finally { closeAll() }`,
    }
    for (const [shape, source] of Object.entries(bad)) expect(workerProblems(source), shape).not.toEqual([])
    const good: Record<string, string> = {
      'closed, then posted; the catch closes first': `
        let db
        try { db = new Database(f); const rows = db.query('SELECT 1').all(); db.close(); db = null; parentPort.postMessage({ ok: true, rows }) }
        catch (error) { try { db && db.close() } catch {} db = null; parentPort.postMessage({ ok: false }) }`,
      'an inner finally that closes before the post (the vacuum worker)': `
        try { const db = new Database(f); try { db.exec('VACUUM') } finally { db.close() } parentPort.postMessage({ ok: true }) }
        catch (error) { parentPort.postMessage({ ok: false }) }`,
      'a worker that answers messages and closes on the last': `
        const db = new Database(f)
        parentPort.on('message', (m) => { if (m.close) { try { db.close() } catch {} parentPort.postMessage({ closed: true }); return } parentPort.postMessage({ rows: db.query(m.sql).all() }) })`,
    }
    for (const [shape, source] of Object.entries(good)) expect(workerProblems(source), shape).toEqual([])
  })

  it('reads a + chain of literals as one source', () => {
    const file = `const W = "const db = new Database(f)\\n" + "parentPort.postMessage(1)\\n"`
    expect(workerSourcesIn('x.ts', file).map(([, s]) => workerProblems(s))).toEqual([['posts with a connection open: parentPort.postMessage(1)', 'never closes its connection']])
  })
})
