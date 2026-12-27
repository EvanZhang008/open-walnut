/**
 * `walnut browser`: the person's browser for agents and scripts, shared by the Mac's CLI
 * (commands/browser.ts) and the hosts' CLI (providers/wn-cli.ts), which differ only in how they
 * call an op. Every action is the `browser` op (ops/browser.ts); a screenshot is saved as a file.
 */
import { unknownOption } from '../../ops/arg-hints.js'
import { definiteRefusal, waitThroughRestart } from '../../lib/wait-through-restart.js'
import fs from 'node:fs'
import path from 'node:path'
import { noBrowserLine, type GoneBrowser } from './gone-words.js'
import { framePageText, readPageAnswer } from './page-frame.js'
import { endWords, endedWithTheirYes } from './sign-in-end-words.js'
import { clause } from '../../utils/format.js'

export const BROWSER_USAGE = [
  'usage: walnut browser <command> [--tab N] [--json]      walnut browser guide: how to use it (guide more: the rest)',
  'Start here (a read takes 3 to 5 calls; every step says what it changed):',
  '  open <url> [--read [--max N]]     a tab in Walnut\'s agent window; --read prints its main text too (--max N: that many chars)',
  '  snapshot [--max N] [--all]        the controls on screen, a ref each (e12): 40 unless --max; --all: the whole page',
  '  click <ref> | --text <words> [--read [--max N]]   then says: went to <url>, opened tab N, or nothing changed',
  '  type [<ref>] <text> [--submit] [--clear]',
  '  text [<ref> | --selector css] [--max N] [--all]   the main content (no menus, header, footer); 4000 chars',
  '  find <words> [--role button] [--exact] [--limit N]   the best few matches, with refs',
  '  wait <text> | --url <part or /regex/> | --gone <text> [--ms N]   10 s unless --ms (up to 30000)',
  '  close [--discard]                 when you are done (--discard: lose unsent work)',
  '  e.g.  open https://example.com/issues --read;  click --text "Login fails" --read;  close',
  '  e.g.  open https://example.com/pricing --read --max 800      a short read: the first 800 characters of its main text',
  '  Two or more tabs, or subagents in the browser at once: every command names its tab with --tab N (open prints N).',
  'More:',
  '  status | tabs [--all] | take <tab> | navigate <url> | back       (tabs --all: every tab of the browser)',
  '  hover <ref> | --at X,Y | --text <words>;  press <key>;  select <ref> <value>;  fill-form <ref-or-label>=<value> ...',
  '  scroll [up|down|left|right|top|bottom] [<ref> | --at X,Y] [--amount N | --by PX]',
  '  click --at X,Y | click-label <N>;  type <text> --at X,Y [--slowly];  drag <ref|X,Y> <ref|X,Y> [--steps N]',
  '  screenshot [<file>] [--full] [--annotate];  zoom <X> <Y> <W> <H> [<file>]   (default: a .jpg in $WALNUT_TASK_DIR/shots)',
  '  upload <ref>|--selector <css> <file>...   (10 MB; --trusted --path P: a file on the browser\'s machine, any size)',
  '  downloads [--wait] [--ms N];  resize <width> <height> [--viewport]',
  '  fill-login [--item <id|name>] [--fresh-sign-in];  fill-code [--item <id|name>];  request-sign-in [<what>] [--site S]',
  '  open <url> --record;  network [--url part] [--method M] [--status 4xx] [--type XHR] [--limit N] [--include-static] [--stop]',
  '  network-body <id> [--max-chars N];  network-request-body <id>;  console [--level error] [--limit N]',
  '  dialog [read] | accept|dismiss [--text T];  evaluate <expression>   (a tab you opened)',
  '  Refs: e12, f3:e12 in a frame. --trusted / --no-trusted: real input or page events (guide more). --json: the whole result.',
  'Exit: 0 done; 1 refused or a choice to make (the person said no, a sign-in ended without their Done, not your tab, which tab or',
  '  login: the message lists them); 2 Walnut or the browser did not answer in time (run it again); 3 an error, a wait whose text or',
  '  address did not come included (look at the page: text or snapshot). A --read whose read failed exits with the',
  '  read\'s code, though the step itself was done.',
].join('\n')

export const BROWSER_EXIT = { ok: 0, refused: 1, timeout: 2, error: 3 } as const
/** The skill `walnut browser guide` prints. */
export const GUIDE_SKILL = 'walnut-browser'
/** Its reference file `walnut browser guide more` prints. */
export const GUIDE_MORE = 'more.md'

/** A skill's markdown without its front matter (the guide). */
export function guideText(body: unknown): string | undefined {
  const b = body as { skill?: { content?: unknown }; content?: unknown } | undefined
  const content = b?.skill?.content ?? b?.content
  if (typeof content !== 'string' || !content.trim()) return undefined
  return `${content.replace(/^---\n[\s\S]*?\n---\n+/, '').trim()}\n`
}

/** `unreachable`: no server answered at all (refused, not found): the call never ran, so it may be made again. */
export interface OpResult { ok: boolean; result?: unknown; message?: string; status?: number; code?: string; unreachable?: boolean }

/** Actions whose call only waits on the person's answer and does nothing in the page. */
const PURE_WAITS = new Set(['request_sign_in'])
export interface BrowserIo {
  call: (name: string, args: Record<string, unknown>) => Promise<OpResult>
  say: (line: string) => void
  out: (text: string) => void
  cwd: string
  env?: Record<string, string | undefined>
  now?: () => number
  /** The pause between calls while Walnut is away (tests); default a timer. */
  sleep?: (ms: number) => Promise<void>
}

