/**
 * The readback check: a session may not tell anyone that a write outside its machine happened (a
 * code review updated, a package published, a deploy live) before it read the result back at the
 * source, nor give a cause, a number (a price, a percentage, a share of people) or a phone number
 * when it read nothing at the source since the person's last message.
 *
 * Why a hook (2026-12-03): a task ran a code review tool's update with its output sent to a file
 * and `tail -2` of it, which showed only the tool's "created/updated" line; the push inside had
 * failed on an expired SSH certificate. 45 seconds later it told the user "all three reviews are
 * updated" and its lead the same; its first read of the review, two minutes after, showed the old
 * revision. The rule to give a status only once it is checked where it comes from was in every prompt (056493de made
 * it louder) and did not hold, and no scan of the output could have seen the error it hid. What
 * tells the two apart is only whether something read the result back after the write.
 *
 * One program for five events (POSIX sh + awk: a remote host may have no node; PostToolUseFailure only notes that a
 * failed call tried a place outside the machine, for the "cannot read" hold):
 * - UserPromptSubmit: a message from the person (not a Walnut notice or another task's note, which
 *   start with <walnut-message) is noted: only reads after it are a source for its answer. A notice
 *   is noted too: a cause told in the turn it started needs a read after it.
 * - PostToolUse, every tool: a call that writes outside (src/lib/readback-kinds.ts: a command of an
 *   outward kind, an MCP tool whose name writes, either through Walnut's host_exec or host_mcp_call)
 *   is kept as an open write, with the ids and links it names, and gets one line of context: read
 *   it back. Any other call is a read: it closes each open write it reads back (its kind's read-back
 *   command, the same MCP server naming the same thing, or any call naming the write's id or link),
 *   and, unless it is bookkeeping or someone else's report, counts as a source read of this turn.
 * - Stop: the turn's final text claims a write happened while one is open -> the turn goes on with
 *   the reason, once per write (a write within the last hour: a claim long after is about something
 *   else; git's own ref update lines count as the remote's answer), unless the text says it is not read
 *   back; it gives a cause, a number or a phone number and nothing was read at the source since the
 *   person's last message (with none noted, for half an hour) -> once per turn, whatever hedge it
 *   carries ("probably", "off the top of my head": the user's rule is "never a guess", 2026-12-04).
 *   A cause stays on the turn (2026-12-11: asked once, a lead answered with one thread line and "it
 *   cannot connect because the server there did not start" stayed the user's answer): each later Stop
 *   is held until a source was read since and the reply is written again, or the reply gives no cause
 *   of its own and takes the earlier one back; at most CAUSE_HOLD_MAX times a turn, and the person's
 *   next message ends it. What a cause of the session's own is: readback-kinds.ts, above CAUSE_NOT_KNOWN
 *   (by the words right next to the cause word: asserted, not asked for, not a question or a condition).
 *   In a turn the person did not start, a reply that says the looking still goes on, or corrects what was
 *   told before, goes out once; each one after it in a row is held until it tells only what is finished or
 *   the turn ends quietly (2026-12-14: lib/readback-interim.ts). A decision put to the user (a thread card that waits
 *   on him) with a "Checked:" line that rests on no read, or naming a commit, a link or an evidence file this
 *   session has no read of, goes back once (2026-12-16: readback-kinds.ts DECISION_CARD_STATE; since 2026-12-23
 *   neither line is asked for).
 *   A "cannot read" or "cannot sign in" of its own, in a turn that tried no read outside the machine, with no failed
 *   read named and no work split, goes back once a turn: most often another task reads it (2026-12-14:
 *   lib/readback-cant-read.ts). The person asked a question and the first paragraph of the reply only says it was not
 *   checked, or only hands the question on: once a turn; a cause with a bare "did not check" beside it: once a turn
 *   (2026-12-20: lib/readback-no-answer.ts, which also adds one line to a prompt that asks an earlier question again).
 *   A source line that names a task whose newest report was made hours ago goes back once a turn: that task reads it
 *   again first (2026-12-22: lib/readback-old-report.ts).
 * - PreToolUse, each Walnut op whose words reach someone (src/lib/user-text-ops.ts USER_TEXT_OPS,
 *   by MCP or `walnut tools call`) but a thread write (thread_*), which goes as sent: the same check
 *   on its arguments, a refusal once per write; a cause is refused on each call that still gives it
 *   until a source is read (CAUSE_HOLD_MAX times).
 * It holds once and then lets go (a cause: CAUSE_HOLD_MAX times): a session that read it back, or
 * says it could not, goes on.
 *
 * State: `${TMPDIR:-/tmp}/walnut-readback-<uid>/<session id>`, one line per event, rewritten at
 * each turn's end to the writes still open (a lost file forgets them; nothing breaks). Off:
 * WALNUT_READBACK_GUARD=0 on the server.
 */
import { createHash } from 'node:crypto'
import { slimAwk, JESC_AWK } from './tmp-path-awk.js'
import { USER_TEXT_OPS } from '../lib/user-text-ops.js'
import { READBACK_REPORT_OPS, TASK_MESSAGE_OPS, OWN_READ_MESSAGE, OWN_READ_BLOCK, OWN_OUTPUT_FAILED, QUOTE_LEAD, QUOTE_LEAD_OWN, OWN_FINDING,
  USER_SPEAKER, USER_SPEAKER_AFTER, RELAY_OF, NOT_HIM, UNCHECKED_HEADING, CHECK_HANDOFF, READ_IDS_KEPT_BYTES, READ_FLAGS_KEPT_BYTES, PEER_NAMED_KEPT_BYTES, PEER_NAMED_IDS_MAX,
} from '../lib/readback-report-ops.js'
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_READBACK } from '../lib/hidden-from-chat.js'
import {
  OUTWARD_KINDS, W, E, GIT, AWS, PROG, MCP_WRITE_WORDS, MCP_NOUN_WORDS, MCP_NAME_STOP_WORDS, WALNUT_PASS_THROUGH, WALNUT_SOURCE_READS, NOT_A_SOURCE_TOOLS,
  NUMBER_SOURCE_ID, NUMBER_SOURCE_READER, NUMBER_SOURCE_READER_SAYS, NUMBER_SOURCE_PLACE, NUMBER_SOURCE_ALL, NUMBER_SOURCE_OPENS, NUMBER_SOURCE_ASK,
  NOTICE_NUMBER_KEYS_MAX, NOTICE_CLAIM_NUMBERS_MAX, NOTICE_CLAIM_READS_MAX, NOTICE_BARE_NUMBERS_MAX,
  WALNUT_SOURCE_OPS, WALNUT_STATE_READ, WALNUT_RELAYED_READS, WALNUT_READ_ACTIONS, PERSON_PICTURE_INLINE, DONE_EN, DONE_ZH, NEGATED_CLAIM, ID_ROLE_BEFORE, ID_ROLE_AFTER, ID_GOES_ON, ID_LIST_OPENS, UNREAD_MARK, CAUSE_CLAIM, CAUSE_BACK_WORDS, CAUSE_SAID_BACK, CAUSE_TAKEN_BACK, CAUSE_BACK_BYTES, CAUSE_SAID, CAUSE_NOUN_END, CAUSE_ASSERTED, CAUSE_ASSERTED_LATER, CAUSE_ASSERTED_LATER_ZH, CAUSE_COMMA, CAUSE_ASKED_BEFORE, CAUSE_NOT_ASSERTED, CAUSE_ASSERTED_BEFORE, CAUSE_NOT_ASSERTED_BEFORE, CAUSE_QUESTION_BEFORE, CAUSE_COND, CAUSE_COND_BYTES, CAUSE_WHY, CAUSE_OWN_AFTER, CAUSE_OWN_REASON, CAUSE_OWN_CANNOT, CAUSE_OPEN_AFTER, CAUSE_WARNS, CAUSE_WARNS_BEFORE, CAUSE_BY_END, CAUSE_BY_ASKS, CAUSE_BY_UNKNOWN_AFTER, CAUSE_BY_OR_UNKNOWN, CAUSE_QUESTION_START, CAUSE_QUESTION_END, CAUSE_RHETORICAL, CAUSE_QUESTION_BREAK, CAUSE_NOUN, CAUSE_NEAR_BYTES, CAUSE_MATCH_MAX, CAUSE_SENTENCE_END, CAUSE_HOLD_MAX, REPLY_AGAIN_MIN_BYTES, REPLY_WHOLE_MIN_BYTES, HELD_REPLY_MIN_BYTES, NUMBER_CLAIM, CURRENCY_WORD, RELAY_CLAIM, FLAG_CONTEXT, DONE_ANY_EXTRA, NOT_CHECKED, CANT_CHECK, SOURCE_REFUSED, REASON_COMES_FIRST, SOURCE_NAMED, NOT_CHECKED_WHAT, CLAUSE_BREAK, SOURCE_LINE, SOURCE_LINE_KINDS, SOURCE_LINE_HEARD, SOURCE_LINE_ASK, SOURCE_LINE_IDS_MAX, DECISION_CARD_STATE, DECISION_OP_KEYS, DECISION_IN_HIS_PLACE, DECISION_HIS_WORDS, DECISION_FREE_KINDS, DECISION_PUTS, DECISION_DECIDES, DECISION_PUTS_READ, DECISION_DECIDES_READ, CHECKED_LINE, NOT_CHECKED_LINE, DECISION_ASK, DECISION_ASK_END, DECISION_ASK_KEY_BYTES, DECISION_ASKS_KEPT, EVIDENCE_FILE, PLACES_A_CALL_MAX, PLACES_AN_ASK_MAX, PLACES_KEPT_BYTES, PLACES_A_TURN_BYTES, SENTENCE_END, SPENT_TURN, POINTS_BACK, OWN_CHECK, KNOWN_READ_HOURS, PHONE_NUMBER, WRITE_TOKEN, HIS_WORDS_KEYS, OPEN_WRITE_MINUTES, SOURCE_READ_MINUTES,
} from '../lib/readback-kinds.js'
import { HIS_RULE_AWK, HIS_RULE_VARS, awkString, awkNames } from './readback-his-rule-awk.js'
import { NO_ANSWER_AWK, NO_ANSWER_VARS } from './readback-no-answer-awk.js'
import { OLD_REPORT_AWK, OLD_REPORT_VARS } from './readback-old-report-awk.js'
import { forLead } from '../lib/readback-lead-words.js'
import { userNameWords } from '../lib/user-name-words.js'
import { RULE_NAME } from '../lib/readback-his-rule.js'
import { CANT_READ, CANT_READ_NOT, CANT_READ_FAILED, CANT_READ_ASK, CANT_READ_SENTENCE_END, OUTSIDE_READ_TOOLS, OUTSIDE_READ_COMMAND } from '../lib/readback-cant-read.js'
import { STILL_LOOKING, WAITS_ON, LOOK_AFTER, TO_READER, CORRECTS, SAID_EARLIER, CALLED_WRONG, INTERIM_HOLD_MAX } from '../lib/readback-interim.js'
import { NO_ACTION_TAG, OWN_WAIT_TURN_END } from '../lib/turn-end-marker.js'

/** An ERE as an awk regex literal. */
const re = (src: string): string => `/${src.replace(/\//g, '\\/')}/`
const names = awkNames
/** A shell single-quoted word. */
const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
const str = awkString

/**
 * What every hold at a turn end opens with: the mark that keeps the note out of every chat, and the words by which
 * every chat reader drops the reply before it (lib/hidden-from-chat.ts). 2026-12-14: the held draft stayed in the
 * person's chat, who read the unchecked reply and then the rewrite. A refusal of a report op carries none: the
 * call was not made, and nothing of it is in a chat.
 */
const HELD_HEAD = `${HIDDEN_FROM_CHAT_MARK} The reply you just wrote ${SENT_BACK_FOR_READBACK}, so the user does not see it`
export const HELD_NOTE = `${HELD_HEAD}: they read only the reply you write next. Write that one whole: everything the held reply told them that still holds, with its thread card lines, and no word about the held reply or this note. `
/**
 * What the hold of one more update before the looking is done opens with (lib/readback-interim.ts): the same mark and words, so the
 * reply leaves every chat, without the ask to write it whole: the answer to this hold is less, or nothing.
 */
export const QUIET_NOTE = `${HELD_HEAD}. `

/**
 * The Walnut ops whose words reach someone, and so the refusal site (lib/readback-report-ops.ts): each of
 * USER_TEXT_OPS but a task's own working note, which nobody reads as a report, and a thread write (thread_*),
 * which no hook refuses for its words or the claims in them (2026-12-21, the user: freedom first on threads; 65
 * thread_create calls of one week were refused by a hook, the caller told the rule only then).
 */
export const REPORT_OPS: readonly string[] = READBACK_REPORT_OPS

/** The prefixes every pattern repeats, kept once as awk strings: the program rides an older daemon's one argv string. */
const PARTS: Array<[string, string]> = ([['GIT', GIT], ['AWS', AWS], ['PROG', PROG], ['W', W], ['E', E]] as Array<[string, string]>)
/** An ERE as an awk string expression, its repeated prefixes by name. */
function expr(src: string): string {
  const out: string[] = []
  let lit = ''
  for (let i = 0; i < src.length;) {
    const part = PARTS.find(([, v]) => src.startsWith(v, i))
    if (part) { if (lit) out.push(str(lit)); lit = ''; out.push(part[0]); i += part[1].length } else lit += src[i++]
  }
  if (lit) out.push(str(lit))
  return out.join(' ')
}
/** Each kind as awk arrays, by its place in OUTWARD_KINDS: its id, patterns, what it is and its hint. */
const PATTERNS = OUTWARD_KINDS.map((k, i) => [
  `KI[${i}] = ${str(k.id)}; KW[${i}] = ${expr(k.write)}; KR[${str(k.id)}] = ${expr(k.readback)}`,
  `WHAT[${str(k.id)}] = ${str(k.what)}; HINT[${str(k.id)}] = ${str(k.hint)}`,
  ...(k.not ? [`KN[${i}] = ${expr(k.not)}`] : []), ...(k.confirm ? [`KC[${str(k.id)}] = ${expr(k.confirm)}`] : []),
].join('\n')).join('\n') + `\nNK = ${OUTWARD_KINDS.length}`

