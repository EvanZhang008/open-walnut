/**
 * The rules of the user-data export guard, shared by its two twins: the Bash and Monitor hook every
 * session runs (user-data-export-guard-hook.ts, awk) and the judge host_exec runs on the server before
 * it asks any host (src/core/hosts/host-exec.ts). One case table runs through both
 * (tests/providers/user-data-export-guard-cases.ts). The walnut CLI on a host holds a third brake of
 * its own for the same class: it answers no `tools call` into a file there (wn-cli.ts).
 *
 * Two kinds of command are refused:
 * 1. On any machine (copy): a simple command that sends a Walnut data home, a copy of one or a
 *    conversation store to another machine: scp, rsync, rclone, gsutil or aws s3 whose source names
 *    one and whose operands include a remote (`host:`, `s3://`); sftp, croc or wormhole naming one;
 *    curl uploading one; a pipe from a command naming one into ssh; ssh fed one on its stdin; ssh
 *    reading one on the far side (cat, tar, cp...) whose output is saved or unpacked here.
 * 2. On a machine that does not hold the user's Walnut data (export): a simple command that runs the
 *    walnut CLI (in command position: not `cd ~/x/walnut`; not its local help: guide, tools list,
 *    --help, --version), or curl, wget or xh to Walnut's API, and writes its stdout to a file (a `>`,
 *    `>>`, `&>` or `>&` redirect not to /dev, tee, sponge, split, script, dd of=, cp /dev/stdin, curl
 *    -o, wget's file). A stderr redirect (`2>`) is no write of the answer.
 *
 * Why (2026-12-19): a sweep of a dev host found 1,487 files exported from Walnut's API in 69 task
 * folders there: task histories, a lead's sessions, notes, Threads, the inbox, every task of the
 * user, each saved with `walnut tools call ... > file.json`. host_copy's gate (user-data-copy.ts)
 * never saw them: they were written there, not copied.
 *
 * How a command is read (skeleton): quoted text keeps its words but loses its operators (a `>` in a
 * JSON argument is no redirect), a command substitution inside double quotes or an unquoted heredoc
 * stays code, comments and heredoc bodies go. The text is cut into simple commands at `;`, `&&`,
 * `||`, `&` and newlines (a pipe stays inside one). A line that runs a shell's `-c` or eval is read a
 * second time with its quote marks dropped, so `bash -c "walnut ... > f"` is seen. Not read: a script
 * file, a variable set in one command and written in the next, a pipe into an interpreter that
 * writes (python, awk, sed).
 */

/** Set to 0 on the server: new sessions get no hook and host_exec judges nothing. */
export const EXPORT_GUARD_ENV = 'WALNUT_USER_DATA_EXPORT_GUARD'

/** Taken out of a simple command before HOME_RE: the checkouts of the code, which hold no data. */
export const NOT_HOME_RE = '\\.open-walnut-worktrees'
/** A Walnut data home, a copy of one, or a conversation store. */
export const HOME_RE = '\\.open-walnut|open-walnut-(eph|snapshot)|OPEN_WALNUT_HOME|(^|[^A-Za-z0-9_-])data[-_]?copy([^A-Za-z0-9_-]|$)|\\.claude/projects|\\.codex/sessions'
/** A `host:` or `user@host:` operand, or an object store's URL. */
export const REMOTE_OPERAND_RE = '^([A-Za-z0-9][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*:|^(s3|gs)://'
/** Options of the copy tools that take the next word as their value. */
export const VALUE_OPTIONS = ['-e', '-i', '-P', '-o', '-F', '-l', '-c', '-J', '-S', '-T', '--exclude', '--include', '--filter', '-f', '--rsh', '--files-from', '--exclude-from', '--include-from', '--port', '--rsync-path', '--profile', '--region', '--endpoint-url', '--password-file', '--log-file', '--temp-dir', '--config']
/** What ssh may run on the far side that carries a file's bytes back. */
export const REMOTE_READ_RE = '(^|[ \t])(cat|tar|cp|rsync|scp|sqlite3|zcat|gzip|base64|dd|head|tail|jq|xxd|od|strings)([ \t]|$)'
/** What a pipe hands the bytes to that unpacks or saves them. */
export const UNPACK_RE = '^(tar|cpio|dd|tee|gunzip|gzip|unzip|zcat|base64|xz|zstd|sponge|split|cp|install)$'
/** Programs that send what they are fed to another machine. */
export const NET_SENDERS = ['ssh', 'nc', 'ncat', 'netcat', 'socat']

