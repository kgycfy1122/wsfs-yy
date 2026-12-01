import { config } from './config.js'
import { database } from './db.js'
import { createJushuitanClient, redactJushuitanError } from './jushuitan-client.js'
import { createInventorySync, nextInventoryRun } from './jushuitan-inventory-sync.js'

export function createConfiguredInventorySync() {
  const settings = config.jushuitan
  if (settings.timezone !== 'Asia/Shanghai') throw new Error('聚水潭每日同步时区须为Asia/Shanghai')
  nextInventoryRun(new Date(), settings.time)
  const secrets = [settings.appKey, settings.appSecret, settings.accessToken, settings.refreshToken]
  return createInventorySync({ pool: database, api: createJushuitanClient(settings),
    lockName: JSON.stringify([config.database.host, config.database.port, config.database.name]), time: settings.time,
    sanitize: error => redactJushuitanError(error, secrets),
    log: event => console.log('Jushuitan inventory sync:', JSON.stringify(event)) })
}

export function startJushuitanInventorySync() {
  if (!config.jushuitan.enabled) return async () => {}
  const runtime = createConfiguredInventorySync()
  const controller = new AbortController()
  let worker: Promise<void> | undefined
  let stopped = false
  function kick() {
    if (stopped || worker) return
    worker = runtime.run(false, controller.signal).then(() => {}).catch((error: unknown) => {
      const settings = config.jushuitan
      console.error('Jushuitan inventory scheduler:', redactJushuitanError(error,
        [settings.appKey, settings.appSecret, settings.accessToken, settings.refreshToken]))
    }).finally(() => { worker = undefined })
  }
  const timer = setInterval(kick, 30_000)
  timer.unref()
  kick()
  console.log(`Jushuitan inventory scheduler enabled: ${config.jushuitan.time} Asia/Shanghai`)
  return async () => {
    stopped = true
    clearInterval(timer)
    controller.abort(new Error('后端停止，保留同步断点等待恢复'))
    await worker
  }
}
