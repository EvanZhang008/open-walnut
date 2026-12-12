/**
 * Class guard: an ask whose answer is lost on the way is asked once (2026-12-02: a Git push's
 * single-use ask was made, the server's own call to its API gave up on the answer after 10.9 s, the
 * asker asked anew, and the person approved the same push twice: apr-KsFfHTKFbmCX, apr-WxG0HfGNfLuo).
 * Each half of the fix is enumerated from the source, so a new member fails here:
 *
 *  1. Every place that makes an ask through the approvals store either keys it by the asking
 *     write's op id (a copy of the write is the same ask, core/approvals/ask-again.ts), finds the
 *     same step's open ask itself before asking, or asks nobody; a new one is listed here first.
 *  2. Every route whose answer holds a wait token stays out of the applied-ops ledger
 *     (op-id.ts SECRET_ROUTE_RE): the ledger would keep the token in the clear for days and answer
 *     a copy without the route's own checks; the store answers copies instead.
 *  3. Every command loop that asks a person sends its ask through askOnce
 *     (lib/wait-through-restart.ts): every copy is the same call (`_call_id`), sent again while no
 *     definite answer came, never a new call that would be a second ask.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { SECRET_ROUTE_RE } from '../../../src/web/middleware/op-id.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
function grepFiles(re: string, where = 'src/*.ts'): string[] {
  try {
    return execFileSync('git', ['grep', '--untracked', '-lE', re, '--', where], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean).sort()
  } catch (err) {
    if ((err as { status?: number }).status === 1) return []
    throw err
  }
}

/** Every file that takes createApproval out of the approvals store, and how its asks are asked once. */
const MAKERS: Record<string, { how: 'keyed' | 'same-step' | 'nobody' | 'fixture'; why: string }> = {
  'src/web/routes/approvals-v1.ts': { how: 'keyed', why: 'approval_request and `walnut approve`: the POST /approvals write\'s op id' },
  'src/web/routes/vault-agent-v1.ts': { how: 'keyed', why: 'password_use, password_save, password_trash, the Bitwarden switch and a browser fill: createApprovalFor(req)' },
  'src/web/routes/vault-notes-v1.ts': { how: 'keyed', why: 'locked_note_ask: askDeps(opIdOf(req))' },
  'src/web/routes/browser-v1.ts': { how: 'same-step', why: 'a new site: siteAsks holds its open ask by owner and site, asked again it is the same ask' },
  'src/core/browser-control/outward-asks.ts': { how: 'same-step', why: 'a held send, post or buy: the same step (its signature and page) asked again is the same ask' },
  'src/core/browser-control/fresh-sign-in.ts': { how: 'same-step', why: 'a new sign-in: the same owner, device, tab and site asked again is the same ask' },
  'src/core/browser-control/upload-grants.ts': { how: 'same-step', why: 'an upload: the same task, site and files still waiting are the same ask' },
  'src/core/browser-control/sign-in-ring.ts': { how: 'same-step', why: 'a sign-in that rings the person: one approval per open sign-in ask of the same tab, asked again it rings no second time' },
  'src/core/approvals/ask-me.ts': { how: 'nobody', why: 'goAheadUnasked: approvals are off, nobody is asked, the record says the step went ahead' },
  'src/web/routes/test-host-fixture.ts': { how: 'fixture', why: 'the dev server\'s fixture for browser specs, never on an install' },
}

/** A file's code with its comments taken out (printed again from its syntax tree). */
function codeOf(file: string): string {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true)
  return ts.createPrinter({ removeComments: true }).printFile(sf)
}

/** The approvals store's module, as a file names it in an import. */
const isStore = (file: string, spec: string) => /(?:^|\/)approvals\/store\.js$/.test(spec) || (file.startsWith('src/core/approvals/') && spec === './store.js')

/**
 * The file takes createApproval out of the store: imports it, destructures it from an import of
 * the store (`await import(...)`, or one of `Promise.all([import(...), ...])`), or calls it on a
 * name the store was imported as (`store.createApproval(`). Passing a creator it was given
 * (`deps.createApproval`) is not taking it.
 */
function takesCreate(file: string): boolean {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true)
  const storeNames = new Set<string>()
  let takes = false
  const imports = (n: ts.Node): string[] => {
    const out: string[] = []
    const walk = (m: ts.Node) => {
      if (ts.isCallExpression(m) && m.expression.kind === ts.SyntaxKind.ImportKeyword && m.arguments[0] && ts.isStringLiteral(m.arguments[0])) out.push(m.arguments[0].text)
      ts.forEachChild(m, walk)
    }
    walk(n)
    return out
  }
  const bindsCreate = (b: ts.BindingName): boolean => ts.isObjectBindingPattern(b)
    ? b.elements.some((e) => (e.propertyName ?? e.name).getText(sf) === 'createApproval')
    : ts.isArrayBindingPattern(b) ? b.elements.some((e) => ts.isBindingElement(e) && bindsCreate(e.name)) : false
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && isStore(file, n.moduleSpecifier.text)
      && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings)
      && n.importClause.namedBindings.elements.some((e) => (e.propertyName ?? e.name).text === 'createApproval')) takes = true
    if (ts.isVariableDeclaration(n) && n.initializer && imports(n.initializer).some((spec) => isStore(file, spec))) {
      if (bindsCreate(n.name)) takes = true
      if (ts.isIdentifier(n.name)) storeNames.add(n.name.text)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  const calls = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'createApproval' && ts.isIdentifier(n.expression) && storeNames.has(n.expression.text)) takes = true
    ts.forEachChild(n, calls)
  }
  calls(sf)
  return takes
}