/** The walnut CLI at the start of a simple command, a pipe part or a substitution, after wrappers and assignments. */
export const WALNUT_CALL_RE = '(^|[|(`])[ \t]*((then|do|else|sudo|env|command|nohup|exec|xargs|time|!)[ \t]+)*([A-Za-z_][A-Za-z0-9_]*=[^ \t]*[ \t]+)*([^ \t\n;&|()<>]*/)?walnut([ \t\n;&|)`]|$)'
/** The same, read in a shell's `-c` text or eval's words with their quotes dropped. */
export const WALNUT_FLAT_RE = '((^|[|(`])[ \t]*((then|do|else|sudo|env|command|nohup|exec|xargs|time|!|eval)[ \t]+)*|[ \t]-[A-Za-z]*c[ \t]+)([A-Za-z_][A-Za-z0-9_]*=[^ \t]*[ \t]+)*([^ \t\n;&|()<>]*/)?walnut([ \t\n;&|)`]|$)'
/** The walnut CLI's own help, which holds none of the user's data: taken out before WALNUT_CALL_RE. */
export const WALNUT_LOCAL_RE = 'walnut[ \t]+(guide|help|--help|-h|--version|-V|tools[ \t]+(list|help|--help|-h))([ \t]|$)'
/** An answer of walnut kept in a variable (`x=$(walnut ...)`): a later write of the same line counts as its export. */
export const WALNUT_ASSIGN_RE = '(^|[ \t])[A-Za-z_][A-Za-z0-9_]*=[ \t]*[$][(][ \t]*([^ \t\n;&|()<>]*/)?walnut([ \t]|$)'
/**
 * The variable that holds Walnut's API address, written so the rule text never spells it out: the hook rides
 * every session's launch arguments, and a session on a remote host names no API address there
 * (tests/providers/host-start-core.test.ts).
 */
const API_URL_VAR_RE = 'OPEN_WALNUT_API_UR[L]'
/** ssh's far side running walnut, or reaching Walnut's API there. */
export const FAR_CALL_RE = '(^|[ \t])([^ \t]*/)?walnut[ \t]|' + API_URL_VAR_RE + '|(127[.]0[.]0[.]1|localhost):[0-9]+/api/|:3456([^0-9]|$)'
/** A shell given text to run, or eval. */
export const SHELL_C_RE = '(^|[ \t;&|(])((ba|z|da|k|mk)?sh|eval)([ \t]|$)'
/** A web client at the start of a simple command or a pipe part. */
export const WEB_CLIENT_RE = '(^|[|(`])[ \t]*((sudo|env|command|nohup|exec|time)[ \t]+)*([^ \t\n;&|()<>]*/)?(curl|wget|xh|http|https)([ \t]|$)'
/** Walnut's API, anywhere in the text. */
export const WALNUT_API_RE = API_URL_VAR_RE + '|(127[.]0[.]0[.]1|localhost|\\[::1\\]):[0-9]+/api/|:3456([^0-9]|$)'
/** curl writing its answer to a file (a value after a space, `=` or attached). */
export const CURL_OUT_RE = '[ \t](-[A-Za-z]*[oO]|--output|--remote-name|--remote-name-all)([ \t=]|$)|[ \t]-[A-Za-z]*o[^ \t-]'
/** wget writing to stdout or nowhere: anything else is a file. */
export const WGET_STDOUT_RE = '[ \t]-[A-Za-z]*O[ \t]*(-|/dev/)|--output-document[ \t=]*(-|/dev/)|--spider'
/** A pipe into a program that writes what it reads to a file. */
export const WRITER_PIPE_RE = '[|][ \t]*(sponge|split|script)([ \t]|$)|[|][ \t]*dd[ \t][^|]*of=|[|][ \t]*(cp|install|mv)[ \t]+/dev/stdin'

export const COPY_ADVICE = 'it would send the user\'s Walnut data (a Walnut home, a copy of one or their conversations) to or from another machine. '
  + 'Their data stays on the machine Walnut runs on: run the walk or test there, on a copy that stays there, and bring back only results that show none of it; '
  + 'a test on another machine makes its data up there.'
