/**
 * What the Mac pulls (design/mac-step-commands.md D1, S4): the tar set of the commit, a manifest, the plan, the token, the
 * rendered sandbox profile, and the operator's command sheet with every value filled in. Pure parts are tested on Linux
 * (tests/scripts/mac-stage.test.ts); `make-mac-stage.ts` runs them with the tars.
 */
import { agentEnvFor, agentSocket, masterArgs, judgePlan, type DialPlan } from '../../mac-dial.js'
import { renderSandboxProfile } from '../../mac-sandbox.js'
import { psBrokerCommand, psBrokerPidFile, psSocketOf } from '../../mac-ps-broker.js'
import { OPERATOR_STEP_WINDOW_S } from '../../mac-written.js'
import { MAC_GATE_IN_ROOT } from '../../mac-watch.js'
import { AGENT_ERRORS } from '../../mac-codes.js'

export interface StageInput {
  run: string
  /** The run root on the Mac (real path, /private/tmp/wrb-<run>). */
  root: string
  /** The shared folder on clouddev (0700). */
  sd: string
  /** The clouddev alias in the Mac's ssh config. */
  cd: string
  /** The account's home on the Mac, resolved (from the gate). */
  home: string
  commit: string
  control: number
  range: [number, number]
  /** The part of the range below both computers' ephemeral ranges (mac-dial.ts fixedRange): A's, B's and the decoy's ports. */
  fixed: [number, number]
  decoyPort: number
  bunVersion: string
  /** The task's evidence folder for this run (outside any repository). */
  evidence: string
  /** The Mac's own production checkout, whose scripts/deploy-freeze.sh holds the deploy queue for the run (F1, F2). */
  freezeRepo: string
  /** The id of the Walnut task that runs this rehearsal: the gate takes a quiet window that task opened as the run's own (mac-judge.ts). */
  task: string
}

/** The task id of a rehearsal: `--task`, else the basename of the task folder ($WALNUT_TASK_DIR) when that is a task id (a UUID); null when neither. */
export function taskIdFor(flagValue: string | undefined, taskDir: string | undefined): string | null {
  if (flagValue !== undefined) return /^[0-9a-f-]{8,}$/.test(flagValue) ? flagValue : null
  const base = (taskDir ?? '').replace(/\/+$/, '').split('/').pop() ?? ''
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(base) ? base : null
}

export const NEVER = [3456, 3457, 3491]

/**
 * The Mac's own evidence folder of a run: every output that names the Mac's processes or files (the gates, the cleanup, the files
 * written, the sandbox denials, the agent's full snapshots) is saved there and judged there (judge-evidence.ts); none of it is copied
 * to clouddev. Outside the root (the cleanup removes the root), and named under the run's marker so written-since.sh leaves its files
 * out (it drops every line naming the marker, as it does the marker's .pids file).
 */
export const macEvidenceDir = (run: string): string => `/private/tmp/wrb-${run}.since.ev`
/** Where on clouddev the gate's facts are saved (the JSON gate-facts.ts prints on the Mac: the only part of a gate that leaves it). */
export const gateFactsFile = (evidence: string): string => `${evidence}/gate-facts.json`

/** A port in `from` to `to` that the Mac does not hold (the gate's listeners), is not the production's, and is not in `not`. */
export function pickPort(from: number, to: number, held: ReadonlySet<number>, not: number[] = [], rnd: () => number = Math.random): number {
  for (let i = 0; i < 500; i++) {
    const p = from + Math.floor(rnd() * (to - from + 1))
    if (!held.has(p) && !NEVER.includes(p) && !not.includes(p)) return p
  }
  throw new Error(`no port to pick between ${from} and ${to} that the Mac does not hold`)
}

export function buildPlan(i: StageInput): DialPlan {
  const plan: DialPlan = { run: i.run, root: i.root, sd: i.sd, cd: i.cd, control: i.control, range: i.range, never: NEVER, fixed: i.fixed, decoy: i.decoyPort, task: i.task }
  const bad = judgePlan(plan)
  if (bad) throw new Error(bad)
  return plan
}