export type ParsedBrowser =
  | { ok: true; op: 'browser' | 'browser_status' | 'skill_read' | 'api'; args: Record<string, unknown>; json: boolean; file?: string; upload?: string[]; guide?: true }
  | { ok: false; error: string; help?: true }

/** What a front end prints for a parse that did not give an action: help to stdout (exit 0), an error with the usage to stderr. */
export function browserParseOutcome(p: Extract<ParsedBrowser, { ok: false }>): { stdout?: string; stderr?: string; code: number } {
  return p.help ? { stdout: `${BROWSER_USAGE}\n`, code: BROWSER_EXIT.ok } : { stderr: `walnut browser: ${p.error}\n${BROWSER_USAGE}\n`, code: BROWSER_EXIT.error }
}

const REFS = /^(f\d+:)?e\d+$/
/** What an upload may carry in all: the server's own cap (act-args.ts), kept apart so the CLI loads no server code. */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024

export function parseBrowserArgv(argv: string[]): ParsedBrowser {
  const words: string[] = []
  const args: Record<string, unknown> = {}
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i]
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${w} needs a value`); return v }
    try {
      if (w === '--help' || w === '-h' || (w === 'help' && !words.length)) return { ok: false, error: 'help', help: true }
      if (w === '--json') json = true
      else if (w === '--tab') { const n = Number(val()); if (!Number.isInteger(n)) return { ok: false, error: '--tab takes a tab id' }; args.tab = n }
      else if (w === '--clear') args.clear = true
      else if (w === '--submit') args.submit = true
      else if (w === '--amount') args.amount = Number(val())
      else if (w === '--ms') args.ms = Number(val())
      else if (w === '--device') args.device = val()
      else if (w === '--all') args.all = true
      else if (w === '--full') args.full = true
      else if (w === '--exact') args.exact = true
      else if (w === '--trusted') args.trusted = true
      else if (w === '--no-trusted' || w === '--trusted=false') args.trusted = false
      else if (w === '--wait') args.wait = true
      else if (w === '--role') args.role = val()
      else if (w === '--limit') args.limit = Number(val())
      else if (w === '--by') args.by = Number(val())
      else if (w === '--gone') args.textGone = val()
      else if (w === '--url') args.url = val()
      else if (w === '--text') args.dialogText = val()
      else if (w === '--item') args.item = val()
      else if (w === '--request') args.request = val()
      else if (w === '--fresh-sign-in') args.fresh_sign_in = true
      else if (w === '--ref') args.ref = val()
      else if (w === '--selector') args.selector = val()
      else if (w === '--record') args.record = true
      else if (w === '--stop') args.stop = true
      else if (w === '--method') args.method = val()
      else if (w === '--status') { const v = val(); args.status = /^\d+$/.test(v) ? Number(v) : v }
      else if (w === '--type') args.type = val()
      else if (w === '--include-static') args.include_static = true
      else if (w === '--level') args.level = val()
      else if (w === '--max-chars') args.max_chars = Number(val())
      else if (w === '--viewport') args.viewport = true
      else if (w === '--annotate') args.annotate = true
      else if (w === '--all-frames') args.all_frames = true
      else if (w === '--read') args.read_text = true
      else if (w === '--max') { const n = Number(val()); if (!Number.isInteger(n) || n < 1) return { ok: false, error: '--max takes a whole number (characters for text, elements for snapshot)' }; args.max = n }
      else if (w === '--slowly') args.slowly = true
      else if (w === '--steps') args.steps = Number(val())
      else if (w === '--site') args.site = val()
      else if (w === '--discard') args.discard = true
      else if (w === '--file' || w === '--path') {
        const key = w === '--file' ? 'files' : 'paths'
        args[key] = [...((args[key] as string[] | undefined) ?? []), val()]
      }
      else if (w === '--at') {
        const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(val())
        if (!m) return { ok: false, error: '--at takes X,Y' }
        args.x = Number(m[1]); args.y = Number(m[2])
      } else if (w.startsWith('--')) return { ok: false, error: unknownOption(w, BROWSER_USAGE) }
      else words.push(w)
    } catch (err) { return { ok: false, error: (err as Error).message } }
  }
  const [verb, ...rest] = words
  if (!verb) return { ok: false, error: 'say what to do' }
  const one = (name: string) => { if (!rest[0]) throw new Error(`${verb} needs ${name}`); return rest[0] }
  // `--text` is the words of a click, hover or dialog; for wait, find and request-sign-in it is their
  // text, the same as the words after the verb. Any other verb never sends it on (the op refuses an
  // unknown key: 2026-11-16, `wait --text` failed on "Unrecognized key: dialogText").
  if (typeof args.dialogText === 'string' && !TEXT_FLAG_VERBS.has(verb)) {
    if (!TEXT_WORD_VERBS.has(verb)) return { ok: false, error: `${verb} takes no --text` }
    if (rest.length) return { ok: false, error: `${verb} takes its words once: after the verb or with --text, not both` }
    rest.push(args.dialogText)
    delete args.dialogText
  }
  try {
    switch (verb) {
      case 'status': return { ok: true, op: 'browser_status', args: {}, json }
      // The skill as plain text (a model reads its escaped JSON from skill_read otherwise); `guide more`
      // its reference file, the steps the short guide leaves out.
      case 'guide': return rest[0] === 'more'
        ? { ok: true, op: 'api', args: { method: 'GET', path: `/api/v1/skills/${GUIDE_SKILL}/references/${GUIDE_MORE}` }, json, guide: true }
        : { ok: true, op: 'skill_read', args: { dirName: GUIDE_SKILL }, json, guide: true }
      case 'drag': {
        const end = (w: string | undefined, name: string): Record<string, unknown> => {
          const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(w ?? '')
          if (m) return name === 'from' ? { x: Number(m[1]), y: Number(m[2]) } : { to_x: Number(m[1]), to_y: Number(m[2]) }
          if (w && REFS.test(w)) return name === 'from' ? { ref: w } : { to_ref: w }
          throw new Error(`drag takes where it starts and where it ends, each a ref (e12) or X,Y (drag e3 e9, drag 100,200 300,240)`)
        }
        return { ok: true, op: 'browser', args: { action: 'drag', ...end(rest[0], 'from'), ...end(rest[1], 'to'), ...args }, json }
      }
      case 'zoom': {
        const nums = rest.length && /^[\d.,-]+$/.test(rest[0]) && rest[0].includes(',') ? rest[0].split(',') : rest.slice(0, 4)
        const [x, y, w, h] = nums.map(Number)
        if (nums.length !== 4 || ![x, y, w, h].every(Number.isFinite)) return { ok: false, error: 'zoom takes the region: X Y WIDTH HEIGHT in CSS pixels (zoom 0 0 400 300)' }
        const file = rest[0]?.includes(',') ? rest[1] : rest[4]
        const png = !!file && /\.png$/i.test(file)
        return { ok: true, op: 'browser', args: { action: 'zoom', x, y, width: w, height: h, inline: true, ...(png ? { format: 'png' } : {}), ...args }, json, ...(file ? { file } : {}) }
      }
      case 'click-label': case 'click_label': {
        const n = Number(rest[0])
        if (!Number.isInteger(n) || n < 1) return { ok: false, error: 'click-label takes a number from screenshot --annotate' }
        return { ok: true, op: 'browser', args: { action: 'click_label', label: n, ...args }, json }
      }
      case 'tabs': case 'back': case 'close': case 'snapshot':
        return { ok: true, op: 'browser', args: { action: verb, ...args }, json }
      // `text e12` reads that element alone (as --ref does).
      case 'text':
        if (rest[0] && !REFS.test(rest[0])) return { ok: false, error: `text takes a ref (e12) from snapshot, or --selector css: not "${rest[0].slice(0, 40)}"` }
        return { ok: true, op: 'browser', args: { action: 'text', ...(rest[0] ? { ref: rest[0] } : {}), ...args }, json }
      case 'form-values': case 'form_values': return { ok: true, op: 'browser', args: { action: 'form_values', ...args }, json }
      case 'downloads': return { ok: true, op: 'browser', args: { action: 'downloads', ...args }, json }
      case 'fill-login': case 'fill_login': return { ok: true, op: 'browser', args: { action: 'fill_login', ...args }, json }
      case 'request-sign-in': case 'request_sign_in':
        return { ok: true, op: 'browser', args: { action: 'request_sign_in', ...args, ...(rest.length ? { text: rest.join(' ') } : {}) }, json }
      case 'fill-code': case 'fill_code': return { ok: true, op: 'browser', args: { action: 'fill_code', ...args }, json }
      case 'take': {
      const n = Number(rest[0] ?? args.tab)
      if (!Number.isInteger(n)) return { ok: false, error: 'take needs a tab id (tabs --all lists them)' }
      return { ok: true, op: 'browser', args: { action: 'take', ...args, tab: n }, json }
    }
      case 'find':
        if (!rest.length) return { ok: false, error: 'find needs the text' }
        return { ok: true, op: 'browser', args: { action: 'find', text: rest.join(' '), ...args }, json }
      case 'hover': case 'click': {
        // --text: the words of what to click (dialog's --text is a prompt's answer).
        const { dialogText, ...a } = args
        if (a.x === undefined && !rest[0] && !a.ref && typeof dialogText !== 'string') return { ok: false, error: `${verb} needs a ref (e12), --at X,Y or --text <words>` }
        return { ok: true, op: 'browser', args: { action: verb, ...(rest[0] ? { ref: rest[0] } : {}), ...(typeof dialogText === 'string' && !rest[0] && a.x === undefined ? { text: dialogText } : {}), ...a }, json }
      }
      case 'fill-form': case 'fill_form': {
        const fields = rest.map((pair) => {
          const i = pair.indexOf('=')
          if (i <= 0) throw new Error(`fill-form takes <ref-or-label>=<value>, not "${pair}"`)
          const k = pair.slice(0, i)
          return { ...(REFS.test(k) ? { ref: k } : { label: k }), value: pair.slice(i + 1) }
        })
        if (!fields.length) return { ok: false, error: 'fill-form needs <ref-or-label>=<value> pairs' }
        return { ok: true, op: 'browser', args: { action: 'fill_form', fields, ...args }, json }
      }
      case 'upload': {
        // A file field the page hides is named by a CSS selector instead of a ref.
        const bySel = typeof args.selector === 'string' && typeof args.ref !== 'string'
        const ref = bySel ? undefined : typeof args.ref === 'string' ? args.ref : rest[0]
        const files = [...(bySel || typeof args.ref === 'string' ? rest : rest.slice(1)), ...((args.files as string[] | undefined) ?? [])]
        const { files: _f, ...a } = args
        if (!bySel && (!ref || !REFS.test(ref))) return { ok: false, error: 'upload needs the ref of the file field (e5), or --selector <css> for one the page hides' }
        if (!files.length && !a.paths) return { ok: false, error: 'upload needs a file' }
        return { ok: true, op: 'browser', args: { action: 'upload', ...a, ...(ref ? { ref } : {}) }, json, ...(files.length ? { upload: files } : {}) }
      }
      case 'network': return { ok: true, op: 'browser', args: { action: 'network', ...args }, json }
      case 'console': return { ok: true, op: 'browser', args: { action: 'console', ...args }, json }
      case 'network-body': case 'network_body': case 'network-request-body': case 'network_request_body':
        return { ok: true, op: 'browser', args: { action: verb.includes('request') ? 'network_request_body' : 'network_body', request_id: one('a request id (network lists them)'), ...args }, json }
      case 'resize': {
        const m = rest.length === 1 ? /^(\d+)x(\d+)$/i.exec(rest[0]) : null
        const [w, h] = m ? [m[1], m[2]] : rest
        if (!/^\d+$/.test(w ?? '') || !/^\d+$/.test(h ?? '')) return { ok: false, error: 'resize takes a width and a height (resize 1280 900)' }
        return { ok: true, op: 'browser', args: { action: 'resize', width: Number(w), height: Number(h), ...args }, json }
      }
      case 'dialog': {
        if (!rest[0] || rest[0] === 'read') { const { dialogText: _d, ...a } = args; return { ok: true, op: 'browser', args: { action: 'dialog', read: true, ...a }, json } }
        if (rest[0] !== 'accept' && rest[0] !== 'dismiss') return { ok: false, error: 'dialog takes read, accept or dismiss' }
        const { dialogText, ...a } = args
        return { ok: true, op: 'browser', args: { action: 'dialog', accept: rest[0] === 'accept', ...(typeof dialogText === 'string' ? { text: dialogText } : {}), ...a }, json }
      }
      case 'evaluate': case 'eval':
        if (!rest.length) return { ok: false, error: 'evaluate needs an expression' }
        return { ok: true, op: 'browser', args: { action: 'evaluate', expression: rest.join(' '), ...args }, json }
      case 'open': return { ok: true, op: 'browser', args: { action: 'open', url: one('a URL'), ...args }, json }
      case 'navigate': case 'go': return { ok: true, op: 'browser', args: { action: 'navigate', url: one('a URL'), ...args }, json }
      case 'type': {
        if (!rest.length) return { ok: false, error: 'type needs the text' }
        const ref = rest.length > 1 && REFS.test(rest[0]) ? rest[0] : undefined
        const text = (ref ? rest.slice(1) : rest).join(' ')
        return { ok: true, op: 'browser', args: { action: 'type', ...(ref ? { ref } : {}), text, ...args }, json }
      }
      case 'select':
        if (rest.length < 2) return { ok: false, error: 'select needs a ref and a value' }
        return { ok: true, op: 'browser', args: { action: 'select', ref: rest[0], value: rest.slice(1).join(' '), ...args }, json }
      case 'press': return { ok: true, op: 'browser', args: { action: 'press', key: one('a key'), ...args }, json }
      case 'scroll': {
        const a: Record<string, unknown> = { action: 'scroll', ...args }
        // In any order: a direction or top/bottom, and a ref (with a direction, that box scrolls).
        for (const w of rest.slice(0, 2)) {
          if (['up', 'down', 'left', 'right'].includes(w)) a.direction = w
          else if (w === 'top' || w === 'bottom') a.to = w
          else if (!a.ref) a.ref = w
        }
        return { ok: true, op: 'browser', args: a, json }
      }
      case 'wait':
        if (!rest.length && args.ms === undefined && args.textGone === undefined && args.url === undefined) return { ok: false, error: 'wait needs text, --gone, --url or --ms N' }
        return { ok: true, op: 'browser', args: { action: 'wait', ...(rest.length ? { text: rest.join(' ') } : {}), ...args }, json }
      case 'screenshot': {
        // A file named .png asks the browser for a PNG; anything else is a JPEG (smaller).
        const png = !!rest[0] && /\.png$/i.test(rest[0])
        return { ok: true, op: 'browser', args: { action: 'screenshot', inline: true, ...(png ? { format: 'png' } : {}), ...args }, json, ...(rest[0] ? { file: rest[0] } : {}) }
      }
    }
  } catch (err) { return { ok: false, error: (err as Error).message } }
  return { ok: false, error: `unknown action ${verb}` }
}

/** The verbs that read `--text` themselves. */
const TEXT_FLAG_VERBS = new Set(['click', 'hover', 'dialog'])
/** The verbs whose words `--text` can give instead. */
const TEXT_WORD_VERBS = new Set(['wait', 'find', 'request-sign-in', 'request_sign_in'])

const REFUSED = new Set(['window_hidden', 'input_dropped', 'site_denied', 'not_your_tab', 'test_run', 'which_tab', 'person_is_here', 'trusted_off', 'denied', 'agents_off', 'agent_never', 'which_login', 'other_site', 'agents_tab_only', 'site_open_in_person_tab', 'not_agent_opened', 'filled_here', 'request_site_not_allowed', 'recording_cancelled', 'person_window', 'person_driving', 'path_not_allowed', 'file_access_off', 'file_not_found'])

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json', '.html': 'text/html', '.zip': 'application/zip',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.md': 'text/markdown', '.svg': 'image/svg+xml',
}

/** A bigger file goes by its path on the browser's machine, which reads it there. */
const BIG_UPLOAD = `the files come to more than ${UPLOAD_MAX_BYTES / 1024 / 1024} MB. A bigger file on the browser's machine goes by its path: `
  + 'upload --selector <css> --trusted --path <its full path> (a file this task did not download waits for the person\'s yes)'

