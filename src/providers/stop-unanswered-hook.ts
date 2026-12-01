/**
 * The Stop hook every Claude Code session gets: before a turn closes, a request the session
 * holds and has not answered is named, and so is an Ask here question with no answer inside
 * its tag, and the CLI goes on in the same turn to answer it (src/core/sessions/unanswered-at-stop.ts
 * and ask-unanswered.ts say which count and why).
 *
 * The CLI runs Stop hooks when the model ends its turn; `{"decision":"block","reason":…}` on
 * stdout makes it continue with the reason as its next input, and `{}` lets the turn end. Its
 * input JSON carries `stop_hook_active: true` when this stop follows a continuation a Stop hook
 * asked for: then the hook asks only the reply-language check (`again`), which the server caps at
 * two holds a turn, so a session never loops. Like the compaction hook it never fails: no server, or an older `walnut` without the
 * mode, prints nothing and exits 0.
 *
 * WALNUT_STOP_UNANSWERED=0 on the server turns it off.
 */

/**
 * The transcript read, one awk pass after one `grep -F` over the transcript's last ASK_SCAN_BYTES
 * (askIdsScript; the whole file once outgrew the hook's time). It walks the lines in order and
 * keeps, per thread id, the place of its latest ask (a person's line or a queued one, never a tool
 * result: a session that reads Walnut's own source quotes the tag) and of its latest answer (an assistant line holding text, never thinking or a
 * tool call). A thread is answered only when its latest answer comes after its latest ask, so a
 * follow-up in an answered thread counts again, and only when the answer repeats the ask's name
 * (spaces, case and a trailing ellipsis aside). Attributes are read in any order. JSON escapes
 * the tags' quotes, so they are unescaped first. Prints `<open ids> <answered ids>`, at most 60
 * of each. No single quote inside: it rides a single-quoted shell word.
 *
 * The last line it reads is the hook's own input, marked `walnut-stop-input `: the CLI hands a
 * Stop hook the turn's final text as `last_assistant_message`, and that text may not be in the
 * transcript yet when the hook runs (2026-11-07: an answer filed inside its tag at 08:30:28 was
 * read as missing at 08:30:29, and the question was answered a second time). It is the newest
 * answer of all, so it counts after every ask.
 *
 * A question the person stopped needs no answer: the CLI's `[Request interrupted by user` line
 * settles every ask taken since the last turn that ended (a Stop hook's `stop_hook_summary` line
 * marks each end; a stopped turn has none). 2026-11-09, round 7 on the fixed build: a follow-up
 * stopped mid-answer was named at the next question's turn end, and the model wrote "you stopped
 * this one" under it.
 */
const ASK_SCAN_AWK = String.raw`function key(s, n) { gsub(/[ \t]+/, " ", s); sub(/^ /, "", s); sub(/ $/, "", s); s = tolower(s); n = length(s); if (n >= 3 && substr(s, n - 2) == "...") s = substr(s, 1, n - 3); n = length(s); if (n >= 3 && substr(s, n - 2) == "\342\200\246") s = substr(s, 1, n - 3); sub(/ $/, "", s); return s }
function scan(L, tag, ans,   p, t, e, id, nm) { while ((p = index(L, tag)) > 0) { L = substr(L, p + length(tag)); t = L; e = index(t, ">"); if (e > 0) t = substr(t, 1, e - 1); gsub(/\\"/, "\"", t); id = ""; if (match(t, /thread="?[0-9]+(\.[0-9]+)*/)) { id = substr(t, RSTART, RLENGTH); sub(/^thread="?/, "", id) } if (id == "") continue; nm = ""; if (match(t, /name="[^"]*"/)) nm = substr(t, RSTART + 6, RLENGTH - 7); n++; if (ans) { at[id] = n; an[id] = key(nm) } else { q[id] = n; qn[id] = key(nm) } } }
/^walnut-stop-input / { scan($0, "<walnut-ask-answer ", 1); next }
index($0, "\"subtype\":\"stop_hook_summary\"") { te = ++n; next }
index($0, "\"type\":\"user\"") && index($0, "\"[Request interrupted by user") { for (id in q) if (q[id] > te) { at[id] = ++n; an[id] = qn[id] } next }
{ if (index($0, "\"type\":\"assistant\"")) { if (index($0, "\"type\":\"text\"") && !index($0, "\"type\":\"thinking\"") && !index($0, "\"type\":\"tool_use\"")) scan($0, "<walnut-ask-answer ", 1) } else if ((index($0, "\"type\":\"user\"") && !index($0, "\"tool_use_id\"")) || index($0, "\"type\":\"queue-operation\"")) scan($0, "<walnut-ask ", 0) }
END { a = ""; d = ""; na = 0; nd = 0; for (id in q) { if ((id in at) && at[id] > q[id] && (qn[id] == "" || an[id] == qn[id])) { if (nd < 60) d = d (nd++ ? "," : "") id } else if (na < 60) a = a (na++ ? "," : "") id } print a " " d }`