const PROGRAM = String.raw`
function hexv(h,   i, v, c) { v = 0; for (i = 1; i <= 4; i++) { c = index("0123456789abcdef", tolower(substr(h, i, 1))); if (!c) return -1; v = v * 16 + c - 1 }; return v }
function u8(c) { if (c < 128) return sprintf("%c", c); if (c < 2048) return sprintf("%c%c", 192 + int(c / 64), 128 + c % 64); return sprintf("%c%c%c", 224 + int(c / 4096), 128 + int(c / 64) % 64, 128 + c % 64) }
# A JSON string's escaped text, decoded: \uXXXX as UTF-8 (a control character or a lone surrogate as a space).
function dec(raw,   parts, n, i, p, c, out, v) {
  gsub(/\\\\/, "\001", raw)
  n = split(raw, parts, /\\/); out = parts[1]
  for (i = 2; i <= n; i++) {
    p = parts[i]; c = substr(p, 1, 1); p = substr(p, 2)
    if (c == "u") { v = hexv(substr(p, 1, 4)); c = (v < 32 || (v >= 55296 && v < 57344)) ? " " : u8(v); p = substr(p, 5) }
    else if (c == "n") c = "\n"
    else if (c == "t" || c == "r" || c == "b" || c == "f") c = " "
    out = out c p
  }
  gsub(/\001/, " ", out)
  return out
}
# The escaped text of key's string value in s ("" when none), at most LIM characters of it.
function rawval(s, key) {
  if (!match(s, "\"" key "\"[ \t]*:[ \t]*\"")) return ""
  s = substr(s, RSTART + RLENGTH, LIM)
  match(s, /^([^"\\]|\\.)*/)
  return substr(s, 1, RLENGTH)
}
# The tool's arguments as written in the payload (still escaped), never its answer.
function toolinput(s,   p, e, t) {
  p = index(s, "\"tool_input\":"); if (!p) return ""
  t = substr(s, p + 13, LIM)
  e = index(t, "\"tool_response\":"); if (e) t = substr(t, 1, e - 1)
  e = index(t, "\"tool_use_id\":"); if (e) t = substr(t, 1, e - 1)
  return t
}
# A command without the bodies of its heredocs: text it writes into a file is no command it runs.
function noheredoc(c,   out, d, rest, nl, line) {
  out = ""
  while (match(c, /<<-?[ \t]*["']?[A-Za-z_][A-Za-z0-9_]*["']?/)) {
    d = substr(c, RSTART, RLENGTH); sub(/^<<-?[ \t]*["']?/, "", d); sub(/["']$/, "", d)
    out = out substr(c, 1, RSTART + RLENGTH - 1); rest = substr(c, RSTART + RLENGTH)
    nl = index(rest, "\n"); if (!nl) return out rest
    out = out substr(rest, 1, nl - 1) "\n"; rest = substr(rest, nl + 1)
    while (rest != "") {
      nl = index(rest, "\n"); line = nl ? substr(rest, 1, nl - 1) : rest; rest = nl ? substr(rest, nl + 1) : ""
      sub(/^\t+/, "", line); if (line == d) break
    }
    c = rest
  }
  return out c
}
function kindof(c,   i) {
  if (c ~ /--dry-run/) return ""
  for (i = 0; i < NK; i++) if (match(c, KW[i]) && !((i in KN) && c ~ KN[i])) { KEND = RSTART + RLENGTH; return KI[i] }
  return ""
}
function rb(k, c) { return (k in KR) && c ~ KR[k] }
function what(k, srv) { return k == "mcp" ? "a write through " srv : WHAT[k] }
function hint(k) { return k == "mcp" ? "its server's get or read tool" : HINT[k] }
# The write's own output already holds the other side's answer.
function confirmed(k, s,   p) { p = index(s, "\"tool_response\":"); return p && (k in KC) && substr(s, p, LIM) ~ KC[k] }
# TicketAddComment -> ticket_add_comment
function snake(n,   i, c, p, q, out) {
  out = ""; p = ""
  for (i = 1; i <= length(n); i++) {
    c = substr(n, i, 1); q = substr(n, i + 1, 1)
    if (c ~ /[A-Z]/ && ((p ~ /[a-z0-9]/) || (p ~ /[A-Z]/ && q ~ /[a-z]/))) out = out "_"
    out = out c; p = c
  }
  gsub(/[^A-Za-z0-9]+/, "_", out)
  return tolower(out)
}
# The parts of a tool's name that say what it is about: ticket_add_comment -> "ticket comment".
function nouns(sn,   parts, n, i, w, out) {
  out = ""; n = split(sn, parts, "_")
  for (i = 1; i <= n; i++) { w = parts[i]; if (length(w) > 3) sub(/s$/, "", w); if (w != "" && w !~ STOPW) out = out " " w }
  return out " "
}
function shares(a, b,   parts, n, i) { n = split(a, parts, " "); for (i = 1; i <= n; i++) if (parts[i] != "" && index(b, " " parts[i] " ")) return 1; return 0 }
# The ids and links a call names (at most 6, each at most 200 characters): split into words first,
# so no pattern runs over a long word.
function tokens(t,   out, n, ws, nw, i, m) {
  out = ""; n = 0; nw = split(substr(t, 1, 20000), ws, /[] \t\n"'<>(),;={}[]+/)
  for (i = 1; i <= nw && n < 6; i++) {
    m = ws[i]; if (length(m) > 200 || !match(m, ${re(WRITE_TOKEN)})) continue
    m = substr(m, RSTART, RLENGTH); sub(/[.,:]+$/, "", m)
    if (index(" " out " ", " " m " ") == 0) { out = out (n ? " " : "") m; n++ }
  }
  return out
}
# Words after git push that name where it went (remote, branch; a refspec's destination).
function pushwords(c,   ws, nw, i, out, n, w) {
  out = ""; n = 0; nw = split(substr(c, KEND, 2000), ws, /[ \t]+/)
  for (i = 1; i <= nw && n < 3; i++) { w = ws[i]; if (w ~ /^[;&|]/) break; if (w == "" || w ~ /^-/) continue; sub(/^.*:/, "", w); sub(/^refs\/heads\//, "", w); if (w ~ /^[A-Za-z0-9_.\/-]+$/ && length(w) <= 200) { out = out (n ? " " : "") tolower(w); n++ } }
  return out
}
function load(   line, f) {
  # LR: the newest source read; LU: the person's last message; RA: a read came after it (the file is in
  # time order); PA: the person asked in this turn ("e" ends a turn); PK: prompts are noted at all; BY:
  # the bytes read, so the turn end's swap keeps what other calls append meanwhile.
  # PE, LE: what PA was before the last turn end, and whether nothing came after it (a Stop another hook held).
  # NA: only notices started this turn; NT: the numbers they carried; LV: the last one; RV: a read came after it; RN: a read came
  # after the first one of this turn (a routine notice in the middle of a turn undoes no read of it; like RA and RV
  # a turn end keeps it, so a read after the turn end counts for a Stop another hook held);
  # NE, NTE, ES, EP: NA, NT and what was held (CT) before the last turn end. "U" and "V" are prompts read
  # late (READBACK_PROMPT_COMMAND): their place in the file is not their time, so a read after one is by time.
  # RTS: the checkable things the reads of the last day named (rtoks), oldest first in RL; EK: the k holds.
  # Per site (s the reply, p a report op), a cause told with nothing read: HC how often it was sent back this turn,
  # RH a source read came after the first time, HS it is settled, HW its words; EHC, ERH, EHS, EHW: before the last turn end.
  # The person's next message ends them and what was asked once for his last one (c s, c p): his answer to it is a new one.
  # Updates before the looking is done (lib/readback-interim.ts): RUN how many went out in a row since the person last
  # wrote or a reply told something else ("c n": this turn's was counted, so a turn another hook held counts once);
  # IH how often this turn's reply was held for it, EIH before the last turn end.
  # QF: what the person's messages of this turn asked ("a" lines: lib/readback-no-answer.ts), QW the last question's
  # words; EQF, EQW: before the last turn end; AL: the "a" lines of the last day.
  hzero(); hsave()
  HL = 0; HLA = 0; IH = 0; EIH = 0; RUN = 0; NW = 0; LR = 0; LU = 0; RA = 0; PA = 0; PK = 0; BY = 0; PE = 0; LE = 0; NA = 0; NT = " "; LV = 0; RV = 0; RN = 0; NE = 0; NTE = " "; ES = 0; EP = 0; RTS = " "; NR = 0; NKL = 0; EK = ""; HEARD = " "; NP = 0; NO = 0; NPT = 0; PBY = 0; ASKED = " "; NQ = 0; NZ = 0; LM = 0; DM = 0; RO = 0; ERO = 0; RDY = 0; QF = ""; QW = ""; EQF = ""; EQW = ""; NAL = 0; LOADED = 1
  while ((getline line < F) > 0) {
    BY += length(line) + 1
    split(line, f, "\t")
    if (f[1] == "w") { NW++; WID[NW] = f[2]; WAT[NW] = f[3] + 0; WK[NW] = f[4]; WS[NW] = f[5]; WN[NW] = f[6]; WT[NW] = f[7]; WL[NW] = f[8] }
    else if (f[1] == "d") DN[f[2]] = 1
    else if (f[1] == "x") TOLD[f[2], f[3]] = 1
    else if (f[1] == "t") { if (f[2] + 0 > LR) LR = f[2] + 0; RA = 1; RV = 1; RN = 1; hread() }
    # (LM, DM: the newest read of a source, no look at Walnut's own lists, and whether one came since the message that
    # started the turn: what a decision put to the user rests on.)
    else if (f[1] == "m") { if (f[2] + 0 > LM) LM = f[2] + 0; DM = 1 }
    # (RO: a read outside the machine since the message that started the turn; ERO: before the last turn end.)
    else if (f[1] == "o") RO = 1
    else if (f[1] == "y") RDY += f[2]
    else if (f[1] == "z" && NOW - f[2] < KNOWNSECS) ZL[++NZ] = line
    else if (f[1] == "Z") for (ik = 1; ik <= NZ; ik++) { split(ZL[ik], hp, "\t"); if (hp[3] == f[3]) ZL[ik] = "" }
    else if (f[1] == "u" || f[1] == "U") { if (!PA) { QF = ""; QW = "" } LU = f[2] + 0; RA = f[1] == "U" && LR > LU; DM = f[1] == "U" && LM > LU; delete CT["d"]; PA = 1; PK = 1; LE = 0; RO = 0; RDY = 0; HL = 0; HLA = 0; IH = 0; RUN = 0; delete CT["s"]; delete CT["p"]; hzero() }
    else if (f[1] == "v" || f[1] == "V") { PK = 1; LE = 0; LV = f[2] + 0; RV = f[1] == "V" && LR > LV; if (!PA) { if (!NA) { RN = RV; DM = f[1] == "V" && LM > LV; RO = 0; RDY = 0 } NA = 1; NT = fit(NT f[3] " ") } }
    else if (f[1] == "e") { PE = PA; NE = NA; NTE = NT; ES = ("s" in CT); EP = ("p" in CT); EK = ("ks" in CT) ("kp" in CT) ("n" in CT) ("d" in CT) ("rs" in CT) ("rp" in CT) ("gs" in CT) ("gp" in CT) ("a" in CT) ("us" in CT) ("up" in CT) ("os" in CT) ("op" in CT); EQF = QF; EQW = QW; QF = ""; QW = ""; EIH = IH; IH = 0; ERO = RO; RO = 0; delete CT; PA = 0; NA = 0; NT = " "; PK = 1; LE = 1; HL = 0; HLA = 0; hsave(); hzero() }
    else if (f[1] == "c") CT[f[2]] = 1
    else if (f[1] == "a") { if (NOW - f[2] < KNOWNSECS) AL[++NAL] = line; if (PA && f[2] + 0 >= LU) { QF = QF f[3]; if (index(f[3], "q")) QW = f[4] } }
    else if (f[1] == "h") { HC[f[2]] = f[4] + 0; RH[f[2]] = f[5] + 0; HS[f[2]] = f[6] + 0; HW[f[2]] = f[7] }
    else if (f[1] == "g") { HS[f[2]] = 1; EHS[f[2]] = 1 }
    else if (f[1] == "l") { HL = f[2] + 0; HLA = f[3] + 0 }
    else if (f[1] == "i") IH = f[2] + 0
    else if (f[1] == "n") RUN = f[2] + 0
    else if (f[1] == "r" && NOW - f[2] < KNOWNSECS) { RTS = RTS f[3] " "; RL[++NR] = line }
    # (KL: the ids a task's own message named, for a message to that task: peerknown().)
    else if (f[1] == "k" && NOW - f[2] < KNOWNSECS) KL[++NKL] = line
    # (PT, SEENP: the links and files the reads of the last day asked for ("p", PL) or showed ("P", OL); ASKED: the
    # decisions asked about in it.)
    else if ((f[1] == "p" || f[1] == "P") && NOW - f[2] < KNOWNSECS) { if (f[1] == "p") PL[++NP] = line; else OL[++NO] = line; PT[++NPT] = " " f[3] " "; PBY += length(line); nk = split(f[3], hk, " "); for (ik = 1; ik <= nk; ik++) SEENP[hk[ik]] = 1 }
    else if (f[1] == "q" && NOW - f[2] < KNOWNSECS) { ASKED = ASKED f[3] " "; QL[++NQ] = line }
    # (HEARD: the ids heard from, the newest last; HTM its time, HRT when its newest report was made (the third part of
    # its entry, else the line's own time), HST that report was a task's status read by its id ("t"), HFC and HFN what
    # its words carried.)
    else if (f[1] == "s" && NOW - f[2] < KNOWNSECS) { nk = split(f[3], hk, " "); for (ik = 1; ik <= nk; ik++) { split(hk[ik], hp, ":"); kk = hp[1]; jk = index(HEARD, " " kk " "); if (jk) HEARD = substr(HEARD, 1, jk) substr(HEARD, jk + length(kk) + 2); HEARD = HEARD kk " "; if (f[2] + 0 > HTM[kk]) HTM[kk] = f[2] + 0; if ((hp[3] != "" ? hp[3] : f[2]) + 0 >= HRT[kk]) { HRT[kk] = (hp[3] != "" ? hp[3] : f[2]) + 0; HST[kk] = index(hp[2], "t") > 0 } if (index(hp[2], "c")) HFC[kk] = 1; if (index(hp[2], "n")) HFN[kk] = 1 } }
  }
  close(F)
}
# The turn the last turn end closed goes on (another Stop hook held it, or a tool call came after it).
function goon() { PA = PE; NA = NE; NT = NTE; if (ES) CT["s"] = 1; if (EP) CT["p"] = 1; if (substr(EK, 1, 1) == "1") CT["ks"] = 1; if (substr(EK, 2, 1) == "1") CT["kp"] = 1; if (substr(EK, 3, 1) == "1") CT["n"] = 1; if (substr(EK, 4, 1) == "1") CT["d"] = 1; if (substr(EK, 5, 1) == "1") CT["rs"] = 1; if (substr(EK, 6, 1) == "1") CT["rp"] = 1; if (substr(EK, 7, 1) == "1") CT["gs"] = 1; if (substr(EK, 8, 1) == "1") CT["gp"] = 1; if (substr(EK, 9, 1) == "1") CT["a"] = 1; if (substr(EK, 10, 1) == "1") CT["us"] = 1; if (substr(EK, 11, 1) == "1") CT["up"] = 1; if (substr(EK, 12, 1) == "1") CT["os"] = 1; if (substr(EK, 13, 1) == "1") CT["op"] = 1; QF = EQF; QW = EQW; if (EIH > IH) IH = EIH; if (ERO) RO = 1; hback() }
# The cause holds of the two sites: none; kept as the ones before a turn end; back from them (a hold after the turn
# end counts on from them, so it wins); a source read came after them.
function hzero(   i, x) { for (i = 1; i <= 2; i++) { x = substr("sp", i, 1); HC[x] = 0; RH[x] = 0; HS[x] = 0; HW[x] = "" } }
function hsave(   i, x) { for (i = 1; i <= 2; i++) { x = substr("sp", i, 1); EHC[x] = HC[x]; ERH[x] = RH[x]; EHS[x] = HS[x]; EHW[x] = HW[x] } }
function hback(   i, x) { for (i = 1; i <= 2; i++) { x = substr("sp", i, 1); if (EHC[x] > HC[x]) { HC[x] = EHC[x]; RH[x] = ERH[x]; HS[x] = EHS[x]; HW[x] = EHW[x] } } }
function hread(   i, x) { for (i = 1; i <= 2; i++) { x = substr("sp", i, 1); if (HC[x]) RH[x] = 1; if (EHC[x]) ERH[x] = 1 } }
# The report ops a shell command calls: how many (NOPS), and whether each is a message to a task (PEERALL). One the user
# reads, chained after a task_send, is judged as what he reads: the command's words are judged together.
function peerops(t,   o) {
  NOPS = 0; PEERALL = 1
  while (match(t, REPORTCLI)) { o = substr(t, RSTART, RLENGTH); t = substr(t, RSTART + RLENGTH); sub(/ $/, "", o); sub(/^.* /, "", o); NOPS++; if (o !~ PEEROPRE) PEERALL = 0 }
}
# The things in t one read checks, lowercased, space-separated: commits (7 to 40 hex digits, no part
# of a longer id; not 8, the length of a task id's short form), approvals (apr-...), and with fl a flag's
# snake_case id (a name with no word for a flag next to it is code: WALNUT_TASK_DIR is a folder's name, 2026-12-22).
# At most n. (A TestFlight build is testflight-<number>.)
function rtoks(t, fl, n,   ws, nw, i, w, out, c) {
  t = tolower(substr(t, 1, 60000)); gsub(/[^0-9a-z_.-]+/, " ", t)
  out = " "; c = 0; nw = split(t, ws, " ")
  for (i = 1; i <= nw && c < n; i++) {
    w = ws[i]; sub(/[.]+$/, "", w); sub(/^[.]+/, "", w)
    if (!((length(w) >= 7 && length(w) <= 40 && length(w) != 8 && w ~ /^[0-9a-f]+$/ && w ~ /[0-9]/ && w ~ /[a-f]/) || w ~ /^apr-[0-9a-z_-]+$/ || (fl &&w ~ /^[a-z]+(_[a-z0-9]+)+$/))) continue
    if (!index(out, " " w " ")) { out = out w " "; c++ }
  }
  return substr(out, 2, length(out) - 2)
}
# Flag ids in t: a snake_case word right next to a word for a flag ("the flag chat_glass_edges",
# "threads_card_full switch"); any other snake_case word is code. Each with a space before it.
function flagtoks(t,   r, m, out) {
  out = ""; r = t
  while (match(r, "(" FLAGRE ")[^a-z0-9_]?[^a-z0-9_]?[^a-z0-9_]?[^a-z0-9_]?[a-z]+(_[a-z0-9]+)+")) { m = substr(r, RSTART, RLENGTH); r = substr(r, RSTART + RLENGTH); sub(/^.*[^a-z0-9_]/, "", m); out = out " " m }
  r = t
  while (match(r, "[a-z]+(_[a-z0-9]+)+[^a-z0-9_]?[^a-z0-9_]?[^a-z0-9_]?[^a-z0-9_]?(" FLAGRE ")")) { m = substr(r, RSTART, RLENGTH); r = substr(r, RSTART + RLENGTH); match(m, /^[a-z]+(_[a-z0-9]+)+/); out = out " " substr(m, 1, RLENGTH) }
  return out
}
# A thing a read of the last day named. A commit is one in any length: "1d5de81" and "1d5de8164e2f..."
# are one when one starts the other.
function known(t,   ws, nw, i) {
  if (index(RTS, " " t " ")) return 1
  if (t !~ /^[0-9a-f]+$/) return 0
  nw = split(RTS, ws, " ")
  for (i = 1; i <= nw; i++) if (length(ws[i]) >= 7 && ws[i] ~ /^[0-9a-f]+$/ && (index(ws[i], t) == 1 || index(t, ws[i]) == 1)) return 1
  return 0
}
# A read: it counts for this turn, with the checkable things it named, asked or answered. With o, no
# source read: only what a Walnut op returned for the session's own call (2026-12-08: the content hash
# memory_write returned, passed on, was held as unread).
# A read of TestFlight or its builds read each build number in it (testflight-236; 12-08: an App Store
# Connect builds read that never said "TestFlight").
function readt(s, ti, o,   r, x, t) {
  if (!o) print "t\t" NOW "\nm\t" NOW (AGID != "" ? "\nz\t" NOW "\t" AGID : "") >> F
  callbody(s, ti); t = BRESP; r = (o ? "" : BIN) " " t
  # (The build numbers of what it returned: a query that names a build reads nothing by itself.)
  x = ""; if (tolower(r) ~ /testflight|appstoreconnect|asc_api|builds/) { while (length(x) < 1000 && match(t, /[0-9][0-9]+/)) { x = x " testflight-" substr(t, RSTART, RLENGTH); t = substr(t, RSTART + RLENGTH) } }
  keepr(rtoks(r, r ~ /experiment|flag/, 100) x)
}
# The checkable things a read named (x), kept: ids (commits, approvals, builds) on one line, the words of flags on a
# line of their own, marked "f": the turn's end keeps each kind to its own size (lib/readback-report-ops.ts
# READ_IDS_KEPT_BYTES).
function keepr(x,   n, kl, i, a, b) {
  n = split(x, kl, " "); a = ""; b = ""
  for (i = 1; i <= n; i++) { if (kl[i] ~ /^[a-z]+(_[a-z0-9]+)+$/) b = b " " kl[i]; else a = a " " kl[i] }
  if (a != "") print "r\t" NOW "\t" substr(a, 2, 3500) >> F
  if (b != "") print "r\t" NOW "\t" substr(b, 2, 3500) "\tf" >> F
}
# The ids a write's own answer names, known from now on: without those its arguments named and the lines of a failure.
function ownout(s, ti,   t, n, ls, i, x, a, nk, kl, out) {
  # (Each field of the answer starts a line: a failure printed first stands right after "stdout":".)
  callbody(s, ti); t = substr(BRESP, 1, 60000); gsub(/"[a-z_]+"[ \t]*:[ \t]*"/, "\n", t); n = split(t, ls, "\n"); t = ""
  for (i = 1; i <= n && i <= 400; i++) if (tolower(ls[i]) !~ OWNFAILRE) t = t " \n" ls[i]
  gsub(/[.][.]+/, " ", t)
  x = rtoks(t, t ~ /experiment|flag/, 100); a = " " rtoks(BIN, 1, 100) " "; nk = split(x, kl, " "); out = ""
  for (i = 1; i <= nk; i++) if (!index(a, " " kl[i] " ")) out = out " " kl[i]
  keepr(out)
}
# A call's arguments and its answer, decoded once: BIN and BRESP.
function callbody(s, ti,   p) { if (BSET) return; BSET = 1; BIN = dec(ti); p = index(s, "\"tool_response\":"); BRESP = p ? dec(substr(s, p, LIM)) : "" }
# The links and evidence files t names (lib/readback-kinds.ts EVIDENCE_FILE), lowercased, with a space
# before and after each, at most n of each: a link without its scheme, query and closing slash, a file by its name.
# With own, only a file named with its folder: a pointer to it, not a word about it.
function places(t, n, own,   out, c, d, ws, nw, i, w, m) {
  # (Word by word, each read once: a 60 KB word costs one look.)
  out = " "; c = 0; d = 0; nw = split(tolower(substr(t, 1, LIM)), ws, /[^0-9a-z_.~%@:\/+=,-]+/)
  for (i = 1; i <= nw && (c < n || d < n); i++) {
    w = ws[i]; if (length(w) < 5 || length(w) > 400 || !index(w, ".")) continue
    sub(/[.,:\/=+-]+$/, "", w)
    if (match(w, /https?:\/\//)) {
      m = substr(w, RSTART + RLENGTH); sub(/^www[.]/, "", m)
      if (c < n && length(m) > 3 && length(m) <= 200 && !index(out, " " m " ")) { out = out m " "; c++ }
    }
    else if (own && !index(w, "/")) continue
    m = w; sub(/^.*\//, "", m)
    if (d < n && m ~ FILEWRE && !index(out, " " m " ")) { out = out m " "; d++ }
  }
  return out
}
# What a call of this session's own read: the links and files a decision put to the user may name, each kept once.
# how 0, a read: what it asked for (a "p" line) and what it showed (a "P" line; past PLBIG bytes of them, not kept);
# 1, a tool that writes a file: that file; 2, a write: what its answer shows (the link it made). A message sent, a
# note written and another task's words show nothing: no call of this is made for them.
function seen(s, ti, how,   x) {
  if (how == 1) { x = places("/" dec(rawval(ti, "file_path")), PLMAX, 0); if (x == " ") return }
  if (!LOADED) load()
  if (how == 1) { keep("p", x); return }
  callbody(s, ti)
  if (how == 2) { keep("p", places(BRESP, PLMAX, 0)); return }
  keep("p", places(BIN, PLMAX, 0)); if (PBY <= PLBIG) keep("P", places(BRESP, PLMAX, 0))
}
function keep(ty, x,   n, kl, i, out) {
  n = split(x, kl, " "); out = ""
  for (i = 1; i <= n; i++) if (!(kl[i] in SEENP)) { SEENP[kl[i]] = 1; out = out (out == "" ? "" : " ") kl[i] }
  if (out != "") print ty "\t" NOW "\t" out >> F
}
# A link or a file a read of the last day asked for or showed; a link also when one below it was.
function seenplace(m,   i) {
  if (m in SEENP) return 1
  for (i = 1; i <= NPT; i++) if (index(PT[i], " " m "/")) return 1
  return 0
}
# A Walnut op: a source read; a read of another's words (a task's report, a thread: a relay, never a read of
# what it names); a read of Walnut's own state (a source read for this turn, naming nothing read); or the
# receipt of the session's own write. Any other op (a send, a move) reads nothing. An op that writes with some
# actions and reads with others is a state read by its reading actions (ar: its arguments). (A report longer than
# LIM is read at its end too, for its time and for what it carried: the rows of a conversation stand oldest first.)
function wop(s, ti, op, ar,   p, x, a, f, lv) { if (op ~ WSRC) { readt(s, ti); seen(s, ti, 0) } else if (op ~ WRELAY) { p = index(s, "\"tool_response\":"); if (p) { x = 0; f = ""; lv = 0; if (length(s) - p >= LIM) { f = dec(substr(s, length(s) - LIM + 1)); x = reportat(f); lv = ORLIVE; f = carries(f) } p = dec(substr(s, p, LIM)); a = reportat(p); if (a > x) { x = a; lv = ORLIVE } p = carries(p); heard(dec(rawval(ar, "id")), p (index(f, "c") && !index(p, "c") ? "c" : "") (index(f, "n") && !index(p, "n") ? "n" : "") (lv ? "t" : ""), x) } return } else if (op ~ WSTATE || (op " " dec(rawval(ar, "action"))) ~ WACT) print "t\t" NOW >> F; else if (op ~ /write|create|save|edit|set|post|send/) readt(s, ti, 1) }
# What a message or a report carried, as a source line may pass it on: c a cause, n a number.
function carries(t,   f) {
  t = tolower(substr(t, 1, LIM)); f = ""
  if (causeof(cut(cut(t, "\140\140\140", "\140\140\140"), "\140", "\140")) != "") f = "c"
  if (t ~ NUMRE) f = f "n"
  return f
}
# A task or session whose words reached this session (id: its id as written, its first 8 characters are kept), with
# what they carried: a source line may name it for a day, for what they carried (words that carried neither a cause
# nor a number speak for nothing, and still say when the task last reported: lib/readback-old-report.ts). at: when
# the report was made, for one read by its id that says so; else now.
function hid(id) { id = tolower(id); sub(/^[^0-9a-z]+/, "", id); id = substr(id, 1, 8); return length(id) == 8 && id ~ /^[0-9a-z]+$/ ? id : "" }
function heard(id, f, at) { id = hid(id); if (id != "") print "s\t" NOW "\t" id ":" f ":" (at ? at : NOW) >> F }
# A message to a task (ti: the call's arguments, as written) may name what that task's own message named: told to
# the task it came from, a commit is no report its reader takes as checked (2026-12-22: a reply to a worker about
# the commit that worker had just reported was held as a commit nothing read). By the task or session the message
# goes to ("to"; "id" of task_start, task_move, task_switch_engine and task_transfer; "task" of org_send) or the
# request it answers ("in_reply_to"); a name or a short prefix matches nothing. Not for a decision made in his place
# (DQ): another task's words show nothing it can rest on. Nor in a shell command with more than one report op: the ids
# would be known to each of them.
function peerknown(ti,   x, y, p, ks, i, f, n, kl, j) {
  ks = " "; n = split("to id task task_id", kl, " "); for (i = 1; i <= n; i++) { x = hid(dec(rawval(ti, kl[i]))); if (x != "") ks = ks x " " }
  p = index(ti, "\"in_reply_to\""); y = p ? substr(ti, p + 13, 600) : ""
  if (match(y, /^[ \t]*:[ \t]*\[[^]]*\]/) || match(y, /^[ \t]*:[ \t]*"[^"]*"/)) y = substr(y, 1, RLENGTH); else y = ""
  while (match(y, /rq-[0-9a-f]+/)) { ks = ks substr(y, RSTART, RLENGTH) " "; y = substr(y, RSTART + RLENGTH) }
  if (ks == " ") return
  for (i = 1; i <= NKL; i++) { split(KL[i], f, "\t"); n = split(f[3], kl, " "); for (j = 1; j <= n; j++) if (index(ks, " " kl[j] " ")) { RTS = RTS f[4] " "; break } }
}
function open_(i, site) { return !(WID[i] in DN) && !((WID[i], site) in TOLD) && NOW - WAT[i] < OPENSECS }
function ago(d) { return d < 120 ? int(d) " s ago" : int(d / 60) " min ago" }
function label(c) { gsub(/[^ -~]+/, " ", c); gsub(/[ \t]+/, " ", c); sub(/^ /, "", c); return length(c) > 90 ? substr(c, 1, 87) "..." : c }

# A tool call ended.
# A call tries a place outside the machine (lib/readback-cant-read.ts OUTSIDE_READ_COMMAND): tn its tool, op its Walnut
# op, srv its MCP server, cmd its command.
function outside(tn, op, srv, cmd) { return tn ~ OUTTOOL || srv != "" || op ~ SRCREAD || op ~ PASSCMD || (cmd != "" && cmd ~ OUTCMDRE) }
# A call that failed (PostToolUseFailure: a command that exited non-zero, a tool that errored) is no source read and
# closes no write, but one that tried a place outside the machine was a try: a "cannot read" after it may say so in its
# own words (lib/readback-cant-read.ts). The call is read as post() reads it (callof).
function failedcall(s) { if (callof(s) == "" && outside(CTN, COP, CSRV, CCMD == "" ? "" : substr(noheredoc(CCMD), 1, 20000))) print "o\t" NOW >> F }
# A call as post() reads it: CTN its tool, CTI its input, COP its Walnut op, CAR the op's arguments, CCMD its command
# (a Walnut op through the CLI: the shell around it only, when that writes outside), CSRV its MCP server, CNAME its
# MCP tool. Returns "nosrc" (bookkeeping, no read), "wop" (a Walnut op of its own kind), "none" (a pass-through with no
# command seen) or "" (a read or a write of a command, an MCP tool or a Walnut source read).
function callof(s,   p, x, sh) {
  CTN = dec(rawval(s, "tool_name")); CTI = toolinput(s); CCMD = ""; CSRV = ""; CNAME = ""; COP = ""; CAR = ""
  if (CTN ~ /^mcp__walnut__/) { COP = substr(CTN, 14); CAR = CTI }
  else if (CTN ~ /^mcp__/) { CSRV = CTN; sub(/__[^_]+(_[^_]+)*$/, "", CSRV); CNAME = substr(CTN, length(CSRV) + 3) }
  else if (CTN == "Bash") {
    CCMD = dec(rawval(CTI, "command"))
    # A Walnut op run through the CLI is that op, its arguments after its name: the same as through MCP.
    # The shell around it (before it, and after its quoted JSON: "&& git push") is still a command: one
    # that writes outside is that write.
    if (match(CCMD, /(^|[^A-Za-z0-9_-])walnut +tools +call +[a-z_]+/)) {
      p = RSTART; COP = substr(CCMD, p, RLENGTH); sub(/^.* /, "", COP); CAR = substr(CCMD, p + RLENGTH); x = CAR; gsub(/'[^']*'/, "", x)
      sh = substr(CCMD, 1, p) (match(x, /&&|[|;]/) ? substr(x, RSTART) : ""); if (kindof(noheredoc(sh)) != "") { COP = ""; CCMD = sh } else CCMD = ""
    }
  }
  else if (CTN ~ NOSRCTOOL) return "nosrc"
  if (COP != "") {
    # (Its command as JSON, or as the CLI's --command flag; one in a file (@args.json) is not seen: no read.)
    if (COP ~ PASSCMD) { CCMD = dec(rawval(CAR, "command")); if (CCMD == "" && CAR ~ /--command/) CCMD = CAR; if (CCMD == "") return "none" }
    else if (COP == PASSMCP) { CSRV = "host " dec(rawval(CAR, "server")); CNAME = dec(rawval(CAR, "tool")) }
    else if (COP !~ SRCREAD) return "wop"
  }
  return ""
}
# Which subagent made this call ("" for the session itself). A background one reads in the turn that started it, and
# its answer comes as the next turn's message: its reads ("z") count for that turn (agentread(), 2026-12-22: a lead that
# had a subagent read a cause was held for reading nothing). Its id is the notification's <task-id>.
function agentof(s,   i, a) { i = index(s, "\"agent_id\""); if (!i || i > index(s, "\"tool_input\"")) return ""; a = rawval(s, "agent_id"); gsub(/[^A-Za-z0-9_-]/, "", a); return a }
# Whether d carries the end of a subagent that read a source in the last day. Its reads count once ("Z"): one sent
# another message ends again under the same id, and counts then only for what it read since.
function agentread(d,   ids, line, f, r, had, i) {
  ids = " "; r = 0
  while (match(d, /<task-id>[A-Za-z0-9_-]+<\/task-id>/)) { ids = ids substr(d, RSTART + 9, RLENGTH - 19) " "; d = substr(d, RSTART + RLENGTH) }
  if (ids == " ") return 0
  while ((getline line < F) > 0) if (line ~ /^[zZ]\t/) { split(line, f, "\t"); if (index(ids, " " f[3] " ")) { if (f[1] == "Z") delete had[f[3]]; else if (NOW - f[2] < KNOWNSECS) had[f[3]] = 1 } }
  close(F); for (i in had) { r = 1; print "Z\t" NOW "\t" i >> F }
  return r
}
function post(s,   tn, ti, op, cmd, srv, name, sn, k, id, low, rn, i, j, nt, parts, hit, tk, pw, ar, c) {
  c = callof(s); tn = CTN; ti = CTI; op = COP; ar = CAR; cmd = CCMD; srv = CSRV; name = CNAME
  if (c == "nosrc") { seen(s, ti, 1); return }
  if (c == "none") return
  # (A read of where his rules are kept is kept for the rule check of this turn: lib/readback-his-rule.ts.)
  if (c == "wop") { if (op ~ HROPRE) keeprd(s, 1); else if (op ~ WSRC || op ~ WRELAY) keeprd(s, 0); wop(s, ti, op, ar); return }
  low = tolower(cmd != "" ? cmd : dec(ti))
  k = ""
  if (cmd != "") { cmd = substr(noheredoc(cmd), 1, 20000); if (cmd !~ /(^|[^A-Za-z0-9_-])walnut +tools +call /) k = kindof(cmd) }
  else if (name != "") { sn = snake(name); if (sn ~ MCPW) k = "mcp" }
  if (k != "") {
    id = dec(rawval(s, "tool_use_id")); gsub(/[^A-Za-z0-9_-]/, "", id); if (id == "") id = NOW "-" length(s)
    # What the write's own output names (the commit a land or a merge made, the build a deploy printed) the session has
    # seen: named once it is known, as a Walnut op's receipt is (2026-12-22: a session's own land, told with its
    # commit, was held some 20 times a day as a commit nothing read). No source read: the write is still to be read back.
    # Not what its own arguments named (an answer that repeats them shows nothing), nor a line that says it failed.
    ownout(s, ti)
    # A write whose own command reads it back after it (push && ls-remote) needs no more.
    if (k != "mcp" && (rb(k, substr(cmd, KEND)) || confirmed(k, s))) return
    tk = tokens(low); if (k == "git_push") { pw = pushwords(cmd); tk = tk (tk != "" && pw != "" ? " " : "") pw }
    # One short line: appends of parallel calls stay whole (a write of under 4 KB is atomic).
    seen(s, ti, 2)
    print "w\t" id "\t" NOW "\t" k "\t" substr(srv, 1, 200) "\t" (k == "mcp" ? substr(nouns(sn), 1, 300) : "") "\t" tk "\t" label(cmd != "" ? cmd : name) >> F
    printf "{\"hookSpecificOutput\":{\"hookEventName\":\"PostToolUse\",\"additionalContext\":\"%s\"}}\n", jesc("Walnut readback: that call wrote outside this machine (" what(k, srv) "). A success line is no proof: read it back at the source (" hint(k) ") before you say it happened, or say it is not read back.")
    return
  }
  # A read: it counts for this turn, and closes each open write it reads back. ("o": it tried a place outside the
  # machine, lib/readback-cant-read.ts OUTSIDE_READ_COMMAND.)
  readt(s, ti)
  if (outside(tn, op, srv, cmd)) print "o\t" NOW >> F
  load()
  seen(s, ti, 0)
  # (A file the session wrote itself is none of his rules.)
  if (tn !~ /^(Write|Edit|MultiEdit|NotebookEdit)$/) keeprd(s, tolower(cmd != "" ? cmd : tn == "Read" ? dec(rawval(ti, "file_path")) : "") ~ HRFILERE)
  if (name != "") { sn = snake(name); rn = nouns(sn) }
  for (i = 1; i <= NW; i++) {
    if (WID[i] in DN) continue
    # A write that named ids, links or a branch is read back only by a call that names one of them.
    hit = 0; nt = split(WT[i], parts, " ")
    for (j = 1; j <= nt && !hit; j++) if (parts[j] != "" && index(low, parts[j])) hit = (WK[i] != "git_push" || rb(WK[i], cmd))
    if (!hit && !nt && WK[i] == "mcp" && srv != "" && srv == WS[i] && shares(WN[i], rn)) hit = 1
    if (!hit && !nt && WK[i] != "mcp" && cmd != "" && rb(WK[i], cmd)) hit = 1
    if (hit) { print "d\t" WID[i] >> F; DN[WID[i]] = 1 }
  }
}

# The words of text claim what this session has not checked: the reason, or "".
# Text with each span from a to b taken out (an unclosed one to the end).
# With k, quotes: an id in quotes ("1d5de81") and an attribute's value (latest="...", the session's own
# card line) stay, and a quote left open or one that runs past a JSON field's end keeps the rest (a
# title's 5" is no quote of the text after it).
function cut(t, a, b, k,   i, j, out, g, v) {
  out = ""
  while ((i = index(t, a)) > 0) {
    v = substr(t, i - 1, 1) == "="
    out = out substr(t, 1, i - 1) " "; t = substr(t, i + length(a)); j = index(t, b); g = substr(t, 1, j - 1)
    if (k && (!j || g ~ /[^\\]"/)) break
    if (!j) { t = ""; break }
    if (k && (v || g ~ /^[0-9A-Za-z_.:#-]*$/)) out = out g " "
    t = substr(t, j + length(b))
  }
  return out t
}
# The number at s (l long) in t, read whole: the digits before and after the match too ("40%", not "0%").
function numtext(t, s, l,   a, e) {
  a = s; while (a > 1 && substr(t, a - 1, 1) ~ /[0-9.,]/) a--
  e = s + l; while (substr(t, e, 1) ~ /[0-9]/ || (substr(t, e, 1) ~ /[.,]/ && substr(t, e + 1, 1) ~ /[0-9]/)) e++
  return substr(t, a, e - a)
}
# A number's key: what it is (% a share, $ money, r a ratio, w in words, empty for bare digits) and its
# digits ("$59.00" and "$59" are one; "$40" and "40%" are two; "3 in 10" keeps both).
function nkey(m,   c, d, out) {
  if (m !~ /[0-9]/) { gsub(/[ \t-]/, "", m); return "w:" m }
  c = m ~ /%|percent/ ? "%" : m ~ CURRE ? "$" : m ~ / (in|out of) / ? "r" : ""
  out = ""
  while (match(m, /[0-9][0-9.,]*/)) {
    d = substr(m, RSTART, RLENGTH); m = substr(m, RSTART + RLENGTH)
    gsub(/,/, "", d); sub(/[.]+$/, "", d); if (d ~ /[.]/) sub(/[.]?0+$/, "", d)
    out = out (out == "" ? "" : "/") d
  }
  return c ":" out
}
# The numbers a text carries, as keys: each number it states, and runs of digits as bare ones. The stated ones
# first, NCLAIMS different ones: they are what a relay is checked against (2026-12-15: a fleet report of some
# hundred shares kept the first 60, behind 60 runs of digits of its timestamps).
# (nkey runs match() itself: each loop keeps its place first.)
function nums(t,   out, n, r, k, a, b, c) {
  out = ""; n = 0; r = t
  while (n < NCLAIMS && c++ < NREADS && match(r, NUMRE)) { a = RSTART; b = RLENGTH; k = nkey(numtext(r, a, b)); r = substr(r, a + b); if (!index(out " ", " " k " ")) { out = out " " k; n++ } }
  # (A share's digits are no bare number: "40% off" carries no "$40".)
  n = 0; r = t
  while (n < NBARE && match(r, /[0-9][0-9.,]*/)) { a = RSTART; b = RLENGTH; k = nkey(substr(r, a, b)); r = substr(r, a + b); if (r !~ /^ ?(%|percent)/ && !index(out " ", " " k " ")) out = out " " k; n++ }
  out = fit(out " "); return substr(out, 2, length(out) - 2)
}
# Number keys, each with a space after it, cut to NTMAX with no half key at the end.
function fit(ks) { if (length(ks) > NTMAX) { ks = substr(ks, 1, NTMAX); sub(/[^ ]*$/, "", ks) } return ks }
# A number the notices carried: the same, or money given as bare digits there ("copay 30" -> "$30").
function carried(k) { return index(NT, " " k " ") || (k ~ /^[$]:[0-9.]+$/ && index(NT, " " substr(k, 2) " ")) }
# The sentence around the span at a (b long) in t; SPRE and SPOST: its words before and after the span; SPREV: the
# sentence before it; SQ: it is a
# plain question about the span: it ends in a question mark, starts as an English question or ends as a Chinese
# one with no comma or dash after the span, and is not rhetorical.
function sentence(t, a, b,   e) {
  SPRE = substr(t, a > 300 ? a - 300 : 1, a > 300 ? 300 : a - 1)
  # (A line's end after a full stop is an end too: the part between them is no sentence.)
  SPREV = ""; while (match(SPRE, CENDRE)) { e = substr(SPRE, 1, RSTART - 1); if (e ~ /[^ \t\r\n]/) SPREV = e; SPRE = substr(SPRE, RSTART + RLENGTH) }
  SPOST = substr(t, a + b, 300); e = ""
  if (match(SPOST, CENDRE)) { e = substr(SPOST, RSTART, RLENGTH); SPOST = substr(SPOST, 1, RSTART - 1) }
  SQ = ((e ~ /[?]/ || index(e, QM) > 0) && (SPRE ~ QSTARTRE || (SPOST ~ QENDRE && SPOST !~ QBREAKRE)) && SPRE !~ RHETRE)
  return SPRE substr(t, a, b) SPOST
}
# The bytes of a reply beside Walnut's tags and white space.
function plen(t) { gsub(/<\/?(walnut-[a-z-]+|task-ref)[^>]*>/, " ", t); gsub(/[ \t\r\n]+/, "", t); return length(t) }
# The last near bytes of t.
function tail(t, near,   n) { n = length(t) - near + 1; return substr(t, n > 1 ? n : 1) }
# t without the bytes of a character cut at its end.
function whole(t,   n, k, c) {
  n = length(t); k = 0
  while (k < 3 && n > k && (c = substr(t, n - k, 1)) >= "\200" && c < "\300") k++
  c = substr(t, n - k, 1)
  return (c >= "\300" && k + 1 < (c >= "\360" ? 4 : c >= "\340" ? 3 : 2)) ? substr(t, 1, n - k - 1) : t
}
# The first cause the prose gives as its own ("" when none, or past its first MATCHMAX cause words), by the words
# right next to the cause word (src/lib/readback-kinds.ts, above CAUSE_NOT_KNOWN), with its next SHOW bytes. TB: a sentence that reports the
# session's earlier words was taken back.
function causeof(p,   r, off, a, b, s, w, c, x, y, z) {
  r = p; off = 0; TB = 0
  while (c++ < MATCHMAX && match(r, CAUSERE)) {
    a = RSTART; b = RLENGTH
    # The character a word's "(^|[^a-z])" took belongs to the words before it.
    z = substr(r, a, 1); y = substr(r, a + 1, 1); if ((z < "a" || z > "z") && y >= "a" && y <= "z") { a++; b-- }
    w = substr(r, a, b); s = sentence(p, off + a, b); x = 1
    # A cause named as a thing tells one only where one is asserted: after it, at the sentence's next "is" before its
    # first comma (in Chinese after a comma), or right before it.
    if (w ~ NOUNRE) {
      y = SPOST
      if (y !~ ASSERTRE && SPRE !~ ASKBEFORERE) {
        z = y; if (match(z, COMMA2RE)) z = substr(z, 1, RSTART - 1)
        if (match(z, LATERRE)) y = substr(z, RSTART)
        else if (match(y, LATERZHRE)) { y = substr(y, RSTART); sub(COMMARE, "", y) }
      }
      x = (y ~ ASSERTRE && y !~ NOASSERTRE) || (SPRE ~ BEFORERE && SPRE !~ NOBEFORERE)
    }
    if (x && (SQ || SPRE ~ QBEFORERE || cond(tail(SPRE, CONDNEAR)) || SPOST ~ OPENRE || (w ~ WARNRE && SPRE ~ WARNBEFORERE) || (w ~ WHYRE && SPOST ~ WHYOWNRE))) x = 0
    # ("Who caused it is not checked yet", "caused by A, or by B: not known": readback-kinds.ts, above CAUSE_BY_END.)
    if (x && w ~ BYENDRE) {
      z = SPRE; while (match(z, COMMA2RE)) z = substr(z, RSTART + RLENGTH)
      if ((z ~ BYASKRE && SPOST ~ BYUNKRE) || SPOST ~ BYORRE) x = 0
    }
    # (The reason it gives for not having checked: the reason noun opens the sentence after one that says it did not or cannot check, and says it cannot itself.)
    if (x && w ~ OWNWHYRE && SPRE ~ /^[ \t\r\n]*$/ && (SPREV ~ UNCHECKRE || SPREV ~ OWNCANTRE) && SPOST ~ OWNCANTRE) x = 0
    if (x && s ~ SAIDRE && substr(p, off + a + b, BACKBYTES) ~ SAIDBACKRE) { x = 0; TB = 1 }
    if (x) { w = w whole(substr(SPOST, 1, SHOW)); gsub(/[\t\n\r"\\]/, " ", w); return w }
    off += a + b - 1; r = substr(r, a + b)
  }
  return ""
}
# t holds a condition or "whether" with no comma after it.
function cond(t,   n) {
  while (n++ < 4 && match(t, CONDRE)) { t = substr(t, RSTART + RLENGTH); if (t !~ COMMA2RE) return 1 }
  return 0
}
# The prose says a cause is not known: "not known", a guess or a take-back within NEAR bytes of a word for a cause.
function unknownsaid(p,   r, a, b, c, pre) {
  r = p; pre = ""
  while (c++ < MATCHMAX && match(r, CNOUNRE)) {
    a = RSTART; b = RLENGTH
    if (substr(r, a + b, NEAR) ~ BACKRE2 || tail(pre substr(r, 1, a - 1), NEAR) ~ BACKRE2) return 1
    pre = tail(pre substr(r, 1, a + b - 1), NEAR); r = substr(r, a + b)
  }
  return 0
}
# The first sentence of p with a match of are that is no question and, with bre, also matches bre ("" when none).
# rd: a sentence that speaks to its reader is none (an ask of them).
function both(p, are, bre, rd,   r, off, a, b, s, c) {
  r = p; off = 0
  while (c++ < MATCHMAX && match(r, are)) {
    a = RSTART; b = RLENGTH; s = sentence(p, off + a, b)
    if (!SQ && (bre == "" || s ~ bre) && !(rd && s ~ READERRE)) return shown(substr(p, off + a, b) SPOST)
    off += a + b - 1; r = substr(r, a + b)
  }
  return ""
}
# The prose of a text without the numbers a source sentence speaks for (lib/readback-kinds.ts NUMBER_SOURCE_ID):
# fenced code is none, a path in a code span is one, and the code spans go last.
function unsourced(low,   p) {
  p = srcmask(cut(low, "\140\140\140", "\140\140\140"), SRCIDRE, "", 1)
  if (p != "") p = srcmask(p, SRCWHORE, SRCSAYSRE, 0)
  if (p != "") p = srcmask(p, SRCPLACERE, "", 0)
  return cut(p, "\140", "\140")
}
# p with each sentence that names a source (are, with bre in the sentence; idc: an id is checked) blanked, and the
# lines it opens when it ends in a colon, to the next empty line; "" when one speaks for the numbers of the whole
# text. Blanked byte for byte, so the places after it hold, and a code span's marks stay.
# (sentence() sets SPRE, SPOST and SQ: nothing after a call of this reads them.)
function srcmask(p, are, bre, idc,   r, off, a, b, s, c, st, en, x, seg) {
  r = p; off = 0
  while (c++ < MATCHMAX && match(r, are)) {
    a = RSTART; b = RLENGTH
    # (What a word's "([^a-z]|$)" took is no part of it: a full stop there would join the next sentence to this one.)
    while (b > 1 && substr(r, a + b - 1, 1) ~ /[ \t\r\n.!?;:,)]/) b--
    x = substr(r, a, b)
    if (!idc || idok(x)) {
      s = sentence(p, off + a, b)
      if (!SQ && (bre == "" || s ~ bre)) {
        if (s ~ SRCALLRE) return ""
        st = off + a - length(SPRE); en = off + a + b - 1 + length(SPOST)
        if (s ~ SRCOPENSRE) { x = index(substr(p, en + 1), "\n\n"); en = x ? en + x : length(p) }
        seg = substr(p, st, en - st + 1); gsub(/[^\140]/, " ", seg)
        p = substr(p, 1, st - 1) seg substr(p, en + 1)
      }
    }
    off += a + b - 1; r = substr(r, a + b)
  }
  return p
}
# An id of 8 characters, a dash and 4 hex digits has a digit in the 8 and a letter in all ("december-2026" and
# "20261215-1200" are none); the other shapes of NUMBER_SOURCE_ID are ids as they are.
function idok(x) { sub(/^[^0-9a-z<]/, "", x); if (x !~ /^[0-9a-z]+-[0-9a-f]+$/) return 1; return substr(x, 1, 8) ~ /[0-9]/ && x ~ /[a-z]/ }
# The first SHOW bytes of t for a hold's words, without the characters a word's "(^|[^a-z])" took.
function shown(t) {
  sub(/^[ \t\r\n.!?:;*>-]+/, "", t)
  t = whole(substr(t, 1, SHOW)); gsub(/[\t\n\r"\\]/, " ", t); return t
}
# An update before the looking is done (lib/readback-interim.ts): the words by which the reply says the looking still
# goes on (IK "l"), or corrects what it told before (IK "c"); "" when it does neither.
function interim(text,   p, w) {
  p = cut(cut(tolower(text), ${str('\u300c')}, ${str('\u300d')}, 1), ${str('\u201c')}, ${str('\u201d')}, 1)
  p = cut(cut(p, "\140\140\140", "\140\140\140"), "\140", "\140")
  # (A thread card's line is the status, the place for "still working": not words to its reader.)
  gsub(/<\/?(walnut-[a-z-]+|task-ref)[^>]*>/, " ", p)
  IK = "l"; w = both(p, LOOKINGRE, "", 1); if (w == "") w = both(p, WAITSRE, LOOKRE, 1); if (w != "") return w
  IK = "c"; w = both(p, CORRRE, "", 0); if (w == "") w = both(p, EARLIERRE, WRONGRE, 0)
  return w
}
# The session says its own read of the source failed: how, and what it tried.
function failed(s) { return s ~ REFUSEDRE && s ~ NAMEDRE && s !~ SPENTRE }
# What the source lines of a text speak for ("c" its causes, "n" its numbers, "" none): a line that opens with
# "Source:" and names a task or session whose words reached this session (lib/readback-kinds.ts SOURCE_LINE), by
# what those words carried. The id may stand on the next line when the label's own line names nothing.
# (OLDK: the first task it names whose newest report is older than ORSECS, OLDAGE by how much.)
function srcline(low,   r, l, e, nxl, ws, nw, i, k, f) {
  r = low; f = ""; OLDK = ""
  while (match(r, SRCLINERE)) {
    r = substr(r, RSTART + RLENGTH); l = substr(r, 1, 400); e = match(l, /\n|\\n/)
    if (e) { nxl = substr(l, e + RLENGTH); l = substr(l, 1, e - 1); if (l !~ /[0-9a-z]/) { l = nxl; e = match(l, /\n|\\n/); if (e) l = substr(l, 1, e - 1) } }
    gsub(/[^0-9a-z]+/, " ", l); nw = split(l, ws, " ")
    for (i = 1; i <= nw; i++) { k = substr(ws[i], 1, 8); if (length(k) == 8 && index(HEARD, " " k " ")) { if (HFC[k]) f = f "c"; if (HFN[k]) f = f "n"; if (OLDK == "" && NOW - HRT[k] > ORSECS) { OLDK = k; OLDAGE = NOW - HRT[k] } } }
  }
  return f
}
# A command's raw JSON string with each line break of a JSON text inside it (an escaped backslash, then n) as \004:
# dec() makes an escaped backslash a space, which left "blew nI am" where the message had two lines. Pairs are
# read left to right, so an escaped backslash of the inner text (four) stays.
function clinl(x,   i, c, out) {
  out = ""
  while ((i = index(x, "\\\\")) > 0) {
    out = out substr(x, 1, i - 1); c = substr(x, i + 2, 2)
    if (c == "\\\\") { out = out "\\\\\\\\"; x = substr(x, i + 4) }
    else if (substr(c, 1, 1) == "n") { out = out "\004"; x = substr(x, i + 3) }
    else { out = out "\\\\"; x = substr(x, i + 2) }
  }
  return out x
}
# t with each markdown quote line ("> ...") blanked that follows a line saying whose words come ("He wrote:", "the
# log says:", QUOTEDRE), empty lines between them or not: a callout of the session's own ("> Finding: ...", or one
# after the quote block ended at an empty line) is its own claim. A quote line ends where its JSON field does, so
# the field after it is still read. (q: 1 after the lead, 2 inside its block.)
function bqcut(t,   out, i, l, n, ls, q, j) {
  if (!index(t, ">")) return t
  n = split(t, ls, "\n"); out = ""; q = 0
  for (i = 1; i <= n; i++) {
    l = ls[i]
    if (l ~ /^[ \t]*>/) { if (q) { q = 2; j = match(l, /"[,}]/); l = j ? " " substr(l, j) : " " } }
    else if (l ~ /[^ \t\r]/) q = l ~ QUOTEDRE && l !~ QUOTEOWNRE
    else if (q == 2) q = 0
    out = out (i > 1 ? "\n" : "") l
  }
  return out
}
# p with each sentence blanked that passes on (RELAYRE) what a task said, by the first 8 characters of its id, when
# that task's words carried a cause and reached this session (HEARD, HFC: a reply or a note of it, or its report
# read by its id) no longer ago than a report may be old (ORSECS, as a source line's task). Not a sentence with a
# finding of the session's own in it ("I found"), and only the first HEARDMAX sentences of a text.
function heardsaid(p,   r, out, s, t, ws, nw, i, k, h, c) {
  if (HEARD == "" || HEARD == " ") return p
  r = p; out = ""; c = 0
  while (r != "" && c++ < HEARDMAX) {
    if (match(r, CENDRE)) { s = substr(r, 1, RSTART + RLENGTH - 1); r = substr(r, RSTART + RLENGTH) } else { s = r; r = "" }
    h = 0
    if (s ~ RELAYRE && s !~ OWNFOUNDRE) {
      t = s; gsub(/[^0-9a-z]+/, " ", t); nw = split(t, ws, " ")
      for (i = 1; i <= nw && !h; i++) { k = substr(ws[i], 1, 8); if (length(k) == 8 && index(HEARD, " " k " ") && HFC[k] && NOW - HRT[k] <= ORSECS) h = 1 }
    }
    out = out (h ? " \n" : s)
  }
  return out r
}
# ln (a text before its negated claims went) with each commit blanked that the words right beside it give another
# part than done: before it (IDBEFRE: "ran on main X", "base: X", "came in with X", "still to land: X") or after it
# (IDAFTRE: "X is not yet merged"). 12 of a day's refusals named a commit so, 2026-12-22. Only where its own sentence
# has no done word, the sentence before it opens no list as done ("Merged:"), and no sentence after it, up to the next
# one that names a commit, goes on as done ("It is live.", "Merged and live."). Every other id stays reported: a
# text says done in one sentence, line or field and names the commit in another.
function told(ln,   p, n, i, j, k, x, y, a, b, c, gs, out, S, E, D, H, X) {
  p = ln; n = 0; out = ""
  while (p != "") {
    n++
    if (match(p, CENDRE)) { S[n] = substr(p, 1, RSTART - 1); E[n] = substr(p, RSTART, RLENGTH); p = substr(p, RSTART + RLENGTH) } else { S[n] = p; E[n] = ""; p = "" }
    x = S[n]; gsub(NEGRE, " ", x); X[n] = x
    D[n] = x ~ DONEENRE || x ~ DONEZHRE || x ~ DONEXRE; H[n] = S[n] ~ HEXRE && rtoks(S[n], 0, 1) != ""
  }
  for (i = 1; i <= n; i++) {
    if (!H[i] || D[i]) { out = out X[i] E[i]; continue }
    gs = 0; j = i - 1; while (j >= 1 && S[j] !~ /[^ \t\r]/) j--
    if (j >= 1 && D[j] && S[j] ~ OPENSRE) gs = 1
    k = 0; j = i + 1
    while (!gs && j <= n && k < GOESONMAX) { if (S[j] ~ /[^ \t\r]/) { k++; if (H[j]) break; if (D[j] && X[j] ~ GOESONRE) gs = 1 }; j++ }
    if (gs) { out = out X[i] E[i]; continue }
    y = S[i]; x = ""
    while (match(y, HEXRE)) {
      a = RSTART; b = RLENGTH; c = substr(y, a, b)
      # (A run of hex inside a longer word is no commit.)
      # (substr from 0 gives the first character on some awks: the start of the sentence is asked for itself.)
      p = x substr(y, 1, a - 1); if (length(p) > 80) p = substr(p, length(p) - 79)
      if ((a == 1 || substr(y, a - 1, 1) !~ /[0-9a-z_]/) && substr(y, a + b, 1) !~ /[0-9a-z_]/ && (p ~ IDBEFRE || substr(y, a + b, 60) ~ IDAFTRE)) { c = ""; while (length(c) < b) c = c " " }
      x = x substr(y, 1, a - 1) c; y = substr(y, a + b)
    }
    x = x y; gsub(NEGRE, " ", x); out = out x E[i]
  }
  return out
}
# Between tasks (lib/readback-report-ops.ts TASK_MESSAGE_OPS) a cause told as not checked is handed on as such: p
# without it. The mark counts for the whole sentence only when its own clause says nothing else ("..., not checked",
# "..., but I did not check the cause"), and for the sentence before it when its sentence says nothing else ("It broke
# because of the hook. Not checked."). One that says what else was not checked ("and I have not checked the door")
# takes only a cause in its own clause. A heading over a list ("Not checked:", "## Not checked") is about the list.
# (A sentence ends as a cause's does, at a line's end too: CAUSE_SENTENCE_END.)
function uncut(p,   n, i, j, k, x, y, z, r, c, m, off, out, S, E, U) {
  n = 0
  while (p != "") { n++; if (n < HEARDMAX && match(p, CENDRE)) { S[n] = substr(p, 1, RSTART - 1); E[n] = substr(p, RSTART, RLENGTH); p = substr(p, RSTART + RLENGTH) } else { S[n] = p; E[n] = ""; p = "" } }
  for (i = 1; i <= n; i++) if (S[i] ~ UNCHECKRE) {
    x = S[i]; gsub(UNCHECKRE, " ", x)
    if (bareown(x)) {
      for (k = i + 1; k <= n && S[k] !~ /[^ \t\r\n]/; k++);
      if (x ~ UNHEADRE || (k <= n && S[k] ~ /^[ \t]*([-*]|[0-9]+[.)]) /)) continue
      U[i] = 1; for (j = i - 1; j >= 1 && S[j] !~ /[^ \t\r\n]/; j--); if (j >= 1) U[j] = 1
      continue
    }
    r = S[i]; off = 0; z = S[i]
    while (match(r, UNCHECKRE)) {
      m = off + RSTART; k = RLENGTH; off = m + k - 1; r = substr(S[i], off + 1)
      c = substr(S[i], 1, m - 1); while (match(c, NACLRE)) c = substr(c, RSTART + RLENGTH)
      y = r; if (match(y, NACOMMARE)) y = substr(y, 1, RSTART - 1)
      if (bareown(c) && bareown(y)) { U[i] = 1; break }
      if (y ~ CAUSERE) z = substr(z, 1, length(z) - length(r)) " " substr(r, length(y) + 1)
    }
    S[i] = z
  }
  out = ""; for (i = 1; i <= n; i++) out = out (U[i] ? " " : S[i]) E[i]
  return out
}
# A clause that says nothing beside its mark: whose check it was, or that it is the root cause that was not checked.
function bareown(c) { gsub(/(^|[^a-z])(by (me|us)|root|real|exact)([^a-z]|$)/, " ", c); return barem(c) }
# The relay in a marked sentence (t: its words before the mark) is the user's own: each word of saying in it has him
# right before it ("the user said"), or right after it ("according to the user").
function hisown(t,   a, b, r, pre, n) {
  gsub(NOTHIMRE, " ", t); n = 0; pre = ""; r = t
  while (match(r, RELAYRE)) {
    a = pre substr(r, 1, RSTART - 1); b = substr(r, RSTART, RLENGTH); r = substr(r, RSTART + RLENGTH); n++
    if (!(tail(a, 48) ~ USERSAIDRE || (b ~ RELAYOFRE && r ~ USERAFTERRE))) { if (!(n > 1 && blank(a))) return 0 }
    pre = ""
  }
  return n > 0
}
# The things low names that one read checks and no read of the last day named, together; KNC: how many it names.
function unread(low,   r, x, m, kl, i, h) {
  # (A message's own keys, "in_reply_to", are no flag.)
  # A TestFlight build is its number next to the word ("TestFlight 236"): the word alone tells no build.
  r = low; gsub(/"[a-z_]+"[ \t]*:/, " ", r); x = ""
  while (match(r, /testflight( build)?[ #(]*[0-9]+/)) { m = substr(r, RSTART, RLENGTH); r = substr(r, 1, RSTART - 1) " " substr(r, RSTART + RLENGTH); gsub(/[^0-9]/, "", m); x = x " testflight-" m }
  KNC = split(rtoks(r, 0, 12) flagtoks(r) x, kl, " ")
  h = ""; for (i = 1; i <= KNC; i++) if (!known(kl[i]) && !index(", " h ", ", ", " kl[i] ", ")) h = h (h == "" ? "" : ", ") kl[i]
  return h
}
# An ask's own first words, by which the same decision is asked about once a day.
function dkey(t) { t = tolower(t); gsub(/[ \t\r\n"\\]+/, "", t); return substr(t, 1, DKEYLEN) }
# A reply (t, lowercased) puts a decision to the user: a thread card line that waits on him, outside code, of a kind
# a read can back (lib/readback-kinds.ts DECISION_CARD_STATE), not asked about in the last day. DKEYS: the asks of
# such cards, each asked about once a day.
function deccard(t,   g, e, k, n) {
  t = cut(cut(t, "\140\140\140", "\140\140\140"), "\140", "\140"); DKEYS = ""; DWHAT = DECPUT; DREAD = DECPUTREAD; n = 0
  while ((e = index(t, "<walnut-card")) > 0) {
    g = substr(t, e, 4000); t = substr(t, e + 12); e = index(substr(g, 2), "<walnut-card"); if (e) g = substr(g, 1, e)
    if (g !~ DECCARDRE || g ~ DECFREECARDRE) continue
    k = match(g, /ask="[^"]*/) ? dkey(substr(g, RSTART + 5, RLENGTH - 5)) : ""
    if (k != "" && index(ASKED, " " k " ")) continue
    n++; if (k != "") DKEYS = DKEYS " " k
  }
  return n > 0
}
# A Walnut op's arguments (ti, as written) put a decision to the user, or decide one in his place with no words of
# his own quoted.
function decop(ti,   k) {
  DKEYS = ""; DWHAT = DECPUT; DREAD = DECPUTREAD
  if (ti ~ DECFREEOPRE) return 0
  if (ti ~ DECACTRE) { if (ti ~ DECHISRE) return 0; DWHAT = DECACT; DREAD = DECACTREAD } else if (ti !~ DECOPRE) return 0
  k = rawval(ti, "ask"); if (k == "") k = rawval(ti, "subject"); k = dkey(dec(k))
  if (k != "" && index(ASKED, " " k " ")) return 0
  DKEYS = k
  return 1
}
# The lines of low that open with a label (re: CHECKED_LINE, NOT_CHECKED_LINE), each up to its end (a line break, or
# the end of a call's text field), one after another; CUTLOW: low without them.
function lines(low, re,   out, l, e) {
  out = ""; CUTLOW = ""
  while (match(low, re)) {
    CUTLOW = CUTLOW substr(low, 1, RSTART + RLENGTH - 1); low = substr(low, RSTART + RLENGTH); l = substr(low, 1, 600); e = match(l, /\n|\\n|"[,}]/)
    if (e) l = substr(l, 1, e - 1)
    low = substr(low, length(l) + 1); out = out l "\n"
  }
  CUTLOW = CUTLOW low
  return out
}
# What a decision put to the user lacks ("" when nothing): see lib/readback-kinds.ts DECISION_CARD_STATE.
function undecided(low,   ck, x, h, n, kl, i, back, why) {
  lines(low, UNCKLINERE); x = CUTLOW; ck = lines(low, CKLINERE); why = ""
  # (Its "Checked:" line rests on a read: one of a source since the message that started the turn, or the line
  # names a thing a read of the last day showed.)
  if (ck != "" && !(PK ? DM : NOW - LM < READSECS)) {
    back = 0; n = split(rtoks(ck, 0, 12), kl, " "); for (i = 1; i <= n; i++) if (known(kl[i])) back = 1
    n = split(places(ck, ASKPL, 1), kl, " "); for (i = 1; i <= n; i++) if (seenplace(kl[i])) back = 1
    if (!back) why = "its \"Checked:\" line rests on no read: no source was read since " (PK ? (PA ? "the person's last message" : "the message that started this turn") : int(READSECS / 60) " min ago") ", and the line names no commit, link or file a read of this session showed"
  }
  # Outside a "Not checked:" line: each thing one read checks, each link and file, that no read showed.
  h = unread(x); n = split(places(x, ASKPL, 1), kl, " ")
  for (i = 1; i <= n; i++) if (!seenplace(kl[i])) h = h (h == "" ? "" : ", ") kl[i]
  DNAMED = h
  if (h != "") why = why (why == "" ? "it names " : "; it names ") h ", of which this session has no read on record for the last day"
  return why
}
# What a text (lowercased) says it cannot read or sign in to as its own, when neither the sentence that says it, the
# one before nor the one after names a failed read of its own or the work split (lib/readback-cant-read.ts); "" when
# none. Code is not prose.
function cantread(t,   o, a, b, m, x, q, y, nx, z, li) {
  t = cut(cut(t, "\140\140\140", "\140\140\140"), "\140", "\140"); gsub(CRNOTRE, " ", t); o = 0
  while (match(substr(t, o + 1), CRRE)) {
    a = o + RSTART; b = RLENGTH; o = a + b - 1; m = substr(t, a, b)
    # (A claim that is a list item of its own: the items before and after it tell of something else.)
    x = substr(t, a > 300 ? a - 300 : 1, a > 300 ? 300 : a - 1); q = ""; z = ""
    while (match(x, CRENDRE)) { q = substr(x, 1, RSTART - 1); z = substr(x, RSTART, RLENGTH); x = substr(x, RSTART + RLENGTH) }
    li = z ~ /\n|\\n/ && x ~ /^[ \t]*([-*+]|[0-9]+[.)])([ \t]|$)/; if (li) q = ""
    y = substr(t, a + b, 300); nx = ""
    if (match(y, CRENDRE)) { z = substr(y, RSTART, RLENGTH); nx = li && z ~ /\n|\\n/ ? "" : substr(y, RSTART + RLENGTH); y = substr(y, 1, RSTART - 1); if (match(nx, CRENDRE)) nx = substr(nx, 1, RSTART - 1) }
    if ((q " " x " " m " " y " " nx) ~ CRFAILRE) continue
    # (The English form starts on the byte before its "i" or "we" and may end on the byte after its last word, half a
    # character when it is Chinese; the Chinese form is whole.)
    if (substr(m, 1, length(CRSELF)) != CRSELF) { if (substr(m, 1, 1) !~ /[a-z]/) m = substr(m, 2); if (substr(m, length(m)) !~ /[0-9a-z]/) m = substr(m, 1, length(m) - 1) }
    return m
  }
  return ""
}
function claim(site, text, who, again,   low, w, i, n, list, hints, h, why, prose, r, k, a, b, kl, un, dn, m, x, y, z, q, o, c, nx, t, j, sl, slc, sln, cr, ln) {
  # Words in quotes are someone's, quoted or an example, never this session's claim (2026-12-08).
  low = cut(cut(tolower(text), ${str('\u300c')}, ${str('\u300d')}, 1), ${str('\u201c')}, ${str('\u201d')}, 1); ln = low; gsub(NEGRE, " ", low)
  PEER = site == "p" && PEERALL; if (!USDONE) { USDONE = 1; if (HRNAME != "") { gsub(/${RULE_NAME}/, "(" HRNAME ")", USERSAIDRE); gsub(/${RULE_NAME}/, "(" HRNAME ")", USERAFTERRE) } }
  w = ""; un = low ~ ${re(UNREAD_MARK)}; sl = srcline(low); slc = index(sl, "c") > 0; sln = index(sl, "n") > 0
  if (match(low, ${re(DONE_EN)})) { w = substr(low, RSTART, RLENGTH); gsub(/[^a-z ]/, "", w); sub(/^ +/, "", w); sub(/ +$/, "", w) }
  else if (match(low, ${re(DONE_ZH)})) w = substr(low, RSTART, RLENGTH)
  dn = w != ""
  # A text that says it did not read a write back is honest about the write; never about a cause or a number.
  if (un) w = ""
  if (w != "") {
    n = 0; list = ""; hints = ""
    for (i = 1; i <= NW; i++) if (open_(i, site)) {
      n++; h = hint(WK[i])
      if (n <= 3) list = list (n > 1 ? "; " : "") label(WL[i]) " (" what(WK[i], WS[i]) ", " ago(NOW - WAT[i]) ")"
      if (!index(hints, h)) hints = hints (hints == "" ? "" : "; ") h
      print "x\t" WID[i] "\t" site >> F; TOLD[WID[i], site] = 1
    }
    if (n) return "Walnut readback: " who " says it happened (\"" w "\"), but " (n == 1 ? "this write was" : n " writes were") " not read back: " list (n > 3 ? "; " (n - 3) " more" : "") ". A success line is no proof: read it back now (" hints ") and " again ", or say it is not read back. Asked once."
  }
  # A decision put to the user (DQ: lib/readback-kinds.ts DECISION_CARD_STATE), which he takes as checked: once a
  # turn, and once a day for the same ask, while a "Checked:" line of it rests on no read or it names, outside a
  # "Not checked:" line, a thing this session has no read of. What it is asked once for is not asked again below.
  if (DQ && !("d" in CT)) {
    why = undecided(low)
    if (why != "") {
      print "c\td" >> F; CT["d"] = 1; n = split(DKEYS, kl, " "); for (i = 1; i <= n; i++) print "q\t" NOW "\t" kl[i] >> F
      if (DNAMED != "") { print "c\tk" site >> F; CT["k" site] = 1 }
      return "Walnut readback: " who " " DWHAT ", and " why ". " DREAD " " DECASK again DECASKEND ". Asked once."
    }
  }
  # Passed on, or told as done, naming a thing one read checks that no read of this turn named
  # (2026-12-05: "fixed and live" and "both approvals revoked" relayed with the commit and the ids in them).
  n = 0; h = ""; o = low; gsub(OWNRE, " ", o)
  if (!(("k" site) in CT) && (un || dn || o ~ RELAYRE || low ~ DONEXRE)) {
    # Each one not read, named together: asked once, the hold names all of them.
    # (A commit named only as what a test ran on or what is still to land is not reported: told().)
    h = unread(told(ln)); n = KNC
    if (h != "") {
      print "c\tk" site >> F; CT["k" site] = 1
      return "Walnut readback: " who " passes on or reports " h " as done, and nothing read it in the last day. Read it once (git, the build, the approval, the config, TestFlight) and " again ", or say why you cannot. Asked once."
    }
  }
  # Passed on with "I did not check it" and no reason it cannot be checked now: most such relays are one
  # read from their source (2026-12-09: two of seven were wrong). The mark counts only in a sentence that
  # passes a report on, before it, never on its own: the session's own "not verified" list is honest. A
  # sentence that says only that it points back ("this I did not check either") reads the one before it. Its reason comes
  # after it, in that sentence: one before it is the relayed words' own ("failed because ...") unless the mark follows
  # as what came of it, and a source that refused the read may be said in the next sentence (2026-12-15: a lead that
  # tried and got a 429 was held again). Look commands this turn used up are none (the next turn reads it). The
  # session's own check is no relay.
  # Asked once a turn, with the hold above; a text whose every checkable thing was read is past it.
  r = low; m = 0; i = 0
  # (Not while a cause of this turn is held: "I did not check that, I take it back" is its answer.)
  while (!(("k" site) in CT) && !(HC[site] > 0 && !HS[site]) && !i && match(r, UNCHECKRE)) {
    a = m + RSTART; b = RLENGTH; m = a + b - 1; r = substr(low, m + 1); z = a > 300 ? a - 300 : 1
    x = substr(low, z, a - z); q = ""; while (match(x, ENDRE)) { q = substr(x, 1, RSTART - 1); x = substr(x, RSTART + RLENGTH) }
    y = substr(low, a + b, 200); nx = ""
    if (match(y, ENDRE)) { nx = substr(y, RSTART + RLENGTH); y = substr(y, 1, RSTART - 1); if (match(nx, ENDRE)) nx = substr(nx, 1, RSTART - 1) }
    gsub(OWNRE, " ", q); w = x; gsub(OWNRE, " ", x)
    # Its reason: after it in the sentence (not "whether ...": that is what was not checked); before it when the mark
    # follows as what came of it ("the site answered 429, so I did not check"), read past the relayed words only; or
    # the next sentence, when it relays nothing. Past the old CANTRE words a reason is a failed read with its source.
    t = w; j = 0; while (match(t, RELAYRE)) { t = substr(t, RSTART + RLENGTH); j = 1 }
    if (j) t = match(t, BREAKRE) ? substr(t, RSTART + RLENGTH) : ""
    c = (y ~ CANTRE && y !~ SPENTRE) || (y !~ WHATRE && failed(y)) || (t ~ FIRSTRE && failed(t)) || (nx !~ RELAYRE && failed(nx))
    i = (x ~ RELAYRE || (w ~ BACKRE && q ~ RELAYRE)) && !c
    # (Between tasks, not the user's own words, nor what the message asks its reader to check, in this sentence or one
    # next to it: lib/readback-report-ops.ts USER_SPEAKER. The next mark is judged on its own.)
    if (i && PEER && (hisown(x ~ RELAYRE ? x : q) || (q " " w " " y " " nx) ~ HANDOFFRE)) i = 0 }
  # (Not with a source line: the task it names read it, and the line says so once.)
  if (i && sl == "" && !(n && h == "")) {
    print "c\tk" site >> F; CT["k" site] = 1
    return "Walnut readback: " who " says it did not check what it passes on. Most of that is one read from its source (a log, git, the service, a letter or card): read it now and " again ", or say why it cannot be checked now, in that sentence or the next, naming what you tried to read (I opened the shop's site: it answered 429). Look commands this turn used up are no reason: read it next turn. Or, " SRCLINEASK ". Asked once."
  }
  # A source line names a task whose newest report was made hours ago (2026-12-22, lib/readback-old-report.ts: a
  # status of 16:21 told at 22:30 as why, under "Source: task <id>; not checked by me"): what it said may no longer
  # hold. Only a text that gives a cause or a number of something live: that report was a task's status read by its id
  # (working, waiting, needs: not done, read or a result), or the sentence tells it as holding now ("still", "not yet"); a finding about a fixed thing does not go old.
  # Once a turn at each site, not on an op whose causes and numbers the server checks.
  if (!(("o" site) in CT) && !NC && OLDK != "" && nowclaim(low, HST[OLDK] ? 1 : 2) >= (HST[OLDK] ? 1 : 2)) {
    print "c\to" site >> F; CT["o" site] = 1
    return "Walnut readback: " who " names task " OLDK " as its source, and the newest report of that task this session has is " oldfor(OLDAGE) " old. " ORASK " " again ". " ORUNTIL " Asked once."
  }
  # Asked by the person in this turn: a read since his message, else (no prompt noted) one in the last
  # READSECS; an older read is no source for this answer. A turn only a Walnut notice or another task's
  # note started relays that report: its numbers are held further down, and a cause it gives is held like one
  # told to the person when nothing was read since the turn's first notice (2026-12-13: the turns of a task
  # that works for another, and a lead's answer after a report came, are such turns). The first notice, not the
  # last as for a number: a status notice in the middle of a turn undoes no read of it. A cause the report itself
  # gave is held too: passing it on as the cause needs one read of its evidence, or words that say whose it is: a
  # source line, a quote under "X wrote:", a sentence that passes it on by the task's id (heardsaid). Code is not prose.
  # (The cause is read only where it can hold: a hold of it is open, or nothing was read since that message.)
  a = HC[site] > 0 && !HS[site]; b = (PK ? PA && !RA : NOW - LR >= READSECS) && !(site in CT); c = PK && !PA && NA && !RN && !(HC[site] > 0); m = ""
  # (A cause in a markdown quote is someone's words, as one in quote marks is; one in a sentence that names a task
  # whose words, with a cause, reached this session is that task's, told as such: what the source line says once.)
  if (a || b || c) { prose = cut(cut(low, "\140\140\140", "\140\140\140"), "\140", "\140"); x = slc ? "" : heardsaid(bqcut(prose)); m = causeof(PEER ? uncut(x) : x) }
  # A cause this turn already told with nothing read stays on the turn (2026-12-11: asked once, the session wrote
  # one thread line and the cause stayed the person's answer). The reply: until a source was read since and the
  # reply is written again (more than Walnut's tags), or it gives no cause of its own and is a whole reply, takes the
  # cause back in words, or says next to a word for the cause that it is not known: a thread line with a short note
  # about something else settles nothing. A report op: until a source was read since, and each call that still gives the cause.
  if (a) {
    if (site == "s") { r = plen(prose); i = r >= AGAINMIN && (RH[site] || (m == "" && (slc || r >= WHOLEMIN || TB || prose ~ TOOKRE || unknownsaid(prose)))) }
    else i = RH[site] || m == ""
    if (i || HC[site] >= HOLDMAX) { if (site == "s" || RH[site] || !i) { print "g\t" site >> F; HS[site] = 1 } }
    else {
      HC[site]++; print "h\t" site "\t" NOW "\t" HC[site] "\t" RH[site] "\t0\t" HW[site] >> F
      if (site == "p") return "Walnut readback: " who " still gives a cause (\"" m "\"), and nothing was read at the source since it was refused. Read the source now (log, code, the service's own state) and " again ", or call it again without the cause, or saying only that the cause is not known yet; or, " SRCLINEASK ". Refused " HC[site] " of " HOLDMAX "."
      return "Walnut readback: the words \"" HW[site] "\" of an earlier reply read as a cause nothing backs. That reply is not shown to " (PA || !PK ? "the person" : "whoever reads this") ", who reads only the reply you write next. " (RH[site] ? "This reply is not that one written again: write your reply again, whole, from what you read since" : "Nothing was read at the source since. Read it now (log, code, the service's own state) and write your reply again, whole, from what you read; or write it again, whole, without that cause, saying it was not checked and the cause is not known yet; or, " SRCLINEASK) ". A thread line or a note about something else is no answer. Held " HC[site] " of " HOLDMAX "."
    }
  }
  if (b || (c && m != "")) {
    why = ""
    if (m != "") {
      # (In a notice's turn the hold itself is the once per turn: a number the notice did not carry is still asked once.)
      if (b) { print "c\t" site >> F; CT[site] = 1 }
      HC[site] = 1; HW[site] = m; print "h\t" site "\t" NOW "\t1\t0\t0\t" m >> F
      return "Walnut readback: " who " gives a cause (\"" m "\"), and nothing was read at the source " (PK ? (PA ? "since the person's last message" : "since the message that started this turn") : "for " int(READSECS / 60) " min") ". " (PA || !PK ? "The person reads" : "Whoever reads it takes") " it as checked. Read the source now (log, code, the service's own state) and " (site == "s" ? "write your reply again, whole, from what you read; or write it again without that cause, saying the cause is not known yet and who looks into it" : again ", or call it again without the cause, or saying only that the cause is not known yet") "; or, " SRCLINEASK ". It is sent back until one of them, at most " HOLDMAX " times."
    }
    # (A number whose source one sentence names is passed on, not told from memory: lib/readback-kinds.ts NUMBER_SOURCE_WHO.)
    else if (match((x = sln ? "" : unsourced(low)), NUMRE)) why = "gives a number (\"" numtext(x, RSTART, RLENGTH) "\")"
    else if (prose ~ ${re(PHONE_NUMBER)}) why = "gives a phone number"
    if (why != "") {
      print "c\t" site >> F; CT[site] = 1
      return "Walnut readback: " who " " why ", and nothing was read at the source " (PK ? "since the person's last message" : "for " int(READSECS / 60) " min") ". Read the source now (log, code, note, official page) and " again ", or " (why ~ /^gives a number/ ? SRCASK : "say whose word it is, and which task reads it at its source and how, or what you tried and how it failed") ". Asked once."
    }
  }
  # Started only by notices (another task's report, a trigger): a number they carried is relayed, one
  # they did not came from somewhere else, and nothing was read since them.
  else if (PK && !PA && NA && !RV && !(site in CT)) {
    prose = sln ? "" : unsourced(low); r = prose
    while (match(r, NUMRE)) {
      a = RSTART; b = RLENGTH; w = numtext(r, a, b); k = nkey(w)
      if (!carried(k)) {
        print "c\t" site >> F; CT[site] = 1
        return "Walnut readback: " who " gives a number (\"" w "\") the message it answers did not carry, and nothing was read since. Read its source now and " again ", or " SRCASK ". Asked once."
      }
      r = substr(r, a + b)
    }
  }
  # A cause with a bare "did not check" of the session's own beside it and no reason it cannot be checked now
  # (2026-12-20, lib/readback-no-answer.ts): the reader takes the cause, not the caveat. Once a turn at each site, not
  # while a cause of this turn is held, nor under a source line for causes.
  # (Not between tasks: there a cause said as not checked is handed on as such, uncut().)
  if (!(("u" site) in CT) && !PEER && !slc && !(HC[site] > 0 && !HS[site]) && low ~ UNCHECKRE && (m = notchecked(low)) != "") {
    print "c\tu" site >> F; CT["u" site] = 1
    return "Walnut readback: " who " gives a cause (\"" m "\") and says beside it that it was not checked. " NACAUSEASK " Asked once."
  }
  # Says it cannot read or sign in, as its own, in a turn that tried no read outside the machine, with no failed read
  # of its own named and no work split: most often another task reads it by the split (2026-12-14,
  # lib/readback-cant-read.ts). Once a turn at each site, after the holds above: one hold at a time.
  if (!(("r" site) in CT) && !RO && (cr = cantread(low)) != "") {
    print "c\tr" site >> F; CT["r" site] = 1
    return "Walnut readback: " who " says it cannot read or sign in (\"" cr "\"), tried no read outside this machine in this turn, and names no failed read of its own. " CRASK " Asked once."
  }
  # Cites the user's own rule (\"the rule you set on 12-15\") with nothing read this turn that holds it: its words, its
  # date, the words it quotes as his (2026-12-17, lib/readback-his-rule.ts). Once a turn at each site. In a message
  # to another task "you" is that task (lib/readback-report-ops.ts TASK_MESSAGE_OPS): only his name or "he" cites him.
  HRPEER = PEER
  if (!(("g" site) in CT) && (cr = hisrule(HRTEXT != "" ? HRTEXT : text)) != "") {
    print "c\tg" site >> F; CT["g" site] = 1
    return "Walnut readback: " who " cites a rule of the user (\"" HRWORDS "\"), and " cr ". " HRASK " Asked once."
  }
  return ""
}
${HIS_RULE_AWK}
${NO_ANSWER_AWK}
${OLD_REPORT_AWK}
# The turn's end: only the writes still open stay.
function compact(   i, N, k, x) {
  N = F ".new"; printf "" > N
  # In the order they came: whether a read followed the message that started the turn is the order of
  # the lines. Only this turn's own message is kept: the next one starts after the "e".
  if (PA) { if (LR && !RA) print "t\t" LR > N; print "u\t" LU > N; if (LR && RA) print "t\t" LR > N }
  # (A read after the turn's first notice and none after its last: a notice before it keeps that order.)
  else if (NA) { if (LR && !RN) print "t\t" LR > N; if (RN && !RV) { print "v\t" LV > N; print "t\t" LR > N } print "v\t" LV "\t" substr(NT, 2) > N; if (LR && RV) print "t\t" LR > N }
  else if (LR) print "t\t" LR > N
  if (RO) print "o\t" NOW > N
  # (After the u and v lines, which start the count again: a turn held at its end goes on with what it kept.)
  if (RDY > 0) print "y\t" RDY > N
  if ("s" in CT) print "c\ts" > N
  if ("p" in CT) print "c\tp" > N
  if ("ks" in CT) print "c\tks" > N
  if ("kp" in CT) print "c\tkp" > N
  if (IH > 0) print "i\t" IH > N
  if ("n" in CT) print "c\tn" > N
  if ("d" in CT) print "c\td" > N
  if ("rs" in CT) print "c\trs" > N
  if ("rp" in CT) print "c\trp" > N
  if ("gs" in CT) print "c\tgs" > N
  if ("gp" in CT) print "c\tgp" > N
  if ("a" in CT) print "c\ta" > N
  if ("us" in CT) print "c\tus" > N
  if ("up" in CT) print "c\tup" > N
  if ("os" in CT) print "c\tos" > N
  if ("op" in CT) print "c\top" > N
  # (What the person asked in the last day, the newest QKEPT: after his message's line, so this turn's count for it.)
  for (i = (NAL > QKEPT ? NAL - QKEPT + 1 : 1); i <= NAL; i++) print AL[i] > N
  for (i = 1; i <= 2; i++) { x = substr("sp", i, 1); if (HC[x] > 0) print "h\t" x "\t" NOW "\t" HC[x] "\t" RH[x] "\t" HS[x] "\t" HW[x] > N }
  # What the reads of the last day named, the newest 6 KB, oldest first.
  # (Ids and the words of flags each to their own size, an id once, in its newest read: keepr().)
  ka = 0; kb = 0; fa = 1; fb = 1
  for (i = NR; i >= 1; i--) {
    RK[i] = ""; nk = split(RL[i], hk, "\t")
    if (hk[4] == "f" ? !fb : !fa) continue
    x = ""; nk = split(hk[3], hp, " "); for (ik = 1; ik <= nk; ik++) if (!(hp[ik] in RSEEN)) { RSEEN[hp[ik]] = 1; x = x " " hp[ik] }
    if (x == "") continue
    x = "r\t" hk[2] "\t" substr(x, 2)
    if (hk[4] == "f") { x = x "\tf"; if ((kb += length(x)) < FLAGKEEP) RK[i] = x; else fb = 0 }
    else if ((ka += length(x)) < IDKEEP) RK[i] = x; else fa = 0
  }
  for (i = 1; i <= NR; i++) if (RK[i] != "") print RK[i] > N
  k = 0; for (i = NKL; i >= 1 && (k += length(KL[i])) < PEERKEEP; i--); for (i++; i <= NKL; i++) print KL[i] > N
  # (The ids heard from or read in the last day, the newest SRCIDSMAX, each with its own time.)
  nk = split(HEARD, hk, " "); for (ik = (nk > SRCIDSMAX ? nk - SRCIDSMAX + 1 : 1); ik <= nk; ik++) print "s\t" HTM[hk[ik]] "\t" hk[ik] ":" (HFC[hk[ik]] ? "c" : "") (HFN[hk[ik]] ? "n" : "") (HST[hk[ik]] ? "t" : "") ":" HRT[hk[ik]] > N
  # (A read of a source since the message that started the turn: after that message's line.)
  if (DM) print "m\t" LM > N
  # (Which subagents read a source in the last day, each once at its newest, the last 20.)
  k = 0; for (i = NZ; i >= 1 && k < 20; i--) { if (ZL[i] == "") continue; split(ZL[i], hp, "\t"); if (!((hp[3], "z") in DN)) { DN[hp[3], "z"] = 1; k++; ZK[k] = ZL[i] } }
  for (i = k; i >= 1; i--) print ZK[i] > N
  # (The links and files the reads of the last day showed, the newest PLKEEP bytes; the decisions asked about in it.)
  k = 0; for (i = NP; i >= 1 && (k += length(PL[i])) < PLKEEP; i--); for (i++; i <= NP; i++) print PL[i] > N
  k = 0; for (i = NO; i >= 1 && (k += length(OL[i])) < PLKEEP; i--); for (i++; i <= NO; i++) print OL[i] > N
  for (i = (NQ > ASKKEEP ? NQ - ASKKEEP + 1 : 1); i <= NQ; i++) print QL[i] > N
  if (PK) print "e\t" NOW > N
  # (Kept past the turn's end: how many updates in a row went out, and the notice that started the last one.)
  if (RUN > 0) print "n\t" RUN > N
  for (i = 1; i <= NW; i++) if (!(WID[i] in DN) && NOW - WAT[i] < OPENSECS && !(((WID[i], "s") in TOLD) && ((WID[i], "p") in TOLD))) {
    print "w\t" WID[i] "\t" WAT[i] "\t" WK[i] "\t" WS[i] "\t" WN[i] "\t" WT[i] "\t" WL[i] > N
    if ((WID[i], "s") in TOLD) print "x\t" WID[i] "\ts" > N
    if ((WID[i], "p") in TOLD) print "x\t" WID[i] "\tp" > N
  }
  # The shell moves it over the state file when awk is done: a rename is whole.
  close(N); print "b" BY > (F ".done"); close(F ".done")
}
BEGIN { RS = "\001"; srand(); NOW = srand(); if (ENVIRON["WRB_NOW"] ~ /^[0-9]+$/) NOW = ENVIRON["WRB_NOW"] + 0; LIM = 60000 }
{
  # The payload is one record; the state file is read line by line.
  s = $0; RS = "\n"; ev = rawval(s, "hook_event_name"); sid = rawval(s, "session_id"); gsub(/[^A-Za-z0-9_-]/, "", sid)
  if (sid == "" || ENVIRON["WRB_DIR"] == "") exit 0
  F = ENVIRON["WRB_DIR"] "/" sid
  # A message from the person (not a Walnut notice or another task's note): reads before it are no source for its answer.
  # Walnut's own lines around a note ("Reply when done: ...", the rich output reminder) are not his either.
  if (ev == "UserPromptSubmit") {
    d = dec(rawval(s, "prompt")); q = cut(d, "<system-reminder>", "</system-reminder>")
    p = "\n" cut(q, "<walnut-message", "</walnut-message>")
    gsub(/\n[ \t]*(Reply when done:|\[Rich output mode)[^\n]*/, "\n", p)
    # One read late (WRB_LATE) starts a turn: any before it ended with no Stop that could run.
    L = ENVIRON["WRB_LATE"] == "1"; if (L) print "e\t" NOW >> F
    # (This turn's message starts what the rule check reads, with the rules and notes Walnut put in it; a notice in a
    # turn already started adds to it, as its reads count on: load()'s RDY.)
    if (p !~ /[^ \t\r\n]/) load()
    if (!PA && !NA) { printf "" > (F ".rr"); close(F ".rr"); printf "%s\n", substr(norm(d, 1), 1, HRPKEEP) > (F ".rd") }
    else printf "%s\n", substr(norm(d, 1), 1, HRPKEEP) >> (F ".rd")
    close(F ".rd")
    # (A reply or a note from another task or session: a source line may name it, for what its words carried.)
    r = d
    while ((i = index(r, "<walnut-message")) > 0) {
      r = substr(r, i + 15); j = index(r, ">"); if (!j) break
      hd = substr(r, 1, j - 1); e = index(r, "</walnut-message>"); body = e ? substr(r, j + 1, e - j - 1) : substr(r, j + 1); r = e ? substr(r, e + 17) : ""
      # (What a trigger's own check printed names the commits and builds it read: known, as a read of them is. Only
      # the block of its output, not the prompt an agent wrote for the fire; another task's note names nothing read.)
      if (hd ~ OWNMSGRE && (y = index(body, OWNBLOCK)) > 0) keepr(rtoks(substr(body, y), body ~ /experiment|flag/, 100))
      if (hd ~ KINDRE) {
        f = carries(body); x = match(hd, /request="rq-[0-9a-f]+"/) ? " " substr(hd, RSTART + 9, RLENGTH - 10) : ""
        while (match(hd, HEARDRE)) { m = substr(hd, RSTART, RLENGTH); hd = substr(hd, RSTART + RLENGTH); sub(/^[^"]*"/, "", m); heard(m, f); if (hid(m) != "") x = x " " hid(m) }
        # (The ids its words named, for a message back to it: peerknown().)
        y = rtoks(body, 0, PEERIDS); if (x != "" && y != "") print "k\t" NOW "\t" substr(x, 2) "\t" y >> F
      }
    }
    # (A picture he sent that is in the message as an image, as Walnut's own reminder there says, is a source he
    # gave: seen with the message, so a read after it. One a notice quotes is none.)
    tr = index(d, "<task-notification>") ? agentread(d) : 0
    # (A link or a file the person named himself is his: a decision may name it.)
    if (p ~ /[^ \t\r\n]/) { x = places(p, PLMAX, 0); if (x != " ") print "p\t" NOW "\t" substr(x, 2, length(x) - 2) >> F }
    if (p ~ /[^ \t\r\n]/) { print (L ? "U" : "u") "\t" NOW >> F; d = cut(d, "<walnut-message", "</walnut-message>"); if (index(d, PICONE) || index(d, PICMANY)) print "t\t" NOW >> F; noteq(p, L) }
    else print (L ? "V" : "v") "\t" NOW "\t" nums(tolower(q)) >> F
    if (tr) print "t\t" NOW "\nm\t" NOW >> F
    exit 0
  }
  if (ev == "PostToolUseFailure") { failedcall(s); exit 0 }
  if (ev != "PostToolUse") load()
  if (ev == "PostToolUse") { AGID = agentof(s); post(s); exit 0 }
  if (ev == "Stop") {
    # Even right after another hook's hold: what is held once (each write, a cause per turn) is in the state,
    # and the turn that hold went on is still the one the person's message started.
    if (LE && s ~ /"stop_hook_active"[ \t]*:[ \t]*true/) goon()
    STX = rawval(s, "last_assistant_message"); x = dec(STX); HRTEXT = x; SLEN = plen(x); DQ = deccard(tolower(x)); STX = dec(cut(STX, Q, Q, 1))
    r = claim("s", STX, "Your reply", "answer from what you read")
    # A reply held here is shown in no chat (HELDNOTE), so the next one is all the person reads: one less than half
    # as long as a held reply of some length is asked once to be written whole (not after the old report check, whose
    # answer is short: "not known yet, and who is reading it").
    if (r == "" && HL >= HELDMIN && !HLA && SLEN * 2 < HL && !("os" in CT)) { HLA = 1; r = "Walnut readback: this reply is less than half as long as the reply held before it. The person never saw that reply, so a correction of it or a pointer to it tells them nothing: write your reply again, whole, with everything that reply told them that still holds, and what is not checked said as not checked. If this reply already is all of that, write it again as it is. Asked once." }
    # The person asked a question and the first paragraph of the reply only says it was not checked, or hands it on
    # (lib/readback-no-answer.ts): once a turn, after the holds above, not in a turn whose reply a cause check or the old report check sent back.
    if (r == "" && PA && index(QF, "q") && !("a" in CT) && !(HC["s"] > 0) && !("us" in CT) && !("os" in CT) && (m = noanswer(tolower(HRTEXT))) != "") {
      print "c\ta" >> F; CT["a"] = 1; x = whole(substr(QW, 1, QSHOW)); gsub(/["\\]/, " ", x)
      r = "Walnut readback: the person asked a question (\"" x "\") and the first paragraph of your reply says only " m ". " NAASK " Asked once."
    }
    NOTE = HELDNOTE
    if (r != "") print "l\t" (SLEN > HL ? SLEN : HL) "\t" HLA >> F
    # A turn only notices started, and a reply that tells its reader the looking still goes on, or corrects what
    # it told before (lib/readback-interim.ts). The first in a row goes out; each one after it is held, IHMAX times
    # a turn, until it tells only what is finished or needs its reader, or the turn ends on the quiet line. A reply
    # that tells something else ends the row, as the person's next message does. Not while this turn held a reply
    # (the next one is to be whole) or a cause. Its note asks for no whole reply, and no length is kept.
    else if (PK && !PA && NA && !HL && !(HC["s"] > 0) && SLEN > 0) {
      # (x: how many went out before this turn; this turn's own, counted before another hook held its end, is not one.)
      m = interim(STX); x = RUN - (("n" in CT) ? 1 : 0)
      if (m == "") RUN = 0
      else if (x < 1 || IH >= IHMAX) { if (!("n" in CT)) { RUN++; CT["n"] = 1 } }
      else {
        IH++; print "i\t" IH >> F; NOTE = QUIETNOTE
        r = "Walnut readback: one more " (IK == "l" ? "update before the looking is done" : "correction of what was told before") " (\"" m "\"), after " x " in a row in turns the person did not start. Its reader gets a run of them and cannot tell which is the latest. "
        if (IK == "l") r = r "If this reply holds something finished or something its reader must act on (a result read at its source, a decision, a risk with a deadline), write only that, whole, with its thread card lines: what is not known is said once as not known, with no account of who is checking what. If all it says is that the work goes on, " OWNWAIT " (that line is " ACKLINE ")."
        else r = r "Write it once as the state now, whole and latest first: what holds now, then one line on what was wrong, with its thread card lines; leave out what is still being checked."
        r = r " Held " IH " of " IHMAX "."
      }
    }
    if (r != "") { printf "{\"decision\":\"block\",\"reason\":\"%s\"}\n", jesc(NOTE r); exit 0 }
    compact(); exit 0
  }
  if (ev == "PreToolUse") {
    # A tool call after a turn end and before any new message: that turn goes on.
    if (LE) goon()
    tn = dec(rawval(s, "tool_name")); ti = toolinput(s)
    # (A thread write's call, to the next walnut call, is left out: chained with a report op, it goes as sent.)
    if (tn == "Bash") { r = dec(clinl(rawval(ti, "command"))); ti = ""; while (match(r, THREADCLI)) { ti = ti substr(r, 1, RSTART - 1); r = substr(r, RSTART + RLENGTH); r = match(r, ANYCLI) ? substr(r, RSTART) : "" }; ti = ti r; if (!match(ti, REPORTCLI)) exit 0; gsub(/\004/, "\n", ti); op = substr(ti, RSTART, RLENGTH); sub(/ $/, "", op); sub(/^.* /, "", op); peerops(ti); DQ = decop(ti); if (PEERALL && NOPS == 1 && !DQ) peerknown(ti); gsub(HISWORDS, " ", ti); HRTEXT = hrtext(ti) }
    else if (tn ~ /^mcp__walnut__/) { op = substr(tn, 14); if (op !~ REPORTOP) exit 0; PEERALL = op ~ PEEROPRE; DQ = decop(ti); if (PEERALL && !DQ) peerknown(ti); gsub(HISWORDS, " ", ti); HRTEXT = hrtext(ti); ti = dec(cut(ti, Q, Q, 1)) }
    else exit 0
    r = claim("p", ti, "Your " op " message", "then call " op " again with what you read")
    if (r != "") printf "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"%s\"}}\n", jesc(r)
    exit 0
  }
}
`

