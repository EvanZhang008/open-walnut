#!/usr/bin/env bash
# The test gate before a push to main: CI's quick and frontend tiers, and the browser specs the
# push touches, run on the commit being pushed BEFORE main moves. A push that fails them is
# refused and told which tests failed and which commits it carries.
#
# Why: every team pushed to main without CI's checks, so one team's red test turned every later
# run red and mailed "Run failed" every hour for a day (2026-11-04, the user: "this happens every
# day"). CI's quick tier alone caught most of those (new ratchets and guards a commit missed).
#
# It runs from .husky/pre-push (args: the remote's name and URL; stdin: the pre-push lines
# `<local ref> <local sha> <remote ref> <remote sha>`), and only judges a push to main.
#
# Off unless asked for, so a contributor's push is untouched (GitHub's CI judges a pull request):
#   git config walnut.pushGate true     on (or WALNUT_PUSH_GATE=1 for one push)
#   WALNUT_PUSH_GATE=0                  off for one push (say why in the commit or the task)
#
# Where the tests run:
#   on GitHub (the default, for a GitHub remote): the commit goes to `refs/gate/<sha>` of the same
#     remote, a ref outside refs/heads that GitHub shows nowhere (a `gate/<sha>` branch put a
#     "had recent pushes / Compare & pull request" banner on the repository's page for each run,
#     2026-11-07, the user: "why has so many of this"), and the gate workflow is dispatched on
#     main for that commit (.github/workflows/push-gate.yml), which runs the tiers on CI's own
#     runners and writes commit statuses; this waits for its own run's `walnut/push-gate`
#     (WALNUT_PUSH_GATE_TIMEOUT minutes, default 75), then deletes the ref, also when a signal
#     stops it. A main whose gate workflow takes no dispatch yet (an older main) gets the
#     `gate/<sha>` branch that workflow runs on instead. A ref a killed hook could not delete is
#     removed by scripts/push-gate-sweep.sh, which this runs first and GitHub runs every hour
#     (.github/workflows/push-gate-sweep.yml). A commit whose newest `walnut/push-gate` already
#     reads success passes at once. Needs `gh` signed in and jq.
#     It tests the pushed commit itself. A push to another remote is not judged.
#   git config walnut.testRunner '<prefix>': a command prefix (split on spaces, no quoted
#     arguments) that runs the rest of the line in a copy of this checkout on a test host and
#     exits 255 when it could not; then the push must come from a clean checkout of the commit.
#     WALNUT_PUSH_GATE_WORKERS=N sets its vitest workers (default 4).
#
# What it runs, each judged against the committed baseline like CI does:
#   the quick tier (scripts/test-baseline.mjs check, tests/setup/known-failures.json),
#   the frontend tier (test:frontend:ci),
#   the browser specs the pushed commits touch (a changed spec, or a spec importing a changed
#   browser helper directly), after CI's build, with CI's one retry, through
#   scripts/browser-baseline.mjs. Specs a side config owns, a change to the shared fixture or a
#   config, and a helper so shared it maps to more than MAX_SPECS specs are left to CI's browser
#   shards, and the gate says so.
# A gate that cannot judge (no runner, no answer in time) refuses the push too: an unchecked push
# is what this stops.
#
#   push-gate.sh --specs <base> <target>   only print the browser specs <target> touches since
#                                          <base> (the workflow's browser job uses it)
#   push-gate.sh --run <remote URL> <commit>   run the GitHub gate for a commit's files outside a
#                                              push (as one commit on GitHub's main)
#     WALNUT_PUSH_GATE_MODE=land with WALNUT_PUSH_GATE_LAND_BASE=<the main it lands on>: a land's
#       gate, only the tests the land needs (scripts/push-gate-plan.mjs, which runs the whole
#       tier instead for a change to a foundation). Its pass is kept apart from a full one
#       (<verdicts>/land/<tree>.<base tree>), so the push of main still runs the whole tier.
#     WALNUT_PUSH_GATE_MODE=files with WALNUT_PUSH_GATE_FILES='<test paths and spec names>': only
#       those tests (walnut-cloud's trace of a red push); nothing is kept
#     WALNUT_PUSH_GATE_SAME_TREE=1: judge the commit even when GitHub's main has the same files
#       (a main's own failures: walnut-cloud asks for them)
#     WALNUT_PUSH_GATE_SINCE=<commit>: the whole tier, with the browser specs the newest commits
#       since that one touch or changed with before (walnut-cloud's deep test of main since the last
#       deep-green one; scripts/gate-specs.mjs names them, WALNUT_PUSH_GATE_SPECS_OUT keeps the list)
# A pass is kept by the files it judged (WALNUT_PUSH_GATE_VERDICTS, default
# ~/.cache/walnut-push-gate/<tree>, 14 days), so the same files pushed as another commit pass.
set -uo pipefail
MAX_SPECS=${WALNUT_PUSH_GATE_MAX_SPECS:-30}
B=tests/e2e/browser