/**
 * The bytes at the end of the transcript the scan reads. The transcript is the session's whole
 * life and compaction never shrinks it: a scan of all of it grew with the session's age, and from
 * about 250 MB it outran the hook's five seconds, so the CLI cancelled the hook before it asked
 * Walnut anything (2026-11-29: a lead's 1.2 GB transcript timed out on every one of 189 stops,
 * and with it every check below). An ask matters only at the next two turn ends after it arrived
 * (MAX_ASK_NUDGES, core/sessions/ask-unanswered.ts), and two consecutive turns of long-lived
 * sessions measured at most about 27 MB (about 11,000 turns), so 32 MiB keeps every recent ask and
 * its answer. An ask further back that is still unanswered is no longer named: the server reads
 * it as not delivered, the same quiet as a hook that sends no lists.
 */
export const ASK_SCAN_BYTES = 32 * 1024 * 1024

/** Seconds the scan may take before the hook asks Walnut without its lists (a slow disk, a host
 *  under load): the call with the last lines and the request check always goes out. With the
 *  server's card check (CHECK_MS, 3 s, core/org/reply-card-stop.ts) and the `walnut` CLI's start it
 *  stays under the CLI's five seconds; the 32 MiB window takes about 0.8 s on macOS. */
export const ASK_SCAN_SECS = 1.5

/**
 * Sets `$q` to `,"asked":"7","answered":"6.1"` (the open thread ids, then the answered ones)
 * from the last `bytes` of the transcript named by the hook input's `transcript_path`, or to
 * nothing when it names no open question, or the scan failed or ran past `secs` (the server then
 * names none, and an older server that knows no lists is never sent them while nothing is open).
 *
 * The scan runs in the background into a temp file, beside a watchdog that sleeps `secs`; the
 * hook waits for the watchdog alone (a shell's `wait` on a pipeline waits for every stage of it,
 * so the scan itself is never waited on). A scan that ends stops the watchdog, which then exits 0
 * and its output is read; a watchdog that wakes exits 1, the scan is left to end by itself, and
 * nothing of it is read, so a cut-off scan sends no half list. A scan that fails leaves an empty
 * file; a scan cut off removes its file when it ends (the hook removes it when it read it, or
 * when the scan was gone already). A cut-off scan still runs to its end (a shell runs a TERM
 * trap only after its foreground pipeline), bounded by the window. Both trap TERM to exit quietly
 * (a shell reports a job a signal ended), and every stage's
 * input and output are files or /dev/null, so nothing left behind holds the hook's own stdout
 * open (the CLI waits for that). Only a regular file is read (a pipe's reader could wait forever).
 *
 * The window is read with `dd`, which seeks: the file's size (`wc -c` on a file is a stat), then
 * whole blocks from the last `bytes` on, so it reads between `bytes` and one block more. macOS's
 * `tail -c` and `tail -n +2` read a pipe's 32 MiB in about 0.9 s each where `dd` takes 0.17 s
 * (2026-11-30, a 1.2 GB transcript). A read that starts mid-file starts mid-line: that first line
 * is dropped.
 */
