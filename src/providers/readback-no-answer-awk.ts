/**
 * The "question not answered" checks of the readback hook (src/providers/readback-guard-hook.ts) as awk: a reply whose
 * first paragraph only says it was not checked or hands the question on, a cause with a bare "did not check" beside
 * it, and a question the person asks again (src/lib/readback-no-answer.ts says what counts). Its functions and its
 * variables go into the hook's one program, as its own text: String.raw, so an awk escape (\140) stays as written.
 */
import {
  QUESTION_ASKED, ASKS_ABOUT_CHECK, ASKS_HAND_OFF, NOT_ANSWERED, HANDED_ON, HAND_OFF_TO, CAUSE_LOOSE, FILLER, CLAUSE_END, OWN_MARK_EN, OWN_MARK_ZH, FIRST_PARAGRAPH_BYTES,
  CAUSE_BEFORE_BYTES, QUESTION_KEEP_BYTES, QUESTION_SHOWN_BYTES, QUESTIONS_KEPT, ASKED_AGAIN_MAX_BYTES, ASKED_AGAIN_MIN_PARTS, ASKED_AGAIN_SHARE_NUM,
  ASKED_AGAIN_SHARE_DEN, NO_ANSWER_ASK, CAUSE_NOT_CHECKED_ASK, ASKED_AGAIN_NOTE,
} from '../lib/readback-no-answer.js'
import { awkString } from './readback-his-rule-awk.js'

const str = awkString