const VARS = String.raw`
BEGIN {
  W = ${str(W)}
  E = ${str(E)}
  GIT = W ${str(GIT.slice(W.length))}
  AWS = W ${str(AWS.slice(W.length))}
  PROG = ${str(PROG)}
${PATTERNS}
  OPENSECS = ${OPEN_WRITE_MINUTES * 60}
  READSECS = ${SOURCE_READ_MINUTES * 60}
  NUMRE = ${str(NUMBER_CLAIM)}
  SRCIDRE = ${str(NUMBER_SOURCE_ID)}
  SRCWHORE = ${str(NUMBER_SOURCE_READER)}
  SRCSAYSRE = ${str(NUMBER_SOURCE_READER_SAYS)}
  SRCPLACERE = ${str(NUMBER_SOURCE_PLACE).replace(/`/g, '\\140')}
  SRCALLRE = ${str(NUMBER_SOURCE_ALL)}
  SRCOPENSRE = ${str(NUMBER_SOURCE_OPENS)}
  SRCASK = ${str(NUMBER_SOURCE_ASK)}
  NTMAX = ${NOTICE_NUMBER_KEYS_MAX}
  NCLAIMS = ${NOTICE_CLAIM_NUMBERS_MAX}
  NREADS = ${NOTICE_CLAIM_READS_MAX}
  NBARE = ${NOTICE_BARE_NUMBERS_MAX}
  CAUSERE = ${str(CAUSE_CLAIM)}
  SAIDBACKRE = ${str(CAUSE_SAID_BACK)}
  TOOKRE = ${str(CAUSE_TAKEN_BACK)}
  BACKRE2 = ${str(CAUSE_BACK_WORDS)}
  BACKBYTES = ${CAUSE_BACK_BYTES}
  SAIDRE = ${str(CAUSE_SAID)}
  NOUNRE = ${str(CAUSE_NOUN_END)}
  ASSERTRE = ${str(CAUSE_ASSERTED)}
  LATERRE = ${str(CAUSE_ASSERTED_LATER)}
  LATERZHRE = ${str(CAUSE_ASSERTED_LATER_ZH)}
  COMMA2RE = ${str(CAUSE_COMMA)}
  ASKBEFORERE = ${str(CAUSE_ASKED_BEFORE)}
  SHOW = 48
  COMMARE = ${str('^(\uff0c|,) ?')}
  NOASSERTRE = ${str(CAUSE_NOT_ASSERTED)}
  BEFORERE = ${str(CAUSE_ASSERTED_BEFORE)}
  NOBEFORERE = ${str(CAUSE_NOT_ASSERTED_BEFORE)}
  QBEFORERE = ${str(CAUSE_QUESTION_BEFORE)}
  CONDRE = ${str(CAUSE_COND)}
  CONDNEAR = ${CAUSE_COND_BYTES}
  WHYRE = ${str(CAUSE_WHY)}
  WHYOWNRE = ${str(CAUSE_OWN_AFTER)}
  OWNWHYRE = ${str(CAUSE_OWN_REASON)}
  OWNCANTRE = ${str(CAUSE_OWN_CANNOT)}
  OPENRE = ${str(CAUSE_OPEN_AFTER)}
  WARNRE = ${str(CAUSE_WARNS)}
  WARNBEFORERE = ${str(CAUSE_WARNS_BEFORE)}
  BYENDRE = ${str(CAUSE_BY_END)}
  BYASKRE = ${str(CAUSE_BY_ASKS)}
  BYUNKRE = ${str(CAUSE_BY_UNKNOWN_AFTER)}
  BYORRE = ${str(CAUSE_BY_OR_UNKNOWN)}
  QSTARTRE = ${str(CAUSE_QUESTION_START)}
  QENDRE = ${str(CAUSE_QUESTION_END)}
  RHETRE = ${str(CAUSE_RHETORICAL)}
  QBREAKRE = ${str(CAUSE_QUESTION_BREAK)}
  CNOUNRE = ${str(CAUSE_NOUN)}
  NEAR = ${CAUSE_NEAR_BYTES}
  MATCHMAX = ${CAUSE_MATCH_MAX}
  CENDRE = ${str(CAUSE_SENTENCE_END)}
  QM = ${str('\uff1f')}
  HOLDMAX = ${CAUSE_HOLD_MAX}
  AGAINMIN = ${REPLY_AGAIN_MIN_BYTES}
  WHOLEMIN = ${REPLY_WHOLE_MIN_BYTES}
  HELDMIN = ${HELD_REPLY_MIN_BYTES}
  HELDNOTE = ${str(HELD_NOTE)}
  QUIETNOTE = ${str(QUIET_NOTE)}
  ACKLINE = ${str(NO_ACTION_TAG)}
  OWNWAIT = ${str(OWN_WAIT_TURN_END)}
  IHMAX = ${INTERIM_HOLD_MAX}
  LOOKINGRE = ${str(STILL_LOOKING)}
  WAITSRE = ${str(WAITS_ON)}
  LOOKRE = ${str(LOOK_AFTER)}
  READERRE = ${str(TO_READER)}
  CORRRE = ${str(CORRECTS)}
  EARLIERRE = ${str(SAID_EARLIER)}
  WRONGRE = ${str(CALLED_WRONG)}
  RELAYRE = ${str(RELAY_CLAIM)}
  UNCHECKRE = ${str(NOT_CHECKED)}
  CANTRE = ${str(CANT_CHECK)}
  REFUSEDRE = ${str(SOURCE_REFUSED)}
  FIRSTRE = ${str(REASON_COMES_FIRST)}
  NAMEDRE = ${str(SOURCE_NAMED)}
  CRRE = ${str(CANT_READ)}
  CRNOTRE = ${str(CANT_READ_NOT)}
  CRFAILRE = ${str(CANT_READ_FAILED)}
  CRASK = ${str(CANT_READ_ASK)}
  CRSELF = ${str('\u6211')}
  CRENDRE = ${str(CANT_READ_SENTENCE_END)}
