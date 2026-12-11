/**
 * The scan of tests/web/jsx-spread-key-ratchet.test.ts: with the TypeScript checker over web/src
 * (web/tsconfig.json), every `{...expr}` JSX attribute whose type has a `key` property declared in
 * Walnut's own code (not React's optional prop-type key).
 *
 * In a module of its own so the test can run it in a worker thread: building the checker for all of
 * web/src is one synchronous call of about 50 s on a busy host, which held the test worker's event
 * loop that long, and past 60 s vitest's RPC to the runner times out and fails the run.
 */
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import ts from 'typescript'

/** What the scan found, and how much it read (a scan that read nothing would find nothing). */
export interface SpreadScan { found: string[]; files: number; spreads: number }

export function spreadsCarryingKey(repoRoot: string): SpreadScan {
  const webRoot = path.join(repoRoot, 'web')
  const configPath = path.join(webRoot, 'tsconfig.json')
  const config = ts.readConfigFile(configPath, ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, webRoot)
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } })
  const checker = program.getTypeChecker()
  const found: string[] = []
  let files = 0
  let spreads = 0
  // React's own prop types declare an optional `key` (Attributes), which React takes
  // out before a component sees its props: a spread of props is fine. A key that
  // Walnut's own code declares is a value someone put there.
  const ownKey = (t: ts.Type): boolean => {
    const key = t.getProperty('key')
    return !!key?.declarations?.some((d) => !d.getSourceFile().fileName.includes(`${path.sep}node_modules${path.sep}`))
  }
  for (const sf of program.getSourceFiles()) {
    if (!sf.fileName.startsWith(path.join(webRoot, 'src') + path.sep) || !sf.fileName.endsWith('.tsx')) continue
    files++
    const visit = (node: ts.Node): void => {
      if (ts.isJsxSpreadAttribute(node)) {
        spreads++
        const type = checker.getTypeAtLocation(node.expression)
        // A union counts when any member carries a key.
        const members = type.isUnion() ? type.types : [type]
        if (members.some(ownKey)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
          found.push(`${path.relative(repoRoot, sf.fileName)}:${line + 1} ${node.getText(sf)}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return { found, files, spreads }
}

/** In a worker thread started for it (`workerData.jsxSpreadScan`), the scan answers its parent. */
const job = workerData as { jsxSpreadScan?: true; repoRoot?: string } | null
if (parentPort && job?.jsxSpreadScan && job.repoRoot) parentPort.postMessage(spreadsCarryingKey(job.repoRoot))