export const profileFor = (i: StageInput): string => renderSandboxProfile({ root: i.root, home: i.home, neverPorts: NEVER, decoy: { dir: `${i.root}/decoy/home`, port: i.decoyPort, exec: `${i.root}/decoy/bin/tool` } })

export const manifestText = (entries: Array<{ name: string; sha256: string }>): string => entries.map((e) => `${e.sha256}  ${e.name}`).join('\n') + '\n'

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The real driver's command (R) on clouddev, from the checkout at the commit. No work dir: the driver picks a short one itself.
 * S0 is this same command with `--s0` (s0-record.ts): run against the fake Mac, and the real one refuses without its PASS.
 */
export const driverCommand = (i: StageInput): string =>
  `bun scripts/leader-switch-rehearsal.ts --remote --real-dial mac --real-plan ${i.sd}/mac-${i.run}/plan.json --real-token-file ${i.sd}/mac-${i.run}/token --real-gate ${gateFactsFile(i.evidence)} --real-evidence ${i.evidence} --only mac-shaped`

/** The Mac's evidence folder of the first gate, which is read before the run has an id. */
export const FIRST_GATE_DIR = '/private/tmp/wrb-none.since.ev'

/**
 * Every command the operator runs on the Mac, by step. What host_exec carries back is what a command prints, so none prints a file or a
 * program's own output: all of that goes to the Mac's evidence folder, and what is printed is a fixed word, an exit code, or the lines
 * of a program that prints whitelisted fields only (REPORTERS). tests/scripts/mac-sheet-output.test.ts reads each command here for that.
 */
