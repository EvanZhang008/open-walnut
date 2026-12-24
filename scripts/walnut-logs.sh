#!/usr/bin/env bash
#
# walnut-logs.sh — investigation toolkit for Walnut logs & sessions.
#
# Log layout (all under $LOG_DIR, default /tmp/open-walnut, or ~/.cache/open-walnut
# when another user on this machine owns /tmp/open-walnut):
#   open-walnut-<YYYY-MM-DD>.log   structured JSON, one obj per line (PRIMARY — has time/traceId/reqId)
#   server.log                     human-readable mirror (HH:MM:SS LVL [subsystem] msg {json})
# The local session daemon's own dir ($DAEMON_LOG_DIR: ~/.cache/open-walnut, or $LOG_DIR on an
# install whose daemon still runs from there; scripts/lib/daemon-dir.sh):
#   daemon-d-<pid>-<id>.log        per-daemon-instance JSON logs (remote/local session spawns)
#   sessions.json                  session registry of a daemon program; a host's one service
#                                  (serve, lead) keeps it in its state dir instead
#                                  (src/providers/session-registry-path.ts)
# Streams ($STREAMS_DIR, default ~/.open-walnut/tmp/streams; legacy /tmp fallback):
#   <sid>.jsonl / .jsonl.err / .pipe / .pgid   per-session CLI output (source of truth)
#
# Usage:
#   scripts/walnut-logs.sh diagnose [sid] [mins] ⭐⭐ AUTO-CLASSIFY each send's slowness → names the bug (event-loop / Bug D mid-turn stall / slow resume / queued behind a cold resume) + p50/p90 summary; a row with no delivery line reads by its fate: CLI-settled (= delivered), PARKED (reason), HELD (prompt), else STUCK
#   scripts/walnut-logs.sh flips [mins]         NEED_ACTION moves a new turn undid within 30s (<=5/20/30s), by who moved in/back: the monitor for the 20s hand-back hold (default 30min, 0=all)
#   scripts/walnut-logs.sh busstorm [sid]       ⭐ quantify high-freq streaming fan-out per global subscriber (verify interest-set; spot a new storm source)
#   scripts/walnut-logs.sh trace <sid>          per-message timeline: dispatch→RPC→enqueue→route→delivered, w/ deltas + hasPipe/path
#   scripts/walnut-logs.sh pipe <sid>           hasPipe/lifecycle transitions (start vs attach, exit, reap) — why a send was queued
#   scripts/walnut-logs.sh session <sid>        full timeline for a session (enqueue→deliver→result)
#   scripts/walnut-logs.sh delivery [sid]       message enqueue→delivered latency table (all or one sid)
#   scripts/walnut-logs.sh slow [ms]            deliveries slower than <ms> (default 3000)
#   scripts/walnut-logs.sh req <reqId|traceId>  every log line carrying a request/trace id
#   scripts/walnut-logs.sh task <taskId>        every log line for a task
#   scripts/walnut-logs.sh daemon <sid>         which daemon log serves a sid + its lines
#   scripts/walnut-logs.sh jsonl <sid>          locate + tail a session's CLI .jsonl stream
#   scripts/walnut-logs.sh bundle <sid> [mins]  freeze an all-layer evidence bundle for a sid (mirrors the in-process captureBundle)
#   scripts/walnut-logs.sh metrics [pfx] [mins] windowed latency histograms (http/llm/tool/search/eventloop; prefix filter, default 60min; live: GET /api/metrics)
#   scripts/walnut-logs.sh ttft [sid] [mins]    ⭐ time-to-first-text per turn: turn wide-event firstThinking/Text/Tool + per-layer first-emit/arrival lines — attributes "text shows late" to model vs pipeline
#   scripts/walnut-logs.sh file <substr> [mins] ⭐ ONE timeline for ONE file: reads + writes + refusals + the editor's own decisions, interleaved — "who overwrote my file?" starts here
#   scripts/walnut-logs.sh stalls [mins]        ⭐ stall flight records (verdict, loop CPU vs hold, GC, paging) + the kept CPU profiles; summarize one with scripts/stall-profile-summary.mjs
#   scripts/walnut-logs.sh loop [mins]          ⭐ event-loop health for the window (default 24h): probe-late count/sum/max, stall families, slow routes, slow health-monitor and plugin ticks, process RSS/CPU — the daily "is the server responsive?" check
#   scripts/walnut-logs.sh errors [n]           last n ERR/WARN lines (default 40)
#   scripts/walnut-logs.sh desktop [mins]       ⭐ Mac app page-process memory curve + recycles/crashes (default 24h) — "Mac app laggy?" starts here
#   scripts/walnut-logs.sh replica --host <alias> [mins]  one host replica: presence changes, forwards by outcome, away answers, journal appends + drains, conflicts, letters, copy rounds (host lines via the Mac's GET /api/replicas/logs)
#   scripts/walnut-logs.sh grep <pattern>       raw grep across today's JSON log
#   scripts/walnut-logs.sh tail [n]             follow the live JSON log (n lines back, default 40)
#
# No `-e`: this is an interactive query tool, and a grep that matches nothing
# (exit 1) is a normal "no results" outcome, not a fatal error — `-e` would
# abort the whole script and print nothing for a valid-but-empty query.
set -uo pipefail

# The server's log dir: /tmp/open-walnut, or ~/.cache/open-walnut when another user on
# this machine owns that one (scripts/lib/daemon-dir.sh).
. "$(dirname "${BASH_SOURCE[0]}")/lib/daemon-dir.sh"
LOG_DIR="${WALNUT_LOG_DIR:-$(walnut_log_dir)}"
# The local session daemon's own dir (its daemon-d-*.log): the same dir on an older install or
# when WALNUT_DAEMON_DIR names one, else ~/.cache/open-walnut.
DAEMON_LOG_DIR="$(walnut_daemon_dir)"
# Every daemon log, the daemon's own dir first, each file once.
daemon_logs() {
  local d f seen=""
  for d in "$DAEMON_LOG_DIR" "$LOG_DIR"; do
    case ":$seen:" in *":$d:"*) continue ;; esac
    seen="$seen:$d"
    for f in "$d"/daemon-d-*.log; do [[ -f "$f" ]] && printf '%s\n' "$f"; done
  done
}
# Prod streams moved to ~/.open-walnut/tmp/streams (2026-08, reboot-surviving);
# fall back to the legacy /tmp dir for pre-move sessions still writing there.
if [[ -n "${WALNUT_STREAMS_DIR:-}" ]]; then
  STREAMS_DIR="$WALNUT_STREAMS_DIR"
elif [[ -d "$HOME/.open-walnut/tmp/streams" ]]; then
  STREAMS_DIR="$HOME/.open-walnut/tmp/streams"
else
  STREAMS_DIR="/tmp/open-walnut-streams"
fi
JSON_LOG="$LOG_DIR/open-walnut-$(date +%Y-%m-%d).log"

# Fall back to most recent dated log if today's doesn't exist yet.
if [[ ! -f "$JSON_LOG" ]]; then
  JSON_LOG="$(ls -tL "$LOG_DIR"/open-walnut-*.log 2>/dev/null | head -1 || true)"
fi

die() { echo "error: $*" >&2; exit 1; }
need_log() { [[ -f "$JSON_LOG" ]] || die "no JSON log found in $LOG_DIR"; }

# Timestamps are UTC but the filename uses the LOCAL date, so a session active
# across UTC-midnight has rows split over two files. Commands that stitch a
# whole session timeline scan the two most-recent dated logs, oldest-first.
recent_logs() { ls -tL "$LOG_DIR"/open-walnut-*.log 2>/dev/null | head -2 | tail -r 2>/dev/null || ls -tL "$LOG_DIR"/open-walnut-*.log 2>/dev/null | head -2; }

# Pretty-print selected fields from matching JSON lines: HH:MM:SS LVL [sub] message  {extras}
fmt() {
  jq -rc 'select(.time) |
    ((.time | sub("^.*T";"") | sub("\\..*$";""))) as $t |
    "\($t) \(.level[0:3]|ascii_upcase) [\(.subsystem // "?")] \(.message)" +
    ( [ to_entries[] | select(.key|test("^(time|level|subsystem|message)$")|not)
        | "\(.key)=\(.value|tostring)" ] | if length>0 then "  {"+join(" ")+"}" else "" end )'
}

cmd="${1:-}"; shift || true

