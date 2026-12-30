/**
 * The task tree keeps its shape across task lists (src/core/task-tree-index.ts): the store hands out
 * a new list after every task write, and a write that changes no tree field must not rebuild the
 * tree (2026-12-04: 4 to 8 MB of garbage per cold tree read, a dozen times a minute). A tree field
 * left out of TREE_SHAPE_FIELDS would show a stale tree, so: a change of only other fields keeps
 * the shape and still answers with the new rows; a change of each listed field answers as a cold
 * build does; and the tree code reads no Task field the list does not name.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { TREE_SHAPE_FIELDS, tasksByIdOf, tasksByParentOf, treeAround, treeShapeBuilds, treeShapeIdOf, _forgetTreeShapesForTesting } from '../../src/core/task-tree-index.js'
import type { Task } from '../../src/core/types.js'

const t = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: id, project: 'Juniper', phase: 'IN_PROGRESS', status: 'todo', created_at: `2026-11-01T00:00:${id.length}Z`, ...over,
} as Task)

/** Every relation the tree makes: a leader chain, subtasks, teammates by root and by lead, a lead's and Main's team. */
function board(): Task[] {
  return [
    t('lead', { org_role: 'lead', project: 'Maple', phase: 'COMPLETE', status: 'done' }),
    t('top'),
    t('node', { parent_task_id: 'top' }),
    t('kid', { parent_task_id: 'node' }),
    t('grand', { parent_task_id: 'kid' }),
    t('sib', { parent_task_id: 'top', phase: 'COMPLETE', status: 'done' }),
    t('sib2', { parent_task_id: 'top' }),
    t('side'),
    t('other', { project: 'Maple' }),
    t('main', { org_role: 'main' }),
    t('main-kid', { parent_task_id: 'main', project: 'Birch' }),
    t('vp', { org_role: 'lead', org_leads: ['Juniper', 'Larch'] }),
    t('vp-kid', { parent_task_id: 'vp' }),
  ]
}

/** Every tree of the list, both opennesses, in answer order. */
const trees = (list: readonly Task[]) => list.flatMap((x) => [false, true].map((allOpen) =>
  `${x.id}${allOpen ? '+' : ''}: ${treeAround(x.id, list, { allOpen }).map((r) => `${r.task.id}:${r.relation}`).join(' ')}`))

/** The same list, built cold: a task longer, so no kept shape fits it. The extra task is in no tree. */
const coldTrees = (list: readonly Task[]) => {
  const longer = [...list.map((x) => ({ ...x })), t('zz-cold', { plugin_only: 'cold', router_area_id: 'cold-area', project: 'Cold' })]
  return trees(longer).filter((line) => !line.startsWith('zz-cold'))
}

/** The rows a list's trees answer with. */
const rowsOf = (list: readonly Task[]) => list.flatMap((x) => [false, true].flatMap((allOpen) => treeAround(x.id, list, { allOpen }).map((r) => r.task)))

describe('a write that changes no tree field keeps the shape', () => {
  it('only user_status, a note and updated_at change on copied rows: no rebuild, the new rows answer', () => {
    const before = board()
    const was = trees(before)
    const builds = treeShapeBuilds()
    const after = before.map((x) => (x.id === 'sib2' || x.id === 'vp-kid' || x.id === 'grand'
      ? { ...x, note: 'new words', updated_at: '2026-12-04T00:00:00Z', user_status: { state: 'needs', ask: 'Pick one?', source: 'session', at: '2026-12-04T00:00:00Z' } } as Task
      : x))
    expect(trees(after)).toEqual(was)
    expect(treeShapeBuilds(), 'the shape was built again for a list with the same tree').toBe(builds)
    const rows = rowsOf(after)
    for (const row of rows) expect(after.includes(row), `${row.id} is no row of the new list`).toBe(true)
    expect(rows.find((r) => r.id === 'sib2')?.user_status?.ask).toBe('Pick one?')
    expect(tasksByIdOf(after).get('grand')).toBe(after.find((x) => x.id === 'grand'))
    expect(tasksByParentOf(after).get('top')).toContain(after.find((x) => x.id === 'sib2'))
  })

  it('a row edited in place (as the store does) and a new list: still the same shape, the edited row answers', () => {
    const rows = board()
    trees(rows)
    const builds = treeShapeBuilds()
    const sib2 = rows.find((x) => x.id === 'sib2')!
    sib2.user_status = { state: 'needs', ask: 'Which?', source: 'session' } as Task['user_status']
    const next = [...rows]
    expect(treeAround('node', next).find((r) => r.task.id === 'sib2')?.task.user_status?.ask).toBe('Which?')
    expect(treeShapeBuilds()).toBe(builds)
  })
})

