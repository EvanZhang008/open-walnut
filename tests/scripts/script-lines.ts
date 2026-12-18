/**
 * The committed scripts the script ratchets judge, and their logical lines (continued lines
 * joined, comments and quoted prose dropped), shared by tests/scripts/xcodebuild-bounded-ratchet.test.ts
 * and tests/scripts/disk-floor-ratchet.test.ts.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const ROOT = path.resolve(import.meta.dirname, '../..')
const SHELL_EXT = /\.(sh|bash|zsh)$/
const SCRIPT_EXT = /\.(py|js|mjs|cjs|ts|mts)$/
const SHELL_SHEBANG = /^#!\s*(\S*\/)?(env\s+)?(ba|z|da|k)?sh\b/
/** Every committed file. */
export const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((f) => f && !f.includes('node_modules/'))
const inScriptDirs = (f: string) => /^(scripts|ios-native|desktop)\//.test(f)
function head(f: string): string {
  try { return fs.readFileSync(path.join(ROOT, f), 'utf8').slice(0, 200) } catch { return '' }
}
/** Every committed shell script: by extension, or a #! line naming a shell under scripts/, ios-native/ and desktop/. */
export const shellFiles = tracked.filter((f) => SHELL_EXT.test(f) || (inScriptDirs(f) && !path.extname(f) && SHELL_SHEBANG.test(head(f))))
/** Every committed Python, JavaScript or TypeScript script under scripts/ and ios-native/. */
export const otherScripts = tracked.filter((f) => /^(scripts|ios-native)\//.test(f) && SCRIPT_EXT.test(f))
// A line that hands a string to a shell: its quoted words run.
const UNWRAP = /(^|[\s;&|(])(((ba|z|da|k)?sh(\s+-[A-Za-z]+)*\s+-[A-Za-z]*c[A-Za-z]*(\s|$))|eval\s|ssh\s)/

/** The line with every quoted string that holds a space emptied (or, with keep, unquoted), quotes paired left to right. */
export function dropQuotedProse(line: string, keep = false): string {
  let out = ''
  for (let i = 0; i < line.length; i++) {
    const q = line[i]
    if ((q === '"' || q === "'") && line[i - 1] !== '\\') {
      let j = i + 1
      while (j < line.length && !(line[j] === q && (q === "'" || line[j - 1] !== '\\'))) j++
      const body = line.slice(i + 1, j)
      out += keep ? ` ${body} ` : /\s/.test(body) ? q + q : q + body + q
      i = j
    } else out += q
  }
  return out
}

/** The logical lines of a script: continued lines joined, comments and quoted prose dropped. */
export function logicalLines(text: string): Array<{ line: number; code: string }> {
  const out: Array<{ line: number; code: string }> = []
  let buf = ''
  let start = 0
  text.split('\n').forEach((raw, i) => {
    const l = /^\s*#/.test(raw) ? '' : raw
    if (!buf) start = i + 1
    if (/\\$/.test(l)) { buf += l.slice(0, -1) + ' '; return }
    buf += l
    let code = dropQuotedProse(buf)
    if (UNWRAP.test(code)) code = dropQuotedProse(buf, true)
    code = code.replace(/(^|\s)#.*$/, '')
    if (code.trim()) out.push({ line: start, code })
    buf = ''
  })
  return out
}

