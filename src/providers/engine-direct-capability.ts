/**
 * On the bridge's hello: this process manager gives a session of any engine its messages, its stop and the
 * answers to its prompts while its server is away (engine-direct.ts). The companion asks for this word before
 * it passes the server by for such a session, never for the engine's name. No imports: both ends read it.
 */
export const ENGINE_DIRECT_CAPABILITY = 'engine-direct-v1'
