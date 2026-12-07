import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) })

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing required environment variable: ${name}`)
  return value
}

function positiveInteger(name: string, fallback: number): number {
  const value = process.env[name]
  if (!value) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`)
  }
  return parsed
}

const sessionSecret = required('SESSION_SECRET')
if (Buffer.byteLength(sessionSecret, 'utf8') < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 bytes')
}

const aiCredentialEncryptionKey = required('AI_CREDENTIAL_ENCRYPTION_KEY')
if (!/^[a-fA-F0-9]{64}$/.test(aiCredentialEncryptionKey)) {
  throw new Error('AI_CREDENTIAL_ENCRYPTION_KEY must be a 32-byte hexadecimal key')
}

export const config = {
  nodeEnv: process.env.NODE_ENV?.trim() || 'development',
  apiHost: process.env.API_HOST?.trim() || '127.0.0.1',
  apiPort: positiveInteger('API_PORT', 3003),
  taobaoDiagnosisEnabled: process.env.TAOBAO_DIAGNOSIS_ENABLED?.trim() !== 'false',
  cacheRefreshIntervalMinutes: positiveInteger('CACHE_REFRESH_INTERVAL_MINUTES', 60),
  database: {
    bufferPoolMb: positiveInteger('DB_INNODB_BUFFER_POOL_MB', 0),
    logBufferMb: positiveInteger('DB_INNODB_LOG_BUFFER_MB', 0),
    redoLogMb: positiveInteger('DB_INNODB_REDO_LOG_MB', 0),
    compactJsonLogging: process.env.DB_COMPACT_JSON_LOGGING?.trim() === 'true',
    host: required('DB_HOST'),
    port: positiveInteger('DB_PORT', 3306),
    name: required('DB_NAME'),
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
  },
  redis: {
    host: required('REDIS_HOST'),
    port: positiveInteger('REDIS_PORT', 6379),
    password: process.env.REDIS_PASSWORD?.trim() || undefined,
  },
  allowedOrigins: (process.env.APP_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  sessionSecret,
  aiCredentialEncryptionKey,
  sessionTtlSeconds: positiveInteger('SESSION_TTL_SECONDS', 28800),
  passwordMinLength: positiveInteger('AUTH_PASSWORD_MIN_LENGTH', 6),
  uploadDirectory: resolve(fileURLToPath(new URL('../../', import.meta.url)), process.env.UPLOAD_DIRECTORY?.trim() || 'storage/uploads'),
  uploadMaxBytes: positiveInteger('UPLOAD_MAX_SIZE_MB', 50) * 1024 * 1024,
  uploadImportBatchRows: positiveInteger('UPLOAD_IMPORT_BATCH_ROWS', positiveInteger('UPLOAD_IMPORT_MAX_ROWS', 50000)),
}

if (config.passwordMinLength < 6 || config.passwordMinLength > 128) {
  throw new Error('AUTH_PASSWORD_MIN_LENGTH must be between 6 and 128')
}
