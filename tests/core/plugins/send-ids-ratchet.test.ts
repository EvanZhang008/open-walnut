/**
 * Every send id a plugin's write is counted under (plugins/outward-send.ts withOutwardSend), found in
 * the source: each site says how its id stays one logical write, and a new site fails here until it
 * is classified. Review round 2 (2026-11-29, N2): ids made of a write's fields (an event's new time,
 * a list's two names) named a later action that asked for the same change as the first one, which
 * the ledger then refused for good. The kinds:
 *
 *   - action: actionSendId, new for each call (one action of a person's or an agent's); its own
 *     retries and the replica's journal keep it, the same change asked for again later is a new send;
 *   - revision: a background write a loop repeats until it lands, keyed by its object and the
 *     object's revision (a task's push: its create by the task, an update by `updated_at`);
 *   - object: stableSendId of an object that is written once (a remote item's delete);
 *   - plugin-named: the id a plugin passes to `walnut.http.fetch` (`sendId`), its own to keep.
 *
 * Fake names only; reads the source, runs nothing.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(import.meta.dirname, '../../..')

type Kind = 'action' | 'revision' | 'object' | 'plugin-named' | 'helper'

/** Every send site: file -> the first argument's text -> its kind. */
const SITES: Record<string, Record<string, Kind>> = {
  'src/core/plugins/server-api.ts': { "init.sendId ?? ''": 'plugin-named' },
  'src/integrations/ms-todo/counted.ts': { sendId: 'helper' },
  'src/integrations/ms-todo/index.ts': {
    'pushSendId(task)': 'revision',
    'deleteSendId(listId, msId)': 'object',
    'deleteSendId(remoteList, remoteId)': 'object',
    "actionSendId('ms-todo-rename-list')": 'action',
    "actionSendId('ms-todo-delete-list')": 'action',
  },
  'src/integrations/microsoft-todo.ts': { "actionSendId('ms-todo-create-list')": 'action' },
  'src/integrations/jira/sync.ts': { 'pushSendId(task)': 'revision' },
  // The mail plugin's writes to an account: each is one action a person, an agent or a rule asked for.
  'src/integrations/mail/service.ts': { "actionSendId('mail-read')": 'action', "actionSendId('mail-read-many')": 'action' },
  'src/integrations/mail/mail-filter-moves.ts': { "actionSendId('mail-move')": 'action' },
  'src/integrations/mail/invites.ts': { "actionSendId('mail-invite')": 'action' },
  'src/integrations/mail/unsubscribe.ts': { "actionSendId('mail-unsubscribe')": 'action' },
  'src/integrations/calendar/service.ts': {
    "actionSendId('calendar-update')": 'action',
    "actionSendId('calendar-create')": 'action',
    "stableSendId('calendar-delete', id)": 'object',
  },
}

/** stableSendId's names, each of an object written once. */
const OBJECT_IDS: Record<string, string> = {
  'ms-todo-delete': 'a To-Do item (its list and its Graph id) is deleted once; an item made again has a new id',
  'calendar-delete': 'an event is deleted once; an event made again has a new id',
}

