/**
 * The saved ask of `walnut approve --request-only`, read back by `walnut approve --approval <id>`.
 *
 * One file per approval, `<id>.json` in `${XDG_STATE_HOME:-~/.local/state}/open-walnut/approvals/`
 * (dir 0700, file 0600, written atomically): it holds the wait token, which only the asker may
 * hold, and what was asked (the what, the raw detail and its sha256, the single-use envelope), so a
 * resumed run can prove it is the same request. Files older than TOKEN_MAX_AGE_MS are swept on each run.
 * A blocking `walnut approve` saves its ask here too when the ask stays open until the person
 * answers, so the same command run again picks it up (findSavedAsk) instead of asking twice.
 * Node builtins only: the daemon bundles it (cli-core.ts).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface SavedApproval {
  id: string
  waitToken: string
  what: string
  /** The raw operation context of the ask (not the server's envelope). */
  detail?: string
  detailSha256: string
  singleUse: boolean
  createdAt: string
  expiresAt: string
  /** rec.detail as the server stored it, for a single-use ask: the envelope with its nonce. */
  envelope?: string
  /** It stays open until the person answers (store.ts untilBack): a rerun that stops leaves it open. */
  untilBack?: true
  /** The session the asking command ran in (WALNUT_SESSION_ID): only that session's run picks it up. */
  session?: string
}

/** Past the longest an ask is kept open (store.ts OPEN_MS, 30 days), with a day to spare. */
export const TOKEN_MAX_AGE_MS = 31 * 24 * 60 * 60_000

const ID_RE = /^apr-[A-Za-z0-9_-]+$/

export function isApprovalId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 80 && ID_RE.test(id)
}

export function sha256Hex(text: string | undefined): string {
  return crypto.createHash('sha256').update(text ?? '', 'utf8').digest('hex')
}

/**
 * The proof an asking command sends with an ask that takes the place of an earlier one of its own
 * (cli-ask-again.ts: the leader went away mid-wait and the box that leads meanwhile said to ask
 * again; core/approvals/supersedes.ts reads it). Made from the earlier ask's wait token through the
 * hash the store keeps of it (types.ts waitTokenHash), so the store that made the earlier ask can
 * check it. The proof itself is neither the token nor the stored hash: a box that only carries the
 * proof (the journal record of the new ask's state) reads no answer and spends nothing with it.
 *
 * Who can make it: whoever holds the token. That is the asking command, and every Walnut server
 * its waits pass through: each `approval_wait` carries the token in the clear through the host's
 * own Walnut server to the leader, and to the cloud companion while it leads the host (so before
 * asks were asked again too). The companion could therefore make this proof. It gains nothing by
 * it: the proof only withdraws the earlier ask, for the same asker and the same step, in favour of
 * an ask the companion keeps, and a box that leads a host already takes that host's asks and has
 * them answered in the leader's place, by design.
 */
export function supersedesProofOfHash(waitTokenHash: string): string {
  return sha256Hex(`walnut-supersedes-v1\0${waitTokenHash}`)
}

export function supersedesProofOf(waitToken: string): string {
  return supersedesProofOfHash(sha256Hex(waitToken))
}

export function tokenDir(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(os.homedir(), '.local', 'state')
  return path.join(state, 'open-walnut', 'approvals')
}

function fileOf(id: string, dir: string): string {
  if (!isApprovalId(id)) throw new Error(`not an approval id: ${JSON.stringify(id)}`)
  return path.join(dir, `${id}.json`)
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
}

export function saveToken(saved: SavedApproval, dir: string = tokenDir()): string {
  const file = fileOf(saved.id, dir)
  ensureDir(dir)
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  try {
    fs.writeFileSync(tmp, JSON.stringify(saved) + '\n', { mode: 0o600, flag: 'wx' })
    fs.chmodSync(tmp, 0o600)
    fs.renameSync(tmp, file)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch { /* never written */ }
    throw err
  }
  return file
}

/** The saved ask, or undefined when there is none (or it is not a well-formed one). */
export function loadToken(id: string, dir: string = tokenDir()): SavedApproval | undefined {
  const file = fileOf(id, dir)
  let raw: string
  try { raw = fs.readFileSync(file, 'utf8') } catch { return undefined }
  try {
    const v = JSON.parse(raw) as Partial<SavedApproval>
    if (v.id !== id || typeof v.waitToken !== 'string' || !v.waitToken || typeof v.what !== 'string'
      || typeof v.detailSha256 !== 'string' || typeof v.singleUse !== 'boolean'
      || typeof v.createdAt !== 'string' || typeof v.expiresAt !== 'string') return undefined
    if (v.detail !== undefined && typeof v.detail !== 'string') return undefined
    if (v.envelope !== undefined && typeof v.envelope !== 'string') return undefined
    if (v.session !== undefined && typeof v.session !== 'string') return undefined
    return v as SavedApproval
  } catch {
    return undefined
  }
}

/**
 * The newest saved ask of this same request still open by its own clock: the same what, the same
 * detail bytes and single-use flag, asked in this same session (or task terminal). Undefined when
 * none, and always for a run in no session: another terminal's ask would match it.
 */
export function findSavedAsk(
  want: { what: string; detail?: string; singleUse: boolean; session?: string; now: number }, dir: string = tokenDir(),
): SavedApproval | undefined {
  if (!want.session) return undefined
  let names: string[]
  try { names = fs.readdirSync(dir) } catch { return undefined }
  const sha = sha256Hex(want.detail)
  let best: SavedApproval | undefined
  for (const name of names) {
    const m = /^(apr-[A-Za-z0-9_-]+)\.json$/.exec(name)
    if (!m || !isApprovalId(m[1])) continue
    const s = loadToken(m[1], dir)
    if (!s || !s.untilBack || s.what !== want.what || s.detailSha256 !== sha || s.singleUse !== want.singleUse) continue
    if (s.session !== want.session) continue
    const ends = Date.parse(s.expiresAt)
    if (!Number.isFinite(ends) || ends <= want.now) continue
    if (!best || s.createdAt > best.createdAt) best = s
  }
  return best
}

export function removeToken(id: string, dir: string = tokenDir()): void {
  try { fs.unlinkSync(fileOf(id, dir)) } catch { /* already gone */ }
}

/** Removes saved asks (and stray temp files) last written more than TOKEN_MAX_AGE_MS ago. */
export function sweepTokens(dir: string = tokenDir(), now: number = Date.now()): number {
  let names: string[]
  try { names = fs.readdirSync(dir) } catch { return 0 }
  let removed = 0
  for (const name of names) {
    if (!/^apr-[A-Za-z0-9_-]+\.json(\.tmp-[0-9a-z-]+)?$/.test(name)) continue
    const file = path.join(dir, name)
    try {
      if (now - fs.statSync(file).mtimeMs > TOKEN_MAX_AGE_MS) { fs.unlinkSync(file); removed++ }
    } catch { /* raced with another run */ }
  }
  return removed
}
