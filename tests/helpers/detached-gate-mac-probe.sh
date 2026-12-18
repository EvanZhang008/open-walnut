#!/bin/sh
# What the detached wrapper's gate needs of a machine, asked of the machine itself (a Mac, where
# no test of it runs). It reads the wrapper's shell text from the file beside it
# (detached-gate-wrapper.sh, the product's own text word for word: tests/providers/
# host-script-gate.test.ts holds the two equal) and imports nothing of Walnut.
#
# Usage: sh detached-gate-mac-probe.sh [<the wrapper's text file>]
#   BUN=<path to bun> names the bun to use for the second part (else: the one on PATH, or a usual
#   place of it). With no bun those checks are printed as SKIP and the result is INCOMPLETE.
#
# It prints one line per check, `PASS <n> <what>`, `FAIL <n> <what>` or `SKIP <n> <what>`, then
# `RESULT pass=<n> fail=<n> skip=<n> ...`, and exits 0 only when nothing failed.
#
# What it asks:
#   1. mkfifo -m 600 makes a pipe only its owner reads and writes.
#   2. A named pipe can be opened for reading and writing with no reader there (POSIX leaves that
#      undefined), by a shell and by bun.
#   3. The wrapper's text under each sh of the machine (/bin/sh, bash, zsh as sh, dash): told `go`
#      it runs its command, and writes its status; its pipe closed with no word, or its writer
#      killed first, it runs nothing, ends with 125 and leaves its own pid in <exit file>.refused;
#      the same with spaces and quotes in its paths; and with zsh as the login shell behind it.
#   4. `ps -ww -o command=` of a wrapper at its gate names ` walnut-detached <its exit file> `.
#   5. (bun) A pipe's writing end opened by bun is not handed to a child started after it, from
#      the main thread or from a Worker's: the starter killed, a wrapper at its gate ends though
#      later children of the starter still run.
#
# It ends in bounded time whatever the machine does: its waits share three minutes (past them
# each fails at once, and the result says OUT OF TIME), a shell that cannot open a pipe
# read-write is never asked to in this shell, and the bun part ends itself after a minute.
#
# MACHINE SAFETY: everything is in one folder of its own under the temp dir, removed at the end.
# It signals only processes it started, each by its pid, and only while the process at that pid
# still names this probe's folder on its command line (a pid is used again once its process is
# gone); never a process group, never a name. It makes no sound and opens nothing on the network.
set -u

here=$(cd "$(dirname "$0")" && pwd)
wrapper_file=${1:-$here/detached-gate-wrapper.sh}
if [ ! -r "$wrapper_file" ]; then echo "FAIL 0 the wrapper's text is not at $wrapper_file"; echo "RESULT pass=0 fail=1 skip=0"; exit 2; fi
text=$(cat "$wrapper_file")

d=$(mktemp -d "${TMPDIR:-/tmp}/walnut-gate-probe.XXXXXX") || { echo "FAIL 0 no temp folder could be made"; exit 2; }
d=$(cd "$d" && pwd -P)
ps_prog=$(command -v ps)

# The processes this probe may have to end itself (a pipe's holder, a wrapper that did not end):
# each is ended by its pid only while its command line still names this probe's folder.
end_own() {
  [ -n "$1" ] || return 0
  case "$(LC_ALL=C "$ps_prog" -ww -o command= -p "$1" 2>/dev/null)" in *"$d"*) kill -9 "$1" 2>/dev/null ;; esac
}
cleanup() {
  for f in "$d"/*/pid "$d"/*/*/pid "$d"/*/*/*/pid "$d"/*/holder "$d"/*/*/holder "$d"/*/*/*/holder; do [ -r "$f" ] && end_own "$(cat "$f" 2>/dev/null)"; done
  # The watchers end once their wrappers did.
  wait
  rm -rf "$d"
}
trap cleanup EXIT
trap 'exit 3' INT TERM HUP

