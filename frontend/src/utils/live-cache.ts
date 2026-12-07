interface RevisionDependencies<T extends { cacheRevision: string }> {
  current: () => string
  load: (signal: AbortSignal) => Promise<T>
  apply: (data: T) => void | Promise<void>
  retryMs?: number
}

// The server announces only fully published generations; fetch once per changed generation.
export function createRevisionUpdater<T extends { cacheRevision: string }>(dependencies: RevisionDependencies<T>) {
  let desired = '', stopped = false, running = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  async function update() {
    if (stopped || running || !desired || desired === dependencies.current()) return
    running = true
    controller = new AbortController()
    try {
      while (!stopped && desired !== dependencies.current()) {
        const expected = desired
        const data = await dependencies.load(controller.signal)
        if (stopped) return
        if (desired !== expected) continue
        if (data.cacheRevision !== expected) throw new Error('Cache generation is not available yet')
        await dependencies.apply(data)
        if (desired === expected && dependencies.current() !== expected) throw new Error('Cache generation was superseded by another request')
      }
    } catch {
      // Keep the visible data and filters intact; retry transient failures without a full-page reload.
      if (!stopped) retry ??= setTimeout(() => { retry = undefined; void update() }, dependencies.retryMs ?? 3000)
    } finally { running = false; controller = undefined }
  }
  return {
    notify(revision: string) { desired = revision; clearTimeout(retry); retry = undefined; void update() },
    stop() { stopped = true; clearTimeout(retry); controller?.abort() },
  }
}
