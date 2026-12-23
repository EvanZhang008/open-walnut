/**
 * The awk functions both temp-directory hooks share (git-tmp-guard-hook.ts
 * refuses git work there, tmp-write-note-hook.ts reminds about drafts there):
 * reading one string field out of the hook's JSON stdin, path normalising, and
 * the one answer to "is this path in a temp directory". One copy, so the two
 * hooks never disagree about what a temp directory is.
 *
 * POSIX awk only (macOS, glibc and busybox hosts all have it; a remote host
 * may have no node). Callers set HOME, TMPD (the session's TMPDIR) and TD (its
 * WALNUT_TASK_DIR, trailing slashes stripped) before calling volatile().
 */
/** Escaping a JSON string: what every hook that answers with a reason needs. */
export const JESC_AWK = String.raw`
# JSON string escape by hand: awks disagree on backslashes in a gsub replacement.
# Every control character becomes a space: JSON forbids them raw, and a reason
# with one is invalid JSON the engine ignores, which allows the command (a ps
# row or a path can carry an escape sequence).
function jesc(s,   i, c, out) {
  if (JESC_CTRL == "") for (i = 1; i < 32; i++) JESC_CTRL = JESC_CTRL sprintf("%c", i)
  out = ""
  for (i = 1; i <= length(s); i++) {
    c = substr(s, i, 1)
    if (c == "\\" || c == "\"") out = out "\\" c
    else if (index(JESC_CTRL, c) || c == "\177") out = out " "
    else out = out c
  }
  return out
}
`

/** Reading one string field of a hook's JSON stdin, and escaping a JSON string: what every Bash hook needs. */
export const JSON_AWK = String.raw`
# The string field key of the JSON s, unescaped, in linear time: a per-character
# loop is quadratic on some awks, and a payload can carry a long command. ""
# when it is missing or its JSON form is over lim characters (100,000 when not given).
function jstr(s, key, lim,   raw, parts, n, i, p, c, out) {
  if (!match(s, "\"" key "\"[ \t]*:[ \t]*\"")) return ""
  s = substr(s, RSTART + RLENGTH)
  match(s, /^([^"\\]|\\.)*/)
  if (RLENGTH > (lim ? lim : 100000)) return ""
  raw = substr(s, 1, RLENGTH)
  # Escaped backslashes first, so every backslash left starts an escape.
  gsub(/\\\\/, "\001", raw)
  n = split(raw, parts, /\\/); out = parts[1]
  for (i = 2; i <= n; i++) {
    p = parts[i]; c = substr(p, 1, 1); p = substr(p, 2)
    if (c == "n") c = "\n"
    else if (c == "t" || c == "r") c = " "
    else if (c == "u") { c = " "; p = substr(p, 5) }
    out = out c p
  }
  # Not split(): one awk also cuts at every newline when the separator is one character.
  p = ""
  while ((i = index(out, "\001")) > 0) { p = p substr(out, 1, i - 1) "\\"; out = substr(out, i + 1) }
  return p out
}
` + JESC_AWK

export const TMP_PATH_AWK = JSON_AWK + String.raw`
function strip(p) { while (length(p) > 1 && substr(p, length(p)) == "/") p = substr(p, 1, length(p) - 1); return p }
function norm(p,   parts, n, i, out, k, stack) {
  n = split(p, parts, "/"); k = 0
  for (i = 1; i <= n; i++) {
    if (parts[i] == "" || parts[i] == ".") continue
    if (parts[i] == "..") { if (k > 0) k--; continue }
    stack[++k] = parts[i]
  }
  out = ""
  for (i = 1; i <= k; i++) out = out "/" stack[i]
  return out == "" ? "/" : out
}
# macOS /var and /tmp are /private/var and /private/tmp: compare without the prefix.
function canon(p) { if (p ~ /^\/private\/(var|tmp)(\/|$)/) p = substr(p, 9); return p }
function under(p, root) { p = canon(p); root = canon(strip(root)); return root != "" && (p == root || substr(p, 1, length(root) + 1) == root "/") }
function volatile(p) {
  if (p == "" || (TD != "" && under(p, TD))) return 0
  return under(p, "/tmp") || under(p, "/var/folders") || (TMPD != "" && under(p, norm(TMPD)))
}
`

