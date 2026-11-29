/**
 * The `passwords:open` trigger template: fires once each time Walnut Passwords opens for agents,
 * so a task that hit `vault_locked` goes on within a minute of the person's unlock, and never on
 * anything else.
 *
 * Before it, each task wrote its own watcher around `password_list` (2026-11-28: a task's script
 * read a 20 s timeout, while the Mac woke from sleep and the server answered in 30 s, as "unlocked";
 * the task woke, found Passwords locked and could not pay a bill, and the person was asked again).
 * Here the check is the server's own state, read in its process: the vault open for agents (as an
 * agent's call sees it: closeIfNobody first, so a vault no window keeps open reads closed). A
 * server it cannot reach is a check error, never a fire. The item id names this open (the process
 * and its close count), so one unlock fires once, the next unlock fires again, and a trigger armed
 * while Passwords is already open fires at once.
 */
import { registerTriggerTemplate } from '../routines/trigger-templates.js'
import type { Disposable } from '../plugins/disposable.js'

export const PASSWORDS_OPEN_OWNER = 'passwords'
export const PASSWORDS_OPEN_TEMPLATE = `${PASSWORDS_OPEN_OWNER}:open`

/** What a locked answer tells an agent to do: wait on this template, never a watcher of its own. */
export const UNLOCK_WAIT_NEXT = `To go on once the person unlocks Passwords, arm trigger_create {"template":"${PASSWORDS_OPEN_TEMPLATE}"} (it fires within a minute of the unlock and brings this task back); never write your own watcher, and ask the person to unlock only once.`

export interface PasswordsOpenDeps {
  /** Whether an agent's call would find the vault open now (routes/vault-v1.ts: closeIfNobody, then isOpen). */
  openForAgents(): Promise<boolean>
  /** Changes on every close (state.ts openGen). */
  openGen(): number
}

/** This server process, so an open after a restart is a new open. */
const PROCESS = Date.now().toString(36)

let registered: Disposable | null = null

/** Registers the template; a second call (another server started in the same process) replaces the first. */
export function registerPasswordsOpenTemplate(deps: PasswordsOpenDeps): Disposable {
  void registered?.dispose()
  const template = registerTriggerTemplate(PASSWORDS_OPEN_OWNER, 'Passwords', {
    id: 'open',
    title: 'Walnut Passwords opens',
    description: 'Fires once when the person unlocks Walnut Passwords (within a minute), so a step that got vault_locked goes on.',
    every: '1m',
    maxFiresPerDay: 48,
    remote: true,
    prepare: () => ({
      params: {},
      label: 'Walnut Passwords opens',
      description: 'Checks every minute whether Walnut Passwords is unlocked; when it is, this task goes on with the step that needed it.',
      prompt: 'Walnut Passwords is unlocked now. Do the step that waited for it right away (walnut browser fill-login, fill-code, password_use), then delete this trigger.',
    }),
    async check() {
      if (!(await deps.openForAgents())) return { fire: false }
      return {
        fire: true,
        items: [{ id: `open-${PROCESS}-${deps.openGen()}`, title: 'Walnut Passwords is unlocked' }],
        input: 'Walnut Passwords is unlocked now.',
      }
    },
  })
  const handle: Disposable = {
    dispose() {
      if (registered === handle) registered = null
      return template.dispose()
    },
  }
  registered = handle
  return handle
}
