/**
 * The rule check of the readback hook (src/providers/readback-guard-hook.ts) as awk: a reply or a report that cites a
 * rule of the user's is held unless something read this turn holds it (src/lib/readback-his-rule.ts says what counts).
 * Its functions and its variables go into the hook's one program, as its own text: String.raw, so an awk escape (\036,
 * \140) stays as written.
 */
import {
  RULE_CITE, RULE_CITE_EN, RULE_CITE_ZH, RULE_CITE_NOT, RULE_DATE, RULE_DATE_CUE, RULE_DATE_COUNT, RULE_DATE_HITS_MAX, RULE_HIS_ROW,
  RULE_NAME, RULE_READ_OPS, RULE_FILE, RULE_READ_KEEP_BYTES, RULE_PROMPT_KEEP_BYTES, RULE_TURN_KEEP_BYTES, RULE_WINDOW_BYTES, RULE_WINDOW_STEP,
  RULE_WINDOW_SHARE, RULE_BODY_BYTES, RULE_DATE_NEAR_BYTES, RULE_ASK, RULE_STOP_WORDS, RULE_YOU,
} from '../lib/readback-his-rule.js'

/** A string as an awk string literal. */
export const awkString = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
const str = awkString
/** Whole names, any of xs, as an awk pattern. */
export const awkNames = (xs: readonly string[]): string => `^(${xs.join('|')})$`
const names = awkNames

