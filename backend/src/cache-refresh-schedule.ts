// Run inside the API service; the Codex app and an open browser are not required.
export function startCacheRefreshSchedule(refresh: () => void, intervalMinutes: number) {
  const timer = setInterval(refresh, intervalMinutes * 60_000)
  timer.unref()
  return () => clearInterval(timer)
}
