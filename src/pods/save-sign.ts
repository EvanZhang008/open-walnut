/**
 * Upload and download addresses for one file of a pod's copy (protocol.ts SaveUrlRequest): an S3
 * request signed in its query (SigV4), good for a few minutes and that one file. The pod never sees
 * a credential; the controller gets its own from the cluster (EKS Pod Identity) or its environment.
 * Any store that takes SigV4 works: `endpoint` names one that is not AWS.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { awakeTimeoutSignal } from '../lib/awake-deadline.js'
import { FILE_SHA_RE, PodsError, SAVE_PARTS, type FileUrlRequest, type SaveUrl, type SaveUrlRequest } from './protocol.js'

/** `endpoint`: an S3-compatible store that is not AWS (https), with `{bucket}` in its host or not. */
export interface SaveConfig { bucket: string; region: string; prefix?: string; endpoint?: string }
interface Creds { id: string; secret: string; token?: string; until: number }

const EXPIRES_S = 15 * 60
const hmac = (key: crypto.BinaryLike, text: string) => crypto.createHmac('sha256', key).update(text).digest()
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** Pure: the signed address of one request. */
export function signedUrl(o: { method: 'PUT' | 'GET'; config: SaveConfig; key: string; creds: Omit<Creds, 'until'>; now: Date; expires?: number }): string {
  const { config: c, creds } = o
  // A store's address names the bucket as `{bucket}` in its host, or takes it as the first part of the path.
  const virtual = !c.endpoint || c.endpoint.includes('{bucket}')
  const base = new URL((c.endpoint ?? `https://{bucket}.s3.${c.region}.amazonaws.com`).replace('{bucket}', () => c.bucket))
  const path = `${base.pathname.replace(/\/+$/, '')}/${[...(virtual ? [] : [c.bucket]), ...o.key.split('/')].map(enc).join('/')}`
  const at = o.now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const scope = `${at.slice(0, 8)}/${c.region}/s3/aws4_request`
  const q: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'], ['X-Amz-Credential', `${creds.id}/${scope}`], ['X-Amz-Date', at],
    ['X-Amz-Expires', String(o.expires ?? EXPIRES_S)], ...(creds.token ? [['X-Amz-Security-Token', creds.token] as [string, string]] : []), ['X-Amz-SignedHeaders', 'host'],
  ]
  const query = q.map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join('&')
  const request = [o.method, path, query, `host:${base.host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', at, scope, crypto.createHash('sha256').update(request).digest('hex')].join('\n')
  const key = [c.region, 's3', 'aws4_request'].reduce((k, part) => hmac(k, part), hmac(`AWS4${creds.secret}`, at.slice(0, 8)))
  return `${base.protocol}//${base.host}${path}?${query}&X-Amz-Signature=${hmac(key, toSign).toString('hex')}`
}

export class SaveSigner {
  private creds: Creds | null = null
  constructor(private readonly config: SaveConfig, private readonly env: NodeJS.ProcessEnv = process.env, private readonly get: typeof fetch = fetch, private readonly now: () => number = Date.now) {
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket ?? '') || !/^[a-z0-9-]{2,32}$/.test(config.region ?? '')) throw new Error('save needs a bucket and a region')
    if (config.endpoint && new URL(config.endpoint).protocol !== 'https:') throw new Error('save.endpoint must be https')
  }

  private async credentials(): Promise<Creds> {
    if (this.creds && this.creds.until - this.now() > (EXPIRES_S + 60) * 1000) return this.creds
    const uri = this.env.AWS_CONTAINER_CREDENTIALS_FULL_URI
    if (!uri) {
      if (!this.env.AWS_ACCESS_KEY_ID || !this.env.AWS_SECRET_ACCESS_KEY) throw new PodsError(502, 'cluster', 'The controller has no credentials for the bucket')
      return { id: this.env.AWS_ACCESS_KEY_ID, secret: this.env.AWS_SECRET_ACCESS_KEY, ...(this.env.AWS_SESSION_TOKEN ? { token: this.env.AWS_SESSION_TOKEN } : {}), until: Infinity }
    }
    const file = this.env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE
    const res = await this.get(uri, { headers: file ? { authorization: fs.readFileSync(file, 'utf8').trim() } : {}, signal: awakeTimeoutSignal(10_000) })
    if (!res.ok) throw new PodsError(502, 'cluster', `The controller got no credentials for the bucket (${res.status})`)
    const c = await res.json() as { AccessKeyId: string; SecretAccessKey: string; Token?: string; Expiration?: string }
    this.creds = { id: c.AccessKeyId, secret: c.SecretAccessKey, ...(c.Token ? { token: c.Token } : {}), until: c.Expiration ? Date.parse(c.Expiration) : this.now() + 3_600_000 }
    return this.creds
  }

  async url(pod: string, req: SaveUrlRequest): Promise<SaveUrl> {
    if (!SAVE_PARTS.includes(req.part)) throw new PodsError(400, 'bad_request', 'part is talk or work')
    return this.sign(req.op, `${pod}/${req.part}.tgz`)
  }

  /** Beside the pods' own folders: a pod's name starts with `pod-`, so none is ever `files`. */
  async fileUrl(sha256: string, req: FileUrlRequest): Promise<SaveUrl> {
    if (!FILE_SHA_RE.test(sha256)) throw new PodsError(400, 'bad_request', 'A file is named by its SHA-256 (64 hex characters)')
    return this.sign(req.op, `files/${sha256}`)
  }

  private async sign(op: 'put' | 'get', name: string): Promise<SaveUrl> {
    if (op !== 'put' && op !== 'get') throw new PodsError(400, 'bad_request', 'op is put or get')
    const creds = await this.credentials()
    const now = new Date(this.now())
    const key = `${this.config.prefix ?? 'pods/'}${name}`
    return { url: signedUrl({ method: op === 'put' ? 'PUT' : 'GET', config: this.config, key, creds, now }), at: now.toISOString(), expiresAt: new Date(now.getTime() + EXPIRES_S * 1000).toISOString() }
  }
}