export const HIS_RULE_AWK = String.raw`
# Text as the rule check compares it: lowercased, with no markdown marks and white space as one space; nl: line breaks
# (and a "\n" a JSON answer still holds) kept as \036.
function norm(t, nl) { t = tolower(t); if (nl) gsub(/\n|\\n/, "\036", t); gsub(/[*_\140]+/, "", t); gsub(/([ \t\r\n]|\\t)+/, " ", t); return t }
# The parts of b (lowercased; lib/readback-his-rule.ts RULE_WINDOW_*) a read must hold a share of, as HP[1..HPN]: its
# English words by their stems, and windows of its Chinese.
function hrparts(b,   t, c, i, k, w, nw, ws) {
  HPN = 0; t = b; gsub(/[^a-z0-9]+/, " ", t); nw = split(t, ws, " ")
  for (i = 1; i <= nw; i++) { w = ws[i]; if (length(w) < 4 || index(HRSTOP, " " w " ")) continue; sub(/(ing|ed|es|s)$/, "", w); if (substr(w, length(w)) == substr(w, length(w) - 1, 1)) w = substr(w, 1, length(w) - 1); if (length(w) >= 3) HP[++HPN] = w }
  # (Each run of Chinese on its own: a window across a word of English between two runs is in no read.)
  c = b; gsub(/[ -~]+/, "\037", c); gsub(HRPUNCT, "\037", c); nw = split(c, ws, "\037")
  for (k = 1; k <= nw; k++) { c = ws[k]; if (length(c) < HRW && length(c) >= 2 * HRSTEP) HP[++HPN] = c; for (i = 1; i + HRW - 1 <= length(c); i += HRSTEP) HP[++HPN] = substr(c, i, HRW) }
}
# Whether hay holds the share of HP (yes when there is none).
function overlapp(hay,   i, k) { k = 0; for (i = 1; i <= HPN; i++) if (index(hay, HP[i]) && (++k) * HRSHARE >= HPN) return 1; return HPN == 0 }
# What this turn read, as RD and its lines RDA[1..RDN]: of where his rules are kept (F.rr) the newest HRTKEEP bytes, then
# its own message and its other reads (F.rd), HRTKEEP bytes in all. RDZ: RD with no white space or line breaks, for words
# a file of rules wraps onto its next line.
function hrload(   l, n, i, k, rr) {
  RDL = 1; n = 0; while ((getline l < (F ".rr")) > 0) rr[++n] = l; close(F ".rr")
  RD = ""; k = 0; for (i = n; i >= 1 && (k += length(rr[i])) <= HRTKEEP; i--) RD = "\036" rr[i] RD
  while ((getline l < (F ".rd")) > 0) if (length(RD) < 2 * HRTKEEP) RD = RD "\036" l; close(F ".rd")
  RDN = split(RD, RDA, "\036"); RDZ = RD; gsub(/[ \036]+/, "", RDZ)
}
# A read's answer, normalized, for the rule check of this turn: one of where his rules are kept (rule, F.rr) always, any
# other (F.rd) while the turn's other reads kept are under HRTKEEP bytes (RDY, counted in the state's "y" lines).
# (Written a piece of under 4 KB at a time, each a write of its own: parallel calls append whole lines.)
function keeprd(s, rule,   p, t, f, n, k) {
  p = index(s, "\"tool_response\":"); if (!p) return
  if (!LOADED) load(); if (!rule && RDY >= HRTKEEP) return
  t = substr(norm(BSET ? substr(BRESP, 17) : dec(substr(s, p + 16, HRKEEP * 2)), 1), 1, HRKEEP); n = length(t); f = F (rule ? ".rr" : ".rd")
  while (t != "") { k = 3800; if (length(t) > k && match(substr(t, 3000, 800), /\036[^\036]*$/)) k = 2999 + RSTART; print substr(t, 1, k) >> f; close(f); t = substr(t, k + 1) }
  if (!rule) { RDY += n; print "y\t" n >> F }
}
# A message's words as JSON holds them (a tool's input, a CLI's argument): only the quotes of the words stay quotes.
function hrtext(x) { gsub(/\\\\/, "\002", x); gsub(/\\"/, "\003", x); x = dec(x); gsub(/"/, " ", x); gsub(/\003/, "\"", x); gsub(/\002/, "\\", x); return x }
# The first date of d (lib/readback-his-rule.ts RULE_DATE, RULE_DATE_CUE, RULE_DATE_COUNT) that is one, as "m d"; "".
function hrdate(d,   p, l, x, n, dp) {
  while (match(d, HRDATERE)) {
    p = RSTART; l = RLENGTH; x = substr(d, p, l)
    if ((x !~ /[\/.]/ || x ~ /20[0-9][0-9][-\/.]/ || substr(d, 1, p) ~ HRCUERE) && (index(x, HRYUE) || substr(d, p + l - 1) !~ HRCOUNTRE)) {
      gsub(/[^0-9]+/, " ", x); n = split(x, dp, " "); return (dp[n - 1] + 0) " " (dp[n] + 0)
    }
    d = substr(d, p + 1)
  }
  return ""
}
# A sentence of the text that cites his rule (lib/readback-his-rule.ts RULE_CITE; quoted words and code are not the
# session's own) whose words, date or quoted words nothing read this turn holds: why, with HRWORDS the citation; "".
function hisrule(text,   t, r, sn, nx, c, a0, b0, m, why, body, d, ds, dp, mm, dd, re, ok, q, a, b, g, i, j, k, qs, l, p, n, w) {
  t = cut(cut(tolower(text), "\140\140\140", "\140\140\140"), "\140", "\140"); r = t; HRWORDS = ""
  while (r != "") {
    if (match(r, CRENDRE)) { sn = substr(r, 1, RSTART - 1); r = substr(r, RSTART + RLENGTH) } else { sn = r; r = "" }
    c = cut(cut(cut(sn, ${str('「')}, ${str('」')}, 1), ${str('“')}, ${str('”')}, 1), "\"", "\"", 1); gsub(HRNOTRE, " ", c)
    if (!match(c, HRCITERE)) continue
    # (In a message to another task "you" is that task, not the user: only his name, or "he", cites him there. A
    # "you" citation is blanked and the sentence read again: "as you said, <his name>'s rule is ..." still cites him.)
    if (HRPEER) { while (RSTART && substr(c, RSTART, RLENGTH) ~ HRYOURE) { g = ""; while (length(g) < RLENGTH) g = g " "; c = substr(c, 1, RSTART - 1) g substr(c, RSTART + RLENGTH); match(c, HRCITERE) }; if (!RSTART) continue }
    a0 = RSTART; b0 = RLENGTH; m = substr(c, a0, b0); why = ""
    # (An English citation starts on the byte before its first word and may end on the byte after its last.)
    if (m ~ HRCITEENRE && m !~ HRCITEZHRE) { if (substr(m, 1, 1) !~ /[a-z]/) m = substr(m, 2); if (substr(m, length(m)) !~ /[a-z]/) m = substr(m, 1, length(m) - 1) }
    if (!RDL) hrload()
    # (The words it quotes as his, each in something read; with quotes, they are the words the sentence cites.)
    qs = ""
    for (k = 1; k <= 3 && why == ""; k++) {
      q = sn; a = k == 1 ? ${str('「')} : k == 2 ? ${str('“')} : "\""; b = k == 1 ? ${str('」')} : k == 2 ? ${str('”')} : "\""
      while (why == "" && (i = index(q, a)) > 0) { q = substr(q, i + length(a)); j = index(q, b); if (!j) break; g = norm(substr(q, 1, j - 1)); qs = qs " " substr(q, 1, j - 1); q = substr(q, j + length(b)); gsub(/ /, "", g); if (length(g) >= 6 && !index(RDZ, g)) why = "the words it quotes as his (\"" substr(g, 1, 60) "\") are in nothing read this turn" }
    }
    # (Its words: what follows the citation first. None, as "your rule:" before a list: the next sentence or item.)
    body = qs != "" ? qs : substr(c, a0 + b0) " " substr(c, 1, a0 - 1); d = substr(c, a0 > 30 ? a0 - 30 : 1, b0 + (a0 > 30 ? 30 : a0 - 1) + 90)
    hrparts(body); if (!HPN && r != "") { nx = r; if (match(nx, CRENDRE)) nx = substr(nx, 1, RSTART - 1); body = body " " nx; hrparts(body) }
    if (why == "" && !HPN) why = "it gives none of the rule's words, so nothing read this turn can be checked to hold it"
    # (A date next to the citation: on a rule read this turn, with the sentence's words near it.)
    if (why == "" && (ds = hrdate(d)) != "") {
      split(ds, dp, " "); mm = dp[1]; dd = dp[2]
      gsub(HRDATERE, " ", body); hrparts(substr(body, 1, HRBODY))
      re = "(^|[^0-9])0?" mm "[-/.]0?" dd "([^0-9]|$)|(^|[^0-9])" mm " ?" HRYUE " ?0?" dd "([^0-9]|$)"
      ok = 0; g = 0
      # (Near it: on its own line, as a list of rules writes "rule (12-15)". A time stamp, 2026-12-15T10:00, dates what
      # follows it, in a row of his: a task's row from the user, a thread message's "at".)
      for (i = 1; i <= RDN && !ok && g < HRHITS; i++) {
        l = RDA[i]
        while (!ok && g++ < HRHITS && match(l, re)) {
          p = RSTART; n = RLENGTH
          if (substr(l, p + n - 1, 2) ~ /^t[0-9]/) {
            w = substr(l, p + n); for (j = i + 1; j <= RDN && length(w) < 2 * HRNEAR; j++) w = w " " RDA[j]
            w = substr(w, 1, 2 * HRNEAR); j = index(w, "timestamp"); if (j) w = substr(w, 1, j - 1)
            ok = substr(l, p > 80 ? p - 80 : 1, p > 80 ? 80 : p - 1) ~ HRHISROW && overlapp(w)
          }
          else ok = overlapp(substr(l, p > HRNEAR ? p - HRNEAR : 1, (p > HRNEAR ? HRNEAR : p - 1) + n + HRNEAR))
          l = substr(l, p + n)
        }
      }
      if (!ok) why = "the date " mm "-" dd " is on no rule read this turn with its words"
    }
    # (No date: its words together, on one line of a read or the lines beside it.)
    else if (why == "") {
      hrparts(substr(body, 1, HRBODY)); ok = overlapp(RDZ) ? 0 : -1
      for (i = 1; !ok && i <= RDN; i++) ok = overlapp(RDA[i - 1] " " RDA[i] " " RDA[i + 1])
      if (ok < 1) why = "its words are in nothing read this turn"
    }
    if (why != "") { HRWORDS = m; return why }
  }
  return ""
}
`