case "$cmd" in
  session)
    sid="${1:?usage: session <sid>}"; need_log
    echo "── timeline for session $sid (from $JSON_LOG) ──"
    grep -aF "$sid" "$JSON_LOG" | fmt
    ;;

  delivery)
    need_log
    sid="${1:-}"
    echo "── enqueue→delivered latency (deliveryMs from 'message delivered' lines) ──"
    if [[ -n "$sid" ]]; then
      grep -aF "$sid" "$JSON_LOG" | grep -aF '"message delivered"' | \
        jq -rc '"\(.time|sub("^.*T";"")|sub("\\..*$";""))  path=\(.path)  deliveryMs=\(.deliveryMs)  count=\(.count)  msg=\(.messageId)  sid=\(.sessionId)"'
    else
      grep -aF '"message delivered"' "$JSON_LOG" | \
        jq -rc '"\(.time|sub("^.*T";"")|sub("\\..*$";""))  path=\(.path)  deliveryMs=\(.deliveryMs)  count=\(.count)  sid=\(.sessionId)"'
    fi
    ;;

  slow)
    need_log
    thresh="${1:-3000}"
    echo "── deliveries slower than ${thresh}ms ──"
    grep -aF '"message delivered"' "$JSON_LOG" | \
      jq -rc --argjson t "$thresh" 'select(.deliveryMs >= $t) |
        "\(.time|sub("^.*T";"")|sub("\\..*$";""))  deliveryMs=\(.deliveryMs)  path=\(.path)  sid=\(.sessionId)  msg=\(.messageId)"'
    ;;

  diagnose)
    # Auto-classify WHY a send was slow, per message, then summarize. This is the
    # "tell me which bug it is" entry point — pairs enqueue→route→delivered by
    # messageId (qm-…), measures the felt wait, and labels the cause so we don't
    # have to eyeball the raw trace every time.
    # Usage: diagnose [sid] [mins]  — mins defaults to 30 (recent window so old
    # historical stalls don't pollute "is it happening NOW?"); pass 0 for all-time.
    # A row with no 'message delivered' line still has a fate, and only a row with
    # none is STUCK: the CLI settling the line ('queued line settled by the CLI')
    # IS its delivery, at that time; a parked row is PARKED with its reason
    # (session_live: open in a terminal elsewhere); a row behind a permission
    # prompt or an unconfirmed line is HELD. (2026-10-29: all 20 "STUCK" rows of a
    # log study had one of these fates.)
    sid="${1:-}"; mins="${2:-30}"
    echo "── send-latency diagnosis${sid:+ for $sid} (last ${mins}min; 0=all) — auto-labelled cause ──"
    # shellcheck disable=SC2046
    python3 - "$sid" "$mins" $(recent_logs) <<'PY'
import sys,json
from datetime import datetime,timezone
sid=sys.argv[1]; mins=float(sys.argv[2]); files=sys.argv[3:]
# Log timestamps are UTC ('...Z'); parse as UTC so the window math matches wall clock.
cutoff = (datetime.now(timezone.utc).timestamp()*1000 - mins*60000) if mins>0 else 0
def ms(t):
    try: return datetime.strptime(t[:23],'%Y-%m-%dT%H:%M:%S.%f').replace(tzinfo=timezone.utc).timestamp()*1000
    except: return None
# Per-message timeline keyed by messageId (qm-…). The routing-send + cannot-inject
# logs carry sessionId but NOT messageId, so we attach them to the most-recent
# not-yet-routed enqueue for that sid. Once a message is tagged with a routing
# decision (path/hasPipe) or a stall, those fields are LOCKED so a later
# processNext routing-send for the same message can't overwrite the mid-turn path.
msgs={}   # messageId -> {enq, deliv, settled, parked, held, sid, path, hasPipe, stall, ...}
# Cold resumes per session: when the server started one, and when a 'message
# delivered path=resume' came (the CLI booted). A send routed injectMidTurn with
# hasPipe=False inside that window waited for the boot, not on Bug D (2026-11-08:
# a 56 s send was a 29 s pre-spawn wait plus a 27 s CLI boot on a 120 MB transcript).
resumes={}        # sid -> [start ms]
resume_delivs={}  # sid -> [delivered ms]
RESUME_LOOKBACK_MS=120000
# A line held for the boot goes in moments after the resume's own delivery line.
RESUME_TAIL_MS=5000
def cold_resume_for(s,enq,deliv):
    for r in resumes.get(s,()):
        if not (enq-RESUME_LOOKBACK_MS <= r <= deliv): continue
        booted=min((t for t in resume_delivs.get(s,()) if t>=r),default=None)
        if booted is not None and deliv-RESUME_TAIL_MS <= booted <= deliv+1000: return r
    return None
# Exact message names (src/providers/claude-code-session.ts, src/core/session-queue-park.ts).
SETTLED='queued line settled by the CLI, rows leave the queue'
PARKED='message parked: permanent delivery failure'
UNPARKED='parked message un-parked by user action'
HELD={'messages wait behind a pending permission prompt':'prompt',
      'line waits for the previous one to be confirmed':'previous line unconfirmed'}
import re
def park_reason(r):
    r=str(r or '?')
    # session_live: another process (a terminal) holds the session; the row waits for a Retry.
    h=re.search(r'open in a terminal.*?\((Claude Code )?(pid \d+[^)]*)\)',r)
    if h: return 'session_live, held elsewhere: '+h.group(2)
    return r.split('. ')[0][:90]
for f in files:
    for l in open(f,errors='ignore'):
        if sid and sid[:8] not in l: continue
        try: d=json.loads(l)
        except: continue
        m=d.get('message',''); tm=ms(d.get('time',''))
        if tm is None or tm<cutoff: continue
        s=d.get('sessionId') or ''
        mid=d.get('messageId')
        if m=='resuming session via CLI' and s:
            resumes.setdefault(s,[]).append(tm)
        if m=='message delivered' and d.get('path')=='resume' and s:
            resume_delivs.setdefault(s,[]).append(tm)
        if m=='message enqueued' and mid:
            msgs.setdefault(mid,{})['enq']=tm; msgs[mid]['sid']=s
        elif m=='handleSend: routing send' and mid is None:
            cand=[k for k,v in msgs.items() if v.get('sid')==s and not v.get('routed')]
            if cand:
                last=max(cand,key=lambda k:msgs[k].get('enq',0))
                msgs[last]['routed']=True
                for k in ('path','hasPipe','activeProcessing','pid','processStatus'):
                    if k in d: msgs[last][k]=d[k]
        elif 'cannot inject' in m:   # Bug D fingerprint (only emitted pre-fix)
            cand=[k for k,v in msgs.items() if v.get('sid')==s and not v.get('stall')]
            if cand:
                last=max(cand,key=lambda k:msgs[k].get('enq',0)); msgs[last]['stall']=True
        elif 'delegating to processNext' in m:  # Bug D post-fix fingerprint
            cand=[k for k,v in msgs.items() if v.get('sid')==s and not v.get('delegated')]
            if cand:
                last=max(cand,key=lambda k:msgs[k].get('enq',0)); msgs[last]['delegated']=True
        elif m=='message delivered' and mid:
            msgs.setdefault(mid,{})['deliv']=tm
            # delivery path is the FINAL path; keep the earlier routing path separately
            msgs[mid]['dpath']=d.get('path'); msgs[mid]['deliveryMs']=d.get('deliveryMs')
        # ---- the other fates a queued row can have (no 'message delivered' line) ----
        elif m==SETTLED and isinstance(d.get('messageIds'),list):
            # The CLI took the line itself (it named the line's uuid); the rows leave the
            # queue here, so this IS the delivery and its time is the latency's end.
            for i in d['messageIds']:
                v=msgs.setdefault(i,{})
                if 'settled' not in v: v['settled']=tm; v['settleWhy']=d.get('why')
        elif m==PARKED and mid:
            v=msgs.setdefault(mid,{}); v['parked']=tm; v['parkReason']=park_reason(d.get('reason'))
        elif m==UNPARKED and mid:
            msgs.setdefault(mid,{})['unparked']=tm
        elif m in HELD and isinstance(d.get('messageIds'),list):
            why=HELD[m]
            if d.get('permissions'): why+=': '+','.join(map(str,d['permissions']))
            for i in d['messageIds']: msgs.setdefault(i,{})['held']=why
