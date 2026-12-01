import { database } from './db.js'
import { config } from './config.js'
import { createConfiguredInventorySync } from './jushuitan-inventory-runtime.js'
import { redactJushuitanError } from './jushuitan-client.js'

try {
  const args = process.argv.slice(2)
  if (args.length !== 1 || !['--status', '--run-now'].includes(args[0])) throw new Error('Usage: npm run sync:inventory -- --status | --run-now')
  const sync = createConfiguredInventorySync()
  if (args[0] === '--run-now') {
    const result = await sync.run(true)
    if (result.outcome === 'failed' || result.outcome === 'busy') process.exitCode = 1
    console.log(JSON.stringify(result, null, 2))
  }
  console.log(JSON.stringify({ enabled: config.jushuitan.enabled, ...await sync.status() }, null, 2))
} catch (error) {
  const settings = config.jushuitan
  console.error('Inventory sync:', redactJushuitanError(error, [settings.appKey, settings.appSecret, settings.accessToken, settings.refreshToken]))
  process.exitCode = 1
} finally { await database.end() }
