/**
 * The words a browser spec expects for the fixture's own machine. Two surfaces name it, from two
 * sources, so a spec takes the one its surface reads (2026-12-01: one rule for both broke the other
 * half on a Linux runner):
 *
 * - SERVER_MACHINE: what the server's data calls its own (GET /api/config `platform`, src/core/
 *   own-machine.ts): the draft's host crumb, the start words. test-server.ts pins it
 *   (WALNUT_LEADER_PLATFORM, a Mac unless set), so it follows the pin.
 * - HOST_MACHINE: a host's own reading of its platform (the Hosts page rows, cards and Details),
 *   which the fixture's real local daemon takes on the machine the run is on.
 *
 * Specs name the machine only through these two (tests/web/browser-spec-machine-words-guard.test.ts).
 */
const words = (platform: string) => (platform === 'darwin' ? 'This Mac' : 'This computer')

export const SERVER_MACHINE = words(process.env.WALNUT_LEADER_PLATFORM?.trim() || 'darwin')
export const HOST_MACHINE = words(process.platform)
