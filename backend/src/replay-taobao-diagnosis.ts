import { database } from './db.js'
import { enqueueHistoricalDiagnosisReplay } from './taobao-diagnosis-replay.js'
import { readDiagnosisJobs } from './taobao-diagnosis-journal.js'
import { runPendingDiagnoses } from './taobao-diagnosis-store.js'
import { redisClient } from './redis.js'
import { flushTaobaoSourceNotifications } from './taobao-source-events.js'

try {
  if (process.argv.includes('--prepare')) console.info('Replay prepared:', JSON.stringify(await enqueueHistoricalDiagnosisReplay()))
  let stopped = false
  process.once('SIGINT', () => { stopped = true })
  process.once('SIGTERM', () => { stopped = true })
  const limit = process.argv.find(arg => arg.startsWith('--max-jobs='))?.split('=')[1]
  if (limit && (!Number.isSafeInteger(Number(limit)) || Number(limit) < 1)) throw new Error('max-jobs must be a positive integer')
  if (process.argv.includes('--run')) {
    await redisClient.connect()
    await runPendingDiagnoses({ yieldToUploads: true, shouldStop: () => stopped,
      ...(limit ? { maxJobs: Number(limit) } : {}) })
    await flushTaobaoSourceNotifications()
  }
  const connection = await database.getConnection()
  try {
    const jobs = await readDiagnosisJobs(connection)
    const counts: Record<string, number> = {}
    for (const job of jobs) counts[job.status] = (counts[job.status] ?? 0) + 1
    console.info('Diagnosis jobs:', JSON.stringify(counts))
  } finally { connection.release() }
} catch (error) { console.error(error instanceof Error ? error.message : 'Diagnosis replay failed'); process.exitCode = 1 }
finally { await Promise.allSettled([database.end(), redisClient.isOpen ? redisClient.quit() : Promise.resolve()]) }