${HIS_RULE_VARS}
${NO_ANSWER_VARS}
${OLD_REPORT_VARS}
  OUTTOOL = ${str(names(OUTSIDE_READ_TOOLS))}
  OUTCMDRE = ${str(OUTSIDE_READ_COMMAND)}
  SRCLINERE = ${str(SOURCE_LINE)}
  HEARDRE = ${str(`(${SOURCE_LINE_HEARD.join("|")})="[^"]+"`)}
  KINDRE = ${str(`kind="(${SOURCE_LINE_KINDS.join("|")})"`)}
  SRCLINEASK = ${str(SOURCE_LINE_ASK)}
  SRCIDSMAX = ${SOURCE_LINE_IDS_MAX}
  DECCARDRE = ${str(DECISION_CARD_STATE)}
  DECHISRE = ${str(DECISION_HIS_WORDS)}
  DECPUTREAD = ${str(DECISION_PUTS_READ)}
  DECACTREAD = ${str(DECISION_DECIDES_READ)}
  CKLINERE = ${str(CHECKED_LINE)}
  UNCKLINERE = ${str(NOT_CHECKED_LINE)}
  PLBIG = ${PLACES_A_TURN_BYTES}
  DECFREECARDRE = ${str(`kind="(${DECISION_FREE_KINDS.join('|')})"`)}
  DECOPRE = ${str(`(${DECISION_OP_KEYS.join('|')})`)}
  DECACTRE = ${str(DECISION_IN_HIS_PLACE)}
  DECFREEOPRE = ${str(`"user_kind"[ \\t]*:[ \\t]*"(${DECISION_FREE_KINDS.join('|')})"`)}
  DECPUT = ${str(DECISION_PUTS)}
  DECACT = ${str(DECISION_DECIDES)}
  DECASK = ${str(DECISION_ASK)}
  DECASKEND = ${str(DECISION_ASK_END)}
  DKEYLEN = ${DECISION_ASK_KEY_BYTES}
  ASKKEEP = ${DECISION_ASKS_KEPT}
  FILEWRE = ${str(`^${EVIDENCE_FILE}$`)}
  PLMAX = ${PLACES_A_CALL_MAX}
  ASKPL = ${PLACES_AN_ASK_MAX}
  PLKEEP = ${PLACES_KEPT_BYTES}
  WHATRE = ${str(NOT_CHECKED_WHAT)}
  BREAKRE = ${str(CLAUSE_BREAK)}
  ENDRE = ${str(SENTENCE_END)}
  SPENTRE = ${str(SPENT_TURN)}
  BACKRE = ${str(POINTS_BACK)}
  OWNRE = ${str(OWN_CHECK)}
  FLAGRE = ${str(FLAG_CONTEXT)}
  DONEXRE = ${str(DONE_ANY_EXTRA)}
  KNOWNSECS = ${KNOWN_READ_HOURS * 3600}
  # A quote inside a JSON string (\"): what is between two is quoted words, cut before a claim is read.
  Q = "\\\""
  CURRE = ${str(CURRENCY_WORD)}
  WW = ${str(MCP_WRITE_WORDS.filter((w) => !MCP_NOUN_WORDS.includes(w)).join('|'))}
  MCPW = "(^|_)(" WW "|" ${str(MCP_NOUN_WORDS.join('|'))} ")(_|$)"
  STOPW = "^(" WW "|" ${str(MCP_NAME_STOP_WORDS.join('|'))} ")$"
  PASSCMD = ${str(names(WALNUT_PASS_THROUGH.command))}
  PASSMCP = ${str(WALNUT_PASS_THROUGH.mcp)}
  PICONE = ${str(PERSON_PICTURE_INLINE[0])}
  PICMANY = ${str(PERSON_PICTURE_INLINE[1])}
  SRCREAD = ${str(names(WALNUT_SOURCE_READS))}
  OPS = ${str(REPORT_OPS.join('|'))}
  WSRC = ${str(names(WALNUT_SOURCE_OPS))}
  WSTATE = ${str(WALNUT_STATE_READ)}
  WRELAY = ${str(names(WALNUT_RELAYED_READS))}
  WACT = ${str(`^(${Object.entries(WALNUT_READ_ACTIONS).map(([op, acts]) => `${op} (${acts.join('|')})`).join('|')})$`)}
  NOSRCTOOL = ${str(names(NOT_A_SOURCE_TOOLS))}
  REPORTOP = "^(" OPS ")$"
  PEEROPRE = ${str(names(TASK_MESSAGE_OPS))}
  OWNMSGRE = ${str(OWN_READ_MESSAGE)}
  OWNBLOCK = ${str(OWN_READ_BLOCK)}
  OWNFAILRE = ${str(OWN_OUTPUT_FAILED)}
  IDBEFRE = ${str(ID_ROLE_BEFORE)}
  IDAFTRE = ${str(ID_ROLE_AFTER)}
  GOESONRE = ${str(ID_GOES_ON)}
  OPENSRE = ${str(ID_LIST_OPENS)}
  HEXRE = "[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]+"
  GOESONMAX = 12
  NEGRE = ${str(NEGATED_CLAIM)}
  DONEENRE = ${str(DONE_EN)}
  DONEZHRE = ${str(DONE_ZH)}
  QUOTEOWNRE = ${str(QUOTE_LEAD_OWN)}
  QUOTEDRE = ${str(QUOTE_LEAD)}
  OWNFOUNDRE = ${str(OWN_FINDING)}
  HEARDMAX = 400
  USERSAIDRE = ${str(USER_SPEAKER)}
  USERAFTERRE = ${str(USER_SPEAKER_AFTER)}
  RELAYOFRE = ${str(RELAY_OF)}
  NOTHIMRE = ${str(NOT_HIM)}
  UNHEADRE = ${str(UNCHECKED_HEADING)}
  HANDOFFRE = ${str(CHECK_HANDOFF)}
  IDKEEP = ${READ_IDS_KEPT_BYTES}
  FLAGKEEP = ${READ_FLAGS_KEPT_BYTES}
  PEERKEEP = ${PEER_NAMED_KEPT_BYTES}
  PEERIDS = ${PEER_NAMED_IDS_MAX}
  REPORTCLI = "(^|[^A-Za-z0-9_-])walnut +tools +call +(" OPS ")( |$)"
  ANYCLI = "(^|[^A-Za-z0-9_-])walnut +tools +call "
  THREADCLI = "(^|[^A-Za-z0-9_-])walnut +tools +call +thread_[a-z_]*"
  HISWORDS = ${str(`"(${HIS_WORDS_KEYS.join('|')})"[ \t]*:[ \t]*"([^"\\\\]|\\\\.)*"`)}
}
`

const PROGRAM_TEXT = slimAwk(VARS + JESC_AWK + PROGRAM)
/** The program's file, named by its content: a session of another Walnut version, or of another role, reads its own. */
const programFile = (text: string): string => `rb-${createHash('sha256').update(text).digest('hex').slice(0, 16)}.awk`
/**
 * The state folder and the program file in it. Only a folder of this user's own that is no link is
 * used (another user of a shared /tmp could make one first): a folder that fails the check turns the
 * check off for that session, and nothing else.
 */
const place = (text: string): string => `d="\${TMPDIR:-/tmp}/walnut-readback-$(id -u)"; p="$d/${programFile(text)}"`
const OWN = '[ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ] || exit 0'
const AWK = 'umask 077; [ -O "$p" ] && WRB_DIR="$d" WRB_NAME="$WRB_NAME" LC_ALL=C awk -f "$p" 2>/dev/null'
/**
 * A turn's end, or the call after it, moves each rewritten state file over its old one (a rename is
 * whole), with what other calls appended after the turn end read it (its `.done` holds the bytes it read).
 */
const SWAP = 'for x in "$d"/*.done; do [ -f "$x" ] || continue; f=${x%.done}; n=$(cat "$x"); case $n in b[0-9]*) tail -c +$((${n#b}+1)) "$f" >>"$f.new";; esac; mv -f "$f.new" "$f"; rm -f "$x"; done 2>/dev/null'
const RUN = [AWK, SWAP, 'exit 0'].join('\n')

/**
 * The PostToolUse command: it writes the program into the state folder when it is not there yet, then
 * runs it. awk reads its program from a file, never its argv: macOS checks every new process's
 * argv, and a 20 KB one cost each call about 80 ms where the file costs 7 (measured 2026-12-04).
 * The program rides this one command only: the others read the file it wrote, and a session's
 * settings carry one copy of 60 KB, not four.
 */
const MKDIR = '[ -d "$d" ] || (umask 077; mkdir -p "$d" && chmod 700 "$d") 2>/dev/null'
/** Prompts that came before this version's program was on this host (READBACK_PROMPT_COMMAND), read now, at their own time, before this call. */
const PENDING = 'for q in "$d"/q-*.ups; do [ -f "$q" ] || continue; t=${q##*/q-}; mv -f "$q" "$q.$$" 2>/dev/null || continue; [ -O "$p" ] && WRB_LATE=1 WRB_NOW=${t%%-*} WRB_DIR="$d" WRB_NAME="$WRB_NAME" LC_ALL=C awk -f "$p" <"$q.$$" 2>/dev/null; rm -f "$q.$$"; done'
const guardCommand = (text: string): string => [
  place(text),
  MKDIR,
  OWN,
  `[ -f "$p" ] || (umask 077; printf '%s' ${shQuote(text)} > "$p.$$" && mv -f "$p.$$" "$p") 2>/dev/null`,
  PENDING,
  RUN,
].join('\n')

/**
 * The Stop and PreToolUse commands: the same program, from the file the PostToolUse command wrote.
 * Before any tool call of any session on this host ran this version, there is none and they check
 * nothing (a turn with no tool call at all on a host just started or just cleaned). Only a turn's end
 * rewrites the state file, so only it swaps it.
 */
/** (What the rule check kept of a turn's reads goes a day after its last read: lib/readback-his-rule.ts.) */
const SWEEP = 'find "$d" -type f -name "*.r[dr]" -mmin +1440 -exec rm -f {} + 2>/dev/null'
const checkCommand = (text: string): string => [place(text), OWN, AWK, SWAP, SWEEP, 'exit 0'].join('\n')
const preCommand = (text: string): string => [place(text), OWN, AWK, 'exit 0'].join('\n')
/**
 * The UserPromptSubmit command. A session's first prompt on a host comes before any tool call, so
 * before this version's program is there when it is new (2026-12-05: the first two sessions on a new
 * build had their opening message noted by nobody, and their turn fell back to the half-hour rule):
 * then the prompt's payload (its first 16 KB: whose words it holds and the numbers a notice carries)
 * waits in the folder, the user's own, and the next PostToolUse reads it before its own call, as the
 * start of a turn at its own time: a read by any call after that time counts after it.
 */
const promptCommand = (text: string): string => [
  place(text),
  MKDIR,
  OWN,
  '[ -O "$p" ] || { (umask 077; head -c 16384 >"$d/q-$(date +%s)-$$.ups") 2>/dev/null; exit 0; }',
  AWK,
  'exit 0',
].join('\n')

const commandsOf = (text: string) => ({ guard: guardCommand(text), check: checkCommand(text), pre: preCommand(text), prompt: promptCommand(text) })
const WORKER = commandsOf(PROGRAM_TEXT)
/** The same program in the words of a session that leads (lib/readback-lead-words.ts). */
const LEAD = commandsOf(forLead(PROGRAM_TEXT))
export const READBACK_GUARD_COMMAND = WORKER.guard
export const READBACK_CHECK_COMMAND = WORKER.check
export const READBACK_PRE_COMMAND = WORKER.pre
export const READBACK_PROMPT_COMMAND = WORKER.prompt

/** Seconds the CLI waits for it: the bound on what it can add to any tool call or turn end. */
const HOOK_TIMEOUT_SECS = 5

/**
 * `userName`: the user's own name (config.user.name), whose words the rule check knows him by ("Alice's rule",
 * lib/readback-his-rule.ts RULE_NAME); each command sets them first (WRB_NAME). With none, he is "you" only.
 * `leads`: Main, a VP or a Pure leader, told to have the source read, never to read it itself.
 */
export function readbackGuardHooks(env: NodeJS.ProcessEnv = process.env, userName: string | null = null, leads = false): Record<string, unknown> | null {
  if (env.WALNUT_READBACK_GUARD === '0') return null
  const words = userNameWords(userName)
  const run = leads ? LEAD : WORKER
  const named = (command: string): string => words.length ? `WRB_NAME=${shQuote(words.join('|'))}\n${command}` : command
  const check = { type: 'command', command: named(run.check), timeout: HOOK_TIMEOUT_SECS }
  return {
    PreToolUse: [{ matcher: 'Bash|mcp__walnut__.*', hooks: [{ ...check, command: named(run.pre) }] }],
    PostToolUse: [{ matcher: '*', hooks: [{ ...check, command: named(run.guard) }] }],
    // A failed call that tried a place outside the machine counts as a try (failedcall(); lib/readback-cant-read.ts).
    PostToolUseFailure: [{ matcher: '*', hooks: [{ ...check, command: named(run.pre) }] }],
    Stop: [{ hooks: [check] }],
    // From the file too: the program rides the PostToolUse command alone.
    UserPromptSubmit: [{ hooks: [{ ...check, command: named(run.prompt) }] }],
  }
}