export const NO_ANSWER_AWK = String.raw`
# What the person's message (lowercased, code cut) asks: "q" a question, "c" whether it was checked, "h" a hand-off or
# who has it.
function qflags(pl) { return (pl ~ NAQRE ? "q" : "") (pl ~ NACHKRE ? "c" : "") (pl ~ NAHOFFRE ? "h" : "") }
# The person's message as the state keeps it: his words lowercased on one line, with no tab.
function qkey(pl) { pl = norm(pl); gsub(/[\t\036]/, " ", pl); sub(/^ +/, "", pl); return whole(substr(pl, 1, QKEEP)) }
# A clause with nothing in it: no letter, digit or character past ASCII.
function blank(c) { return c !~ /[a-z0-9]/ && c !~ /[^ -~\t\r\n]/ }
# What the first paragraph of a reply (lowercased) says and nothing else, clause by clause: that it was not checked or
# is not known, who has the question now; "" when a clause says anything else, or it says neither. A
# paragraph of filler only (a heading, "ok") is passed over, up to three. Quoted words and code are not the reply's own.
# (QF: what the person's messages of this turn asked.)
function noanswer(low,   t, para, r, c, d, n, h, o, k, e) {
  t = cut(cut(cut(cut(low, "\140\140\140", "\140\140\140"), "\140", "\140"), ${str('\u300c')}, ${str('\u300d')}, 1), ${str('\u201c')}, ${str('\u201d')}, 1)
  gsub(/<\/?(walnut-[a-z-]+|task-ref)[^>]*>/, " ", t)
  t = substr(t, 1, 3 * NAPARA); n = 0; h = 0; o = 0
  for (k = 0; k < 3 && !n && !h && !o && t ~ /[^ \t\r\n]/; k++) {
    sub(/^[ \t\r\n]+/, "", t)
    if (match(t, /\n[ \t\r]*\n/)) { para = substr(t, 1, RSTART - 1); t = substr(t, RSTART + RLENGTH) } else { para = t; t = "" }
    r = substr(para, 1, NAPARA); gsub(/[*_#>]+/, " ", r)
    while (r != "" && !o) {
      if (match(r, NACLRE)) { c = substr(r, 1, RSTART - 1); r = substr(r, RSTART + RLENGTH) } else { c = r; r = "" }
      d = c; gsub(HRPUNCT, " ", d); gsub(/[!-\/]|[:-@]|[{-~]|\[|\]|\\|\^|[ \t\r\n]+/, " ", d); gsub(/  +/, " ", d); sub(/^ /, "", d); sub(/ $/, "", d)
      if (blank(d) || d ~ NAFILLRE) continue
      # (Not checked or not known, with nothing before it in the clause but small words: what follows is what.)
      if (match(c, NANOTRE) && barem(substr(c, 1, RSTART - 1))) { if (index(QF, "c")) o++; else n++ }
      # (A hand-off: with who has it now in the clause, or nothing after it, and before it only small words or who.)
      else if (match(c, NAHANDRE) && (c ~ NAWHORE || blank(substr(c, RSTART + RLENGTH))) && ((e = substr(c, 1, RSTART - 1)) ~ NAWHORE || barem(e))) { if (index(QF, "h")) o++; else h++ }
      else o++
    }
  }
  if (o || !(n || h)) return ""
  return (n ? "that it was not checked or is not known" : "") (n && h ? ", and " : "") (h ? "who has the question now" : "")
}
# All of c is words for the session itself, for what it points back at, and small words (lib/readback-no-answer.ts
# OWN_MARK_WORDS). (Twice: two English words in a row share the space between them.)
function barem(c) { gsub(HRPUNCT, " ", c); gsub(NAOWNENRE, " ", c); gsub(NAOWNENRE, " ", c); gsub(NAOWNZHRE, " ", c); return blank(c) }
# The cause a text (lowercased, quotes cut) gives as its own in the paragraph before a "did not check" of its own
# that stands bare in its clause, or in the mark's own clause, with no reason it cannot be checked now in its sentence or the next; "" when none.
# Code is not prose.
function notchecked(low,   p, r, off, a, b, z, par, s, x, y, nx, m, w, q) {
  p = cut(cut(low, "\140\140\140", "\140\140\140"), "\140", "\140"); r = p; off = 0
  while (match(r, UNCHECKRE)) {
    a = off + RSTART; b = RLENGTH; off = a + b - 1; r = substr(p, off + 1)
    z = a > NACAUSE ? a - NACAUSE : 1; par = substr(p, z, a - z)
    while (match(par, /\n[ \t\r]*\n|\\n[ \t\r]*\\n/)) par = substr(par, RSTART + RLENGTH)
    # (s: the mark's clause before it; x: the paragraph before that clause.)
    s = par; x = ""
    while (match(s, NACLRE)) { x = x substr(s, 1, RSTART + RLENGTH - 1); s = substr(s, RSTART + RLENGTH) }
    y = substr(p, a + b, 200); nx = ""; w = substr(p, a, b)
    if (match(y, ENDRE)) { nx = substr(y, RSTART + RLENGTH); y = substr(y, 1, RSTART - 1); if (match(nx, ENDRE)) nx = substr(nx, 1, RSTART - 1) }
    w = w y
    if ((y ~ CANTRE && y !~ SPENTRE) || failed(y) || failed(nx)) continue
    # (After the mark, to the first comma: "not checked: the phone" names what, "not checked, for what it is worth" does not.)
    if (match(y, NACOMMARE)) y = substr(y, 1, RSTART - 1)
    if (!barem(y)) continue
    # (Bare before it too: it speaks for the paragraph before its clause. Else: for a cause its own clause gives.)
    # (Read with the mark's own sentence after it: "earlier I said it is because X. I did not check that" takes X back.)
    m = causeof((barem(s) ? x : "") s w); if (m != "") return m
    # (A looser cause word in the sentence right before a mark that stands in a clause of its own; not one taken back.)
    if (barem(s) && !TB) {
      q = x; sub(NATAILRE, "", q); while (match(q, ENDRE)) q = substr(q, RSTART + RLENGTH)
      if (match(q, NALOOSERE)) { m = substr(q, RSTART); if (substr(m, 1, 1) !~ /[a-z]/ && substr(m, 2, 1) ~ /[a-z]/) m = substr(m, 2); m = whole(substr(m, 1, SHOW + 20)); gsub(/[\t\n\r"\\]/, " ", m); return m }
    }
  }
  return ""
}
# The numbers of a text, in order.
function digits(t) { gsub(/[^0-9]+/, " ", t); return t }
# Half of "the same question": enough of the parts of a (English words by their stems, windows of Chinese) are in b,
# and both name the same numbers.
function sameq(a, b,   i, k) {
  hrparts(a); if (HPN < AGAINPARTS || digits(a) != digits(b)) return 0
  k = 0; for (i = 1; i <= HPN; i++) if (index(b, HP[i])) k++
  return k * AGAINDEN >= HPN * AGAINNUM
}
# The questions the person asked in the last day that a turn end followed (a reply went out), oldest first: AQ[1..NAQ]
# their words, AQT their times. (The state file is closed first: this event already wrote to it, and one awk reads
# nothing from a file it holds open for writing.)
function askedq(   line, f, n, w, tm) {
  NAQ = 0; n = 0; close(F)
  while ((getline line < F) > 0) {
    split(line, f, "\t")
    if (f[1] == "a" && NOW - f[2] < KNOWNSECS && index(f[3], "q")) { w[++n] = f[4]; tm[n] = f[2] + 0 }
    else if (f[1] == "e") while (NAQ < n) { NAQ++; AQ[NAQ] = w[NAQ]; AQT[NAQ] = tm[NAQ] }
  }
  close(F)
}
# The person's message (p: his own words) is noted for what it asks; one that asks an earlier question again, in its
# words, gets a line of context (not a prompt read late: its turn is already under way).
function noteq(p, late,   pl, f, k, i) {
  pl = cut(cut(tolower(substr(p, 1, 4000)), "\140\140\140", "\140\140\140"), "\140", "\140"); f = qflags(pl); if (f == "") return
  k = qkey(pl)
  if (index(f, "q") && !late && length(norm(pl)) <= AGAINMAX) {
    askedq()
    for (i = NAQ; i >= 1; i--) if (sameq(k, AQ[i]) && sameq(AQ[i], k)) {
      printf "{\"hookSpecificOutput\":{\"hookEventName\":\"UserPromptSubmit\",\"additionalContext\":\"%s\"}}\n", jesc("Walnut readback: the person asked this before (" ago(NOW - AQT[i]) ") " AGAINNOTE)
      break
    }
  }
  print "a\t" NOW "\t" f "\t" k >> F
}
`

