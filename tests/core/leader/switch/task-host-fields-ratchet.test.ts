/**
 * Ratchet: every host a task row names is swapped at a leader switch (src/core/leader/switch/
 * task-host-fields.ts, used by task-hosts.ts), or listed as naming no machine. 2026-12-19: the
 * switch swapped the folder's and the workspace's hosts only, and workspace.left.to_host,
 * last_start.host, start_queue and engine_switch kept naming the old leader's machine as
 * '__local__'. The scan reads the Task type with the TypeScript checker (every nested object,
 * array element and record value) and lists each property whose name says host.
 */
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { typeImportsHost } from '../../../helpers/type-imports-host.js'
import { fieldId, TASK_HOST_FIELDS, TASK_HOST_NAMES_NOT_MACHINES } from '../../../../src/core/leader/switch/task-host-fields.js'

const ROOT = path.resolve(import.meta.dirname, '../../../..')

/** Every property path of Task whose name says host (`a.b.host`, `a.to_host`, `a.wait_for_host`). */
function hostPathsOfTask(): string[] {
  const file = path.join(ROOT, 'src/core/types.ts')
  const options: ts.CompilerOptions = {
    strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, noEmit: true, types: ['node'],
  }
  const program = ts.createProgram([file], options, typeImportsHost(options))
  const checker = program.getTypeChecker()
  let task: ts.Type | undefined
  ts.forEachChild(program.getSourceFile(file)!, (n) => {
    if (ts.isInterfaceDeclaration(n) && n.name.text === 'Task') task = checker.getTypeAtLocation(n)
  })
  if (!task) throw new Error('no Task interface in src/core/types.ts')
  const out = new Set<string>()
  const scalar = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void
  const walk = (t: ts.Type, at: string, seen: Set<ts.Type>) => {
    for (const u of t.isUnion() ? t.types : [t]) {
      if (u.flags & ts.TypeFlags.Any) throw new Error(`task field ${at} reads as any: import its type with "import type", or give it one`)
      if (u.flags & scalar || seen.has(u)) continue
      const next = new Set(seen).add(u)
      if (checker.isArrayType(u)) { const el = checker.getTypeArguments(u as ts.TypeReference)[0]; if (el) walk(el, at, next); continue }
      const values = u.getStringIndexType()
      if (values) walk(values, at, next)
      for (const prop of u.getProperties()) {
        const decl = prop.valueDeclaration ?? prop.declarations?.[0]
        if (!decl) continue
        const p = at ? `${at}.${prop.name}` : prop.name
        if (/host/i.test(prop.name)) out.add(p)
        walk(checker.getTypeOfSymbolAtLocation(prop, decl), p, next)
      }
    }
  }
  walk(task, '', new Set())
  return [...out].sort()
}

describe('every host field of a task is swapped at a leader switch', () => {
  it('each property of Task named like a host is in TASK_HOST_FIELDS or names no machine', { timeout: 120_000 }, () => {
    const found = hostPathsOfTask()
    const handled = new Set([...TASK_HOST_FIELDS.map(fieldId), ...Object.keys(TASK_HOST_NAMES_NOT_MACHINES)])
    expect(found.filter((p) => !handled.has(p)), 'add the field to task-host-fields.ts (swapped) or to TASK_HOST_NAMES_NOT_MACHINES (with why)').toEqual([])
    // Nothing listed that the type no longer has.
    expect([...handled].filter((p) => !found.includes(p)).sort()).toEqual([])
  })
})
