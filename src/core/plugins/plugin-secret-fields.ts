/**
 * The plugin settings a manifest marks secret (`format: password` or `writeOnly`, at any depth),
 * whatever their keys are called. The shape rule (core/config-secret-shape.ts) reads only a key's
 * words, so a password kept under `pin` or `webhook` is known only by its manifest.
 *
 * The loader hands over every manifest it reads (`rememberPluginSchema`), on or off, so the client
 * view of the config (core/config-redact.ts) can mask those fields with no import of the loader.
 */
import { listEntriesWithoutTail, type MaskPlace } from '../config-secret-shape.js'
import type { PluginFieldSchema } from './plugin-config-schema.js'

const schemas = new Map<string, PluginFieldSchema>()

/** Keep the settings schema of one plugin's manifest. One without a schema keeps the last known: hiding a field no longer secret costs its display only. */
export function rememberPluginSchema(pluginId: string, configSchema: Record<string, unknown> | undefined): void {
  if (configSchema) schemas.set(pluginId, configSchema as PluginFieldSchema)
}

const own = (map: Record<string, PluginFieldSchema> | undefined, key: string): PluginFieldSchema | undefined =>
  map && Object.hasOwn(map, key) ? map[key] : undefined

const saysSecret = (schema: PluginFieldSchema | undefined): boolean => schema?.format === 'password' || schema?.writeOnly === true

/** `value` with every string its schema marks secret passed through `visit`; the rest as it is. */
export function visitDeclaredSecrets(value: unknown, schema: PluginFieldSchema | undefined, secret: boolean, visit: (v: string, place: MaskPlace) => string, place: MaskPlace = { inList: false, blind: false }): unknown {
  if (typeof value === 'string') return secret && value.length > 0 ? visit(value, place) : value
  if (Array.isArray(value)) {
    const blind = listEntriesWithoutTail(value)
    return value.map((v) => visitDeclaredSecrets(v, schema?.items, secret || saysSecret(schema?.items), visit, { inList: true, blind: typeof v === 'string' && blind.has(v) }))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const sub = own(schema?.properties, k) ?? (typeof schema?.additionalProperties === 'object' ? schema.additionalProperties : undefined)
      Object.defineProperty(out, k, {
        value: visitDeclaredSecrets(v, sub, secret || saysSecret(sub), visit),
        enumerable: true, writable: true, configurable: true,
      })
    }
    return out
  }
  return value
}

/** One plugin's stored settings with every declared secret passed through `mask`. */
export function maskDeclaredSecrets<T>(pluginId: string, values: T, mask: (v: string, place: MaskPlace) => string): T {
  const schema = schemas.get(pluginId)
  return schema ? visitDeclaredSecrets(values, schema, false, mask) as T : values
}
