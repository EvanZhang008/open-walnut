/**
 * The PreToolUse hook (Bash, Monitor) that refuses a command sending the user's Walnut data to another
 * machine, or saving an answer of Walnut to a file on a machine that does not hold their data. The
 * rules, and why: user-data-export-rules.ts; this is their awk twin, function for function with the
 * TypeScript judge there. host_exec is judged by the TypeScript twin on the server (host-exec.ts),
 * which knows the machine a line runs on. This hook asks only "does this machine hold the data": the
 * Walnut service installed here leads (one that follows never holds it, whatever lies beside it), or,
 * with no service, the user's own Walnut home (`~/.open-walnut`, never a home a variable names: an
 * inherited OPEN_WALNUT_HOME must not turn the rule off) holds `sessions.sqlite` or `config.yaml`.
 *
 * POSIX sh + awk like the other guards (shell-dollar-guard-hook.ts): a remote host may have no node.
 * The cheap `case` lets through a call that names no copy tool, no Walnut home and no walnut or web
 * client. A deny decision on stdout is the refusal; it holds in every permission mode. It fails open,
 * like every guard: no awk, or an awk that breaks, allows the call.
 */
import { SERVICE_MODE_PATHS } from './cli-export-brake.js'
import { JSON_AWK, shQuoteAwk } from './tmp-path-awk.js'
import {
  COPY_ADVICE, CURL_OUT_RE, EXPORT_ADVICE, FAR_CALL_RE, HOME_RE, NET_SENDERS, NOT_HOME_RE, REMOTE_OPERAND_RE, REMOTE_READ_RE, SHELL_C_RE,
  UNPACK_RE, VALUE_OPTIONS, WALNUT_API_RE, WALNUT_ASSIGN_RE, WALNUT_CALL_RE, WALNUT_FLAT_RE, WALNUT_LOCAL_RE, WEB_CLIENT_RE, WGET_STDOUT_RE, WRITER_PIPE_RE,
} from './user-data-export-rules.js'

/** A regex of the rules as an awk string literal: a \t or \n becomes the character (busybox reads "\\t" in a bracket as a t). */
const s = (re: string) => '"' + re.replace(/\\t/g, '\t').replace(/\\n/g, '\n').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + '"'

