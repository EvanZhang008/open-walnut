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
