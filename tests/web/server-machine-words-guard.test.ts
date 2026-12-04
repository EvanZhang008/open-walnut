/**
 * Guard: the parts a leader switch folds into the server's own row, and the notices about that machine, never write
 * its words by hand.
 *
 * After a switch, a window that is not on the server's machine names it by its name (GET /api/config `serverMachine`,
 * src/web/server-machine.ts, the one source; web/src/utils/host-display-label.ts). A sentence that said "This Mac",
 * "this computer" or "your Mac" in a literal kept that word there while the row above it said "Alpha box" (G4 report:
 * the Connection row, "A browser there reaches this Mac", "This Mac has 80 notes"). Here every such word comes from
 * the helpers: `localHostLabel()`, `localHostWords()`, `mainMachineWords()`, or a literal handed straight to
 * `serverMachineOr(...)`, which says it unchanged until a switch names the machine. Any "Mac" counts ("the Mac" in a
 * replica row's tip slipped past a narrower pattern, review round 1).
 *
 * Scanned: every string literal, template piece and JSX text of the files below (comments are not code). A new file of
 * Settings > Remote Hosts' leader part is scanned by its folder.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'

const WEB = path.resolve(__dirname, '../../web/src')

/** The folded parts (This host, Walnut and tunnel, Removals to confirm, Status, the leader part) and the notices. */
const FILES = [
  'components/settings/sections/HostServersGroup.tsx',
  'components/settings/sections/host-servers-status.ts',
  'components/settings/sections/replica-removal-status.ts',
  'components/settings/sections/HostDetails.tsx',
  'components/settings/sections/HostThisPart.tsx',
  'components/settings/sections/FleetHostRow.tsx',
  'components/settings/sections/DetailsPart.tsx',
  'components/settings/sections/host-fleet-model.ts',
  'components/settings/sections/host-fleet-dashboard-model.ts',
  'contexts/notifications/notice-face.ts',
  'components/common/NotificationHostRow.tsx',
  'components/common/HostProblemRows.tsx',
]
const FOLDERS = ['components/settings/sections/leader']

/** The server machine's words a literal must not say: "this computer", and any "Mac" ("This Mac", "your Mac", "the Mac"). */
const WORDS = /\b(?:[Tt]his computer|Macs?)\b/

function scanned(): string[] {
  const out = FILES.map((f) => path.join(WEB, f))
  for (const dir of FOLDERS) {
    for (const f of fs.readdirSync(path.join(WEB, dir))) if (/\.tsx?$/.test(f)) out.push(path.join(WEB, dir, f))
  }
  return out
}

/** Whether a literal is the argument of `serverMachineOr(...)`: said as it is only until a switch names the machine. */
function handedToHelper(node: ts.Node): boolean {
  const p = node.parent
  return !!p && ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === 'serverMachineOr' && p.arguments.includes(node as ts.Expression)
}

function literalHits(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8')
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hits: string[] = []
  const visit = (node: ts.Node): void => {
    const words =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text
      : ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? node.text
      : ts.isJsxText(node) ? node.text
      : null
    if (words !== null && WORDS.test(words) && !handedToHelper(node)) {
      const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1
      hits.push(`${path.relative(WEB, file)}:${line} ${JSON.stringify(words.trim().slice(0, 80))}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(src)
  return hits
}

describe('the server machine\'s words in the folded parts and the notices', () => {
  it('come from the helpers, never a literal', () => {
    const files = scanned()
    expect(files.length).toBeGreaterThan(FILES.length)
    for (const f of files) expect(fs.existsSync(f), f).toBe(true)
    expect(files.flatMap(literalHits)).toEqual([])
  })

  it('the scan sees a literal, a template piece, JSX text, and lets serverMachineOr\'s argument through', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-words-'))
    const probe = path.join(dir, 'probe.tsx')
    fs.writeFileSync(probe, [
      "const a = 'This Mac has 80 notes'",
      'const b = `A browser there reaches ${x} and this computer`',
      'const c = <span>Runs on your Mac</span>',
      "const d = serverMachineOr('this computer')",
      "const e = `serves while the Mac is away`",
      '// This Mac in a comment is fine',
    ].join('\n'))
    try {
      expect(literalHits(probe).map((h) => h.split(' ')[0].replace(/^.*probe\.tsx/, 'probe.tsx'))).toEqual(['probe.tsx:1', 'probe.tsx:2', 'probe.tsx:3', 'probe.tsx:5'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