n=0; pass=0; fail=0; skip=0
ok() { n=$((n + 1)); pass=$((pass + 1)); echo "PASS $n $1"; }
no() { n=$((n + 1)); fail=$((fail + 1)); echo "FAIL $n $1"; }
skp() { n=$((n + 1)); skip=$((skip + 1)); echo "SKIP $n $1"; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else no "$1 (got: $2; wanted: $3)"; fi; }

# The waits of the whole probe share 180 s: past that, each fails at once (and the result says so).
t0=$(date +%s); out_of_time=no
spent() { [ "$out_of_time" = yes ] || { [ $(( $(date +%s) - t0 )) -ge 180 ] && out_of_time=yes; }; [ "$out_of_time" = yes ]; }
# Waits (at most 10 s, a tenth at a time) until a file is there and not empty.
until_there() { i=0; while [ ! -s "$1" ] && [ "$i" -lt 100 ] && ! spent; do sleep 0.1; i=$((i + 1)); done; [ -s "$1" ]; }
said() { cat "$1" 2>/dev/null || echo none; }

# Starts the wrapper's text under a shell ($1, words) in the folder $2 on the pipe $2/gate, as a
# process manager starts it: its stdin is the pipe's reading end, and it holds no writing end.
# A watcher writes the wrapper's pid to $2/pid and, once it ended, its status to $2/code.
# $3 is the command behind the gate (default: one that says what its stdin is, and exits 7).
start_wrapper() {
  sh_words=$1; c=$2
  (
    exec 9>&- 2>/dev/null
    if [ "${3:-}" = zsh-login ]; then
      HOME="$c/home" ZDOTDIR="$c/home" $sh_words -c "$text" walnut-detached "$c/exit" "$zsh" -l -c 'if IFS= read -r l; then r=line; else r=eof; fi; echo "ran stdin=$r" > "$1"; exit 7' seen "$c/ran" < "$c/gate" > /dev/null 2> "$c/err" &
    else
      $sh_words -c "$text" walnut-detached "$c/exit" /bin/sh -c 'if IFS= read -r l; then r=line; else r=eof; fi; echo "ran stdin=$r" > "$1"; exit 7' seen "$c/ran" < "$c/gate" > /dev/null 2> "$c/err" &
    fi
    echo "$!" > "$c/pid"
    wait "$!"
    echo "$?" > "$c/code"
  ) &
}
# Until a process is the shell that reads the wrapper's text (its stdin is open by then): its command line names the marker.
until_wrapper() { i=0; while [ "$i" -lt 100 ] && ! spent; do case "$(LC_ALL=C "$ps_prog" -ww -o command= -p "$1" 2>/dev/null)" in *" walnut-detached "*) return 0 ;; esac; sleep 0.1; i=$((i + 1)); done; return 1; }
# The wrapper started on the pipe $2/gate (made by the caller, who holds or names its writer); the pipe's name goes once the wrapper has it open, as the process manager removes it.
on_gate() { start_wrapper "$1" "$2" "${3:-}"; until_there "$2/pid"; until_wrapper "$(cat "$2/pid")"; rm -f "$2/gate"; }
# What a case left: the wrapper's status, its command's status, what the command said, what the wrapper left beside its exit file, what it printed.
left() { echo "code=$(said "$1/code") status=$(said "$1/exit") ran=$(said "$1/ran") refused=$([ -e "$1/exit.refused" ] && { [ "$(cat "$1/exit.refused")" = "$(cat "$1/pid")" ] && echo own-pid || echo other; } || echo none) printed=$(wc -c < "$1/err" | tr -d ' ')"; }
TOLD="code=0 status=7 ran=ran stdin=eof refused=none printed=0"
NOTHING="code=125 status=none ran=none refused=own-pid printed=0"

