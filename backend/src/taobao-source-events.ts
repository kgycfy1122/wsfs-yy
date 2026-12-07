import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { config } from './config.js'
import { redisClient } from './redis.js'

const events = new EventEmitter()
const sender = randomUUID()
const sourceEvents = new Set(['changed', 'operations-imported', 'inventory-imported', 'jushuitan-sales-imported'])
let publishing = Promise.resolve()
const channel = () => 'operations:source-events:' + createHash('sha256')
  .update(JSON.stringify([config.database.host, config.database.port, config.database.name])).digest('hex').slice(0, 24)
const reportError = (error: unknown) => console.error('Source change notification:', error instanceof Error ? error.message : 'Unknown error')

function notify(event: string) {
  events.emit(event)
  if (!redisClient.isReady) return
  const target = channel()
  publishing = publishing.then(async () => { await redisClient.publish(target, JSON.stringify({ sender, event })) }).catch(reportError)
}

export async function flushTaobaoSourceNotifications() { await publishing }

// Independent import processes use the same database-scoped channel as the running API.
export async function startTaobaoSourceEvents() {
  const subscriber = redisClient.duplicate()
  subscriber.on('error', reportError)
  let connected = false
  subscriber.on('ready', () => {
    if (connected) for (const event of sourceEvents) events.emit(event)
    connected = true
  })
  try {
    await subscriber.connect()
    await subscriber.subscribe(channel(), message => {
      try {
        const value = JSON.parse(message) as { sender?: unknown; event?: unknown }
        if (typeof value.sender !== 'string' || value.sender === sender || typeof value.event !== 'string' || !sourceEvents.has(value.event)) return
        events.emit(value.event)
      } catch { /* Ignore malformed messages; never forward them to other processes. */ }
    })
  } catch (error) { if (subscriber.isOpen) subscriber.destroy(); throw error }
  return async () => {
    await flushTaobaoSourceNotifications()
    if (subscriber.isOpen) await subscriber.quit()
  }
}

export function notifyTaobaoSourceChanged() { notify('changed') }

export function onTaobaoSourceChanged(listener: () => void) {
  events.on('changed', listener)
  return () => { events.off('changed', listener) }
}

export function notifyOperationsImported() { notify('operations-imported') }

export function onOperationsImported(listener: () => void) {
  events.on('operations-imported', listener)
  return () => { events.off('operations-imported', listener) }
}

export function notifyInventoryImported() { notify('inventory-imported') }

export function onInventoryImported(listener: () => void) {
  events.on('inventory-imported', listener)
  return () => { events.off('inventory-imported', listener) }
}

export function notifyJushuitanSalesImported() { notify('jushuitan-sales-imported') }

export function onJushuitanSalesImported(listener: () => void) {
  events.on('jushuitan-sales-imported', listener)
  return () => { events.off('jushuitan-sales-imported', listener) }
}
