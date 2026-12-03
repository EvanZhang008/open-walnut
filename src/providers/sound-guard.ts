/**
 * The TypeScript twin of the Bash sound guard (sound-guard-hook.ts): finds a
 * command in a shell line that would make sound, or change the volume or unmute,
 * on the machine that runs it. Rules: sound-rules.ts. host_exec runs it on the
 * server before it asks any host (src/core/hosts/host-exec.ts), so a command an
 * agent sends to another machine through Walnut is held to the same rule as one
 * it types in its own Bash tool. One case table runs through both twins
 * (tests/providers/sound-guard-cases.ts).
 *
 * What it reads: every simple command, wrappers (sudo, env, timeout, xargs)
 * skipped, command substitutions, the script a shell runs (`-c`, its heredoc,
 * text piped in), eval, `su -c`, `ssh host cmd` and a heredoc fed to ssh, find's
 * -exec, the AppleScript osascript runs, and the inline code of an interpreter
 * (python3 -c, node -e, their heredocs). A script file it cannot see is not read.
 */
import path from 'node:path'
import { ASSIGN, BEFORE_COMMAND, EXEC_FLAGS, WRAPPERS, ANY_SHELL, shellInput, simpleCommands, tokenize, type CommandInput } from './host-exec-guards.js'
import {
  ALWAYS_PLAYS, AUDIO_FILE_RE, CODE_AUDIO_API_RE, CODE_SPAWN_RE, FFMPEG_AUDIO_OUT_RE, JXA_MUTE_ONLY_RE, MEDIA_APPS_RE,
  OSA_BEEP_RE, OSA_JXA_VOLUME_RE, OSA_MEDIA_TELL_RE, OSA_MUTE_ONLY_RE, OSA_PLAY_RE, OSA_SAVING_RE, OSA_SAY_RE,
  OSA_SET_VOLUME_RE, OSA_SHELL_RE, OSA_APP_VOLUME_RE, STRING_RE,
  CODE_INPUT_API_RE, INPUT_MODULES, INPUT_PREFIX, INPUT_PROGRAMS, INPUT_REASON_MIN, INPUT_REASON_VAR, INPUT_SUBCOMMANDS, INPUT_VERB_HELP_RE, INPUT_VERB_TOOLS,
  INPUT_OVER_SSH, INPUT_TOOL_NAMES, OPEN_APP_RE, OPEN_BEHIND_RE, OPEN_FRONT, OSA_ACTIVATE_RE, OSA_FRONT, OSA_INPUT_RE, OSA_PLIST_RE, OSA_SET_RE, OSA_SYSTEM_EVENTS,
  PACKAGE_RUNNERS, PACKAGE_SUFFIX_RE, PACKAGE_VERSION_RE, PYTHON_FLAGS_RE, PYTHON_MODULE_RE, PYTHON_VALUE_FLAG_RE, RUNNER_GLOBAL_VALUE_RE,
} from './sound-rules.js'

