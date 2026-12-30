/** The cluster's API, as a pod's own service account sees it: the few verbs a driver needs. */
import fs from 'node:fs'
import https from 'node:https'
import { PodsError } from './protocol.js'

export interface Kube {
  get<T>(path: string): Promise<T>
  post<T>(path: string, body: unknown): Promise<T>
  /** A merge patch. */
  patch<T>(path: string, body: unknown): Promise<T>
  /** Gone already counts as done. */
  del(path: string): Promise<void>
}

const SA = '/var/run/secrets/kubernetes.io/serviceaccount'

/** `dir` and `timeoutMs` are for tests: where the account's files are, and how long the cluster may stay silent. */
export function inClusterKube({ dir = SA, timeoutMs = 15_000 }: { dir?: string; timeoutMs?: number } = {}): Kube {
  const ca = fs.readFileSync(`${dir}/ca.crt`)
  const host = process.env.KUBERNETES_SERVICE_HOST
  const port = Number(process.env.KUBERNETES_SERVICE_PORT || 443)
  if (!host) throw new Error('Not in a cluster')
  const call = <T>(method: string, path: string, body?: unknown, type = 'application/json') => new Promise<T>((resolve, reject) => {
    const failed = (why: string) => reject(new PodsError(502, 'cluster', why))
    // The token on disk is renewed by the cluster: read each time.
    let token: string
    try { token = fs.readFileSync(`${dir}/token`, 'utf8').trim() } catch (e) { failed(`the service account's token could not be read: ${(e as Error).message}`); return }
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = https.request({ host, port, path, method, ca, timeout: timeoutMs, headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(data ? { 'content-type': type, 'content-length': data.length } : {}) } }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (c: Buffer) => parts.push(c))
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8')
        const status = res.statusCode ?? 0
        if (status >= 200 && status < 300) { try { resolve((text ? JSON.parse(text) : {}) as T) } catch { failed(`The cluster's answer (${status}) is not JSON`) } return }
        let message = text.slice(0, 300)
        try { message = (JSON.parse(text) as { message?: string }).message ?? message } catch { /* as it is */ }
        reject(status === 404 ? new PodsError(404, 'not_found', message) : new PodsError(502, 'cluster', `The cluster refused (${status}): ${message}`))
      })
      res.on('error', (e) => failed(`the cluster's answer broke off: ${e.message}`))
    })
    req.on('timeout', () => { failed(`the cluster did not answer in ${timeoutMs / 1000} s`); req.destroy() })
    req.on('error', (e) => failed(e.message))
    req.end(data)
  })
  return {
    get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), patch: (p, b) => call('PATCH', p, b, 'application/merge-patch+json'),
    del: async (p) => { try { await call('DELETE', p) } catch (err) { if (!(err instanceof PodsError && err.code === 'not_found')) throw err } },
  }
}
