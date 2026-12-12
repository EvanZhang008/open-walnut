/**
 * One reading of the bodies the approvals routes take, for the three places that read them: the
 * leader's own routes (approvals-v1.ts), its relay of a call on an ask the cloud companion keeps
 * (approvals-relay.ts), and the companion's door that takes that relay (bridge-approvals.ts). A
 * field read one way by a route and another way by the door behind it would let a call mean two
 * things on its way; here each is read once.
 */
import { APPROVAL_WAIT_MAX_MS, type ApprovalDecision, type ApprovalDeviceKind } from '../../core/approvals/types.js'

/** A text field: trimmed and cut to `max`, or undefined when it is not text or is empty. */
export function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
}

/** A text field as it is, or '' when it is not text (a store compares it and refuses an empty one itself). */
export function text(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

export const bodyOf = (raw: unknown): Record<string, unknown> => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {})

/** A wait: the asker's token, how long to hold (at most the store's own hold), and the reading run's id. */
export function waitOf(body: Record<string, unknown>): { token?: string; waitMs: number; reader?: string } {
  const reader = typeof body.reader === 'string' && body.reader.length >= 8 && body.reader.length <= 80 ? body.reader : undefined
  return {
    ...(typeof body.token === 'string' ? { token: body.token } : {}),
    waitMs: typeof body.wait_ms === 'number' && body.wait_ms >= 0 ? Math.min(APPROVAL_WAIT_MAX_MS, body.wait_ms) : APPROVAL_WAIT_MAX_MS,
    ...(reader ? { reader } : {}),
  }
}

/** A consume: the three texts the store compares, each as it is. */
export function consumeOf(body: Record<string, unknown>): { token: string; digest: string; detail: string } {
  return { token: text(body.token), digest: text(body.digest), detail: text(body.detail) }
}

/** A withdrawal: the asker's token when it holds one, and why. */
export function cancelOf(body: Record<string, unknown>): { token?: string; reason?: string } {
  const reason = str(body.reason, 200)
  return {
    ...(typeof body.token === 'string' && body.token ? { token: body.token } : {}),
    ...(reason ? { reason } : {}),
  }
}

const DEVICE_KINDS: readonly ApprovalDeviceKind[] = ['iphone', 'mac-app', 'web']

/**
 * A person's answer. `deviceName`: the paired device the request came from, when the device check
 * named one (it is then the device, whatever the body says, and a phone unless the body says a
 * kind). An older iPhone app's `keyId` and `signature` are not read: its tap counts like any other.
 * A decision that is neither approve nor deny goes on as it is: the store refuses it.
 */
export function answerOf(body: Record<string, unknown>, deviceName?: string): { decision: ApprovalDecision; digest?: string; device: { name: string; kind: ApprovalDeviceKind } } {
  const device = bodyOf(body.device)
  const kind = DEVICE_KINDS.includes(device.kind as ApprovalDeviceKind) ? device.kind as ApprovalDeviceKind : deviceName ? 'iphone' : 'web'
  return {
    decision: String(body.decision ?? '') as ApprovalDecision,
    ...(typeof body.digest === 'string' ? { digest: body.digest } : {}),
    device: { name: deviceName ?? str(device.name, 80) ?? (kind === 'web' ? 'Web console' : kind), kind },
  }
}
