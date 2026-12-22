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

/** The operator's sheet: each step with its exact command, filled in. The operator pastes; nothing is composed by hand. */
export function renderSheet(i: StageInput, p: DialPlan, files: string[]): string {
  const stg = `${i.sd}/mac-${i.run}`
  const R = i.root
  const env = Object.entries(agentEnvFor(R, true)).map(([k, v]) => `${k}=${shq(v)}`).join(' ')
  const master = ['/usr/bin/ssh', ...masterArgs(p).map((a) => (/[^A-Za-z0-9_@%+=:,./-]/.test(a) ? shq(a) : a))].join(' ')
  const ssh = `/usr/bin/ssh -S ${R}/run/c -o BatchMode=yes`
  const ev = macEvidenceDir(i.run)
  const checkout = shq(i.freezeRepo)
  const gate = (out: string) => `gate (two calls: first inline text = scripts/leader-switch/real/mac/gate.sh with ROOT=${R} CD=${i.cd} OUT=${out}, which prints only
    "gate: written to ${out}"; then: bun ${checkout}/scripts/leader-switch/real/mac/gate-facts.ts ${out} --task ${i.task} --run ${i.run}
    and save that JSON (the verdict, each check by name, the numbers the run needs; nothing else of the Mac) as ${gateFactsFile(i.evidence)})`
  return `# Operator sheet, run ${i.run}, commit ${i.commit}

Host for every step: \`__local__\` (the Mac). Never pass allow_prompts, never retry a refused call. After EACH call, run the answer
through \`bun scripts/leader-switch/real/mac/check-answer.ts\` (\`stop\` ends the run: C1 then report; \`needs-allow\` is Evan's one tap).
The only things Evan does: says go, taps Allow once, and renews his own sign-in if S3 says it expired.

The gate's output and every C step's output name the Mac's processes and files: they are saved on the Mac in ${ev} (0700, made at S1r),
judged there, and never copied to clouddev. What clouddev gets is the gate's facts (gate-facts.ts), the agent's whitelisted answers and
the judge's verdict lines.
S1  (its own step: read only but its one output file, one BatchMode ssh to ${i.cd} checks the way S3 goes; design/mac-step-commands.md section 12 lists what it touches; it can be approved alone, and S2 onward
    waits for the VP's go) the first gate, before this stage (ROOT=/private/tmp/wrb-none, OUT=/private/tmp/wrb-none.since.ev/gate.txt after mkdir -m 700 -p of its folder;
    gate-facts.ts without --run), saved as ${gateFactsFile(i.evidence)}
    then on clouddev: make the stage from those facts: bun scripts/leader-switch/real/mac/make-mac-stage.ts ${i.sd} --gate ${gateFactsFile(i.evidence)} --task ${i.task} --sqlite <vendor/sqlite/darwin built on a Mac by scripts/build-sqlite-dylib.mjs> ...
S0  right after the stage, on the clouddev host itself, never inside \`walnut-dev run\` (the fake Mac needs the host's user namespaces
    and its lsof), from the checkout at the commit; nothing on the Mac (foreground, about 5 minutes): the real driver's exact command with --s0,
    against the fake Mac (the same arguments; only the transport differs). It judges every argument, the socket paths of both sides and
    the plan's ports, and runs the fake Mac's whole run; its verdict goes to ${i.evidence}/s0.json, and R refuses to start without its PASS:
    ${driverCommand(i)} --s0
    Exit 0 and "all checks passed": go on to F1. Anything else stops here (nothing of the run is on the Mac): report to the lead.
F1  only after S1 says go, or its only wait reasons are deploy processes (every wait line starts "a deploy of the Mac's production
    is under way: pid"; any other wait or a refuse stops here), and the deploy freeze is live (the lead says so): hold the Mac's
    deploy queue for the run (inline):
    cd ${shq(i.freezeRepo)} && bash scripts/deploy-freeze.sh start 45 "leader-switch drill ${i.run}" && bash scripts/deploy-freeze.sh status && { tail -1 ${shq(`${i.home}/.local/state/open-walnut/deploy-queue/runner.log`)} 2>/dev/null || echo "runner.log missing"; }
    The status must say "frozen until ... (leader-switch drill ${i.run})"; anything else stops here (nothing of the run is made yet).
    The runner's last line (deploy-queue.sh's own dq_log lines) goes on only when no deploy is under way, that is when it is one of:
      "runner <pid> done: nothing waits"
      "deploys are frozen (leader-switch drill ${i.run}): the deploy waits until ..."   (a deploy waits in the queue)
      "the deploy's build is ready; it waits for a freeze (leader-switch drill ${i.run}) to end at ..."   (a built deploy waits before it stops production)
    "the freeze ended: ..." (an earlier freeze's end: a deploy went on then) or any other line (a deploy under way): keep the freeze,
    read the line again each minute until it is one of the three, then start the freeze again (start overwrites it: 45 minutes from
    then). Wait 30 minutes at most: when the line is still none of the three by then, run F2, do not run this time, and report to
    the lead (a new time is made with Evan).
    No line ("runner.log missing", or nothing printed: the file is empty): stop, run F2, report to the lead.
    Save the answer as ${i.evidence}/freeze-start.txt
S1r with the freeze live and the runner's line one of the three, at least a minute after S0 ended (the two clocks), and right before R (nothing else in between: Walnut.app
    restarted between S1r and R in run c7a0ba, and the run ended at its first check; R refuses a gate read before S0's end, or less than a minute after it): read S1 again (always: a deploy under way at the first S1 is a wait there,
    and production's "before" may have changed since): mkdir -m 700 -p ${ev}, then the ${gate(`${ev}/preflight.txt`)}.
    ${ev}/preflight.txt is the "before" the run is judged against: the agent reads it in the root (S2 copies it there), and refuses one
    whose sha256 is not the facts' gateSha256. Go on only if it says go. A deploy process that only waits in the queue under this run's freeze (the gate's runner
    line is one of the two freeze lines above) is a note there, not a wait. A wait (a deploy of the Mac's production under way, a busy machine) is the same wait: keep the
    freeze, read S1 again each minute, and the same 30 minutes from the first F1 start apply (not 30 more); when it is still not go by then,
    or says refuse, run F2, do not run this time, and report to the lead.
R   the driver (clouddev, background, 2 hours; it listens on ${agentSocket(p)} and waits for the dial) is started right after S1r says go, BEFORE S2,
    and S2 waits for its line "DIAL  dial: listening on ${agentSocket(p)}, waiting for the agent" (R refuses at once without S0's PASS
    for this exact command, with a gate (preflight.txt) read before S0 ended or more than 3 minutes before it starts, or with a work dir too deep for a socket; then nothing is done on
    the Mac and the lead is told):
    ${driverCommand(i)}
S2  make the root (inline; run/started is the start second the cleanup compares process starts with):
    umask 077 && [ ! -e ${R} ] && mkdir -p ${R}/run ${R}/code ${R}/bin ${R}/tmp ${R}/tls ${R}/machine ${R}/decoy ${R}/stage && cp ${ev}/preflight.txt ${R}/${MAC_GATE_IN_ROOT} && perl -e 'print time' > ${R}/run/started && echo ${i.run} > ${R}/run/id && : > ${R}/run/pids.jsonl && touch /private/tmp/wrb-${i.run}.since
    (${R}/${MAC_GATE_IN_ROOT}: the GO gate of S1r, the agent's "before" of the production and dialog watch: mac-watch.ts)
S3  the ssh master, as its own background job (wait_for file ${R}/run/c), cwd ${R}/run:
    cd ${R}/run && exec ${master}
S4  pull and verify (background job or foreground under 10 minutes):
    cd ${R}/stage && for n in ${files.join(' ')}; do ${ssh} ${i.cd} "cat ${stg}/$n" > $n || exit 1; done && shasum -a 256 -c manifest.txt && tar -xzf code.tgz -C ${R}/code && tar -xzf dist.tgz -C ${R}/code && tar -xzf nm.tgz -C ${R}/code && tar -xzf run.tgz -C ${R}/run && cp bun ${R}/bin/bun && chmod 755 ${R}/bin/bun && rm -f code.tgz dist.tgz nm.tgz run.tgz bun
S4a check the root's bun before its first start (foreground, short): its signature (our own bun only is re-signed ad hoc, and only when
    invalid) and its version: sh ${R}/code/scripts/leader-switch/real/mac/check-bun.sh ${R}
    Anything but its last line "check-bun: ready" stops here (C1, then report).
S4b the ps broker, as its own background job OUTSIDE the sandbox (wait_for file ${psSocketOf(R)}), cwd ${R}/run: the root's ps
    (S5 writes it as ${R}/psbin/ps) asks it, and it runs the real /bin/ps with that argv once it passed its check (mac-ps-broker.ts);
    no system program is copied, and it runs with the root's home and temp folder, never the account's. It writes nothing but its socket and its pid file (${psBrokerPidFile(R)}, which C0 reads) and ends when the root is gone (C1) or when its job is stopped:
    ${psBrokerCommand(R)}
    The job ended, or no socket: stop here (C1, then report; nothing of the run has started).
S5  prepare (a staged file; it and its sandboxed children write to a file of the root and read /dev/null, never this job's own log,
    which the sandbox denies): sh ${R}/code/scripts/leader-switch/real/mac/prepare.sh ${R} </dev/null >${R}/run/selftest.out 2>&1 ; rc=$? ; cat ${R}/run/selftest.out ; exit $rc
    then (inline): cp ${R}/run/selftest.out ${ev}/selftest.txt   (the Mac's judge reads it there)
S6  background job: /usr/bin/caffeinate -i -t 3000
S7  the agent, background job, wait_for output "agent: dialed", cwd ${R}/code. Its stdout and stderr are a file of the root and its stdin
    /dev/null (the sandbox denies this job's own log); the job shows the file with tail and ends with the agent's exit code:
    : > ${R}/run/agent.out ; /usr/bin/sandbox-exec -f ${R}/run/rehearsal.sb /usr/bin/env -i ${env} ${R}/bin/bun scripts/leader-switch/machine-agent.ts --dial 127.0.0.1:${p.control} --token-file ${R}/run/token </dev/null >${R}/run/agent.out 2>&1 & a=$! ; /usr/bin/tail -n +1 -f ${R}/run/agent.out & t=$! ; wait $a ; rc=$? ; sleep 1 ; kill $t ; exit $rc

C0  first, while the root is still there (also after a VOID or an ABORT): the run's pids, for C2's sandbox count (inline, short):
    sh <scripts/leader-switch/real/mac/run-pids.sh text> ${R} /private/tmp/wrb-${i.run}.since.pids --spare=<pid of the ssh master job> > ${ev}/run-pids.txt ; tail -1 ${ev}/run-pids.txt
    (the master, and the ps broker by its pid file, are left out: neither is sandboxed; the same pid C1 spares)
    then (inline) the agent's full lines out of the root, for the Mac's judge: for f in procs-before.txt procs-during.txt procs-changed.txt dialogs.txt; do [ -e ${R}/run/$f ] && cp ${R}/run/$f ${ev}/$f; done; ls ${ev}
C1  host_exec_stop the agent job; then (inline, short):
    { ${R}/bin/bun ${R}/code/scripts/leader-switch/real/mac/cleanup.ts ${R} --spare=<pid of the ssh master job> ; echo "[exit $?]" ; test ! -e ${R} && echo root_gone ; } > ${ev}/cleanup.txt 2>&1 ; tail -2 ${ev}/cleanup.txt
    if ${R}/code is gone: sh <scripts/leader-switch/real/mac/cleanup-recorded.sh text> ${R}   (then remove the root by hand once ps shows none of the run)
    host_exec_stop the ps broker job, the master job and the caffeinate job
C2  after, every output into ${ev} on the Mac (none comes back): gate.sh again, inline, with ROOT=${R} CD=${i.cd} OUT=${ev}/post.txt;
    sh <scripts/leader-switch/real/mac/written-since.sh text> /private/tmp/wrb-${i.run}.since > ${ev}/written-since.txt ; echo "[exit $?]"
    sh <scripts/leader-switch/real/mac/sandbox-denials.sh text> /private/tmp/wrb-${i.run}.since /private/tmp/wrb-${i.run}.since.pids ${R} ${i.decoyPort} > ${ev}/sandbox-denials.txt ; echo "[exit $?]"   (the denials of the run since S2, and S5's own as the check that the log is read; it must run before the next line removes the marker)
    rm -f /private/tmp/wrb-${i.run}.since /private/tmp/wrb-${i.run}.since.pids
    the operator's quiet window lines (below) into ${ev}/operator-steps.txt (printf, inline); known-written.txt (the globs of the files this Mac's other programs
    write, which the operator keeps outside any repo) and the deploy shape copied to ${ev} (host_copy to the Mac)
    then the judge, on the Mac: bun ${checkout}/scripts/leader-switch/real/mac/judge-evidence.ts ${ev} --known-written ${ev}/known-written.txt --task ${i.task} --run-ports <the list the driver printed: "--run-ports ...">
    (PASS exit 0, FAIL 1, VOID 4). It prints one line per check, its status and stable id, and RESULT; the whole report is ${ev}/judge.txt on the Mac.
    Save those lines on clouddev as ${i.evidence}/judge-verdict.txt
F2  last, after C2 (and after any VOID or ABORT): end the hold (inline), save as ${i.evidence}/freeze-end.txt:
    cd ${shq(i.freezeRepo)} && bash scripts/deploy-freeze.sh end ; bash scripts/deploy-freeze.sh status
Operator steps: the quiet window's own commands (\`walnut-cloud quiet on|off\`, run outside this sheet) end with
    \`; echo "operator-step quiet-on|quiet-off $(date +%s)"\`; those lines, one a line, in order, go to ${ev}/operator-steps.txt before
    C2's judge: a file of the quiet window (~/.config/walnut/hold, ~/.cache/walnut-cloud/quiet/window and window.deploy) is the operator's
    only when written from quiet-on to quiet-off (or to the post gate with no quiet-off line), ${OPERATOR_STEP_WINDOW_S} s either side
    (mac-written.ts); else it is of unknown source.
After a VOID (a deploy of the Mac's production during the run) or an ABORT: C0, C1, C2 and F2 first, then stop and report to the lead. The run is made
    once (Evan's word): no rerun, no ledger, no waiting for the production to settle and starting again.
`
}
