/**
 * The leader's calls to a backend's pod controller (src/pods/protocol.ts): an HTTP request to the
 * loopback of the controller's host, over the pooled daemon link (`http.request`), with the
 * backend's token. Every call has a deadline and ends in the answer or a PodsError.
 */
import { DEFAULT_CONTROLLER_PORT, PodsError, type PodsErrorCode, type PodsStatus, type FileUrlRequest, type PodView, type SaveUrl, type SaveUrlRequest } from '../../pods/protocol.js'
import type { PodBackendConfig } from './types.js'
import { DEFAULT_IDLE_SLEEP_MIN, podTokenFile } from './config.js'
import { planLinkEnd } from '../hosts/planned-link-end.js'

const CALL_MS = 20_000

/** The controller was not reached at all: the link to its host is down. Every call but `close` may be asked again. */
export class ControllerAwayError extends PodsError {}

export interface PodsClient {
  status(): Promise<PodsStatus>
  open(name: string, req: { taskId: string; invite: string }): Promise<PodView>
  sleep(name: string): Promise<PodView>
  wake(name: string): Promise<PodView>
  recover(name: string): Promise<PodView>
  setAside(name: string): Promise<PodView>
  close(name: string): Promise<void>
  saveUrl(name: string, req: SaveUrlRequest): Promise<SaveUrl>
  fileUrl(sha256: string, req: FileUrlRequest): Promise<SaveUrl>
}

export type HttpOnHost = (host: string, req: { url: string; method: string; headers: Record<string, string>; body?: string; timeoutMs: number }) => Promise<{ status: number; body: string }>

/** A test's own transport and token. */
let override: { http: HttpOnHost; token: () => Promise<string> } | null = null
export function setPodsTransportForTest(o: typeof override): void { override = o }

const overLink: HttpOnHost = async (host, req) => {
  const { dialDaemon } = await import('../hosts/host-exec.js')
  const conn = await dialDaemon(host, CALL_MS, 'host-http-v1', 'reach the pod controller there')
  const reply = await conn.send('http.request', req as unknown as Record<string, unknown>, req.timeoutMs + 3_000) as { ok?: boolean; error?: string; status?: number; body?: unknown }
  if (reply.ok === false) throw new Error(reply.error ?? 'the controller did not answer')
  return { status: Number(reply.status ?? 0), body: typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {}) }
}

async function tokenOf(backend: string): Promise<string> {
  if (override) return override.token()
  const fs = await import('node:fs/promises')
  try { return (await fs.readFile(await podTokenFile(backend), 'utf8')).trim() } catch {
    throw new PodsError(401, 'unauthorized', `This machine has no token for the ${backend} pods (docs/reference/kubernetes-pods.md, Setting it up)`)
  }
}

export function podsClient(b: PodBackendConfig): PodsClient {
  const call = async <T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
    const token = await tokenOf(b.id)
    let answer: { status: number; body: string }
    try {
      answer = await (override?.http ?? overLink)(b.host, {
        url: `http://127.0.0.1:${b.port ?? DEFAULT_CONTROLLER_PORT}${path}`, method, timeoutMs: CALL_MS,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    } catch (err) {
      throw new ControllerAwayError(502, 'cluster', `The pod controller could not be reached: ${(err as Error).message}`)
    }
    let parsed: unknown
    try { parsed = JSON.parse(answer.body) } catch { throw new PodsError(502, 'cluster', `The pod controller answered ${answer.status} with no JSON`) }
    if (answer.status >= 200 && answer.status < 300) return parsed as T
    const e = parsed as { error?: string; code?: PodsErrorCode }
    throw new PodsError(answer.status, e.code ?? 'cluster', e.error ?? `The pod controller answered ${answer.status}`)
  }
  /** A call that stops the pod: its link goes with it, as planned. Not when the controller refused; with no answer it may be stopping. */
  const stops = async <T>(name: string, asked: () => Promise<T>): Promise<T> => {
    const undo = planLinkEnd(name)
    try { return await asked() } catch (err) {
      if (!(err instanceof ControllerAwayError)) undo()
      throw err
    }
  }
  const at = (name: string, what: string) => `/v1/pods/${encodeURIComponent(name)}/${what}`
  return {
    // The controller goes by the same minutes while this machine is away.
    status: () => call('GET', `/v1/pods?idle=${b.idle_sleep_minutes ?? DEFAULT_IDLE_SLEEP_MIN}`),
    open: (name, req) => call('POST', at(name, 'open'), req),
    sleep: (name) => stops(name, () => call('POST', at(name, 'sleep'), {})),
    wake: (name) => call('POST', at(name, 'wake'), {}),
    recover: (name) => call('POST', at(name, 'recover'), {}),
    setAside: (name) => stops(name, () => call('POST', at(name, 'set-aside'), { confirm: name })),
    saveUrl: (name, req) => call('POST', at(name, 'save-url'), req),
    fileUrl: (sha256, req) => call('POST', `/v1/files/${encodeURIComponent(sha256)}/url`, req),
    close: async (name) => { await stops(name, () => call('POST', at(name, 'close'), { confirm: name })) },
  }
}
