import { z } from 'zod';
import { defineOp } from './registry.js';
import { withOutcome } from './outcome.js';
import { PERSON_WAIT_TURN_END } from '../lib/turn-end-marker.js';

/**
 * Passwords for agents (core/vault/agent.ts, routes/vault-agent-v1.ts). An agent names an
 * item and says why; the item's own setting and the person decide. There is no op that reads
 * the vault as the person does, and none that changes what agents may use.
 */

interface ItemView { id: string; title: string; type: string; sites?: string[]; envName?: string; fields: string[]; access: string; sensitive?: boolean }

function itemLine(i: ItemView): string {
  const where = [i.sites?.join(', '), i.envName ? `$${i.envName}` : ''].filter(Boolean).join(', ')
  return `${i.title}${where ? ` (${where})` : ''} [${i.id}]: ${i.fields.join(', ') || 'no field'}; ${i.access === 'allow' && !i.sensitive ? 'given without asking' : i.sensitive ? 'always asks the person' : 'asks the person'}`
}

const LEAST_SEEN = 'Prefer a way that uses the secret without showing it to you: `walnut browser fill_login` for a sign-in page, '
  + '`walnut pass run --env NAME=<item> -- <command>` for a command or an API key. Reveal the plaintext only when neither works.'

const USE_RULE = 'Use the values only for the purpose you gave. Never repeat them in a reply, a file, a commit, a log or another message.'

function useOutcome(body: unknown) {
  const b = (body ?? {}) as { status?: string; item?: ItemView; values?: Record<string, string>; via?: string; grantedUntil?: string; requestId?: string; untilBack?: boolean; expiresAt?: string }
  if (b.status === 'released') {
    const how = b.via === 'allow' ? 'the item allows agents' : b.via === 'grant' ? `this task holds a grant until ${b.grantedUntil}` : `the person approved${b.grantedUntil ? `, for this task until ${b.grantedUntil}` : ''}`
    return withOutcome(b as Record<string, unknown>, `Released ${Object.keys(b.values ?? {}).join(', ')} of ${b.item?.title} (${how}).`, USE_RULE)
  }
  if (b.status === 'pending') {
    return withOutcome(b as Record<string, unknown>,
      `Waiting for the person to approve ${b.item?.title} on their Mac or phone.`,
      b.untilBack
        ? `Call password_wait with id (requestId) and token (waitToken) a few times. If it still waits, ${PERSON_WAIT_TURN_END}: the ask stays open until they answer, Walnut tells this session the answer, and password_wait then gives the values. Do not ask again meanwhile.`
        : 'Call password_wait with id (requestId) and token (waitToken) until it is released, then go on. Do not ask again meanwhile.')
  }
  if (b.status === 'expired' || b.status === 'canceled') {
    return withOutcome(b as Record<string, unknown>, b.status === 'expired' ? 'Nobody answered in time: not released.' : 'The ask was withdrawn: not released.',
      'Ask again only if the step is still needed, and say so in your reply.')
  }
  return withOutcome(b as Record<string, unknown>, 'Still waiting for the person.', 'Call password_wait again.')
}

