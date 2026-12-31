/**
 * A compiler host for a guard that reads one type of the source with the TypeScript checker. It loads only what a
 * file imports as a type: the code those files import leads to nearly the whole source, 6,400 files and 2.3 GB.
 */
import path from 'node:path'
import ts from 'typescript'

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
export function typeImportsHost(options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true)
  const cache = ts.createModuleResolutionCache(ROOT, (f) => f, options)
  host.resolveModuleNameLiterals = (names, file, redirected, opts) => names.map((name) =>
    namesATypeImport(name) ? ts.resolveModuleName(name.text, file, opts, host, cache, redirected) : { resolvedModule: undefined })
  return host
}
