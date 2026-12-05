/**
 * Every place in src/ that asks the person through the approvals store (createApproval), found
 * from the source, for the guards that hold the whole class of asks to one rule
 * (tests/core/approvals/until-back.test.ts: each waits until the person answers;
 * tests/core/approvals/withdraw-own-ask.test.ts: each can be taken back by its asker).
 */
import fs from 'node:fs'
import path from 'node:path'

export const ROOT = path.resolve(__dirname, '../..')

export function srcFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) srcFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** A path relative to the repo, with forward slashes. */
export const rel = (p: string): string => path.relative(ROOT, p).split(path.sep).join('/')

/** Comments out (a comment may name createApproval or untilBack without being code): whole comment lines, and a trailing ` // ...`. */
export const code = (text: string): string => text.split('\n').map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l.replace(/\s\/\/\s.*$/, ''))).join('\n')

/** The argument text of the call whose "(" is at `open`. */
export function argsAt(text: string, open: number): string {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i)
  }
  return text.slice(open + 1)
}

export interface CreatorCall { file: string; line: number; args: string }

/** Each call of createApproval in src/ (by its own name or an alias it is imported as), with its argument text. */
export function approvalCreatorCalls(root: string = ROOT): CreatorCall[] {
  const calls: CreatorCall[] = []
  for (const f of srcFiles(path.join(root, 'src'))) {
    const text = code(fs.readFileSync(f, 'utf8'))
    if (!/createApproval/.test(text)) continue
    // Its own name, and any name it is imported as (`{ createApproval: create } = await import(...)`, `import { createApproval as make }`).
    const names = new Set(['createApproval'])
    for (const m of text.matchAll(/\{[^}]*\bcreateApproval:\s*([A-Za-z_$][\w$]*)\s*[,}][^}]*\}?\s*=\s*await\s+import\(/g)) names.add(m[1])
    for (const m of text.matchAll(/\bcreateApproval\s+as\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1])
    for (const name of names) {
      // `store.createApproval(` is a call; an alias is called bare (never `Object.create(`).
      const re = name === 'createApproval'
        ? /(?<![\w$])(?<!function\s)createApproval\s*\(/g
        : new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*\\(`, 'g')
      for (const m of text.matchAll(re)) {
        const open = m.index! + m[0].length - 1
        calls.push({ file: path.relative(root, f).split(path.sep).join('/'), line: text.slice(0, m.index).split('\n').length, args: argsAt(text, open) })
      }
    }
  }
  return calls
}