# One shell: told, not told, its writer killed first; then the same with spaces and quotes in every path.
under() {
  name=$1; words=$2; base=$3
  for where in "$base" "$base/with space 'quote\" and \$dollar"; do
    label=$name; [ "$where" = "$base" ] || label="$name, paths with spaces and quotes"

    c="$where/told"; mkdir -p "$c"
    mkfifo -m 600 "$c/gate"; exec 9<> "$c/gate"; on_gate "$words" "$c"
    printf 'go\n' >&9; exec 9>&-
    until_there "$c/code"; check "$label: told to go, its command runs and its status is written" "$(left "$c")" "$TOLD"

    c="$where/closed"; mkdir -p "$c"
    mkfifo -m 600 "$c/gate"; exec 9<> "$c/gate"; on_gate "$words" "$c"
    exec 9>&-
    until_there "$c/code"; check "$label: its pipe closed with no word, nothing runs, it ends with 125 and says so" "$(left "$c")" "$NOTHING"

    c="$where/killed"; mkdir -p "$c"
    mkfifo -m 600 "$c/gate"
    # The pipe's only writer is a process of its own, killed while the wrapper waits: one shell
    # that opens the pipe and then waits on a second pipe nobody writes to (its command line
    # names this folder).
    mkfifo -m 600 "$c/hold"
    # (Started from a subshell: it is no job of this shell, which would announce its kill.)
    (/bin/sh -c 'exec 9<> "$1"; echo "$$" > "$3"; read never < "$2"' holder "$c/gate" "$c/hold" "$c/holder" > /dev/null 2>&1 &)
    until_there "$c/holder"
    on_gate "$words" "$c"
    waiting=no; [ ! -e "$c/code" ] && kill -0 "$(cat "$c/pid")" 2>/dev/null && waiting=yes
    end_own "$(cat "$c/holder")"
    until_there "$c/code"; check "$label: its writer killed first, the waiting wrapper ends by itself with 125 and says so" "waiting=$waiting $(left "$c")" "waiting=yes $NOTHING"
  done
}

# 1. mkfifo -m 600.
mkdir -p "$d/mode"
if mkfifo -m 600 "$d/mode/gate" 2>/dev/null; then
  check "mkfifo -m 600 makes a pipe with mode prw-------" "$(ls -l "$d/mode/gate" | cut -c1-10)" "prw-------"
else
  no "mkfifo -m 600 failed"
fi

# 2. Opened for reading and writing with no reader, by this shell: it must not wait.
(/bin/sh -c 'echo "$$" > "$3"; exec 9<> "$1"; echo opened > "$2"' opener "$d/mode/gate" "$d/mode/rw" "$d/mode/holder" > /dev/null 2>&1 &)
rw=no
if until_there "$d/mode/rw"; then rw=yes; ok "a named pipe opens read-write with no reader there, at once (/bin/sh)"; else no "a named pipe opened read-write with no reader did not open within 10 s (/bin/sh)"; fi
end_own "$(cat "$d/mode/holder" 2>/dev/null)"

find_prog() { for dir in /bin /usr/bin /usr/local/bin /opt/homebrew/bin; do [ -x "$dir/$1" ] && { echo "$dir/$1"; return 0; }; done; return 1; }
zsh=$(find_prog zsh) || zsh=""
bash=$(find_prog bash) || bash=""
dash=$(find_prog dash) || dash=""

