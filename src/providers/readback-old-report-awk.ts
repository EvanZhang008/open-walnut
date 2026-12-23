/**
 * The "report made hours ago" check of the readback hook (src/providers/readback-guard-hook.ts) as awk: when a
 * report read by its id was made, and how old a report is in words (src/lib/readback-old-report.ts says what
 * counts). Its functions and its variables go into the hook's one program, as its own text.
 */
import { OLD_REPORT_HOURS, REPORT_LATEST, REPORT_LIVE, REPORT_ROW, REPORT_ROW_ROLE, REPORT_ROW_TIME, REPORT_TIME_SLACK_SECS, PRESENT_STATE, OLD_REPORT_ASK, OLD_REPORT_BELOW, OLD_REPORT_UNTIL } from '../lib/readback-old-report.js'
import { awkString } from './readback-his-rule-awk.js'

const str = awkString

export const OLD_REPORT_AWK = String.raw`
# Seconds since 1970 of a UTC date and time (awk has no portable date parser: the day count is the Julian day number).
function utcsecs(y, mo, d, h, mi,   a, yy, mm) {
  a = int((14 - mo) / 12); yy = y + 4800 - a; mm = mo + 12 * a - 3
  return (d + int((153 * mm + 2) / 5) + 365 * yy + int(yy / 4) - int(yy / 100) + int(yy / 400) - 32045 - 2440588) * 86400 + h * 3600 + mi * 60
}
# When the report a read showed was made: the newest time, not past now, that it gives for the task's newest report
# (task_get's latest line) or for a row of its conversation the task itself wrote (lib/readback-old-report.ts
# REPORT_TIME_KEYS); 0 when it gives none. ORLIVE: that newest one is a task's status of something live (REPORT_LIVE_KINDS).
function reportat(t,   r, x, best, n, i, rows) {
  t = tolower(t); gsub(/\\/, "", t); best = 0; r = t; ORLIVE = 0
  while (match(r, ORLATESTRE)) { x = stamp(substr(r, RSTART + RLENGTH - 16, 16)); r = substr(r, RSTART + RLENGTH); if (x > best) { best = x; ORLIVE = r ~ ORLIVERE } }
  n = split(t, rows, ORROWRE)
  for (i = 2; i <= n; i++) if (index(rows[i], ORROLE "\"") == 1 && match(rows[i], ORSTAMPRE)) { x = stamp(substr(rows[i], RSTART + RLENGTH - 16, 16)); if (x > best) { best = x; ORLIVE = 0 } }
  return best
}
# What a text (lowercased, quotes cut) passes on that a task's report can go old under: 0 nothing, 1 a cause or a
# number in a sentence of its own words, 2 one told as holding now in that sentence (lib/readback-old-report.ts
# PRESENT_STATE; a sentence ends where a cause's does, CENDRE). Code and Walnut's tags are not its words. need: the answer that settles it (1 when the report is a
# live status: the first cause or number is enough). (TB is causeof()'s: kept.)
function nowclaim(low, need,   p, s, best, tb) {
  p = cut(cut(low, "\140\140\140", "\140\140\140"), "\140", "\140"); gsub(/<\/?(walnut-[a-z-]+|task-ref)[^>]*>/, " ", p); best = 0; tb = TB
  while (p != "" && best < need) {
    if (match(p, CENDRE)) { s = substr(p, 1, RSTART - 1); p = substr(p, RSTART + RLENGTH) } else { s = p; p = "" }
    if (s !~ /[0-9a-z]/ && s !~ /[^ -~\t\r\n]/) continue
    if (causeof(s) == "" && s !~ NUMRE) continue
    best = s ~ ORNOWRE ? 2 : 1
  }
  TB = tb
  return best
}
# The seconds of "YYYY-MM-DD?HH:MM"; 0 when it is past now.
function stamp(m,   x) { x = utcsecs(substr(m, 1, 4) + 0, substr(m, 6, 2) + 0, substr(m, 9, 2) + 0, substr(m, 12, 2) + 0, substr(m, 15, 2) + 0); return x <= NOW + ORSLACK ? x : 0 }
# How old, in words.
function oldfor(d) { return d < 172800 ? int(d / 3600) " h" : int(d / 86400) " days" }
`

export const OLD_REPORT_VARS = String.raw`
  ORSECS = ${OLD_REPORT_HOURS * 3600}
  ORSLACK = ${REPORT_TIME_SLACK_SECS}
  ORLATESTRE = ${str(REPORT_LATEST)}
  ORROWRE = ${str(REPORT_ROW)}
  ORROLE = ${str(REPORT_ROW_ROLE)}
  ORSTAMPRE = ${str(REPORT_ROW_TIME)}
  ORNOWRE = ${str(PRESENT_STATE)}
  ORLIVERE = ${str(REPORT_LIVE)}
  ORASK = ${str(OLD_REPORT_ASK)}
  ORUNTIL = ${str(OLD_REPORT_UNTIL)}
  ORBELOW = ${str(OLD_REPORT_BELOW)}
`.trim()