let boards = 0
/** A board no kept shape fits yet, so its own rows build the shape (one more unique task, in no tree). */
const freshBoard = () => [...board(), t(`zz-fresh-${boards++}`, { plugin_only: 'fresh', router_area_id: 'fresh-area', project: 'Fresh' })]

describe('a list whose rows changed after it was indexed never writes into the shared shape', () => {
  it('a teammate closed in place, a first read on the old list, reopened: the next list still has it', () => {
    const l1 = freshBoard()
    treeAround('main', l1) // indexes l1: the shape is built, its teammates are not
    const sib2 = l1.find((x) => x.id === 'sib2')!
    Object.assign(sib2, { phase: 'COMPLETE', status: 'done' }) // a write edits the row in place
    expect(treeAround('side', l1).map((r) => r.task.id), 'the old list reads its rows as they are now').not.toContain('sib2')
    Object.assign(sib2, { phase: 'IN_PROGRESS', status: 'todo' }) // and back
    const l3 = [...l1]
    expect(treeAround('side', l3).map((r) => `${r.task.id}:${r.relation}`)).toContain('sib2:team')
    expect(trees(l3)).toEqual(coldTrees(l3))
  })

  it('the children index too', () => {
    const l1 = freshBoard()
    treeShapeIdOf(l1) // indexes l1: the shape is built, its children index is not
    const side = l1.find((x) => x.id === 'side')!
    side.parent_task_id = 'node'
    expect(treeAround('node', l1).map((r) => `${r.task.id}:${r.relation}`)).toContain('side:descendant')
    side.parent_task_id = undefined
    const l3 = [...l1]
    expect(treeAround('node', l3).map((r) => `${r.task.id}:${r.relation}`)).not.toContain('side:descendant')
    expect(tasksByParentOf(l3).get('node')?.map((x) => x.id)).not.toContain('side')
    expect(trees(l3)).toEqual(coldTrees(l3))
  })
})

describe('an array field edited in place', () => {
  for (const [how, edit] of [
    ['a push', (leads: string[]) => leads.push('Maple')],
    ['an element set', (leads: string[]) => { leads[1] = 'Maple' }],
  ] as const) {
    it(`org_leads by ${how}: the trees are a cold build's`, () => {
      const rows = freshBoard()
      const was = trees(rows)
      edit(rows.find((x) => x.id === 'vp')!.org_leads as string[])
      const next = [...rows]
      const now = trees(next)
      expect(now).not.toEqual(was)
      expect(now).toEqual(coldTrees(next))
    })
  }
})

describe('a duplicate id', () => {
  it('Main\'s and a lead\'s team keep the first row of it, as before', () => {
    // vp is in Main's team only as a lead (not below Main), so its row comes from briefTeam.
    const rows = board()
    const first = rows.find((x) => x.id === 'vp')!
    const list = [...rows, { ...first, title: 'second copy' }]
    expect(treeAround('main', list).find((r) => r.task.id === 'vp')?.task).toBe(first)
  })
})

/** For each tree field, a change on one row that moves some tree of the board. */
const CHANGES: Record<(typeof TREE_SHAPE_FIELDS)[number], (list: Task[]) => void> = {
  id: (l) => { l.find((x) => x.id === 'kid')!.id = 'kid-renamed' },
  parent_task_id: (l) => { l.find((x) => x.id === 'side')!.parent_task_id = 'node' },
  org_role: (l) => { l.find((x) => x.id === 'top')!.org_role = 'lead' },
  org_leads: (l) => { l.find((x) => x.id === 'vp')!.org_leads = ['Juniper', 'Maple'] },
  project: (l) => { l.find((x) => x.id === 'side')!.project = 'Maple' },
  phase: (l) => { l.find((x) => x.id === 'sib2')!.phase = 'COMPLETE' },
  status: (l) => { l.find((x) => x.id === 'sib2')!.status = 'done' },
  plugin_only: (l) => { l.find((x) => x.id === 'sib2')!.plugin_only = 'a-plugin' },
  router_area_id: (l) => { l.find((x) => x.id === 'sib2')!.router_area_id = 'area-one' },
  created_at: (l) => { l.find((x) => x.id === 'sib2')!.created_at = '2026-10-01T00:00:00Z' },
}