# 3 and 4 open a pipe read-write in this shell: only where that comes back (2).
on_pipes() {
# 3. The wrapper's text under each sh.
under "/bin/sh" "/bin/sh" "$d/sh"
if [ -n "$bash" ]; then under "bash" "$bash" "$d/bash"; else skp "bash is not on this machine: the wrapper's text was not run under it"; fi
if [ -n "$zsh" ]; then under "zsh as sh" "$zsh --emulate sh" "$d/zsh"; else skp "zsh is not on this machine: the wrapper's text was not run under it"; fi
if [ -n "$dash" ]; then under "dash" "$dash" "$d/dash"; else skp "dash is not on this machine: the wrapper's text was not run under it"; fi

# zsh as the login shell behind the gate (a home of this probe's own: no profile of the user's is read).
if [ -n "$zsh" ]; then
  c="$d/zsh-login"; mkdir -p "$c/home"
  mkfifo -m 600 "$c/gate"; exec 9<> "$c/gate"; on_gate "/bin/sh" "$c" zsh-login
  printf 'go\n' >&9; exec 9>&-
  until_there "$c/code"; check "/bin/sh runs the wrapper, zsh -l the command: told to go, it runs with /dev/null for its stdin" "$(left "$c" | sed 's/ printed=.*//')" "$(echo "$TOLD" | sed 's/ printed=.*//')"
  c="$d/zsh-login-closed"; mkdir -p "$c/home"
  mkfifo -m 600 "$c/gate"; exec 9<> "$c/gate"; on_gate "/bin/sh" "$c" zsh-login
  exec 9>&-
  until_there "$c/code"; check "/bin/sh runs the wrapper, zsh -l the command: not told, zsh never starts" "$(left "$c")" "$NOTHING"
else
  skp "zsh is not on this machine: no login shell zsh behind the gate"
fi

# 4. ps names a waiting wrapper by its marker and its exit file, plain and with spaces and quotes.
for c in "$d/ps" "$d/ps with space 'quote\" and \$dollar"; do
  mkdir -p "$c"
  mkfifo -m 600 "$c/gate"; exec 9<> "$c/gate"; on_gate "/bin/sh" "$c"
  w=$(cat "$c/pid")
  # As the product asks it: LC_ALL=C, every column wide.
  line=$(LC_ALL=C "$ps_prog" -ww -o command= -p "$w" 2>/dev/null)
  case "$line " in
    *" walnut-detached $c/exit "*) ok "ps -ww -o command= names a waiting wrapper as ' walnut-detached <its exit file> '$([ "$c" = "$d/ps" ] || echo ' (a path with spaces and quotes)')" ;;
    *) no "ps -ww -o command= of a waiting wrapper does not name ' walnut-detached $c/exit ' (it printed $(printf '%s' "$line" | wc -c | tr -d ' ') bytes, ending: $(printf '%s' "$line" | tail -c 120))" ;;
  esac
  start=$(LC_ALL=C TZ=UTC "$ps_prog" -ww -o lstart= -p "$w" 2>/dev/null | sed 's/^ *//;s/ *$//')
  if [ -n "$start" ]; then ok "ps -ww -o lstart= names its start ($(printf '%s' "$start" | wc -c | tr -d ' ') bytes)"; else no "ps -ww -o lstart= names no start for a waiting wrapper"; fi
  exec 9>&-
  until_there "$c/code"
done
}
if [ "$rw" = yes ]; then on_pipes; else skp "not run, this shell would wait for ever on a pipe it opens read-write: the wrapper's text under each sh, zsh as the login shell, ps"; fi

# 5. bun: the pipe as the process manager opens it, and who holds its writing end.
bun=${BUN:-}
[ -n "$bun" ] || bun=$(command -v bun 2>/dev/null) || bun=""
[ -n "$bun" ] || for p in "$HOME/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do [ -x "$p" ] && { bun=$p; break; }; done
if [ -n "$bun" ] && [ -x "$bun" ]; then
  mkdir -p "$d/bun"
  cat > "$d/bun/probe.mjs" <<'PROBE'