rows=[]
for mid,v in msgs.items():
    if 'enq' not in v: continue   # enqueued before the window: its fate alone is not a message to judge
    enq=v.get('enq')
    # Delivered = the first of a 'message delivered' line and the CLI settling the line.
    ends=[x for x in (v.get('deliv'),v.get('settled')) if x is not None]
    deliv=min(ends) if ends else None
    if deliv is not None and v.get('deliv') is None: v['dpath']='cli-settled'
    e2d = (deliv-enq) if (enq and deliv) else None     # enqueue→delivered (the felt wait)
    path=v.get('path'); hp=v.get('hasPipe'); stall=v.get('stall'); deleg=v.get('delegated')
    # A row whose fate says why it waited (the CLI settled it, or it was HELD) is
    # labelled by that fate; the Bug D routing fingerprint is only a detail then.
    by_fate = (v.get('deliv') is None and v.get('settled') is not None) or bool(v.get('held'))
    route = '; routed injectMidTurn, hasPipe=False' if path=='injectMidTurn' and str(hp)=='False' else ''
    # ---- classify (most specific first) ----
    label='ok'
    if e2d is None and v.get('parked') and not (v.get('unparked',0)>v['parked']):
        label=f'PARKED ({v.get("parkReason")})'
    elif e2d is None and v.get('held'):
        label=f'HELD ({v.get("held")})'
    elif e2d is None and v.get('unparked'):
        label='STUCK (un-parked by the user, no delivery since)'
    elif e2d is None:
        label='STUCK (enqueued, no fate in window: not delivered, settled, parked or held)'
    elif stall and not by_fate:
        label='BUG D: mid-turn stall (cannot-inject on stale hasPipe=False)'
    elif deleg and not by_fate and e2d is not None and e2d>3000:
        label='Bug D path (delegated to processNext) but still slow — investigate'
    elif path=='injectMidTurn' and str(hp)=='False' and not by_fate and e2d is not None and e2d>3000 \
            and v.get('processStatus') not in (None, 'running'):
        # The routing line names the process state (2026-10-29): a send while a start or an
        # attach is still under way waits for it in injectMidTurn, so the wait is the start.
        label=f'SEND DURING START (process {v.get("processStatus")}; the wait is the start, not Bug D)'
    elif path=='injectMidTurn' and str(hp)=='False' and not by_fate and e2d is not None and e2d>3000 \
            and cold_resume_for(v.get('sid'),enq,deliv) is not None:
        label='QUEUED BEHIND COLD RESUME (waited for the CLI to boot; split the wait with spawn: pre-spawn steps)'
    elif path=='injectMidTurn' and str(hp)=='False' and not by_fate and e2d is not None and e2d>3000:
        label='BUG D: mid-turn stall (injectMidTurn, stale hasPipe=False)'
    elif e2d is not None and e2d>3000 and v.get('held'):
        label=f'HELD then delivered ({v.get("held")}{route})'
    elif e2d is not None and e2d>3000 and v.get('dpath')=='resume':
        label='SLOW RESUME (CLI dead → --resume cold path)'
    elif e2d is not None and e2d>3000:
        label=f'SLOW DELIVER (enqueue→delivered, path={v.get("dpath") or path}{route})'
    rows.append((enq or 0,mid,e2d,(path or v.get('dpath')),hp,v.get('deliveryMs'),label))
rows.sort()
def fmt(x): return f'{x:8.0f}ms' if isinstance(x,(int,float)) else '        ?'
print(f"  {'time':10} {'enq→deliv':>11} {'route-path':>13} {'hasPipe':>7}  cause")
worst={}
for enq,mid,e2d,path,hp,dms,label in rows:
    ts=datetime.fromtimestamp(enq/1000,timezone.utc).strftime('%H:%M:%S') if enq else '   ?    '
    print(f"  {ts:10} {fmt(e2d):>11} {str(path):>13} {str(hp):>7}  {label}")
    if label!='ok': worst[label]=worst.get(label,0)+1
def pct(vals,p):
    vals=sorted(v for v in vals if v is not None)
    return vals[min(len(vals)-1,int(len(vals)*p/100))] if vals else None
e2ds=[r[2] for r in rows]
print(f"\n  n={len(rows)} messages")
print(f"  enqueue→delivered: p50={fmt(pct(e2ds,50))} p90={fmt(pct(e2ds,90))} max={fmt(max([x for x in e2ds if x is not None],default=0))}")
if worst:
    print("  ── causes seen (count × label) ──")
    for k,c in sorted(worst.items(),key=lambda x:-x[1]): print(f"    {c:3}×  {k}")
else:
    print("  ✅ no slow sends in window")