describe('a change of a tree field builds the tree again', () => {
  it('every listed field has a change here, and only those', () => {
    expect(Object.keys(CHANGES).sort()).toEqual([...TREE_SHAPE_FIELDS].sort())
  })

  for (const field of TREE_SHAPE_FIELDS) {
    for (const how of ['a copied row', 'the row edited in place'] as const) {
      it(`${field}, on ${how}: the trees are a cold build's`, () => {
        // Only this board's shape kept: an earlier test's list of the changed shape would hold it.
        _forgetTreeShapesForTesting()
        const rows = board()
        const was = trees(rows)
        const builds = treeShapeBuilds()
        const next = how === 'a copied row' ? rows.map((x) => ({ ...x })) : [...rows]
        CHANGES[field](next)
        const now = trees(next)
        expect(now, `changing ${field} moved no tree: make CHANGES move one`).not.toEqual(was)
        expect(treeShapeBuilds()).toBeGreaterThan(builds)
        expect(now).toEqual(coldTrees(next))
        for (const row of rowsOf(next)) expect(next.includes(row)).toBe(true)
      })
    }
  }
})

// ── Source ratchet: the tree code reads only the listed fields ─────────────────────────────

const ROOT = path.resolve(__dirname, '../..')
const parse = (rel: string) => ts.createSourceFile(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'), ts.ScriptTarget.Latest, true)

/** Every field of Task (src/core/types.ts). */
const TASK_FIELDS = (() => {
  const out = new Set<string>()
  parse('src/core/types.ts').forEachChild((n) => {
    if (ts.isInterfaceDeclaration(n) && n.name.text === 'Task') for (const m of n.members) if (m.name && ts.isIdentifier(m.name)) out.add(m.name.text)
  })
  return out
})()

/** The property names a piece of code reads (`x.f`, `x['f']`, `{ f } = x`), and the plain names it calls. */
function readsOf(node: ts.Node): { props: Set<string>; calls: Set<string>; declared: Set<string> } {
  const props = new Set<string>(), calls = new Set<string>(), declared = new Set<string>()
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n)) props.add(n.name.text)
    else if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression)) props.add(n.argumentExpression.text)
    else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) props.add((n.propertyName && ts.isIdentifier(n.propertyName) ? n.propertyName : n.name).getText())
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) calls.add(n.expression.text)
    if ((ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isParameter(n)) && n.name && ts.isIdentifier(n.name)) declared.add(n.name.text)
    n.forEachChild(visit)
  }
  visit(node)
  return { props, calls, declared }
}

/** A top-level function or const of a file, by name. */
function declOf(file: ts.SourceFile, name: string): ts.Node {
  let found: ts.Node | undefined
  file.forEachChild((n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n
    if (ts.isVariableStatement(n) && n.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)) found = n
  })
  if (!found) throw new Error(`${file.fileName}: no ${name}`)
  return found
}

/**
 * What the tree is built from: the whole tree module, and the outside functions it calls. A call of
 * any other outside function is a new read the ratchet cannot see: add it here (or to SAFE_CALLS).
 */
const TREE_CODE: Array<{ file: string; names?: string[] }> = [
  { file: 'src/core/task-tree-index.ts' },
  { file: 'src/core/brief-team.ts', names: ['briefTeam'] },
  { file: 'src/core/inbox-project.ts', names: ['ledProjectKeys'] },
  { file: 'src/core/router/same-area.ts', names: ['sameTaskArea', 'areaOf'] },
]
/** Outside functions the tree code calls that read no task field, each with why. */
const SAFE_CALLS: Record<string, string> = {
  projectKey: 'reads a project name string, already a listed field',
  isFrozenList: 'whether the list itself is frozen (src/lib/frozen-list.ts): reads no row',
  sealedList: 'marks the list itself as one nobody edits (src/lib/frozen-list.ts): reads no row',
  keepPartOf: 'gives a list the board places it was made from (src/core/tasks-by-id.ts): reads ids only, on the list as it was made',
  Set: 'a constructor', Map: 'a constructor', WeakMap: 'a constructor', Array: 'a constructor',
}
/** Task field names the tree code reads off something that is not a task, each with why. */
const NOT_TASK_READS: Record<string, string> = {}

