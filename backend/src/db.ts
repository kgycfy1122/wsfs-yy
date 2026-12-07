import { createPool } from 'mysql2'
import { config } from './config.js'

const pool = createPool({
  host: config.database.host,
  port: config.database.port,
  database: config.database.name,
  user: config.database.user,
  password: config.database.password,
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
})

// Keep binary logging enabled, but avoid logging the full diagnosis history for each JSON patch.
pool.on('connection', connection => {
  if (!config.database.compactJsonLogging) return
  connection.query("SET SESSION binlog_row_image = 'MINIMAL', SESSION binlog_row_value_options = 'PARTIAL_JSON'", (error: { code?: string } | null) => {
    if (error) console.error('Compact JSON binary logging unavailable:', error.code || 'Unknown error')
  })
})

export const database = pool.promise()