/** An awk program as one single-quoted sh word. */
export function shQuoteAwk(program: string): string {
  return `'${slimAwk(program).replace(/'/g, `'\\''`)}'`
}

/**
 * An awk program without its comment lines and indentation: it rides every session's settings,
 * and every host spawn template must stay under one argv string's room (host-start-core.ts
 * MAX_TEMPLATE_STRING; 2026-11-15 the hooks stood 600 bytes under it). Safe in awk: no string or
 * regex spans a line, so a line whose first character past the indentation is `#` is a comment,
 * and indentation is never inside a token.
 */
export function slimAwk(program: string): string {
  return program.split('\n').filter((l) => !/^[ \t]*#/.test(l)).map((l) => l.replace(/^[ \t]+/, '')).filter((l) => l !== '').join('\n')
}

const AWK_WORD = /[A-Za-z0-9_.$]/
/** After these a `/` opens a regex; after a name, a number, `)` or `]` it divides. */
const REGEX_AFTER = '(,~=&|{;:?!'
const REGEX_AFTER_WORDS = ['return', 'print', 'printf', 'in', 'else', 'do', 'exit']
const lastWord = (code: string): string => /[A-Za-z_][A-Za-z0-9_]*$/.exec(code)?.[0] ?? ''

/**
 * An awk program without the spaces between its tokens that no awk needs, and without a comment at a line's end:
 * about a ninth of the readback check's program (2026-12-23: it had grown to 106 KB against the 100 KB an argv
 * string may hold, and main went red). awk reads `a = b ", " c` and `a=b", "c` as the same tokens. A space stays
 * where it separates two words (`else if`, `k in A`, `x y`), before `(` after a name, `)`, `]` or a string (`x (y)`
 * joins x to y, `x(y)` calls x), between two signs (`a - -b`), and before a `/` after a name. Strings and regex
 * literals are copied as they are. A `/` where neither a regex nor a division is known to stand throws, so an
 * edit this cannot read fails the build of the program instead of changing what it does.
 */
export function tightAwk(program: string): string {
  return program.split('\n').map(tightAwkLine).filter((l) => l !== '').join('\n')
}

function tightAwkLine(line: string): string {
  let out = ''
  const n = line.length
  for (let i = 0; i < n;) {
    const c = line[i]
    if (c === '"') {
      let j = i + 1
      while (j < n && line[j] !== '"') j += line[j] === '\\' ? 2 : 1
      if (j >= n) throw new Error(`tightAwk: a string with no end: ${line.slice(0, 80)}`)
      out += line.slice(i, j + 1); i = j + 1
    } else if (c === '#') {
      break
    } else if (c === '/') {
      const code = out.trimEnd()
      const prev = code.slice(-1)
      const regex = prev === '' || REGEX_AFTER.includes(prev) || (AWK_WORD.test(prev) && REGEX_AFTER_WORDS.includes(lastWord(code)))
      if (!regex) {
        if (!AWK_WORD.test(prev) && prev !== ')' && prev !== ']') throw new Error(`tightAwk: a "/" it cannot read: ${line.slice(Math.max(0, i - 40), i + 40)}`)
        out += c; i++
        continue
      }
      let j = i + 1
      let bracket = false
      for (; j < n; j++) {
        const d = line[j]
        if (d === '\\') j++
        else if (bracket) {
          // busybox awk and the macOS awk end the regex at this "/", gawk and mawk do not.
          if (d === '/') throw new Error(`tightAwk: a bare "/" in a bracket, write it with a backslash: ${line.slice(0, 80)}`)
          // The "]" of a class ([:space:]) closes the class, not the bracket.
          if (d === '[' && line[j + 1] === ':' && line.includes(':]', j + 2)) j = line.indexOf(':]', j + 2) + 1
          else bracket = d !== ']'
        }
        else if (d === '[') { bracket = true; if (line[j + 1] === '^') j++; if (line[j + 1] === ']') j++ }
        else if (d === '/') break
      }
      if (j >= n) throw new Error(`tightAwk: a regex with no end: ${line.slice(0, 80)}`)
      out += line.slice(i, j + 1); i = j + 1
    } else if (c === ' ' || c === '\t') {
      let j = i
      while (j < n && (line[j] === ' ' || line[j] === '\t')) j++
      const prev = out.slice(-1)
      const next = line[j] ?? ''
      const word = AWK_WORD.test(prev)
      let keep = false
      if (prev === '' || next === '' || next === '#') keep = false
      else if (word && AWK_WORD.test(next)) keep = true
      else if (next === '(') keep = prev === ')' || prev === ']' || prev === '"' || (word && !['if', 'while', 'for'].includes(lastWord(out)))
      else if ('+-'.includes(prev) && '+-'.includes(next)) keep = true
      else if (word && next === '/') keep = true
      if (keep) out += ' '
      i = j
    } else {
      out += c; i++
    }
  }
  return out.trimEnd()
}
