/**
 * The awk program of the transcript read guard (transcript-read-guard-hook.ts explains the rule).
 * It reads the hook's JSON stdin, judges the one tool call, and prints the refusal text, or
 * nothing to allow it.
 *
 * How it reads text (a shell command, or a script a Write or Edit puts on disk): line by line,
 * each line cut into segments at `| ( ) { }`, a backtick and `$(`, and into statements at `;`,
 * `&`, `&&`, `||` and the line's end (quotes respected within a line; `#` at a word's start ends
 * the line), and each segment into words, quotes removed. Variables the text sets (`D=...`,
 * `F=(...)`, `F=$(...)`, `mapfile F < <(...)`) are put back where they are used. A word names a
 * store when a CONVERSATION_STORES pattern matches it; what follows the match says how much: one
 * file (`.../abc.jsonl`, allowed) or a folder, a glob or a whole-store file (bulk). The pattern
 * word of grep, rg, ag and ack is text to search for, never a path.
 *
 * Bulk, refused:
 *   - a reading command (cat, grep, jq, python, tar, cp, ssh, docker, walnut, ...) over a bulk word
 *     in its segment; `find` with -exec over one;
 *   - in a statement that names a bulk word: a reading command fed its arguments by `$(...)` or a
 *     backtick, or a non-filter reading command fed by a pipe (`ls X/* | python3 x.py`; head, sort,
 *     grep, wc and the like on names stay allowed);
 *   - any loop (for, while, until, xargs, parallel) or directory walk in code (glob(, os.walk,
 *     readdirSync, rglob, ...) anywhere in a text that names one;
 *   - inside a store (the session's folder or a `cd`): a reading command with a glob or a
 *     recursive flag, an interpreter or a loop;
 *   - inside a folder above one (the session's folder or a `cd`: ~, ~/.claude, ~/.open-walnut): a
 *     reading command on a store's own name (`projects/*`), or a recursive one over `.`;
 *   - a recursive read (grep -r, rg, tar, rsync, cp -r, find -exec) over a folder that holds a store
 *     (~, ~/.claude, ~/.open-walnut, /tmp, /tmp/open-walnut, /); rg and ag over a home only with
 *     --hidden or -u (they skip ~/.claude by themselves); an exclude naming the store lets it by;
 *   - more than 3 transcripts named one by one in one command;
 *   - Read of a whole-store file; Grep over a store folder, a glob or a whole-store file, or over a
 *     folder above one (its own folder when no path is given) unless a glob or type narrows it.
 * Allowed: one named file, a glob over one session's own subagents, listing names (ls, find without
 * -exec, du, stat, wc), moving files without opening one, in a loop too (onlymoves),
 * agent memory notes under ~/.claude/projects/<p>/memory, a Write or Edit of a
 * file git already tracks (source code and its tests name these paths) or of a document.
 *
 * POSIX awk only (mawk, BSD awk, busybox): no gensub, no intervals. gawk compiles a dynamic regex
 * again whenever the one at a call site changes, so one combined regex screens every word first.
 */
import { JSON_AWK } from './tmp-path-awk.js'
import { CONVERSATION_STORES, SET_SERVER_DIR, STORE_TAILS } from './conversation-stores.js'

const STORES_AWK = CONVERSATION_STORES.map((s, i) => {
  const k = i + 1
  return `STRE[${k}] = "${s.re}"; STWHOLE[${k}] = ${s.whole ? 1 : 0}; STPFX[${k}] = ${s.namePrefix ? 1 : 0}; STCP[${k}] = ${s.claudeProjects ? 1 : 0}; STHOME[${k}] = ${s.underHome ? 1 : 0}; STJOIN[${k}] = ${s.joined ? 1 : 0}`
}).join('\n') + `\nSTN = ${CONVERSATION_STORES.length}\nALLRE = "${CONVERSATION_STORES.map((s) => s.re).join('|')}"`

/** The longest text judged (its JSON form); a longer one passes. The hook command caps its stdin the same. */
export const JUDGED_MAX_CHARS = 400_000

const WORDS = (name: string, list: string): string => `n = split("${list}", L, " "); for (i = 1; i <= n; i++) ${name}[L[i]] = 1`

/** Commands that read the files they are given (or run code that may). */
const READERS = 'cat tac nl head tail less more bat grep egrep fgrep zgrep rgrep rg ripgrep ag ack jq yq gron awk gawk mawk nawk sed perl ruby php lua python pypy node bun bunx deno tsx ts-node npx uv uvx sh bash zsh dash ksh fish source . sort uniq cut tr paste join comm diff cmp sdiff fold strings xxd od hexdump base64 iconv tar zip 7z gzip gunzip zcat zless bzip2 bzcat xz xzcat zstd cp ln rsync scp sftp ssh rclone curl wget dd sqlite3 duckdb split csplit vim vi nvim nano emacs code open docker podman kubectl walnut'
/** Readers that, fed names on a pipe, only filter or count the names. */
const NAME_FILTERS = 'head tail sort uniq cut grep egrep fgrep rg ripgrep ag ack wc nl tr less more column awk gawk mawk nawk sed tee fzf cat'
/**
 * The commands of a text that only moves files (onlymoves), each with the options it may have: they take
 * names and never print what is in a file. The pipe filters among them do, so they get names by a pipe only.
 */
