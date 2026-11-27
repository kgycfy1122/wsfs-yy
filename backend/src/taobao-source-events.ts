import { EventEmitter } from 'node:events'

const events = new EventEmitter()

export function notifyTaobaoSourceChanged() { events.emit('changed') }

export function onTaobaoSourceChanged(listener: () => void) {
  events.on('changed', listener)
  return () => { events.off('changed', listener) }
}

export function notifyOperationsImported() { events.emit('operations-imported') }

export function onOperationsImported(listener: () => void) {
  events.on('operations-imported', listener)
  return () => { events.off('operations-imported', listener) }
}
