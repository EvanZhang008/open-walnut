/**
 * The awk program of the transcript read guard (transcript-read-guard-hook.ts explains the rule).
 * It reads the hook's JSON stdin, judges the one tool call, and prints the refusal text, or
 * nothing to allow it.
 *
 * How it reads text (a Bash command, or a script a Write or Edit puts on disk): every line is cut
 * into segments at `; & | ( ) { }`, a backtick and `$(` (quotes respected within a line, a new
 * line always ends one, so a heredoc body or a script's lines are segments too), and each
 * segment into words, quotes removed. A word names a store when a CONVERSATION_STORES pattern
 * matches it; what follows the match says how much it names: one file (`.../abc.jsonl`, allowed),
 * or a folder, a glob or a whole-store file (bulk). The pattern word of grep, rg, ag and ack is
 * text to search for, never a path.
 *
 * Bulk, refused:
 *   - a reading command (cat, grep, jq, python, tar, cp, ...) over a bulk word in its segment;
 *   - `find` with -exec over one;
 *   - any loop (for, while, until, xargs, parallel) or directory walk in code (glob(, os.walk,
 *     readdirSync, rglob, ...) anywhere in a text that names one;
 *   - after `cd` into one, a reading command with a glob or a recursive flag, an interpreter or a loop;
 *   - a recursive read (grep -r, rg, tar, rsync, cp -r, find -exec) over a folder that holds one
 *     (~, ~/.claude, ~/.open-walnut, /tmp, /tmp/open-walnut, /); rg and ag over a home folder only
 *     with --hidden or -u (they skip ~/.claude by themselves); an exclude naming the store lets it by;
 *   - after `cd` into such a folder, a reading command on a store's own name (`projects`) or a
 *     recursive one over `.`;
 *   - a variable the same text sets to a bulk path (`D=~/.claude/projects`) counts as that path;
 *   - Read of a whole-store file, Grep over a folder, glob or whole-store file, or over a parent folder.
 * Allowed: one named file, listing names (ls, find without -exec, du, stat, wc), agent memory
 * notes under ~/.claude/projects/<p>/memory, and a Write or Edit of a file inside a git work tree
 * (source code and its tests name these paths) or of a document (.md, .txt, .json, ...).
 *
 * POSIX awk only (mawk, BSD awk, busybox): no gensub, no intervals, no backslash in a dynamic regex.
 */
import { JSON_AWK } from './tmp-path-awk.js'
import { CONVERSATION_STORES, STORE_TAILS } from './conversation-stores.js'

const STORES_AWK = CONVERSATION_STORES.map((s, i) => {
  const k = i + 1
  return `STRE[${k}] = "${s.re}"; STWHOLE[${k}] = ${s.whole ? 1 : 0}; STPFX[${k}] = ${s.namePrefix ? 1 : 0}; STCP[${k}] = ${s.claudeProjects ? 1 : 0}`
}).join('\n') + `\nSTN = ${CONVERSATION_STORES.length}\nALLRE = "${CONVERSATION_STORES.map((s) => s.re).join('|')}"`

const WORDS = (name: string, list: string): string => `n = split("${list}", L, " "); for (i = 1; i <= n; i++) ${name}[L[i]] = 1`

const READERS = 'cat tac nl head tail less more bat grep egrep fgrep zgrep rgrep rg ripgrep ag ack jq yq gron awk gawk mawk nawk sed perl ruby php lua python pypy node bun bunx deno tsx ts-node npx uv uvx sh bash zsh dash ksh fish source . sort uniq cut tr paste join comm diff cmp sdiff fold strings xxd od hexdump base64 iconv tar zip 7z gzip gunzip zcat zless bzip2 bzcat xz xzcat zstd cp rsync scp sftp rclone curl wget dd sqlite3 duckdb split csplit vim vi nvim nano emacs code open'
const LOOPS = 'for while until xargs parallel foreach'
const INTERP = 'python pypy node bun bunx deno tsx ts-node npx uv uvx perl ruby php lua sh bash zsh dash ksh fish source .'
const PREFIXES = 'sudo doas env nice nohup time command exec builtin then do else elif if ! stdbuf ionice caffeinate unbuffer chronic timeout walnut-dev run'
const GREPS = 'grep egrep fgrep zgrep rgrep rg ripgrep ag ack'