// The pipe of a gate as a process manager opens it (fs.promises.open, O_RDWR then O_RDONLY, the
// name removed), a wrapper started on it from the main thread and from a Worker's
// (node:child_process there too), and a starter process killed while wrappers wait.
import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const [role, dir, wrapperFile] = process.argv.slice(2)
const text = fs.readFileSync(wrapperFile, 'utf8').replace(/\n$/, '')
const COMMAND = ['/bin/sh', '-c', 'echo ran > "$1"; exit 7', 'seen']
const say = (line) => process.stdout.write(`${line}\n`)
const until = async (what, ms = 10_000) => { const by = Date.now() + ms; while (Date.now() < by) { if (await what()) return true; await new Promise((r) => setTimeout(r, 50)) } return false }
const read = (file) => { try { return fs.readFileSync(file, 'utf8').trim() } catch { return null } }
/** `p`, or a rejection once it took `ms`: an open that waits for ever on this machine is said, not waited for. */
const within = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`${what} did not come back within ${ms} ms`)), ms) })]).finally(() => clearTimeout(t)) }
const commandOf = (pid) => { try { return execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' } }
/** Still a process of this probe: its command line names this probe's folder. */
const ours = (pid) => commandOf(pid).includes(dir)

async function openGate(at) {
  fs.mkdirSync(at, { recursive: true })
  const file = path.join(at, 'gate')
  execFileSync('mkfifo', ['-m', '600', file])
  const writer = await within(fs.promises.open(file, fs.constants.O_RDWR), 5_000, 'opening the pipe read-write')
  const reader = await within(fs.promises.open(file, fs.constants.O_RDONLY), 5_000, 'opening the pipe read-only')
  fs.unlinkSync(file)
  return { writer, reader }
}
/** A thread that starts children with node:child_process, as the process manager's pool does. */
function starterThread() {
  const code = `
    const cp = require('node:child_process')
    onmessage = (e) => {
      const m = e.data
      const child = cp.spawn(m.cmd, m.args, m.options)
      child.on('error', (err) => postMessage({ id: m.id, error: String(err) }))
      child.on('spawn', () => postMessage({ id: m.id, pid: child.pid }))
      child.on('exit', (code, signal) => postMessage({ id: m.id, code, signal }))
    }`
  const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'application/javascript' })))
  let next = 0
  const waiting = new Map()
  worker.onmessage = (e) => { const m = e.data; const w = waiting.get(m.id); if (!w) return; if ('pid' in m) w.started(m.pid); else if ('error' in m) w.failed(new Error(m.error)); else w.ended(m.code) }
  return {
    start(cmd, args, options) {
      const id = ++next
      let started, failed, ended
      const pid = new Promise((res, rej) => { started = res; failed = rej })
      const code = new Promise((res) => { ended = res })
      waiting.set(id, { started, failed, ended })
      worker.postMessage({ id, cmd, args, options })
      return { pid, code }
    },
    close: () => worker.terminate(),
  }
}
/** A wrapper on a gate: from this thread, or from the starter thread. */
async function startWrapper(at, gate, thread) {
  const exit = path.join(at, 'exit')
  const err = fs.openSync(path.join(at, 'err'), 'a')
  const args = ['-c', text, 'walnut-detached', exit, ...COMMAND, path.join(at, 'ran')]
  const options = { stdio: [gate.reader.fd, 'ignore', err], detached: true }
  let pid, code
  if (thread) { const s = thread.start('/bin/sh', args, options); pid = await s.pid; code = s.code } else {
    const child = spawn('/bin/sh', args, options)
    code = new Promise((res) => child.on('exit', (c) => res(c)))
    pid = await new Promise((res, rej) => { child.on('spawn', () => res(child.pid)); child.on('error', rej) })
  }
  fs.closeSync(err)
  await gate.reader.close()
  return { pid, code, exit, ran: path.join(at, 'ran') }
}

/** A child that goes on by itself for as long as the folder `later` is there, at most 30 s (its command line names this probe's folder; it holds no sleep longer than a tenth). */
const LATER = ['/bin/sh', ['-c', 'i=0; while [ "$i" -lt 300 ] && [ -d "$1" ]; do sleep 0.1; i=$((i + 1)); done', 'later-child', path.join(dir, 'later')], { stdio: 'ignore', detached: true }]

