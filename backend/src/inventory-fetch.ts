import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { parseInventoryFile, importInventory } from './inventory-import.js'

const scriptsDirectory = resolve(fileURLToPath(new URL('../../', import.meta.url)), '数据获取脚本', '商品库存')
const scriptPath = resolve(scriptsDirectory, '商品库存.mjs')
const exportDirectory = resolve(scriptsDirectory, 'exports')
const lockName = 'jushuitan-product-inventory-export'
const timezone = 'Asia/Shanghai'
const intervalMs = 15_000

interface SettingsRow extends RowDataPacket {
  enabled: number
  run_time: string
  frequency: string
  weekdays: string
  month_day: number
  interval_hours: number
  last_started_date: string | null
  last_started_at: string | null
  last_success_at: string | null

  last_uploaded_rows: number | null
  last_updated_rows: number | null
  last_duplicate_rows: number | null
}

type Frequency = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'interval'

export interface InventoryFetchStatus {
  running: boolean
  stage: string
  message: string
  error: string | null
  startedAt: string | null
  completedAt: string | null
  imported: { rows: number; uploadedRows: number; updatedRows: number; duplicateRows: number } | null
}

let status: InventoryFetchStatus = { running: false, stage: 'idle', message: '', error: null, startedAt: null, completedAt: null, imported: null }
let timer: ReturnType<typeof setInterval> | undefined
let scheduledDate = ''
let scheduleCheck = false

function beijingNow() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(new Date())
  const value = (type: string) => parts.find(part => part.type === type)?.value ?? ''
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(value('weekday'))
  return { date: `${value('year')}-${value('month')}-${value('day')}`, month: `${value('year')}-${value('month')}`, day: Number(value('day')), weekday, time: `${value('hour')}:${value('minute')}`, timestamp: Date.now() }
}

async function readSettings() {
  const [rows] = await database.query<SettingsRow[]>('SELECT enabled, TIME_FORMAT(run_time, \'%H:%i\') AS run_time, frequency, weekdays, month_day, interval_hours, DATE_FORMAT(last_started_date, \'%Y-%m-%d\') AS last_started_date, DATE_FORMAT(last_started_at, \'%Y-%m-%d %H:%i:%s\') AS last_started_at, DATE_FORMAT(last_success_at, \'%Y-%m-%d %H:%i:%s\') AS last_success_at, last_uploaded_rows, last_updated_rows, last_duplicate_rows FROM `商品库存获取设置` WHERE id=1')
  const row = rows[0]
  if (!row) throw new Error('商品库存获取设置未初始化，请先运行数据库迁移。')
  return { enabled: Number(row.enabled) === 1, time: row.run_time, frequency: row.frequency as Frequency,
    weekdays: row.weekdays.split(',').map(Number).filter(day => Number.isInteger(day) && day >= 0 && day <= 6),
    monthDay: Number(row.month_day), intervalHours: Number(row.interval_hours),
    lastStartedDate: row.last_started_date, lastStartedAt: row.last_started_at, lastSuccessAt: row.last_success_at,
    lastImported: row.last_uploaded_rows === null ? null : { uploadedRows: Number(row.last_uploaded_rows), updatedRows: Number(row.last_updated_rows), duplicateRows: Number(row.last_duplicate_rows) } }
}

export async function getInventoryFetchState() {
  const schedule = await readSettings()
  if (status.stage !== 'idle' || !schedule.lastImported) return { ...status, schedule }
  const imported = schedule.lastImported
  return { ...status, stage: 'completed', message: `导入完成：新增 ${imported.uploadedRows.toLocaleString('zh-CN')}，更新 ${imported.updatedRows.toLocaleString('zh-CN')}，重复 ${imported.duplicateRows.toLocaleString('zh-CN')}。`, completedAt: schedule.lastSuccessAt, schedule }
}

export async function saveInventoryFetchSchedule(input: { enabled: boolean; time: string; frequency: Frequency; weekdays: number[]; monthDay: number; intervalHours: number }) {
  const { enabled, time, frequency, weekdays, monthDay, intervalHours } = input
  if (typeof enabled !== 'boolean' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)
    || !['daily', 'weekdays', 'weekly', 'monthly', 'interval'].includes(frequency)
    || !Array.isArray(weekdays) || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)
    || (frequency === 'weekly' && weekdays.length === 0)
    || !Number.isInteger(monthDay) || monthDay < 1 || monthDay > 31
    || !Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 24) throw new Error('定时任务参数无效。')
  const uniqueWeekdays = [...new Set(weekdays)].sort((a, b) => a - b)
  await database.execute('UPDATE `商品库存获取设置` SET enabled=?, run_time=?, frequency=?, weekdays=?, month_day=?, interval_hours=? WHERE id=1',
    [enabled ? 1 : 0, `${time}:00`, frequency, uniqueWeekdays.join(','), monthDay, intervalHours])
  scheduledDate = ''
  return getInventoryFetchState()
}

async function updateStartedDate(date: string, time: string) {
  await database.execute('UPDATE `商品库存获取设置` SET last_started_date=?, last_started_at=? WHERE id=1', [date, `${date} ${time}:00`])
}

