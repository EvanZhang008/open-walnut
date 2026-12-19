/**
 * A session row write judged on a read of the row made outside the write's own section races
 * every write of the same field queued meanwhile: a clear is skipped for a value still waiting for
 * the lock, or a merge writes back an older value (2026-12-18: a cancelled permission prompt left
 * in Needs Action for good, a live MCP mount that dropped the init's verdicts;
 * src/providers/claude-code-session.ts cancelPendingPermission and tryLiveWalnutMount). Such a write
 * is a conditional one (session-tracker.ts updateSessionRecordConditionally), judged inside the
 * section, with the patch as a function of the row when it merges.
 *
 * The shape this sees, per named function (closures in it included): a getSessionByClaudeId(sid)
 * (or its Sync form) read, then an updateSessionRecord(sid, ...) on the same sid text, where the
 * write is judged on a field of the read: it sits under an if, ?: or && whose condition reads a
 * field of it, follows an if on a field of it that returns, or its patch reads it. A read that
 * only checks the row exists is not a judgement.
 *
 * A read is seen through its wrappers: await, parentheses, `!`, `as`, and a .catch, .then or
 * .finally on it (`const r = await getSessionByClaudeId(sid).catch(() => null)`).
 *
 * What it cannot see: a record read elsewhere and passed in (a parameter, a store view, a list
 * read), a write through another call (batchUpdateSessionRecords, a helper that writes for its
 * caller), a sid spelled two ways, and a judgement made in another function. A record passed in as
 * a parameter (claude-code-session.ts attachToExisting's stale prompt clear and its daemon prompt
 * persist, healStaleWatermark) is held by behaviour tests instead:
 * tests/providers/session-row-write-races.test.ts.
 *
 * LISTED: the known members, `file#function(sid)` with how many writes and what each judges. The
 * list may only shrink: a new member fails here, and so does an entry that no longer matches.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** Known members left as they are, each with what its read judges. */
const LISTED: Record<string, { writes: number; why: string }> = {
  'src/core/routines/run-start-deps.ts#failSession(sessionId)': { writes: 1, why: 'a routine start that did not come up: judges the start verdict outside the lock, then writes the session failed' },
  'src/core/sessions/adopt-search-session.ts#claimSession(args.sessionId)': { writes: 1, why: 'adopts an orphaned AI search session: judges it has no task outside the lock, then links it to this one' },
  'src/providers/acp-session.ts#persistProviderConfig(sid)': { writes: 1, why: 'merges the changed provider config into the acpConfig read outside the lock' },
  'src/providers/acp-session.ts#forgetChosenMode(this.trackingId())': { writes: 1, why: 'judges the acpConfig read outside the lock holds a mode, then writes it without the mode' },
  'src/providers/acp-session.ts#followEngineDefaultModel(this.trackingId())': { writes: 1, why: 'judges no model was picked (acpConfig.model) outside the lock, then moves the session to the engine default model' },
  'src/core/offline-handover.ts#applyRecord(record.sid)': { writes: 1, why: 'replays an offline stop: judges the row\'s stopRequest (same id, or a newer one) outside the lock, then writes its own' },
  'src/core/session-hooks/builtins.ts#askAndApplyTitle(sessionId)': { writes: 1, why: 'judges the title is still the launch placeholder outside the lock, then writes the AI title' },
  'src/core/session-tracker.ts#handSeedToHost(sid)': { writes: 1, why: 'judges host and judge outside the lock, then moves the seed to its host' },
  'src/core/session-tracker.ts#takeSeedBack(sid)': { writes: 1, why: 'judges host and judge outside the lock, then hands the seed back' },
  'src/core/sessions/host-judged-complete.ts#takeCompletionStop(sid)': { writes: 1, why: 'judges process_status, pid and taskCompleteStop outside the lock, then marks the stop at turn end' },
  'src/core/sessions/host-judged-controls.ts#takeAnsweredStop(sessionId)': { writes: 1, why: 'merges the host\'s answered stop into the stopRequest read outside the lock' },
  'src/core/sessions/personal-ai-lane.ts#refreshWalnutSessionProfile(sessionId)': { writes: 1, why: 'rebuilds the persona profile from a read outside the lock and writes it whole' },
  'src/core/sessions/session-controls.ts#applySessionEffortChange(sessionId)': { writes: 1, why: 'a person\'s effort pick: judges the engine and the live state outside the lock, then writes the pick' },
  'src/core/sessions/session-controls.ts#applySessionModelChange(sessionId)': { writes: 2, why: 'a person\'s model pick: judges the engine and modelTemporary outside the lock, then writes the pick and its mark' },
  'src/core/sessions/session-lifecycle.ts#patchSession(sessionId)': { writes: 2, why: 'a client patch: judges the terminal state and mode outside the lock, then writes the patch' },
  'src/core/sessions/session-lifecycle.ts#retrySession(sessionId)': { writes: 3, why: 'a person\'s retry: judges process_status outside the lock, then writes the retried status' },
  'src/core/sessions/session-lifecycle.ts#terminateSession(sessionId)': { writes: 1, why: 'a person\'s stop: judges the record outside the lock, then writes it stopped' },
  'src/core/sessions/side-thread-promote.ts#promoteSideThread(sessionId)': { writes: 1, why: 'judges the side thread\'s record outside the lock, then links it to its new task' },
  'src/providers/acp-session.ts#setConfigOption(this.trackingId())': { writes: 1, why: 'writes the chosen config option with fields of the record read outside the lock' },
  'src/providers/claude-code-session.ts#recordDeathWindowResumeCut(sessionId)': { writes: 1, why: 'judges pendingResumeSessionAt and inPlaceRewinds outside the lock, then appends a cut' },
  'src/providers/claude-code-session.ts#resumeOwedPrompt(sessionId)': { writes: 1, why: 'a resume about to spawn: builds the missing prompt from a read outside the lock and stores it' },
  'src/providers/claude-code-session.ts#resumeSpawnPrompt(sessionId)': { writes: 2, why: 'a resume about to spawn: judges appliedAppendSystemPrompt outside the lock, then stores the refreshed prompt' },
  'src/providers/claude-code-session.ts#syncPhaseAfterSend(sessionId)': { writes: 1, why: 'after a send: judges taskId and the send\'s source outside the lock, then stamps the human send' },
  'src/web/routes/session-chat.ts#sendRpc(data.sessionId)': { writes: 2, why: 'a send RPC: writes a model or mode pick with fields of the record read outside the lock' },
}