# Browser specs <target> touches since <base>: sets specs (space separated) and left (notes).
pick_specs() { # base target
  local base=$1 target=$2 changed f rel users side n
  specs= left=
  changed=$(git diff --name-only --diff-filter=AMR "$base" "$target" -- $B)
  specs=$(printf '%s\n' "$changed" | grep -E '\.spec\.ts$' || true)
  for f in $(printf '%s\n' "$changed" | grep -E '\.ts$' | grep -vE '\.spec\.ts$' || true); do
    case $f in
      *.config.ts|$B/test-server.ts|$B/pw-*.ts) left="$left ${f#$B/}"; continue ;;
    esac
    rel=${f#$B/}; rel=${rel%.ts}
    users=$(git grep -l -E "from '\./$rel(\.js)?'" "$target" -- "$B/*.spec.ts" | sed "s/^$target://")
    [ -n "$users" ] || { left="$left ${f#$B/}"; continue; }
    specs="$specs
$users"
  done
  # Specs a side config's testMatch owns run under that config, never the main one.
  side=$(git ls-tree --name-only "$target" $B/ | grep -E '\.config\.ts$' | while read -r c; do
    git show "$target:$c" | perl -0777 -ne 'if (/^\s*testMatch:\s*(\[[^\]]*\]|\x27[^\x27]+\x27|"[^"]+")/m) { my $s = $1; print "$1\n" while $s =~ /[\x27"]([^\x27"]+)[\x27"]/g }'
  done)
  specs=$(printf '%s\n' "$specs" | grep -v '^$' | sort -u | while read -r s; do
    grep -qxF "$(basename "$s")" <<<"$side" && continue
    [ -n "$(git ls-tree --name-only "$target" -- "$s")" ] || continue   # renamed away or deleted
    printf '%s\n' "$s"
  done)
  n=$(printf '%s\n' "$specs" | grep -c . || true)
  if [ "$n" -gt "$MAX_SPECS" ]; then left="$left ($n specs, over $MAX_SPECS)"; specs=; fi
  specs=$(printf '%s\n' "$specs" | tr '\n' ' ' | sed 's/ *$//')
}

if [ "${1:-}" = --specs ]; then
  # A files gate names its browser specs (`Walnut-Gate-Test: <name>.spec.ts`), and so does a deep test of main.
  if grep -q '^push gate: the files of ' <<<"$(git log -1 --format=%s "$3" 2>/dev/null)" && awk '/^Walnut-Gate: files$/ { f = 1 } /^Walnut-Gate-Specs: named$/ { f = 1 } END { exit !f }' <<<"$(git log -1 --format=%B "$3")"; then
    git log -1 --format=%B "$3" | sed -n 's#^Walnut-Gate-Test: \([A-Za-z0-9_./-]*\.spec\.ts\)$#\1#p' | while read -r s; do
      case $s in *..*) continue ;; esac
      for p in "$s" "$B/$s"; do [ -n "$(git ls-tree --name-only "$3" -- "$p")" ] && { echo "$p"; break; }; done
    done | sort -u | tr '\n' ' ' | sed 's/ *$//'; echo
    exit 0
  fi
  pick_specs "$2" "$3"
  [ -z "$left" ] || echo "left to CI's browser shards:$left" >&2
  printf '%s\n' "$specs"
  exit 0
fi