export function askIdsScript(bytes: number = ASK_SCAN_BYTES, secs: number = ASK_SCAN_SECS): string {
  const n = Math.max(1, Math.floor(bytes))
  const b = Math.min(65536, n)
  // Tenths of a second: dash runs the system's sleep, and GNU, BSD and macOS sleep all take them.
  const s = Math.max(0.1, Math.round(secs * 10) / 10)
  return 't=$(printf \'%s\' "$in" | sed -n \'s/.*"transcript_path"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' | head -n 1); q=; r=; '
    + 'if [ -n "$t" ] && [ -f "$t" ] && [ -r "$t" ] && o=$(mktemp "${TMPDIR:-/tmp}/walnut-stop-XXXXXX" 2>/dev/null); then '
    + `z=$(wc -c < "$t" 2>/dev/null | tr -d ' '); k=0; j=1; [ "\${z:-0}" -gt ${n} ] 2>/dev/null && k=$(( (z - ${n}) / ${b} )); [ "$k" -gt 0 ] && j=2; `
    + `( trap 'exit 0' TERM; sleep ${s} & wait $!; exit 1 ) </dev/null >/dev/null 2>&1 & wd=$!; `
    // The window's lines, then the hook input on one line (JSON keeps no raw newline inside a
    // string, so joining its lines changes no value).
    + `( trap 'rm -f "$o"; exit 0' TERM; { dd if="$t" bs=${b} skip=$k 2>/dev/null | sed -n "$j,\\$p" | grep -F -e 'walnut-ask' -e 'stop_hook_summary' -e 'Request interrupted by user'; printf 'walnut-stop-input %s\\n' "$(printf '%s' "$in" | tr '\\n' ' ')"; } 2>/dev/null | LC_ALL=C awk '${ASK_SCAN_AWK}' >"$o" 2>/dev/null || : >"$o"; kill $wd ) </dev/null >/dev/null 2>&1 & sc=$!; `
    // Exit 1 is the watchdog waking; any other end (0, or a TERM that came before its trap was set) is
    // the scan's. The scan's `kill $wd` after a wake names a pid reaped microseconds before: pids are
    // handed out in turn, so none is reused that soon.
    + 'wait $wd 2>/dev/null; if [ $? -ne 1 ]; then r=$(cat "$o" 2>/dev/null); rm -f "$o"; else kill $sc 2>/dev/null || rm -f "$o"; fi; '
    + 'a=${r% *}; d=${r#* }; '
    + 'if [ -n "$a" ]; then q=",\\"asked\\":\\"$a\\",\\"answered\\":\\"$d\\""; fi; fi; '
}

/**
 * Adds `,"tmp_paths":"<a>|<b>"` to `$q`: the paths in /tmp or /var/folders that the turn's final
 * text (`last_assistant_message`) names and that exist on this host, read here because only the
 * session's own host can say they exist (a moved file or an example stays quiet). open_items judges
 * which of them is a draft, plan or evidence file and puts its note first in the one block reason
 * (src/lib/tmp-draft-path.ts stopTmpPathNote). 2026-11-04: a task asked the user a question naming
 * the temp folder its draft was in, and nothing flagged it. A path starts only where a path can
 * (never the tail of a/tmp/x; a JSON escape before it is a space), and trailing punctuation is
 * dropped. At most 50 candidates; an input over 400 KB is never read.
 */