export const NO_ANSWER_VARS = String.raw`
  NAQRE = ${str(QUESTION_ASKED)}
  NACHKRE = ${str(ASKS_ABOUT_CHECK)}
  NAHOFFRE = ${str(ASKS_HAND_OFF)}
  NANOTRE = ${str(NOT_ANSWERED)}
  NAHANDRE = ${str(HANDED_ON)}
  NAWHORE = ${str(HAND_OFF_TO)}
  NALOOSERE = ${str(CAUSE_LOOSE)}
  NATAILRE = ${str('([.!?]|\u3002|\uff01|\uff1f| |\\\\n|\n)+$')}
  NAFILLRE = ${str(FILLER)}
  NACLRE = ${str(CLAUSE_END)}
  NACOMMARE = ${str('(\uff0c|,)')}
  NAOWNENRE = ${str(OWN_MARK_EN)}
  NAOWNZHRE = ${str(OWN_MARK_ZH)}
  NAPARA = ${FIRST_PARAGRAPH_BYTES}
  NACAUSE = ${CAUSE_BEFORE_BYTES}
  QKEEP = ${QUESTION_KEEP_BYTES}
  QSHOW = ${QUESTION_SHOWN_BYTES}
  QKEPT = ${QUESTIONS_KEPT}
  AGAINMAX = ${ASKED_AGAIN_MAX_BYTES}
  AGAINPARTS = ${ASKED_AGAIN_MIN_PARTS}
  AGAINNUM = ${ASKED_AGAIN_SHARE_NUM}
  AGAINDEN = ${ASKED_AGAIN_SHARE_DEN}
  NAASK = ${str(NO_ANSWER_ASK)}
  NACAUSEASK = ${str(CAUSE_NOT_CHECKED_ASK)}
  AGAINNOTE = ${str(ASKED_AGAIN_NOTE)}
`.trim()