if (role === 'starter') {
  // Two wrappers at their gates (one started from each thread), then two children started after
  // them (one from each thread) that go on. This process is then killed by the probe; left to
  // itself it ends once the probe's folder is gone, or after 30 s.
  const thread = starterThread()
  // Held for as long as this process lives: a handle nobody holds may be closed for it.
  const gates = [await openGate(path.join(dir, 'starter-a')), await openGate(path.join(dir, 'starter-b'))]
  const a = await startWrapper(path.join(dir, 'starter-a'), gates[0], null)
  const b = await startWrapper(path.join(dir, 'starter-b'), gates[1], thread)
  fs.mkdirSync(path.join(dir, 'later'), { recursive: true })
  const c = spawn(...LATER)
  await new Promise((res, rej) => { c.on('spawn', res); c.on('error', rej) })
  const dPid = await thread.start(...LATER).pid
  say(JSON.stringify({ a: a.pid, b: b.pid, c: c.pid, d: dPid, writers: gates.map((g) => g.writer.fd) }))
  const by = Date.now() + 30_000
  setInterval(() => { if (Date.now() > by || !fs.existsSync(dir)) process.exit(0) }, 200)
} else {
  const result = (ok, what) => say(`${ok ? 'PASS' : 'FAIL'} ${what}`)
  const version = `BUN ${process.versions.bun ?? 'unknown'}`
  // The whole of it has a minute: whatever does not come back is said, and this process ends.
  setTimeout(() => { result(false, 'the bun part did not come to its end within 60 s'); say(version); process.exit(1) }, 60_000)
  const thread = starterThread()
  try {
    for (const [name, th] of [['the main thread', null], ['a Worker thread', thread]]) {
      const key = th ? 'worker' : 'main'
      // Told to go.
      let at = path.join(dir, `told-${key}`)
      let gate
      try { gate = await openGate(at); result(true, `bun opens a named pipe read-write, then read-only, with no reader there (${name})`) } catch (err) { result(false, `bun could not open a named pipe read-write and read-only (${name}): ${err.message}`); continue }
      try {
      let w = await startWrapper(at, gate, th)
      await gate.writer.write('go\n', null, 'utf8')
      await gate.writer.close()
      let code = await Promise.race([w.code, new Promise((r) => setTimeout(() => r('still running after 10 s'), 10_000))])
      result(code === 0 && read(w.exit) === '7' && read(w.ran) === 'ran' && read(`${w.exit}.refused`) === null, `a wrapper started from ${name} on that pipe, told to go by a write on its writing end: its command runs (wrapper ${code}, status ${read(w.exit)}, ran ${read(w.ran)})`)
      // Not told: the writing end closed.
      at = path.join(dir, `closed-${key}`)
      gate = await openGate(at)
      w = await startWrapper(at, gate, th)
      await gate.writer.close()
      code = await Promise.race([w.code, new Promise((r) => setTimeout(() => r('still running after 10 s'), 10_000))])
      result(code === 125 && read(w.exit) === null && read(w.ran) === null && read(`${w.exit}.refused`) === String(w.pid), `a wrapper started from ${name}, its pipe's writing end closed with no word: nothing runs, it ends with 125 and leaves its own pid (wrapper ${code}, left ${read(`${w.exit}.refused`)}, pid ${w.pid})`)
      if (typeof code !== 'number' && ours(w.pid)) process.kill(w.pid, 'SIGKILL')
      } catch (err) { result(false, `a wrapper started from ${name} on a pipe bun opened: ${err.message}`) }
    }
  } finally { thread.close() }

  // The starter killed while two wrappers wait and two later children of it go on.
  const starter = spawn(process.execPath, [process.argv[1], 'starter', dir, wrapperFile], { stdio: ['ignore', 'pipe', 'ignore'] })
  const pids = await new Promise((res) => {
    let buf = ''
    starter.stdout.on('data', (chunk) => { buf += chunk; const m = /^\{.*\}$/m.exec(buf); if (m) res(JSON.parse(m[0])) })
    starter.on('exit', () => res(null))
    setTimeout(() => res(null), 20_000)
  })
  if (!pids) { result(false, 'the starter process did not start its wrappers and later children'); try { starter.kill('SIGKILL') } catch {} } else {
    const marks = { a: path.join(dir, 'starter-a', 'exit.refused'), b: path.join(dir, 'starter-b', 'exit.refused') }
    const before = [ours(pids.a), ours(pids.b), read(marks.a), read(marks.b)]
    const waiting = before[0] && before[1] && before[2] === null && before[3] === null
    const gone = new Promise((res) => starter.on('exit', res))
    starter.kill('SIGKILL')
    await gone
    // Each wrapper reads its pipe's end and says so, though the two later children still run: no later child holds a writing end.
    const ended = await until(() => read(marks.a) === String(pids.a) && read(marks.b) === String(pids.b))
    const later = [ours(pids.c), ours(pids.d)]
    result(waiting && ended && later[0] && later[1], `the starter killed while two wrappers wait (one started from each thread) and two later children of it go on (one from each thread): both wrappers end by themselves and say so (waiting before: ${before.join(' ')}; ended ${ended}: ${read(marks.a)}/${pids.a} and ${read(marks.b)}/${pids.b}; later children still running: ${later.join(' ')})`)
    result(read(path.join(dir, 'starter-a', 'ran')) === null && read(path.join(dir, 'starter-b', 'ran')) === null, 'and neither ran its command')
    // The later children end by themselves once their folder is gone; a wrapper still there is
    // this probe's own, ended by its pid while its command line still names this folder.
    fs.rmSync(path.join(dir, 'later'), { recursive: true, force: true })
    for (const pid of [pids.a, pids.b]) if (ours(pid)) { try { process.kill(pid, 'SIGKILL') } catch {} }
    await until(() => ![pids.c, pids.d, pids.a, pids.b].some(ours), 5_000)
  }
  say(version)
  process.exit(0)
}
PROBE
  # Started by a watcher (no job of this shell) that writes its pid and, once it ended, its status.
  (
    "$bun" "$d/bun/probe.mjs" probe "$d/bun" "$wrapper_file" > "$d/bun/out" 2> "$d/bun/err" &
    echo "$!" > "$d/bun/pid"
    wait "$!"
    echo "$?" > "$d/bun/code"
  ) 2>/dev/null &
  # It ends itself after a minute at most; should it not, it is ended here (its command line names this folder).
  i=0; while [ ! -s "$d/bun/code" ] && [ "$i" -lt 900 ]; do sleep 0.1; i=$((i + 1)); done
  if [ ! -s "$d/bun/code" ]; then end_own "$(cat "$d/bun/pid" 2>/dev/null)"; i=0; while [ ! -s "$d/bun/code" ] && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done; fi
  bun_code=$(said "$d/bun/code")
  bun_version=unknown
  while IFS= read -r line; do
    case "$line" in
      "PASS "*) ok "${line#PASS }" ;;
      "FAIL "*) no "${line#FAIL }" ;;
      "BUN "*) bun_version=${line#BUN } ;;
    esac
  done < "$d/bun/out"
  [ "$bun_code" = 0 ] && [ "$bun_version" != unknown ] || no "the bun part did not run to its end (exit $bun_code): $(tail -c 300 "$d/bun/err" | tr '\n' ' ')"
else
  bun_version=none
  skp "bun was not found (BUN=<path> names one): a pipe opened by bun, and a wrapper started from its main thread and a Worker's"
  skp "bun was not found: the starter killed while wrappers wait and later children go on"
fi

echo "RESULT pass=$pass fail=$fail skip=$skip ($(uname -s) $(uname -r) $(uname -m), bun $bun_version, $(( $(date +%s) - t0 )) s)$([ "$skip" -gt 0 ] && echo ' INCOMPLETE: see the SKIP lines')$([ "$out_of_time" = yes ] && echo ' OUT OF TIME: its waits were cut short after 180 s, so a FAIL above may be this machine being slow')"
[ "$fail" = 0 ]
