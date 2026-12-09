import { z } from 'zod';
import { defineOp } from './registry.js';
import { withOutcome } from './outcome.js';

const NEXT: Record<string, string> = {
  rotated: 'Nothing more to do: host_get shows the bridge up again once the host\'s Walnut server has dialed in with the new token.',
  revoked_only: 'Read `message`: the host has no bridge until a new token is minted, which its next bridge push tries again by itself.',
  running: 'Call host_bridge_token_rotate again in a minute for its answer; that call does not start another rotation.',
};

defineOp({
  name: 'host_bridge_token_rotate',
  title: 'Rotate a host\'s cloud bridge token',
  description:
    'Revoke one host\'s cloud bridge machine token (`bridge-<host>`) at the cloud companion and mint it a new one, which goes only '
    + 'to this Walnut\'s own links to that host\'s Walnut server. Use it when a Walnut server that is not ours dials the companion with a copy of '
    + 'our token, so two servers take the bridge from each other and commands reach the wrong one (the companion log says "replaced" '
    + 'every second or two): after it, the other server is refused (401) and backs off; nothing runs on that host. It is not a ban: '
    + 'the host stays allowed and every other host\'s token is untouched. No grant and no letter: the token is one Walnut issued. '
    + 'Refused with nothing changed for a host not in host_list (404 unknown_host), this Mac\'s own or the cloud box\'s token '
    + '(409 own_credential), a revoked host (409 host_revoked), a host whose link is down and whose bridge name Walnut cannot tell '
    + '(409 bridge_name_unknown: connect it first), and when a new token could not be minted now: no companion, the bridge '
    + 'turned off, no write permission, a token cache that does not read, or a companion that belongs to another Mac (409 or 503, `code` says which). Answers `phase`: '
    + '`rotated` (with `links`, the host names of this Walnut\'s links that got the new token), `revoked_only` (the old token '
    + 'is gone but the companion minted no new one; the host\'s bridge push mints again in 10 to 80 s, then every 5 minutes), or '
    + '`running` (the companion is slow; ask again). A call within a minute of a rotation answers that one (`repeated`).',
  input: {
    host: z.string().min(1).describe('Host alias (host_list names them)'),
  },
  bind: { method: 'POST', path: '/hosts/:host/bridge-token/rotate' },
  // The route answers within 15 s (two companion requests of at most 10 s each go on in the background).
  timeoutMs: 30_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as Record<string, unknown>
    const phase = typeof b.phase === 'string' ? b.phase : 'unknown'
    const head = `${String(b.host)}: ${phase}${typeof b.message === 'string' && b.message ? ` (${b.message})` : ''}.`
    return withOutcome(b, head, NEXT[phase] ?? 'Ask again to see how it went.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});