export const EXPORT_AWK = JSON_AWK + String.raw`
function lit(c) { return index(OPS, c) ? " " : c }
function closeparen(t, i,   depth, k, c, e) {
  depth = 1
  for (k = i; k <= length(t); k++) {
    c = substr(t, k, 1)
    if (c == "\\") { k++; continue }
    if (c == "'") { e = index(substr(t, k + 1), "'"); if (!e) return 0; k += e; continue }
    if (c == "\"") { k++; while (k <= length(t) && substr(t, k, 1) != "\"") { if (substr(t, k, 1) == "\\") k++; k++ } continue }
    if (c == "(") depth++
    else if (c == ")" && --depth == 0) return k
  }
  return 0
}
function substs(t,   out, k, e, end) {
  out = ""
  for (k = 1; k <= length(t); k++) {
    if (substr(t, k, 1) == "\\") { k++; continue }
    if (substr(t, k, 2) == "$(") {
      e = closeparen(t, k + 2); end = e ? e : length(t) + 1
      out = out " $(" skel(substr(t, k + 2, end - k - 2)) ") "; k = end; continue
    }
    if (substr(t, k, 1) == "` + '`' + String.raw`") {
      e = index(substr(t, k + 1), "` + '`' + String.raw`"); end = e ? k + e : length(t) + 1
      out = out " $(" skel(substr(t, k + 1, end - k - 1)) ") "; k = end
    }
  }
  return out
}
function skel(cmd,   out, hd, hdq, prev, n, i, c, d, j, st, e, end, rest, nl, line, t) {
  out = ""; hd = ""; hdq = 0; prev = " "; n = length(cmd)
  for (i = 1; i <= n; i++) {
    c = substr(cmd, i, 1)
    if (c == "\\" && i < n) { i++; d = substr(cmd, i, 1); out = out ((index(OPS, d) || index("\\\"'#", d)) ? "x" : d); prev = "x"; continue }
    if (c == "'") {
      for (j = i + 1; j <= n && substr(cmd, j, 1) != "'"; j++) out = out lit(substr(cmd, j, 1))
      i = j; prev = "Q"; continue
    }
    if (c == "\"") {
      for (j = i + 1; j <= n && substr(cmd, j, 1) != "\""; j++) {
        d = substr(cmd, j, 1)
        if (d == "\\" && j < n) { j++; out = out lit(substr(cmd, j, 1)); continue }
        if (substr(cmd, j, 2) == "$(" || d == "` + '`' + String.raw`") {
          if (d == "` + '`' + String.raw`") { st = j + 1; e = index(substr(cmd, st), "` + '`' + String.raw`"); e = e ? st + e - 1 : 0 }
          else { st = j + 2; e = closeparen(cmd, st) }
          end = e ? e : n + 1
          out = out " $(" skel(substr(cmd, st, end - st)) ") "
          j = end; continue
        }
        out = out lit(d)
      }
      i = j; prev = "Q"; continue
    }
    if (c == "#" && index(" \t\n;&|(", prev)) { while (i < n && substr(cmd, i + 1, 1) != "\n") i++; prev = " "; continue }
    if (substr(cmd, i, 3) == "<<<") { out = out "<<<"; i += 2; prev = "<"; continue }
    if (substr(cmd, i, 2) == "<<") {
      i += 2
      if (substr(cmd, i, 1) == "-") i++
      while (substr(cmd, i, 1) == " " || substr(cmd, i, 1) == "\t") i++
      hd = ""; hdq = 0
      while (i <= n && !index(" \t\n;&|<>()", substr(cmd, i, 1))) { d = substr(cmd, i, 1); if (d == "'" || d == "\"" || d == "\\") hdq = 1; else hd = hd d; i++ }
      i--; out = out "<<H"; prev = "H"; continue
    }
    if (c == "\n" && hd != "") {
      rest = substr(cmd, i + 1)
      while (1) {
        nl = index(rest, "\n"); line = nl ? substr(rest, 1, nl - 1) : rest
        t = line; sub(/^[ \t]+/, "", t)
        if (t == hd || !nl) { i += nl ? nl : length(rest) + 1; break }
        if (!hdq) out = out substs(line)
        i += nl; rest = substr(rest, nl + 1)
      }
      hd = ""; out = out "\n"; prev = " "; continue
    }
    out = out c; prev = c
  }
  return out
}
# The simple commands of a skeleton into C[1..n]; n returned.
function simple(sk, C,   n, cur, i, c, nx, pv) {
  n = 0; cur = ""
  for (i = 1; i <= length(sk); i++) {
    c = substr(sk, i, 1); nx = substr(sk, i + 1, 1); pv = i > 1 ? substr(sk, i - 1, 1) : ""
    if (c == ";" || c == "\n") { if (cur ~ /[^ \t]/) C[++n] = cur; cur = ""; continue }
    if ((c == "&" || c == "|") && nx == c) { if (cur ~ /[^ \t]/) C[++n] = cur; cur = ""; i++; continue }
    if (c == "&" && pv != ">" && nx != ">") { if (cur ~ /[^ \t]/) C[++n] = cur; cur = ""; continue }
    cur = cur c
  }
  if (cur ~ /[^ \t]/) C[++n] = cur
  return n
}
function notfile(w) { return index(w, "/dev/") == 1 && index(w, "/dev/shm/") != 1 }
function wordat(t, i,   w, c) {
  while (substr(t, i, 1) == " " || substr(t, i, 1) == "\t") i++
  w = ""
  while (i <= length(t)) { c = substr(t, i, 1); if (index(" \t\n;&|<>()", c)) break; w = w c; i++ }
  WEND = i
  return w
}
function writes(t,   i, j, w, r, k, p1, p2) {
  for (i = 1; i <= length(t); i++) {
    if (substr(t, i, 1) != ">" || (i > 1 && substr(t, i - 1, 1) == ">")) continue
    p1 = i > 1 ? substr(t, i - 1, 1) : ""; p2 = i > 2 ? substr(t, i - 2, 1) : " "
    if (p1 ~ /[02-9]/ && p2 !~ /[A-Za-z0-9_]/) continue
    j = i + 1
    if (substr(t, j, 1) == ">" || substr(t, j, 1) == "|") j++
    if (substr(t, j, 1) == "(") return 1
    if (substr(t, j, 1) == "&") {
      w = wordat(t, j + 1)
      if (w == "" || w ~ /^[0-9-]+$/) continue
      if (!notfile(w)) return 1
      continue
    }
    w = wordat(t, j)
    if (w != "" && !notfile(w)) return 1
  }
  if (t ~ ${s(WRITER_PIPE_RE)}) return 1
  r = t
  while (match(r, /(^|[^A-Za-z0-9_.-])tee([ \t]|$)/)) {
    k = RSTART + RLENGTH
    while (1) {
      w = wordat(r, k)
      if (w == "") break
      if (substr(w, 1, 1) != "-" && !notfile(w)) return 1
      k = WEND
    }
    r = substr(r, RSTART + RLENGTH)
  }
  return 0
}
function clientwrites(t,   seg, tool) {
  if (!match(t, /(^|[^A-Za-z0-9_.-])(curl|wget|xh|https?)([ \t]|$)/)) return 0
  seg = substr(t, RSTART); if (index(seg, "|")) seg = substr(seg, 1, index(seg, "|") - 1)
  match(seg, /(curl|wget|xh|https?)/); tool = substr(seg, RSTART, RLENGTH)
  if (tool == "curl") return seg ~ ${s(CURL_OUT_RE)}
  if (tool == "wget") return seg !~ ${s(WGET_STDOUT_RE)}
  return seg ~ /[ \t](-o|--output|-d|--download)([ \t=]|$)/
}
function base(w) { sub(/^.*\//, "", w); return w }
function nameshome(t) { gsub(${s(NOT_HOME_RE)}, "", t); return t ~ ${s(HOME_RE)} }
# The operands of a copy tool from W[from] on, into O[1..m]; m returned.
function operands(W, nw, from, O,   m, k, w) {
  m = 0
  for (k = from; k <= nw; k++) {
    w = W[k]
    if (w ~ /^[0-9]*[<>]/) break
    if (substr(w, 1, 1) == "-") { if (index(VOPTS, " " w " ")) k++; continue }
    O[++m] = w
  }
  return m
}
function copysends(W, nw,   t, b, m, O, k, w, v, remote, j, rest) {
  for (t = 1; t <= nw; t++) {
    b = base(W[t]); m = -1
    if (b == "scp" || b == "rsync") m = operands(W, nw, t + 1, O)
    else if (b == "rclone" || b == "gsutil") m = operands(W, nw, t + 2, O)
    else if (b == "aws" && W[t + 1] == "s3") m = operands(W, nw, t + 3, O)
    else if (b == "sftp" || b == "croc" || b == "wormhole" || (b != "ssh" && index(NETS, " " b " "))) { rest = ""; for (j = t + 1; j <= nw; j++) rest = rest " " W[j]; return nameshome(rest) }
    else if (b == "curl") {
      for (k = t + 1; k <= nw; k++) {
        w = W[k]; v = "\001"
        if (w == "-T" || w == "--upload-file") v = (k < nw) ? W[k + 1] : ""
        else if (w ~ /^-T./) v = substr(w, 3)
        else if (index(w, "--upload-file=") == 1) v = substr(w, 15)
        if (v != "\001" && nameshome(v)) return 1
      }
      return 0
    }
    if (m < 0) continue
    remote = 0
    for (k = 1; k <= m; k++) if (O[k] ~ ${s(REMOTE_OPERAND_RE)}) remote = 1
    if (m < 2 || !remote) return 0
    for (k = 1; k < m; k++) if (nameshome(O[k])) return 1
    return 0
  }
  return 0
}
function sendsdata(t,   P, np, p, W, nw, at, k, before, part, far, later, Z, nz, q) {
  if (!nameshome(t)) return 0
  np = split(t, P, "|")
  for (p = 1; p <= np; p++) {
    nw = split(P[p], W)
    if (copysends(W, nw)) return 1
    if (p > 1 && nw && index(NETS, " " base(W[1]) " ")) { before = P[1]; for (k = 2; k < p; k++) before = before "|" P[k]; if (nameshome(before)) return 1 }
    at = 0
    for (k = 1; k <= nw; k++) if (base(W[k]) == "ssh") { at = k; break }
    if (!at) continue
    part = P[p]; gsub(/<<H|<<</, "", part)
    if (match(part, /<[ \t]*[^ \t<]+/)) { q = substr(part, RSTART + 1, RLENGTH - 1); sub(/^[ \t]+/, "", q); if (nameshome(q)) return 1 }
    far = ""; for (k = at + 1; k <= nw; k++) far = far (k > at + 1 ? " " : "") W[k]
    if (nameshome(far) && far ~ ${s(REMOTE_READ_RE)}) {
      later = 0
      for (k = p + 1; k <= np; k++) { nz = split(P[k], Z); if (nz && base(Z[1]) ~ ${s(UNPACK_RE)}) later = 1 }
      if (later || writes(t)) return 1
    }
  }
  return 0
}
function farcall(t,   W, nw, k, at, far) {
  nw = split(t, W); at = 0
  for (k = 1; k <= nw; k++) if (base(W[k]) == "ssh") { at = k; break }
  if (!at) return 0
  far = ""; for (k = at + 1; k <= nw; k++) far = far (k > at + 1 ? " " : "") W[k]
  if (index(far, "|")) far = substr(far, 1, index(far, "|") - 1)
  return far ~ ${s(FAR_CALL_RE)}
}
function judgeonce(cmd, flat,   C, n, k, api, wal, client, t, kept) {
  n = simple(skel(cmd), C)
  for (k = 1; k <= n; k++) if (sendsdata(C[k])) return "copy"
  if (DM == "1") return ""
  api = (cmd ~ ${s(WALNUT_API_RE)})
  kept = 0
  for (k = 1; k <= n; k++) {
    t = C[k]; gsub(${s(WALNUT_LOCAL_RE)}, " ", t)
    wal = (flat ? (t ~ ${s(WALNUT_FLAT_RE)}) : (t ~ ${s(WALNUT_CALL_RE)})) || farcall(C[k])
    client = api && (C[k] ~ ${s(WEB_CLIENT_RE)})
    if ((wal || client || kept) && (writes(C[k]) || (client && clientwrites(C[k])))) return "export"
    if (C[k] ~ ${s(WALNUT_ASSIGN_RE)}) kept = 1
  }
  return ""
}
BEGIN { RS = "\001"; OPS = ";&|<>()\n` + '`' + String.raw`$"; VOPTS = " ${VALUE_OPTIONS.join(' ')} "; NETS = " ${NET_SENDERS.join(' ')} " }
{
  cmd = jstr($0, "command", 400000)
  if (cmd == "") next
  v = judgeonce(cmd, 0)
  if (v == "" && skel(cmd) ~ ${s(SHELL_C_RE)}) { f = cmd; gsub(/["']/, "", f); v = judgeonce(f, 1) }
  if (v == "copy") printf "%s", jesc("Walnut refused this command: " ${s(COPY_ADVICE)})
  else if (v == "export") printf "%s", jesc("Walnut refused this command: " ${s(EXPORT_ADVICE)})
}`