/** The files of an upload, read here (the CLI runs where the agent works) and sent as base64. */
function readUpload(paths: string[], cwd: string): { files: Array<{ name: string; type: string; base64: string }> } | { error: string } {
  const files: Array<{ name: string; type: string; base64: string }> = []
  let total = 0
  for (const p of paths) {
    const file = path.resolve(cwd, p)
    let buf: Buffer
    // Sized before it is read: a screen recording of a few hundred MB is never loaded to be refused.
    try { total += fs.statSync(file).size } catch (err) { return { error: `cannot read ${p}: ${(err as Error).message}` } }
    if (total > UPLOAD_MAX_BYTES) return { error: BIG_UPLOAD }
    try { buf = fs.readFileSync(file) } catch (err) { return { error: `cannot read ${p}: ${(err as Error).message}` } }
    files.push({ name: path.basename(file), type: MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', base64: buf.toString('base64') })
  }
  return { files }
}

/** Where a screenshot goes when no file is named. */
function defaultShot(io: BrowserIo): string {
  const dir = io.env?.WALNUT_TASK_DIR ? path.join(io.env.WALNUT_TASK_DIR, 'shots') : io.cwd
  return path.join(dir, `browser-${new Date(io.now?.() ?? Date.now()).toISOString().replace(/[:.]/g, '-')}.jpg`)
}

export async function runBrowser(p: Extract<ParsedBrowser, { ok: true }>, io: BrowserIo): Promise<number> {
  const now = io.now ?? Date.now
  const deadline = now() + 10 * 60_000
  // While it waits on the person (2026-11-20: a restart ended a sign-in wait). Every ask is kept
  // across a restart (core/kept-asks.ts). For an upload, a step that buys or sends, a site, a new
  // sign-in or a fill, this command resumes only when the restart falls between polls or the call
  // never reached the server (refused, not found): it is made again with the same request until
  // the deadline. A call cut mid-poll (a reset, a timeout, 504 browser_timeout) may have acted
  // already, so it ends the command, and the agent's next call with the same request id picks up
  // the same ask. request_sign_in does nothing in the page and waits through either.
  const pureWait = PURE_WAITS.has(String(p.args.action))
  const away = waitThroughRestart({ who: 'walnut browser', say: io.say, now, deadline, ...(io.sleep ? { sleep: io.sleep } : {}) })
  let told = false
  let request: string | undefined
  // The ask waits until the person answers (approvals/store.ts `untilBack`): until when.
  let openUntil: string | undefined
  // This command gives up after its 10 minutes; an ask open until they answer stays open (2026-11-26).
  const noAnswer = () => openUntil
    ? `walnut browser: no answer in 10 minutes. The ask stays open until they answer: end your turn with one plain sentence on what you wait for, never the agent-ack line. Walnut tells this session the answer; then run this same command again to go on. Do not ask again, in chat or anywhere else.`
    : 'walnut browser: no answer in 10 minutes'
  let upload: Record<string, unknown> = {}
  if (p.upload?.length) {
    const u = readUpload(p.upload, io.cwd)
    if ('error' in u) { io.say(`walnut browser: ${u.error}`); return BROWSER_EXIT.error }
    upload = { files: u.files }
  }
  for (;;) {
    const r = await io.call(p.op, { ...p.args, ...upload, ...(told ? { wait_ms: 25_000 } : {}), ...(request ? { request } : {}) })
    if (!r.ok && told && (r.unreachable === true || (pureWait && !definiteRefusal(r)))) {
      await away.lost(r.message)
      // The pause stops at the deadline, so the deadline itself ends the wait.
      if (now() >= deadline) { io.say(noAnswer()); return BROWSER_EXIT.timeout }
      continue
    }
    if (!r.ok) {
      io.say(`walnut browser: ${r.message ?? 'failed'}`)
      return exitOf(r.code)
    }
    away.answered()
    // A page's answer comes framed (page-frame.ts): read its fields with the frames off, and print
    // its words in one frame. `--json` prints the answer as it came, page strings still framed.
    const raw = (r.result ?? {}) as Record<string, unknown>
    const { fields: body, from: pageFrom } = p.op === 'browser' ? readPageAnswer(raw) : { fields: raw, from: undefined }
    if (p.guide) {
      if (p.json) { io.out(JSON.stringify(raw, null, 2) + '\n'); return BROWSER_EXIT.ok }
      const text = guideText(body)
      if (!text) { io.say(`walnut browser: Walnut has no ${GUIDE_SKILL} skill to print`); return BROWSER_EXIT.error }
      io.out(text)
      return BROWSER_EXIT.ok
    }
    if (body.status === 'needs_ok') {
      // Every wait names its ask: the next calls name it too (after a restart as well).
      if (typeof body.request === 'string') request = body.request
      if (body.untilBack === true && typeof body.expiresAt === 'string') openUntil = body.expiresAt
      // What it waits for, in the server's words, and how long this command waits.
      if (!told) {
        const why = typeof body.error === 'string' ? body.error.replace(/[.\s]+$/, '')
          : request ? 'Waiting for the person to approve the sign-in (a notification on their Mac and phone)' : `Waiting for the person to let agents use ${body.site} (a notification on their Mac and phone)`
        io.say(`${clause(why)}. This command waits up to 10 minutes for their answer...`)
      }
      told = true
      if (now() > deadline) { io.say(noAnswer()); return BROWSER_EXIT.timeout }
      continue
    }
    // A sign-in ask that ended: how, in Walnut's own words (the op's `next`: page-frame.ts keeps it and
    // `signIn` outside the frame), printed outside the frame too, with the tab's address and title
    // framed under them. Only the person's yes (done, ready) is an "ok" and exits 0: `request-sign-in
    // && next-step` does not go on after a tab that closed before their Done.
    if (p.args.action === 'request_sign_in' && typeof body.signIn === 'string') {
      const yes = endedWithTheirYes(body.signIn)
      const code = yes ? BROWSER_EXIT.ok : BROWSER_EXIT.refused
      if (p.json) { io.out(JSON.stringify(raw, null, 2) + '\n'); return code }
      const head = body.signIn === 'done' ? 'ok' : body.signIn === 'ready' ? 'ready' : 'not signed in'
      const words = typeof body.next === 'string' && body.next ? body.next : endWords(body.signIn, { ...(typeof body.tab === 'number' ? { tab: body.tab } : {}) })
      const page = [typeof body.url === 'string' ? body.url : '', typeof body.title === 'string' ? `"${body.title}"` : ''].filter(Boolean).join('  ')
      io.out(`${head}${typeof body.tab === 'number' ? `  tab ${body.tab}` : ''}\n${words}\n${page ? `${framePageText(pageFrom, page)}\n` : ''}`)
      return code
    }
    // The step's page waits for the person, or this close ended their open ask: Walnut's own words,
    // printed after whatever the step printed and outside its frame (`--json` carries them as `next`).
    // On stdout, where the ended ask's words go too: agents often drop this command's stderr.
    const person = p.op === 'browser' && !p.json ? personWords(body, p.args.tab) : ''
    if ((p.args.action === 'screenshot' || p.args.action === 'zoom') && typeof body.image === 'string') {
      const m = /^data:image\/(\w+);base64,(.+)$/.exec(body.image)
      if (!m) { io.say('walnut browser: the browser sent no image'); return BROWSER_EXIT.error }
      // The file's name says what is in it: an older extension sends a JPEG even when a PNG was asked.
      const ext = m[1] === 'png' ? '.png' : '.jpg'
      let file = path.resolve(io.cwd, p.file ?? defaultShot(io).replace(/\.jpg$/, () => ext))
      const named = path.extname(file).toLowerCase()
      if (named !== ext && !(ext === '.jpg' && named === '.jpeg')) {
        file = file.slice(0, file.length - named.length) + ext
        io.say(`walnut browser: the browser sent a ${ext === '.png' ? 'PNG' : 'JPEG'}, so it is saved as ${path.basename(file)}`)
      }
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, Buffer.from(m[2], 'base64'))
      delete body.image
      const { image: _image, ...shown } = raw
      const labels = labelLines(body)
      if (p.json) io.out(JSON.stringify({ ...shown, file }, null, 2) + '\n')
      else io.out(`${file}\n${pageFrom && labels ? `${framePageText(pageFrom, labels.trimEnd())}\n` : labels}`)
      if (person) io.out(`${person}\n`)
      return BROWSER_EXIT.ok
    }
    // A step done whose --read failed is not all done: the read's own code (2026-11-11, a review:
    // `open --read` on a tab closed meanwhile read nothing and exited 0, so a cheap model took it as read).
    const read = body.page_text as { error?: unknown; code?: string } | undefined
    const code = read && typeof read.error === 'string' ? exitOf(read.code) : BROWSER_EXIT.ok
    if (p.json) { io.out(JSON.stringify(raw, null, 2) + '\n'); return code }
    io.out(framePageText(pageFrom, render(p.args.action as string | undefined, body)) + '\n')
    if (person) io.out(`${person}\n`)
    return code
  }
}

/** A sign-in ask's id (sign-in-ask.ts): the only form of one this command prints as an argument. */
const ASK_ID = /^si-[0-9a-f-]{36}$/

/**
 * Walnut's own words on a step whose page waits for the person (`hand_off`: it asks for a passkey,
 * or refuses a sign-in from this browser) or during which their open ask ended (`ended_ask`): the
 * op's `next`, which is outside the page frame (ops/browser.ts), then the same wait as a command.
 * Nothing is lifted out of the frame: from a server older than these words `next` is the bare step.
 * (2026-12-20: every step printed only the page, so an agent driving by this command was never
 * told its page waited for the person's passkey.)
 */
export function personWords(b: Record<string, unknown>, askedTab?: unknown): string {
  const off = b.hand_off !== null && typeof b.hand_off === 'object' ? b.hand_off as { request?: unknown } : undefined
  const ended = b.ended_ask !== null && typeof b.ended_ask === 'object'
  if ((!off && !ended) || b.ready === true || typeof b.next !== 'string' || !b.next) return ''
  const tab = typeof b.tab === 'number' ? b.tab : typeof askedTab === 'number' ? askedTab : undefined
  // The ask Walnut already made, by its id: without it a wait that starts after the person finished would ask them again.
  const request = typeof off?.request === 'string' && ASK_ID.test(off.request) ? ` --request ${off.request}` : ''
  const wait = off ? `\nAs a command: walnut browser request-sign-in${tab === undefined ? '' : ` --tab ${tab}`}${request} (it waits for the person, then prints how the ask ended).` : ''
  return `${b.next}${wait}`
}

/** The exit code of a failure's code (BROWSER_USAGE says what each means). */
function exitOf(code: string | undefined): number {
  return code && REFUSED.has(code) ? BROWSER_EXIT.refused : code === 'browser_timeout' || code === 'outward_expired' ? BROWSER_EXIT.timeout : BROWSER_EXIT.error
}

/** The numbered elements of an annotated screenshot, one a line (click-label N clicks one). */
function labelLines(b: Record<string, unknown>): string {
  const l = (b.labels as Array<{ label: number; ref: string; role: string; name: string }> | undefined) ?? []
  return l.map((x) => `${x.label}  [${x.ref}] ${x.role} "${x.name}"\n`).join('') + (typeof b.note === 'string' && l.length ? `${b.note}\n` : '')
}

/** What a person (or an agent in a shell) reads. */
function render(action: string | undefined, b: Record<string, unknown>): string {
  if (!action) {
    const browsers = ((b.browsers as Array<{ label: string; browser: string; caps?: string[] }> | undefined) ?? [])
      .map((x) => ({ ...x, label: x.caps?.includes('handed-tabs-only') ? `${x.label} (only the tab the person handed over)` : x.label }))
    const sites = (b.sites as Array<{ site: string }> | undefined) ?? []
    return [
      browsers.length ? `Connected: ${browsers.map((x) => x.label).join(', ')}` : noBrowserLine(b.gone as GoneBrowser | undefined, (b as { wakes?: unknown }).wakes === true),
      b.mode === 'any' ? 'Sites: any' : `Sites: a new one asks the person first; allowed: ${sites.map((s) => s.site).join(', ') || 'none yet'}`,
    ].join('\n')
  }
  if (action === 'tabs') {
    const tabs = (b.tabs as Array<{ id: number; url?: string; title?: string; active?: boolean; owner?: string }> | undefined) ?? []
    if (b.all) return tabs.map((t) => `${t.id}  [${t.owner ?? 'person'}${t.active ? ', on screen' : ''}]  ${t.title ?? ''}  ${t.url ?? ''}`).join('\n') || 'No tabs.'
    return tabs.length ? tabs.map((t) => `${t.id}  ${t.title ?? ''}  ${t.url ?? ''}`).join('\n') : 'No tab of this task (open one).'
  }
  if (action === 'find') {
    const m = (b.matches as Array<{ ref: string; role: string; name: string; text: string }> | undefined) ?? []
    const more = Number(b.count ?? m.length) - m.length
    const lead = typeof b.by_words === 'string' ? `Nothing has those words together; controls named with "${b.by_words}":\n` : ''
    return m.length ? lead + m.map((x) => `[${x.ref}] ${x.role} "${x.name}"${x.text && x.text !== x.name ? `  ${x.text.slice(0, 100)}` : ''}`).join('\n') + (more > 0 ? `\n… ${more} more match(es): --limit N, or --role button / --exact to narrow` : '') : 'Nothing found.'
  }
  if (action === 'form_values') {
    const f = (b.fields as Array<{ ref: string; label: string; type: string; value: string; checked?: boolean; name?: string }> | undefined) ?? []
    return f.length ? f.map((x) => `[${x.ref}] ${x.type} "${x.label}"${x.name ? ` name=${x.name}` : ''}${x.checked !== undefined ? (x.checked ? ' checked' : ' unchecked') : ` = "${x.value}"`}`).join('\n') : 'No fields.'
  }
  if (action === 'downloads') {
    const d = (b.downloads as Array<{ filename: string; state: string; bytes: number; url: string }> | undefined) ?? []
    const f = b.finished as { filename?: string } | undefined
    return `${f ? `Finished: ${f.filename}\n` : ''}${d.map((x) => `${x.state}  ${x.bytes} bytes  ${x.filename || x.url}`).join('\n') || 'No downloads of this task.'}`
  }
  if (action === 'evaluate') return b.json !== undefined ? String(b.json) : JSON.stringify(b.value)
  if (action === 'network') {
    if (b.stopped !== undefined) return b.stopped ? 'Stopped recording.' : 'This tab was not recording.'
    const reqs = (b.requests as Array<{ id: string; status?: number; method: string; type?: string; ms?: number; url: string; failed?: string }> | undefined) ?? []
    const head = `${reqs.length} of ${String(b.matched ?? reqs.length)} matching, ${String(b.total ?? reqs.length)} recorded since ${String(b.since ?? '?')}${typeof b.note === 'string' ? `\n${b.note}` : ''}`
    return [head, ...reqs.map((r) => `${r.id}  ${r.failed ? `failed (${r.failed})` : r.status ?? '...'}  ${r.method}  ${r.type ?? ''}  ${r.ms !== undefined ? `${r.ms} ms` : ''}  ${r.url}`)].join('\n')
  }
  if (action === 'console') {
    const m = (b.messages as Array<{ level: string; text: string; where?: string }> | undefined) ?? []
    const head = `${m.length} of ${String(b.total ?? m.length)} since ${String(b.since ?? '?')}${typeof b.note === 'string' ? `\n${b.note}` : ''}`
    return [head, ...m.map((x) => `[${x.level}] ${x.text}${x.where ? `  (${x.where})` : ''}`)].join('\n')
  }
  // A body as it came (base64 for bytes, said once on stderr would be lost: a note line ends it).
  if (action === 'network_body' || action === 'network_request_body') {
    return `${String(b.body ?? '')}${b.cut ? `\n[cut at ${String((b.body as string | undefined)?.length ?? 0)} of ${String(b.length)} characters: --max-chars reads more]` : ''}${b.base64 ? '\n[the body is base64]' : ''}`
  }
  if (action === 'resize') {
    const v = (b.viewport ?? {}) as { width?: number; height?: number }
    return `ok  window ${String(b.width ?? '?')}x${String(b.height ?? '?')}, page ${String(v.width ?? '?')}x${String(v.height ?? '?')}`
  }
  if (action === 'dialog' && b.open !== undefined) {
    const d = b.dialog as { type?: string; message?: string; default_prompt?: string } | undefined
    return b.open && d ? `${d.type ?? 'dialog'}: ${d.message ?? ''}${d.default_prompt !== undefined ? `\n(prompt box holds: ${d.default_prompt})` : ''}` : String(b.note ?? 'No dialog open.')
  }
  if (b.dialog && typeof b.dialog === 'object') {
    const d = b.dialog as { type?: string; message?: string }
    // A leave the page's "Leave site?" holds up (agent-leave.ts): still on the page.
    if (d.type === 'beforeunload') return `not yet: the page asks "${d.message ?? 'Leave site?'}" and you are still on it\n(dialog dismiss stays; dialog accept leaves and loses those changes)`
    return `ok, and it opened a ${d.type ?? 'dialog'}: ${d.message ?? ''}\n(dialog accept [--text T] or dialog dismiss answers it)`
  }
  if (action === 'snapshot') return typeof b.snapshot === 'string' ? b.snapshot : JSON.stringify(b)
  if (action === 'text') {
    // --all-frames: each frame's text under its own heading (the text is in `frames` only).
    if (Array.isArray(b.frames) && typeof b.text !== 'string') {
      return (b.frames as Array<{ frame?: string; url?: string; text?: string; left_out?: string }>)
        .map((f) => `== ${f.frame === 'top' ? 'the page' : `frame ${f.frame}`}${f.url ? ` (${f.url})` : ''} ==\n${f.left_out ? `left out: ${f.left_out}` : f.text ?? ''}`).join('\n\n')
    }
    return typeof b.text === 'string' ? b.text : ''
  }
  if (action && ACT_WORDS[action] && typeof b.where !== 'string') return actLine(action, b) + readLines(b)
  const where = [typeof b.tab === 'number' ? `tab ${b.tab}` : '', typeof b.url === 'string' ? b.url : '', typeof b.title === 'string' ? `"${b.title}"` : ''].filter(Boolean).join('  ')
  // Which window and tab, and the person's own tabs on the site (where-words.ts), each on a line of its own.
  if (typeof b.where === 'string') {
    const theirs = typeof b.person_tabs_note === 'string' ? `\n${b.person_tabs_note}` : ''
    const rec = b.recording === true ? '\nRecording its requests and console (network, console).' : b.record_refused ? `\nNot recording: ${(b.record_refused as { message?: string }).message ?? ''}` : ''
    return `ok  ${b.where}${theirs}${rec}${typeof b.note === 'string' ? `\n${b.note}` : ''}${readLines(b)}`
  }
  const opened = b.opened as { tab?: number; url?: string } | undefined
  const also = opened && typeof opened.tab === 'number' ? `\nOpened a new tab: ${opened.tab}  ${opened.url ?? ''} (this task's too: --tab ${opened.tab})` : ''
  return `ok${where ? `  ${where}` : ''}${also}${typeof b.note === 'string' ? `\n${b.note}` : ''}`
}

/** What each acting step did, from its answer. */
const ACT_WORDS: Record<string, (b: Record<string, unknown>) => string> = {
  click: (b) => `clicked ${String(b.clicked ?? '')}`,
  hover: (b) => `hovered ${String(b.hovered ?? '')}`,
  type: (b) => `typed ${String(b.typed ?? '')}`,
  press: (b) => `pressed ${String(b.pressed ?? '')}`,
  select: (b) => `selected "${String(b.selected ?? '')}"`,
  scroll: (b) => `scrolled ${String(b.scrolled ?? '')}`,
  fill_form: (b) => `filled ${(b.filled as unknown[] | undefined)?.length ?? 0} field(s)`,
  drag: (b) => `dragged ${String(b.dragged ?? '')}`,
  upload: (b) => `uploaded ${(b.uploaded as unknown[] | undefined)?.length ?? 0} file(s) into ${String(b.into ?? 'the field')}`,
}

/**
 * One line for an acting step: what it did and what changed (agent-change.ts in the extension),
 * then why real input did not do it when it did not, and a new tab or a match it chose.
 */
function actLine(action: string, b: Record<string, unknown>): string {
  const did = ACT_WORDS[action](b).replace(/\s+$/, '')
  // A typed text that submits says what its Enter did after what was typed; a pressed Enter says it once.
  const said = typeof b.changed === 'string' ? (action === 'press' ? b.changed.replace(/^Enter:? /, '') : b.changed) : undefined
  const changed = said === undefined ? '' : action === 'type' && /^Enter\b/.test(said) ? `; ${said}` : `: ${said}`
  // An older extension says nothing of what changed: the address it is at, as before.
  const tab = typeof b.tab === 'number' ? `  [tab ${b.tab}${!changed && typeof b.url === 'string' ? ` at ${b.url}` : ''}]` : ''
  const lines = [`ok  ${did}${changed}${tab}`]
  const m = b.matched as { ref?: string; of?: number } | undefined
  if (m?.ref && (m.of ?? 1) > 1) lines.push(`(the best of ${m.of} matches, ${m.ref})`)
  if (b.trusted === false && typeof b.why === 'string') lines.push(`(trusted false: ${b.why})`)
  const opened = b.opened as { tab?: number; url?: string } | undefined
  if (opened && typeof opened.tab === 'number' && !String(b.changed ?? '').startsWith('opened')) lines.push(`Opened a new tab: ${opened.tab}  ${opened.url ?? ''} (this task's too: --tab ${opened.tab})`)
  if (b.changed === 'nothing changed on the page') lines.push('(no change in its text, fields, scroll or address: nothing to wait for; snapshot to check before acting again)')
  if (typeof b.note === 'string') lines.push(b.note)
  return lines.join('\n')
}

/** The page's text read in the same call (`--read`). */
function readLines(b: Record<string, unknown>): string {
  const t = b.page_text as { text?: string; scope?: string; error?: string; tab?: number } | undefined
  if (!t) return ''
  if (typeof t.error === 'string') return `\nThe step was done, but its page was not read: ${t.error}`
  return `\n\n${t.scope ? `== ${t.scope} ==\n` : ''}${t.text ?? ''}`
}