const re = (s: string) => new RegExp(s)
const all = (s: string) => new RegExp(s, 'g')
const R = {
  audioFile: re(AUDIO_FILE_RE), mediaApp: re(MEDIA_APPS_RE), ffmpegOut: re(FFMPEG_AUDIO_OUT_RE),
  osaSay: all(OSA_SAY_RE), osaSaving: re(OSA_SAVING_RE), osaBeep: re(OSA_BEEP_RE),
  osaTell: re(OSA_MEDIA_TELL_RE), osaPlay: re(OSA_PLAY_RE), osaShell: all(OSA_SHELL_RE),
  muteOnly: re(OSA_MUTE_ONLY_RE), appVolume: re(OSA_APP_VOLUME_RE), jxaVol: all(OSA_JXA_VOLUME_RE), jxaMuteOnly: re(JXA_MUTE_ONLY_RE),
  codeApi: re(CODE_AUDIO_API_RE), spawn: all(CODE_SPAWN_RE), string: all(STRING_RE),
  osaInput: re(OSA_INPUT_RE), osaSet: re(OSA_SET_RE), osaPlist: re(OSA_PLIST_RE), osaActivate: re(OSA_ACTIVATE_RE), codeInput: re(CODE_INPUT_API_RE), peekaboo: re(INPUT_SUBCOMMANDS.peekaboo),
  verbHelp: re(INPUT_VERB_HELP_RE), openApp: re(OPEN_APP_RE), openBehind: re(OPEN_BEHIND_RE),
}
const VERB_TOOLS = new Map(Object.entries(INPUT_VERB_TOOLS).map(([name, t]) => [name, { reads: re(t.reads), acts: re(t.acts), values: re(t.values) }]))
const INPUTS = new Set<string>([...INPUT_PROGRAMS, ...INPUT_MODULES])
/** Above 0 while judging a command whose line named its reason (`WALNUT_INPUT_REASON=<10+ characters>`): its input is gated, not refused; sound checks are not touched. */
let inputOff = 0
/** The first input a command with a reason would send, while a line is judged: what the screen gate is asked about (screen-gate.ts). */
let gatedInput: string | null = null
/** Above 0 while judging what `ssh host ...` runs on another machine. */
let overSsh = 0
/** Input found: a hit, or with a reason on its command's line, noted as gated and no hit. Over ssh it is a hit whatever the reason. */
function input(what: string): string | null {
  if (overSsh) return INPUT_PREFIX + INPUT_OVER_SSH + what
  if (!inputOff) return INPUT_PREFIX + what
  gatedInput ??= what
  return null
}
/** A command substitution in the reason counts as one character, as the hook reads it. */
/** An app brought to the front (sound-rules.ts OPEN_FRONT, OSA_FRONT): gated with or without a reason, never a hit; over ssh not judged. */
function front(what: string): null {
  if (!overSsh) gatedInput ??= what
  return null
}
const isInputReason = (w: string) => w.startsWith(`${INPUT_REASON_VAR}=`) && w.replace(/\$\([^)]*\)|`[^`]*`/g, 'x').length >= INPUT_REASON_VAR.length + 1 + INPUT_REASON_MIN
/** The input tool a program is, by its name: the tool itself, or a wrapper named after it (`agent-desktop-local`, `iphone-control.sh`), in any case (a Mac's file names are case-blind). */
function toolOf(program: string): string | undefined {
  const p = program.toLowerCase()
  return INPUT_TOOL_NAMES.find((t) => p === t || p.startsWith(`${t}-`) || p.startsWith(`${t}.`))
}
const PLAYS = new Set<string>(ALWAYS_PLAYS)
const MAX_DEPTH = 8
const MAX_WRAPPER_HOPS = 16
const NO_INPUT: CommandInput = { text: '', heredocs: [], pipedFrom: [] }

/** Inline code flags per interpreter; with none and no operand, the code is stdin. */
const CODE_FLAGS: Record<string, string[]> = {
  python: ['-c'], python2: ['-c'], python3: ['-c'],
  node: ['-e', '--eval', '-p', '--print'], bun: ['-e', '--eval', '-p', '--print'], deno: [],
  perl: ['-e', '-E'], ruby: ['-e'], php: ['-r'], lua: ['-e'], swift: ['-e'], hs: ['-c'],
  pwsh: ['-c', '-Command', '-command'], powershell: ['-c', '-Command', '-command'],
}

/** The string literal opening at t[i] ("...", '...' or `...`), backslash escapes read: its text and the index after it. */
function literal(t: string, i: number): { text: string; end: number } | null {
  const q = t[i]
  if (q !== '"' && q !== "'" && q !== '`') return null
  let out = ''
  for (let k = i + 1; k < t.length; k++) {
    if (t[k] === '\\' && k + 1 < t.length) { const e = t[++k]; out += e === 'n' ? '\n' : e === 't' ? '\t' : e; continue }
    if (t[k] === q) return { text: out, end: k + 1 }
    out += t[k]
  }
  return null
}
const skipSpace = (t: string, i: number) => { while (t[i] === ' ' || t[i] === '\t' || t[i] === '\n') i++; return i }
/** The string items of the list opening at t[i] (`[`). */
function listItems(t: string, i: number): string[] {
  const out: string[] = []
  for (i++; ;) {
    i = skipSpace(t, i)
    if (t[i] === ',') { i++; continue }
    const lit = literal(t, i)
    if (!lit) return out
    out.push(lit.text)
    i = lit.end
  }
}
/** An argv list as a shell line that means the same words: each single-quoted, so nothing in one expands. */
const asLine = (words: string[]) => words.map((w) => `'${w.split("'").join("'\"'\"'")}'`).join(' ')

