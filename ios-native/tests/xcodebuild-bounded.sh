#!/bin/bash
# xcodebuild-bounded.sh: the one way the repo's scripts run xcodebuild to build or test on a Mac
# a person may be using. Same arguments as xcodebuild. Every invocation but a query (-version,
# -list, -showsdks, -showBuildSettings, -showdestinations, -help ...) is bounded; the action is the
# first action word that is not a flag's value (-derivedDataPath build names a folder), and with
# none it is build, as for xcodebuild itself (clean included). Bounded means
#   - nice 10 and utility QoS, so the person's own apps go first;
#   - -jobs at most XCB_BOUNDED_JOBS (default 4): a caller's larger -jobs is lowered, a missing one
#     added;
#   - for test and test-without-building, -parallel-testing-enabled NO and
#     -maximum-concurrent-test-simulator-destinations 1: parallel testing clones the simulator, so
#     one run would boot several (a caller's YES is replaced).
# XCB_BOUNDED_FULL=1 or GITHUB_ACTIONS=true (a CI runner nobody sits at) keeps the full speed: no
# nice, no -jobs bound; the one-simulator flags still apply. Why: on 2026-12-16/17 every simulator
# test run on a shared 14-core Mac took its 1-minute load from about 16 to 70 to 280, its
# simulator's boot and its build at half the cores the largest parts.
# Every build or test runs under the disk floor (scripts/lib/disk-floor.sh; XCB_BOUNDED_NEED_GB, 2,
# is what one may write).
# Ratchet: tests/scripts/xcodebuild-bounded-ratchet.test.ts.
# XCB_BOUNDED_REAL names the xcodebuild to run (tests); default `xcodebuild` on PATH.
real=${XCB_BOUNDED_REAL:-xcodebuild}
max=${XCB_BOUNDED_JOBS:-4}; [[ "$max" =~ ^[1-9][0-9]*$ ]] || max=4
full=; { [ "${XCB_BOUNDED_FULL:-}" = 1 ] || [ "${GITHUB_ACTIONS:-}" = true ]; } && full=1
# Flags that take a value (the next word); every other -flag takes none.
VALUE_FLAGS=" -project -workspace -scheme -target -configuration -arch -sdk -destination -destination-timeout -derivedDataPath -resultBundlePath -resultBundleVersion -resultStreamPath -xctestrun -testPlan -only-testing -skip-testing -only-test-configuration -skip-test-configuration -jobs -parallel-testing-enabled -parallel-testing-worker-count -maximum-parallel-testing-workers -maximum-concurrent-test-device-destinations -maximum-concurrent-test-simulator-destinations -toolchain -xcconfig -archivePath -exportPath -exportOptionsPlist -clonedSourcePackagesDirPath -packageCachePath -test-timeouts-enabled -default-test-execution-time-allowance -maximum-test-execution-time-allowance -test-iterations -collect-test-diagnostics -enableCodeCoverage -enableAddressSanitizer -enableThreadSanitizer -enableUndefinedBehaviorSanitizer -testLanguage -testRegion -scmProvider -authenticationKeyPath -authenticationKeyID -authenticationKeyIssuerID -localizationPath -exportLanguage -defaultPackageRegistryURL -packageDependencySchemePolicy -packageFingerprintPolicy -packageSigningEntityPolicy "
QUERY_FLAGS=" -version -list -showsdks -showBuildSettings -showdestinations -showTestPlans -help -usage -license -checkFirstLaunchStatus -runFirstLaunch -downloadPlatform -downloadAllPlatforms -importPlatform -exportLocalizations -importLocalizations -resolvePackageDependencies -find-executable -find-library -showComponent "
ACTIONS=" build build-for-testing analyze archive test test-without-building docbuild installsrc install clean "
# A platform download or import is no build, but writes several GB (a simulator runtime): it
# runs as asked, under the disk floor with room for it (XCB_BOUNDED_PLATFORM_GB, 10).
for a in "$@"; do
  case $a in -downloadPlatform|-downloadAllPlatforms|-importPlatform)
    exec bash "$(cd "$(dirname "$0")/../.." && pwd)/scripts/lib/disk-floor.sh" --need-gb "${XCB_BOUNDED_PLATFORM_GB:-10}" --label "xcodebuild $a" -- "$real" "$@" ;;
  esac