export const REPORTERS = ['gate-facts.ts', 'step-report.ts', 'judge-evidence.ts'] as const
export function macCommands(i: StageInput, p: DialPlan, files: string[]): Record<string, string> {
  const R = i.root
  const ev = macEvidenceDir(i.run)
  const code = `${R}/code/scripts/leader-switch/real/mac`
  const env = Object.entries(agentEnvFor(R, true, true, i.home)).map(([k, v]) => `${k}=${shq(v)}`).join(' ')
  const master = ['/usr/bin/ssh', ...masterArgs(p).map((a) => (/[^A-Za-z0-9_@%+=:,./-]/.test(a) ? shq(a) : a))].join(' ')
  const ssh = `/usr/bin/ssh -S ${R}/run/c -o BatchMode=yes`
  const report = (name: (typeof REPORTERS)[number], args: string, err: string) => `bun ${shq(i.freezeRepo)}/scripts/leader-switch/real/mac/${name} ${args} 2>${err}`
  /** One step whose output stays in a file: its exit code is printed. */
  const quiet = (step: string, file: string, body: string) => `( ${body} ) >${ev}/${file} 2>&1 ; rc=$? ; echo "${step}: exit $rc" ; exit $rc`
  /** A background job that stays: everything it prints goes to a file from its first line on. */
  const job = (file: string, body: string) => `exec >${file} 2>&1 ; ${body}`
  /** An inline text of the checkout (`sh <text>`), its output in the evidence folder. */
  const text = (name: string, args: string, out: string) => `sh <scripts/leader-switch/real/mac/${name} text> ${args} >${ev}/${out}.txt 2>${ev}/${out}.err ; echo "${out}: exit $?"`
  const freeze = (body: string, out: string) => `mkdir -m 700 -p ${ev} 2>/dev/null ; ( cd ${shq(i.freezeRepo)} && ${body} ) >${ev}/${out} 2>&1 ; ${report('step-report.ts', `freeze ${ev}/${out} ${shq(`${i.home}/.local/state/open-walnut/deploy-queue/runner.log`)} --run ${i.run}`, `${ev}/step-report.err`)}`
  return {
    S1: report('gate-facts.ts', `${FIRST_GATE_DIR}/gate.txt --task ${i.task}`, `${FIRST_GATE_DIR}/gate-facts.err`),
    F1: freeze(`bash scripts/deploy-freeze.sh start 45 "leader-switch drill ${i.run}" && bash scripts/deploy-freeze.sh status`, 'freeze-start.txt'),
    S1r: report('gate-facts.ts', `${ev}/preflight.txt --task ${i.task} --run ${i.run}`, `${ev}/gate-facts.err`),
    S2: quiet('S2', 'make-root.txt', `umask 077 && [ ! -e ${R} ] && mkdir -p ${R}/run ${R}/code ${R}/bin ${R}/tmp ${R}/tls ${R}/machine ${R}/decoy ${R}/stage && cp ${ev}/preflight.txt ${R}/${MAC_GATE_IN_ROOT} && perl -e 'print time' > ${R}/run/started && echo ${i.run} > ${R}/run/id && : > ${R}/run/pids.jsonl && touch /private/tmp/wrb-${i.run}.since`),
    S3: job(`${ev}/ssh-master.txt`, `cd ${R}/run && exec ${master}`),
    'S3 ended': report('step-report.ts', `ssh ${ev}/ssh-master.txt`, `${ev}/step-report.err`),
    S4: quiet('S4', 'pull.txt', `cd ${R}/stage && for n in ${files.join(' ')}; do ${ssh} ${i.cd} "cat ${i.sd}/mac-${i.run}/$n" > $n || exit 1; done && shasum -a 256 -c manifest.txt && tar -xzf code.tgz -C ${R}/code && tar -xzf dist.tgz -C ${R}/code && tar -xzf nm.tgz -C ${R}/code && tar -xzf run.tgz -C ${R}/run && cp bun ${R}/bin/bun && chmod 755 ${R}/bin/bun && rm -f code.tgz dist.tgz nm.tgz run.tgz bun`),
    S4a: `( sh ${code}/check-bun.sh ${R} ) >${ev}/check-bun.txt 2>&1 ; rc=$? ; grep -qx 'check-bun: ready' ${ev}/check-bun.txt 2>/dev/null && echo "check-bun: ready" || echo "check-bun: not ready" ; exit $rc`,
    S4b: job(`${ev}/ps-broker.txt`, psBrokerCommand(R)),
    S5: `( sh ${code}/prepare.sh ${R} </dev/null ) >${R}/run/selftest.out 2>&1 ; rc=$? ; cp ${R}/run/selftest.out ${ev}/selftest.txt 2>/dev/null ; ${report('step-report.ts', `selftest ${ev}/selftest.txt`, `${ev}/step-report.err`)} || rc=1 ; exit $rc`,
    S6: job('/dev/null', 'exec /usr/bin/caffeinate -i -t 3000'),
    S7: `: >${R}/run/agent.out 2>/dev/null ; /usr/bin/sandbox-exec -f ${R}/run/rehearsal.sb /usr/bin/env -i ${env} ${R}/bin/bun scripts/leader-switch/machine-agent.ts --dial 127.0.0.1:${p.control} --token-file ${R}/run/token </dev/null >${R}/run/agent.out 2>&1 & a=$! ; ( until grep -qx 'agent: dialed' ${R}/run/agent.out ; do kill -0 $a || { grep -qx 'agent: dialed' ${R}/run/agent.out && break ; exit 0 ; } ; sleep 1 ; done ; echo "agent: dialed" >&3 ) 3>&1 >/dev/null 2>&1 & w=$! ; wait $a ; rc=$? ; wait $w ; echo "agent: ended $rc" ; exit $rc`,
    C0: text('run-pids.sh', `${R} /private/tmp/wrb-${i.run}.since.pids --spare=<pid of the ssh master job>`, 'run-pids'),
    'C0 copy': quiet('C0', 'copy.txt', `for f in procs-before.txt procs-during.txt procs-changed.txt dialogs.txt attempts.jsonl ${AGENT_ERRORS.split('/').pop()} agent.out; do if [ -e ${R}/run/$f ]; then cp ${R}/run/$f ${ev}/$f || exit 1; fi; done`),
    C1: `{ ${R}/bin/bun ${code}/cleanup.ts ${R} --spare=<pid of the ssh master job> ; c=$? ; echo "[exit $c]" ; test ! -e ${R} && echo root_gone ; } >${ev}/cleanup.txt 2>&1 ; echo "cleanup: exit $c" ; test ! -e ${R} && echo "root_gone" || echo "root_still_there"`,
    'C1 recorded': text('cleanup-recorded.sh', R, 'cleanup-recorded'),
    'C2 written': text('written-since.sh', `/private/tmp/wrb-${i.run}.since`, 'written-since'),
    'C2 denials': text('sandbox-denials.sh', `/private/tmp/wrb-${i.run}.since /private/tmp/wrb-${i.run}.since.pids ${R} ${i.decoyPort}`, 'sandbox-denials'),
    'C2 marker': quiet('C2', 'marker.txt', `rm -f /private/tmp/wrb-${i.run}.since /private/tmp/wrb-${i.run}.since.pids`),
    'C2 judge': report('judge-evidence.ts', `${ev} --known-written ${ev}/known-written.txt --task ${i.task} --run-ports <the list the driver printed: "--run-ports ...">`, `${ev}/judge.err`),
    F2: freeze('bash scripts/deploy-freeze.sh end ; bash scripts/deploy-freeze.sh status', 'freeze-end.txt'),
    Z: `rm -rf ${ev} ${FIRST_GATE_DIR} 2>/dev/null ; echo "evidence folders: exit $?"`,
  }
}