/** The revision-keyed helpers, by file: their body must name the task and its revision. */
const REVISION_HELPERS: Record<string, RegExp> = {
  'src/integrations/ms-todo/index.ts': /`ms-todo-update:\$\{task\.id\}:\$\{task\.updated_at\}` : `ms-todo-create:\$\{task\.id\}`/,
  'src/integrations/jira/sync.ts': /`jira-update:\$\{task\.id\}:\$\{task\.updated_at\}` : `jira-create:\$\{task\.id\}`/,
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

const SENDERS = new Set(['withOutwardSend', 'msTodoSend'])

/**
 * The local names a file calls the senders by: a static import of withOutwardSend or msTodoSend, or
 * a destructuring of a dynamic one (`const { withOutwardSend } = await import(...)`), aliases too.
 */
function senderNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue
    for (const el of st.importClause.namedBindings.elements) {
      if (SENDERS.has((el.propertyName ?? el.name).text)) names.add(el.name.text)
    }
  }
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer
      && ts.isAwaitExpression(n.initializer) && ts.isCallExpression(n.initializer.expression)
      && n.initializer.expression.expression.kind === ts.SyntaxKind.ImportKeyword) {
      for (const el of n.name.elements) {
        const imported = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : ''
        if (SENDERS.has(imported) && ts.isIdentifier(el.name)) names.add(el.name.text)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return names
}

function sites(): { calls: Record<string, string[]>; stableNames: Array<[string, string]> } {
  const calls: Record<string, string[]> = {}
  const stableNames: Array<[string, string]> = []
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    const text = fs.readFileSync(file, 'utf8')
    if (!/withOutwardSend|msTodoSend|stableSendId/.test(text)) continue
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
    const senders = senderNames(sf)
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const callee = n.expression.text
        if (senders.has(callee) && n.arguments.length > 0) (calls[rel] ??= []).push(n.arguments[0]!.getText(sf))
        if (callee === 'stableSendId' && rel !== 'src/core/plugins/outward-send.ts') {
          const first = n.arguments[0]
          stableNames.push([rel, first && ts.isStringLiteral(first) ? first.text : first ? first.getText(sf) : ''])
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { calls, stableNames }
}

describe('every send id of a plugin\'s write, from the source', () => {
  const found = sites()

  it('each site is classified: a new one, or a changed id, fails here until it is', () => {
    const unknown: string[] = []
    for (const [file, args] of Object.entries(found.calls)) {
      for (const a of args) if (!SITES[file]?.[a]) unknown.push(`${file}: ${a}`)
    }
    expect(unknown, 'classify each in SITES (action, revision, object or plugin-named) after reading the kinds above').toEqual([])
    // A site the table names that the source no longer has: the table is stale.
    const gone = Object.entries(SITES).flatMap(([file, ids]) => Object.keys(ids).filter((a) => !(found.calls[file] ?? []).includes(a)).map((a) => `${file}: ${a}`))
    expect(gone).toEqual([])
  })

  it('stableSendId names only an object written once', () => {
    const named = found.stableNames.filter(([, name]) => !(name in OBJECT_IDS))
    expect(named, 'an id of fields names a later action that asks for the same change: use actionSendId').toEqual([])
  })

  it('a revision-keyed push names its task and the task\'s revision', () => {
    for (const [file, shape] of Object.entries(REVISION_HELPERS)) expect(fs.readFileSync(path.join(ROOT, file), 'utf8')).toMatch(shape)
  })

  it('the scan sees the sites it judges', () => {
    expect(Object.values(found.calls).flat().length).toBeGreaterThanOrEqual(20)
    expect(found.stableNames.length).toBeGreaterThanOrEqual(2)
  })
})

describe('actionSendId', () => {
  it('is new for every call, under its name, and a send id the permit takes', async () => {
    const { actionSendId } = await import('../../../src/core/plugins/outward-send.js')
    const { pluginSendIdProblem } = await import('../../../src/lib/plugin-backend-names.js')
    const a = actionSendId('calendar-update')
    const b = actionSendId('calendar-update')
    expect(a).not.toBe(b)
    expect(a).toMatch(/^calendar-update:[0-9a-f]{24}$/)
    expect(pluginSendIdProblem(a)).toBeNull()
  })

  // Review round 3 (R2): an agent's tool call forwarded again after a 504 ("may have gone through")
  // made a second event, since each copy drew a new random id on the machine that runs the plugin.
  it('inside the action the leader named (withActionId), the same for every copy of it, and still one per send', async () => {
    const { actionSendId, withActionId } = await import('../../../src/core/plugins/outward-send.js')
    const { pluginSendIdProblem } = await import('../../../src/lib/plugin-backend-names.js')
    const twoSends = () => [actionSendId('calendar-create'), actionSendId('calendar-create'), actionSendId('calendar-update')]
    const first = withActionId('call:oc-acme0001', twoSends)
    expect(withActionId('call:oc-acme0001', twoSends)).toEqual(first)
    expect(new Set(first).size).toBe(3)
    for (const id of first) expect(pluginSendIdProblem(id)).toBeNull()
    expect(first[0]).toMatch(/^calendar-create:[0-9a-f]{24}$/)
    // Another action, or a write op id of the same text, is another send; no id is a new one each time.
    expect(withActionId('call:oc-acme0002', twoSends)).not.toContain(first[0])
    expect(withActionId('op:oc-acme0001', twoSends)).not.toContain(first[0])
    expect(withActionId(undefined, twoSends)).not.toEqual(withActionId(undefined, twoSends))
  })
})