export const TMP_PATHS_SCRIPT =
  'if [ -n "$WALNUT_TASK_DIR" ] && [ "$WALNUT_TMP_WRITE_NOTE" != 0 ] && [ ${#in} -le 400000 ]; then case "$in" in *\'"last_assistant_message"\'*/tmp/*|*\'"last_assistant_message"\'*/var/folders/*) '
  + 'p=$(printf \'%s\' "$in" | tr \'\\n\' \' \' | sed -nE \'s/.*"last_assistant_message"[[:space:]]*:[[:space:]]*"(([^"\\\\]|\\\\.)*)".*/\\1/p\' | sed -E \'s/\\\\[nrt]/ /g\' '
  + '| grep -oE \'(^|[^A-Za-z0-9_.~/-])/(private/)?(tmp|var/folders)/[^] <>(){}[|,;*`\\\\]+\' | head -n 50 '
  // No `case` inside $(...): macOS /bin/sh (bash 3.2) misreads its `)` there.
  // Each path once, at most 5 that exist, each under 1000 characters; one glued to a non-ASCII
  // word (CJK text right after it) is tried without that tail.
  + '| sed -E "s/^[^/]*//; s/[.:!?\']+\\$//" | awk \'!s[$0]++\' | { n=0; while [ $n -lt 5 ] && IFS= read -r x; do '
  + '[ ${#x} -le 1000 ] || continue; [ -e "$x" ] || x=$(printf \'%s\' "$x" | LC_ALL=C sed \'s/[^ -~].*//; s/[.:!?]*$//\'); '
  + '[ -n "$x" ] && [ -e "$x" ] && { printf \'%s|\' "$x"; n=$((n+1)); }; done; }); '
  + '[ -n "$p" ] && q="$q,\\"tmp_paths\\":\\"${p%|}\\""; ;; esac; fi; '

/**
 * The card tags of the turn's final text, by the server's own rule (src/lib/card-tag.ts cardSpans),
 * for both awk programs below. `spans(n)` reads the lines `a[1..n]` (still JSON-escaped: a line ends
 * at the two characters backslash and n, a quote is backslash and quote) and sets, per line: `pf`
 * the code fence still open before it, `fm` its fence mark when it is a fence line ("x" after it
 * when it names a language), `ins` whether it stands outside any fence, and `ts` the first line of
 * the card tag it belongs to (0: none). A tag starts at a line outside a fence that `opens` one and
 * ends at the first line where its quotes are even and it ends with ">", within 60 lines, before a
 * fence or another tag; a start that never closes is a tag of its start line alone. POSIX awk, no
 * single quote inside (it rides a single-quoted shell word); \140 is a backtick.
 */
const CARD_SPANS_AWK = String.raw`function opens(l,   v, p) { if (l ~ /^ ? ? ?<walnut-card([^A-Za-z0-9_-].*)?>( |\\[rt])*$/ || l ~ /^ ? ? ?<walnut-card( |\\[rt])*$/) return 1
if (l !~ /^ ? ? ?<walnut-card( |\\t)+[a-z_]+=\\"/) return 0
v = l; gsub(/\\"([^\\]|\\[^"])*\\"/, "", v); p = index(v, "\\\""); if (p) v = substr(v, 1, p - 1); return !index(v, ">") }
function spans(n,   i, j, l, m, r, b, fo, q, e, tq) { fo = ""
for (i = 1; i <= n; i++) { l = a[i]; pf[i] = fo; ins[i] = 0; ts[i] = 0; fm[i] = ""
if (match(l, /^ ? ? ?(\140\140\140+|~~~+)/)) { m = substr(l, RSTART, RLENGTH); sub(/^ +/, "", m); r = substr(l, RLENGTH + 1); b = (r ~ /^( |\\[rt])*$/)
if (fo == "") fo = m; else if (substr(m, 1, 1) == substr(fo, 1, 1) && length(m) >= length(fo) && b) fo = ""
fm[i] = m (b ? "" : "x") } else ins[i] = (fo == "") }
for (i = 1; i <= n; i++) { if (!ins[i] || !opens(a[i])) continue; q = 0; e = 0
for (j = i; j <= n && j < i + 60; j++) { if (j > i && (!ins[j] || opens(a[j]))) break
tq = a[j]; q += gsub(/\\"/, "", tq); if (q % 2 == 0 && a[j] ~ />( |\\[rt])*$/) { e = j; break } }
if (!e) e = i; for (j = i; j <= e; j++) ts[j] = i; i = e } }`