# `--run <remote URL> <commit>`: the GitHub gate for one commit's files, outside a push.
# walnut-cloud runs it before it takes its push lock, so no push waits behind another's 25 minutes
# of tests. What it pushes to GitHub is the commit's files as ONE new commit on GitHub's main:
# the Mac's main and GitHub's carry the same files under other commits (walnut-cloud replays
# them), so the commit itself would put hundreds of commits GitHub never had on a public branch,
# and its verdict would name a commit the push never sends. The verdict is kept by files (the
# tree, below), so the push's own hook passes the commit it sends at once.
if [ "${1:-}" = --run ]; then
  remote_url=${2:-}
  t=$(git rev-parse -q --verify "${3:-}^{commit}") || { echo "push-gate --run: no commit ${3:-}" >&2; exit 2; }
  # GitHub's main, read and fetched with a few tries: one failed read at a load near 230 refused
  # 8 lands with no test run (2026-11-11). git's own words go to the log on each failed try.
  b= rerr=$(mktemp); rtry=0; rwait=${WALNUT_PUSH_GATE_READ_SECS:-5}
  while :; do
    b=$(git ls-remote "$remote_url" refs/heads/main 2>"$rerr" | cut -f1)
    if [ -n "$b" ]; then
      git cat-file -e "$b^{commit}" 2>/dev/null || git fetch -q "$remote_url" main 2>"$rerr" || b=fetch
      [ "$b" = fetch ] || break
    fi
    rtry=$((rtry + 1))
    echo "push-gate --run: try $rtry: $(tail -2 "$rerr" | tr '\n' ' ')" >&2
    [ "$rtry" -lt 4 ] || break
    sleep $((rwait * rtry))
  done
  rm -f "$rerr"
  [ -n "$b" ] || { echo "push-gate --run: could not read main from $remote_url" >&2; exit 1; }
  [ "$b" != fetch ] || { echo "push-gate --run: could not fetch main from $remote_url" >&2; exit 1; }
  gk=full
  if [ "${WALNUT_PUSH_GATE_MODE:-}" = files ]; then
    gk=files
    named=$(printf '%s\n' ${WALNUT_PUSH_GATE_FILES:-} | grep -E '^[A-Za-z0-9_./-]+$' | grep -v '\.\.' | sort -u)
    [ -n "$named" ] || { echo "push-gate --run: a files gate needs WALNUT_PUSH_GATE_FILES, the tests to run" >&2; exit 2; }
    land_key=files
  elif [ "${WALNUT_PUSH_GATE_MODE:-}" = land ]; then
    gk=land
    lb=$(git rev-parse -q --verify "${WALNUT_PUSH_GATE_LAND_BASE:-}^{commit}") || { echo "push-gate --run: a land gate needs WALNUT_PUSH_GATE_LAND_BASE, the main it lands on (${WALNUT_PUSH_GATE_LAND_BASE:-unset})" >&2; exit 2; }
    land_key="$(git rev-parse "$t^{tree}").$(git rev-parse "$lb^{tree}")"
  fi
  if [ "$(git rev-parse "$b^{tree}")" = "$(git rev-parse "$t^{tree}")" ] && [ -z "${WALNUT_PUSH_GATE_SAME_TREE:-}" ]; then echo "Test gate: GitHub's main already has these files; nothing to judge."; exit 0; fi
  # What the push will carry, as the Mac's own commits: those after the one that holds the files GitHub's
  # main has. The two mains share no recent commit, so comparing them by patch read about 25,000 commits,
  # on every gate, for a list only a refusal prints (2026-12-23: 48 minutes on a loaded Mac).
  carried=$(git log -2000 --format='%T  %h %s' "$t" 2>/dev/null \
    | awk -v held="$(git rev-parse "$b^{tree}")" '$1 == held { on = 1 } !on && n < 40 { sub(/^[0-9a-f]+/, ""); print; n++ }')
  parent=$b
  if [ $gk = full ] && [ -n "${WALNUT_PUSH_GATE_SINCE:-}" ]; then
    sb=$(git rev-parse -q --verify "$WALNUT_PUSH_GATE_SINCE^{commit}") || { echo "push-gate --run: no commit $WALNUT_PUSH_GATE_SINCE (WALNUT_PUSH_GATE_SINCE)" >&2; exit 2; }
    gk=since
    if [ "$(git rev-parse "$sb^{tree}")" != "$(git rev-parse "$b^{tree}")" ]; then
      parent=$(git commit-tree "$sb^{tree}" -p "$b" -m "push gate: the files of $(git rev-parse --short "$sb"), the commit a deep test runs since") \
        || { echo "push-gate --run: could not write the gate's base commit" >&2; exit 1; }
    fi
  fi
  if [ $gk = land ] && [ "$(git rev-parse "$lb^{tree}")" != "$(git rev-parse "$b^{tree}")" ]; then
    # The main the land goes onto, as one commit on GitHub's main, so the land is HEAD^..HEAD.
    parent=$(git commit-tree "$lb^{tree}" -p "$b" -m "push gate: the files of $(git rev-parse --short "$lb"), the main a land goes onto") \
      || { echo "push-gate --run: could not write the gate's base commit" >&2; exit 1; }
  fi
  msg="push gate: the files of $(git rev-parse --short "$t")"
  [ $gk != land ] || msg=$(printf '%s\n\nWalnut-Gate: land' "$msg")
  if [ $gk = since ]; then
    # Chosen here, where the history is (GitHub's job has two commits): scripts/gate-specs.mjs.
    # A failure is no verdict: a browser job with nothing to run says it passed.
    msg=$(printf '%s\n\nWalnut-Gate: since' "$msg")
    if git cat-file -e "$t:scripts/gate-specs.mjs" 2>/dev/null; then
      asked=$(cd "$(git rev-parse --show-toplevel)" && bun scripts/gate-specs.mjs "$sb" "$t") \
        || { echo "push-gate --run: could not choose the browser specs (scripts/gate-specs.mjs, above); nothing ran" >&2; exit 1; }
      [ -z "${WALNUT_PUSH_GATE_SPECS_OUT:-}" ] || printf '%s\n' "$asked" > "$WALNUT_PUSH_GATE_SPECS_OUT"
      msg=$(printf '%s\nWalnut-Gate-Specs: named\n%s' "$msg" "$(cut -f1 <<<"$asked" | sed -n 's/^\(.*\.spec\.ts\)$/Walnut-Gate-Test: \1/p')")
    fi
  fi
  [ $gk != files ] || msg=$(printf '%s\n\nWalnut-Gate: files\n%s' "$msg" "$(printf '%s\n' "$named" | sed 's/^/Walnut-Gate-Test: /')")
  t=$(git commit-tree "$t^{tree}" -p "$parent" -m "$msg") \
    || { echo "push-gate --run: could not write the gate commit" >&2; exit 1; }
  refs="refs/heads/main $t refs/heads/main $b"
  # The gate branch is public: what it carries is scanned first, as the pre-push hook scans before
  # its gate (the private scanner walnut.prepushScanner names, where one is set).
  scanner=$(git config --get walnut.prepushScanner 2>/dev/null || true)
  if [ -n "$scanner" ]; then
    [ -x "$scanner" ] || { echo "push-gate --run: walnut.prepushScanner names $scanner, which is not there." >&2; exit 1; }
    printf '%s\n' "$refs" | "$scanner" origin "$remote_url" || exit 1
  fi
  WALNUT_PUSH_GATE=1
else
  remote_url=${2:-}
  refs=$(cat)
fi
on=${WALNUT_PUSH_GATE:-$(git config --bool --get walnut.pushGate 2>/dev/null || echo false)}
case $on in 1|true|yes|on) ;; *) exit 0 ;; esac

target= base=
while read -r _lref lsha rref rsha; do
  [ "$rref" = refs/heads/main ] || continue
  case $lsha in *[!0]*) target=$lsha; base=$rsha ;; esac   # an all-zero sha deletes the ref: nothing to test
done <<< "$refs"
[ -n "$target" ] || exit 0

refuse() { echo ""; echo "Push blocked: $*"; echo "Skip once, with a reason in the task: WALNUT_PUSH_GATE=0 git push …"; exit 1; }