/** The operator's sheet: each step with its exact command, filled in. The operator pastes; nothing is composed by hand. */
export function renderSheet(i: StageInput, p: DialPlan, files: string[]): string {
  const R = i.root
  const ev = macEvidenceDir(i.run)
  const c = macCommands(i, p, files)
  return `# Operator sheet, run ${i.run}, commit ${i.commit}

Host for every step: \`__local__\` (the Mac). Never pass allow_prompts, never retry a refused call. After EACH call, run the answer
through \`bun scripts/leader-switch/real/mac/check-answer.ts\` (\`stop\` ends the run: C1 then report; \`needs-allow\` is the owner's one tap).
The only things the owner does: says go, taps Allow once, and renews the sign-in if S3 says it expired.

Every step's own output (the gate, the freeze, ssh, the self test, the cleanup, the files written, each error text) names the Mac's
processes, files or tasks: it is saved on the Mac in ${ev} (0700, made at F1), judged there, and never copied to clouddev. What
clouddev gets is the gate's facts (gate-facts.ts), fixed words and exit codes, the agent's whitelisted answers and error codes, and the
judge's verdict lines. Never print one of those files into an answer (no cat, no tail), also when a step fails: its exit code and the
word it printed are the report, and a person reads the file on the Mac.
S1  (its own step: read only but its one output file, one BatchMode ssh to ${i.cd} checks the way S3 goes; design/mac-step-commands.md section 12 lists what it touches; it can be approved alone, and S2 onward
    waits for the owner's go) the first gate, before this stage: gate.sh inline with ROOT=/private/tmp/wrb-none CD=${i.cd} OUT=${FIRST_GATE_DIR}/gate.txt
    (after mkdir -m 700 -p of its folder), which prints one line; then its facts (without --run: only the placeholder root passes):
    ${c.S1}
    and save that JSON as ${gateFactsFile(i.evidence)}
    then on clouddev: make the stage from those facts: bun scripts/leader-switch/real/mac/make-mac-stage.ts ${i.sd} --gate ${gateFactsFile(i.evidence)} --task ${i.task} --sqlite <vendor/sqlite/darwin built on a Mac by scripts/build-sqlite-dylib.mjs> ...
S0  right after the stage, on the clouddev host itself, never inside \`walnut-dev run\` (the fake Mac needs the host's user namespaces
    and its lsof), from the checkout at the commit; nothing on the Mac (foreground, about 5 minutes): the real driver's exact command with --s0,
    against the fake Mac (the same arguments; only the transport differs). It judges every argument, the socket paths of both sides and
    the plan's ports, and runs the fake Mac's whole run; its verdict goes to ${i.evidence}/s0.json, and R refuses to start without its PASS:
    ${driverCommand(i)} --s0
    Exit 0 and "all checks passed": go on to F1. Anything else stops here (nothing of the run is on the Mac): report to the lead.
F1  only after S1 says go, or its only wait is the check no-deploy-under-way (its facts name each check: that one alone has ok false
    and kind wait; any other failed wait, or a failed refuse, stops here), and the deploy freeze is live (the lead says so): hold the
    Mac's deploy queue for the run (inline; the freeze's own output and the runner's log line stay on the Mac, two fixed lines come back):
    ${c.F1}
    "freeze: held-for-this-run until ..." must come back; any other word stops here (nothing of the run is made yet).
    "runner: ..." is the deploy queue's last line, in one word. It goes on only when no deploy is under way:
      nothing-waits        no deploy waits
      held-by-run-freeze   a deploy waits in the queue, or a built one waits before it stops production, under this run's freeze
    freeze-ended (an earlier freeze's end: a deploy went on then), deploying or other (a deploy under way): keep the freeze, run F1
    again each minute (start overwrites the freeze: 45 minutes from then) until it is one of the two. Wait 30 minutes at most: when it
    is still neither by then, run F2, do not run this time, and report to the lead (a new time is set with the owner).
    missing or empty (no runner line), or a step-report error: stop, run F2, report to the lead.
    Save the two lines as ${i.evidence}/freeze-start.txt
S1r with the freeze live and the runner one of the two words, at least a minute after S0 ended (the two clocks), and right before R (nothing else in between: a restart of Walnut.app
    between S1r and R ends the run at its first check; R refuses a gate read before S0's end, or less than a minute after it): read S1 again (always: a deploy under way at the first S1 is a wait there,
    and production's "before" may have changed since). Two calls: gate.sh inline with ROOT=${R} CD=${i.cd} OUT=${ev}/preflight.txt,
    which prints only "gate: written to ${ev}/preflight.txt"; then its facts:
    ${c.S1r}
    and save that JSON (the verdict, each check by name, the numbers the run needs; nothing else of the Mac) as ${gateFactsFile(i.evidence)}.
    ${ev}/preflight.txt is the "before" the run is judged against: the agent reads it in the root (S2 copies it there), and refuses one
    whose sha256 is not the facts' gateSha256. Go on only if it says go. A deploy process that only waits in the queue under this run's freeze (held-by-run-freeze
    above) is a note there, not a wait. A wait (a deploy of the Mac's production under way, a busy machine) is the same wait: keep the
    freeze, read S1 again each minute, and the same 30 minutes from the first F1 start apply (not 30 more); when it is still not go by then,
    or says refuse, run F2, do not run this time, and report to the lead.
R   the driver (clouddev, background, 2 hours; it listens on ${agentSocket(p)} and waits for the dial) is started right after S1r says go, BEFORE S2,
    and S2 waits for its line "DIAL  dial: listening on ${agentSocket(p)}, waiting for the agent" (R refuses at once without S0's PASS
    for this exact command, with a gate (gate-facts.json) read before S0 ended or more than 3 minutes before it starts, or with a work dir too deep for a socket; then nothing is done on
    the Mac and the lead is told):
    ${driverCommand(i)}
S2  make the root (inline; run/started is the start second the cleanup compares process starts with):
    ${c.S2}
    (${R}/${MAC_GATE_IN_ROOT}: the GO gate of S1r, the agent's "before" of the production and dialog watch: mac-watch.ts)
S3  the ssh master, as its own background job (wait_for file ${R}/run/c), cwd ${R}/run; what ssh says goes to ${ev}/ssh-master.txt:
    ${c.S3}
    The job ended, or no socket: stop here (C1, then report) with why in one word (signed-out: the owner renews the sign-in; name-not-resolved,
    refused, timed-out, silent, other):
    ${c['S3 ended']}
S4  pull and verify (background job or foreground under 10 minutes; "S4: exit 0" goes on, any other stops here):
    ${c.S4}
S4a check the root's bun before its first start (foreground, short): its signature (our own bun only is re-signed ad hoc, and only when
    invalid) and its version:
    ${c.S4a}
    Anything but "check-bun: ready" stops here (C1, then report).
S4b the ps broker, as its own background job OUTSIDE the sandbox (wait_for file ${psSocketOf(R)}), cwd ${R}/run: the root's ps
    (S5 writes it as ${R}/psbin/ps) asks it, and it runs the real /bin/ps with that argv once it passed its check (mac-ps-broker.ts);
    no system program is copied, and it runs with the root's home and temp folder, never the account's. It writes nothing but its socket and its pid file (${psBrokerPidFile(R)}, which C0 reads) and ends when the root is gone (C1) or when its job is stopped:
    ${c.S4b}
    The job ended, or no socket: stop here (C1, then report; nothing of the run has started).
S5  prepare (a staged file; it and its sandboxed children write to a file of the root and read /dev/null, never this job's own log,
    which the sandbox denies); its output is copied to ${ev}/selftest.txt, where the Mac's judge reads it, and one line per check of
    the self test comes back by its fixed name (PASS, FAIL or MISSING). Exit 0 goes on, any other stops here (C1, then report):
    ${c.S5}
S6  background job: ${c.S6}
S7  the agent, background job, wait_for output "agent: dialed", cwd ${R}/code. Its stdout and stderr are a file of the root and its stdin
    /dev/null (the sandbox denies this job's own log). The job prints two lines of its own and nothing of that file: "agent: dialed" once
    the agent said so, and "agent: ended <exit code>", its own exit code too:
    ${c.S7}

C0  first, while the root is still there (also after a VOID or an ABORT): the run's pids, for C2's sandbox count (inline, short):
    ${c.C0}
    (the master, and the ps broker by its pid file, are left out: neither is sandboxed; the same pid C1 spares)
    then (inline) the agent's full lines out of the root (its watch's, its error texts, its own output), for the Mac's judge:
    ${c['C0 copy']}
C1  host_exec_stop the agent job; then (inline, short; "cleanup: exit 0" and "root_gone" is a clean end):
    ${c.C1}
    if ${R}/code is gone: ${c['C1 recorded']}
    (then remove the root by hand once a gate read there shows no process of the run)
    host_exec_stop the ps broker job, the master job and the caffeinate job
C2  after, every output into ${ev} on the Mac (none comes back): gate.sh again, inline, with ROOT=${R} CD=${i.cd} OUT=${ev}/post.txt;
    ${c['C2 written']}
    ${c['C2 denials']}
    (the denials of the run since S2, and S5's own as the check that the log is read; it must run before the next line removes the marker)
    ${c['C2 marker']}
    the operator's quiet window lines (below) into ${ev}/operator-steps.txt (printf, inline); known-written.txt (the globs of the files this Mac's other programs
    write, which the operator keeps outside any repo) and the deploy shape copied to ${ev} (host_copy to the Mac)
    then the judge, on the Mac (--run-ports is required: the driver printed "unreadable"? stop and tell the lead, never write none for it):
    ${c['C2 judge']}
    (PASS exit 0, FAIL 1, VOID 4). It prints one line per check, its status and stable id, and RESULT; the whole report is ${ev}/judge.txt on the Mac.
    Save those lines on clouddev as ${i.evidence}/judge-verdict.txt
F2  after C2 (and after any VOID or ABORT): end the hold (inline); "freeze: not-frozen" must come back; save the two lines as ${i.evidence}/freeze-end.txt:
    ${c.F2}
Z   last, only once ${i.evidence}/judge-verdict.txt holds the judge's lines, the lead has the verdict, and nobody still reads the Mac's
    files (after a FAIL, a person reads ${ev}/judge.txt on the Mac first): remove this run's own two evidence folders, by these exact names:
    ${c.Z}
Operator steps: the quiet window's own commands (\`walnut-cloud quiet on|off\`, run outside this sheet) end with
    \`; echo "operator-step quiet-on|quiet-off $(date +%s)"\`; those lines, one a line, in order, go to ${ev}/operator-steps.txt before
    C2's judge: a file of the quiet window (~/.config/walnut/hold, ~/.cache/walnut-cloud/quiet/window and window.deploy) is the operator's
    only when written from quiet-on to quiet-off (or to the post gate with no quiet-off line), ${OPERATOR_STEP_WINDOW_S} s either side
    (mac-written.ts); else it is of unknown source.
After a VOID (a deploy of the Mac's production during the run) or an ABORT: C0, C1, C2 and F2 first, then stop and report to the lead (Z once the lead has the verdict). The run is made
    once, so that it has one verdict: no rerun, no ledger, no waiting for the production to settle and starting again.
`
}