export const EXPORT_ADVICE = 'it would save an answer of Walnut (the user\'s tasks, sessions, notes, Threads or settings) to a file on this machine, which does not hold their data. '
  + 'Read the answer where it lands (pipe it to jq or head) and never into a file; a test here makes its data up. '
  + 'If the file holds nothing of theirs, write it in a command of its own.'

const OPS = ';&|<>()\n`$'
/** A quoted character: itself, or a space for a shell operator (it is no operator inside quotes). */
const lit = (c: string) => (OPS.includes(c) ? ' ' : c)

/** The index of the `)` that closes a `$(` whose text starts at `i`, quotes inside skipped; -1 when none. */
export function closeParen(s: string, i: number): number {
  let depth = 1
  for (let k = i; k < s.length; k++) {
    const c = s[k]
    if (c === '\\') { k++; continue }
    if (c === "'") { const e = s.indexOf("'", k + 1); if (e < 0) return -1; k = e; continue }
    if (c === '"') { k++; while (k < s.length && s[k] !== '"') { if (s[k] === '\\') k++; k++ } continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return k
  }
  return -1
}

/** Every `$(...)` and backtick substitution of a text, each as code. */
function substitutions(t: string): string {
  let out = ''
  for (let k = 0; k < t.length; k++) {
    if (t[k] === '\\') { k++; continue }
    if (t[k] === '$' && t[k + 1] === '(') {
      const e = closeParen(t, k + 2); const end = e < 0 ? t.length : e
      out += ' $(' + skeleton(t.slice(k + 2, end)) + ') '; k = end; continue
    }
    if (t[k] === '`') {
      const e = t.indexOf('`', k + 1); const end = e < 0 ? t.length : e
      out += ' $(' + skeleton(t.slice(k + 1, end)) + ') '; k = end
    }
  }
  return out
}

/** The command as the shell reads its code (see the header). */
export function skeleton(cmd: string): string {
  let out = ''
  let hd = ''
  let hdq = false
  let prev = ' '
  const n = cmd.length
  for (let i = 0; i < n; i++) {
    const c = cmd[i]!
    if (c === '\\' && i + 1 < n) { const d = cmd[++i]!; out += OPS.includes(d) || '\\"\'#'.includes(d) ? 'x' : d; prev = 'x'; continue }
    if (c === "'") {
      let j = i + 1
      for (; j < n && cmd[j] !== "'"; j++) out += lit(cmd[j]!)
      i = j; prev = 'Q'; continue
    }
    if (c === '"') {
      let j = i + 1
      for (; j < n && cmd[j] !== '"'; j++) {
        const d = cmd[j]!
        if (d === '\\' && j + 1 < n) { j++; out += lit(cmd[j]!); continue }
        if ((d === '$' && cmd[j + 1] === '(') || d === '`') {
          const start = d === '`' ? j + 1 : j + 2
          const e = d === '`' ? cmd.indexOf('`', start) : closeParen(cmd, start)
          const end = e < 0 ? n : e
          out += ' $(' + skeleton(cmd.slice(start, end)) + ') '
          j = end; continue
        }
        out += lit(d)
      }
      i = j; prev = 'Q'; continue
    }
    if (c === '#' && ' \t\n;&|('.includes(prev)) {
      while (i + 1 < n && cmd[i + 1] !== '\n') i++
      prev = ' '; continue
    }
    if (cmd.startsWith('<<<', i)) { out += '<<<'; i += 2; prev = '<'; continue }
    if (cmd.startsWith('<<', i)) {
      i += 2
      if (cmd[i] === '-') i++
      while (cmd[i] === ' ' || cmd[i] === '\t') i++
      hd = ''; hdq = false
      while (i < n && !' \t\n;&|<>()'.includes(cmd[i]!)) { const d = cmd[i]!; if (d === "'" || d === '"' || d === '\\') hdq = true; else hd += d; i++ }
      i--; out += '<<H'; prev = 'H'; continue
    }
    if (c === '\n' && hd !== '') {
      // The body runs to the line that is the delimiter, leading tabs dropped; unquoted, its substitutions are code.
      let j = i + 1
      for (;;) {
        const nl = cmd.indexOf('\n', j)
        const line = nl < 0 ? cmd.slice(j) : cmd.slice(j, nl)
        if (line.replace(/^[ \t]+/, '') === hd || nl < 0) { i = nl < 0 ? n : nl; break }
        if (!hdq) out += substitutions(line)
        j = nl + 1
      }
      hd = ''; out += '\n'; prev = ' '; continue
    }
    out += c; prev = c
  }
  return out
}

/** The simple commands of a skeleton: cut at `;`, `&&`, `||`, a lone `&` and newlines; a pipe stays inside one. */
export function simpleCommands(s: string): string[] {
  const out: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (c === ';' || c === '\n') { out.push(cur); cur = ''; continue }
    if ((c === '&' || c === '|') && s[i + 1] === c) { out.push(cur); cur = ''; i++; continue }
    if (c === '&' && s[i - 1] !== '>' && s[i + 1] !== '>') { out.push(cur); cur = ''; continue }
    cur += c
  }
  out.push(cur)
  return out.filter((x) => x.trim() !== '')
}

