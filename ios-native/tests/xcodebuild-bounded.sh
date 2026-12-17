#!/bin/bash
# xcodebuild-bounded.sh: the one way the repo's scripts run xcodebuild to build or test on a Mac
# a person may be using. Same arguments as xcodebuild. For build, build-for-testing, analyze,
# test and test-without-building it runs xcodebuild
#   - at nice 10 and utility QoS, so the person's own apps go first;
#   - with -jobs at most XCB_BOUNDED_JOBS (default 4): a caller's larger -jobs is lowered, a
#     missing one added;
#   - for a test action with -parallel-testing-enabled NO and
#     -maximum-concurrent-test-simulator-destinations 1: parallel testing clones the simulator, so
#     one run would boot several (a caller's YES is replaced).
# XCB_BOUNDED_FULL=1 or GITHUB_ACTIONS=true (a CI runner nobody sits at) keeps the full speed: no
# nice, no -jobs bound; the one-simulator flags still apply. Any other action (-version, -list, -showsdks) passes
# unchanged. Why: on 2026-12-16/17 every simulator test run on a shared 14-core Mac took its
# 1-minute load from about 16 to 70 to 280, its simulator's boot and its build at half the cores
# the largest parts. Ratchet: tests/scripts/xcodebuild-bounded-ratchet.test.ts.
# XCB_BOUNDED_REAL names the xcodebuild to run (tests); default `xcodebuild` on PATH.
real=${XCB_BOUNDED_REAL:-xcodebuild}
max=${XCB_BOUNDED_JOBS:-4}; [[ "$max" =~ ^[1-9][0-9]*$ ]] || max=4
full=; { [ "${XCB_BOUNDED_FULL:-}" = 1 ] || [ "${GITHUB_ACTIONS:-}" = true ]; } && full=1
act=; test_act=
for a in "$@"; do
  case $a in
    build|build-for-testing|analyze|archive) act=$a ;;
    test|test-without-building) act=$a; test_act=1 ;;
  esac
done
[ -n "$act" ] || exec "$real" "$@"
out=(); jobs=; par=; dest=; skip=
for a in "$@"; do
  if [ -n "$skip" ]; then
    case $skip in
      jobs) if [ -n "$full" ] || { [[ "$a" =~ ^[0-9]+$ ]] && [ "$a" -le "$max" ]; }; then jobs=$a; else jobs=$max; fi
            out+=(-jobs "$jobs") ;;
      par) out+=(-parallel-testing-enabled NO); par=1 ;;
      dest) out+=(-maximum-concurrent-test-simulator-destinations 1); dest=1 ;;
    esac
    skip=; continue
  fi
  case $a in
    -jobs) skip=jobs ;;
    -parallel-testing-enabled) skip=par ;;
    -maximum-concurrent-test-simulator-destinations) skip=dest ;;
    *) out+=("$a") ;;
  esac
done
[ -n "$jobs" ] || [ -n "$full" ] || out+=(-jobs "$max")
if [ -n "$test_act" ]; then
  [ -n "$par" ] || out+=(-parallel-testing-enabled NO)
  [ -n "$dest" ] || out+=(-maximum-concurrent-test-simulator-destinations 1)
fi
[ -n "$full" ] && exec "$real" "${out[@]}"
exec /usr/bin/nice -n 10 /usr/sbin/taskpolicy -c utility "$real" "${out[@]}"