const READS = new Set(['getSessionByClaudeId', 'getSessionByClaudeIdSync'])
const WRITE = 'updateSessionRecord'

const calleeName = (c: ts.CallExpression): string | undefined =>
  ts.isIdentifier(c.expression) ? c.expression.text : ts.isPropertyAccessExpression(c.expression) ? c.expression.name.text : undefined
const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)
  || ts.isConstructorDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)
/** A function with a name of its own: a declaration, a method, or one bound to a variable or a field. */
const isNamed = (n: ts.Node): n is ts.FunctionLikeDeclaration => isFn(n)
  && (!(ts.isArrowFunction(n) || ts.isFunctionExpression(n)) || ts.isVariableDeclaration(n.parent) || ts.isPropertyDeclaration(n.parent))
const nameOf = (n: ts.FunctionLikeDeclaration): string => {
  if (n.name) return n.name.getText()
  const p = n.parent as ts.Node & { name?: ts.Node }
  return p.name ? p.name.getText() : '<anon>'
}
const exitKinds = (s: ts.Node): boolean => {
  let hit = false
  const r = (m: ts.Node): void => {
    if (hit || isFn(m)) return
    if (ts.isReturnStatement(m) || ts.isThrowStatement(m) || ts.isContinueStatement(m) || ts.isBreakStatement(m)) hit = true
    else ts.forEachChild(m, r)
  }
  r(s)
  return hit
}

