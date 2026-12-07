// Give the next file in a sequential upload queue time to start before diagnosing.
const uploadQuietPeriodMs = 1000
let activeImports = 0
let lastImportFinishedAt = Number.NEGATIVE_INFINITY

export function beginOperationsImport() {
  activeImports++
  let finished = false
  return () => {
    if (finished) return
    finished = true
    activeImports--
    lastImportFinishedAt = Date.now()
  }
}

export function shouldDeferOperationsDiagnosis(includeQuietPeriod = false) {
  return activeImports > 0 || (includeQuietPeriod && Date.now() - lastImportFinishedAt < uploadQuietPeriodMs)
}