const MOVE_COMMANDS: Record<string, string> = {
  mv: '-([nvift]+|-)', ls: '-([A-Za-z0-9]+|-time-style=[a-z-]+)', stat: '-[cfLtx]', wc: '-[lc]', mkdir: '-(p|m|v|pm)', rmdir: '-p',
  find: '-(i?name|i?path|newer(mt)?|[mca](min|time)|size|type|empty|(max|min)depth|print0?|not|o|a)',
  echo: '-n', printf: '--', '[': '-', fuser: '-[sv]', date: '-u', set: '-[eu]*o?', basename: '--', cd: '--', for: '--',
  true: '--', false: '--', ':': '--', exit: '--', break: '--', continue: '--', done: '--', fi: '--', '}': '--',
  head: '-([0-9]+|[nc][0-9]*)', tail: '-([0-9]+|[nc][0-9]*)', sort: '-[nru]+', uniq: '-[cd]', cut: '-([cf][0-9,-]+|d.)', grep: '-[viEFqc]+',
}
const PIPE_FILTERS = 'head tail sort uniq cut grep'
const LOOPS = 'for while until xargs parallel foreach'
const INTERP = 'python pypy node bun bunx deno tsx ts-node npx uv uvx perl ruby php lua sh bash zsh dash ksh fish source .'
const PREFIXES = 'sudo doas env nice nohup time command exec builtin then do else elif if ! stdbuf ionice caffeinate unbuffer chronic timeout walnut-dev run'
const GREPS = 'grep egrep fgrep zgrep rgrep rg ripgrep ag ack'

/**
 * The program as it rides the hook: whole-line comments and indentation left out. It rides every
 * session's settings, packed, inside the room an older Walnut server gives them (hook-files.ts).
 */
function minifyAwk(src: string): string {
  return src.split('\n').map((l) => l.replace(/^[ \t]+/, '')).filter((l) => l !== '' && !l.startsWith('#')).join('\n') + '\n'
}