/** Where t has a string literal open: a call named inside a string runs nothing (`console.log("os.system(...)")`). */
function inString(t: string, at: number): boolean {
  let q = ''
  for (let k = 0; k < at; k++) {
    const c = t[k]
    if (q) { if (c === '\\') k++; else if (c === q) q = '' }
    else if (c === '"' || c === "'" || c === '`') q = c
  }
  return q !== ''
}

/** The command lines a script's code starts: what each process call's first argument (and its argv list) names. */
function spawnedLines(raw: string): string[] {
  const t = raw.toLowerCase()
  const out: string[] = []
  for (const m of t.matchAll(R.spawn)) {
    if (inString(raw, m.index!)) continue
    let i = m.index! + m[0].length
    if (m[0] === '$`') { const lit = literal(raw, i - 1); if (lit) out.push(lit.text); continue }
    // Python: args=[...], and f"...", r"...", b"..." strings.
    const kw = /^args[ \t]*=[ \t]*/.exec(raw.slice(i))
    if (kw) i += kw[0].length
    if (raw[i] === '[') { out.push(asLine(listItems(raw, i))); continue }
    if (/[fFrRbBuU]/.test(raw[i] ?? '') && /["']/.test(raw[i + 1] ?? '')) i++
    else if (/[fFrRbB]{2}/.test(raw.slice(i, i + 2)) && /["']/.test(raw[i + 2] ?? '')) i += 2
    const lit = literal(raw, i)
    if (!lit) continue
    let j = skipSpace(raw, lit.end)
    if (raw[j] === ',') j = skipSpace(raw, j + 1)
    out.push(raw[j] === '[' ? asLine([lit.text, ...listItems(raw, j)]) : lit.text)
  }
  return out
}

/** An AppleScript `say` (in text whose strings are emptied) with no `saving to` after it on its line: it speaks. */
function speaks(t0: string): boolean {
  for (const m of t0.matchAll(R.osaSay)) {
    const rest = t0.slice(m.index! + m[0].length - (m[3] ? m[3].length : 0)).split('\n')[0]
    if (!R.osaSaving.test(rest)) return true
  }
  return false
}

/** What AppleScript / JXA text does that makes sound, or null. */
export function osaHit(raw: string, depth = 0): string | null {
  const t = raw.toLowerCase()
  for (const m of t.matchAll(R.osaShell)) {
    const lit = literal(raw, m.index! + m[0].length)
    const h = lit ? lineHit(lit.text, depth + 1) : null
    if (h) return h
  }
  const t0 = t.replace(R.string, '""')
  if (speaks(t0)) return 'AppleScript say'
  if (R.osaBeep.test(t0)) return 'AppleScript beep'
  if (R.osaTell.test(t) && R.osaPlay.test(t0)) return 'a media app told to play'
  if (R.appVolume.test(t0)) return 'an app volume change'
  for (let at = t0.indexOf(OSA_SET_VOLUME_RE); at >= 0; at = t0.indexOf(OSA_SET_VOLUME_RE, at + 1)) {
    // An AppleScript comment (-- or #) ends the statement.
    if (!R.muteOnly.test(t0.slice(at).split(/[\n;]/)[0].replace(/(--|#).*$/, ''))) return 'set volume'
  }
  for (const m of t.matchAll(R.jxaVol)) if (!R.jxaMuteOnly.test(t.slice(m.index!))) return 'setVolume'
  if (t.includes(OSA_SYSTEM_EVENTS) && (R.osaInput.test(t0) || (R.osaSet.test(t0) && !R.osaPlist.test(t0)))) return input('System Events clicks or keys')
  // JXA's ObjC bridge ($.CGEventPost).
  if (R.codeInput.test(t0)) return input('an input event API')
  return R.osaActivate.test(t0) ? front(OSA_FRONT) : null
}

/** What a script's code does that makes sound: an audio API outside its strings, or a process it starts that would. */
export function codeHit(raw: string, depth = 0): string | null {
  const t2 = raw.toLowerCase().replace(R.string, '""')
  if (R.codeApi.test(t2)) return 'an audio or speech API'
  for (const line of spawnedLines(raw)) { const h = lineHit(line, depth + 1); if (h) return h }
  return R.codeInput.test(t2) ? input('an input event API') : null
}

const has = (args: string[], ...flags: string[]) => args.some((a) => flags.includes(a))
const valueAfter = (args: string[], flag: string) => { const k = args.indexOf(flag); return k >= 0 ? args[k + 1] : undefined }
const last = (args: string[]) => args[args.length - 1] ?? ''
/** ffmpeg options that take no value. */
const FFMPEG_FLAGS = new Set(['-y', '-n', '-an', '-vn', '-sn', '-dn', '-nostdin', '-re', '-hide_banner', '-stats', '-nostats'])

/** mpv / mplayer: whether the last option that picks audio output turns it off. */
function lastAudioSilent(name: string, args: string[]): boolean {
  // Two settings, each last-wins: the output device (--ao) and whether an audio track plays at all.
  let nullOut = false
  let noTrack = false
  for (let k = 0; k < args.length; k++) {
    const a = args[k]
    const v = a === (name === 'mpv' ? '--ao' : '-ao') ? args[++k] ?? '' : /^--?ao=/.test(a) ? a.slice(a.indexOf('=') + 1) : null
    if (v !== null) nullOut = v === 'null'
    else if (/^(--no-audio|--audio=no|--aid=no|-nosound)$/.test(a)) noTrack = true
    else if (/^(--(audio|aid)=.*|-sound)$/.test(a)) noTrack = false
  }
  return nullOut || noTrack
}

/** What a screen tool judged by its verbs would do (sound-rules.ts INPUT_VERB_TOOLS): null for a read, its help, or no arguments. */
function verbToolInput(name: string, args: string[], tool: { reads: RegExp; acts: RegExp; values: RegExp }): string | null {
  let help = false
  let read = false
  for (let k = 0; k < args.length; k++) {
    const w = args[k].toLowerCase()
    if (w.startsWith('-')) { if (R.verbHelp.test(args[k])) help = true; if (tool.values.test(w)) k++; continue }
    if (tool.acts.test(w)) return `${name} ${w}`
    if (tool.reads.test(w)) read = true
  }
  return read || args.length === 0 || help ? null : name
}

/** A shell or an interpreter given a script file named after an input tool (`bash .../iphone-control tap 1 1`): judged as the tool. */
function scriptToolHit(args: string[]): string | null {
  const k = args.findIndex((a) => !a.startsWith('-'))
  return k >= 0 && toolOf(path.posix.basename(args[k])) ? programHit(path.posix.basename(args[k]), args.slice(k + 1)) : null
}

/** A player or mixer program's own verdict on its arguments, or null. */
function programHit(program: string, all: string[]): string | null {
  if (PLAYS.has(program)) return program
  // A wrapper named after an input tool (`agent-desktop-local`) is judged as the tool.
  const name = toolOf(program) ?? program
  if (INPUTS.has(name)) return input(name)
  if (name === 'peekaboo') { const sub = all.find((a) => !a.startsWith('-') && R.peekaboo.test(a.toLowerCase())); return sub === undefined ? null : input(`peekaboo ${sub}`) }
  const tool = VERB_TOOLS.get(name)
  if (tool) { const what = verbToolInput(name, all, tool); return what === null ? null : input(what) }
  // Options end at `--`: what follows is text (`espeak -- hello -q` speaks "-q").
  const end = all.indexOf('--')
  const args = end >= 0 ? all.slice(0, end) : all
  switch (name) {
    case 'say':
      if (args.some((a) => a === '-o' || a === '--output-file' || a.startsWith('--output-file=') || /^-o./.test(a))) return null
      if (valueAfter(args, '-v') === '?' || has(args, '--voice=?')) return null
      return 'say'
    case 'espeak': case 'espeak-ng':
      return args.some((a) => a === '-w' || a === '--stdout' || a === '-q' || a.startsWith('-w')) ? null : name
    case 'aplay':
      return has(args, '-l', '-L', '--list-devices', '--list-pcms') ? null : 'aplay'
    case 'pacat':
      return has(args, '-r', '--record') ? null : 'pacat'
    case 'pw-cat':
      return has(args, '-p', '--playback') ? 'pw-cat' : null
    // The last audio option wins (`mpv --ao=null --ao=pulse` plays).
    case 'mpv': case 'mplayer':
      return lastAudioSilent(name, args) ? null : name
    case 'ffplay':
      return has(args, '-an') ? null : 'ffplay'
    case 'festival':
      return has(args, '--tts') ? 'festival' : null
    case 'sox': {
      // The default device after an input (a file, or -n, the null input) is the output: it plays.
      const input = args.findIndex((a) => !a.startsWith('-') || a === '-n' || a === '--null')
      const dev = args.findIndex((a) => a === '-d' || a === '--default-device')
      return input >= 0 && dev > input ? 'sox to the default device' : null
    }
    case 'ffmpeg': {
      // `-f <device>` names the format of the next file: an input when -i comes first, else an output.
      for (let k = 0; k < args.length - 1; k++) {
        if (args[k] !== '-f' || !R.ffmpegOut.test(args[k + 1].toLowerCase())) continue
        let j = k + 2
        while (j < args.length && args[j].startsWith('-') && args[j] !== '-i' && args[j] !== '-') j += FFMPEG_FLAGS.has(args[j]) ? 1 : 2
        if (args[j] !== '-i') return `ffmpeg to ${args[k + 1]}`
      }
      return null
    }
    case 'open': case 'xdg-open': {
      const app = valueAfter(args, '-a')
      if (app !== undefined && R.mediaApp.test(app.toLowerCase())) return `open -a ${app}`
      // Its files include those after `--`.
      const file = [...args, ...all.slice(args.length + 1)].find((a, k) => (k >= args.length || !a.startsWith('-')) && a !== app && R.audioFile.test(a.toLowerCase()))
      if (file) return `${name} ${file}`
      // macOS `open -a App` brings the app to the front, as `activate` does; `-g` and `-j` keep it behind.
      return name === 'open' && args.some((a) => R.openApp.test(a)) && !args.some((a) => R.openBehind.test(a)) ? front(OPEN_FRONT) : null
    }
    // Mixers: muting alone passes; any level (0 too), an unmute or a toggle does not.
    case 'amixer': {
      const set = args.findIndex((a) => a === 'set' || a === 'sset' || a === 'cset')
      if (set < 0) return null
      return args.slice(set + 2).some((v) => /^(unmute|on|toggle)$/.test(v) || /[0-9]/.test(v)) ? 'amixer set' : null
    }
    case 'pactl': case 'wpctl': {
      let k = 0
      while (k < args.length && args[k].startsWith('-')) k += /^(-s|--server|-n|--client-name)$/.test(args[k]) ? 2 : 1
      const sub = args[k] ?? ''
      if (/^set-(sink|sink-input)-volume$|^set-volume$|^play-sample$/.test(sub)) return `${name} ${sub}`
      if (/^set-(sink|sink-input)-mute$|^set-mute$/.test(sub)) return /^(1|true|yes|on)$/.test(last(args)) ? null : `${name} ${sub}`
      return null
    }
    case 'pamixer':
      return args.some((a) => /^(-u|--unmute|-t|--toggle-mute|-i[0-9]*|--increase|-d[0-9]*|--decrease|--set-volume|--allow-boost)(=.*)?$/.test(a)) ? 'pamixer' : null
  }
  return null
}

/** The code an interpreter runs from its arguments: its inline code, 'stdin', or null (a file: not seen here). */
function inlineCode(flags: string[], name: string, args: string[]): string[] | 'stdin' | null {
  const code: string[] = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]
    if (flags.includes(a)) { if (k + 1 < args.length) code.push(args[++k]); continue }
    // Attached: -c'code', -e'code', --eval=code.
    const eq = a.indexOf('=')
    if (a.startsWith('--') && eq > 0 && flags.includes(a.slice(0, eq))) { code.push(a.slice(eq + 1)); continue }
    const two = flags.find((f) => f.length === 2 && a.length > 2 && a.startsWith(f))
    if (two) { code.push(a.slice(2)); continue }
    if (code.length) return code
    if (name === 'deno' && a === 'eval') return k + 1 < args.length ? [args[k + 1]] : null
    if (a === '-') return 'stdin'
    if (a.startsWith('-') && a.length > 1) continue
    return null
  }
  return code.length ? code : 'stdin'
}

/** The command line `env -S` / `--split-string` runs: its string and the words after it, or null for none. */
function envSplit(args: string[]): string | null {
  for (let k = 0; k < args.length; k++) {
    const a = args[k]
    if (a === '-S' || a === '--split-string') return args.slice(k + 1).join(' ')
    if (a.startsWith('--split-string=')) return [a.slice('--split-string='.length), ...args.slice(k + 1)].join(' ')
    if (a.startsWith('-S') && a.length > 2) return [a.slice(2), ...args.slice(k + 1)].join(' ')
    if (/^(-u|--unset|-C|--chdir|-P)$/.test(a)) { k++; continue }
    if (!a.startsWith('-') && !ASSIGN.test(a)) return null
  }
  return null
}

/** ssh's options that take a value. */
const SSH_ARG = /^-[pioFlJLRDWbcEemOQSwB]$/

/** What a program reads on stdin, as data: its heredocs, then the words (quotes read) and heredocs of what is piped in. */
function stdinOf(input: CommandInput): string[] {
  return [...input.heredocs, ...input.pipedFrom.flatMap((f) => [...tokenize(f.text).commands.map((w) => w.join(' ')), ...f.heredocs])]
}

/** Text a shell reads on stdin, as commands: its heredocs, and every word and heredoc of what is piped in. */
function shellStdinHit(input: CommandInput, depth: number): string | null {
  for (const body of input.heredocs) { const h = lineHit(body, depth + 1); if (h) return h }
  for (const f of input.pipedFrom) {
    for (const words of simpleCommands(f.text)) for (const w of words) { const h = lineHit(w, depth + 1); if (h) return h }
    for (const body of f.heredocs) { const h = lineHit(body, depth + 1); if (h) return h }
  }
  return null
}

function commandHit(words: string[], start: number, input: CommandInput, depth: number, scanExec = true): string | null {
  let i = start
  for (let hop = 0; ; hop++) {
    while (i < words.length && (ASSIGN.test(words[i]) || BEFORE_COMMAND.has(words[i]))) i++
    if (i >= words.length || hop > MAX_WRAPPER_HOPS) return null
    const name = path.posix.basename(words[i])
    const wrapper = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined
    if (!wrapper) break
    // env -S 'cmd args': the string is the command line.
    const split = name === 'env' ? envSplit(words.slice(i + 1)) : null
    if (split !== null) {
      // A reason before or on env covers the line it splits.
      const reason = !inputOff && words.slice(start).some(isInputReason)
      if (reason) inputOff++
      try { return lineHit(split, depth + 1) } finally { if (reason) inputOff-- }
    }
    const at = wrapper(words.slice(i + 1))
    if (at === null) return null
    i = i + 1 + at
    if (words[i] === '--') i++
    else if (name === 'unbuffer') while (i < words.length && words[i].startsWith('-')) i++
  }
  if (i >= words.length) return null
  // A reason on this command's line turns input checks off for all it runs; sound stays judged.
  if (!inputOff && words.slice(start, i).some(isInputReason)) {
    inputOff++
    try { return commandHit(words, start, input, depth, scanExec) } finally { inputOff-- }
  }
  // A package runner: its program is judged as if typed.
  const target = runnerTarget(words, i)
  if (target === 'none') return null
  if (target && 'line' in target) return lineHit(target.line, depth + 1)
  if (target) return commandHit([...words.slice(0, target.at), target.word, ...words.slice(target.at + 1)], target.at, input, depth, scanExec)
  // python3.11 is python3.
  const name = path.posix.basename(words[i]).replace(/^(python[23]?)(\.[0-9]+)+$/, '$1')
  const args = words.slice(i + 1)
  // python3 -m <module>: the module is judged as a program.
  if (/^python[23]?$/.test(name)) { const mod = pythonModule(args); if (mod) return programHit(mod.name, mod.args) }
  if (ANY_SHELL.has(name)) {
    const script = shellInput(args)
    if (script === null) return scriptToolHit(args)
    return script === 'stdin' ? shellStdinHit(input, depth) : lineHit(script, depth + 1)
  }
  if (name === 'eval') return lineHit(args.join(' '), depth + 1)
  if (name === 'su') { const c = valueAfter(args, '-c'); return c === undefined ? null : lineHit(c, depth + 1) }
  if (name === 'ssh') {
    let k = 0
    while (k < args.length && args[k].startsWith('-')) k += SSH_ARG.test(args[k]) ? 2 : 1
    const remote = args.slice(k + 1)
    // Input there is refused whatever reason this line names: the gate here reads this machine, not that one.
    overSsh++
    try { return remote.length ? lineHit(remote.join(' '), depth + 1) : shellStdinHit(input, depth) } finally { overSsh-- }
  }
  if (name === 'osascript') {
    const script = inlineCode(['-e'], name, args.filter((a, k) => !(a === '-l' || a === '-s' || args[k - 1] === '-l' || args[k - 1] === '-s')))
    if (script === null) return null
    return osaHit((script === 'stdin' ? stdinOf(input) : script).join('\n'), depth)
  }
  const flags = Object.hasOwn(CODE_FLAGS, name) ? CODE_FLAGS[name] : undefined
  if (flags) {
    const code = inlineCode(flags, name, args)
    if (code === null) return scriptToolHit(args)
    return codeHit((code === 'stdin' ? stdinOf(input) : code).join('\n'), depth)
  }
  const prog = programHit(name, args)
  if (prog) return prog
  if (scanExec) {
    for (let k = i + 1; k < words.length; k++) {
      if (EXEC_FLAGS.has(words[k])) { const h = commandHit(words, k + 1, NO_INPUT, depth, false); if (h) return h }
    }
  }
  return null
}

const RUNNERS = Object.entries(PACKAGE_RUNNERS).map(([key, r]) => ({
  words: key.split(' '), value: re(r.value), line: r.line ? re(r.line) : null, module: r.module ? re(r.module) : null,
}))
const GLOBAL_VALUE = re(RUNNER_GLOBAL_VALUE_RE)
/** A package runner's program word as the program it names: no directory, version, extras or archive suffix, lowercase. */
const packageProgram = (w: string) => path.posix.basename(w).replace(re(PACKAGE_VERSION_RE), '').replace(re(PACKAGE_SUFFIX_RE), '').toLowerCase()
/** A module a runner or python names (`uv run -m a.b`): its top-level name, lowercase. */
const moduleProgram = (w: string) => w.split('.')[0].toLowerCase()

/** The index after a runner's subcommand words (`uv --quiet run`: options before each one skipped), or -1 when they do not follow. */
function runnerWords(words: string[], i: number, kw: string[]): number {
  let k = i + 1
  for (let m = 1; m < kw.length; m++) {
    while (k < words.length && words[k] !== kw[m] && words[k].startsWith('-') && words[k] !== '--') k += GLOBAL_VALUE.test(words[k]) ? 2 : 1
    if (words[k] !== kw[m]) return -1
    k++
  }
  return k
}

/** What a package runner at words[i] runs: its program word's index and name, a shell line, nothing, or null when it is no runner. */
function runnerTarget(words: string[], i: number): { at: number; word: string } | { line: string } | 'none' | null {
  const name = path.posix.basename(words[i])
  let r: (typeof RUNNERS)[number] | undefined
  let k = -1
  for (const x of RUNNERS) { if (x.words[0] !== name) continue; k = runnerWords(words, i, x.words); if (k >= 0) { r = x; break } }
  if (!r) return null
  const at = (j: number) => (j < words.length ? { at: j, word: packageProgram(words[j]) } : 'none' as const)
  for (; k < words.length; k++) {
    const w = words[k]
    if (w === '--') return at(k + 1)
    const eq = /^(--[^=]+)=([\s\S]*)$/.exec(w)
    if (r.line && (r.line.test(w) || (eq && r.line.test(eq[1])))) return eq ? { line: eq[2] } : k + 1 < words.length ? { line: words[k + 1] } : 'none'
    if (r.module) {
      if (r.module.test(w)) return k + 1 < words.length ? { at: k + 1, word: moduleProgram(words[k + 1]) } : 'none'
      if (eq && r.module.test(eq[1])) return { at: k, word: moduleProgram(eq[2]) }
      if (!w.startsWith('--') && w.length > 2 && r.module.test(w.slice(0, 2))) return { at: k, word: moduleProgram(w.slice(2)) }
    }
    if (!w.startsWith('-') || w === '-') return at(k)
    if (r.value.test(w)) k++
  }
  return 'none'
}

/** The module `python -m <module>` runs (its top-level name, lowercase) and its arguments, or null. */
function pythonModule(args: string[]): { name: string; args: string[] } | null {
  for (let k = 0; k < args.length; k++) {
    const a = args[k]
    if (re(PYTHON_MODULE_RE).test(a)) {
      const rest = a.replace(re(PYTHON_MODULE_RE), '')
      const mod = rest !== '' ? rest : args[k + 1]
      if (mod === undefined) return null
      return { name: moduleProgram(mod), args: args.slice(rest !== '' ? k + 1 : k + 2) }
    }
    // -W ignore and -X dev take the next word; -Wignore and -Xdev carry it.
    if (re(PYTHON_VALUE_FLAG_RE).test(a)) { if (a.replace(re(PYTHON_VALUE_FLAG_RE), '') === '') k++; continue }
    if (!re(PYTHON_FLAGS_RE).test(a)) return null
  }
  return null
}

/** The command substitutions in data text (an unquoted heredoc body): what the shell runs while it reads it. */
function substitutions(text: string): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') { i++; continue }
    if (c === '`') { const e = text.indexOf('`', i + 1); const end = e < 0 ? text.length : e; out.push(text.slice(i + 1, end)); i = end; continue }
    if (c === '$' && text[i + 1] === '(' && text[i + 2] !== '(') {
      let depth = 1
      let j = i + 2
      for (; j < text.length && depth > 0; j++) { if (text[j] === '(') depth++; else if (text[j] === ')') depth-- }
      out.push(text.slice(i + 2, j - 1))
      i = j - 1
    }
  }
  return out
}

/** The bodies of `$(( ))` in a shell line, outside single quotes (the tokenizer keeps them as text). */
function arithmetic(line: string): string[] {
  const out: string[] = []
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '\\') { i++; continue }
    if (c === "'") { const e = line.indexOf("'", i + 1); if (e < 0) break; i = e; continue }
    if (c !== '$' || line[i + 1] !== '(' || line[i + 2] !== '(') continue
    let depth = 2
    let j = i + 3
    for (; j < line.length && depth > 0; j++) { if (line[j] === '(') depth++; else if (line[j] === ')') depth-- }
    out.push(line.slice(i + 3, j))
    i = j - 1
  }
  return out
}

/** The bodies of a command's heredocs whose delimiter is unquoted (`<<EOF`, not `<<'EOF'`): the shell expands those. */
function expandedHeredocs(input: CommandInput): string[] {
  const marks = [...input.text.matchAll(/<<(?!<)-?[ \t]*([^ \t\n;&|<>()]+)/g)]
  return input.heredocs.filter((_, k) => marks[k] !== undefined && !/['"\\]/.test(marks[k][1]))
}

function lineHit(line: string, depth: number): string | null {
  if (depth > MAX_DEPTH) return null
  const { commands, inputs, subs } = tokenize(line)
  for (let k = 0; k < commands.length; k++) { const h = commandHit(commands[k], 0, inputs[k], depth); if (h) return h }
  // An unquoted heredoc's $(...), and one inside $(( )), which the tokenizer keeps as arithmetic text.
  const expanded = [...inputs.flatMap((input) => expandedHeredocs(input).flatMap(substitutions)), ...arithmetic(line).flatMap(substitutions)]
  for (const body of [...subs, ...expanded]) { const h = lineHit(body, depth + 1); if (h) return h }
  return null
}

/**
 * A shell line judged: `hit`, what in it would make sound, or send real input with no reason named
 * (INPUT_PREFIX), on the machine that runs it; else `gated`, the first input a command of it would
 * send with its reason named, which the screen gate on that machine then decides (screen-gate.ts).
 */
export function judgeLine(line: string): { hit: string | null; gated: string | null } {
  gatedInput = null
  try {
    const hit = lineHit(line, 0)
    return { hit, gated: hit ? null : gatedInput }
  } finally { gatedInput = null }
}

/** What in `line` (a shell line) would make sound, or send real foreground input (INPUT_PREFIX), on the machine that runs it, or null. */
export function soundRisk(line: string): string | null {
  return judgeLine(line).hit
}

/** Off only with WALNUT_SOUND_GUARD=0 on the Walnut server. */
export function soundGuardOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WALNUT_SOUND_GUARD !== '0'
}