/**
 * The shape of the turn's final text (`last_assistant_message`), for its thread card lines
 * (src/lib/card-tag.ts, src/core/org/reply-card-stop.ts): its last 16 lines, each as "x" (words), ""
 * (blank), its fence mark, or the line itself when it is part of a card tag (CARD_SPANS_AWK: every
 * line of a tag over lines, and the 16 lines reach back to its start, so it is never cut in half) or
 * holds the tag's name; and the fence still open before them, as a first line, so a tag inside a code
 * block reads as code. Never his words: only what the server needs to tell whether the reply ends
 * with its card lines. What is printed is a valid JSON string again (a kept line is whole). A line of
 * words over 1,500 bytes is "x"; a card tag in the shape that holds such a line sends no shape at
 * all, nor does a shape over 4,000 (then nothing is checked at the Stop: the turn's end reads the
 * whole reply; a tag turned into words would read as a missing line).
 *
 * Nor is one that would make the request too large: open_items is a GET, so the shape and the
 * lists in `$q` (WQ here) ride the request line, where a character outside A-Z a-z 0-9 _ . ~ - is
 * three bytes and one of another script nine, and a server refuses a request whose line and headers
 * pass 16 KB (431, which names no field). `enc` is an upper bound of what a text weighs there (a
 * backslash counts one more: an escape is at most that long once read); the two together stay
 * under 9,000.
 */
const LAST_LINES_AWK = String.raw`function enc(s,   t, g) { t = s; g = gsub(/[^A-Za-z0-9_.~-]/, "", t); t = s; return length(s) + 2 * g + gsub(/\\/, "", t) }
${CARD_SPANS_AWK}
{ n = split($0, a, /\\n/); spans(n); out = ""; big = 0
from = n - 15; if (from < 1) from = 1; if (ts[from] && ts[from] < from) from = ts[from]
for (i = 1; i <= n; i++) { l = a[i]; k = "x"
if (fm[i] != "") k = fm[i]; else if (ts[i]) { k = l; if (length(l) > 1500 && i >= from) big = 1 } else if (l ~ /^( |\\[rt])*$/) k = ""; else if (index(l, "<walnut-card") && length(l) <= 1500) k = l
sh[i] = k }
for (i = from; i <= n; i++) out = out (i > from ? "\\n" : "") sh[i]
if (pf[from] != "") out = pf[from] "\\n" out
if (!big && length(out) <= 4000 && enc(out) + enc(ENVIRON["WQ"]) <= 9000) print out }`

/**
 * Sets `$c` to `,"last_lines":"<shape>"`, or to nothing when the hook input holds no final text (an
 * older CLI) or one over 400 KB. Kept apart from `$q`: a walnut that does not know the field yet
 * still takes the lists.
 */
export const LAST_LINES_SCRIPT =
  'c=; if [ ${#in} -le 400000 ]; then case "$in" in *\'"last_assistant_message"\'*) '
  + 'rt=$(printf \'%s\' "$in" | tr \'\\n\' \' \' | sed -nE \'s/.*"last_assistant_message"[[:space:]]*:[[:space:]]*"(([^"\\\\]|\\\\.)*)".*/\\1/p\' '
  + `| WQ="$q" LC_ALL=C awk '${LAST_LINES_AWK}' 2>/dev/null); `
  + '[ -n "$rt" ] && c=",\\"last_lines\\":\\"$rt\\""; ;; esac; fi; '