if not rows: print("  (no messages found — check sid / log window)")
PY
    ;;

  flips)
    # flips [mins] — moves into NEED_ACTION that a new turn undid within 30 s, from
    # the 'phase transition' lines (taskId, oldPhase, newPhase, trigger, source).
    # The monitor for the hand-back hold (src/core/user-status-sync.ts
    # HANDBACK_SETTLE_MS = 20 s, commit 0d4df963f): flips still happen in the PHASE,
    # but one undone within the hold must never reach the stored user status. So the
    # number to watch is "undone after the hold" (20-30 s): those could reach it.
    # With a build that logs 'user-status: hand-back held' / 'now needs you', each
    # flip is checked: REACHED = a 'now needs you' for the task between its move in
    # and its move back. Older logs (neither line) print the column as skipped.
    # Split by who moved the task in (trigger/source) and who moved it back.
    # mins defaults to 30 like diagnose; 0 = all of the two most recent logs.
    mins="${1:-30}"
    if [[ "$mins" == "0" ]]; then since="1970-01-01T00:00:00"; else
      since=$(date -u -v "-${mins}M" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "-${mins} minutes" '+%Y-%m-%dT%H:%M:%S')
    fi
    logs=$(recent_logs); [[ -n "$logs" ]] || die "no JSON log found in $LOG_DIR"
    echo "── NEED_ACTION flips: moves into NEED_ACTION a new turn undid within 30s (last ${mins}min; 0=all; since ${since}Z) ──"
    # shellcheck disable=SC2086
    # Three line kinds, in time order: the phase moves, and the user-status writer's
    # own lines (src/core/user-status-sync.ts): 'hand-back held' when it holds a
    # hand-back, 'now needs you' when the stored status really moves into needs.
    cat $logs | grep -aE '"message":"(phase transition|user-status: hand-back held|user-status: now needs you)"' | jq -R -r --arg since "$since" '
      fromjson? | select(.time >= $since and (.taskId // "") != "") |
      [ ((.time[0:19] + "Z" | fromdateiso8601) + (((.time[20:23] | tonumber?) // 0) / 1000)),
        .time, .taskId, (.newPhase // "-"),
        (((.trigger // "") + "/" + ((.source // "") | tostring))[0:60]),
        (if .message == "phase transition" then "phase" elif .message == "user-status: hand-back held" then "held" else "needs" end) ] | @tsv' |
      awk -F'\t' -v hold=20 '
        function top(arr, title,   k, cmd) {
          print title; fflush()
          cmd = "sort -rn | head -8"
          for (k in arr) printf "    %5d  %s\n", arr[k], k | cmd
          close(cmd)
        }
        $6 == "held" { held++; if (!($3 in heldTask)) { heldTask[$3] = 1; heldTasks++ }; next }
        $6 == "needs" { needs++; needsAt[$3] = $1 + 0; next }
        {
          t = $1 + 0; tid = $3; np = $4; who = $5
          if ((tid in lastP) && lastP[tid] == "NEED_ACTION" && (np == "IN_PROGRESS" || np == "WAITING")) {
            d = t - lastT[tid]
            if (d >= 0 && d <= 30) {
              n++
              if (d <= 5) n5++
              if (d <= hold) n20++
              # Reached Needs you: the stored status moved into needs between the two moves.
              r = ((tid in needsAt) && needsAt[tid] >= lastT[tid] && needsAt[tid] <= t)
              if (r) { reached++; if (d <= hold) reachedIn++; reachedBy[lastW[tid]]++ }
              rs = r ? "  REACHED Needs you" : ""
              inBy[lastW[tid]]++; backBy[who]++; pair[lastW[tid] "  ->  " who]++
              if (d > hold) late[++nl] = sprintf("    %s  %s  %.1fs  in=%s back=%s%s", $2, tid, d, lastW[tid], who, rs)
              ex[n % 5] = sprintf("    %s  %s  %.1fs  in=%s back=%s%s", $2, tid, d, lastW[tid], who, rs)
            }
          }
          if (np == "NEED_ACTION") entries++
          lastP[tid] = np; lastT[tid] = t; lastW[tid] = who
        }
        END {
          printf "  NEED_ACTION entries=%d  undone within 30s=%d  (<=5s %d, <=%ds %d, %d-30s %d)\n", entries, n, n5, hold, n20, hold, n - n20
          if (n == 0) { print "  (no flips in the window)"; exit }
          printf "  undone within the %ds hold (the hold should keep these off the user status): %d\n", hold, n20
          printf "  undone AFTER the hold (could reach the user status): %d\n", n - n20
          if (held + needs > 0) {
            printf "  user-status lines in the window: hand-back held=%d (tasks %d)  now needs you=%d\n", held, heldTasks, needs
            printf "  flips that REACHED Needs you: %d of %d  (undone within the hold: %d, after it: %d)\n", reached, n, reachedIn, reached - reachedIn
            if (reachedIn > 0) print "  !! a flip undone within the hold reached Needs you: the hold is not holding"
            if (reached > 0) top(reachedBy, "  ── flips that reached Needs you, by who moved them in ──")
          } else {
            print "  reached Needs you: column skipped (no user-status hand-back held / now needs you lines in the window: a build older than those lines)"
          }
          top(inBy, "  ── moved into NEED_ACTION by (trigger/source) ──")
          top(backBy, "  ── moved back by (trigger/source) ──")
          top(pair, "  ── in -> back pairs ──")
          if (nl > 0) { print "  ── undone after the hold (newest 5) ──"; for (i = (nl > 5 ? nl - 4 : 1); i <= nl; i++) print late[i] }
          print "  ── newest flips ──"
          for (i = n - 4; i <= n; i++) if (i >= 1) print ex[i % 5]
        }'
    ;;

  busstorm)
    # Quantify how many high-frequency streaming events each GLOBAL subscriber was
    # woken for. After the interest-set fix only main-ai + session-hooks should have
    # nonzero counts; a narrow subscriber showing up = interest regression or a new
    # global subscriber added without an interest array. Also totals raw fan-out.
    # Usage: busstorm [sid] [mins] — mins defaults to 30 so historical pre-fix counts
    # don't pollute "is a storm happening NOW?"; pass 0 for all-time. NOTE: needs the
    # bus 'event delivered' debug log — only present when LOG_LEVEL includes debug.
    sid="${1:-}"; mins="${2:-30}"
    echo "── streaming fan-out per subscriber${sid:+ for $sid} (last ${mins}min; 0=all) — only main-ai + session-hooks expected ──"
    # shellcheck disable=SC2046
    python3 - "$sid" "$mins" $(recent_logs) <<'PY'
import sys,json
from datetime import datetime,timezone
from collections import Counter
sid=sys.argv[1]; mins=float(sys.argv[2]); files=sys.argv[3:]
cutoff = (datetime.now(timezone.utc).timestamp()*1000 - mins*60000) if mins>0 else 0
def ms(t):
    try: return datetime.strptime(t[:23],'%Y-%m-%dT%H:%M:%S.%f').replace(tzinfo=timezone.utc).timestamp()*1000
    except: return None
STREAM={'session:text-delta','session:thinking-delta','session:tool-use','session:tool-result','session:usage-update'}
per=Counter(); total=Counter()
for f in files:
    for l in open(f,errors='ignore'):
        if '"event delivered"' not in l: continue
        if sid and sid[:8] not in l: continue
        try: d=json.loads(l)
        except: continue
        if cutoff and (ms(d.get('time','')) or 0)<cutoff: continue
        nm=d.get('name'); sub=d.get('subscriber')
        if nm in STREAM:
            per[sub]+=1; total[nm]+=1
if not per:
    print("  (no streaming 'event delivered' lines in window — bus debug logging may be off, or no active streaming)")
else:
    # The narrow {global:true} subscribers interest-set was supposed to silence.
    # If ANY of these show up on streaming events, the interest array regressed
    # (or a new global subscriber was added without one) — that's the real alarm.
    REGRESSION={'audio-transcriber','search-v2-task-sync','search-v2-session-sync','dependency-unblock'}
    print("  per subscriber (woken count for streaming events):")
    for sub,c in per.most_common():
        if sub in ('main-ai','session-hooks'):
            flag='   ✅ expected (needs streaming)'
        elif sub in REGRESSION:
            flag='   🚨 INTEREST REGRESSION — global subscriber back on streaming fan-out'
        else:
            # named subscriber reached via destinations:['*'] broadcast — normal, not
            # an interest-set concern (interest only gates {global:true}). Watch volume.
            flag='   (named, via wildcard broadcast — normal)'
        print(f"    {c:8}  {sub}{flag}")
    print("  per event type (raw fan-out):")
    for nm,c in total.most_common(): print(f"    {c:8}  {nm}")
PY
    ;;

  trace)
    sid="${1:?usage: trace <sid>}"
    echo "── per-message trace for $sid (dispatch → RPC → enqueue → route → delivered) ──"
    # shellcheck disable=SC2046
    python3 - "$sid" $(recent_logs) <<'PY'
import sys,json
from datetime import datetime
sid=sys.argv[1]; files=sys.argv[2:]
def ms(t):
    try: return datetime.strptime(t[:23],'%Y-%m-%dT%H:%M:%S.%f').timestamp()*1000
    except: return None
rows=[]
for f in files:
    for l in open(f,errors='ignore'):
        if sid[:8] not in l: continue
        try: d=json.loads(l)
        except: continue
        if (d.get('sessionId') or '')[:len(sid)]!=sid and sid not in l: continue
        t=d.get('time',''); m=d.get('message','')
        rows.append((ms(t),t,d))
rows=[r for r in rows if r[0] is not None]
rows.sort(key=lambda r:r[0])
# stages we care about, in order
STAGES=['[send] dispatching','session message via RPC','message enqueued','handleSend: routing send',
        'messages batched for delivery','message sent via stdin','injected mid-turn','message delivered',
        'cannot inject','no FIFO pipe','triggering processNext','rehydrating','forcing --resume','consuming pending']
prev=None
for tm,t,d in rows:
    m=d.get('message','')
    if not any(s in m for s in STAGES): continue
    dt=f"+{tm-prev:7.0f}ms" if prev is not None else "        start"
    extra=''
    for k in ('path','hasPipe','activeProcessing','pid','deliveryMs','count','messageId','found','model','mode'):
        if k in d: extra+=f" {k}={d[k]}"
    print(f"  {t[11:23]} {dt}  {m[:46]:46}{extra}")
    prev=tm
if not rows: print("  (no rows — check sid; logs scanned:", ", ".join(files)+")")
PY
    ;;

  pipe)
    sid="${1:?usage: pipe <sid>}"
    echo "── hasPipe / lifecycle (start sets hasPipe=true; attach historically did NOT) for $sid ──"
    # shellcheck disable=SC2046
    python3 - "$sid" $(recent_logs) <<'PY'
import sys,json
sid=sys.argv[1]; files=sys.argv[2:]
KEYS=['session started','attached to session','RemoteSessionManager: send failed','exit','session_state',
      'reap','onExit','no FIFO pipe','cannot inject','routing send','stopped']
for f in files:
    for l in open(f,errors='ignore'):
        if sid[:8] not in l: continue
        try: d=json.loads(l)
        except: continue
        m=d.get('message','')
        if not any(k in m for k in KEYS): continue
        extra=''
        for k in ('hasPipe','alive','pid','path','activeProcessing','reason','state','process_status'):
            if k in d: extra+=f" {k}={d[k]}"
        print(f"  {d.get('time','')[11:23]} [{d.get('subsystem','?')}] {m[:50]:50}{extra}")
PY
    ;;

  req)
    id="${1:?usage: req <reqId|traceId>}"; need_log
    echo "── lines carrying id $id ──"
    grep -aF "$id" "$JSON_LOG" | fmt
    ;;

  task)
    tid="${1:?usage: task <taskId>}"; need_log
    echo "── lines for task $tid ──"
    grep -aF "$tid" "$JSON_LOG" | fmt
    ;;

  daemon)
    sid="${1:?usage: daemon <sid>}"
    echo "── daemon logs serving $sid ──"
    while IFS= read -r f; do
      [[ -f "$f" ]] || continue
      if grep -aqF "$sid" "$f"; then
        echo; echo "### $f"
        grep -aF "$sid" "$f" | jq -rc '"\(.ts|sub("^.*T";"")|sub("\\..*$";""))  \(.msg)  \( {state:.newState,reason:.reason,pid:.pid}|tostring )"' 2>/dev/null \
          || grep -aF "$sid" "$f"
      fi
    done < <(daemon_logs)
    ;;

  jsonl)
    sid="${1:?usage: jsonl <sid>}"
    f="$STREAMS_DIR/$sid.jsonl"
    [[ -f "$f" ]] || die "no stream file at $f"
    echo "── $f ($(wc -l < "$f") lines, $(du -h "$f" | cut -f1)) — last 20 ──"
    tail -20 "$f"
    [[ -s "$STREAMS_DIR/$sid.jsonl.err" ]] && { echo "── stderr ($sid.jsonl.err) ──"; tail -20 "$STREAMS_DIR/$sid.jsonl.err"; }
    ;;

  bundle)
    # Freeze an all-layer evidence bundle for a sid. Mirrors the in-process
    # captureBundle (src/core/observability/bundle.ts): same dir layout + same
    # six artifacts, so a bundle made here is interchangeable with an auto-made
    # one. We replicate with grep/tail rather than importing dist/ because the
    # observability module is inlined into the big cli.js/server.js bundles —
    # there's no standalone dist/core/observability/bundle.js to import.
    sid="${1:?usage: bundle <sid> [mins]}"; mins="${2:-60}"
    # Bundles live in the kept log dir; $LOG_DIR/incidents links to it (bundle.ts), next to the source
    # logs — NOT under OPEN_WALNUT_HOME, which git-sync commits. Matches bundle.ts.
    ts="$(date +%s)000"   # epoch ms (matches Date.now() in the in-process version)
    dir="$LOG_DIR/incidents/$sid-$ts"
    mkdir -p "$dir"
    cutoff_ms=$(( ($(date +%s) - mins * 60) * 1000 ))
    included=(); missing=()

    # 1. server.log.txt — sid lines from the 2 most-recent dated logs, windowed.
    #    UTC time field vs local filename: scan both recent files (recent_logs).
    : > "$dir/server.log.txt"
    for f in $(recent_logs); do
      # Keep lines newer than cutoff. jq's fromdateiso8601 only accepts whole-second
      # ISO ('…40Z'), so strip the '.222' millis first. A line whose time we can't
      # parse is KEPT (don't drop evidence over a parse miss) by defaulting to $c.
      grep -aF "$sid" "$f" 2>/dev/null | jq -rc --argjson c "$cutoff_ms" \
        'select((try ((.time | sub("\\.[0-9]+";"")) | fromdateiso8601 * 1000) catch $c) >= $c)' \
        2>/dev/null >> "$dir/server.log.txt" || true
    done
    if [[ -s "$dir/server.log.txt" ]]; then included+=("server.log.txt"); else
      rm -f "$dir/server.log.txt"; missing+=("server.log.txt: no $sid lines in last ${mins}min"); fi

    # 2. cli.jsonl.tail.txt — last 200 lines of the CLI stream (+ .err), probing
    #    both stream dirs (local embedded vs remote daemon write to different ones).
    jsonl=""
    for d in "$STREAMS_DIR" "$LOG_DIR/streams"; do
      [[ -f "$d/$sid.jsonl" ]] && { jsonl="$d/$sid.jsonl"; break; }
    done
    if [[ -n "$jsonl" ]]; then
      { echo "### $jsonl (last 200 lines)"; tail -200 "$jsonl"; } > "$dir/cli.jsonl.tail.txt"
      if [[ -s "$jsonl.err" ]]; then
        { echo; echo "### $jsonl.err (stderr, last 200 lines)"; tail -200 "$jsonl.err"; } >> "$dir/cli.jsonl.tail.txt"
      fi
      included+=("cli.jsonl.tail.txt")
    else
      missing+=("cli.jsonl.tail.txt: no .jsonl stream for $sid")
    fi

    # 3. cli-debug.txt — the CLI's own --debug log (local host only).
    dbg="$HOME/.claude/debug/$sid.txt"
    if [[ -f "$dbg" ]]; then
      tail -200 "$dbg" > "$dir/cli-debug.txt"; included+=("cli-debug.txt")
    else
      missing+=("cli-debug.txt: no $dbg (remote sessions write it on the remote host)")
    fi

    # 4. daemon.log.txt — sid lines across every daemon-d-*.log, labelled by file.
    : > "$dir/daemon.log.txt"
    while IFS= read -r f; do
      [[ -f "$f" ]] || continue
      if grep -aqF "$sid" "$f"; then
        { echo "### $f"; grep -aF "$sid" "$f"; } >> "$dir/daemon.log.txt"
      fi
    done < <(daemon_logs)
    if [[ -s "$dir/daemon.log.txt" ]]; then included+=("daemon.log.txt"); else
      rm -f "$dir/daemon.log.txt"; missing+=("daemon.log.txt: no daemon-d-*.log mentions $sid"); fi

    # 5. turn-events.txt — the wide obs "turn" records for this sid.
    : > "$dir/turn-events.txt"
    for f in $(recent_logs); do
      grep -aF "$sid" "$f" 2>/dev/null | grep -aF '"subsystem":"obs"' | grep -aF '"message":"turn"' \
        >> "$dir/turn-events.txt" || true
    done
    if [[ -s "$dir/turn-events.txt" ]]; then included+=("turn-events.txt"); else
      rm -f "$dir/turn-events.txt"; missing+=("turn-events.txt: no obs turn events for $sid in last ${mins}min"); fi

    # 6. meta.json — same shape as the in-process bundle.
    inc_json=$(printf '%s\n' "${included[@]:-}" | jq -R . | jq -sc 'map(select(.!=""))')
    mis_json=$(printf '%s\n' "${missing[@]:-}" | jq -R . | jq -sc 'map(select(.!=""))')
    jq -n --arg sid "$sid" --arg at "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" \
      --argjson w "$mins" --argjson inc "$inc_json" --argjson mis "$mis_json" \
      '{sessionId:$sid, capturedAt:$at, windowMins:$w, filesIncluded:$inc, notesIfMissing:$mis}' \
      > "$dir/meta.json"

    echo "── evidence bundle for $sid (window ${mins}min) ──"
    echo "  dir:     $dir"
    echo "  files:   ${included[*]:-(none)}"
    [[ ${#missing[@]} -gt 0 ]] && printf '  missing: %s\n' "${missing[@]}"
    ;;

  file)
    # ⭐ ONE timeline for ONE file: every read, every write, every refusal, and the
    # editor's own decisions, interleaved in time order across both dated logs.
    #
    # Why this exists: on 2026-09-05 the Files panel wrote a stale copy of a remote
    # doc back four times, and reconstructing it meant hand-grepping three different
    # message shapes in two files. The causal chain is always the same shape —
    # a READ teaches the editor a hash, the editor's LOCK advances, then a WRITE
    # goes out under that lock — so it belongs in one command.
    #
    # Reads the substring against the server lines' `.path` AND the browser lines'
    # serialized `.args`, so `file final-design` catches both halves.
    # Usage: file <path-substring> [mins]   (mins default 0 = all)
    sub="${1:?usage: file <path-substring> [mins]}"; mins="${2:-0}"
    echo "── timeline for files matching '$sub' (last ${mins}min; 0=all) ──"
    # shellcheck disable=SC2046
    python3 - "$sub" "$mins" $(recent_logs) <<'PY'
import sys, json
from datetime import datetime, timezone
sub = sys.argv[1]; mins = float(sys.argv[2]); files = sys.argv[3:]
cutoff = (datetime.now(timezone.utc).timestamp() * 1000 - mins * 60000) if mins > 0 else 0
def ms(t):
    try: return datetime.strptime(t[:23], '%Y-%m-%dT%H:%M:%S.%f').replace(tzinfo=timezone.utc).timestamp() * 1000
    except Exception: return None
# The server messages that touch a file's bytes, plus anything the editor says.
SERVER = ('file read', 'file write', 'file write refused', 'file saved', 'file saved (remote)')
rows = []
for f in files:
    for line in open(f, errors='ignore'):
        if 'file read' not in line and 'file write' not in line \
           and 'file saved' not in line and 'file-editor' not in line:
            continue
        if sub not in line:
            continue
        try: d = json.loads(line)
        except Exception: continue
        t = ms(d.get('time', ''))
        if cutoff and (t or 0) < cutoff: continue
        msg = d.get('message', '')
        if d.get('subsystem') == 'browser':
            # Browser lines carry their fields as a JSON STRING in .args.
            try: a = json.loads(d.get('args') or '{}')
            except Exception: a = {}
            if sub not in json.dumps(a): continue
            rows.append((t, 'browser', msg.replace('[file-editor] ', ''), a))
        elif msg in SERVER:
            rows.append((t, 'server', msg, d))
rows.sort(key=lambda r: r[0] or 0)
def hm(t): return datetime.fromtimestamp(t / 1000, timezone.utc).strftime('%H:%M:%S.%f')[:-3] if t else '??'
def g(d, *keys):
    out = []
    for k in keys:
        v = d.get(k)
        if v is not None and v != '': out.append(f'{k}={v}')
    return ' '.join(out)
reads = writes = refused = 0
shrinks = []
for t, src, msg, d in rows:
    if msg == 'file read':
        reads += 1
        arrow = '  <-- read '
        detail = g(d, 'status', 'hash', 'inm', 'track', 'size', 'ms')
    elif msg == 'file write':
        writes += 1
        arrow = '  --> WRITE'
        detail = g(d, 'writer', 'origin', 'hashBefore', 'hashAfter', 'expectedHash',
                   'sizeBefore', 'sizeAfter', 'shrankBy')
        if d.get('shrankBy'): shrinks.append((hm(t), d))
    elif msg == 'file write refused':
        refused += 1
        arrow = '  xxx REFUSED'
        detail = g(d, 'reason', 'writer', 'origin', 'expectedHash', 'currentHash',
                   'sizeBefore', 'attemptedSize', 'wouldHaveShrunkBy')
    elif src == 'browser':
        arrow = '  ..  editor'
        detail = g(d, 'source', 'gen', 'lockBefore', 'lockAfter', 'armedMs',
                   'armedGen', 'currentGen', 'expectedHash', 'textLen',
                   'armedTextLen', 'reason', 'attempt', 'version', 'size', 'error')
        detail = f'{msg}: {detail}' if detail else msg
    else:
        arrow = '  ..  server'
        detail = g(d, 'size', 'host')
        detail = f'{msg}: {detail}' if detail else msg
    print(f'{hm(t)} {arrow} {detail}')
print(f'\n── {len(rows)} events: {reads} reads, {writes} writes, {refused} refused ──')
if shrinks:
    print('\n!! WRITES THAT SHRANK THE FILE (the 2026-09-05 incident\'s signature) !!')
    for at, d in shrinks:
        print(f'   {at}  writer={d.get("writer")} shrankBy={d.get("shrankBy")} '
              f'{d.get("sizeBefore")} -> {d.get("sizeAfter")} bytes  path={d.get("path")}')
    print('   A `user` write shrinking a file is someone deleting text. A `live` or')
    print('   `merge` write shrinking it by a lot is the stale-write-back bug: check the')
    print('   `editor buffer installed` line just before it for a lock/gen mismatch.')
PY
    ;;

  loop)
    # loop [mins] — the daily event-loop health check. Reads the two most recent
    # dated logs (UTC stamps vs local filename) and prints, for the window:
    #   1. probe-late events: how often the loop was held, for how long in total,
    #      and the longest hold (a hold over 1s is what a user feels as "stuck");
    #   2. the same for the histogram stall detector, with what held the loop (heldBy);
    #   3. slow routes by path (count, p50, max) from the request logger;
    #   4. slow health-monitor ticks and slow plugin sync ticks;
    #   5. the store-shape counters if the server logged any;
    #   6. the live process: pid, RSS, CPU%, uptime.
    # Compare a day against the previous one; a new family in (3) or a rising
    # max in (1) is a bottleneck to profile (kill -USR1 <pid>, then CDP).
    mins="${1:-1440}"
    if [[ "$mins" == "0" ]]; then since="1970-01-01T00:00:00Z"; else
      since=$(date -u -v "-${mins}M" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "-${mins} minutes" '+%Y-%m-%dT%H:%M:%S')
    fi
    logs=$(recent_logs); [[ -n "$logs" ]] || die "no JSON log found in $LOG_DIR"
    echo "── event loop, last ${mins}min (since ${since}Z) ──"
    # shellcheck disable=SC2086
    cat $logs | grep -aF 'event-loop blocked (probe late)' | jq -rs --arg since "$since" '
      map(select(.time >= $since)) | map(.lateByMs) |
      if length == 0 then "probe-late: none" else
      sort | "probe-late: n=\(length) sumMs=\(add) maxMs=\(max) p50=\(.[length/2|floor]) over1s=\(map(select(. > 1000)) | length)" end'
    # shellcheck disable=SC2086
    cat $logs | grep -aF 'event-loop stall detected (histogram)' | jq -rs --arg since "$since" '
      map(select(.time >= $since)) |
      if length == 0 then "stalls (histogram): none" else
      "stalls (histogram): n=\(length) maxMs=\(map(.maxMs) | max) offCpu=\(map(select(.offCpu == true)) | length), held by:",
      # What held the loop (heldBy). A line that names nothing, or is older than the field, says only
      # what was open meanwhile. Flight records are one kind here: `stalls` lists them by id.
      (map(if .heldBy then (.heldBy | sub("^flight record .*"; "a flight record (see: stalls)")) else "open: \(.suspectSection // "none")" end)
        | group_by(.) | map({ by: .[0], n: length }) | sort_by(-.n) | (.[:15][] | "  \(.n)  \(.by)"), (if length > 15 then "  and \(length - 15) more" else empty end)) end'
    echo "── slow routes (request logger, >= 500ms) ──"
    # shellcheck disable=SC2086
    cat $logs | grep -aE '"subsystem":"web".*→ [0-9]{3} \(' | jq -r --arg since "$since" '
      select(.time >= $since) | select(.subsystem == "web") |
      (.message | capture("^(?<m>[A-Z]+) (?<p>[^ ?]+)[^→]*→ (?<s>[0-9]+) \\((?<ms>[0-9]+)ms\\)")) as $r |
      select(($r.ms | tonumber) >= 500) |
      "\($r.m) \($r.p | gsub("/[0-9a-f-]{8,}"; "/:id")) \($r.ms)"' 2>/dev/null |
      awk '{ k=$1" "$2; n[k]++; s[k]+=$3; if ($3>m[k]) m[k]=$3 } END { for (k in n) printf "%5d  avg=%6d  max=%6d  %s\n", n[k], s[k]/n[k], m[k], k }' | sort -rn | head -15
    echo "── slow ticks ──"
    # shellcheck disable=SC2086
    cat $logs | grep -aE 'health monitor: check\(\) slow|sync: slow tick|GET /api/tasks slow' | jq -r --arg since "$since" '
      select(.time >= $since) | .message' | sort | uniq -c | sort -rn
    # shellcheck disable=SC2086
    cat $logs | grep -aF 'health monitor: check() slow' | jq -rs --arg since "$since" '
      map(select(.time >= $since)) | if length == 0 then empty else
      "health-monitor slow ticks: n=\(length) maxMs=\(map(.totalMs) | max) worstPhase=\(map(.phases // {} | to_entries | max_by(.value) | "\(.key)=\(.value)") | .[0:3] | join(","))" end'
    # A hold of minutes with the daemon log silent for the same minutes is the
    # machine asleep, not the loop (2026-09-29: a 501s "probe late" was a nap on
    # battery). macOS keeps the sleep/wake record in pmset; count it for the window.
    if command -v pmset >/dev/null 2>&1; then
      epoch=$(date -j -u -f '%Y-%m-%dT%H:%M:%S' "$since" '+%s' 2>/dev/null || echo "")
      local_since=$([[ -n "$epoch" ]] && date -r "$epoch" '+%Y-%m-%d %H:%M' 2>/dev/null || echo "")
      if [[ -n "$local_since" ]]; then
        naps=$(pmset -g log 2>/dev/null | awk -v s="$local_since" '$1" "$2 >= s' | grep -cE '(DarkWake|Wake from|Entering Sleep)' || true)
        echo "── system sleep/wake events in the window: ${naps:-0} (a hold that spans one is not a loop stall) ──"
      fi
    fi
    echo "── live process ──"
    pid=$(lsof -nP -iTCP:3456 -sTCP:LISTEN -t 2>/dev/null | head -1)
    if [[ -n "$pid" ]]; then
      ps -o pid= -o rss= -o pcpu= -o etime= -o nice= -p "$pid" | awk '{ printf "pid=%s rss=%.1fGB cpu=%s%% up=%s nice=%s\n", $1, $2/1048576, $3, $4, $5 }'
    else
      echo "no listener on :3456"
    fi
    ;;

  stalls)
    # stalls [mins]: the stall flight recorder's records (src/core/stall-recorder.ts):
    # one line per kept stall with its verdict (cpu / starved / gc / paging /
    # off-cpu), the loop thread's CPU against the hold, GC, faults, machine paging,
    # and the kept CPU profile; one line per short hold (250 ms to 1 s, a slice of
    # the profile) with the time between the checkpoint timer's two runs (gap), the
    # range the hold lasted, the thread's CPU, how much of it the profile saw, the
    # process's page faults and involuntary switches in the gap, the machine's load,
    # the frame on top and the slice (or why there is none: unsampled-faults is a gap
    # nothing was sampled in but the process took many page faults; on macOS a gap with
    # no samples and many switches, a wait in the kernel or a starved thread, is listed
    # as "unsampled gap"). Summarize a profile or a slice with
    #   bun scripts/stall-profile-summary.mjs <profile>   (no argument: the newest)
    mins="${1:-1440}"
    if [[ "$mins" == "0" ]]; then since="1970-01-01T00:00:00"; else
      since=$(date -u -v "-${mins}M" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "-${mins} minutes" '+%Y-%m-%dT%H:%M:%S')
    fi
    logs=$(recent_logs); [[ -n "$logs" ]] || die "no JSON log found in $LOG_DIR"
    echo "── stall flight records, last ${mins}min (since ${since}Z) ──"
    # shellcheck disable=SC2086
    cat $logs | grep -aF -e 'event-loop stall flight record' -e 'event-loop short hold flight record' | jq -r --arg since "$since" '
      select(.time >= $since) |
      if .holdId then
      "\(.time) \(if .reason == "unsampled-kernel-wait-or-starved" then "unsampled gap" else "short hold" end) \(.holdId) gap=\(.gapMs)ms held=\(.holdMinMs)..\(.gapMs)ms cpu=\(.threadCpuMs // "?")ms sampled=\(.sampledMs // "?")ms\(if .minorFaults != null then " faults=\(.majorFaults)major/\(.minorFaults)minor switches=\(.involuntarySwitches)inv/\(.voluntarySwitches // "?")vol load=\(.load1 // "?")" else "" end) code=\(.profileHold.codeShare // "-") section=\(.suspectSection // "-") top=\(.stacks[0].frames[0] // "-") \(.slice // (if .reason and .profile then "\(.reason) \(.profile)" else (.profile // .reason // "no slice") end))"
      else
      "\(.time) late=\(.lateByMs)ms \(.hold.verdict // "?")\(if .hold.loadStretched then "(load-stretched)" else "" end) code=\(.profileHold.codeShare // "-") sampled=\(.profileHold.coverage // "-") cpu=\(.hold.mainCpuMs // "?")/\(.hold.windowMs // "?")ms held=\(.hold.holdCpuMs // "-")ms after=\(.hold.afterHoldCpuMs // "-")ms afterCode=\(.profileAfter.codeShare // "-") waited=\(.hold.loopIdleMs // "-")ms pause=\(.hold.afterWaitMs // "-")/\(.hold.afterHoldPauseMs // "-")ms base=\(.hold.baseCpuShare // "-")/\(.hold.baseTurnMs // "-")ms sys=\(.hold.mainSysMs // "?") gc=\(.hold.gcMs // "?")ms majflt=\(.hold.majorFaults // "?") invcsw=\(.hold.invCtxSwitches // "?") load=\(.hold.load1 // "?") rss=\(.hold.rssMb // "?")MB heap=\(.hold.heapUsedMb // "?")MB swapins=\(.system.swapins // "?") decompress=\(.system.decompressions // "?") cmprs=\(.process.compressedMb // "-")MB \(.profile // .reason // "no profile")\(if .holdIds then " ids=\(.holdIds | join(","))" else "" end)"
      end'
    # shellcheck disable=SC2086
    cat $logs | grep -aF 'event-loop blocked (probe late)' | jq -rs --arg since "$since" '
      map(select(.time >= $since and .hold != null)) |
      if length == 0 then "holds >= 1s with context: none" else
      "holds >= 1s with context: n=\(length) verdicts=\(map(.hold.verdict) | group_by(.) | map("\(.[0])=\(length)") | join(" "))" end'
    # Short holds: a gap of 350 ms or more between the timer's runs is a hold of 250 ms or more
    # for sure; a gap of 250 to 350 ms may be one of 150 to 250 ms. Past the hourly cap they are
    # only counted (one line per hour).
    # shellcheck disable=SC2086
    cat $logs | grep -aF -e 'event-loop short hold flight record' -e 'event-loop short holds past the hourly slice cap' | jq -rs --arg since "$since" '
      map(select(.time >= $since)) |
      (map(select(.holdId != null and .reason != "unsampled-kernel-wait-or-starved"))) as $short | (map(select(.reason == "unsampled-kernel-wait-or-starved"))) as $waits |
      (map(select(.message == "event-loop short holds past the hourly slice cap") | .holds) | add // 0) as $capped |
      if ($short | length) == 0 and $capped == 0 and ($waits | length) == 0 then "short holds (250 ms to 1 s): none" else
      "short holds: n=\($short | length) of 250ms or more=\($short | map(select(.holdMinMs >= 250)) | length) maybe 150 to 250ms=\($short | map(select(.holdMinMs < 250)) | length) with a slice=\($short | map(select(.slice != null)) | length) no samples but page faults=\($short | map(select(.reason == "unsampled-faults")) | length) past the hourly cap (counted only)=\($capped)\(if ($waits | length) > 0 then "; gaps with no samples and many switches (a wait in the kernel, or starved; macOS)=\($waits | length)" else "" end)" end'
    pdir="$LOG_DIR/stall-profiles"
    if [[ -d "$pdir" ]]; then
      echo "── kept in $pdir: $(ls "$pdir"/stall-*.cpuprofile 2>/dev/null | wc -l | tr -d ' ') profiles, $(ls "$pdir"/slice-*.cpuprofile 2>/dev/null | wc -l | tr -d ' ') slices ──"
    fi
    ;;

  errors)
    need_log; n="${1:-40}"
    echo "── last $n WARN/ERR lines ──"
    grep -aE '"level":"(warn|error)"' "$JSON_LOG" | tail -"$n" | fmt
    ;;

  metrics)
    # metrics [prefix] [mins] — windowed histograms flushed by the metrics
    # registry (subsystem=obs, message=metric). Live view: GET /api/metrics.
    need_log; pfx="${1:-}"; mins="${2:-60}"
    if [[ "$mins" == "0" ]]; then since="1970-01-01T00:00:00Z"; else
      since=$(date -u -v "-${mins}M" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "-${mins} minutes" '+%Y-%m-%dT%H:%M:%S')
    fi
    echo "── metric windows (prefix='${pfx:-*}', last ${mins}min; UTC) ──"
    grep -aF '"message":"metric"' "$JSON_LOG" | jq -r --arg pfx "$pfx" --arg since "$since" '
      select(.time >= $since) | select(.metric | startswith($pfx)) |
      "\(.time[11:19]) \(.metric)\(if .labels then (.labels|to_entries|map("\(.key)=\(.value)")|join(",")|" {"+.+"}") else "" end) n=\(.count) avg=\(.avg) p50=\(.p50) p90=\(.p90) p99=\(.p99) max=\(.max)"'
    ;;

  ttft)
    # ttft [sid] [mins] — time-to-first-text attribution (inc-1786665503510).
    # Three evidence families, one timeline:
    #   1. obs turn wide-events: firstThinkingMs/firstTextMs/firstToolMs (server
    #      bus emit times, anchored at the turn-start FIFO write)
    #   2. per-layer first-emit lines: server "first text emit of turn",
    #      browser "first text-delta arrived" / "first text flush to blocks"
    #   3. daemon "ttft:" lines live in the DAEMON's log on the exec host —
    #      surfaced here as a reminder, fetch with: walnut-logs.sh daemon <sid>
    # Reading: firstTextMs >> firstThinkingMs/firstToolMs = model produced text
    # late (upstream). server-emit ≈ browser-arrival ≈ flush = pipeline healthy.
    need_log; sid="${1:-}"; mins="${2:-60}"
    if [[ "$mins" == "0" ]]; then since="1970-01-01T00:00:00Z"; else
      since=$(date -u -v "-${mins}M" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "-${mins} minutes" '+%Y-%m-%dT%H:%M:%S')
    fi
    echo "── per-turn TTFT (wide events${sid:+, sid=$sid}; last ${mins}min; UTC) ──"
    grep -aF '"message":"turn"' "$JSON_LOG" | jq -r --arg sid "$sid" --arg since "$since" '
      select(.time >= $since) | select($sid == "" or .sessionId == $sid) |
      "\(.time[11:19]) sid=\(.sessionId[0:8]) turn=\(.durationMs)ms firstThinking=\(.firstThinkingMs // "-")ms firstText=\(.firstTextMs // "-")ms firstTool=\(.firstToolMs // "-")ms delivery=\(.deliveryMs // "-")ms(\(.deliveryPath // "?"))"'
    echo ""
    echo "── per-layer first-emit / arrival lines (server emit + browser arrival/flush) ──"
    # Browser-forwarded lines carry a "[stream] " message prefix and their
    # sessionId inside the stringified `args`, not as a top-level field.
    grep -aE '"message":"(\[stream\] )?(first (thinking|text|tool) emit of turn|first text-delta arrived|first text flush to blocks( \(sync\))?)"' "$JSON_LOG" | \
      jq -r --arg sid "$sid" --arg since "$since" '
        select(.time >= $since) |
        (.sessionId // (try (.args | fromjson | .sessionId) catch null)) as $rowSid |
        select($sid == "" or $rowSid == $sid) |
        "\(.time[11:23]) [\(.subsystem)] \(.message)\(if .sinceTurnStartMs != null then " +\(.sinceTurnStartMs)ms" else "" end) sid=\(($rowSid // "?")[0:8])"'
    echo ""
    echo "(daemon-side 'ttft:' lines live on the exec host's daemon log — see: $0 daemon <sid>)"
    ;;

  desktop)
    # desktop [mins] — what the Mac app shell reports about its page process
    # (desktop/WebContentWatchdog.swift → POST /api/browser-logs, subsystem=desktop):
    # a footprint sample every 5 min (every level change at once), every
    # recycle with its reason, every recycle held back and why, every crash.
    # Reading: a curve that climbs past 'high' into 'critical' without a
    # 'recycled' line means the idle gate never opened (user_active) or the
    # hourly budget ran out (rate_limited) — both are logged as 'held back'.
    # The shell's own copy lives in ~/Library/Application Support/Walnut/desktop.log.
    mins="${1:-1440}"
    if [[ "$mins" == "0" ]]; then since="1970-01-01T00:00:00Z"; else
      since=$(date -u -v "-${mins}M" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "-${mins} minutes" '+%Y-%m-%dT%H:%M:%S')
    fi
    logs=$(recent_logs); [[ -n "$logs" ]] || die "no JSON log found in $LOG_DIR"
    echo "── Mac app page process (subsystem=desktop; last ${mins}min; UTC) ──"
    # shellcheck disable=SC2086
    cat $logs | grep -aF '"subsystem":"desktop"' | jq -r --arg since "$since" '
      select(.time >= $since) |
      (try (.args | fromjson) catch {}) as $a |
      "\(.time[11:19]) \(.level[0:4]|ascii_upcase) \(($a.footprintMB // "?")|tostring|.+"MB"|.[0:7]) \(($a.level // "-")|.[0:8]) age=\(($a.processAgeMin // "?")|tostring)m idle=\(($a.idleSec // "?")|tostring)s vis=\(($a.visible // "?")|tostring|.[0:1]) pid=\(($a.pid // "?")|tostring) \(.message|sub("^\\[webcontent\\] ";""))\(if $a.reason then " reason=\($a.reason)" else "" end)\(if $a.why then " why=\($a.why)" else "" end)"'
    echo ""
    echo "(shell-side log: ~/Library/Application\\ Support/Walnut/desktop.log — events webcontent_sample / webcontent_recycled / webcontent_recycle_suppressed / webcontent_terminated)"
    ;;

  replica)
    # replica --host <alias> [mins]: one host replica's story, last <mins> (default 24h)
    # (docs/plan/walnut-replica-servers-impl.md section 13, WP14): presence changes,
    # forwards by outcome, away answers, journal appends and drains, conflicts, letters,
    # copy rounds. The host-side lines (presence, forwards, away answers, journal
    # appends and locks) live ON the host: they come through this Mac's own server
    # (GET /api/replicas/logs, the daemon's logs.tail, read only) by
    # scripts/replica-logs-fetch.mjs. WALNUT_LOGS_API_URL picks another server.
    host=""; mins="1440"
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --host) host="${2:-}"; shift 2 ;;
        *) mins="$1"; shift ;;
      esac
    done
    [[ -n "$host" ]] || die "usage: replica --host <alias> [mins]"
    if [[ "$mins" == "0" ]]; then since="1970-01-01T00:00:00"; else
      since=$(date -u -v "-${mins}M" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "-${mins} minutes" '+%Y-%m-%dT%H:%M:%S')
    fi
    here=$(mktemp "${TMPDIR:-/tmp}/walnut-logs-replica.XXXXXX"); there=$(mktemp "${TMPDIR:-/tmp}/walnut-logs-replica.XXXXXX")
    trap 'rm -f "$here" "$there"' EXIT
    logs=$(recent_logs)
    if [[ -n "$logs" ]]; then
      # shellcheck disable=SC2086
      cat $logs | grep -aE '"message":"(journal drain|drain record failed|offline merge conflict|replica copy round|forward stale refused|offline drain: conflict letter)' \
        | jq -c --arg h "$host" --arg since "$since" 'select(.time >= $since) | select(((.host // .hostKey // .target // "") | tostring) as $x | $x == $h or $x == ("host:" + $h))' > "$here"
    fi
    # A bun of the pinned version or newer (scripts/lib/find-bun.sh; WALNUT_BUN first).
    # shellcheck source=lib/find-bun.sh
    . "$(dirname "$0")/lib/find-bun.sh"
    walnut_find_bun "$(dirname "$0")/.." || { echo "walnut-logs: $(walnut_bun_missing)" >&2; exit 1; }
    "$BUN_BIN" "$(dirname "$0")/replica-logs-fetch.mjs" --host "$host" --n 2000 --sources replica,journal \
      --match "replica presence,replica forward,replica away answer,journal" 2>&1 >"$there" | sed 's/^/  (host) /'
    jq -c --arg since "$since" 'select((.time // "") >= $since)' "$there" > "$there.f" 2>/dev/null && mv "$there.f" "$there"
    echo "── replica ${host}, last ${mins}min (since ${since}Z): $(wc -l < "$there" | tr -d ' ') host lines, $(wc -l < "$here" | tr -d ' ') Mac lines ──"
    echo "presence changes (host):"
    jq -r 'select(.message == "replica presence") | "  \(.time) answers=\(.answers) why=\(.why // "-")"' "$there"
    echo "forwards by outcome (host):"
    jq -rs 'map(select(.message == "replica forward")) | group_by(.outcome) | .[] |
      (map(.ms // 0) | sort) as $ms |
      "  \(.[0].outcome): n=\(length) writes=\(map(select(.write == true)) | length) p50=\($ms[(length/2|floor)])ms max=\($ms[-1])ms bytes=\(map(.bytes // 0) | add)"' "$there"
    echo "away answers (host):"
    jq -rs 'map(select(.message == "replica away answer")) | group_by("\(.cls)/\(.away)/\(.why)") | .[] | "  \(.[0].cls) \(.[0].away) why=\(.[0].why): n=\(length)"' "$there"
    echo "journal appends (host):"
    jq -rs 'map(select(.message == "journal append")) | group_by(.kind) | .[] | "  \(.[0].kind): n=\(length) coalesced=\(map(select(.coalesced == true)) | length) last opId=\(.[-1].opId)"' "$there"
    jq -r 'select(.message == "journal lock") | "  lock \(.outcome): \(.time) owner=\(.owner)"' "$there"
    jq -r 'select((.message // "") | test("^journal: (drained|acked)")) | "  \(.time) \(.message) records=\(.records // "-") seqs=\(.seqs // "-") remaining=\(.remaining // "-")"' "$there"
    echo "drains (Mac):"
    jq -r 'select(.message == "journal drain") | "  \(.time) drain=\(.drainId) records=\(.records) applied=\(.applied) merged=\(.merged) conflicts=\(.conflicts) failed=\(.failed)"' "$here"
    jq -r 'select(.message == "drain record failed") | "  \(.time) record failed seq=\(.seq) kind=\(.kind) attempt=\(.attempt) nextRetryMs=\(.nextRetryMs) \(.error // "")"' "$here"
    jq -rs 'map(select(.message == "offline merge conflict")) | group_by(.kind) | .[] | "  conflict \(.[0].kind): n=\(length) ids=\(map(.id) | unique | .[0:5] | join(","))"' "$here"
    echo "letters (Mac):"
    jq -r 'select((.message // "") | startswith("offline drain: conflict letter")) | "  \(.time) \(.message) items=\(.items // "-")"' "$here"
    echo "copy rounds and stale forwards (Mac):"
    jq -rs 'map(select(.message == "replica copy round")) | group_by(.kind) | .[] | "  \(.[0].kind): rounds=\(length) need=\(map(.need) | add) held=\(.[-1].held) removed=\(map(.removed) | add) max=\(map(.ms) | max)ms"' "$here"
    jq -r 'select(.message == "forward stale refused") | "  \(.time) stale forward refused opId=\(.opId) ageMs=\(.ageMs)"' "$here"
    ;;

  grep)
    pat="${1:?usage: grep <pattern>}"; need_log
    grep -aF "$pat" "$JSON_LOG" | fmt
    ;;

  tail)
    need_log; n="${1:-40}"
    tail -n "$n" -F "$JSON_LOG" | fmt
    ;;

  *)
    # Print the header comment block, however long it grows. (It was a hardcoded
    # line range, which silently started printing `set -uo pipefail` as if it were
    # documentation the first time a command was added.)
    awk 'NR>1 { if (/^#/) { sub(/^# ?/, ""); print } else exit }' "$0"
    exit 1
    ;;
esac