done
act=; prev=; writes=
for a in "$@"; do
  if [ -n "$prev" ]; then prev=; continue; fi
  [ -n "$a" ] || continue
  case " $QUERY_FLAGS " in *" $a "*) exec "$real" "$@" ;; esac
  case " $VALUE_FLAGS " in *" $a "*) prev=$a; continue ;; esac
  case $a in -*|*=*) continue ;; esac
  case " $ACTIONS " in *" $a "*) [ -n "$act" ] || act=$a; [ "$a" = clean ] || writes=1 ;; esac
done
act=${act:-build}; [ "$act" = clean ] || writes=1
test_act=; case $act in test|test-without-building) test_act=1 ;; esac
out=(); jobs=; par=; dest=; skip=
for a in "$@"; do
  if [ -n "$skip" ]; then
    case $skip in
      jobs) if [ -n "$full" ] || { [[ "$a" =~ ^[0-9]+$ ]] && [ "$a" -le "$max" ]; }; then jobs=$a; else jobs=$max; fi
            out+=(-jobs "$jobs") ;;
      par) out+=(-parallel-testing-enabled NO); par=1 ;;
      dest) out+=(-maximum-concurrent-test-simulator-destinations 1); dest=1 ;;
      *) out+=("$a") ;;
    esac
    skip=; continue
  fi
  case $a in
    -jobs) skip=jobs ;;
    -parallel-testing-enabled) skip=par ;;
    -maximum-concurrent-test-simulator-destinations) skip=dest ;;
    *) out+=("$a"); [ -n "$a" ] && case " $VALUE_FLAGS " in *" $a "*) skip=value ;; esac ;;
  esac
done
[ -n "$jobs" ] || [ -n "$full" ] || out+=(-jobs "$max")
if [ -n "$test_act" ]; then
  [ -n "$par" ] || out+=(-parallel-testing-enabled NO)
  [ -n "$dest" ] || out+=(-maximum-concurrent-test-simulator-destinations 1)
fi
# Every build or test also runs under the disk floor (scripts/lib/disk-floor.sh): it starts only
# with room on the disk and is stopped, with the reason, once the disk falls under the floor while
# it runs (2026-12-18: one recording took a Mac from 45 GiB free to 3.4 GiB). A cold build of the
# app writes about 2 GiB of derived data (ios-build.sh's peak). A CI runner (GITHUB_ACTIONS) runs it
# unwatched.
floor=$(cd "$(dirname "$0")/../.." && pwd)/scripts/lib/disk-floor.sh
[ -f "$floor" ] || { echo "xcodebuild-bounded: no $floor, so the disk floor cannot watch this $act" >&2; exit 69; }
floored=(bash "$floor" --need-gb "${XCB_BOUNDED_NEED_GB:-2}" --label "xcodebuild $act" --)
# A clean alone only frees room: never refused for the lack of it (clean build is a build).
[ -n "$writes" ] || floored=()
[ -n "$full" ] && exec ${floored[@]+"${floored[@]}"} "$real" "${out[@]}"
# nice and taskpolicy where this host has them: taskpolicy is macOS's, and a Linux CI or dev host
# runs these scripts against a stub xcodebuild (tests), so a missing one is left out, never fatal.
pre=()
if [ -x /usr/bin/nice ]; then pre+=(/usr/bin/nice -n 10); elif command -v nice >/dev/null 2>&1; then pre+=(nice -n 10); fi
[ -x /usr/sbin/taskpolicy ] && pre+=(/usr/sbin/taskpolicy -c utility)
exec ${floored[@]+"${floored[@]}"} ${pre[@]+"${pre[@]}"} "$real" "${out[@]}"