/** Each member in one file's text, `file#function(sid)` with its count of writes. */
function readThenWriteSites(file: string, text: string): Map<string, number> {
  const out = new Map<string, number>()
  if (!text.includes('getSessionByClaudeId')) return out
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const sidOf = (n: ts.Node | undefined): string => (n ? n.getText(sf).replace(/!/g, '').replace(/\s+/g, '') : '')
  /** Past the wrappers of an expression (await, parentheses, !, as, and a .catch/.then on it). */
  const outerOf = (m: ts.Node): ts.Node => {
    let q = m.parent
    for (;;) {
      if (ts.isAwaitExpression(q) || ts.isParenthesizedExpression(q) || ts.isNonNullExpression(q) || ts.isAsExpression(q)) q = q.parent
      else if (ts.isPropertyAccessExpression(q) && ['catch', 'then', 'finally'].includes(q.name.text) && ts.isCallExpression(q.parent)) q = q.parent.parent
      else return q
    }
  }
  const visit = (n: ts.Node, scope: ts.FunctionLikeDeclaration | null): void => {
    if (isNamed(n)) scope = n
    if (scope && ts.isCallExpression(n) && calleeName(n) === WRITE) {
      const sid = sidOf(n.arguments[0])
      const at = n.getStart(sf)
      const reads: ts.Node[] = []
      const names = new Set<string>()
      const look = (m: ts.Node): void => {
        if (m.getStart(sf) >= at) return
        if (ts.isCallExpression(m) && READS.has(calleeName(m) ?? '') && sidOf(m.arguments[0]) === sid) {
          reads.push(m)
          // Bound through its wrappers: `await getSessionByClaudeId(sid).catch(() => null)` is the read too.
          const p = outerOf(m)
          if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) names.add(p.name.text)
        }
        ts.forEachChild(m, look)
      }
      look(scope)
      if (reads.length > 0) {
        const isRead = (m: ts.Node): boolean => (ts.isIdentifier(m) && names.has(m.text)) || reads.includes(m)
        // A field of the read: x.f, x?.f, x[k], x handed to a call, or x spread.
        const asField = (m: ts.Node): boolean => {
          const q = outerOf(m)
          const holds = (e: ts.Node) => e.pos <= m.pos && e.end >= m.end
          return ((ts.isPropertyAccessExpression(q) || ts.isElementAccessExpression(q)) && holds(q.expression))
            || (ts.isCallExpression(q) && q.arguments.some(holds)) || ts.isSpreadAssignment(q) || ts.isSpreadElement(q)
        }
        const find = (e: ts.Node, field: boolean): boolean => {
          let hit = false
          const r = (m: ts.Node): void => {
            if (hit) return
            if (isRead(m) && (!field || asField(m))) hit = true
            else ts.forEachChild(m, r)
          }
          r(e)
          return hit
        }
        let judged = n.arguments.slice(1).some((a) => find(a, false))
        for (let c: ts.Node = n, p: ts.Node = n.parent; !judged && p && c !== scope; c = p, p = p.parent) {
          if (ts.isIfStatement(p) && c !== p.expression && find(p.expression, true)) judged = true
          if (ts.isConditionalExpression(p) && c !== p.condition && find(p.condition, true)) judged = true
          if (ts.isBinaryExpression(p) && c === p.right && find(p.left, true) && [ts.SyntaxKind.AmpersandAmpersandToken,
            ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) judged = true
          if (ts.isBlock(p) || ts.isSourceFile(p)) {
            for (const s of p.statements) {
              if (s === c) break
              if (ts.isIfStatement(s) && find(s.expression, true) && exitKinds(s.thenStatement)) judged = true
            }
          }
        }
        if (judged) {
          const key = `${file}#${nameOf(scope)}(${sid})`
          out.set(key, (out.get(key) ?? 0) + 1)
        }
      }
    }
    ts.forEachChild(n, (c) => visit(c, scope))
  }
  visit(sf, null)
  return out
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(rel))
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

describe('a session row write judged on a read outside its section', () => {
  it('is a conditional write, or a listed member', () => {
    const found = new Map<string, number>()
    for (const file of sourceFiles('src')) {
      for (const [k, v] of readThenWriteSites(file, fs.readFileSync(path.join(ROOT, file), 'utf8'))) found.set(k, v)
    }
    const fresh = [...found].filter(([k, v]) => !LISTED[k] || v > LISTED[k].writes).map(([k, v]) => `${k}: ${v} write(s)`)
    expect(fresh, 'judge it inside the write: updateSessionRecordConditionally with the check as its predicate').toEqual([])
    const stale = Object.entries(LISTED).filter(([k, e]) => (found.get(k) ?? 0) < e.writes).map(([k, e]) => `${k}: listed ${e.writes}, found ${found.get(k) ?? 0}`)
    expect(stale, 'the list only shrinks: lower or drop the entry').toEqual([])
  })

  it('sees the shapes it names, and not a read that only checks the row exists', () => {
    const sites = (body: string) => [...readThenWriteSites('src/x.ts', `async function f(sid: string) {\n${body}\n}`).keys()]
    // The old cancel: a field judged under an if.
    expect(sites(`const r = await getSessionByClaudeId(sid)\nif (r?.pendingPermission?.requestId === 'a') await updateSessionRecord(sid, { pendingPermission: undefined })`)).toEqual(['src/x.ts#f(sid)'])
    // An early return on a field of an inline read (the old startRefused clear).
    expect(sites(`if (!(await getSessionByClaudeId(sid))?.startRefused) return\nawait updateSessionRecord(sid, { startRefused: undefined })`)).toEqual(['src/x.ts#f(sid)'])
    // A merge of the read into the patch (the old mount mark), inside a closure of the function.
    expect(sites(`void later(async () => { const r = await getSessionByClaudeId(sid); await updateSessionRecord(sid, { m: { ...(r?.m ?? {}), w: 1 } }) })`)).toEqual(['src/x.ts#f(sid)'])
    // A read bound through .catch is the read.
    expect(sites(`const r = await getSessionByClaudeId(sid).catch(() => undefined)\nif (r?.a === undefined) return\nawait updateSessionRecord(sid, { a: 1 })`)).toEqual(['src/x.ts#f(sid)'])
    // Not members: only whether the row exists; another sid; the conditional write.
    expect(sites(`if (!(await getSessionByClaudeId(sid).catch(() => null))) return\nawait updateSessionRecord(sid, { a: 1 })`)).toEqual([])
    expect(sites(`const r = await getSessionByClaudeId(other)\nif (r?.a) await updateSessionRecord(sid, { a: 1 })`)).toEqual([])
    expect(sites(`const r = await getSessionByClaudeId(sid)\nif (r?.a) return\nawait updateSessionRecordConditionally(sid, { a: 1 }, (c) => !c.a)`)).toEqual([])
  })
})