# Passing verdicts, kept by the files they judged (the commit's tree) on this machine: the same
# files pushed as another commit (a replay, a join) pass at once. Written only after GitHub's
# runners said success.
verdicts=${WALNUT_PUSH_GATE_VERDICTS:-${XDG_CACHE_HOME:-$HOME/.cache}/walnut-push-gate}
tree=$(git rev-parse "$target^{tree}")
if [ -f "$verdicts/$tree" ]; then echo "✓ Test gate passed on these files ($(head -1 "$verdicts/$tree"))."; exit 0; fi
# A land's pass holds for the same land onto the same main, and never for a push.
keep=$verdicts/$tree
if [ "${land_key:-}" = files ]; then keep=/dev/null
elif [ -n "${land_key:-}" ]; then
  keep=$verdicts/land/$land_key
  if [ -f "$keep" ]; then echo "✓ Test gate (land) passed on these files onto this main ($(head -1 "$keep"))."; exit 0; fi
fi
passed_files() { # the run URL
  [ "$keep" != /dev/null ] || return 0
  mkdir -p "$(dirname "$keep")" && printf '%s\n' "$1" > "$keep"
  find "$verdicts" -type f -mtime +14 -delete 2>/dev/null || true
}

# The commits this push carries. GitHub's main may be missing here (a new branch, a clone
# that never fetched it): then only the tip is named and no browser spec is picked.
have_base=0
case $base in *[!0]*) git cat-file -e "$base^{commit}" 2>/dev/null && have_base=1 ;; esac
if [ -n "${carried:-}" ]; then commits=$carried
elif [ $have_base = 1 ]; then commits=$(git log --format='  %h %an: %s' "$base..$target"); else commits=$(git log -1 --format='  %h %an: %s' "$target"); fi
blocked() { # what happened (the details are above)
  echo ""
  echo "Push blocked: $*"
  echo "This push carries:"
  printf '%s\n' "$commits"
  echo "Fix the failure (or hand it to the commit's owner) and push again."
  echo "Skip once, with a reason in the task: WALNUT_PUSH_GATE=0 git push …"
  exit 1
}
short=$(git rev-parse --short "$target")
runner=$(git config --get walnut.testRunner 2>/dev/null || true)

