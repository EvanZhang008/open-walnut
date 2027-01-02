/**
 * One run of the chat's card specs on the lighter card (experiment threads_light_card): `PW_LIGHT_CARD=1 playwright test ...`.
 * It is then on for every page that pins flags (page-flags.ts) and on the server of a spec that holds some (server-flags.ts), where the spec does not name it itself. A spec
 * reads LIGHT_RUN only where a card draws something else than without the switch; what holds for both is said once.
 */
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'

export const LIGHT_RUN = process.env.PW_LIGHT_CARD === '1'
/** What such a run pins beside a spec's own flags: the switches of daily use, for the look is drawn with them alone. */
export const LIGHT_RUN_FLAGS: Record<string, boolean> = LIGHT_RUN ? { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_light_card: true } : {}