export const TRANSCRIPT_GUARD_AWK = JSON_AWK + String.raw`
function strip(p) { while (length(p) > 1 && substr(p, length(p)) == "/") p = substr(p, 1, length(p) - 1); return p }
function rank(k) { return (k == "whole" || k == "glob" || k == "dir") ? 2 : (k == "file" ? 1 : 0) }
# The worst a word names: "" (nothing), "skip" (memory notes), "file", or bulk ("dir", "glob", "whole").
function refkind(w,   k, rest, s, pre, f, suf, full, kind, best, t, last, c0) {
  # One regex for all stores first: gawk compiles a dynamic regex again whenever the one at a
  # call site changes, so the per-store loop runs only for the rare word that names a store.
  if (w !~ ALLRE) return ""
  best = ""
  for (k = 1; k <= STN; k++) {
    rest = w; pre = ""
    while (rest != "" && match(rest, STRE[k])) {
      s = RSTART; f = substr(rest, s, RLENGTH); suf = substr(rest, s + RLENGTH)
      pre = pre substr(rest, 1, s - 1); c0 = substr(pre, length(pre), 1)
      rest = suf; pre = pre f
      if (substr(f, 1, 1) !~ /[$'"]/ && c0 != "/" && !(CWD == HOME && (c0 == "" || c0 ~ /[ \t=(:]/))) continue
      if (match(suf, /[ \t'",)+;:|&<>]/)) suf = substr(suf, 1, RSTART - 1)
      if (!STPFX[k] && suf != "" && substr(suf, 1, 1) != "/") continue
      full = f suf
      if (STCP[k] && full ~ /\/memory(\/|$)/) kind = "skip"
      else if (STWHOLE[k]) kind = "whole"
      else if (full ~ /[*?[{]/) kind = "glob"
      else {
        t = strip(full); last = t; sub(/.*\//, "", last)
        if (last ~ /[.](sqlite3?|db)(-wal|-shm|-journal)?$/) kind = "whole"
        else if (strip(suf) != "" && last ~ /^[$]/) kind = "file"
        else if (strip(suf) != "" && last ~ /[.](jsonl|json|ndjson|txt|md|log|html|meta)$/) kind = "file"
        else kind = "dir"
      }
      if (rank(kind) > rank(best) || best == "") best = kind
      if (rank(kind) == 2 && FIRSTBULK == "") FIRSTBULK = w
    }
  }
  return best
}
# 2: a folder above a store that is not a home (/, /tmp, ~/.claude, /tmp/open-walnut); 1: a home; 0: neither.
function ancestor(w,   t) {
  t = w; if (t == "") return 0
  if (t == "~") t = HOME; else if (substr(t, 1, 2) == "~/") t = HOME substr(t, 2)
  gsub(/[$][{]HOME[}]|[$]HOME/, HOME, t)
  t = strip(t)
  if (t == "/" || t == "/tmp" || t == "/private/tmp" || t ~ /^\/(home|Users|local\/home)$/) return 2
  if (t ~ /\/[.](claude|codex|open-walnut)$/ || t ~ /^(\/private)?\/tmp\/open-walnut[^\/]*$/ || t == HOME "/.cache" || t == HOME "/.cache/open-walnut") return 2
  if (t == HOME || t ~ /^\/(home|Users|local\/home)\/[^\/]+$/) return 1
  return 0
}
function endword() { if (have) W[++nw] = cur; cur = ""; have = 0 }
function endseg(   j) { endword(); if (nw > 0) { NS++; SN[NS] = nw; for (j = 1; j <= nw; j++) SW[NS, j] = W[j] }; nw = 0 }
# Line by line: one long text scanned as a whole is quadratic on some awks (substr walks it).
function split_text(txt,   nl, li, line, n, i, c, q, d, cont) {
  NS = 0; nw = 0; cur = ""; have = 0; nl = split(txt, TL, "\n")
  for (li = 1; li <= nl; li++) {
    line = TL[li]; n = length(line); q = ""; cont = 0
    for (i = 1; i <= n; i++) {
      c = substr(line, i, 1)
      if (q == "'") { if (c == "'") q = ""; else cur = cur c; continue }
      if (c == "$" && substr(line, i + 1, 1) == "{") {
        d = index(substr(line, i), "}"); if (d == 0) d = n - i + 1
        cur = cur substr(line, i, d); have = 1; i += d - 1; continue
      }
      if (c == BT || (c == "$" && substr(line, i + 1, 1) == "(")) { endseg(); if (c == "$") i++; continue }
      if (c == "\\" && i == n) { cont = 1; continue }
      if (q == "\"") {
        if (c == "\\") { i++; cur = cur substr(line, i, 1); continue }
        if (c == "\"") q = ""; else cur = cur c
        continue
      }
      if (c == "'" || c == "\"") { q = c; have = 1; continue }
      if (c == "\\") { i++; cur = cur substr(line, i, 1); have = 1; continue }
      if (c == " " || c == "\t" || c == "<" || c == ">") { endword(); continue }
      if (index(";&|(){}", c)) { endseg(); continue }
      cur = cur c; have = 1
    }
    # A backslash at the end of a line continues the command on the next one.
    if (cont) endword(); else endseg()
  }
}
function cname(w) { sub(/^.*\//, "", w); sub(/^\\/, "", w); if (w ~ /^(python|pypy|perl|ruby|php|node|lua)[0-9.]*$/) sub(/[0-9.]+$/, "", w); return w }
# The index of the segment's command word: past assignments, prefixes (sudo, env, timeout 5, ...) and their options.
function cmdidx(s,   j, w, b) {
  for (j = 1; j <= SN[s]; j++) {
    w = SW[s, j]
    if (w ~ /^[A-Za-z_][A-Za-z_0-9]*=/) continue
    b = cname(w)
    if (b in PREFIX) continue
    if (j > 1 && (w ~ /^-/ || (w ~ /^[0-9.]+[smhd]?$/ && cname(SW[s, j - 1]) == "timeout"))) continue
    return j
  }
  return 0
}
# The index of a grep-like command's pattern word, or 0 when -e or -f gives it.
function patidx(s, ci, c,   j, w) {
  if (!(c in GREP)) return 0
  for (j = ci + 1; j <= SN[s]; j++) {
    w = SW[s, j]
    if (w == "--") return j + 1
    if (w ~ /^(-e|-f|--regexp|--file)/) return 0
    if (w ~ /^-[ABCmdDgtTMjE]$/ || w ~ /^--(type|glob|iglob|max-count|context|after-context|before-context)$/) { j++; continue }
    if (w ~ /^-/) continue
    return j
  }
  return 0
}
function opt(s, ci, re,   j) { for (j = ci + 1; j <= SN[s]; j++) if (SW[s, j] ~ re) return 1; return 0 }
function recursive(s, ci, c,   j, w) {
  if (c == "rg" || c == "ripgrep" || c == "ag" || c == "ack" || c == "tar" || c == "zip" || c == "7z" || c == "rsync") return 1
  for (j = ci + 1; j <= SN[s]; j++) {
    w = SW[s, j]
    if (c in GREP) { if ((w ~ /^-[A-Za-z]*[rR]/ && w !~ /^--/) || w ~ /^--(recursive|dereference-recursive|directories=recurse)$/ || (w == "-d" && SW[s, j + 1] == "recurse")) return 1 }
    else if (c == "cp" || c == "scp") { if (w ~ /^-[A-Za-z]*[rRa]/ && w !~ /^--/) return 1 }
    else if (c == "find") { if (w ~ /^-(exec|execdir|ok|okdir)$/) return 1 }
  }
  return 0
}
function excluded(s, ci) { return opt(s, ci, "(exclude|ignore|^!).*(projects|streams|sessions|open-walnut)") }
# rg, ag and ack skip hidden folders (~/.claude, ~/.cache) unless told: over a home they read no store.
function rgsafe(s, ci, c, a) { return a == 1 && (c == "rg" || c == "ripgrep" || c == "ag" || c == "ack") && !opt(s, ci, "^(--hidden|-[A-Za-z]*u|--unrestricted|-[.])$") }
# The first path argument of a recursive read that is a folder above a store, or "".
function ancarg(s, ci, c, pat,   j, w, a) {
  if (excluded(s, ci)) return ""
  for (j = ci + 1; j <= SN[s]; j++) {
    if (j == pat) continue
    w = SW[s, j]; if (w ~ /^-/) continue
    a = ancestor(w)
    if (a == 2) return w
    if (a == 1 && !rgsafe(s, ci, c, a)) return w
  }
  return ""
}
# A recursive read of the working directory: a path argument ".", "*", or an rg-like one with no path.
function onhere(s, ci, c, pat,   j, w, np) {
  np = 0
  for (j = ci + 1; j <= SN[s]; j++) {
    if (j == pat) continue
    w = SW[s, j]; if (w ~ /^-/) continue
    np++; if (w ~ "^[./*]+$") return 1
  }
  return np == 0 && (c == "rg" || c == "ripgrep" || c == "ag" || c == "ack")
}
function hit(what, p) { if (FOUND == "") { FOUND = what; FOUNDP = p } }
function judge(txt,   s, j, w, name, val, ci, c, pat, nb, bw, k, inside, inanc, loops, total, rec, a, n) {
  split_text(txt)
  # A variable the text sets to a bulk path counts as that path wherever it is used.
  for (s = 1; s <= NS; s++) for (j = 1; j <= SN[s]; j++) {
    w = SW[s, j]
    if (j == 1 && w ~ /^(export|local|declare|readonly|typeset)$/) continue
    if (w !~ /^[A-Za-z_][A-Za-z_0-9]*=/) break
    name = w; sub(/=.*/, "", name); val = substr(w, length(name) + 2)
    if (rank(refkind(val)) == 2) { STN++; STRE[STN] = "[$][{]?" name "[}]?"; STWHOLE[STN] = 0; STPFX[STN] = 0; STCP[STN] = 0; ALLRE = ALLRE "|" STRE[STN] }
  }
  total = 0; loops = 0; inside = 0; inanc = 0
  for (s = 1; s <= NS && FOUND == ""; s++) {
    ci = cmdidx(s); if (!ci) continue
    c = cname(SW[s, ci])
    if (c in LOOP) loops = 1
    pat = patidx(s, ci, c); nb = 0; bw = ""
    for (j = ci; j <= SN[s]; j++) {
      if (j == pat) continue
      if (rank(refkind(SW[s, j])) == 2) { nb++; if (bw == "") bw = SW[s, j] }
    }
    total += nb; rec = recursive(s, ci, c)
    if (c == "cd" || c == "pushd") {
      inside = nb > 0; inanc = inside ? 0 : ancestor(SW[s, ci + 1])
      continue
    }
    if (nb && (c in READER)) { hit(c " on", bw); break }
    if (nb && c == "find" && rec) { hit("find -exec on", bw); break }
    if (inside && ((c in READER) || (c in LOOP) || rec) && (rec || (c in LOOP) || (c in INTERP) || opt(s, ci, "[*?]"))) { hit(c " inside", "a store folder it changed to"); break }
    if (inanc && ((c in READER) || rec) && (opt(s, ci, STORE_TAIL) || (rec && onhere(s, ci, c, pat) && !rgsafe(s, ci, c, inanc)))) { hit(c " inside", "a folder above a store"); break }
    if (rec && (a = ancarg(s, ci, c, pat)) != "") { hit(c " over", a); break }
  }
  # Quotes are gone from words: a path built in code ('.claude', 'projects') shows only in the raw lines.
  if (FOUND == "" && total == 0) { n = split(txt, LN, "\n"); for (j = 1; j <= n && !total; j++) if (rank(refkind(LN[j])) == 2) total = 1 }
  if (FOUND == "" && total > 0 && loops) hit("a loop over", FIRSTBULK)
  if (FOUND == "" && total > 0 && (txt ~ /(^|[^A-Za-z0-9_])(i?glob|rglob|listdir|scandir|iterdir|readdir|readdirSync|opendir|opendirSync|globSync|walk|walkSync|readdirp)[ \t]*\(/ || txt ~ /Glob[ \t]*\(|Dir[.](glob|each_child|children|entries)|Dir\[/)) hit("code walking", FIRSTBULK)
}
# A file inside a git work tree (source code and its tests name these paths as data).
function ingit(f,   d) {
  if (index(f, "'") || substr(f, 1, 1) != "/") return 0
  d = f; sub(/\/[^\/]*$/, "", d)
  while (d != "") {
    if (system("test -e '" d "/.git'") == 0) return 1
    sub(/\/[^\/]*$/, "", d)
  }
  return 0
}
BEGIN {
  RS = "\001"; BT = "\140"
` + [
  STORES_AWK,
  WORDS('READER', READERS), WORDS('LOOP', LOOPS), WORDS('INTERP', INTERP), WORDS('PREFIX', PREFIXES), WORDS('GREP', GREPS),
  `STORE_TAIL = "${STORE_TAILS}"`,
].join('\n') + String.raw`
}
{
  HOME = strip(ENVIRON["HOME"]); CWD = strip(jstr($0, "cwd"))
  tool = jstr($0, "tool_name")
  if (tool == "Bash") judge(jstr($0, "command"))
  else if (tool == "Write" || tool == "Edit") {
    f = jstr($0, "file_path")
    if (f !~ /[.](md|markdown|txt|json|jsonl|csv|tsv|html?|ya?ml|toml|xml|log|svg)$/) {
      # A file that names no store is never scanned (every rule for a written file needs one).
      txt = tool == "Write" ? jstr($0, "content") : jstr($0, "new_string")
      if (txt ~ ALLRE) judge(txt)
      if (FOUND != "" && ingit(f)) FOUND = ""
      if (FOUND != "") FOUND = FOUND " (in the script " f ")"
    }
  }
  else if (tool == "Read") { p = jstr($0, "file_path"); if (refkind(p) == "whole") hit("Read of", p) }
  else if (tool == "Grep") { p = jstr($0, "path"); if (rank(refkind(p)) == 2 || ancestor(p) == 2) hit("Grep over", p) }
  if (FOUND == "") exit 0
  if (length(FOUNDP) > 160) FOUNDP = substr(FOUNDP, 1, 160) "..."
  printf "%s", jesc("Walnut refused this: " FOUND " " FOUNDP " reads many of the user's conversation records at once. " \
    "Claude Code's transcripts (~/.claude/projects), Codex's sessions and Walnut's session, stream and thread stores hold the user's private conversations, so an agent never reads them in bulk and never copies them into a file. " \
    "For a test, probe or comparison, make the data up: write a few fake sessions of your own into a temp directory and point the code at it. " \
    "To look at one session, read that one file by its full path (memory notes under ~/.claude/projects/*/memory stay open), or ask Walnut (task_history, search). " \
    "To search your own config, name its folder (~/.claude/skills) or add --exclude-dir=projects. " \
    "If the user asked in their own words for this, tell them this guard stopped it.")
}
`
