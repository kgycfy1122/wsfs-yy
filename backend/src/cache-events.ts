import type { RequestHandler } from 'express'

export function createCacheEvents(dependencies: {
  current: () => Promise<{ cacheRevision: string } | null>
  subscribe: (listener: (revision: string) => void) => () => void
}) {
  const connections = new Set<() => void>()
  const handle: RequestHandler = (_request, response) => {
    response.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' })
    response.flushHeaders()
    let sent = false, closed = false
    const send = (cacheRevision: string) => {
      if (closed || response.destroyed) return
      sent = true
      response.write(`data: ${JSON.stringify({ cacheRevision })}\n\n`)
    }
    const stop = dependencies.subscribe(send)
    // A publication racing with the initial snapshot must not be replaced by an older snapshot.
    void dependencies.current().then(data => { if (!sent && data) send(data.cacheRevision) }).catch(() => { response.end() })
    const heartbeat = setInterval(() => { if (!response.destroyed) response.write(': heartbeat\n\n') }, 20_000)
    heartbeat.unref()
    const close = () => { response.end() }
    connections.add(close)
    response.once('close', () => { closed = true; clearInterval(heartbeat); stop(); connections.delete(close) })
  }
  return { handle, close() { for (const close of connections) close() } }
}
