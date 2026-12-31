/**
 * The pod controller's program (docs/reference/kubernetes-pods.md): reads its config from a
 * file and the token's SHA-256 from its environment, and serves the leader on 127.0.0.1.
 */
import fs from 'node:fs'
import { AgentSandboxDriver, type AgentSandboxConfig } from './agent-sandbox.js'
import { PodController, type ControllerOptions } from './controller.js'
import type { PodDriver } from './driver.js'
import { podServer } from './http.js'
import { inClusterKube } from './kube.js'
import { SaveSigner, type SaveConfig } from './save-sign.js'
import { substrateDriver, type SubstrateConfig } from './substrate.js'
import { DEFAULT_CONTROLLER_PORT } from './protocol.js'

type Config = ControllerOptions & { backend: string; port?: number; save?: SaveConfig } & Partial<AgentSandboxConfig> & Partial<SubstrateConfig>

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`)

/** One entry per backend. */
const DRIVERS: Record<string, (c: Config) => PodDriver> = {
  'agent-sandbox': (c) => {
    if (!c.namespace || !c.spec) throw new Error('agent-sandbox needs namespace and spec')
    return new AgentSandboxDriver(inClusterKube(), { namespace: c.namespace, spec: c.spec, ...(c.tests ? { tests: c.tests } : {}) })
  },
  substrate: (c) => substrateDriver(c, inClusterKube(), log),
}

const config = JSON.parse(fs.readFileSync(process.env.WALNUT_PODS_CONFIG ?? '/etc/walnut-pods/config.json', 'utf8')) as Config
for (const k of ['maxAwake', 'monthUsd'] as const) if (!(Number(config[k]) > 0)) throw new Error(`${k} must be a number above 0`)
for (const k of ['awakeUsdPerHour', 'keptUsdPerGbMonth', 'fixedUsdPerMonth', 'testsUsdPerHour'] as const) if (!(Number(config[k] ?? 0) >= 0)) throw new Error(`${k} must be a number, 0 or more`)
const make = DRIVERS[config.backend]
if (!make) throw new Error(`Unknown backend ${config.backend}`)
const controller = new PodController(make(config), { ...config, log }, config.save ? new SaveSigner(config.save) : null)
// One without the other would count tests at the wrong price, or keep them on the machines of tasks.
if ((config.testsUsdPerHour === undefined) !== (config.tests === undefined)) throw new Error('tests and testsUsdPerHour go together')
const port = config.port ?? DEFAULT_CONTROLLER_PORT
podServer(controller, (process.env.WALNUT_PODS_TOKEN_SHA256 ?? '').trim()).listen(port, '127.0.0.1', () => log(`pod controller (${config.backend}) on 127.0.0.1:${port}: at most ${config.maxAwake} awake, $${config.monthUsd} a month`))
setInterval(() => { controller.tick().catch((err: unknown) => log(`tick: ${(err as Error).message}`)) }, 60_000)
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => process.exit(0))