/** A redirect target that is no file: a device (/dev/shm holds real files). */
const notFile = (w: string) => w.startsWith('/dev/') && !w.startsWith('/dev/shm/')

/** The first word at `s[i..]` after spaces, up to a space or a shell operator, and the index after it. */
function wordAt(s: string, i: number): [string, number] {
  while (s[i] === ' ' || s[i] === '\t') i++
  let w = ''
  while (i < s.length && !' \t\n;&|<>()'.includes(s[i]!)) w += s[i++]
  return [w, i]
}

/** Whether a simple command writes its stdout to a file. */
export function writesFile(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '>' || s[i - 1] === '>') continue
    // A descriptor other than 1 before it (2>, 3>): not the answer.
    if (/[02-9]/.test(s[i - 1] ?? '') && !/[A-Za-z0-9_]/.test(s[i - 2] ?? ' ')) continue
    let j = i + 1
    if (s[j] === '>' || s[j] === '|') j++
    if (s[j] === '(') return true
    if (s[j] === '&') {
      const [t] = wordAt(s, j + 1)
      if (t === '' || /^[0-9-]+$/.test(t)) continue
      if (!notFile(t)) return true
      continue
    }
    const [w] = wordAt(s, j)
    if (w !== '' && !notFile(w)) return true
  }
  if (new RegExp(WRITER_PIPE_RE).test(s)) return true
  const tee = /(^|[^A-Za-z0-9_.-])tee([ \t]|$)/g
  for (let m = tee.exec(s); m; m = tee.exec(s)) {
    let i = m.index + m[0].length
    for (;;) {
      const [w, next] = wordAt(s, i)
      if (w === '') break
      if (!w.startsWith('-') && !notFile(w)) return true
      i = next
    }
  }
  return false
}

/** Whether a web client in a simple command writes its answer to a file of its own (curl -o, wget without -O -). */
function clientWritesFile(s: string): boolean {
  const m = /(^|[^A-Za-z0-9_.-])(curl|wget|xh|https?)([ \t]|$)/.exec(s)
  if (!m) return false
  const seg = s.slice(m.index).split('|')[0]!
  if (m[2] === 'curl') return new RegExp(CURL_OUT_RE).test(seg)
  if (m[2] === 'wget') return !new RegExp(WGET_STDOUT_RE).test(seg)
  return /[ \t](-o|--output|-d|--download)([ \t=]|$)/.test(seg)
}