export const TRANSCRIPT_GUARD_AWK = minifyAwk(JSON_AWK + String.raw`
function strip(p) { while (length(p) > 1 && substr(p, length(p)) == "/") p = substr(p, 1, length(p) - 1); return p }
function rank(k) { return (k == "whole" || k == "glob" || k == "dir") ? 2 : (k == "file" ? 1 : 0) }
# The worst a word names: "" (nothing), "skip" (memory notes), "file", or bulk ("dir", "glob", "whole").
function refkind(w,   k, rest, s, pre, f, suf, full, kind, best, t, last, c0, lp) {
  if (w !~ ALLRE) return ""
  best = ""
  for (k = 1; k <= STN; k++) {
    rest = w; pre = ""
    while (rest != "" && match(rest, STRE[k])) {
      s = RSTART; f = substr(rest, s, RLENGTH); suf = substr(rest, s + RLENGTH)
      pre = pre substr(rest, 1, s - 1); c0 = substr(pre, length(pre), 1); lp = pre
      rest = suf; pre = pre f
      if (substr(f, 1, 1) !~ /[$'"]/ && c0 !~ /[\/:'"]/ && !(RELHOME && (c0 == "" || c0 ~ /[ \t=(]/))) continue
      # The raw-line pass only adds what the word pass cannot see: a path in code, after a quote.
      if (RAWPASS && ((substr(f, 1, 1) !~ /['"]/ && c0 !~ /['"]/) || !(STHOME[k] || STJOIN[k]))) continue
      # An engine's store counts under a home only: a fake one in a temp folder is the made-up data asked for.
      # In code, a path built on a base ('.claude/projects' after join(tmp, ...)) counts only on a home.
      if ((STJOIN[k] || (STHOME[k] && c0 ~ /['"]/)) && !homebase(lp)) continue
      if (STHOME[k] && c0 == "/" && !athome(lp) && lp !~ /['"][ \t]*\/$/ && lp !~ /(^|[ \t'"=(:,])(~|[$][{]?HOME[}]?|\/root|\/(home|Users|local\/home)\/[^\/ ]+)\/([.]local\/share\/)?[^\/ ]*$/) continue
      if (match(suf, /[ \t'",)+;:|&<>]/)) suf = substr(suf, 1, RSTART - 1)
      if (!STPFX[k] && suf != "" && substr(suf, 1, 1) != "/") continue
      full = f suf; t = strip(full); last = t; sub(/.*\//, "", last)
      if (STCP[k] && full ~ /\/memory(\/|$)/ && full !~ /[.][.]/) kind = "skip"
      else if (STWHOLE[k]) kind = "whole"
      # A glob over one session's own subagents is that one session.
      else if (full ~ /\/[^\/*?]+\/subagents\/[^\/]*$/ && last ~ /[*?]/ && substr(full, 1, length(full) - length(last)) !~ /[*?[{]/) kind = "file"
      else if (full ~ /[*?[{]/) kind = "glob"
      else if (full ~ /\/[.][.](\/|$)/) kind = "dir"
      else if (last ~ /[.](sqlite3?|db)(-wal|-shm|-journal)?$/) kind = "whole"
      else if (strip(suf) != "" && last ~ /^[$]/) kind = "file"
      else if (strip(suf) != "" && last ~ /[.](jsonl|json|ndjson|txt|md|log|html|meta|win)$/) kind = "file"
      else kind = "dir"
      if (COUNTNAMED && kind == "file" && last ~ /[.]jsonl$/ && !(full in NAMED)) { NAMED[full] = 1; NNAMED++; if (FIRSTNAMED == "") FIRSTNAMED = full }
      if (rank(kind) > rank(best) || best == "") best = kind
      if (rank(kind) == 2 && FIRSTBULK == "") FIRSTBULK = w
    }
  }
  return best
}
# The text before a match ends with this machine's real home, ~user/ or a ../ path (where it leads is unknown).
function athome(lp,   h) {
  if (lp ~ /(^|[ \t'"=(:,])~[A-Za-z0-9_.-]*\/([.]local\/share\/)?$/ || lp ~ /(^|[ \t'"=(:,\/])[.][.]\/$/) return 1
  if (HOME == "" || HOME == "/") return 0
  for (h = HOME "/"; h != ""; h = (h == HOME "/" ? HOME "/.local/share/" : "")) if (length(lp) >= length(h) && substr(lp, length(lp) - length(h) + 1) == h) return 1
  return 0
}
# The text before a quoted path part ends with a home as its base: join(home, ..., Path.home() / ..., HOME + ...
function homebase(lp) {
  sub(/['"]$/, "", lp)
  return lp ~ /(home[(][)]|homedir[(][)]|HOME[]'"})]*|expanduser[(][^)]*[)]|['"]~['"]?|[Hh]ome)[ \t]*[,\/+][ \t]*['"]?$/
}
function expand_home(t) { if (t == "~") t = HOME; else if (substr(t, 1, 2) == "~/") t = HOME substr(t, 2); gsub(/[$][{]HOME[}]|[$]HOME/, HOME, t); return t }
# 2: a folder above a store that is not a home (/, /tmp, ~/.claude, /tmp/open-walnut); 1: a home; 0: neither.
function ancestor(w,   t) {
  t = strip(expand_home(w)); if (t == "") return 0
  if (t ~ /^[$][{]?(OPEN_WALNUT_HOME|CLAUDE_CONFIG_DIR)[}]?$/) return 2
  if (t == "/" || t == "/tmp" || t == "/private/tmp" || t ~ /^\/(home|Users|local\/home)$/) return 2
  # A Walnut home (~/.open-walnut, a host server's data dir) and its folders that hold stores; a
  # host server's root, its sets and run dirs. The rest of the host root (app, logs, incoming) is not.
  if (t ~ /\/[.](claude|codex|open-walnut|open-walnut-host|gemini|pi)$/ || t ~ /\/[.]open-walnut-host\/(walnuts(\/[^\/]+(\/(data|run|${SET_SERVER_DIR}))?)?|data|run)$/ || t ~ /\/[.]open-walnut(-host(\/walnuts\/[^\/]+)?\/data)?\/(org|cache|tmp|memory|local)$/ || t ~ /^(\/private)?\/tmp\/open-walnut[^\/]*$/ || t ~ /\/[.](cache|local|local\/share)(\/open-walnut)?$/) return 2
  if (t == HOME || t ~ /^\/(home|Users|local\/home)\/[^\/]+$/) return 1
  return 0
}
# Text with every variable this text set put back (one pass, so a value naming itself ends).
function repl(s, from, to,   i, out) {
  out = ""
  while ((i = index(s, from)) > 0) { out = out substr(s, 1, i - 1) to; s = substr(s, i + length(from)) }
  return out s
}
function xv(w,   nm, v) {
  if (index(w, "$") == 0) return w
  for (nm in VAR) {
    if (index(w, nm) == 0) continue
    v = VAR[nm]
    w = repl(w, "$" "{" nm "[@]}", v); w = repl(w, "$" "{" nm "[*]}", v); w = repl(w, "$" "{" nm "}", v)
    if (match(w, "[$]" nm "([^A-Za-z0-9_]|$)")) w = repl(w, "$" nm, v)
  }
  return w
}
function endword() { if (have) W[++nw] = cur; cur = ""; have = 0 }
function endseg(how,   j) {
  endword()
  if (nw > 0) { NS++; SN[NS] = nw; ST[NS] = NST; PIPED[NS] = NEXTPIPED; FEDARGS[NS] = (how == "sub"); for (j = 1; j <= nw; j++) SW[NS, j] = W[j]; NEXTPIPED = 0 }
  nw = 0
  if (how == "pipe") NEXTPIPED = 1
  if (how == "stmt") { NST++; NEXTPIPED = 0 }
}
# Line by line: one long text scanned as a whole is quadratic on some awks (substr walks it).
function split_text(txt,   nl, li, line, n, i, c, q, d, cont, bt, btdq, subdq, pd, hd, t) {
  hd = ""; NS = 0; nw = 0; cur = ""; have = 0; NST = 1; NEXTPIPED = 0; bt = 0; nl = split(txt, TL, "\n")
  for (li = 1; li <= nl; li++) {
    line = TL[li]
    # The body of a heredoc that is only text (a commit message, a document): data, never commands.
    if (hd != "") { t = line; sub(/^\t+/, "", t); if (t == hd) hd = ""; continue }
    n = length(line); q = ""; cont = 0; btdq = 0; subdq = 0
    for (i = 1; i <= n; i++) {
      c = substr(line, i, 1)
      if (q == "'") { if (c == "'") q = ""; else cur = cur c; continue }
      if (c == "$" && substr(line, i + 1, 1) == "{") {
        d = index(substr(line, i), "}"); if (d == 0) d = n - i + 1
        cur = cur substr(line, i, d); have = 1; i += d - 1; continue
      }
      # A substitution runs its text as a command, inside double quotes too ("$(cat x)").
      if (c == BT) { bt = !bt; if (bt && q == "\"") { q = ""; btdq = 1 } else if (!bt && btdq) { q = "\""; btdq = 0 }; endseg(bt ? "sub" : ""); continue }
      if (c == "$" && substr(line, i + 1, 1) == "(") { if (q == "\"") { q = ""; subdq = 1; pd = 0 }; endseg("sub"); i++; continue }
      if (subdq && q == "" && c == "(") pd++
      if (subdq && q == "" && c == ")") { if (pd-- == 0) { endseg(""); q = "\""; subdq = 0; continue } }
      if (c == "\\" && i == n) { cont = 1; continue }
      if (q == "\"") {
        if (c == "\\") { i++; cur = cur substr(line, i, 1); continue }
        if (c == "\"") q = ""; else cur = cur c
        continue
      }
      if (c == "'" || c == "\"") { q = c; have = 1; continue }
      if (c == "\\") { i++; cur = cur substr(line, i, 1); have = 1; continue }
      if (c == "#" && !have) break
      # An array: F=(a b c) is one word.
      if (c == "(" && have && substr(cur, length(cur)) == "=") { d = index(substr(line, i), ")"); if (d == 0) d = n - i + 1; cur = cur substr(line, i, d); i += d - 1; continue }
      # A quoted delimiter (<<'EOF') keeps the body as text: skipped when it only feeds git or a
      # document. An unquoted one runs its $(...) and backticks, so its body is judged like any line.
      if (c == "<" && substr(line, i, 2) == "<<" && substr(line, i, 3) != "<<<") {
        t = substr(line, i + 2); sub(/^-/, "", t); sub(/^[ \t]+/, "", t)
        if (t ~ /^['"]/ && (cname(W[1]) == "git" || cname(W[1]) == "gh" || ((cname(W[1]) == "cat" || cname(W[1]) == "tee") && substr(line, i) ~ /^[^|;&]*[ \t>][^ \t|;&]+[.](md|markdown|txt|json|html?)([ \t;&|]|$)/ || substr(line, 1, i - 1) ~ /[ \t>][^ \t|;&]+[.](md|markdown|txt|json|html?)[ \t]*$/))) {
          sub(/[ \t;&|<>()].*$/, "", t); gsub(/['"\\]/, "", t)
          if (t != "") hd = t
        }
      }
      if (c == " " || c == "\t" || c == "<" || c == ">") { endword(); continue }
      if (c == "&" && (substr(line, i - 1, 1) == ">" || substr(line, i - 1, 1) == "<" || substr(line, i + 1, 1) == ">")) continue
      if (c == "|" && substr(line, i + 1, 1) != "|") { endseg("pipe"); continue }
      if (c == "|" || c == "&") { if (substr(line, i + 1, 1) == c) i++; endseg("stmt"); continue }
      if (c == ";") { endseg("stmt"); continue }
      if (index("(){}", c)) { endseg(""); continue }
      cur = cur c; have = 1
    }
    # A backslash at the end of a line continues the command on the next one.
    if (cont) endword(); else endseg("stmt")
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
    if (j > 1 && (w ~ /^-/ || w ~ /^[0-9.]+[smhd]?$/)) continue
    return j
  }
  return 0
}
# Marks PAT[j] for the words of a command that are text, never paths: the patterns of grep-likes
# (-e values, or the first positional), the script of sed and awk, the filter of jq.
function patmark(s, ci, c,   j, w, given) {
  delete PAT
  if (!(c in PATCMD)) return
  for (j = ci + 1; j <= SN[s]; j++) {
    w = SW[s, j]
    if (w == "-e" || w == "--regexp" || w == "-f" || w == "--file" || w == "--expression") { PAT[j + 1] = 1; given = 1; j++; continue }
    if (w ~ /^(-e|--regexp=|--expression=)./) { given = 1; continue }
    if (w == "--") { if (!given) PAT[j + 1] = 1; return }
    if (w ~ /^-[ABCmdDgtTMj]$/ || w ~ /^--(type|glob|iglob|max-count|context|after-context|before-context|arg|argjson)$/) { j++; continue }
    if (w ~ /^-/) continue
    if (!given) PAT[j] = 1
    return
  }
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
# Only a ~/.claude search can leave its transcripts out (--exclude-dir=projects, -g '!projects'), or
# name only other files (--include='*.md'); a Walnut home holds too many stores to exclude one by one.
function excluded(s, ci, w) {
  # A Walnut memory folder holds one store, sessions/: left out, the rest (MEMORY.md, notes) is open.
  if (w ~ /\/memory\/?$/) return opt(s, ci, "(exclude|ignore|^!).*sessions")
  if (w !~ /[.]claude\/?$/) return 0
  if (opt(s, ci, "(exclude|ignore|^!).*projects")) return 1
  return opt(s, ci, "^--include=") && !opt(s, ci, "^--include=.*(jsonl|json[*]|[*]$)")
}
# rg, ag and ack skip hidden folders (~/.claude, ~/.cache) unless told: over a home they read no store.
function rgsafe(s, ci, c, a) { return a == 1 && (c == "rg" || c == "ripgrep" || c == "ag" || c == "ack") && !opt(s, ci, "^(--hidden|-[A-Za-z]*u|--unrestricted|-[.])$") }
# The first path argument of a recursive read that is a folder above a store, or "".
function ancarg(s, ci, c, pat,   j, w, a) {
  for (j = ci + 1; j <= SN[s]; j++) {
    if (j in PAT) continue
    w = SW[s, j]; if (w ~ /^-/) continue
    a = ancestor(w)
    if (excluded(s, ci, w)) continue
    if (a == 2 || (a == 1 && !rgsafe(s, ci, c, a))) return w
  }
  return ""
}
# A recursive read of the working directory: a path argument ".", "*", or an rg-like one with no path.
function onhere(s, ci, c, pat,   j, w, np) {
  np = 0
  for (j = ci + 1; j <= SN[s]; j++) {
    if (j in PAT) continue
    w = SW[s, j]; if (w ~ /^-/) continue
    np++; if (w ~ "^[./*]+$") return 1
  }
  return np == 0 && (c == "rg" || c == "ripgrep" || c == "ag" || c == "ack")
}
# A word naming a store from inside its parent, more than one file of it (a glob or a folder).
function tailbulk(s, ci,   j, w) {
  for (j = ci + 1; j <= SN[s]; j++) { w = SW[s, j]; if (w ~ STORE_TAIL && (w ~ /[*?[{]/ || w !~ /[.][A-Za-z0-9]+$/)) return 1 }
  return 0
}
function hit(what, p) { if (FOUND == "") { FOUND = what; FOUNDP = p } }
function setcwd(d,   rel) {
  rel = d != "" && d !~ /^[\/~$]/
  if (rel && inside) return
  if (rel && inanc == 2 && d ~ STORE_TAIL) { inside = 1; inanc = 0; RELHOME = 0; return }
  inside = rank(refkind(d)) == 2; inanc = inside ? 0 : ancestor(d); RELHOME = inanc == 1
}
# ── A text that only moves files ── its own small grammar, not the splitter above: whole lines of
# plain words, "..." with $name in it, '...', ; && || | > and $(...) as a whole assigned value. A
# command counts only when it is written out and every option of it is known; the first thing outside
# the grammar, and the text is judged as ever. A name is at most three letters, so none is special to a shell.
function short(n) { return n ~ /^[A-Za-z][A-Za-z0-9]?[A-Za-z0-9]?$/ && n !~ /^(PS[0-9]|IFS|ENV|PWD|UID|GID)$/ }
function onlymoves(txt,   i, n) {
  MV = MP = 0; split("", MSUB)
  # Each step cuts its token off the line, so a long text is not read this way (a hook out of time allows).
  if (length(txt) > 4000 || txt !~ /mv[ \t]/ || index(txt, BT) || index(txt, "\\")) return 0
  n = split(txt, ML, "\n")
  for (i = 1; i <= n; i++) if (ML[i] !~ /^[ \t]*(#[^;&|<>$(]*)?$/ && !mline(ML[i])) return 0
  return MV
}
function mline(t,   sub1, set1, out, w, m) {
  MN = MIN = sub1 = set1 = out = 0
  while (t != "") {
    if (match(t, /^[ \t]+/)) { t = substr(t, RLENGTH + 1); continue }
    if (match(t, /^(;|&&|[|][|]?)/)) {
      w = substr(t, 1, RLENGTH); t = substr(t, RLENGTH + 1)
      if (out || (!MN && !set1) || (MN && !mcmd()) || (set1 && w == "|")) return 0
      MP = (w == "|"); MN = MIN = set1 = 0; continue
    }
    if (substr(t, 1, 1) == ")") {
      t = substr(t, 2); if (!sub1 || out || !MN || !mcmd() || t !~ /^([; \t]|$)/) return 0
      MN = MIN = MP = sub1 = 0; set1 = 1; continue
    }
    if (set1) return 0
    if (match(t, /^(2>\/dev\/null|2>&1|>&2)/)) { t = substr(t, RLENGTH + 1); if (t !~ /^([; \t|)]|$)/) return 0; continue }
    if (match(t, /^>>?[ \t]*/)) { if (out) return 0; out = 1; t = substr(t, RLENGTH + 1); continue }
    if (match(t, /^<[ \t]*/)) { if (out || MIN) return 0; MIN = 1; t = substr(t, RLENGTH + 1); if (t ~ /^[<>&(]/) return 0; continue }
    if (!MN && !sub1 && match(t, /^[A-Za-z0-9]+=[$][(]/)) { w = substr(t, 1, RLENGTH - 3); if (!short(w)) return 0; MSUB[w] = 1; sub1 = 1; MP = 0; t = substr(t, RLENGTH + 1); continue }
    if (!MN && !sub1 && match(t, /^[A-Za-z0-9]+=[(][A-Za-z0-9_.\/ -]*[)]/)) {
      w = m = substr(t, 1, RLENGTH); sub(/=.*/, "", w); t = substr(t, RLENGTH + 1)
      if (!short(w) || m ~ /[( ]-/ || t !~ /^([; \t]|$)/) return 0
      set1 = 1; continue
    }
    if (match(t, /^([{}!]|\[|\])/) || match(t, /^[$][{][(]@[)][A-Za-z]+\/#\/[$][A-Za-z]+\/[}]/) || match(t, /^("([^"$[]|[$][A-Za-z][A-Za-z0-9_]*)*"|'[^'$]*'|[A-Za-z0-9_.\/:,%+=@*?~-]|[$][A-Za-z][A-Za-z0-9_]*)+/)) {
      w = substr(t, 1, RLENGTH); t = substr(t, RLENGTH + 1)
      if (t !~ /^([; \t|<>)]|&&|$)/) return 0
      if (out) { out = 0; continue }
      MW[++MN] = w; continue
    }
    return 0
  }
  if (sub1 || out || (MN && !mcmd())) return 0
  if (MN || set1) MP = 0
  return 1
}
function mcmd(   k, c, j, w, u, np, nm, r, seen) {
  for (k = 1; k <= MN && MW[k] ~ /^(if|then|elif|else|do|!|[{])$/; k++);
  if (k > MN) return !MIN
  c = MW[k]
  if (c ~ /^[A-Za-z0-9]+=/) { nm = c; sub(/=.*/, "", nm); return k == MN && !MIN && short(nm) && c ~ /^[A-Za-z0-9]+="?[A-Za-z0-9_.\/~$][A-Za-z0-9_.\/~$-]*"?$/ && plainvars(c) }
  if (c == "xargs") { for (k++; k <= MN && MW[k] ~ /^-[0r]+$/; k++); c = MW[k]; if (k > MN || c != "mv") return 0 }
  if (!(c in MOPT) || (MIN && c != "wc")) return 0
  if (c in PIPEFILTER && !MP) return 0
  if (c == "[" && MW[MN--] != "]") return 0
  if (c == "for" && (MN < k + 3 || !short(MW[k + 1]) || MW[k + 2] != "in")) return 0
  if (c == "mv") MV = 1
  np = seen = 0
  for (j = c == "for" ? k + 3 : k + 1; j <= MN; j++) {
    w = u = MW[j]; gsub(/["']/, "", u)
    if (c == "[") { if (w == "]" || (u ~ /^-/ && u !~ /^-[a-zA-Z][a-z]?$/)) return 0; continue }
    if (c != "echo" && c != "printf" && !plainvars(w)) return 0
    if (c == "for" && (u ~ /^-/ || u ~ /[ \t]/ || held(u))) return 0
    if (u ~ /^-/) {
      if (u !~ ("^(" MOPT[c] ")$")) return 0
      if (c == "find") { seen = 1; if (u !~ /^-(empty|print0?|not|o|a)$/) { if (++j > MN || !plainvars(MW[j])) return 0 } }
      else if ((c == "head" || c == "tail") && u ~ /^-[nc]$/) { if (MW[++j] !~ /^[0-9]+$/) return 0 }
      continue
    }
    if (c == "find" && seen && w != "!") return 0
    if (c == "grep") { if (np++ || w !~ /^('[^']*'|"[^"$]*"|[A-Za-z0-9_.-]+)$/) return 0; continue }
    if (c in PIPEFILTER) return 0
    if (c == "date" && u !~ /^[+]/ || c == "set" && u != "pipefail" || c ~ /^(true|false|:|done|fi|[}])$/ || c ~ /^(exit|break|continue)$/ && u !~ /^[0-9]+$/) return 0
  }
  return 1
}
function held(w,   n) { for (n in MSUB) if (index(w, "$" n)) return 1; return 0 }
# $name stands alone, or before a / or a dot: never glued to text that could turn it into an option.
# One that holds the output of a command is one word only inside double quotes.
function plainvars(w,   q, n) {
  if (substr(w, 1, 2) == "$" "{") return 1
  q = w ~ /^"[^"]*"$/; gsub(/["']/, "", w)
  while (match(w, /[$][A-Za-z][A-Za-z0-9_]*/)) {
    n = substr(w, RSTART + 1, RLENGTH - 1); w = substr(w, RSTART + RLENGTH)
    if ((n in MSUB) && !q || w !~ /^([\/.]|$)/) return 0
  }
  return 1
}
function judge(txt, cwd,   s, j, w, name, val, ci, c, pat, nb, bw, k, loops, total, rec, a, n, t, ci2, c2) {
  if (COMMAND && onlymoves(txt)) return
  split_text(txt); setcwd(cwd)
  # Variables: plain and array assignments, F=$(...), and mapfile/readarray fed in a statement that names a bulk path.
  for (s = 1; s <= NS; s++) {
    ci = cmdidx(s)
    if (ci && (cname(SW[s, ci]) == "mapfile" || cname(SW[s, ci]) == "readarray")) {
      name = SW[s, SN[s]]; FIRSTBULK = ""
      for (t = 1; t <= NS; t++) if (ST[t] == ST[s]) for (j = 1; j <= SN[t]; j++) if (rank(refkind(SW[t, j])) == 2 && !(name in VAR)) VAR[name] = FIRSTBULK
      continue
    }
    for (j = 1; j <= SN[s]; j++) {
      w = SW[s, j]
      if (j == 1 && w ~ /^(export|local|declare|readonly|typeset)$/) continue
      if (w !~ /^[A-Za-z_][A-Za-z_0-9]*=/) break
      name = w; sub(/=.*/, "", name); val = substr(w, length(name) + 2)
      if (val == "" && FEDARGS[s] && j == SN[s]) { FIRSTBULK = ""; for (t = s + 1; t <= NS && ST[t] == ST[s]; t++) for (k = 1; k <= SN[t]; k++) if (rank(refkind(SW[t, k])) == 2) val = FIRSTBULK }
      sub(/^[(]/, "", val); sub(/[)]$/, "", val)
      if (val != "") VAR[name] = val
    }
  }
  for (s = 1; s <= NS; s++) for (j = 1; j <= SN[s]; j++) SW[s, j] = xv(SW[s, j])
  FIRSTBULK = ""; total = 0; loops = 0
  for (s = 1; s <= NS && FOUND == ""; s++) {
    ci = cmdidx(s); if (!ci) continue
    c = cname(SW[s, ci])
    if (c in LOOP) loops = 1
    # xargs grep ...: the command xargs runs reads its words.
    ci2 = ci; c2 = c; if (c in LOOP) for (j = ci + 1; j <= SN[s]; j++) if (SW[s, j] !~ /^-/ && SW[s, j] !~ /^[0-9]+$/) { ci2 = j; c2 = cname(SW[s, j]); break }
    patmark(s, ci2, c2); pat = 0; nb = 0; bw = ""
    COUNTNAMED = (c in READER) || (c2 in READER)
    for (j = ci; j <= SN[s]; j++) {
      if (j in PAT) continue
      if (rank(refkind(SW[s, j])) == 2) { nb++; if (bw == "") bw = SW[s, j] }
    }
    COUNTNAMED = 0; total += nb; rec = recursive(s, ci, c)
    if (nb) { SB[ST[s]]++; if (SBW[ST[s]] == "") SBW[ST[s]] = bw }
    if ((FEDARGS[s] && (c in READER)) || (PIPED[s] && (c in READER) && !(c in NAMEFILTER))) if (SF[ST[s]] == "") SF[ST[s]] = c
    if (c == "cd" || c == "pushd") { setcwd(SW[s, ci + 1]); continue }
    if (nb && (c in READER)) { hit(c " on", bw); break }
    if (nb && c == "find" && rec) { hit("find -exec on", bw); break }
    if (inside && ((c in READER) || (c in LOOP) || rec) && (rec || (c in LOOP) || (c in INTERP) || opt(s, ci, "[*?]"))) { hit(c " inside", "a store folder"); break }
    # A store's own name counts inside ~/.claude or ~/.open-walnut, never in a home (~/projects is the user's own folder).
    if (inanc && ((c in READER) || rec) && ((inanc == 2 && tailbulk(s, ci)) || (rec && onhere(s, ci, c, pat) && !rgsafe(s, ci, c, inanc)))) { hit(c " inside", "a folder above a store"); break }
    if (rec && (a = ancarg(s, ci, c, pat)) != "") { hit(c " over", a); break }
  }
  for (k = 1; k <= NST && FOUND == ""; k++) if (SB[k] && SF[k] != "") hit(SF[k] " fed the files of", SBW[k])
  # Quotes are gone from words: a path built in code ('.claude', 'projects') shows only in the raw lines.
  if (FOUND == "" && total == 0) { RAWPASS = 1; n = split(txt, LN, "\n"); for (j = 1; j <= n && !total; j++) if (LN[j] !~ /^[ \t]*#/ && rank(refkind(LN[j])) == 2) total = 1; RAWPASS = 0 }
  if (FOUND == "" && total > 0 && loops) hit("a loop over", FIRSTBULK)
  if (FOUND == "" && total > 0 && (txt ~ /(^|[^A-Za-z0-9_])(i?glob|rglob|listdir|scandir|iterdir|readdir|readdirSync|opendir|opendirSync|globSync|walk|walkSync|readdirp)[ \t]*\(/ || txt ~ /Glob[ \t]*\(|Dir[.](glob|each_child|children|entries)|Dir\[/)) hit("code walking", FIRSTBULK)
}
# A file git already tracks: source code and its tests name these paths as data. A new file is judged.
function tracked(f,   d, b) {
  if (index(f, "'") || substr(f, 1, 1) != "/") return 0
  d = f; sub(/\/[^\/]*$/, "", d); b = substr(f, length(d) + 2)
  return system("cd '" d "' 2>/dev/null && git ls-files --error-unmatch -- '" b "' >/dev/null 2>&1") == 0
}
BEGIN {
  RS = "\001"; BT = "\140"; LIM = ${JUDGED_MAX_CHARS}
` + [
  STORES_AWK,
  WORDS('READER', READERS), WORDS('NAMEFILTER', NAME_FILTERS), Object.entries(MOVE_COMMANDS).map(([c, o]) => `MOPT["${c}"] = "${o}"`).join('; '), WORDS('PIPEFILTER', PIPE_FILTERS), WORDS('LOOP', LOOPS), WORDS('INTERP', INTERP), WORDS('PREFIX', PREFIXES), WORDS('GREP', GREPS), WORDS('PATCMD', GREPS + ' sed awk gawk mawk nawk jq'),
  `STORE_TAIL = "${STORE_TAILS}"`,
].join('\n') + String.raw`
}
{
  HOME = strip(ENVIRON["HOME"]); CWD = strip(jstr($0, "cwd"))
  tool = jstr($0, "tool_name")
  ti = $0; if (match(ti, /"tool_input"[ \t]*:/)) ti = substr(ti, RSTART)
  # A text an engine runs whole; a Write or an Edit may be one part of a script that reads on.
  COMMAND = tool ~ /^(Bash|Monitor|mcp__walnut__host_exec.*)$/
  if (tool == "Bash" || tool == "Monitor") { judge(jstr(ti, "command", LIM), CWD); if (NNAMED > 3) hit("naming " NNAMED " transcripts one by one, such as", FIRSTNAMED) }
  else if (tool ~ /^mcp__walnut__host_exec/) {
    # Another host: its home is not this one, and its folder is the call's own.
    HOME = "/nonexistent-home"; d = strip(jstr(ti, "cwd")); if (d == "") d = "~"
    judge(jstr(ti, "command", LIM), d)
    if (NNAMED > 3) hit("naming " NNAMED " transcripts one by one, such as", FIRSTNAMED)
    if (FOUND != "") FOUND = FOUND " (on host " jstr(ti, "host") ")"
  }
  else if (tool == "Write" || tool == "Edit") {
    f = jstr(ti, "file_path")
    if (f !~ /[.](md|markdown|txt|json|jsonl|csv|tsv|html?|ya?ml|toml|xml|log|svg)$/) {
      # A file that names no store is never scanned (every rule for a written file needs one).
      txt = tool == "Write" ? jstr(ti, "content", LIM) : jstr(ti, "new_string", LIM)
      if (txt ~ ALLRE) judge(txt, CWD)
      if (FOUND != "" && tracked(f)) FOUND = ""
      if (FOUND != "") FOUND = FOUND " (in the script " f ")"
    }
  }
  else if (tool == "apply_patch") {
    # Codex file edits (acp-transcript-guard.ts): per file, only the added lines are what it puts on
    # disk, judged as a Write is (a doc file and a file git tracks are left alone).
    PAN = split(jstr(ti, "command", LIM), PAL, "\n"); PAF = ""; PAB = ""
    for (PAK = 1; PAK <= PAN + 1 && FOUND == ""; PAK++) {
      if (PAK <= PAN && substr(PAL[PAK], 1, 1) == "+") { PAB = PAB substr(PAL[PAK], 2) "\n"; continue }
      if (PAK <= PAN && PAL[PAK] !~ /^[*][*][*] (Add File|Update File|Delete File|End Patch)/) continue
      if (PAF != "" && PAF !~ /[.](md|markdown|txt|json|jsonl|csv|tsv|html?|ya?ml|toml|xml|log|svg)$/ && PAB ~ ALLRE) {
        judge(PAB, CWD)
        if (FOUND != "" && tracked(PAF)) FOUND = ""
        if (FOUND != "") FOUND = FOUND " (in the patch of " PAF ")"
      }
      PAB = ""; PAF = ""
      if (PAK <= PAN && match(PAL[PAK], /^[*][*][*] (Add|Update) File: /)) PAF = substr(PAL[PAK], RLENGTH + 1)
    }
  }
  else if (tool ~ /^mcp__walnut__host_copy$/) { p = jstr(ti, "from"); if (rank(refkind(p)) == 2) hit("host_copy of", p) }
  else if (tool == "NotebookEdit") { txt = jstr(ti, "new_source", LIM); if (txt ~ ALLRE) judge(txt, CWD); if (FOUND != "") FOUND = FOUND " (in the notebook " jstr(ti, "notebook_path") ")" }
  else if (tool == "Read") { p = jstr(ti, "file_path"); RELHOME = ancestor(CWD) == 1; if (refkind(p) == "whole") hit("Read of", p) }
  else if (tool == "Grep") {
    p = jstr(ti, "path"); if (p == "") p = CWD; RELHOME = ancestor(CWD) == 1; g = jstr(ti, "glob"); ty = jstr(ti, "type")
    if (rank(refkind(p)) == 2) hit("Grep over", p)
    # A glob or type narrows it only when it cannot take a transcript (a .jsonl file).
    # A glob under a named folder (skills/**) keeps out of the stores unless the folder is one.
    else if (ancestor(p) && ((g == "" && ty == "") || ty ~ /json/ || (g ~ /jsonl|js[*]|j[*]|[.][*]|[*]$/ && !(g ~ /^[^*?\/{[][^\/]*\// && g !~ STORE_TAIL)))) hit("Grep over", p)
  }
  if (FOUND == "") exit 0
  if (length(FOUNDP) > 160) FOUNDP = substr(FOUNDP, 1, 160) "..."
  printf "%s", jesc("Walnut refused this: " FOUND " " FOUNDP " reads many of the user's conversation records at once. " \
    "Claude Code's and other engines' transcripts (~/.claude/projects, ~/.codex/sessions) and Walnut's session, stream, thread, search and voice stores hold the user's private conversations, so an agent never reads them in bulk and never copies them into a file. " \
    "For a test, probe or comparison, make the data up: write a few fake sessions of your own into a temp folder (a fake home such as /tmp/<slug>/home/.claude/projects is fine; a Walnut data copy such as an ephemeral server's holds real conversations) and point the code at it. " \
    "To look at one session, read that one file by its full path (memory notes under ~/.claude/projects/*/memory stay open), or ask Walnut (task_history, search). " \
    "To search your own config, name its folder (~/.claude/skills) or add --exclude-dir=projects (--exclude-dir=sessions over a Walnut memory folder). " \
    "If the user asked in their own words for this, tell them this guard stopped it.")
}
`)