export const HIS_RULE_VARS = String.raw`
  HRCITERE = ${str(RULE_CITE)}
  HRYOURE = ${str(RULE_YOU)}
  HRCITEENRE = ${str(`(${RULE_CITE_EN.join('|')})`)}
  HRCITEZHRE = ${str(`(${RULE_CITE_ZH.join('|')})`)}
  HRNOTRE = ${str(RULE_CITE_NOT)}
  HRDATERE = ${str(RULE_DATE)}
  HROPRE = ${str(names(RULE_READ_OPS))}
  HRFILERE = ${str(RULE_FILE)}
  HRKEEP = ${RULE_READ_KEEP_BYTES}
  HRPKEEP = ${RULE_PROMPT_KEEP_BYTES}
  HRTKEEP = ${RULE_TURN_KEEP_BYTES}
  HRW = ${RULE_WINDOW_BYTES}
  HRSTEP = ${RULE_WINDOW_STEP}
  HRSHARE = ${RULE_WINDOW_SHARE}
  HRBODY = ${RULE_BODY_BYTES}
  HRNEAR = ${RULE_DATE_NEAR_BYTES}
  HRASK = ${str(RULE_ASK)}
  HRYUE = ${str('\u6708')}
  HRCUERE = ${str(RULE_DATE_CUE)}
  HRHITS = ${RULE_DATE_HITS_MAX}
  HRCOUNTRE = ${str(RULE_DATE_COUNT)}
  HRHISROW = ${str(RULE_HIS_ROW)}
  HRSTOP = ${str(` ${RULE_STOP_WORDS.join(' ')} `)}
  HRPUNCT = ${str(`(${['\uff0c', '\u3002', '\uff1a', '\uff1b', '\uff01', '\uff1f', '\u3001', '\u300c', '\u300d', '\u201c', '\u201d', '\uff08', '\uff09'].join('|')})`)}
  # (The words of the user's own name, from the hook's command (lib/user-name-words.ts): letters and digits joined by
  # a bar. They take the place of RULE_NAME in each pattern; with none, RULE_NAME stays, which no lowercased text holds.)
  HRNAME = tolower(ENVIRON["WRB_NAME"]); HRNT = HRNAME; gsub(/[a-z0-9|]/, "", HRNT); if (HRNT ~ /[ -~]/ || HRNAME ~ /^[|]|[|]$|[|][|]/) HRNAME = ""
  if (HRNAME != "") {
    HRNT = "(" HRNAME ")"; gsub(/${RULE_NAME}/, HRNT, HRCITERE); gsub(/${RULE_NAME}/, HRNT, HRCITEENRE); gsub(/${RULE_NAME}/, HRNT, HRCITEZHRE); gsub(/${RULE_NAME}/, HRNT, HRNOTRE); gsub(/${RULE_NAME}/, HRNT, HRCUERE)
    HRNN = split(HRNAME, HRNW, "|"); for (HRNI = 1; HRNI <= HRNN; HRNI++) HRSTOP = HRSTOP HRNW[HRNI] " "
  }
`.trim()