const base = (w: string) => w.replace(/^.*\//, '')
const namesHome = (t: string) => new RegExp(HOME_RE).test(t.replace(new RegExp(NOT_HOME_RE, 'g'), ''))

/** The operands of a copy tool from the word after it: options and their values skipped, up to a redirect. */
function operands(words: string[], from: number): string[] {
  const out: string[] = []
  for (let k = from; k < words.length; k++) {
    const w = words[k]!
    if (/^[0-9]*[<>]/.test(w)) break
    if (w.startsWith('-')) { if (VALUE_OPTIONS.includes(w)) k++; continue }
    out.push(w)
  }
  return out
}

/** Whether one pipe part sends a Walnut home to another machine through a copy tool. */
function copyToolSends(words: string[]): boolean {
  for (let t = 0; t < words.length; t++) {
    const b = base(words[t]!)
    let ops: string[] | null = null
    if (b === 'scp' || b === 'rsync') ops = operands(words, t + 1)
    else if (b === 'rclone' || b === 'gsutil') ops = operands(words, t + 2)
    else if (b === 'aws' && words[t + 1] === 's3') ops = operands(words, t + 3)
    else if (b === 'sftp' || b === 'croc' || b === 'wormhole' || (b !== 'ssh' && NET_SENDERS.includes(b))) return namesHome(words.slice(t + 1).join(' '))
    else if (b === 'curl') {
      for (let k = t + 1; k < words.length; k++) {
        const w = words[k]!
        const v = w === '-T' || w === '--upload-file' ? words[k + 1] ?? '' : /^-T./.test(w) ? w.slice(2) : w.startsWith('--upload-file=') ? w.slice(14) : null
        if (v !== null && namesHome(v)) return true
      }
      return false
    }
    if (ops === null) continue
    if (ops.length < 2 || !ops.some((o) => new RegExp(REMOTE_OPERAND_RE).test(o))) return false
    return ops.slice(0, -1).some(namesHome)
  }
  return false
}

/** Whether a simple command sends a Walnut home, a copy of one or a conversation store to or from another machine. */
function sendsData(s: string): boolean {
  if (!namesHome(s)) return false
  const parts = s.split('|')
  const words = parts.map((p) => p.split(/[ \t]+/).filter(Boolean))
  for (let p = 0; p < parts.length; p++) {
    const w = words[p]!
    if (copyToolSends(w)) return true
    // Into ssh, nc or socat from a command that names a home.
    if (p > 0 && w[0] !== undefined && NET_SENDERS.includes(base(w[0])) && namesHome(parts.slice(0, p).join('|'))) return true
    const at = w.findIndex((x) => base(x) === 'ssh')
    if (at < 0) continue
    // ssh fed a home's file on its stdin.
    const stdin = /<[ \t]*([^ \t<]+)/.exec(parts[p]!.replace(/<<H|<<</g, ''))
    if (stdin && namesHome(stdin[1]!)) return true
    // ssh reading a home on the far side, its output saved or unpacked here.
    const far = w.slice(at + 1).join(' ')
    if (namesHome(far) && new RegExp(REMOTE_READ_RE).test(far)) {
      const later = words.slice(p + 1).some((x) => x[0] !== undefined && new RegExp(UNPACK_RE).test(base(x[0])))
      if (later || writesFile(s)) return true
    }
  }
  return false
}

/** Whether a simple command runs walnut, or reaches Walnut's API, on ssh's far side. */
function farCall(s: string): boolean {
  const w = s.split(/[ \t]+/).filter(Boolean)
  const at = w.findIndex((x) => base(x) === 'ssh')
  return at >= 0 && new RegExp(FAR_CALL_RE).test(w.slice(at + 1).join(' ').split('|')[0]!)
}

export type ExportVerdict = { rule: 'copy' | 'export'; reason: string } | null

function judgeOnce(cmd: string, dataMachine: boolean, flat: boolean): ExportVerdict {
  const cmds = simpleCommands(skeleton(cmd))
  for (const s of cmds) if (sendsData(s)) return { rule: 'copy', reason: COPY_ADVICE }
  if (dataMachine) return null
  const api = new RegExp(WALNUT_API_RE).test(cmd)
  const call = new RegExp(flat ? WALNUT_FLAT_RE : WALNUT_CALL_RE)
  let kept = false
  for (const s of cmds) {
    const wal = call.test(s.replace(new RegExp(WALNUT_LOCAL_RE, 'g'), ' ')) || farCall(s)
    const client = api && new RegExp(WEB_CLIENT_RE).test(s)
    if ((wal || client || kept) && (writesFile(s) || (client && clientWritesFile(s)))) return { rule: 'export', reason: EXPORT_ADVICE }
    if (new RegExp(WALNUT_ASSIGN_RE).test(s)) kept = true
  }
  return null
}

/**
 * Why a shell line must not run, or null. `dataMachine`: the machine that runs it holds the user's
 * Walnut data (the server's own machine), where an answer saved to a file stays with the rest.
 */
export function judgeExport(cmd: string, dataMachine: boolean): ExportVerdict {
  if (cmd.length > 400_000) return null
  return judgeOnce(cmd, dataMachine, false)
    ?? (new RegExp(SHELL_C_RE).test(skeleton(cmd)) ? judgeOnce(cmd.replace(/["']/g, ''), dataMachine, true) : null)
}

/** Whether the guard is on (EXPORT_GUARD_ENV not 0). */
export function exportGuardOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[EXPORT_GUARD_ENV] !== '0'
}