/**
 * Counts the turn's final text (`last_assistant_message`) for the reply-language rewrite
 * (core/sessions/reply-language-stop.ts): its Chinese characters (a UTF-8 sequence of U+4E00 to
 * U+9FFF, raw or as a JSON \u escape) and its words of two or more Latin letters, outside code
 * fences, inline code and Walnut's own tag lines (every line of a card tag, by CARD_SPANS_AWK: no chat
 * shows them; a start that never closes skips its start line only), as "<han>:<latin>".
 * A path, a link or a file name (a word with a slash or colon in it, a name.ext) is no word. Only the two numbers leave the host, never the text.
 * No single quote inside: it rides a single-quoted shell word; \140 is a backtick.
 */
const REPLY_LANG_AWK = String.raw`${CARD_SPANS_AWK}
{ n = split($0, a, /\\n/); spans(n); h = 0; w = 0
for (i = 1; i <= n; i++) { l = a[i]
if (!ins[i] || ts[i]) continue
gsub(/\140[^\140]*\140/, " ", l)
if (index(l, "<walnut-")) continue
gsub(/<[A-Za-z\/][^>]*>/, " ", l); gsub(/\\"[^"]*\\"/, " ", l); gsub(/\342\200\234[^\342]*\342\200\235/, " ", l); gsub(/\343\200\214[^\343]*\343\200\215/, " ", l)
t = l; h += gsub(/[\344-\351][\200-\277][\200-\277]/, "", t)
t = l; h += gsub(/\\u(4[eEfF]|[5-8][0-9a-fA-F]|9[0-9a-fA-F])[0-9a-fA-F][0-9a-fA-F]/, "", t)
t = l; gsub(/\\u[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]/, " ", t); gsub(/\\[nrt"\\\/]/, " ", t); gsub(/[^ ]*[\/:][^ ]*/, " ", t); gsub(/[A-Za-z0-9_-]+[.][A-Za-z0-9]+/, " ", t); t = " " t " "; gsub(/[^A-Za-z][A-Z][A-Z]+s?[^A-Za-z]/, " ", t); gsub(/[^A-Za-z][A-Z][A-Z]+s?[^A-Za-z]/, " ", t); w += gsub(/[A-Za-z][A-Za-z]+/, "", t) }
print h ":" w }`

/**
 * Sets `$lg` to `,"reply_lang":"<han>:<latin>"`, or to nothing when the hook input holds no final text
 * or one over 400 KB. Kept apart from `$c`: a walnut that knows the last lines but not this field is
 * asked again with them (an older walnut refuses an unknown field).
 */
export const REPLY_LANG_SCRIPT =
  'lg=; if [ ${#in} -le 400000 ]; then case "$in" in *\'"last_assistant_message"\'*) '
  + 'rl=$(printf \'%s\' "$in" | tr \'\\n\' \' \' | sed -nE \'s/.*"last_assistant_message"[[:space:]]*:[[:space:]]*"(([^"\\\\]|\\\\.)*)".*/\\1/p\' '
  + `| LC_ALL=C awk '${REPLY_LANG_AWK}' 2>/dev/null); `
  + 'case "$rl" in [0-9]*:[0-9]*) lg=",\\"reply_lang\\":\\"$rl\\"";; esac; ;; esac; fi; '

/**
 * The Stop hook's command; `tmpPaths` false (WALNUT_TMP_WRITE_NOTE=0 on the server) leaves the temp
 * paths out. `scan`: the transcript scan's window and time box (tests use small ones).
 */
/** A reply this short asks nothing on a stop that follows a hold: STOP_MIN_WORDS of core/sessions/reply-language-stop.ts (a test holds them equal). */
export const AGAIN_MIN_WORDS = 15