describe('source ratchet: the tree reads only TREE_SHAPE_FIELDS', () => {
  const pieces = TREE_CODE.flatMap(({ file, names }) => {
    const sf = parse(file)
    return names ? names.map((n) => ({ where: `${file} ${n}`, node: declOf(sf, n) })) : [{ where: file, node: sf as ts.Node }]
  })
  const reads = pieces.map((p) => ({ ...p, ...readsOf(p.node) }))

  it('finds the Task fields', () => {
    expect(TASK_FIELDS.size).toBeGreaterThan(30)
    for (const f of TREE_SHAPE_FIELDS) expect(TASK_FIELDS.has(f), `${f} is no Task field`).toBe(true)
  })

  it('reads no task field the list does not name', () => {
    const listed = new Set<string>(TREE_SHAPE_FIELDS)
    const extra = reads.flatMap((r) => [...r.props].filter((p) => TASK_FIELDS.has(p) && !listed.has(p) && !NOT_TASK_READS[p]).map((p) => `${r.where}: .${p}`))
    expect(extra, 'the tree reads a task field TREE_SHAPE_FIELDS (src/core/task-tree-index.ts) does not name: add it there, or a write of it shows a stale tree').toEqual([])
  })

  it('every listed field is read (a field the tree no longer reads leaves the list)', () => {
    const read = new Set(reads.flatMap((r) => [...r.props]))
    expect(TREE_SHAPE_FIELDS.filter((f) => !read.has(f))).toEqual([])
  })

  it('calls no outside function the ratchet does not read', () => {
    const scanned = new Set(TREE_CODE.flatMap((c) => c.names ?? []))
    const own = new Set(reads.flatMap((r) => [...r.declared]))
    const outside = reads.flatMap((r) => [...r.calls].filter((c) => !own.has(c) && !scanned.has(c) && !SAFE_CALLS[c]).map((c) => `${r.where}: ${c}()`))
    expect(outside, 'the tree calls a function outside TREE_CODE: add it to TREE_CODE so its reads are checked, or to SAFE_CALLS with why').toEqual([])
  })

  // A shape is checked by every tree field but phase and status, and by whether the task is open
  // (task-tree-index.ts SIG_FIELDS): a read of phase or status anywhere but taskIsOpen would see a
  // move between two open phases the shape does not.
  it('reads phase and status only through taskIsOpen', () => {
    const where: string[] = []
    for (const { where: piece, node } of pieces) {
      const visit = (n: ts.Node, inOpen: boolean) => {
        const open = inOpen || (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'taskIsOpen')
        if (!open && ts.isPropertyAccessExpression(n) && (n.name.text === 'phase' || n.name.text === 'status')) where.push(`${piece}: .${n.name.text}`)
        n.forEachChild((c) => visit(c, open))
      }
      visit(node, false)
    }
    expect(where).toEqual([])
  })

  it('the tree module imports nothing else that could decide the tree', () => {
    const imports: string[] = []
    parse('src/core/task-tree-index.ts').forEachChild((n) => {
      if (ts.isImportDeclaration(n) && !n.importClause?.isTypeOnly) imports.push((n.moduleSpecifier as ts.StringLiteral).text)
    })
    // ../lib/frozen-list.js: whether the list is frozen, no row read (SAFE_CALLS isFrozenList).
    // ./inbox-project.js: which projects a lead leads (TREE_CODE).
    // ./tasks-by-id.js: the id map of a part of the board (SAFE_CALLS keepPartOf).
    expect(imports.sort()).toEqual(['../lib/frozen-list.js', './brief-team.js', './inbox-project.js', './router/same-area.js', './tasks-by-id.js'])
  })
})