async function runExportAndImport() {
  if (status.running) return
  status = { running: true, stage: 'starting', message: '正在启动聚水潭库存导出…', error: null, startedAt: new Date().toISOString(), completedAt: null, imported: null }
  let lockConnection: Awaited<ReturnType<typeof database.getConnection>> | undefined
  let locked = false
  try {
    lockConnection = await database.getConnection()
    const [rows] = await lockConnection.query<RowDataPacket[]>('SELECT GET_LOCK(?,0) AS acquired', [lockName])
    locked = Number(rows[0]?.acquired) === 1
    if (!locked) throw new Error('商品库存导出任务已在其他进程运行。')
    const started = beijingNow()
    await updateStartedDate(started.date, started.time)

    status.stage = 'exporting'
    status.message = '正在聚水潭页面导出商品库存…'
    const output = await new Promise<{ code: number | null; file: string }>((resolvePromise, reject) => {
      const child = spawn(process.execPath, [scriptPath, '--headless'], { cwd: scriptsDirectory, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '', stderr = '', file = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk
        for (const line of chunk.split(/\r?\n/)) {
          if (line.startsWith('EXPORT_RESULT=')) file = line.slice('EXPORT_RESULT='.length).trim()
          if (line.includes('正在')) status.message = line.trim()
        }
      })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
      child.once('error', reject)
      child.once('close', code => {
        if (code !== 0) reject(new Error((stderr || stdout).trim().slice(-3000) || `导出脚本退出，代码 ${code}`))
        else if (!file) reject(new Error('导出脚本结束，但没有返回 Excel 文件路径。'))
        else resolvePromise({ code, file })
      })
    })

    const filePath = resolve(output.file)
    if (dirname(filePath) !== exportDirectory || !/\.xlsx?$/i.test(filePath)) throw new Error('导出文件路径无效。')
    status.stage = 'importing'
    status.message = 'Excel 已下载，正在校验并导入商品库存…'
    const parsed = parseInventoryFile(await readFile(filePath), filePath)
    const imported = await importInventory(parsed, progress => {
      status.message = `正在导入第 ${progress.batch}/${progress.totalBatches} 批，已处理 ${progress.processedRows.toLocaleString('zh-CN')}/${progress.totalRows.toLocaleString('zh-CN')} 行…`
    })
    await database.execute('UPDATE `商品库存获取设置` SET last_success_at=CURRENT_TIMESTAMP(3), last_imported_rows=?, last_uploaded_rows=?, last_updated_rows=?, last_duplicate_rows=? WHERE id=1',
      [imported.rows, imported.uploadedRows, imported.updatedRows, imported.duplicateRows])
    status = { running: false, stage: 'completed', message: `导入完成：新增 ${imported.uploadedRows.toLocaleString('zh-CN')}，更新 ${imported.updatedRows.toLocaleString('zh-CN')}，重复 ${imported.duplicateRows.toLocaleString('zh-CN')}。`, error: null, startedAt: status.startedAt, completedAt: new Date().toISOString(), imported: { rows: imported.rows, uploadedRows: imported.uploadedRows, updatedRows: imported.updatedRows, duplicateRows: imported.duplicateRows } }
  } catch (error) {
    status = { ...status, running: false, stage: 'failed', message: '商品库存获取失败。', error: error instanceof Error ? error.message : '未知错误', completedAt: new Date().toISOString() }
  } finally {
    if (locked && lockConnection) await lockConnection.query('SELECT RELEASE_LOCK(?)', [lockName]).catch(() => {})
    lockConnection?.release()
  }
}

export async function startInventoryFetch() {
  if (status.running) return getInventoryFetchState()
  void runExportAndImport()
  return getInventoryFetchState()
}

export function startInventoryFetchSchedule() {
  if (timer) return () => clearInterval(timer)
  const check = async () => {
    if (scheduleCheck || status.running) return
    scheduleCheck = true
    try {
      const now = beijingNow()
      const schedule = await readSettings()
      const lastStartMonth = schedule.lastStartedAt?.slice(0, 7)
      const intervalDue = !schedule.lastStartedAt || now.timestamp - new Date(schedule.lastStartedAt.replace(' ', 'T') + '+08:00').getTime() >= schedule.intervalHours * 3_600_000
      const cadenceDue = schedule.frequency === 'interval'
        ? intervalDue
        : now.time >= schedule.time && schedule.lastStartedDate !== now.date
          && (schedule.frequency !== 'weekdays' || (now.weekday >= 1 && now.weekday <= 5))
          && (schedule.frequency !== 'weekly' || schedule.weekdays.includes(now.weekday))
          && (schedule.frequency !== 'monthly' || now.day === schedule.monthDay)
      const monthlyDue = schedule.frequency !== 'monthly' || lastStartMonth !== now.month
      if (schedule.enabled && cadenceDue && monthlyDue && (schedule.frequency === 'interval' || scheduledDate !== now.date)) {
        scheduledDate = now.date
        await runExportAndImport()
      }
    } catch (error) {
      console.error('商品库存定时任务检查失败:', error instanceof Error ? error.message : '未知错误')
    } finally { scheduleCheck = false }
  }
  void check()
  timer = setInterval(() => { void check() }, intervalMs)
  return () => { if (timer) clearInterval(timer); timer = undefined }
}