if [ -z "$runner" ]; then
  # ── On GitHub: CI's own runners judge the pushed commit (.github/workflows/push-gate.yml).
  # Only a push to GitHub is judged: a push to a local or another remote reaches no CI.
  plain=$(printf '%s' "$remote_url" | sed -E 's#^(https?://)[^@/]+@#\1#')   # never print a token
  plain=${plain%/}; plain=${plain%.git}
  repo=$(printf '%s' "$plain" | sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p')
  [ -n "$repo" ] || { echo "Test gate: $plain is not a GitHub repository, so there is nothing to judge here."; exit 0; }
  command -v jq >/dev/null 2>&1 || refuse "the test gate reads its verdict with jq, which is not installed here."
  command -v gh >/dev/null 2>&1 || refuse "the test gate reads its verdict with the GitHub CLI (gh), which is not installed here."
  # Signed in is the stored token, read here with no network: gh's own status command also checks the
  # token with GitHub and fails on a dropped request, which refused deep-test probes as "not signed
  # in" while gh was (2026-11-20 02:43Z and 02:52Z).
  gh auth token >/dev/null 2>&1 || refuse "the GitHub CLI (gh) is not signed in here (gh auth login), so the test gate cannot read its verdict."
  errf=$(mktemp)
  # Every GitHub read has its own time limit: one gh call that hung for most of an hour once left
  # the gate blind to verdicts already written, until its deadline said "did not answer"
  # (2026-11-06). A call past the limit counts as one failed read and the loop polls again.
  # The Mac has no timeout command, so perl runs the call as its child and ends that pid at the
  # limit (TERM, then KILL): gh is a Go program, which may not die of a plain SIGALRM. Plain gh
  # without perl.
  ghcall() {
    if command -v perl >/dev/null 2>&1; then
      perl -e '$t = shift; $p = fork; defined $p or exit 125; if (!$p) { exec @ARGV; exit 127 }
        $SIG{ALRM} = sub { kill "TERM", $p; sleep 2; kill "KILL", $p; exit 124 }; alarm $t;
        waitpid($p, 0); exit($? & 127 ? 128 + ($? & 127) : $? >> 8)' "${WALNUT_PUSH_GATE_CALL_SECS:-60}" gh "$@"
    else gh "$@"; fi
  }
  # A verdict this commit already has (walnut-cloud runs the gate before its push lock): the
  # newest walnut/push-gate status, when it reads success.
  passed=$(ghcall api "repos/$repo/commits/$target/statuses?per_page=100" 2>"$errf" \
    | jq -r '[.[] | select(.context == "walnut/push-gate")][0] | select(.state == "success") | .target_url // empty' 2>/dev/null)
  if [ -n "$passed" ]; then echo "✓ Test gate passed on $short ($passed)."; passed_files "$passed"; rm -f "$errf"; exit 0; fi

  # Gate refs a killed hook left behind (their run ended over an hour ago), in the background so
  # the gate never waits on it. WALNUT_GATE_SWEEP=0: not (the tests).
  [ "${WALNUT_GATE_SWEEP:-1}" = 0 ] \
    || ( bash "$(dirname "$0")/push-gate-sweep.sh" "$remote_url" "$repo" </dev/null >/dev/null 2>&1 & )
  name=gate/$(git rev-parse --short=12 "$target")
  # The push time rides the ref's name: the sweep never removes a ref younger than 15 minutes,
  # so it cannot take this one while its run is still being made.
  ref=refs/$name-$(date +%s)
  # The run this push starts (2 minutes of slack for the runners' clock against this one).
  since=$(date -u -r $(( $(date +%s) - 120 )) +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$(( $(date +%s) - 120 ))" +%Y-%m-%dT%H:%M:%SZ)
  # The ref goes however the hook ends: a signal exits through the EXIT trap too (a land stopped
  # mid-gate left its branch on GitHub, 2026-11-07).
  trap 'git push -q --no-verify "$remote_url" ":$ref" >/dev/null 2>&1 || true; rm -f "$errf"' EXIT
  # A signal also ends the poll's sleep: left running, it would hold this hook's output open for
  # up to a poll, so whoever reads that output (a land, a test) would wait as long (GitHub's runner,
  # 2026-11-09: 30 s after the TERM).
  poll_pid=
  trap '[ -z "$poll_pid" ] || kill "$poll_pid" 2>/dev/null; exit 130' INT TERM HUP
  # A dispatch runs main's copy of the gate workflow, so a commit that changes it runs its own
  # copy on the gate branch (a new tier would otherwise never report, and the push never pass).
  mode=dispatch
  [ $have_base = 1 ] && ! git diff --quiet "$base" "$target" -- .github/workflows/push-gate.yml && mode=branch
  # The commit already passed this push's other hooks (the type check, the leak scan): the ref
  # push only carries it to the runners, so it does not run them again.
  if [ $mode = dispatch ]; then
    git push -q --no-verify "$remote_url" "+$target:$ref" \
      || refuse "could not push $ref to $plain for the test gate."
    # Once again after a failed call (a timeout may have started the run: the newest one counts).
    # Only GitHub's answer that main's workflow takes no dispatch (an older main) means the branch.
    # (WALNUT_PUSH_GATE_DISPATCH_AGAIN_SECS: how long before the second call; the tests ask at once.)
    dispatch() { ghcall api "repos/$repo/actions/workflows/push-gate.yml/dispatches" -X POST -f ref=main -f "inputs[sha]=$target" >/dev/null 2>"$errf"; }
    dispatch || { grep -q "workflow_dispatch" "$errf" || { sleep "${WALNUT_PUSH_GATE_DISPATCH_AGAIN_SECS:-5}"; dispatch; } || true; }
    if grep -q "workflow_dispatch" "$errf"; then
      git push -q --no-verify "$remote_url" ":$ref" >/dev/null 2>&1 || true
      mode=branch
    fi
  fi
  if [ $mode = branch ]; then
    ref=refs/heads/$name
    git push -q --no-verify "$remote_url" "+$target:$ref" \
      || refuse "could not push $name to $plain for the test gate."
  fi
  if [ "${gk:-full}" = files ]; then echo "Test gate (files) on $short: only $(printf '%s\n' "$named" | tr '\n' ' '), on GitHub's runners ($ref)…"
  elif [ "${gk:-full}" = land ]; then echo "Test gate (land) on $short: the tests this land needs (whole tier for a foundation), the frontend tier and the browser specs it touches, on GitHub's runners ($ref)…"
  else echo "Test gate on $short: quick tier, frontend tier and the browser specs it touches, on GitHub's runners ($ref)…"; fi
  mins=${WALNUT_PUSH_GATE_TIMEOUT:-75}
  # How many tiers the run writes: its plan job's `walnut/gate-plan` says ("<n> tiers, ..."); a
  # workflow with no plan job writes push-gate-status.sh's count, as the pushed commit has it.
  tiers=$(git show "$target:scripts/push-gate-status.sh" 2>/dev/null | sed -n 's/^TIERS=\([0-9][0-9]*\).*/\1/p')
  tiers=${tiers:-5}
  # The workflow that runs: GitHub main's for a dispatched run, the commit's own for a branch run.
  wf=$target; [ $mode = dispatch ] && [ $have_base = 1 ] && wf=$base
  planned=0; grep -q 'push-gate-plan.mjs' <<<"$(git show "$wf:.github/workflows/push-gate.yml" 2>/dev/null)" && planned=1
  deadline=$(( $(date +%s) + mins * 60 )) run= state=pending statuses='[]' fails=0 apart=
  ghq() { ghcall api "$@" 2>"$errf" && { fails=0; return 0; }; fails=$((fails + 1)); return 1; }
  # GitHub can take a dispatch and start no run, or both calls above failed (2026-12-25 14:08Z: no
  # run ever stood in its list, and the gate waited its whole 75 minutes). A started run is listed
  # at once, queued or not, so none after 5 minutes means it is lost: asked again, twice at most.
  # Should the lost one appear after all, the older run is the one read: the newer waits behind it
  # (the workflow runs one gate of a commit at a time).
  lost=${WALNUT_PUSH_GATE_LOST_SECS:-300} asks=0; again_at=$(( $(date +%s) + lost ))
  while :; do
    # Only what this push's own run wrote: an earlier or a cancelled gate of the same commit
    # may still be writing its own verdict.
    # A dispatched run names its commit in its title (run-name), a branch run in its head.
    listed=0   # 1: GitHub answered with its list this time (one that could not be read says nothing)
    if [ -z "$run" ] && [ $mode = dispatch ] && r=$(ghq "repos/$repo/actions/workflows/push-gate.yml/runs?event=workflow_dispatch&per_page=30"); then
      run=$(printf '%s' "$r" | jq -r --arg t "$since" --arg n "Push gate $target" --argjson again "$asks" '[.workflow_runs[] | select(.created_at >= $t and .display_title == $n)] | if $again > 0 then min_by(.created_at) else max_by(.created_at) end | .id // empty')
      listed=1
    elif [ -z "$run" ] && [ $mode = branch ] && r=$(ghq "repos/$repo/actions/runs?branch=$name&head_sha=$target&event=push&per_page=20"); then
      run=$(printf '%s' "$r" | jq -r --arg t "$since" '[.workflow_runs[] | select(.created_at >= $t)] | max_by(.created_at) | .id // empty')
    fi
    if [ -z "$run" ] && [ $listed = 1 ] && [ $asks -lt 2 ] && [ "$(date +%s)" -ge "$again_at" ]; then
      asks=$((asks + 1)); again_at=$(( $(date +%s) + lost ))
      echo "  $(date -u +%H:%M:%SZ)  GitHub lists no run of this gate after $lost s: asking it for one again"
      dispatch || true
    fi
    if [ -n "$run" ] && r=$(ghq "repos/$repo/commits/$target/statuses?per_page=100"); then
      statuses=$(printf '%s' "$r" | jq -c --arg u "https://github.com/$repo/actions/runs/$run" '[.[] | select(.context | startswith("walnut/push-gate")) | select(.target_url == $u)] | group_by(.context) | map(max_by(.created_at))')
      if [ $planned = 1 ]; then
        pd=$(printf '%s' "$r" | jq -r --arg u "https://github.com/$repo/actions/runs/$run" '[.[] | select(.context == "walnut/gate-plan" and .target_url == $u)] | max_by(.created_at) | .description // empty' 2>/dev/null)
        n=${pd%% tiers*}
        case $n in ''|*[!0-9]*) ;; *) tiers=$n; planned=2; echo "  plan: $pd" ;; esac
      fi
      state=$(printf '%s' "$statuses" | jq -r '[.[] | select(.context == "walnut/push-gate")][0].state // "pending"')
      [ "$state" = pending ] || break
      # The tiers decide without the verdict job, which may queue behind a busy CI for minutes:
      # one failed tier refuses at once, every tier passed lets the push through.
      bad=$(printf '%s' "$statuses" | jq '[.[] | select(.context != "walnut/push-gate" and (.state == "failure" or .state == "error"))] | length')
      good=$(printf '%s' "$statuses" | jq '[.[] | select(.context != "walnut/push-gate" and .state == "success")] | length')
      # One line each time the run writes something new, so a log shows when the gate last heard.
      seen="$good passed, $bad failed"
      [ "$seen" = "${shown:-}" ] || { shown=$seen; echo "  $(date -u +%H:%M:%SZ)  $seen of $tiers tiers"; }
      if [ "$bad" -gt 0 ]; then state=failure; break; fi
      # A planned run passes on its tiers only once its plan said how many there are.
      if [ "$good" -ge "$tiers" ] && [ $planned != 1 ]; then state=success; break; fi
      # WALNUT_PUSH_GATE_IOS_APART=1 (a run that judges main after its commits landed, never a push):
      # every other tier passed and the iOS build still waits for a macOS runner, so it is left out
      # and its job cancelled. 2026-12-28: ten tiers had passed, that job waited 75 minutes behind
      # other iOS runs, and the whole run read as no answer. Once it has a runner it is waited for.
      if [ -n "${WALNUT_PUSH_GATE_IOS_APART:-}" ] && [ $planned = 2 ] && [ "$good" = $((tiers - 1)) ] \
        && r=$(ghq "repos/$repo/actions/runs/$run/jobs?per_page=30") \
        && [ "$(printf '%s' "$r" | jq '[.jobs[]? | select(.name == "Gate (iOS build)" and .status == "queued")] | length')" = 1 ]; then
        echo "  left out: the iOS build, still waiting for a macOS runner; every other tier passed"
        state=success apart=1; break
      fi
    fi
    [ $fails -lt 10 ] || blocked "GitHub did not answer the test gate 10 times in a row ($(tail -1 "$errf")), so nothing was judged."
    [ "$(date +%s)" -lt "$deadline" ] || break
    # In the background, so a signal ends the wait at once (bash runs a trap only between commands).
    sleep "${WALNUT_PUSH_GATE_POLL:-30}" </dev/null >/dev/null 2>&1 & poll_pid=$!
    wait "$poll_pid"; poll_pid=
  done
  printf '%s' "$statuses" | jq -r '.[] | select(.context != "walnut/push-gate") | "  \(.state)  \(.context | sub("^walnut/push-gate "; ""))  \(.description // "")"'
  # The tests that failed and then passed alone in this run (test-baseline.mjs marks each with a
  # "Flaky test" annotation) go on the flaky record, and a file flaky twice in a week refuses the
  # push until it is fixed or removed (scripts/flaky-log.mjs).
  if [ -n "$run" ] && [ -f scripts/flaky-log.mjs ]; then
    flaky=$(ghcall api "repos/$repo/actions/runs/$run/jobs?per_page=50" 2>/dev/null | jq -r '.jobs[]?.id' 2>/dev/null | while read -r job; do
      ghcall api "repos/$repo/check-runs/$job/annotations?per_page=100" 2>/dev/null | jq -r '.[]? | select(.title == "Flaky test") | .message' 2>/dev/null
    done)
    # The left-out job only holds a place in the macOS line: cancelled once the run's notes are read.
    [ -z "$apart" ] || ghcall api "repos/$repo/actions/runs/$run/cancel" -X POST >/dev/null 2>&1 || true
    [ -z "$flaky" ] || { echo "Flaky in this run (failed, then passed alone):"; printf '%s\n' "$flaky" | sed 's/^/    /'; }
    if ! printf '%s\n' "$flaky" | bun scripts/flaky-log.mjs gate "push-gate $short"; then
      [ "$state" = success ] && blocked "a test file failed and then passed alone twice within a week: fix it or remove it (above)."
    fi
  fi
  [ "$state" = success ] && { echo "✓ Test gate passed."; [ -n "$apart" ] || passed_files "https://github.com/$repo/actions/runs/$run"; exit 0; }
  [ "$state" != pending ] || blocked "the test gate did not answer within $mins minutes, so nothing was judged ($name${run:+, run $run})."
  # The failing tests, from each failed tier's job log.
  for tier in $(printf '%s' "$statuses" | jq -r '.[] | select(.state != "success" and .context != "walnut/push-gate") | .context | sub("^walnut/push-gate \\("; "") | sub("\\)$"; "") | gsub(" "; "_")'); do
    tier=${tier//_/ }
    # The run's job list, asked again when GitHub's answer is empty or fails (2026-11-10: a land was
    # refused with "the failing tests are listed above" and none listed: the list came back empty
    # under load, and each failed tier was skipped without a word).
    job=
    for _ in 1 2 3 4 5; do
      jobs=$(ghcall api "repos/$repo/actions/runs/$run/jobs?per_page=100" 2>/dev/null) || jobs=
      job=$(printf '%s' "$jobs" | jq -r --arg n "Gate ($tier)" '.jobs[]? | select(.name == $n) | .id' 2>/dev/null | head -1)
      # A land's frontend tier runs in its first land job.
      [ -n "$job" ] || [ "$tier" != frontend ] || job=$(printf '%s' "$jobs" | jq -r '.jobs[]? | select(.name | startswith("Gate (land 1/")) | .id' 2>/dev/null | head -1)
      [ -z "$job" ] || break
      # A list that names jobs, only not this one, is GitHub's answer: no wait for it to change.
      [ "$(printf '%s' "$jobs" | jq -r '(.jobs // []) | length' 2>/dev/null || echo 0)" = 0 ] || break
      sleep "${WALNUT_PUSH_GATE_LOG_RETRY_SECS:-15}"
    done
    if [ -z "$job" ]; then
      echo ""; echo "── $tier (https://github.com/$repo/actions/runs/$run)"
      echo "GitHub did not list this tier's job, so its failing tests are not named here: read them at the link above."
      continue
    fi
    echo ""; echo "── $tier (https://github.com/$repo/actions/runs/$run/job/$job)"
    # GitHub serves a job's log a little after the job ends: an empty answer is asked again (a land
    # refused with no test named, 2026-11-09; three tries 10 s apart were not enough later that day,
    # when a job's log came more than 30 s after its end), for up to two minutes, and a log that
    # never came says so instead of naming nothing. A tier writes its failed status from inside its
    # job, before the job ends, and a read that hits the call's time limit keeps what came so far:
    # either answer is a piece of the log, so the log is read only once its job says completed and
    # only from a call that ended well (2026-12-10: two failed tiers named no test, one read 27 s
    # before its job ended; the deep test could blame nobody for 1.5 hours).
    jlog= jdone=
    for _ in 1 2 3 4 5 6 7 8 9; do
      # Once it said completed it stays so: a later status read that fails never makes it "not finished".
      [ "$jdone" = completed ] || jdone=$(ghcall api "repos/$repo/actions/jobs/$job" 2>/dev/null | jq -r '.status // empty' 2>/dev/null) || jdone=
      if [ "$jdone" = completed ] && jraw=$(ghcall api "repos/$repo/actions/jobs/$job/logs" 2>/dev/null); then
        jlog=$(printf '%s\n' "$jraw" | sed -E 's/^[0-9T:.-]+Z //; s/\x1b\[[0-9;]*[A-Za-z]//g'); jraw=
        [ -z "$(printf '%s' "$jlog" | tr -d '[:space:]')" ] || break
      fi
      jlog=; sleep "${WALNUT_PUSH_GATE_LOG_RETRY_SECS:-15}"
    done
    if [ -z "$jlog" ]; then
      [ "$jdone" = completed ] && echo "GitHub did not serve this job's log within two minutes, so its failing tests are not named here: read them at the link above." \
        || echo "This tier's job had not finished two minutes after it failed, so its log was not read and its failing tests are not named here: read them at the link above."
      continue
    fi
    named=$(
    if [ "$tier" = "iOS build" ]; then
      # The iOS app's build names no test: its compiler errors (a path, a line, a column), and its
      # verdict line; never the step's own script, which the job log echoes.
      printf '%s\n' "$jlog" | grep -aE '^/[^ ]*:[0-9]+:[0-9]+: error: |^the iOS app failed to build: ' | awk '!seen[$0]++' | sed -n '1,40p'
    # Here-strings, never `printf | grep -q`: grep -q stops at its first match, the printf of a large
    # log then dies on SIGPIPE, and under pipefail the test reads false (2026-11-09: a land tier's
    # failures went unnamed, "printf: write error: Broken pipe").
    elif [ "$tier" != frontend ] && grep -aq '^\[test-layers\] FAILED:' <<< "$jlog"; then
      # test-layers.mjs (a land tier): its list of the tests that failed twice, and its verdict.
      awk '/^\[test-layers\] FAILED:/{p=1} p{print; if (/^\[test-layers\] (passed|failed):/ || ++n > 60) exit}' <<< "$jlog"
    else
      # A frontend step in a land job: from that step on.
      [ "$tier" != frontend ] || ! grep -aq 'test:frontend:ci' <<< "$jlog" || jlog=$(printf '%s\n' "$jlog" | awk '/test:frontend:ci/{p=1} p')
      awk '/^Fix them|^##\[error\]|^##\[group\]Run /{if (p) exit} /NEW failure|New failures|FAIL |✗/{p=1} p{print; if (++n > 60) exit}' <<< "$jlog" | grep -avE '^[0-9]{2}:[0-9]{2}:[0-9]{2} '
    fi
    )
    # A failed tier whose whole log names nothing says so, never an empty section.
    if [ -n "$(printf '%s' "$named" | tr -d '[:space:]')" ]; then printf '%s\n' "$named"
    else echo "This tier's job log names no failing test, so none is named here: read it at the link above."; fi
  done
  # No tier failed, yet the run's verdict did: a job that never ran (GitHub gave it no runner, or it was
  # cancelled) wrote no status, so it is named here with GitHub's own words, never "listed above" with
  # nothing listed (2026-12-17: three deep runs in a row read "failed with no test named" while every
  # tier passed and the iOS build's job waited 25 minutes for a macOS runner that never came).
  if [ -z "$(printf '%s' "$statuses" | jq -r '.[] | select(.context != "walnut/push-gate" and .state != "success") | .context' 2>/dev/null)" ]; then
    # Asked again when GitHub's answer is empty or fails, as the tiers' job list is above.
    for _ in 1 2 3 4 5; do
      jobs=$(ghcall api "repos/$repo/actions/runs/$run/jobs?per_page=100" 2>/dev/null) || jobs=
      [ "$(printf '%s' "$jobs" | jq -r '(.jobs // []) | length' 2>/dev/null || echo 0)" = 0 ] || break
      sleep "${WALNUT_PUSH_GATE_LOG_RETRY_SECS:-15}"
    done
    unrun=$(printf '%s' "$jobs" | jq -r '.jobs[]? | select(.conclusion == "cancelled" or .conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "startup_failure") | select(.name | startswith("Gate (")) | "\(.id)\t\(.name)\t\(.conclusion)\t\(.runner_name // "")"' 2>/dev/null)
    if [ -n "$unrun" ]; then
      norunner=0 ranbad=0
      while IFS=$'\t' read -r job jname jconc jrunner; do
        [ -n "$job" ] || continue
        why=$(ghcall api "repos/$repo/check-runs/$job/annotations?per_page=20" 2>/dev/null | jq -r '[.[]?.message] | join(" ")' 2>/dev/null | tr '\n' ' ' | sed 's/ *$//' | cut -c1-300)
        echo ""; echo "── ${jname#Gate } (https://github.com/$repo/actions/runs/$run/job/$job)"
        if [ -z "$jrunner" ] && grep -qi 'not acquired by Runner\|capacity' <<< "$why"; then
          norunner=1
          echo "This tier never ran: GitHub gave its job no runner ($jconc: $why). Nothing of it was judged."
        else
          ranbad=1
          echo "This tier's job ended $jconc without writing its result${why:+ ($why)}."
        fi
      done <<< "$unrun"
      # "Nothing failed" only when every job without a result got no runner: one that ran and ended
      # badly (a timeout, a crash) is a failure of its own.
      [ $norunner = 0 ] || [ $ranbad = 1 ] || blocked "the test gate on $short was not judged whole: every tier that ran passed, and a tier's job got no GitHub runner (above). Nothing failed; push again later."
      blocked "the test gate failed on $short: a tier's job ended without its result (above)."
    fi
  fi
  blocked "the test gate failed on $short. The failing tests are listed above."
fi

# ── Through a runner prefix: it tests this checkout, so the checkout must be the pushed commit.
[ "$(git rev-parse HEAD)" = "$(git rev-parse "$target^{commit}")" ] && [ -z "$(git status --porcelain)" ] \
  || refuse "the test gate's runner tests this checkout, and it is not a clean checkout of the commit being pushed ($short). Push from a clean checkout of it (walnut-cloud push does)."
specs= left=
[ $have_base = 0 ] || pick_specs "$base" "$target"

workers=${WALNUT_PUSH_GATE_WORKERS:-4}
steps="bun run build:plugins >/dev/null && bun scripts/test-baseline.mjs check --maxWorkers=$workers && bun run test:frontend:ci"
[ -z "$specs" ] || steps="$steps && bun run build >/dev/null && (cd web && bun x vite build >/dev/null) && bun x playwright install chromium >/dev/null && CI=1 bun scripts/browser-baseline.mjs check --run --retries=1 $specs"

echo "Test gate on $short: quick tier, frontend tier${specs:+, browser specs: $specs} (via $runner)…"
[ -z "$left" ] || echo "Left to CI's browser shards (no direct spec to run here):$left"
rc=0
# A hook's GIT_DIR (and friends) would point the tests' own git calls at this repository.
# shellcheck disable=SC2086 # the runner is a command prefix, split as written
(unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX; $runner sh -c "$steps") || rc=$?
[ $rc = 0 ] && { echo "✓ Test gate passed."; exit 0; }
[ $rc != 255 ] || blocked "the test runner ($runner) could not run the tests (exit 255), so nothing was checked."
blocked "the test gate failed (exit $rc). The failing tests are listed above (if none ran, the runner's own error is there)."