defineOp({
  name: 'password_list',
  title: 'Passwords an agent may ask for',
  description:
    'The items in the user\'s Walnut password vault that agents may ask for: name, sites, the env var an API key is used as, the fields it has, '
    + 'and whether it is given without asking or asks the user. Never a secret. Filter with `q` (name, site, env var) or `site` (a URL or host). '
    + 'Then password_use, or in a shell `walnut pass run --env NAME=<item> -- <command>`, which gives the command the secret without it ever '
    + 'entering your context. 403 agents_off: the user turned agent access off; 423 vault_locked: Passwords is locked on the Mac.',
  input: {
    q: z.string().max(200).optional().describe('Words in the name, site or env var'),
    site: z.string().max(500).optional().describe('A page URL or host: the items saved for that site'),
  },
  bind: { method: 'GET', path: '/vault/agent/items', query: ['q', 'site'] },
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { items?: ItemView[]; off?: boolean; note?: string }
    const items = b.items ?? []
    if (b.off) return withOutcome({ items, off: true } as Record<string, unknown>, b.note ?? 'Agent access is Off: no list.', 'Ask for one item by its exact name only if the step needs it; the user approves it or not.')
    return withOutcome({ items } as Record<string, unknown>, items.length ? items.map(itemLine).join('\n') : 'No item matches that an agent may ask for.',
      items.length ? `${LEAST_SEEN} Otherwise password_use with the item id and a purpose.` : 'Ask the user to add the item in Passwords if the step needs it.')
  },
  tags: { readonly: true, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'password_use',
  title: 'Use a password from the vault',
  description:
    'Get fields of one vault item for a step you are doing now: name the item (its id from password_list, its name, a site or an env '
    + 'var name) and say why in `purpose`, in words the user reads on their phone ("sign in to git.example.com to merge PR 12"). The '
    + 'user\'s setting decides: Any releases it at once, Ask and Off send the user an approval (a sensitive item always asks). Pending: '
    + '`status: "pending"` with requestId and waitToken, then password_wait. An approval covers this task for the user\'s grant length '
    + '(48 hours by default); `scope: "once"` asks for this use only. The plaintext comes back here, so it stays in your transcript: use '
    + 'this only for a value you must type yourself (a browser sign-in, a form, a one-time code). ' + LEAST_SEEN + ' Fields: password '
    + '(default), username, totp (the current code), notes, card_number, card_code, card_expiry, or a custom field\'s name. Refusals: '
    + 'agent_never (ask the user to do the step), denied (do not ask again unless they say so), agent_paused (three denials: wait), '
    + 'agents_off, vault_locked, ambiguous (ask again with the id). ' + USE_RULE,
  input: {
    item: z.string().min(1).max(500).describe('Item id, name, site or env var name'),
    fields: z.array(z.string().max(100)).max(10).optional().describe('Fields to get (default ["password"])'),
    purpose: z.string().min(4).max(200).describe('Why, in a few words the user reads before approving'),
    scope: z.enum(['once', 'task']).optional().describe('task (default): an approval covers this task for the user\'s grant length; once: this use only'),
    use: z.enum(['reveal', 'env']).optional().describe('reveal (default): the plaintext comes back to you, logged as shown; env: what walnut pass run sends for a command\'s environment'),
    cwd: z.string().optional().describe('Your working directory, shown to the user'),
    command: z.string().optional().describe('The command the value is for, shown to the user'),
  },
  bind: { method: 'POST', path: '/vault/agent/use' },
  mapResult: ({ body }) => useOutcome(body),
  // Its answer is the item's values: a cut secret is a wrong secret.
  answer: { kind: 'content', max: 6_000 },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'password_wait',
  title: 'Wait for a password the user approves',
  description:
    'Wait for the user to answer a password_use that came back pending: holds up to `wait_ms` (at most 12000) and returns the item\'s values '
    + 'once approved (`status: "released"`), `pending` while they have not answered, or `expired`/`canceled`. A denial is 403 denied. '
    + USE_RULE,
  input: {
    id: z.string().min(1).describe('requestId from password_use'),
    token: z.string().min(1).describe('waitToken from password_use'),
    wait_ms: z.number().int().min(0).max(12_000).optional().describe('How long to hold for an answer (default 12000)'),
  },
  bind: { method: 'POST', path: '/vault/agent/use/:id/wait' },
  timeoutMs: 20_000,
  mapResult: ({ body }) => useOutcome(body),
  // Its answer is the values it waited for (what password_use would have released), never cut short.
  answer: { kind: 'content', max: 6_000 },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'password_cancel',
  title: 'Withdraw a password ask',
  description: 'Withdraw a password_use still waiting for the user, so it leaves their devices (the step is no longer needed).',
  input: {
    id: z.string().min(1).describe('requestId from password_use'),
    token: z.string().min(1).describe('waitToken from password_use'),
  },
  bind: { method: 'POST', path: '/vault/agent/use/:id/cancel' },
  mapResult: ({ body }) => withOutcome(body as Record<string, unknown>, 'Withdrawn.', 'Nothing more to do.'),
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'password_bitwarden_ask',
  title: 'Ask the user to turn on Bitwarden sign-in while locked',
  description:
    'When a sign-in needs Passwords and it is locked (vault_locked: "Sign in with Bitwarden while locked is off"), and the user said they want '
    + 'agents to sign in by themselves: put the question on an approval card. Their one tap turns the switch on (it lets agents fill their '
    + 'Bitwarden logins while Walnut Passwords is locked, never showing them). It always asks, approvals on or off: the switch is theirs. '
    + '`status: "pending"` with requestId and waitToken; call again with `approval: {id, token}` once they approved (Walnut tells you): '
    + '`status: "on"`. Needs Passwords open when it turns on (vault_locked: wait with trigger_create {"template":"passwords:open"}, then call '
    + 'again with the approval). Refusals: denied (do not ask again unless they say so), agents_off, withdrawn (Lock all since), too_many_asks.',
  input: {
    approval: z.object({ id: z.string().min(1), token: z.string().min(1) }).optional().describe('The pending answer\'s requestId and waitToken, once the user approved'),
  },
  bind: { method: 'POST', path: '/vault/agent/bitwarden-while-locked' },
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { status?: string }
    return b.status === 'on'
      ? withOutcome(body as Record<string, unknown>, 'Sign in with Bitwarden while locked is on.', 'Go on with the sign-in (walnut browser fill-login), locked or not.')
      : withOutcome(body as Record<string, unknown>, 'Waiting for the user to approve turning on Bitwarden sign-in while locked.', 'Call password_bitwarden_ask again with approval {id: requestId, token: waitToken} once they approved.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'password_trash',
  title: 'Move a password to the trash',
  description:
    'Move one vault item to the trash, by its exact id (password_list), when the user asked for it (a duplicate, an old login). The trash is the '
    + 'undo: the item stays there 30 days, where the user can restore it, and is removed after. Approvals off: it goes ahead and is listed under what '
    + 'went ahead unasked; approvals on: `status: "pending"` with requestId and waitToken, then call again with `approval: {id, token}` once the '
    + 'user approved. `restore: true` takes an item back out of the trash (a wrong pick), no approval. Refusals: agent_never (a Never or sensitive item stays theirs to move), agents_off, denied, withdrawn (Lock all since: ask again), too_many_asks, agent_rate, vault_locked, not_found.',
  input: {
    item: z.string().min(1).max(200).describe('The item id from password_list'),
    purpose: z.string().min(4).max(200).describe('Why, in a few words the user reads'),
    approval: z.object({ id: z.string().min(1), token: z.string().min(1) }).optional().describe('The pending answer\'s requestId and waitToken, once the user approved'),
    restore: z.boolean().optional().describe('true: take the item back out of the trash instead (the undo of a wrong move; no approval)'),
  },
  bind: { method: 'POST', path: '/vault/agent/trash' },
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { status?: string; item?: { id: string; title: string } }
    const name = b.item ? `"${b.item.title}" [${b.item.id}]` : 'the item'
    if (b.status === 'restored') return withOutcome(body as Record<string, unknown>, `Took ${name} back out of the trash.`, 'Tell the user.')
    return b.status === 'pending'
      ? withOutcome(body as Record<string, unknown>, `Waiting for the user to approve moving ${name} to the trash.`, 'Call password_trash again with approval {id: requestId, token: waitToken} after they answer.')
      : withOutcome(body as Record<string, unknown>, `Moved ${name} to the trash.`, 'Tell the user; they can restore it from the trash in Passwords.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'password_save',
  title: 'Save a password into Walnut Passwords',
  description:
    'Save a new login or API key into the user\'s Walnut Passwords, or a new password into an item you name: Walnut Passwords is where agents '
    + 'keep every new or changed login (use Bitwarden or Apple Passwords only when the user names them). `generate: {}` lets Walnut make the password '
    + '(`{digits: true, length: 6}` for a PIN or passcode); the answer never carries it, and `walnut pass run --env NAME=<id>` hands it to a command. '
    + 'Give `password` only for a secret you already hold (a key a site showed you). A new item is saved without asking; a login already saved for '
    + 'that site and username is refused (exists, naming its id): call again with `item` to change it. A change keeps the old password in the '
    + 'item\'s history and follows the approvals switch: off, it goes ahead; on, `status: "pending"` with requestId and waitToken, then call again '
    + 'with `approval: {id, token}` (and the password or generate again) once the user approved. In a shell: `walnut pass save`. Refusals: '
    + 'agent_never (Never or sensitive), agents_off, exists, in_trash, denied, withdrawn (Lock all, or the card ran out: ask again), too_many_asks, agent_rate, stale_item (the user changed it meanwhile: call again), vault_locked, not_found. An approval covers only the fields it named.',
  input: {
    purpose: z.string().min(4).max(200).describe('Why, in a few words the user reads'),
    item: z.string().min(1).max(200).optional().describe('The item id (password_list) to give a new password; absent: a new item'),
    type: z.enum(['login', 'api_key']).optional().describe('A new item\'s type (default login)'),
    title: z.string().max(200).optional().describe('A new item\'s title (default: the site\'s host)'),
    url: z.string().max(2000).optional().describe('The site a new login is for'),
    username: z.string().max(500).optional().describe('The login\'s username or email'),
    password: z.string().max(4000).optional().describe('A secret you already hold; prefer generate'),
    generate: z.object({ length: z.number().int().min(4).max(128).optional(), digits: z.boolean().optional() }).optional().describe('Walnut makes the password; digits: a PIN'),
    totp: z.string().max(1000).optional().describe('An otpauth:// URI or a base32 seed'),
    envName: z.string().max(100).optional().describe('An API key\'s env var name (upper case)'),
    notes: z.string().max(20000).optional().describe('Notes for the user'),
    approval: z.object({ id: z.string().min(1), token: z.string().min(1) }).optional().describe('The pending answer\'s requestId and waitToken, once the user approved'),
  },
  bind: { method: 'POST', path: '/vault/agent/save' },
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { status?: string; item?: { id: string; title: string }; created?: boolean; generated?: boolean }
    const name = b.item ? `"${b.item.title}" [${b.item.id}]` : 'the item'
    if (b.status === 'pending') return withOutcome(body as Record<string, unknown>, `Waiting for the user to approve a new password for ${name}.`, 'Call password_save again with approval {id: requestId, token: waitToken} after they answer.')
    return withOutcome(body as Record<string, unknown>, `${b.created ? 'Saved' : 'Saved a new password for'} ${name} in Walnut Passwords.`,
      b.generated ? `Walnut made the password; use it without seeing it: walnut pass run --env NAME=${b.item?.id ?? '<id>'} -- <command>, or walnut browser fill-login on its site.` : 'Tell the user what you saved; never repeat the password.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'password_sync_bitwarden',
  title: 'Sync the vault from Bitwarden now',
  description:
    'One-way sync from the user\'s Bitwarden into their Walnut vault, run now: Walnut runs `bw sync` and `bw export` itself (with BW_SESSION from '
    + 'its environment or the Mac\'s keychain) and the export never reaches you. Takes no export: only the person\'s unlocked Passwords window may hand '
    + 'Walnut export text. New Bitwarden items are added (an earlier plain import of the same item is adopted when exactly one matches), changed ones '
    + 'updated (when the Walnut copy changed too, both are kept and the Walnut one is tagged conflict), deleted ones moved to the trash; a sync that '
    + 'would trash many items at once is not run (sync_mass_trash: only the person can allow it). Returns counts per type. In a shell: '
    + '`walnut pass sync-bitwarden`. Needs Passwords open on the Mac (423 vault_locked); refused while agent access is Off (agents_off).',
  input: {},
  bind: { method: 'POST', path: '/vault/sync/bitwarden/run' },
  timeoutMs: 400_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { summary?: string; report?: { ok?: boolean; error?: string; bitwarden?: Record<string, number>; linked?: Record<string, number> } }
    const per = (m?: Record<string, number>) => Object.entries(m ?? {}).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'
    if (b.report && b.report.ok === false) {
      return withOutcome({ report: b.report, summary: b.summary } as Record<string, unknown>,
        `Not synced: ${b.report.error ?? 'unknown'}.`, 'Tell the user why; a locked vault or a missing BW_SESSION is theirs to fix.')
    }
    return withOutcome({ report: b.report, summary: b.summary } as Record<string, unknown>,
      `Synced from Bitwarden: ${b.summary ?? 'done'}. In Bitwarden: ${per(b.report?.bitwarden)}; linked in Walnut: ${per(b.report?.linked)}.`,
      'Report the counts to the user; never repeat an item\'s value.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});
