export interface CacheEntry<T> { version: string, data: T }

interface CacheDependencies<T> {
  version: () => Promise<string>
  build: () => Promise<T>
  read: () => Promise<CacheEntry<T> | null>
  write: (entry: CacheEntry<T>) => Promise<void>
  onError: (error: unknown) => void
  onPublished?: (data: T) => void
}

export function createVersionedCache<T>(dependencies: CacheDependencies<T>) {
  let cached: CacheEntry<T> | null = null
  let hydration: Promise<void> | undefined
  let pending: Promise<T> | undefined
  let current: { force: boolean } | undefined

  function hydrate() {
    hydration ??= dependencies.read().then((entry) => { cached ??= entry }).catch(dependencies.onError)
    return hydration
  }

  function refresh(force = false): Promise<T> {
    if (pending) {
      if (force && current) current.force = true
      return pending
    }
    const request = { force }
    current = request
    const result = Promise.resolve().then(async () => {
      await hydrate()
      // An import can finish during aggregation. Publish only a complete, stable version.
      for (let attempt = 0; attempt < 3; attempt++) {
        const version = await dependencies.version()
        if (!request.force && cached?.version === version) return cached.data
        const data = await dependencies.build()
        if (await dependencies.version() !== version) continue
        const entry = { version, data }
        await dependencies.write(entry).catch(dependencies.onError)
        if (await dependencies.version() !== version) continue
        cached = entry
        try { dependencies.onPublished?.(data) } catch (error) { dependencies.onError(error) }
        return data
      }
      throw new Error('Source data kept changing during dashboard aggregation; retry required')
    }).finally(() => { if (pending === result) { pending = undefined; current = undefined } })
    pending = result
    return result
  }

  return {
    refresh,
    async peek(): Promise<T | null> { await hydrate(); return cached?.data ?? null },
    async get(): Promise<T> {
      await hydrate()
      try {
        if (cached?.version === await dependencies.version()) return cached.data
      } catch (error) {
        if (!cached) throw error
        dependencies.onError(error)
        return cached.data
      }
      const result = refresh()
      if (!cached) return result
      void result.catch(dependencies.onError)
      return cached.data
    },
    async idle() { await pending?.catch(dependencies.onError) },
  }
}