describe('every ask is asked once, its answer lost or not', () => {
  it('every maker of an ask is known, and a keyed one passes the asking write\'s op id', () => {
    const makers = grepFiles('createApproval').filter((f) => f !== 'src/core/approvals/store.ts' && takesCreate(f))
    expect(makers.filter((f) => !MAKERS[f]), 'a new maker of asks: key it by its write\'s op id (askKey: opIdOf(req)), or find the same step\'s open ask first, then list it here').toEqual([])
    expect(Object.keys(MAKERS).filter((f) => !makers.includes(f)), 'a listed maker no longer makes asks: drop it').toEqual([])
    // Keyed in code, not in a comment: the store's input gets the request's op id when it has one.
    for (const [f, m] of Object.entries(MAKERS)) if (m.how === 'keyed') expect(codeOf(f), f).toMatch(/\.\.\.\(\s*askKey\s*\?\s*\{\s*askKey\s*\}\s*:\s*\{\s*\}\s*\)/)
    // The vault's creator exists only per request, keyed: none is shared across requests unkeyed.
    const vault = read('src/web/routes/vault-agent-v1.ts')
    expect(vault).not.toMatch(/export const createApproval\b/)
    expect(vault).toMatch(/export function createApprovalFor\(req: Request\): ApprovalCreator \{\n\s+const askKey = opIdOf\(req\)/)
    expect(read('src/web/routes/browser-v1.ts')).toMatch(/createApproval: v\.createApprovalFor\(req\)/)
  })

  it('the store answers a copy inside its locked write, before any fence or cap', () => {
    const store = read('src/core/approvals/store.ts')
    const create = store.slice(store.indexOf('export async function createApproval('))
    const locked = create.slice(create.indexOf('await serial(() => updateJsonFile<ApprovalsFile>'))
    expect(locked.indexOf('askedBefore(')).toBeGreaterThan(-1)
    expect(locked.indexOf('askedBefore(')).toBeLessThan(locked.indexOf('fenceRefusal('))
    expect(locked.indexOf('askedBefore(')).toBeLessThan(locked.indexOf('pendingCapMessage('))
  })

  it('every route whose answer holds a wait token stays out of the applied-ops ledger', () => {
    const dir = 'src/web/routes'
    const routes: string[] = []
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      if (!name.endsWith('.ts') || name === 'test-host-fixture.ts') continue
      const sf = ts.createSourceFile(name, read(`${dir}/${name}`), ts.ScriptTarget.Latest, true)
      const visit = (n: ts.Node) => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(post|put|patch|delete)$/.test(n.expression.name.text)
          && n.arguments[0] && ts.isStringLiteral(n.arguments[0]) && /\bwaitToken\b/.test(n.getText(sf))) {
          routes.push(`${name.endsWith('-v1.ts') ? '/api/v1' : '/api'}${n.arguments[0].text.replace(/:[A-Za-z]+/g, 'x')}`)
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
    expect(routes).toContain('/api/v1/approvals')
    expect(routes.filter((r) => !SECRET_ROUTE_RE.test(r)), 'a route answering a wait token goes through the ledger: add it to SECRET_ROUTE_RE (src/web/middleware/op-id.ts)').toEqual([])
    // The ledger skips only what it must: an approval's own reads and answers still go through it.
    for (const p of ['/api/v1/approvals/apr-x/answer', '/api/v1/approvals/apr-x/wait', '/api/v1/approvals/apr-x/consume']) expect(SECRET_ROUTE_RE.test(p), p).toBe(false)
  })

  it('every command loop that asks a person sends the ask through askOnce, as one call', () => {
    // The ops whose call makes an ask (their route reaches a keyed maker above).
    const ASK_OPS = ['approval_request', 'password_use', 'locked_note_ask', 'password_save', 'password_trash', 'password_bitwarden_ask']
    // A command that sends one of them once, and why a copy would do harm.
    const ONCE: Record<string, string> = {
      'src/core/vault/pass-cli.ts:password_save': 'with nobody to ask (approvals off) the call saves the item itself, and a vault write keeps no answer for a copy (SECRET_ROUTE_RE): a copy would save twice. Its lost answer is reported, and the call is never sent again by itself',
    }
    const loops = grepFiles('lib/wait-through-restart\\.js')
    const problems: string[] = []
    for (const f of loops) {
      const src = read(f)
      for (const op of ASK_OPS) {
        if (new RegExp(`\\.call\\(\\s*'${op}'`).test(src) && !ONCE[`${f}:${op}`]) problems.push(`${f}: calls ${op} by itself: send it through askOnce, so a copy is the same call (or list it in ONCE with why a copy would do harm)`)
        if (src.includes(`name: '${op}'`) && !new RegExp(`askOnce\\(\\{[^]*?name: '${op}'`).test(src)) problems.push(`${f}: names ${op} outside askOnce`)
      }
    }
    expect(problems).toEqual([])
    for (const k of Object.keys(ONCE)) { const [f, op] = k.split(':'); expect(read(f!), `${k} is listed in ONCE but no longer sent once`).toMatch(new RegExp(`\\.call\\(\\s*'${op}'`)) }
    // (cli-ask-again.ts: the asking half of `walnut approve`, the same step asked again.)
    expect(loops.filter((f) => /askOnce\(\{/.test(read(f))).sort()).toEqual(['src/core/approvals/cli-ask-again.ts', 'src/core/approvals/cli-core.ts', 'src/core/vault/pass-cli.ts'])
    // askOnce sends every copy under one call id.
    expect(read('src/lib/wait-through-restart.ts')).toMatch(/const sent = \{ \.\.\.o\.args, \[CALL_ID_ARG\]: newCallId\(\) \}/)
  })
})
