/**
 * A refusal the caller can act on, thrown with its status and code so every client reads it as one
 * and real use counts it as the caller's (a 400 as a bad argument), never as a fault of Rhythm's own
 * (docs/reference/plugin-development.md, "Refuse with a status and a code"). A bare Error stays for
 * what failed on this machine (Finder, System Settings, a shortcut that did not install).
 */
export function refuse(code: string, message: string, status = 409): Error & { status: number; code: string } {
  return Object.assign(new Error(message), { status, code })
}

/** An argument the op does not take as given. */
export const badInput = (message: string) => refuse('bad_input', message, 400)

/** Something only the Mac that hosts the primary Walnut does: by design not here. */
export const notHere = (message: string) => refuse('not_on_this_mac', message, 501)
