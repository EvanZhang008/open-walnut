/**
 * Every place the Config type (src/core/types.ts) can hold a string, read with the TypeScript
 * checker, so a guard sees a field the day it is declared. `*` is any key of a map, `[]` an entry
 * of a list.
 *
 * Only what a file imports as a type is loaded. The code those files import leads to nearly the whole
 * source (6,400 files, 25 to 40 seconds of CPU, over the guard's budget on a busy machine) and holds
 * no field: the type imports alone are 260 files and give the same fields. A field whose type could
 * not be read that way comes out as `any`, and the walk throws on it, so none is lost in silence.
 */
import path from 'node:path'
import ts from 'typescript'

export interface ConfigStringField {
  path: string[]
  /** The field's own doc comment. */
  doc: string
  /** False for a union of fixed words (`'a' | 'b'`), which can hold no secret. */
  free: boolean
}

const ROOT = path.resolve(import.meta.dirname, '../..')

/** The module name of `import type`, `import { type X }`, `export ... from` or `import('...')` in a type. */
function namesATypeImport(name: ts.StringLiteralLike): boolean {
  const from = name.parent
  if (ts.isLiteralTypeNode(from) || ts.isExportDeclaration(from)) return true
  if (!ts.isImportDeclaration(from) || !from.importClause) return false
  const { isTypeOnly, namedBindings } = from.importClause
  return isTypeOnly || (!!namedBindings && ts.isNamedImports(namedBindings) && namedBindings.elements.some((e) => e.isTypeOnly))
}

/** A compiler host that finds the modules imported as types and no other. */
function typeImportsHost(options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true)
  const cache = ts.createModuleResolutionCache(ROOT, (f) => f, options)
  host.resolveModuleNameLiterals = (names, file, redirected, opts) => names.map((name) =>
    namesATypeImport(name) ? ts.resolveModuleName(name.text, file, opts, host, cache, redirected) : { resolvedModule: undefined })
  return host
}

export function configStringFields(): ConfigStringField[] {
  const file = path.join(ROOT, 'src/core/types.ts')
  const raw = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile).config
  const options = { ...ts.convertCompilerOptionsFromJson(raw.compilerOptions, ROOT).options, noEmit: true, types: ['node'] }
  const program = ts.createProgram([file], options, typeImportsHost(options))
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(file)!
  const config = checker.getExportsOfModule(checker.getSymbolAtLocation(source)!).find((s) => s.name === 'Config')!
  const out = new Map<string, ConfigStringField>()

  const walk = (type: ts.Type, at: string[], doc: string, seen: ts.Type[]): void => {
    if (type.isUnion()) { for (const t of type.types) walk(t, at, doc, seen); return }
    if (type.flags & ts.TypeFlags.Any) throw new Error(`config field ${at.join('.')} reads as any: import its type with "import type", or give it one`)
    if (type.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Unknown)) {
      const free = !(type.flags & ts.TypeFlags.StringLiteral)
      const key = at.join('.')
      if (!out.has(key) || free) out.set(key, { path: at, doc, free })
      return
    }
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) || seen.includes(type)) return
    const inside = [...seen, type]
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      const entry = checker.getIndexTypeOfType(type, ts.IndexKind.Number)
      if (entry) walk(entry, [...at, '[]'], doc, inside)
      return
    }
    const any = checker.getIndexTypeOfType(type, ts.IndexKind.String)
    if (any) walk(any, [...at, '*'], doc, inside)
    for (const p of checker.getPropertiesOfType(type)) {
      walk(checker.getTypeOfSymbolAtLocation(p, source), [...at, p.name], ts.displayPartsToString(p.getDocumentationComment(checker)), inside)
    }
  }
  walk(checker.getDeclaredTypeOfSymbol(config), [], '', [])
  return [...out.values()]
}

/** `value` put at a field's path in `config`, making the maps (key `acme`) and lists (one entry) on the way. */
export function putAt(config: Record<string, unknown>, at: readonly string[], value: unknown): void {
  let here = config as Record<string | number, unknown>
  at.forEach((seg, i) => {
    const key: string | number = seg === '[]' ? 0 : seg === '*' ? 'acme' : seg
    if (i === at.length - 1) { here[key] = value; return }
    here[key] ??= at[i + 1] === '[]' ? [] : {}
    here = here[key] as Record<string | number, unknown>
  })
}