export function stopHookCommand(tmpPaths: boolean, scan: { bytes?: number; secs?: number } = {}): string {
  // A stop that follows a hold asks only whether the reply is still in another language than his
  // (`again`, core/sessions/reply-language-stop.ts; the server caps it), and nothing else, so no other
  // check holds a turn twice. Only a server that knew the field holds it (ops/work.ts open_items).
  // The final text's Chinese characters and Latin words, for the reply-language rewrite: counted once,
  // before the branch (a second copy of the count outgrew the spawn template's argv string).
  return 'in=$(cat); ' + REPLY_LANG_SCRIPT
    + 'case "$in" in *\'"stop_hook_active":true\'*|*\'"stop_hook_active": true\'*) '
    + `[ -n "$lg" ] && [ $(( \${rl%%:*} + \${rl#*:} )) -ge ${AGAIN_MIN_WORDS} ] || exit 0; `
    + 'out=$(walnut tools call open_items "{\\"hook\\":\\"stop\\",\\"again\\":true$lg}" 2>/dev/null); '
    + 'case "$out" in *\'"decision"\'*) printf \'%s\\n\' "$out";; esac; exit 0;; esac; '
  // The Ask here thread ids the transcript was asked (a user line's `<walnut-ask thread=`) and
  // answered inside their tag (an assistant line's `<walnut-ask-answer thread=`), read here, on
  // the session's own host, from the CLI's own transcript (sessions/ask-unanswered.ts).
  + askIdsScript(scan.bytes, scan.secs)
  // The temp paths the turn's final text names, for the note on a draft kept there.
  + (tmpPaths ? TMP_PATHS_SCRIPT : '')
  // Only a block answer is printed: an older walnut, server or host copy that answers with
  // anything else (an error, the whole open-items read) leaves the turn alone.
  // The shape of the final text's last lines, for its thread card lines.
  + LAST_LINES_SCRIPT
  + 'out=$(walnut tools call open_items "{\\"hook\\":\\"stop\\"$q$c$lg}" 2>/dev/null); rc=$?; '
  // A walnut that knows the last lines but not the counts refuses the call naming the field: asked
  // again without the counts, with the rest (any other failure takes the step below, as before).
  + 'if [ -n "$lg" ]; then case "$rc:$out" in 0:*\'"decision"\'*|"0:{}") ;; *reply_lang*) out=$(walnut tools call open_items "{\\"hook\\":\\"stop\\"$q$c}" 2>/dev/null); rc=$?;; esac; fi; '
  // Anything but an answer (a block, or the {} of a turn free to end) to a call that carried the
  // last lines: asked once more without them, with the lists. An older walnut that knows no
  // last_lines refuses the call, and no other failure of that field may cost the checks before it.
  + 'if [ -n "$c" ]; then case "$rc:$out" in 0:*\'"decision"\'*|"0:{}") ;; *) out=$(walnut tools call open_items "{\\"hook\\":\\"stop\\"$q}" 2>/dev/null);; esac; fi; '
  // An older server that knows no lists refuses the call: ask again without them.
  + 'case "$out" in *nrecognized*) [ -n "$q" ] && out=$(walnut tools call open_items "{\\"hook\\":\\"stop\\"}" 2>/dev/null);; esac; '
  + 'case "$out" in *\'"decision"\'*) printf \'%s\\n\' "$out";; esac; exit 0'
}

export const STOP_UNANSWERED_HOOK_COMMAND = stopHookCommand(true)

/** Seconds the CLI waits for the hook before it gives up on it and lets the turn end: the bound
 *  on what a slow or frozen server can add to any turn end (a normal answer takes well under one). */
const HOOK_TIMEOUT_SECS = 5

export function stopUnansweredHooks(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  if (env.WALNUT_STOP_UNANSWERED === '0') return null
  return {
    Stop: [{ hooks: [{ type: 'command', command: stopHookCommand(env.WALNUT_TMP_WRITE_NOTE !== '0'), timeout: HOOK_TIMEOUT_SECS }] }],
  }
}