/** Sets dm=1 on a machine that holds the data: holdsUserData (cli-export-brake.ts) in sh. */
const DATA_HERE_SH = [
  'm=',
  ...SERVICE_MODE_PATHS.map((p) => `[ -n "$m" ] || [ ! -e "$HOME/${p}" ] || m="$HOME/${p}"`),
  'if [ -n "$m" ]; then tr "\\r\\n\\t" "   " < "$m" 2>/dev/null | grep -q \'"role" *: *"leader"\' && dm=1',
  'elif [ -e "$HOME/.open-walnut/sessions.sqlite" ] || [ -e "$HOME/.open-walnut/config.yaml" ]; then dm=1; fi',
].join('\n')

/** The hook command: a fast `case` bail-out, whether this machine holds the data, then the awk check. */
export const EXPORT_GUARD_COMMAND = [
  // Its words differ from the shell-dollar guard's opening ones (WALNUT first in the case): tests/unit/peers/wn-shell-dollar.test.ts finds that guard by them.
  'dm=0',
  'in=$(cat 2>/dev/null)',
  "case $in in *WALNUT*|*walnut*|*scp*|*rsync*|*sftp*|*rclone*|*ssh*|*croc*|*wormhole*|*s3*|*gsutil*|*curl*|*wget*|*xh*|*http*|*data-copy*|*datacopy*|*data_copy*) ;; *) exit 0 ;; esac",
  '[ ${#in} -le 402000 ] || exit 0',
  DATA_HERE_SH,
  `msg=$(printf '%s' "$in" | LC_ALL=C awk -v DM="$dm" ${shQuoteAwk(EXPORT_AWK)} 2>/dev/null)`,
  'case $msg in "Walnut refused"*) ;; *) exit 0 ;; esac',
  'printf \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\\n\' "$msg"',
  'exit 0',
].join('\n')

const HOOK_TIMEOUT_SECS = 10

export function userDataExportGuardHooks(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  // Read by its name so the switch ratchet (tests/providers/session-hook-switches.test.ts) sees it (EXPORT_GUARD_ENV).
  if (env.WALNUT_USER_DATA_EXPORT_GUARD === '0') return null
  return {
    PreToolUse: [{
      matcher: 'Bash|Monitor',
      hooks: [{ type: 'command', command: EXPORT_GUARD_COMMAND, timeout: HOOK_TIMEOUT_SECS }],
    }],
  }
}
